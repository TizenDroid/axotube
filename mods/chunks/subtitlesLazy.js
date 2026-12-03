// Thin lazy trigger for Subtitle Localization & Language Names (chunks/subtitles.js).
// Loads chunks/subtitles.js on demand only when subtitle localization is enabled
// (enableShowUserLanguage / enableShowOtherLanguages) or toggled on.
import { configRead, configChangeEmitter } from "../config.js";
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";

var listener = null;
var requested = false;
var active = false;

function isMoreSubtitlesEnabled() {
  try {
    return !!(
      configRead("enableShowUserLanguage") ||
      configRead("enableShowOtherLanguages")
    );
  } catch (e) {
    return false;
  }
}

function initLoadedModule(mod) {
  if (!active || !mod || typeof mod.initMoreSubtitles !== "function") return;
  try {
    mod.initMoreSubtitles();
  } catch (err) {
    if (typeof reportNonFatal === "function") {
      reportNonFatal("chunks:subtitles:init", err);
    }
  }
}

function triggerLoad() {
  var loaded = getLoadedChunk("subtitles");
  if (loaded) {
    initLoadedModule(loaded);
    return;
  }
  if (requested) return;
  requested = true;
  loadChunk("subtitles")
    .then(function (mod) {
      initLoadedModule(mod || getLoadedChunk("subtitles"));
    })
    .catch(function (err) {
      requested = false;
      handleChunkError("subtitles", err);
    });
}

export function initMoreSubtitlesLazy() {
  active = true;
  if (isMoreSubtitlesEnabled()) {
    triggerLoad();
  }
  if (!listener && configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    listener = function (evt) {
      var key = evt && evt.detail && evt.detail.key;
      if (
        key === "enableShowUserLanguage" ||
        key === "enableShowOtherLanguages"
      ) {
        if (isMoreSubtitlesEnabled()) {
          triggerLoad();
        }
      }
    };
    configChangeEmitter.addEventListener("configChange", listener);
  }
}

export function destroyMoreSubtitlesLazy() {
  active = false;
  if (listener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    try {
      configChangeEmitter.removeEventListener("configChange", listener);
    } catch (e) {}
  }
  listener = null;
  var loaded = getLoadedChunk("subtitles");
  if (loaded && typeof loaded.destroyMoreSubtitles === "function") {
    try {
      loaded.destroyMoreSubtitles();
    } catch (e) {}
  }
}
