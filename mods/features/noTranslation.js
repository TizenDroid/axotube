// Disable Forced Translations:
//  1) enableNoTranslationAudio  - switches auto-dubbed/translated audio tracks back
//     to the original audio track once per video ID on the Watch page.
//  2) enableNoTranslationTitles - fetches original video title via YouTube's public
//     oEmbed endpoint (no API key required) with bounded LRU cache (200 entries) and
//     in-flight dedupe, or YouTube Data API v3 when optional `youtubeDataApiKey` is set.
//     Applies cleanly on Watch page title element without conflicting with DeArrow.
// ES5 / Chromium 38-47 safe.
import { configRead, configChangeEmitter } from "../config.js";
import { fetchWithTimeout } from "../shared/fetch.js";
import { createBoundedCache } from "../shared/boundedCache.js";
import {
  PlayerController,
  getCurrentPlayer,
  getPlayerVideoId,
  onWatchEnter,
  onWatchLeave,
  onVideoChange,
} from "../shared/playerLifecycle.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { deArrowTitleFor, getDeArrowData } from "./deArrow.js";

export var MAX_NO_TRANSLATION_CACHE_ENTRIES = 200;
var TITLE_SELECTORS = [
  'ytlr-video-metadata-renderer [idomkey="title"]',
  'ytlr-watch-metadata [idomkey="title"]',
  ".ytLrVideoMetadataRendererTitle",
  ".ytLrWatchMetadataTitle",
  "ytlr-video-title-renderer",
];
var APPLIED_ATTR = "data-axotube-notranslate-applied";
var PREV_TEXT_ATTR = "data-axotube-notranslate-prev";
var VIDEO_ID_ATTR = "data-axotube-notranslate-vid";

var metadataCache = createBoundedCache(MAX_NO_TRANSLATION_CACHE_ENTRIES);
var inFlightByVideoId = {};
var switchedAudioVideoIds = {};

var initialized = false;
var unsubscribers = [];
var configListener = null;
var hashListener = null;
var retryTimers = [];
var activeTitleSeq = 0;

function clearRetryTimers() {
  for (var i = 0; i < retryTimers.length; i++) {
    clearTimeout(retryTimers[i]);
  }
  retryTimers = [];
}

function getTrackField(track, key) {
  if (!track || typeof track !== "object") return undefined;
  if (track[key] !== undefined && track[key] !== null) return track[key];
  if (track.captionTrack && typeof track.captionTrack === "object") {
    if (track.captionTrack[key] !== undefined && track.captionTrack[key] !== null) {
      return track.captionTrack[key];
    }
  }
  return undefined;
}

export function isOriginalAudioTrack(track) {
  if (!track || typeof track !== "object") return false;
  if (getTrackField(track, "isOriginal") === true) return true;
  var audioTrackId = String(getTrackField(track, "audioTrackId") || "");
  if (audioTrackId) {
    if (/\.4$/.test(audioTrackId) || audioTrackId.toLowerCase().indexOf("original") !== -1) {
      return true;
    }
  }
  var displayName = String(getTrackField(track, "displayName") || "").toLowerCase();
  if (displayName.indexOf("original") !== -1) return true;
  var name = String(getTrackField(track, "name") || "").toLowerCase();
  if (name.indexOf("original") !== -1) return true;
  var id = String(getTrackField(track, "id") || "").toLowerCase();
  if (id.indexOf("original") !== -1 || /\.4$/.test(id)) return true;
  var xtags = String(getTrackField(track, "xtags") || "").toLowerCase();
  if (xtags.indexOf("acont=original") !== -1) return true;
  return false;
}

export function isAutoDubbedAudioTrack(track) {
  if (!track || typeof track !== "object") return false;
  if (isOriginalAudioTrack(track)) return false;
  if (getTrackField(track, "isAutoDubbed") === true) return true;
  var audioTrackId = String(getTrackField(track, "audioTrackId") || "").toLowerCase();
  if (/\.10$/.test(audioTrackId) || audioTrackId.indexOf("dub") !== -1 || audioTrackId.indexOf("auto") !== -1) {
    return true;
  }
  var displayName = String(getTrackField(track, "displayName") || "").toLowerCase();
  var name = String(getTrackField(track, "name") || "").toLowerCase();
  var combined = displayName + " " + name;
  if (
    combined.indexOf("auto-dubbed") !== -1 ||
    combined.indexOf("auto dubbed") !== -1 ||
    combined.indexOf("dubbed") !== -1 ||
    combined.indexOf("translated") !== -1
  ) {
    return true;
  }
  var xtags = String(getTrackField(track, "xtags") || "").toLowerCase();
  if (xtags.indexOf("acont=dubbed") !== -1) return true;
  return false;
}

