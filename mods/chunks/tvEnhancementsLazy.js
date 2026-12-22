// Thin lazy facade for optional TV runtime enhancements (chunks/tv-enhancements.js).
// Loads deferred after boot when Scroll Boost, Exit Lifecycle, Voice Capability,
// or CDN Resilience is enabled.
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";
import { scheduleTimeout } from "../shared/scheduler.js";

var CHUNK_ID = "tv-enhancements";
var enabledFeatures = {};
var initializedFeatures = {};
var loadTimer = null;

function syncLoaded(mod) {
  if (!mod) return;
  var pairs = [
    ["scrollBoost", "initScrollBoost"],
    ["exitLifecycle", "initExitLifecycle"],
    ["voiceCapability", "initVoiceCapability"],
    ["cdnResilience", "initCdnResilience"],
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

function loadTvEnhancements() {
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
      handleChunkError("chunks:tv-enhancements:load", err);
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
    loadTvEnhancements();
  }, 150);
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
      if (loaded && typeof loaded[destroyFn] === "function") {
        return loaded[destroyFn]();
      }
      return true;
    },
  ];
}

var scrollBoostPair = makePair("scrollBoost", "destroyScrollBoost");
var exitLifecyclePair = makePair("exitLifecycle", "destroyExitLifecycle");
var voiceCapabilityPair = makePair("voiceCapability", "destroyVoiceCapability");
var cdnResiliencePair = makePair("cdnResilience", "destroyCdnResilience");

export var initScrollBoostLazy = scrollBoostPair[0];
export var destroyScrollBoostLazy = scrollBoostPair[1];
export var initExitLifecycleLazy = exitLifecyclePair[0];
export var destroyExitLifecycleLazy = exitLifecyclePair[1];
export var initVoiceCapabilityLazy = voiceCapabilityPair[0];
export var destroyVoiceCapabilityLazy = voiceCapabilityPair[1];
export var initCdnResilienceLazy = cdnResiliencePair[0];
export var destroyCdnResilienceLazy = cdnResiliencePair[1];
