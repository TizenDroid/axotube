"use strict";

// Chromium DevTools Protocol client for one page target.
// Supports /json/list with /json fallback (older Tizen Chromium 47-56),
// smart YouTube target filtering, /json/version Chromium major detection,
// dual-stage zero-race script injection (addScriptToEvaluateOnNewDocument ->
// addScriptToEvaluateOnLoad fallback + immediate Runtime.evaluate with
// idempotency guard + frameNavigated/executionContextCreated re-injection),
// post-navigation mods health ping (!!window.__AXOTUBE_MODS_LOADED__),
// strict 3-5s timeouts, and a keep-alive call without timer leaks.
//
// Strictly Node 4 ES5.

var http = require("http");
var websocket = require("./websocket.js");

var CALL_TIMEOUT_MS = 5000;
var DISCOVERY_TIMEOUT_MS = 3000;
var HANDSHAKE_TIMEOUT_MS = 4000;
var DEFAULT_KEEPALIVE_MS = 25000;
var HEALTH_PING_ATTEMPTS = 10;
var HEALTH_PING_INTERVAL_MS = 1500;

function once(fn) {
  var called = false;
  return function () {
    if (called) return;
    called = true;
    fn.apply(null, arguments);
  };
}

function getJson(host, port, path, callback) {
  var done = once(callback);
  var req = http.get({ host: host, port: port, path: path }, function (res) {
    var body = "";
    res.setEncoding("utf8");
    res.on("data", function (chunk) { body += chunk; });
    res.on("end", function () {
      if (res.statusCode !== 200) {
        var httpErr = new Error("HTTP " + res.statusCode + " for " + path);
        httpErr.statusCode = res.statusCode;
        return done(httpErr);
      }
      try {
        done(null, JSON.parse(body));
      } catch (err) {
        done(err);
      }
    });
  });
  req.setTimeout(DISCOVERY_TIMEOUT_MS, function () {
    req.abort();
    done(new Error("discovery timed out for " + path));
  });
  req.on("error", function (err) { done(err); });
}

// Queries /json/list first, falling back to /json for older Tizen Chromium builds
// (Chromium 47-56) that expose /json instead of /json/list.
function discoverTargets(host, port, callback) {
  getJson(host, port, "/json/list", function (err, list) {
    if (!err && Array.isArray(list)) {
      return callback(null, list, "/json/list");
    }
    getJson(host, port, "/json", function (err2, list2) {
      if (!err2 && Array.isArray(list2)) {
        return callback(null, list2, "/json");
      }
      callback(err || err2 || new Error("no target list returned"), null, null);
    });
  });
}

// Parses Chromium major version from /json/version payload or a User-Agent/Browser string.
function parseChromiumMajor(versionInfo) {
  var text = "";
  if (typeof versionInfo === "string") {
    text = versionInfo;
  } else if (versionInfo && typeof versionInfo === "object") {
    text = String(versionInfo.Browser || "") + " " + String(versionInfo["User-Agent"] || "");
  }
  var m = /(?:Chrom(?:e|ium)|HeadlessChrome)\/(\d+)/i.exec(text);
  return m ? parseInt(m[1], 10) : 0;
}

// Best-effort /json/version probe. Never blocks attachment if unavailable.
function getVersion(host, port, callback) {
  getJson(host, port, "/json/version", function (err, info) {
    if (err || !info || typeof info !== "object") {
      return callback(err || new Error("no version info"), null);
    }
    callback(null, {
      browser: info.Browser || null,
      userAgent: info["User-Agent"] || null,
      protocolVersion: info["Protocol-Version"] || null,
      chromiumMajor: parseChromiumMajor(info),
      raw: info,
    });
  });
}

function isYouTubeUrl(url) {
  var u = String(url || "").toLowerCase();
  return u.indexOf("youtube.com/tv") !== -1 || u.indexOf("youtube.com") !== -1;
}

function isBlankOrInternalUrl(url) {
  var u = String(url || "").toLowerCase();
  if (!u || u === "about:blank") return true;
  if (u.indexOf("devtools://") === 0 || u.indexOf("chrome-extension://") === 0 || u.indexOf("chrome://") === 0) {
    return true;
  }
  return false;
}

