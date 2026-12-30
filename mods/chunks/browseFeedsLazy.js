// Thin lazy facade for browse feed & tile enhancers (chunks/browse-feeds.js).
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";

var CHUNK_ID = "browse-feeds";
var enabledFeatures = {};
var initializedFeatures = {};
var loadRequested = false;

function syncLoaded(mod) {
  if (!mod) return;
  var pairs = [
    ["deArrow", "initDeArrow"],
    ["continueWatchingShelf", "initContinueWatchingShelf"],
    ["watchedVideosDimmer", "initWatchedVideosDimmer"],
    ["previewTeardown", "initPreviewTeardown"],
    ["longPressPanel", "initLongPressPanel"],
  ];
  for (var i = 0; i < pairs.length; i++) {
    var key = pairs[i][0];
    var fn = pairs[i][1];
    if (enabledFeatures[key] && !initializedFeatures[key] && typeof mod[fn] === "function") {
      initializedFeatures[key] = true;
      mod[fn]();
    }
  }
}

export function loadBrowseFeeds(notifyUser) {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded) {
    syncLoaded(loaded);
    return Promise.resolve(loaded);
  }
  loadRequested = true;
  return loadChunk(CHUNK_ID).then(
    function (mod) {
      if (mod) syncLoaded(mod);
      return mod;
    },
    function (err) {
      loadRequested = false;
      handleChunkError("chunks:browse-feeds:load", err, notifyUser ? { notifyUser: true } : null);
      return null;
    }
  );
}

function ensureTriggered() {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded) {
    syncLoaded(loaded);
    return;
  }
  if (!loadRequested) {
    loadBrowseFeeds();
  }
}

function makePair(key, destroyFn) {
  return [
    function () {
      enabledFeatures[key] = true;
      ensureTriggered();
      return true;
    },
    function () {
      enabledFeatures[key] = false;
      initializedFeatures[key] = false;
      var loaded = getLoadedChunk(CHUNK_ID);
      if (loaded && destroyFn && typeof loaded[destroyFn] === "function") {
        return loaded[destroyFn]();
      }
      return true;
    },
  ];
}

var deArrowPair = makePair("deArrow", null);
var cwPair = makePair("continueWatchingShelf", "destroyContinueWatchingShelf");
var watchedPair = makePair("watchedVideosDimmer", "destroyWatchedVideosDimmer");
var previewPair = makePair("previewTeardown", "destroyPreviewTeardown");
var longPressPanelPair = makePair("longPressPanel", "destroyLongPressPanel");

export var initDeArrow = deArrowPair[0];
export var initContinueWatchingShelfLazy = cwPair[0];
export var destroyContinueWatchingShelfLazy = cwPair[1];
export var initWatchedVideosDimmerLazy = watchedPair[0];
export var destroyWatchedVideosDimmerLazy = watchedPair[1];
export var initPreviewTeardownLazy = previewPair[0];
export var destroyPreviewTeardownLazy = previewPair[1];
export var initLongPressPanelLazy = longPressPanelPair[0];
export var destroyLongPressPanelLazy = longPressPanelPair[1];

export function deArrowTitleFor() {
  var loaded = getLoadedChunk(CHUNK_ID);
  return loaded && typeof loaded.deArrowTitleFor === "function"
    ? loaded.deArrowTitleFor.apply(null, arguments)
    : null;
}

export function getDeArrowData() {
  var loaded = getLoadedChunk(CHUNK_ID);
  return loaded && typeof loaded.getDeArrowData === "function"
    ? loaded.getDeArrowData.apply(null, arguments)
    : null;
}

export function getOriginalTile() {
  var loaded = getLoadedChunk(CHUNK_ID);
  return loaded && typeof loaded.getOriginalTile === "function"
    ? loaded.getOriginalTile.apply(null, arguments)
    : null;
}

export function addLongPress() {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.addLongPress === "function") {
    return loaded.addLongPress.apply(null, arguments);
  }
}

export function addPreviews() {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.addPreviews === "function") {
    return loaded.addPreviews.apply(null, arguments);
  }
}

export function hideVideo(items) {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.hideVideo === "function") {
    return loaded.hideVideo.apply(null, arguments);
  }
  return items;
}

export function applySeparateWatchedShelf() {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.applySeparateWatchedShelf === "function") {
    return loaded.applySeparateWatchedShelf.apply(null, arguments);
  }
}

export function injectContinueWatchingShelf() {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.injectContinueWatchingShelf === "function") {
    return loaded.injectContinueWatchingShelf.apply(null, arguments);
  }
}

export function removeContinueWatchingEntry() {
  var args = arguments;
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.removeContinueWatchingEntry === "function") {
    return loaded.removeContinueWatchingEntry.apply(null, args);
  }
  return loadBrowseFeeds(true).then(function (mod) {
    if (mod && typeof mod.removeContinueWatchingEntry === "function") {
      return mod.removeContinueWatchingEntry.apply(null, args);
    }
    return false;
  });
}

export function applyDeArrowPeek() {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.applyDeArrowPeek === "function") {
    return loaded.applyDeArrowPeek.apply(null, arguments);
  }
  return false;
}

export function clearContinueWatching() {
  var args = arguments;
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.clearContinueWatching === "function") {
    return loaded.clearContinueWatching.apply(null, args);
  }
  return loadBrowseFeeds(true).then(function (mod) {
    if (mod && typeof mod.clearContinueWatching === "function") {
      return mod.clearContinueWatching.apply(null, args);
    }
    return false;
  });
}
