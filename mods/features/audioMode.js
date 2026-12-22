// OLED Screen-Off / Audio-Only Mode coordinator.
// Delegates OLED overlay/HUD to ./audioMode/overlay.js and platform/quality
// hooks to ./audioMode/platform.js. Strictly ES5 / Chromium 38-47 safe.
import {
  AUDIO_MODE_OVERLAY_ID,
  AUDIO_MODE_HUD_ID,
  DRIFT_INTERVAL_MS,
  CLOCK_TICK_MS,
  HUD_POSITIONS,
  updateHudContent,
  clearTimers,
  mountHud,
  unmountHud,
  getOverlayEl,
  setOverlayEl,
  hasHudEl,
} from "./audioMode/overlay.js";
import {
  isWatchActive,
  requestWebosHardwareScreenOff,
  requestWebosHardwareScreenOn,
  resolveAudioModeDeps,
  isPassthroughKey,
  dropVideoQuality,
  restoreVideoQuality,
  stopAudioModeEvent,
  resetAudioModePlatformState,
} from "./audioMode/platform.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";

import { subscribeRoute } from "../shared/eventBus.js";
export {
  AUDIO_MODE_OVERLAY_ID,
  AUDIO_MODE_HUD_ID,
  DRIFT_INTERVAL_MS,
  CLOCK_TICK_MS,
  HUD_POSITIONS,
};

export var SCREEN_OFF_CONFIRM_MS = 1500;
export var POINTER_GRACE_MS = 400;
export var POINTER_WAKE_DISTANCE_PX = 48;
export var POINTER_WAKE_WINDOW_MS = 1000;

var initialized = false;
var active = false;
var activeDeps = null;
var initDeps = null;
var enteredAtMs = 0;
var confirmPendingUntilMs = 0;
var confirmTimerId = null;
var pointerAnchor = null;
var pointerMoveTarget = null;
var pointerMoveHandler = null;
var keydownHandler = null;
var keydownTarget = null;
var unregisterKeys = null;
var keyupSwallowTarget = null;
var keyupSwallowHandler = null;
var pendingWakeCode = 0;
var boundConfigEmitter = null;
var configListener = null;
var unsubVideoChange = null;
var boundHashWindow = null;
var hashChangeListener = null;

export function clearScreenOffConfirm(clearFn) {
  confirmPendingUntilMs = 0;
  if (confirmTimerId !== null) {
    var fn = typeof clearFn === "function" ? clearFn : (typeof clearTimeout === "function" ? clearTimeout : null);
    if (fn) {
      try { fn(confirmTimerId); } catch (e) {}
    }
    confirmTimerId = null;
  }
}

export function isScreenOffConfirmPending(nowMs) {
  var now = typeof nowMs === "number" ? nowMs : Date.now();
  return confirmPendingUntilMs > 0 && now <= confirmPendingUntilMs;
}

export function requestAudioModeWithConfirm(deps) {
  if (active) {
    exitAudioMode(deps);
    return { confirmed: false, active: false };
  }
  var d = resolveDeps(deps);
  var now = typeof d.now === "function" ? d.now() : Date.now();
  if (isScreenOffConfirmPending(now)) {
    clearScreenOffConfirm(d.clearTimeout);
    var entered = enterAudioMode(d);
    return { confirmed: true, active: entered };
  }
  clearScreenOffConfirm(d.clearTimeout);
  confirmPendingUntilMs = now + SCREEN_OFF_CONFIRM_MS;
  var setFn = typeof d.setTimeout === "function" ? d.setTimeout : (typeof setTimeout === "function" ? setTimeout : null);
  if (setFn) {
    confirmTimerId = setFn(function () {
      confirmTimerId = null;
      confirmPendingUntilMs = 0;
    }, SCREEN_OFF_CONFIRM_MS);
  }
  if (typeof d.showToast === "function") {
    try {
      d.showToast("OLED Audio-Only Mode", "Press again to turn off screen");
    } catch (e) {}
  }
  return { confirmed: false, pending: true, timeoutMs: SCREEN_OFF_CONFIRM_MS };
}

