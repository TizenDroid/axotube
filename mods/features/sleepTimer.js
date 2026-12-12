// Sleep Timer for AxoTube.
// Modes: "off", 15, 30, 60, 90 (minutes), "endOfVideo" ("end_of_video" / "End of current video").
// When expired:
//   - Pauses active video playback and blocks YouTube autoplay-next
//   - Also fires when SponsorBlock outro auto-skip reaches the end of the video
//   - If configRead("sleepTimerExitApp") is true -> exits the app cleanly
//   - Otherwise -> shows a dark screen blackout overlay with a wakeable notice
//     that dismisses cleanly on any remote/keyboard keypress via keyDispatcher.
// Strictly ES5 / Chromium 38-47 safe. Zero em-dashes.
import { configRead } from "../config.js";
import { getCurrentVideo } from "../shared/playerLifecycle.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { tryDispatchNativeCommand } from "../shared/nativeCommand.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { showToast } from "../ui/ytUI.js";
import { t } from "../translations/t.js";
import { createDepResolver } from "../shared/featureDeps.js";

export var SLEEP_TIMER_MODES = ["off", 15, 30, 60, 90, "endOfVideo"];
export var SLEEP_TIMER_OVERLAY_ID = "axo-sleep-timer-overlay";

var initialized = false;
var currentMode = "off";
var expiresAt = null;
var timeoutId = null;
var endedListener = null;
var outroEndListener = null;
var endedDoc = null;
var playGuardListener = null;
var playGuardDoc = null;
var overlayEl = null;
var unregisterWakeKeys = null;
var sleeping = false;
var initDeps = null;

function getDefaultDeps(d) {
  var win = d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null;
  var doc = win && win.document ? win.document : typeof document !== "undefined" ? document : null;
  return {
    window: win,
    document: doc,
    configRead: configRead,
    getCurrentVideo: getCurrentVideo,
    isWatchPageActive: isWatchPageActive,
    tryDispatchNativeCommand: tryDispatchNativeCommand,
    registerKeyHandler: registerKeyHandler,
    showToast: showToast,
    t: t,
    setTimeout: typeof setTimeout === "function" ? setTimeout : null,
    clearTimeout: typeof clearTimeout === "function" ? clearTimeout : null,
    now: function () { return Date.now(); },
  };
}

var resolveDeps = createDepResolver(getDefaultDeps, function () { return initDeps; });

function normalizeMode(mode) {
  if (mode === "off" || mode === null || mode === undefined || mode === false || mode === 0) {
    return "off";
  }
  if (mode === "endOfVideo" || mode === "end_of_video" || mode === "end-of-video") {
    return "endOfVideo";
  }
  var num = Number(mode);
  if (num === 15 || num === 30 || num === 60 || num === 90) return num;
  return null;
}

function clearCountdown(deps) {
  if (timeoutId !== null) {
    if (deps && typeof deps.clearTimeout === "function") {
      try {
        deps.clearTimeout(timeoutId);
      } catch (e) {}
    } else if (typeof clearTimeout === "function") {
      try {
        clearTimeout(timeoutId);
      } catch (e) {}
    }
    timeoutId = null;
  }
  expiresAt = null;
}

function detachEndedListener() {
  if (endedDoc && typeof endedDoc.removeEventListener === "function") {
    if (endedListener) {
      try {
        endedDoc.removeEventListener("ended", endedListener, true);
      } catch (e) {}
    }
    if (outroEndListener) {
      try {
        endedDoc.removeEventListener("axotube:sb:outroEnd", outroEndListener, false);
      } catch (e) {}
    }
  }
  endedDoc = null;
  endedListener = null;
  outroEndListener = null;
}

function detachPlayGuard() {
  if (playGuardDoc && playGuardListener && typeof playGuardDoc.removeEventListener === "function") {
    try {
      playGuardDoc.removeEventListener("play", playGuardListener, true);
    } catch (e) {}
  }
  playGuardDoc = null;
  playGuardListener = null;
}

function attachAutoplayNextGuard(deps, video) {
  detachPlayGuard();
  if (video) {
    try {
      video.autoplay = false;
      if (typeof video.removeAttribute === "function") {
        video.removeAttribute("autoplay");
      }
    } catch (e) {}
  }
  var doc = deps && deps.document;
  if (doc && typeof doc.addEventListener === "function") {
    playGuardDoc = doc;
    playGuardListener = function (evt) {
      if (!sleeping) return;
      var target = evt && evt.target;
      var tag = target && target.tagName ? String(target.tagName).toUpperCase() : "";
      if (tag && tag !== "VIDEO") return;
      if (target && typeof target.pause === "function") {
        try {
          target.pause();
        } catch (e) {}
      }
      if (evt && typeof evt.stopImmediatePropagation === "function") evt.stopImmediatePropagation();
      if (evt && typeof evt.stopPropagation === "function") evt.stopPropagation();
      if (evt && typeof evt.preventDefault === "function") evt.preventDefault();
    };
    doc.addEventListener("play", playGuardListener, true);
  }
}

