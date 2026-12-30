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

var DEAD_TELEMETRY_KEYS = {
  visibilityLoggingDirectives: true,
  adLoggingData: true,
  adLayoutLoggingData: true,
  loggingExpectations: true,
  clientEventData: true,
  logVisibilityUpdates: true,
  engagementPanelLoggingDirectives: true,
  interactionLoggingContext: true,
  csiAction: true
};

var TRACKING_PARAMS_TRIM_PATHS = {
  "/youtubei/v1/next": true,
  "/youtubei/v1/browse": true,
  "/youtubei/v1/search": true
};

var STRIP_KEYS = {
  adPlacements: true,
  adSlots: true,
  playerAds: true,
  ssdaiAdsConfig: true,
  playerAdParams: true,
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

function shouldTrimTrackingParams(urlPath) {
  if (!urlPath) return false;
  var pathname = stripQuery(urlPath);
  if (TRACKING_PARAMS_TRIM_PATHS[pathname]) return true;
  if (pathname.indexOf("/youtubei/v1/next/") === 0) return true;
  if (pathname.indexOf("/youtubei/v1/browse/") === 0) return true;
  if (pathname.indexOf("/youtubei/v1/search/") === 0) return true;
  return false;
}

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
  // When YouTube sends 4+ sizes per tile, keep crisp largest (HD/720p),
  // one mid (~480w) option, and smallest fallback to shrink /next & /browse JSON.
  if (writeIdx >= 4) {
    var maxIdx = -1;
    var maxArea = -1;
    var minIdx = -1;
    var minArea = Infinity;
    var midIdx = -1;
    var midDist = Infinity;
    var keep = [];
    for (var j = 0; j < writeIdx; j++) {
      var t = arr[j];
      var w = t && typeof t.width === "number" && t.width > 0 ? t.width : 0;
      var h = t && typeof t.height === "number" && t.height > 0 ? t.height : 0;
      if (!w || !h) {
        keep.push(j);
        continue;
      }
      var area = w * h;
      if (area > maxArea) { maxArea = area; maxIdx = j; }
      if (area < minArea) { minArea = area; minIdx = j; }
      var dist = Math.abs(w - 480);
      if (dist < midDist) { midDist = dist; midIdx = j; }
    }
    if (maxIdx !== -1 && minIdx !== -1 && keep.length === 0) {
      var keptMap = {};
      var keptList = [];
      keptMap[minIdx] = true;
      keptList.push(minIdx);
      if (midIdx !== -1 && !keptMap[midIdx]) {
        keptMap[midIdx] = true;
        keptList.push(midIdx);
      }
      if (!keptMap[maxIdx]) {
        keptMap[maxIdx] = true;
        keptList.push(maxIdx);
      }
      keptList.sort(function (x, y) { return x - y; });
      if (keptList.length < writeIdx) {
        var trimmedCount = writeIdx - keptList.length;
        for (var m = 0; m < keptList.length; m++) {
          arr[m] = arr[keptList[m]];
        }
        writeIdx = keptList.length;
        removed += trimmedCount;
      }
    }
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
    if (key === "attestation" || key === "frameworkUpdates") {
      continue;
    }
    if (STRIP_KEYS[key] || AD_RENDERER_KEYS[key] || DEAD_TELEMETRY_KEYS[key]) {
      delete node[key];
      state.strippedCount += 1;
    } else if (key === "masthead" && isMastheadAdObject(node[key])) {
      delete node[key];
      state.strippedCount += 1;
    } else if (key === "clickTrackingParams" || (state.trimTracking && key === "trackingParams")) {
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

  var state = {
    strippedCount: 0,
    dedupedThumbnails: 0,
    trimTracking: shouldTrimTrackingParams(urlPath)
  };
  stripNode(parsed, state, 0, "");

  if (state.strippedCount === 0) {
    return { text: rawText, strippedCount: 0, dedupedThumbnails: 0, skipped: false };
  }

  // Stamp proxy-trimmed marker on /next, /browse, /search so the browser skips
  // redundant trackingParams regex copies and already-stripped ad field passes.
  if (state.trimTracking && parsed && typeof parsed === "object" && !isArray(parsed)) {
    parsed.__axotubeTrimmed = 1;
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
