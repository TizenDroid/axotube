// Video Loop feature ("off" / "single" 1× / "infinite" ∞).
// Intercepts near end-of-video (duration - currentTime <= 0.5s on timeupdate,
// plus ended fallback) to seek to 0 and call video.play() before YouTube's
// autoplay countdown steals playback.
// Resets "single" mode cleanly on video change (hashchange / new videoId).
// ES5 / Chromium 38-47 safe.
import { PlayerController, getCurrentVideo, watchVideo, onWatchLeave, onVideoChange } from "../shared/playerLifecycle.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { showToast } from "../ui/ytUI.js";
import { t } from "../translations/t.js";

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

function resolveDeps(deps) {
  var d = deps || activeDeps || {};
  return {
    window: d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null,
    document: d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null,
    playerController:
      d.playerController !== undefined
        ? d.playerController
        : typeof PlayerController !== "undefined"
          ? PlayerController
          : null,
    watchVideo: typeof d.watchVideo === "function" ? d.watchVideo : watchVideo,
    getCurrentVideo: typeof d.getCurrentVideo === "function" ? d.getCurrentVideo : getCurrentVideo,
    isWatchPageActive:
      typeof d.isWatchPageActive === "function" ? d.isWatchPageActive : isWatchPageActive,
    showToast: typeof d.showToast === "function" ? d.showToast : showToast,
    t: typeof d.t === "function" ? d.t : t,
    now: typeof d.now === "function" ? d.now : function () { return Date.now(); },
  };
}

function tr(translate, key, fallback) {
  try {
    var val = translate(key);
    if (typeof val === "string" && val && val !== key) return val;
  } catch (e) {}
  return fallback;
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
    return tr(translate, "player.loopSingle", "Loop: 1×");
  }
  if (mode === "infinite") {
    return tr(translate, "player.loopInfinite", "Loop: ∞");
  }
  return tr(translate, "player.loopOff", "Loop: Off");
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
      tr(d.t, "player.loop", "Loop"),
      tr(d.t, "shortcuts.watchOnly", "Available while watching a video"),
    );
    return loopMode;
  }
  var idx = LOOP_MODES.indexOf(loopMode);
  var next = LOOP_MODES[(idx + 1) % LOOP_MODES.length];
  loopMode = next;
  lastLoopTriggeredAt = 0;
  d.showToast(
    tr(d.t, "app.name", "axotube"),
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
  try {
    video.currentTime = 0;
  } catch (e) {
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
  if (loopMode === "off" || !video || isInlinePreviewVideo(video)) return false;
  var d = resolveDeps(depsOverride);
  var onWatch = false;
  try {
    onWatch = !!d.isWatchPageActive(d.window, d.document);
  } catch (e) {
    onWatch = false;
  }
  if (!onWatch) return false;
  var dur = video.duration;
  var cur = video.currentTime;
  if (typeof dur !== "number" || !isFinite(dur) || dur <= 0) return false;
  if (typeof cur !== "number" || !isFinite(cur)) return false;
  if (dur - cur <= LOOP_END_THRESHOLD_S) {
    return triggerLoopSeek(video, d);
  }
  return false;
}

export function handleLoopEnded(video, depsOverride) {
  if (loopMode === "off" || !video || isInlinePreviewVideo(video)) return false;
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
  if (!video || isInlinePreviewVideo(video) || typeof video.addEventListener !== "function") {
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
    boundWindow.addEventListener("hashchange", hashChangeListener);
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
      boundWindow.removeEventListener("hashchange", hashChangeListener);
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
