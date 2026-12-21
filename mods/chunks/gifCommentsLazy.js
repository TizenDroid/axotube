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

var v188WatchEnabled = {};
var v188WatchInited = {};
var v188WatchUnsub = null;

function syncV188Watch(mod) {
  if (!mod) return;
  var pairs = [
    ["cleanWatchOverlay", "initCleanWatchOverlay"],
    ["detachedMediaGuard", "initDetachedMediaGuard"],
    ["creatorHearts", "initCreatorHearts"],
    ["cdnResilience", "initCdnResilience"],
    ["mostReplayedHeatmap", "initMostReplayedHeatmap"],
    ["sponsorBlockSubmitter", "initSponsorBlockSubmitter"],
  ];
  for (var i = 0; i < pairs.length; i++) {
    var k = pairs[i][0];
    var fn = pairs[i][1];
    if (v188WatchEnabled[k] && !v188WatchInited[k] && typeof mod[fn] === "function") {
      v188WatchInited[k] = true;
      mod[fn]();
    }
  }
}

function loadV188WatchChunk() {
  var loaded = getLoadedChunk("gif-comments");
  if (loaded) {
    syncV188Watch(loaded);
    return Promise.resolve(loaded);
  }
  return loadChunk("gif-comments").then(
    function (mod) {
      if (mod) syncV188Watch(mod);
      return mod;
    },
    function (err) {
      handleChunkError("chunks:gif-comments:load", err);
      return null;
    }
  );
}

function makeV188WatchPair(key, destroyFn) {
  return [
    function () {
      v188WatchEnabled[key] = true;
      if (!v188WatchUnsub && typeof onWatchEnter === "function") {
        v188WatchUnsub = onWatchEnter(function () { loadV188WatchChunk(); }, { immediate: true });
      }
      var loaded = getLoadedChunk("gif-comments");
      if (loaded) syncV188Watch(loaded);
      return true;
    },
    function () {
      v188WatchEnabled[key] = false;
      v188WatchInited[key] = false;
      var loaded = getLoadedChunk("gif-comments");
      if (loaded && typeof loaded[destroyFn] === "function") return loaded[destroyFn]();
      return true;
    },
  ];
}

var _cwo = makeV188WatchPair("cleanWatchOverlay", "destroyCleanWatchOverlay");
var _dmg = makeV188WatchPair("detachedMediaGuard", "destroyDetachedMediaGuard");
var _ch = makeV188WatchPair("creatorHearts", "destroyCreatorHearts");
var _cdn = makeV188WatchPair("cdnResilience", "destroyCdnResilience");
export var initCleanWatchOverlayLazy = _cwo[0];
export var destroyCleanWatchOverlayLazy = _cwo[1];
export var initDetachedMediaGuardLazy = _dmg[0];
export var destroyDetachedMediaGuardLazy = _dmg[1];
export var initCreatorHeartsLazy = _ch[0];
export var destroyCreatorHeartsLazy = _ch[1];
export var initCdnResilienceLazy = _cdn[0];
export var destroyCdnResilienceLazy = _cdn[1];

var _mrh = makeV188WatchPair("mostReplayedHeatmap", "destroyMostReplayedHeatmap");
var _sbs = makeV188WatchPair("sponsorBlockSubmitter", "destroySponsorBlockSubmitter");
export var initMostReplayedHeatmapLazy = _mrh[0];
export var destroyMostReplayedHeatmapLazy = _mrh[1];
export var initSponsorBlockSubmitterLazy = _sbs[0];
export var destroySponsorBlockSubmitterLazy = _sbs[1];

function callGifChunkAsync(fnName, fallback) {
  return function () {
    var args = arguments;
    var loaded = getLoadedChunk("gif-comments");
    if (loaded && typeof loaded[fnName] === "function") {
      syncV188Watch(loaded);
      return loaded[fnName].apply(null, args);
    }
    return loadV188WatchChunk().then(function (mod) {
      return mod && typeof mod[fnName] === "function" ? mod[fnName].apply(null, args) : fallback;
    });
  };
}

export var markSegmentStart = callGifChunkAsync("markSegmentStart", { ok: false });
export var markSegmentEnd = callGifChunkAsync("markSegmentEnd", { ok: false });
export var submitSponsorSegment = callGifChunkAsync("submitSponsorSegment", Promise.resolve({ ok: false }));
