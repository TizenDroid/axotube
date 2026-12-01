// Samsung Tizen remote shortcut key registration & keydown handler.
// ES5 / Chromium 47 safe.
import { configRead } from "../../config.js";
import { dispatchShortcutAction, isTextInputFocused } from "../shared/remoteShortcuts.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../../shared/keyDispatcher.js";

export var TIZEN_REMOTE_KEYS = [
  "ColorF0Red",
  "ColorF1Green",
  "ColorF2Yellow",
  "ColorF3Blue",
  "Info",
  "ChannelUp",
  "ChannelDown",
];

export var TIZEN_KEYCODE_TO_SETTING = {
  403: "remoteKeyRed",
  404: "remoteKeyGreen",
  405: "remoteKeyYellow",
  406: "remoteKeyBlue",
  457: "remoteKeyInfo",
  427: "remoteKeyChannelUp",
  428: "remoteKeyChannelDown",
};

var initialized = false;
var keydownListener = null;
var unregisterKeys = null;
var boundDoc = null;
var boundWin = null;
var registeredKeys = [];

function registerKeysOnDevice(win) {
  registeredKeys = [];
  if (!win || !win.tizen || !win.tizen.tvinputdevice) return false;
  var dev = win.tizen.tvinputdevice;
  if (typeof dev.registerKeyBatch === "function") {
    try {
      dev.registerKeyBatch(
        TIZEN_REMOTE_KEYS.slice(),
        function () {},
        function () {},
      );
      registeredKeys = TIZEN_REMOTE_KEYS.slice();
      return true;
    } catch (e) {
      // Fall back to per-key registration for older Tizen 4 sets.
    }
  }
  if (typeof dev.registerKey === "function") {
    var anyRegistered = false;
    for (var i = 0; i < TIZEN_REMOTE_KEYS.length; i++) {
      var key = TIZEN_REMOTE_KEYS[i];
      try {
        dev.registerKey(key);
        registeredKeys.push(key);
        anyRegistered = true;
      } catch (e) {}
    }
    return anyRegistered;
  }
  return false;
}

function unregisterKeysOnDevice(win) {
  if (!registeredKeys.length) return;
  if (!win || !win.tizen || !win.tizen.tvinputdevice) {
    registeredKeys = [];
    return;
  }
  var dev = win.tizen.tvinputdevice;
  var keysToRemove = registeredKeys.slice();
  registeredKeys = [];
  if (typeof dev.unregisterKeyBatch === "function") {
    try {
      dev.unregisterKeyBatch(
        keysToRemove,
        function () {},
        function () {},
      );
      return;
    } catch (e) {}
  }
  if (typeof dev.unregisterKey === "function") {
    for (var i = 0; i < keysToRemove.length; i++) {
      try {
        dev.unregisterKey(keysToRemove[i]);
      } catch (e) {}
    }
  }
}

export function initTizenRemoteShortcuts(deps) {
  if (initialized) return false;
  var d = deps || {};
  var win = d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null;
  var doc = d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null;
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  var dispatch = typeof d.dispatchShortcutAction === "function" ? d.dispatchShortcutAction : dispatchShortcutAction;

  if (!doc || typeof doc.addEventListener !== "function") return false;

  initialized = true;
  boundWin = win;
  boundDoc = doc;

  registerKeysOnDevice(win);

  keydownListener = function (event) {
    if (!event) return false;
    if (event.isTrusted === false) return false;
    if (isTextInputFocused(doc)) return false;
    var settingKey = TIZEN_KEYCODE_TO_SETTING[event.keyCode];
    if (!settingKey) return false;
    var actionId = readCfg(settingKey);
    if (!actionId || actionId === "none") return false;
    if (typeof event.preventDefault === "function") event.preventDefault();
    if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
    if (typeof event.stopPropagation === "function") event.stopPropagation();
    dispatch(actionId);
    return { handled: true };
  };

  if (typeof registerKeyHandler === "function") {
    unregisterKeys = registerKeyHandler({
      id: "tizenRemoteShortcuts",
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

export function destroyTizenRemoteShortcuts() {
  if (!initialized) return false;
  if (typeof unregisterKeys === "function") {
    try {
      unregisterKeys();
    } catch (e) {}
    unregisterKeys = null;
  } else if (boundDoc && keydownListener && typeof boundDoc.removeEventListener === "function") {
    try {
      boundDoc.removeEventListener("keydown", keydownListener, true);
    } catch (e) {}
  }
  unregisterKeysOnDevice(boundWin);
  keydownListener = null;
  boundDoc = null;
  boundWin = null;
  initialized = false;
  return true;
}
