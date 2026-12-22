// LG webOS platform detection, version parsing, and launch/relaunch URL helpers.
import { detectWebosPlatform } from "./webosRenewDetection.js";
export { detectWebosPlatform };
// Modeled after https://github.com/NicholasBly/youtube-webos (src/core/webos.js & launch.js).
// Avoids URL / URLSearchParams so it remains 100% safe on Chromium 38 (webOS 3) and Chromium 47 (Tizen 4).

var WEBOS_YEAR_MAP = {
  2016: 3,
  2017: 3,
  2018: 4,
  2019: 4,
  2020: 5,
  2021: 6,
};

export var QUICK_ACCESS_DESTINATIONS = {
  subscriptions: "#/subscriptions",
  music: "#/music",
  watchlater: "#/watch_later",
  watch_later: "#/watch_later",
  search: "#/search",
  home: "#/",
};

var CONTENT_INTENT_REGEX = /^.+(?=Content)/;
var YOUTUBE_ORIGIN_RE = /^https:\/\/www\.youtube\.com(?::443)?(\/|\?|#|$)/i;
var YOUTUBE_TV_PATH = "https://www.youtube.com/tv";
var YOUTUBE_TV_HASH = "#/";

export var WEBOS_ALT_COLOR_KEYCODES = {
  172: "remoteKeyRed",
  170: "remoteKeyGreen",
  167: "remoteKeyYellow",
  191: "remoteKeyBlue",
};

export var WEBOS_COLOR_KEYCODES = {
  403: "remoteKeyRed",
  404: "remoteKeyGreen",
  405: "remoteKeyYellow",
  406: "remoteKeyBlue",
  172: "remoteKeyRed",
  170: "remoteKeyGreen",
  167: "remoteKeyYellow",
  191: "remoteKeyBlue",
};

export function getWebOSKeyCode(evt) {
  if (!evt || typeof evt !== "object") return 0;
  return evt.keyCode || evt.which || evt.charCode || 0;
}

var cachedUa = null;
var cachedVersion = undefined;
var cachedLaunchParamsRaw = null;
var cachedLaunchParams = null;

export function resolveQuickAccessHash(params) {
  if (!params || typeof params !== "object") return "";
  var raw =
    params.destination !== undefined
      ? params.destination
      : params.quickAccess !== undefined
        ? params.quickAccess
        : "";
  if (typeof raw !== "string") return "";
  var key = raw.trim().toLowerCase();
  if (!key) return "";
  return Object.prototype.hasOwnProperty.call(QUICK_ACCESS_DESTINATIONS, key)
    ? QUICK_ACCESS_DESTINATIONS[key]
    : "";
}

/**
 * Returns true when running inside an LG webOS TV WebView / Homebrew app.
 */
export function isWebOS(win, nav) {
  var w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  var n = nav !== undefined ? nav : typeof navigator !== "undefined" ? navigator : null;
  if (w && (w.webOSSystem || w.PalmSystem)) {
    return true;
  }
  var ua = n && typeof n.userAgent === "string" ? n.userAgent : "";
  return /Web0S|webOS\.TV/i.test(ua);
}

/**
 * Extracts the webOS major version from the user agent string:
 * 1. `webOS.TV-YYYY` platform year (2022+ -> year - 2000; 2016-2021 via WEBOS_YEAR_MAP)
 * 2. `_TV_O18/XX.Y.Z` firmware version (major >= 33 -> webOS 25)
 * 3. `Chrome/XX` fallback (simulator environments: >=120 -> 25, >=87 -> 22, <=53 -> 4, else 6)
 * Defaults to 6 when nothing matches.
 */
export function getWebOSVersion(userAgentOverride) {
  var ua =
    userAgentOverride !== undefined
      ? String(userAgentOverride || "")
      : typeof navigator !== "undefined" && typeof navigator.userAgent === "string"
        ? navigator.userAgent
        : "";

  if (userAgentOverride === undefined && cachedVersion !== undefined && cachedUa === ua) {
    return cachedVersion;
  }

  var version = 6;

  // 1. Check Platform Year
  var platformMatch = ua.match(/webOS\.TV-(\d{4})/);
  if (platformMatch) {
    var year = parseInt(platformMatch[1], 10);
    var mapped = year >= 2022 ? year - 2000 : WEBOS_YEAR_MAP[year];
    if (mapped) {
      version = mapped;
      if (userAgentOverride === undefined) {
        cachedUa = ua;
        cachedVersion = version;
      }
      return version;
    }
  }

  // 2. Check Firmware Version (Fallback for webOS 25+)
  var firmwareMatch = ua.match(/_TV_O18\/(\d+\.\d+\.\d+)/);
  if (firmwareMatch) {
    var majorVersion = parseInt(firmwareMatch[1].split(".")[0], 10);
    if (majorVersion >= 33) {
      version = 25;
      if (userAgentOverride === undefined) {
        cachedUa = ua;
        cachedVersion = version;
      }
      return version;
    }
  }

  // 3. Fallback: Chrome version detection (for simulator environments)
  var chromeMatch = ua.match(/Chrome\/(\d+)/);
  if (chromeMatch) {
    var chromeVersion = parseInt(chromeMatch[1], 10);
    if (chromeVersion >= 120) {
      version = 25;
    } else if (chromeVersion >= 87) {
      version = 22;
    } else if (chromeVersion <= 53) {
      version = 4;
    } else {
      version = 6;
    }
  }

  if (userAgentOverride === undefined) {
    cachedUa = ua;
    cachedVersion = version;
  }
  return version;
}

/**
 * Parses `window.launchParams` once (or returns {} when absent/invalid).
 */
export function extractLaunchParams(win) {
  var w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  var raw = w ? w.launchParams : undefined;

  if (win === undefined && cachedLaunchParams && cachedLaunchParamsRaw === raw) {
    return cachedLaunchParams;
  }

  var parsed = {};
  if (raw) {
    if (typeof raw === "object") {
      parsed = raw;
    } else if (typeof raw === "string") {
      try {
        var obj = JSON.parse(raw);
        if (obj && typeof obj === "object") {
          parsed = obj;
        }
      } catch (e) {
        parsed = {};
      }
    }
  }

  if (win === undefined) {
    cachedLaunchParamsRaw = raw;
    cachedLaunchParams = parsed;
  }
  return parsed;
}

/**
 * Whether launch parameters request a specific destination (deep link, DIAL cast,
 * search, voice intent, or Quick-Access destination). Plain relaunches carry none.
 */
export function hasLaunchTarget(params) {
  if (!params || typeof params !== "object") return false;
  return !!(params.target || params.contentTarget || resolveQuickAccessHash(params));
}

function decodePart(str) {
  try {
    return decodeURIComponent(String(str).replace(/\+/g, " "));
  } catch (e) {
    return String(str);
  }
}

function encodePart(str) {
  return encodeURIComponent(String(str)).replace(/%20/g, "+");
}

function parseQuery(query) {
  var pairs = [];
  if (!query) return pairs;
  var clean = query.charAt(0) === "?" ? query.substring(1) : query;
  if (!clean) return pairs;
  var parts = clean.split("&");
  for (var i = 0; i < parts.length; i++) {
    var part = parts[i];
    if (!part) continue;
    var eq = part.indexOf("=");
    if (eq === -1) {
      pairs.push([decodePart(part), ""]);
    } else {
      pairs.push([decodePart(part.substring(0, eq)), decodePart(part.substring(eq + 1))]);
    }
  }
  return pairs;
}

function setParam(pairs, key, value) {
  var val = String(value);
  var found = false;
  var next = [];
  for (var i = 0; i < pairs.length; i++) {
    if (pairs[i][0] === key) {
      if (!found) {
        next.push([key, val]);
        found = true;
      }
    } else {
      next.push(pairs[i]);
    }
  }
  if (!found) next.push([key, val]);
  return next;
}

function appendParam(pairs, key, value) {
  pairs.push([key, String(value)]);
  return pairs;
}

function getParam(pairs, key) {
  for (var i = 0; i < pairs.length; i++) {
    if (pairs[i][0] === key) return pairs[i][1];
  }
  return null;
}

function deleteParam(pairs, key) {
  var next = [];
  for (var i = 0; i < pairs.length; i++) {
    if (pairs[i][0] !== key) next.push(pairs[i]);
  }
  return next;
}

function serializeQuery(pairs) {
  var out = [];
  for (var i = 0; i < pairs.length; i++) {
    out.push(encodePart(pairs[i][0]) + "=" + encodePart(pairs[i][1]));
  }
  return out.join("&");
}

function splitUrl(urlStr) {
  var hashIdx = urlStr.indexOf("#");
  var beforeHash = hashIdx === -1 ? urlStr : urlStr.substring(0, hashIdx);
  var hash = hashIdx === -1 ? "" : urlStr.substring(hashIdx);
  var qIdx = beforeHash.indexOf("?");
  var base = qIdx === -1 ? beforeHash : beforeHash.substring(0, qIdx);
  var query = qIdx === -1 ? "" : beforeHash.substring(qIdx + 1);
  return { base: base, params: parseQuery(query), hash: hash };
}

/**
 * Builds the YouTube TV launch URL from webOS launch/relaunch parameters.
 * Pure-JS implementation with zero URL/URLSearchParams dependency (Chrome 38/47 safe).
 */
export function buildYouTubeLaunchUrl(params) {
  var base = YOUTUBE_TV_PATH;
  var hash = YOUTUBE_TV_HASH;
  var pairs = [
    ["env_forceFullAnimation", "1"],
    ["env_enableWebSpeech", "1"],
    ["env_enableVoice", "1"],
  ];

  var safeParams = params && typeof params === "object" ? params : {};
  var contentTarget =
    safeParams.contentTarget !== undefined ? safeParams.contentTarget : safeParams.target;

  if (typeof contentTarget === "string") {
    if (YOUTUBE_ORIGIN_RE.test(contentTarget)) {
      var parsed = splitUrl(contentTarget);
      base = parsed.base;
      pairs = parsed.params;
      hash = parsed.hash;
    } else {
      if (contentTarget.indexOf("v=v=") === 0) {
        contentTarget = contentTarget.substring(2);
      }
      var extra = parseQuery(contentTarget);
      for (var i = 0; i < extra.length; i++) {
        pairs = appendParam(pairs, extra[i][0], extra[i][1]);
      }
    }
  } else if (contentTarget && typeof contentTarget === "object") {
    var intent = contentTarget.intent;
    var intentParam = contentTarget.intentParam;
    var match = typeof intent === "string" ? intent.match(CONTENT_INTENT_REGEX) : null;
    var voiceContentIntent = match && match[0] ? match[0].toLowerCase() : null;

    pairs = setParam(pairs, "inApp", "true");
    pairs = setParam(pairs, "vs", "9");
    if (voiceContentIntent) {
      pairs = setParam(pairs, "va", voiceContentIntent);
    }
    pairs = appendParam(pairs, "launch", "voice");
    if (voiceContentIntent === "search") {
      pairs = appendParam(pairs, "launch", "search");
    }
    if (intentParam !== null && intentParam !== undefined) {
      pairs = setParam(pairs, "vq", String(intentParam));
    }
  } else {
    var quickHash = resolveQuickAccessHash(safeParams);
    if (quickHash) {
      hash = quickHash;
    }
  }

  if (getParam(pairs, "theme") === "k") {
    pairs = deleteParam(pairs, "env_forceFullAnimation");
    pairs = deleteParam(pairs, "env_enableWebSpeech");
    pairs = deleteParam(pairs, "env_enableVoice");
  }

  var queryString = serializeQuery(pairs);
  return base + (queryString ? "?" + queryString : "") + hash;
}

/**
 * Navigates the current window to the YouTube TV URL constructed from webOS launch params.
 */
export function handleWebOSLaunch(params, win) {
  var url = buildYouTubeLaunchUrl(params);
  var w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  if (w && w.location) {
    w.location.href = url;
  }
  return url;
}
