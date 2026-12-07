import { TileRenderer, ShelfRenderer } from "../ui/ytUI.js";
import { getQueuedVideos } from "../core/runtimeState.js";
import { getQueuedVideoId } from "./videoQueuing.js";

function resolveQueuedId(v) {
  if (typeof getQueuedVideoId === "function") {
    return getQueuedVideoId(v);
  }
  return (v && v.tileRenderer && v.tileRenderer.contentId) || (v && v.contentId) || null;
}

// Adds the "Queued Videos" shelf to the top of the watch-next pivot when the
// user has queued videos.
export function injectQueuedVideosShelf(pivotContents) {
  var queue =
    typeof getQueuedVideos === "function"
      ? getQueuedVideos()
      : typeof window !== "undefined" && window.queuedVideos;
  if (!queue || !Array.isArray(queue.videos) || !queue.videos.length) return;
  var queuedVideosClone = queue.videos.slice();
  queuedVideosClone.unshift(
    TileRenderer("Clear Queue", { customAction: { action: "CLEAR_QUEUE" } }),
  );
  var lastIndex = -1;
  if (queue.lastVideoId) {
    for (var i = 0; i < queuedVideosClone.length; i++) {
      if (resolveQueuedId(queuedVideosClone[i]) === queue.lastVideoId) {
        lastIndex = i;
        break;
      }
    }
  }
  pivotContents.unshift(
    ShelfRenderer("Queued Videos", queuedVideosClone, lastIndex !== -1 ? lastIndex : 0),
  );
}
