/**
 * Most Replayed Translucent SVG Heatmap + Jump-to-Peak & SponsorBlock Highlight Jump.
 *
 * - Extracts YouTube Most Replayed heatmap curves from InnerTube /next and /player JSON.
 * - Renders a translucent SVG wave graph directly above ytlr-progress-bar's track.
 * - Exposes BOTH jumpToMostReplayedPeak(), jumpToSponsorBlockHighlight(), and unified
 *   jumpAheadSmart() (with cycling when both exist).
 * - Optionally hides YouTube's Premium "Jump Ahead" upsell prompt without affecting
 *   AxoTube's own jump buttons.
 *
 * Strictly ES5 / Chromium 47+ safe.
 */
import { configRead, configChangeEmitter } from "../config.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import { PlayerController, getCurrentVideoId } from "../shared/playerLifecycle.js";
import { getCurrentTime, getDuration, seekTo } from "../shared/player/controller.js";
import { setStyle, removeStyle } from "../shared/styleManager.js";
import { showToast } from "../ui/ytUI.js";
import { getSponsorBlock, getProxyUrl } from "../core/runtimeState.js";
import { scheduleTimeout } from "../shared/scheduler.js";

export var HEATMAP_OVERLAY_ID = "axotube-most-replayed-heatmap";
export var PREMIUM_JUMP_STYLE_ID = "axotube-hide-premium-jump-ahead";
export var HEATMAP_CACHE_MAX = 30;
export var SECONDARY_PEAK_THRESHOLD = 0.75;
export var PEAK_MIN_SEPARATION_SEC = 8;

var heatCacheOrder = [];
var heatCacheMap = {};
var lastSmartJumpByVideo = {};
var initialized = false;
var unsubResponseHook = null;
var playerUnsubs = [];
var configListener = null;
var refreshTimerCancel = null;
var inFlightHeatmapFetches = {};
var emptyHeatmapVideos = {};
var emptyHeatmapOrder = [];
var MAX_EMPTY_HEATMAP_CACHE = 100;

function markEmptyHeatmapVideo(videoId) {
  if (!videoId || emptyHeatmapVideos[videoId]) return;
  markEmptyHeatmapVideo(videoId);
  emptyHeatmapOrder.push(videoId);
  while (emptyHeatmapOrder.length > MAX_EMPTY_HEATMAP_CACHE) {
    var evicted = emptyHeatmapOrder.shift();
    delete emptyHeatmapVideos[evicted];
  }
}

function getWin(winOverride) {
  return winOverride !== undefined ? winOverride : (typeof window !== "undefined" ? window : null);
}

function getDoc(docOverride) {
  return docOverride !== undefined ? docOverride : (typeof document !== "undefined" ? document : null);
}

function readBoolConfig(key, defaultVal, readFn) {
  var reader = typeof readFn === "function" ? readFn : configRead;
  try {
    var val = reader(key);
    if (val === undefined || val === null) return defaultVal;
    return !!val;
  } catch (e) {
    return defaultVal;
  }
}

export function formatTimestamp(seconds) {
  var s = typeof seconds === "number" && isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : 0;
  var hrs = Math.floor(s / 3600);
  var mins = Math.floor((s % 3600) / 60);
  var secs = s % 60;
  var secStr = secs < 10 ? "0" + secs : String(secs);
  if (hrs > 0) {
    var minStr = mins < 10 ? "0" + mins : String(mins);
    return hrs + ":" + minStr + ":" + secStr;
  }
  return mins + ":" + secStr;
}

function syncWindowHeatMap(winOverride) {
  var win = getWin(winOverride);
  if (!win) return;
  if (!win.__axotubeHeatMarkers || typeof win.__axotubeHeatMarkers !== "object") {
    win.__axotubeHeatMarkers = {};
  }
  var target = win.__axotubeHeatMarkers;
  var existingKeys = Object.keys(target);
  var i;
  for (i = 0; i < existingKeys.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(heatCacheMap, existingKeys[i])) {
      delete target[existingKeys[i]];
    }
  }
  for (i = 0; i < heatCacheOrder.length; i++) {
    var k = heatCacheOrder[i];
    if (Object.prototype.hasOwnProperty.call(heatCacheMap, k)) {
      target[k] = heatCacheMap[k];
    }
  }
}

export function setCachedHeatMarkers(videoId, entry, winOverride) {
  if (!videoId || typeof videoId !== "string") return null;
  var idx = heatCacheOrder.indexOf(videoId);
  if (idx !== -1) {
    heatCacheOrder.splice(idx, 1);
  }
  heatCacheOrder.push(videoId);
  heatCacheMap[videoId] = entry;
  while (heatCacheOrder.length > HEATMAP_CACHE_MAX) {
    var evicted = heatCacheOrder.shift();
    delete heatCacheMap[evicted];
  }
  syncWindowHeatMap(winOverride);
  return entry;
}

export function getCachedHeatMarkers(videoId, winOverride) {
  if (!videoId || typeof videoId !== "string") return null;
  if (Object.prototype.hasOwnProperty.call(heatCacheMap, videoId)) {
    return heatCacheMap[videoId];
  }
  var win = getWin(winOverride);
  if (win && win.__axotubeHeatMarkers && Object.prototype.hasOwnProperty.call(win.__axotubeHeatMarkers, videoId)) {
    return win.__axotubeHeatMarkers[videoId];
  }
  return null;
}

