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
import { observeDirectChildren } from "../shared/domBus.js";
import { hasOpenOverlayInDom } from "../shared/ytSelectors.js";

import {
  SECONDARY_PEAK_THRESHOLD,
  PEAK_MIN_SEPARATION_SEC,
  formatTimestamp,
  toFiniteNumber,
  normalizeHeatMarkers,
  findMostReplayedPeak,
  collectRawMarkersFromResponse,
  buildHeatmapSvgPath,
  normalizeChapterStarts,
} from "./mostReplayedHeatmap/parser.js";

export {
  SECONDARY_PEAK_THRESHOLD,
  PEAK_MIN_SEPARATION_SEC,
  formatTimestamp,
  normalizeHeatMarkers,
  findMostReplayedPeak,
  buildHeatmapSvgPath,
};

export var HEATMAP_OVERLAY_ID = "axotube-most-replayed-heatmap";
export var HEATMAP_STYLE_ID = "axotube-most-replayed-heatmap-style";
export var CHAPTER_GAPS_OVERLAY_ID = "axotube-chapter-bar-gaps";
export var PREMIUM_JUMP_STYLE_ID = "axotube-hide-premium-jump-ahead";
export var HEATMAP_CACHE_MAX = 30;

var heatCacheOrder = [];
var heatCacheMap = {};
var lastSmartJumpByVideo = {};
var initialized = false;
var unsubResponseHook = null;
var playerUnsubs = [];
var configListener = null;
var refreshTimerCancel = null;
var heatmapOverlayTimers = [];
var lastTimeTickMountCheckAt = 0;

function clearHeatmapOverlayTimers() {
  for (var i = 0; i < heatmapOverlayTimers.length; i++) {
    try {
      if (typeof heatmapOverlayTimers[i] === "function") heatmapOverlayTimers[i]();
    } catch (e) {}
  }
  heatmapOverlayTimers = [];
}

function resetHeatmapRuntimeTimers() {
  clearHeatmapOverlayTimers();
  lastTimeTickMountCheckAt = 0;
}
var inFlightHeatmapFetches = {};
var emptyHeatmapVideos = {};
var emptyHeatmapOrder = [];
var MAX_EMPTY_HEATMAP_CACHE = 100;
var mountedAnchor = null;
var mountedHeatmapEl = null;
var mountedGapsEl = null;
var hasRenderedAnyHeatmap = false;
var gapsMaybeMounted = false;
var anchorObserver = null;
var intentionalClear = false;
var heatmapPosCache = null;
var gapsPosCache = null;
var heatmapHiddenKey = null;
var heatmapHiddenUntil = 0;
var gapsHiddenKey = null;
var gapsHiddenUntil = 0;
var HIDDEN_RETRY_MS = 1500;
var deferredFetchTimer = null;
var deferredFetchVideoId = null;
var resizeListener = null;
var resizeWin = null;

function isElConnected(el, doc) {
  if (!el) return false;
  if (typeof el.isConnected === "boolean") return el.isConnected;
  var d = doc || getDoc();
  if (d && d.body && typeof d.body.contains === "function") {
    try { return !!d.body.contains(el); } catch (e) {}
  }
  return !!el.parentNode;
}

function clearPosCaches() {
  heatmapPosCache = null;
  gapsPosCache = null;
  heatmapHiddenKey = null;
  heatmapHiddenUntil = 0;
  gapsHiddenKey = null;
  gapsHiddenUntil = 0;
}

function clearDeferredHeatmapFetch() {
  if (deferredFetchTimer) {
    try { deferredFetchTimer(); } catch (e) {}
    deferredFetchTimer = null;
  }
  deferredFetchVideoId = null;
}

function clearHiddenMeasureFlags() {
  heatmapHiddenKey = null;
  heatmapHiddenUntil = 0;
  gapsHiddenKey = null;
  gapsHiddenUntil = 0;
}

function posCacheKey() {
  var w = getWin();
  var doc = getDoc();
  var vid = typeof getCurrentVideoId === "function" ? getCurrentVideoId() : "";
  var iw = w && typeof w.innerWidth === "number" ? w.innerWidth : 0;
  var ih = w && typeof w.innerHeight === "number" ? w.innerHeight : 0;
  var shrink = doc && doc.body && doc.body.classList && typeof doc.body.classList.contains === "function" && doc.body.classList.contains("axo-panel-shrink") ? "1" : "0";
  return String(vid || "") + "|" + iw + "x" + ih + "|" + shrink;
}

