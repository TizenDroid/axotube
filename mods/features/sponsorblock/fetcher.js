// SponsorBlock segment fetcher, bounded cache, highlight/full-sponsor extraction,
// v6 per-category mode resolution, and anonymous community voting.
// ES5 / Chromium 38-47 safe.
import { configRead } from "../../config.js";
import { getJSON } from "../../shared/getJSON.js";
import { requestJsonWithRetry } from "../../shared/apiClient.js";
import { createBoundedCache } from "../../shared/boundedCache.js";
import { debugLog } from "../../shared/debugLog.js";

export var FETCH_TIMEOUT_MS = 4000;
export var SB_USER_ID_STORAGE_KEY = "axotube:sb:uid";

export var SERVERS = [
  "https://sponsor.ajay.app/api",
  "https://sponsorblock.inf.re/api",
];

// 3rd fallback mirror used ONLY if both primary and mirror fail.
export var FALLBACK_SERVERS = [
  "https://api.sponsor.ajay.app/api",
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
  "exclusive_access",
  "chapter",
  "hook",
];

export var ACTION_TYPES = ["skip", "mute", "poi", "full", "chapter"];

export var CATEGORY_MODES = ["skip", "manual", "mute", "overlay", "off"];

// The settings key that enables each category (legacy boolean compatibility).
export var ENABLE_KEYS = {
  sponsor: "enableSponsorBlockSponsor",
  intro: "enableSponsorBlockIntro",
  outro: "enableSponsorBlockOutro",
  interaction: "enableSponsorBlockInteraction",
  selfpromo: "enableSponsorBlockSelfPromo",
  preview: "enableSponsorBlockPreview",
  filler: "enableSponsorBlockFiller",
  music_offtopic: "enableSponsorBlockMusicOfftopic",
  exclusive_access: "enableSponsorBlockExclusiveAccess",
  chapter: "enableSponsorBlockChapter",
  hook: "enableSponsorBlockHook",
};

export var COLORS = {
  sponsor: "#00d400",
  intro: "#00ffff",
  outro: "#0202ed",
  interaction: "#cc00ff",
  selfpromo: "#ffff00",
  preview: "#008fd6",
  filler: "#7300ff",
  music_offtopic: "#ff9900",
  poi_highlight: "#ff1684",
  exclusive_access: "#008a5c",
  chapter: "#ffd700",
  hook: "#395699",
};

export var segmentCache = createBoundedCache(60);

function safeConfigRead(key) {
  try {
    return typeof configRead === "function" ? configRead(key) : undefined;
  } catch (e) {
    return undefined;
  }
}

export function colorOf(category) {
  return COLORS[category] || "blue";
}

export function normalizeCategoryMode(raw, category) {
  if (typeof raw !== "string") return null;
  var val = raw.trim().toLowerCase();
  if (!val) return null;
  if (val === "skip" || val === "auto" || val === "autoskip") return "skip";
  if (val === "manual" || val === "show" || val === "prompt") return "manual";
  if (val === "mute" || val === "mute_only") return "mute";
  if (val === "overlay" || val === "bar_only" || val === "bar" || val === "show_in_seek_bar") {
    return "overlay";
  }
  if (val === "off" || val === "disabled" || val === "ignore" || val === "none") return "off";
  if (val === "highlight" && category === "poi_highlight") return "highlight";
  return null;
}