export function clearHeatMarkersCache(winOverride) {
  heatCacheOrder = [];
  heatCacheMap = {};
  lastSmartJumpByVideo = {};
  var win = getWin(winOverride);
  if (win && win.__axotubeHeatMarkers) {
    win.__axotubeHeatMarkers = {};
  }
}

function toFiniteNumber(val) {
  if (typeof val === "number" && isFinite(val)) return val;
  if (typeof val === "string" && val.length > 0) {
    var parsed = Number(val);
    if (isFinite(parsed)) return parsed;
  }
  return NaN;
}

export function normalizeHeatMarkers(rawMarkers) {
  if (!Array.isArray(rawMarkers) || rawMarkers.length === 0) return [];
  var items = [];
  var maxRaw = 0;
  var i;
  for (i = 0; i < rawMarkers.length; i++) {
    var raw = rawMarkers[i];
    if (!raw || typeof raw !== "object") continue;
    var node = raw.heatMarkerRenderer ? raw.heatMarkerRenderer : raw;
    var startMs = toFiniteNumber(
      node.timeRangeStartMillis !== undefined ? node.timeRangeStartMillis : node.startMillis
    );
    var durationMs = toFiniteNumber(
      node.markerDurationMillis !== undefined ? node.markerDurationMillis : node.durationMillis
    );
    var rawScore = toFiniteNumber(
      node.heatMarkerIntensityScoreNormalized !== undefined
        ? node.heatMarkerIntensityScoreNormalized
        : node.intensityScoreNormalized !== undefined
          ? node.intensityScoreNormalized
          : node.intensity
    );
    if (isNaN(startMs) || startMs < 0) continue;
    if (isNaN(durationMs) || durationMs < 0) durationMs = 0;
    if (isNaN(rawScore)) rawScore = 0;
    if (rawScore < 0) rawScore = 0;
    if (rawScore > maxRaw) maxRaw = rawScore;
    items.push({
      startMs: startMs,
      durationMs: durationMs,
      startSec: startMs / 1000,
      endSec: (startMs + durationMs) / 1000,
      rawScore: rawScore,
    });
  }
  if (items.length === 0) return [];

  items.sort(function (a, b) {
    return a.startMs - b.startMs;
  });

  var scale = maxRaw > 1 ? maxRaw : 1;
  var normalized = [];
  for (i = 0; i < items.length; i++) {
    var it = items[i];
    var score = scale > 0 ? it.rawScore / scale : 0;
    if (score < 0) score = 0;
    if (score > 1) score = 1;
    normalized.push({
      startMs: it.startMs,
      durationMs: it.durationMs,
      startSec: it.startSec,
      endSec: it.endSec,
      intensity: score,
    });
  }
  return normalized;
}

export function findMostReplayedPeak(markers, duration) {
  if (!Array.isArray(markers) || markers.length === 0) {
    return { peak: null, secondaryPeaks: [] };
  }
  var dur = typeof duration === "number" && isFinite(duration) && duration > 0 ? duration : 0;
  var maxIdx = -1;
  var maxIntensity = -1;
  var i;

  for (i = 0; i < markers.length; i++) {
    var m = markers[i];
    if (!m || typeof m.intensity !== "number" || !isFinite(m.intensity)) continue;
    if (m.intensity > maxIntensity) {
      maxIntensity = m.intensity;
      maxIdx = i;
    }
  }

  if (maxIdx === -1 || maxIntensity <= 0) {
    return { peak: null, secondaryPeaks: [] };
  }

  function makePeakObj(idx) {
    var item = markers[idx];
    var mid = item.startSec + (item.endSec > item.startSec ? (item.endSec - item.startSec) * 0.5 : 0);
    if (dur > 0 && mid > dur) mid = dur;
    return {
      index: idx,
      startSec: item.startSec,
      endSec: item.endSec,
      peakTimeSec: mid,
      intensity: item.intensity,
    };
  }

  var primary = makePeakObj(maxIdx);

  // Find local maxima with intensity > SECONDARY_PEAK_THRESHOLD.
  var candidates = [];
  for (i = 0; i < markers.length; i++) {
    var curr = markers[i];
    if (!curr || curr.intensity <= SECONDARY_PEAK_THRESHOLD) continue;
    var prevMarker = i > 0 ? markers[i - 1] : null;
    var nextMarker = i < markers.length - 1 ? markers[i + 1] : null;
    var prevClose = prevMarker && Math.abs(curr.startSec - prevMarker.endSec) < PEAK_MIN_SEPARATION_SEC;
    var nextClose = nextMarker && Math.abs(nextMarker.startSec - curr.endSec) < PEAK_MIN_SEPARATION_SEC;
    var prevScore = prevClose ? prevMarker.intensity : -1;
    var nextScore = nextClose ? nextMarker.intensity : -1;
    if (curr.intensity >= prevScore && curr.intensity >= nextScore) {
      candidates.push(makePeakObj(i));
    }
  }

  // Sort candidates by descending intensity to greedily deduplicate close peaks.
  candidates.sort(function (a, b) {
    return b.intensity - a.intensity;
  });

  var selected = [primary];
  var secondaryPeaks = [];
  for (i = 0; i < candidates.length; i++) {
    var cand = candidates[i];
    var tooClose = false;
    for (var j = 0; j < selected.length; j++) {
      if (Math.abs(cand.peakTimeSec - selected[j].peakTimeSec) < PEAK_MIN_SEPARATION_SEC) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) {
      selected.push(cand);
      secondaryPeaks.push(cand);
    }
  }

  secondaryPeaks.sort(function (a, b) {
    return a.peakTimeSec - b.peakTimeSec;
  });

  return {
    peak: primary,
    secondaryPeaks: secondaryPeaks,
  };
}

