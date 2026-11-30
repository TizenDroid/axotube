// Picture in Picture Mode for axotube
import { hasNativeResolver, tryDispatchNativeCommand } from "../shared/nativeCommand.js";
import { getHostBridge } from "../shared/nativeHost.js";
import { queryOne } from "../shared/ytSelectors.js";
import { configRead } from "../config.js";

window.isPipPlaying = false;
window.isAndroidSystemPipActive = false;
let PlayerService = null;
let pipLoadTimer = null;
let pipLoadAttempts = 0;
let pipUiObserver = null;
let pipEntryObserver = null;
const pipTransitionTimers = [];
const MAX_PIP_LOAD_ATTEMPTS = 120;
const originalClasses = {
  ytlrSearchVoice: { length: 0, classes: [] },
  ytlrSearchVoiceMicButton: { length: 0, classes: [] },
};

function findVideoEl() {
  return typeof queryOne === "function" ? queryOne("video", document) : document.querySelector("video");
}

function findYtlrPlayerEl() {
  return document.querySelector("ytlr-player") || (typeof queryOne === "function" ? queryOne("player", document) : null);
}

function findPlayerContainerEl() {
  return typeof queryOne === "function"
    ? queryOne("playerContainer", document)
    : document.querySelector("ytlr-player-container");
}

// Track Android TV native System PiP state transitions from MainActivity.
if (typeof window !== "undefined") {
  window.__AXOTUBE_ANDROID_PIP_CHANGE__ = function (isInPip) {
    window.isAndroidSystemPipActive = !!isInPip;
  };
}

function tryAndroidSystemPip() {
  try {
    if (typeof configRead === "function" && configRead("enableAndroidSystemPip") === false) {
      return false;
    }
    if (typeof getHostBridge !== "function") return false;
    const bridge = getHostBridge();
    if (!bridge || typeof bridge.enterPip !== "function") return false;
    const caps = typeof bridge.getCapabilities === "function" ? bridge.getCapabilities() : null;
    const hasAndroidBridge = typeof window !== "undefined" && window && !!window.AndroidBridge;
    if (!((caps && caps.supportsSystemPip) || hasAndroidBridge)) return false;
    return !!bridge.enterPip();
  } catch (e) {
    console.warn("[AxoTube:pictureInPicture] Android System PiP failed:", e);
    return false;
  }
}

function schedulePipLoad() {
  if (pipLoadTimer || pipLoadAttempts >= MAX_PIP_LOAD_ATTEMPTS) return;
  pipLoadTimer = setTimeout(() => {
    pipLoadTimer = null;
    pipLoad();
  }, 250);
}

function pipLoad() {
  pipLoadAttempts += 1;
  try {
    const mappings = window._yttv
      ? Object.values(window._yttv).find((a) => a && a.mappings instanceof Map)
      : null;
    if (!mappings) {
      schedulePipLoad();
      return false;
    }

    const playerService = mappings.get("PlayerService");
    const PlaybackPreviewService = mappings.get("PlaybackPreviewService");
    if (!playerService || !PlaybackPreviewService) {
      schedulePipLoad();
      return false;
    }
    PlayerService = playerService;

    if (!PlaybackPreviewService.__axotubePipPatched) {
      const PlaybackPreviewServiceStart = PlaybackPreviewService.start;
      const PlaybackPreviewServiceStop = PlaybackPreviewService.stop;
      if (typeof PlaybackPreviewServiceStart === "function") {
        PlaybackPreviewService.start = function (...args) {
          if (window.isPipPlaying) return;
          return PlaybackPreviewServiceStart.apply(this, args);
        };
      }
      if (typeof PlaybackPreviewServiceStop === "function") {
        PlaybackPreviewService.stop = function (...args) {
          if (window.isPipPlaying) return;
          return PlaybackPreviewServiceStop.apply(this, args);
        };
      }
      PlaybackPreviewService.__axotubePipPatched = true;
    }
    return true;
  } catch (e) {
    console.warn("[AxoTube:pictureInPicture] PiP service loading failed:", e);
    schedulePipLoad();
    return false;
  }
}

if (document.readyState === "complete") pipLoad();
else window.addEventListener("load", pipLoad);

