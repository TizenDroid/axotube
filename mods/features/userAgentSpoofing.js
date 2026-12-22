import { setUserAgentState } from "../core/runtimeState.js";
import { debugLogsOn } from "../shared/debugLog.js";
import { configRead } from "../config.js";

const TV_USER_AGENT =
  "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.3 (KHTML, like Gecko) SamsungBrowser/2.1 TV Safari/537.3";
const PHONE_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
// The Android TV agent, as MainActivity sends it for "auto" on the Android app.
const ANDROID_TV_USER_AGENT =
  "Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 TV Safari/537.36";
// PlayStation 4 12.00 fallback profile for TV UA pool rotation.
const PS4_USER_AGENT =
  "Mozilla/5.0 (PlayStation; PlayStation 4/12.00) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const TV_UA_ROTATION_POOL = [TV_USER_AGENT, ANDROID_TV_USER_AGENT, PS4_USER_AGENT];

const TRIED_SESSION_KEY = "axotube-user-agent-tried";
const ROTATE_INDEX_KEY = "axotube-user-agent-rotate-idx";

function onTizen() {
  return !!window.tizen;
}

// Self-contained detection (no external import) so tests evaluating this file with
// blankSyntax + new Function continue to work without unresolved bindings.
function onWebOS() {
  return !!(
    window.webOSSystem ||
    window.PalmSystem ||
    (navigator && typeof navigator.userAgent === "string" && /Web0S|webOS\.TV/i.test(navigator.userAgent))
  );
}

function getRotationIndex() {
  try {
    var raw = sessionStorage.getItem(ROTATE_INDEX_KEY);
    var idx = parseInt(raw, 10);
    if (isFinite(idx) && idx >= 0) return idx % TV_UA_ROTATION_POOL.length;
  } catch (e) {}
  return 0;
}

function setRotationIndex(idx) {
  try {
    var norm = ((idx % TV_UA_ROTATION_POOL.length) + TV_UA_ROTATION_POOL.length) % TV_UA_ROTATION_POOL.length;
    sessionStorage.setItem(ROTATE_INDEX_KEY, String(norm));
    return norm;
  } catch (e) {
    return 0;
  }
}

function isModernTizenNativeUa(ua) {
  var s = String(ua || "");
  if (!/Tizen/i.test(s)) return false;
  var tizenMatch = /Tizen[\s\/]+(\d+(?:\.\d+)?)/i.exec(s);
  if (tizenMatch) {
    var tizenVer = parseFloat(tizenMatch[1]);
    if (isFinite(tizenVer) && tizenVer >= 5.5) return true;
  }
  var chromeMatch = /Chrome\/(\d+(?:\.\d+)?)/i.exec(s);
  if (chromeMatch) {
    var chromeVer = parseFloat(chromeMatch[1]);
    if (isFinite(chromeVer) && chromeVer >= 60) return true;
  }
  return false;
}

function isModernTizenRuntime() {
  if (!onTizen()) return false;
  try {
    var sys = window.tizen && window.tizen.systeminfo;
    if (sys && typeof sys.getCapability === "function") {
      var raw = sys.getCapability("http://tizen.org/feature/platform.version");
      var m = /(\d+(?:\.\d+)?)/.exec(String(raw || ""));
      if (m) {
        var ver = parseFloat(m[1]);
        if (isFinite(ver)) return ver >= 5.5;
      }
    }
  } catch (e) {}
  try {
    var polyfills = window.__axotubePolyfills;
    if (polyfills && typeof polyfills === "object") {
      return polyfills.AbortController === "native";
    }
    if (typeof window.AbortController === "function") {
      return /\[native code\]/.test(String(window.AbortController));
    }
  } catch (e) {}
  return false;
}

export function agentFor(profile) {
  if (profile === "samsung") return TV_USER_AGENT;
  if (profile === "ps4") return PS4_USER_AGENT;
  if (profile === "rotate") return TV_UA_ROTATION_POOL[getRotationIndex()];
  if (onWebOS()) {
    if (profile === "android") return PHONE_USER_AGENT;
    return String(navigator.userAgent);
  }
  if (!onTizen()) {
    if (profile === "android") return String(navigator.userAgent).replace("; wv", "");
    return ANDROID_TV_USER_AGENT;
  }
  if (profile === "android") return PHONE_USER_AGENT;
  // Keep native UA on Tizen 5.5+ (or Tizen with Chromium 60+) so the engine version
  // matches the UA (prevents degraded BotGuard tokens and legacy TLS agent swapping).
  if (isModernTizenNativeUa(navigator && navigator.userAgent)) {
    return String(navigator.userAgent);
  }
  return TV_USER_AGENT;
}

