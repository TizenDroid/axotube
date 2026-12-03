import { getReleaseBootLoader, isPipPlaying } from "../core/runtimeState.js";
import css from "./ui.css";
import { configRead, configChangeEmitter } from "../config.js";
import updateStyle from "./theme.js";
import { showToast } from "./ytUI.js";
import modernUI from "../chunks/settingsLazy.js";
import resolveCommand, { patchResolveCommand } from "../resolveCommand.js";
import { pipToFullscreen } from "../features/pictureInPicture.js";
import getCommandExecutor from "./customCommandExecution.js";
import { t } from "../translations/t.js";
import AXOTUBE_VERSION from "../version.js";
import { watchNativeResolverPatches } from "../shared/nativeCommand.js";
import { isReducedMotion, isLowMemory } from "../shared/performanceMode.js";
import { isTextInputActive } from "../shared/ytSelectors.js";
import { setStyle, removeStyle } from "../shared/styleManager.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { subscribeBodyClass } from "../shared/domBus.js";
import { scheduleInterval, scheduleTimeout } from "../shared/scheduler.js";

let initialized = false;
let keyTimeout = null;
let screenIsDimmed = false;
let unregisterKeys = null;
let fallbackKeyHandler = null;
let unsubBodyClass = null;
let domReadyListener = null;
let initIntervalId = null;
let welcomeToastTimer = null;
let configListener = null;

function applyReducedMotionFlags() {
  try {
    if (!window.tectonicConfig?.featureSwitches) return;
    const flags = window.tectonicConfig.featureSwitches;
    const reduced = isReducedMotion();
    flags.enableAnimations = !reduced;
    flags.enableOnScrollLinearAnimation = !reduced;
    flags.enableListAnimations = !reduced;
    flags.horizontalListDurationMs = reduced ? 0 : 200;
    flags.verticalListDurationMs = reduced ? 0 : 300;
    flags.listAnimationCurve = reduced ? "linear" : "";
    flags.enableSkipButtonSlideInAnimation = !reduced;
    flags.enableLikeButtonAnimation = !reduced;
  } catch (e) {
    console.warn("[AxoTube:ui] Reduced motion flags apply failed:", e);
  }
}

function applyReducedMotionBody() {
  try {
    if (!document.body) return;
    document.body.classList.toggle("axotube-reduced-motion", isReducedMotion());
  } catch (e) {
    console.warn("[AxoTube:ui] Reduced motion apply failed:", e);
  }
}

export function applyReducedThumbnailBrightness(docOverride) {
  try {
    var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
    if (!doc || !doc.body || !doc.body.classList) return false;
    var enabled = !!configRead("enableReducedThumbnailBrightness");
    doc.body.classList.toggle("axo-dim-thumbnails", enabled);
    return enabled;
  } catch (e) {
    console.warn("[AxoTube:ui] Reduced thumbnail brightness apply failed:", e);
    return false;
  }
}

function restoreScreenOpacity() {
  if (!screenIsDimmed) return;
  const container = document.getElementById("container");
  if (container) container.style.setProperty("opacity", "1", "important");
  screenIsDimmed = false;
}

function clearDimmingTimer() {
  if (keyTimeout) {
    if (typeof keyTimeout === "function") keyTimeout();
    keyTimeout = null;
  }
  restoreScreenOpacity();
}

function armDimmingTimer() {
  clearDimmingTimer();
  if (!configRead("enableScreenDimming")) return;
  keyTimeout = scheduleTimeout(
    () => {
      keyTimeout = null;
      if (!configRead("enableScreenDimming")) {
        restoreScreenOpacity();
        return;
      }
      const videoPlayer = document.querySelector(".html5-video-player");
      if (!videoPlayer) return;
      const playerStateObject = videoPlayer.getPlayerStateObject?.();
      if (playerStateObject?.isPlaying) return;
      const container = document.getElementById("container");
      if (container) {
        container.style.setProperty(
          "opacity",
          (1 - configRead("dimmingOpacity")).toString(),
          "important",
        );
        screenIsDimmed = true;
      }
    },
    configRead("dimmingTimeout") * 1000,
  );
}

