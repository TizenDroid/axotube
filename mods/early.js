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

function isSafeModeActive() {
  try {
    if (typeof window !== "undefined" && window) {
      if (window.__AXOTUBE_SAFE_MODE__ === true) return true;
      var loc = window.location || (typeof location !== "undefined" ? location : null);
      if (loc && typeof loc.search === "string" && /(?:^|[?&])axotube_safe_mode=1(?:&|$)/.test(loc.search)) {
        return true;
      }
    } else if (typeof location !== "undefined" && location && typeof location.search === "string") {
      if (/(?:^|[?&])axotube_safe_mode=1(?:&|$)/.test(location.search)) {
        return true;
      }
    }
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
