import { nativeHost, getHostBridge } from "../shared/nativeHost.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";
import { configRead, configChangeEmitter } from "../config.js";
import {
  getCurrentPlayer,
  getCurrentVideo,
  getPlayerVideoId,
  watchPlayer,
  watchVideo,
  watchVideoId,
  PlayerController,
  onWatchEnter,
  onWatchLeave,
} from "../shared/playerLifecycle.js";

import { subscribeRoute, subscribeKey, KEY_PRIORITIES } from "../shared/eventBus.js";
import { scheduleTimeout } from "../shared/scheduler.js";
let attachedPlayer = null;
let attachTimer = null;
let frameRateForced = false;
let resumeTimer = null;
let pendingResume = null;
// The video and rate already handled. Setting the display rate can restart playback, which
// fires another playback start; without this, each restart paused and set the rate again.
let handledFrameRate = null;
let initialized = false;
let unsubscribers = [];
let onHashChange = null;
let onConfigChange = null;

function isWatchRoute() {
  var win = typeof window !== "undefined" ? window : null;
  var doc = typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function") return isWatchPageActive(win, doc);
  return !!(win && win.location && String(win.location.hash || "").indexOf("#/watch") === 0);
}

function getFrameRateApi() {
  const host = nativeHost();
  if (host && typeof host.SetFrameRate === "function") {
    return function (rate) {
      host.SetFrameRate(rate);
    };
  }
  if (typeof getHostBridge === "function") {
    try {
      const bridge = getHostBridge();
      const caps = bridge && typeof bridge.getCapabilities === "function" ? bridge.getCapabilities() : null;
      const hasAndroidBridge = typeof window !== "undefined" && window && !!window.AndroidBridge;
      if (
        bridge &&
        typeof bridge.setPreferredRefreshRate === "function" &&
        ((caps && caps.supportsFrameRateSwitch) || hasAndroidBridge)
      ) {
        return function (rate) {
          bridge.setPreferredRefreshRate(rate);
        };
      }
    } catch (e) {
      if (typeof reportNonFatal === "function") reportNonFatal("autoFrameRate:getFrameRateApi", e);
    }
  }
  return null;
}

function resetFrameRate() {
  if (!frameRateForced) return;
  const SetFrameRate = nativeHost() && nativeHost().SetFrameRate;
  if (SetFrameRate) {
    try {
      SetFrameRate.call(nativeHost(), 0);
      frameRateForced = false;
    } catch (e) {
      if (typeof reportNonFatal === "function") reportNonFatal("autoFrameRate:resetFrameRate", e);
      console.warn("[AxoTube:autoFrameRate] Failed to reset auto frame rate:", e);
    }
    return;
  }
  const setFrameRate = getFrameRateApi();
  if (!setFrameRate) return;
  try {
    setFrameRate(0);
    frameRateForced = false;
  } catch (e) {
    if (typeof reportNonFatal === "function") reportNonFatal("autoFrameRate:resetFrameRate", e);
    console.warn("[AxoTube:autoFrameRate] Failed to reset auto frame rate:", e);
  }
}

function cancelPendingResume(event) {
  if (event && event.isTrusted === false) return;
  if (typeof resumeTimer === "function") resumeTimer();
  resumeTimer = null;
  if (pendingResume) {
    if (pendingResume.unsubPlay) {
      try {
        pendingResume.unsubPlay();
      } catch (e) {}
    } else if (pendingResume.video && typeof pendingResume.video.removeEventListener === "function") {
      try {
        pendingResume.video.removeEventListener("play", cancelPendingResume);
      } catch (e) {}
    }
    pendingResume = null;
  }
}

function detachFromVideoPlayer() {
  cancelPendingResume();
  handledFrameRate = null;
  if (attachTimer) {
    if (typeof attachTimer === "function") attachTimer();
    attachTimer = null;
  }
  if (attachedPlayer) {
    try {
      attachedPlayer.removeEventListener("onPlaybackStartExternal", handlePlaybackStart);
    } catch (e) {}
    attachedPlayer = null;
  }
}

