import { getReleaseBootLoader, isPipPlaying } from "../core/runtimeState.js";
import css from "./ui.css";
import { configRead, configChangeEmitter } from "../config.js";
import updateStyle from "./theme.js";
import { showToast } from "./ytUI.js";
import modernUI from "../chunks/settingsLazy.js";
import resolveCommand, { patchResolveCommand } from "../resolveCommand.js";
import { pipToFullscreen } from "../chunks/idleServicesLazy.js";
import getCommandExecutor from "./customCommandExecution.js";
import { t } from "../translations/t.js";
import AXOTUBE_VERSION from "../version.js";
import { hasNativeResolver, watchNativeResolverPatches } from "../shared/nativeCommand.js";
import { isReducedMotion, isLowMemory } from "../shared/performanceMode.js";
import { isTextInputActive } from "../shared/ytSelectors.js";
import { setStyle, removeStyle } from "../shared/styleManager.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { subscribeBodyClass } from "../shared/domBus.js";
import { subscribeRoute } from "../shared/eventBus.js";
import { scheduleInterval, scheduleTimeout } from "../shared/scheduler.js";

var initialized = false;
var keyTimeout = null;
var lastDimArmAt = 0;
var DIM_ARM_THROTTLE_MS = 1000;
var screenIsDimmed = false;
var dimmedTarget = null;
var unregisterKeys = null;
var fallbackKeyHandler = null;
var unsubBodyClass = null;
var domReadyListener = null;
var initIntervalId = null;
var welcomeToastTimer = null;
var configListener = null;
var savedLegacyApplicationQuality = undefined;
var hasSavedLegacyApplicationQuality = false;
var startupNavTimers = [];
var startupRouteUnsub = null;

var LAUNCH_TAB_BROWSE_IDS = {
  subscriptions: "FEsubscriptions",
  history: "FEhistory",
  library: "FElibrary",
  music: "FEtopics_music",
  gaming: "FEtopics_gaming",
  home: "FEwhat_to_watch",
  sports: "FEtopics_sports",
  news: "FEtopics_news",
  live: "FEtopics_live",
  movies: "FEtopics_movies",
  podcasts: "FEtopics_podcasts",
};

export function parseLaunchToCommand(raw) {
  if (!raw) return null;
  if (typeof raw === "object") return raw;
  if (typeof raw !== "string") return null;
  var trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.charAt(0) === "{") {
    try {
      var parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (e) {
      return null;
    }
  }
  var lower = trimmed.toLowerCase();
  if (lower === "search") {
    return { searchEndpoint: { query: "" } };
  }
  if (Object.prototype.hasOwnProperty.call(LAUNCH_TAB_BROWSE_IDS, lower)) {
    return { browseEndpoint: { browseId: LAUNCH_TAB_BROWSE_IDS[lower] } };
  }
  if (/^FE[A-Za-z0-9_]+$/.test(trimmed)) {
    return { browseEndpoint: { browseId: trimmed } };
  }
  return null;
}

function clearStartupNavigation() {
  for (var i = 0; i < startupNavTimers.length; i++) {
    if (typeof startupNavTimers[i] === "function") {
      try {
        startupNavTimers[i]();
      } catch (e) {}
    }
  }
  startupNavTimers = [];
  if (typeof startupRouteUnsub === "function") {
    try {
      startupRouteUnsub();
    } catch (e) {}
    startupRouteUnsub = null;
  }
}

function isCommandRouteReached(cmd) {
  if (!cmd || typeof location === "undefined" || !location) return false;
  var hash = String(location.hash || "");
  if (cmd.browseEndpoint && cmd.browseEndpoint.browseId) {
    var bid = String(cmd.browseEndpoint.browseId);
    if (bid === "FEwhat_to_watch" || bid === "FEtopics") {
      return false;
    }
    return hash.indexOf(bid) !== -1;
  }
  if (cmd.searchEndpoint) {
    return /^#\/search/i.test(hash);
  }
  return false;
}

