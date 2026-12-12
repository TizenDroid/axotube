import { hasOwn, textMayHaveAds } from "./rules.js";
import { bump } from "./stats.js";
import { configRead } from "../../config.js";
import { registerResponseVisitor, walkJsonTree } from "../../shared/responsePipeline.js";

// Player-level ad-break tracking and SSDAI ad parameters. Attestation is
// intentionally preserved so BotGuard / PO-token integrity checks remain intact.
export var PLAYER_TRACKING_KEYS = [
  "adBreakHeartbeatParams",
  "adBreakParams",
  "ssdaiAdsConfig",
  "playerAdParams",
];

// Bounded per-video cache of SSAI/USDAI ad cuepoints extracted before ad fields
// are stripped, so playbackRecovery can safely skip server-stitched ad pods.
var MAX_CUEPOINT_VIDEOS = 20;
var ssaiCuepointsByVideo = {};
var ssaiCuepointOrder = [];

function parseCueRangeEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  var start = null;
  var end = null;
  if (typeof entry.start === "number" && isFinite(entry.start)) start = entry.start;
  else if (typeof entry.startSeconds === "number" && isFinite(entry.startSeconds)) start = entry.startSeconds;
  else if (typeof entry.startTimeMs === "number" && isFinite(entry.startTimeMs)) start = entry.startTimeMs / 1000;
  else if (typeof entry.startTimeMs === "string" && isFinite(Number(entry.startTimeMs))) start = Number(entry.startTimeMs) / 1000;
  else if (typeof entry.offsetMilliseconds === "number" && isFinite(entry.offsetMilliseconds)) start = entry.offsetMilliseconds / 1000;
  else if (typeof entry.offsetMilliseconds === "string" && isFinite(Number(entry.offsetMilliseconds))) start = Number(entry.offsetMilliseconds) / 1000;

  if (typeof entry.end === "number" && isFinite(entry.end)) end = entry.end;
  else if (typeof entry.endSeconds === "number" && isFinite(entry.endSeconds)) end = entry.endSeconds;
  else if (typeof entry.endTimeMs === "number" && isFinite(entry.endTimeMs)) end = entry.endTimeMs / 1000;
  else if (typeof entry.endTimeMs === "string" && isFinite(Number(entry.endTimeMs))) end = Number(entry.endTimeMs) / 1000;
  else if (start !== null) {
    var dur = null;
    if (typeof entry.durationSeconds === "number" && isFinite(entry.durationSeconds)) dur = entry.durationSeconds;
    else if (typeof entry.durationMs === "number" && isFinite(entry.durationMs)) dur = entry.durationMs / 1000;
    else if (typeof entry.durationMs === "string" && isFinite(Number(entry.durationMs))) dur = Number(entry.durationMs) / 1000;
    if (dur !== null && dur > 0) end = start + dur;
  }

  if (start === null || end === null || end <= start) return null;
  return {
    start: start,
    end: end,
    id: entry.id || entry.adBreakId || (String(Math.floor(start)) + "-" + String(Math.floor(end))),
  };
}

export function recordSsaiCuepoints(videoId, ranges) {
  if (!videoId || typeof videoId !== "string" || !Array.isArray(ranges) || !ranges.length) return;
  var normalized = [];
  for (var i = 0; i < ranges.length; i++) {
    var parsed = parseCueRangeEntry(ranges[i]);
    if (parsed) normalized.push(parsed);
  }
  if (!normalized.length) return;
  if (!hasOwn(ssaiCuepointsByVideo, videoId)) {
    ssaiCuepointOrder.push(videoId);
    if (ssaiCuepointOrder.length > MAX_CUEPOINT_VIDEOS) {
      var oldest = ssaiCuepointOrder.shift();
      delete ssaiCuepointsByVideo[oldest];
    }
  }
  ssaiCuepointsByVideo[videoId] = normalized;
}

export function getSsaiCuepoints(videoId) {
  if (!videoId || typeof videoId !== "string" || !hasOwn(ssaiCuepointsByVideo, videoId)) {
    return [];
  }
  return ssaiCuepointsByVideo[videoId].slice();
}

export function clearSsaiCuepointsForTests() {
  ssaiCuepointsByVideo = {};
  ssaiCuepointOrder = [];
}

