import { getServiceUrl, getProxyUrl } from "./runtimeState.js";
// On-demand CSP-safe chunk loader for AxoTube (ES5-safe).

import { isWebOS } from "../shared/webos.js";
import AXOTUBE_VERSION from "../version.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";
import { showToast } from "../ui/ytUI.js";
import { t } from "../translations/t.js";

import { scheduleTimeout } from "../shared/scheduler.js";
var CHUNK_NAME_RE = /^[a-z0-9-]+$/;
var DEFAULT_TIMEOUT_MS = 10000;
var inFlight = {};
var warnedCdnFallback = false;
var cachedTrustedTypesPolicy = null;
var cachedTrustedTypesHost = null;
var trustedTypesPolicyAttempted = false;

function captureBootScriptSrc() {
  try {
    if (typeof document !== "undefined" && document) {
      if (document.currentScript && typeof document.currentScript.src === "string" && document.currentScript.src) {
        return document.currentScript.src;
      }
      if (typeof document.getElementsByTagName === "function") {
        var scripts = document.getElementsByTagName("script");
        for (var i = scripts.length - 1; i >= 0; i--) {
          var s = scripts[i];
          var src = s && typeof s.src === "string" ? s.src : "";
          if (src && /\/userScript(?:\.(?:legacy|modern))?\.js(?:[?#]|$)/i.test(src)) {
            return src;
          }
        }
      }
    }
  } catch (e) {}
  return "";
}

var BOOT_SCRIPT_SRC = captureBootScriptSrc();

function trimTrailingSlashes(str) {
  return String(str || "").replace(/\/+$/, "");
}

function dirOfScriptUrl(scriptSrc) {
  if (typeof scriptSrc !== "string" || !scriptSrc) return "";
  var clean = scriptSrc.split("#")[0].split("?")[0];
  var lastSlash = clean.lastIndexOf("/");
  if (lastSlash <= 0) return "";
  return clean.slice(0, lastSlash);
}

function cdnChunksBase(version) {
  var ver = version || AXOTUBE_VERSION || "latest";
  return "https://cdn.jsdelivr.net/npm/axotube@" + ver + "/dist/chunks";
}

function isLocalhostHost(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1";
}

function getElNonce(el) {
  if (!el) return "";
  return (
    (typeof el.nonce === "string" && el.nonce) ||
    (typeof el.getAttribute === "function" && el.getAttribute("nonce")) ||
    ""
  );
}

function readScriptNonce(doc) {
  if (!doc) return "";
  try {
    return (
      getElNonce(doc.currentScript) ||
      (typeof doc.querySelector === "function" ? getElNonce(doc.querySelector("script[nonce]")) : "")
    );
  } catch (e) {}
  return "";
}

function notifyCdnFallbackOnce(url, opts) {
  if (warnedCdnFallback || (opts && opts.silentFallback)) return;
  warnedCdnFallback = true;
  var msg = "Chunk CDN fallback: " + url;
  if (typeof reportNonFatal === "function") {
    try { reportNonFatal("chunks:cdnFallback", new Error(msg)); } catch (e) {}
  }
  try {
    if (typeof console !== "undefined" && console && console.warn) console.warn("[AxoTube:chunkLoader] " + msg);
  } catch (e) {}
}

function toTrustedScriptUrl(url, win) {
  var tt = null;
  try {
    tt =
      (win && win.trustedTypes) ||
      (typeof window !== "undefined" && window ? window.trustedTypes : null);
  } catch (e) {}
  if (!tt) return url;

  if (cachedTrustedTypesHost !== tt) {
    cachedTrustedTypesHost = tt;
    cachedTrustedTypesPolicy = null;
    trustedTypesPolicyAttempted = false;
  }

  if (!trustedTypesPolicyAttempted) {
    trustedTypesPolicyAttempted = true;
    if (typeof tt.createPolicy === "function") {
      try {
        cachedTrustedTypesPolicy = tt.createPolicy("axotube-chunk-loader", {
          createScriptURL: function (u) {
            return u;
          },
        });
      } catch (e) {
        cachedTrustedTypesPolicy = null;
      }
    }
  }

  if (cachedTrustedTypesPolicy && typeof cachedTrustedTypesPolicy.createScriptURL === "function") {
    try {
      return cachedTrustedTypesPolicy.createScriptURL(url);
    } catch (e) {}
  }

  if (tt.defaultPolicy && typeof tt.defaultPolicy.createScriptURL === "function") {
    try {
      return tt.defaultPolicy.createScriptURL(url);
    } catch (e) {}
  }

  return url;
}

function isTypeError(err) {
  if (!err) return false;
  if (err instanceof TypeError) return true;
  return err.name === "TypeError";
}

function loadChunkViaFetchEval(url, name, win, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var fetchFn =
      win && typeof win.fetch === "function"
        ? function (u) { return win.fetch(u); }
        : typeof fetch === "function"
          ? fetch
          : null;
    if (!fetchFn) {
      reject(new Error("Fetch unavailable for Trusted Types fallback: " + name));
      return;
    }

    var settled = false;
    var timer = null;

    function clearTimer() {
      if (timer !== null) {
        timer();
        timer = null;
      }
    }

    function fail(err) {
      if (settled) return;
      settled = true;
      clearTimer();
      reject(err);
    }

    timer = scheduleTimeout(function () {
      fail(new Error("Timed out loading chunk: " + name + " (" + url + ")"));
    }, timeoutMs);

    try {
      Promise.resolve(fetchFn(url))
        .then(function (res) {
          if (settled) return null;
          if (!res || res.ok === false) {
            throw new Error(
              "Failed to fetch chunk script: " + url + (res && res.status ? " (" + res.status + ")" : ""),
            );
          }
          if (typeof res.text !== "function") {
            throw new Error("Invalid fetch response for chunk: " + name);
          }
          return res.text();
        })
        .then(function (code) {
          if (settled) return;
          if (typeof code !== "string") {
            fail(new Error("Empty chunk source: " + name));
            return;
          }
          try {
            (0, eval)(code);
          } catch (evalErr) {
            try {
              new Function(code)();
            } catch (fnErr) {
              fail(evalErr || fnErr);
              return;
            }
          }
          var registered = getLoadedChunk(name, win);
          if (registered) {
            settled = true;
            clearTimer();
            resolve(registered);
          } else {
            fail(new Error("Chunk script loaded but did not register exports: " + name));
          }
        })
        .catch(function (err) {
          fail(err);
        });
    } catch (e) {
      fail(e);
    }
  });
}

