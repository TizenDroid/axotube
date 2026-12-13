// Early bundle. The standalone proxy injects this at the start of <head>, so
// it runs before YouTube's own scripts. Only features that must already be in
// place when the player starts belong here. Each feature installs once, from
// whichever bundle loads first (see the owner guards in those modules).
// Polyfills first, as in userScript.js. config.js (imported below) calls
// `new EventTarget()`, which older Tizen engines do not allow without this.
import "./polyfills.js";
import { initExperimentalResolution } from "./features/experimentalResolution.js";
import { initCodecPreference } from "./features/codecPreference.js";
import { installCorsShim } from "./features/corsShim.js";
import { installEarlyFlags } from "./shared/earlyFlags.js";
import { installEarlyYoutubeTurbo } from "./features/youtubeTurbo.js";

var WATCHDOG_STORAGE_KEY = "axotube:boot:watchdog";
try {
  if (typeof window !== "undefined" && window && window.location) {
    if (typeof window.__axotubeInitialLaunchSearch !== "string") {
      window.__axotubeInitialLaunchSearch = String(window.location.search || "");
    }
    if (typeof window.__axotubeInitialLaunchHash !== "string") {
      window.__axotubeInitialLaunchHash = String(window.location.hash || "");
    }
  }
} catch (e) {}
var SAFE_MODE_SEARCH_RE = /(?:^|[?&])axotube_safe_mode=(?:1|true)(?:&|$)/i;

function isWatchdogSafeModeStored(win) {
  var storages = [];
  try {
    if (win && win.sessionStorage) storages.push(win.sessionStorage);
    else if (typeof sessionStorage !== "undefined" && sessionStorage) storages.push(sessionStorage);
  } catch (e) {}
  try {
    var ls = (win && win.localStorage) || (typeof localStorage !== "undefined" ? localStorage : null);
    if (ls && storages.indexOf(ls) === -1) storages.push(ls);
  } catch (e2) {}

  for (var i = 0; i < storages.length; i++) {
    try {
      var raw = storages[i].getItem(WATCHDOG_STORAGE_KEY);
      if (!raw) continue;
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.safeMode === true) {
        return true;
      }
    } catch (e3) {}
  }
  return false;
}

function isSafeModeActive() {
  try {
    var win = typeof window !== "undefined" && window ? window : null;
    if (win && win.__AXOTUBE_SAFE_MODE__ === true) return true;
    var loc = (win && win.location) || (typeof location !== "undefined" ? location : null);
    if (loc && typeof loc.search === "string" && SAFE_MODE_SEARCH_RE.test(loc.search)) {
      return true;
    }
    if (isWatchdogSafeModeStored(win)) return true;
  } catch (e) {}
  return false;
}

// Route runtime fetch/XHR to allowlisted hosts through the proxy (see corsShim.js).
// Keep polyfills and corsShim active even in Safe Mode so YouTube can still boot on the proxy.
installCorsShim(window);

if (!isSafeModeActive()) {
  // Install resolution and codec overrides BEFORE YouTube probes
  // MediaSource.isTypeSupported / h5vcc.system.
  try {
    initExperimentalResolution();
  } catch (e) {}

  try {
    initCodecPreference();
  } catch (e) {}

  // Install centralized early YouTube TV experiment flag hooks (ytcfg + environment).
  installEarlyFlags(window);

  // Pre-boot YouTube TV turbo hooks when performanceMode is medium, balanced, or ultra.
  installEarlyYoutubeTurbo(window);
}
