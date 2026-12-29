// Watched videos: 3-way visibility (off / dim / hide), DOM dimming observer,
// and Separate "Watched / Rewatch" Home shelf.
// Registered on the single-pass responsePipeline visitor for tileRenderer and lockupViewModel nodes.
import { configRead, configWrite, configChangeEmitter } from "../config.js";
import { subscribeDom, subscribeBodyClass } from "../shared/domBus.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { registerNodeVisitor, REMOVE_NODE } from "../shared/responsePipeline.js";
import { isUltraPerformance } from "../shared/performanceMode.js";
import { ShelfRenderer } from "../ui/ytUI.js";
import { isAdItem } from "./ads/rules.js";
import { unwrapCard, getLockupVideoId, getLockupWatchedPercent } from "../shared/lockupHelper.js";

import { subscribeRoute } from "../shared/eventBus.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { isNavBusy, getNavBusyRemainingMs } from "../shared/keyDispatcher.js";
import { debugLog } from "../shared/debugLog.js";

var MAX_REWATCH_ITEMS = 20;
var REWATCH_SHELF_TITLE = "Watched / Rewatch";
var REWATCH_TITLE_RE = /^(watched\s*\/\s*rewatch|continue watching|watch again|rewatch)$/i;

var dimmerActive = false;
var hideVisitorRegistered = false;
var dimmerObserver = null;
var dimmerBodyClassUnsub = null;
var dimmerListenersBound = false;
var syncingWatchedConfig = false;
var bodyReadyListener = null;
var bodyRetryTimer = null;
var bodyRetryCount = 0;
var MAX_BODY_RETRIES = 20;
var pendingScanRoots = [];
var deferredScanTimer = null;

function clearDeferredDimScan() {
  if (typeof deferredScanTimer === "function") {
    try { deferredScanTimer(); } catch (e) {}
  }
  deferredScanTimer = null;
  pendingScanRoots.length = 0;
}

var NON_TILE_LEAF_TAGS = {
  SPAN: 1,
  IMG: 1,
  SVG: 1,
  PATH: 1,
  "YT-ICON": 1,
  "YT-FORMATTED-STRING": 1,
  "YT-CORE-ATTRIBUTED-STRING": 1,
  BUTTON: 1,
  A: 1,
  P: 1,
  H1: 1,
  H2: 1,
  H3: 1,
  H4: 1,
  H5: 1,
  H6: 1,
};

function isRelevantWatchedStyleTarget(el) {
  if (!el || el.nodeType !== 1) return false;
  var tag = el.tagName ? String(el.tagName).toUpperCase() : "";
  if (
    tag === "YTLR-THUMBNAIL-OVERLAY-RESUME-PLAYBACK-RENDERER" ||
    tag === "YT-THUMBNAIL-OVERLAY-PROGRESS-BAR-VIEW-MODEL" ||
    el.id === "progress"
  ) {
    return true;
  }
  if (el.style && el.style.width) return true;
  return false;
}

function flushDeferredDimScan() {
  deferredScanTimer = null;
  if (!pendingScanRoots.length) return;
  if (typeof isWatchPageActive === "function" && isWatchPageActive()) {
    pendingScanRoots.length = 0;
    return;
  }
  if (typeof isNavBusy === "function" && isNavBusy()) {
    var rem = typeof getNavBusyRemainingMs === "function" ? getNavBusyRemainingMs() : 250;
    deferredScanTimer = scheduleTimeout(flushDeferredDimScan, Math.max(60, rem + 40));
    return;
  }
  var roots = pendingScanRoots.slice();
  pendingScanRoots.length = 0;
  for (var i = 0; i < roots.length; i++) {
    scanWatchedTiles(roots[i]);
  }
}

function isUltraMode() {
  return typeof isUltraPerformance === "function" ? !!isUltraPerformance() : false;
}

function clearBodyReadyWait() {
  if (bodyReadyListener && typeof document !== "undefined" && typeof document.removeEventListener === "function") {
    document.removeEventListener("DOMContentLoaded", bodyReadyListener);
    bodyReadyListener = null;
  }
  if (typeof bodyRetryTimer === "function") {
    try {
      bodyRetryTimer();
    } catch (e) {}
    bodyRetryTimer = null;
  }
  bodyRetryCount = 0;
}

