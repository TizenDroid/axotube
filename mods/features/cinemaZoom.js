// Cinema Zoom (Ultrawide Crop Mode).
// Applies a pure CSS transform on the active watch <video> element:
//   - "default": none (restores original inline styles)
//   - "zoom":    scale(1.2) + container overflow: hidden (strips 21:9 letterbox bars)
//   - "stretch": object-fit: fill + scaleX(1.333) + container overflow: hidden
// Strictly gated on isWatchPageActive() and skips inline preview videos.
// ES5 / Chromium 38-47 safe.
import { configRead, configWrite, configChangeEmitter } from "../config.js";
import { PlayerController, getCurrentVideo, onWatchEnter, onWatchLeave, onVideoChange } from "../shared/playerLifecycle.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { showToast } from "../ui/ytUI.js";
import { t } from "../translations/t.js";

export var CINEMA_ZOOM_MODES = ["default", "zoom", "stretch"];

var initialized = false;
var currentMode = "default";
var activeDeps = null;
var unsubs = [];
var configListener = null;
var boundConfigEmitter = null;
var hashChangeListener = null;
var boundWindow = null;

var styledVideo = null;
var savedVideoStyles = null;
var styledContainer = null;
var savedContainerOverflow = null;

function normalizeMode(mode) {
  for (var i = 0; i < CINEMA_ZOOM_MODES.length; i++) {
    if (CINEMA_ZOOM_MODES[i] === mode) return mode;
  }
  return "default";
}

