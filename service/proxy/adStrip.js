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
  "/youtubei/v1/reel/reel_watch_sequence",
  "/youtubei/v1/get_watch"
];

var STRIP_KEYS = {
  adPlacements: true,
  adSlots: true,
  playerAds: true,
  adBreakHeartbeatParams: true,
  adBreakParams: true,
  enforcementMessageViewModel: true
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
  playerStoryboardSpecRenderer: true
};

function stripQuery(urlPath) {
  var raw = String(urlPath || "");
  var qIdx = raw.indexOf("?");
  return qIdx !== -1 ? raw.substring(0, qIdx) : raw;
}

function shouldStripPath(urlPath) {
  var pathname = stripQuery(urlPath);
  for (var i = 0; i < STRIP_PATHS.length; i++) {
    var p = STRIP_PATHS[i];
    if (pathname === p || pathname.indexOf(p + "/") === 0) {
      return true;
    }
  }
  return false;
}

function isPureAdRendererObject(node) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return false;
  var keys = Object.keys(node);
  if (keys.length === 1 && AD_RENDERER_KEYS[keys[0]]) {
    return true;
  }
  return false;
}

function stripNode(node, state, depth) {
  var d = depth || 0;
  if (!node || typeof node !== "object" || d > MAX_DEPTH) return;
  if (Array.isArray(node)) {
    for (var i = node.length - 1; i >= 0; i--) {
      var item = node[i];
      if (isPureAdRendererObject(item)) {
        node.splice(i, 1);
        state.strippedCount += 1;
      } else {
        stripNode(item, state, d + 1);
      }
    }
    return;
  }

  var keys = Object.keys(node);
  for (var k = 0; k < keys.length; k++) {
    var key = keys[k];
    if (STRIP_KEYS[key] || AD_RENDERER_KEYS[key]) {
      delete node[key];
      state.strippedCount += 1;
    } else if (!SKIP_SUBTREES[key]) {
      stripNode(node[key], state, d + 1);
    }
  }
}

function stripInnertubeAds(rawText, urlPath) {
  if (typeof rawText !== "string" || !rawText) {
    return { text: rawText, strippedCount: 0, skipped: true };
  }
  if (urlPath !== undefined && !shouldStripPath(urlPath)) {
    return { text: rawText, strippedCount: 0, skipped: true };
  }
  if (Buffer.byteLength(rawText, "utf8") > MAX_BYTES) {
    return { text: rawText, strippedCount: 0, skipped: true };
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
    return { text: rawText, strippedCount: 0, skipped: true };
  }

  var state = { strippedCount: 0 };
  stripNode(parsed, state, 0);

  if (state.strippedCount === 0) {
    return { text: rawText, strippedCount: 0, skipped: false };
  }

  return {
    text: prefix + JSON.stringify(parsed),
    strippedCount: state.strippedCount,
    skipped: false
  };
}

module.exports = {
  MAX_BYTES: MAX_BYTES,
  shouldStripPath: shouldStripPath,
  stripInnertubeAds: stripInnertubeAds
};
