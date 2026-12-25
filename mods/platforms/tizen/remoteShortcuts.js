// Samsung Tizen remote shortcut key registration & keydown handler.
// Also handles Tizen 4 legacy dedicated Play (415) / Pause (19) keys via keyDispatcher.
// ES5 / Chromium 47 safe.
import { configRead } from "../../config.js";
import { dispatchShortcutAction, isTextInputFocused } from "../shared/remoteShortcuts.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../../shared/keyDispatcher.js";
import { isWatchPageActive, hasOpenOverlayInDom } from "../../shared/ytSelectors.js";
import { getCurrentVideo } from "../../shared/playerLifecycle.js";

export var TIZEN_REMOTE_KEYS = [
  "ColorF0Red",
  "ColorF1Green",
  "ColorF2Yellow",
  "ColorF3Blue",
  "Info",
  "ChannelUp",
  "ChannelDown",
];

export var TIZEN_LEGACY_MEDIA_KEYS = ["MediaPlay", "MediaPause"];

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
var fallbackKeydownListener = null;
var unregisterKeys = null;
var unregisterLegacyMediaKeys = null;
var boundDoc = null;
var boundWin = null;
var registeredKeys = [];

function registerLegacyMediaKeysOnDevice(dev) {
  var anyRegistered = false;
  if (!dev || typeof dev.registerKey !== "function") return false;
  for (var i = 0; i < TIZEN_LEGACY_MEDIA_KEYS.length; i++) {
    var mediaKey = TIZEN_LEGACY_MEDIA_KEYS[i];
    try {
      dev.registerKey(mediaKey);
      registeredKeys.push(mediaKey);
      anyRegistered = true;
    } catch (e) {
      // Missing legacy media keys on newer Samsung remotes must never throw.
    }
  }
  return anyRegistered;
}

function getSupportedRemoteKeys(dev) {
  if (!dev || typeof dev.getSupportedKeys !== "function") {
    return TIZEN_REMOTE_KEYS.slice();
  }
  try {
    var list = dev.getSupportedKeys();
    if (!Array.isArray(list) || list.length === 0) {
      return TIZEN_REMOTE_KEYS.slice();
    }
    var supportedMap = {};
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      if (entry && typeof entry.name === "string") {
        supportedMap[entry.name] = true;
      } else if (typeof entry === "string") {
        supportedMap[entry] = true;
      }
    }
    var filtered = [];
    for (var j = 0; j < TIZEN_REMOTE_KEYS.length; j++) {
      if (supportedMap[TIZEN_REMOTE_KEYS[j]]) {
        filtered.push(TIZEN_REMOTE_KEYS[j]);
      }
    }
    return filtered;
  } catch (e) {
    return TIZEN_REMOTE_KEYS.slice();
  }
}

function registerKeysOnDevice(win) {
  registeredKeys = [];
  if (!win || !win.tizen || !win.tizen.tvinputdevice) return false;
  var dev = win.tizen.tvinputdevice;
  var keysToRegister = getSupportedRemoteKeys(dev);
  var mainRegistered = false;
  if (typeof dev.registerKey === "function") {
    for (var i = 0; i < keysToRegister.length; i++) {
      var key = keysToRegister[i];
      try {
        dev.registerKey(key);
        registeredKeys.push(key);
        mainRegistered = true;
      } catch (e) {}
    }
  } else if (keysToRegister.length > 0 && typeof dev.registerKeyBatch === "function") {
    try {
      dev.registerKeyBatch(
        keysToRegister.slice(),
        function () {
          registeredKeys = registeredKeys.concat(keysToRegister);
        },
        function () {}
      );
      mainRegistered = true;
    } catch (e) {}
  }
  var legacyRegistered = registerLegacyMediaKeysOnDevice(dev);
  return mainRegistered || legacyRegistered;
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
        function () {}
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
  var checkWatchActive =
    typeof d.isWatchPageActive === "function"
      ? d.isWatchPageActive
      : typeof isWatchPageActive === "function"
        ? isWatchPageActive
        : null;
  var checkOverlayOpen =
    typeof d.hasOpenOverlayInDom === "function"
      ? d.hasOpenOverlayInDom
      : typeof hasOpenOverlayInDom === "function"
        ? hasOpenOverlayInDom
        : null;
  var getVideo =
    typeof d.getCurrentVideo === "function"
      ? d.getCurrentVideo
      : typeof getCurrentVideo === "function"
        ? getCurrentVideo
        : null;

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
    dispatch(actionId);
    return { handled: true, swallowKeyUp: true };
  };

  var legacyMediaHandler = function (event) {
    if (!event) return false;
    if (event.isTrusted === false) return false;
    var code = typeof event.keyCode === "number" ? event.keyCode : typeof event.which === "number" ? event.which : 0;
    var isPlay = code === 415 || event.key === "MediaPlay";
    var isPause = code === 19 || event.key === "MediaPause";
    if (!isPlay && !isPause) return false;
    if (typeof checkWatchActive === "function" && !checkWatchActive(win, doc)) return false;
    if (typeof checkOverlayOpen === "function" && checkOverlayOpen(doc)) return false;
    var video = getVideo();
    if (!video) return false;

    if (isPlay) {
      if (video.paused && typeof video.play === "function") {
        try {
          var p = video.play();
          if (p && typeof p.catch === "function") p.catch(function () {});
        } catch (e) {}
      }
      return { handled: true, swallowKeyUp: true };
    }
    if (isPause) {
      if (!video.paused && typeof video.pause === "function") {
        try {
          video.pause();
        } catch (e) {}
      }
      return { handled: true, swallowKeyUp: true };
    }
    return false;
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
    unregisterLegacyMediaKeys = registerKeyHandler({
      id: "tizenLegacyMediaKeys",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.PLAYER_WATCH : 60,
      events: ["keydown"],
      allowInTextInput: false,
      allowUntrusted: false,
      window: win,
      document: doc,
      target: doc,
      handler: legacyMediaHandler,
    });
  } else {
    fallbackKeydownListener = function (event) {
      var res = keydownListener(event);
      if (res && res.handled) {
        if (typeof event.preventDefault === "function") event.preventDefault();
        if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
        if (typeof event.stopPropagation === "function") event.stopPropagation();
      }
    };
    doc.addEventListener("keydown", fallbackKeydownListener, true);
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
  } else if (boundDoc && fallbackKeydownListener && typeof boundDoc.removeEventListener === "function") {
    try {
      boundDoc.removeEventListener("keydown", fallbackKeydownListener, true);
    } catch (e) {}
  }
  if (typeof unregisterLegacyMediaKeys === "function") {
    try {
      unregisterLegacyMediaKeys();
    } catch (e) {}
    unregisterLegacyMediaKeys = null;
  }
  unregisterKeysOnDevice(boundWin);
  keydownListener = null;
  fallbackKeydownListener = null;
  boundDoc = null;
  boundWin = null;
  initialized = false;
  return true;
}