// Picks the best inspectable page target from /json/list or /json.
// Filters out background_page, worker, service_worker, iframe, and other non-page targets.
// Priority:
//   1. page target whose url is youtube.com/tv (or youtube.com)
//   2. page target whose url is not about:blank / devtools:// / chrome-extension://
//   3. first page target with webSocketDebuggerUrl (unless options.requireYouTube / options.ignoreBlank)
function pickPage(list, options) {
  if (!list || !list.length) return null;
  var opts = options || {};
  var pages = [];
  for (var i = 0; i < list.length; i += 1) {
    var entry = list[i];
    if (entry && entry.type === "page" && entry.webSocketDebuggerUrl) {
      pages.push(entry);
    }
  }
  if (!pages.length) return null;

  for (var j = 0; j < pages.length; j += 1) {
    if (isYouTubeUrl(pages[j].url)) return pages[j];
  }
  if (opts.requireYouTube) return null;

  for (var k = 0; k < pages.length; k += 1) {
    if (!isBlankOrInternalUrl(pages[k].url)) return pages[k];
  }
  if (opts.ignoreBlank) return null;

  return pages[0];
}

// The path part of a ws:// URL. The host is replaced with the one we reached.
function pathOf(wsUrl) {
  var m = /^wss?:\/\/[^\/]+(\/.*)$/i.exec(String(wsUrl || ""));
  return m ? m[1] : null;
}

function isMethodNotFoundError(err) {
  if (!err) return false;
  if (err.cdpCode === -32601 || err.code === -32601) return true;
  var msg = String(err.message || "").toLowerCase();
  return msg.indexOf("wasn't found") !== -1 ||
    msg.indexOf("not found") !== -1 ||
    msg.indexOf("unknown method") !== -1 ||
    msg.indexOf("method not found") !== -1 ||
    msg.indexOf("does not exist") !== -1 ||
    msg.indexOf("unimplemented") !== -1 ||
    msg.indexOf("not implemented") !== -1;
}

// options: { host, port, requireYouTube, ignoreBlank, keepAliveMs, fetchVersion, callTimeoutMs, handshakeTimeoutMs }.
// callback(err, session). The session has:
//   send(method, params, cb)    cb(err, result)
//   onEvent(fn)                 fn(method, params)
//   addEventListener(fn)        returns unsubscribe()
//   setOnClose(fn)              fn(err)
//   close()
//   target, browserVersion, discoveryPath, closed
function attach(options, callback) {
  var done = once(callback);
  var opts = options || {};
  var keepAliveMs = opts.keepAliveMs === false || opts.keepAliveMs === 0
    ? 0
    : (typeof opts.keepAliveMs === "number" ? opts.keepAliveMs : DEFAULT_KEEPALIVE_MS);
  var handshakeTimeoutMs = typeof opts.handshakeTimeoutMs === "number"
    ? opts.handshakeTimeoutMs
    : HANDSHAKE_TIMEOUT_MS;

  discoverTargets(opts.host, opts.port, function (err, list, discoveryPath) {
    if (err) return done(err);
    var target = pickPage(list, {
      requireYouTube: !!opts.requireYouTube,
      ignoreBlank: !!opts.ignoreBlank,
    });
    if (!target) return done(new Error("no page target yet"));
    var path = pathOf(target.webSocketDebuggerUrl);
    if (!path) return done(new Error("page target has no socket path"));

    var pending = {};
    var nextId = 1;
    var eventHandler = null;
    var extraListeners = [];
    var closeHandler = null;
    var keepAliveTimer = null;
    var session = {
      target: target,
      discoveryPath: discoveryPath,
      browserVersion: null,
      closed: false,
    };

    function clearKeepAlive() {
      if (keepAliveTimer) {
        clearInterval(keepAliveTimer);
        keepAliveTimer = null;
      }
    }

    function failPending(failErr) {
      var calls = pending;
      pending = {};
      Object.keys(calls).forEach(function (id) { calls[id](failErr, null); });
    }

    function dispatch(text) {
      var msg;
      try {
        msg = JSON.parse(text);
      } catch (parseErr) {
        return;
      }
      if (typeof msg.id === "number" && pending[msg.id]) {
        var cb = pending[msg.id];
        delete pending[msg.id];
        if (msg.error) {
          var cdpErr = new Error(msg.error.message || "CDP error");
          if (typeof msg.error.code === "number") cdpErr.cdpCode = msg.error.code;
          cb(cdpErr, null);
        } else {
          cb(null, msg.result || {});
        }
      } else if (msg.method) {
        var params = msg.params || {};
        if (eventHandler) {
          try { eventHandler(msg.method, params); } catch (e) {}
        }
        if (extraListeners.length) {
          var copy = extraListeners.slice();
          for (var i = 0; i < copy.length; i += 1) {
            try { copy[i](msg.method, params); } catch (e) {}
          }
        }
      }
    }

    function openSocket(versionInfo) {
      session.browserVersion = versionInfo || null;
      var socket = websocket.connect({
        host: opts.host,
        port: opts.port,
        path: path,
        handshakeTimeoutMs: handshakeTimeoutMs,
      }, {
        onOpen: function () {
          // Not a WebSocket ping: Chromium's DevTools server (seen in the 47 to 85 sources)
          // answers any ping frame by closing the connection, and the injection ends with it.
          if (keepAliveMs > 0) {
            keepAliveTimer = setInterval(function () {
              if (session.closed) return clearKeepAlive();
              session.send("Runtime.evaluate", { expression: "0", returnByValue: true }, function () {});
            }, keepAliveMs);
            if (keepAliveTimer && typeof keepAliveTimer.unref === "function") {
              keepAliveTimer.unref();
            }
          }
          done(null, session);
        },
        onMessage: dispatch,
        onClose: function (closeErr) {
          session.closed = true;
          clearKeepAlive();
          failPending(closeErr || new Error("CDP socket closed"));
          if (closeHandler) closeHandler(closeErr || null);
        },
        onError: function (sockErr) {
          session.closed = true;
          clearKeepAlive();
          done(sockErr);
        },
      });

      session.send = function (method, params, cb, timeoutMs) {
        if (session.closed) return cb(new Error("CDP session is closed"), null);
        var id = nextId;
        nextId += 1;
        var timer = setTimeout(function () {
          if (!pending[id]) return;
          delete pending[id];
          var timeoutErr = new Error(method + " timed out");
          timeoutErr.code = "CDP_COMMAND_TIMEOUT";
          cb(timeoutErr, null);
        }, timeoutMs || (typeof opts.callTimeoutMs === "number" ? opts.callTimeoutMs : CALL_TIMEOUT_MS));
        pending[id] = function (callErr, result) {
          clearTimeout(timer);
          cb(callErr, result);
        };
        var sent = socket.send(JSON.stringify({ id: id, method: method, params: params || {} }));
        if (!sent) {
          clearTimeout(timer);
          delete pending[id];
          cb(new Error("could not send " + method), null);
        }
      };
      session.onEvent = function (fn) { eventHandler = fn; };
      session.addEventListener = function (fn) {
        if (typeof fn !== "function") return function () {};
        extraListeners.push(fn);
        return function () {
          var idx = extraListeners.indexOf(fn);
          if (idx !== -1) extraListeners.splice(idx, 1);
        };
      };
      session.setOnClose = function (fn) { closeHandler = fn; };
      session.close = function () {
        session.closed = true;
        clearKeepAlive();
        socket.close();
        failPending(new Error("CDP session closed"));
      };
    }

    if (opts.fetchVersion === false) {
      openSocket(null);
    } else {
      getVersion(opts.host, opts.port, function (vErr, versionInfo) {
        openSocket(vErr ? null : versionInfo);
      });
    }
  });
}

