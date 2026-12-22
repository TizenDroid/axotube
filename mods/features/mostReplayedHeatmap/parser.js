// Pure heatmap marker normalization, peak detection, SVG curve math, and chapter normalization (ES5-safe).

export var SECONDARY_PEAK_THRESHOLD = 0.75;
export var PEAK_MIN_SEPARATION_SEC = 8;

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

export function toFiniteNumber(val) {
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

export function collectRawMarkersFromResponse(data) {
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
    // Leave 3px headroom at top for stroke so peaks never clip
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

export function normalizeChapterStarts(rawChapters, duration) {
  if (!Array.isArray(rawChapters) || rawChapters.length < 2) return [];
  var dur = typeof duration === "number" && isFinite(duration) && duration > 0 ? duration : 0;
  var out = [];
  for (var i = 0; i < rawChapters.length; i++) {
    var ch = rawChapters[i];
    if (!ch || typeof ch !== "object") continue;
    var sec = NaN;
    if (typeof ch.startSec === "number" && isFinite(ch.startSec)) sec = ch.startSec;
    else if (typeof ch.startTime === "number" && isFinite(ch.startTime)) sec = ch.startTime;
    else if (typeof ch.startMillis === "number" && isFinite(ch.startMillis)) sec = ch.startMillis / 1000;
    else if (typeof ch.timeRangeStartMillis === "number" && isFinite(ch.timeRangeStartMillis)) sec = ch.timeRangeStartMillis / 1000;
    if (!isFinite(sec) || sec <= 0.5) continue;
    if (dur > 0 && sec >= dur - 0.5) continue;
    out.push(Math.round(sec * 100) / 100);
  }
  out.sort(function (a, b) {
    return a - b;
  });
  var deduped = [];
  for (var j = 0; j < out.length; j++) {
    if (deduped.length > 0 && Math.abs(deduped[deduped.length - 1] - out[j]) < 0.5) continue;
    deduped.push(out[j]);
  }
  return deduped;
}
