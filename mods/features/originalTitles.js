import { buildWebContext } from "../shared/innertubeClient.js";
// 3.5 Keyless Original Titles (oEmbed primary + InnerTube neutral-locale fallback,
// optional YouTube Data API v3 ONLY for full descriptions).
// Strictly ES5 / Chromium 38-47 safe.

import { configRead, configChangeEmitter } from "../config.js";
import { fetchWithTimeout } from "../shared/fetch.js";
import { createBoundedLru } from "../shared/boundedLru.js";
import { registerManagedCache } from "./sessionStability.js";
import {
  getCurrentPlayer,
  getPlayerVideoId,
  onWatchEnter,
  onVideoChange,
} from "../shared/playerLifecycle.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";

export var ORIGINAL_TITLES_CACHE_SIZE = 250;
export var ORIGINAL_TITLES_TTL_MS = 3600000;
export var MAX_CONCURRENT_REQUESTS = 4;

var APPLIED_ATTR = "data-axo-orig-title-applied";
var PREV_TITLE_ATTR = "data-axo-orig-prev-title";

var WATCH_TITLE_SELECTORS = [
  "ytlr-video-title-tray yt-core-attributed-string",
  "ytlr-video-title-tray yt-formatted-string",
  "ytlr-watch-metadata ytlr-video-title-tray",
  "ytlr-watch-metadata yt-core-attributed-string",
  "ytlr-watch-metadata yt-formatted-string",
  "ytlr-video-title-renderer",
];

var titleCache = createBoundedLru(ORIGINAL_TITLES_CACHE_SIZE, ORIGINAL_TITLES_TTL_MS);
var inFlight = Object.create ? Object.create(null) : {};
var activeRequests = 0;
var requestQueue = [];

var initialized = false;
var unsubscribers = [];
var configListener = null;
var unregisterCache = null;
var activeWatchSeq = 0;

function isFeatureEnabled(readCfg) {
  var reader = typeof readCfg === "function" ? readCfg : configRead;
  try {
    var val = reader("enableNoTranslationTitles");
    if (val === true) return true;
    var legacy = reader("enableKeylessOriginalTitles");
    return legacy === true;
  } catch (e) {
    return false;
  }
}

function readApiKey(options, readCfg) {
  if (options && typeof options.apiKey === "string") {
    return options.apiKey.trim();
  }
  var reader = typeof readCfg === "function" ? readCfg : configRead;
  try {
    var val = reader("youtubeDataApiKey");
    return typeof val === "string" ? val.trim() : "";
  } catch (e) {
    return "";
  }
}

function enqueueConcurrent(taskFn) {
  return new Promise(function (resolve, reject) {
    requestQueue.push({ taskFn: taskFn, resolve: resolve, reject: reject });
    drainQueue();
  });
}

function drainQueue() {
  while (activeRequests < MAX_CONCURRENT_REQUESTS && requestQueue.length > 0) {
    var item = requestQueue.shift();
    activeRequests++;
    runQueuedTask(item);
  }
}

function runQueuedTask(item) {
  var p;
  try {
    p = Promise.resolve(item.taskFn());
  } catch (err) {
    activeRequests--;
    item.reject(err);
    drainQueue();
    return;
  }
  p.then(
    function (val) {
      activeRequests--;
      item.resolve(val);
      drainQueue();
    },
    function (err) {
      activeRequests--;
      item.reject(err);
      drainQueue();
    }
  );
}

function fetchViaOEmbed(videoId, doFetch, timeoutMs) {
  var url =
    "https://www.youtube.com/oembed?url=" +
    encodeURIComponent("https://www.youtube.com/watch?v=" + videoId) +
    "&format=json";

  return doFetch(url, { timeoutMs: timeoutMs })
    .then(function (res) {
      if (!res || !res.ok) return null;
      return res.json();
    })
    .then(function (data) {
      if (!data || typeof data.title !== "string") return null;
      var trimmed = data.title.trim();
      if (!trimmed) return null;
      return {
        videoId: videoId,
        title: trimmed,
        authorName: typeof data.author_name === "string" ? data.author_name.trim() : null,
        description: null,
        source: "oembed",
      };
    })
    .catch(function () {
      return null;
    });
}