export function evaluatePointerWake(evt, nowMs) {
  if (!active || !evt) return false;
  var now = typeof nowMs === "number" ? nowMs : Date.now();
  if (now - enteredAtMs < POINTER_GRACE_MS) return false;
  var x = typeof evt.clientX === "number" ? evt.clientX : (typeof evt.screenX === "number" ? evt.screenX : NaN);
  var y = typeof evt.clientY === "number" ? evt.clientY : (typeof evt.screenY === "number" ? evt.screenY : NaN);
  if (!isFinite(x) || !isFinite(y)) return false;
  if (!pointerAnchor || now - pointerAnchor.ts > POINTER_WAKE_WINDOW_MS) {
    pointerAnchor = { x: x, y: y, ts: now };
    return false;
  }
  var dx = x - pointerAnchor.x;
  var dy = y - pointerAnchor.y;
  var dist = Math.sqrt(dx * dx + dy * dy);
  if (dist >= POINTER_WAKE_DISTANCE_PX) {
    pointerAnchor = null;
    return true;
  }
  return false;
}

export function resetPointerWakeState(enteredAtOverride) {
  pointerAnchor = null;
  if (typeof enteredAtOverride === "number") enteredAtMs = enteredAtOverride;
}

function resolveDeps(deps) {
  return resolveAudioModeDeps(deps, activeDeps, initDeps);
}

function attachKeydownCapture(deps) {
  detachKeydownCapture();
  pendingWakeCode = 0;
  var target =
    deps.window && typeof deps.window.addEventListener === "function"
      ? deps.window
      : deps.document && typeof deps.document.addEventListener === "function"
        ? deps.document
        : null;
  if (!target) return;

  if (typeof registerKeyHandler === "function") {
    unregisterKeys = registerKeyHandler({
      id: "audioMode",
      priority: typeof KEY_PRIORITIES !== "undefined" && KEY_PRIORITIES ? KEY_PRIORITIES.AUDIO_MODE : 20,
      events: ["keydown", "keyup"],
      allowInTextInput: true,
      allowUntrusted: false,
      window: deps.window,
      document: deps.document,
      target: target,
      handler: function onAudioModeKeyEvent(evt) {
        if (!evt) return false;
        if (evt.type === "keyup") {
          if (pendingWakeCode) {
            var upCode = evt.keyCode || evt.which || 0;
            if (upCode === pendingWakeCode) {
              pendingWakeCode = 0;
              if (!active) {
                detachKeydownCapture();
              }
              return { handled: true };
            }
          }
          return false;
        }
        if (evt.type !== "keydown") return false;
        if (!active) {
          pendingWakeCode = 0;
          detachKeydownCapture();
          return false;
        }
        if (evt.isTrusted === false) return false;
        if (isPassthroughKey(evt)) {
          return false;
        }
        pendingWakeCode = evt.keyCode || evt.which || 0;
        stopAudioModeEvent(evt);
        exitAudioMode();
        return { handled: true };
      },
    });
    return;
  }

  keydownTarget = target;
  keydownHandler = function onAudioModeKeyDown(evt) {
    if (!active) return;
    if (evt && evt.isTrusted === false) return;
    if (isPassthroughKey(evt)) {
      return;
    }
    var wakeCode = evt ? (evt.keyCode || evt.which || 0) : 0;
    stopAudioModeEvent(evt);
    if (wakeCode && target && typeof target.addEventListener === "function") {
      keyupSwallowTarget = target;
      keyupSwallowHandler = function (upEvt) {
        var upCode = upEvt ? (upEvt.keyCode || upEvt.which || 0) : 0;
        if (upCode !== wakeCode) return;
        stopAudioModeEvent(upEvt);
        if (typeof target.removeEventListener === "function") {
          try { target.removeEventListener("keyup", keyupSwallowHandler, true); } catch (e) {}
        }
        keyupSwallowTarget = null;
        keyupSwallowHandler = null;
      };
      target.addEventListener("keyup", keyupSwallowHandler, true);
    }
    exitAudioMode();
  };

  target.addEventListener("keydown", keydownHandler, true);
}

