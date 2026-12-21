// Clean Back-key exit lifecycle for Tizen 5.0 / multitasking.
// Prevents zombie exit confirmation modals and cancels stale window.close()
// calls when the app is backgrounded mid-exit.
// Strictly ES5 / Chromium 47+ safe.
import { configRead, configChangeEmitter } from "../config.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { subscribeVisibility } from "../shared/eventBus.js";

export var DISMISS_WAIT_MS = 150;
export var CLOSE_DELAY_MS = 250;
export var EXIT_MODAL_SELECTOR = "ytlr-popup-container, ytlr-overlay-section-renderer";

var modalState = { exiting: false };
var closeTimer = null;
var dismissTimer = null;
var visibilityListener = null;
var configListener = null;
var initialized = false;

function isEnabled() {
  if (typeof configRead !== "function") return true;
  var val = configRead("enableExitLifecycleFix");
  return val === undefined ? true : !!val;
}

function getDoc(docOverride) {
  return docOverride || (typeof document !== "undefined" ? document : null);
}

function getWin(winOverride) {
  return winOverride || (typeof window !== "undefined" ? window : null);
}

export function getExitModalState() {
  return modalState;
}

export function isExitModalOpen(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc || typeof doc.querySelector !== "function") return false;
  var container = doc.querySelector(EXIT_MODAL_SELECTOR);
  if (!container) return false;
  if (container.children && container.children.length > 0) return true;
  if (typeof container.textContent === "string" && container.textContent.trim().length > 0) return true;
  return false;
}

export function dispatchPopupBack(docOverride, winOverride) {
  var doc = getDoc(docOverride);
  var win = getWin(winOverride);
  var target = (doc && doc.activeElement) || (doc && doc.body) || doc || win;
  if (!target || typeof target.dispatchEvent !== "function") return false;

  var keys = [
    { key: "Escape", code: "Escape", keyCode: 27 },
    { key: "Backspace", code: "Backspace", keyCode: 8 },
    { key: "Return", code: "Return", keyCode: 10009 },
  ];

  var wasOpen = isExitModalOpen(doc);
  var dispatched = false;
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var evt = null;
    try {
      if (typeof KeyboardEvent === "function") {
        evt = new KeyboardEvent("keydown", {
          key: k.key,
          code: k.code,
          keyCode: k.keyCode,
          which: k.keyCode,
          bubbles: true,
          cancelable: true,
        });
      }
    } catch (e) {}
    if (!evt && doc && typeof doc.createEvent === "function") {
      try {
        evt = doc.createEvent("Event");
        evt.initEvent("keydown", true, true);
        evt.key = k.key;
        evt.code = k.code;
        evt.keyCode = k.keyCode;
        evt.which = k.keyCode;
      } catch (e) {}
    }
    if (!evt) {
      evt = {
        type: "keydown",
        key: k.key,
        code: k.code,
        keyCode: k.keyCode,
        which: k.keyCode,
        bubbles: true,
        cancelable: true,
      };
    }
    try {
      target.dispatchEvent(evt);
      dispatched = true;
    } catch (e) {}
    if (wasOpen && !isExitModalOpen(doc)) {
      break;
    }
  }
  return dispatched;
}

export function cancelPendingClose() {
  if (closeTimer) {
    if (typeof closeTimer === "function") closeTimer();
    closeTimer = null;
  }
  if (dismissTimer) {
    if (typeof dismissTimer === "function") dismissTimer();
    dismissTimer = null;
  }
}

export function requestCleanExit(opts) {
  var o = opts || {};
  var doc = getDoc(o.document);
  var win = getWin(o.window);
  cancelPendingClose();
  modalState.exiting = true;

  function scheduleFinalClose() {
    closeTimer = scheduleTimeout(function () {
      closeTimer = null;
      if (doc && doc.hidden === true) {
        return;
      }
      modalState.exiting = false;
      if (win && typeof win.close === "function") {
        try {
          win.close();
        } catch (e) {}
      }
    }, CLOSE_DELAY_MS, o.timerOpts);
  }

  if (isExitModalOpen(doc)) {
    dispatchPopupBack(doc, win);
    dismissTimer = scheduleTimeout(function () {
      dismissTimer = null;
      if (doc && doc.hidden === true) return;
      scheduleFinalClose();
    }, DISMISS_WAIT_MS, o.timerOpts);
    return;
  }

  scheduleFinalClose();
}

function handleVisibilityChange(docOverride, winOverride) {
  if (!isEnabled()) return;
  var doc = getDoc(docOverride);
  var win = getWin(winOverride);
  if (!doc) return;

  if (doc.hidden === true) {
    // App was backgrounded: cancel any pending closeTimer so resume never kills the app.
    cancelPendingClose();
    return;
  }

  // Resumed to foreground: dismiss any zombie exit modal left open and clear exiting flag.
  if (modalState.exiting) {
    if (isExitModalOpen(doc)) {
      dispatchPopupBack(doc, win);
    }
    modalState.exiting = false;
  }
}

function attachListener() {
  var doc = getDoc();
  if (!doc || visibilityListener || typeof subscribeVisibility !== "function") return;
  visibilityListener = subscribeVisibility(function () {
    handleVisibilityChange();
  }, { document: doc });
}

function detachListener() {
  if (typeof visibilityListener === "function") {
    try {
      visibilityListener();
    } catch (e) {}
  }
  visibilityListener = null;
}

export function initExitLifecycle() {
  if (initialized) return;
  initialized = true;
  if (isEnabled()) {
    attachListener();
  }
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configListener = function (ev) {
      var key = ev && ev.detail ? ev.detail.key : null;
      if (key === "enableExitLifecycleFix") {
        if (isEnabled()) {
          attachListener();
        } else {
          cancelPendingClose();
          detachListener();
          modalState.exiting = false;
        }
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
}

export function destroyExitLifecycle() {
  initialized = false;
  cancelPendingClose();
  detachListener();
  modalState.exiting = false;
  if (configListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    try {
      configChangeEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
    configListener = null;
  }
}