function extractVideoIdFromPayload(data, videoIdHint) {
  if (typeof videoIdHint === "string" && videoIdHint) return videoIdHint;
  if (!data || typeof data !== "object") return null;
  if (data.videoDetails && typeof data.videoDetails.videoId === "string" && data.videoDetails.videoId) {
    return data.videoDetails.videoId;
  }
  if (
    data.currentVideoEndpoint &&
    data.currentVideoEndpoint.watchEndpoint &&
    typeof data.currentVideoEndpoint.watchEndpoint.videoId === "string"
  ) {
    return data.currentVideoEndpoint.watchEndpoint.videoId;
  }
  if (
    data.contents &&
    data.contents.singleColumnWatchNextResults &&
    data.contents.singleColumnWatchNextResults.playlist &&
    data.contents.singleColumnWatchNextResults.playlist.playlist &&
    typeof data.contents.singleColumnWatchNextResults.playlist.playlist.currentVideoId === "string"
  ) {
    return data.contents.singleColumnWatchNextResults.playlist.playlist.currentVideoId;
  }
  try {
    var cur = getCurrentVideoId();
    if (cur) return cur;
  } catch (e) {}
  return null;
}

function collectRawMarkersFromResponse(data) {
  if (!data || typeof data !== "object") return null;

  // 1. frameworkUpdates.entityBatchUpdate.mutations[*].payload.macroMarkersListEntity
  var mutations =
    data.frameworkUpdates &&
    data.frameworkUpdates.entityBatchUpdate &&
    Array.isArray(data.frameworkUpdates.entityBatchUpdate.mutations)
      ? data.frameworkUpdates.entityBatchUpdate.mutations
      : null;
  if (mutations) {
    for (var i = 0; i < mutations.length; i++) {
      var mut = mutations[i];
      var entity = mut && mut.payload && mut.payload.macroMarkersListEntity;
      if (entity && entity.markersList) {
        var mList = entity.markersList;
        var isHeatmapType =
          !mList.markerType ||
          mList.markerType === "MARKER_TYPE_HEATMAP" ||
          String(mList.markerType).indexOf("HEATMAP") !== -1;
        if (isHeatmapType && Array.isArray(mList.markers) && mList.markers.length > 0) {
          return mList.markers;
        }
      }
    }
  }

  // 2. playerOverlays...multiMarkersPlayerBarRenderer.markersMap[*]
  var overlay = data.playerOverlays && data.playerOverlays.playerOverlayRenderer;
  var decorated =
    overlay &&
    overlay.decoratedPlayerBarRenderer &&
    overlay.decoratedPlayerBarRenderer.decoratedPlayerBarRenderer;
  var multiMarkers =
    decorated &&
    decorated.playerBar &&
    decorated.playerBar.multiMarkersPlayerBarRenderer;
  if (multiMarkers && Array.isArray(multiMarkers.markersMap)) {
    for (var j = 0; j < multiMarkers.markersMap.length; j++) {
      var entry = multiMarkers.markersMap[j];
      if (!entry || !entry.value) continue;
      var heatmap =
        entry.value.heatmap && entry.value.heatmap.heatmapRenderer
          ? entry.value.heatmap.heatmapRenderer
          : null;
      if (heatmap && Array.isArray(heatmap.heatMarkers) && heatmap.heatMarkers.length > 0) {
        return heatmap.heatMarkers;
      }
    }
  }

  // 3. Direct heatmapRenderer or heatMarkers array
  if (data.heatmapRenderer && Array.isArray(data.heatmapRenderer.heatMarkers)) {
    return data.heatmapRenderer.heatMarkers;
  }
  if (Array.isArray(data.heatMarkers) && data.heatMarkers.length > 0) {
    return data.heatMarkers;
  }

  return null;
}

export function extractHeatMarkersFromResponse(data, videoIdHint, winOverride) {
  var raw = collectRawMarkersFromResponse(data);
  if (!raw || raw.length === 0) return null;
  var markers = normalizeHeatMarkers(raw);
  if (markers.length === 0) return null;

  var lastMarker = markers[markers.length - 1];
  var inferredDuration = lastMarker ? lastMarker.endSec : 0;
  if (data && data.videoDetails && data.videoDetails.lengthSeconds) {
    var lenSec = toFiniteNumber(data.videoDetails.lengthSeconds);
    if (!isNaN(lenSec) && lenSec > 0) inferredDuration = lenSec;
  }

  var peakResult = findMostReplayedPeak(markers, inferredDuration);
  var videoId = extractVideoIdFromPayload(data, videoIdHint);
  var record = {
    videoId: videoId,
    markers: markers,
    peak: peakResult.peak,
    secondaryPeaks: peakResult.secondaryPeaks,
    duration: inferredDuration,
    updatedAt: Date.now(),
  };

  if (videoId) {
    setCachedHeatMarkers(videoId, record, winOverride);
  }
  return record;
}

export function isMultiviewActive(docOverride, winOverride) {
  var win = getWin(winOverride);
  if (win && win.__axotubeMultiviewActive === true) return true;
  var doc = getDoc(docOverride);
  if (!doc) return false;
  if (doc.body) {
    if (typeof doc.body.getAttribute === "function" && doc.body.getAttribute("data-axotube-multiview") === "true") {
      return true;
    }
    if (typeof doc.body.className === "string" && doc.body.className.indexOf("axotube-multiview-active") !== -1) {
      return true;
    }
  }
  if (typeof doc.getElementById === "function" && doc.getElementById("axotube-multiview-grid")) {
    return true;
  }
  return false;
}