function parseHashParams(hash) {
  var params = {};
  var q = hash.indexOf("?");
  if (q === -1) return params;
  var query = hash.slice(q + 1).split("&");
  for (var i = 0; i < query.length; i++) {
    if (!query[i]) continue;
    var eq = query[i].indexOf("=");
    var rawKey = eq === -1 ? query[i] : query[i].slice(0, eq);
    var rawValue = eq === -1 ? "" : query[i].slice(eq + 1);
    try {
      params[decodeURIComponent(rawKey)] = decodeURIComponent(rawValue);
    } catch (e) {
      params[rawKey] = rawValue;
    }
  }
  return params;
}

export function getEffectiveWatchedMode() {
  var mode = configRead("watchedVideosMode");
  if (mode === "dim" || mode === "hide") return mode;
  return "off";
}

function getCurrentPageName() {
  var rawHash = typeof location !== "undefined" && location && location.hash ? location.hash : "";
  var hash = rawHash.substring(1);
  if (!hash || hash === "/") return "home";
  if (hash.indexOf("/search") === 0) return "search";
  var params = parseHashParams(hash);
  var browseId = params.c || params.browseId || params.browse_id || "";
  if (browseId === "FEwhat_to_watch" || browseId === "FEtopics") return "home";
  if (browseId.indexOf("UC") === 0) return "channels";
  return browseId.replace("FE", "").replace("topics_", "");
}

function pageMatchesScope(pages, pageName) {
  // Empty scope applies to all pages; non-empty scope restricts to listed pages.
  if (!Array.isArray(pages) || pages.length === 0) return true;
  return pages.indexOf(pageName) !== -1;
}

function getHideContext() {
  var mode = getEffectiveWatchedMode();
  if (mode === "off") return null;
  var pages = configRead("hideWatchedVideosPages");
  var pageName = getCurrentPageName();
  if (!pageMatchesScope(pages, pageName)) return null;
  var rawThreshold = configRead("hideWatchedVideosThreshold");
  var threshold = typeof rawThreshold === "number" && isFinite(rawThreshold) ? rawThreshold : 80;
  return { mode: mode, threshold: threshold, pageName: pageName };
}

export function getTileWatchedPercent(tileRenderer) {
  if (!tileRenderer || typeof tileRenderer !== "object") return 0;
  var header = tileRenderer.header && tileRenderer.header.tileHeaderRenderer;
  var overlays = header && header.thumbnailOverlays;
  if (Array.isArray(overlays)) {
    for (var i = 0; i < overlays.length; i++) {
      if (overlays[i] && overlays[i].thumbnailOverlayResumePlaybackRenderer) {
        var pb = overlays[i].thumbnailOverlayResumePlaybackRenderer;
        return typeof pb.percentDurationWatched === "number" ? pb.percentDurationWatched : 0;
      }
    }
  }
  return getLockupWatchedPercent(tileRenderer);
}

export function shouldHideTileRenderer(tileRenderer, threshold) {
  if (!tileRenderer || typeof tileRenderer !== "object") return false;
  if (tileRenderer.__axoRewatchTile) return false;
  var percentWatched = getTileWatchedPercent(tileRenderer);
  if (percentWatched <= 0) return false;
  var limit = typeof threshold === "number" && isFinite(threshold) ? threshold : 80;
  return limit === 0 ? percentWatched > 0 : percentWatched >= limit;
}

export function extractTileVideoId(tileRenderer) {
  if (!tileRenderer || typeof tileRenderer !== "object") return "";
  if (typeof tileRenderer.contentId === "string" && tileRenderer.contentId) {
    return tileRenderer.contentId;
  }
  var cmd = tileRenderer.onSelectCommand;
  if (cmd && cmd.watchEndpoint && typeof cmd.watchEndpoint.videoId === "string") {
    return cmd.watchEndpoint.videoId;
  }
  return getLockupVideoId(tileRenderer);
}

function unwrapShelf(shelf) {
  if (!shelf || typeof shelf !== "object") return null;
  return (
    shelf.shelfRenderer ||
    shelf.clusterShelfRenderer ||
    shelf.clusterShelfViewModel ||
    null
  );
}

