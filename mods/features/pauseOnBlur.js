// Out-of-focus pause with optional auto-resume on menu/panel close.
// Pauses playback in two cases, both behind enablePauseOnBlur:
//   1. The page goes to the background or loses window focus (for example the TV shows its own system UI).
//   2. A menu or panel opens over the video (settings dropdown, description,
//      comments, and similar). The app can't really be left, so this is the
//      case that matters most on the TV.
// When enableAutoResumeOnMenuClose is also enabled, playback resumes automatically
// after the overlay closes or the page returns to the foreground, ONLY if AxoTube
// was the one that paused an actively playing video and the same video is still loaded.
// On Tizen 4/5 where early.js spoofs document.hidden to prevent YouTube TV from
// tearing down <video> on Home press, pauseOnBlur listens to the real visibility
// bridge (window.__AXOTUBE_REAL_HIDDEN__ / axotube:realvisibilitychange) to
// cleanly pause on Home and resume on return without freezing.
import { configRead, configChangeEmitter } from "../config.js";
import {
  getCurrentPlayer,
  getCurrentVideo,
  getPlayerVideoId,
  watchVideoId,
  PlayerController,
} from "../shared/playerLifecycle.js";
import { hasOpenOverlayInDom, invalidateOverlayCache, isWatchPageActive } from "../shared/ytSelectors.js";
import { isOverlayOpenCommand, isOverlayCloseCommand } from "./overlayState.js";
import { isAudioModeActive } from "../chunks/audioModeLazy.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";

import { subscribeVisibility } from "../shared/eventBus.js";
import { scheduleTimeout } from "../shared/scheduler.js";
var RESUME_DELAY_MS = 120;
var KEY_RESUME_DELAY_MS = 150;
var REAL_VISIBILITY_EVENT = "axotube:realvisibilitychange";

var pausedByAxoTube = false;
var pausedForVisibility = false;
var pausedVideoId = null;
var resumeTimer = null;
var stalledCheckTimer = null;
var overlayTransitionUntil = 0;
var initialized = false;
var onConfigChange = null;
var onPlaying = null;
var onVisibilityChange = null;
var onRealVisibilityChange = null;
var onWindowBlur = null;
var onKeyDown = null;
var unregisterKeys = null;
var controllerUnsubs = [];

export function isRealDocumentHidden(event) {
  if (event && event.detail && typeof event.detail.hidden === "boolean") {
    return event.detail.hidden;
  }
  try {
    if (typeof window !== "undefined" && window) {
      if (typeof window.__AXOTUBE_GET_REAL_HIDDEN__ === "function") {
        return !!window.__AXOTUBE_GET_REAL_HIDDEN__();
      }
      if ("__AXOTUBE_REAL_HIDDEN__" in window) {
        var val = window.__AXOTUBE_REAL_HIDDEN__;
        if (typeof val === "function") return !!val();
        if (typeof val === "boolean") return val;
      }
    }
  } catch (e) {}
  return typeof document !== "undefined" && !!document && !!document.hidden;
}

function activeVideoId() {
  try {
    var player = getCurrentPlayer();
    if (typeof getPlayerVideoId === "function") {
      return getPlayerVideoId(player) || null;
    }
    var data = player && typeof player.getVideoData === "function" ? player.getVideoData() : null;
    return data && data.video_id ? data.video_id : null;
  } catch (e) {
    return null;
  }
}

function isVideoPaused() {
  var player = getCurrentPlayer();
  if (player && typeof player.getPlayerState === "function") {
    try {
      var state = player.getPlayerState();
      if (state === 1) return false;
      if (state === 2 || state === 0 || state === 5) return true;
    } catch (e) {}
  }
  var video = getCurrentVideo();
  if (!video) return true;
  return !!(video.paused || video.ended);
}

function pausePlayback() {
  if (isVideoPaused()) return false;
  var player = getCurrentPlayer();
  if (player && typeof player.pauseVideo === "function") {
    try {
      player.pauseVideo();
      return true;
    } catch (err) {
      // Fall through to the media element.
    }
  }
  var video = getCurrentVideo();
  if (video && !video.paused && typeof video.pause === "function") {
    video.pause();
    return true;
  }
  return false;
}

function resumePlayback() {
  var player = getCurrentPlayer();
  if (player && typeof player.playVideo === "function") {
    try {
      player.playVideo();
      return true;
    } catch (err) {
      // Fall through to the media element.
    }
  }
  var video = getCurrentVideo();
  if (video && typeof video.play === "function") {
    try {
      var p = video.play();
      if (p && typeof p.catch === "function") p.catch(function () {});
      return true;
    } catch (err) {}
  }
  return false;
}

