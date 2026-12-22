// LG webOS Magic Remote pointer auto-hide, scroll wheel seek/volume,
// middle-click Video Details, and LG color keys (403-406).
// Subscribes to PlayerController for overlay & playback state transitions.
// ES5 / Chromium 38 safe.
import { configRead, configChangeEmitter } from "../../config.js";
import { showToast } from "../../ui/ytUI.js";
import { getCurrentVideo, PlayerController } from "../../shared/playerLifecycle.js";
import { getCurrentTime, getDuration, seekTo } from "../../shared/player/controller.js";
import { hasOpenOverlayInDom, isWatchPageActive, isTextInputActive } from "../../shared/ytSelectors.js";
import { dispatchShortcutAction, isTextInputFocused } from "../shared/remoteShortcuts.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../../shared/keyDispatcher.js";

export var WEBOS_CURSOR_HIDDEN_CLASS = "axo-webos-cursor-hidden";
export var WEBOS_POINTER_HIDE_MS = 3000;
export var WEBOS_WHEEL_THROTTLE_MS = 250;

export var WEBOS_POINTER_GRACE_MS = 400;
export var WEBOS_POINTER_WAKE_DISTANCE_PX = 48;
export var WEBOS_POINTER_WAKE_WINDOW_MS = 1000;

export var WEBOS_COLOR_KEY_TO_SETTING = {
  403: "remoteKeyRed",
  404: "remoteKeyGreen",
  405: "remoteKeyYellow",
  406: "remoteKeyBlue",
  172: "remoteKeyRed",
  170: "remoteKeyGreen",
  167: "remoteKeyYellow",
  191: "remoteKeyBlue",
};

export function createPointerWakeGuard(opts) {
  var o = opts || {};
  var graceMs = typeof o.graceMs === "number" ? o.graceMs : WEBOS_POINTER_GRACE_MS;
  var distPx = typeof o.distancePx === "number" ? o.distancePx : WEBOS_POINTER_WAKE_DISTANCE_PX;
  var windowMs = typeof o.windowMs === "number" ? o.windowMs : WEBOS_POINTER_WAKE_WINDOW_MS;
  var enteredAt = typeof o.enteredAt === "number" ? o.enteredAt : 0;
  var anchor = null;

  return {
    reset: function (nowMs) {
      enteredAt = typeof nowMs === "number" ? nowMs : 0;
      anchor = null;
    },
    shouldWake: function (evt, nowMs) {
      if (!evt) return false;
      var now = typeof nowMs === "number" ? nowMs : Date.now();
      if (enteredAt > 0 && now - enteredAt < graceMs) return false;
      var x = typeof evt.clientX === "number" ? evt.clientX : (typeof evt.screenX === "number" ? evt.screenX : NaN);
      var y = typeof evt.clientY === "number" ? evt.clientY : (typeof evt.screenY === "number" ? evt.screenY : NaN);
      if (!isFinite(x) || !isFinite(y)) return false;
      if (!anchor || now - anchor.ts > windowMs) {
        anchor = { x: x, y: y, ts: now };
        return false;
      }
      var dx = x - anchor.x;
      var dy = y - anchor.y;
      if (Math.sqrt(dx * dx + dy * dy) >= distPx) {
        anchor = null;
        return true;
      }
      return false;
    },
  };
}

var initialized = false;
var boundDoc = null;
var boundWin = null;
var boundClearTimer = null;
var cursorHideTimer = null;
var lastWheelAt = 0;
var lastMiddleClickAt = 0;
var cursorStateListener = null;
var mouseMoveListener = null;
var wheelListener = null;
var auxClickListener = null;
var mouseDownListener = null;
var keydownListener = null;
var unregisterKeys = null;
var boundConfigEmitter = null;
var configListener = null;
var controllerUnsubs = [];
var controllerOverlayOpen = false;

function isWatchPage(win, doc) {
  if (typeof isWatchPageActive === "function") return isWatchPageActive(win, doc);
  return !!(win && win.location && String(win.location.hash || "").indexOf("#/watch") === 0);
}

function isOverlayOpen(doc) {
  if (controllerOverlayOpen) return true;
  if (typeof hasOpenOverlayInDom === "function") {
    return hasOpenOverlayInDom(doc);
  }
  return false;
}

function setCursorHidden(doc, hidden) {
  if (!doc || !doc.body || !doc.body.classList) return;
  try {
    if (hidden) doc.body.classList.add(WEBOS_CURSOR_HIDDEN_CLASS);
    else doc.body.classList.remove(WEBOS_CURSOR_HIDDEN_CLASS);
  } catch (e) {}
}

