import { getServiceUrl } from "./runtimeState.js";
// On-Demand Chunk Loader for AxoTube.
// Loads optional heavy feature chunks via <script async src="..."> (zero eval(),
// CSP-friendly) with caching, concurrent call deduplication, timeout/retry cleanup,
// and automatic base-URL resolution across Tizen proxy, webOS service, Android, and CDN.
// Strictly ES5-safe (Chromium 38-47 / Tizen 4 compatible).

import { isWebOS } from "../shared/webos.js";
import AXOTUBE_VERSION from "../version.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";

import { scheduleTimeout } from "../shared/scheduler.js";
var CHUNK_NAME_RE = /^[a-z0-9-]+$/;
var DEFAULT_TIMEOUT_MS = 10000;
var inFlight = {};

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
      return [trimTrailingSlashes(dir) + "/chunks"];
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

  // 5. Generic fallback -> jsDelivr CDN
  return [cdnChunksBase(version)];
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

    script.src = url;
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

  var attempt = function (index) {
    var base = baseUrls[index];
    var url = trimTrailingSlashes(base) + "/" + name + ".js";
    return loadScriptFromUrl(url, name, win, doc, timeoutMs).catch(function (err) {
      if (index + 1 < baseUrls.length) {
        return attempt(index + 1);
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
      try {
        loadChunk(name, o).then(
          function () {
            if (!prewarmCancelled && gen === prewarmGeneration && idx < names.length) {
              scheduleIdleStep(pumpNext);
            }
          },
          function () {
            if (!prewarmCancelled && gen === prewarmGeneration && idx < names.length) {
              scheduleIdleStep(pumpNext);
            }
          },
        );
      } catch (e) {
        if (!prewarmCancelled && gen === prewarmGeneration && idx < names.length) {
          scheduleIdleStep(pumpNext);
        }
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

export function handleChunkError(chunkName, err) {
  var name = chunkName ? String(chunkName) : "unknown";
  var tag = name.indexOf("chunks:") === 0 ? name : "chunks:" + name;
  if (typeof reportNonFatal === "function") {
    reportNonFatal(tag, err);
  }
  try {
    console.warn("[AxoTube:" + name + "] Failed to load chunk:", err);
  } catch (e) {}
}

export function _resetChunkLoaderForTests() {
  cancelIdlePrewarm();
  inFlight = {};
}
