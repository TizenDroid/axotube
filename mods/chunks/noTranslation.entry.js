// On-demand chunk entry: Disable Forced Translations (chunks/no-translation.js).
import {
  MAX_NO_TRANSLATION_CACHE_ENTRIES,
  isOriginalAudioTrack,
  isAutoDubbedAudioTrack,
  selectOriginalAudioTrack,
  applyOriginalAudioTrack,
  getCachedOriginalMetadata,
  clearNoTranslationCache,
  fetchOriginalMetadata,
  applyOriginalTitleToDom,
  restoreOriginalTitleInDom,
  initNoTranslation,
  destroyNoTranslation,
} from "../features/noTranslation.js";
import { initScrollBoost, destroyScrollBoost } from "../features/scrollBoost.js";
import { initExitLifecycle, destroyExitLifecycle } from "../features/exitLifecycle.js";
import { initVoiceCapability, destroyVoiceCapability } from "../features/voiceCapability.js";

(function () {
  var win = typeof window !== "undefined" ? window : null;
  if (!win) return;
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  win.__AXOTUBE_CHUNKS__["no-translation"] = {
    MAX_NO_TRANSLATION_CACHE_ENTRIES: MAX_NO_TRANSLATION_CACHE_ENTRIES,
    isOriginalAudioTrack: isOriginalAudioTrack,
    isAutoDubbedAudioTrack: isAutoDubbedAudioTrack,
    selectOriginalAudioTrack: selectOriginalAudioTrack,
    applyOriginalAudioTrack: applyOriginalAudioTrack,
    getCachedOriginalMetadata: getCachedOriginalMetadata,
    clearNoTranslationCache: clearNoTranslationCache,
    fetchOriginalMetadata: fetchOriginalMetadata,
    applyOriginalTitleToDom: applyOriginalTitleToDom,
    restoreOriginalTitleInDom: restoreOriginalTitleInDom,
    initNoTranslation: initNoTranslation,
    destroyNoTranslation: destroyNoTranslation,
    initScrollBoost: initScrollBoost,
    destroyScrollBoost: destroyScrollBoost,
    initExitLifecycle: initExitLifecycle,
    destroyExitLifecycle: destroyExitLifecycle,
    initVoiceCapability: initVoiceCapability,
    destroyVoiceCapability: destroyVoiceCapability,
  };
})();