function resolveShelfItemsContainer(sr) {
  if (!sr || typeof sr !== "object") return null;
  var list =
    sr.content &&
    (sr.content.horizontalListRenderer ||
      sr.content.gridRenderer ||
      sr.content.shelfListViewModel);
  if (list && Array.isArray(list.items)) {
    return { container: list, prop: "items" };
  }
  if (Array.isArray(sr.items)) {
    return { container: sr, prop: "items" };
  }
  if (Array.isArray(sr.contents)) {
    return { container: sr, prop: "contents" };
  }
  return null;
}

function extractShelfTitleText(shelfRenderer) {
  if (!shelfRenderer || typeof shelfRenderer !== "object") return "";
  var title =
    (shelfRenderer.headerRenderer &&
      shelfRenderer.headerRenderer.shelfHeaderRenderer &&
      shelfRenderer.headerRenderer.shelfHeaderRenderer.title) ||
    (shelfRenderer.headerRenderer &&
      shelfRenderer.headerRenderer.tvHeaderRenderer &&
      shelfRenderer.headerRenderer.tvHeaderRenderer.title) ||
    (shelfRenderer.shelfHeaderRenderer && shelfRenderer.shelfHeaderRenderer.title) ||
    (shelfRenderer.header &&
      shelfRenderer.header.shelfHeaderViewModel &&
      shelfRenderer.header.shelfHeaderViewModel.title) ||
    (shelfRenderer.header && shelfRenderer.header.title) ||
    shelfRenderer.title;
  if (!title) return "";
  if (typeof title === "string") return title;
  if (typeof title.simpleText === "string") return title.simpleText;
  if (typeof title.content === "string") return title.content;
  if (Array.isArray(title.runs)) {
    var out = "";
    for (var i = 0; i < title.runs.length; i++) {
      if (title.runs[i] && typeof title.runs[i].text === "string") out += title.runs[i].text;
    }
    return out;
  }
  return "";
}

function markRewatchTile(tileRenderer) {
  if (!tileRenderer || typeof tileRenderer !== "object") return;
  try {
    Object.defineProperty(tileRenderer, "__axoRewatchTile", {
      value: true,
      configurable: true,
      enumerable: false,
    });
  } catch (e) {
    tileRenderer.__axoRewatchTile = true;
  }
}

function isHomeBrowseFeed(response, opts) {
  if (opts && typeof opts.isHome === "boolean") return opts.isHome;
  var pageName = getCurrentPageName();
  if (pageName === "home") return true;
  if (response && response.contents && response.contents.tvBrowseRenderer) {
    var params = response.responseContext && response.responseContext.serviceTrackingParams;
    if (Array.isArray(params)) {
      for (var i = 0; i < params.length; i++) {
        var list = params[i] && params[i].params;
        if (!Array.isArray(list)) continue;
        for (var j = 0; j < list.length; j++) {
          var val = list[j] && list[j].value;
          if (val === "FEwhat_to_watch" || val === "FEtopics") return true;
        }
      }
    }
  }
  return false;
}