export function resolveChunkBaseUrls(opts) {
  var o = opts || {};
  var win = o.window !== undefined ? o.window : typeof window !== "undefined" ? window : null;
  var doc =
    o.document !== undefined
      ? o.document
      : win && win.document
        ? win.document
        : typeof document !== "undefined"
          ? document
          : null;
  var webos =
    typeof o.isWebOS === "function"
      ? !!o.isWebOS()
      : o.isWebOS !== undefined
        ? !!o.isWebOS
        : typeof isWebOS === "function"
          ? !!isWebOS()
          : false;
  var version = o.version || AXOTUBE_VERSION;

  // 1. Explicit override via window.__AXOTUBE_CHUNK_BASE__
  if (win && typeof win.__AXOTUBE_CHUNK_BASE__ === "string" && win.__AXOTUBE_CHUNK_BASE__.trim()) {
    return [trimTrailingSlashes(win.__AXOTUBE_CHUNK_BASE__.trim())];
  }

  // 2. Same directory as the <script> tag that loaded userScript*.js
  var scriptSrc = "";
  if (typeof o.scriptSrc === "string" && o.scriptSrc) {
    scriptSrc = o.scriptSrc;
  } else if (doc && doc.currentScript && typeof doc.currentScript.src === "string" && doc.currentScript.src) {
    scriptSrc = doc.currentScript.src;
  } else if (BOOT_SCRIPT_SRC) {
    scriptSrc = BOOT_SCRIPT_SRC;
  }
  if (scriptSrc && /^https?:\/\//i.test(scriptSrc)) {
    var dir = dirOfScriptUrl(scriptSrc);
    if (dir) {
      // A chunk that loads another chunk has its own copy of this loader: it is in the folder already.
      return [/\/chunks$/.test(dir) ? dir : trimTrailingSlashes(dir) + "/chunks"];
    }
  }

  // 3. On localhost / 127.0.0.1 proxy origin -> /axotube/chunks
  var loc = win && win.location ? win.location : null;
  if (loc && isLocalhostHost(loc.hostname)) {
    var origin =
      typeof loc.origin === "string" && loc.origin && loc.origin !== "null"
        ? trimTrailingSlashes(loc.origin)
        : loc.protocol && loc.host
          ? trimTrailingSlashes(loc.protocol + "//" + loc.host)
          : "";
    return [origin ? origin + "/axotube/chunks" : "/axotube/chunks"];
  }

  // 4. On LG webOS -> local companion service with jsDelivr CDN fallback
  if (webos) {
    var svcBase =
      (typeof getServiceUrl === "function" && getServiceUrl(win))
        ? trimTrailingSlashes(String(getServiceUrl(win)).trim())
        : "http://127.0.0.1:8090";
    return [svcBase + "/chunks", cdnChunksBase(version)];
  }

  // 5. Under the debugger the page is on www.youtube.com, but the launcher tells it where the
  // TV's own proxy is. Its chunks belong to the injected bundle; the CDN has the published build.
  var proxyBase =
    typeof getProxyUrl === "function" ? trimTrailingSlashes(String(getProxyUrl(win) || "").trim()) : "";
  if (proxyBase) {
    return [proxyBase + "/axotube/chunks", cdnChunksBase(version)];
  }

  // 6. Generic fallback -> jsDelivr CDN (emit one-time diagnostic warning)
  var cdnUrl = cdnChunksBase(version);
  notifyCdnFallbackOnce(cdnUrl, o);
  return [cdnUrl];
}

