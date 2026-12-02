// Disable Forced Translations:
//  1) enableNoTranslationAudio  - switches auto-dubbed/translated audio tracks back
//     to the original audio track once per video ID on the Watch page.
//  2) enableNoTranslationTitles - fetches original video title via YouTube's public
//     oEmbed endpoint (no API key required) with bounded LRU cache (200 entries) and
//     in-flight dedupe, or YouTube Data API v3 when optional `youtubeDataApiKey` is set.
//     Applies cleanly on Watch page title element AND on focused Home/Browse/Search
//     tiles (250ms debounce, max 1 request per focused tile) without conflicting with DeArrow.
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
export var FOCUS_TITLE_DEBOUNCE_MS = 250;
export var TILE_ORIG_TITLE_ATTR = "data-axo-orig-title";

var TITLE_SELECTORS = [
  'ytlr-video-metadata-renderer [idomkey="title"]',
  'ytlr-watch-metadata [idomkey="title"]',
  ".ytLrVideoMetadataRendererTitle",
  ".ytLrWatchMetadataTitle",
  "ytlr-video-title-renderer",
];
var TILE_TITLE_SELECTORS = [
  'ytlr-tile-metadata-renderer [idomkey="title"]',
  '[idomkey="title"]',
  ".ytLrTileMetadataRendererTitle",
  ".ytLrTileHeaderRendererTitle",
  "yt-formatted-string.title",
  ".title",
  "h3",
  '[role="heading"]',
];
var APPLIED_ATTR = "data-axotube-notranslate-applied";
var PREV_TEXT_ATTR = "data-axotube-notranslate-prev";
var VIDEO_ID_ATTR = "data-axotube-notranslate-vid";
var TILE_VID_ATTR = "data-axo-notrans-vid";
var VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
var THUMB_ID_RE = /\/vi(?:_webp)?\/([a-zA-Z0-9_-]{11})\//;

var metadataCache = createBoundedCache(MAX_NO_TRANSLATION_CACHE_ENTRIES);
var inFlightByVideoId = {};
var switchedAudioVideoIds = {};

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
    clearTimeout(retryTimers[i]);
  }
  retryTimers = [];
}

