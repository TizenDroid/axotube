// Out-of-focus pause with optional auto-resume on menu/panel close.
// Pauses playback in two cases, both behind enablePauseOnBlur:
//   1. The page goes to the background (for example the TV shows its own system UI).
//   2. A menu or panel opens over the video (settings dropdown, description,
//      comments, and similar). The app can't really be left, so this is the
//      case that matters most on the TV.
// When enableAutoResumeOnMenuClose is also enabled, playback resumes automatically
// after the overlay closes or the page returns to the foreground, ONLY if AxoTube
// was the one that paused an actively playing video and the same video is still loaded.
import { configRead, configChangeEmitter } from "../config.js";
import {
  getCurrentPlayer,
  getCurrentVideo,
  getPlayerVideoId,
  watchVideoId,
  PlayerController,
} from "../shared/playerLifecycle.js";
import { hasOpenOverlayInDom, isWatchPageActive } from "../shared/ytSelectors.js";
import { isOverlayOpenCommand, isOverlayCloseCommand } from "./overlayState.js";
import { isAudioModeActive } from "../chunks/audioModeLazy.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";

const RESUME_DELAY_MS = 120;
const KEY_RESUME_DELAY_MS = 150;

let pausedByAxoTube = false;
let pausedVideoId = null;
let resumeTimer = null;
let overlayTransitionUntil = 0;
let initialized = false;
let onConfigChange = null;
let onPlaying = null;
let onVisibilityChange = null;
let onKeyDown = null;
let unregisterKeys = null;
let controllerUnsubs = [];

function activeVideoId() {
  try {
    const player = getCurrentPlayer();
    if (typeof getPlayerVideoId === "function") {
      return getPlayerVideoId(player) || null;
    }
    const data = player && typeof player.getVideoData === "function" ? player.getVideoData() : null;
    return data && data.video_id ? data.video_id : null;
  } catch (e) {
    return null;
  }
}

function isVideoPaused() {
  const player = getCurrentPlayer();
  if (player && typeof player.getPlayerState === "function") {
    try {
      const state = player.getPlayerState();
      if (state === 1) return false;
      if (state === 2 || state === 0 || state === 5) return true;
    } catch (e) {}
  }
  const video = getCurrentVideo();
  if (!video) return true;
  return !!(video.paused || video.ended);
}

function pausePlayback() {
  if (isVideoPaused()) return false;
  const player = getCurrentPlayer();
  if (player && typeof player.pauseVideo === "function") {
    try {
      player.pauseVideo();
      return true;
    } catch (err) {
      // Fall through to the media element.
    }
  }
  const video = getCurrentVideo();
  if (video && !video.paused && typeof video.pause === "function") {
    video.pause();
    return true;
  }
  return false;
}

function resumePlayback() {
  const player = getCurrentPlayer();
  if (player && typeof player.playVideo === "function") {
    try {
      player.playVideo();
      return true;
    } catch (err) {
      // Fall through to the media element.
    }
  }
  const video = getCurrentVideo();
  if (video && typeof video.play === "function") {
    try {
      const p = video.play();
      if (p && typeof p.catch === "function") p.catch(function () {});
      return true;
    } catch (err) {}
  }
  return false;
}

function isWatchActive() {
  var win = typeof window !== "undefined" ? window : null;
  var doc = typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function") {
    return isWatchPageActive(win, doc);
  }
  if (!win || !win.location) return false;
  var hash = String(win.location.hash || "");
  return /^#\/watch(?:[?&]|$)/i.test(hash) && /[?&]v=[^&]+/.test(hash);
}

function isDomOverlayOpen() {
  if (typeof document === "undefined" || !document) return false;
  if (typeof hasOpenOverlayInDom === "function") {
    return hasOpenOverlayInDom(document);
  }
  return false;
}

function cancelResumeCheck() {
  if (resumeTimer !== null) {
    clearTimeout(resumeTimer);
    resumeTimer = null;
  }
}

