// Exact Upload Date Below Title
// Captures publishDate / uploadDate / dateText from YouTube /player and /next
// responses in a bounded 100-entry LRU cache, formats YYYY-MM-DD in pure ES5
// (e.g., "Mar 14, 2026" without relying on older TV Intl locales), and injects
// it cleanly into the watch metadata bar without duplicating on re-renders.
// ES5 / Chromium 38-47 safe.
import { configRead, configChangeEmitter } from "../config.js";
import { subscribeElement, subscribeDom } from "../shared/domBus.js";
import { createBoundedCache } from "../shared/boundedCache.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import {
  PlayerController,
  getCurrentPlayer,
  getPlayerVideoId,
  onWatchEnter,
  onWatchLeave,
  onVideoChange,
} from "../shared/playerLifecycle.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";

import { subscribeRoute } from "../shared/eventBus.js";
export var MAX_EXACT_UPLOAD_DATE_CACHE = 100;
export var EXACT_DATE_CLASS = "axotube-exact-upload-date";
export var EXACT_DATE_ATTR = "data-axotube-exact-date";

var MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

var METADATA_SUBTITLE_SELECTORS = [
  "ytlr-watch-metadata ytlr-video-metadata-line > div",
  "ytlr-video-title-tray ytlr-video-metadata-line > div",
  "ytlr-watch-metadata ytlr-video-metadata-line",
  "ytlr-video-title-tray ytlr-video-metadata-line",
  "ytlr-watch-metadata yt-core-attributed-string",
  "ytlr-video-title-tray",
  "ytlr-watch-metadata",
  "ytlr-video-metadata-renderer",
];

var uploadDateCache = createBoundedCache(MAX_EXACT_UPLOAD_DATE_CACHE);
var hookRegistered = false;
var initialized = false;
var unsubscribers = [];
var configListener = null;
var hashListener = null;
var hasRenderedExactDate = false;
var metaObserver = null;
var observedContainer = null;
var domWaitUnsub = null;

function extractText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node.simpleText === "string") return node.simpleText;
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

/**
 * Formats an ISO date string like "2026-03-14" or "2026-03-14T10:00:00Z" into
 * "Mar 14, 2026" using pure ES5 logic (no Intl dependency).
 * Also normalizes already-formatted strings like "Published on Mar 14, 2026".
 */
export function formatExactUploadDate(raw) {
  if (typeof raw !== "string") return null;
  var trimmed = raw.trim();
  if (!trimmed) return null;

  var isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/.exec(trimmed);
  if (isoMatch) {
    var year = parseInt(isoMatch[1], 10);
    var month = parseInt(isoMatch[2], 10);
    var day = parseInt(isoMatch[3], 10);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 2005) {
      return MONTHS[month - 1] + " " + day + ", " + year;
    }
    return null;
  }

  var cleaned = trimmed.replace(/^(?:Published on|Premiered|Streamed live on|Uploaded on)\s+/i, "").trim();
  if (/^[A-Za-z]{3,9}\s+\d{1,2},\s+\d{4}$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

function findDateTextInNext(root) {
  if (!root || typeof root !== "object") return null;
  var stack = [root];
  var steps = 0;
  while (stack.length > 0 && steps < 400) {
    steps++;
    var cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;
    if (cur.dateText) {
      var dt = extractText(cur.dateText);
      if (dt && formatExactUploadDate(dt)) return dt;
    }
    if (cur.publishedTimeText) {
      var pt = extractText(cur.publishedTimeText);
      if (pt && formatExactUploadDate(pt)) return pt;
    }
    if (cur.publishDate && typeof cur.publishDate === "string") {
      return cur.publishDate;
    }
    if (cur.uploadDate && typeof cur.uploadDate === "string") {
      return cur.uploadDate;
    }
    if (Array.isArray(cur)) {
      for (var i = 0; i < cur.length; i++) {
        if (cur[i] && typeof cur[i] === "object") stack.push(cur[i]);
      }
    } else {
      var keys = Object.keys(cur);
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k];
        if (
          key === "contents" ||
          key === "singleColumnWatchNextResults" ||
          key === "results" ||
          key === "videoPrimaryInfoRenderer" ||
          key === "videoMetadataRenderer" ||
          key === "tvVideoMetadataRenderer" ||
          key === "metadata" ||
          key === "microformat" ||
          key === "playerMicroformatRenderer" ||
          key === "videoDetails" ||
          key === "itemSectionRenderer" ||
          key === "engagementPanels" ||
          key === "engagementPanelSectionListRenderer" ||
          key === "content" ||
          key === "structuredDescriptionContentRenderer" ||
          key === "items" ||
          key === "header" ||
          key === "videoDescriptionHeaderRenderer" ||
          key === "expandableVideoDescriptionBodyRenderer" ||
          key === "videoDescriptionInfocardsSectionRenderer"
        ) {
          var child = cur[key];
          if (child && typeof child === "object") stack.push(child);
        }
      }
    }
  }
  return null;
}

