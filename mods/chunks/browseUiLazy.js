// Thin lazy facade for browse UI enhancements (chunks/browse-ui.js).
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";
import { scheduleTimeout } from "../shared/scheduler.js";

var CHUNK_ID = "browse-ui";
var enabledFeatures = {};
var initializedFeatures = {};
var loadTimer = null;

function syncLoaded(mod) {
  if (!mod) return;
  var pairs = [
    ["customUI", "initCustomUI"],
    ["hqThumbnailsFocusObserver", "initHqThumbnailsFocusObserver"],
    ["disableWhosWatching", "initDisableWhosWatching"],
    ["panelShrink", "initPanelShrink"],
    ["focusPrefetch", "initFocusPrefetch"],
    ["continuationPrefetch", "initContinuationPrefetch"],
    ["featureTweaks", "initFeatureTweaks"],
    ["enableFeatures", "initEnableFeatures"],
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

function loadBrowseUi() {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded) {
    syncLoaded(loaded);
    return Promise.resolve(loaded);
  }
  return loadChunk(CHUNK_ID).then(
    function (mod) {
      if (mod) syncLoaded(mod);
      return mod;
    },
    function (err) {
      handleChunkError("chunks:browse-ui:load", err);
      return null;
    }
  );
}

function scheduleLoad() {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded) {
    syncLoaded(loaded);
    return;
  }
  if (loadTimer !== null) return;
  loadTimer = scheduleTimeout(function () {
    loadTimer = null;
    loadBrowseUi();
  }, 50);
}

function makePair(key, destroyFn) {
  return [
    function () {
      enabledFeatures[key] = true;
      scheduleLoad();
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

var customUiPair = makePair("customUI", null);
var hqFocusPair = makePair("hqThumbnailsFocusObserver", null);
var whosPair = makePair("disableWhosWatching", null);
var panelPair = makePair("panelShrink", null);
var focusPair = makePair("focusPrefetch", "destroyFocusPrefetch");
var contPair = makePair("continuationPrefetch", null);
var tweaksPair = makePair("featureTweaks", null);
var enablePair = makePair("enableFeatures", null);

export var initCustomUILazy = customUiPair[0];
export var initHqThumbnailsFocusObserverLazy = hqFocusPair[0];
export var initDisableWhosWatchingLazy = whosPair[0];
export var initPanelShrinkLazy = panelPair[0];
export var initFocusPrefetchLazy = focusPair[0];
export var destroyFocusPrefetchLazy = focusPair[1];
export var initContinuationPrefetchLazy = contPair[0];
export var initFeatureTweaksLazy = tweaksPair[0];
export var initEnableFeaturesLazy = enablePair[0];

export function isPlayerBarPatched() {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.isPlayerBarPatched === "function") {
    return loaded.isPlayerBarPatched.apply(null, arguments);
  }
  return false;
}