function detachKeydownCapture() {
  if (typeof unregisterKeys === "function") {
    try {
      unregisterKeys();
    } catch (e) {}
    unregisterKeys = null;
  }
  if (keydownTarget && keydownHandler && typeof keydownTarget.removeEventListener === "function") {
    try {
      keydownTarget.removeEventListener("keydown", keydownHandler, true);
    } catch (e) {}
  }
  keydownTarget = null;
  keydownHandler = null;
  if (keyupSwallowTarget && keyupSwallowHandler && typeof keyupSwallowTarget.removeEventListener === "function") {
    try {
      keyupSwallowTarget.removeEventListener("keyup", keyupSwallowHandler, true);
    } catch (e) {}
  }
  keyupSwallowTarget = null;
  keyupSwallowHandler = null;
  if (pointerMoveTarget && pointerMoveHandler && typeof pointerMoveTarget.removeEventListener === "function") {
    try {
      pointerMoveTarget.removeEventListener("mousemove", pointerMoveHandler, true);
    } catch (e) {}
  }
  pointerMoveTarget = null;
  pointerMoveHandler = null;
  pointerAnchor = null;
}

export function isAudioModeActive() {
  return active;
}

export function enterAudioMode(deps) {
  if (active) return true;
  var d = resolveDeps(deps);
  if (d.configRead("enableAudioOnlyMode") === false) {
    return false;
  }
  if (!isWatchActive(d)) {
    if (typeof d.showToast === "function") {
      try {
        d.showToast("OLED Audio-Only Mode", "Start playing a video first");
      } catch (e) {}
    }
    return false;
  }
  var doc = d.document;
  if (!doc || typeof doc.createElement !== "function") {
    return false;
  }

  active = true;
  activeDeps = d;
  enteredAtMs = typeof d.now === "function" ? d.now() : Date.now();
  pointerAnchor = null;

  // Remove any stale overlay with the same ID if present.
  if (typeof doc.getElementById === "function") {
    var existing = doc.getElementById(AUDIO_MODE_OVERLAY_ID);
    if (existing && existing.parentNode && typeof existing.parentNode.removeChild === "function") {
      try {
        existing.parentNode.removeChild(existing);
      } catch (e) {}
    }
  }

  var overlayEl = setOverlayEl(doc.createElement("div"));
  overlayEl.id = AUDIO_MODE_OVERLAY_ID;
  if (overlayEl.style) {
    overlayEl.style.position = "fixed";
    overlayEl.style.top = "0";
    overlayEl.style.left = "0";
    overlayEl.style.width = "100%";
    overlayEl.style.height = "100%";
    overlayEl.style.zIndex = "2147483647";
    overlayEl.style.background = "#000000";
    overlayEl.style.backgroundColor = "#000000";
    overlayEl.style.pointerEvents = "auto";
  }

  var host = doc.body || doc.documentElement;
  if (host && typeof host.appendChild === "function") {
    host.appendChild(overlayEl);
  }

  if (d.configRead("audioModeShowClock") !== false) {
    mountHud(d);
  }

  // Always keep the #000000 CSS overlay mounted as an automatic zero-glitch
  // fallback even when requesting hardware panel-off on LG webOS.
  requestWebosHardwareScreenOff(d);

  dropVideoQuality(d);
  attachKeydownCapture(d);

  var moveTarget =
    d.document && typeof d.document.addEventListener === "function"
      ? d.document
      : d.window && typeof d.window.addEventListener === "function"
        ? d.window
        : null;
  if (moveTarget) {
    pointerMoveTarget = moveTarget;
    pointerMoveHandler = function onAudioModePointerMove(evt) {
      var now = typeof d.now === "function" ? d.now() : Date.now();
      if (evaluatePointerWake(evt, now)) {
        exitAudioMode();
      }
    };
    try {
      moveTarget.addEventListener("mousemove", pointerMoveHandler, true);
    } catch (e) {}
  }

  return true;
}