function handlePlaybackStart() {
  try {
    if (
      !isWatchRoute() ||
      !attachedPlayer ||
      attachedPlayer !== getCurrentPlayer() ||
      !configRead("autoFrameRate")
    )
      return;
    const statsForNerds = attachedPlayer.getStatsForNerds();
    const resolutionMatch =
      statsForNerds && statsForNerds.resolution
        ? statsForNerds.resolution.match(/(\d+)x(\d+)@([\d.]+)/)
        : null;
    const setFrameRate = getFrameRateApi();
    if (!resolutionMatch || !setFrameRate) return;

    const rate = parseFloat(resolutionMatch[3]);
    const key = getPlayerVideoId(attachedPlayer) + "|" + rate;
    if (handledFrameRate === key) return;
    handledFrameRate = key;

    const video = getCurrentVideo();
    const pauseFor = configRead("autoFrameRatePauseVideoFor");
    // Keep the pause around SetFrameRate, but only restore playback for
    // this exact player/video/route if the viewer has not intervened.
    const temporarilyPause = pauseFor > 0 && video && !video.paused && !pendingResume;
    if (temporarilyPause) video.pause();
    try {
      setFrameRate(rate);
      frameRateForced = true;
    } finally {
      if (temporarilyPause && video.paused) {
        schedulePausedResume(video, attachedPlayer, pauseFor);
      }
    }
  } catch (e) {
    if (typeof reportNonFatal === "function") reportNonFatal("autoFrameRate:handlePlaybackStart", e);
    console.error("[AxoTube:autoFrameRate] Error in auto frame rate handling:", e);
  }
}

function schedulePausedResume(video, player, delay) {
  // A pause was issued immediately before SetFrameRate. Capture its owner;
  // the timer must never query and play a newly loaded video.
  const hash = window.location.hash;
  const videoId = getPlayerVideoId(player);
  const source = video.currentSrc || video.src;
  let unsubPlay = null;
  if (typeof PlayerController !== "undefined" && PlayerController && typeof PlayerController.on === "function") {
    unsubPlay = PlayerController.on("play", cancelPendingResume);
  } else if (video && typeof video.addEventListener === "function") {
    video.addEventListener("play", cancelPendingResume);
  }
  pendingResume = { video, player, hash, videoId, source, unsubPlay };
  resumeTimer = scheduleTimeout(() => {
    const pending = pendingResume;
    const shouldResume =
      pending &&
      pending.video === video &&
      pending.player === attachedPlayer &&
      getCurrentPlayer() === player &&
      getCurrentVideo() === video &&
      isWatchRoute() &&
      configRead("autoFrameRate") &&
      window.location.hash === hash &&
      getPlayerVideoId(player) === videoId &&
      (video.currentSrc || video.src) === source &&
      video.paused &&
      !video.ended &&
      !video.seeking;
    cancelPendingResume();
    if (!shouldResume) return;
    try {
      const playback = video.play();
      if (playback && typeof playback.catch === "function") playback.catch(() => {});
    } catch (e) {
      if (typeof reportNonFatal === "function") reportNonFatal("autoFrameRate:resumeAfterSwitch", e);
      console.warn("[AxoTube:autoFrameRate] Failed to resume after frame rate switch:", e);
    }
  }, delay);
}

function attachToVideoPlayer() {
  if (attachTimer) {
    if (typeof attachTimer === "function") attachTimer();
    attachTimer = null;
  }
  if (!initialized) return;

  if (!configRead("autoFrameRate")) {
    detachFromVideoPlayer();
    resetFrameRate();
    return;
  }

  const player = getCurrentPlayer();
  if (!player) {
    attachTimer = scheduleTimeout(attachToVideoPlayer, 500);
    return;
  }
  if (player === attachedPlayer) return;

  cancelPendingResume();
  if (attachedPlayer) {
    try {
      attachedPlayer.removeEventListener("onPlaybackStartExternal", handlePlaybackStart);
    } catch (e) {}
  }
  attachedPlayer = player;
  attachedPlayer.addEventListener("onPlaybackStartExternal", handlePlaybackStart);
}