export function resolveChunkBaseUrl(opts) {
  var urls = resolveChunkBaseUrls(opts);
  return urls[0] || "";
}

export function getLoadedChunk(name, winOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  if (!win || !win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    return null;
  }
  return win.__AXOTUBE_CHUNKS__[name] || null;
}

export function registerChunk(name, exportsObj, winOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  if (!win) return exportsObj;
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  win.__AXOTUBE_CHUNKS__[name] = exportsObj;
  return exportsObj;
}

function removeScriptTag(el) {
  if (el && el.parentNode && typeof el.parentNode.removeChild === "function") {
    try {
      el.parentNode.removeChild(el);
    } catch (e) {}
  }
}

function loadScriptFromUrl(url, name, win, doc, timeoutMs) {
  return new Promise(function (resolve, reject) {
    if (!doc || typeof doc.createElement !== "function") {
      reject(new Error("Document unavailable to load chunk: " + name));
      return;
    }
    var host = doc.head || doc.documentElement || doc.body;
    if (!host || typeof host.appendChild !== "function") {
      reject(new Error("No DOM mount point available for chunk: " + name));
      return;
    }

    var settled = false;
    var timer = null;
    var script = doc.createElement("script");
    script.async = true;
    script.type = "text/javascript";
    var pageNonce = readScriptNonce(doc);
    if (pageNonce) {
      try {
        if (typeof script.setAttribute === "function") {
          script.setAttribute("nonce", pageNonce);
        }
        script.nonce = pageNonce;
      } catch (e) {}
    }
    if (typeof script.setAttribute === "function") {
      script.setAttribute("data-axotube-chunk", name);
    }

    function cleanup(removeNode) {
      if (timer !== null) {
        timer();
        timer = null;
      }
      script.onload = null;
      script.onerror = null;
      if (removeNode) removeScriptTag(script);
    }

    function fail(err) {
      if (settled) return;
      settled = true;
      cleanup(true);
      reject(err);
    }

    script.onload = function () {
      if (settled) return;
      var registered = getLoadedChunk(name, win);
      if (registered) {
        settled = true;
        cleanup(false);
        resolve(registered);
      } else {
        fail(new Error("Chunk script loaded but did not register exports: " + name));
      }
    };

    script.onerror = function () {
      fail(new Error("Failed to load chunk script: " + url));
    };

    timer = scheduleTimeout(function () {
      fail(new Error("Timed out loading chunk: " + name + " (" + url + ")"));
    }, timeoutMs);

    var trustedUrl = toTrustedScriptUrl(url, win);
    try {
      script.src = trustedUrl;
    } catch (srcErr) {
      if (isTypeError(srcErr)) {
        cleanup(true);
        loadChunkViaFetchEval(url, name, win, timeoutMs).then(
          function (mod) {
            if (settled) return;
            settled = true;
            resolve(mod);
          },
          function (evalErr) {
            fail(evalErr || srcErr);
          },
        );
        return;
      }
      fail(srcErr);
      return;
    }

    try {
      host.appendChild(script);
    } catch (e) {
      fail(e);
    }
  });
}