function clearAutoPauseState() {
  cancelResumeCheck();
  pausedByAxoTube = false;
  pausedVideoId = null;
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

function isOverlayTransitionActive() {
  return overlayTransitionUntil > 0 && Date.now() < overlayTransitionUntil;
}

export function markOverlayTransition(durationMs) {
  const ms = typeof durationMs === "number" && durationMs > 0 ? durationMs : 300;
  cancelResumeCheck();
  overlayTransitionUntil = Date.now() + ms;
}

function scheduleAutoResume(delayMs) {
  if (!configRead("enableAutoResumeOnMenuClose") || !pausedByAxoTube) return;
  if (isOverlayTransitionActive()) return;
  cancelResumeCheck();
  resumeTimer = setTimeout(function () {
    resumeTimer = null;
    if (!configRead("enableAutoResumeOnMenuClose") || !pausedByAxoTube) return;
    if (isOverlayTransitionActive()) return;
    if (typeof document !== "undefined" && document && document.hidden) return;
    if (!isWatchActive()) {
      clearAutoPauseState();
      return;
    }
    if (isDomOverlayOpen()) return;
    const currentId = activeVideoId();
    if (pausedVideoId && currentId && currentId !== pausedVideoId) {
      clearAutoPauseState();
      return;
    }
    pausedByAxoTube = false;
    pausedVideoId = null;
    resumePlayback();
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
  return { pausedByAxoTube: pausedByAxoTube, pausedVideoId: pausedVideoId };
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
      const key = event && event.detail && event.detail.key;
      if (
        (key === "enableAutoResumeOnMenuClose" || key === "enablePauseOnBlur") &&
        !configRead(key)
      ) {
        clearAutoPauseState();
      }
    };
    configChangeEmitter.addEventListener("configChange", onConfigChange);
  }

  if (typeof PlayerController !== "undefined" && PlayerController && typeof PlayerController.on === "function") {
    controllerUnsubs.push(
      PlayerController.on("play", function () {
        clearAutoPauseState();
      }),
    );
    controllerUnsubs.push(
      PlayerController.on("videoChange", function (evt) {
        const videoId = evt && evt.videoId;
        if (pausedByAxoTube && (pausedVideoId ? videoId !== pausedVideoId : !!videoId)) {
          clearAutoPauseState();
        }
      }),
    );
    controllerUnsubs.push(
      PlayerController.on("overlayClose", function (evt) {
        if (evt && evt.source === "dom" && pausedByAxoTube && configRead("enableAutoResumeOnMenuClose")) {
          scheduleAutoResume(RESUME_DELAY_MS);
        }
      }),
    );
  } else {
    if (typeof document !== "undefined" && document && typeof document.addEventListener === "function") {
      onPlaying = function (evt) {
        const target = evt && evt.target;
        if (target && String(target.tagName || "").toUpperCase() === "VIDEO") {
          clearAutoPauseState();
        }
      };
      document.addEventListener("playing", onPlaying, true);
    }
    if (typeof watchVideoId === "function") {
      const unsub = watchVideoId(function (videoId) {
        if (pausedByAxoTube && (pausedVideoId ? videoId !== pausedVideoId : !!videoId)) {
          clearAutoPauseState();
        }
      });
      if (typeof unsub === "function") controllerUnsubs.push(unsub);
    }
  }

  if (typeof window !== "undefined" && window && typeof window.addEventListener === "function") {
    onVisibilityChange = function (event) {
      if (typeof document !== "undefined" && document && document.hidden) {
        if (!configRead("enablePauseOnBlur")) return;
        if (event && typeof event.stopImmediatePropagation === "function") {
          event.stopImmediatePropagation();
        }
        markPausedByAxoTube();
      } else if (pausedByAxoTube && configRead("enableAutoResumeOnMenuClose")) {
        scheduleAutoResume(RESUME_DELAY_MS);
      }
    };
    window.addEventListener("visibilitychange", onVisibilityChange, true);

    const handlePauseOnBlurKeyDown = function (event) {
      if (typeof isAudioModeActive === "function" && isAudioModeActive()) return false;
      if (
        typeof document !== "undefined" &&
        document &&
        typeof document.getElementById === "function" &&
        document.getElementById("axo-audio-mode-overlay")
      ) {
        return false;
      }
      if (!pausedByAxoTube || !configRead("enableAutoResumeOnMenuClose")) return false;
      if (!isWatchActive()) {
        clearAutoPauseState();
        return false;
      }
      const code = event ? event.keyCode || event.which : 0;
      const key = event && event.key;
      if (
        code === 27 ||
        code === 8 ||
        code === 461 ||
        code === 10009 ||
        key === "Escape" ||
        key === "Back" ||
        key === "GoBack"
      ) {
        scheduleAutoResume(KEY_RESUME_DELAY_MS);
      }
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
  for (let i = 0; i < controllerUnsubs.length; i++) {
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
  if (typeof unregisterKeys === "function") {
    try {
      unregisterKeys();
    } catch (e) {}
    unregisterKeys = null;
  }
  if (typeof window !== "undefined" && window && typeof window.removeEventListener === "function") {
    if (onVisibilityChange) {
      window.removeEventListener("visibilitychange", onVisibilityChange, true);
      onVisibilityChange = null;
    }
    if (onKeyDown) {
      window.removeEventListener("keydown", onKeyDown, true);
      onKeyDown = null;
    }
  }
}

export const destroy = destroyPauseOnBlur;

if (typeof window === "undefined" || !window.__AXOTUBE_REGISTRY_MANAGED__) {
  initPauseOnBlur();
}