// Registers a script for future documents using Page.addScriptToEvaluateOnNewDocument,
// automatically falling back to Page.addScriptToEvaluateOnLoad ({ scriptSource }) on
// Chromium 47-56 (Tizen 3/4/5) where addScriptToEvaluateOnNewDocument does not exist.
// callback(err, { method, identifier })
function registerPersistentScript(session, source, callback) {
  session.send("Page.addScriptToEvaluateOnNewDocument", { source: source }, function (err, result) {
    if (!err) {
      return callback(null, {
        method: "Page.addScriptToEvaluateOnNewDocument",
        identifier: (result && result.identifier) || null,
      });
    }
    if (!isMethodNotFoundError(err)) {
      return callback(err, null);
    }
    session.send("Page.addScriptToEvaluateOnLoad", { scriptSource: source }, function (err2, result2) {
      if (err2) return callback(err2, null);
      callback(null, {
        method: "Page.addScriptToEvaluateOnLoad",
        identifier: (result2 && result2.identifier) || null,
      });
    });
  });
}

// Evaluates a probe expression and returns { injected, modsLoaded, readyState, bootMetrics }.
function probeInjectionState(session, callback) {
  var expr = "(function () {" +
    " return {" +
    "   injected: !!(window.__AXOTUBE_INJECTED__ || window.__axotubeCdp)," +
    "   modsLoaded: !!window.__AXOTUBE_MODS_LOADED__," +
    "   readyState: typeof document !== 'undefined' ? String(document.readyState || '') : ''," +
    "   bootMetrics: (typeof window.__AXOTUBE__ !== 'undefined' && window.__AXOTUBE__ && window.__AXOTUBE__.bootMetrics) ? window.__AXOTUBE__.bootMetrics : (typeof window.__AXOTUBE_BOOT_METRICS__ !== 'undefined' ? window.__AXOTUBE_BOOT_METRICS__ : null)" +
    " };" +
    "})()";
  session.send("Runtime.evaluate", { expression: expr, returnByValue: true }, function (err, res) {
    if (err) return callback(err, null);
    var val = res && res.result && res.result.value && typeof res.result.value === "object"
      ? res.result.value
      : { injected: false, modsLoaded: false, readyState: "", bootMetrics: null };
    callback(null, val);
  });
}