function extractInnerTubeMetadata(videoId, data) {
  if (!data || typeof data !== "object") return null;
  var micro = data.microformat && data.microformat.playerMicroformatRenderer;
  var details = data.videoDetails;

  var rawTitle =
    (micro && micro.title && typeof micro.title.simpleText === "string" && micro.title.simpleText) ||
    (details && typeof details.title === "string" && details.title) ||
    "";
  var title = rawTitle.trim();
  if (!title) return null;

  var rawDesc =
    (micro && micro.description && typeof micro.description.simpleText === "string" && micro.description.simpleText) ||
    (details && typeof details.shortDescription === "string" && details.shortDescription) ||
    null;
  var authorName =
    (micro && typeof micro.ownerChannelName === "string" && micro.ownerChannelName.trim()) ||
    (details && typeof details.author === "string" && details.author.trim()) ||
    null;

  return {
    videoId: videoId,
    title: title,
    authorName: authorName,
    description: rawDesc,
    source: "innertube",
  };
}

function fetchViaInnerTube(videoId, doFetch, timeoutMs, innerTubeUrl) {
  var endpoint = innerTubeUrl || "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
  var body = JSON.stringify({
    videoId: videoId,
    context: buildWebContext({ hl: "en", gl: "US" }),
  });

  return doFetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body,
    timeoutMs: timeoutMs,
  })
    .then(function (res) {
      if (!res || !res.ok) return null;
      return res.json();
    })
    .then(function (data) {
      return extractInnerTubeMetadata(videoId, data);
    })
    .catch(function () {
      return null;
    });
}

function fetchDataApiDescription(videoId, apiKey, doFetch, timeoutMs) {
  if (!apiKey) return Promise.resolve(null);
  var url =
    "https://www.googleapis.com/youtube/v3/videos?part=snippet&id=" +
    encodeURIComponent(videoId) +
    "&key=" +
    encodeURIComponent(apiKey);

  return doFetch(url, { timeoutMs: timeoutMs })
    .then(function (res) {
      if (!res || !res.ok) return null;
      return res.json();
    })
    .then(function (data) {
      var item = data && Array.isArray(data.items) && data.items[0];
      var snippet = item && item.snippet;
      if (!snippet || typeof snippet !== "object") return null;
      return {
        title: typeof snippet.title === "string" ? snippet.title.trim() : null,
        description: typeof snippet.description === "string" ? snippet.description : null,
        channelTitle: typeof snippet.channelTitle === "string" ? snippet.channelTitle.trim() : null,
        defaultLanguage: typeof snippet.defaultLanguage === "string" ? snippet.defaultLanguage : null,
        defaultAudioLanguage:
          typeof snippet.defaultAudioLanguage === "string" ? snippet.defaultAudioLanguage : null,
        source: "youtubeDataApi",
      };
    })
    .catch(function () {
      return null;
    });
}

function fetchKeylessRecord(videoId, options) {
  var doFetch = typeof options.fetchWithTimeout === "function" ? options.fetchWithTimeout : fetchWithTimeout;
  var timeoutMs = typeof options.timeoutMs === "number" ? options.timeoutMs : 5000;
  var innerTubeUrl = typeof options.innerTubeUrl === "string" ? options.innerTubeUrl : null;

  return enqueueConcurrent(function () {
    return fetchViaOEmbed(videoId, doFetch, timeoutMs).then(function (oembedRes) {
      if (oembedRes && oembedRes.title) return oembedRes;
      return fetchViaInnerTube(videoId, doFetch, timeoutMs, innerTubeUrl);
    });
  });
}

/**
 * Keyless original title lookup (oEmbed -> InnerTube fallback).
 * NEVER uses YouTube Data API v3; zero API key required.
 */