function rememberPipTimer(callback, delay) {
  const timer = setTimeout(() => {
    const index = pipTransitionTimers.indexOf(timer);
    if (index !== -1) pipTransitionTimers.splice(index, 1);
    callback();
  }, delay);
  pipTransitionTimers.push(timer);
  return timer;
}

function clearPipTransitionTimers() {
  while (pipTransitionTimers.length) clearTimeout(pipTransitionTimers.pop());
}

function copyCompatibleClasses(source, target, memory) {
  if (!source || !source.classList || !target) return;
  if (memory.length === 0) memory.length = source.classList.length;

  if (memory.length !== source.classList.length && memory.classes.length) {
    for (const className of memory.classes) target.classList.add(className);
    return;
  }

  for (let i = 0; i < source.classList.length; i++) {
    const className = source.classList[i];
    if (!memory.classes.includes(className)) memory.classes.push(className);
    target.classList.add(className);
  }
}

function ensurePipButton() {
  if (!window.isPipPlaying) return;
  try {
    const searchBar = document.querySelector("ytlr-search-bar");
    if (!searchBar || document.querySelector("#axo-pip-button")) return;
    const voiceButton = searchBar.querySelector("ytlr-search-voice");
    if (!voiceButton || !voiceButton.children[0] || !voiceButton.children[0].children[0]) return;

    const iconClassNames = window._yttv
      ? Object.values(window._yttv).find((a) => a instanceof Map && a.has("CLEAR_COOKIES"))
      : null;
    if (!iconClassNames) return;

    const iconClassToBeRemoved = iconClassNames.get("MICROPHONE_ON");
    const iconClearCookiesClass = iconClassNames.get("CLEAR_COOKIES");
    const pipButton = document.createElement("ytlr-search-voice");
    copyCompatibleClasses(voiceButton, pipButton, originalClasses.ytlrSearchVoice);
    pipButton.style.left = "10.25em";
    pipButton.id = "axo-pip-button";

    const pipButtonMicButton = document.createElement("ytlr-search-voice-mic-button");
    copyCompatibleClasses(
      voiceButton.children[0],
      pipButtonMicButton,
      originalClasses.ytlrSearchVoiceMicButton,
    );

    const pipIcon = document.createElement("yt-icon");
    for (let i = 0; i < voiceButton.children[0].children[0].classList.length; i++) {
      pipIcon.classList.add(voiceButton.children[0].children[0].classList[i]);
    }
    if (iconClassToBeRemoved) pipIcon.classList.remove(iconClassToBeRemoved);
    if (iconClearCookiesClass) pipIcon.classList.add(iconClearCookiesClass);

    pipButtonMicButton.appendChild(pipIcon);
    pipButton.appendChild(pipButtonMicButton);
    searchBar.appendChild(pipButton);
  } catch (e) {
    console.warn("[AxoTube:pictureInPicture] PiP button creation failed:", e);
  }
}

let pipUiFrame = null;

function startPipUiObserver() {
  if (pipUiObserver || !window.isPipPlaying || !document.body) return;
  // Mutations arrive in bursts while the client renders; one check per frame
  // is enough to put the button back if the search bar re-renders.
  pipUiObserver = new MutationObserver(() => {
    if (pipUiFrame !== null) return;
    pipUiFrame = requestAnimationFrame(() => {
      pipUiFrame = null;
      if (!window.isPipPlaying) {
        stopPipUiObserver();
        return;
      }
      ensurePipButton();
    });
  });
  pipUiObserver.observe(document.body, { childList: true, subtree: true });
  ensurePipButton();
}

function stopPipUiObserver() {
  if (pipUiObserver) {
    pipUiObserver.disconnect();
    pipUiObserver = null;
  }
  if (pipUiFrame !== null) {
    cancelAnimationFrame(pipUiFrame);
    pipUiFrame = null;
  }
  const button = document.querySelector("#axo-pip-button");
  if (button && button.parentNode) button.parentNode.removeChild(button);
}

function cleanupPipStyles() {
  clearPipTransitionTimers();
  if (pipEntryObserver) {
    pipEntryObserver.disconnect();
    pipEntryObserver = null;
  }
  stopPipUiObserver();

  const video = findVideoEl();
  if (video) {
    ["width", "height", "top", "left", "inset"].forEach((p) => video.style.removeProperty(p));
  }
  const player = findYtlrPlayerEl();
  if (player) {
    player.style.removeProperty("display");
    player.style.removeProperty("background-color");
  }
  const container = findPlayerContainerEl();
  if (container) container.style.removeProperty("z-index");
}