export function findHeatmapAnchor(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc || typeof doc.querySelector !== "function") return null;

  var progressBar = doc.querySelector("ytlr-progress-bar");
  if (progressBar) {
    if (typeof progressBar.querySelector === "function") {
      var kabukiTrack = progressBar.querySelector("div.dySudf.MheVmd");
      if (kabukiTrack) return kabukiTrack;
      var markersTrack = progressBar.querySelector("ytlr-multi-markers-player-bar-renderer");
      if (markersTrack) return markersTrack;
    }
    if (progressBar.children && progressBar.children.length) {
      for (var i = 0; i < progressBar.children.length; i++) {
        var child = progressBar.children[i];
        var tag = child && child.tagName ? String(child.tagName).toUpperCase() : "";
        if (tag === "DIV" && (!child.querySelector || !child.querySelector("span"))) {
          return child;
        }
      }
    }
    return progressBar;
  }

  return (
    doc.querySelector("div.dySudf.MheVmd") ||
    doc.querySelector("ytlr-multi-markers-player-bar-renderer") ||
    doc.querySelector(".ytp-progress-bar") ||
    null
  );
}

export function buildHeatmapSvgPath(markers, duration, width, height) {
  var w = typeof width === "number" && width > 0 ? width : 1000;
  var h = typeof height === "number" && height > 0 ? height : 32;
  if (!Array.isArray(markers) || markers.length === 0) {
    return { fillPath: "", strokePath: "", peakPoint: null };
  }
  var dur = typeof duration === "number" && isFinite(duration) && duration > 0 ? duration : 0;
  if (dur <= 0) {
    var last = markers[markers.length - 1];
    dur = last && last.endSec > 0 ? last.endSec : 1;
  }

  var pts = [];
  var maxPt = null;
  var maxIntensity = -1;
  var i;
  for (i = 0; i < markers.length; i++) {
    var m = markers[i];
    if (!m || typeof m.intensity !== "number" || !isFinite(m.intensity)) continue;
    var midSec = m.startSec + (m.endSec > m.startSec ? (m.endSec - m.startSec) * 0.5 : 0);
    var ratio = Math.max(0, Math.min(1, midSec / dur));
    var x = Math.round(ratio * w * 100) / 100;
    // Leave 3px headroom at top for stroke & peak dot
    var clampedIntensity = Math.max(0, Math.min(1, m.intensity));
    var y = Math.round((h - clampedIntensity * (h - 4) - 1) * 100) / 100;
    var pt = { x: x, y: y, intensity: clampedIntensity, timeSec: midSec };
    pts.push(pt);
    if (clampedIntensity > maxIntensity) {
      maxIntensity = clampedIntensity;
      maxPt = pt;
    }
  }

  if (pts.length === 0) {
    return { fillPath: "", strokePath: "", peakPoint: null };
  }

  if (pts.length === 1) {
    var singleStroke = "M 0 " + pts[0].y + " L " + w + " " + pts[0].y;
    var singleFill = singleStroke + " L " + w + " " + h + " L 0 " + h + " Z";
    return { fillPath: singleFill, strokePath: singleStroke, peakPoint: maxPt };
  }

  // Smooth Catmull-Rom to cubic Bezier curve
  var strokeParts = ["M " + pts[0].x + " " + pts[0].y];
  for (i = 0; i < pts.length - 1; i++) {
    var p0 = pts[i === 0 ? 0 : i - 1];
    var p1 = pts[i];
    var p2 = pts[i + 1];
    var p3 = pts[i + 2 < pts.length ? i + 2 : pts.length - 1];

    var cp1x = Math.round((p1.x + (p2.x - p0.x) / 6) * 100) / 100;
    var cp1y = Math.round(Math.max(1, Math.min(h, p1.y + (p2.y - p0.y) / 6)) * 100) / 100;
    var cp2x = Math.round((p2.x - (p3.x - p1.x) / 6) * 100) / 100;
    var cp2y = Math.round(Math.max(1, Math.min(h, p2.y - (p3.y - p1.y) / 6)) * 100) / 100;
    strokeParts.push("C " + cp1x + " " + cp1y + ", " + cp2x + " " + cp2y + ", " + p2.x + " " + p2.y);
  }

  var strokePath = strokeParts.join(" ");
  var firstPt = pts[0];
  var lastPt = pts[pts.length - 1];
  var fillPath = strokePath + " L " + lastPt.x + " " + h + " L " + firstPt.x + " " + h + " Z";

  return {
    fillPath: fillPath,
    strokePath: strokePath,
    peakPoint: maxPt,
  };
}

export function clearHeatmapOverlay(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc || typeof doc.getElementById !== "function") return false;
  var existing = doc.getElementById(HEATMAP_OVERLAY_ID);
  if (existing && existing.parentNode && typeof existing.parentNode.removeChild === "function") {
    existing.parentNode.removeChild(existing);
    return true;
  }
  return false;
}

function createSvgElement(doc, tag) {
  if (typeof doc.createElementNS === "function") {
    return doc.createElementNS("http://www.w3.org/2000/svg", tag);
  }
  return doc.createElement(tag);
}