export function fetchOriginalTitle(videoId, opts) {
  if (!videoId || typeof videoId !== "string") {
    return Promise.resolve(null);
  }
  var cleanId = videoId.trim();
  if (!cleanId) return Promise.resolve(null);

  var cached = titleCache.get(cleanId);
  if (cached && cached.title) {
    return Promise.resolve(cached.title);
  }

  var flightKey = "title:" + cleanId;
  if (inFlight[flightKey]) {
    return inFlight[flightKey];
  }

  var options = opts || {};
  var promise = fetchKeylessRecord(cleanId, options)
    .then(function (record) {
      delete inFlight[flightKey];
      if (!record || !record.title) return null;
      titleCache.set(cleanId, record);
      return record.title;
    })
    .catch(function () {
      delete inFlight[flightKey];
      return null;
    });

  inFlight[flightKey] = promise;
  return promise;
}

/**
 * Fetches original metadata.
 * Titles are ALWAYS fetched via the keyless path (oEmbed -> InnerTube).
 * Full descriptions & channel metadata via YouTube Data API v3 are ONLY fetched
 * when the user has configured an optional `youtubeDataApiKey` and `includeDescription !== false`.
 */
export function fetchOriginalMetadata(videoId, opts) {
  if (!videoId || typeof videoId !== "string") {
    return Promise.resolve(null);
  }
  var cleanId = videoId.trim();
  if (!cleanId) return Promise.resolve(null);

  var options = opts || {};
  var readCfg = typeof options.configRead === "function" ? options.configRead : configRead;
  var doFetch = typeof options.fetchWithTimeout === "function" ? options.fetchWithTimeout : fetchWithTimeout;
  var timeoutMs = typeof options.timeoutMs === "number" ? options.timeoutMs : 5000;
  var apiKey = readApiKey(options, readCfg);
  var wantDescription = options.includeDescription !== false && !!apiKey;

  var cached = titleCache.get(cleanId);
  if (cached && cached.title && (!wantDescription || cached.hasFullDescription)) {
    return Promise.resolve(cached);
  }

  var flightKey = wantDescription ? "meta:" + cleanId : "keyless:" + cleanId;
  if (inFlight[flightKey]) {
    return inFlight[flightKey];
  }

  var basePromise =
    cached && cached.title
      ? Promise.resolve(cached)
      : fetchKeylessRecord(cleanId, options);

  var promise = basePromise
    .then(function (base) {
      if (!wantDescription) {
        return base;
      }
      return enqueueConcurrent(function () {
        return fetchDataApiDescription(cleanId, apiKey, doFetch, timeoutMs);
      }).then(function (apiData) {
        if (!apiData) return base;
        var merged = {
          videoId: cleanId,
          title: (base && base.title) || apiData.title || null,
          authorName: (base && base.authorName) || apiData.channelTitle || null,
          description: apiData.description !== null ? apiData.description : base ? base.description : null,
          defaultLanguage: apiData.defaultLanguage || null,
          defaultAudioLanguage: apiData.defaultAudioLanguage || null,
          source: base ? base.source : "youtubeDataApi",
          descriptionSource: "youtubeDataApi",
          hasFullDescription: true,
        };
        return merged.title ? merged : null;
      });
    })
    .then(function (result) {
      delete inFlight[flightKey];
      if (result && result.title) {
        titleCache.set(cleanId, result);
      }
      return result || null;
    })
    .catch(function () {
      delete inFlight[flightKey];
      return null;
    });

  inFlight[flightKey] = promise;
  return promise;
}

export function applyOriginalTitleToElement(el, title, opts) {
  if (!el || typeof title !== "string") return false;
  var trimmed = title.trim();
  if (!trimmed) return false;

  var currentText = typeof el.textContent === "string" ? el.textContent.trim() : "";
  if (currentText === trimmed && typeof el.getAttribute === "function" && el.getAttribute(APPLIED_ATTR) === "1") {
    return true;
  }

  try {
    if (typeof el.getAttribute === "function" && typeof el.setAttribute === "function") {
      if (el.getAttribute(APPLIED_ATTR) !== "1") {
        el.setAttribute(PREV_TITLE_ATTR, currentText);
      }
      el.setAttribute(APPLIED_ATTR, "1");
      if (opts && opts.videoId) {
        el.setAttribute("data-axo-orig-vid", String(opts.videoId));
      }
    }
    el.textContent = trimmed;
    return true;
  } catch (e) {
    return false;
  }
}

