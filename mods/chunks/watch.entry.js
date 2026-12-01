// On-demand chunk entry: Watch-only features (chunks/watch.js).
// Bundles SponsorBlock (+ bar/controller/fetcher/hud/skipper), Return YouTube Dislike,
// Cinema Zoom, Video Loop, Exact Upload Date, Remaining Time, and Live Tweaks.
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

function isSponsorBlockUndoActive() {
  if (configRead("enableSponsorBlock") === false) return false;
  if (configRead("enableSponsorBlockUndoSkip") === false) return false;
  var sb = typeof window !== "undefined" ? window.sponsorblock : null;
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
}

(function () {
  var win = typeof window !== "undefined" ? window : null;
  if (!win) return;
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  win.__AXOTUBE_CHUNKS__["watch"] = {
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
    destroyWatchChunk: destroyWatchChunk,
  };
})();
