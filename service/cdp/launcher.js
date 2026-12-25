"use strict";

// Starts YouTube under the TV's debugger instead of through the localhost proxy.
// The page then runs at https://www.youtube.com, so the proxy's CORS, redirect and
// header rewrites are not needed for it.
//
// Hardened dual-stage injection pipeline:
//   - Binary SDB (port 26101) with automatic fallback & Tizen 3-9 port parsing.
//   - Post-close 1000ms stabilization delay before requesting a fresh debug port.
//   - Samsung App Lock PIN loop / silent SDB detection with clean proxy fallback.
//   - Target discovery polling with backoff (/json/list + /json fallback).
//   - UA/Chromium-version-aware bundle selection (userScript.modern.js for
//     Chromium >= 88, userScript.legacy.js for Chromium < 88, fallback userScript.js).
//   - Page.addScriptToEvaluateOnNewDocument with automatic fallback to
//     Page.addScriptToEvaluateOnLoad on Chromium 47-56 (Tizen 3/4/5).
//   - Idempotent guard (window.__AXOTUBE_INJECTED__ + window.__axotubeCdp) +
//     post-navigation mods-loaded health ping (window.__AXOTUBE_MODS_LOADED__)
//     with one-time injection retry and clean fallback to proxy mode.
//   - Structured injection telemetry exposed via status() and diagnostics.record().
//
// Strictly Node 4 ES5.

var sdb = require("./sdb.js");
var cdp = require("./cdp.js");
var diagnostics = require("../diagnostics.js");
var launchSettings = require("../launchSettings.js");
var devAccess = require("../devAccess.js").shared;

// Set to false to keep every launch on the proxy path.
var CDP_ENABLED = true;

var SERVICE_URL = "http://127.0.0.1:8090";
// The content proxy, for update checks. On this path the page is youtube.com, so
// the page cannot name the proxy from its own origin.
var PROXY_URL = "http://127.0.0.1:8081";
var DIAL_URL = "http%3A%2F%2Flocalhost%3A8090%2Fdial%2Fapps%2FYouTube";
var YOUTUBE_URL = "https://www.youtube.com/tv";
var APP_SUFFIX = ".AxoTubeStandalone";
var DEFAULT_APP_ID = "axotubeapp.AxoTubeStandalone";
var EXIT_WAIT_MS = 6000;
var EXIT_POLL_MS = 100;
var POST_CLOSE_DELAY_MS = 1000;
var ATTACH_DEADLINE_MS = 15000;
var ATTACH_RETRY_MS = 250;
var ATTACH_RETRY_MAX_MS = 1000;
// How long a debugger launch cut off by the TV can still be picked up, and how long the
// new service tries to reach it.
var RESUME_MAX_AGE_MS = 60000;
var RESUME_DEADLINE_MS = 5000;

var ACTIONS = {
  checking: "wait",
  exiting: "wait",
  launching: "wait",
  attaching: "wait",
  attached: "attached",
  failed: "proxy",
};

function log(message) {
  console.log("[AxoTube:launch] " + message);
  diagnostics.record("info", "launch: " + message);
}

// The sentence the user reads when the debugger cannot be used. It names the fix.
function developerModeMessage(err, info) {
  if (err) {
    return "Could not read developer mode (" + err.message + "). Check that the TV's Developer mode is on.";
  }
  var devIp = info && info.developerIP;
  var tvIp = info && info.ip;
  if (devIp && devIp !== "127.0.0.1" && devIp !== "1.0.0.127" && (!tvIp || devIp !== tvIp)) {
    return "Developer IP is " + devIp + ". Set it to 127.0.0.1 in the TV's Developer mode settings, then restart the app.";
  }
  return "Developer mode is off. Turn it on in the TV's Developer mode settings with developer IP 127.0.0.1.";
}

function classifyFailure(err, info) {
  if (info && !info.ok) {
    var devIp = info.developerIP;
    var tvIp = info.ip;
    if (devIp && devIp !== "127.0.0.1" && devIp !== "1.0.0.127" && (!tvIp || devIp !== tvIp)) {
      return "DEV_IP_MISMATCH";
    }
    return "DEV_MODE_OFF";
  }
  if (!err) return null;
  if (err.code === "SDB_APP_LOCK" || err.appLock) return "SDB_APP_LOCK";
  if (err.code === "MODS_HEALTH_PING_FAILED") return "MODS_HEALTH_PING_FAILED";
  if (err.code === "SDB_AUTH_REQUIRED") return "SDB_AUTH_REQUIRED";
  if (err.code === "ECONNREFUSED") return "SDB_UNREACHABLE";
  if (err.code === "SDB_TIMEOUT") return "SDB_TIMEOUT";
  if (err.code === "SDB_SILENT") return "SDB_SILENT";
  if (err.code === "SDB_REFUSED") return "SDB_REFUSED";
  var msg = String(err.message || err).toLowerCase();
  if (msg.indexOf("app lock") !== -1 || msg.indexOf("pin prompt") !== -1) return "SDB_APP_LOCK";
  if (msg.indexOf("mods health ping") !== -1) return "MODS_HEALTH_PING_FAILED";
  if (msg.indexOf("rsa authentication") !== -1 || msg.indexOf("auth") !== -1) return "SDB_AUTH_REQUIRED";
  if (msg.indexOf("developer mode is off") !== -1) return "DEV_MODE_OFF";
  if (msg.indexOf("developer ip is") !== -1) return "DEV_IP_MISMATCH";
  if (msg.indexOf("did not exit") !== -1) return "EXIT_TIMEOUT";
  if (msg.indexOf("bundles unreadable") !== -1) return "BUNDLE_UNREADABLE";
  if (msg.indexOf("attach on port") !== -1) return "CDP_ATTACH_TIMEOUT";
  if (msg.indexOf("debug launch") !== -1) return "SDB_REFUSED";
  return "CDP_PROTOCOL_ERROR";
}