function isOverlayBlockingMeasure(el) {
  if (typeof hasOpenOverlayInDom !== "function") return false;
  try {
    var d = (el && el.ownerDocument) || getDoc();
    return !!hasOpenOverlayInDom(d, getWin());
  } catch (e) {
    return false;
  }
}

function disconnectAnchorObserver() {
  if (anchorObserver) {
    try {
      anchorObserver();
    } catch (e) {}
    anchorObserver = null;
  }
  mountedAnchor = null;
}

function observeHeatmapAnchor(anchor, doc) {
  if (!anchor) return;
  if (anchorObserver && mountedAnchor === anchor) return;
  disconnectAnchorObserver();
  if (typeof observeDirectChildren !== "function") return;
  mountedAnchor = anchor;
  anchorObserver = observeDirectChildren(anchor, function (mutations) {
    if (intentionalClear || !mountedAnchor || mountedAnchor.isConnected === false) return;
    var hmRemoved = false;
    var gapsRemoved = false;
    for (var i = 0; i < mutations.length; i++) {
      var removed = mutations[i] && mutations[i].removedNodes;
      if (!removed || !removed.length) continue;
      for (var j = 0; j < removed.length; j++) {
        var node = removed[j];
        if (mountedHeatmapEl && node === mountedHeatmapEl) hmRemoved = true;
        if (mountedGapsEl && node === mountedGapsEl) gapsRemoved = true;
      }
    }
    if (hmRemoved && mountedHeatmapEl && !mountedHeatmapEl.parentNode && mountedAnchor.isConnected !== false) {
      try {
        mountedAnchor.appendChild(mountedHeatmapEl);
      } catch (e) {}
    }
    if (gapsRemoved && mountedGapsEl && !mountedGapsEl.parentNode && mountedAnchor.isConnected !== false) {
      try {
        mountedAnchor.appendChild(mountedGapsEl);
      } catch (e) {}
    }
  }, doc);
}

function markEmptyHeatmapVideo(videoId) {
  if (!videoId || emptyHeatmapVideos[videoId]) return;
  emptyHeatmapVideos[videoId] = true;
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

var HEATMAP_BASE_CSS = [
  "ytlr-progress-bar {",
  "  overflow: visible !important;",
  "}",
  "#" + HEATMAP_OVERLAY_ID + " {",
  "  position: absolute;",
  "  pointer-events: none;",
  "  z-index: 1;",
  "  overflow: visible;",
  "}",
  "#" + HEATMAP_OVERLAY_ID + " svg {",
  "  display: block;",
  "  width: 100%;",
  "  height: 100%;",
  "  pointer-events: none;",
  "  overflow: visible;",
  "}",
].join("\n");

function findVisualTrackElement(progressBar) {
  if (!progressBar) return null;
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
      if (tag === "DIV" && child.id !== HEATMAP_OVERLAY_ID && (!child.querySelector || !child.querySelector("span"))) {
        return child;
      }
    }
  }
  return null;
}

export function findHeatmapAnchor(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc || typeof doc.querySelector !== "function") return null;

  // Mount directly on ytlr-progress-bar (which is natively position:relative and
  // overflow:visible) instead of inside div.dySudf.MheVmd (which has overflow:hidden
  // and is constantly mutated by YouTube's Incremental DOM on scrub/focus changes).
  var progressBar = doc.querySelector("ytlr-progress-bar");
  if (progressBar) {
    return progressBar;
  }

  return (
    doc.querySelector("div.dySudf.MheVmd") ||
    doc.querySelector("ytlr-multi-markers-player-bar-renderer") ||
    doc.querySelector(".ytp-progress-bar") ||
    null
  );
}

function getComputedPosition(el, doc) {
  if (!el) return "";
  try {
    var view = doc && doc.defaultView ? doc.defaultView : (typeof window !== "undefined" ? window : null);
    if (view && typeof view.getComputedStyle === "function") {
      var cs = view.getComputedStyle(el);
      if (cs && cs.position) return String(cs.position);
    }
  } catch (e) {}
  return el.style && el.style.position ? String(el.style.position) : "";
}

