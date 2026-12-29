"use strict";

var MAX_BYTES = 4 * 1024 * 1024;
var MAX_DEPTH = 28;
var XSSI_PREFIX = ")]}'\n";
var XSSI_PREFIX_CRLF = ")]}'\r\n";

var STRIP_PATHS = [
  "/youtubei/v1/player",
  "/youtubei/v1/next",
  "/youtubei/v1/browse",
  "/youtubei/v1/search",
  "/youtubei/v1/guide",
  "/youtubei/v1/reel/reel_watch_sequence",
  "/youtubei/v1/get_watch"
];

var STRIP_PATH_PREFIXES = STRIP_PATHS.map(function (p) { return p + "/"; });

var NAV_OBJ_KEYS = [
  "commandMetadata",
  "browseEndpoint",
  "watchEndpoint",
  "searchEndpoint",
  "continuationCommand",
  "urlEndpoint",
  "signalServiceEndpoint"
];

var STRIP_KEYS = {
  adPlacements: true,
  adSlots: true,
  playerAds: true,
  adBreakHeartbeatParams: true,
  adBreakParams: true,
  enforcementMessageViewModel: true,
  serviceTrackingParams: true,
  loggingDirectives: true,
  loggingContext: true,
  loggingUrls: true,
  interactionLoggingCommandMetadata: true,
  clientVeSpec: true,
  impressionCommands: true
};

var NAVIGATION_KEYS = {
  navigationEndpoint: true,
  command: true,
  watchEndpoint: true,
  browseEndpoint: true,
  searchEndpoint: true,
  urlEndpoint: true,
  continuationCommand: true,
  signalServiceEndpoint: true,
  commandMetadata: true
};

var AD_RENDERER_KEYS = {
  adSlotRenderer: true,
  promotedSparklesWebRenderer: true,
  displayAdRenderer: true,
  inFeedAdLayoutRenderer: true,
  promotedVideoRenderer: true,
  compactPromotedVideoRenderer: true,
  brandVideoSingletonRenderer: true,
  adPlacementRenderer: true,
  videoMastheadAdRenderer: true
};

var SKIP_SUBTREES = {
  streamingData: true,
  storyboards: true,
  thumbnails: true,
  captions: true,
  playerStoryboardSpecRenderer: true,
  attestation: true,
  frameworkUpdates: true
};

function stripQuery(urlPath) {
  var raw = String(urlPath || "");
  var qIdx = raw.indexOf("?");
  return qIdx !== -1 ? raw.substring(0, qIdx) : raw;
}

function shouldStripPath(urlPath) {
  var pathname = stripQuery(urlPath);
  for (var i = 0; i < STRIP_PATHS.length; i++) {
    if (pathname === STRIP_PATHS[i] || pathname.indexOf(STRIP_PATH_PREFIXES[i]) === 0) {
      return true;
    }
  }
  return false;
}

function isPureAdRendererObject(node) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return false;
  var foundKey = null;
  for (var key in node) {
    if (!Object.prototype.hasOwnProperty.call(node, key)) continue;
    if (foundKey !== null) return false;
    if (!AD_RENDERER_KEYS[key]) return false;
    foundKey = key;
  }
  return foundKey !== null;
}

function isMastheadAdObject(node) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return false;
  if (isPureAdRendererObject(node)) return true;
  return !!(node.videoMastheadAdRenderer || node.adSlotRenderer || node.brandVideoSingletonRenderer);
}

function isNavigationObject(node, parentKey) {
  if (parentKey && NAVIGATION_KEYS[parentKey]) return true;
  if (!node || typeof node !== "object" || Array.isArray(node)) return false;
  for (var i = 0; i < NAV_OBJ_KEYS.length; i++) {
    if (Object.prototype.hasOwnProperty.call(node, NAV_OBJ_KEYS[i])) return true;
  }
  return false;
}

var hasOwn = Object.prototype.hasOwnProperty;
var isArray = Array.isArray;

