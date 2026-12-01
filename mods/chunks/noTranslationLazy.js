// Thin lazy facade for Disable Forced Translations (chunks/no-translation.js).
// Only loads chunks/no-translation.js when enableNoTranslationAudio OR
// enableNoTranslationTitles is enabled (on watch enter or when toggled on).
// Strictly ES5-safe.
import { configRead, configChangeEmitter } from "../config.js";
import { loadChunk, getLoadedChunk } from "../core/chunkLoader.js";
import { onWatchEnter } from "../shared/playerLifecycle.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";

var enabled = false;
var chunkInitialized = false;
var unsubWatchEnter = null;
var configListener = null;

function isNoTranslationEnabled() {
  return !!(configRead("enableNoTranslationAudio") || configRead("enableNoTranslationTitles"));
}

function onChunkError(tag, err) {
  if (typeof reportNonFatal === "function") {
    reportNonFatal(tag, err);
  }
  try {
    console.warn("[AxoTube:noTranslation] Failed to load no-translation chunk:", err);
  } catch (e) {}
}

function ensureInit(mod) {
  if (enabled && !chunkInitialized && mod && typeof mod.initNoTranslation === "function") {
    chunkInitialized = true;
    mod.initNoTranslation();
  }
}

export function loadNoTranslationIfEnabled() {
  if (!enabled || !isNoTranslationEnabled()) {
    return Promise.resolve(null);
  }
  var loaded = getLoadedChunk("no-translation");
  if (loaded) {
    ensureInit(loaded);
    return Promise.resolve(loaded);
  }
  return loadChunk("no-translation").then(
    function (mod) {
      if (mod) ensureInit(mod);
      return mod;
    },
    function (err) {
      onChunkError("chunks:no-translation:load", err);
      return null;
    },
  );
}

export function initNoTranslationLazy() {
  enabled = true;
  var loaded = getLoadedChunk("no-translation");
  if (loaded && isNoTranslationEnabled()) {
    ensureInit(loaded);
  }
  if (!unsubWatchEnter && typeof onWatchEnter === "function") {
    unsubWatchEnter = onWatchEnter(
      function () {
        loadNoTranslationIfEnabled();
      },
      { immediate: true },
    );
  }
  if (
    !configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configListener = function (event) {
      var key = event && event.detail && event.detail.key;
      if (key === "enableNoTranslationAudio" || key === "enableNoTranslationTitles") {
        if (isNoTranslationEnabled()) {
          loadNoTranslationIfEnabled();
        }
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
  return true;
}

export function destroyNoTranslationLazy() {
  enabled = false;
  chunkInitialized = false;
  if (typeof unsubWatchEnter === "function") {
    try {
      unsubWatchEnter();
    } catch (e) {}
    unsubWatchEnter = null;
  }
  if (
    configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }
  var loaded = getLoadedChunk("no-translation");
  if (loaded && typeof loaded.destroyNoTranslation === "function") {
    return loaded.destroyNoTranslation();
  }
  return true;
}
