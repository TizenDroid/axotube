// Thin lazy facade for GIF Comments hydration (chunks/gif-comments.js).
// Loads on watch ONLY when the comments panel actually renders in the DOM
// and enableGifComments is enabled. Strictly ES5 / Chromium 47+ safe.
import { configRead, configChangeEmitter } from "../config.js";
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";
import { onWatchEnter, onWatchLeave } from "../shared/playerLifecycle.js";
import { subscribeDom } from "../shared/domBus.js";

var COMMENTS_DOM_SELECTOR =
  "ytlr-comment-thread-renderer, ytlr-comment-renderer, ytlr-comments-header-renderer";

var enabled = false;
var chunkInitialized = false;
var unsubWatchEnter = null;
var unsubWatchLeave = null;
var unsubDom = null;
var configListener = null;

function ensureInit(mod) {
  if (enabled && !chunkInitialized && mod && typeof mod.initGifComments === "function") {
    chunkInitialized = true;
    mod.initGifComments();
  }
}

function stopCommentWatcher() {
  if (typeof unsubDom === "function") {
    try {
      unsubDom();
    } catch (e) {}
    unsubDom = null;
  }
}

function hasCommentsPanelInDom() {
  try {
    if (typeof document !== "undefined" && document && typeof document.querySelector === "function") {
      return !!document.querySelector(COMMENTS_DOM_SELECTOR);
    }
  } catch (e) {}
  return false;
}

export function loadGifCommentsIfEnabled() {
  if (!enabled || !configRead("enableGifComments")) {
    return Promise.resolve(null);
  }
  stopCommentWatcher();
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

function watchForCommentsPanel() {
  if (!enabled || !configRead("enableGifComments")) return;
  if (getLoadedChunk("gif-comments")) {
    loadGifCommentsIfEnabled();
    return;
  }
  if (hasCommentsPanelInDom()) {
    loadGifCommentsIfEnabled();
    return;
  }
  if (!unsubDom && typeof subscribeDom === "function") {
    unsubDom = subscribeDom("gifCommentsLazy:commentsDetect", function () {
      if (hasCommentsPanelInDom()) {
        loadGifCommentsIfEnabled();
      }
    }, { throttleMs: 400 });
  }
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
        watchForCommentsPanel();
      },
      { immediate: true }
    );
  }
  if (!unsubWatchLeave && typeof onWatchLeave === "function") {
    unsubWatchLeave = onWatchLeave(function () {
      stopCommentWatcher();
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
      if (key === "enableGifComments" && configRead("enableGifComments")) {
        watchForCommentsPanel();
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
  return true;
}

export function destroyGifCommentsLazy() {
  enabled = false;
  chunkInitialized = false;
  stopCommentWatcher();
  if (typeof unsubWatchEnter === "function") {
    try { unsubWatchEnter(); } catch (e) {}
    unsubWatchEnter = null;
  }
  if (typeof unsubWatchLeave === "function") {
    try { unsubWatchLeave(); } catch (e) {}
    unsubWatchLeave = null;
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