export function initWebOSMagicRemote(deps) {
  if (initialized) return false;
  var d = deps || {};
  var win = d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null;
  var doc = d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null;
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  var cfgEmitter =
    d.configChangeEmitter !== undefined
      ? d.configChangeEmitter
      : typeof configChangeEmitter !== "undefined"
        ? configChangeEmitter
        : null;
  var toast = typeof d.showToast === "function" ? d.showToast : showToast;
  var getVideo = typeof d.getCurrentVideo === "function" ? d.getCurrentVideo : getCurrentVideo;
  var dispatch = typeof d.dispatchShortcutAction === "function" ? d.dispatchShortcutAction : dispatchShortcutAction;
  var nowFn = typeof d.now === "function" ? d.now : function () { return Date.now(); };
  var setTimer = typeof d.setTimeout === "function" ? d.setTimeout : setTimeout;
  var clearTimer = typeof d.clearTimeout === "function" ? d.clearTimeout : clearTimeout;
  var ctrl =
    d.playerController !== undefined
      ? d.playerController
      : typeof PlayerController !== "undefined"
        ? PlayerController
        : null;

  if (!doc || typeof doc.addEventListener !== "function") return false;

  initialized = true;
  boundWin = win;
  boundDoc = doc;
  boundClearTimer = clearTimer;
  lastWheelAt = 0;
  lastMiddleClickAt = 0;
  controllerUnsubs = [];
  controllerOverlayOpen = !!(ctrl && typeof ctrl.getState === "function" && ctrl.getState().overlayOpen);

  function clearHideTimer() {
    if (cursorHideTimer !== null) {
      clearTimer(cursorHideTimer);
      cursorHideTimer = null;
    }
  }

  function scheduleCursorHide() {
    clearHideTimer();
    if (!readCfg("enableWebosPointerAutoHide") || !isWatchPage(win, doc) || isOverlayOpen(doc)) {
      setCursorHidden(doc, false);
      return;
    }
    cursorHideTimer = setTimer(function () {
      cursorHideTimer = null;
      if (!readCfg("enableWebosPointerAutoHide")) return;
      if (!isWatchPage(win, doc) || isOverlayOpen(doc)) {
        setCursorHidden(doc, false);
        return;
      }
      var video = getVideo();
      if (video && !video.paused && !video.ended) {
        setCursorHidden(doc, true);
      }
    }, WEBOS_POINTER_HIDE_MS);
  }

  if (ctrl && typeof ctrl.on === "function") {
    controllerUnsubs.push(
      ctrl.on("overlayOpen", function () {
        controllerOverlayOpen = true;
        clearHideTimer();
        setCursorHidden(doc, false);
      }),
    );
    controllerUnsubs.push(
      ctrl.on("overlayClose", function () {
        controllerOverlayOpen = false;
      }),
    );
    controllerUnsubs.push(
      ctrl.on("pause", function () {
        clearHideTimer();
        setCursorHidden(doc, false);
      }),
    );
    controllerUnsubs.push(
      ctrl.on("ended", function () {
        clearHideTimer();
        setCursorHidden(doc, false);
      }),
    );
  }

  if (cfgEmitter && typeof cfgEmitter.addEventListener === "function") {
    boundConfigEmitter = cfgEmitter;
    configListener = function (event) {
      if (!event || !event.detail || event.detail.key !== "enableWebosPointerAutoHide") return;
      if (!readCfg("enableWebosPointerAutoHide")) {
        clearHideTimer();
        setCursorHidden(doc, false);
      } else {
        scheduleCursorHide();
      }
    };
    boundConfigEmitter.addEventListener("configChange", configListener);
  }

  cursorStateListener = function (event) {
    var visible = !!(event && event.detail && event.detail.visibility);
    if (visible) {
      setCursorHidden(doc, false);
      scheduleCursorHide();
    } else {
      clearHideTimer();
      if (readCfg("enableWebosPointerAutoHide") && isWatchPage(win, doc) && !isOverlayOpen(doc)) {
        setCursorHidden(doc, true);
      }
    }
  };

  mouseMoveListener = function () {
    setCursorHidden(doc, false);
    scheduleCursorHide();
  };

  wheelListener = function (event) {
    if (!event) return;
    if (!isWatchPage(win, doc) || isOverlayOpen(doc)) return;
    var action = readCfg("webosWheelAction");
    if (!action || action === "off") return;

    var now = nowFn();
    if (now - lastWheelAt < WEBOS_WHEEL_THROTTLE_MS) return;
    lastWheelAt = now;

    var video = getVideo();
    if (!video) return;

    var delta = typeof event.deltaY === "number" ? event.deltaY : 0;
    if (delta === 0) return;
    var dir = delta < 0 ? 1 : -1;

    if (action === "seek") {
      var cur = getCurrentTime({ video: video });
      var durVal = getDuration({ video: video });
      var dur = durVal > 0 ? durVal : Infinity;
      var target = Math.max(0, Math.min(dur, cur + dir * 10));
      seekTo(target, { video: video });
      if (typeof event.preventDefault === "function") event.preventDefault();
      toast("Seek", dir > 0 ? "+10s" : "-10s");
      return;
    }

    if (action === "volume") {
      var vol = typeof video.volume === "number" && isFinite(video.volume) ? video.volume : 1;
      var nextVol = Math.round(Math.max(0, Math.min(1, vol + dir * 0.05)) * 100) / 100;
      try {
        video.volume = nextVol;
      } catch (e) {}
      if (typeof event.preventDefault === "function") event.preventDefault();
      toast("Volume", Math.round(nextVol * 100) + "%");
    }
  };

  function handleMiddleClick(event) {
    if (!event || event.button !== 1) return;
    if (!isWatchPage(win, doc) || isOverlayOpen(doc)) return;
    var now = nowFn();
    if (now - lastMiddleClickAt < 300) return;
    lastMiddleClickAt = now;
    if (typeof event.preventDefault === "function") event.preventDefault();
    if (typeof event.stopPropagation === "function") event.stopPropagation();
    dispatch("openVideoDetails");
  }

  auxClickListener = handleMiddleClick;
  mouseDownListener = handleMiddleClick;

  keydownListener = function (event) {
    if (!event) return false;
    if (event.isTrusted === false) return false;
    if (typeof isTextInputActive === "function" && isTextInputActive(event, doc)) return false;
    if (isTextInputFocused(doc)) return false;
    var code = event.keyCode || event.which || event.charCode || 0;
    var settingKey = WEBOS_COLOR_KEY_TO_SETTING[code];
    if (!settingKey) return false;
    var actionId = readCfg(settingKey);
    if (!actionId || actionId === "none") return false;
    if (typeof event.preventDefault === "function") event.preventDefault();
    if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
    if (typeof event.stopPropagation === "function") event.stopPropagation();
    dispatch(actionId);
    return { handled: true };
  };

  doc.addEventListener("cursorStateChange", cursorStateListener, false);
  doc.addEventListener("mousemove", mouseMoveListener, false);
  doc.addEventListener("wheel", wheelListener, false);
  doc.addEventListener("auxclick", auxClickListener, false);
  doc.addEventListener("mousedown", mouseDownListener, false);
  if (typeof registerKeyHandler === "function") {
    unregisterKeys = registerKeyHandler({
      id: "webosMagicRemote",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.SHORTCUTS : 50,
      events: ["keydown"],
      window: win,
      document: doc,
      target: doc,
      handler: keydownListener,
    });
  } else {
    doc.addEventListener("keydown", keydownListener, true);
  }
  return true;
}

