// Readable lazy facade for the core watch-page chunk (chunks/watch.js).
// Loads on watch enter and replays buffered early watch/player responses for
// exact upload date and chapter strip parsing.
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";
import { onWatchEnter } from "../shared/playerLifecycle.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import { t } from "../translations/t.js";

var CHUNK_ID = "watch";
var enabledFeatures = {};
var initializedFeatures = {};
var unsubWatchEnter = null;
var unsubEarlyResponse = null;
var earlyResponses = [];

function getWatchChunk() {
  return getLoadedChunk(CHUNK_ID);
}

function stopEarlyResponseBuffer() {
  if (typeof unsubEarlyResponse === "function") {
    try {
      unsubEarlyResponse();
    } catch (e) {}
    unsubEarlyResponse = null;
  }
}

function startEarlyResponseBuffer() {
  if (unsubEarlyResponse || getWatchChunk() || typeof registerResponseHook !== "function") {
    return;
  }
  unsubEarlyResponse = registerResponseHook(
    function (payload) {
      if (!payload || typeof payload !== "object") return;
      var microformat = payload.microformat && payload.microformat.playerMicroformatRenderer;
      var details = payload.videoDetails;
      var endpoint = payload.currentVideoEndpoint;
      var videoId =
        (details && details.videoId) ||
        (endpoint && endpoint.watchEndpoint && endpoint.watchEndpoint.videoId);
      var hasRelevantData =
        (microformat && (microformat.publishDate || microformat.uploadDate)) ||
        (details && (details.publishDate || details.uploadDate)) ||
        (payload.contents && payload.contents.singleColumnWatchNextResults) ||
        payload.playerOverlays ||
        payload.engagementPanels ||
        endpoint;
      if (!videoId || !hasRelevantData) return;
      if (earlyResponses.length >= 8) earlyResponses.shift();
      earlyResponses.push(payload);
    },
    { name: "watchLazyEarlyDate", priority: 25 }
  );
}

function maybeClearEarlyResponseBuffer() {
  if (!enabledFeatures.exactUploadDate && !enabledFeatures.chapterStrip) {
    stopEarlyResponseBuffer();
    earlyResponses.length = 0;
  }
}

function syncLoadedWatchChunk(mod) {
  if (!mod) return;
  if (typeof mod.syncWatchFeatures === "function") {
    mod.syncWatchFeatures(enabledFeatures, initializedFeatures, earlyResponses);
  }
  earlyResponses.length = 0;
  stopEarlyResponseBuffer();
}

export function ensureWatchChunkLoaded(notifyUser) {
  var loaded = getWatchChunk();
  if (loaded) {
    syncLoadedWatchChunk(loaded);
    return Promise.resolve(loaded);
  }
  return loadChunk(CHUNK_ID).then(
    function (mod) {
      if (mod) syncLoadedWatchChunk(mod);
      return mod;
    },
    function (err) {
      handleChunkError("chunks:watch:load", err, notifyUser ? { notifyUser: true } : null);
      return null;
    }
  );
}

function makeWatchFeaturePair(featureKey, onInitHook, onDestroyHook) {
  var destroyMethod =
    "destroy" +
    (featureKey === "sponsorblock"
      ? "SponsorBlock"
      : featureKey.charAt(0).toUpperCase() + featureKey.slice(1));

  function initLazy() {
    if (typeof onInitHook === "function") onInitHook();
    enabledFeatures[featureKey] = true;
    if (!unsubWatchEnter && typeof onWatchEnter === "function") {
      unsubWatchEnter = onWatchEnter(
        function () {
          ensureWatchChunkLoaded();
        },
        { immediate: true }
      );
    }
    var loaded = getWatchChunk();
    if (loaded) syncLoadedWatchChunk(loaded);
    return true;
  }

  function destroyLazy() {
    enabledFeatures[featureKey] = false;
    initializedFeatures[featureKey] = false;
    if (typeof onDestroyHook === "function") onDestroyHook();
    var loaded = getWatchChunk();
    if (loaded && typeof loaded[destroyMethod] === "function") {
      return loaded[destroyMethod]();
    }
    return true;
  }

  return [initLazy, destroyLazy];
}

function callIfLoaded(fnName, fallback) {
  return function () {
    var mod = getWatchChunk();
    if (mod && typeof mod[fnName] === "function") {
      return mod[fnName].apply(null, arguments);
    }
    return typeof fallback === "function" ? fallback.apply(null, arguments) : fallback;
  };
}

function callAfterLoad(fnName, fallback, notifyUser) {
  return function () {
    var args = arguments;
    var mod = getWatchChunk();
    if (mod && typeof mod[fnName] === "function") {
      syncLoadedWatchChunk(mod);
      return mod[fnName].apply(null, args);
    }
    return ensureWatchChunkLoaded(notifyUser).then(function (loaded) {
      return loaded && typeof loaded[fnName] === "function"
        ? loaded[fnName].apply(null, args)
        : fallback;
    });
  };
}

function fallbackLabel(key, defaultText) {
  return function (translator) {
    var fn = typeof translator === "function" ? translator : t;
    try {
      var val = typeof fn === "function" && fn(key, defaultText);
      if (typeof val === "string" && val && val !== key) return val;
    } catch (e) {}
    return defaultText;
  };
}

function fallbackFormatDislikeCount(n) {
  if (typeof n !== "number" || !isFinite(n) || n < 0) return "";
  function scaled(div, suffix) {
    return (n / div).toFixed(1).replace(/\.0$/, "") + suffix;
  }
  if (n >= 999950000) return scaled(1e9, "B");
  if (n >= 999950) return scaled(1e6, "M");
  if (n >= 1000) return scaled(1e3, "K");
  return String(Math.round(n));
}

