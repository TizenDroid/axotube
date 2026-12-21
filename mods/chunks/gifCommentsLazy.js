// Thin lazy facade for GIF Comments hydration (chunks/gif-comments.js).
// Loads on watch enter (or when toggled on) when enableGifComments is enabled.
// Strictly ES5 / Chromium 47+ safe.
import { configRead, configChangeEmitter } from "../config.js";
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";
import { onWatchEnter } from "../shared/playerLifecycle.js";

var enabled = false;
var chunkInitialized = false;
var unsubWatchEnter = null;
var configListener = null;

function ensureInit(mod) {
  if (enabled && !chunkInitialized && mod && typeof mod.initGifComments === "function") {
    chunkInitialized = true;
    mod.initGifComments();
  }
}

export function loadGifCommentsIfEnabled() {
  if (!enabled || !configRead("enableGifComments")) {
    return Promise.resolve(null);
  }
  var loaded = getLoadedChunk("gif-comments");
  if (loaded) {
    ensureInit(loaded);
    return Promise.resolve(loaded);
  }
  return loadChunk("gif-comments").then(
    function (mod) {
      if (mod) ensureInit(mod);
      return mod;
    },
    function (err) {
      handleChunkError("chunks:gif-comments:load", err);
      return null;
    }
  );
}

export function initGifCommentsLazy() {
  enabled = true;
  var loaded = getLoadedChunk("gif-comments");
  if (loaded && configRead("enableGifComments")) {
    ensureInit(loaded);
  }
  if (!unsubWatchEnter && typeof onWatchEnter === "function") {
    unsubWatchEnter = onWatchEnter(
      function () {
        loadGifCommentsIfEnabled();
      },
      { immediate: true }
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
      if (key === "enableGifComments" && configRead("enableGifComments")) {
        loadGifCommentsIfEnabled();
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
  return true;
}

export function destroyGifCommentsLazy() {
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
  var loaded = getLoadedChunk("gif-comments");
  if (loaded && typeof loaded.destroyGifComments === "function") {
    return loaded.destroyGifComments();
  }
  return true;
}