export function initAutoFrameRate() {
  if (initialized) return;
  initialized = true;

  const handleRouteTransition = () => {
    cancelPendingResume();
    if (!isWatchRoute()) resetFrameRate();
    // YouTube can replace the player node during route changes.
    scheduleTimeout(attachToVideoPlayer, 0);
  };
  if (typeof onWatchEnter === "function" && typeof onWatchLeave === "function") {
    unsubscribers.push(onWatchEnter(handleRouteTransition));
    unsubscribers.push(onWatchLeave(handleRouteTransition));
  } else if (typeof subscribeRoute === "function") {
    onHashChange = subscribeRoute(handleRouteTransition);
  }

  if (typeof watchPlayer === "function") {
    const u = watchPlayer((player) => {
      if (player !== attachedPlayer) attachToVideoPlayer();
    });
    if (typeof u === "function") unsubscribers.push(u);
  }
  if (typeof watchVideo === "function") {
    const u = watchVideo((video, oldVideo) => {
      if (oldVideo && video !== oldVideo) cancelPendingResume();
    });
    if (typeof u === "function") unsubscribers.push(u);
  }
  if (typeof PlayerController !== "undefined" && PlayerController && typeof PlayerController.on === "function") {
    unsubscribers.push(
      PlayerController.on("videoChange", (evt) => {
        if (evt && evt.previousVideoId && evt.videoId !== evt.previousVideoId) {
          cancelPendingResume();
        }
      }),
    );
  } else if (typeof watchVideoId === "function") {
    const u = watchVideoId((id, oldId) => {
      if (oldId && id !== oldId) cancelPendingResume();
    });
    if (typeof u === "function") unsubscribers.push(u);
  }

  // A remote button or interaction during AFR's brief pause is a new user
  // intent. Err on the side of leaving playback paused.
  unsubscribers.push(subscribeKey({ id: "autoFrameRate", target: typeof document !== "undefined" ? document : undefined, priority: (typeof KEY_PRIORITIES !== "undefined" && KEY_PRIORITIES.PLAYER_WATCH) || 60, allowInTextInput: true, allowUntrusted: true, handler: function () { cancelPendingResume(); return false; } }));
  document.addEventListener("mousedown", cancelPendingResume, true);
  document.addEventListener("touchstart", cancelPendingResume, true);

  onConfigChange = (event) => {
    if (event.detail && event.detail.key === "autoFrameRate") {
      if (event.detail.value) {
        attachToVideoPlayer();
      } else {
        detachFromVideoPlayer();
        resetFrameRate();
      }
    } else if (event.detail && event.detail.key === "autoFrameRatePauseVideoFor") {
      cancelPendingResume();
    }
  };
  configChangeEmitter.addEventListener("configChange", onConfigChange);

  attachToVideoPlayer();
}

export function destroyAutoFrameRate() {
  if (!initialized) return;
  initialized = false;
  detachFromVideoPlayer();
  resetFrameRate();
  for (let i = 0; i < unsubscribers.length; i++) {
    try {
      unsubscribers[i]();
    } catch (e) {}
  }
  unsubscribers = [];
  if (onHashChange) {
    if (typeof onHashChange === "function") onHashChange();
    onHashChange = null;
  }
  // keydown listener unsubscribed via unsubscribers
  document.removeEventListener("mousedown", cancelPendingResume, true);
  document.removeEventListener("touchstart", cancelPendingResume, true);
  if (onConfigChange) {
    configChangeEmitter.removeEventListener("configChange", onConfigChange);
    onConfigChange = null;
  }
}

export const destroy = destroyAutoFrameRate;

