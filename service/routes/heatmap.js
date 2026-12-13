"use strict";

var UPSTREAM_NEXT_URL = "https://www.youtube.com/youtubei/v1/next?prettyPrint=false";
var WEB_CLIENT_VERSION = "2.20250201.00.00";
var WEB_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
var UPSTREAM_TIMEOUT_MS = 8000;
var CACHE_MAX_ENTRIES = 60;
var CACHE_HIT_TTL_MS = 60 * 60 * 1000;
var CACHE_EMPTY_TTL_MS = 10 * 60 * 1000;

function isValidVideoId(videoId) {
  return typeof videoId === "string" && /^[A-Za-z0-9_-]{6,20}$/.test(videoId);
}

function toFiniteNumber(val, fallback) {
  var n = typeof val === "number" ? val : Number(val);
  return isFinite(n) ? n : fallback;
}

function normalizeMarker(raw) {
  if (!raw || typeof raw !== "object") return null;
  var src = raw.heatMarkerRenderer && typeof raw.heatMarkerRenderer === "object"
    ? raw.heatMarkerRenderer
    : raw;

  var startMillis = toFiniteNumber(
    src.startMillis !== undefined ? src.startMillis : src.timeRangeStartMillis,
    NaN
  );
  var durationMillis = toFiniteNumber(
    src.durationMillis !== undefined ? src.durationMillis : src.markerDurationMillis,
    NaN
  );
  var intensity = toFiniteNumber(
    src.intensityScoreNormalized !== undefined
      ? src.intensityScoreNormalized
      : (src.heatMarkerIntensityScoreNormalized !== undefined
          ? src.heatMarkerIntensityScoreNormalized
          : src.intensity),
    NaN
  );

  if (!isFinite(startMillis) || startMillis < 0) return null;
  if (!isFinite(durationMillis) || durationMillis <= 0) return null;
  if (!isFinite(intensity)) return null;

  if (intensity < 0) intensity = 0;
  if (intensity > 1) intensity = 1;

  return {
    startMillis: startMillis,
    durationMillis: durationMillis,
    intensity: Math.round(intensity * 10000) / 10000
  };
}

function normalizeMarkerList(rawMarkers) {
  if (!Array.isArray(rawMarkers) || rawMarkers.length === 0) return [];
  var out = [];
  for (var i = 0; i < rawMarkers.length; i++) {
    var m = normalizeMarker(rawMarkers[i]);
    if (m) out.push(m);
  }
  out.sort(function (a, b) {
    return a.startMillis - b.startMillis;
  });
  return out;
}

function computeDurationSec(markers) {
  if (!Array.isArray(markers) || markers.length === 0) return 0;
  var maxEndMs = 0;
  for (var i = 0; i < markers.length; i++) {
    var endMs = markers[i].startMillis + markers[i].durationMillis;
    if (endMs > maxEndMs) maxEndMs = endMs;
  }
  return maxEndMs > 0 ? Math.round((maxEndMs / 1000) * 100) / 100 : 0;
}

function extractPlainText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node.simpleText === "string") return node.simpleText;
  if (typeof node.content === "string") return node.content;
  if (Array.isArray(node.runs)) {
    var out = "";
    for (var i = 0; i < node.runs.length; i++) {
      if (node.runs[i] && typeof node.runs[i].text === "string") {
        out += node.runs[i].text;
      }
    }
    return out;
  }
  return "";
}

