// Original video metadata cache and oEmbed / YouTube Data API v3 fetcher.
// Strictly ES5 / Chromium 38-47 safe.
import { configRead } from "../../config.js";
import { fetchWithTimeout } from "../../shared/fetch.js";
import { createBoundedCache } from "../../shared/boundedCache.js";

export var MAX_NO_TRANSLATION_CACHE_ENTRIES = 200;

var metadataCache = createBoundedCache(MAX_NO_TRANSLATION_CACHE_ENTRIES);
var inFlightByVideoId = {};
var switchedAudioVideoIds = {};

export function hasSwitchedAudio(videoId) {
  return !!(videoId && switchedAudioVideoIds[videoId]);
}

export function markSwitchedAudio(videoId) {
  if (videoId) switchedAudioVideoIds[videoId] = true;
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
  var apiKey =
    typeof options.apiKey === "string"
      ? options.apiKey.trim()
      : String(readCfg("youtubeDataApiKey") || "").trim();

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
