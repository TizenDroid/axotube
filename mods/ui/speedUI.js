import { configRead, configChangeEmitter } from "../config.js";
import { showModal, buttonItem, overlayPanelItemListRenderer } from "./ytUI.js";
import { dispatchNativeCommand } from "../shared/nativeCommand.js";
import { getCurrentVideo, watchVideo } from "../shared/playerLifecycle.js";
import { hasOpenOverlayInDom, isWatchPageActive, isTextInputActive } from "../shared/ytSelectors.js";
import { markOverlayTransition } from "../features/pauseOnBlur.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { isWebOS } from "../shared/webos.js";

import { scheduleTimeout } from "../shared/scheduler.js";
let boundVideo = null;
let keyHandlersInitialized = false;
let openModalTimer = null;
let unregisterKeys = null;
let fallbackKeyHandler = null;
const MAX_SPEED_OPTIONS = 100;
const MAX_SPEED = 5;

export function isSpeedControlAllowed() {
  if (typeof isWebOS === "function" && isWebOS()) {
    return !!configRead("enableWebosExperimentalSpeed");
  }
  return true;
}

function isPreviewVideoEl(el) {
  if (!el || typeof el.closest !== "function") return false;
  try {
    return !!el.closest("ytlr-inline-preview-player, #inline-preview-player");
  } catch (e) {
    return false;
  }
}

export function applySpeedToPlayer(speed, targetVideo) {
  const rate = Number(speed);
  if (!Number.isFinite(rate) || rate <= 0) return false;
  let applied = false;
  try {
    const player =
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

  const videos = [];
  if (targetVideo && !isPreviewVideoEl(targetVideo)) videos.push(targetVideo);
  if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
    try {
      const list = document.querySelectorAll("video");
      for (let i = 0; i < list.length; i++) {
        const v = list[i];
        if (v && videos.indexOf(v) === -1 && !isPreviewVideoEl(v)) videos.push(v);
      }
    } catch (e) {}
  }
  for (let i = 0; i < videos.length; i++) {
    try {
      videos[i].defaultPlaybackRate = rate;
      videos[i].playbackRate = rate;
      applied = true;
    } catch (e) {}
  }
  return applied;
}

function applyConfiguredSpeed(video) {
  if (video && isPreviewVideoEl(video)) return;
  if (!isSpeedControlAllowed()) {
    applySpeedToPlayer(1, video || null);
    return;
  }
  if (!video) return;
  const configuredSpeed = Number(configRead("videoSpeed")) || 1;
  if (
    configuredSpeed !== 1 &&
    typeof isWatchPageActive === "function" &&
    !isWatchPageActive(window, document)
  ) {
    return;
  }
  applySpeedToPlayer(configuredSpeed, video);
}

function attachVideo(video = getCurrentVideo()) {
  if (!video || video === boundVideo) return;

  if (boundVideo) {
    try {
      boundVideo.removeEventListener("canplay", onCanPlay);
      boundVideo.removeEventListener("playing", onCanPlay);
    } catch (e) {}
  }
  boundVideo = video;
  try {
    boundVideo.addEventListener("canplay", onCanPlay);
    boundVideo.addEventListener("playing", onCanPlay);
  } catch (e) {
    console.warn("[AxoTube:speedUI] Speed initialization failed:", e);
  }
  applyConfiguredSpeed(boundVideo);
}

function onCanPlay() {
  const current = getCurrentVideo();
  if (current !== boundVideo) attachVideo();
  applyConfiguredSpeed(boundVideo);
}

function initKeyHandlers() {
  if (keyHandlersInitialized) return;
  keyHandlersInitialized = true;
  const eventHandler = (evt) => {
    if (evt.keyCode == 406 || evt.keyCode == 191) {
      if (!isSpeedControlAllowed()) return false;
      if (evt.keyCode == 406) {
        if (evt.isTrusted === false) return false;
        const blueOverride = configRead("remoteKeyBlue");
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

let speedInitialized = false;
let speedDomListener = null;
let speedConfigListener = null;
let unwatchSpeedVideo = null;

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
    speedConfigListener = (event) => {
      if (
        event.detail?.key === "videoSpeed" ||
        event.detail?.key === "enableWebosExperimentalSpeed"
      ) {
        attachVideo();
        applyConfiguredSpeed(boundVideo);
      }
    };
    configChangeEmitter.addEventListener("configChange", speedConfigListener);
  }
}

function speedSettings() {
  const options = arguments[0];
  const currentSpeed = configRead("videoSpeed");
  let selectedIndex = 0;
  const configuredIncrement = Number(configRead("speedSettingsIncrement"));
  const requestedIncrement =
    Number.isFinite(configuredIncrement) && configuredIncrement > 0 ? configuredIncrement : 0.25;
  // Rendering hundreds of buttons is expensive on older Tizen TVs. Keep the
  // setting precise in Web Config, but coarsen only the modal list when needed.
  const increment = Math.max(requestedIncrement, MAX_SPEED / MAX_SPEED_OPTIONS);
  const buttons = [];

  for (
    let speed = increment;
    speed <= MAX_SPEED && buttons.length < MAX_SPEED_OPTIONS;
    speed += increment
  ) {
    const fixedSpeed = Math.round(speed * 100) / 100;
    buttons.push(
      buttonItem({ title: `${fixedSpeed}x` }, null, [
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
    buttonItem({ title: `Fix stuttering (1.0001x)` }, null, [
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

  const openModal = () => {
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

  const fromPlaybackSettings = !!(options && options.fromPlaybackSettings);
  const overlayOpen =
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
    openModalTimer = scheduleTimeout(() => {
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