function normalizeChapterList(rawList) {
  if (!Array.isArray(rawList) || rawList.length === 0) return [];
  var out = [];
  for (var i = 0; i < rawList.length; i++) {
    var item = rawList[i];
    if (!item || typeof item !== "object") continue;
    var src = item.chapterRenderer || item.macroMarkersListItemRenderer || item;
    var startMs = toFiniteNumber(
      src.timeRangeStartMillis !== undefined
        ? src.timeRangeStartMillis
        : (src.startMillis !== undefined ? src.startMillis : NaN),
      NaN
    );
    if (!isFinite(startMs) && src.onTap && src.onTap.watchEndpoint && src.onTap.watchEndpoint.startTimeSeconds !== undefined) {
      var startS = toFiniteNumber(src.onTap.watchEndpoint.startTimeSeconds, NaN);
      if (isFinite(startS)) startMs = startS * 1000;
    }
    if (!isFinite(startMs) || startMs < 0) continue;
    out.push({
      startMillis: Math.round(startMs),
      startSec: Math.round((startMs / 1000) * 100) / 100,
      title: extractPlainText(src.title)
    });
  }
  out.sort(function (a, b) {
    return a.startMillis - b.startMillis;
  });
  var deduped = [];
  for (var j = 0; j < out.length; j++) {
    var prev = deduped.length > 0 ? deduped[deduped.length - 1] : null;
    if (prev && Math.abs(prev.startMillis - out[j].startMillis) < 500) continue;
    deduped.push(out[j]);
  }
  return deduped.length >= 2 ? deduped : [];
}

function extractChaptersFromNext(data) {
  if (!data || typeof data !== "object") return [];

  // 1. playerOverlays...multiMarkersPlayerBarRenderer.markersMap[*].value.chapters
  var decorated =
    data.playerOverlays &&
    data.playerOverlays.playerOverlayRenderer &&
    data.playerOverlays.playerOverlayRenderer.decoratedPlayerBarRenderer;
  var innerDecorated =
    decorated && decorated.decoratedPlayerBarRenderer
      ? decorated.decoratedPlayerBarRenderer
      : decorated;
  var markersMap =
    innerDecorated &&
    innerDecorated.playerBar &&
    innerDecorated.playerBar.multiMarkersPlayerBarRenderer &&
    Array.isArray(innerDecorated.playerBar.multiMarkersPlayerBarRenderer.markersMap)
      ? innerDecorated.playerBar.multiMarkersPlayerBarRenderer.markersMap
      : null;

  if (markersMap) {
    for (var j = 0; j < markersMap.length; j++) {
      var entry = markersMap[j];
      var chList = entry && entry.value && Array.isArray(entry.value.chapters) ? entry.value.chapters : null;
      if (chList && chList.length > 0) {
        var norm = normalizeChapterList(chList);
        if (norm.length >= 2) return norm;
      }
    }
  }

  // 2. frameworkUpdates.entityBatchUpdate.mutations[*].payload.macroMarkersListEntity
  var mutations =
    data.frameworkUpdates &&
    data.frameworkUpdates.entityBatchUpdate &&
    Array.isArray(data.frameworkUpdates.entityBatchUpdate.mutations)
      ? data.frameworkUpdates.entityBatchUpdate.mutations
      : null;
  if (mutations) {
    for (var i = 0; i < mutations.length; i++) {
      var mut = mutations[i];
      var ml =
        mut &&
        mut.payload &&
        mut.payload.macroMarkersListEntity &&
        mut.payload.macroMarkersListEntity.markersList;
      if (
        ml &&
        typeof ml.markerType === "string" &&
        ml.markerType.indexOf("CHAPTER") !== -1 &&
        Array.isArray(ml.markers)
      ) {
        var normMut = normalizeChapterList(ml.markers);
        if (normMut.length >= 2) return normMut;
      }
    }
  }

  // 3. engagementPanels[*].engagementPanelSectionListRenderer.content.macroMarkersListRenderer.contents
  var panels = Array.isArray(data.engagementPanels) ? data.engagementPanels : null;
  if (panels) {
    for (var p = 0; p < panels.length; p++) {
      var pnl = panels[p] && panels[p].engagementPanelSectionListRenderer;
      var contents =
        pnl &&
        pnl.content &&
        pnl.content.macroMarkersListRenderer &&
        Array.isArray(pnl.content.macroMarkersListRenderer.contents)
          ? pnl.content.macroMarkersListRenderer.contents
          : null;
      if (contents && contents.length > 0) {
        var normPanel = normalizeChapterList(contents);
        if (normPanel.length >= 2) return normPanel;
      }
    }
  }

  return [];
}

