// Thin lazy trigger for Subtitle Localization & Language Names (chunks/subtitles.js).
// Loads chunks/subtitles.js on demand only when subtitle localization is enabled
// (enableMoreSubtitles / enableShowUserLanguage / enableShowOtherLanguages) or toggled on.
import { configRead, configChangeEmitter } from "../config.js";
import { loadChunk, getLoadedChunk } from "../core/chunkLoader.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";

var listener = null;
var requested = false;

function isMoreSubtitlesEnabled() {
  try {
    return !!(
      configRead("enableMoreSubtitles") ||
      configRead("enableShowUserLanguage") ||
      configRead("enableShowOtherLanguages")
    );
  } catch (e) {
    return false;
  }
}

function triggerLoad() {
  if (requested || getLoadedChunk("subtitles")) return;
  requested = true;
  loadChunk("subtitles").catch(function (err) {
    requested = false;
    if (typeof reportNonFatal === "function") {
      reportNonFatal("chunks:subtitles", err);
    }
    try {
      console.warn("[AxoTube:moreSubtitles] Failed to load subtitles chunk:", err);
    } catch (e) {}
  });
}

export function initMoreSubtitlesLazy() {
  if (isMoreSubtitlesEnabled()) {
    triggerLoad();
  }
  if (!listener && configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    listener = function (evt) {
      var key = evt && evt.detail && evt.detail.key;
      if (
        key === "enableMoreSubtitles" ||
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
  if (listener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    try {
      configChangeEmitter.removeEventListener("configChange", listener);
    } catch (e) {}
  }
  listener = null;
}