function extractVideoIdFromResponse(r) {
  if (!r || typeof r !== "object") return null;
  if (r.videoDetails && typeof r.videoDetails.videoId === "string" && r.videoDetails.videoId) {
    return r.videoDetails.videoId;
  }
  if (
    r.currentVideoEndpoint &&
    r.currentVideoEndpoint.watchEndpoint &&
    typeof r.currentVideoEndpoint.watchEndpoint.videoId === "string"
  ) {
    return r.currentVideoEndpoint.watchEndpoint.videoId;
  }
  if (
    r.microformat &&
    r.microformat.playerMicroformatRenderer &&
    typeof r.microformat.playerMicroformatRenderer.externalChannelId === "string" &&
    r.videoDetails &&
    r.videoDetails.videoId
  ) {
    return r.videoDetails.videoId;
  }
  return null;
}

export function captureUploadDateFromResponse(r) {
  if (!r || typeof r !== "object") return null;
  var isPlayer = !!(r.microformat || r.videoDetails || r.streamingData || r.playabilityStatus);
  var isNext = !!(r.contents && r.contents.singleColumnWatchNextResults) || !!r.currentVideoEndpoint;
  if (!isPlayer && !isNext) return null;

  var videoId = extractVideoIdFromResponse(r);
  if (!videoId) return null;

  var mf = r.microformat && r.microformat.playerMicroformatRenderer;
  var rawDate =
    (mf && (mf.publishDate || mf.uploadDate)) ||
    (r.videoDetails && (r.videoDetails.publishDate || r.videoDetails.uploadDate)) ||
    (isNext ? findDateTextInNext(r) : null) ||
    null;

  if (!rawDate) return null;
  var formatted = formatExactUploadDate(rawDate);
  if (!formatted) return null;

  uploadDateCache.set(videoId, {
    raw: rawDate,
    formatted: formatted,
  });
  return formatted;
}

export function getExactUploadDate(videoId) {
  if (!videoId) return null;
  var entry = uploadDateCache.get(videoId);
  return entry ? entry.formatted : null;
}

export function clearExactUploadDateCache() {
  uploadDateCache.clear();
}

function findMetadataTarget(docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.querySelector !== "function") return null;
  for (var i = 0; i < METADATA_SUBTITLE_SELECTORS.length; i++) {
    try {
      var el = doc.querySelector(METADATA_SUBTITLE_SELECTORS[i]);
      if (el) return el;
    } catch (e) {}
  }
  return null;
}

export function removeExactUploadDateFromDom(docOverride) {
  if (!hasRenderedExactDate && !docOverride) return 0;
  hasRenderedExactDate = false;
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.querySelectorAll !== "function") return 0;
  var nodes = doc.querySelectorAll("[" + EXACT_DATE_ATTR + '="1"]');
  var removed = 0;
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (n && n.parentNode && typeof n.parentNode.removeChild === "function") {
      n.parentNode.removeChild(n);
      removed++;
    }
  }
  return removed;
}

export function renderExactUploadDate(videoIdOverride, docOverride, opts) {
  var options = opts || {};
  var readCfg = typeof options.configRead === "function" ? options.configRead : configRead;
  if (!readCfg("enableExactUploadDate")) {
    removeExactUploadDateFromDom(docOverride);
    return false;
  }
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc) return false;

  if (!options.skipWatchCheck) {
    var win = options.window !== undefined ? options.window : typeof window !== "undefined" ? window : null;
    if (typeof isWatchPageActive === "function" && !isWatchPageActive(win, doc)) {
      removeExactUploadDateFromDom(doc);
      return false;
    }
  }

  var player = getCurrentPlayer();
  var videoId = videoIdOverride || getPlayerVideoId(player);
  if (!videoId) return false;

  var formatted = getExactUploadDate(videoId);
  if (!formatted && player && typeof player.getPlayerResponse === "function") {
    try {
      var pr = player.getPlayerResponse();
      if (pr) formatted = captureUploadDateFromResponse(pr);
    } catch (e) {}
  }
  if (!formatted && player && typeof player.getWatchNextResponse === "function") {
    try {
      var wn = player.getWatchNextResponse();
      if (wn) formatted = captureUploadDateFromResponse(wn);
    } catch (e) {}
  }
  if (!formatted) return false;

  var target = findMetadataTarget(doc);
  if (!target) return false;

  // Avoid duplicate appends on re-renders: update existing badge if present.
  var existing =
    typeof target.querySelector === "function"
      ? target.querySelector("[" + EXACT_DATE_ATTR + '="1"]')
      : null;

  var labelText = " \u00b7 " + formatted;
  if (existing) {
    if (existing.textContent !== labelText) {
      existing.textContent = labelText;
    }
    if (typeof existing.setAttribute === "function") {
      existing.setAttribute("data-video-id", videoId);
    }
    return true;
  }

  // Also avoid duplicating if target text already contains the exact formatted date.
  var existingText = String(target.textContent || "");
  if (existingText.indexOf(formatted) !== -1) {
    return true;
  }

  if (typeof doc.createElement !== "function" || typeof target.appendChild !== "function") {
    return false;
  }
  var span = doc.createElement("span");
  span.className = EXACT_DATE_CLASS;
  if (typeof span.setAttribute === "function") {
    span.setAttribute(EXACT_DATE_ATTR, "1");
    span.setAttribute("data-video-id", videoId);
  }
  span.textContent = labelText;
  target.appendChild(span);
  hasRenderedExactDate = true;
  return true;
}