export function dismissSleepOverlay() {
  detachPlayGuard();
  if (typeof unregisterWakeKeys === "function") {
    try {
      unregisterWakeKeys();
    } catch (e) {}
    unregisterWakeKeys = null;
  }
  if (overlayEl && overlayEl.parentNode) {
    try {
      overlayEl.parentNode.removeChild(overlayEl);
    } catch (e) {}
  }
  overlayEl = null;
  sleeping = false;
}

function mountSleepOverlay(deps) {
  dismissSleepOverlay();
  var doc = deps.document;
  if (!doc || !doc.body || typeof doc.createElement !== "function") {
    sleeping = true;
    return;
  }

  var existing = typeof doc.getElementById === "function" ? doc.getElementById(SLEEP_TIMER_OVERLAY_ID) : null;
  if (existing && existing.parentNode) {
    try {
      existing.parentNode.removeChild(existing);
    } catch (e) {}
  }

  var el = doc.createElement("div");
  el.id = SLEEP_TIMER_OVERLAY_ID;
  if (typeof el.setAttribute === "function") {
    el.setAttribute("role", "dialog");
  }
  if (el.style) {
    el.style.position = "fixed";
    el.style.top = "0";
    el.style.left = "0";
    el.style.width = "100%";
    el.style.height = "100%";
    el.style.backgroundColor = "#000000";
    el.style.zIndex = "999999";
    el.style.display = "flex";
    el.style.flexDirection = "column";
    el.style.alignItems = "center";
    el.style.justifyContent = "center";
    el.style.color = "rgba(255, 255, 255, 0.55)";
    el.style.fontFamily = '"YouTube Sans", Roboto, Arial, sans-serif';
    el.style.textAlign = "center";
  }

  var titleEl = doc.createElement("div");
  titleEl.textContent = deps.t("sleepTimer.endedTitle", "Sleep Timer Ended");
  if (titleEl.style) {
    titleEl.style.fontSize = "36px";
    titleEl.style.fontWeight = "600";
    titleEl.style.marginBottom = "12px";
  }

  var subEl = doc.createElement("div");
  subEl.textContent = deps.t("sleepTimer.wakeHint", "Playback paused \u00b7 Press any key to wake");
  if (subEl.style) {
    subEl.style.fontSize = "22px";
    subEl.style.opacity = "0.8";
  }

  if (typeof el.appendChild === "function") {
    el.appendChild(titleEl);
    el.appendChild(subEl);
  }
  if (typeof doc.body.appendChild === "function") {
    doc.body.appendChild(el);
  }

  overlayEl = el;
  sleeping = true;

  unregisterWakeKeys = deps.registerKeyHandler({
    id: "sleepTimerWakeOverlay",
    priority: KEY_PRIORITIES ? KEY_PRIORITIES.MODAL : 10,
    events: ["keydown"],
    allowInTextInput: true,
    allowUntrusted: false,
    window: deps.window,
    document: doc,
    handler: function (event) {
      if (!sleeping) return false;
      if (event && event.isTrusted === false) return false;
      dismissSleepOverlay();
      return { handled: true, swallowKeyUp: true };
    },
  });
}

function exitAppGracefully(deps) {
  var dispatched = false;
  if (typeof deps.tryDispatchNativeCommand === "function") {
    try {
      var res = deps.tryDispatchNativeCommand({ signalAction: { signal: "EXIT_APP" } });
      dispatched = !!(res && res.dispatched);
    } catch (e) {}
  }
  if (dispatched) return true;

  var win = deps.window;
  if (
    win &&
    win.tizen &&
    win.tizen.application &&
    typeof win.tizen.application.getCurrentApplication === "function"
  ) {
    try {
      var app = win.tizen.application.getCurrentApplication();
      if (app && typeof app.exit === "function") {
        app.exit();
        return true;
      }
    } catch (e) {}
  }
  if (win && typeof win.close === "function") {
    try {
      win.close();
      return true;
    } catch (e) {}
  }
  return false;
}

function onSleepTimerExpire(deps, blockAutoplay) {
  clearCountdown(deps);
  detachEndedListener();
  currentMode = "off";

  var video = deps.getCurrentVideo();
  if (video && typeof video.pause === "function") {
    try {
      video.pause();
    } catch (e) {}
  }

  var shouldExit = !!deps.configRead("sleepTimerExitApp");
  if (shouldExit) {
    if (blockAutoplay && video) {
      try {
        video.autoplay = false;
      } catch (e) {}
    }
    exitAppGracefully(deps);
  } else {
    mountSleepOverlay(deps);
    if (blockAutoplay) {
      attachAutoplayNextGuard(deps, video);
    }
  }
}

export function cancelSleepTimer(deps) {
  var d = resolveDeps(deps);
  var wasActive = currentMode !== "off" || timeoutId !== null || endedListener !== null;
  clearCountdown(d);
  detachEndedListener();
  detachPlayGuard();
  currentMode = "off";
  if (sleeping) {
    dismissSleepOverlay();
  }
  return wasActive;
}

