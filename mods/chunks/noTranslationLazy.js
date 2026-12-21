// Thin lazy facade for Disable Forced Translations (chunks/no-translation.js).
// Loads chunks/no-translation.js when enableNoTranslationAudio OR
// enableNoTranslationTitles is enabled: on boot (idle/deferred) if titles are
// enabled so Home/Browse focus-title restoration works immediately, on watch enter,
// or when toggled on in settings. Strictly ES5-safe.
import { configRead, configChangeEmitter } from "../config.js";
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";
import { onWatchEnter } from "../shared/playerLifecycle.js";

import { scheduleTimeout } from "../shared/scheduler.js";
var enabled = false;
var chunkInitialized = false;
var unsubWatchEnter = null;
var configListener = null;
var bootIdleTimer = null;
var bootIdleId = null;

function isNoTranslationEnabled() {
  return !!(configRead("enableNoTranslationAudio") || configRead("enableNoTranslationTitles"));
}

function clearBootIdleLoad() {
  if (bootIdleTimer !== null) {
    bootIdleTimer();
    bootIdleTimer = null;
  }
  if (bootIdleId !== null && typeof cancelIdleCallback === "function") {
    try {
      cancelIdleCallback(bootIdleId);
    } catch (e) {}
    bootIdleId = null;
  }
}

function scheduleBootTitleLoad() {
  clearBootIdleLoad();
  if (!enabled || !configRead("enableNoTranslationTitles")) return;
  if (getLoadedChunk("no-translation")) {
    ensureInit(getLoadedChunk("no-translation"));
    return;
  }
  var run = function () {
    bootIdleTimer = null;
    bootIdleId = null;
    if (enabled && configRead("enableNoTranslationTitles")) {
      loadNoTranslationIfEnabled();
    }
  };
  if (typeof requestIdleCallback === "function") {
    try {
      bootIdleId = requestIdleCallback(run, { timeout: 1500 });
      return;
    } catch (e) {
      bootIdleId = null;
    }
  }
  bootIdleTimer = scheduleTimeout(run, 250);
}

function ensureInit(mod) {
  if (enabled && !chunkInitialized && mod && typeof mod.initNoTranslation === "function") {
    chunkInitialized = true;
    mod.initNoTranslation();
  }
}

export function loadNoTranslationIfEnabled() {
  if (!enabled || !isNoTranslationEnabled()) {
    return Promise.resolve(null);
  }
  var loaded = getLoadedChunk("no-translation");
  if (loaded) {
    ensureInit(loaded);
    return Promise.resolve(loaded);
  }
  return loadChunk("no-translation").then(
    function (mod) {
      if (mod) ensureInit(mod);
      return mod;
    },
    function (err) {
      handleChunkError("chunks:no-translation:load", err);
      return null;
    }
  );
}

export function initNoTranslationLazy() {
  enabled = true;
  var loaded = getLoadedChunk("no-translation");
  if (loaded && isNoTranslationEnabled()) {
    ensureInit(loaded);
  } else if (configRead("enableNoTranslationTitles")) {
    scheduleBootTitleLoad();
  }
  if (!unsubWatchEnter && typeof onWatchEnter === "function") {
    unsubWatchEnter = onWatchEnter(
      function () {
        loadNoTranslationIfEnabled();
      },
      { immediate: true }
    );
  }
  if (
    !configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configListener = function (event) {
      var key = event && event.detail && event.detail.key;
      if (key === "enableNoTranslationAudio" || key === "enableNoTranslationTitles") {
        if (isNoTranslationEnabled()) {
          loadNoTranslationIfEnabled();
        }
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
  return true;
}

export function destroyNoTranslationLazy() {
  enabled = false;
  chunkInitialized = false;
  clearBootIdleLoad();
  if (typeof unsubWatchEnter === "function") {
    try {
      unsubWatchEnter();
    } catch (e) {}
    unsubWatchEnter = null;
  }
  if (
    configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }
  var loaded = getLoadedChunk("no-translation");
  if (loaded && typeof loaded.destroyNoTranslation === "function") {
    return loaded.destroyNoTranslation();
  }
  return true;
}

var v188BootEnabled = {};
var v188BootInited = {};
var v188BootTimer = null;

function syncV188Boot(mod) {
  if (!mod) return;
  var pairs = [
    ["scrollBoost", "initScrollBoost"],
    ["exitLifecycle", "initExitLifecycle"],
    ["voiceCapability", "initVoiceCapability"],
  ];
  for (var i = 0; i < pairs.length; i++) {
    var k = pairs[i][0];
    var fn = pairs[i][1];
    if (v188BootEnabled[k] && !v188BootInited[k] && typeof mod[fn] === "function") {
      v188BootInited[k] = true;
      mod[fn]();
    }
  }
}

function loadV188BootChunk() {
  var loaded = getLoadedChunk("no-translation");
  if (loaded) {
    syncV188Boot(loaded);
    return Promise.resolve(loaded);
  }
  return loadChunk("no-translation").then(
    function (mod) {
      if (mod) syncV188Boot(mod);
      return mod;
    },
    function (err) {
      handleChunkError("chunks:no-translation:load", err);
      return null;
    }
  );
}

function scheduleV188BootLoad() {
  var loaded = getLoadedChunk("no-translation");
  if (loaded) {
    syncV188Boot(loaded);
    return;
  }
  if (v188BootTimer !== null) return;
  v188BootTimer = scheduleTimeout(function () {
    v188BootTimer = null;
    loadV188BootChunk();
  }, 150);
}

function makeV188BootPair(key, destroyFn) {
  return [
    function () {
      v188BootEnabled[key] = true;
      scheduleV188BootLoad();
      return true;
    },
    function () {
      v188BootEnabled[key] = false;
      v188BootInited[key] = false;
      var loaded = getLoadedChunk("no-translation");
      if (loaded && typeof loaded[destroyFn] === "function") return loaded[destroyFn]();
      return true;
    },
  ];
}

var _sb = makeV188BootPair("scrollBoost", "destroyScrollBoost");
var _el = makeV188BootPair("exitLifecycle", "destroyExitLifecycle");
var _vc = makeV188BootPair("voiceCapability", "destroyVoiceCapability");
export var initScrollBoostLazy = _sb[0];
export var destroyScrollBoostLazy = _sb[1];
export var initExitLifecycleLazy = _el[0];
export var destroyExitLifecycleLazy = _el[1];
export var initVoiceCapabilityLazy = _vc[0];
export var destroyVoiceCapabilityLazy = _vc[1];
