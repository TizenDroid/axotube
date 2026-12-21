// On-demand chunk entry: GIF Comments hydration (chunks/gif-comments.js).
import {
  GIF_COMMENTS_STYLE_ID,
  GIF_CACHE_MAX,
  MAX_CONCURRENT_GIFS,
  normalizeCommentText,
  extractTvCommentGifStubs,
  extractWebGifAttachments,
  findDirectUnsupportedSlot,
  matchCommentGifEntry,
  initGifComments,
  destroyGifComments,
  clearGifCommentsCache,
} from "../features/gifComments.js";
import { initCleanWatchOverlay, destroyCleanWatchOverlay } from "../features/cleanWatchOverlay.js";
import { initDetachedMediaGuard, destroyDetachedMediaGuard } from "../features/detachedMediaGuard.js";
import { initCreatorHearts, destroyCreatorHearts } from "../features/creatorHearts.js";
import { initCdnResilience, destroyCdnResilience } from "../features/cdnResilience.js";
import { initMostReplayedHeatmap, destroyMostReplayedHeatmap } from "../features/mostReplayedHeatmap.js";
import {
  initSponsorBlockSubmitter,
  destroySponsorBlockSubmitter,
  markSegmentStart,
  markSegmentEnd,
  submitSponsorSegment,
} from "../features/sponsorblock/submitter.js";

(function () {
  var win = typeof window !== "undefined" ? window : null;
  if (!win) return;
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  win.__AXOTUBE_CHUNKS__["gif-comments"] = {
    GIF_COMMENTS_STYLE_ID: GIF_COMMENTS_STYLE_ID,
    GIF_CACHE_MAX: GIF_CACHE_MAX,
    MAX_CONCURRENT_GIFS: MAX_CONCURRENT_GIFS,
    normalizeCommentText: normalizeCommentText,
    extractTvCommentGifStubs: extractTvCommentGifStubs,
    extractWebGifAttachments: extractWebGifAttachments,
    findDirectUnsupportedSlot: findDirectUnsupportedSlot,
    matchCommentGifEntry: matchCommentGifEntry,
    initGifComments: initGifComments,
    destroyGifComments: destroyGifComments,
    clearGifCommentsCache: clearGifCommentsCache,
    initCleanWatchOverlay: initCleanWatchOverlay,
    destroyCleanWatchOverlay: destroyCleanWatchOverlay,
    initDetachedMediaGuard: initDetachedMediaGuard,
    destroyDetachedMediaGuard: destroyDetachedMediaGuard,
    initCreatorHearts: initCreatorHearts,
    destroyCreatorHearts: destroyCreatorHearts,
    initCdnResilience: initCdnResilience,
    destroyCdnResilience: destroyCdnResilience,
    initMostReplayedHeatmap: initMostReplayedHeatmap,
    destroyMostReplayedHeatmap: destroyMostReplayedHeatmap,
    initSponsorBlockSubmitter: initSponsorBlockSubmitter,
    destroySponsorBlockSubmitter: destroySponsorBlockSubmitter,
    markSegmentStart: markSegmentStart,
    markSegmentEnd: markSegmentEnd,
    submitSponsorSegment: submitSponsorSegment,
  };
})();