function setWebviewUserAgent(ua) {
  try {
    if (window.tizen && window.tizen.websetting && typeof window.tizen.websetting.setUserAgentString === "function") {
      window.tizen.websetting.setUserAgentString(ua);
      return true;
    }
  } catch (e) {
    console.warn("[AxoTube:userAgentSpoofing] setUserAgentString failed:", e);
  }
  return false;
}

function record(wanted, status) {
  try {
    if (typeof setUserAgentState === "function") {
      setUserAgentState({ wanted: wanted, actual: navigator.userAgent, status: status });
    }
  } catch (e) {}
  if (debugLogsOn("other")) console.log("[AxoTube:userAgentSpoofing] " + status + ": " + navigator.userAgent);
}

function triedBefore(ua) {
  try {
    return sessionStorage.getItem(TRIED_SESSION_KEY) === ua;
  } catch (e) {
    return false;
  }
}

function markTried(ua) {
  try {
    sessionStorage.setItem(TRIED_SESSION_KEY, ua);
  } catch (e) {}
}

export function isUnsupportedDevicePage(docOverride) {
  var doc = docOverride || (typeof document !== "undefined" ? document : null);
  if (!doc || !doc.body) return false;
  var text = "";
  try {
    text = String(doc.body.innerText || doc.body.textContent || "");
  } catch (e) {
    return false;
  }
  if (!text) return false;
  return (
    /this device is no longer supported/i.test(text) ||
    /your browser is no longer supported/i.test(text) ||
    /unsupported browser/i.test(text) ||
    /youtube is no longer available on this device/i.test(text)
  );
}

export function rotateToNextTvUserAgent() {
  var nextIdx = setRotationIndex(getRotationIndex() + 1);
  var nextUa = TV_UA_ROTATION_POOL[nextIdx];
  if (onTizen() && setWebviewUserAgent(nextUa)) {
    markTried(nextUa);
    record(nextUa, "rotated");
    return nextUa;
  }
  record(nextUa, "rotated");
  return nextUa;
}

function applyUserAgentProfile() {
  const profile = configRead("userAgentProfile");
  const isAuto = !profile || profile === "auto";
  if (isAuto && onTizen() && isModernTizenRuntime() && !isModernTizenNativeUa(navigator && navigator.userAgent)) {
    if (!setWebviewUserAgent("")) {
      record("", "unavailable");
      return;
    }
    if (triedBefore("__native_reset__")) {
      record("", "not-applied");
      return;
    }
    markTried("__native_reset__");
    record("", "reset");
    location.reload();
    return;
  }
  const wanted = agentFor(profile);
  if (navigator.userAgent === wanted) {
    record(wanted, "applied");
    return;
  }
  if (!onTizen()) {
    // Android / webOS: the platform sets the agent before the page loads. Nothing to set here, no reload.
    record(wanted, "not-applied");
    return;
  }
  if (!setWebviewUserAgent(wanted)) {
    record(wanted, "unavailable");
    return;
  }
  if (triedBefore(wanted)) {
    // Already set and reloaded once this session, and still not the agent: say so and stop.
    record(wanted, "not-applied");
    return;
  }
  markTried(wanted);
  record(wanted, "set");
  location.reload();
}

export function initUserAgentSpoofing() {
  applyUserAgentProfile();
  var profile = configRead("userAgentProfile");
  if (profile === "rotate" && typeof setTimeout === "function") {
    setTimeout(function () {
      try {
        if (isUnsupportedDevicePage()) {
          var candidateUa = TV_UA_ROTATION_POOL[(getRotationIndex() + 1) % TV_UA_ROTATION_POOL.length];
          var alreadyTried = triedBefore(candidateUa);
          rotateToNextTvUserAgent();
          if (onTizen() && !alreadyTried) {
            location.reload();
          }
        }
      } catch (e) {}
    }, 3500);
  }
}

export { TV_USER_AGENT, PHONE_USER_AGENT, ANDROID_TV_USER_AGENT, PS4_USER_AGENT, TV_UA_ROTATION_POOL };
