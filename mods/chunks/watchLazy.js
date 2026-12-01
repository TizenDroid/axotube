// Thin lazy facade for Watch-only features (chunks/watch.js).
// Keeps SponsorBlock, Return YouTube Dislike, Cinema Zoom, Video Loop,
// Exact Upload Date, Remaining Time, and Live Tweaks out of the main boot bundle.
// Automatically loads chunks/watch.js on first watch-page enter (or via idle pre-warm).
// Strictly ES5-safe.
import { loadChunk, getLoadedChunk } from "../core/chunkLoader.js";
import { onWatchEnter } from "../shared/playerLifecycle.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";
import { t } from "../translations/t.js";

var enabledFeatures = {
  sponsorblock: false,
  returnDislike: false,
  remainingTime: false,
  liveTweaks: false,
  cinemaZoom: false,
  videoLoop: false,
  exactUploadDate: false,
};

var initializedFeatures = {
  sponsorblock: false,
  returnDislike: false,
  remainingTime: false,
  liveTweaks: false,
  cinemaZoom: false,
  videoLoop: false,
  exactUploadDate: false,
};

var unsubWatchEnter = null;
var unsubEarlyDateHook = null;
var earlyDateResponses = [];
var MAX_EARLY_DATE_RESPONSES = 8;

function stopEarlyDateHook() {
  if (typeof unsubEarlyDateHook === "function") {
    try {
      unsubEarlyDateHook();
    } catch (e) {}
    unsubEarlyDateHook = null;
  }
}

function ensureEarlyDateHook() {
  if (unsubEarlyDateHook || getLoadedChunk("watch") || typeof registerResponseHook !== "function") return;
  unsubEarlyDateHook = registerResponseHook(
    function watchLazyEarlyDateHook(r) {
      if (!r || typeof r !== "object") return;
      var mf = r.microformat && r.microformat.playerMicroformatRenderer;
      var vd = r.videoDetails;
      var hasPlayerDate = !!(
        (mf && (mf.publishDate || mf.uploadDate)) ||
        (vd && (vd.publishDate || vd.uploadDate))
      );
      var isNext = !!(r.contents && r.contents.singleColumnWatchNextResults) || !!r.currentVideoEndpoint;
      if (!hasPlayerDate && !isNext) return;
      var vid =
        (vd && typeof vd.videoId === "string" && vd.videoId) ||
        (r.currentVideoEndpoint &&
          r.currentVideoEndpoint.watchEndpoint &&
          r.currentVideoEndpoint.watchEndpoint.videoId) ||
        null;
      if (!vid) return;
      if (earlyDateResponses.length >= MAX_EARLY_DATE_RESPONSES) {
        earlyDateResponses.shift();
      }
      earlyDateResponses.push(r);
    },
    { name: "watchLazyEarlyDate", priority: 25 },
  );
}

function onChunkError(tag, err) {
  if (typeof reportNonFatal === "function") {
    reportNonFatal(tag, err);
  }
  try {
    console.warn("[AxoTube:watch] Failed to load watch chunk:", err);
  } catch (e) {}
}

function tr(translateFn, key, fallback) {
  var fn = typeof translateFn === "function" ? translateFn : t;
  if (typeof fn === "function") {
    try {
      var val = fn(key);
      if (typeof val === "string" && val && val !== key) return val;
    } catch (e) {}
  }
  return fallback;
}

function syncEnabledFeatures(mod) {
  if (!mod) return;
  if (enabledFeatures.sponsorblock && !initializedFeatures.sponsorblock && typeof mod.initSponsorBlock === "function") {
    initializedFeatures.sponsorblock = true;
    mod.initSponsorBlock();
  }
  if (enabledFeatures.returnDislike && !initializedFeatures.returnDislike && typeof mod.initReturnDislike === "function") {
    initializedFeatures.returnDislike = true;
    mod.initReturnDislike();
  }
  if (enabledFeatures.remainingTime && !initializedFeatures.remainingTime && typeof mod.initRemainingTime === "function") {
    initializedFeatures.remainingTime = true;
    mod.initRemainingTime();
  }
  if (enabledFeatures.liveTweaks && !initializedFeatures.liveTweaks && typeof mod.initLiveTweaks === "function") {
    initializedFeatures.liveTweaks = true;
    mod.initLiveTweaks();
  }
  if (enabledFeatures.cinemaZoom && !initializedFeatures.cinemaZoom && typeof mod.initCinemaZoom === "function") {
    initializedFeatures.cinemaZoom = true;
    mod.initCinemaZoom();
  }
  if (enabledFeatures.videoLoop && !initializedFeatures.videoLoop && typeof mod.initVideoLoop === "function") {
    initializedFeatures.videoLoop = true;
    mod.initVideoLoop();
  }
  if (earlyDateResponses.length > 0 && typeof mod.captureUploadDateFromResponse === "function") {
    var pending = earlyDateResponses.slice();
    earlyDateResponses.length = 0;
    for (var dIdx = 0; dIdx < pending.length; dIdx++) {
      try {
        mod.captureUploadDateFromResponse(pending[dIdx]);
      } catch (e) {}
    }
  }
  stopEarlyDateHook();
  if (enabledFeatures.exactUploadDate && !initializedFeatures.exactUploadDate && typeof mod.initExactUploadDate === "function") {
    initializedFeatures.exactUploadDate = true;
    mod.initExactUploadDate();
  }
}

