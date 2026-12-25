import { configRead, configChangeEmitter } from "../config.js";
import { showModal, buttonItem, overlayPanelItemListRenderer } from "./ytUI.js";
import { dispatchNativeCommand } from "../shared/nativeCommand.js";
import { getCurrentVideo, watchVideo } from "../shared/playerLifecycle.js";
import {
  hasOpenOverlayInDom,
  isWatchPageActive,
  isTextInputActive,
  isInlinePreviewVideo,
} from "../shared/ytSelectors.js";
import { markOverlayTransition } from "../chunks/idleServicesLazy.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { isWebOS } from "../shared/webos.js";

import { scheduleTimeout } from "../shared/scheduler.js";
var boundVideo = null;
var keyHandlersInitialized = false;
var openModalTimer = null;
var unregisterKeys = null;
var fallbackKeyHandler = null;
var applyingSpeedGuard = false;
var MAX_SPEED_OPTIONS = 100;
var MAX_SPEED = 5;
var MAX_CHANNEL_SPEED_ENTRIES = 64;
var channelSpeedMap = Object.create(null);
var channelSpeedOrder = [];
var lastNonDefaultSpeed = 1.5;

function isSpeedPerChannelEnabled() {
  if (typeof configRead === "function") {
    try {
      return configRead("enableSpeedPerChannel") === true;
    } catch (e) {}
  }
  return false;
}

export function setChannelSpeed(channelId, speed) {
  if (!channelId || !isSpeedPerChannelEnabled()) return false;
  var rate = Number(speed);
  if (!isFinite(rate) || rate <= 0) return false;
  var key = String(channelId);
  var existingIdx = channelSpeedOrder.indexOf(key);
  if (existingIdx !== -1) channelSpeedOrder.splice(existingIdx, 1);

  if (rate === 1) {
    delete channelSpeedMap[key];
    return true;
  }
  channelSpeedMap[key] = rate;
  channelSpeedOrder.push(key);
  while (channelSpeedOrder.length > MAX_CHANNEL_SPEED_ENTRIES) {
    var evicted = channelSpeedOrder.shift();
    delete channelSpeedMap[evicted];
  }
  return true;
}

export function getChannelSpeed(channelId) {
  if (!channelId || !isSpeedPerChannelEnabled()) return null;
  var key = String(channelId);
  if (!Object.prototype.hasOwnProperty.call(channelSpeedMap, key)) return null;
  var idx = channelSpeedOrder.indexOf(key);
  if (idx !== -1) {
    channelSpeedOrder.splice(idx, 1);
    channelSpeedOrder.push(key);
  }
  return channelSpeedMap[key];
}

export function getChannelSpeedMapSize() {
  return channelSpeedOrder.length;
}

export function clearChannelSpeedsForTests() {
  channelSpeedMap = Object.create(null);
  channelSpeedOrder = [];
  lastNonDefaultSpeed = 1.5;
}

function getActiveChannelId() {
  try {
    if (typeof document !== "undefined" && document) {
      var player =
        document.getElementById("movie_player") ||
        document.querySelector(".html5-video-player");
      if (player && typeof player.getVideoData === "function") {
        var data = player.getVideoData();
        if (data && data.channel_id) return String(data.channel_id);
        if (data && data.author) return String(data.author);
      }
    }
  } catch (e) {}
  return "";
}

export function toggleLastSpeed(targetVideo) {
  if (!isSpeedControlAllowed()) return null;
  var video = targetVideo || boundVideo || getCurrentVideo();
  var current =
    video && typeof video.playbackRate === "number" && isFinite(video.playbackRate)
      ? video.playbackRate
      : Number(configRead("videoSpeed")) || 1;
  var nextRate;
  if (current !== 1) {
    lastNonDefaultSpeed = current;
    nextRate = 1;
  } else {
    nextRate = lastNonDefaultSpeed !== 1 ? lastNonDefaultSpeed : 1.5;
  }
  applySpeedToPlayer(nextRate, video || null);
  return nextRate;
}