// External hook for SponsorBlock outro auto-skip reaching the end of the video.
export function notifySponsorBlockOutroEnd(deps) {
  if (currentMode !== "endOfVideo") return false;
  var d = resolveDeps(deps);
  if (!d.isWatchPageActive(d.window, d.document)) return false;
  onSleepTimerExpire(d, true);
  return true;
}

export function setSleepTimer(mode, deps) {
  var normalized = normalizeMode(mode);
  if (normalized === null) return false;
  var d = resolveDeps(deps);

  clearCountdown(d);
  detachEndedListener();
  detachPlayGuard();
  if (sleeping) dismissSleepOverlay();

  currentMode = normalized;

  if (normalized === "off") {
    d.showToast(
      d.t("sleepTimer.title", "Sleep Timer"),
      d.t("sleepTimer.off", "Off"),
    );
    return true;
  }

  if (normalized === "endOfVideo") {
    var doc = d.document;
    if (doc && typeof doc.addEventListener === "function") {
      endedDoc = doc;
      endedListener = function (event) {
        if (currentMode !== "endOfVideo") return;
        var target = event && event.target;
        var tag = target && target.tagName ? String(target.tagName).toUpperCase() : "";
        if (tag && tag !== "VIDEO") return;
        if (!d.isWatchPageActive(d.window, d.document)) return;
        // Stop YouTube's autoplay-next listeners from advancing to the next video.
        if (event && typeof event.preventDefault === "function") event.preventDefault();
        if (event && typeof event.stopPropagation === "function") event.stopPropagation();
        if (event && typeof event.stopImmediatePropagation === "function") {
          event.stopImmediatePropagation();
        }
        onSleepTimerExpire(d, true);
      };
      outroEndListener = function () {
        if (currentMode !== "endOfVideo") return;
        if (!d.isWatchPageActive(d.window, d.document)) return;
        onSleepTimerExpire(d, true);
      };
      doc.addEventListener("ended", endedListener, true);
      doc.addEventListener("axotube:sb:outroEnd", outroEndListener, false);
    }
    d.showToast(
      d.t("sleepTimer.title", "Sleep Timer"),
      d.t("sleepTimer.endOfVideo", "End of current video"),
    );
    return true;
  }

  var delayMs = normalized * 60 * 1000;
  expiresAt = d.now() + delayMs;
  if (typeof d.setTimeout === "function") {
    timeoutId = d.setTimeout(function () {
      timeoutId = null;
      onSleepTimerExpire(d, false);
    }, delayMs);
  }
  d.showToast(
    d.t("sleepTimer.title", "Sleep Timer"),
    normalized + " " + d.t("sleepTimer.minShort", "min"),
  );
  return true;
}

export function cycleSleepTimer(deps) {
  var idx = SLEEP_TIMER_MODES.indexOf(currentMode);
  var nextMode = SLEEP_TIMER_MODES[(idx + 1) % SLEEP_TIMER_MODES.length];
  setSleepTimer(nextMode, deps);
  return nextMode;
}

export function getSleepTimerState(nowFn) {
  var nowVal = typeof nowFn === "function" ? nowFn() : initDeps && typeof initDeps.now === "function" ? initDeps.now() : Date.now();
  var remainingMs = 0;
  var remainingMinutes = 0;
  if (typeof currentMode === "number" && expiresAt !== null) {
    remainingMs = Math.max(0, expiresAt - nowVal);
    remainingMinutes = Math.ceil(remainingMs / 60000);
  }
  return {
    mode: currentMode,
    active: currentMode !== "off",
    remainingMs: remainingMs,
    remainingMinutes: remainingMinutes,
    expiresAt: expiresAt,
    sleeping: sleeping,
  };
}

export function getSleepTimerLabel(translate) {
  var fn = typeof translate === "function" ? translate : t;
  var state = getSleepTimerState();
  if (!state.active) {
    return fn("sleepTimer.off", "Off");
  }
  if (state.mode === "endOfVideo") {
    return fn("sleepTimer.endOfVideo", "End of current video");
  }
  var mins = state.remainingMinutes > 0 ? state.remainingMinutes : state.mode;
  return mins + "m " + fn("sleepTimer.left", "left");
}

export function getSleepTimerHudText(translate) {
  var fn = typeof translate === "function" ? translate : t;
  var state = getSleepTimerState();
  if (!state.active) return "";
  if (state.mode === "endOfVideo") {
    var hud = fn("sleepTimer.hudEndOfVideo", "Sleep: End of video");
    return hud && hud !== "sleepTimer.hudEndOfVideo" ? hud : "Sleep: End of video";
  }
  var mins = state.remainingMinutes > 0 ? state.remainingMinutes : state.mode;
  return "Sleep: " + mins + "m left";
}

export function initSleepTimer(deps) {
  if (initialized) return false;
  initialized = true;
  initDeps = deps || null;
  return true;
}

export function destroySleepTimer() {
  cancelSleepTimer(initDeps || undefined);
  dismissSleepOverlay();
  initDeps = null;
  if (!initialized) return false;
  initialized = false;
  return true;
}

export var destroy = destroySleepTimer;