export function exitAudioMode(deps) {
  var curOv = getOverlayEl();
  if (!active && !curOv) {
    clearTimers(deps);
    requestWebosHardwareScreenOn(resolveDeps(deps));
    return false;
  }
  var d = resolveDeps(deps);

  active = false;
  requestWebosHardwareScreenOn(d);
  if (!pendingWakeCode) {
    detachKeydownCapture();
  }
  unmountHud(d);

  if (curOv && curOv.parentNode && typeof curOv.parentNode.removeChild === "function") {
    try {
      curOv.parentNode.removeChild(curOv);
    } catch (e) {}
  }
  setOverlayEl(null);

  restoreVideoQuality(d);
  activeDeps = null;
  return true;
}

export function toggleAudioMode(deps) {
  if (active) {
    exitAudioMode(deps);
    return false;
  }
  return enterAudioMode(deps);
}

export function initAudioMode(deps) {
  if (initialized) return false;
  var d = resolveDeps(deps);
  initDeps = d;
  initialized = true;

  if (d.playerController && typeof d.playerController.on === "function") {
    try {
      unsubVideoChange = d.playerController.on("videoChange", function (payload) {
        if (!active || !hasHudEl()) return;
        var player = payload && payload.player ? payload.player : null;
        updateHudContent(activeDeps || d, player);
      });
    } catch (e) {
      unsubVideoChange = null;
    }
  }

  if (d.configChangeEmitter && typeof d.configChangeEmitter.addEventListener === "function") {
    boundConfigEmitter = d.configChangeEmitter;
    configListener = function onAudioModeConfigChange(evt) {
      var detail = evt && evt.detail;
      if (!detail || !detail.key) return;
      if (detail.key === "enableAudioOnlyMode" && !detail.value && active) {
        exitAudioMode(activeDeps || d);
      } else if (detail.key === "audioModeShowClock" && active) {
        if (detail.value) {
          mountHud(activeDeps || d);
        } else {
          unmountHud(activeDeps || d);
        }
      } else if (detail.key === "audioModeDropVideoQuality" && active) {
        if (detail.value) {
          dropVideoQuality(activeDeps || d);
        } else {
          restoreVideoQuality(activeDeps || d);
        }
      }
    };
    boundConfigEmitter.addEventListener("configChange", configListener);
  }

  if (d.window && typeof d.window.addEventListener === "function") {
    boundHashWindow = d.window;
    hashChangeListener = function onAudioModeHashChange() {
      if (active && !isWatchActive(activeDeps || d)) {
        exitAudioMode(activeDeps || d);
      }
    };
    hashChangeListener = subscribeRoute(hashChangeListener, { window: boundHashWindow });
  }

  return true;
}

export function destroyAudioMode() {
  var teardownDeps = activeDeps || initDeps;
  pendingWakeCode = 0;
  clearScreenOffConfirm(teardownDeps && teardownDeps.clearTimeout);
  if (active || getOverlayEl()) {
    exitAudioMode(teardownDeps);
  } else {
    requestWebosHardwareScreenOn(resolveDeps(teardownDeps));
  }
  clearTimers(teardownDeps);
  detachKeydownCapture();
  if (typeof unsubVideoChange === "function") {
    try {
      unsubVideoChange();
    } catch (e) {}
  }
  unsubVideoChange = null;

  if (
    boundConfigEmitter &&
    configListener &&
    typeof boundConfigEmitter.removeEventListener === "function"
  ) {
    try {
      boundConfigEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
  }
  boundConfigEmitter = null;
  configListener = null;

  if (typeof hashChangeListener === "function") {
    try {
      hashChangeListener();
    } catch (e) {}
  }
  boundHashWindow = null;
  hashChangeListener = null;

  resetAudioModePlatformState();
  initDeps = null;
  initialized = false;
  return true;
}

export var destroy = destroyAudioMode;
