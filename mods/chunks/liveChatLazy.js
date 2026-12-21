// Thin lazy facade for Desktop Live Chat overlay (chunks/live-chat.js).
// Loads on watch enter (or when toggled on) when enableDesktopLiveChat is enabled.
// Strictly ES5 / Chromium 47+ safe.
import { configRead, configChangeEmitter } from "../config.js";
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";
import { onWatchEnter } from "../shared/playerLifecycle.js";

var enabled = false;
var chunkInitialized = false;
var unsubWatchEnter = null;
var configListener = null;

function ensureInit(mod) {
  if (enabled && !chunkInitialized && mod && typeof mod.initDesktopLiveChat === "function") {
    chunkInitialized = true;
    mod.initDesktopLiveChat();
  }
}

export function loadLiveChatIfEnabled() {
  if (!enabled || !configRead("enableDesktopLiveChat")) {
    return Promise.resolve(null);
  }
  var loaded = getLoadedChunk("live-chat");
  if (loaded) {
    ensureInit(loaded);
    return Promise.resolve(loaded);
  }
  return loadChunk("live-chat").then(
    function (mod) {
      if (mod) ensureInit(mod);
      return mod;
    },
    function (err) {
      handleChunkError("chunks:live-chat:load", err);
      return null;
    }
  );
}

export function toggleLiveChat() {
  return loadLiveChatIfEnabled().then(function (mod) {
    if (mod && typeof mod.toggleLiveChat === "function") {
      return mod.toggleLiveChat();
    }
    return false;
  });
}

export function initDesktopLiveChatLazy() {
  enabled = true;
  var loaded = getLoadedChunk("live-chat");
  if (loaded && configRead("enableDesktopLiveChat")) {
    ensureInit(loaded);
  }
  if (!unsubWatchEnter && typeof onWatchEnter === "function") {
    unsubWatchEnter = onWatchEnter(
      function () {
        loadLiveChatIfEnabled();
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
      if (key === "enableDesktopLiveChat" && configRead("enableDesktopLiveChat")) {
        loadLiveChatIfEnabled();
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
  return true;
}

export function destroyDesktopLiveChatLazy() {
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
  var loaded = getLoadedChunk("live-chat");
  if (loaded && typeof loaded.destroyDesktopLiveChat === "function") {
    return loaded.destroyDesktopLiveChat();
  }
  return true;
}