function extractHeatmapFromNext(data) {
  if (!data || typeof data !== "object") {
    return { markers: [], chapters: [], duration: 0 };
  }
  var chapters = extractChaptersFromNext(data);

  // 1. Primary path: frameworkUpdates.entityBatchUpdate.mutations[*].payload.macroMarkersListEntity
  var mutations =
    data.frameworkUpdates &&
    data.frameworkUpdates.entityBatchUpdate &&
    Array.isArray(data.frameworkUpdates.entityBatchUpdate.mutations)
      ? data.frameworkUpdates.entityBatchUpdate.mutations
      : null;

  if (mutations) {
    for (var i = 0; i < mutations.length; i++) {
      var mut = mutations[i];
      var ml =
        mut &&
        mut.payload &&
        mut.payload.macroMarkersListEntity &&
        mut.payload.macroMarkersListEntity.markersList;
      if (ml && ml.markerType === "MARKER_TYPE_HEATMAP" && Array.isArray(ml.markers)) {
        var normalized = normalizeMarkerList(ml.markers);
        if (normalized.length > 0) {
          return {
            markers: normalized,
            chapters: chapters,
            duration: computeDurationSec(normalized)
          };
        }
      }
    }
  }

  // 2. Fallback path: playerOverlays...multiMarkersPlayerBarRenderer.markersMap
  var decorated =
    data.playerOverlays &&
    data.playerOverlays.playerOverlayRenderer &&
    data.playerOverlays.playerOverlayRenderer.decoratedPlayerBarRenderer;
  var innerDecorated =
    decorated && decorated.decoratedPlayerBarRenderer
      ? decorated.decoratedPlayerBarRenderer
      : decorated;
  var markersMap =
    innerDecorated &&
    innerDecorated.playerBar &&
    innerDecorated.playerBar.multiMarkersPlayerBarRenderer &&
    Array.isArray(innerDecorated.playerBar.multiMarkersPlayerBarRenderer.markersMap)
      ? innerDecorated.playerBar.multiMarkersPlayerBarRenderer.markersMap
      : null;

  if (markersMap) {
    for (var j = 0; j < markersMap.length; j++) {
      var entry = markersMap[j];
      var heatMarkers =
        entry &&
        entry.value &&
        entry.value.heatmap &&
        entry.value.heatmap.heatmapRenderer &&
        entry.value.heatmap.heatmapRenderer.heatMarkers;
      if (Array.isArray(heatMarkers)) {
        var fallbackMarkers = normalizeMarkerList(heatMarkers);
        if (fallbackMarkers.length > 0) {
          return {
            markers: fallbackMarkers,
            chapters: chapters,
            duration: computeDurationSec(fallbackMarkers)
          };
        }
      }
    }
  }

  return { markers: [], chapters: chapters, duration: 0 };
}

function createHeatmapCache(maxEntries, hitTtlMs, emptyTtlMs) {
  var order = [];
  var store = {};
  var limit = typeof maxEntries === "number" && maxEntries > 0 ? maxEntries : CACHE_MAX_ENTRIES;
  var hitTtl = typeof hitTtlMs === "number" && hitTtlMs > 0 ? hitTtlMs : CACHE_HIT_TTL_MS;
  var emptyTtl = typeof emptyTtlMs === "number" && emptyTtlMs > 0 ? emptyTtlMs : CACHE_EMPTY_TTL_MS;

  function get(videoId, now) {
    if (!Object.prototype.hasOwnProperty.call(store, videoId)) return null;
    var item = store[videoId];
    if (!item || now >= item.expiresAt) {
      delete store[videoId];
      var staleIdx = order.indexOf(videoId);
      if (staleIdx !== -1) order.splice(staleIdx, 1);
      return null;
    }
    var idx = order.indexOf(videoId);
    if (idx !== -1) {
      order.splice(idx, 1);
      order.push(videoId);
    }
    return item.value;
  }

  function set(videoId, value, now) {
    var hasMarkers = value && Array.isArray(value.markers) && value.markers.length > 0;
    var ttl = hasMarkers ? hitTtl : emptyTtl;
    var idx = order.indexOf(videoId);
    if (idx !== -1) order.splice(idx, 1);
    order.push(videoId);
    store[videoId] = {
      value: value,
      expiresAt: now + ttl
    };
    while (order.length > limit) {
      var evicted = order.shift();
      delete store[evicted];
    }
  }

  return {
    get: get,
    set: set
  };
}

