// Thin lazy proxy for OLED Audio-Only Mode & Sleep Timer (chunks/audio-mode.js).
// Defers loading audioMode.js and sleepTimer.js until the user actually triggers them.
import { loadChunk, getLoadedChunk } from "../core/chunkLoader.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";

var audioModeEnabled = false;
var audioModeInitialized = false;
var sleepTimerEnabled = false;
var sleepTimerInitialized = false;

function onChunkError(tag, err) {
  if (typeof reportNonFatal === "function") {
    reportNonFatal(tag, err);
  }
  try {
    console.warn("[AxoTube:audioMode] Failed to load audio-mode chunk:", err);
  } catch (e) {}
}

function ensureAudioModeInit(mod) {
  if (!audioModeInitialized && mod && typeof mod.initAudioMode === "function") {
    audioModeInitialized = true;
    mod.initAudioMode();
  }
}

function ensureSleepTimerInit(mod) {
  if (!sleepTimerInitialized && mod && typeof mod.initSleepTimer === "function") {
    sleepTimerInitialized = true;
    mod.initSleepTimer();
  }
}

export function initAudioModeLazy() {
  audioModeEnabled = true;
  var loaded = getLoadedChunk("audio-mode");
  if (loaded) ensureAudioModeInit(loaded);
  return true;
}

export function destroyAudioModeLazy() {
  audioModeEnabled = false;
  audioModeInitialized = false;
  var loaded = getLoadedChunk("audio-mode");
  if (loaded && typeof loaded.destroyAudioMode === "function") {
    return loaded.destroyAudioMode();
  }
  return true;
}

export function initSleepTimerLazy() {
  sleepTimerEnabled = true;
  var loaded = getLoadedChunk("audio-mode");
  if (loaded) ensureSleepTimerInit(loaded);
  return true;
}

export function destroySleepTimerLazy() {
  sleepTimerEnabled = false;
  sleepTimerInitialized = false;
  var loaded = getLoadedChunk("audio-mode");
  if (loaded && typeof loaded.destroySleepTimer === "function") {
    return loaded.destroySleepTimer();
  }
  return true;
}

export function isAudioModeActive() {
  var loaded = getLoadedChunk("audio-mode");
  return !!(loaded && typeof loaded.isAudioModeActive === "function" && loaded.isAudioModeActive());
}

export function toggleAudioMode(deps) {
  var loaded = getLoadedChunk("audio-mode");
  if (loaded && typeof loaded.toggleAudioMode === "function") {
    ensureAudioModeInit(loaded);
    return loaded.toggleAudioMode(deps);
  }
  return loadChunk("audio-mode").then(
    function (mod) {
      if (!mod || typeof mod.toggleAudioMode !== "function") return false;
      ensureAudioModeInit(mod);
      return mod.toggleAudioMode(deps);
    },
    function (err) {
      onChunkError("chunks:audio-mode:toggle", err);
      return false;
    },
  );
}

export function cycleSleepTimer(deps) {
  var loaded = getLoadedChunk("audio-mode");
  if (loaded && typeof loaded.cycleSleepTimer === "function") {
    ensureSleepTimerInit(loaded);
    return loaded.cycleSleepTimer(deps);
  }
  return loadChunk("audio-mode").then(
    function (mod) {
      if (!mod || typeof mod.cycleSleepTimer !== "function") return "off";
      ensureSleepTimerInit(mod);
      return mod.cycleSleepTimer(deps);
    },
    function (err) {
      onChunkError("chunks:audio-mode:sleepTimer", err);
      return "off";
    },
  );
}

export function getSleepTimerLabel(translate) {
  var loaded = getLoadedChunk("audio-mode");
  if (loaded && typeof loaded.getSleepTimerLabel === "function") {
    return loaded.getSleepTimerLabel(translate);
  }
  if (typeof translate === "function") {
    try {
      var val = translate("sleepTimer.off");
      if (typeof val === "string" && val && val !== "sleepTimer.off") return val;
    } catch (e) {}
  }
  return "Off";
}