function deduplicateThumbnailsArray(arr, state) {
  var len = isArray(arr) ? arr.length : 0;
  if (len <= 1) return;
  if (len === 2) {
    var a = arr[0];
    var b = arr[1];
    if (
      a && b &&
      typeof a === "object" && typeof b === "object" &&
      typeof a.url === "string" && a.url &&
      a.url === b.url &&
      (a.width || "") === (b.width || "") &&
      (a.height || "") === (b.height || "")
    ) {
      arr.length = 1;
      state.strippedCount += 1;
      state.dedupedThumbnails += 1;
    }
    return;
  }
  var seen = {};
  var writeIdx = 0;
  var removed = 0;
  for (var i = 0; i < len; i++) {
    var item = arr[i];
    var url = item && typeof item === "object" && typeof item.url === "string" ? item.url : "";
    if (url) {
      var sig = url + "|" + (item.width || "") + "x" + (item.height || "");
      if (hasOwn.call(seen, sig)) {
        removed += 1;
        continue;
      }
      seen[sig] = true;
    }
    arr[writeIdx] = item;
    writeIdx += 1;
  }
  if (removed > 0) {
    arr.length = writeIdx;
    state.strippedCount += removed;
    state.dedupedThumbnails += removed;
  }
}

function stripNode(node, state, depth, parentKey) {
  var d = depth || 0;
  if (!node || typeof node !== "object" || d > MAX_DEPTH) return;
  if (isArray(node)) {
    for (var i = node.length - 1; i >= 0; i--) {
      var item = node[i];
      if (isPureAdRendererObject(item)) {
        node.splice(i, 1);
        state.strippedCount += 1;
      } else {
        stripNode(item, state, d + 1, parentKey);
      }
    }
    return;
  }

  var isNav = -1;
  for (var key in node) {
    if (!hasOwn.call(node, key)) continue;
    if (key === "trackingParams" || key === "attestation" || key === "frameworkUpdates") {
      continue;
    }
    if (STRIP_KEYS[key] || AD_RENDERER_KEYS[key]) {
      delete node[key];
      state.strippedCount += 1;
    } else if (key === "masthead" && isMastheadAdObject(node[key])) {
      delete node[key];
      state.strippedCount += 1;
    } else if (key === "clickTrackingParams") {
      if (isNav === -1) isNav = isNavigationObject(node, parentKey) ? 1 : 0;
      if (!isNav) {
        delete node[key];
        state.strippedCount += 1;
      }
    } else if (key === "thumbnails" && isArray(node[key])) {
      deduplicateThumbnailsArray(node[key], state);
    } else if (!SKIP_SUBTREES[key]) {
      stripNode(node[key], state, d + 1, key);
    }
  }
}

function stripInnertubeAds(rawText, urlPath) {
  if (typeof rawText !== "string" || !rawText) {
    return { text: rawText, strippedCount: 0, dedupedThumbnails: 0, skipped: true };
  }
  if (urlPath !== undefined && !shouldStripPath(urlPath)) {
    return { text: rawText, strippedCount: 0, dedupedThumbnails: 0, skipped: true };
  }
  if (rawText.length > MAX_BYTES) {
    return { text: rawText, strippedCount: 0, dedupedThumbnails: 0, skipped: true };
  }
  if (rawText.length > MAX_BYTES / 3 && Buffer.byteLength(rawText, "utf8") > MAX_BYTES) {
    return { text: rawText, strippedCount: 0, dedupedThumbnails: 0, skipped: true };
  }

  var prefix = "";
  var body = rawText;
  if (body.indexOf(XSSI_PREFIX_CRLF) === 0) {
    prefix = XSSI_PREFIX_CRLF;
    body = body.substring(XSSI_PREFIX_CRLF.length);
  } else if (body.indexOf(XSSI_PREFIX) === 0) {
    prefix = XSSI_PREFIX;
    body = body.substring(XSSI_PREFIX.length);
  }

  var parsed;
  try {
    parsed = JSON.parse(body);
  } catch (e) {
    return { text: rawText, strippedCount: 0, dedupedThumbnails: 0, skipped: true };
  }

  var state = { strippedCount: 0, dedupedThumbnails: 0 };
  stripNode(parsed, state, 0, "");

  if (state.strippedCount === 0) {
    return { text: rawText, strippedCount: 0, dedupedThumbnails: 0, skipped: false };
  }

  return {
    text: prefix + JSON.stringify(parsed),
    strippedCount: state.strippedCount,
    dedupedThumbnails: state.dedupedThumbnails,
    skipped: false
  };
}

module.exports = {
  MAX_BYTES: MAX_BYTES,
  STRIP_PATHS: STRIP_PATHS,
  shouldStripPath: shouldStripPath,
  stripInnertubeAds: stripInnertubeAds
};
