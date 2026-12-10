import { getQueuedVideos } from "../core/runtimeState.js";
// Playback Tweaks:
// 1. Start-From-Zero Playback (`enableStartFromZero`, default false):
//    When a watch video loads and YouTube resumes from a prior timestamp
//    (video.currentTime > 5), seek video.currentTime = 0 once per video ID
//    (tracked via lastResetVideoId so manual seeking later is never undone).
//    Allows a startup window after video change so transitional currentTime in
//    (0.5, 5] before YouTube applies the resume offset does not prematurely latch.
// 2. Go Home / Minimize When Video Ends (`enableGoHomeOnVideoEnd`, default false):
//    On watch <video> ended event, when isWatchPageActive(), Loop mode is "off",
//    no active AxoTube queue item is pending (runtimeState queuedVideos), and not in a
//    playlist (list= in hash/search), navigate cleanly back to "#/" and dismiss
//    end-screen recommendations.
// ES5 / Chromium 38-47 safe.
import { configRead } from "../config.js";
import { PlayerController, getCurrentVideo, getPlayerVideoId, getCurrentPlayer, seekPlayerVideo } from "../shared/playerLifecycle.js";
import { isWatchPageActive, isInlinePreviewVideo } from "../shared/ytSelectors.js";
import { getLoopMode } from "../chunks/watchLazy.js";
import { createDepResolver } from "../shared/featureDeps.js";

export var START_FROM_ZERO_THRESHOLD_S = 5;
export var START_FROM_ZERO_WINDOW_MS = 4000;

var initialized = false;
var activeDeps = null;
var unsubs = [];
var lastResetVideoId = null;
var pendingVideoId = null;
var pendingVideoSince = 0;
var pendingLastTime = null;

function getDefaultDeps(d) {
  return {
    window: typeof window !== "undefined" ? window : null,
    document: typeof document !== "undefined" ? document : null,
    configRead: configRead,
    playerController: typeof PlayerController !== "undefined" ? PlayerController : null,
    getCurrentVideo: getCurrentVideo,
    getCurrentPlayer: getCurrentPlayer,
    getPlayerVideoId: getPlayerVideoId,
    isWatchPageActive: isWatchPageActive,
    getLoopMode: getLoopMode,
    resolveCommand: null,
    now: function () { return Date.now(); },
  };
}

var resolveDeps = createDepResolver(getDefaultDeps, function () { return activeDeps; });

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
  var q = (win && win.queuedVideos) || (typeof getQueuedVideos === "function" ? getQueuedVideos() : null);
  if (!q || !Array.isArray(q.videos) || q.videos.length === 0) return false;
  var idx = typeof q.currentIndex === "number" ? q.currentIndex : -1;
  return idx < q.videos.length - 1;
}

export function getLastResetVideoId() {
  return lastResetVideoId;
}

export function resetStartFromZeroState() {
  lastResetVideoId = null;
  pendingVideoId = null;
  pendingVideoSince = 0;
  pendingLastTime = null;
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
  if (!video || (typeof isInlinePreviewVideo === "function" && isInlinePreviewVideo(video))) return false;

  var videoId = resolveVideoId(evt, d);
  if (!videoId || videoId === lastResetVideoId) return false;

  var cur = video.currentTime;
  if (typeof cur !== "number" || !isFinite(cur)) return false;

  var now = typeof d.now === "function" ? d.now() : Date.now();
  if (videoId !== pendingVideoId) {
    pendingVideoId = videoId;
    pendingVideoSince = now;
    pendingLastTime = cur;
  }

  if (cur > START_FROM_ZERO_THRESHOLD_S) {
    var wasEarlyPlayback =
      pendingLastTime !== null &&
      pendingLastTime > 0.5 &&
      pendingLastTime <= START_FROM_ZERO_THRESHOLD_S;
    var withinWindow = now - pendingVideoSince < START_FROM_ZERO_WINDOW_MS;
    var jumpedResume =
      pendingLastTime === null ||
      pendingLastTime > START_FROM_ZERO_THRESHOLD_S ||
      pendingLastTime <= 0.5 ||
      (withinWindow && cur - pendingLastTime > START_FROM_ZERO_THRESHOLD_S);

    lastResetVideoId = videoId;
    if (wasEarlyPlayback && !jumpedResume) {
      return false;
    }
    var p = (evt && evt.player) || (d.getCurrentPlayer ? d.getCurrentPlayer() : null);
    if (typeof seekPlayerVideo === "function") return seekPlayerVideo(video, 0, p);
    if (p && typeof p.seekTo === "function") { try { p.seekTo(0, true); return true; } catch (e) {} }
    try { video.currentTime = 0; return true; } catch (e) { return false; }
  }

  pendingLastTime = cur;

  // Latch once the startup window expires during normal early playback so
  // natural playback crossing 5s or later manual seeks never snap back to 0.
  if (cur > 0.5 && now - pendingVideoSince >= START_FROM_ZERO_WINDOW_MS) {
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
  if (video && (typeof isInlinePreviewVideo === "function" && isInlinePreviewVideo(video))) return false;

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
  resetStartFromZeroState();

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
  resetStartFromZeroState();
  initialized = false;
  activeDeps = null;
}

export var destroy = destroyPlaybackTweaks;
