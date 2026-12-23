import { debugLogsOn } from "../../shared/debugLog.js";
import { isWebOS, getWebOSVersion } from "../../shared/webos.js";

// Blocks YouTube's /wake_cast_core request on LG webOS 25+ TVs.
// Ported from youtube-webos (webosbrew/youtube-webos#343).
// Wraps window.fetch directly with a single string check so it remains
// lightweight and ES5/Chrome 38-47 safe.
// Initialized explicitly by mods/platforms/webos/index.js.

var CAST_PATH = "/wake_cast_core";
var initialized = false;
var patchedWindow = null;

/**
 * Whether `url` ends its path with `/wake_cast_core` (followed by end of string, `?`, or `#`).
 */
export function isCastWakeUp(url) {
  if (typeof url !== "string") return false;
  var at = url.indexOf(CAST_PATH);
  if (at === -1) return false;
  var next = url.charCodeAt(at + CAST_PATH.length);
  return isNaN(next) || next === 63 /* ? */ || next === 35; /* # */
}

/**
 * Returns true when running inside the LG webOS TV Simulator rather than a real TV.
 */
export function isWebOSSimulator(win, nav) {
  var w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  var n = nav !== undefined ? nav : typeof navigator !== "undefined" ? navigator : null;
  if (w && w.webOSSystem && w.webOSSystem.isSimulated) return true;
  var ua = n && typeof n.userAgent === "string" ? n.userAgent : "";
  if (/simulator/i.test(ua)) return true;
  return false;
}

/**
 * Wraps `win.fetch` so `/wake_cast_core` fails like a network error while all
 * other requests pass through untouched.
 */
export function initBlockWebOSCast(win) {
  var w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  if (!w || typeof w.fetch !== "function") return false;
  var original = w.fetch;
  if (original.__axoCastBlocked) return true;

  var wrapped = function (resource, init) {
    var url;
    if (typeof resource === "string") {
      url = resource;
    } else if (resource && typeof resource === "object" && typeof resource.url === "string") {
      url = resource.url;
    } else {
      url = String(resource);
    }
    if (isCastWakeUp(url)) {
      if (debugLogsOn("service")) {
        console.log("[AxoTube:webosCastBlock] blocked cast wake-up request");
      }
      return Promise.reject(new TypeError("Failed to fetch"));
    }
    return original.call(w, resource, init);
  };
  wrapped.__axoCastBlocked = true;
  wrapped.__axoOriginalFetch = original;
  w.fetch = wrapped;
  patchedWindow = w;
  return true;
}

/**
 * Idempotent entrypoint invoked by the LG webOS platform module.
 */
export function initWebOSCastBlock(win) {
  if (initialized && win === undefined) return false;
  if (!isWebOS(win) || getWebOSVersion() < 25 || isWebOSSimulator(win)) {
    return false;
  }
  if (win === undefined) initialized = true;
  if (debugLogsOn("service")) {
    console.log("[AxoTube:webosCastBlock] enabling webOS 25+ cast wake-up block");
  }
  return initBlockWebOSCast(win);
}

/**
 * Restores `window.fetch` if wrapped by initBlockWebOSCast and resets init state.
 */
export function destroyWebOSCastBlock(win) {
  var w = win !== undefined ? win : patchedWindow || (typeof window !== "undefined" ? window : null);
  var restored = false;
  if (w && w.fetch && w.fetch.__axoCastBlocked && typeof w.fetch.__axoOriginalFetch === "function") {
    try {
      w.fetch = w.fetch.__axoOriginalFetch;
      restored = true;
    } catch (e) {}
  }
  if (win === undefined || w === patchedWindow) {
    patchedWindow = null;
  }
  var wasInit = initialized;
  if (win === undefined) {
    initialized = false;
  }
  return restored || wasInit;
}

export var destroy = destroyWebOSCastBlock;