export function parseCategoryModesConfig(raw) {
  if (!raw) return null;
  if (typeof raw === "string") {
    try {
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch (e) {
      return null;
    }
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw;
  }
  return null;
}

// Resolves the effective SponsorBlock v6 mode for a category:
//   "skip" | "manual" | "mute" | "overlay" | "highlight" | "off"
// Priority:
//   1. Explicit entry in `sponsorBlockCategoryModes` (object or JSON string)
//   2. `poi_highlight` -> `enableSponsorBlockHighlight` ("highlight" / "off")
//   3. Legacy boolean `ENABLE_KEYS[category]` -> if falsy, "off"
//   4. `sponsorBlockMuteCategories` array -> "mute"
//   5. `sponsorBlockManualSkips` array -> "manual"
//   6. Non-skippable info categories (`exclusive_access`, `chapter`) -> "overlay"
//   7. Default for enabled skippable categories -> "skip"
export function modeOf(category, manual, categoryModesOverride, muteCategoriesOverride) {
  if (typeof category !== "string" || !category) return "off";

  var rawModes =
    categoryModesOverride !== undefined
      ? categoryModesOverride
      : safeConfigRead("sponsorBlockCategoryModes");
  var modeMap = parseCategoryModesConfig(rawModes);
  if (modeMap && Object.prototype.hasOwnProperty.call(modeMap, category)) {
    var explicit = normalizeCategoryMode(modeMap[category], category);
    if (explicit) return explicit;
  }

  if (category === "poi_highlight") {
    return safeConfigRead("enableSponsorBlockHighlight") ? "highlight" : "off";
  }

  var key = ENABLE_KEYS[category];
  if (!key) return "off";
  var enabledVal = safeConfigRead(key);

  var rawMute =
    muteCategoriesOverride !== undefined
      ? muteCategoriesOverride
      : safeConfigRead("sponsorBlockMuteCategories");
  var muteList = Array.isArray(rawMute) ? rawMute : [];
  if (muteList.indexOf(category) !== -1) {
    if (enabledVal === false) return "off";
    return "mute";
  }

  if (!enabledVal) return "off";

  var manualList = Array.isArray(manual) ? manual : [];
  if (manualList.indexOf(category) !== -1) return "manual";

  if (category === "exclusive_access" || category === "chapter") {
    return "overlay";
  }

  return "skip";
}

// Keeps only usable segments from the API's answer for one video, sorted by start
// (then longest first, so an enclosing segment comes before the ones inside it).
// Extracts poi_highlight timestamps (`out.highlight`) and full-video sponsor flags
// (`out.hasFullSponsor`, `out.hasExclusiveAccess`, `out.fullSegments`).
export function normalize(entries) {
  var out = [];
  var videoDuration = 0;
  var highlight = null;
  var fullSegments = [];
  var hasFullSponsor = false;
  var hasExclusiveAccess = false;

  if (!Array.isArray(entries)) {
    out.videoDuration = 0;
    out.highlight = null;
    out.hasFullSponsor = false;
    out.hasExclusiveAccess = false;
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
      if (entry.category === "exclusive_access") {
        hasExclusiveAccess = true;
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
    var isChapter = entry.category === "chapter" || entry.actionType === "chapter";
    if (!(start >= 0) || (isHighlight ? !(end >= start) : !(end > start))) continue;

    var actionType = entry.actionType || (isHighlight ? "poi" : isChapter ? "chapter" : "skip");
    if (
      actionType !== "skip" &&
      actionType !== "mute" &&
      actionType !== "chapter" &&
      !(isHighlight && actionType === "poi")
    ) {
      continue;
    }

    var segObj = {
      key: String(entry.UUID || entry.category + ":" + start + ":" + end),
      uuid: uuid || String(entry.category + ":" + start + ":" + end),
      category: entry.category,
      actionType: actionType,
      description: typeof entry.description === "string" ? entry.description : "",
      segment: [start, end],
      start: start,
      end: end,
      apiEnd: end,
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
  out.hasExclusiveAccess = hasExclusiveAccess;
  out.fullSegments = fullSegments;
  return out;
}

// Asks both primary servers for the segments of one video, by its full ID. The first answer
// wins: a 404 is an answer (no segments), a list is an answer, a failure is not.
// Falls back to FALLBACK_SERVERS (api.sponsor.ajay.app/api) ONLY if both primary and mirror fail.
// Resolves null only when no server answered. abort() drops all active requests.
export function requestSegments(videoID) {
  var requests = [];
  var settled = false;
  var abortAll = function () {
    for (var i = 0; i < requests.length; i++) {
      if (requests[i] && typeof requests[i].abort === "function") {
        requests[i].abort();
      }
    }
  };
  var query =
    "videoID=" +
    encodeURIComponent(videoID) +
    "&service=YouTube&categories=" +
    encodeURIComponent(JSON.stringify(CATEGORIES)) +
    "&actionTypes=" +
    encodeURIComponent(JSON.stringify(ACTION_TYPES));

  function makeReq(url) {
    return typeof requestJsonWithRetry === "function"
      ? requestJsonWithRetry(url, {
          service: "sponsorblock",
          timeoutMs: FETCH_TIMEOUT_MS,
          maxRetries: 2,
          backoffMs: [400, 1000],
          requestKey: url,
        })
      : getJSON(url, FETCH_TIMEOUT_MS);
  }

  var promise = new Promise(function (resolve) {
    var failures = 0;
    var finish = function (value) {
      if (settled) return;
      settled = true;
      abortAll();
      resolve(value);
    };
    var tryFallbacks = function (idx) {
      if (settled) return;
      if (!FALLBACK_SERVERS || idx >= FALLBACK_SERVERS.length) {
        finish(null);
        return;
      }
      var fbUrl = FALLBACK_SERVERS[idx] + "/skipSegments?" + query;
      var fbReq = makeReq(fbUrl);
      requests.push(fbReq);
      fbReq.promise.then(
        function (data) {
          if (data === null) finish([]);
          else if (Array.isArray(data)) finish(data);
          else tryFallbacks(idx + 1);
        },
        function () {
          tryFallbacks(idx + 1);
        },
      );
    };
    var fail = function () {
      if (settled) return;
      failures += 1;
      if (failures === SERVERS.length) tryFallbacks(0);
    };
    for (var i = 0; i < SERVERS.length; i++) {
      var url = SERVERS[i] + "/skipSegments?" + query;
      var request = makeReq(url);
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
      if (!entries) {
        debugLog("sponsorblock", "no answer for", videoID);
        return null;
      }
      var segments = normalize(entries);
      segmentCache.set(videoID, segments);
      debugLog("sponsorblock", entries.length, "segments for", videoID);
      return segments;
    },
    function () {
      return null;
    },
  );
}

export function prefetchSponsorBlock(videoID) {
  if (!videoID || !safeConfigRead("enableSponsorBlock")) return Promise.resolve(null);
  var cached = segmentCache.get(videoID);
  if (cached) return Promise.resolve(cached);
  return fetchSponsorBlockSegments(videoID);
}
