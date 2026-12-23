import { debugLogsOn } from "../../shared/debugLog.js";
import { isWebOS } from "../../shared/webos.js";
import { subscribeDom, subscribeBodyClass, subscribeElement } from "../../shared/domBus.js";
import { scheduleInterval, scheduleTimeout } from "../../shared/scheduler.js";
import { getCurrentTime, seekTo } from "../../shared/player/controller.js";

import { subscribeRoute } from "../../shared/eventBus.js";
// Keeps the LG webOS TV screensaver from activating during playback and recovers
// from hardware decoder stalls after a video screensaver ran while paused.
// Ported from youtube-webos (src/features/screensaver-fix/*), kept lightweight
// and ES5 / Chrome 38-47 safe.

const WATCH_PAGE_CLASS = "WEB_PAGE_TYPE_WATCH";
const SHORTS_PAGE_CLASS = "WEB_PAGE_TYPE_SHORTS";
const PLAYER_ID = "ytlr-player__player-container-player";
const PLAYER_CONTAINER = "ytlr-player__player-container";
const PLAYER_STATE_PLAYING = 1;

const YELLOW_KEY_CODE = 405;
const YELLOW_ALT_CODE = 170;
const SHORTS_KEEP_ALIVE_MS = 30000;
const SHORTS_ALT_DELAY_MS = 250;

const LONG_PAUSE_MS = 30000;
const FROZEN_CHECK_MS = 2000;

export const SYNTHETIC_KEY_FLAG = "__axoSynthetic";

function isNodeConnected(node) {
  if (!node) return false;
  if (typeof node.isConnected === "boolean") return node.isConnected;
  return !!(
    typeof document !== "undefined" &&
    document.documentElement &&
    document.documentElement.contains(node)
  );
}

function isVideoElement(node) {
  if (!node || typeof node !== "object") return false;
  if (typeof HTMLVideoElement !== "undefined" && node instanceof HTMLVideoElement) return true;
  return String(node.tagName || "").toUpperCase() === "VIDEO";
}

function isPlayerHidden(video) {
  if (!video || !video.style) return false;
  if (video.style.display === "none") return true;
  return !!(video.style.top && video.style.top.indexOf("-") === 0);
}

function createKeyEvent(type, key, code, charCode) {
  let evt;
  try {
    evt = new KeyboardEvent(type, {
      bubbles: true,
      cancelable: false,
      view: typeof window !== "undefined" ? window : undefined,
      key: key,
      code: key,
      keyCode: code,
      which: code,
      charCode: charCode || 0,
    });
  } catch (e) {
    evt = document.createEvent("KeyboardEvent");
    if (evt.initKeyboardEvent) {
      evt.initKeyboardEvent(type, true, false, window, key, 0, "", false);
    } else {
      evt.initEvent(type, true, true);
    }
  }
  evt[SYNTHETIC_KEY_FLAG] = true;
  const codeDesc = { get: function () { return code; }, configurable: true };
  const charDesc = { get: function () { return charCode || 0; }, configurable: true };
  try {
    Object.defineProperties(evt, { keyCode: codeDesc, which: codeDesc, charCode: charDesc });
  } catch (e) {
    // Ignore on engines that disallow redefining event props.
  }
  return evt;
}

function dispatchSyntheticKey(code, charCode, target) {
  if (!target || typeof target.dispatchEvent !== "function") return;
  target.dispatchEvent(createKeyEvent("keydown", "Yellow", code, charCode));
  target.dispatchEvent(createKeyEvent("keyup", "Yellow", code, charCode));
}

function classifyPage() {
  if (typeof document === "undefined" || !document.body || !document.body.classList) {
    return "OTHER";
  }
  const cl = document.body.classList;
  if (cl.contains(WATCH_PAGE_CLASS)) return "WATCH";
  if (cl.contains(SHORTS_PAGE_CLASS)) return "SHORTS";
  return "OTHER";
}

function isShortsPlaying() {
  const player = document.getElementById(PLAYER_ID);
  if (player && typeof player.getPlayerState === "function") {
    return player.getPlayerState() === PLAYER_STATE_PLAYING;
  }
  const video = document.querySelector("video");
  return !!(video && !video.paused && !video.ended);
}

let initialized = false;
let cleanupFns = [];