function isWatchActive() {
  var win = typeof window !== "undefined" ? window : null;
  var doc = typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function") return isWatchPageActive(win, doc);
  return !!(win && win.location && String(win.location.hash || "").indexOf("#/watch") === 0);
}

function isDomOverlayOpen() {
  if (typeof document === "undefined" || !document) return false;
  if (typeof invalidateOverlayCache === "function") {
    invalidateOverlayCache();
  }
  if (typeof hasOpenOverlayInDom === "function") {
    return hasOpenOverlayInDom(document, typeof window !== "undefined" ? window : undefined);
  }
  return false;
}

function cancelStalledCheck() {
  if (stalledCheckTimer !== null) {
    if (typeof stalledCheckTimer === "function") stalledCheckTimer();
    stalledCheckTimer = null;
  }
}

function cancelResumeCheck() {
  cancelStalledCheck();
  if (resumeTimer !== null) {
    if (typeof resumeTimer === "function") resumeTimer();
    resumeTimer = null;
  }
}

function clearAutoPauseState() {
  cancelResumeCheck();
  pausedByAxoTube = false;
  pausedForVisibility = false;
  pausedVideoId = null;
}

function scheduleVisibilityUnstickCheck() {
  cancelStalledCheck();
  var videoBefore = getCurrentVideo();
  var timeBefore = videoBefore && typeof videoBefore.currentTime === "number" ? videoBefore.currentTime : -1;
  stalledCheckTimer = scheduleTimeout(function () {
    stalledCheckTimer = null;
    if (isRealDocumentHidden()) return;
    if (!isWatchActive()) return;
    var video = getCurrentVideo();
    if (!video || video.ended) return;
    var stuckPaused = !!video.paused;
    var stuckFrame = timeBefore >= 0 && typeof video.currentTime === "number" && Math.abs(video.currentTime - timeBefore) < 0.05;
    if (stuckPaused || stuckFrame) {
      try {
        if (stuckFrame && typeof video.currentTime === "number" && isFinite(video.currentTime) && video.readyState >= 2) {
          video.currentTime = video.currentTime;
        }
      } catch (e) {}
      if (typeof video.play === "function") {
        try {
          var p = video.play();
          if (p && typeof p.catch === "function") p.catch(function () {});
        } catch (e2) {}
      }
    }
  }, 500);
}

function markPausedByAxoTube() {
  cancelResumeCheck();
  if (!isWatchActive()) return false;
  if (pausePlayback()) {
    pausedByAxoTube = true;
    pausedVideoId = activeVideoId();
    return true;
  }
  return false;
}

function attachWindowBlurListener() {
  if (onWindowBlur) return;
  if (typeof window === "undefined" || !window || typeof window.addEventListener !== "function") return;
  onWindowBlur = function () {
    if (!configRead("enablePauseOnBlur")) return;
    markPausedByAxoTube();
  };
  window.addEventListener("blur", onWindowBlur, false);
}

function detachWindowBlurListener() {
  if (!onWindowBlur) return;
  if (typeof window !== "undefined" && window && typeof window.removeEventListener === "function") {
    window.removeEventListener("blur", onWindowBlur, false);
  }
  onWindowBlur = null;
}

function isOverlayTransitionActive() {
  return overlayTransitionUntil > 0 && Date.now() < overlayTransitionUntil;
}

export function markOverlayTransition(durationMs) {
  var ms = typeof durationMs === "number" && durationMs > 0 ? durationMs : 300;
  cancelResumeCheck();
  overlayTransitionUntil = Date.now() + ms;
}

function scheduleAutoResume(delayMs, runUnstick) {
  if (!configRead("enableAutoResumeOnMenuClose") || !pausedByAxoTube) return;
  if (isOverlayTransitionActive()) return;
  cancelResumeCheck();
  resumeTimer = scheduleTimeout(function () {
    resumeTimer = null;
    if (!configRead("enableAutoResumeOnMenuClose") || !pausedByAxoTube) return;
    if (isOverlayTransitionActive()) return;
    if (isRealDocumentHidden()) return;
    if (!isWatchActive()) {
      clearAutoPauseState();
      return;
    }
    if (isDomOverlayOpen()) return;
    var currentId = activeVideoId();
    if (pausedVideoId && currentId && currentId !== pausedVideoId) {
      clearAutoPauseState();
      return;
    }
    pausedByAxoTube = false;
    pausedVideoId = null;
    resumePlayback();
    if (runUnstick) scheduleVisibilityUnstickCheck();
  }, typeof delayMs === "number" ? delayMs : RESUME_DELAY_MS);
}

