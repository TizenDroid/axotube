// Playback Tweaks:
// 1. Start-From-Zero Playback (`enableStartFromZero`, default false):
//    When a watch video loads and YouTube resumes from a prior timestamp
//    (video.currentTime > 5), seek video.currentTime = 0 once per video ID
//    (tracked via lastResetVideoId so manual seeking later is never undone).
// 2. Go Home / Minimize When Video Ends (`enableGoHomeOnVideoEnd`, default false):
//    On watch <video> ended event, when isWatchPageActive(), Loop mode is "off",
//    no active AxoTube queue item is pending (window.queuedVideos), and not in a
//    playlist (list= in hash/search), navigate cleanly back to "#/" and dismiss
//    end-screen recommendations.
// ES5 / Chromium 38-47 safe.
import { configRead } from "../config.js";
import { PlayerController, getCurrentVideo, getPlayerVideoId, getCurrentPlayer } from "../shared/playerLifecycle.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { getLoopMode } from "../chunks/watchLazy.js";

export var START_FROM_ZERO_THRESHOLD_S = 5;

var initialized = false;
var activeDeps = null;
var unsubs = [];
var lastResetVideoId = null;

function resolveDeps(deps) {
  var d = deps || activeDeps || {};
  return {
    window: d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null,
    document: d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null,
    configRead: typeof d.configRead === "function" ? d.configRead : configRead,
    playerController:
      d.playerController !== undefined
        ? d.playerController
        : typeof PlayerController !== "undefined"
          ? PlayerController
          : null,
    getCurrentVideo: typeof d.getCurrentVideo === "function" ? d.getCurrentVideo : getCurrentVideo,
    getCurrentPlayer: typeof d.getCurrentPlayer === "function" ? d.getCurrentPlayer : getCurrentPlayer,
    getPlayerVideoId: typeof d.getPlayerVideoId === "function" ? d.getPlayerVideoId : getPlayerVideoId,
    isWatchPageActive:
      typeof d.isWatchPageActive === "function" ? d.isWatchPageActive : isWatchPageActive,
    getLoopMode: typeof d.getLoopMode === "function" ? d.getLoopMode : getLoopMode,
    resolveCommand: typeof d.resolveCommand === "function" ? d.resolveCommand : null,
  };
}

function isInlinePreviewVideo(el) {
  if (!el) return false;
  if (typeof el.closest === "function") {
    try {
      if (el.closest("ytlr-inline-preview-player, #inline-preview-player")) return true;
    } catch (e) {}
  }
  var node = el.parentNode;
  var depth = 0;
  while (node && depth < 12) {
    var tag = node.tagName ? String(node.tagName).toLowerCase() : "";
    if (tag === "ytlr-inline-preview-player" || node.id === "inline-preview-player") {
      return true;
    }
    node = node.parentNode;
    depth += 1;
  }
  return false;
}

function resolveVideoId(evt, d) {
  if (evt && evt.videoId) return String(evt.videoId);
  try {
    var player = (evt && evt.player) || (typeof d.getCurrentPlayer === "function" ? d.getCurrentPlayer() : null);
    if (player && typeof d.getPlayerVideoId === "function") {
      var id = d.getPlayerVideoId(player);
      if (id) return String(id);
    }
  } catch (e) {}
  if (d.window && d.window.location && typeof d.window.location.hash === "string") {
    var m = /[?&]v=([^&]+)/.exec(d.window.location.hash);
    if (m && m[1]) return m[1];
  }
  return null;
}

export function isInPlaylist(win) {
  if (!win || !win.location) return false;
  var hash = "";
  var search = "";
  try {
    hash = String(win.location.hash || "");
    search = String(win.location.search || "");
  } catch (e) {}
  return /[?&]list=[^&]+/i.test(hash) || /[?&]list=[^&]+/i.test(search);
}

export function hasPendingQueueItem(win) {
  var q = win && win.queuedVideos;
  if (!q || !Array.isArray(q.videos) || q.videos.length === 0) return false;
  var idx = typeof q.currentIndex === "number" ? q.currentIndex : -1;
  return idx < q.videos.length - 1;
}

export function getLastResetVideoId() {
  return lastResetVideoId;
}

