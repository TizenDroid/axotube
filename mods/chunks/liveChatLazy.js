// Thin lazy facade for Desktop Live Chat overlay (chunks/live-chat.js).
// Loads on watch enter ONLY when a live stream is detected (or when toggled on manually)
// and enableDesktopLiveChat is enabled. Strictly ES5 / Chromium 47+ safe.
import { configRead, configChangeEmitter } from "../config.js";
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";
import { onWatchEnter, onWatchLeave, onVideoChange, getCurrentPlayer } from "../shared/playerLifecycle.js";
import { subscribeDom } from "../shared/domBus.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";

var LIVE_DOM_SELECTOR =
  ".ytp-live, ytlr-live-badge-renderer, ytlr-live-chat-renderer, [is-live]";

var enabled = false;
var chunkInitialized = false;
var unsubWatchEnter = null;
var unsubWatchLeave = null;
var unsubVideoChange = null;
var unsubDom = null;
var configListener = null;

function ensureInit(mod) {
  if (enabled && !chunkInitialized && mod && typeof mod.initDesktopLiveChat === "function") {
    chunkInitialized = true;
    mod.initDesktopLiveChat();
  }
}

function stopLiveWatchers() {
  if (typeof unsubDom === "function") {
    try {
      unsubDom();
    } catch (e) {}
    unsubDom = null;
  }
}

function isLiveStreamActive() {
  if (typeof isWatchPageActive === "function" && !isWatchPageActive()) {
    return false;
  }
  try {
    var player = typeof getCurrentPlayer === "function" ? getCurrentPlayer() : null;
    if (player && typeof player.getVideoData === "function") {
      var vd = player.getVideoData();
      if (vd && vd.isLive) return true;
    }
    if (player && typeof player.getPlayerResponse === "function") {
      var pr = player.getPlayerResponse();
      if (pr && pr.videoDetails && (pr.videoDetails.isLive || pr.videoDetails.isLiveContent)) {
        if (pr.videoDetails.isLive) return true;
      }
    }
  } catch (e) {}
  try {
    if (typeof document !== "undefined" && document && typeof document.querySelector === "function") {
      if (document.querySelector(LIVE_DOM_SELECTOR)) return true;
    }
  } catch (e) {}
  return false;
}

export function loadLiveChatIfEnabled() {
  if (!enabled || !configRead("enableDesktopLiveChat")) {
    return Promise.resolve(null);
  }
  stopLiveWatchers();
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

function checkLiveAndLoad() {
  if (!enabled || !configRead("enableDesktopLiveChat")) return;
  if (getLoadedChunk("live-chat")) {
    loadLiveChatIfEnabled();
    return;
  }
  if (isLiveStreamActive()) {
    loadLiveChatIfEnabled();
    return;
  }
  if (!unsubDom && typeof subscribeDom === "function") {
    unsubDom = subscribeDom(function () {
      if (isLiveStreamActive()) {
        loadLiveChatIfEnabled();
      }
    }, { debounceMs: 500, ignoreFocusClass: true });
  }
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
        checkLiveAndLoad();
      },
      { immediate: true }
    );
  }
  if (!unsubWatchLeave && typeof onWatchLeave === "function") {
    unsubWatchLeave = onWatchLeave(function () {
      stopLiveWatchers();
    });
  }
  if (!unsubVideoChange && typeof onVideoChange === "function") {
    unsubVideoChange = onVideoChange(function () {
      checkLiveAndLoad();
    });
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
        checkLiveAndLoad();
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
  return true;
}

export function destroyDesktopLiveChatLazy() {
  enabled = false;
  chunkInitialized = false;
  stopLiveWatchers();
  if (typeof unsubWatchEnter === "function") {
    try { unsubWatchEnter(); } catch (e) {}
    unsubWatchEnter = null;
  }
  if (typeof unsubWatchLeave === "function") {
    try { unsubWatchLeave(); } catch (e) {}
    unsubWatchLeave = null;
  }
  if (typeof unsubVideoChange === "function") {
    try { unsubVideoChange(); } catch (e) {}
    unsubVideoChange = null;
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
