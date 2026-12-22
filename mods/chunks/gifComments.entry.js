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
  };
})();