function scheduleStartupCommand(cmd, opts) {
  if (!cmd) return;
  clearStartupNavigation();
  var o = opts || {};
  var delays = o.delays || [600, 1500, 3000];
  var requireSingleDispatch = !!o.singleDispatch;
  var dispatchedCount = 0;
  var completed = false;

  function finish() {
    completed = true;
    clearStartupNavigation();
  }

  function attemptDispatch(isFinalAttempt) {
    if (completed || !initialized) return;
    if (dispatchedCount > 0 && (requireSingleDispatch || isCommandRouteReached(cmd))) {
      finish();
      return;
    }
    var resolverReady = typeof hasNativeResolver === "function" ? hasNativeResolver() : true;
    if (!resolverReady && !isFinalAttempt) return;
    try {
      resolveCommand(cmd);
      dispatchedCount += 1;
      if (requireSingleDispatch || isCommandRouteReached(cmd)) {
        finish();
      }
    } catch (e) {
      console.warn("[AxoTube:ui] Launch command failed:", e);
    }
  }

  if (typeof subscribeRoute === "function") {
    startupRouteUnsub = subscribeRoute(function () {
      if (completed || !initialized) return;
      if (dispatchedCount > 0 && isCommandRouteReached(cmd)) {
        finish();
        return;
      }
      if (dispatchedCount === 0) {
        var settleTimer = scheduleTimeout(function () {
          attemptDispatch(false);
        }, 250);
        startupNavTimers.push(settleTimer);
      }
    });
  }

  for (var i = 0; i < delays.length; i++) {
    (function (delayMs, isLast) {
      var cancel = scheduleTimeout(function () {
        attemptDispatch(isLast);
        if (isLast) finish();
      }, delayMs);
      startupNavTimers.push(cancel);
    })(delays[i], i === delays.length - 1);
  }
}

function setFlagIfChanged(flags, key, value) {
  if (flags[key] !== value) flags[key] = value;
}

function applyReducedMotionFlags() {
  try {
    if (!window.tectonicConfig || !window.tectonicConfig.featureSwitches) return;
    var flags = window.tectonicConfig.featureSwitches;
    var reduced = isReducedMotion();
    setFlagIfChanged(flags, "enableAnimations", !reduced);
    setFlagIfChanged(flags, "enableOnScrollLinearAnimation", !reduced);
    setFlagIfChanged(flags, "enableListAnimations", !reduced);
    setFlagIfChanged(flags, "horizontalListDurationMs", reduced ? 0 : 200);
    setFlagIfChanged(flags, "verticalListDurationMs", reduced ? 0 : 300);
    setFlagIfChanged(flags, "listAnimationCurve", reduced ? "linear" : "");
    setFlagIfChanged(flags, "enableSkipButtonSlideInAnimation", !reduced);
    setFlagIfChanged(flags, "enableLikeButtonAnimation", !reduced);
  } catch (e) {
    console.warn("[AxoTube:ui] Reduced motion flags apply failed:", e);
  }
}

var unsubUiClasses = null;

function disconnectUiClassObserver() {
  if (typeof unsubUiClasses === "function") {
    try {
      unsubUiClasses();
    } catch (e) {}
    unsubUiClasses = null;
  }
}

function syncUiClassObserver() {
  var needMotion = isReducedMotion();
  var needDim = !!configRead("enableReducedThumbnailBrightness");
  if (needMotion || needDim) {
    if (!unsubUiClasses && typeof subscribeBodyClass === "function") {
      unsubUiClasses = subscribeBodyClass(function () {
        var body = typeof document !== "undefined" ? document.body : null;
        if (!body || !body.classList) return;
        var cl = body.classList;
        var hasContains = typeof cl.contains === "function";
        var rm = isReducedMotion();
        if (!hasContains || cl.contains("axotube-reduced-motion") !== rm) {
          cl.toggle("axotube-reduced-motion", rm);
        }
        var dim = !!configRead("enableReducedThumbnailBrightness");
        if (!hasContains || cl.contains("axo-dim-thumbnails") !== dim) {
          cl.toggle("axo-dim-thumbnails", dim);
        }
      });
    }
  } else {
    disconnectUiClassObserver();
  }
}