export function destroyWebOSMagicRemote() {
  if (!initialized) return false;
  for (var i = 0; i < controllerUnsubs.length; i++) {
    try {
      controllerUnsubs[i]();
    } catch (e) {}
  }
  controllerUnsubs = [];
  controllerOverlayOpen = false;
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
  if (cursorHideTimer !== null) {
    var ct = typeof boundClearTimer === "function" ? boundClearTimer : clearTimeout;
    ct(cursorHideTimer);
    cursorHideTimer = null;
  }
  boundClearTimer = null;
  if (typeof unregisterKeys === "function") {
    try {
      unregisterKeys();
    } catch (e) {}
    unregisterKeys = null;
  }
  if (boundDoc && typeof boundDoc.removeEventListener === "function") {
    try {
      if (cursorStateListener) boundDoc.removeEventListener("cursorStateChange", cursorStateListener, false);
      if (mouseMoveListener) boundDoc.removeEventListener("mousemove", mouseMoveListener, false);
      if (wheelListener) boundDoc.removeEventListener("wheel", wheelListener, false);
      if (auxClickListener) boundDoc.removeEventListener("auxclick", auxClickListener, false);
      if (mouseDownListener) boundDoc.removeEventListener("mousedown", mouseDownListener, false);
      if (keydownListener && typeof registerKeyHandler !== "function") {
        boundDoc.removeEventListener("keydown", keydownListener, true);
      }
    } catch (e) {}
  }
  setCursorHidden(boundDoc, false);
  boundDoc = null;
  boundWin = null;
  cursorStateListener = null;
  mouseMoveListener = null;
  wheelListener = null;
  auxClickListener = null;
  mouseDownListener = null;
  keydownListener = null;
  initialized = false;
  return true;
}

export var destroy = destroyWebOSMagicRemote;