function syncHeatmapPosition(overlay, anchor) {
  if (!overlay || !anchor || !overlay.style) return;
  var anchorTag = anchor.tagName ? String(anchor.tagName).toUpperCase() : "";
  if (anchorTag === "YTLR-PROGRESS-BAR") {
    var key = posCacheKey();
    var childCount = anchor.children && typeof anchor.children.length === "number" ? anchor.children.length : 0;
    if (
      heatmapPosCache &&
      heatmapPosCache.anchor === anchor &&
      heatmapPosCache.key === key &&
      (heatmapPosCache.height || heatmapPosCache.childCount === childCount)
    ) {
      if (overlay.style.bottom !== heatmapPosCache.bottom) overlay.style.bottom = heatmapPosCache.bottom;
      if (overlay.style.left !== heatmapPosCache.left) overlay.style.left = heatmapPosCache.left;
      if (overlay.style.right !== heatmapPosCache.right) overlay.style.right = heatmapPosCache.right;
      if (heatmapPosCache.height && overlay.style.height !== heatmapPosCache.height) overlay.style.height = heatmapPosCache.height;
      if (overlay.style.marginBottom !== "0px") overlay.style.marginBottom = "0px";
      return;
    }
    if (isOverlayBlockingMeasure(overlay) && overlay.style.bottom && overlay.style.bottom !== "100%") {
      return;
    }
    if (heatmapHiddenKey === key && Date.now() < heatmapHiddenUntil) {
      return;
    }
    var track = findVisualTrackElement(anchor);
    var bottomVal = "29px";
    var leftVal = "0px";
    var rightVal = "0px";
    var heightVal = "";
    var measured = false;
    if (
      track &&
      typeof anchor.getBoundingClientRect === "function" &&
      typeof track.getBoundingClientRect === "function"
    ) {
      try {
        var pbRect = anchor.getBoundingClientRect();
        var trRect = track.getBoundingClientRect();
        if (pbRect && trRect && pbRect.height > 0 && trRect.height > 0 && pbRect.width > 0 && trRect.width > 0) {
          var gapBottom = Math.max(0, Math.round(pbRect.bottom - trRect.top) + 2);
          var leftOff = Math.max(0, Math.round(trRect.left - pbRect.left));
          var rightOff = Math.max(0, Math.round(pbRect.right - trRect.right));
          bottomVal = gapBottom + "px";
          leftVal = leftOff + "px";
          rightVal = rightOff + "px";
          var clearance = 0;
          if (anchor.children && anchor.children.length) {
            for (var ci = 0; ci < anchor.children.length; ci++) {
              var ch = anchor.children[ci];
              if (!ch || ch === overlay || ch === track || typeof ch.getBoundingClientRect !== "function") continue;
              if (ch.id === CHAPTER_GAPS_OVERLAY_ID) continue;
              var isTimeRow =
                (typeof ch.getAttribute === "function" && ch.getAttribute("idomkey") === "time-label") ||
                (typeof ch.querySelector === "function" && !!ch.querySelector("span"));
              if (!isTimeRow) continue;
              var chRect = ch.getBoundingClientRect();
              if (chRect && chRect.height > 0 && chRect.bottom <= trRect.top + 4) {
                var gap = Math.round(trRect.top - chRect.bottom) - 3;
                if (gap > 0 && (clearance === 0 || gap < clearance)) {
                  clearance = gap;
                }
              }
            }
          }
          if (clearance > 0) {
            heightVal = Math.max(12, Math.min(24, clearance)) + "px";
          }
          measured = true;
        } else {
          // Controls are hidden (0x0 rect): throttle re-measurement for 1.5s instead of latching permanently.
          heatmapHiddenKey = key;
          heatmapHiddenUntil = Date.now() + HIDDEN_RETRY_MS;
          return;
        }
      } catch (e) {}
    }
    if (measured) {
      heatmapPosCache = { anchor: anchor, key: key, bottom: bottomVal, left: leftVal, right: rightVal, height: heightVal, childCount: childCount };
    }
    if (overlay.style.bottom !== bottomVal) overlay.style.bottom = bottomVal;
    if (overlay.style.left !== leftVal) overlay.style.left = leftVal;
    if (overlay.style.right !== rightVal) overlay.style.right = rightVal;
    if (heightVal && overlay.style.height !== heightVal) overlay.style.height = heightVal;
    if (overlay.style.marginBottom !== "0px") overlay.style.marginBottom = "0px";
  } else {
    if (overlay.style.bottom !== "100%") overlay.style.bottom = "100%";
    if (overlay.style.left !== "0") overlay.style.left = "0";
    if (overlay.style.right !== "0") overlay.style.right = "0";
    if (overlay.style.marginBottom !== "2px") overlay.style.marginBottom = "2px";
  }
}


