// On-demand chunk entry: Core watch-page features (chunks/watch.js).
import { getSponsorBlock } from "../core/runtimeState.js";
import { configRead } from "../config.js";
import {
  initSponsorBlock,
  destroySponsorBlock,
  undoLastSkip,
  getLastSkippedSegment,
  getCachedSponsorBlockSegments,
  fetchSponsorBlockSegments,
  prefetchSponsorBlock,
  voteOnSegment,
  getOrCreateSponsorBlockUserId,
  jumpToHighlight,
  voteLastSkippedSegment,
} from "../features/sponsorblock.js";
import { isWithinUndoWallWindow } from "../features/sponsorblock/skipper.js";
import {
  initSponsorBlockSubmitter,
  destroySponsorBlockSubmitter,
  markSegmentStart,
  markSegmentEnd,
  submitSponsorSegment,
} from "../features/sponsorblock/submitter.js";
import {
  initReturnDislike,
  destroyReturnDislike,
  formatDislikeCount,
  getCachedVoteData,
  fetchVoteData,
  prefetchReturnDislike,
} from "../features/returnDislike.js";
import {
  initCinemaZoom,
  destroyCinemaZoom,
  cycleCinemaZoom,
  setCinemaZoom,
  getCinemaZoom,
  getCinemaZoomLabel,
} from "../features/cinemaZoom.js";
import {
  initVideoLoop,
  destroyVideoLoop,
  cycleLoopMode,
  getLoopMode,
  setLoopMode,
  getLoopButtonLabel,
} from "../features/videoLoop.js";
import {
  initExactUploadDate,
  destroyExactUploadDate,
  getExactUploadDate,
  captureUploadDateFromResponse,
} from "../features/exactUploadDate.js";
import {
  initRemainingTime,
  destroyRemainingTime,
} from "../features/remainingTime.js";
import {
  initLiveTweaks,
  destroyLiveTweaks,
  jumpToLiveEdge,
} from "../features/liveTweaks.js";
import {
  initChapterStrip,
  destroyChapterStrip,
  jumpNextChapter,
  jumpPrevChapter,
  openChapterStrip,
  closeChapterStrip,
  captureChaptersFromResponse,
  getChaptersForVideo,
  hasChaptersForVideo,
} from "../features/chapterStrip.js";
import {
  initCleanWatchOverlay,
  destroyCleanWatchOverlay,
} from "../features/cleanWatchOverlay.js";
import {
  initDetachedMediaGuard,
  destroyDetachedMediaGuard,
} from "../features/detachedMediaGuard.js";

var WATCH_FEATURE_INITS = [
  ["sponsorblock", initSponsorBlock],
  ["returnDislike", initReturnDislike],
  ["remainingTime", initRemainingTime],
  ["liveTweaks", initLiveTweaks],
  ["cinemaZoom", initCinemaZoom],
  ["videoLoop", initVideoLoop],
  ["sponsorBlockSubmitter", initSponsorBlockSubmitter],
  ["cleanWatchOverlay", initCleanWatchOverlay],
  ["detachedMediaGuard", initDetachedMediaGuard],
];

function syncWatchFeatures(enabledFeatures, initializedFeatures, earlyDateResponses) {
  var enabled = enabledFeatures || {};
  var inited = initializedFeatures || {};
  for (var i = 0; i < WATCH_FEATURE_INITS.length; i++) {
    var key = WATCH_FEATURE_INITS[i][0];
    var fn = WATCH_FEATURE_INITS[i][1];
    if (enabled[key] && !inited[key] && typeof fn === "function") {
      inited[key] = true;
      fn();
    }
  }
  if (Array.isArray(earlyDateResponses) && earlyDateResponses.length > 0) {
    for (var j = 0; j < earlyDateResponses.length; j++) {
      try {
        captureUploadDateFromResponse(earlyDateResponses[j]);
      } catch (e) {}
      try {
        captureChaptersFromResponse(earlyDateResponses[j]);
      } catch (e) {}
    }
  }
  if (enabled.exactUploadDate && !inited.exactUploadDate && typeof initExactUploadDate === "function") {
    inited.exactUploadDate = true;
    initExactUploadDate();
  }
  if (enabled.chapterStrip && !inited.chapterStrip && typeof initChapterStrip === "function") {
    inited.chapterStrip = true;
    initChapterStrip();
  }
}

function isSponsorBlockUndoActive() {
  if (configRead("enableSponsorBlock") === false) return false;
  if (configRead("enableSponsorBlockUndoSkip") === false) return false;
  var sb = typeof getSponsorBlock === "function" ? getSponsorBlock() : null;
  if (!sb || !sb.lastSkippedSegment) return false;
  if (typeof isWithinUndoWallWindow === "function") {
    return isWithinUndoWallWindow(sb.lastSkippedSegment, Date.now());
  }
  return false;
}