function applyReducedMotionBody() {
  try {
    if (document.body && document.body.classList) {
      var cl = document.body.classList;
      var rm = isReducedMotion();
      if (typeof cl.contains !== "function" || cl.contains("axotube-reduced-motion") !== rm) {
        cl.toggle("axotube-reduced-motion", rm);
      }
    }
    syncUiClassObserver();
  } catch (e) {
    console.warn("[AxoTube:ui] Reduced motion apply failed:", e);
  }
}

export function applyReducedThumbnailBrightness(docOverride) {
  try {
    var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
    if (!doc || !doc.body || !doc.body.classList) return false;
    var cl = doc.body.classList;
    var enabled = !!configRead("enableReducedThumbnailBrightness");
    if (typeof cl.contains !== "function" || cl.contains("axo-dim-thumbnails") !== enabled) {
      cl.toggle("axo-dim-thumbnails", enabled);
    }
    if (docOverride === undefined) {
      syncUiClassObserver();
    }
    return enabled;
  } catch (e) {
    console.warn("[AxoTube:ui] Reduced thumbnail brightness apply failed:", e);
    return false;
  }
}

function disconnectFixedUIBodyObserver() {
  if (typeof unsubBodyClass === "function") {
    try {
      unsubBodyClass();
    } catch (e) {}
    unsubBodyClass = null;
  }
}

function isYouTubeDeviceConstrained() {
  try {
    if (typeof window === "undefined" || !window) return false;
    var fs = window.tectonicConfig && window.tectonicConfig.featureSwitches;
    if (fs && fs.isLimitedMemory === true) return true;
    var envFs = window.environment && window.environment.feature_switches;
    if (envFs && envFs.enable_animation === false) return true;
  } catch (e) {}
  return false;
}

function syncFixedUI() {
  var shouldEnable = !isLowMemory() && !isReducedMotion() && !isYouTubeDeviceConstrained();
  if (shouldEnable) {
    try {
      if (typeof window !== "undefined" && window && window.tectonicConfig) {
        if (window.tectonicConfig.clientData) {
          if (!hasSavedLegacyApplicationQuality) {
            savedLegacyApplicationQuality = window.tectonicConfig.clientData.legacyApplicationQuality;
            hasSavedLegacyApplicationQuality = true;
          }
          window.tectonicConfig.clientData.legacyApplicationQuality = "full-animation";
        }
        if (window.tectonicConfig.featureSwitches) {
          window.tectonicConfig.featureSwitches.enableAnimations = true;
          window.tectonicConfig.featureSwitches.enableOnScrollLinearAnimation = true;
          window.tectonicConfig.featureSwitches.enableListAnimations = true;
        }
      }
    } catch (e) {
      console.warn("[AxoTube:ui] Could not apply UI fixes:", e);
    }

    try {
      if (!unsubBodyClass && typeof subscribeBodyClass === "function") {
        unsubBodyClass = subscribeBodyClass(function () {
          var body = typeof document !== "undefined" ? document.body : null;
          if (body && body.classList && body.classList.contains("app-quality-root")) {
            body.classList.remove("app-quality-root");
          }
        });
      }
      var currentBody = typeof document !== "undefined" ? document.body : null;
      if (currentBody && currentBody.classList && currentBody.classList.contains("app-quality-root")) {
        currentBody.classList.remove("app-quality-root");
      }
    } catch (e) {
      console.warn("[AxoTube:ui] UI quality observer failed:", e);
    }
  } else {
    disconnectFixedUIBodyObserver();
    if (!isReducedMotion() && !configRead("enableReducedThumbnailBrightness")) {
      disconnectUiClassObserver();
    }
    try {
      if (
        typeof window !== "undefined" &&
        window &&
        window.tectonicConfig &&
        window.tectonicConfig.clientData
      ) {
        if (hasSavedLegacyApplicationQuality) {
          if (savedLegacyApplicationQuality === undefined) {
            delete window.tectonicConfig.clientData.legacyApplicationQuality;
          } else {
            window.tectonicConfig.clientData.legacyApplicationQuality = savedLegacyApplicationQuality;
          }
        } else if (window.tectonicConfig.clientData.legacyApplicationQuality === "full-animation") {
          window.tectonicConfig.clientData.legacyApplicationQuality = "limited-memory";
        }
      }
    } catch (e) {
      console.warn("[AxoTube:ui] Could not restore UI quality:", e);
    }
  }
}

