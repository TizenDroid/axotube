// Instant Chapter Jump, +/- 5s Chapter Pill, and Visual Chapter Strip coordinator.
// Delegates parsing/cache to ./chapters/parser.js and DOM/modal overlay to ./chapters/overlay.js.
// Strictly ES5 / Chromium 38-47 safe.
import { configRead, configChangeEmitter } from "../config.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import {
  getCurrentPlayer,
  getCurrentVideo,
  watchVideo,
  onWatchEnter,
  onWatchLeave,
  onVideoChange,
  seekPlayerVideo,
} from "../shared/playerLifecycle.js";
import { showToast } from "../ui/ytUI.js";
import { t } from "../translations/t.js";
import {
  MAX_CHAPTER_CACHE,
  formatChapterTime,
  captureChaptersFromResponse,
  resolveActiveVideoId,
  getChaptersForVideo,
  hasChaptersForVideo,
  clearChapterCache,
  getCurrentChapterIndex,
} from "./chapters/parser.js";
import {
  CHAPTER_PILL_ID,
  CHAPTER_STRIP_ID,
  CHAPTER_PILL_WINDOW_S,
  CHAPTER_PILL_DURATION_MS,
  isOnWatch,
  isEnabled,
  showChapterToast,
  hideChapterPill,
  evaluateChapterPill,
  isChapterStripOpen,
  closeChapterStrip,
  openChapterStrip,
  resetChapterPillState,
} from "./chapters/overlay.js";

import { subscribeRoute } from "../shared/eventBus.js";
export {
  MAX_CHAPTER_CACHE,
  CHAPTER_PILL_ID,
  CHAPTER_STRIP_ID,
  CHAPTER_PILL_WINDOW_S,
  CHAPTER_PILL_DURATION_MS,
  formatChapterTime,
  captureChaptersFromResponse,
  getChaptersForVideo,
  hasChaptersForVideo,
  clearChapterCache,
  getCurrentChapterIndex,
  hideChapterPill,
  evaluateChapterPill,
  isChapterStripOpen,
  closeChapterStrip,
  openChapterStrip,
};

var hookRegistered = false;
var initialized = false;
var unsubscribers = [];
var configListener = null;
var hashListener = null;
var attachedVideo = null;
var videoTimeUpdateListener = null;

function seekToChapterTime(video, targetTime, opts) {
  var player =
    opts && typeof opts.getCurrentPlayer === "function"
      ? opts.getCurrentPlayer()
      : typeof getCurrentPlayer === "function"
        ? getCurrentPlayer()
        : null;
  if (typeof seekPlayerVideo === "function") {
    if (seekPlayerVideo(video, targetTime, player)) return true;
  }
  if (player && typeof player.seekTo === "function") {
    try {
      player.seekTo(targetTime, true);
      return true;
    } catch (e) {}
  }
  if (!video) return false;
  try {
    video.currentTime = targetTime;
    return true;
  } catch (e) {
    return false;
  }
}

export function jumpNextChapter(opts) {
  var o = opts || {};
  var toastFn = typeof o.showToast === "function" ? o.showToast : showToast;
  if (!isOnWatch(o)) {
    if (typeof toastFn === "function") {
      toastFn(t("chapters.title", "Chapters"), t("shortcuts.watchOnly", "Available while watching a video"));
    }
    return false;
  }
  var video = typeof o.getCurrentVideo === "function" ? o.getCurrentVideo() : getCurrentVideo();
  var chapters = getChaptersForVideo(o.videoId, o);
  if (!video || !chapters || chapters.length === 0) {
    if (typeof toastFn === "function") {
      toastFn(t("chapters.title", "Chapters"), t("chapters.none", "No chapters available"));
    }
    return false;
  }
  var curIdx = getCurrentChapterIndex(chapters, video.currentTime);
  if (curIdx < 0 || curIdx + 1 >= chapters.length) {
    if (typeof toastFn === "function") {
      toastFn(t("chapters.title", "Chapters"), t("chapters.lastChapter", "Already on last chapter"));
    }
    return false;
  }
  var target = chapters[curIdx + 1];
  seekToChapterTime(video, target.startTime, o);
  showChapterToast(target, o);
  return true;
}

