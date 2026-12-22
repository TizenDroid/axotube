// Thin lazy facade for Android TV-only enhancements (chunks/platform-android.js).
// Never loads on Tizen, webOS, or non-Android browsers.
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";
import { scheduleTimeout } from "../shared/scheduler.js";

var CHUNK_ID = "platform-android";
var enabled = false;
var initialized = false;
var loadTimer = null;

function isAndroidEnv() {
  var win = typeof window !== "undefined" ? window : null;
  if (win && ((win.AxoTubeAndroid && typeof win.AxoTubeAndroid === "object") || (win.AndroidBridge && typeof win.AndroidBridge === "object"))) {
    return true;
  }
  var ua = typeof navigator !== "undefined" && navigator && typeof navigator.userAgent === "string"
    ? navigator.userAgent
    : "";
  return /Android/i.test(ua);
}

function syncLoaded(mod) {
  if (enabled && !initialized && mod && typeof mod.initAndroidTvUpgrades === "function") {
    initialized = true;
    mod.initAndroidTvUpgrades();
  }
}

function loadPlatformAndroid() {
  if (!enabled || !isAndroidEnv()) return Promise.resolve(null);
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded) {
    syncLoaded(loaded);
    return Promise.resolve(loaded);
  }
  return loadChunk(CHUNK_ID).then(
    function (mod) {
      if (mod) syncLoaded(mod);
      return mod;
    },
    function (err) {
      handleChunkError("chunks:platform-android:load", err);
      return null;
    }
  );
}

export function initAndroidTvUpgradesLazy() {
  if (!isAndroidEnv()) return false;
  enabled = true;
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded) {
    syncLoaded(loaded);
    return true;
  }
  if (loadTimer === null) {
    loadTimer = scheduleTimeout(function () {
      loadTimer = null;
      loadPlatformAndroid();
    }, 150);
  }
  return true;
}

export function destroyAndroidTvUpgradesLazy() {
  enabled = false;
  initialized = false;
  if (typeof loadTimer === "function") {
    try {
      loadTimer();
    } catch (e) {}
    loadTimer = null;
  }
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.destroyAndroidTvUpgrades === "function") {
    return loaded.destroyAndroidTvUpgrades();
  }
  return true;
}