// Called by the resolver for every command, before it is dispatched.
export function handleOverlayCommand(cmd) {
  if (isOverlayOpenCommand(cmd)) {
    if (typeof PlayerController !== "undefined" && PlayerController && typeof PlayerController.notifyOverlayState === "function") {
      PlayerController.notifyOverlayState(true, "command");
    }
    if (!configRead("enablePauseOnBlur")) return;
    markPausedByAxoTube();
    return;
  }
  if (isOverlayCloseCommand(cmd)) {
    if (typeof PlayerController !== "undefined" && PlayerController && typeof PlayerController.notifyOverlayState === "function") {
      PlayerController.notifyOverlayState(false, "command");
    }
    if (isOverlayTransitionActive()) return;
    if (!configRead("enableAutoResumeOnMenuClose") || !pausedByAxoTube) return;
    scheduleAutoResume(RESUME_DELAY_MS);
  }
}

// Backward-compatible alias for handleOverlayCommand.
export function pauseForOpenedOverlay(cmd) {
  return handleOverlayCommand(cmd);
}

export function getPauseOnBlurState() {
  return { pausedByAxoTube: pausedByAxoTube, pausedForVisibility: pausedForVisibility, pausedVideoId: pausedVideoId };
}

export function initPauseOnBlur() {
  if (initialized) return;
  initialized = true;

  if (
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    onConfigChange = function (event) {
      var key = event && event.detail && event.detail.key;
      if (key === "enablePauseOnBlur") {
        if (configRead("enablePauseOnBlur")) {
          attachWindowBlurListener();
        } else {
          detachWindowBlurListener();
          clearAutoPauseState();
        }
      } else if (key === "enableAutoResumeOnMenuClose" && !configRead(key)) {
        clearAutoPauseState();
      }
    };
    configChangeEmitter.addEventListener("configChange", onConfigChange);
  }

  if (typeof PlayerController !== "undefined" && PlayerController && typeof PlayerController.on === "function") {
    controllerUnsubs.push(
      PlayerController.on("play", function () {
        clearAutoPauseState();
      })
    );
    controllerUnsubs.push(
      PlayerController.on("videoChange", function (evt) {
        var videoId = evt && evt.videoId;
        if (pausedByAxoTube && (pausedVideoId ? videoId !== pausedVideoId : !!videoId)) {
          clearAutoPauseState();
        }
      })
    );
    controllerUnsubs.push(
      PlayerController.on("overlayClose", function (evt) {
        if (evt && evt.source === "dom" && pausedByAxoTube && configRead("enableAutoResumeOnMenuClose")) {
          scheduleAutoResume(RESUME_DELAY_MS);
        }
      })
    );
  } else {
    if (typeof document !== "undefined" && document && typeof document.addEventListener === "function") {
      onPlaying = function (evt) {
        var target = evt && evt.target;
        if (target && String(target.tagName || "").toUpperCase() === "VIDEO") {
          clearAutoPauseState();
        }
      };
      document.addEventListener("playing", onPlaying, true);
    }
    if (typeof watchVideoId === "function") {
      var unsub = watchVideoId(function (videoId) {
        if (pausedByAxoTube && (pausedVideoId ? videoId !== pausedVideoId : !!videoId)) {
          clearAutoPauseState();
        }
      });
      if (typeof unsub === "function") controllerUnsubs.push(unsub);
    }
  }

  var visibilityHandler = function (event) {
    var realHidden = isRealDocumentHidden(event);
    if (realHidden) {
      var pauseOnBlurOn = !!configRead("enablePauseOnBlur");
      if (
        pauseOnBlurOn &&
        event &&
        event.type !== REAL_VISIBILITY_EVENT &&
        typeof event.stopImmediatePropagation === "function"
      ) {
        event.stopImmediatePropagation();
      }
      // Tizen 4/5 Home-button freeze guard: cleanly pause active <video> on real hidden
      // so the hardware decoder does not lock up when returning to foreground.
      if (pauseOnBlurOn) {
        if (markPausedByAxoTube()) {
          pausedForVisibility = true;
        }
      } else if (isWatchActive() && pausePlayback()) {
        cancelResumeCheck();
        pausedForVisibility = true;
        pausedVideoId = activeVideoId();
      }
    } else if (pausedForVisibility) {
      var wasVisibilityOnly = !pausedByAxoTube;
      var shouldResume = wasVisibilityOnly || !!configRead("enableAutoResumeOnMenuClose");
      pausedForVisibility = false;
      if (shouldResume) {
        if (wasVisibilityOnly) {
          var expectedId = pausedVideoId;
          pausedVideoId = null;
          resumeTimer = scheduleTimeout(function () {
            resumeTimer = null;
            if (isRealDocumentHidden()) return;
            if (!isWatchActive() || isDomOverlayOpen()) return;
            var curId = activeVideoId();
            if (expectedId && curId && curId !== expectedId) return;
            resumePlayback();
            scheduleVisibilityUnstickCheck();
          }, RESUME_DELAY_MS);
        } else {
          scheduleAutoResume(RESUME_DELAY_MS, true);
        }
      }
    } else if (pausedByAxoTube && configRead("enableAutoResumeOnMenuClose")) {
      scheduleAutoResume(RESUME_DELAY_MS);
    }
  };

  if (typeof subscribeVisibility === "function") {
    var docTarget = typeof document !== "undefined" ? document : undefined;
    onVisibilityChange = subscribeVisibility(visibilityHandler, {
      target: docTarget,
      document: docTarget,
      capture: true,
    });
  }

  if (typeof document !== "undefined" && document && typeof document.addEventListener === "function") {
    onRealVisibilityChange = visibilityHandler;
    document.addEventListener(REAL_VISIBILITY_EVENT, onRealVisibilityChange, false);
  }

  if (configRead("enablePauseOnBlur")) {
    attachWindowBlurListener();
  }

  if (typeof window !== "undefined" && window && typeof window.addEventListener === "function") {
    var handlePauseOnBlurKeyDown = function (event) {
      if (!pausedByAxoTube) return false;
      var code = event ? event.keyCode || event.which : 0;
      var key = event && event.key;
      if (
        code !== 27 &&
        code !== 8 &&
        code !== 461 &&
        code !== 10009 &&
        key !== "Escape" &&
        key !== "Back" &&
        key !== "GoBack"
      ) {
        return false;
      }
      if (typeof isAudioModeActive === "function" && isAudioModeActive()) return false;
      if (
        typeof document !== "undefined" &&
        document &&
        typeof document.getElementById === "function" &&
        document.getElementById("axo-audio-mode-overlay")
      ) {
        return false;
      }
      if (!configRead("enableAutoResumeOnMenuClose")) return false;
      if (!isWatchActive()) {
        clearAutoPauseState();
        return false;
      }
      scheduleAutoResume(KEY_RESUME_DELAY_MS);
      return false;
    };

    if (typeof registerKeyHandler === "function") {
      unregisterKeys = registerKeyHandler({
        id: "pauseOnBlur",
        priority: KEY_PRIORITIES ? KEY_PRIORITIES.OVERLAY_UI : 30,
        events: ["keydown"],
        allowInTextInput: true,
        allowUntrusted: true,
        handler: handlePauseOnBlurKeyDown,
      });
    } else {
      onKeyDown = handlePauseOnBlurKeyDown;
      window.addEventListener("keydown", onKeyDown, true);
    }
  }
}

