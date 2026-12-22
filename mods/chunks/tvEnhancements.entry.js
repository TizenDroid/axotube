// On-demand chunk entry: Optional TV runtime enhancements (chunks/tv-enhancements.js).
import { initScrollBoost, destroyScrollBoost } from "../features/scrollBoost.js";
import { initExitLifecycle, destroyExitLifecycle } from "../features/exitLifecycle.js";
import { initVoiceCapability, destroyVoiceCapability } from "../features/voiceCapability.js";
import { initCdnResilience, destroyCdnResilience } from "../features/cdnResilience.js";

(function () {
  var win = typeof window !== "undefined" ? window : null;
  if (!win) return;
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  win.__AXOTUBE_CHUNKS__["tv-enhancements"] = {
    initScrollBoost: initScrollBoost,
    destroyScrollBoost: destroyScrollBoost,
    initExitLifecycle: initExitLifecycle,
    destroyExitLifecycle: destroyExitLifecycle,
    initVoiceCapability: initVoiceCapability,
    destroyVoiceCapability: destroyVoiceCapability,
    initCdnResilience: initCdnResilience,
    destroyCdnResilience: destroyCdnResilience,
  };
})();