export function applySeparateWatchedShelf(shelves, response, opts) {
  if (!Array.isArray(shelves) || shelves.length === 0) return false;
  if (!configRead("separateWatchedShelf")) return false;
  var mode = getEffectiveWatchedMode();
  if (mode !== "hide" && mode !== "dim") return false;
  if (!isHomeBrowseFeed(response, opts)) return false;

  var pages = configRead("hideWatchedVideosPages");
  if (!pageMatchesScope(pages, "home")) return false;

  var rawThreshold = configRead("hideWatchedVideosThreshold");
  var threshold = typeof rawThreshold === "number" && isFinite(rawThreshold) ? rawThreshold : 80;

  var existingRewatchShelf = null;
  var existingRewatchRef = null;
  var seenIds = {};
  var collected = [];

  // First check if a Watched / Rewatch / Continue Watching shelf already exists.
  for (var s = 0; s < shelves.length; s++) {
    var sr = unwrapShelf(shelves[s]);
    if (!sr) continue;
    var titleText = extractShelfTitleText(sr).trim();
    if (REWATCH_TITLE_RE.test(titleText)) {
      var rewatchRef = resolveShelfItemsContainer(sr);
      if (rewatchRef) {
        var rewatchItems = rewatchRef.container[rewatchRef.prop];
        existingRewatchShelf = sr;
        existingRewatchRef = rewatchRef;
        for (var e = 0; e < rewatchItems.length; e++) {
          var existingCard = unwrapCard(rewatchItems[e]);
          if (existingCard) {
            markRewatchTile(existingCard.node);
            var existingId = extractTileVideoId(existingCard.node);
            if (existingId) seenIds[existingId] = true;
          }
        }
        break;
      }
    }
  }

  // Scan all other Home shelves for watched tiles.
  for (var i = shelves.length - 1; i >= 0; i--) {
    var sr2 = unwrapShelf(shelves[i]);
    if (!sr2 || sr2 === existingRewatchShelf) continue;
    var shelfRef = resolveShelfItemsContainer(sr2);
    if (!shelfRef) continue;
    var shelfItems = shelfRef.container[shelfRef.prop];
    if (shelfItems.length === 0) continue;

    var kept = [];
    var removedFromShelf = 0;
    for (var j = 0; j < shelfItems.length; j++) {
      var item = shelfItems[j];
      var card = unwrapCard(item);
      if (card && !isAdItem(item) && shouldHideTileRenderer(card.node, threshold)) {
        var vid = extractTileVideoId(card.node);
        var alreadySeen = vid ? !!seenIds[vid] : false;
        if (!alreadySeen && collected.length < MAX_REWATCH_ITEMS) {
          if (vid) seenIds[vid] = true;
          var copiedNode = Object.assign({}, card.node);
          markRewatchTile(copiedNode);
          var copy = Object.assign({}, item);
          copy[card.type] = copiedNode;
          collected.push(copy);
        }
        if (mode === "hide") {
          removedFromShelf++;
          continue;
        }
      }
      kept.push(item);
    }

    if (mode === "hide" && removedFromShelf > 0) {
      shelfRef.container[shelfRef.prop] = kept;
      if (kept.length === 0) {
        shelves.splice(i, 1);
      }
    }
  }

  if (collected.length === 0) return false;

  if (existingRewatchRef) {
    var existingItems = existingRewatchRef.container[existingRewatchRef.prop];
    var available = MAX_REWATCH_ITEMS - existingItems.length;
    if (available > 0) {
      for (var c = 0; c < collected.length && c < available; c++) {
        existingItems.push(collected[c]);
      }
    }
    return true;
  }

  var rewatchShelf = ShelfRenderer(REWATCH_SHELF_TITLE, collected, 0);
  var insertAt = shelves.length > 0 ? 1 : 0;
  shelves.splice(insertAt, 0, rewatchShelf);
  return true;
}

export function hideVideo(items) {
  var ctx = getHideContext();
  if (!ctx || ctx.mode !== "hide") return items;

  return items.filter(function (item) {
    var card = unwrapCard(item);
    if (!card) return true;
    return !shouldHideTileRenderer(card.node, ctx.threshold);
  });
}

// -- DOM Dim & Grayscale mode --

function parsePercentFromElement(el) {
  if (!el) return 0;
  var attr = el.getAttribute && el.getAttribute("data-percent-watched");
  if (attr) {
    var parsedAttr = parseFloat(attr);
    if (isFinite(parsedAttr)) return parsedAttr;
  }
  var styleWidth = el.style && el.style.width ? String(el.style.width) : "";
  if (styleWidth && styleWidth.indexOf("%") !== -1) {
    var parsedWidth = parseFloat(styleWidth);
    if (isFinite(parsedWidth)) return parsedWidth;
  }
  var styleAttr = el.getAttribute && el.getAttribute("style");
  if (styleAttr) {
    var match = /width\s*:\s*([0-9]+(?:\.[0-9]+)?)%/i.exec(styleAttr);
    if (match) {
      var parsedStyle = parseFloat(match[1]);
      if (isFinite(parsedStyle)) return parsedStyle;
    }
  }
  return 0;
}

