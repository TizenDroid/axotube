import { TileRenderer, ShelfRenderer } from "../ui/ytUI.js";
import { getQueuedVideos } from "../core/runtimeState.js";

// Adds the "Queued Videos" shelf to the top of the watch-next pivot when the
// user has queued videos.
export function injectQueuedVideosShelf(pivotContents) {
  const queue = typeof getQueuedVideos === "function" ? getQueuedVideos() : (typeof window !== "undefined" && window.queuedVideos);
  if (!queue || !Array.isArray(queue.videos) || !queue.videos.length) return;
  const queuedVideosClone = queue.videos.slice();
  queuedVideosClone.unshift(
    TileRenderer("Clear Queue", { customAction: { action: "CLEAR_QUEUE" } }),
  );
  const lastIndex = queuedVideosClone.findIndex(
    (v) => v.contentId === queue.lastVideoId,
  );
  pivotContents.unshift(
    ShelfRenderer("Queued Videos", queuedVideosClone, lastIndex !== -1 ? lastIndex : 0),
  );
}
