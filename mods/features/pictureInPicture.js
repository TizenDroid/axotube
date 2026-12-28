// Picture in Picture Mode for axotube
import { subscribeDom, subscribeElement } from "../shared/domBus.js";
import { hasNativeResolver, tryDispatchNativeCommand } from "../shared/nativeCommand.js";
import { getHostBridge } from "../shared/nativeHost.js";
import { queryOne } from "../shared/ytSelectors.js";
import { getCurrentTime } from "../shared/player/controller.js";
import { configRead } from "../config.js";
import { isPipPlaying, setPipPlaying, setAndroidSystemPipActive } from "../core/runtimeState.js";

import { scheduleTimeout } from "../shared/scheduler.js";
import { scanYttv } from "../shared/yttvScanner.js";
var PlayerService = null;
var pipLoadTimer = null;
var pipLoadAttempts = 0;
var pipUiObserver = null;
var pipEntryObserver = null;
var pipTransitionTimers = [];
var MAX_PIP_LOAD_ATTEMPTS = 16;
var originalClasses = {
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

var pipInitialized = false;
var pipWindowLoadListener = null;

function tryAndroidSystemPip() {
  try {
    if (typeof configRead === "function" && configRead("enableAndroidSystemPip") === false) {
      return false;
    }
    if (typeof getHostBridge !== "function") return false;
    var bridge = getHostBridge();
    if (!bridge || typeof bridge.enterPip !== "function") return false;
    var caps = typeof bridge.getCapabilities === "function" ? bridge.getCapabilities() : null;
    var hasAndroidBridge = typeof window !== "undefined" && window && !!window.AndroidBridge;
    if (!((caps && caps.supportsSystemPip) || hasAndroidBridge)) return false;
    return !!bridge.enterPip();
  } catch (e) {
    console.warn("[AxoTube:pictureInPicture] Android System PiP failed:", e);
    return false;
  }
}

function schedulePipLoad() {
  if (pipLoadTimer || pipLoadAttempts >= MAX_PIP_LOAD_ATTEMPTS) return;
  var delay = Math.min(250 * Math.pow(2, Math.min(pipLoadAttempts, 4)), 5000);
  pipLoadTimer = scheduleTimeout(function () {
    pipLoadTimer = null;
    pipLoad();
  }, delay);
}

function findMappingsInYttv() {
  if (typeof scanYttv === "function") {
    var scan = scanYttv(false);
    if (scan && scan.mappings) return scan.mappings;
    return null;
  }
  if (!window._yttv) return null;
  var keys = Object.keys(window._yttv);
  for (var i = 0; i < keys.length; i++) {
    var val = window._yttv[keys[i]];
    if (val && val.mappings instanceof Map) return val.mappings;
  }
  return null;
}

function pipLoad() {
  pipLoadAttempts += 1;
  try {
    var mappings = findMappingsInYttv();
    if (!mappings) {
      schedulePipLoad();
      return false;
    }

    var playerService = mappings.get("PlayerService");
    var PlaybackPreviewService = mappings.get("PlaybackPreviewService");
    if (!playerService || !PlaybackPreviewService) {
      schedulePipLoad();
      return false;
    }
    PlayerService = playerService;

    if (!PlaybackPreviewService.__axotubePipPatched) {
      var PlaybackPreviewServiceStart = PlaybackPreviewService.start;
      var PlaybackPreviewServiceStop = PlaybackPreviewService.stop;
      if (typeof PlaybackPreviewServiceStart === "function") {
        PlaybackPreviewService.start = function () {
          if (isPipPlaying()) return;
          return PlaybackPreviewServiceStart.apply(this, arguments);
        };
      }
      if (typeof PlaybackPreviewServiceStop === "function") {
        PlaybackPreviewService.stop = function () {
          if (isPipPlaying()) return;
          return PlaybackPreviewServiceStop.apply(this, arguments);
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

export function initPictureInPicture() {
  if (pipInitialized) return;
  pipInitialized = true;
  if (typeof window !== "undefined") {
    window.__AXOTUBE_ANDROID_PIP_CHANGE__ = function (isInPip) {
      setAndroidSystemPipActive(!!isInPip);
    };
  }
  if (typeof document !== "undefined" && document.readyState === "complete") {
    pipLoad();
  } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    pipWindowLoadListener = pipLoad;
    window.addEventListener("load", pipWindowLoadListener);
  }
}

export function destroyPictureInPicture() {
  pipInitialized = false;
  if (pipLoadTimer) {
    if (typeof pipLoadTimer === "function") pipLoadTimer();
    pipLoadTimer = null;
  }
  if (pipWindowLoadListener && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("load", pipWindowLoadListener);
    pipWindowLoadListener = null;
  }
}

function rememberPipTimer(callback, delay) {
  var timer = scheduleTimeout(function () {
    var index = pipTransitionTimers.indexOf(timer);
    if (index !== -1) pipTransitionTimers.splice(index, 1);
    callback();
  }, delay);
  pipTransitionTimers.push(timer);
  return timer;
}

function clearPipTransitionTimers() {
  while (pipTransitionTimers.length) {
    var c = pipTransitionTimers.pop();
    if (typeof c === "function") c();
  }
}

function copyCompatibleClasses(source, target, memory) {
  if (!source || !source.classList || !target) return;
  if (memory.length === 0) memory.length = source.classList.length;

  if (memory.length !== source.classList.length && memory.classes.length) {
    for (var m = 0; m < memory.classes.length; m++) {
      target.classList.add(memory.classes[m]);
    }
    return;
  }

  for (var i = 0; i < source.classList.length; i++) {
    var className = source.classList[i];
    if (memory.classes.indexOf(className) === -1) memory.classes.push(className);
    target.classList.add(className);
  }
}

function ensurePipButton() {
  if (!isPipPlaying()) return;
  try {
    var searchBar = document.querySelector("ytlr-search-bar");
    if (!searchBar || document.querySelector("#axo-pip-button")) return;
    var voiceButton = searchBar.querySelector("ytlr-search-voice");
    if (!voiceButton || !voiceButton.children[0] || !voiceButton.children[0].children[0]) return;

    var iconClassNames = findInYttv(function (a) {
      return a instanceof Map && a.has("CLEAR_COOKIES");
    });
    if (!iconClassNames) return;

    var iconClassToBeRemoved = iconClassNames.get("MICROPHONE_ON");
    var iconClearCookiesClass = iconClassNames.get("CLEAR_COOKIES");
    var pipButton = document.createElement("ytlr-search-voice");
    copyCompatibleClasses(voiceButton, pipButton, originalClasses.ytlrSearchVoice);
    pipButton.style.left = "10.25em";
    pipButton.id = "axo-pip-button";

    var pipButtonMicButton = document.createElement("ytlr-search-voice-mic-button");
    copyCompatibleClasses(
      voiceButton.children[0],
      pipButtonMicButton,
      originalClasses.ytlrSearchVoiceMicButton,
    );

    var pipIcon = document.createElement("yt-icon");
    for (var i = 0; i < voiceButton.children[0].children[0].classList.length; i++) {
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

function startPipUiObserver() {
  if (pipUiObserver || !isPipPlaying() || !document.body) return;
  if (typeof subscribeDom !== "function") return;
  // domBus already batches bursts to one callback per frame.
  pipUiObserver = subscribeDom(function () {
    if (!isPipPlaying()) {
      stopPipUiObserver();
      return;
    }
    ensurePipButton();
  });
  ensurePipButton();
}

function stopPipUiObserver() {
  if (typeof pipUiObserver === "function") {
    try {
      pipUiObserver();
    } catch (e) {}
    pipUiObserver = null;
  }

  var button = document.querySelector("#axo-pip-button");
  if (button && button.parentNode) button.parentNode.removeChild(button);
}

function cleanupPipStyles() {
  clearPipTransitionTimers();
  if (typeof pipEntryObserver === "function") {
    try {
      pipEntryObserver();
    } catch (e) {}
    pipEntryObserver = null;
  }
  stopPipUiObserver();

  var video = findVideoEl();
  if (video) {
    var props = ["width", "height", "top", "left", "inset"];
    for (var i = 0; i < props.length; i++) {
      video.style.removeProperty(props[i]);
    }
  }
  var player = findYtlrPlayerEl();
  if (player) {
    player.style.removeProperty("display");
    player.style.removeProperty("background-color");
  }
  var container = findPlayerContainerEl();
  if (container) container.style.removeProperty("z-index");
}

function enablePip() {
  if (tryAndroidSystemPip()) {
    return;
  }

  if (!PlayerService && !pipLoad()) {
    var attempts = 0;
    var retry = function () {
      attempts += 1;
      if (PlayerService || pipLoad()) enablePip();
      else if (attempts < 20) rememberPipTimer(retry, 200);
    };
    rememberPipTimer(retry, 200);
    return;
  }

  try {
    if (!hasNativeResolver()) return;

    var videoElement = findVideoEl();
    var ytlrPlayer = findYtlrPlayerEl();
    var ytlrPlayerContainer = findPlayerContainerEl();
    if (!videoElement || !ytlrPlayer || !ytlrPlayerContainer) return;

    cleanupPipStyles();
    var timestamp = Math.floor(getCurrentTime({ video: videoElement }));
    pipEntryObserver = subscribeElement(ytlrPlayer, function (mutations) {
      for (var m = 0; m < mutations.length; m++) {
        var mutation = mutations[m];
        if (mutation.attributeName !== "class") continue;

        function setStyles() {
          if (ytlrPlayer.isConnected === false || ytlrPlayerContainer.isConnected === false) return;
          ytlrPlayerContainer.style.zIndex = "10";
          ytlrPlayer.style.display = "block";
          ytlrPlayer.style.backgroundColor = "rgba(0,0,0,0)";
        }
        setStyles();
        rememberPipTimer(setStyles, 500);

        function onPipEnter() {
          var video = findVideoEl();
          if (!video) return;
          video.style.removeProperty("inset");
          video.style.width = (window.innerWidth / 3.5) + "px";
          video.style.height = (window.innerHeight / 3.5) + "px";
          video.style.top = "68vh";
          video.style.left = "68vw";
          setPipPlaying(true);
          startPipUiObserver();
          video.removeEventListener("play", onPipEnter);
        }

        videoElement.addEventListener("play", onPipEnter);
        if (typeof pipEntryObserver === "function") {
          try {
            pipEntryObserver();
          } catch (e) {}
          pipEntryObserver = null;
        }
        rememberPipTimer(function () {
          try {
            if (PlayerService && PlayerService.loadedPlaybackConfig) {
              var config = PlayerService.loadedPlaybackConfig;
              var playbackConfig = Object.assign({}, config);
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
    }, { attributes: true, attributeFilter: ["class"] });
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
    var videoElement = findVideoEl();
    var cfg = PlayerService.loadedPlaybackConfig;
    var clickTrackingParams = cfg.clickTrackingParams;
    var commandMetadata = cfg.commandMetadata;
    var watchEndpoint = cfg.watchEndpoint;
    var updatedWatchEndpoint =
      videoElement && watchEndpoint
        ? Object.assign({}, watchEndpoint, {
            startTimeSeconds: Math.floor(getCurrentTime({ video: videoElement })),
          })
        : watchEndpoint;
    if (
      !tryDispatchNativeCommand({
        clickTrackingParams: clickTrackingParams,
        commandMetadata: commandMetadata,
        watchEndpoint: updatedWatchEndpoint,
      }).dispatched
    ) {
      return;
    }
    setPipPlaying(false);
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