function resolveChaptersForVideo(videoId, cachedRecord, opts, winOverride) {
  if (opts && Array.isArray(opts.chapters) && opts.chapters.length >= 2) {
    return opts.chapters;
  }
  if (cachedRecord && Array.isArray(cachedRecord.chapters) && cachedRecord.chapters.length >= 2) {
    return cachedRecord.chapters;
  }
  var win = getWin(winOverride);
  try {
    var watchChunk = win && win.__AXOTUBE_CHUNKS__ && win.__AXOTUBE_CHUNKS__.watch;
    if (watchChunk && typeof watchChunk.getChaptersForVideo === "function") {
      var list = watchChunk.getChaptersForVideo(videoId);
      if (Array.isArray(list) && list.length >= 2) return list;
    }
  } catch (e) {}
  return [];
}

function syncChapterGapsPosition(gapsEl, anchor) {
  if (!gapsEl || !anchor || !gapsEl.style) return;
  var anchorTag = anchor.tagName ? String(anchor.tagName).toUpperCase() : "";
  if (anchorTag === "YTLR-PROGRESS-BAR") {
    var key = posCacheKey();
    if (gapsPosCache && gapsPosCache.anchor === anchor && gapsPosCache.key === key) {
      if (gapsEl.style.bottom !== gapsPosCache.bottom) gapsEl.style.bottom = gapsPosCache.bottom;
      if (gapsEl.style.height !== gapsPosCache.height) gapsEl.style.height = gapsPosCache.height;
      if (gapsEl.style.left !== gapsPosCache.left) gapsEl.style.left = gapsPosCache.left;
      if (gapsEl.style.right !== gapsPosCache.right) gapsEl.style.right = gapsPosCache.right;
      return;
    }
    if (isOverlayBlockingMeasure(gapsEl) && gapsEl.style.bottom) {
      return;
    }
    if (gapsHiddenKey === key && Date.now() < gapsHiddenUntil) {
      return;
    }
    var track = findVisualTrackElement(anchor);
    var bottomVal = "19px";
    var heightVal = "8px";
    var leftVal = "0px";
    var rightVal = "0px";
    var measured = false;
    if (
      track &&
      typeof anchor.getBoundingClientRect === "function" &&
      typeof track.getBoundingClientRect === "function"
    ) {
      try {
        var pbRect = anchor.getBoundingClientRect();
        var trRect = track.getBoundingClientRect();
        if (pbRect && trRect && pbRect.height > 0 && trRect.height > 0 && pbRect.width > 0 && trRect.width > 0) {
          bottomVal = Math.max(0, Math.round(pbRect.bottom - trRect.bottom)) + "px";
          heightVal = Math.max(4, Math.round(trRect.height)) + "px";
          leftVal = Math.max(0, Math.round(trRect.left - pbRect.left)) + "px";
          rightVal = Math.max(0, Math.round(pbRect.right - trRect.right)) + "px";
          measured = true;
        } else {
          gapsHiddenKey = key;
          gapsHiddenUntil = Date.now() + HIDDEN_RETRY_MS;
          return;
        }
      } catch (e) {}
    }
    if (measured) {
      gapsPosCache = { anchor: anchor, key: key, bottom: bottomVal, height: heightVal, left: leftVal, right: rightVal };
    }
    if (gapsEl.style.bottom !== bottomVal) gapsEl.style.bottom = bottomVal;
    if (gapsEl.style.height !== heightVal) gapsEl.style.height = heightVal;
    if (gapsEl.style.left !== leftVal) gapsEl.style.left = leftVal;
    if (gapsEl.style.right !== rightVal) gapsEl.style.right = rightVal;
  } else {
    gapsEl.style.top = "0";
    gapsEl.style.bottom = "0";
    gapsEl.style.left = "0";
    gapsEl.style.right = "0";
  }
}