export function selectOriginalAudioTrack(tracks) {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  for (var i = 0; i < tracks.length; i++) {
    if (isOriginalAudioTrack(tracks[i])) return tracks[i];
  }
  return null;
}

export function applyOriginalAudioTrack(playerOverride, videoIdOverride, opts) {
  var options = opts || {};
  var readCfg = typeof options.configRead === "function" ? options.configRead : configRead;
  if (!readCfg("enableNoTranslationAudio")) return false;
  if (!options.skipWatchCheck) {
    var win = options.window !== undefined ? options.window : typeof window !== "undefined" ? window : null;
    var doc = options.document !== undefined ? options.document : typeof document !== "undefined" ? document : null;
    if (typeof isWatchPageActive === "function" && !isWatchPageActive(win, doc)) {
      return false;
    }
  }
  var player = playerOverride || getCurrentPlayer();
  if (!player || typeof player.getAvailableAudioTracks !== "function" || typeof player.setAudioTrack !== "function") {
    return false;
  }
  var videoId = videoIdOverride || getPlayerVideoId(player);
  if (!videoId) return false;
  if (!options.force && switchedAudioVideoIds[videoId]) return false;

  var tracks = null;
  try {
    tracks = player.getAvailableAudioTracks();
  } catch (e) {
    return false;
  }
  if (!Array.isArray(tracks) || tracks.length === 0) return false;

  var originalTrack = selectOriginalAudioTrack(tracks);
  if (!originalTrack) return false;

  var activeTrack = null;
  if (typeof player.getAudioTrack === "function") {
    try {
      activeTrack = player.getAudioTrack();
    } catch (e) {
      activeTrack = null;
    }
  }
  if (activeTrack && isOriginalAudioTrack(activeTrack)) {
    switchedAudioVideoIds[videoId] = true;
    return false;
  }
  // Switch if active track is explicitly auto-dubbed/translated, OR if an active track
  // exists and is not the original track (e.g., YouTube defaulted to a translated dub).
  var shouldSwitch = !activeTrack || isAutoDubbedAudioTrack(activeTrack) || !isOriginalAudioTrack(activeTrack);
  if (!shouldSwitch) return false;

  try {
    player.setAudioTrack(originalTrack);
    switchedAudioVideoIds[videoId] = true;
    return true;
  } catch (e) {
    return false;
  }
}

export function getCachedOriginalMetadata(videoId) {
  if (!videoId) return null;
  return metadataCache.get(videoId) || null;
}

export function clearNoTranslationCache() {
  metadataCache.clear();
  inFlightByVideoId = {};
  switchedAudioVideoIds = {};
}

export function fetchOriginalMetadata(videoId, opts) {
  if (!videoId || typeof videoId !== "string") {
    return Promise.resolve(null);
  }
  var cached = metadataCache.get(videoId);
  if (cached) return Promise.resolve(cached);
  if (inFlightByVideoId[videoId]) return inFlightByVideoId[videoId];

  var options = opts || {};
  var readCfg = typeof options.configRead === "function" ? options.configRead : configRead;
  var doFetch = typeof options.fetchWithTimeout === "function" ? options.fetchWithTimeout : fetchWithTimeout;
  var timeoutMs = typeof options.timeoutMs === "number" ? options.timeoutMs : 5000;
  var apiKey = typeof options.apiKey === "string" ? options.apiKey.trim() : String(readCfg("youtubeDataApiKey") || "").trim();

  function fetchOEmbed() {
    var oembedUrl =
      "https://www.youtube.com/oembed?url=" +
      encodeURIComponent("https://www.youtube.com/watch?v=" + videoId) +
      "&format=json";
    return doFetch(oembedUrl, { timeoutMs: timeoutMs })
      .then(function (res) {
        if (!res || !res.ok) return null;
        return res.json();
      })
      .then(function (data) {
        if (!data || typeof data.title !== "string" || !data.title.trim()) return null;
        return {
          title: data.title.trim(),
          description: null,
          source: "oembed",
        };
      })
      .catch(function () {
        return null;
      });
  }

  function fetchDataApi() {
    var apiUrl =
      "https://www.googleapis.com/youtube/v3/videos?part=snippet&id=" +
      encodeURIComponent(videoId) +
      "&key=" +
      encodeURIComponent(apiKey);
    return doFetch(apiUrl, { timeoutMs: timeoutMs })
      .then(function (res) {
        if (!res || !res.ok) return null;
        return res.json();
      })
      .then(function (data) {
        var snippet = data && Array.isArray(data.items) && data.items[0] && data.items[0].snippet;
        if (!snippet || typeof snippet.title !== "string" || !snippet.title.trim()) return null;
        return {
          title: snippet.title.trim(),
          description: typeof snippet.description === "string" ? snippet.description : null,
          source: "youtubeDataApi",
        };
      })
      .catch(function () {
        return null;
      });
  }

  var promise = (apiKey
    ? fetchDataApi().then(function (res) {
        return res || fetchOEmbed();
      })
    : fetchOEmbed()
  ).then(function (result) {
    delete inFlightByVideoId[videoId];
    if (result) {
      metadataCache.set(videoId, result);
    }
    return result;
  });

  inFlightByVideoId[videoId] = promise;
  return promise;
}