function getDimmingTarget() {
  if (typeof document === "undefined" || !document) return null;
  var container = typeof document.getElementById === "function" ? document.getElementById("container") : null;
  return container || document.body || null;
}

function computeDimmedOpacityValue() {
  var raw = Number(configRead("dimmingOpacity"));
  if (!isFinite(raw)) raw = 0.5;
  if (raw < 0) raw = 0;
  if (raw > 1) raw = 1;
  return String(1 - raw);
}

function applyDimmedOpacity() {
  var target = getDimmingTarget();
  if (target && target.style && typeof target.style.setProperty === "function") {
    target.style.setProperty("opacity", computeDimmedOpacityValue(), "important");
    dimmedTarget = target;
    screenIsDimmed = true;
  }
}

function restoreScreenOpacity() {
  if (!screenIsDimmed) return;
  var target = dimmedTarget || getDimmingTarget();
  if (target && target.style && typeof target.style.setProperty === "function") {
    target.style.setProperty("opacity", "1", "important");
  }
  dimmedTarget = null;
  screenIsDimmed = false;
}

function clearDimmingTimer() {
  if (keyTimeout) {
    if (typeof keyTimeout === "function") keyTimeout();
    keyTimeout = null;
  }
  lastDimArmAt = 0;
  restoreScreenOpacity();
}