function renderChapterBarGaps(chapterStarts, duration, anchor, doc) {
  if (!doc || !anchor || typeof doc.createElement !== "function") return;
  var existing = typeof doc.getElementById === "function" ? doc.getElementById(CHAPTER_GAPS_OVERLAY_ID) : null;
  var hasNativeChapters = false;
  if (typeof doc.querySelector === "function") {
    try {
      hasNativeChapters = !!doc.querySelector("ytlr-multi-markers-player-bar-renderer");
    } catch (e) {}
  }
  if (!chapterStarts || chapterStarts.length === 0 || !(duration > 0) || hasNativeChapters) {
    mountedGapsEl = null;
    gapsMaybeMounted = false;
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    return;
  }

  var gapSig = String(Math.round(duration * 10)) + "|" + chapterStarts.join(",");
  if (existing && existing.parentNode !== anchor) {
    if (existing.parentNode) existing.parentNode.removeChild(existing);
    existing = null;
  }
  if (
    existing &&
    existing.parentNode === anchor &&
    typeof existing.getAttribute === "function" &&
    existing.getAttribute("data-axo-cg-sig") === gapSig
  ) {
    mountedGapsEl = existing;
    hasRenderedAnyHeatmap = true;
    gapsMaybeMounted = true;
    observeHeatmapAnchor(anchor, doc);
    syncChapterGapsPosition(existing, anchor);
    return;
  }

  if (!existing) {
    existing = doc.createElement("div");
    existing.id = CHAPTER_GAPS_OVERLAY_ID;
    existing.className = "axotube-chapter-bar-gaps";
    existing.style.position = "absolute";
    existing.style.pointerEvents = "none";
    existing.style.zIndex = "3";
    existing.style.overflow = "hidden";
    anchor.appendChild(existing);
    mountedGapsEl = existing;
    hasRenderedAnyHeatmap = true;
    gapsMaybeMounted = true;
  }
  syncChapterGapsPosition(existing, anchor);
  if (typeof existing.setAttribute === "function") {
    existing.setAttribute("data-axo-cg-sig", gapSig);
  }
  while (existing.firstChild) {
    existing.removeChild(existing.firstChild);
  }

  for (var i = 0; i < chapterStarts.length; i++) {
    var pct = Math.max(0.2, Math.min(99.8, (chapterStarts[i] / duration) * 100));
    var tick = doc.createElement("div");
    tick.className = "axotube-chapter-bar-gap";
    tick.style.position = "absolute";
    tick.style.top = "0";
    tick.style.bottom = "0";
    tick.style.left = pct + "%";
    tick.style.width = "3px";
    tick.style.marginLeft = "-1.5px";
    tick.style.backgroundColor = "rgba(15, 15, 15, 0.92)";
    tick.style.pointerEvents = "none";
    existing.appendChild(tick);
  }
  mountedGapsEl = existing;
  hasRenderedAnyHeatmap = true;
  gapsMaybeMounted = true;
  observeHeatmapAnchor(anchor, doc);
}