export function renderHeatmapOverlay(markers, duration, docOverride, opts) {
  var o = opts || {};
  var doc = getDoc(docOverride);
  var win = getWin(o.window);
  var enabled = readBoolConfig("enableMostReplayedHeatmap", true, o.configRead);

  if (!doc || !enabled || isMultiviewActive(doc, win) || !Array.isArray(markers) || markers.length === 0) {
    clearHeatmapOverlay(doc);
    return null;
  }

  var anchor = findHeatmapAnchor(doc);
  if (!anchor || typeof doc.createElement !== "function") {
    return null;
  }

  var paths = buildHeatmapSvgPath(markers, duration, 1000, 32);
  if (!paths.fillPath) {
    clearHeatmapOverlay(doc);
    return null;
  }

  var sig =
    String(markers.length) +
    "|" +
    String(Math.round((Number(duration) || 0) * 100)) +
    "|" +
    (paths.peakPoint ? String(Math.round(paths.peakPoint.timeSec)) : "");

  var overlay = typeof doc.getElementById === "function" ? doc.getElementById(HEATMAP_OVERLAY_ID) : null;
  if (overlay && overlay.parentNode !== anchor) {
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    overlay = null;
  }

  if (
    overlay &&
    overlay.parentNode === anchor &&
    overlay.firstChild &&
    typeof overlay.getAttribute === "function" &&
    overlay.getAttribute("data-axo-hm-sig") === sig
  ) {
    if (anchor.style) anchor.style.overflow = "visible";
    if (anchor.parentNode && anchor.parentNode.style) anchor.parentNode.style.overflow = "visible";
    return overlay;
  }

  if (!overlay) {
    overlay = doc.createElement("div");
    overlay.id = HEATMAP_OVERLAY_ID;
    overlay.className = "axotube-heatmap-overlay";
    overlay.style.position = "absolute";
    overlay.style.left = "0";
    overlay.style.right = "0";
    overlay.style.bottom = "100%";
    overlay.style.height = "28px";
    overlay.style.marginBottom = "2px";
    overlay.style.pointerEvents = "none";
    overlay.style.zIndex = "2";
    overlay.style.overflow = "visible";
    if (anchor.style && (!anchor.style.position || anchor.style.position === "static")) {
      anchor.style.position = "relative";
    }
    anchor.appendChild(overlay);
  }
  if (typeof overlay.setAttribute === "function") {
    overlay.setAttribute("data-axo-hm-sig", sig);
  }
  if (anchor.style) {
    anchor.style.overflow = "visible";
  }
  if (anchor.parentNode && anchor.parentNode.style) {
    anchor.parentNode.style.overflow = "visible";
  }

  while (overlay.firstChild) {
    overlay.removeChild(overlay.firstChild);
  }

  var svg = createSvgElement(doc, "svg");
  if (typeof svg.setAttribute === "function") {
    svg.setAttribute("viewBox", "0 0 1000 32");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("aria-hidden", "true");
  }
  if (svg.style) {
    svg.style.display = "block";
    svg.style.width = "100%";
    svg.style.height = "100%";
    svg.style.pointerEvents = "none";
    svg.style.overflow = "visible";
  }

  var fillEl = createSvgElement(doc, "path");
  if (typeof fillEl.setAttribute === "function") {
    fillEl.setAttribute("d", paths.fillPath);
    fillEl.setAttribute("fill", "rgba(255,255,255,0.28)");
    fillEl.setAttribute("stroke", "none");
  }
  svg.appendChild(fillEl);

  var strokeEl = createSvgElement(doc, "path");
  if (typeof strokeEl.setAttribute === "function") {
    strokeEl.setAttribute("d", paths.strokePath);
    strokeEl.setAttribute("fill", "none");
    strokeEl.setAttribute("stroke", "rgba(255,255,255,0.55)");
    strokeEl.setAttribute("stroke-width", "1.5");
  }
  svg.appendChild(strokeEl);

  if (paths.peakPoint) {
    var dot = createSvgElement(doc, "circle");
    if (typeof dot.setAttribute === "function") {
      dot.setAttribute("class", "axotube-heatmap-peak-dot");
      dot.setAttribute("cx", String(paths.peakPoint.x));
      dot.setAttribute("cy", String(paths.peakPoint.y));
      dot.setAttribute("r", "3.2");
      dot.setAttribute("fill", "rgba(255,255,255,0.9)");
      dot.setAttribute("data-peak-sec", String(Math.round(paths.peakPoint.timeSec)));
    }
    svg.appendChild(dot);
  }

  overlay.appendChild(svg);
  return overlay;
}

function extractHighlightTimeFromSource(source) {
  if (source === null || source === undefined) return null;
  if (typeof source === "number" && isFinite(source) && source >= 0) return source;
  if (Array.isArray(source)) {
    for (var i = 0; i < source.length; i++) {
      var seg = source[i];
      if (!seg) continue;
      if (seg.category === "poi_highlight") {
        if (typeof seg.start === "number" && isFinite(seg.start)) return seg.start;
        if (Array.isArray(seg.segment) && typeof seg.segment[0] === "number" && isFinite(seg.segment[0])) {
          return seg.segment[0];
        }
      }
    }
    return null;
  }
  if (typeof source === "object") {
    if (typeof source.start === "number" && isFinite(source.start)) return source.start;
    if (typeof source.time === "number" && isFinite(source.time)) return source.time;
    if (Array.isArray(source.segment) && typeof source.segment[0] === "number" && isFinite(source.segment[0])) {
      return source.segment[0];
    }
    if (Array.isArray(source.segments)) {
      return extractHighlightTimeFromSource(source.segments);
    }
  }
  return null;
}

