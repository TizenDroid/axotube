import { debugLogsOn } from "../shared/debugLog.js";
import { isWebOS, getWebOSVersion } from "../shared/webos.js";

// Blocks YouTube's /wake_cast_core request on LG webOS 25+ TVs.
// Ported from youtube-webos (webosbrew/youtube-webos#343).
// Wraps window.fetch directly with a single string check so it remains
// lightweight and ES5/Chrome 38-47 safe.

const CAST_PATH = "/wake_cast_core";

/**
 * Whether `url` ends its path with `/wake_cast_core` (followed by end of string, `?`, or `#`).
 */
export function isCastWakeUp(url) {
  if (typeof url !== "string") return false;
  const at = url.indexOf(CAST_PATH);
  if (at === -1) return false;
  const next = url.charCodeAt(at + CAST_PATH.length);
  return isNaN(next) || next === 63 /* ? */ || next === 35; /* # */
}

/**
 * Returns true when running inside the LG webOS TV Simulator rather than a real TV.
 */
export function isWebOSSimulator(win, nav) {
  const w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  const n = nav !== undefined ? nav : typeof navigator !== "undefined" ? navigator : null;
  if (w && w.webOSSystem && w.webOSSystem.isSimulated) return true;
  const ua = n && typeof n.userAgent === "string" ? n.userAgent : "";
  if (/simulator/i.test(ua)) return true;
  return false;
}

/**
 * Wraps `win.fetch` so `/wake_cast_core` fails like a network error while all
 * other requests pass through untouched.
 */
export function initBlockWebOSCast(win) {
  const w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  if (!w || typeof w.fetch !== "function") return false;
  const original = w.fetch;
  if (original.__axoCastBlocked) return true;

  const wrapped = function (resource, init) {
    let url;
    if (typeof resource === "string") {
      url = resource;
    } else if (resource && typeof resource === "object" && typeof resource.url === "string") {
      url = resource.url;
    } else {
      url = String(resource);
    }
    if (isCastWakeUp(url)) {
      if (debugLogsOn()) {
        console.log("[AxoTube:webosCastBlock] blocked cast wake-up request");
      }
      return Promise.reject(new TypeError("Failed to fetch"));
    }
    return original.call(w, resource, init);
  };
  wrapped.__axoCastBlocked = true;
  w.fetch = wrapped;
  return true;
}

if (isWebOS() && getWebOSVersion() >= 25 && !isWebOSSimulator()) {
  if (debugLogsOn()) {
    console.log("[AxoTube:webosCastBlock] enabling webOS 25+ cast wake-up block");
  }
  initBlockWebOSCast();
}