export function isSpeedControlAllowed() {
  if (typeof isWebOS === "function" && isWebOS()) {
    return !!configRead("enableWebosNoReloadSpeed");
  }
  return true;
}

function isAdPlaybackActive() {
  try {
    if (typeof document !== "undefined" && document) {
      var player =
        document.getElementById("movie_player") ||
        document.querySelector(".html5-video-player");
      if (player) {
        if (
          player.classList &&
          typeof player.classList.contains === "function" &&
          (player.classList.contains("ad-showing") ||
            player.classList.contains("ad-interrupting"))
        ) {
          return true;
        }
        var cls = typeof player.className === "string" ? player.className : "";
        if (cls.indexOf("ad-showing") !== -1 || cls.indexOf("ad-interrupting") !== -1) {
          return true;
        }
      }
    }
  } catch (e) {}
  return false;
}

export function applySpeedToPlayer(speed, targetVideo) {
  var rate = Number(speed);
  if (!isFinite(rate) || rate <= 0) return false;
  if (rate !== 1) lastNonDefaultSpeed = rate;
  var applied = false;
  applyingSpeedGuard = true;
  try {
    try {
      var player =
        (typeof document !== "undefined" &&
          (document.getElementById("movie_player") ||
            document.querySelector(".html5-video-player"))) ||
        null;
      if (player && typeof player.setPlaybackRate === "function") {
        try {
          player.setPlaybackRate(rate);
          applied = true;
        } catch (e) {}
      }
    } catch (e) {}

    var videos = [];
    if (targetVideo && !isInlinePreviewVideo(targetVideo)) videos.push(targetVideo);
    if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
      try {
        var list = document.querySelectorAll("video");
        for (var i = 0; i < list.length; i++) {
          var v = list[i];
          if (v && videos.indexOf(v) === -1 && !isInlinePreviewVideo(v)) videos.push(v);
        }
      } catch (e) {}
    }
    for (var j = 0; j < videos.length; j++) {
      try {
        videos[j].defaultPlaybackRate = rate;
        videos[j].playbackRate = rate;
        applied = true;
      } catch (e) {}
    }
  } finally {
    applyingSpeedGuard = false;
  }
  return applied;
}

function applyConfiguredSpeed(video) {
  if (video && isInlinePreviewVideo(video)) return;
  if (!isSpeedControlAllowed()) {
    applySpeedToPlayer(1, video || null);
    return;
  }
  if (!video) return;
  var channelId = getActiveChannelId();
  var channelRate = channelId ? getChannelSpeed(channelId) : null;
  var configuredSpeed = channelRate !== null ? channelRate : Number(configRead("videoSpeed")) || 1;
  if (
    configuredSpeed !== 1 &&
    typeof isWatchPageActive === "function" &&
    !isWatchPageActive(window, document)
  ) {
    return;
  }
  applySpeedToPlayer(configuredSpeed, video);
}

function onRateChange(evt) {
  if (applyingSpeedGuard) return;
  var video = (evt && evt.target) || boundVideo || getCurrentVideo();
  if (!video || isInlinePreviewVideo(video)) return;
  if (!isSpeedControlAllowed()) return;
  if (isAdPlaybackActive()) return;
  var configuredSpeed = Number(configRead("videoSpeed")) || 1;
  if (configuredSpeed === 1) return;
  if (
    typeof isWatchPageActive === "function" &&
    typeof window !== "undefined" &&
    typeof document !== "undefined" &&
    !isWatchPageActive(window, document)
  ) {
    return;
  }
  var actualRate = Number(video.playbackRate);
  if (actualRate === 1 && Math.abs(actualRate - configuredSpeed) > 0.00001) {
    applySpeedToPlayer(configuredSpeed, video);
  }
}