// Same rule as the standalone page: only plain key=value pairs with safe keys.
function sanitizeArgs(raw) {
  var input = String(raw || "").replace(/^[?&]+/, "");
  if (!input) return "";
  var out = [];
  input.split("&").forEach(function (part) {
    if (!part) return;
    var eq = part.indexOf("=");
    var key = eq === -1 ? part : part.slice(0, eq);
    var value = eq === -1 ? "" : part.slice(eq + 1);
    try {
      key = decodeURIComponent(key.replace(/\+/g, " "));
      value = decodeURIComponent(value.replace(/\+/g, " "));
    } catch (e) {
      return;
    }
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(key)) return;
    out.push(encodeURIComponent(key) + "=" + encodeURIComponent(value));
  });
  return out.join("&");
}

function sanitizeHash(raw) {
  var input = String(raw || "").trim();
  if (!input) return "";
  if (input.charAt(0) === "/") input = "#" + input;
  if (input.charAt(0) !== "#") return "";
  if (input.length > 512) return "";
  if (!/^#\/[A-Za-z0-9_\/?=&.%+-]{0,510}$/.test(input)) return "";
  return input;
}

// A JS string literal that is safe in old engines: U+2028 and U+2029 are escaped,
// since they were line terminators before ES2019.
function literal(text) {
  return JSON.stringify(String(text))
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

// The script that runs in the main frame, before the page's own scripts. The early
// bundle runs first, as an indirect eval, so its globals match a script tag. The
// main bundle waits for DOMContentLoaded, as the end-of-body script tag does.
// Protected by dual idempotency flags (__AXOTUBE_INJECTED__ and __axotubeCdp) so
// late-attach Runtime.evaluate or frameNavigated watchers can never double-inject.
// Sets window.__AXOTUBE_MODS_LOADED__ = true once the main bundle finishes executing.
function escapeLineSeparators(src) {
  return String(src || "").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function buildInjectedSource(early, main) {
  var earlyCode = escapeLineSeparators(early);
  var mainCode = escapeLineSeparators(main);
  return "if (window.top === window && !window.__axotubeCdp && !window.__AXOTUBE_INJECTED__) {\n" +
    "  window.__axotubeCdp = true;\n" +
    "  window.__AXOTUBE_INJECTED__ = true;\n" +
    "  window.__axotubeServiceUrl = " + literal(SERVICE_URL) + ";\n" +
    "  window.__axotubeProxyUrl = " + literal(PROXY_URL) + ";\n" +
    "  var __axotubeReport = function (where, e) {\n" +
    "    (window.__axotubeErrors = window.__axotubeErrors || []).push(where + ': ' + e);\n" +
    "    console.error('[AxoTube] ' + where + ' failed: ' + e);\n" +
    "  };\n" +
    "  try {\n" +
    earlyCode + "\n" +
    "  } catch (e) { __axotubeReport('early', e); }\n" +
    "  var __axotubeRunMain = function () {\n" +
    "    try {\n" +
    mainCode + "\n" +
    "      if (!window.__AXOTUBE_MODS_LOADED__) window.__AXOTUBE_MODS_LOADED__ = true;\n" +
    "    } catch (e) { __axotubeReport('userscript', e); }\n" +
    "  };\n" +
    "  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', __axotubeRunMain);\n" +
    "  else __axotubeRunMain();\n" +
    "}\n";
}

// Selects userScript.modern.js (Chromium >= 88) or userScript.legacy.js (Chromium < 88)
// when browserVersion is known and the variant bundle is readable; otherwise falls back
// to userScript.js.
function readUserScriptBundle(readBundle, chromiumMajor) {
  var chosenName = "userScript.js";
  if (typeof chromiumMajor === "number" && chromiumMajor > 0) {
    var preferred = chromiumMajor >= 88 ? "userScript.modern.js" : "userScript.legacy.js";
    try {
      var text = readBundle(preferred);
      if (typeof text === "string" && text.length > 0) {
        return { name: preferred, text: text };
      }
    } catch (e) {
      // Variant not present; fall back to userScript.js.
    }
  }
  return { name: chosenName, text: readBundle("userScript.js") };
}

// Test-only seam: lets a test point the page at a local page instead of YouTube.
var overrides = {};
function setTestOverrides(next) {
  overrides = next || {};
}

// The proxy page that index.html falls back to. Same query as the WGT uses.
function resolveDialParam(opts) {
  if (opts && typeof opts.controlHost === "string" && opts.controlHost) {
    return encodeURIComponent("http://" + opts.controlHost + ":8090/dial/apps/YouTube");
  }
  return DIAL_URL;
}

function fallbackUrl(args, opts) {
  var baseOrigin = (opts && typeof opts.origin === "string" && opts.origin) ? opts.origin : "http://localhost:8081";
  var dialParam = resolveDialParam(opts);
  var url = baseOrigin + "/tv?additionalDataUrl=" + dialParam + (args ? "&" + args : "");
  if (opts && typeof opts.token === "string" && opts.token) {
    url += "&_axotube_token=" + encodeURIComponent(opts.token);
  }
  var hash = sanitizeHash(opts && opts.hash);
  return hash ? url + hash : url;
}

function youtubeUrl(args, opts) {
  var base = overrides.youtubeUrl || YOUTUBE_URL;
  var dialParam = resolveDialParam(opts);
  var url = base + "?additionalDataUrl=" + dialParam + (args ? "&" + args : "");
  var hash = sanitizeHash(opts && opts.hash);
  return hash ? url + hash : url;
}

function emptyTelemetry() {
  return {
    sdbLatencyMs: null,
    sdbProtocol: null,
    debugPort: null,
    chromiumVersion: null,
    chromiumMajor: null,
    bundle: null,
    method: null,
    immediateInjected: false,
    verified: false,
    healthPingAttempts: 0,
    healthPingRetried: false,
    reinjectionCount: 0,
    retries: 0,
    failureClass: null,
    failureReason: "",
  };
}

function cloneTelemetry(t) {
  return {
    sdbLatencyMs: t.sdbLatencyMs,
    sdbProtocol: t.sdbProtocol,
    debugPort: t.debugPort,
    chromiumVersion: t.chromiumVersion,
    chromiumMajor: t.chromiumMajor,
    bundle: t.bundle,
    method: t.method,
    immediateInjected: t.immediateInjected,
    verified: t.verified,
    healthPingAttempts: t.healthPingAttempts,
    healthPingRetried: t.healthPingRetried,
    reinjectionCount: t.reinjectionCount,
    retries: t.retries,
    failureClass: t.failureClass,
    failureReason: t.failureReason,
  };
}

// deps (injected so the state machine can run without a TV):
//   supported()                  true on the TV
//   appId()                      this package's WGT app id
//   appRunning(appId, cb)        cb(err, running)
//   debugLaunch(appId, cb)       cb(err, port, meta)
//   checkDeveloperMode(cb)       cb(err, { ok, ip, developerIP, developerMode })
//   attach({ host, port }, cb)   cb(err, session)
//   launchNormal(appId)          starts the WGT without the debugger
//   readBundle(name)             returns the bundle text
//   saveLaunch(record)           optional: keeps the running launch on disk; null removes it
//   loadLaunch()                 optional: returns the kept launch, or null
//   schedule(fn, ms), now()
//   postCloseDelayMs             optional delay after app exit before SDB debug launch (default 1000ms)
//   healthPing                   optional boolean/object to configure post-navigation mods health ping
function createLauncher(deps) {
  var state = "idle";
  var args = "";
  var launchHash = "";
  var launchCtx = null;
  var reason = "";
  var deviceIp = null;
  var developerIp = null;
  var pendingSession = null;
  var attachedSession = null;
  var scriptId = null;
  var scriptMethod = "Page.addScriptToEvaluateOnNewDocument";
  var lastSource = null;
  var seenRevision = null;
  var telemetry = emptyTelemetry();
  var stopped = false;
  var scheduledTimers = [];
  var postCloseDelayMs = typeof deps.postCloseDelayMs === "number" ? deps.postCloseDelayMs : POST_CLOSE_DELAY_MS;
  // Debugger launches that failed in a row. A failed launch keeps the proxy for that
  // WGT start only; the next start tries the debugger again, up to this many times.
  var MAX_FAILED_ATTEMPTS = 3;
  var failedAttempts = 0;
  // The WGT start right after a failed launch (the normal relaunch) gets the proxy, so
  // the app opens at once instead of exiting again. The start after that tries again.
  var serveProxyOnce = false;
  // The kept launch belongs to an earlier service process, so it is looked at once.
  var resumeChecked = false;

  function saveLaunch(port) {
    if (deps.saveLaunch) deps.saveLaunch({ at: deps.now(), port: port, args: args, hash: launchHash, ip: deviceIp });
  }

  function currentUrlOpts() {
    if (!launchHash && !launchCtx) return null;
    return {
      origin: launchCtx && launchCtx.origin ? launchCtx.origin : null,
      token: launchCtx && launchCtx.token ? launchCtx.token : null,
      controlHost: launchCtx && launchCtx.controlHost ? launchCtx.controlHost : null,
      hash: launchHash || "",
    };
  }

  function clearLaunch() {
    if (deps.saveLaunch) deps.saveLaunch(null);
  }

  // Tizen 6.5 can stop this service while the WGT restarts under the debugger. The WGT
  // then starts the service again. Closing the WGT once more would end the same way, so
  // the new service connects to the debugger that is already running. Returns true when
  // there was such a launch.
  function resumeLaunch() {
    if (resumeChecked) return false;
    resumeChecked = true;
    var saved = deps.loadLaunch ? deps.loadLaunch() : null;
    if (!saved) return false;
    clearLaunch();
    var age = deps.now() - saved.at;
    if (!(age >= 0 && age <= RESUME_MAX_AGE_MS)) return false;
    if (!saved.port) {
      fail("the TV stopped the service before the debugger was ready");
      return true;
    }
    log("the TV stopped the service during the debugger launch; connecting to debug port " + saved.port + " again");
    if (!args) args = sanitizeArgs(saved.args);
    if (!launchHash && saved.hash) launchHash = sanitizeHash(saved.hash);
    deviceIp = saved.ip || null;
    telemetry.debugPort = saved.port;
    state = "attaching";
    publish();
    attachUntil(saved.port, deps.now() + RESUME_DEADLINE_MS, 0);
    return true;
  }

  function publish() {
    diagnostics.setLaunchStatus({ state: state, reason: reason, telemetry: cloneTelemetry(telemetry) });
  }

  function scheduleNext(fn, ms) {
    if (stopped) return;
    var handle;
    handle = deps.schedule(function () {
      if (handle !== undefined && handle !== null) {
        var idx = scheduledTimers.indexOf(handle);
        if (idx !== -1) scheduledTimers.splice(idx, 1);
      }
      if (stopped) return;
      fn();
    }, ms);
    if (handle !== undefined && handle !== null) {
      scheduledTimers.push(handle);
    }
  }

  function stop() {
    stopped = true;
    for (var i = 0; i < scheduledTimers.length; i += 1) {
      try { clearTimeout(scheduledTimers[i]); } catch (e) {}
    }
    scheduledTimers = [];
    if (pendingSession) {
      try { pendingSession.close(); } catch (e) {}
      pendingSession = null;
    }
    if (attachedSession) {
      try { attachedSession.close(); } catch (e) {}
      attachedSession = null;
    }
    lastSource = null;
    scriptId = null;
  }

  var AUTO_FALLBACK_PERSIST_REASONS = {
    SDB_AUTH_REQUIRED: true,
    SDB_APP_LOCK: true,
    MODS_HEALTH_PING_FAILED: true,
    CDP_ATTACH_TIMEOUT: true,
    CDP_PROTOCOL_ERROR: true,
  };

  function resolveMode(settings) {
    if (settings && typeof settings.mode === "string") return settings.mode;
    return settings && settings.debugger ? "debugger" : "proxy";
  }

  function fail(message, err, info) {
    var failureClass = classifyFailure(err || new Error(message), info);
    telemetry.failureClass = failureClass;
    telemetry.failureReason = message;
    log("using the proxy path (" + (failureClass || "ERROR") + "): " + message);
    state = "failed";
    if (failureClass === "SDB_APP_LOCK") {
      // Stop immediately so we never loop on a Samsung App Lock PIN prompt.
      failedAttempts = MAX_FAILED_ATTEMPTS;
    } else {
      failedAttempts += 1;
    }
    var currentSettings = deps.readSettings();
    if (
      resolveMode(currentSettings) === "auto" &&
      failureClass &&
      AUTO_FALLBACK_PERSIST_REASONS[failureClass] &&
      typeof deps.setAutoFallback === "function"
    ) {
      deps.setAutoFallback(failureClass, currentSettings.revision);
    }
    serveProxyOnce = true;
    reason = message;
    clearLaunch();
    publish();
    if (pendingSession) {
      var stale = pendingSession;
      pendingSession = null;
      stale.close();
    }
  }

  function waitForExit() {
    var started = deps.now();
    var sawRunning = false;
    var hasExplicitDelay = typeof deps.postCloseDelayMs === "number";
    (function poll() {
      deps.appRunning(deps.appId(), function (err, running) {
        if (err || !running) {
          if (postCloseDelayMs > 0 && (sawRunning || hasExplicitDelay)) {
            return scheduleNext(launchDebug, postCloseDelayMs);
          }
          return launchDebug();
        }
        sawRunning = true;
        if (deps.now() - started >= EXIT_WAIT_MS) return fail("the app did not exit");
        scheduleNext(poll, EXIT_POLL_MS);
      });
    })();
  }

  function launchDebug() {
    state = "launching";
    publish();
    log("the app is closed; asking the TV for a debug launch");
    saveLaunch(0);
    var appId = deps.appId();
    var sdbStarted = deps.now();
    deps.debugLaunch(appId, function (err, port, meta) {
      telemetry.sdbLatencyMs = (meta && typeof meta.latencyMs === "number")
        ? meta.latencyMs
        : (deps.now() - sdbStarted);
      telemetry.sdbProtocol = (meta && meta.protocol) || null;
      if (err) {
        deps.launchNormal(appId);
        return fail("debug launch: " + err.message, err);
      }
      telemetry.debugPort = port;
      saveLaunch(port);
      log("debug port " + port + " after " + telemetry.sdbLatencyMs + " ms; connecting");
      state = "attaching";
      publish();
      attachUntil(port, deps.now() + ATTACH_DEADLINE_MS, 0);
    });
  }

  // Tries 127.0.0.1 first, then the device IP, with bounded backoff until the deadline.
  function attachUntil(port, until, attempt) {
    var hosts = ["127.0.0.1"];
    if (deviceIp && deviceIp !== "127.0.0.1") hosts.push(deviceIp);
    var host = hosts[attempt % hosts.length];
    deps.attach({ host: host, port: port }, function (err, session) {
      if (!err) {
        telemetry.retries = attempt;
        return setUpSession(session, port);
      }
      if (deps.now() >= until) {
        telemetry.retries = attempt;
        return fail("attach on port " + port + " failed: " + err.message, err);
      }
      var delay = Math.min(ATTACH_RETRY_MS + Math.floor(attempt / 2) * 50, ATTACH_RETRY_MAX_MS);
      scheduleNext(function () { attachUntil(port, until, attempt + 1); }, delay);
    });
  }

  function buildSourceForSession(session) {
    var major = session && session.browserVersion ? session.browserVersion.chromiumMajor : 0;
    var early = deps.readBundle("early.js");
    var picked = readUserScriptBundle(deps.readBundle, major);
    telemetry.bundle = picked.name;
    return buildInjectedSource(early, picked.text);
  }

  // Installs post-navigation watchers on real CDP sessions (those exposing onEvent /
  // addEventListener) so SPA reloads or execution context swaps automatically re-inject
  // without double-injecting.
  function installReinjectionWatchers(session) {
    var listen = typeof session.addEventListener === "function"
      ? session.addEventListener
      : (typeof session.onEvent === "function" ? session.onEvent : null);
    if (!listen) return;

    var reinjecting = false;
    function verifyOrInject() {
      if (session.closed || reinjecting || !lastSource) return;
      reinjecting = true;
      cdp.probeInjectionState(session, function (probeErr, info) {
        if (probeErr) {
          reinjecting = false;
          return;
        }
        if (info && info.injected) {
          telemetry.verified = true;
          reinjecting = false;
          return;
        }
        session.send("Runtime.evaluate", { expression: lastSource, returnByValue: false }, function (evalErr) {
          reinjecting = false;
          if (!evalErr) {
            telemetry.reinjectionCount += 1;
            telemetry.immediateInjected = true;
            cdp.probeInjectionState(session, function (vErr, vInfo) {
              if (!vErr && vInfo && vInfo.injected) telemetry.verified = true;
            });
          }
        });
      });
    }

    listen(function (method, params) {
      if (session.closed) return;
      if (method === "Page.frameNavigated") {
        if (params && params.frame && params.frame.parentId) return;
        verifyOrInject();
      } else if (method === "Runtime.executionContextCreated") {
        var ctx = params && params.context;
        var aux = ctx && ctx.auxData;
        if (aux && aux.isDefault === false) return;
        verifyOrInject();
      } else if (method === "Target.attachedToTarget") {
        verifyOrInject();
      }
    });

    // Enable Runtime domain best-effort so executionContextCreated events flow.
    session.send("Runtime.enable", {}, function () {});
  }

  // Called when the proxy's bundles change (an update applied, or a newer bundle
  // cached). The page is not reloaded here. The next page load gets the new code.
  function refreshScripts() {
    var session = attachedSession;
    if (!session || session.closed) return;
    var source;
    try {
      source = buildSourceForSession(session);
    } catch (err) {
      return log("bundles not refreshed: " + err.message);
    }
    lastSource = source;
    var addMethod = scriptMethod === "Page.addScriptToEvaluateOnLoad"
      ? "Page.addScriptToEvaluateOnLoad"
      : "Page.addScriptToEvaluateOnNewDocument";
    var removeMethod = scriptMethod === "Page.addScriptToEvaluateOnLoad"
      ? "Page.removeScriptToEvaluateOnLoad"
      : "Page.removeScriptToEvaluateOnNewDocument";
    var addParams = addMethod === "Page.addScriptToEvaluateOnLoad"
      ? { scriptSource: source }
      : { source: source };

    function add() {
      session.send(addMethod, addParams, function (err, result) {
        if (err) return log("bundles not refreshed: " + err.message);
        scriptId = (result && result.identifier) || null;
        log("bundles refreshed for the next page load");
      });
    }
    if (!scriptId) return add();
    session.send(removeMethod, { identifier: scriptId }, function () {
      scriptId = null;
      add();
    });
  }

  function runPostNavHealthPing(session, source) {
    var hpCfg = deps.healthPing;
    if (hpCfg === false) return;
    var isRealSession = typeof session.addEventListener === "function" || typeof session.onEvent === "function";
    if (!hpCfg && !isRealSession) return;
    var pingOpts = typeof hpCfg === "object" && hpCfg ? {
      maxAttempts: hpCfg.maxAttempts,
      intervalMs: hpCfg.intervalMs,
      initialDelayMs: hpCfg.initialDelayMs,
      retrySource: source,
      schedule: function (fn, ms) { return scheduleNext(fn, ms); },
    } : {
      maxAttempts: cdp.HEALTH_PING_ATTEMPTS,
      intervalMs: cdp.HEALTH_PING_INTERVAL_MS,
      initialDelayMs: 3000,
      retrySource: source,
      schedule: function (fn, ms) { return scheduleNext(fn, ms); },
    };

    cdp.verifyModsLoaded(session, pingOpts, function (pingErr, pingRes) {
      if (stopped || attachedSession !== session) return;
      if (pingRes) {
        telemetry.healthPingAttempts = pingRes.attempts || 0;
        telemetry.healthPingRetried = !!pingRes.retriedInjection;
      }
      if (!pingErr && pingRes && pingRes.loaded) {
        telemetry.verified = true;
        publish();
        log("mods health ping passed (attempts=" + telemetry.healthPingAttempts + (telemetry.healthPingRetried ? ", retried=true" : "") + ")");
        return;
      }
      log("mods health ping failed; redirecting page to proxy fallback");
      attachedSession = null;
      pendingSession = session;
      session.send("Page.navigate", { url: fallbackUrl(args, currentUrlOpts()) }, function () {
        fail((pingErr && pingErr.message) || "mods health ping failed", pingErr);
      });
    });
  }

  function setUpSession(session, port) {
    pendingSession = session;
    if (session && session.browserVersion) {
      telemetry.chromiumVersion = session.browserVersion.browser || null;
      telemetry.chromiumMajor = session.browserVersion.chromiumMajor || null;
    }
    var source;
    try {
      source = buildSourceForSession(session);
    } catch (err) {
      return fail("bundles unreadable: " + err.message, err);
    }
    lastSource = source;

    session.send("Page.enable", {}, function (err) {
      if (err) return fail("Page.enable: " + err.message, err);
      // The proxy strips YouTube's CSP. Without the bypass, the eval of the bundles
      // would be refused.
      session.send("Page.setBypassCSP", { enabled: true }, function (cspErr) {
        if (cspErr) {
          if (cdp.isMethodNotFoundError(cspErr)) {
            log("Page.setBypassCSP not supported on this Chromium build; continuing without CSP bypass");
          } else {
            return fail("Page.setBypassCSP: " + cspErr.message, cspErr);
          }
        }
        cdp.registerPersistentScript(session, source, function (regErr, reg) {
          if (regErr) {
            return fail("Page.addScriptToEvaluateOnNewDocument: " + regErr.message, regErr);
          }
          scriptId = reg.identifier;
          scriptMethod = reg.method;
          telemetry.method = reg.method;

          session.send("Page.navigate", { url: youtubeUrl(args, currentUrlOpts()) }, function (navErr, navResult) {
            if (!navErr && navResult && navResult.errorText) {
              navErr = new Error(navResult.errorText);
            }
            if (navErr) {
              // Chromium has shown its error page, and index.html is gone with it. Send the
              // page to the proxy directly, so the WGT is not left on the error page.
              return session.send("Page.navigate", { url: fallbackUrl(args, currentUrlOpts()) }, function () {
                fail("Page.navigate: " + navErr.message, navErr);
              });
            }
            pendingSession = null;
            attachedSession = session;
            failedAttempts = 0;
            telemetry.failureClass = null;
            telemetry.failureReason = "";
            state = "attached";
            clearLaunch();
            publish();
            installReinjectionWatchers(session);
            session.setOnClose(function () {
              if (attachedSession !== session) return;
              attachedSession = null;
              lastSource = null;
              scriptId = null;
              if (state === "attached") state = "idle";
              publish();
              log("debugger connection closed; the next launch starts again");
            });
            log(
              "attached on port " + port +
              "; navigated to YouTube (method=" + scriptMethod +
              ", bundle=" + (telemetry.bundle || "userScript.js") +
              (telemetry.chromiumMajor ? ", chromium=" + telemetry.chromiumMajor : "") + ")"
            );
            runPostNavHealthPing(session, source);
          });
        });
      });
    });
  }

  // The user's choice on the config page. A new choice clears an earlier failure,
  // so turning the debugger on after a failed try starts a fresh attempt.
  function applySettings() {
    var settings = deps.readSettings();
    if (seenRevision !== null && settings.revision !== seenRevision && state === "failed") {
      log("launch mode changed; the earlier failure is cleared");
      failedAttempts = 0;
      state = "idle";
      reason = "";
      telemetry = emptyTelemetry();
      publish();
    }
    seenRevision = settings.revision;
    return settings;
  }

  // Lets the diagnostics page try the debugger again. Refused while a session is
  // attached, since the WGT is then running under the debugger.
  function reset() {
    if (attachedSession && !attachedSession.closed) return false;
    if (state === "failed" || state === "idle") {
      log("retry requested from the diagnostics page");
      failedAttempts = 0;
      state = "idle";
      reason = "";
      telemetry = emptyTelemetry();
      publish();
    }
    return true;
  }

  function isAttached() {
    return !!attachedSession && !attachedSession.closed;
  }

  // Developer access: runs code in the attached page.
  // The code is passed as it is, not through an eval in the page: YouTube's CSP refuses
  // that on Chromium builds without Page.setBypassCSP.
  function evaluate(code, timeoutMs, cb) {
    if (!isAttached()) return cb({ ok: false, error: "the debugger is not connected" });
    attachedSession.send("Runtime.evaluate", {
      expression: code,
      returnByValue: true,
      awaitPromise: true
    }, function (err, reply) {
      if (err) return cb({ ok: false, error: err.message });
      var result = (reply && reply.result) || {};
      var thrown = reply && reply.exceptionDetails;
      if (thrown) {
        var exception = thrown.exception || {};
        return cb({ ok: false, error: exception.description || String(exception.value || thrown.text || "error") });
      }
      var value = result.unserializableValue !== undefined ? result.unserializableValue : result.value;
      cb({ ok: true, type: result.type, json: value === undefined ? "null" : JSON.stringify(value) });
    }, timeoutMs);
  }

  function status() {
    return {
      state: state,
      reason: reason,
      deviceIp: deviceIp,
      telemetry: cloneTelemetry(telemetry),
    };
  }

  // respond(body) is called once per request. Off by default: the proxy path is
  // answered at once, and the WGT never exits.
  function next(rawArgs, respond, ctx) {
    if (!args && rawArgs) args = sanitizeArgs(rawArgs);
    if (ctx && typeof ctx === "object") {
      if (!launchHash && ctx.hash) launchHash = sanitizeHash(ctx.hash);
      if (ctx.origin || ctx.token || ctx.controlHost) {
        launchCtx = {
          origin: ctx.origin || null,
          token: ctx.token || null,
          controlHost: ctx.controlHost || null,
        };
      }
    }
    var settings = applySettings();
    var mode = resolveMode(settings);
    if (state === "attached" && attachedSession && attachedSession.closed) {
      attachedSession = null;
      state = "idle";
      publish();
    }
    if (!deps.supported()) {
      return respond({ action: "proxy", mode: "proxy", state: state, reason: "not a Tizen TV" });
    }
    if (mode === "proxy") {
      return respond({ action: "proxy", mode: "proxy", state: state, reason: "" });
    }
    if (mode === "auto") {
      var fb = settings.autoFallback;
      if (fb && fb.revision === settings.revision && fb.reason) {
        return respond({ action: "proxy", mode: "auto", state: state, reason: fb.reason, autoFallback: fb });
      }
    }
    if (state === "failed" && serveProxyOnce) {
      serveProxyOnce = false;
    } else if (state === "failed" && failedAttempts < MAX_FAILED_ATTEMPTS) {
      log("retrying the debugger launch (failure " + failedAttempts + " of " + MAX_FAILED_ATTEMPTS + ")");
      state = "idle";
      publish();
    }
    if (state === "idle" && resumeLaunch()) {
      return respond({ action: ACTIONS[state] || "proxy", mode: mode, state: state, reason: reason });
    }
    if (state === "idle") {
      state = "checking";
      telemetry = emptyTelemetry();
      publish();
      deps.checkDeveloperMode(function (err, info) {
        var devModeOn = info && String(info.developerMode) === "1";
        var devIp = info ? String(info.developerIP || "").trim() : "";
        var tvIp = info ? String(info.ip || "").trim() : "";
        var devIpLocal = devIp === "127.0.0.1" || devIp === "1.0.0.127" || (!!tvIp && devIp === tvIp);
        if (mode === "auto") {
          if (err || !info || !info.ok || !devModeOn || !devIpLocal) {
            var autoReason = developerModeMessage(err, info);
            // Do not persist autoFallback for transient DEV_MODE_OFF / DEV_IP_MISMATCH
            // so Auto self-heals when the user enables Developer Mode / 127.0.0.1.
            state = "idle";
            reason = autoReason;
            telemetry.failureClass = classifyFailure(err || new Error(autoReason), info);
            telemetry.failureReason = autoReason;
            publish();
            return respond({ action: "proxy", mode: "auto", state: state, reason: autoReason });
          }
        } else if (err || !info || !info.ok) {
          fail(developerModeMessage(err, info), err, info);
          return respond({ action: "proxy", mode: mode, state: state, reason: reason });
        }
        // One line per step: when a launch gets stuck, the last line tells where.
        log("developer mode is on; closing the app to start it under the debugger");
        deviceIp = info.ip || null;
        developerIp = info.developerIP || null;
        state = "exiting";
        publish();
        waitForExit();
        respond({ action: "exit", mode: mode, state: state });
      });
      return;
    }
    respond({ action: ACTIONS[state] || "proxy", mode: mode, state: state, reason: reason });
  }

  publish();
  return {
    next: next,
    reset: reset,
    stop: stop,
    status: status,
    refreshScripts: refreshScripts,
    isAttached: isAttached,
    evaluate: evaluate,
    getState: function () { return state; },
    getTelemetry: function () { return cloneTelemetry(telemetry); },
  };
}

function isTizen3() {
  try {
    var version = String(tizen.systeminfo.getCapability("http://tizen.org/feature/platform.version"));
    return version.indexOf("3.0") === 0;
  } catch (e) {
    return false;
  }
}

function defaultDeps(readBundle) {
  var lastDevInfo = null;
  return {
    supported: function () {
      return CDP_ENABLED && typeof tizen !== "undefined";
    },
    appId: function () {
      try {
        return tizen.application.getAppInfo().packageId + APP_SUFFIX;
      } catch (e) {
        return DEFAULT_APP_ID;
      }
    },
    appRunning: function (appId, cb) {
      try {
        tizen.application.getAppsContext(function (list) {
          cb(null, list.some(function (entry) { return entry.appId === appId; }));
        });
      } catch (e) {
        cb(e, false);
      }
    },
    debugLaunch: function (appId, cb) {
      var sdbHost = "127.0.0.1";
      if (lastDevInfo && lastDevInfo.ip && lastDevInfo.developerIP === lastDevInfo.ip) {
        sdbHost = lastDevInfo.ip;
      }
      sdb.debugLaunch(appId, {
        tizen3: isTizen3(),
        host: sdbHost,
        protocol: "auto",
        retries: 1,
        killIfRunning: true,
        postCloseDelayMs: POST_CLOSE_DELAY_MS,
      }, cb);
    },
    checkDeveloperMode: function (cb) {
      sdb.checkDeveloperMode(function (err, info) {
        lastDevInfo = info || null;
        cb(err, info);
      });
    },
    attach: function (options, cb) {
      cdp.attach(options, cb);
    },
    launchNormal: function (appId) {
      try {
        tizen.application.launch(appId, function () {}, function () {});
      } catch (e) {
        log("normal relaunch failed: " + e.message);
      }
    },
    readBundle: readBundle,
    readSettings: function () { return launchSettings.read(); },
    setAutoFallback: launchSettings.setAutoFallback,
    clearAutoFallback: launchSettings.clearAutoFallback,
    saveLaunch: launchSettings.saveLaunch,
    loadLaunch: launchSettings.loadLaunch,
    schedule: function (fn, ms) {
      var t = setTimeout(fn, ms);
      if (t && typeof t.unref === "function") t.unref();
      return t;
    },
    now: function () { return Date.now(); },
    postCloseDelayMs: POST_CLOSE_DELAY_MS,
  };
}

// Adds the launch routes to the content proxy. Must be mounted before the
// catch-all route.
function mountRoutes(app, readBundle) {
  var launcher = createLauncher(defaultDeps(readBundle));
  devAccess.setLauncher(launcher);
  app.get("/axotube/launch/next", function (req, res) {
    // The app asks this at each start, and never while YouTube is open.
    devAccess.turnOff("the app was started");
    var rawHost = String((req.headers && req.headers.host) || "").trim();
    var ctx = { hash: String(req.query.hash || "") };
    if (rawHost && !/[\r\n\s]/.test(rawHost)) {
      var hostOnly = rawHost.replace(/^\[/, "").replace(/\](?::\d+)?$/, "").replace(/:\d+$/, "").toLowerCase();
      if (hostOnly && hostOnly !== "localhost" && hostOnly !== "127.0.0.1" && hostOnly !== "::1") {
        ctx.origin = "http://" + rawHost;
        ctx.controlHost = hostOnly;
      }
    }
    var reqToken = String(
      (req.query && req.query._axotube_token) ||
      (req.headers && req.headers["x-axotube-token"]) ||
      ""
    ).trim();
    if (reqToken) ctx.token = reqToken;
    launcher.next(String(req.query.args || ""), function (body) {
      res.json(body);
    }, ctx);
  });
  app.post("/axotube/launch/reset", function (req, res) {
    var ok = launcher.reset();
    res.status(ok ? 200 : 409).json({ ok: ok, state: launcher.status().state });
  });
  return launcher;
}

module.exports = {
  mountRoutes: mountRoutes,
  createLauncher: createLauncher,
  buildInjectedSource: buildInjectedSource,
  readUserScriptBundle: readUserScriptBundle,
  classifyFailure: classifyFailure,
  sanitizeArgs: sanitizeArgs,
  sanitizeHash: sanitizeHash,
  youtubeUrl: youtubeUrl,
  fallbackUrl: fallbackUrl,
  PROXY_URL: PROXY_URL,
  POST_CLOSE_DELAY_MS: POST_CLOSE_DELAY_MS,
  developerModeMessage: developerModeMessage,
  setTestOverrides: setTestOverrides,
};
