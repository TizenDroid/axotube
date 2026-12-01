// Sleep Timer for AxoTube.
// Modes: "off", 15, 30, 60, 90 (minutes), "endOfVideo" ("End of current video").
// When expired:
//   - Pauses active video playback
//   - If configRead("sleepTimerExitApp") is true -> exits the app cleanly
//   - Otherwise -> shows a dark screen blackout overlay with a wakeable notice
//     that dismisses cleanly on any remote/keyboard keypress via keyDispatcher.
// Strictly ES5 / Chromium 38-47 safe.
import { configRead } from "../config.js";
import { getCurrentVideo } from "../shared/playerLifecycle.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { tryDispatchNativeCommand } from "../shared/nativeCommand.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { showToast } from "../ui/ytUI.js";
import { t } from "../translations/t.js";

export var SLEEP_TIMER_MODES = ["off", 15, 30, 60, 90, "endOfVideo"];
export var SLEEP_TIMER_OVERLAY_ID = "axo-sleep-timer-overlay";

var initialized = false;
var currentMode = "off";
var expiresAt = null;
var timeoutId = null;
var endedListener = null;
var endedDoc = null;
var overlayEl = null;
var unregisterWakeKeys = null;
var sleeping = false;
var initDeps = null;

function tr(translate, key, fallback) {
  try {
    var val = translate(key);
    if (typeof val === "string" && val && val !== key) return val;
  } catch (e) {}
  return fallback;
}

function resolveDeps(deps) {
  var d = deps || initDeps || {};
  var win = d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null;
  var doc =
    d.document !== undefined
      ? d.document
      : win && win.document
        ? win.document
        : typeof document !== "undefined"
          ? document
          : null;
  return {
    window: win,
    document: doc,
    configRead: typeof d.configRead === "function" ? d.configRead : configRead,
    getCurrentVideo:
      typeof d.getCurrentVideo === "function" ? d.getCurrentVideo : getCurrentVideo,
    isWatchPageActive:
      typeof d.isWatchPageActive === "function" ? d.isWatchPageActive : isWatchPageActive,
    tryDispatchNativeCommand:
      typeof d.tryDispatchNativeCommand === "function"
        ? d.tryDispatchNativeCommand
        : tryDispatchNativeCommand,
    registerKeyHandler:
      typeof d.registerKeyHandler === "function" ? d.registerKeyHandler : registerKeyHandler,
    showToast: typeof d.showToast === "function" ? d.showToast : showToast,
    t: typeof d.t === "function" ? d.t : t,
    setTimeout:
      typeof d.setTimeout === "function"
        ? d.setTimeout
        : typeof setTimeout === "function"
          ? setTimeout
          : null,
    clearTimeout:
      typeof d.clearTimeout === "function"
        ? d.clearTimeout
        : typeof clearTimeout === "function"
          ? clearTimeout
          : null,
    now: typeof d.now === "function" ? d.now : function () { return Date.now(); },
  };
}

function normalizeMode(mode) {
  if (mode === "off" || mode === null || mode === undefined || mode === false || mode === 0) {
    return "off";
  }
  if (mode === "endOfVideo") return "endOfVideo";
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
  if (endedDoc && endedListener && typeof endedDoc.removeEventListener === "function") {
    try {
      endedDoc.removeEventListener("ended", endedListener, true);
    } catch (e) {}
  }
  endedDoc = null;
  endedListener = null;
}

export function dismissSleepOverlay() {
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
  titleEl.textContent = tr(deps.t, "sleepTimer.endedTitle", "Sleep Timer Ended");
  if (titleEl.style) {
    titleEl.style.fontSize = "36px";
    titleEl.style.fontWeight = "600";
    titleEl.style.marginBottom = "12px";
  }

  var subEl = doc.createElement("div");
  subEl.textContent = tr(deps.t, "sleepTimer.wakeHint", "Playback paused · Press any key to wake");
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
      return { handled: true };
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

function onSleepTimerExpire(deps) {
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
    exitAppGracefully(deps);
  } else {
    mountSleepOverlay(deps);
  }
}

export function cancelSleepTimer(deps) {
  var d = resolveDeps(deps);
  var wasActive = currentMode !== "off" || timeoutId !== null || endedListener !== null;
  clearCountdown(d);
  detachEndedListener();
  currentMode = "off";
  if (sleeping) {
    dismissSleepOverlay();
  }
  return wasActive;
}

export function setSleepTimer(mode, deps) {
  var normalized = normalizeMode(mode);
  if (normalized === null) return false;
  var d = resolveDeps(deps);

  clearCountdown(d);
  detachEndedListener();
  if (sleeping) dismissSleepOverlay();

  currentMode = normalized;

  if (normalized === "off") {
    d.showToast(
      tr(d.t, "sleepTimer.title", "Sleep Timer"),
      tr(d.t, "sleepTimer.off", "Off"),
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
        onSleepTimerExpire(d);
      };
      doc.addEventListener("ended", endedListener, true);
    }
    d.showToast(
      tr(d.t, "sleepTimer.title", "Sleep Timer"),
      tr(d.t, "sleepTimer.endOfVideo", "End of current video"),
    );
    return true;
  }

  var delayMs = normalized * 60 * 1000;
  expiresAt = d.now() + delayMs;
  if (typeof d.setTimeout === "function") {
    timeoutId = d.setTimeout(function () {
      timeoutId = null;
      onSleepTimerExpire(d);
    }, delayMs);
  }
  d.showToast(
    tr(d.t, "sleepTimer.title", "Sleep Timer"),
    normalized + " " + tr(d.t, "sleepTimer.minShort", "min"),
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
    return tr(fn, "sleepTimer.off", "Off");
  }
  if (state.mode === "endOfVideo") {
    return tr(fn, "sleepTimer.endOfVideo", "End of current video");
  }
  var mins = state.remainingMinutes > 0 ? state.remainingMinutes : state.mode;
  return mins + "m " + tr(fn, "sleepTimer.left", "left");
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
