// Video Loop feature ("off" / "single" 1× / "infinite" ∞).
// Intercepts near end-of-video (duration - currentTime <= 0.5s on timeupdate,
// plus ended fallback) to seek to 0 and call video.play() before YouTube's
// autoplay countdown steals playback.
// Resets "single" mode cleanly on video change (hashchange / new videoId).
// ES5 / Chromium 38-47 safe.
import { PlayerController, getCurrentVideo, watchVideo, onWatchLeave, onVideoChange } from "../shared/playerLifecycle.js";
import { getCurrentTime, getDuration, seekTo } from "../shared/player/controller.js";
import { isWatchPageActive, isInlinePreviewVideo } from "../shared/ytSelectors.js";
import { showToast } from "../ui/ytUI.js";
import { t } from "../translations/t.js";
import { createDepResolver } from "../shared/featureDeps.js";

import { subscribeRoute } from "../shared/eventBus.js";
export var LOOP_MODES = ["off", "single", "infinite"];
export var LOOP_END_THRESHOLD_S = 0.5;
var LOOP_DEBOUNCE_MS = 800;

var initialized = false;
var loopMode = "off";
var activeDeps = null;
var unsubs = [];
var attachedVideo = null;
var boundTimeUpdate = null;
var boundEnded = null;
var hashChangeListener = null;
var boundWindow = null;
var lastVideoId = null;
var lastLoopTriggeredAt = 0;

function normalizeLoopMode(mode) {
  for (var i = 0; i < LOOP_MODES.length; i++) {
    if (LOOP_MODES[i] === mode) return mode;
  }
  return "off";
}

function getDefaultDeps(d) {
  return {
    window: typeof window !== "undefined" ? window : null,
    document: typeof document !== "undefined" ? document : null,
    playerController: typeof PlayerController !== "undefined" ? PlayerController : null,
    watchVideo: watchVideo,
    getCurrentVideo: getCurrentVideo,
    isWatchPageActive: isWatchPageActive,
    showToast: showToast,
    t: t,
    now: function () { return Date.now(); },
  };
}

var resolveDeps = createDepResolver(getDefaultDeps, function () { return activeDeps; });

function extractHashVideoId(win) {
  if (!win || !win.location || typeof win.location.hash !== "string") return null;
  var m = /[?&]v=([^&]+)/.exec(win.location.hash);
  return m && m[1] ? m[1] : null;
}

export function getLoopMode() {
  return loopMode;
}

export function setLoopMode(mode) {
  loopMode = normalizeLoopMode(mode);
  return loopMode;
}

export function getLoopButtonLabel(translateFn, modeOverride) {
  var translate = typeof translateFn === "function" ? translateFn : t;
  var mode = normalizeLoopMode(modeOverride !== undefined ? modeOverride : loopMode);
  if (mode === "single") {
    return translate("player.loopSingle", "Loop: 1×") || "Loop: 1×";
  }
  if (mode === "infinite") {
    return translate("player.loopInfinite", "Loop: ∞") || "Loop: ∞";
  }
  return translate("player.loopOff", "Loop: Off") || "Loop: Off";
}

export function cycleLoopMode(depsOverride) {
  var d = resolveDeps(depsOverride);
  var onWatch = false;
  try {
    onWatch = !!d.isWatchPageActive(d.window, d.document);
  } catch (e) {
    onWatch = false;
  }
  if (!onWatch) {
    d.showToast(
      d.t("player.loop", "Loop"),
      d.t("shortcuts.watchOnly", "Available while watching a video"),
    );
    return loopMode;
  }
  var idx = LOOP_MODES.indexOf(loopMode);
  var next = LOOP_MODES[(idx + 1) % LOOP_MODES.length];
  loopMode = next;
  lastLoopTriggeredAt = 0;
  d.showToast(
    d.t("app.name", "AxoTube"),
    getLoopButtonLabel(d.t, next),
  );
  return next;
}

function triggerLoopSeek(video, d) {
  if (!video || loopMode === "off") return false;
  var nowMs = d.now();
  if (lastLoopTriggeredAt > 0 && nowMs - lastLoopTriggeredAt < LOOP_DEBOUNCE_MS) {
    return false;
  }
  lastLoopTriggeredAt = nowMs;
  if (loopMode === "single") {
    loopMode = "off";
  }
  if (!seekTo(0, { video: video, clampToDuration: false })) {
    return false;
  }
  if (typeof video.play === "function") {
    try {
      var p = video.play();
      if (p && typeof p.catch === "function") {
        p.catch(function () {});
      }
    } catch (e) {}
  }
  return true;
}

export function handleLoopTimeUpdate(video, depsOverride) {
  if (loopMode === "off" || !video || (typeof isInlinePreviewVideo === "function" && isInlinePreviewVideo(video))) return false;
  var d = resolveDeps(depsOverride);
  var onWatch = false;
  try {
    onWatch = !!d.isWatchPageActive(d.window, d.document);
  } catch (e) {
    onWatch = false;
  }
  if (!onWatch) return false;
  var dur = getDuration({ video: video });
  var cur = getCurrentTime({ video: video });
  if (typeof dur !== "number" || !isFinite(dur) || dur <= 0) return false;
  if (typeof cur !== "number" || !isFinite(cur)) return false;
  if (dur - cur <= LOOP_END_THRESHOLD_S) {
    return triggerLoopSeek(video, d);
  }
  return false;
}

