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
import { getLockupVideoId, getLockupTapCommand } from "../shared/lockupHelper.js";

function getQueue() {
  return typeof getQueuedVideos === "function"
    ? getQueuedVideos()
    : (typeof window !== "undefined" && window.queuedVideos) || { videos: [], lastVideoId: null, currentIndex: -1 };
}

export function getQueuedVideoId(entry) {
  if (!entry || typeof entry !== "object") return null;
  if (entry.tileRenderer && typeof entry.tileRenderer === "object") {
    if (entry.tileRenderer.contentId) return entry.tileRenderer.contentId;
    if (
      entry.tileRenderer.onSelectCommand &&
      entry.tileRenderer.onSelectCommand.watchEndpoint &&
      entry.tileRenderer.onSelectCommand.watchEndpoint.videoId
    ) {
      return entry.tileRenderer.onSelectCommand.watchEndpoint.videoId;
    }
  }
  if (entry.lockupViewModel && typeof entry.lockupViewModel === "object") {
    var lvId = getLockupVideoId(entry.lockupViewModel);
    if (lvId) return lvId;
  }
  if (entry.contentId) return entry.contentId;
  if (entry.videoId) return entry.videoId;
  if (
    entry.onSelectCommand &&
    entry.onSelectCommand.watchEndpoint &&
    entry.onSelectCommand.watchEndpoint.videoId
  ) {
    return entry.onSelectCommand.watchEndpoint.videoId;
  }
  var directLvId = getLockupVideoId(entry);
  if (directLvId) return directLvId;
  return null;
}

function getQueueEndpoint(entry) {
  if (!entry || typeof entry !== "object") return null;
  if (entry.tileRenderer && entry.tileRenderer.onSelectCommand) {
    return entry.tileRenderer.onSelectCommand;
  }
  if (entry.lockupViewModel && typeof entry.lockupViewModel === "object") {
    var lvTap = getLockupTapCommand(entry.lockupViewModel);
    if (lvTap) return lvTap;
  }
  if (entry.onSelectCommand) {
    return entry.onSelectCommand;
  }
  var directTap = getLockupTapCommand(entry);
  if (directTap) return directTap;
  return null;
}

function playQueueIndex(index) {
  var queue = getQueue();
  var entry = queue.videos[index];
  var endpoint = getQueueEndpoint(entry);
  if (!endpoint) return false;
  queue.currentIndex = index;
  queue.lastVideoId = getQueuedVideoId(entry) || null;
  scheduleTimeout(function () {
    resolveCommand(endpoint);
  }, 500);
  return true;
}

export function playNextQueuedVideo() {
  var queue = getQueue();
  if (!queue || !Array.isArray(queue.videos) || queue.videos.length === 0) return false;
  var nextIndex = queue.currentIndex + 1;
  if (nextIndex >= 0 && nextIndex < queue.videos.length) {
    return playQueueIndex(nextIndex);
  }
  return false;
}

export function playPrevQueuedVideo() {
  var queue = getQueue();
  if (!queue || !Array.isArray(queue.videos) || queue.videos.length === 0) return false;
  var prevIndex = queue.currentIndex - 1;
  if (prevIndex >= 0 && prevIndex < queue.videos.length) {
    return playQueueIndex(prevIndex);
  }
  return false;
}

function clearQueue() {
  var queue = getQueue();
  queue.currentIndex = -1;
  queue.lastVideoId = null;
  resolveCommand({ customAction: { action: "CLEAR_QUEUE" } });
}

function findIndexByVideoId(videos, videoId) {
  if (!Array.isArray(videos) || !videoId) return -1;
  for (var i = 0; i < videos.length; i++) {
    if (getQueuedVideoId(videos[i]) === videoId) return i;
  }
  return -1;
}

function handleStateChange(player) {
  if (!player || typeof player.getPlayerStateObject !== "function" || typeof player.getVideoData !== "function") {
    return;
  }
  var playerStateObject = player.getPlayerStateObject();
  var videoData = player.getVideoData();
  if (!playerStateObject || !videoData) return;

  var queue = getQueue();
  if (!queue || !Array.isArray(queue.videos) || queue.videos.length === 0) {
    if (queue) {
      queue.currentIndex = -1;
      queue.lastVideoId = null;
    }
    return;
  }

  if (playerStateObject.isEnded) {
    var index = queue.currentIndex;
    if (index < 0 || index >= queue.videos.length) {
      index = findIndexByVideoId(queue.videos, videoData.video_id);
    }

    if (index !== -1) {
      var nextIndex = index + 1;
      if (nextIndex < queue.videos.length && playQueueIndex(nextIndex)) return;
      clearQueue();
      return;
    }

    if (queue.currentIndex + 1 < queue.videos.length && playQueueIndex(queue.currentIndex + 1)) {
      return;
    }
    if (playQueueIndex(0)) return;
    clearQueue();
    return;
  }

  if (playerStateObject.isPlaying) {
    var container = typeof document !== "undefined" && document ? document.getElementById("container") : null;
    if (container && container.style && typeof container.style.setProperty === "function") {
      container.style.setProperty("opacity", "1", "important");
    }

    var current = queue.videos[queue.currentIndex];
    if (getQueuedVideoId(current) === videoData.video_id) {
      queue.lastVideoId = videoData.video_id;
      return;
    }

    var match = findIndexByVideoId(queue.videos, videoData.video_id);
    if (match !== -1) {
      queue.currentIndex = match;
      queue.lastVideoId = videoData.video_id;
    }
  }
}

var attached = null; // { player, listener } for the player that currently has the listener

function attachTo(player) {
  if (attached) {
    attached.player.removeEventListener("onStateChange", attached.listener);
    attached = null;
  }
  if (!player || typeof player.addEventListener !== "function") return;
  var listener = function () {
    handleStateChange(player);
  };
  player.addEventListener("onStateChange", listener);
  attached = { player: player, listener: listener };
}

var unwatchQueuePlayer = null;
var queuingInitialized = false;

export function initVideoQueuing() {
  if (queuingInitialized) return;
  queuingInitialized = true;
  var queue = getQueue();
  queue.playNext = playNextQueuedVideo;
  queue.playPrev = playPrevQueuedVideo;
  if (typeof watchPlayer === "function") {
    unwatchQueuePlayer = watchPlayer(attachTo);
  }
}

export function destroyVideoQueuing() {
  queuingInitialized = false;
  if (typeof unwatchQueuePlayer === "function") {
    try {
      unwatchQueuePlayer();
    } catch (e) {}
    unwatchQueuePlayer = null;
  }
  if (attached) {
    try {
      attached.player.removeEventListener("onStateChange", attached.listener);
    } catch (e) {}
    attached = null;
  }
}
