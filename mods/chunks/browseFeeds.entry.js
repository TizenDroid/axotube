// On-demand browse feed & tile enhancers chunk (chunks/browse-feeds.js).
import { registerChunk } from "../core/chunkLoader.js";
import { initDeArrow, deArrowTitleFor, getDeArrowData, getOriginalTile } from "../features/deArrow.js";
import { applyDeArrowPeek } from "../features/deArrowPeek.js";
import { addLongPress, initLongPressPanel, destroyLongPressPanel } from "../features/longPressMenu.js";
import {
  initContinueWatchingShelf,
  destroyContinueWatchingShelf,
  injectContinueWatchingShelf,
  removeContinueWatchingEntry,
  clearContinueWatching,
} from "../features/continueWatchingShelf.js";
import {
  initWatchedVideosDimmer,
  destroyWatchedVideosDimmer,
  applySeparateWatchedShelf,
  hideVideo,
} from "../features/hideWatchedVideos.js";
import { initPreviewTeardown, destroyPreviewTeardown, addPreviews } from "../features/videoPreviews.js";

registerChunk("browse-feeds", {
  initDeArrow: initDeArrow,
  deArrowTitleFor: deArrowTitleFor,
  getDeArrowData: getDeArrowData,
  getOriginalTile: getOriginalTile,
  applyDeArrowPeek: applyDeArrowPeek,
  addLongPress: addLongPress,
  initLongPressPanel: initLongPressPanel,
  destroyLongPressPanel: destroyLongPressPanel,
  initContinueWatchingShelf: initContinueWatchingShelf,
  destroyContinueWatchingShelf: destroyContinueWatchingShelf,
  injectContinueWatchingShelf: injectContinueWatchingShelf,
  removeContinueWatchingEntry: removeContinueWatchingEntry,
  clearContinueWatching: clearContinueWatching,
  initWatchedVideosDimmer: initWatchedVideosDimmer,
  destroyWatchedVideosDimmer: destroyWatchedVideosDimmer,
  applySeparateWatchedShelf: applySeparateWatchedShelf,
  hideVideo: hideVideo,
  initPreviewTeardown: initPreviewTeardown,
  destroyPreviewTeardown: destroyPreviewTeardown,
  addPreviews: addPreviews,
});