export function getSponsorBlockHighlightTime(opts) {
  var o = opts || {};
  var fromExplicit = extractHighlightTimeFromSource(o.highlights !== undefined ? o.highlights : o.segments);
  if (fromExplicit !== null) return fromExplicit;

  var win = getWin(o.window);
  if (win && win.__axotubeSponsorBlockHighlight !== undefined) {
    var fromWin = extractHighlightTimeFromSource(win.__axotubeSponsorBlockHighlight);
    if (fromWin !== null) return fromWin;
  }

  try {
    var sb = typeof o.getSponsorBlock === "function" ? o.getSponsorBlock() : getSponsorBlock();
    if (sb && Array.isArray(sb.segments)) {
      var fromSb = extractHighlightTimeFromSource(sb.segments);
      if (fromSb !== null) return fromSb;
    }
  } catch (e) {}

  return null;
}

export function jumpToMostReplayedPeak(opts) {
  var o = opts || {};
  if (!o.force && !readBoolConfig("enableJumpToPeak", true, o.configRead)) {
    return { jumped: false, reason: "disabled" };
  }

  var videoId = o.videoId || (typeof getCurrentVideoId === "function" ? getCurrentVideoId() : null);
  var markers = Array.isArray(o.markers) ? o.markers : null;
  var duration = typeof o.duration === "number" && o.duration > 0 ? o.duration : getDuration();
  if (!markers && videoId) {
    var cached = getCachedHeatMarkers(videoId, o.window);
    if (cached) {
      markers = cached.markers;
      if (!duration && cached.duration) duration = cached.duration;
    }
  }

  var peakInfo = findMostReplayedPeak(markers || [], duration);
  if (!peakInfo.peak) {
    return { jumped: false, reason: "no_heatmap" };
  }

  var currentTime = typeof o.currentTime === "number" && isFinite(o.currentTime) ? o.currentTime : getCurrentTime();
  var targetSec = peakInfo.peak.peakTimeSec;

  // If already at or past primary peak, jump to the next peak > currentTime; otherwise wrap to primary peak.
  if (currentTime >= peakInfo.peak.peakTimeSec - 2) {
    var allPeaks = [peakInfo.peak].concat(peakInfo.secondaryPeaks || []);
    allPeaks.sort(function (a, b) {
      return a.peakTimeSec - b.peakTimeSec;
    });
    var nextPeak = null;
    for (var i = 0; i < allPeaks.length; i++) {
      if (allPeaks[i].peakTimeSec > currentTime + 2) {
        nextPeak = allPeaks[i];
        break;
      }
    }
    targetSec = nextPeak ? nextPeak.peakTimeSec : peakInfo.peak.peakTimeSec;
  }

  var doSeek = typeof o.seekTo === "function" ? o.seekTo : seekTo;
  doSeek(targetSec);

  var formatted = formatTimestamp(targetSec);
  var toastFn = typeof o.showToast === "function" ? o.showToast : showToast;
  try {
    toastFn("AxoTube", "Jumped to Most Replayed (" + formatted + ")");
  } catch (e) {}

  return {
    jumped: true,
    kind: "most_replayed",
    time: targetSec,
    formatted: formatted,
  };
}

export function jumpToSponsorBlockHighlight(opts) {
  var o = opts || {};
  var highlightSec = getSponsorBlockHighlightTime(o);
  if (highlightSec === null) {
    return { jumped: false, reason: "no_highlight" };
  }

  var doSeek = typeof o.seekTo === "function" ? o.seekTo : seekTo;
  doSeek(highlightSec);

  var formatted = formatTimestamp(highlightSec);
  var toastFn = typeof o.showToast === "function" ? o.showToast : showToast;
  try {
    toastFn("AxoTube", "Jumped to Highlight (" + formatted + ")");
  } catch (e) {}

  return {
    jumped: true,
    kind: "sponsorblock_highlight",
    time: highlightSec,
    formatted: formatted,
  };
}

export function jumpAheadSmart(opts) {
  var o = opts || {};
  var videoId = o.videoId || (typeof getCurrentVideoId === "function" ? getCurrentVideoId() : null) || "__default__";
  var highlightSec = getSponsorBlockHighlightTime(o);

  var markers = Array.isArray(o.markers) ? o.markers : null;
  var duration = typeof o.duration === "number" && o.duration > 0 ? o.duration : getDuration();
  if (!markers && videoId !== "__default__") {
    var cached = getCachedHeatMarkers(videoId, o.window);
    if (cached) {
      markers = cached.markers;
      if (!duration && cached.duration) duration = cached.duration;
    }
  }
  var peakInfo = findMostReplayedPeak(markers || [], duration);
  var hasPeak = !!peakInfo.peak && (o.force || readBoolConfig("enableJumpToPeak", true, o.configRead));
  var hasHighlight = highlightSec !== null;

  if (!hasHighlight && !hasPeak) {
    return { jumped: false, reason: "no_targets" };
  }

  if (hasHighlight && !hasPeak) {
    lastSmartJumpByVideo[videoId] = "sponsorblock_highlight";
    return jumpToSponsorBlockHighlight(o);
  }
  if (!hasHighlight && hasPeak) {
    lastSmartJumpByVideo[videoId] = "most_replayed";
    return jumpToMostReplayedPeak(o);
  }

  // Both exist: if user already jumped once on this video, cycle to the other!
  var prev = lastSmartJumpByVideo[videoId];
  if (prev === "sponsorblock_highlight") {
    lastSmartJumpByVideo[videoId] = "most_replayed";
    return jumpToMostReplayedPeak(o);
  }
  if (prev === "most_replayed") {
    lastSmartJumpByVideo[videoId] = "sponsorblock_highlight";
    return jumpToSponsorBlockHighlight(o);
  }

  var preferHighlight = readBoolConfig("preferSponsorBlockHighlight", true, o.configRead);
  if (preferHighlight) {
    lastSmartJumpByVideo[videoId] = "sponsorblock_highlight";
    return jumpToSponsorBlockHighlight(o);
  }
  lastSmartJumpByVideo[videoId] = "most_replayed";
  return jumpToMostReplayedPeak(o);
}

