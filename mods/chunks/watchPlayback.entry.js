// On-demand chunk entry: Watch-page playback enhancements (chunks/watch-playback.js).
import { initOnePressMode, destroyOnePressMode } from "../features/onePressMode.js";
import { initPlaybackRecovery } from "../features/playbackRecovery.js";
import { initAutoSubtitles, destroyAutoSubtitles } from "../features/autoSubtitles.js";
import {
  initCaptionStylePersistence,
  destroyCaptionStylePersistence,
} from "../features/captionStylePersistence.js";
import { initAutoFrameRate, destroyAutoFrameRate } from "../features/autoFrameRate.js";
import { initPlaybackTweaks, destroyPlaybackTweaks } from "../features/playbackTweaks.js";

var win = typeof window !== "undefined" ? window : null;
if (win) {
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  win.__AXOTUBE_CHUNKS__["watch-playback"] = {
    initOnePressMode: initOnePressMode,
    destroyOnePressMode: destroyOnePressMode,
    initPlaybackRecovery: initPlaybackRecovery,
    initAutoSubtitles: initAutoSubtitles,
    destroyAutoSubtitles: destroyAutoSubtitles,
    initCaptionStylePersistence: initCaptionStylePersistence,
    destroyCaptionStylePersistence: destroyCaptionStylePersistence,
    initAutoFrameRate: initAutoFrameRate,
    destroyAutoFrameRate: destroyAutoFrameRate,
    initPlaybackTweaks: initPlaybackTweaks,
    destroyPlaybackTweaks: destroyPlaybackTweaks,
  };
}