export function handleLoopEnded(video, depsOverride) {
  if (loopMode === "off" || !video || (typeof isInlinePreviewVideo === "function" && isInlinePreviewVideo(video))) return false;
  var d = resolveDeps(depsOverride);
  var onWatch = false;
  try {
    onWatch = !!d.isWatchPageActive(d.window, d.document);
  } catch (e) {
    onWatch = false;
  }
  if (!onWatch) return false;
  return triggerLoopSeek(video, d);
}

function detachVideo() {
  if (attachedVideo && typeof attachedVideo.removeEventListener === "function") {
    if (boundTimeUpdate) {
      try {
        attachedVideo.removeEventListener("timeupdate", boundTimeUpdate);
      } catch (e) {}
    }
    if (boundEnded) {
      try {
        attachedVideo.removeEventListener("ended", boundEnded);
      } catch (e) {}
    }
  }
  attachedVideo = null;
  boundTimeUpdate = null;
  boundEnded = null;
}

function attachVideo(video, d) {
  if (video === attachedVideo) return;
  detachVideo();
  if (!video || (typeof isInlinePreviewVideo === "function" && isInlinePreviewVideo(video)) || typeof video.addEventListener !== "function") {
    return;
  }
  attachedVideo = video;
  boundTimeUpdate = function () {
    handleLoopTimeUpdate(video, d);
  };
  boundEnded = function () {
    handleLoopEnded(video, d);
  };
  try {
    video.addEventListener("timeupdate", boundTimeUpdate);
    video.addEventListener("ended", boundEnded);
  } catch (e) {}
}

function handleVideoOrRouteChange(nextVideoId, d) {
  var resolvedId = nextVideoId !== undefined ? nextVideoId : extractHashVideoId(d.window);
  if (resolvedId !== lastVideoId) {
    if (lastVideoId !== null && loopMode === "single") {
      loopMode = "off";
    }
    lastVideoId = resolvedId;
    lastLoopTriggeredAt = 0;
  }
  if (!resolvedId && loopMode === "single") {
    loopMode = "off";
  }
}

export function initVideoLoop(depsOverride) {
  if (initialized) {
    destroyVideoLoop();
  }
  activeDeps = depsOverride || null;
  var d = resolveDeps(depsOverride);
  initialized = true;
  lastLoopTriggeredAt = 0;
  lastVideoId = extractHashVideoId(d.window);

  if (typeof d.watchVideo === "function") {
    unsubs.push(
      d.watchVideo(function (video) {
        attachVideo(video, d);
      }),
    );
  } else if (typeof d.getCurrentVideo === "function") {
    attachVideo(d.getCurrentVideo(), d);
  }

  if (d.playerController && typeof d.playerController.on === "function") {
    unsubs.push(
      d.playerController.on("videoChange", function (evt) {
        if (evt && evt.video) attachVideo(evt.video, d);
        handleVideoOrRouteChange(evt ? evt.videoId : undefined, d);
      }),
    );
    unsubs.push(
      d.playerController.on("timeTick", function (evt) {
        var v = (evt && evt.video) || attachedVideo || (typeof d.getCurrentVideo === "function" ? d.getCurrentVideo() : null);
        handleLoopTimeUpdate(v, d);
      }),
    );
    unsubs.push(
      d.playerController.on("ended", function (evt) {
        var v = (evt && evt.video) || attachedVideo || (typeof d.getCurrentVideo === "function" ? d.getCurrentVideo() : null);
        handleLoopEnded(v, d);
      }),
    );
  }

  var useRouteBus =
    !(depsOverride && depsOverride.window && typeof depsOverride.onWatchLeave !== "function") &&
    typeof onWatchLeave === "function";
  if (useRouteBus) {
    unsubs.push(
      onWatchLeave(function () {
        handleVideoOrRouteChange(null, d);
      }),
    );
    if (typeof onVideoChange === "function") {
      unsubs.push(
        onVideoChange(function (evt) {
          if (evt && evt.video) attachVideo(evt.video, d);
          handleVideoOrRouteChange(evt ? evt.videoId : undefined, d);
        }),
      );
    }
  } else if (d.window && typeof d.window.addEventListener === "function") {
    boundWindow = d.window;
    hashChangeListener = function () {
      handleVideoOrRouteChange(extractHashVideoId(d.window), d);
    };
    hashChangeListener = subscribeRoute(hashChangeListener, { window: boundWindow });
  }

  return destroyVideoLoop;
}

export function destroyVideoLoop() {
  for (var i = 0; i < unsubs.length; i++) {
    try {
      unsubs[i]();
    } catch (e) {}
  }
  unsubs = [];
  detachVideo();

  if (boundWindow && hashChangeListener && typeof boundWindow.removeEventListener === "function") {
    try {
      if (typeof hashChangeListener === "function") hashChangeListener();
    } catch (e) {}
  }
  boundWindow = null;
  hashChangeListener = null;

  loopMode = "off";
  lastVideoId = null;
  lastLoopTriggeredAt = 0;
  initialized = false;
  activeDeps = null;
}

export var destroy = destroyVideoLoop;
