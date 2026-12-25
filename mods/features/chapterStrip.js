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
} from "../shared/playerLifecycle.js";
import { getCurrentTime, seekTo } from "../shared/player/controller.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { hasOpenOverlayInDom, isTextInputActive } from "../shared/ytSelectors.js";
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
  CHAPTER_CH_HINT_ID,
  CHAPTER_PILL_WINDOW_S,
  CHAPTER_PILL_DURATION_MS,
  isOnWatch,
  isEnabled,
  showChapterToast,
  showChapterHud,
  hideChapterPill,
  hideChapterChannelHint,
  syncChapterChannelHint,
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
  CHAPTER_CH_HINT_ID,
  CHAPTER_PILL_WINDOW_S,
  CHAPTER_PILL_DURATION_MS,
  formatChapterTime,
  captureChaptersFromResponse,
  getChaptersForVideo,
  hasChaptersForVideo,
  clearChapterCache,
  getCurrentChapterIndex,
  hideChapterPill,
  hideChapterChannelHint,
  syncChapterChannelHint,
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
var videoStateSyncListener = null;
var hintKeyUpListener = null;
var detachChannelKeys = null;

function seekToChapterTime(video, targetTime, opts) {
  var player =
    opts && typeof opts.getCurrentPlayer === "function"
      ? opts.getCurrentPlayer()
      : typeof getCurrentPlayer === "function"
        ? getCurrentPlayer()
        : null;
  return seekTo(targetTime, { video: video, player: player || undefined });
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
  var curTime = getCurrentTime({ video: video });
  var curIdx = getCurrentChapterIndex(chapters, curTime);
  if (curIdx < 0 || curIdx + 1 >= chapters.length) {
    var lastMsg = t("chapters.lastChapter", "Already on last chapter");
    if (typeof o.showToast === "function") {
      o.showToast(t("chapters.title", "Chapters"), lastMsg);
    } else if (!showChapterHud(lastMsg, o) && typeof toastFn === "function") {
      toastFn(t("chapters.title", "Chapters"), lastMsg);
    }
    return false;
  }
  var target = chapters[curIdx + 1];
  seekToChapterTime(video, target.startTime, o);
  var nextOpts = {
    document: o.document,
    showToast: o.showToast,
    index: curIdx + 1,
    total: chapters.length,
  };
  showChapterToast(target, nextOpts);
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
  var curTime = getCurrentTime({ video: video });
  var curIdx = getCurrentChapterIndex(chapters, curTime);
  if (curIdx <= 0) {
    if (curTime > chapters[0].startTime + 1) {
      seekToChapterTime(video, chapters[0].startTime, o);
      showChapterToast(chapters[0], {
        document: o.document,
        showToast: o.showToast,
        index: 0,
        total: chapters.length,
      });
      return true;
    }
    var firstMsg = t("chapters.firstChapter", "Already on first chapter");
    if (typeof o.showToast === "function") {
      o.showToast(t("chapters.title", "Chapters"), firstMsg);
    } else if (!showChapterHud(firstMsg, o) && typeof toastFn === "function") {
      toastFn(t("chapters.title", "Chapters"), firstMsg);
    }
    return false;
  }
  var target = chapters[curIdx - 1];
  seekToChapterTime(video, target.startTime, o);
  showChapterToast(target, {
    document: o.document,
    showToast: o.showToast,
    index: curIdx - 1,
    total: chapters.length,
  });
  return true;
}

function detachVideoListener() {
  if (attachedVideo && typeof attachedVideo.removeEventListener === "function") {
    try {
      if (videoTimeUpdateListener) attachedVideo.removeEventListener("timeupdate", videoTimeUpdateListener);
      if (videoStateSyncListener) {
        attachedVideo.removeEventListener("pause", videoStateSyncListener);
        attachedVideo.removeEventListener("play", videoStateSyncListener);
      }
    } catch (e) {}
  }
  attachedVideo = null;
  videoTimeUpdateListener = null;
  videoStateSyncListener = null;
}

function attachVideoListener(video) {
  if (video === attachedVideo) return;
  detachVideoListener();
  if (!video || typeof video.addEventListener !== "function") return;
  attachedVideo = video;
  videoTimeUpdateListener = function () {
    if (!initialized) return;
    evaluateChapterPill(attachedVideo);
    syncChapterChannelHint();
  };
  videoStateSyncListener = function () {
    if (!initialized) return;
    syncChapterChannelHint();
  };
  video.addEventListener("timeupdate", videoTimeUpdateListener);
  video.addEventListener("pause", videoStateSyncListener);
  video.addEventListener("play", videoStateSyncListener);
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
    hideChapterChannelHint();
    closeChapterStrip();
    if (isOnWatch()) {
      attachVideoListener(getCurrentVideo());
      syncChapterChannelHint();
    } else {
      detachVideoListener();
    }
  };

  if (typeof registerKeyHandler === "function" && !detachChannelKeys) {
    detachChannelKeys = registerKeyHandler({
      id: "chapterStripChannelKeys",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.PLAYER_WATCH : 60,
      events: ["keydown"],
      allowInTextInput: false,
      allowUntrusted: false,
      handler: function (event) {
        if (!initialized || !event || event.isTrusted === false) return false;
        var code = typeof event.keyCode === "number" ? event.keyCode : 0;
        var key = event.key;
        var isChUp = code === 427 || code === 33 || key === "ChannelUp" || key === "PageUp";
        var isChDown = code === 428 || code === 34 || key === "ChannelDown" || key === "PageDown";
        if (!isChUp && !isChDown) return false;
        var doc = typeof document !== "undefined" ? document : null;
        if (typeof isTextInputActive === "function" && isTextInputActive(event, doc)) return false;
        if (!isEnabled() || !isOnWatch() || isChapterStripOpen()) return false;
        if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(doc)) return false;
        if (!hasChaptersForVideo()) return false;
        if (isChUp) jumpNextChapter();
        else jumpPrevChapter();
        return { handled: true, swallowKeyUp: true };
      },
    });
  }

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
        hideChapterChannelHint();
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
          hideChapterChannelHint();
          closeChapterStrip();
        }
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }

  if (!hintKeyUpListener && typeof window !== "undefined" && window && typeof window.addEventListener === "function") {
    hintKeyUpListener = function () {
      if (!initialized || !isOnWatch()) return;
      syncChapterChannelHint();
    };
    window.addEventListener("keyup", hintKeyUpListener, false);
  }
  attachVideoListener(getCurrentVideo());
}

export function destroyChapterStrip() {
  initialized = false;
  resetChapterPillState();
  detachVideoListener();
  hideChapterPill();
  hideChapterChannelHint();
  closeChapterStrip();
  if (typeof detachChannelKeys === "function") {
    try {
      detachChannelKeys();
    } catch (e) {}
    detachChannelKeys = null;
  }
  if (hintKeyUpListener && typeof window !== "undefined" && window && typeof window.removeEventListener === "function") {
    try {
      window.removeEventListener("keyup", hintKeyUpListener, false);
    } catch (e) {}
    hintKeyUpListener = null;
  }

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