export function ensureWatchChunkLoaded() {
  var loaded = getLoadedChunk("watch");
  if (loaded) {
    syncEnabledFeatures(loaded);
    return Promise.resolve(loaded);
  }
  return loadChunk("watch").then(
    function (mod) {
      if (mod) syncEnabledFeatures(mod);
      return mod;
    },
    function (err) {
      onChunkError("chunks:watch:load", err);
      return null;
    },
  );
}

function ensureWatchEnterTrigger() {
  if (unsubWatchEnter || typeof onWatchEnter !== "function") return;
  unsubWatchEnter = onWatchEnter(
    function () {
      ensureWatchChunkLoaded();
    },
    { immediate: true },
  );
}

function registerLazyFeature(key) {
  enabledFeatures[key] = true;
  ensureWatchEnterTrigger();
  var loaded = getLoadedChunk("watch");
  if (loaded) syncEnabledFeatures(loaded);
  return true;
}

function destroyLazyFeature(key, destroyMethod) {
  enabledFeatures[key] = false;
  initializedFeatures[key] = false;
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded[destroyMethod] === "function") {
    return loaded[destroyMethod]();
  }
  return true;
}

export function initSponsorBlockLazy() {
  return registerLazyFeature("sponsorblock");
}
export function destroySponsorBlockLazy() {
  return destroyLazyFeature("sponsorblock", "destroySponsorBlock");
}

export function initReturnDislikeLazy() {
  return registerLazyFeature("returnDislike");
}
export function destroyReturnDislikeLazy() {
  return destroyLazyFeature("returnDislike", "destroyReturnDislike");
}

export function initRemainingTimeLazy() {
  return registerLazyFeature("remainingTime");
}
export function destroyRemainingTimeLazy() {
  return destroyLazyFeature("remainingTime", "destroyRemainingTime");
}

export function initLiveTweaksLazy() {
  return registerLazyFeature("liveTweaks");
}
export function destroyLiveTweaksLazy() {
  return destroyLazyFeature("liveTweaks", "destroyLiveTweaks");
}

export function initCinemaZoomLazy() {
  return registerLazyFeature("cinemaZoom");
}
export function destroyCinemaZoomLazy() {
  return destroyLazyFeature("cinemaZoom", "destroyCinemaZoom");
}

export function initVideoLoopLazy() {
  return registerLazyFeature("videoLoop");
}
export function destroyVideoLoopLazy() {
  return destroyLazyFeature("videoLoop", "destroyVideoLoop");
}

export function initExactUploadDateLazy() {
  ensureEarlyDateHook();
  return registerLazyFeature("exactUploadDate");
}
export function destroyExactUploadDateLazy() {
  stopEarlyDateHook();
  earlyDateResponses.length = 0;
  return destroyLazyFeature("exactUploadDate", "destroyExactUploadDate");
}

export function destroyWatchChunk() {
  stopEarlyDateHook();
  earlyDateResponses.length = 0;
  if (typeof unsubWatchEnter === "function") {
    try {
      unsubWatchEnter();
    } catch (e) {}
    unsubWatchEnter = null;
  }
  var keys = Object.keys(enabledFeatures);
  for (var i = 0; i < keys.length; i++) {
    enabledFeatures[keys[i]] = false;
    initializedFeatures[keys[i]] = false;
  }
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.destroyWatchChunk === "function") {
    loaded.destroyWatchChunk();
  }
}

// ── Thin Action & Query Stubs ────────────────────────────────────────────────

export function isSponsorBlockUndoActive() {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.isSponsorBlockUndoActive === "function") {
    return !!loaded.isSponsorBlockUndoActive();
  }
  return false;
}

export function getLoopMode() {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.getLoopMode === "function") {
    return loaded.getLoopMode();
  }
  return "off";
}