function resolveDeps(deps) {
  var d = deps || activeDeps || {};
  return {
    window: d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null,
    document: d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null,
    configRead: typeof d.configRead === "function" ? d.configRead : configRead,
    configWrite: typeof d.configWrite === "function" ? d.configWrite : configWrite,
    configChangeEmitter:
      d.configChangeEmitter !== undefined ? d.configChangeEmitter : configChangeEmitter,
    playerController:
      d.playerController !== undefined
        ? d.playerController
        : typeof PlayerController !== "undefined"
          ? PlayerController
          : null,
    getCurrentVideo: typeof d.getCurrentVideo === "function" ? d.getCurrentVideo : getCurrentVideo,
    isWatchPageActive:
      typeof d.isWatchPageActive === "function" ? d.isWatchPageActive : isWatchPageActive,
    showToast: typeof d.showToast === "function" ? d.showToast : showToast,
    t: typeof d.t === "function" ? d.t : t,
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

function findWatchVideo(d) {
  var video = null;
  if (typeof d.getCurrentVideo === "function") {
    try {
      video = d.getCurrentVideo();
    } catch (e) {
      video = null;
    }
  }
  if (!video && d.document && typeof d.document.querySelectorAll === "function") {
    try {
      var list = d.document.querySelectorAll("video");
      for (var i = 0; i < list.length; i++) {
        if (list[i] && !isInlinePreviewVideo(list[i])) {
          video = list[i];
          break;
        }
      }
    } catch (e) {}
  } else if (!video && d.document && typeof d.document.querySelector === "function") {
    try {
      video = d.document.querySelector("video");
    } catch (e) {}
  }
  if (!video || isInlinePreviewVideo(video)) return null;
  return video;
}

export function clearCinemaZoomStyles() {
  if (styledVideo && styledVideo.style && savedVideoStyles) {
    try {
      styledVideo.style.transform = savedVideoStyles.transform;
      styledVideo.style.transformOrigin = savedVideoStyles.transformOrigin;
      styledVideo.style.objectFit = savedVideoStyles.objectFit;
    } catch (e) {}
  }
  if (styledContainer && styledContainer.style && savedContainerOverflow !== null) {
    try {
      styledContainer.style.overflow = savedContainerOverflow;
    } catch (e) {}
  }
  styledVideo = null;
  savedVideoStyles = null;
  styledContainer = null;
  savedContainerOverflow = null;
}

export function getCinemaZoomLabel(translateFn, modeOverride) {
  var translate = typeof translateFn === "function" ? translateFn : t;
  var mode = normalizeMode(modeOverride !== undefined ? modeOverride : currentMode);
  if (mode === "zoom") {
    return tr(translate, "settings.playback.cinemaZoom.zoom", "Zoom (21:9)");
  }
  if (mode === "stretch") {
    return tr(translate, "settings.playback.cinemaZoom.stretch", "Stretch");
  }
  return tr(translate, "settings.playback.cinemaZoom.default", "Default");
}

export function getCinemaZoom(depsOverride) {
  if (depsOverride) {
    var d = resolveDeps(depsOverride);
    try {
      var fromCfg = d.configRead("cinemaZoomMode");
      if (fromCfg !== undefined && fromCfg !== null) {
        currentMode = normalizeMode(fromCfg);
      }
    } catch (e) {}
  }
  return currentMode;
}

export function applyCinemaZoom(depsOverride) {
  var d = resolveDeps(depsOverride);
  var onWatch = false;
  try {
    onWatch = !!d.isWatchPageActive(d.window, d.document);
  } catch (e) {
    onWatch = false;
  }

  if (!onWatch || currentMode === "default") {
    clearCinemaZoomStyles();
    return false;
  }

  var video = findWatchVideo(d);
  if (!video || !video.style) {
    clearCinemaZoomStyles();
    return false;
  }

  if (styledVideo && styledVideo !== video) {
    clearCinemaZoomStyles();
  }

  if (!styledVideo) {
    styledVideo = video;
    savedVideoStyles = {
      transform: video.style.transform || "",
      transformOrigin: video.style.transformOrigin || "",
      objectFit: video.style.objectFit || "",
    };
  }

  var container = video.parentNode && video.parentNode.style ? video.parentNode : null;
  if (styledContainer && styledContainer !== container) {
    if (styledContainer.style && savedContainerOverflow !== null) {
      try {
        styledContainer.style.overflow = savedContainerOverflow;
      } catch (e) {}
    }
    styledContainer = null;
    savedContainerOverflow = null;
  }
  if (container && !styledContainer) {
    styledContainer = container;
    savedContainerOverflow = container.style.overflow || "";
  }

  if (currentMode === "zoom") {
    video.style.transformOrigin = "center center";
    video.style.transform = "scale(1.2)";
    video.style.objectFit = savedVideoStyles ? savedVideoStyles.objectFit : "";
    if (styledContainer && styledContainer.style) {
      styledContainer.style.overflow = "hidden";
    }
    return true;
  }

  if (currentMode === "stretch") {
    video.style.transformOrigin = "center center";
    video.style.objectFit = "fill";
    video.style.transform = "scaleX(1.333)";
    if (styledContainer && styledContainer.style) {
      styledContainer.style.overflow = "hidden";
    }
    return true;
  }

  clearCinemaZoomStyles();
  return false;
}

export function setCinemaZoom(mode, depsOverride) {
  var d = resolveDeps(depsOverride);
  var next = normalizeMode(mode);
  currentMode = next;
  try {
    d.configWrite("cinemaZoomMode", next);
  } catch (e) {}
  applyCinemaZoom(d);
  return next;
}

export function cycleCinemaZoom(depsOverride) {
  var d = resolveDeps(depsOverride);
  var onWatch = false;
  try {
    onWatch = !!d.isWatchPageActive(d.window, d.document);
  } catch (e) {
    onWatch = false;
  }
  if (!onWatch) {
    d.showToast(
      tr(d.t, "player.cinemaZoom", "Cinema Zoom"),
      tr(d.t, "shortcuts.watchOnly", "Available while watching a video"),
    );
    return currentMode;
  }
  var idx = CINEMA_ZOOM_MODES.indexOf(currentMode);
  var next = CINEMA_ZOOM_MODES[(idx + 1) % CINEMA_ZOOM_MODES.length];
  setCinemaZoom(next, d);
  d.showToast(
    tr(d.t, "player.cinemaZoom", "Cinema Zoom"),
    getCinemaZoomLabel(d.t, next),
  );
  return next;
}

export function initCinemaZoom(depsOverride) {
  if (initialized) {
    destroyCinemaZoom();
  }
  activeDeps = depsOverride || null;
  var d = resolveDeps(depsOverride);
  initialized = true;

  try {
    currentMode = normalizeMode(d.configRead("cinemaZoomMode"));
  } catch (e) {
    currentMode = "default";
  }

  var reapply = function () {
    applyCinemaZoom(d);
  };

  if (d.playerController && typeof d.playerController.on === "function") {
    unsubs.push(d.playerController.on("videoChange", reapply));
    unsubs.push(d.playerController.on("play", reapply));
  }

  var useRouteBus =
    !(depsOverride && depsOverride.window && typeof depsOverride.onWatchLeave !== "function") &&
    typeof onWatchEnter === "function" &&
    typeof onWatchLeave === "function";
  if (useRouteBus) {
    unsubs.push(onWatchEnter(reapply));
    unsubs.push(onWatchLeave(reapply));
    if (typeof onVideoChange === "function") {
      unsubs.push(onVideoChange(reapply));
    }
  } else if (d.window && typeof d.window.addEventListener === "function") {
    hashChangeListener = reapply;
    boundWindow = d.window;
    d.window.addEventListener("hashchange", hashChangeListener);
  }

  if (d.configChangeEmitter && typeof d.configChangeEmitter.addEventListener === "function") {
    boundConfigEmitter = d.configChangeEmitter;
    configListener = function (evt) {
      if (evt && evt.detail && evt.detail.key === "cinemaZoomMode") {
        currentMode = normalizeMode(evt.detail.value);
        applyCinemaZoom(d);
      }
    };
    boundConfigEmitter.addEventListener("configChange", configListener);
  }

  applyCinemaZoom(d);
  return destroyCinemaZoom;
}

export function destroyCinemaZoom() {
  for (var i = 0; i < unsubs.length; i++) {
    try {
      unsubs[i]();
    } catch (e) {}
  }
  unsubs = [];

  if (boundWindow && hashChangeListener && typeof boundWindow.removeEventListener === "function") {
    try {
      boundWindow.removeEventListener("hashchange", hashChangeListener);
    } catch (e) {}
  }
  boundWindow = null;
  hashChangeListener = null;

  if (boundConfigEmitter && configListener && typeof boundConfigEmitter.removeEventListener === "function") {
    try {
      boundConfigEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
  }
  boundConfigEmitter = null;
  configListener = null;

  clearCinemaZoomStyles();
  initialized = false;
  activeDeps = null;
}

export var destroy = destroyCinemaZoom;