function getDomTileWatchedPercent(tileEl) {
  if (!tileEl || typeof tileEl.querySelector !== "function") return 0;
  var overlay = tileEl.querySelector(
    "ytlr-thumbnail-overlay-resume-playback-renderer, yt-thumbnail-overlay-progress-bar-view-model",
  );
  if (!overlay) return 0;

  var direct = parsePercentFromElement(overlay);
  if (direct > 0) return direct;

  var bar = overlay.querySelector('[style*="width"]') || overlay.querySelector("#progress");
  if (bar) {
    var pct = parsePercentFromElement(bar);
    if (pct > 0) return pct;
  }
  return 0;
}

function isInsideRewatchShelf(tile, shelfCache) {
  var cur = tile ? tile.parentNode : null;
  var depth = 0;
  while (cur && depth < 12) {
    var tag = cur.tagName ? String(cur.tagName).toUpperCase() : "";
    if (tag === "YTLR-SHELF-RENDERER") {
      if (shelfCache && shelfCache.has(cur)) return shelfCache.get(cur);
      var isRewatch = false;
      if (typeof cur.querySelector === "function") {
        var header = cur.querySelector("ytlr-shelf-header-renderer, yt-formatted-string, yt-core-attributed-string");
        var txt = header && header.textContent ? String(header.textContent).trim() : "";
        if (txt && REWATCH_TITLE_RE.test(txt)) isRewatch = true;
      }
      if (shelfCache) shelfCache.set(cur, isRewatch);
      return isRewatch;
    }
    cur = cur.parentNode;
    depth++;
  }
  return false;
}

export function scanWatchedTiles(rootEl) {
  var ctx = getHideContext();
  var isDim = !!(ctx && ctx.mode === "dim");
  var ultra = isUltraMode();
  var root = rootEl || (typeof document !== "undefined" ? document : null);
  if (!root || typeof root.querySelectorAll !== "function") return 0;

  var tiles = root.querySelectorAll("ytlr-tile-renderer, yt-lockup-view-model");
  var shelfCache = isDim && typeof WeakMap === "function" ? new WeakMap() : null;
  var marked = 0;
  for (var i = 0; i < tiles.length; i++) {
    var tile = tiles[i];
    if (!tile || !tile.classList) continue;
    var canCheck = typeof tile.classList.contains === "function";
    var hasClass = canCheck ? tile.classList.contains("axo-watched-tile") : false;
    if (!isDim) {
      if (!canCheck || hasClass) tile.classList.remove("axo-watched-tile");
      if (tile.style) {
        if (tile.style.filter) tile.style.filter = "";
        if (tile.style.webkitFilter) tile.style.webkitFilter = "";
      }
      continue;
    }
    if (isInsideRewatchShelf(tile, shelfCache)) {
      if (!canCheck || hasClass) tile.classList.remove("axo-watched-tile");
      continue;
    }
    var pct = getDomTileWatchedPercent(tile);
    var meetsThreshold = pct > 0 && (ctx.threshold === 0 ? pct > 0 : pct >= ctx.threshold);
    if (meetsThreshold) {
      if (!canCheck || !hasClass) tile.classList.add("axo-watched-tile");
      // In ultra mode, avoid expensive CSS filter: grayscale(...) on tiles.
      if (ultra && tile.style) {
        if (tile.style.filter) tile.style.filter = "";
        if (tile.style.webkitFilter) tile.style.webkitFilter = "";
      }
      marked++;
    } else {
      if (!canCheck || hasClass) tile.classList.remove("axo-watched-tile");
    }
  }
  return marked;
}

function scheduleBodyReadySync() {
  if (typeof document === "undefined") return;
  if (document.body) {
    clearBodyReadyWait();
    syncWatchedDimMode();
    return;
  }
  if (!bodyReadyListener && typeof document.addEventListener === "function") {
    bodyReadyListener = function () {
      clearBodyReadyWait();
      syncWatchedDimMode();
    };
    document.addEventListener("DOMContentLoaded", bodyReadyListener);
  }
  if (!bodyRetryTimer && bodyRetryCount < MAX_BODY_RETRIES && typeof scheduleTimeout === "function") {
    bodyRetryCount += 1;
    bodyRetryTimer = scheduleTimeout(function () {
      bodyRetryTimer = null;
      if (typeof document !== "undefined" && document.body) {
        clearBodyReadyWait();
        syncWatchedDimMode();
      } else if (dimmerListenersBound && bodyRetryCount < MAX_BODY_RETRIES) {
        scheduleBodyReadySync();
      }
    }, 250);
  }
}