function enablePip() {
  if (tryAndroidSystemPip()) {
    return;
  }

  if (!PlayerService && !pipLoad()) {
    let attempts = 0;
    const retry = () => {
      attempts += 1;
      if (PlayerService || pipLoad()) enablePip();
      else if (attempts < 20) rememberPipTimer(retry, 200);
    };
    rememberPipTimer(retry, 200);
    return;
  }

  try {
    if (!hasNativeResolver()) return;

    const videoElement = findVideoEl();
    const ytlrPlayer = findYtlrPlayerEl();
    const ytlrPlayerContainer = findPlayerContainerEl();
    if (!videoElement || !ytlrPlayer || !ytlrPlayerContainer) return;

    cleanupPipStyles();
    const timestamp = Math.floor(videoElement.currentTime);
    pipEntryObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.attributeName !== "class") continue;
        if (ytlrPlayer.classList.contains("ytLrPlayerEnabled")) continue;

        function setStyles() {
          if (ytlrPlayer.isConnected === false || ytlrPlayerContainer.isConnected === false) return;
          ytlrPlayerContainer.style.zIndex = "10";
          ytlrPlayer.style.display = "block";
          ytlrPlayer.style.backgroundColor = "rgba(0,0,0,0)";
        }
        setStyles();
        rememberPipTimer(setStyles, 500);

        function onPipEnter() {
          const video = findVideoEl();
          if (!video) return;
          video.style.removeProperty("inset");
          video.style.width = `${window.innerWidth / 3.5}px`;
          video.style.height = `${window.innerHeight / 3.5}px`;
          video.style.top = "68vh";
          video.style.left = "68vw";
          window.isPipPlaying = true;
          startPipUiObserver();
          video.removeEventListener("play", onPipEnter);
        }

        videoElement.addEventListener("play", onPipEnter);
        if (pipEntryObserver) {
          pipEntryObserver.disconnect();
          pipEntryObserver = null;
        }
        rememberPipTimer(() => {
          try {
            if (PlayerService && PlayerService.loadedPlaybackConfig) {
              const config = PlayerService.loadedPlaybackConfig;
              const playbackConfig = Object.assign({}, config);
              if (config.watchEndpoint) {
                playbackConfig.watchEndpoint = Object.assign({}, config.watchEndpoint, {
                  startTimeSeconds: timestamp,
                });
              }
              PlayerService.loadVideo(playbackConfig);
            }
          } catch (e) {
            console.warn("[AxoTube:pictureInPicture] PiP video load failed:", e);
          }
        }, 1000);
        break;
      }
    });

    pipEntryObserver.observe(ytlrPlayer, { attributes: true, attributeFilter: ["class"] });
    try {
      if (!tryDispatchNativeCommand({ signalAction: { signal: "HISTORY_BACK" } }).dispatched) {
        cleanupPipStyles();
      }
    } catch (e) {
      cleanupPipStyles();
      throw e;
    }
  } catch (e) {
    console.error("[AxoTube:pictureInPicture] Enable PiP failed:", e);
  }
}

function pipToFullscreen() {
  try {
    if (!PlayerService || !PlayerService.loadedPlaybackConfig) return;
    const videoElement = findVideoEl();
    const { clickTrackingParams, commandMetadata, watchEndpoint } =
      PlayerService.loadedPlaybackConfig;
    const updatedWatchEndpoint =
      videoElement && watchEndpoint
        ? Object.assign({}, watchEndpoint, {
            startTimeSeconds: Math.floor(videoElement.currentTime),
          })
        : watchEndpoint;
    if (
      !tryDispatchNativeCommand({
        clickTrackingParams,
        commandMetadata,
        watchEndpoint: updatedWatchEndpoint,
      }).dispatched
    )
      return;
    window.isPipPlaying = false;
    cleanupPipStyles();
  } catch (e) {
    console.error("[AxoTube:pictureInPicture] PiP to fullscreen failed:", e);
  }
}

export {
  enablePip,
  pipToFullscreen,
  cleanupPipStyles,
  startPipUiObserver,
  stopPipUiObserver,
  tryAndroidSystemPip,
};