function detachBoundVideo() {
  if (!boundVideo) return;
  try {
    boundVideo.removeEventListener("canplay", onCanPlay);
    boundVideo.removeEventListener("playing", onCanPlay);
    boundVideo.removeEventListener("ratechange", onRateChange);
  } catch (e) {}
  boundVideo = null;
}

function attachVideo(video) {
  var target = video !== undefined ? video : getCurrentVideo();
  if (!target || target === boundVideo) return;

  detachBoundVideo();
  boundVideo = target;
  try {
    boundVideo.addEventListener("canplay", onCanPlay);
    boundVideo.addEventListener("playing", onCanPlay);
    boundVideo.addEventListener("ratechange", onRateChange);
  } catch (e) {
    console.warn("[AxoTube:speedUI] Speed initialization failed:", e);
  }
  applyConfiguredSpeed(boundVideo);
}

function onCanPlay() {
  var current = getCurrentVideo();
  if (current !== boundVideo) attachVideo();
  applyConfiguredSpeed(boundVideo);
}

function initKeyHandlers() {
  if (keyHandlersInitialized) return;
  keyHandlersInitialized = true;
  var eventHandler = function (evt) {
    if (evt.keyCode == 406 || evt.keyCode == 191) {
      if (!isSpeedControlAllowed()) return false;
      if (evt.keyCode == 406) {
        if (evt.isTrusted === false) return false;
        var blueOverride = configRead("remoteKeyBlue");
        if (blueOverride && blueOverride !== "none") return false;
      }
      if (typeof isTextInputActive === "function" && isTextInputActive(evt, document)) return false;
      if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(document)) return false;
      if (typeof isWatchPageActive === "function" && !isWatchPageActive(window, document)) return false;
      if (typeof evt.preventDefault === "function") evt.preventDefault();
      if (typeof evt.stopImmediatePropagation === "function") evt.stopImmediatePropagation();
      if (typeof evt.stopPropagation === "function") evt.stopPropagation();
      if (evt.type === "keydown") {
        speedSettings();
      }
      return { handled: true };
    }
    return false;
  };
  if (typeof registerKeyHandler === "function") {
    unregisterKeys = registerKeyHandler({
      id: "speedUI",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.SHORTCUTS : 50,
      events: ["keydown", "keypress", "keyup"],
      allowUntrusted: true,
      handler: eventHandler,
    });
  } else {
    fallbackKeyHandler = eventHandler;
    document.addEventListener("keydown", fallbackKeyHandler, true);
    document.addEventListener("keypress", fallbackKeyHandler, true);
    document.addEventListener("keyup", fallbackKeyHandler, true);
  }
}

var speedInitialized = false;
var speedDomListener = null;
var speedConfigListener = null;
var unwatchSpeedVideo = null;

function initSpeed() {
  initKeyHandlers();
  if (!unwatchSpeedVideo && typeof watchVideo === "function") {
    unwatchSpeedVideo = watchVideo(attachVideo);
  }
}

export function initSpeedUI() {
  if (speedInitialized) return;
  speedInitialized = true;
  if (typeof document !== "undefined" && document.readyState === "loading") {
    speedDomListener = initSpeed;
    document.addEventListener("DOMContentLoaded", speedDomListener);
  } else {
    initSpeed();
  }
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    speedConfigListener = function (event) {
      var key = event && event.detail && event.detail.key;
      if (key === "videoSpeed" || key === "enableWebosNoReloadSpeed" || key === "enableWebosExperimentalSpeed") {
        attachVideo();
        applyConfiguredSpeed(boundVideo);
      }
    };
    configChangeEmitter.addEventListener("configChange", speedConfigListener);
  }
}