function clearFocusDebounce() {
  if (focusDebounceTimer !== null) {
    clearTimeout(focusDebounceTimer);
    focusDebounceTimer = null;
  }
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

export function isAdOrShortsTile(tile) {
  if (!tile) return true;
  var tag = tile.tagName ? String(tile.tagName).toLowerCase() : "";
  if (
    tag.indexOf("ad-") !== -1 ||
    tag.indexOf("-ad-") !== -1 ||
    tag.indexOf("promoted") !== -1 ||
    tag.indexOf("reel") !== -1 ||
    tag.indexOf("shorts") !== -1
  ) {
    return true;
  }
  var cls = typeof tile.className === "string" ? tile.className.toLowerCase() : "";
  if (cls.indexOf("shorts") !== -1 || cls.indexOf("reel") !== -1 || /(?:^|\s)ad(?:$|\s|-)/.test(cls)) {
    return true;
  }
  if (typeof tile.getAttribute === "function") {
    var contentType = String(tile.getAttribute("content-type") || "").toLowerCase();
    if (contentType === "ad" || contentType === "shorts" || contentType === "reel") return true;
    if (
      tile.getAttribute("data-ad") === "true" ||
      tile.getAttribute("is-ad") !== null ||
      tile.getAttribute("data-is-shorts") === "true" ||
      tile.getAttribute("is-shorts") !== null
    ) {
      return true;
    }
  }
  if (typeof tile.querySelector === "function") {
    try {
      if (
        tile.querySelector(
          'ytlr-ad-badge-renderer, .ad-badge, [data-ad="true"], a[href*="/shorts/"], [overlay-style="SHORTS"]'
        )
      ) {
        return true;
      }
    } catch (e) {}
  }
  return false;
}

export function extractTileVideoId(tile) {
  if (!tile || isAdOrShortsTile(tile)) return null;
  if (typeof tile.getAttribute === "function") {
    var direct =
      tile.getAttribute("data-video-id") ||
      tile.getAttribute("video-id") ||
      tile.getAttribute("content-id");
    if (typeof direct === "string" && VIDEO_ID_RE.test(direct)) return direct;
  }
  var root = tile.shadowRoot || tile;
  if (typeof root.querySelector === "function") {
    var img = root.querySelector("img");
    if (img && img.src) {
      var imgMatch = THUMB_ID_RE.exec(String(img.src));
      if (imgMatch) return imgMatch[1];
    }
  }
  if (tile.style && tile.style.backgroundImage) {
    var selfBg = THUMB_ID_RE.exec(String(tile.style.backgroundImage));
    if (selfBg) return selfBg[1];
  }
  if (typeof root.querySelectorAll === "function") {
    var bgNodes = root.querySelectorAll('[style*="background-image"]');
    for (var i = 0; i < bgNodes.length; i++) {
      var st = bgNodes[i] && bgNodes[i].style;
      if (st && st.backgroundImage) {
        var bgMatch = THUMB_ID_RE.exec(String(st.backgroundImage));
        if (bgMatch) return bgMatch[1];
      }
    }
  }
  if (typeof root.querySelector === "function") {
    var link = root.querySelector('a[href*="v="]');
    if (link && link.href) {
      var hrefMatch = /[?&]v=([a-zA-Z0-9_-]{11})/.exec(String(link.href));
      if (hrefMatch) return hrefMatch[1];
    }
  }
  return null;
}

function findTileTitleElement(tile) {
  if (!tile || typeof tile.querySelector !== "function") return null;
  for (var i = 0; i < TILE_TITLE_SELECTORS.length; i++) {
    try {
      var el = tile.querySelector(TILE_TITLE_SELECTORS[i]);
      if (el) return el;
    } catch (e) {}
  }
  return null;
}

export function applyOriginalTitleToTile(tile, videoId, title, opts) {
  if (!tile || !videoId || !title) return false;
  var options = opts || {};
  var readCfg = typeof options.configRead === "function" ? options.configRead : configRead;
  if (hasActiveDeArrowTitle(videoId, readCfg)) return false;

  var el = findTileTitleElement(tile);
  if (!el) return false;

  var hasOrig = typeof el.getAttribute === "function" && el.getAttribute(TILE_ORIG_TITLE_ATTR) !== null;
  var prevVid = typeof el.getAttribute === "function" ? el.getAttribute(TILE_VID_ATTR) : null;
  if (!hasOrig || (prevVid && prevVid !== videoId)) {
    if (typeof el.setAttribute === "function") {
      el.setAttribute(TILE_ORIG_TITLE_ATTR, String(el.textContent || ""));
    }
  }
  if (el.textContent !== title) {
    el.textContent = title;
  }
  if (typeof el.setAttribute === "function") {
    el.setAttribute(TILE_VID_ATTR, videoId);
  }
  return true;
}

function findFocusedTile(target, doc) {
  var node = target || (doc && doc.activeElement) || null;
  if (node) {
    if (typeof node.closest === "function") {
      var found = node.closest("ytlr-tile-renderer");
      if (found) return found;
    } else {
      for (var cur = node; cur && cur !== doc; cur = cur.parentNode) {
        var tag = cur.tagName ? String(cur.tagName).toLowerCase() : "";
        if (tag === "ytlr-tile-renderer") return cur;
      }
    }
  }
  if (doc && typeof doc.querySelector === "function") {
    var zylon = doc.querySelector("ytlr-tile-renderer.zylon-focus") || doc.querySelector(".zylon-focus");
    if (zylon) {
      var zTag = zylon.tagName ? String(zylon.tagName).toLowerCase() : "";
      if (zTag === "ytlr-tile-renderer") return zylon;
      if (typeof zylon.closest === "function") {
        var parentTile = zylon.closest("ytlr-tile-renderer");
        if (parentTile) return parentTile;
      }
    }
  }
  return null;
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
  focusDebounceTimer = setTimeout(function () {
    focusDebounceTimer = null;
    if (!initialized || !configRead("enableNoTranslationTitles")) return;
    handleHomeFocusTile(target);
  }, FOCUS_TITLE_DEBOUNCE_MS);
}

export function restoreOriginalTitleInDom(docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.querySelectorAll !== "function") return 0;
  var restored = 0;

  var watchNodes = doc.querySelectorAll("[" + APPLIED_ATTR + '="1"]');
  for (var i = 0; i < watchNodes.length; i++) {
    var el = watchNodes[i];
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

  var tileNodes = doc.querySelectorAll("[" + TILE_ORIG_TITLE_ATTR + "]");
  for (var j = 0; j < tileNodes.length; j++) {
    var tileEl = tileNodes[j];
    var orig = typeof tileEl.getAttribute === "function" ? tileEl.getAttribute(TILE_ORIG_TITLE_ATTR) : null;
    if (typeof orig === "string") {
      tileEl.textContent = orig;
    }
    if (typeof tileEl.removeAttribute === "function") {
      tileEl.removeAttribute(TILE_ORIG_TITLE_ATTR);
      tileEl.removeAttribute(TILE_VID_ATTR);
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
        }, 800)
      );
      retryTimers.push(
        setTimeout(function () {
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
  } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    hashListener = onRouteRefresh;
    window.addEventListener("hashchange", hashListener, false);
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
