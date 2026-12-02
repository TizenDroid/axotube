// Android TV native WebView bridge wrapper (window.AndroidBridge).
// Wires Android hardware capabilities into HostBridge (mods/shared/nativeHost.js).
// ES5 safe.
import { registerHostHooks } from "../../shared/nativeHost.js";
import { configRead, configChangeEmitter } from "../../config.js";

var initialized = false;
var cachedCodecs = undefined;
var configListener = null;
var boundEmitter = null;
var boundRegHooks = null;

export function getAndroidBridge(winOverride) {
  var w = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  if (!w || !w.AndroidBridge || typeof w.AndroidBridge !== "object") return null;
  return w.AndroidBridge;
}

export function setPreferredRefreshRate(fps, winOverride) {
  var bridge = getAndroidBridge(winOverride);
  if (!bridge || typeof bridge.setPreferredRefreshRate !== "function") return "unsupported";
  try {
    return bridge.setPreferredRefreshRate(Number(fps) || 0);
  } catch (e) {
    return "unsupported";
  }
}

export function enterPictureInPicture(winOverride) {
  var bridge = getAndroidBridge(winOverride);
  if (!bridge || typeof bridge.enterPictureInPicture !== "function") return false;
  try {
    return !!bridge.enterPictureInPicture();
  } catch (e) {
    return false;
  }
}

export function setAutoPipOnLeave(enabled, winOverride) {
  var bridge = getAndroidBridge(winOverride);
  if (!bridge || typeof bridge.setAutoPipOnLeave !== "function") return false;
  try {
    bridge.setAutoPipOnLeave(!!enabled);
    return true;
  } catch (e) {
    return false;
  }
}

export function setBackgroundAudioEnabled(enabled, winOverride) {
  var bridge = getAndroidBridge(winOverride);
  if (!bridge || typeof bridge.setBackgroundAudioEnabled !== "function") return false;
  try {
    bridge.setBackgroundAudioEnabled(!!enabled);
    return true;
  } catch (e) {
    return false;
  }
}

export function notifyPlaybackState(playing, title, winOverride) {
  var bridge = getAndroidBridge(winOverride);
  if (!bridge || typeof bridge.notifyPlaybackState !== "function") return false;
  try {
    bridge.notifyPlaybackState(!!playing, String(title || ""));
    return true;
  } catch (e) {
    return false;
  }
}

export function updateMediaSession(title, channel, state, positionMs, durationMs, winOverride) {
  var bridge = getAndroidBridge(winOverride);
  if (!bridge || typeof bridge.updateMediaSession !== "function") return false;
  try {
    bridge.updateMediaSession(
      String(title || ""),
      String(channel || ""),
      String(state || "stopped"),
      Math.max(0, Math.floor(Number(positionMs) || 0)),
      Math.max(0, Math.floor(Number(durationMs) || 0)),
    );
    return true;
  } catch (e) {
    return false;
  }
}

export function getHardwareCodecs(winOverride) {
  if (winOverride === undefined && cachedCodecs !== undefined) {
    return cachedCodecs;
  }
  var bridge = getAndroidBridge(winOverride);
  if (!bridge || typeof bridge.getHardwareCodecsJson !== "function") {
    return null;
  }
  try {
    var raw = bridge.getHardwareCodecsJson();
    if (typeof raw !== "string" || !raw) return null;
    var parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    var normalized = {
      av1: !!parsed.av1,
      vp9: !!parsed.vp9,
      hevc: !!parsed.hevc,
      avc: !!parsed.avc,
      hdr: {
        hdr10: !!(parsed.hdr && parsed.hdr.hdr10),
        hlg: !!(parsed.hdr && parsed.hdr.hlg),
        dolbyVision: !!(parsed.hdr && parsed.hdr.dolbyVision),
      },
    };
    if (winOverride === undefined) cachedCodecs = normalized;
    return normalized;
  } catch (e) {
    return null;
  }
}

export function initAndroidBridge(deps) {
  if (initialized) return false;
  var d = deps || {};
  var win = d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null;
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  var emitter = d.configChangeEmitter !== undefined ? d.configChangeEmitter : configChangeEmitter;
  var regHooks = typeof d.registerHostHooks === "function" ? d.registerHostHooks : registerHostHooks;

  initialized = true;
  cachedCodecs = undefined;
  boundRegHooks = regHooks;

  boundRegHooks({
    setPreferredRefreshRate: function (fps) {
      var res = setPreferredRefreshRate(fps, win);
      return res === "reset" || (typeof res === "string" && res.indexOf("ok:") === 0);
    },
    enterPip: function () {
      return enterPictureInPicture(win);
    },
    setAutoPipOnLeave: function (enabled) {
      return setAutoPipOnLeave(enabled, win);
    },
    setBackgroundAudioEnabled: function (enabled) {
      return setBackgroundAudioEnabled(enabled, win);
    },
    notifyPlaybackState: function (playing, title) {
      return notifyPlaybackState(playing, title, win);
    },
    getHardwareCodecs: function () {
      return getHardwareCodecs(win);
    },
    updateMediaSession: function (title, channel, state, positionMs, durationMs) {
      return updateMediaSession(title, channel, state, positionMs, durationMs, win);
    },
  });

  setAutoPipOnLeave(readCfg("enableAndroidSystemPip") !== false, win);
  setBackgroundAudioEnabled(!!readCfg("enableAndroidBackgroundAudio"), win);

  if (emitter && typeof emitter.addEventListener === "function") {
    boundEmitter = emitter;
    configListener = function (evt) {
      if (!evt || !evt.detail) return;
      if (evt.detail.key === "enableAndroidSystemPip") {
        setAutoPipOnLeave(!!evt.detail.value, win);
      } else if (evt.detail.key === "enableAndroidBackgroundAudio") {
        setBackgroundAudioEnabled(!!evt.detail.value, win);
      }
    };
    boundEmitter.addEventListener("configChange", configListener);
  }

  var codecs = getHardwareCodecs(win);
  if (win && codecs) {
    win.__AXOTUBE_HARDWARE_PROFILE__ = {
      platform: "android",
      codecs: codecs,
    };
  }

  return true;
}

export function destroyAndroidBridge() {
  if (!initialized) return false;
  if (configListener && boundEmitter && typeof boundEmitter.removeEventListener === "function") {
    try {
      boundEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
  }
  var unreg = typeof boundRegHooks === "function" ? boundRegHooks : registerHostHooks;
  unreg({
    setPreferredRefreshRate: null,
    enterPip: null,
    setAutoPipOnLeave: null,
    setBackgroundAudioEnabled: null,
    notifyPlaybackState: null,
    getHardwareCodecs: null,
    updateMediaSession: null,
  });
  boundEmitter = null;
  boundRegHooks = null;
  configListener = null;
  cachedCodecs = undefined;
  initialized = false;
  return true;
}
