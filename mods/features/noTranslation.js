// Disable Forced Translations coordinator.
// Delegates metadata caching/fetching, original audio track switching, and scoped
// DOM title/tile restoration to focused sub-modules under mods/features/noTranslation/.
// Strictly ES5 / Chromium 38-47 safe.
import { configRead, configChangeEmitter } from "../config.js";
import { subscribeDom } from "../shared/domBus.js";
import { isUltraPerformance } from "../shared/performanceMode.js";
import {
  PlayerController,
  getCurrentPlayer,
  getPlayerVideoId,
  onWatchEnter,
  onWatchLeave,
  onVideoChange,
} from "../shared/playerLifecycle.js";
import { isWatchPageActive, hasOpenOverlayInDom } from "../shared/ytSelectors.js";
import {
  MAX_NO_TRANSLATION_CACHE_ENTRIES,
  hasSwitchedAudio,
  getCachedOriginalMetadata,
  clearNoTranslationCache,
  fetchOriginalMetadata,
} from "./noTranslation/cache.js";
import {
  isOriginalAudioTrack,
  isAutoDubbedAudioTrack,
  selectOriginalAudioTrack,
  applyOriginalAudioTrack,
} from "./noTranslation/audioTrack.js";
import {
  TILE_ORIG_TITLE_ATTR,
  hasActiveDeArrowTitle,
  applyOriginalTitleToDom,
  isAdOrShortsTile,
  extractTileVideoId,
  applyOriginalTitleToTile,
  findFocusedTile,
  restoreOriginalTitleInDom,
} from "./noTranslation/domTitles.js";

import { subscribeRoute } from "../shared/eventBus.js";
import { scheduleTimeout } from "../shared/scheduler.js";
export {
  MAX_NO_TRANSLATION_CACHE_ENTRIES,
  TILE_ORIG_TITLE_ATTR,
  isOriginalAudioTrack,
  isAutoDubbedAudioTrack,
  selectOriginalAudioTrack,
  applyOriginalAudioTrack,
  getCachedOriginalMetadata,
  clearNoTranslationCache,
  fetchOriginalMetadata,
  applyOriginalTitleToDom,
  isAdOrShortsTile,
  extractTileVideoId,
  applyOriginalTitleToTile,
  restoreOriginalTitleInDom,
};

export var FOCUS_TITLE_DEBOUNCE_MS = 250;

var initialized = false;
var unsubscribers = [];
var configListener = null;
var hashListener = null;
var focusInListener = null;
var keyUpListener = null;
var zylonFocusUnsub = null;
var focusDebounceTimer = null;
var focusTitleSeq = 0;
var retryTimers = [];
var activeTitleSeq = 0;

function isUltraMode() {
  return typeof isUltraPerformance === "function" ? !!isUltraPerformance() : false;
}

function isWatchOrOverlayBlocked(win, doc) {
  try { if (typeof isWatchPageActive === "function" && isWatchPageActive(win, doc)) return true; } catch (e) {}
  try { if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(doc, win)) return true; } catch (e) {}
  return false;
}

function clearRetryTimers() {
  for (var i = 0; i < retryTimers.length; i++) {
    if (typeof retryTimers[i] === "function") retryTimers[i]();
  }
  retryTimers = [];
}

function clearFocusDebounce() {
  if (focusDebounceTimer !== null) {
    if (typeof focusDebounceTimer === "function") focusDebounceTimer();
    focusDebounceTimer = null;
  }
}

function disconnectZylonFocusObserver() {
  if (typeof zylonFocusUnsub === "function") {
    try {
      zylonFocusUnsub();
    } catch (e) {}
    zylonFocusUnsub = null;
  }
}