export function syncWatchedDimMode() {
  if (typeof document === "undefined" || !document.body) {
    if (dimmerListenersBound) scheduleBodyReadySync();
    return;
  }
  clearBodyReadyWait();
  var ctx = getHideContext();
  var shouldDim = !!(ctx && ctx.mode === "dim");

  if (shouldDim) {
    document.body.classList.add("axo-dim-watched");
    if (isUltraMode()) {
      document.body.classList.add("axo-dim-watched-ultra");
    } else {
      document.body.classList.remove("axo-dim-watched-ultra");
    }
    scanWatchedTiles(document);
    if (!dimmerObserver && typeof subscribeDom === "function") {
      dimmerObserver = subscribeDom(
        function (mutations) {
          if (typeof isWatchPageActive === "function" && isWatchPageActive()) return;
          var dimCtx = getHideContext();
          if (!dimCtx || dimCtx.mode !== "dim") return;
          if (!mutations || !mutations.length) {
            if (typeof isNavBusy === "function" && isNavBusy() && typeof scheduleTimeout === "function") {
              if (pendingScanRoots.indexOf(null) === -1) pendingScanRoots.push(null);
              if (!deferredScanTimer) {
                var remEmpty = typeof getNavBusyRemainingMs === "function" ? getNavBusyRemainingMs() : 250;
                deferredScanTimer = scheduleTimeout(flushDeferredDimScan, Math.max(60, remEmpty + 40));
              }
              return;
            }
            scanWatchedTiles();
            return;
          }
          var seenSet = typeof Set === "function" ? new Set() : null;
          var scanned = [];
          for (var mi = 0; mi < mutations.length; mi++) {
            var mut = mutations[mi];
            if (!mut) continue;
            if (mut.type === "childList") {
              if (!mut.addedNodes || !mut.addedNodes.length) continue;
              for (var ni = 0; ni < mut.addedNodes.length; ni++) {
                var added = mut.addedNodes[ni];
                if (!added || added.nodeType !== 1) continue;
                var addedTag = added.tagName ? String(added.tagName).toUpperCase() : "";
                if (NON_TILE_LEAF_TAGS[addedTag]) continue;
                if (seenSet) {
                  if (seenSet.has(added)) continue;
                  seenSet.add(added);
                } else {
                  if (scanned.indexOf(added) !== -1) continue;
                }
                scanned.push(added);
              }
            } else if (mut.type === "attributes" && mut.target && mut.target.nodeType === 1) {
              // Ignore container transform/visibility style churn during scrolling.
              if (mut.attributeName === "style" && !isRelevantWatchedStyleTarget(mut.target)) continue;
              if (mut.attributeName === "class" || mut.attributeName === "aria-hidden" || mut.attributeName === "src" || mut.attributeName === "srcset") continue;
              if (seenSet) {
                if (seenSet.has(mut.target)) continue;
                seenSet.add(mut.target);
              } else {
                if (scanned.indexOf(mut.target) !== -1) continue;
              }
              scanned.push(mut.target);
            }
          }
          if (!scanned.length) return;
          if (typeof isNavBusy === "function" && isNavBusy() && typeof scheduleTimeout === "function") {
            for (var pi = 0; pi < scanned.length; pi++) {
              if (pendingScanRoots.indexOf(scanned[pi]) === -1) pendingScanRoots.push(scanned[pi]);
            }
            if (!deferredScanTimer) {
              var rem = typeof getNavBusyRemainingMs === "function" ? getNavBusyRemainingMs() : 250;
              deferredScanTimer = scheduleTimeout(flushDeferredDimScan, Math.max(60, rem + 40));
            }
            return;
          }
          for (var si = 0; si < scanned.length; si++) {
            scanWatchedTiles(scanned[si]);
          }
        },
        { debounceMs: 150, ignoreFocusClass: true },
      );
    }
    if (!dimmerBodyClassUnsub && typeof subscribeBodyClass === "function") {
      dimmerBodyClassUnsub = subscribeBodyClass(function (nextClassName) {
        var c = getHideContext();
        if (!c || c.mode !== "dim") return;
        var clsStr = " " + String(nextClassName || "").replace(/\s+/g, " ") + " ";
        if (typeof document !== "undefined" && document.body && document.body.classList) {
          if (clsStr.indexOf(" axo-dim-watched ") === -1) {
            document.body.classList.add("axo-dim-watched");
          }
          var wantUltra = isUltraMode();
          var hasUltra = clsStr.indexOf(" axo-dim-watched-ultra ") !== -1;
          if (wantUltra && !hasUltra) {
            document.body.classList.add("axo-dim-watched-ultra");
          } else if (!wantUltra && hasUltra) {
            document.body.classList.remove("axo-dim-watched-ultra");
          }
        }
      });
    }
    dimmerActive = true;
  } else {
    clearDeferredDimScan();
    document.body.classList.remove("axo-dim-watched");
    document.body.classList.remove("axo-dim-watched-ultra");
    if (typeof dimmerBodyClassUnsub === "function") {
      try {
        dimmerBodyClassUnsub();
      } catch (e) {}
      dimmerBodyClassUnsub = null;
    }
    if (typeof dimmerObserver === "function") {
      try {
        dimmerObserver();
      } catch (e) {}
      dimmerObserver = null;
    }

    if (dimmerActive) {
      scanWatchedTiles(document);
      dimmerActive = false;
    }
  }
}

