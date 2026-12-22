// Thin lazy facade for LG webOS-only enhancements (chunks/platform-webos.js).
// Never loads on Tizen, Android, or desktop browsers.
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";
import { isWebOS } from "../shared/webos.js";
import { onWatchEnter } from "../shared/playerLifecycle.js";

var CHUNK_ID = "platform-webos";
var enabled = false;
var initialized = false;
var unsubWatchEnter = null;

function syncLoaded(mod) {
  if (enabled && !initialized && mod && typeof mod.initWebosNoReloadSpeed === "function") {
    initialized = true;
    mod.initWebosNoReloadSpeed();
  }
}

function loadPlatformWebos() {
  if (!enabled || !isWebOS()) return Promise.resolve(null);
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
      handleChunkError("chunks:platform-webos:load", err);
      return null;
    }
  );
}

export function initWebosNoReloadSpeedLazy() {
  if (!isWebOS()) return false;
  enabled = true;
  if (!unsubWatchEnter && typeof onWatchEnter === "function") {
    unsubWatchEnter = onWatchEnter(
      function () {
        loadPlatformWebos();
      },
      { immediate: true }
    );
  }
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded) syncLoaded(loaded);
  return true;
}

export function destroyWebosNoReloadSpeedLazy() {
  enabled = false;
  initialized = false;
  if (typeof unsubWatchEnter === "function") {
    try {
      unsubWatchEnter();
    } catch (e) {}
    unsubWatchEnter = null;
  }
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.destroyWebosNoReloadSpeed === "function") {
    return loaded.destroyWebosNoReloadSpeed();
  }
  return true;
}