// Post-navigation health ping: polls Runtime.evaluate("!!window.__AXOTUBE_MODS_LOADED__")
// for maxAttempts (default 3) spaced by intervalMs (default 1200ms). If mods are still
// not detected and retrySource is provided, retries injection once and checks again.
// callback(err, { loaded, attempts, retriedInjection })
function verifyModsLoaded(session, options, callback) {
  var opts = options || {};
  var done = once(callback);
  var maxAttempts = typeof opts.maxAttempts === "number" && opts.maxAttempts > 0
    ? Math.floor(opts.maxAttempts)
    : HEALTH_PING_ATTEMPTS;
  var intervalMs = typeof opts.intervalMs === "number" && opts.intervalMs >= 0
    ? opts.intervalMs
    : HEALTH_PING_INTERVAL_MS;
  var initialDelayMs = typeof opts.initialDelayMs === "number" && opts.initialDelayMs >= 0
    ? opts.initialDelayMs
    : intervalMs;
  var retrySource = typeof opts.retrySource === "string" && opts.retrySource.length ? opts.retrySource : null;
  var schedule = typeof opts.schedule === "function"
    ? opts.schedule
    : function (fn, ms) {
        return setTimeout(fn, ms);
      };

  var attempts = 0;
  var retriedInjection = false;

  function failPing(reason) {
    var err = new Error("mods health ping failed: " + reason);
    err.code = "MODS_HEALTH_PING_FAILED";
    done(err, { loaded: false, attempts: attempts, retriedInjection: retriedInjection });
  }

  function evaluateFlag(cb) {
    if (!session || session.closed) {
      return cb(new Error("CDP session closed during mods health ping"), false);
    }
    session.send("Runtime.evaluate", {
      expression: "!!window.__AXOTUBE_MODS_LOADED__",
      returnByValue: true,
    }, function (err, res) {
      if (err) return cb(err, false);
      var loaded = !!(res && res.result && res.result.value === true);
      cb(null, loaded);
    });
  }

  function step() {
    if (!session || session.closed) {
      return failPing("session closed");
    }
    attempts += 1;
    evaluateFlag(function (err, loaded) {
      if (!err && loaded) {
        return done(null, { loaded: true, attempts: attempts, retriedInjection: retriedInjection });
      }
      if (attempts < maxAttempts) {
        return schedule(step, intervalMs);
      }
      if (retrySource && !retriedInjection) {
        retriedInjection = true;
        var resetAndInject = "try { window.__axotubeCdp = false; window.__AXOTUBE_INJECTED__ = false; } catch (e) {}\n" + retrySource;
        session.send("Runtime.evaluate", {
          expression: resetAndInject,
          returnByValue: false,
        }, function (injectErr) {
          if (injectErr) {
            return failPing("retry injection failed: " + injectErr.message);
          }
          schedule(function () {
            attempts += 1;
            evaluateFlag(function (verifyErr, verifyLoaded) {
              if (!verifyErr && verifyLoaded) {
                return done(null, { loaded: true, attempts: attempts, retriedInjection: true });
              }
              failPing(verifyErr ? verifyErr.message : "window.__AXOTUBE_MODS_LOADED__ remained false after retry");
            });
          }, intervalMs);
        });
        return;
      }
      failPing(err ? err.message : "window.__AXOTUBE_MODS_LOADED__ not detected after " + attempts + " checks");
    });
  }

  if (initialDelayMs > 0) {
    schedule(step, initialDelayMs);
  } else {
    step();
  }
}