function onWatchedConfigChange(ev) {
  var key = ev && ev.detail && ev.detail.key;
  if (
    key !== "watchedVideosMode" &&
    key !== "hideWatchedVideosThreshold" &&
    key !== "hideWatchedVideosPages" &&
    key !== "performanceMode"
  ) {
    return;
  }

  syncWatchedDimMode();
}

function onHashChange() {
  syncWatchedDimMode();
}

export function initWatchedVideosDimmer() {
  initHideWatchedVideosVisitor();
  if (!dimmerListenersBound) {
    dimmerListenersBound = true;
    if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
      configChangeEmitter.addEventListener("configChange", onWatchedConfigChange);
    }
    if (typeof subscribeRoute === "function") {
      unsubWatchedHash = subscribeRoute(onHashChange);
    }
  }
  syncWatchedDimMode();
}

export function destroyWatchedVideosDimmer() {
  clearBodyReadyWait();
  clearDeferredDimScan();
  if (dimmerListenersBound) {
    dimmerListenersBound = false;
    if (configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
      configChangeEmitter.removeEventListener("configChange", onWatchedConfigChange);
    }
    if (typeof unsubWatchedHash === "function") {
      unsubWatchedHash();
      unsubWatchedHash = null;
    }
  }
  if (typeof dimmerBodyClassUnsub === "function") {
    try { dimmerBodyClassUnsub(); } catch (e) {}
    dimmerBodyClassUnsub = null;
  }
  if (typeof dimmerObserver === "function") {
    try { dimmerObserver(); } catch (e) {}
    dimmerObserver = null;
  }
  if (typeof document !== "undefined" && document.body) {
    document.body.classList.remove("axo-dim-watched");
    document.body.classList.remove("axo-dim-watched-ultra");
  }
  dimmerActive = false;
}

var unsubWatchedHash = null;

export function initHideWatchedVideosVisitor() {
  if (hideVisitorRegistered || typeof registerNodeVisitor !== "function") return;
  hideVisitorRegistered = true;
  registerNodeVisitor(
    ["tileRenderer", "lockupViewModel"],
    function hideWatchedVideosVisitor(tileRenderer) {
      var ctx = getHideContext();
      if (!ctx || ctx.mode !== "hide") return;
      if (shouldHideTileRenderer(tileRenderer, ctx.threshold)) {
        debugLog("watched", "hid", extractTileVideoId(tileRenderer));
        return REMOVE_NODE;
      }
    },
    { name: "hideWatchedVideos", priority: 15 },
  );
}
