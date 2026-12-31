// Thin lazy facade for idle & background services (chunks/idle-services.js).
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";
import { scheduleTimeout } from "../shared/scheduler.js";

var CHUNK_ID = "idle-services";
var enabledFeatures = {};
var initializedFeatures = {};
var loadTimer = null;

function syncLoaded(mod) {
  if (!mod) return;
  var pairs = [
    ["webConfig", "initWebConfig"],
    ["standaloneDiagnostics", "initStandaloneDiagnostics"],
    ["pauseOnBlur", "initPauseOnBlur"],
    ["pictureInPicture", "initPictureInPicture"],
    ["updater", "initUpdater"],
    ["castDiscovery", "initCastDiscovery"],
  ];
  for (var i = 0; i < pairs.length; i++) {
    var key = pairs[i][0];
    var fn = pairs[i][1];
    if (enabledFeatures[key] && !initializedFeatures[key] && typeof mod[fn] === "function") {
      initializedFeatures[key] = true;
      mod[fn]();
    }
  }
}

function loadIdleServices(notifyUser) {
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
      handleChunkError("chunks:idle-services:load", err, notifyUser ? { notifyUser: true } : null);
      return null;
    }
  );
}

function scheduleLoad() {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded) {
    syncLoaded(loaded);
    return;
  }
  if (loadTimer !== null) return;
  loadTimer = scheduleTimeout(function () {
    loadTimer = null;
    loadIdleServices();
  }, 150);
}

function makePair(key, destroyFn) {
  return [
    function () {
      enabledFeatures[key] = true;
      scheduleLoad();
      return true;
    },
    function () {
      enabledFeatures[key] = false;
      initializedFeatures[key] = false;
      var loaded = getLoadedChunk(CHUNK_ID);
      if (loaded && destroyFn && typeof loaded[destroyFn] === "function") {
        return loaded[destroyFn]();
      }
      return true;
    },
  ];
}

var webConfigPair = makePair("webConfig", null);
var diagPair = makePair("standaloneDiagnostics", "destroyStandaloneDiagnostics");
var pausePair = makePair("pauseOnBlur", "destroyPauseOnBlur");
var pipPair = makePair("pictureInPicture", null);
var updaterPair = makePair("updater", null);
var castDiscPair = makePair("castDiscovery", null);

export var initWebConfigLazy = webConfigPair[0];
export var initStandaloneDiagnosticsLazy = diagPair[0];
export var destroyStandaloneDiagnosticsLazy = diagPair[1];
export var initPauseOnBlurLazy = pausePair[0];
export var destroyPauseOnBlurLazy = pausePair[1];
export var initPictureInPictureLazy = pipPair[0];
export var initUpdaterLazy = updaterPair[0];
export var initCastDiscoveryLazy = castDiscPair[0];

export function handleOverlayCommand() {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.handleOverlayCommand === "function") {
    return loaded.handleOverlayCommand.apply(null, arguments);
  }
}

export function markOverlayTransition() {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.markOverlayTransition === "function") {
    return loaded.markOverlayTransition.apply(null, arguments);
  }
}

export function enablePip() {
  var args = arguments;
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.enablePip === "function") {
    return loaded.enablePip.apply(null, args);
  }
  return loadIdleServices(true).then(function (mod) {
    if (mod && typeof mod.enablePip === "function") {
      return mod.enablePip.apply(null, args);
    }
  });
}

export function cleanupPipStyles() {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.cleanupPipStyles === "function") {
    return loaded.cleanupPipStyles.apply(null, arguments);
  }
}

export function pipToFullscreen() {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.pipToFullscreen === "function") {
    return loaded.pipToFullscreen.apply(null, arguments);
  }
  return false;
}

export function checkForUpdates() {
  var args = arguments;
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.checkForUpdates === "function") {
    return loaded.checkForUpdates.apply(null, args);
  }
  return loadIdleServices(!!args[0]).then(function (mod) {
    if (mod && typeof mod.checkForUpdates === "function") {
      return mod.checkForUpdates.apply(null, args);
    }
  });
}

export function applyUpdate() {
  var args = arguments;
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.applyUpdate === "function") {
    return loaded.applyUpdate.apply(null, args);
  }
  return loadIdleServices(true).then(function (mod) {
    if (mod && typeof mod.applyUpdate === "function") {
      return mod.applyUpdate.apply(null, args);
    }
  });
}

export function restartServiceAndExit() {
  var args = arguments;
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.restartServiceAndExit === "function") {
    return loaded.restartServiceAndExit.apply(null, args);
  }
  return loadIdleServices(true).then(function (mod) {
    if (mod && typeof mod.restartServiceAndExit === "function") {
      return mod.restartServiceAndExit.apply(null, args);
    }
  });
}

export function restartCastReceiver() {
  var args = arguments;
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded && typeof loaded.restartCastReceiver === "function") {
    return loaded.restartCastReceiver.apply(null, args);
  }
  return loadIdleServices(true).then(function (mod) {
    if (mod && typeof mod.restartCastReceiver === "function") {
      return mod.restartCastReceiver.apply(null, args);
    }
  });
}

export function showDevAccess() {
  return loadIdleServices().then(function (mod) {
    if (mod && typeof mod.showDevAccess === "function") return mod.showDevAccess();
  });
}

export function setDevAccess(choice) {
  return loadIdleServices().then(function (mod) {
    if (mod && typeof mod.setDevAccess === "function") return mod.setDevAccess(choice);
  });
}

export default checkForUpdates;