function execute_once_dom_loaded() {
  if (initialized) return;
  if (!document.body || !window._yttv) return;
  initialized = true;

  applyReducedMotionBody();
  applyReducedThumbnailBrightness();

  setStyle("axotube-ui-style", css, { preferNonceStyle: true });

  var releaseFn = typeof getReleaseBootLoader === "function" ? getReleaseBootLoader() : null;
  if (typeof releaseFn === "function") {
    releaseFn();
  }

  // Precedence, highest first:
  //   1. Reduced motion: switches animations off, always.
  //   2. Low memory mode: owns memory. Fix UI does not turn animations back on.
  //   3. Fix UI: turns full animations and quality on, only when neither of the
  //      two above is set. It no longer touches the memory flag at all.
  // Reduced motion is applied last so nothing can undo it.
  if (configRead("enableFixedUI") && !isLowMemory() && !isReducedMotion()) {
    try {
      if (window.tectonicConfig) {
        window.tectonicConfig.clientData.legacyApplicationQuality = "full-animation";
        window.tectonicConfig.featureSwitches.enableAnimations = true;
        window.tectonicConfig.featureSwitches.enableOnScrollLinearAnimation = true;
        window.tectonicConfig.featureSwitches.enableListAnimations = true;
      }
    } catch (e) {
      console.warn("[AxoTube:ui] Could not apply UI fixes:", e);
    }
  }
  applyReducedMotionFlags();

  const eventHandler = (evt) => {
    if (configRead("enableScreenDimming")) armDimmingTimer();

    if (evt.keyCode == 404 && evt.type === "keydown") {
      if (evt.isTrusted === false) return false;
      if (typeof isTextInputActive === "function" && isTextInputActive(evt, document)) return false;
      const greenOverride = configRead("remoteKeyGreen");
      if (greenOverride && greenOverride !== "none") return false;
      if (typeof evt.preventDefault === "function") evt.preventDefault();
      if (typeof evt.stopImmediatePropagation === "function") evt.stopImmediatePropagation();
      if (typeof evt.stopPropagation === "function") evt.stopPropagation();
      try {
        patchResolveCommand();
      } catch (e) {
        console.warn("[AxoTube:ui] Settings command patch refresh failed:", e);
      }
      try {
        modernUI();
      } catch (e) {
        console.error("[AxoTube:ui] Settings open failed:", e);
      }
      return { handled: true };
    } else if (evt.keyCode == 39 && evt.type === "keydown") {
      if (document.querySelector("ytlr-search-text-box > .zylon-focus") && isPipPlaying()) {
        try {
          const ytlrPlayer = document.querySelector("ytlr-player");
          if (ytlrPlayer) ytlrPlayer.style.setProperty("background-color", "rgb(0, 0, 0)");
          pipToFullscreen();
        } catch (e) {
          console.warn("[AxoTube:ui] PiP exit failed:", e);
        }
      }
    }
    return false;
  };

  if (typeof registerKeyHandler === "function") {
    unregisterKeys = registerKeyHandler({
      id: "ui",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.OVERLAY_UI : 30,
      events: ["keydown", "keypress", "keyup"],
      allowInTextInput: true,
      allowUntrusted: true,
      handler: eventHandler,
    });
  } else {
    fallbackKeyHandler = eventHandler;
    document.addEventListener("keydown", fallbackKeyHandler, true);
    document.addEventListener("keypress", fallbackKeyHandler, true);
    document.addEventListener("keyup", fallbackKeyHandler, true);
  }

  welcomeToastTimer = scheduleTimeout(() => {
    welcomeToastTimer = null;
    if (configRead("showWelcomeToast")) {
      showToast(t("welcomeMsg.title"), `${t("welcomeMsg.subtitle")} · v${AXOTUBE_VERSION}`);
    }
  }, 1000);

  const launchData = configRead("launchToOnStartup");
  if (launchData) {
    try {
      resolveCommand(JSON.parse(launchData));
    } catch (e) {
      console.warn("[AxoTube:ui] Launch command failed:", e);
    }
  } else if (configRead("reloadHomeOnStartup")) {
    try {
      if (location.hash && location.hash.substring(1) !== "/") location.hash = "/";
    } catch (e) {
      console.warn("[AxoTube:ui] Reload home on startup failed:", e);
    }
  }

  try {
    const commandExecutor = getCommandExecutor();
    if (commandExecutor) {
      commandExecutor.executeFunction(new commandExecutor.commandFunction("reloadGuideAction"));
    }
  } catch (e) {
    console.warn("[AxoTube:ui] Guide reload failed:", e);
  }

  if (configRead("enableFixedUI") && !isLowMemory() && !isReducedMotion()) {
    try {
      if (typeof subscribeBodyClass === "function") {
        unsubBodyClass = subscribeBodyClass(() => {
          const body = document.body;
          if (body?.classList.contains("app-quality-root")) body.classList.remove("app-quality-root");
        });
      }
    } catch (e) {
      console.warn("[AxoTube:ui] UI quality observer failed:", e);
    }
  }

  ensureResolveCommandPatched();
}