export function loadChunk(name, opts) {
  var o = opts || {};
  var win = o.window !== undefined ? o.window : typeof window !== "undefined" ? window : null;
  var doc =
    o.document !== undefined
      ? o.document
      : win && win.document
        ? win.document
        : typeof document !== "undefined"
          ? document
          : null;

  if (typeof name !== "string" || !CHUNK_NAME_RE.test(name)) {
    return Promise.reject(new Error("Invalid chunk name: " + String(name)));
  }

  var existing = getLoadedChunk(name, win);
  if (existing) {
    return Promise.resolve(existing);
  }

  if (inFlight[name]) {
    return inFlight[name];
  }

  var timeoutMs =
    typeof o.timeoutMs === "number" && isFinite(o.timeoutMs) && o.timeoutMs > 0
      ? o.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  var baseUrls = resolveChunkBaseUrls(o);
  if (!baseUrls || !baseUrls.length) {
    return Promise.reject(new Error("No chunk base URL available for chunk: " + name));
  }

  var errors = [];
  var attempt = function (index) {
    var base = baseUrls[index];
    if (!base) {
      if (index + 1 < baseUrls.length) return attempt(index + 1);
      return Promise.reject(new Error("Empty chunk base URL for chunk: " + name));
    }
    var url = trimTrailingSlashes(base) + "/" + name + ".js";
    return loadScriptFromUrl(url, name, win, doc, timeoutMs).catch(function (err) {
      errors.push(err && err.message ? err.message : String(err));
      if (index + 1 < baseUrls.length) {
        notifyCdnFallbackOnce(baseUrls[index + 1], o);
        return attempt(index + 1);
      }
      if (errors.length > 1) {
        throw new Error(
          "All chunk sources failed for " + name + ": " + errors.join(" | "),
        );
      }
      throw err;
    });
  };

  var promise = attempt(0).then(
    function (mod) {
      delete inFlight[name];
      return mod;
    },
    function (err) {
      delete inFlight[name];
      throw err;
    },
  );

  inFlight[name] = promise;
  return promise;
}

var prewarmCancelled = false;
var prewarmDelayTimer = null;
var prewarmIdleHandle = null;
var prewarmIdleIsRic = false;
var prewarmIdleWin = null;
var prewarmGeneration = 0;