export function getLoopButtonLabel(translateFn, modeOverride) {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.getLoopButtonLabel === "function") {
    return loaded.getLoopButtonLabel(translateFn, modeOverride);
  }
  return tr(translateFn, "player.loopOff", "Loop: Off");
}

export function getCinemaZoom(depsOverride) {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.getCinemaZoom === "function") {
    return loaded.getCinemaZoom(depsOverride);
  }
  return "default";
}

export function getCinemaZoomLabel(translateFn, modeOverride) {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.getCinemaZoomLabel === "function") {
    return loaded.getCinemaZoomLabel(translateFn, modeOverride);
  }
  return tr(translateFn, "settings.playback.cinemaZoom.default", "Default");
}

export function cycleCinemaZoom(depsOverride) {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.cycleCinemaZoom === "function") {
    syncEnabledFeatures(loaded);
    return loaded.cycleCinemaZoom(depsOverride);
  }
  return ensureWatchChunkLoaded().then(function (mod) {
    if (mod && typeof mod.cycleCinemaZoom === "function") {
      return mod.cycleCinemaZoom(depsOverride);
    }
    return "default";
  });
}

export function cycleLoopMode(depsOverride) {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.cycleLoopMode === "function") {
    syncEnabledFeatures(loaded);
    return loaded.cycleLoopMode(depsOverride);
  }
  return ensureWatchChunkLoaded().then(function (mod) {
    if (mod && typeof mod.cycleLoopMode === "function") {
      return mod.cycleLoopMode(depsOverride);
    }
    return "off";
  });
}

export var cycleLoop = cycleLoopMode;

export function jumpToLiveEdge(depsOverride) {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.jumpToLiveEdge === "function") {
    syncEnabledFeatures(loaded);
    return loaded.jumpToLiveEdge(depsOverride);
  }
  return ensureWatchChunkLoaded().then(function (mod) {
    if (mod && typeof mod.jumpToLiveEdge === "function") {
      return mod.jumpToLiveEdge(depsOverride);
    }
    return false;
  });
}

export function jumpToHighlight(depsOverride) {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.jumpToHighlight === "function") {
    syncEnabledFeatures(loaded);
    return loaded.jumpToHighlight(depsOverride);
  }
  return ensureWatchChunkLoaded().then(function (mod) {
    if (mod && typeof mod.jumpToHighlight === "function") {
      return mod.jumpToHighlight(depsOverride);
    }
    return false;
  });
}

export function undoLastSkip() {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.undoLastSkip === "function") {
    return loaded.undoLastSkip();
  }
  return false;
}

export function voteLastSkippedSegment(type, depsOverride) {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.voteLastSkippedSegment === "function") {
    return loaded.voteLastSkippedSegment(type, depsOverride);
  }
  return Promise.resolve(false);
}

export function prefetchSponsorBlock(videoId) {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.prefetchSponsorBlock === "function") {
    return loaded.prefetchSponsorBlock(videoId);
  }
  return Promise.resolve(null);
}

export function prefetchReturnDislike(videoId) {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.prefetchReturnDislike === "function") {
    return loaded.prefetchReturnDislike(videoId);
  }
  return Promise.resolve(null);
}

export function formatDislikeCount(count) {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.formatDislikeCount === "function") {
    return loaded.formatDislikeCount(count);
  }
  if (typeof count !== "number" || !isFinite(count) || count < 0) return "";
  if (count >= 999950000) return (count / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
  if (count >= 999950) return (count / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  if (count >= 1000) return (count / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
  return String(Math.round(count));
}

export function getCachedVoteData(videoId, now) {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.getCachedVoteData === "function") {
    return loaded.getCachedVoteData(videoId, now);
  }
  return undefined;
}

export function fetchVoteData(videoId, options) {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.fetchVoteData === "function") {
    return loaded.fetchVoteData(videoId, options);
  }
  return ensureWatchChunkLoaded().then(function (mod) {
    if (mod && typeof mod.fetchVoteData === "function") {
      return mod.fetchVoteData(videoId, options);
    }
    return null;
  });
}

export function getCachedSponsorBlockSegments(videoId) {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.getCachedSponsorBlockSegments === "function") {
    return loaded.getCachedSponsorBlockSegments(videoId);
  }
  return null;
}

export function fetchSponsorBlockSegments(videoId) {
  var loaded = getLoadedChunk("watch");
  if (loaded && typeof loaded.fetchSponsorBlockSegments === "function") {
    return loaded.fetchSponsorBlockSegments(videoId);
  }
  return ensureWatchChunkLoaded().then(function (mod) {
    if (mod && typeof mod.fetchSponsorBlockSegments === "function") {
      return mod.fetchSponsorBlockSegments(videoId);
    }
    return [];
  });
}