export function restoreOriginalTitleOnElement(el) {
  if (!el || typeof el.getAttribute !== "function") return false;
  if (el.getAttribute(APPLIED_ATTR) !== "1") return false;
  try {
    var prev = el.getAttribute(PREV_TITLE_ATTR);
    if (typeof prev === "string") {
      el.textContent = prev;
    }
    if (typeof el.removeAttribute === "function") {
      el.removeAttribute(APPLIED_ATTR);
      el.removeAttribute(PREV_TITLE_ATTR);
      el.removeAttribute("data-axo-orig-vid");
    }
    return true;
  } catch (e) {
    return false;
  }
}

function findWatchTitleElement(doc) {
  if (!doc || typeof doc.querySelector !== "function") return null;
  for (var i = 0; i < WATCH_TITLE_SELECTORS.length; i++) {
    try {
      var el = doc.querySelector(WATCH_TITLE_SELECTORS[i]);
      if (el) return el;
    } catch (e) {}
  }
  return null;
}

function restoreAllAppliedElements(doc) {
  var d = doc !== undefined ? doc : typeof document !== "undefined" ? document : null;
  if (!d || typeof d.querySelectorAll !== "function") return;
  try {
    var nodes = d.querySelectorAll("[" + APPLIED_ATTR + "='1']");
    for (var i = 0; i < nodes.length; i++) {
      restoreOriginalTitleOnElement(nodes[i]);
    }
  } catch (e) {}
}

function handleActiveWatchVideo() {
  if (!initialized) return;
  if (!isFeatureEnabled()) {
    restoreAllAppliedElements();
    return;
  }
  var win = typeof window !== "undefined" ? window : null;
  var doc = typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function" && !isWatchPageActive(win, doc)) {
    return;
  }
  var player = typeof getCurrentPlayer === "function" ? getCurrentPlayer() : null;
  var videoId = typeof getPlayerVideoId === "function" ? getPlayerVideoId(player) : "";
  if (!videoId) return;

  var seq = ++activeWatchSeq;
  fetchOriginalTitle(videoId).then(function (title) {
    if (!initialized || seq !== activeWatchSeq || !title) return;
    if (!isFeatureEnabled()) return;
    var el = findWatchTitleElement(doc);
    if (el) applyOriginalTitleToElement(el, title, { videoId: videoId });
  });
}

export function getOriginalTitlesCache() {
  return titleCache;
}

export function clearOriginalTitlesCache() {
  titleCache.clear();
  inFlight = Object.create ? Object.create(null) : {};
}

export function initOriginalTitles() {
  if (initialized) return;
  initialized = true;

  if (typeof registerManagedCache === "function") {
    unregisterCache = registerManagedCache("originalTitles", titleCache);
  }

  if (typeof onWatchEnter === "function") {
    unsubscribers.push(onWatchEnter(handleActiveWatchVideo));
  }
  if (typeof onVideoChange === "function") {
    unsubscribers.push(onVideoChange(handleActiveWatchVideo));
  }

  if (
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configListener = function (event) {
      var key = event && event.detail && event.detail.key;
      if (key === "enableNoTranslationTitles" || key === "enableKeylessOriginalTitles" || key === "youtubeDataApiKey") {
        handleActiveWatchVideo();
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }

  handleActiveWatchVideo();
}

export function destroyOriginalTitles() {
  if (!initialized) return;
  initialized = false;
  activeWatchSeq++;

  if (typeof unregisterCache === "function") {
    try { unregisterCache(); } catch (e) {}
    unregisterCache = null;
  }

  for (var i = 0; i < unsubscribers.length; i++) {
    try { unsubscribers[i](); } catch (e) {}
  }
  unsubscribers = [];

  if (
    configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }

  restoreAllAppliedElements();
}

export var destroy = destroyOriginalTitles;