function speedSettings() {
  var options = arguments[0];
  var currentSpeed = configRead("videoSpeed");
  var selectedIndex = 0;
  var configuredIncrement = Number(configRead("speedSettingsIncrement"));
  var requestedIncrement =
    isFinite(configuredIncrement) && configuredIncrement > 0 ? configuredIncrement : 0.25;
  // Rendering hundreds of buttons is expensive on older Tizen TVs. Keep the
  // setting precise in Web Config, but coarsen only the modal list when needed.
  var increment = Math.max(requestedIncrement, MAX_SPEED / MAX_SPEED_OPTIONS);
  var buttons = [];

  for (
    var speed = increment;
    speed <= MAX_SPEED && buttons.length < MAX_SPEED_OPTIONS;
    speed += increment
  ) {
    var fixedSpeed = Math.round(speed * 100) / 100;
    buttons.push(
      buttonItem({ title: fixedSpeed + "x" }, null, [
        { signalAction: { signal: "POPUP_BACK" } },
        {
          setClientSettingEndpoint: {
            settingDatas: [
              {
                clientSettingEnum: { item: "videoSpeed" },
                intValue: fixedSpeed.toString(),
              },
            ],
          },
        },
        {
          customAction: {
            action: "SET_PLAYER_SPEED",
            parameters: fixedSpeed.toString(),
          },
        },
      ]),
    );
    if (currentSpeed === fixedSpeed) selectedIndex = buttons.length - 1;
  }

  if (currentSpeed === 1.0001) selectedIndex = buttons.length;
  buttons.push(
    buttonItem({ title: "Fix stuttering (1.0001x)" }, null, [
      { signalAction: { signal: "POPUP_BACK" } },
      {
        setClientSettingEndpoint: {
          settingDatas: [
            {
              clientSettingEnum: { item: "videoSpeed" },
              intValue: "1.0001",
            },
          ],
        },
      },
      {
        customAction: {
          action: "SET_PLAYER_SPEED",
          parameters: "1.0001",
        },
      },
    ]),
  );

  var openModal = function () {
    try {
      showModal("Playback Speed", overlayPanelItemListRenderer(buttons, selectedIndex), "axo-speed");
    } catch (e) {
      console.error("[AxoTube:speedUI] Speed settings modal failed:", e);
    }
  };

  if (openModalTimer !== null) {
    if (typeof openModalTimer === "function") openModalTimer();
    openModalTimer = null;
  }

  var fromPlaybackSettings = !!(options && options.fromPlaybackSettings);
  var overlayOpen =
    fromPlaybackSettings ||
    (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(document));

  if (overlayOpen) {
    if (typeof markOverlayTransition === "function") {
      try {
        markOverlayTransition(300);
      } catch (e) {}
    }
    try {
      dispatchNativeCommand({ signalAction: { signal: "POPUP_BACK" } });
    } catch (e) {}
    openModalTimer = scheduleTimeout(function () {
      openModalTimer = null;
      openModal();
    }, 60);
    return;
  }

  openModal();
}

export function destroySpeedUI() {
  speedInitialized = false;
  keyHandlersInitialized = false;
  detachBoundVideo();
  if (speedDomListener && typeof document !== "undefined" && typeof document.removeEventListener === "function") {
    document.removeEventListener("DOMContentLoaded", speedDomListener);
    speedDomListener = null;
  }
  if (speedConfigListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", speedConfigListener);
    speedConfigListener = null;
  }
  if (typeof unwatchSpeedVideo === "function") {
    try { unwatchSpeedVideo(); } catch (e) {}
    unwatchSpeedVideo = null;
  }
  if (openModalTimer !== null) {
    if (typeof openModalTimer === "function") openModalTimer();
    openModalTimer = null;
  }
  if (typeof unregisterKeys === "function") {
    try {
      unregisterKeys();
    } catch (e) {}
    unregisterKeys = null;
  }
  if (fallbackKeyHandler && typeof document !== "undefined" && typeof document.removeEventListener === "function") {
    document.removeEventListener("keydown", fallbackKeyHandler, true);
    document.removeEventListener("keypress", fallbackKeyHandler, true);
    document.removeEventListener("keyup", fallbackKeyHandler, true);
    fallbackKeyHandler = null;
  }
}

export const destroy = destroySpeedUI;

export { speedSettings };