function collectCuepointsFromContainer(obj, out) {
  if (!obj || typeof obj !== "object") return;
  var listKeys = ["adPlacements", "adBreaks", "cueRanges", "adCuepoints"];
  for (var i = 0; i < listKeys.length; i++) {
    var arr = obj[listKeys[i]];
    if (!Array.isArray(arr)) continue;
    for (var j = 0; j < arr.length; j++) {
      var item = arr[j];
      if (!item || typeof item !== "object") continue;
      var parsed = parseCueRangeEntry(item);
      if (parsed) {
        out.push(parsed);
        continue;
      }
      var placement = item.adPlacementRenderer;
      if (placement && placement.config && placement.config.adPlacementConfig) {
        var offset = placement.config.adPlacementConfig.adTimeOffset;
        if (offset && typeof offset === "object") {
          var p2 = parseCueRangeEntry({
            startTimeMs: offset.offsetStartMilliseconds,
            endTimeMs: offset.offsetEndMilliseconds,
          });
          if (p2) out.push(p2);
        }
      }
    }
  }
  if (obj.ssdaiAdsConfig && typeof obj.ssdaiAdsConfig === "object") {
    collectCuepointsFromContainer(obj.ssdaiAdsConfig, out);
  }
}

export function extractSsaiAdCuepoints(r) {
  if (!r || typeof r !== "object") return [];
  var target = r.playerResponse && typeof r.playerResponse === "object" ? r.playerResponse : r;
  var videoId =
    (target.videoDetails && target.videoDetails.videoId) ||
    (r.videoDetails && r.videoDetails.videoId) ||
    null;
  var found = [];
  collectCuepointsFromContainer(r, found);
  if (target !== r) collectCuepointsFromContainer(target, found);
  if (videoId && found.length) {
    recordSsaiCuepoints(videoId, found);
  }
  return found;
}

var SSAI_DEBUG_RE = /\b(USDAI|SSAI|SSAP|DAI)\b/i;

/**
 * Inspects player APIs, getStatsForNerds().debug_info, DOM .ad-showing class,
 * and tracked SSAI cuepoints to detect active server-side stitched ads.
 */
export function detectSsaiAdState(player, video, doc) {
  var result = {
    isSsaiAd: false,
    isAd: false,
    isUsdai: false,
    isSsap: false,
    reason: "",
    cuepointEnd: null,
    adDuration: null,
    debugInfo: "",
  };

  var stats = null;
  if (player && typeof player.getStatsForNerds === "function") {
    try {
      stats = player.getStatsForNerds();
    } catch (e) {}
  }

  var debugInfo = stats && typeof stats.debug_info === "string" ? stats.debug_info : "";
  result.debugInfo = debugInfo;

  var hasSsaiMarker = SSAI_DEBUG_RE.test(debugInfo);
  if (/\bUSDAI\b/i.test(debugInfo)) result.isUsdai = true;
  if (/\bSSAP\b/i.test(debugInfo)) result.isSsap = true;

  var statsAdSignal = false;
  if (stats && typeof stats === "object") {
    if (
      stats.ad_playing === true ||
      stats.ad_playing === "1" ||
      stats.ad_state === 1 ||
      stats.ad_state === "1" ||
      stats.ad_state === "playing" ||
      !!stats.ad_pod ||
      !!stats.dai ||
      (typeof stats.ad_docid === "string" && stats.ad_docid.length > 0)
    ) {
      statsAdSignal = true;
    }
    if (typeof stats.ad_duration === "number" && isFinite(stats.ad_duration) && stats.ad_duration > 0) {
      result.adDuration = stats.ad_duration;
    }
  }

  var apiAdSignal = false;
  if (player) {
    try {
      if (typeof player.isLifaAdPlaying === "function" && player.isLifaAdPlaying() === true) {
        apiAdSignal = true;
      }
    } catch (e1) {}
    try {
      if (typeof player.getAdState === "function" && player.getAdState() === 1) {
        apiAdSignal = true;
      }
    } catch (e2) {}
    try {
      var vd = typeof player.getVideoData === "function" ? player.getVideoData() : null;
      if (vd && vd.isAd) apiAdSignal = true;
    } catch (e3) {}
  }

  var domAdShowing = false;
  if (doc && typeof doc.querySelector === "function") {
    try {
      var playerEl = doc.querySelector(".html5-video-player.ad-showing, .html5-video-player.ad-interrupting");
      if (playerEl) domAdShowing = true;
    } catch (e4) {}
  }

  var ct = 0;
  if (player && typeof player.getCurrentTime === "function") {
    try {
      var pt = player.getCurrentTime();
      if (typeof pt === "number" && isFinite(pt)) ct = pt;
    } catch (e5) {}
  } else if (video && typeof video.currentTime === "number" && isFinite(video.currentTime)) {
    ct = video.currentTime;
  }

  var videoId = null;
  if (player && typeof player.getVideoData === "function") {
    try {
      var vd2 = player.getVideoData();
      if (vd2 && typeof vd2.video_id === "string") videoId = vd2.video_id;
    } catch (e6) {}
  }

  var cuepointMatch = false;
  if (videoId) {
    var ranges = getSsaiCuepoints(videoId);
    for (var i = 0; i < ranges.length; i++) {
      if (ct >= ranges[i].start && ct < ranges[i].end) {
        cuepointMatch = true;
        result.cuepointEnd = ranges[i].end;
        result.adDuration = ranges[i].end - ranges[i].start;
        break;
      }
    }
  }

  // Check duration mismatch when USDAI/SSAP is active (video element duration
  // reflects short ad pod while player content duration differs, or vice versa).
  var durationMismatch = false;
  if (hasSsaiMarker && video && player && typeof player.getDuration === "function") {
    try {
      var pDur = player.getDuration();
      var vDur = typeof video.duration === "number" ? video.duration : 0;
      if (
        typeof pDur === "number" &&
        isFinite(pDur) &&
        pDur > 0 &&
        isFinite(vDur) &&
        vDur > 0 &&
        Math.abs(pDur - vDur) > 5
      ) {
        durationMismatch = true;
      }
    } catch (e7) {}
  }

  var anyAdSignal = statsAdSignal || apiAdSignal || domAdShowing || cuepointMatch;
  result.isAd = anyAdSignal;

  if (hasSsaiMarker && (anyAdSignal || durationMismatch)) {
    result.isSsaiAd = true;
    result.reason = cuepointMatch
      ? "ssai-cuepoint"
      : statsAdSignal
        ? "ssai-stats"
        : domAdShowing
          ? "ssai-dom"
          : apiAdSignal
            ? "ssai-api"
            : "ssai-duration-mismatch";
  } else if (statsAdSignal && (stats.ad_pod || stats.dai)) {
    result.isSsaiAd = true;
    result.reason = "ssai-pod";
  } else if (cuepointMatch && (domAdShowing || apiAdSignal)) {
    result.isSsaiAd = true;
    result.reason = "ssai-cuepoint";
  }

  return result;
}