export function initWebOSScreensaverFix() {
  if (initialized || !isWebOS() || typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  initialized = true;
  cleanupFns = [];
  if (debugLogsOn("playback")) {
    console.log("[AxoTube:screensaver] enabling LG webOS screensaver fix");
  }

  // ── 1. Watch-page full-screen <video> style enforcement ────────────────────
  const screenSize = { w: "", h: "" };
  function readScreenSize() {
    screenSize.w = String(window.innerWidth || 0) + "px";
    screenSize.h = String(window.innerHeight || 0) + "px";
  }
  readScreenSize();
  window.addEventListener("resize", readScreenSize);

  let lastPageType = null;
  let currentVideo = null;
  let rafPending = false;
  let rafTargetVideo = null;
  let videoMountObs = null;
  let pageObs = null;

  const scheduleStyleFix = function (video) {
    rafTargetVideo = video;
    if (rafPending) return;
    rafPending = true;
    const raf =
      typeof window.requestAnimationFrame === "function"
        ? function (cb) { return window.requestAnimationFrame(cb); }
        : function (cb) { return setTimeout(cb, 16); };
    raf(function () {
      rafPending = false;
      const v = rafTargetVideo;
      rafTargetVideo = null;
      if (!initialized || !v || !isNodeConnected(v) || lastPageType !== "WATCH") return;
      if (isPlayerHidden(v)) return;
      if (screenSize.w === "0px" || screenSize.h === "0px") {
        readScreenSize();
        if (screenSize.w === "0px" || screenSize.h === "0px") return;
      }
      const style = v.style;
      try {
        if (style.width !== screenSize.w) style.width = screenSize.w;
        if (style.height !== screenSize.h) style.height = screenSize.h;
        if (style.left !== "0px") style.left = "0px";
        if (style.top !== "0px") style.top = "0px";
      } catch (e) {
        if (debugLogsOn("playback")) console.warn("[AxoTube:screensaver] style update failed:", e);
        stopVideoStyleWatch();
      }
    });
  };

  let unsubVideoStyle = null;

  function stopVideoStyleWatch() {
    if (typeof unsubVideoStyle === "function") {
      try {
        unsubVideoStyle();
      } catch (e) {}
      unsubVideoStyle = null;
    }
  }

  function stopVideoMountWait() {
    if (typeof videoMountObs === "function") {
      try {
        videoMountObs();
      } catch (e) {}
      videoMountObs = null;
    }
  }

  function unbindVideo() {
    stopVideoStyleWatch();
    stopVideoMountWait();
    currentVideo = null;
  }

  function attachVideo(video) {
    if (!video || lastPageType !== "WATCH" || video === currentVideo) return;
    stopVideoStyleWatch();
    currentVideo = video;
    if (typeof subscribeElement === "function" && isNodeConnected(video)) {
      unsubVideoStyle = subscribeElement(
        video,
        function (mutations) {
          if (lastPageType !== "WATCH") {
            stopVideoStyleWatch();
            return;
          }
          const targetVideo = (mutations && mutations[0] && mutations[0].target) || currentVideo;
          if (!isVideoElement(targetVideo) || !isNodeConnected(targetVideo)) {
            stopVideoStyleWatch();
            currentVideo = null;
            scheduleTimeout(updateState, 0);
            return;
          }
          scheduleStyleFix(targetVideo);
        },
        { attributes: true, attributeFilter: ["style"] },
      );
      scheduleStyleFix(video);
    }
  }

  function bindWatchVideo() {
    const existing = document.querySelector("video");
    if (existing) {
      attachVideo(existing);
      return;
    }
    if (typeof subscribeDom !== "function") return;
    stopVideoMountWait();
    const searchRoot = document.getElementById(PLAYER_CONTAINER) || document.body;
    if (!searchRoot) return;
    videoMountObs = subscribeDom(function () {
      const found = document.querySelector("video");
      if (found) {
        stopVideoMountWait();
        attachVideo(found);
      }
    });
  }

  // -- 2. Shorts keep-alive (synthetic Yellow key every 30s while playing) --
  let shortsKeepAliveTimer = null;
  let shortsAltTimer = null;

  function setShortsKeepAlive(enable) {
    if (enable) {
      if (shortsKeepAliveTimer || typeof scheduleInterval !== "function") return;
      shortsKeepAliveTimer = scheduleInterval(SHORTS_KEEP_ALIVE_MS, function () {
        if (!isShortsPlaying()) return;
        const target = document.activeElement || document.body;
        dispatchSyntheticKey(YELLOW_KEY_CODE, 0, target);
        if (typeof shortsAltTimer === "function") shortsAltTimer();
        shortsAltTimer = scheduleTimeout(function () {
          dispatchSyntheticKey(YELLOW_ALT_CODE, YELLOW_ALT_CODE, target);
          shortsAltTimer = null;
        }, SHORTS_ALT_DELAY_MS);
      });
    } else {
      if (typeof shortsKeepAliveTimer === "function") {
        try {
          shortsKeepAliveTimer();
        } catch (e) {}
        shortsKeepAliveTimer = null;
      }
      if (shortsAltTimer) {
        if (typeof shortsAltTimer === "function") shortsAltTimer();
        shortsAltTimer = null;
      }
    }
  }

  function updateState() {
    if (!initialized) return;
    const pageType = classifyPage();
    if (pageType === lastPageType) {
      if (pageType !== "WATCH") return;
      if (currentVideo ? isNodeConnected(currentVideo) : !!videoMountObs) return;
      unbindVideo();
    }
    lastPageType = pageType;
    stopVideoMountWait();
    setShortsKeepAlive(pageType === "SHORTS");
    if (pageType === "WATCH") bindWatchVideo();
    else unbindVideo();
  }

  function startPageObservers() {
    if (!initialized) return;
    if (typeof subscribeBodyClass === "function" && document.body && !pageObs) {
      pageObs = subscribeBodyClass(updateState);
    }
    updateState();
  }

  var unsubRoute = typeof subscribeRoute === "function" ? subscribeRoute(updateState) : null;
  let domReadyAdded = false;
  if (document.body) {
    startPageObservers();
  } else {
    domReadyAdded = true;
    document.addEventListener("DOMContentLoaded", startPageObservers);
  }

  // ── 3. Decoder-stall recovery after a long pause ───────────────────────────
  const pausedAt = typeof WeakMap === "function" ? new WeakMap() : null;
  let pendingCheck = null;

  function cancelPendingCheck() {
    if (!pendingCheck) return;
    if (typeof pendingCheck.timer === "function") pendingCheck.timer();
    pendingCheck = null;
  }

  function onPause(evt) {
    const video = evt && evt.target;
    if (!isVideoElement(video)) return;
    cancelPendingCheck();
    if (pausedAt) pausedAt.set(video, Date.now());
    else video.__axoPausedAt = Date.now();
  }

  function onPlaying(evt) {
    const video = evt && evt.target;
    if (!isVideoElement(video)) return;
    cancelPendingCheck();
    const since = pausedAt ? pausedAt.get(video) : video.__axoPausedAt;
    if (pausedAt) pausedAt.delete(video);
    else delete video.__axoPausedAt;
    if (!since || Date.now() - since < LONG_PAUSE_MS) return;

    const startTime = getCurrentTime({ video: video });
    const check = { video: video, timer: 0 };
    check.timer = scheduleTimeout(function () {
      if (pendingCheck !== check) return;
      pendingCheck = null;
      if (!isNodeConnected(video) || video.paused || video.seeking || video.readyState < 3) return;
      if (getCurrentTime({ video: video }) !== startTime) return;
      if (debugLogsOn("playback")) {
        console.log("[AxoTube:screensaver] decoder stall after long pause; seeking in place at", startTime);
      }
      seekTo(startTime, { video: video, clampToDuration: false });
    }, FROZEN_CHECK_MS);
    pendingCheck = check;
  }

  document.addEventListener("pause", onPause, true);
  document.addEventListener("playing", onPlaying, true);

  cleanupFns.push(function () {
    if (typeof window.removeEventListener === "function") {
      window.removeEventListener("resize", readScreenSize);
      if (typeof unsubRoute === "function") { unsubRoute(); unsubRoute = null; }
    }
    if (typeof document.removeEventListener === "function") {
      if (domReadyAdded) document.removeEventListener("DOMContentLoaded", startPageObservers);
      document.removeEventListener("pause", onPause, true);
      document.removeEventListener("playing", onPlaying, true);
    }
    if (typeof pageObs === "function") {
      try {
        pageObs();
      } catch (e) {}
      pageObs = null;
    }
    unbindVideo();
    setShortsKeepAlive(false);
    cancelPendingCheck();
  });

  return true;
}

export function destroyWebOSScreensaverFix() {
  if (!initialized) return false;
  initialized = false;
  for (let i = 0; i < cleanupFns.length; i++) {
    try {
      cleanupFns[i]();
    } catch (e) {}
  }
  cleanupFns = [];
  return true;
}

export const destroy = destroyWebOSScreensaverFix;
