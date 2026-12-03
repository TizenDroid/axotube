// Video queue. Plays the queued videos one after another when the current one ends.
//
// The state listener follows the live player. playerLifecycle reports each new
// player element (YouTube can replace it during navigation), and the listener is
// moved to the new element. The old element's listener is removed, so a dead
// element is never left holding one.
import resolveCommand from "../resolveCommand.js";
import { watchPlayer } from "../shared/playerLifecycle.js";
import { getQueuedVideos } from "../core/runtimeState.js";

import { scheduleTimeout } from "../shared/scheduler.js";
function getQueue() {
  return typeof getQueuedVideos === "function"
    ? getQueuedVideos()
    : (typeof window !== "undefined" && window.queuedVideos) || { videos: [], lastVideoId: null, currentIndex: -1 };
}

function getVideoId(entry) {
  return entry && entry.tileRenderer && entry.tileRenderer.contentId;
}

function playQueueIndex(index) {
  const queue = getQueue();
  const entry = queue.videos[index];
  const endpoint = entry && entry.tileRenderer && entry.tileRenderer.onSelectCommand;
  if (!endpoint) return false;
  queue.currentIndex = index;
  queue.lastVideoId = getVideoId(entry) || null;
  scheduleTimeout(() => resolveCommand(endpoint), 500);
  return true;
}

export function playNextQueuedVideo() {
  const queue = getQueue();
  if (!queue || !Array.isArray(queue.videos) || queue.videos.length === 0) return false;
  const nextIndex = queue.currentIndex + 1;
  if (nextIndex >= 0 && nextIndex < queue.videos.length) {
    return playQueueIndex(nextIndex);
  }
  return false;
}

export function playPrevQueuedVideo() {
  const queue = getQueue();
  if (!queue || !Array.isArray(queue.videos) || queue.videos.length === 0) return false;
  const prevIndex = queue.currentIndex - 1;
  if (prevIndex >= 0 && prevIndex < queue.videos.length) {
    return playQueueIndex(prevIndex);
  }
  return false;
}

function clearQueue() {
  const queue = getQueue();
  queue.currentIndex = -1;
  queue.lastVideoId = null;
  resolveCommand({ customAction: { action: "CLEAR_QUEUE" } });
}

function handleStateChange(player) {
  const playerStateObject = player.getPlayerStateObject();
  const videoData = player.getVideoData();
  const queue = getQueue();
  if (queue.videos.length === 0) {
    queue.currentIndex = -1;
    queue.lastVideoId = null;
    return;
  }

  if (playerStateObject.isEnded) {
    let index = queue.currentIndex;
    if (index < 0 || index >= queue.videos.length) {
      index = queue.videos.findIndex((v) => getVideoId(v) === videoData.video_id);
    }

    if (index !== -1) {
      const nextIndex = index + 1;
      if (nextIndex < queue.videos.length && playQueueIndex(nextIndex)) return;
      clearQueue();
      return;
    }

    if (queue.currentIndex + 1 < queue.videos.length && playQueueIndex(queue.currentIndex + 1))
      return;
    if (playQueueIndex(0)) return;
    clearQueue();
    return;
  }

  if (playerStateObject.isPlaying) {
    const container = document.getElementById("container");
    if (container) container.style.setProperty("opacity", "1", "important");

    const current = queue.videos[queue.currentIndex];
    if (getVideoId(current) === videoData.video_id) {
      queue.lastVideoId = videoData.video_id;
      return;
    }

    const match = queue.videos.findIndex((v) => getVideoId(v) === videoData.video_id);
    if (match !== -1) {
      queue.currentIndex = match;
      queue.lastVideoId = videoData.video_id;
    }
  }
}

let attached = null; // { player, listener } for the player that currently has the listener

function attachTo(player) {
  if (attached) {
    attached.player.removeEventListener("onStateChange", attached.listener);
    attached = null;
  }
  if (!player || typeof player.addEventListener !== "function") return;
  const listener = () => handleStateChange(player);
  player.addEventListener("onStateChange", listener);
  attached = { player, listener };
}

let unwatchQueuePlayer = null;
let queuingInitialized = false;

export function initVideoQueuing() {
  if (queuingInitialized) return;
  queuingInitialized = true;
  const queue = getQueue();
  queue.playNext = playNextQueuedVideo;
  queue.playPrev = playPrevQueuedVideo;
  if (typeof watchPlayer === "function") {
    unwatchQueuePlayer = watchPlayer(attachTo);
  }
}

export function destroyVideoQueuing() {
  queuingInitialized = false;
  if (typeof unwatchQueuePlayer === "function") {
    try { unwatchQueuePlayer(); } catch (e) {}
    unwatchQueuePlayer = null;
  }
  if (attached) {
    try {
      attached.player.removeEventListener("onStateChange", attached.listener);
    } catch (e) {}
    attached = null;
  }
}