export function clearHeatmapOverlay(docOverride) {
  intentionalClear = true;
  disconnectAnchorObserver();
  clearPosCaches();
  var prevHm = mountedHeatmapEl;
  var prevGaps = mountedGapsEl;
  var maybeGaps = gapsMaybeMounted;
  mountedHeatmapEl = null;
  mountedGapsEl = null;
  if (!hasRenderedAnyHeatmap && !prevHm && !prevGaps && !maybeGaps && !docOverride) {
    intentionalClear = false;
    return false;
  }
  hasRenderedAnyHeatmap = false;
  gapsMaybeMounted = false;
  var hmRemoved = false;
  var gapsRemoved = false;
  if (!docOverride) {
    if (prevHm && prevHm.parentNode && typeof prevHm.parentNode.removeChild === "function") {
      prevHm.parentNode.removeChild(prevHm);
      hmRemoved = true;
    }
    if (prevGaps && prevGaps.parentNode && typeof prevGaps.parentNode.removeChild === "function") {
      prevGaps.parentNode.removeChild(prevGaps);
      gapsRemoved = true;
    }
    if (hmRemoved && (!maybeGaps || gapsRemoved)) {
      intentionalClear = false;
      return true;
    }
  }
  var doc = getDoc(docOverride);
  if (!doc || typeof doc.getElementById !== "function") {
    intentionalClear = false;
    return hmRemoved;
  }
  var removed = hmRemoved;
  var existing = doc.getElementById(HEATMAP_OVERLAY_ID);
  if (existing && existing.parentNode && typeof existing.parentNode.removeChild === "function") {
    existing.parentNode.removeChild(existing);
    removed = true;
  }
  var gaps = doc.getElementById(CHAPTER_GAPS_OVERLAY_ID);
  if (gaps && gaps.parentNode && typeof gaps.parentNode.removeChild === "function") {
    gaps.parentNode.removeChild(gaps);
  }
  intentionalClear = false;
  return removed;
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

  try {
    setStyle(HEATMAP_STYLE_ID, HEATMAP_BASE_CSS, doc);
  } catch (e) {}

  var effDur = typeof duration === "number" && isFinite(duration) && duration > 0
    ? duration
    : (markers[markers.length - 1] ? markers[markers.length - 1].endSec : 0);
  var rawChapters = Array.isArray(o.chapters) ? o.chapters : [];
  var chapterStarts = normalizeChapterStarts(rawChapters, effDur);
  var sig =
    String(markers.length) +
    "|" +
    String(Math.round((Number(effDur) || 0) * 100)) +
    "|" +
    (paths.peakPoint ? String(Math.round(paths.peakPoint.timeSec)) : "") +
    "|" +
    chapterStarts.join(",");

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
    mountedHeatmapEl = overlay;
    hasRenderedAnyHeatmap = true;
    observeHeatmapAnchor(anchor, doc);
    syncHeatmapPosition(overlay, anchor);
    renderChapterBarGaps(chapterStarts, effDur, anchor, doc);
    return overlay;
  }

  if (!overlay) {
    overlay = doc.createElement("div");
    overlay.id = HEATMAP_OVERLAY_ID;
    overlay.className = "axotube-heatmap-overlay";
    overlay.style.position = "absolute";
    overlay.style.height = "16px";
    overlay.style.pointerEvents = "none";
    overlay.style.zIndex = "1";
    overlay.style.overflow = "visible";
    var pos = getComputedPosition(anchor, doc);
    if (anchor.style && (!pos || pos === "static")) {
      anchor.style.position = "relative";
    }
    anchor.appendChild(overlay);
    mountedHeatmapEl = overlay;
    hasRenderedAnyHeatmap = true;
  }
  syncHeatmapPosition(overlay, anchor);

  if (typeof overlay.setAttribute === "function") {
    overlay.setAttribute("data-axo-hm-sig", sig);
  }
  if (anchor.style) {
    anchor.style.overflow = "visible";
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

  // YouTube Desktop-style frosty white vertical gradient + crisp chapter-gap mask
  var gradId = "axotube-heatmap-fill-grad";
  var maskId = "axotube-heatmap-chapter-mask";
  var defs = createSvgElement(doc, "defs");
  var grad = createSvgElement(doc, "linearGradient");
  if (typeof grad.setAttribute === "function") {
    grad.setAttribute("id", gradId);
    grad.setAttribute("x1", "0");
    grad.setAttribute("y1", "0");
    grad.setAttribute("x2", "0");
    grad.setAttribute("y2", "1");
  }
  var stopTop = createSvgElement(doc, "stop");
  if (typeof stopTop.setAttribute === "function") {
    stopTop.setAttribute("offset", "0%");
    stopTop.setAttribute("stop-color", "#ffffff");
    stopTop.setAttribute("stop-opacity", "0.62");
  }
  var stopMid = createSvgElement(doc, "stop");
  if (typeof stopMid.setAttribute === "function") {
    stopMid.setAttribute("offset", "55%");
    stopMid.setAttribute("stop-color", "#ffffff");
    stopMid.setAttribute("stop-opacity", "0.22");
  }
  var stopBot = createSvgElement(doc, "stop");
  if (typeof stopBot.setAttribute === "function") {
    stopBot.setAttribute("offset", "100%");
    stopBot.setAttribute("stop-color", "#ffffff");
    stopBot.setAttribute("stop-opacity", "0.02");
  }
  grad.appendChild(stopTop);
  grad.appendChild(stopMid);
  grad.appendChild(stopBot);
  defs.appendChild(grad);

  var hasChapterMask = chapterStarts.length > 0 && effDur > 0;
  if (hasChapterMask) {
    var maskEl = createSvgElement(doc, "mask");
    if (typeof maskEl.setAttribute === "function") {
      maskEl.setAttribute("id", maskId);
    }
    var baseRect = createSvgElement(doc, "rect");
    if (typeof baseRect.setAttribute === "function") {
      baseRect.setAttribute("x", "0");
      baseRect.setAttribute("y", "0");
      baseRect.setAttribute("width", "1000");
      baseRect.setAttribute("height", "32");
      baseRect.setAttribute("fill", "#ffffff");
    }
    maskEl.appendChild(baseRect);
    for (var ci = 0; ci < chapterStarts.length; ci++) {
      var gx = Math.round((chapterStarts[ci] / effDur) * 1000 * 100) / 100;
      var gapRect = createSvgElement(doc, "rect");
      if (typeof gapRect.setAttribute === "function") {
        gapRect.setAttribute("x", String(Math.max(0, gx - 1.3)));
        gapRect.setAttribute("y", "0");
        gapRect.setAttribute("width", "2.6");
        gapRect.setAttribute("height", "32");
        gapRect.setAttribute("fill", "#000000");
      }
      maskEl.appendChild(gapRect);
    }
    defs.appendChild(maskEl);
  }
  svg.appendChild(defs);

  var waveGroup = createSvgElement(doc, "g");
  if (hasChapterMask && typeof waveGroup.setAttribute === "function") {
    waveGroup.setAttribute("mask", "url(#" + maskId + ")");
  }

  var fillEl = createSvgElement(doc, "path");
  if (typeof fillEl.setAttribute === "function") {
    fillEl.setAttribute("d", paths.fillPath);
    fillEl.setAttribute("fill", "url(#" + gradId + ")");
    fillEl.setAttribute("stroke", "none");
  }
  waveGroup.appendChild(fillEl);

  var strokeEl = createSvgElement(doc, "path");
  if (typeof strokeEl.setAttribute === "function") {
    strokeEl.setAttribute("d", paths.strokePath);
    strokeEl.setAttribute("fill", "none");
    strokeEl.setAttribute("stroke", "rgba(255,255,255,0.88)");
    strokeEl.setAttribute("stroke-width", "1.5");
    strokeEl.setAttribute("stroke-linecap", "round");
    strokeEl.setAttribute("stroke-linejoin", "round");
    strokeEl.setAttribute("vector-effect", "non-scaling-stroke");
  }
  waveGroup.appendChild(strokeEl);
  svg.appendChild(waveGroup);

  overlay.appendChild(svg);
  mountedHeatmapEl = overlay;
  observeHeatmapAnchor(anchor, doc);
  renderChapterBarGaps(chapterStarts, effDur, anchor, doc);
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
          chapters: Array.isArray(json.chapters) ? json.chapters : [],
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

function shouldDeferHeatmapFetch() {
  var doc = getDoc();
  if (!doc || typeof doc.querySelector !== "function") return false;
  try {
    var video = doc.querySelector("video");
    if (!video) return true;
    return typeof video.readyState === "number" && video.readyState < 2;
  } catch (e) {
    return false;
  }
}

function scheduleDeferredHeatmapFetch(videoId, doc, win) {
  if (!videoId || emptyHeatmapVideos[videoId] || inFlightHeatmapFetches[videoId]) return;
  if (deferredFetchVideoId === videoId && deferredFetchTimer) return;
  clearDeferredHeatmapFetch();
  deferredFetchVideoId = videoId;
  deferredFetchTimer = scheduleTimeout(function () {
    deferredFetchTimer = null;
    var activeId = typeof getCurrentVideoId === "function" ? getCurrentVideoId() : null;
    if (initialized && activeId === videoId) {
      fetchHeatmapFromService(videoId, { document: doc, window: win });
    }
    deferredFetchVideoId = null;
  }, 1500);
}

export function refreshHeatmapForCurrentVideo(docOverride, winOverride, opts) {
  var doc = getDoc(docOverride);
  var win = getWin(winOverride);
  var o = opts || {};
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
    if (!o.immediate && !docOverride && shouldDeferHeatmapFetch()) {
      scheduleDeferredHeatmapFetch(videoId, doc, win);
    } else {
      clearDeferredHeatmapFetch();
      fetchHeatmapFromService(videoId, { document: doc, window: win });
    }
    return null;
  }
  clearDeferredHeatmapFetch();
  var dur = getDuration() || cached.duration || 0;
  var chapters = resolveChaptersForVideo(videoId, cached, null, win);
  return renderHeatmapOverlay(cached.markers, dur, doc, { window: win, chapters: chapters });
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
    if (typeof win.addEventListener === "function" && !resizeListener) {
      resizeWin = win;
      resizeListener = function () { clearPosCaches(); };
      win.addEventListener("resize", resizeListener);
    }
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
      if (!readBoolConfig("enableMostReplayedHeatmap", true)) return;
      var d = getDoc();
      if (!d || typeof d.getElementById !== "function") return;
      var currentId = typeof getCurrentVideoId === "function" ? getCurrentVideoId() : null;
      if (!currentId || emptyHeatmapVideos[currentId]) return;
      var anchor = findHeatmapAnchor(d);
      if (!anchor) return;
      var existing = d.getElementById(HEATMAP_OVERLAY_ID);
      if (!existing || existing.parentNode !== anchor) {
        refreshHeatmapForCurrentVideo(d);
      } else {
        syncHeatmapPosition(existing, anchor);
        var existingGaps = d.getElementById(CHAPTER_GAPS_OVERLAY_ID);
        if (existingGaps && existingGaps.parentNode === anchor) {
          syncChapterGapsPosition(existingGaps, anchor);
        }
      }
    };
    playerUnsubs.push(
      PlayerController.on("videoChange", function () {
        clearDeferredHeatmapFetch();
        resetHeatmapRuntimeTimers();
        clearPosCaches();
        refreshHeatmapForCurrentVideo();
      })
    );
    playerUnsubs.push(
      PlayerController.on("overlayOpen", function () {
        clearHiddenMeasureFlags();
        clearHeatmapOverlayTimers();
        refreshHeatmapForCurrentVideo(undefined, undefined, { immediate: true });
        heatmapOverlayTimers.push(scheduleTimeout(ensureHeatmapMounted, 150));
        heatmapOverlayTimers.push(scheduleTimeout(ensureHeatmapMounted, 600));
      })
    );
    playerUnsubs.push(
      PlayerController.on("play", function (evt) {
        lastTimeTickMountCheckAt = Date.now();
        if (deferredFetchVideoId) {
          var evVideo = evt && evt.video;
          var ready = evVideo && typeof evVideo.readyState === "number"
            ? evVideo.readyState >= 2
            : !shouldDeferHeatmapFetch();
          if (ready) {
            var playVid = typeof getCurrentVideoId === "function" ? getCurrentVideoId() : null;
            if (playVid && playVid === deferredFetchVideoId) {
              clearDeferredHeatmapFetch();
              fetchHeatmapFromService(playVid, { document: getDoc(), window: getWin() });
            }
          }
        }
        ensureHeatmapMounted();
      })
    );
    playerUnsubs.push(
      PlayerController.on("timeTick", function () {
        var now = Date.now();
        if (lastTimeTickMountCheckAt > 0 && now - lastTimeTickMountCheckAt < 2000) return;
        lastTimeTickMountCheckAt = now;
        if (!readBoolConfig("enableMostReplayedHeatmap", true)) return;
        var key = posCacheKey();
        if (heatmapHiddenKey === key && now < heatmapHiddenUntil) return;
        if (heatmapPosCache && heatmapPosCache.anchor && isElConnected(heatmapPosCache.anchor, getDoc())) {
          if (heatmapPosCache.key === key) return;
        }
        ensureHeatmapMounted();
      })
    );
    playerUnsubs.push(
      PlayerController.on("watchLeave", function () {
        clearDeferredHeatmapFetch();
        resetHeatmapRuntimeTimers();
        clearPosCaches();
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
  clearDeferredHeatmapFetch();
  resetHeatmapRuntimeTimers();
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
  if (resizeListener && resizeWin && typeof resizeWin.removeEventListener === "function") {
    try { resizeWin.removeEventListener("resize", resizeListener); } catch (e) {}
  }
  resizeListener = null;
  resizeWin = null;
  clearPosCaches();
  clearHeatmapOverlay();
  removeStyle(PREMIUM_JUMP_STYLE_ID);
  removeStyle(HEATMAP_STYLE_ID);
  var win = getWin();
  if (win && win.__axotubeJumpAhead) {
    delete win.__axotubeJumpAhead;
  }
}

export var init = initMostReplayedHeatmap;
export var destroy = destroyMostReplayedHeatmap;