function destroyWatchChunk() {
  try { destroySponsorBlock(); } catch (e) {}
  try { destroyReturnDislike(); } catch (e) {}
  try { destroyCinemaZoom(); } catch (e) {}
  try { destroyVideoLoop(); } catch (e) {}
  try { destroyExactUploadDate(); } catch (e) {}
  try { destroyRemainingTime(); } catch (e) {}
  try { destroyLiveTweaks(); } catch (e) {}
  try { destroyChapterStrip(); } catch (e) {}
  try { destroySponsorBlockSubmitter(); } catch (e) {}
  try { destroyCleanWatchOverlay(); } catch (e) {}
  try { destroyDetachedMediaGuard(); } catch (e) {}
}

(function () {
  var win = typeof window !== "undefined" ? window : null;
  if (!win) return;
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  win.__AXOTUBE_CHUNKS__["watch"] = {
    syncWatchFeatures: syncWatchFeatures,
    initSponsorBlock: initSponsorBlock,
    destroySponsorBlock: destroySponsorBlock,
    undoLastSkip: undoLastSkip,
    getLastSkippedSegment: getLastSkippedSegment,
    getCachedSponsorBlockSegments: getCachedSponsorBlockSegments,
    fetchSponsorBlockSegments: fetchSponsorBlockSegments,
    prefetchSponsorBlock: prefetchSponsorBlock,
    voteOnSegment: voteOnSegment,
    getOrCreateSponsorBlockUserId: getOrCreateSponsorBlockUserId,
    jumpToHighlight: jumpToHighlight,
    voteLastSkippedSegment: voteLastSkippedSegment,
    isWithinUndoWallWindow: isWithinUndoWallWindow,
    isSponsorBlockUndoActive: isSponsorBlockUndoActive,
    initReturnDislike: initReturnDislike,
    destroyReturnDislike: destroyReturnDislike,
    formatDislikeCount: formatDislikeCount,
    getCachedVoteData: getCachedVoteData,
    fetchVoteData: fetchVoteData,
    prefetchReturnDislike: prefetchReturnDislike,
    initCinemaZoom: initCinemaZoom,
    destroyCinemaZoom: destroyCinemaZoom,
    cycleCinemaZoom: cycleCinemaZoom,
    setCinemaZoom: setCinemaZoom,
    getCinemaZoom: getCinemaZoom,
    getCinemaZoomLabel: getCinemaZoomLabel,
    initVideoLoop: initVideoLoop,
    destroyVideoLoop: destroyVideoLoop,
    cycleLoopMode: cycleLoopMode,
    cycleLoop: cycleLoopMode,
    getLoopMode: getLoopMode,
    setLoopMode: setLoopMode,
    getLoopButtonLabel: getLoopButtonLabel,
    initExactUploadDate: initExactUploadDate,
    destroyExactUploadDate: destroyExactUploadDate,
    getExactUploadDate: getExactUploadDate,
    captureUploadDateFromResponse: captureUploadDateFromResponse,
    initRemainingTime: initRemainingTime,
    destroyRemainingTime: destroyRemainingTime,
    initLiveTweaks: initLiveTweaks,
    destroyLiveTweaks: destroyLiveTweaks,
    jumpToLiveEdge: jumpToLiveEdge,
    initChapterStrip: initChapterStrip,
    destroyChapterStrip: destroyChapterStrip,
    jumpNextChapter: jumpNextChapter,
    jumpPrevChapter: jumpPrevChapter,
    openChapterStrip: openChapterStrip,
    closeChapterStrip: closeChapterStrip,
    captureChaptersFromResponse: captureChaptersFromResponse,
    getChaptersForVideo: getChaptersForVideo,
    hasChaptersForVideo: hasChaptersForVideo,
    initSponsorBlockSubmitter: initSponsorBlockSubmitter,
    destroySponsorBlockSubmitter: destroySponsorBlockSubmitter,
    markSegmentStart: markSegmentStart,
    markSegmentEnd: markSegmentEnd,
    submitSponsorSegment: submitSponsorSegment,
    initCleanWatchOverlay: initCleanWatchOverlay,
    destroyCleanWatchOverlay: destroyCleanWatchOverlay,
    initDetachedMediaGuard: initDetachedMediaGuard,
    destroyDetachedMediaGuard: destroyDetachedMediaGuard,
    destroyWatchChunk: destroyWatchChunk,
  };
})();