export function cancelIdlePrewarm() {
  prewarmCancelled = true;
  prewarmGeneration += 1;
  if (prewarmDelayTimer !== null) {
    prewarmDelayTimer();
    prewarmDelayTimer = null;
  }
  if (prewarmIdleHandle !== null) {
    if (
      prewarmIdleIsRic &&
      prewarmIdleWin &&
      typeof prewarmIdleWin.cancelIdleCallback === "function"
    ) {
      try {
        prewarmIdleWin.cancelIdleCallback(prewarmIdleHandle);
      } catch (e) {}
    } else {
      prewarmIdleHandle();
    }
    prewarmIdleHandle = null;
    prewarmIdleIsRic = false;
    prewarmIdleWin = null;
  }
}

export function scheduleIdlePrewarm(chunkNames, delayMs, opts) {
  cancelIdlePrewarm();
  prewarmCancelled = false;
  var gen = ++prewarmGeneration;
  var names = Array.isArray(chunkNames) ? chunkNames.slice() : ["watch", "settings"];
  var delay = typeof delayMs === "number" && isFinite(delayMs) && delayMs >= 0 ? delayMs : 6000;
  var o = opts || {};
  var win = o.window !== undefined ? o.window : typeof window !== "undefined" ? window : null;
  var idx = 0;

  function scheduleIdleStep(fn) {
    if (prewarmCancelled || gen !== prewarmGeneration) return;
    if (win && typeof win.requestIdleCallback === "function") {
      prewarmIdleIsRic = true;
      prewarmIdleWin = win;
      prewarmIdleHandle = win.requestIdleCallback(
        function () {
          prewarmIdleHandle = null;
          prewarmIdleIsRic = false;
          prewarmIdleWin = null;
          if (!prewarmCancelled && gen === prewarmGeneration) fn();
        },
        { timeout: 2000 },
      );
    } else {
      prewarmIdleIsRic = false;
      prewarmIdleWin = null;
      prewarmIdleHandle = scheduleTimeout(function () {
        prewarmIdleHandle = null;
        if (!prewarmCancelled && gen === prewarmGeneration) fn();
      }, 0);
    }
  }

  function pumpNext() {
    if (prewarmCancelled || gen !== prewarmGeneration) return;
    while (idx < names.length) {
      var name = names[idx++];
      if (typeof name !== "string" || !CHUNK_NAME_RE.test(name)) continue;
      if (getLoadedChunk(name, win)) continue;
      if (inFlight[name]) continue;
      var next = function () {
        if (!prewarmCancelled && gen === prewarmGeneration && idx < names.length) scheduleIdleStep(pumpNext);
      };
      try {
        loadChunk(name, o).then(next, next);
      } catch (e) {
        next();
      }
      return;
    }
  }

  prewarmDelayTimer = scheduleTimeout(function () {
    prewarmDelayTimer = null;
    if (prewarmCancelled || gen !== prewarmGeneration) return;
    scheduleIdleStep(pumpNext);
  }, delay);

  return cancelIdlePrewarm;
}

export function handleChunkError(chunkName, err, options) {
  var name = chunkName ? String(chunkName) : "unknown";
  var tag = name.indexOf("chunks:") === 0 ? name : "chunks:" + name;
  if (typeof reportNonFatal === "function") {
    reportNonFatal(tag, err);
  }
  try {
    console.warn("[AxoTube:" + name + "] Failed to load chunk:", err);
  } catch (e) {}
  if (options && options.notifyUser && typeof showToast === "function") {
    try {
      var msg = typeof t === "function" ? t("toasts.featureLoadFailed") : "Could not load this feature. Try reloading AxoTube.";
      showToast(typeof t === "function" ? t("app.name") : "AxoTube", msg, null);
    } catch (e2) {}
  }
}

export function _resetChunkLoaderForTests() {
  cancelIdlePrewarm();
  inFlight = {};
  warnedCdnFallback = false;
  cachedTrustedTypesPolicy = null;
  cachedTrustedTypesHost = null;
  trustedTypesPolicyAttempted = false;
}