var PREMIUM_JUMP_AHEAD_CSS = [
  "ytlr-jump-ahead-button-renderer:not([data-axotube-jump-ahead]),",
  ".ytlr-jump-ahead-upsell:not([data-axotube-jump-ahead]),",
  "[data-premium-jump-ahead=\"true\"]:not([data-axotube-jump-ahead]),",
  "[data-axotube-hidden-premium-jump=\"true\"] {",
  "  display: none !important;",
  "  visibility: hidden !important;",
  "}",
].join("\n");

export function hidePremiumJumpAheadElements(docOverride, readCfg) {
  var doc = getDoc(docOverride);
  var hide = readBoolConfig("hidePremiumJumpAheadPrompt", true, readCfg);
  if (!doc) return 0;

  if (hide) {
    setStyle(PREMIUM_JUMP_STYLE_ID, PREMIUM_JUMP_AHEAD_CSS, doc);
  } else {
    removeStyle(PREMIUM_JUMP_STYLE_ID, doc);
  }

  if (typeof doc.querySelectorAll !== "function") return 0;
  var candidates = doc.querySelectorAll(
    "ytlr-jump-ahead-button-renderer, ytlr-timely-action-renderer, [aria-label]"
  );
  var affected = 0;
  for (var i = 0; i < candidates.length; i++) {
    var el = candidates[i];
    if (!el || typeof el.getAttribute !== "function") continue;
    // Never hide AxoTube's own jump buttons
    if (el.getAttribute("data-axotube-jump-ahead")) continue;

    var label = String(el.getAttribute("aria-label") || el.textContent || "").toLowerCase();
    var tag = el.tagName ? String(el.tagName).toLowerCase() : "";
    var isPremiumJump =
      tag === "ytlr-jump-ahead-button-renderer" ||
      (label.indexOf("jump ahead") !== -1 && (label.indexOf("premium") !== -1 || label.indexOf("try") !== -1 || el.getAttribute("data-premium-jump-ahead") === "true"));

    if (isPremiumJump) {
      if (hide) {
        if (typeof el.setAttribute === "function") el.setAttribute("data-axotube-hidden-premium-jump", "true");
        if (el.style) el.style.display = "none";
        affected++;
      } else {
        if (typeof el.removeAttribute === "function") el.removeAttribute("data-axotube-hidden-premium-jump");
        if (el.style && el.style.display === "none") el.style.display = "";
      }
    }
  }
  return affected;
}

function resolveHeatmapEndpoint(videoId, winOverride) {
  var base = "";
  if (typeof getProxyUrl === "function") {
    try {
      base = getProxyUrl() || "";
    } catch (e) {
      base = "";
    }
  }
  if (!base) {
    var win = getWin(winOverride);
    if (win && win.location && win.location.origin && win.location.origin !== "null") {
      base = String(win.location.origin);
    }
  }
  if (!base) return "";
  base = base.replace(/\/+$/, "");
  return base + "/axotube/heatmap?v=" + encodeURIComponent(videoId);
}

export function fetchHeatmapFromService(videoId, opts) {
  var o = opts || {};
  if (!videoId || typeof videoId !== "string") return null;
  if (!o.force && emptyHeatmapVideos[videoId]) return null;
  if (inFlightHeatmapFetches[videoId]) return inFlightHeatmapFetches[videoId];

  var win = getWin(o.window);
  var doc = getDoc(o.document);
  var fetchFn =
    typeof o.fetch === "function"
      ? o.fetch
      : (win && typeof win.fetch === "function"
          ? win.fetch.bind(win)
          : (typeof fetch === "function" ? fetch : null));
  if (!fetchFn) return null;

  var url = typeof o.url === "string" && o.url ? o.url : resolveHeatmapEndpoint(videoId, win);
  if (!url) return null;

  var p;
  try {
    p = Promise.resolve(fetchFn(url, { credentials: "same-origin" }))
      .then(function (res) {
        if (!res || !res.ok) return null;
        return res.json();
      })
      .then(function (json) {
        delete inFlightHeatmapFetches[videoId];
        if (!json || !json.ok || !Array.isArray(json.markers)) return null;
        if (json.markers.length === 0) {
          markEmptyHeatmapVideo(videoId);
          return null;
        }
        var markers = normalizeHeatMarkers(json.markers);
        if (markers.length === 0) {
          markEmptyHeatmapVideo(videoId);
          return null;
        }
        var inferredDuration =
          typeof json.duration === "number" && isFinite(json.duration) && json.duration > 0
            ? json.duration
            : (markers[markers.length - 1] ? markers[markers.length - 1].endSec : 0);
        var peakResult = findMostReplayedPeak(markers, inferredDuration);
        var record = {
          videoId: videoId,
          markers: markers,
          peak: peakResult.peak,
          secondaryPeaks: peakResult.secondaryPeaks,
          duration: inferredDuration,
          updatedAt: Date.now(),
        };
        setCachedHeatMarkers(videoId, record, win);
        if (!o.skipRender) {
          var activeId = typeof getCurrentVideoId === "function" ? getCurrentVideoId() : null;
          if (!activeId || activeId === videoId) {
            refreshHeatmapForCurrentVideo(doc, win);
          }
        }
        return record;
      })
      .catch(function () {
        delete inFlightHeatmapFetches[videoId];
        return null;
      });
    inFlightHeatmapFetches[videoId] = p;
    return p;
  } catch (e) {
    delete inFlightHeatmapFetches[videoId];
    return null;
  }
}