export function destroyWatchChunk() {
  stopEarlyResponseBuffer();
  earlyResponses.length = 0;
  if (typeof unsubWatchEnter === "function") {
    try {
      unsubWatchEnter();
    } catch (e) {}
    unsubWatchEnter = null;
  }
  enabledFeatures = {};
  initializedFeatures = {};
  var loaded = getWatchChunk();
  if (loaded && typeof loaded.destroyWatchChunk === "function") {
    loaded.destroyWatchChunk();
  }
}

var sponsorBlockPair = makeWatchFeaturePair("sponsorblock");
var returnDislikePair = makeWatchFeaturePair("returnDislike");
var remainingTimePair = makeWatchFeaturePair("remainingTime");
var liveTweaksPair = makeWatchFeaturePair("liveTweaks");
var cinemaZoomPair = makeWatchFeaturePair("cinemaZoom");
var videoLoopPair = makeWatchFeaturePair("videoLoop");
var exactUploadDatePair = makeWatchFeaturePair(
  "exactUploadDate",
  startEarlyResponseBuffer,
  maybeClearEarlyResponseBuffer
);
var chapterStripPair = makeWatchFeaturePair(
  "chapterStrip",
  startEarlyResponseBuffer,
  maybeClearEarlyResponseBuffer
);
var sponsorBlockSubmitterPair = makeWatchFeaturePair("sponsorBlockSubmitter");
var cleanWatchOverlayPair = makeWatchFeaturePair("cleanWatchOverlay");
var detachedMediaGuardPair = makeWatchFeaturePair("detachedMediaGuard");

export var initSponsorBlockLazy = sponsorBlockPair[0];
export var destroySponsorBlockLazy = sponsorBlockPair[1];
export var initReturnDislikeLazy = returnDislikePair[0];
export var destroyReturnDislikeLazy = returnDislikePair[1];
export var initRemainingTimeLazy = remainingTimePair[0];
export var destroyRemainingTimeLazy = remainingTimePair[1];
export var initLiveTweaksLazy = liveTweaksPair[0];
export var destroyLiveTweaksLazy = liveTweaksPair[1];
export var initCinemaZoomLazy = cinemaZoomPair[0];
export var destroyCinemaZoomLazy = cinemaZoomPair[1];
export var initVideoLoopLazy = videoLoopPair[0];
export var destroyVideoLoopLazy = videoLoopPair[1];
export var initExactUploadDateLazy = exactUploadDatePair[0];
export var destroyExactUploadDateLazy = exactUploadDatePair[1];
export var initChapterStripLazy = chapterStripPair[0];
export var destroyChapterStripLazy = chapterStripPair[1];
export var initSponsorBlockSubmitterLazy = sponsorBlockSubmitterPair[0];
export var destroySponsorBlockSubmitterLazy = sponsorBlockSubmitterPair[1];
export var initCleanWatchOverlayLazy = cleanWatchOverlayPair[0];
export var destroyCleanWatchOverlayLazy = cleanWatchOverlayPair[1];
export var initDetachedMediaGuardLazy = detachedMediaGuardPair[0];
export var destroyDetachedMediaGuardLazy = detachedMediaGuardPair[1];

export var isSponsorBlockUndoActive = callIfLoaded("isSponsorBlockUndoActive", false);
export var getLoopMode = callIfLoaded("getLoopMode", "off");
export var getLoopButtonLabel = callIfLoaded(
  "getLoopButtonLabel",
  fallbackLabel("player.loopOff", "Loop: Off")
);
export var getCinemaZoom = callIfLoaded("getCinemaZoom", "default");
export var getCinemaZoomLabel = callIfLoaded(
  "getCinemaZoomLabel",
  fallbackLabel("settings.playback.cinemaZoom.default", "Default")
);
export var cycleCinemaZoom = callAfterLoad("cycleCinemaZoom", "default", true);
export var cycleLoopMode = callAfterLoad("cycleLoopMode", "off", true);
export var cycleLoop = cycleLoopMode;
export var jumpToLiveEdge = callAfterLoad("jumpToLiveEdge", false, true);
export var jumpToHighlight = callAfterLoad("jumpToHighlight", false, true);
export var undoLastSkip = callIfLoaded("undoLastSkip", false);
export var voteLastSkippedSegment = callIfLoaded("voteLastSkippedSegment", function () {
  return Promise.resolve(false);
});
export var prefetchSponsorBlock = callIfLoaded("prefetchSponsorBlock", function () {
  return Promise.resolve(null);
});
export var prefetchReturnDislike = callIfLoaded("prefetchReturnDislike", function () {
  return Promise.resolve(null);
});
export var formatDislikeCount = callIfLoaded("formatDislikeCount", fallbackFormatDislikeCount);
export var getCachedVoteData = callIfLoaded("getCachedVoteData", undefined);
export var fetchVoteData = callAfterLoad("fetchVoteData", null);
export var getCachedSponsorBlockSegments = callIfLoaded("getCachedSponsorBlockSegments", null);
export var fetchSponsorBlockSegments = callAfterLoad("fetchSponsorBlockSegments", []);
export var hasChaptersForVideo = callIfLoaded("hasChaptersForVideo", false);
export var openChapterStrip = callAfterLoad("openChapterStrip", false, true);
export var closeChapterStrip = callIfLoaded("closeChapterStrip", undefined);
export var jumpNextChapter = callAfterLoad("jumpNextChapter", false, true);
export var jumpPrevChapter = callAfterLoad("jumpPrevChapter", false, true);
export var markSegmentStart = callAfterLoad("markSegmentStart", { ok: false }, true);
export var markSegmentEnd = callAfterLoad("markSegmentEnd", { ok: false }, true);
export var submitSponsorSegment = callAfterLoad("submitSponsorSegment", { ok: false }, true);
