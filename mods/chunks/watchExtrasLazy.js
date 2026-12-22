// Thin lazy facade for optional watch-page visuals (chunks/watch-extras.js).
// Loads on watch enter when Most Replayed Heatmap or Creator Hearts is enabled.
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";
import { onWatchEnter } from "../shared/playerLifecycle.js";

var CHUNK_ID = "watch-extras";
var enabledFeatures = {};
var initializedFeatures = {};
var unsubWatchEnter = null;

function syncLoaded(mod) {
  if (!mod) return;
  var pairs = [
    ["mostReplayedHeatmap", "initMostReplayedHeatmap"],
    ["creatorHearts", "initCreatorHearts"],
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

function loadWatchExtras() {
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
      handleChunkError("chunks:watch-extras:load", err);
      return null;
    }
  );
}

function makePair(key, destroyFn) {
  return [
    function () {
      enabledFeatures[key] = true;
      if (!unsubWatchEnter && typeof onWatchEnter === "function") {
        unsubWatchEnter = onWatchEnter(
          function () {
            loadWatchExtras();
          },
          { immediate: true }
        );
      }
      var loaded = getLoadedChunk(CHUNK_ID);
      if (loaded) syncLoaded(loaded);
      return true;
    },
    function () {
      enabledFeatures[key] = false;
      initializedFeatures[key] = false;
      var loaded = getLoadedChunk(CHUNK_ID);
      if (loaded && typeof loaded[destroyFn] === "function") {
        return loaded[destroyFn]();
      }
      return true;
    },
  ];
}

var heatmapPair = makePair("mostReplayedHeatmap", "destroyMostReplayedHeatmap");
var creatorHeartsPair = makePair("creatorHearts", "destroyCreatorHearts");

export var initMostReplayedHeatmapLazy = heatmapPair[0];
export var destroyMostReplayedHeatmapLazy = heatmapPair[1];
export var initCreatorHeartsLazy = creatorHeartsPair[0];
export var destroyCreatorHeartsLazy = creatorHeartsPair[1];