export function refreshHeatmapForCurrentVideo(docOverride, winOverride) {
  var doc = getDoc(docOverride);
  var win = getWin(winOverride);
  hidePremiumJumpAheadElements(doc);
  if (!readBoolConfig("enableMostReplayedHeatmap", true)) {
    clearHeatmapOverlay(doc);
    return null;
  }
  var videoId = typeof getCurrentVideoId === "function" ? getCurrentVideoId() : null;
  if (!videoId) {
    clearHeatmapOverlay(doc);
    return null;
  }
  var cached = getCachedHeatMarkers(videoId, win);
  if (!cached || !cached.markers || cached.markers.length === 0) {
    clearHeatmapOverlay(doc);
    fetchHeatmapFromService(videoId, { document: doc, window: win });
    return null;
  }
  var dur = getDuration() || cached.duration || 0;
  return renderHeatmapOverlay(cached.markers, dur, doc, { window: win });
}

export function initMostReplayedHeatmap() {
  if (initialized) return;
  initialized = true;

  var win = getWin();
  if (win) {
    win.__axotubeJumpAhead = {
      jumpToMostReplayedPeak: jumpToMostReplayedPeak,
      jumpToSponsorBlockHighlight: jumpToSponsorBlockHighlight,
      jumpAheadSmart: jumpAheadSmart,
    };
  }

  try {
    unsubResponseHook = registerResponseHook(
      function (data) {
        var extracted = extractHeatMarkersFromResponse(data);
        if (extracted && extracted.videoId) {
          var currentId = typeof getCurrentVideoId === "function" ? getCurrentVideoId() : null;
          if (!currentId || currentId === extracted.videoId) {
            if (refreshTimerCancel) {
              refreshTimerCancel();
              refreshTimerCancel = null;
            }
            refreshTimerCancel = scheduleTimeout(function () {
              refreshTimerCancel = null;
              refreshHeatmapForCurrentVideo();
            }, 120);
          }
        }
        return data;
      },
      { name: "mostReplayedHeatmap", priority: 20 }
    );
  } catch (e) {}

  if (PlayerController && typeof PlayerController.on === "function") {
    var ensureHeatmapMounted = function () {
      var d = getDoc();
      if (!d || typeof d.getElementById !== "function") return;
      if (!d.getElementById(HEATMAP_OVERLAY_ID) && findHeatmapAnchor(d)) {
        refreshHeatmapForCurrentVideo(d);
      }
    };
    playerUnsubs.push(
      PlayerController.on("videoChange", function () {
        refreshHeatmapForCurrentVideo();
      })
    );
    playerUnsubs.push(
      PlayerController.on("overlayOpen", function () {
        refreshHeatmapForCurrentVideo();
        scheduleTimeout(ensureHeatmapMounted, 150);
        scheduleTimeout(ensureHeatmapMounted, 600);
      })
    );
    playerUnsubs.push(
      PlayerController.on("play", function () {
        ensureHeatmapMounted();
      })
    );
    playerUnsubs.push(
      PlayerController.on("timeTick", function () {
        ensureHeatmapMounted();
      })
    );
    playerUnsubs.push(
      PlayerController.on("watchLeave", function () {
        clearHeatmapOverlay();
      })
    );
  }

  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configListener = function (event) {
      var key = event && event.detail ? event.detail.key : "";
      if (
        key === "enableMostReplayedHeatmap" ||
        key === "enableJumpToPeak" ||
        key === "hidePremiumJumpAheadPrompt" ||
        key === "preferSponsorBlockHighlight"
      ) {
        refreshHeatmapForCurrentVideo();
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }

  hidePremiumJumpAheadElements();
  refreshHeatmapForCurrentVideo();
}

export function destroyMostReplayedHeatmap() {
  initialized = false;
  inFlightHeatmapFetches = {};
  emptyHeatmapVideos = {};
  if (refreshTimerCancel) {
    refreshTimerCancel();
    refreshTimerCancel = null;
  }
  if (typeof unsubResponseHook === "function") {
    try {
      unsubResponseHook();
    } catch (e) {}
    unsubResponseHook = null;
  }
  for (var i = 0; i < playerUnsubs.length; i++) {
    try {
      if (typeof playerUnsubs[i] === "function") playerUnsubs[i]();
    } catch (e) {}
  }
  playerUnsubs = [];
  if (configListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }
  clearHeatmapOverlay();
  removeStyle(PREMIUM_JUMP_STYLE_ID);
  var win = getWin();
  if (win && win.__axotubeJumpAhead) {
    delete win.__axotubeJumpAhead;
  }
}

export var init = initMostReplayedHeatmap;
export var destroy = destroyMostReplayedHeatmap;