export function resetStartFromZeroState() {
  lastResetVideoId = null;
}

export function checkStartFromZero(evt, depsOverride) {
  var d = resolveDeps(depsOverride);
  if (d.configRead("enableStartFromZero") !== true) return false;

  var onWatch = false;
  try {
    onWatch = !!d.isWatchPageActive(d.window, d.document);
  } catch (e) {
    onWatch = false;
  }
  if (!onWatch) return false;

  var video = (evt && evt.video) || (typeof d.getCurrentVideo === "function" ? d.getCurrentVideo() : null);
  if (!video || isInlinePreviewVideo(video)) return false;

  var videoId = resolveVideoId(evt, d);
  if (!videoId || videoId === lastResetVideoId) return false;

  var cur = video.currentTime;
  if (typeof cur !== "number" || !isFinite(cur)) return false;

  if (cur > START_FROM_ZERO_THRESHOLD_S) {
    lastResetVideoId = videoId;
    try {
      video.currentTime = 0;
    } catch (e) {
      return false;
    }
    return true;
  }

  // If the video is already playing naturally past 0.5s (but <= 5s), mark it as
  // handled so normal playback crossing the 5s mark never snaps back to 0.
  if (cur > 0.5 && cur <= START_FROM_ZERO_THRESHOLD_S) {
    lastResetVideoId = videoId;
  }
  return false;
}

function dismissEndScreenRecommendations(d) {
  if (d.document && typeof d.document.querySelectorAll === "function") {
    try {
      var endScreens = d.document.querySelectorAll(
        "ytlr-endscreen-renderer, .ytp-endscreen-content, .ytp-ce-element",
      );
      for (var i = 0; i < endScreens.length; i++) {
        if (endScreens[i] && endScreens[i].style) {
          endScreens[i].style.display = "none";
        }
      }
    } catch (e) {}
  }
  if (typeof d.resolveCommand === "function") {
    try {
      d.resolveCommand({ signalAction: { signal: "POPUP_BACK" } });
    } catch (e) {}
  }
}

export function handleGoHomeOnVideoEnd(evt, depsOverride) {
  var d = resolveDeps(depsOverride);
  if (d.configRead("enableGoHomeOnVideoEnd") !== true) return false;

  var onWatch = false;
  try {
    onWatch = !!d.isWatchPageActive(d.window, d.document);
  } catch (e) {
    onWatch = false;
  }
  if (!onWatch) return false;

  var video = (evt && evt.video) || (typeof d.getCurrentVideo === "function" ? d.getCurrentVideo() : null);
  if (video && isInlinePreviewVideo(video)) return false;

  if (d.getLoopMode() !== "off") return false;
  if (hasPendingQueueItem(d.window)) return false;
  if (isInPlaylist(d.window)) return false;

  dismissEndScreenRecommendations(d);
  if (d.window && d.window.location) {
    try {
      d.window.location.hash = "#/";
    } catch (e) {
      return false;
    }
    return true;
  }
  return false;
}

export function initPlaybackTweaks(depsOverride) {
  if (initialized) {
    destroyPlaybackTweaks();
  }
  activeDeps = depsOverride || null;
  var d = resolveDeps(depsOverride);
  initialized = true;
  lastResetVideoId = null;

  if (d.playerController && typeof d.playerController.on === "function") {
    unsubs.push(
      d.playerController.on("videoChange", function (evt) {
        checkStartFromZero(evt, d);
      }),
    );
    unsubs.push(
      d.playerController.on("play", function (evt) {
        checkStartFromZero(evt, d);
      }),
    );
    unsubs.push(
      d.playerController.on("timeTick", function (evt) {
        checkStartFromZero(evt, d);
      }),
    );
    unsubs.push(
      d.playerController.on("ended", function (evt) {
        handleGoHomeOnVideoEnd(evt, d);
      }),
    );
  }

  return destroyPlaybackTweaks;
}

export function destroyPlaybackTweaks() {
  for (var i = 0; i < unsubs.length; i++) {
    try {
      unsubs[i]();
    } catch (e) {}
  }
  unsubs = [];
  lastResetVideoId = null;
  initialized = false;
  activeDeps = null;
}

export var destroy = destroyPlaybackTweaks;