function disconnectObserver() {
  if (typeof domWaitUnsub === "function") {
    try {
      domWaitUnsub();
    } catch (e) {}
    domWaitUnsub = null;
  }
  if (typeof metaObserver === "function") {
    try {
      metaObserver();
    } catch (e) {}
    metaObserver = null;
  }
  observedContainer = null;
}

function ensureMetadataObserver() {
  var target = findMetadataTarget();
  if (!target) {
    if (!domWaitUnsub && typeof subscribeDom === "function") {
      domWaitUnsub = subscribeDom(
        function () {
          if (!initialized || !configRead("enableExactUploadDate")) return;
          var found = findMetadataTarget();
          if (found) {
            if (typeof domWaitUnsub === "function") {
              try { domWaitUnsub(); } catch (e) {}
              domWaitUnsub = null;
            }
            renderExactUploadDate();
            ensureMetadataObserver();
          }
        },
        { debounceMs: 200, ignoreFocusClass: true },
      );
    }
    return;
  }
  if (typeof subscribeElement !== "function") return;
  if (target === observedContainer) return;
  disconnectObserver();
  observedContainer = target;
  try {
    metaObserver = subscribeElement(
      target,
      function () {
        if (initialized && configRead("enableExactUploadDate")) {
          renderExactUploadDate();
        }
      },
      { childList: true, subtree: true },
    );
  } catch (e) {
    disconnectObserver();
  }
}

function syncUploadDate() {
  if (!initialized) return;
  if (!configRead("enableExactUploadDate")) {
    disconnectObserver();
    removeExactUploadDateFromDom();
    return;
  }
  renderExactUploadDate();
  ensureMetadataObserver();
}

function ensureResponseHook() {
  if (hookRegistered) return;
  hookRegistered = true;
  if (typeof registerResponseHook === "function") {
    registerResponseHook(
      function exactUploadDateHook(r) {
        var captured = captureUploadDateFromResponse(r);
        if (captured && initialized && configRead("enableExactUploadDate")) {
          renderExactUploadDate();
        }
      },
      { name: "exactUploadDate", priority: 25 },
    );
  }
}

// Register response hook at module evaluation so initial /player and /next
// responses are captured immediately even before the watch UI mounts.

export function initExactUploadDate() {
  ensureResponseHook();
  if (initialized) return;
  initialized = true;

  if (typeof PlayerController !== "undefined" && PlayerController && typeof PlayerController.on === "function") {
    if (typeof onVideoChange !== "function") {
      unsubscribers.push(PlayerController.on("videoChange", syncUploadDate));
    }
    unsubscribers.push(PlayerController.on("play", syncUploadDate));
    unsubscribers.push(PlayerController.on("overlayOpen", syncUploadDate));
  }

  var onRouteReset = function () {
    disconnectObserver();
    removeExactUploadDateFromDom();
    syncUploadDate();
  };
  if (typeof onWatchEnter === "function" && typeof onWatchLeave === "function") {
    unsubscribers.push(onWatchEnter(onRouteReset));
    unsubscribers.push(onWatchLeave(function () {
      disconnectObserver();
      removeExactUploadDateFromDom();
    }));
    if (typeof onVideoChange === "function") {
      unsubscribers.push(onVideoChange(onRouteReset));
    }
  } else if (typeof subscribeRoute === "function") {
    hashListener = subscribeRoute(onRouteReset);
  }

  if (
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configListener = function (event) {
      if (event && event.detail && event.detail.key === "enableExactUploadDate") {
        syncUploadDate();
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }

  syncUploadDate();
}

export function destroyExactUploadDate() {
  if (!initialized) return;
  initialized = false;
  disconnectObserver();

  for (var i = 0; i < unsubscribers.length; i++) {
    try {
      unsubscribers[i]();
    } catch (e) {}
  }
  unsubscribers = [];

  if (hashListener && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    if (typeof hashListener === "function") hashListener();
    hashListener = null;
  }

  if (
    configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }

  removeExactUploadDateFromDom();
}

export var destroy = destroyExactUploadDate;