function findWatchTitleElement(docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.querySelector !== "function") return null;
  for (var i = 0; i < TITLE_SELECTORS.length; i++) {
    try {
      var el = doc.querySelector(TITLE_SELECTORS[i]);
      if (el) return el;
    } catch (e) {}
  }
  return null;
}

function hasActiveDeArrowTitle(videoId, readCfg) {
  if (!readCfg("enableDeArrowTitles")) return false;
  try {
    var da = getDeArrowData(videoId);
    return !!(da && deArrowTitleFor(da));
  } catch (e) {
    return false;
  }
}

export function applyOriginalTitleToDom(videoId, title, docOverride, opts) {
  if (!videoId || !title) return false;
  var options = opts || {};
  var readCfg = typeof options.configRead === "function" ? options.configRead : configRead;
  if (hasActiveDeArrowTitle(videoId, readCfg)) return false;

  var el = findWatchTitleElement(docOverride);
  if (!el) return false;

  if (typeof el.getAttribute === "function" && el.getAttribute(APPLIED_ATTR) !== "1") {
    if (typeof el.setAttribute === "function") {
      el.setAttribute(PREV_TEXT_ATTR, String(el.textContent || ""));
    }
  }
  if (el.textContent !== title) {
    el.textContent = title;
  }
  if (typeof el.setAttribute === "function") {
    el.setAttribute(APPLIED_ATTR, "1");
    el.setAttribute(VIDEO_ID_ATTR, videoId);
  }
  return true;
}

export function restoreOriginalTitleInDom(docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.querySelectorAll !== "function") return 0;
  var nodes = doc.querySelectorAll("[" + APPLIED_ATTR + '="1"]');
  var restored = 0;
  for (var i = 0; i < nodes.length; i++) {
    var el = nodes[i];
    var prev = typeof el.getAttribute === "function" ? el.getAttribute(PREV_TEXT_ATTR) : null;
    if (typeof prev === "string") {
      el.textContent = prev;
    }
    if (typeof el.removeAttribute === "function") {
      el.removeAttribute(APPLIED_ATTR);
      el.removeAttribute(PREV_TEXT_ATTR);
      el.removeAttribute(VIDEO_ID_ATTR);
    }
    restored++;
  }
  return restored;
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
    if (!switched && !switchedAudioVideoIds[videoId]) {
      clearRetryTimers();
      retryTimers.push(
        setTimeout(function () {
          if (initialized) applyOriginalAudioTrack(null, videoId);
        }, 800),
      );
      retryTimers.push(
        setTimeout(function () {
          if (initialized) applyOriginalAudioTrack(null, videoId);
        }, 2500),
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
    handleActiveVideo();
  };
  if (typeof onWatchEnter === "function" && typeof onWatchLeave === "function") {
    unsubscribers.push(onWatchEnter(onRouteRefresh));
    unsubscribers.push(onWatchLeave(clearRetryTimers));
    if (typeof onVideoChange === "function") {
      unsubscribers.push(onVideoChange(onRouteRefresh));
    }
  } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    hashListener = onRouteRefresh;
    window.addEventListener("hashchange", hashListener, false);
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
          restoreOriginalTitleInDom();
        }
        handleActiveVideo();
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }

  handleActiveVideo();
}

export function destroyNoTranslation() {
  if (!initialized) return;
  initialized = false;
  activeTitleSeq++;
  clearRetryTimers();

  for (var i = 0; i < unsubscribers.length; i++) {
    try {
      unsubscribers[i]();
    } catch (e) {}
  }
  unsubscribers = [];

  if (hashListener && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("hashchange", hashListener, false);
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
