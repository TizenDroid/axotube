// LG webOS platform detection, version parsing, and launch/relaunch URL helpers.
// Modeled after https://github.com/NicholasBly/youtube-webos (src/core/webos.js & launch.js).
// Avoids URL / URLSearchParams so it remains 100% safe on Chromium 38 (webOS 3) and Chromium 47 (Tizen 4).

const WEBOS_YEAR_MAP = {
  2016: 3,
  2017: 3,
  2018: 4,
  2019: 4,
  2020: 5,
  2021: 6,
};

const CONTENT_INTENT_REGEX = /^.+(?=Content)/;
const YOUTUBE_ORIGIN_RE = /^https:\/\/www\.youtube\.com(?::443)?(\/|\?|#|$)/i;
const YOUTUBE_TV_PATH = "https://www.youtube.com/tv";
const YOUTUBE_TV_HASH = "#/";

let cachedUa = null;
let cachedVersion = undefined;
let cachedLaunchParamsRaw = null;
let cachedLaunchParams = null;

/**
 * Returns true when running inside an LG webOS TV WebView / Homebrew app.
 */
export function isWebOS(win, nav) {
  const w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  const n = nav !== undefined ? nav : typeof navigator !== "undefined" ? navigator : null;
  if (w && (w.webOSSystem || w.PalmSystem)) {
    return true;
  }
  const ua = n && typeof n.userAgent === "string" ? n.userAgent : "";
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
  const ua =
    userAgentOverride !== undefined
      ? String(userAgentOverride || "")
      : typeof navigator !== "undefined" && typeof navigator.userAgent === "string"
        ? navigator.userAgent
        : "";

  if (userAgentOverride === undefined && cachedVersion !== undefined && cachedUa === ua) {
    return cachedVersion;
  }

  let version = 6;

  // 1. Check Platform Year
  const platformMatch = ua.match(/webOS\.TV-(\d{4})/);
  if (platformMatch) {
    const year = parseInt(platformMatch[1], 10);
    const mapped = year >= 2022 ? year - 2000 : WEBOS_YEAR_MAP[year];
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
  const firmwareMatch = ua.match(/_TV_O18\/(\d+\.\d+\.\d+)/);
  if (firmwareMatch) {
    const majorVersion = parseInt(firmwareMatch[1].split(".")[0], 10);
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
  const chromeMatch = ua.match(/Chrome\/(\d+)/);
  if (chromeMatch) {
    const chromeVersion = parseInt(chromeMatch[1], 10);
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
  const w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  const raw = w ? w.launchParams : undefined;

  if (win === undefined && cachedLaunchParams && cachedLaunchParamsRaw === raw) {
    return cachedLaunchParams;
  }

  let parsed = {};
  if (raw) {
    if (typeof raw === "object") {
      parsed = raw;
    } else if (typeof raw === "string") {
      try {
        const obj = JSON.parse(raw);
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
 * search, or voice intent). Plain relaunches carry neither `target` nor `contentTarget`.
 */
export function hasLaunchTarget(params) {
  if (!params || typeof params !== "object") return false;
  return !!(params.target || params.contentTarget);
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
  const pairs = [];
  if (!query) return pairs;
  const clean = query.charAt(0) === "?" ? query.substring(1) : query;
  if (!clean) return pairs;
  const parts = clean.split("&");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq === -1) {
      pairs.push([decodePart(part), ""]);
    } else {
      pairs.push([decodePart(part.substring(0, eq)), decodePart(part.substring(eq + 1))]);
    }
  }
  return pairs;
}

function setParam(pairs, key, value) {
  const val = String(value);
  let found = false;
  const next = [];
  for (let i = 0; i < pairs.length; i++) {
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
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i][0] === key) return pairs[i][1];
  }
  return null;
}

function deleteParam(pairs, key) {
  const next = [];
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i][0] !== key) next.push(pairs[i]);
  }
  return next;
}

function serializeQuery(pairs) {
  const out = [];
  for (let i = 0; i < pairs.length; i++) {
    out.push(encodePart(pairs[i][0]) + "=" + encodePart(pairs[i][1]));
  }
  return out.join("&");
}

function splitUrl(urlStr) {
  const hashIdx = urlStr.indexOf("#");
  const beforeHash = hashIdx === -1 ? urlStr : urlStr.substring(0, hashIdx);
  const hash = hashIdx === -1 ? "" : urlStr.substring(hashIdx);
  const qIdx = beforeHash.indexOf("?");
  const base = qIdx === -1 ? beforeHash : beforeHash.substring(0, qIdx);
  const query = qIdx === -1 ? "" : beforeHash.substring(qIdx + 1);
  return { base: base, params: parseQuery(query), hash: hash };
}

/**
 * Builds the YouTube TV launch URL from webOS launch/relaunch parameters.
 * Pure-JS implementation with zero URL/URLSearchParams dependency (Chrome 38/47 safe).
 */
export function buildYouTubeLaunchUrl(params) {
  let base = YOUTUBE_TV_PATH;
  let hash = YOUTUBE_TV_HASH;
  let pairs = [
    ["env_forceFullAnimation", "1"],
    ["env_enableWebSpeech", "1"],
    ["env_enableVoice", "1"],
  ];

  const safeParams = params && typeof params === "object" ? params : {};
  let contentTarget =
    safeParams.contentTarget !== undefined ? safeParams.contentTarget : safeParams.target;

  if (typeof contentTarget === "string") {
    if (YOUTUBE_ORIGIN_RE.test(contentTarget)) {
      const parsed = splitUrl(contentTarget);
      base = parsed.base;
      pairs = parsed.params;
      hash = parsed.hash;
    } else {
      if (contentTarget.indexOf("v=v=") === 0) {
        contentTarget = contentTarget.substring(2);
      }
      const extra = parseQuery(contentTarget);
      for (let i = 0; i < extra.length; i++) {
        pairs = appendParam(pairs, extra[i][0], extra[i][1]);
      }
    }
  } else if (contentTarget && typeof contentTarget === "object") {
    const intent = contentTarget.intent;
    const intentParam = contentTarget.intentParam;
    const match = typeof intent === "string" ? intent.match(CONTENT_INTENT_REGEX) : null;
    const voiceContentIntent = match && match[0] ? match[0].toLowerCase() : null;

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
  }

  if (getParam(pairs, "theme") === "k") {
    pairs = deleteParam(pairs, "env_forceFullAnimation");
    pairs = deleteParam(pairs, "env_enableWebSpeech");
    pairs = deleteParam(pairs, "env_enableVoice");
  }

  const queryString = serializeQuery(pairs);
  return base + (queryString ? "?" + queryString : "") + hash;
}

/**
 * Navigates the current window to the YouTube TV URL constructed from webOS launch params.
 */
export function handleWebOSLaunch(params, win) {
  const url = buildYouTubeLaunchUrl(params);
  const w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  if (w && w.location) {
    w.location.href = url;
  }
  return url;
}
