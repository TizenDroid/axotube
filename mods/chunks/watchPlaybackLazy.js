// Thin lazy facade for watch-page playback enhancements (chunks/watch-playback.js).
// Loads on watch enter (or uses prewarmed/inlined chunk immediately).
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";
import { onWatchEnter } from "../shared/playerLifecycle.js";

var CHUNK_ID = "watch-playback";
var enabledFeatures = {};
var initializedFeatures = {};
var unsubWatchEnter = null;

function syncLoaded(mod) {
  if (!mod) return;
  var pairs = [
    ["onePressMode", "initOnePressMode"],
    ["playbackRecovery", "initPlaybackRecovery"],
    ["autoSubtitles", "initAutoSubtitles"],
    ["captionStylePersistence", "initCaptionStylePersistence"],
    ["autoFrameRate", "initAutoFrameRate"],
    ["playbackTweaks", "initPlaybackTweaks"],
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

function loadWatchPlayback() {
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
      handleChunkError("chunks:watch-playback:load", err);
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
            loadWatchPlayback();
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
      if (destroyFn && loaded && typeof loaded[destroyFn] === "function") {
        return loaded[destroyFn]();
      }
      return true;
    },
  ];
}

var onePressPair = makePair("onePressMode", "destroyOnePressMode");
var recoveryPair = makePair("playbackRecovery", null);
var autoSubtitlesPair = makePair("autoSubtitles", "destroyAutoSubtitles");
var captionStylePair = makePair("captionStylePersistence", "destroyCaptionStylePersistence");
var autoFrameRatePair = makePair("autoFrameRate", "destroyAutoFrameRate");
var playbackTweaksPair = makePair("playbackTweaks", "destroyPlaybackTweaks");

export var initOnePressModeLazy = onePressPair[0];
export var destroyOnePressModeLazy = onePressPair[1];
export var initPlaybackRecoveryLazy = recoveryPair[0];
export var initAutoSubtitlesLazy = autoSubtitlesPair[0];
export var destroyAutoSubtitlesLazy = autoSubtitlesPair[1];
export var initCaptionStylePersistenceLazy = captionStylePair[0];
export var destroyCaptionStylePersistenceLazy = captionStylePair[1];
export var initAutoFrameRateLazy = autoFrameRatePair[0];
export var destroyAutoFrameRateLazy = autoFrameRatePair[1];
export var initPlaybackTweaksLazy = playbackTweaksPair[0];
export var destroyPlaybackTweaksLazy = playbackTweaksPair[1];
