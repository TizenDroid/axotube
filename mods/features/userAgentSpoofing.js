import { setUserAgentState } from "../core/runtimeState.js";
import { debugLogsOn } from "../shared/debugLog.js";
// The webview's user agent follows the "userAgentProfile" setting, applied with
// tizen.websetting.setUserAgentString so HTTP requests and navigator.userAgent both
// carry it. Same meaning as the Android app's profiles:
//   On Tizen, "samsung" and "auto" send the TV agent this app has always used, and "android"
//   sends a fixed phone agent (experimental: YouTube's TV layout may not suit it).
//   On Android the app sets the agent natively; "samsung" is the TV agent, and "auto" and
//   "android" are the WebView's own agent with "; wv" removed.
//   On LG webOS, appinfo.json's vendorExtension.userAgent sets the LG TV agent natively
//   before navigation; "auto" accepts the native LG TV agent with zero reload, and "samsung"
//   is checked against TV_USER_AGENT without reloading.
//
// The standalone splash page applies the TV agent first, before anything navigates to
// YouTube. This module checks the page itself. It never trusts a partial match: the
// page's navigator.userAgent must equal the agent the profile sends exactly. The
// result is kept on runtimeState userAgent so it can be read back (console or
// diagnostics) rather than inferred from what YouTube shows.
//
// A mismatch is fixed by setting the agent and reloading once, so the page's own
// requests pick it up. The session guard records the agent already tried, so a
// platform that ignores the setting cannot cause a reload loop.

import { configRead } from "../config.js";

const TV_USER_AGENT =
  "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.3 (KHTML, like Gecko) SamsungBrowser/2.1 TV Safari/537.3";
const PHONE_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
// The Android TV agent, as MainActivity sends it for "auto" on the Android app.
const ANDROID_TV_USER_AGENT =
  "Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 TV Safari/537.36";
const TRIED_SESSION_KEY = "axotube-user-agent-tried";

// Statuses written to runtimeState userAgent:
//   "applied"      the page reports exactly the wanted agent
//   "set"          the agent was set; the reload that follows will confirm it
//   "not-applied"  the page still reports something else after an attempt
//   "unavailable"  tizen.websetting is missing, so nothing can be set
// On Tizen, the profile's agent is set here (tizen.websetting). On Android the app sets it
// natively (MainActivity.resolveUserAgent), and this module only checks what the page reports:
// "auto" is the Android TV agent, "samsung" the Tizen TV agent, and "android" the WebView's own
// agent with "; wv" removed. On LG webOS, appinfo.json's vendorExtension.userAgent sets the TV
// agent natively, so "auto" reports "applied" with zero reload.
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

function agentFor(profile) {
  if (profile === "samsung") return TV_USER_AGENT;
  if (onWebOS()) {
    if (profile === "android") return PHONE_USER_AGENT;
    return String(navigator.userAgent);
  }
  if (!onTizen()) {
    if (profile === "android") return String(navigator.userAgent).replace("; wv", "");
    return ANDROID_TV_USER_AGENT;
  }
  if (profile === "android") return PHONE_USER_AGENT;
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
  if (debugLogsOn()) console.log("[AxoTube:userAgentSpoofing] " + status + ": " + navigator.userAgent);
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

function applyUserAgentProfile() {
  const profile = configRead("userAgentProfile");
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
}