// Dual-stage guaranteed injection (zero-race) for an already-attached page session:
//   1. Enable Page, Runtime, Network domains + Page.setBypassCSP (best-effort on optional domains).
//   2. Register persistent script (addScriptToEvaluateOnNewDocument -> addScriptToEvaluateOnLoad fallback).
//   3. Inspect document.readyState & window.__AXOTUBE_INJECTED__; if already loaded and not injected,
//      immediately inject via Runtime.evaluate and verify injection via probe.
//   4. Watch Page.frameNavigated, Runtime.executionContextCreated, and Target.attachedToTarget
//      to re-inject on SPA reloads / context swaps without ever double-injecting.
function injectIntoSession(session, source, options, callback) {
  var opts = options || {};
  var done = once(callback);
  var state = {
    method: null,
    scriptId: null,
    immediateInjected: false,
    verified: false,
    readyState: null,
    bootMetrics: null,
    reinjectionCount: 0,
    injectingNow: false,
    pendingReinject: false,
  };

  function finishInjectCycle(err, injected, cb) {
    state.injectingNow = false;
    var shouldReinject = state.pendingReinject && !session.closed;
    state.pendingReinject = false;
    if (cb) cb(err, injected);
    if (shouldReinject) {
      ensureInjected(true);
    }
  }

  function ensureInjected(isReinject, cb) {
    if (session.closed) return cb && cb(null, false);
    if (state.injectingNow) {
      if (isReinject) state.pendingReinject = true;
      return cb && cb(null, false);
    }
    state.injectingNow = true;
    probeInjectionState(session, function (probeErr, info) {
      if (probeErr) {
        return finishInjectCycle(probeErr, false, cb);
      }
      state.readyState = info.readyState;
      if (info.injected) {
        state.verified = true;
        state.bootMetrics = info.bootMetrics;
        return finishInjectCycle(null, false, cb);
      }
      session.send("Runtime.evaluate", { expression: source, returnByValue: false }, function (evalErr) {
        if (evalErr) {
          return finishInjectCycle(evalErr, false, cb);
        }
        if (isReinject) {
          state.reinjectionCount += 1;
        } else {
          state.immediateInjected = true;
        }
        probeInjectionState(session, function (verifyErr, verifyInfo) {
          if (!verifyErr && verifyInfo) {
            state.verified = !!verifyInfo.injected;
            state.bootMetrics = verifyInfo.bootMetrics;
          }
          finishInjectCycle(null, true, cb);
        });
      });
    });
  }

  function attachWatchers() {
    var listen = typeof session.addEventListener === "function"
      ? session.addEventListener
      : (typeof session.onEvent === "function" ? session.onEvent : null);
    if (!listen) return;
    listen(function (method, params) {
      if (session.closed) return;
      if (method === "Page.frameNavigated") {
        // Only main frame navigations (subframes have parentId).
        if (params && params.frame && params.frame.parentId) return;
        ensureInjected(true);
      } else if (method === "Runtime.executionContextCreated") {
        var ctx = params && params.context;
        var aux = ctx && ctx.auxData;
        if (aux && aux.isDefault === false) return;
        ensureInjected(true);
      } else if (method === "Target.attachedToTarget") {
        ensureInjected(true);
      }
    });
  }

  session.send("Page.enable", {}, function (pageErr) {
    if (pageErr) return done(pageErr, null);
    // Enable Runtime, Network, and CSP bypass (best-effort if a domain is missing on older TVs).
    session.send("Runtime.enable", {}, function () {
      session.send("Network.enable", {}, function () {
        session.send("Page.setBypassCSP", { enabled: true }, function (cspErr) {
          if (cspErr && opts.strictBypassCSP) return done(cspErr, null);
          registerPersistentScript(session, source, function (regErr, reg) {
            if (regErr) return done(regErr, null);
            state.method = reg.method;
            state.scriptId = reg.identifier;
            attachWatchers();
            if (opts.skipImmediateEvaluate) {
              return done(null, state);
            }
            ensureInjected(false, function (immErr) {
              if (immErr && !state.method) return done(immErr, null);
              done(null, state);
            });
          });
        });
      });
    });
  });
}

module.exports = {
  attach: attach,
  getJson: getJson,
  discoverTargets: discoverTargets,
  getVersion: getVersion,
  parseChromiumMajor: parseChromiumMajor,
  pickPage: pickPage,
  pathOf: pathOf,
  isMethodNotFoundError: isMethodNotFoundError,
  registerPersistentScript: registerPersistentScript,
  probeInjectionState: probeInjectionState,
  verifyModsLoaded: verifyModsLoaded,
  injectIntoSession: injectIntoSession,
  CALL_TIMEOUT_MS: CALL_TIMEOUT_MS,
  DISCOVERY_TIMEOUT_MS: DISCOVERY_TIMEOUT_MS,
  HANDSHAKE_TIMEOUT_MS: HANDSHAKE_TIMEOUT_MS,
  HEALTH_PING_ATTEMPTS: HEALTH_PING_ATTEMPTS,
  HEALTH_PING_INTERVAL_MS: HEALTH_PING_INTERVAL_MS,
};