function syncZylonFocusObserver() {
  var need = initialized && !!configRead("enableNoTranslationTitles") && !isUltraMode();
  if (!need) {
    disconnectZylonFocusObserver();
    return;
  }
  if (zylonFocusUnsub || typeof subscribeDom !== "function") return;
  try {
    zylonFocusUnsub = subscribeDom(
      function (mutations) {
        if (!initialized || !configRead("enableNoTranslationTitles") || isUltraMode()) return;
        if (isWatchOrOverlayBlocked(typeof window !== "undefined" ? window : null, typeof document !== "undefined" ? document : null)) return;
        if (!mutations || !mutations.length) return;
        for (var i = 0; i < mutations.length; i++) {
          var m = mutations[i];
          if (!m || m.type !== "attributes" || m.attributeName !== "class") continue;
          var el = m.target;
          if (el && el.classList && el.classList.contains("zylon-focus")) {
            scheduleHomeFocusCheck(el);
            return;
          }
        }
      },
      { debounceMs: FOCUS_TITLE_DEBOUNCE_MS }
    );
  } catch (e) {
    zylonFocusUnsub = null;
  }
}

export function handleHomeFocusTile(target, opts) {
  var options = opts || {};
  var readCfg = typeof options.configRead === "function" ? options.configRead : configRead;
  if (!readCfg("enableNoTranslationTitles")) return Promise.resolve(false);
  var win = options.window !== undefined ? options.window : typeof window !== "undefined" ? window : null;
  var doc = options.document !== undefined ? options.document : typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function" && isWatchPageActive(win, doc)) {
    return Promise.resolve(false);
  }
  var tile = findFocusedTile(target, doc);
  if (!tile) return Promise.resolve(false);
  var videoId = extractTileVideoId(tile);
  if (!videoId) return Promise.resolve(false);
  if (hasActiveDeArrowTitle(videoId, readCfg)) return Promise.resolve(false);

  var seq = ++focusTitleSeq;
  return fetchOriginalMetadata(videoId, options).then(function (meta) {
    if ((!options.skipInitCheck && !initialized) || seq !== focusTitleSeq || !meta || !meta.title) {
      return false;
    }
    if (!readCfg("enableNoTranslationTitles")) return false;
    if (typeof isWatchPageActive === "function" && isWatchPageActive(win, doc)) return false;
    return applyOriginalTitleToTile(tile, videoId, meta.title, options);
  });
}

function scheduleHomeFocusCheck(target) {
  clearFocusDebounce();
  if (!initialized || !configRead("enableNoTranslationTitles")) return;
  if (isUltraMode()) return;
  var win = typeof window !== "undefined" ? window : null;
  var doc = typeof document !== "undefined" ? document : null;
  if (isWatchOrOverlayBlocked(win, doc)) return;
  focusDebounceTimer = scheduleTimeout(function () {
    focusDebounceTimer = null;
    if (!initialized || !configRead("enableNoTranslationTitles") || isUltraMode()) return;
    handleHomeFocusTile(target);
  }, FOCUS_TITLE_DEBOUNCE_MS);
}

function handleActiveVideo() {
  if (!initialized) return;
  var audioOn = !!configRead("enableNoTranslationAudio");
  var titlesOn = !!configRead("enableNoTranslationTitles");
  if (!audioOn && !titlesOn) {
    restoreOriginalTitleInDom();
    return;
  }
  var win = typeof window !== "undefined" ? window : null;
  var doc = typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function" && !isWatchPageActive(win, doc)) {
    return;
  }
  var player = getCurrentPlayer();
  var videoId = getPlayerVideoId(player);
  if (!videoId) return;

  if (audioOn) {
    var switched = applyOriginalAudioTrack(player, videoId);
    if (!switched && !hasSwitchedAudio(videoId)) {
      clearRetryTimers();
      retryTimers.push(
        scheduleTimeout(function () {
          if (initialized) applyOriginalAudioTrack(null, videoId);
        }, 800)
      );
      retryTimers.push(
        scheduleTimeout(function () {
          if (initialized) applyOriginalAudioTrack(null, videoId);
        }, 2500)
      );
    }
  }

  if (titlesOn && !hasActiveDeArrowTitle(videoId, configRead)) {
    var seq = ++activeTitleSeq;
    fetchOriginalMetadata(videoId).then(function (meta) {
      if (!initialized || seq !== activeTitleSeq || !meta || !meta.title) return;
      if (!configRead("enableNoTranslationTitles")) return;
      applyOriginalTitleToDom(videoId, meta.title);
    });
  }
}

