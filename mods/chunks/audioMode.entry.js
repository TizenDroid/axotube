// On-demand chunk entry: OLED Audio-Only Mode & Sleep Timer (chunks/audio-mode.js).
import {
  AUDIO_MODE_OVERLAY_ID,
  AUDIO_MODE_HUD_ID,
  initAudioMode,
  destroyAudioMode,
  enterAudioMode,
  exitAudioMode,
  toggleAudioMode,
  isAudioModeActive,
} from "../features/audioMode.js";
import {
  SLEEP_TIMER_MODES,
  SLEEP_TIMER_OVERLAY_ID,
  initSleepTimer,
  destroySleepTimer,
  setSleepTimer,
  cycleSleepTimer,
  cancelSleepTimer,
  dismissSleepOverlay,
  getSleepTimerState,
  getSleepTimerLabel,
} from "../features/sleepTimer.js";
import { showSleepTimerPicker } from "../features/sleepTimer/picker.js";

(function () {
  var win = typeof window !== "undefined" ? window : null;
  if (!win) return;
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  win.__AXOTUBE_CHUNKS__["audio-mode"] = {
    AUDIO_MODE_OVERLAY_ID: AUDIO_MODE_OVERLAY_ID,
    AUDIO_MODE_HUD_ID: AUDIO_MODE_HUD_ID,
    initAudioMode: initAudioMode,
    destroyAudioMode: destroyAudioMode,
    enterAudioMode: enterAudioMode,
    exitAudioMode: exitAudioMode,
    toggleAudioMode: toggleAudioMode,
    isAudioModeActive: isAudioModeActive,
    SLEEP_TIMER_MODES: SLEEP_TIMER_MODES,
    SLEEP_TIMER_OVERLAY_ID: SLEEP_TIMER_OVERLAY_ID,
    initSleepTimer: initSleepTimer,
    destroySleepTimer: destroySleepTimer,
    setSleepTimer: setSleepTimer,
    cycleSleepTimer: cycleSleepTimer,
    cancelSleepTimer: cancelSleepTimer,
    dismissSleepOverlay: dismissSleepOverlay,
    getSleepTimerState: getSleepTimerState,
    getSleepTimerLabel: getSleepTimerLabel,
    showSleepTimerPicker: showSleepTimerPicker,
  };
})();