export function jumpPrevChapter(opts) {
  var o = opts || {};
  var toastFn = typeof o.showToast === "function" ? o.showToast : showToast;
  if (!isOnWatch(o)) {
    if (typeof toastFn === "function") {
      toastFn(t("chapters.title", "Chapters"), t("shortcuts.watchOnly", "Available while watching a video"));
    }
    return false;
  }
  var video = typeof o.getCurrentVideo === "function" ? o.getCurrentVideo() : getCurrentVideo();
  var chapters = getChaptersForVideo(o.videoId, o);
  if (!video || !chapters || chapters.length === 0) {
    if (typeof toastFn === "function") {
      toastFn(t("chapters.title", "Chapters"), t("chapters.none", "No chapters available"));
    }
    return false;
  }
  var curIdx = getCurrentChapterIndex(chapters, video.currentTime);
  if (curIdx <= 0) {
    if (video.currentTime > chapters[0].startTime + 1) {
      seekToChapterTime(video, chapters[0].startTime, o);
      showChapterToast(chapters[0], o);
      return true;
    }
    if (typeof toastFn === "function") {
      toastFn(t("chapters.title", "Chapters"), t("chapters.firstChapter", "Already on first chapter"));
    }
    return false;
  }
  var target = chapters[curIdx - 1];
  seekToChapterTime(video, target.startTime, o);
  showChapterToast(target, o);
  return true;
}

function detachVideoListener() {
  if (attachedVideo && videoTimeUpdateListener && typeof attachedVideo.removeEventListener === "function") {
    try {
      attachedVideo.removeEventListener("timeupdate", videoTimeUpdateListener);
    } catch (e) {}
  }
  attachedVideo = null;
  videoTimeUpdateListener = null;
}

function attachVideoListener(video) {
  if (video === attachedVideo) return;
  detachVideoListener();
  if (!video || typeof video.addEventListener !== "function") return;
  attachedVideo = video;
  videoTimeUpdateListener = function () {
    if (!initialized) return;
    evaluateChapterPill(attachedVideo);
  };
  video.addEventListener("timeupdate", videoTimeUpdateListener);
}

function ensureResponseHook() {
  if (hookRegistered) return;
  hookRegistered = true;
  if (typeof registerResponseHook === "function") {
    registerResponseHook(
      function chapterStripResponseHook(r) {
        captureChaptersFromResponse(r);
      },
      { name: "chapterStrip", priority: 25 }
    );
  }
}

export function initChapterStrip() {
  ensureResponseHook();
  if (initialized) {
    attachVideoListener(getCurrentVideo());
    return;
  }
  initialized = true;

  var onRouteChange = function () {
    resetChapterPillState();
    hideChapterPill();
    closeChapterStrip();
    if (isOnWatch()) {
      attachVideoListener(getCurrentVideo());
    } else {
      detachVideoListener();
    }
  };

  if (typeof watchVideo === "function") {
    var uVid = watchVideo(function (video) {
      if (!initialized) return;
      attachVideoListener(video);
    });
    if (typeof uVid === "function") unsubscribers.push(uVid);
  }

  if (typeof onWatchEnter === "function" && typeof onWatchLeave === "function") {
    unsubscribers.push(onWatchEnter(onRouteChange));
    unsubscribers.push(
      onWatchLeave(function () {
        resetChapterPillState();
        hideChapterPill();
        closeChapterStrip();
        detachVideoListener();
      })
    );
    if (typeof onVideoChange === "function") {
      unsubscribers.push(onVideoChange(onRouteChange));
    }
  } else if (typeof subscribeRoute === "function") {
    hashListener = subscribeRoute(onRouteChange);
  }

  if (
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configListener = function (event) {
      if (event && event.detail && event.detail.key === "enableChapterStrip") {
        if (!configRead("enableChapterStrip")) {
          hideChapterPill();
          closeChapterStrip();
        }
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }

  attachVideoListener(getCurrentVideo());
}

export function destroyChapterStrip() {
  initialized = false;
  resetChapterPillState();
  detachVideoListener();
  hideChapterPill();
  closeChapterStrip();

  for (var i = 0; i < unsubscribers.length; i++) {
    try {
      unsubscribers[i]();
    } catch (e) {}
  }
  unsubscribers = [];

  if (typeof hashListener === "function") {
    try {
      hashListener();
    } catch (e) {}
    hashListener = null;
  }

  if (
    configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }
}

export var destroy = destroyChapterStrip;
