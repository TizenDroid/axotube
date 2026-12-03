// Disable Forced Translations coordinator.
// Delegates metadata caching/fetching, original audio track switching, and scoped
// DOM title/tile restoration to focused sub-modules under mods/features/noTranslation/.
// Strictly ES5 / Chromium 38-47 safe.
import { configRead, configChangeEmitter } from "../config.js";
import {
  PlayerController,
  getCurrentPlayer,
  getPlayerVideoId,
  onWatchEnter,
  onWatchLeave,
  onVideoChange,
} from "../shared/playerLifecycle.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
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
var focusDebounceTimer = null;
var focusTitleSeq = 0;
var retryTimers = [];
var activeTitleSeq = 0;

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
  var win = typeof window !== "undefined" ? window : null;
  var doc = typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function" && isWatchPageActive(win, doc)) return;
  focusDebounceTimer = scheduleTimeout(function () {
    focusDebounceTimer = null;
    if (!initialized || !configRead("enableNoTranslationTitles")) return;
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
      scheduleHomeFocusCheck(event && event.target ? event.target : null);
    };
    document.addEventListener("focusin", focusInListener, true);
  }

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
        key === "youtubeDataApiKey"
      ) {
        if (!configRead("enableNoTranslationTitles")) {
          clearFocusDebounce();
          restoreOriginalTitleInDom();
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