function mountHeatmapRoutes(app, deps) {
  var d = deps || {};
  var fetchFn = d.fetch || require("../httpClient.js");
  var httpsAgent = d.httpsAgent;
  var nowFn = typeof d.now === "function" ? d.now : function () { return Date.now(); };
  var cache = createHeatmapCache(d.cacheMaxEntries, d.hitTtlMs, d.emptyTtlMs);
  var inFlight = {};

  function fetchHeatmapUpstream(videoId) {
    if (inFlight[videoId]) {
      return inFlight[videoId];
    }
    var body = JSON.stringify({
      context: {
        client: {
          clientName: "WEB",
          clientVersion: WEB_CLIENT_VERSION,
          hl: "en",
          gl: "US"
        }
      },
      videoId: videoId
    });
    var opts = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": WEB_USER_AGENT,
        "X-YouTube-Client-Name": "1",
        "X-YouTube-Client-Version": WEB_CLIENT_VERSION,
        "Origin": "https://www.youtube.com",
        "Referer": "https://www.youtube.com/watch?v=" + videoId
      },
      body: body,
      timeout: typeof d.timeoutMs === "number" ? d.timeoutMs : UPSTREAM_TIMEOUT_MS
    };
    if (httpsAgent) {
      opts.agent = httpsAgent;
    }

    var p = Promise.resolve()
      .then(function () {
        return fetchFn(UPSTREAM_NEXT_URL, opts);
      })
      .then(function (upstreamRes) {
        if (!upstreamRes || (upstreamRes.status !== 200 && !upstreamRes.ok)) {
          var statusCode = upstreamRes && upstreamRes.status ? upstreamRes.status : 0;
          throw new Error("upstream_status_" + statusCode);
        }
        if (typeof upstreamRes.json === "function") {
          return upstreamRes.json();
        }
        return upstreamRes.text().then(function (txt) {
          return JSON.parse(txt);
        });
      })
      .then(function (json) {
        var extracted = extractHeatmapFromNext(json);
        cache.set(videoId, extracted, nowFn());
        delete inFlight[videoId];
        return extracted;
      })
      .catch(function (err) {
        delete inFlight[videoId];
        throw err;
      });

    inFlight[videoId] = p;
    return p;
  }

  app.get("/axotube/heatmap", function (req, res) {
    var videoId = req && req.query && typeof req.query.v === "string" ? req.query.v.trim() : "";
    if (!isValidVideoId(videoId)) {
      return res.status(400).json({ ok: false, error: "invalid_video_id", markers: [] });
    }

    var cached = cache.get(videoId, nowFn());
    if (cached) {
      res.setHeader("Cache-Control", "public, max-age=300");
      return res.status(200).json({
        ok: true,
        videoId: videoId,
        markers: cached.markers,
        chapters: cached.chapters || [],
        duration: cached.duration,
        cached: true
      });
    }

    fetchHeatmapUpstream(videoId)
      .then(function (result) {
        res.setHeader("Cache-Control", "public, max-age=300");
        res.status(200).json({
          ok: true,
          videoId: videoId,
          markers: result.markers,
          chapters: result.chapters || [],
          duration: result.duration,
          cached: false
        });
      })
      .catch(function () {
        res.status(502).json({
          ok: false,
          error: "upstream_failed",
          videoId: videoId,
          markers: []
        });
      });
  });
}

module.exports = {
  mountHeatmapRoutes: mountHeatmapRoutes,
  extractHeatmapFromNext: extractHeatmapFromNext,
  extractChaptersFromNext: extractChaptersFromNext,
  isValidVideoId: isValidVideoId
};