function ensureResolveCommandPatched() {
  try {
    patchResolveCommand();
    // Keep newly-created YouTube resolvers patched after route/host replacement.
    watchNativeResolverPatches();
  } catch (e) {
    console.warn("[AxoTube:ui] unable to install native command patch:", e);
  }
}

function checkInitialization() {
  if (initialized) return;
  if (document.readyState === "complete" || document.readyState === "interactive") {
    if (window._yttv) execute_once_dom_loaded();
  }
}

const THEME_KEYS = {
  routeColor: true,
  routeBackgroundUrl: true,
  themePreset: true,
  textTheme: true,
};

function handleConfigChange(e) {
  const key = e.detail?.key;
  if (THEME_KEYS[key]) updateStyle();

  if (key === "enableReducedMotion" || key === "enablePerformanceMode" || key === "enableLowMemoryMode") {
    applyReducedMotionBody();
    applyReducedMotionFlags();
  }

  if (key === "enableReducedThumbnailBrightness") {
    applyReducedThumbnailBrightness();
  }

  if (key === "enableScreenDimming") {
    if (configRead("enableScreenDimming")) armDimmingTimer();
    else clearDimmingTimer();
  }
}

export function initUI() {
  if (initialized) return;

  if (typeof document !== "undefined") {
    if (document.readyState === "loading" && !domReadyListener) {
      domReadyListener = checkInitialization;
      document.addEventListener("DOMContentLoaded", domReadyListener);
    } else {
      checkInitialization();
    }
  }

  if (!initialized && initIntervalId === null && typeof scheduleInterval === "function") {
    let initAttempts = 0;
    initIntervalId = scheduleInterval(
      100,
      () => {
        initAttempts += 1;
        checkInitialization();
        if (initialized || initAttempts >= 100) {
          if (typeof initIntervalId === "function") {
            try {
              initIntervalId();
            } catch (e) {}
          }
          initIntervalId = null;
        }
      },
      { runWhenHidden: true },
    );
  }

  if (!configListener && configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configListener = handleConfigChange;
    configChangeEmitter.addEventListener("configChange", configListener);
  }
}

export function destroyUI() {
  initialized = false;
  clearDimmingTimer();
  try {
    if (typeof document !== "undefined" && document.body && document.body.classList) {
      document.body.classList.remove("axo-dim-thumbnails");
    }
  } catch (e) {}

  if (welcomeToastTimer !== null) {
    if (typeof welcomeToastTimer === "function") welcomeToastTimer();
    welcomeToastTimer = null;
  }
  if (typeof initIntervalId === "function") {
    try {
      initIntervalId();
    } catch (e) {}
    initIntervalId = null;
  }
  if (domReadyListener && typeof document !== "undefined" && typeof document.removeEventListener === "function") {
    document.removeEventListener("DOMContentLoaded", domReadyListener);
    domReadyListener = null;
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
  if (typeof unsubBodyClass === "function") {
    try {
      unsubBodyClass();
    } catch (e) {}
    unsubBodyClass = null;
  }
  if (configListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }
  removeStyle("axotube-ui-style");
}

export const destroy = destroyUI;

