// SponsorBlock segment fetcher, bounded cache, highlight/full-sponsor extraction,
// and anonymous community voting. ES5 / Chromium 38-47 safe.
import { configRead } from "../../config.js";
import { getJSON } from "../../shared/getJSON.js";
import { requestJsonWithRetry } from "../../shared/apiClient.js";
import { createBoundedCache } from "../../shared/boundedCache.js";

export var FETCH_TIMEOUT_MS = 4000;
export var SB_USER_ID_STORAGE_KEY = "axotube:sb:uid";

export var SERVERS = [
  "https://sponsor.ajay.app/api",
  "https://sponsorblock.inf.re/api",
];

export var CATEGORIES = [
  "sponsor",
  "intro",
  "outro",
  "interaction",
  "selfpromo",
  "preview",
  "filler",
  "music_offtopic",
  "poi_highlight",
];

export var ACTION_TYPES = ["skip", "poi", "full"];

// The settings key that enables each skippable category.
export var ENABLE_KEYS = {
  sponsor: "enableSponsorBlockSponsor",
  intro: "enableSponsorBlockIntro",
  outro: "enableSponsorBlockOutro",
  interaction: "enableSponsorBlockInteraction",
  selfpromo: "enableSponsorBlockSelfPromo",
  preview: "enableSponsorBlockPreview",
  filler: "enableSponsorBlockFiller",
  music_offtopic: "enableSponsorBlockMusicOfftopic",
};

export var COLORS = {
  sponsor: "#00d400",
  intro: "#00ffff",
  outro: "#0202ed",
  interaction: "#cc00ff",
  selfpromo: "#ffff00",
  preview: "#008fd6",
  filler: "#7300FF",
  music_offtopic: "#ff9900",
  poi_highlight: "#9b044c",
};

export var segmentCache = createBoundedCache(60);

export function colorOf(category) {
  return COLORS[category] || "blue";
}

// What a category does now. A category the settings disable is "off"; one listed in
// sponsorBlockManualSkips is "show"; the rest are "skip".
export function modeOf(category, manual) {
  if (category === "poi_highlight") {
    return configRead("enableSponsorBlockHighlight") ? "highlight" : "off";
  }
  var key = ENABLE_KEYS[category];
  if (!key || !configRead(key)) return "off";
  return manual.indexOf(category) !== -1 ? "show" : "skip";
}

// Keeps only usable segments from the API's answer for one video, sorted by start
// (then longest first, so an enclosing segment comes before the ones inside it).
// Extracts poi_highlight timestamps (`out.highlight`) and full-video sponsor flags
// (`out.hasFullSponsor`, `out.fullSegments`).
export function normalize(entries) {
  var out = [];
  var videoDuration = 0;
  var highlight = null;
  var fullSegments = [];
  var hasFullSponsor = false;

  if (!Array.isArray(entries)) {
    out.videoDuration = 0;
    out.highlight = null;
    out.hasFullSponsor = false;
    out.fullSegments = fullSegments;
    return out;
  }

  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    if (!entry || typeof entry.category !== "string") continue;
    if (typeof entry.votes === "number" && entry.votes < 0) continue;
    if (typeof entry.videoDuration === "number" && entry.videoDuration > videoDuration) {
      videoDuration = entry.videoDuration;
    }

    var uuid = String(entry.UUID || "");
    if (entry.actionType === "full") {
      fullSegments.push({
        key: uuid || entry.category + ":full",
        uuid: uuid,
        category: entry.category,
        actionType: "full",
      });
      if (entry.category === "sponsor" || entry.category === "selfpromo") {
        hasFullSponsor = true;
      }
      continue;
    }

    if (!Array.isArray(entry.segment)) continue;
    var start = entry.segment[0];
    var end = entry.segment[1];
    if (typeof start !== "number" || typeof end !== "number" || !isFinite(start) || !isFinite(end)) {
      continue;
    }
    var isHighlight = entry.category === "poi_highlight";
    if (!(start >= 0) || (isHighlight ? !(end >= start) : !(end > start))) continue;
    if (entry.actionType && entry.actionType !== "skip" && !(isHighlight && entry.actionType === "poi")) {
      continue;
    }

    var segObj = {
      key: String(entry.UUID || entry.category + ":" + start + ":" + end),
      uuid: uuid || String(entry.category + ":" + start + ":" + end),
      category: entry.category,
      actionType: entry.actionType || (isHighlight ? "poi" : "skip"),
      segment: [start, end],
      start: start,
      end: end,
      mode: "off",
    };
    if (isHighlight && !highlight) {
      highlight = segObj;
    }
    out.push(segObj);
  }

  out.sort(function (a, b) {
    return a.start - b.start || b.end - a.end;
  });
  out.videoDuration = videoDuration;
  out.highlight = highlight;
  out.hasFullSponsor = hasFullSponsor;
  out.fullSegments = fullSegments;
  return out;
}