export function destroyPauseOnBlur() {
  initialized = false;
  overlayTransitionUntil = 0;
  clearAutoPauseState();
  detachWindowBlurListener();
  for (var i = 0; i < controllerUnsubs.length; i++) {
    try {
      controllerUnsubs[i]();
    } catch (e) {}
  }
  controllerUnsubs = [];
  if (onConfigChange && typeof configChangeEmitter !== "undefined" && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", onConfigChange);
    onConfigChange = null;
  }
  if (onPlaying && typeof document !== "undefined" && document && typeof document.removeEventListener === "function") {
    document.removeEventListener("playing", onPlaying, true);
    onPlaying = null;
  }
  if (onRealVisibilityChange && typeof document !== "undefined" && document && typeof document.removeEventListener === "function") {
    document.removeEventListener(REAL_VISIBILITY_EVENT, onRealVisibilityChange, false);
    onRealVisibilityChange = null;
  }
  if (typeof unregisterKeys === "function") {
    try {
      unregisterKeys();
    } catch (e) {}
    unregisterKeys = null;
  }
  if (onVisibilityChange) {
    if (typeof onVisibilityChange === "function") {
      try {
        onVisibilityChange();
      } catch (e) {}
    }
    onVisibilityChange = null;
  }
  if (onKeyDown && typeof window !== "undefined" && window && typeof window.removeEventListener === "function") {
    window.removeEventListener("keydown", onKeyDown, true);
    onKeyDown = null;
  }
}

export var destroy = destroyPauseOnBlur;