export function initNoTranslation() {
  if (initialized) return;
  initialized = true;

  if (typeof PlayerController !== "undefined" && PlayerController && typeof PlayerController.on === "function") {
    if (typeof onVideoChange !== "function") {
      unsubscribers.push(PlayerController.on("videoChange", function () {
        clearRetryTimers();
        handleActiveVideo();
      }));
    }
    unsubscribers.push(PlayerController.on("play", function () {
      handleActiveVideo();
    }));
  }

  var onRouteRefresh = function () {
    clearRetryTimers();
    clearFocusDebounce();
    handleActiveVideo();
  };
  if (typeof onWatchEnter === "function" && typeof onWatchLeave === "function") {
    unsubscribers.push(onWatchEnter(onRouteRefresh));
    unsubscribers.push(onWatchLeave(function () {
      clearRetryTimers();
      scheduleHomeFocusCheck(null);
    }));
    if (typeof onVideoChange === "function") {
      unsubscribers.push(onVideoChange(onRouteRefresh));
    }
  } else if (typeof subscribeRoute === "function") {
    hashListener = subscribeRoute(onRouteRefresh);
  }

  if (typeof document !== "undefined" && document && typeof document.addEventListener === "function") {
    focusInListener = function (event) {
      if (isWatchOrOverlayBlocked(typeof window !== "undefined" ? window : null, typeof document !== "undefined" ? document : null)) return;
      scheduleHomeFocusCheck(event && event.target ? event.target : null);
    };
    document.addEventListener("focusin", focusInListener, true);

    keyUpListener = function (event) {
      var code = event ? event.keyCode : 0;
      if (code >= 37 && code <= 40) {
        if (isWatchOrOverlayBlocked(typeof window !== "undefined" ? window : null, typeof document !== "undefined" ? document : null)) return;
        scheduleHomeFocusCheck(null);
      }
    };
    document.addEventListener("keyup", keyUpListener, true);
  }

  syncZylonFocusObserver();

  if (
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configListener = function (event) {
      var key = event && event.detail && event.detail.key;
      if (
        key === "enableNoTranslationAudio" ||
        key === "enableNoTranslationTitles" ||
        key === "youtubeDataApiKey" ||
        key === "performanceMode" ||
        key === "enablePerformanceMode"
      ) {
        syncZylonFocusObserver();
        if (!configRead("enableNoTranslationTitles") || isUltraMode()) {
          clearFocusDebounce();
          if (!configRead("enableNoTranslationTitles")) restoreOriginalTitleInDom();
        } else {
          scheduleHomeFocusCheck(null);
        }
        handleActiveVideo();
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }

  handleActiveVideo();
  scheduleHomeFocusCheck(null);
}

export function destroyNoTranslation() {
  if (!initialized) return;
  initialized = false;
  activeTitleSeq++;
  focusTitleSeq++;
  clearRetryTimers();
  clearFocusDebounce();
  disconnectZylonFocusObserver();

  for (var i = 0; i < unsubscribers.length; i++) {
    try {
      unsubscribers[i]();
    } catch (e) {}
  }
  unsubscribers = [];

  if (focusInListener && typeof document !== "undefined" && document && typeof document.removeEventListener === "function") {
    document.removeEventListener("focusin", focusInListener, true);
    focusInListener = null;
  }

  if (keyUpListener && typeof document !== "undefined" && document && typeof document.removeEventListener === "function") {
    document.removeEventListener("keyup", keyUpListener, true);
    keyUpListener = null;
  }

  if (hashListener && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    if (typeof hashListener === "function") hashListener();
    hashListener = null;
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

  restoreOriginalTitleInDom();
}

export var destroy = destroyNoTranslation;