function armDimmingTimer(force) {
  if (screenIsDimmed) {
    restoreScreenOpacity();
  }
  if (!configRead("enableScreenDimming")) {
    clearDimmingTimer();
    return;
  }
  var now = Date.now();
  if (!force && keyTimeout && now - lastDimArmAt < DIM_ARM_THROTTLE_MS) {
    return;
  }
  clearDimmingTimer();
  lastDimArmAt = now;
  var timeoutSec = Number(configRead("dimmingTimeout"));
  if (!isFinite(timeoutSec) || timeoutSec <= 0) timeoutSec = 60;
  keyTimeout = scheduleTimeout(function () {
    keyTimeout = null;
    if (!configRead("enableScreenDimming")) {
      restoreScreenOpacity();
      return;
    }
    var videoPlayer =
      typeof document !== "undefined" && document && typeof document.querySelector === "function"
        ? document.querySelector(".html5-video-player")
        : null;
    if (videoPlayer) {
      var playerStateObject =
        typeof videoPlayer.getPlayerStateObject === "function"
          ? videoPlayer.getPlayerStateObject()
          : null;
      if (playerStateObject && playerStateObject.isPlaying) return;
    }
    applyDimmedOpacity();
  }, timeoutSec * 1000);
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
  syncFixedUI();
  applyReducedMotionFlags();

  var eventHandler = function (evt) {
    if (evt && evt.type === "keydown" && evt.repeat !== true && configRead("enableScreenDimming")) {
      armDimmingTimer();
    }

    if (evt.keyCode == 404 && evt.type === "keydown") {
      if (evt.isTrusted === false) return false;
      if (typeof isTextInputActive === "function" && isTextInputActive(evt, document)) return false;
      var greenOverride = configRead("remoteKeyGreen");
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
      if (isPipPlaying() && document.querySelector("ytlr-search-text-box > .zylon-focus")) {
        try {
          var ytlrPlayer = document.querySelector("ytlr-player");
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

  if (configRead("enableScreenDimming")) {
    armDimmingTimer();
  }

  welcomeToastTimer = scheduleTimeout(function () {
    welcomeToastTimer = null;
    if (configRead("showWelcomeToast")) {
      showToast(t("welcomeMsg.title"), t("welcomeMsg.subtitle") + " · v" + AXOTUBE_VERSION);
    }
  }, 1000);

  if (!isDeepLinkLaunch()) {
    var launchData = configRead("launchToOnStartup");
    if (launchData) {
      var launchCmd = parseLaunchToCommand(launchData);
      if (launchCmd) {
        scheduleStartupCommand(launchCmd);
      } else {
        console.warn("[AxoTube:ui] Invalid launchToOnStartup value:", launchData);
      }
    } else if (configRead("reloadHomeOnStartup")) {
      try {
        if (typeof location !== "undefined" && location && location.hash && location.hash.substring(1) !== "/") {
          location.hash = "/";
        }
        scheduleStartupCommand({ browseEndpoint: { browseId: "FEwhat_to_watch" } }, { singleDispatch: true });
      } catch (e) {
        console.warn("[AxoTube:ui] Reload home on startup failed:", e);
      }
    }
  }

  try {
    var commandExecutor = getCommandExecutor();
    if (commandExecutor) {
      commandExecutor.executeFunction(new commandExecutor.commandFunction("reloadGuideAction"));
    }
  } catch (e) {
    console.warn("[AxoTube:ui] Guide reload failed:", e);
  }

  ensureResolveCommandPatched();
}

export function isDeepLinkLaunch(locOverride) {
  var loc = locOverride || (typeof location !== "undefined" ? location : null);
  if (!loc) return false;
  var hash = String(loc.hash || "");
  var search = String(loc.search || "");
  if (/[?&](?:v|list|video_id)=[^&]+/i.test(search)) return true;
  if (!hash || hash === "#" || hash === "#/") return false;
  if (/^#\/(?:watch|search|channel|playlist|results)/i.test(hash)) return true;
  if (/[?&](?:v|list)=[^&]+/i.test(hash)) return true;
  if (/^#\/browse/i.test(hash)) {
    // Non-Home browse routes (e.g. Subscriptions, History, Library) are explicit deep-links.
    if (!/[?&]c=FEwhat_to_watch(?:&|$)/i.test(hash) && !/^#\/browse\/FEwhat_to_watch(?:[?/#]|$)/i.test(hash)) {
      if (/[?&]c=[^&]+/i.test(hash) || /^#\/browse\/[^?&/#]+/i.test(hash)) {
        return true;
      }
    }
  }
  return false;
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

var THEME_KEYS = {
  routeColor: true,
  routeBackgroundUrl: true,
  useCustomBackground: true,
  themePreset: true,
  textTheme: true,
};

function handleConfigChange(e) {
  var key = e && e.detail ? e.detail.key : null;
  if (THEME_KEYS[key]) updateStyle();

  if (
    key === "enableFixedUI" ||
    key === "enableReducedMotion" ||
    key === "performanceMode" ||
    key === "enableLowMemoryMode"
  ) {
    syncFixedUI();
    applyReducedMotionBody();
    applyReducedMotionFlags();
  }

  if (key === "enableReducedThumbnailBrightness") {
    applyReducedThumbnailBrightness();
  }

  if (key === "enableScreenDimming") {
    if (configRead("enableScreenDimming")) armDimmingTimer(true);
    else clearDimmingTimer();
  } else if (key === "dimmingOpacity") {
    if (configRead("enableScreenDimming") && screenIsDimmed) {
      applyDimmedOpacity();
    }
  } else if (key === "dimmingTimeout") {
    if (configRead("enableScreenDimming")) {
      armDimmingTimer(true);
    }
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
    var initAttempts = 0;
    initIntervalId = scheduleInterval(
      100,
      function () {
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
  clearStartupNavigation();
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
  disconnectFixedUIBodyObserver();
  disconnectUiClassObserver();
  savedLegacyApplicationQuality = undefined;
  hasSavedLegacyApplicationQuality = false;
  if (configListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }
  removeStyle("axotube-ui-style");
}

export var destroy = destroyUI;