// Asks both servers for the segments of one video, by its full ID. The first answer
// wins: a 404 is an answer (no segments), a list is an answer, a failure is not.
// Resolves null only when neither server answered. abort() drops both requests.
export function requestSegments(videoID) {
  var requests = [];
  var settled = false;
  var abortAll = function () {
    for (var i = 0; i < requests.length; i++) requests[i].abort();
  };
  var query =
    "videoID=" +
    encodeURIComponent(videoID) +
    "&service=YouTube&categories=" +
    encodeURIComponent(JSON.stringify(CATEGORIES)) +
    "&actionTypes=" +
    encodeURIComponent(JSON.stringify(ACTION_TYPES));

  var promise = new Promise(function (resolve) {
    var failures = 0;
    var finish = function (value) {
      if (settled) return;
      settled = true;
      abortAll();
      resolve(value);
    };
    var fail = function () {
      failures += 1;
      if (failures === SERVERS.length) finish(null);
    };
    for (var i = 0; i < SERVERS.length; i++) {
      var url = SERVERS[i] + "/skipSegments?" + query;
      var request =
        typeof requestJsonWithRetry === "function"
          ? requestJsonWithRetry(url, {
              service: "sponsorblock",
              timeoutMs: FETCH_TIMEOUT_MS,
              maxRetries: 2,
              backoffMs: [400, 1000],
              requestKey: url,
            })
          : getJSON(url, FETCH_TIMEOUT_MS);
      requests.push(request);
      request.promise.then(function (data) {
        if (data === null) finish([]);
        else if (Array.isArray(data)) finish(data);
        else fail();
      }, fail);
    }
  });

  return {
    promise: promise,
    abort: function () {
      settled = true;
      abortAll();
    },
  };
}

function generateHex32() {
  var hex = "";
  var i;
  if (typeof crypto !== "undefined" && crypto && typeof crypto.getRandomValues === "function") {
    try {
      var bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      for (i = 0; i < bytes.length; i++) {
        var h = bytes[i].toString(16);
        hex += h.length < 2 ? "0" + h : h;
      }
      if (/^[0-9a-f]{32}$/.test(hex)) return hex;
    } catch (e) {}
  }
  hex = "";
  var chars = "0123456789abcdef";
  for (i = 0; i < 32; i++) {
    hex += chars.charAt(Math.floor(Math.random() * 16));
  }
  return hex;
}

var memoryFallbackUid = null;

export function getOrCreateSponsorBlockUserId(storageOverride) {
  var store =
    storageOverride !== undefined
      ? storageOverride
      : typeof localStorage !== "undefined"
        ? localStorage
        : null;
  if (store && typeof store.getItem === "function") {
    try {
      var existing = store.getItem(SB_USER_ID_STORAGE_KEY);
      if (typeof existing === "string" && /^[0-9a-f]{32}$/i.test(existing)) {
        return existing.toLowerCase();
      }
    } catch (e) {}
  }
  var uid = memoryFallbackUid || generateHex32();
  memoryFallbackUid = uid;
  if (store && typeof store.setItem === "function") {
    try {
      store.setItem(SB_USER_ID_STORAGE_KEY, uid);
    } catch (e) {}
  }
  return uid;
}

function postVoteToUrl(url, fetchOverride) {
  var fetchFn =
    typeof fetchOverride === "function"
      ? fetchOverride
      : typeof fetch === "function"
        ? fetch
        : null;
  if (fetchFn) {
    return fetchFn(url, { method: "POST" }).then(function (res) {
      if (res && (res.ok || (typeof res.status === "number" && res.status >= 200 && res.status < 300))) {
        return true;
      }
      throw new Error("HTTP " + (res ? res.status : 0));
    });
  }
  if (typeof XMLHttpRequest === "function") {
    return new Promise(function (resolve, reject) {
      try {
        var xhr = new XMLHttpRequest();
        xhr.open("POST", url, true);
        xhr.timeout = FETCH_TIMEOUT_MS;
        xhr.onload = function () {
          if (xhr.status >= 200 && xhr.status < 300) resolve(true);
          else reject(new Error("HTTP " + xhr.status));
        };
        xhr.onerror = function () {
          reject(new Error("Network error"));
        };
        xhr.ontimeout = function () {
          reject(new Error("Timeout"));
        };
        xhr.send(null);
      } catch (e) {
        reject(e);
      }
    });
  }
  return Promise.reject(new Error("No HTTP client available"));
}

// Votes on a SponsorBlock segment: voteType 1 = upvote, 0 = downvote.
export function voteOnSegment(uuid, voteType, opts) {
  var id = typeof uuid === "string" ? uuid.trim() : "";
  var type = Number(voteType);
  if (!id || (type !== 0 && type !== 1)) {
    return Promise.resolve({ ok: false, error: "invalid_arguments" });
  }
  var options = opts || {};
  var userID = getOrCreateSponsorBlockUserId(options.storage);
  var servers = Array.isArray(options.servers) && options.servers.length ? options.servers : SERVERS;
  var query =
    "UUID=" +
    encodeURIComponent(id) +
    "&userID=" +
    encodeURIComponent(userID) +
    "&type=" +
    encodeURIComponent(String(type));

  var index = 0;
  function tryNext() {
    if (index >= servers.length) {
      return Promise.resolve({ ok: false, uuid: id, voteType: type, userID: userID, error: "request_failed" });
    }
    var server = servers[index++];
    var url = server + "/voteOnSponsorTime?" + query;
    return postVoteToUrl(url, options.fetch).then(
      function () {
        return { ok: true, uuid: id, voteType: type, userID: userID, server: server };
      },
      function () {
        return tryNext();
      },
    );
  }

  return tryNext();
}

export function getCachedSponsorBlockSegments(videoID) {
  if (!videoID) return null;
  return segmentCache.get(videoID) || null;
}

export function fetchSponsorBlockSegments(videoID) {
  if (!videoID) return Promise.resolve(null);
  var cached = segmentCache.get(videoID);
  if (cached) return Promise.resolve(cached);
  var req = requestSegments(videoID);
  return req.promise.then(
    function (entries) {
      if (!entries) return null;
      var segments = normalize(entries);
      segmentCache.set(videoID, segments);
      return segments;
    },
    function () {
      return null;
    },
  );
}

export function prefetchSponsorBlock(videoID) {
  if (!videoID || !configRead("enableSponsorBlock")) return Promise.resolve(null);
  var cached = segmentCache.get(videoID);
  if (cached) return Promise.resolve(cached);
  return fetchSponsorBlockSegments(videoID);
}