function stripKeys(obj) {
  var n = 0;
  for (var i = 0; i < PLAYER_TRACKING_KEYS.length; i++) {
    if (hasOwn(obj, PLAYER_TRACKING_KEYS[i])) {
      delete obj[PLAYER_TRACKING_KEYS[i]];
      n++;
    }
  }
  return n;
}

export function stripPlayerTracking(r) {
  if (!r || typeof r !== "object") return 0;
  extractSsaiAdCuepoints(r);
  var n = 0;
  if (typeof walkJsonTree === "function") {
    walkJsonTree(
      r,
      [
        {
          types: ["$root", "playerResponse"],
          fn: function (node, ctx) {
            if (!ctx || ctx.parent === null || ctx.key === "playerResponse") {
              n += stripKeys(node);
            }
          },
        },
      ],
      { maxDepth: 2 }
    );
  } else {
    n = stripKeys(r);
    if (r.playerResponse && typeof r.playerResponse === "object") {
      n += stripKeys(r.playerResponse);
    }
  }
  if (n) bump("playerTrackingRemoved", n);
  return n;
}

var playerTrackingVisitorRegistered = false;

export function initPlayerTrackingVisitor() {
  if (playerTrackingVisitorRegistered) return true;
  if (typeof registerResponseVisitor !== "function") return false;
  playerTrackingVisitorRegistered = true;
  registerResponseVisitor(
    ["playerResponse", "$root"],
    function playerTrackingVisitor(node, ctx) {
      if (!ctx || ctx.parent === null || ctx.key === "playerResponse") {
        extractSsaiAdCuepoints(node);
        var n = stripKeys(node);
        if (n) bump("playerTrackingRemoved", n);
      }
    },
    {
      name: "playerTracking",
      priority: 8,
      shouldRun: function (_root, meta) {
        if (typeof configRead === "function") {
          if (configRead("blockPlayerAdTracking") === false) {
            return false;
          }
        }
        if (meta && typeof meta.text === "string" && typeof textMayHaveAds === "function") {
          return textMayHaveAds(meta.text);
        }
        return true;
      },
    }
  );
  return true;
}
