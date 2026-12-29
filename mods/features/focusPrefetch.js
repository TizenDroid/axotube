// D-Pad Focus Prefetch for SponsorBlock & Return YouTube Dislike (RYD).
//
// When D-pad focus rests on a video tile for >= 400ms (and Performance Mode is
// off), extracts the tile's videoId and asynchronously prefetches SponsorBlock
// segments and RYD vote counts into their bounded caches so opening the video
// renders the segment bar and dislike count at 0ms latency.
//
// Fast scrolling cancels the pending dwell timer immediately, firing zero extra
// network requests. Automatically pauses when shouldAllowFocusPrefetch() is false
// (balanced and ultra performance modes).
import { configChangeEmitter } from "../config.js";
import { subscribeDom } from "../shared/domBus.js";
import { isPerformanceMode, shouldAllowFocusPrefetch } from "../shared/performanceMode.js";
import { extractVideoIdFromThumbnailUrl } from "../shared/hqThumbnails.js";
import { isWatchPageActive, hasOpenOverlayInDom } from "../shared/ytSelectors.js";
import { prefetchSponsorBlock, prefetchReturnDislike } from "../chunks/watchLazy.js";

import { scheduleTimeout } from "../shared/scheduler.js";
import { isNavBusy, getNavBusyRemainingMs, registerKeyHandler } from "../shared/keyDispatcher.js";
import { subscribeRoute } from "../shared/eventBus.js";
import { getDeviceBudget } from "../core/deviceBudget.js";
import { isBotCheckCircuitOpen } from "./continuationPrefetch.js";
export var FOCUS_DWELL_MS = 400;
var MAX_RECENT_PREFETCHED_IDS = 32;

var VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

function validVideoId(id) {
  return typeof id === "string" && VIDEO_ID_RE.test(id) ? id : null;
}

export function extractVideoIdFromTile(container) {
  if (!container) return null;

  if (typeof container.getAttribute === "function") {
    var direct =
      container.getAttribute("data-video-id") ||
      container.getAttribute("video-id") ||
      container.getAttribute("content-id");
    var validDirect = validVideoId(direct);
    if (validDirect) return validDirect;
  }

  var root = container.shadowRoot || container;

  // Check <img> thumbnail URLs first.
  var img = root.querySelector ? root.querySelector("img") : null;
  if (img && img.src) {
    var fromImg = extractVideoIdFromThumbnailUrl(img.src);
    if (fromImg) return fromImg;
  }
  if (!img && root !== container && container.querySelector) {
    var lightImg = container.querySelector("img");
    if (lightImg && lightImg.src) {
      var fromLight = extractVideoIdFromThumbnailUrl(lightImg.src);
      if (fromLight) return fromLight;
    }
  }

  // Check background-image styles on container or descendants.
  if (container.style && container.style.backgroundImage) {
    var bgMatch = container.style.backgroundImage.match(/url\(['"]?(.*?)['"]?\)/);
    if (bgMatch && bgMatch[1]) {
      var fromSelfBg = extractVideoIdFromThumbnailUrl(bgMatch[1]);
      if (fromSelfBg) return fromSelfBg;
    }
  }

  var scopeList = root !== container ? [root, container] : [root];
  for (var si = 0; si < scopeList.length; si++) {
    var scope = scopeList[si];
    if (scope.getElementsByTagName) {
      var thumbDetails = null;
      try { thumbDetails = scope.getElementsByTagName("ytlr-thumbnail-details"); } catch (e) {}
      for (var ti = 0; thumbDetails && ti < thumbDetails.length; ti++) {
        var tStyle = thumbDetails[ti] && thumbDetails[ti].style;
        if (!tStyle || !tStyle.backgroundImage) continue;
        var tm = tStyle.backgroundImage.match(/url\(['"]?(.*?)['"]?\)/);
        if (tm && tm[1]) {
          var fromThumbBg = extractVideoIdFromThumbnailUrl(tm[1]);
          if (fromThumbBg) return fromThumbBg;
        }
      }
    }
    var bgNodes = scope.querySelectorAll ? scope.querySelectorAll('[style*="background-image"]') : [];
    for (var i = 0; i < bgNodes.length; i++) {
      var style = bgNodes[i] && bgNodes[i].style;
      if (!style || !style.backgroundImage) continue;
      var m = style.backgroundImage.match(/url\(['"]?(.*?)['"]?\)/);
      if (m && m[1]) {
        var fromBg = extractVideoIdFromThumbnailUrl(m[1]);
        if (fromBg) return fromBg;
      }
    }
  }

  // Fallback: watch link inside the tile.
  var link = root.querySelector ? root.querySelector('a[href*="v="]') : null;
  if (link && link.href) {
    var hrefMatch = /[?&]v=([a-zA-Z0-9_-]{11})/.exec(link.href);
    if (hrefMatch) return hrefMatch[1];
  }

  return null;
}

export function createFocusPrefetcher(deps) {
  var d = deps || {};
  var doc = d.document || (typeof document !== "undefined" ? document : null);
  var isPrefetchBlocked = function () {
    var circuitFn = typeof d.isBotCheckCircuitOpen === "function"
      ? d.isBotCheckCircuitOpen
      : (typeof isBotCheckCircuitOpen === "function" ? isBotCheckCircuitOpen : null);
    try {
      if (circuitFn && circuitFn()) return true;
    } catch (e) {}
    if (typeof d.shouldAllowFocusPrefetch === "function") {
      return !d.shouldAllowFocusPrefetch();
    }
    if (typeof d.isPerformanceMode === "function") {
      return !!d.isPerformanceMode();
    }
    if (typeof shouldAllowFocusPrefetch === "function") {
      return !shouldAllowFocusPrefetch();
    }
    if (typeof isPerformanceMode === "function") {
      return !!isPerformanceMode();
    }
    return false;
  };
  var isNonPrefetchBrowsePage = function (win) {
    if (!win || !win.location || typeof win.location.hash !== "string") return false;
    var hash = win.location.hash;
    // Skip automatic browse-tile prefetch on Channel and History feeds where users scan rapidly.
    return /(?:[?&](?:c|browseId)=(?:UC|FEhistory)|#\/(?:channel|history)|#\/browse\/(?:UC|FEhistory))/i.test(hash);
  };
  var isBlockedPage = function () {
    var win = d.window !== undefined ? d.window : (doc && doc.defaultView ? doc.defaultView : (typeof window !== "undefined" ? window : null));
    if (isNonPrefetchBrowsePage(win)) return true;
    var watchFn = typeof d.isWatchPageActive === "function" ? d.isWatchPageActive : (typeof isWatchPageActive === "function" ? isWatchPageActive : null);
    var overlayFn = typeof d.hasOpenOverlayInDom === "function" ? d.hasOpenOverlayInDom : (typeof hasOpenOverlayInDom === "function" ? hasOpenOverlayInDom : null);
    try { if (watchFn && watchFn(win, doc)) return true; } catch (e) {}
    try { if (overlayFn && overlayFn(doc, win)) return true; } catch (e) {}
    return false;
  };
  var doSponsorBlock =
    typeof d.prefetchSponsorBlock === "function" ? d.prefetchSponsorBlock : prefetchSponsorBlock;
  var doReturnDislike =
    typeof d.prefetchReturnDislike === "function" ? d.prefetchReturnDislike : prefetchReturnDislike;
  var defaultDwellMs = FOCUS_DWELL_MS;
  try {
    var budget = typeof getDeviceBudget === "function" ? getDeviceBudget() : null;
    if (budget && budget.tier === 0) defaultDwellMs = 750;
  } catch (e) {}
  var dwellMs = typeof d.dwellMs === "number" && d.dwellMs >= 0 ? d.dwellMs : defaultDwellMs;

  var dwellTimer = null;
  var pendingTarget = null;
  var lastPrefetchedId = null;
  var recentPrefetchedIds = [];
  var observer = null;
  var unsubRoute = null;
  var unsubKey = null;
  var active = false;

  function wasRecentlyPrefetched(videoId) {
    return videoId === lastPrefetchedId || recentPrefetchedIds.indexOf(videoId) !== -1;
  }

  function rememberPrefetched(videoId) {
    lastPrefetchedId = videoId;
    var idx = recentPrefetchedIds.indexOf(videoId);
    if (idx !== -1) recentPrefetchedIds.splice(idx, 1);
    recentPrefetchedIds.push(videoId);
    while (recentPrefetchedIds.length > MAX_RECENT_PREFETCHED_IDS) {
      recentPrefetchedIds.shift();
    }
  }

  function cancelPending() {
    if (dwellTimer !== null) {
      if (typeof dwellTimer === "function") dwellTimer();
      dwellTimer = null;
    }
    pendingTarget = null;
  }

  function isStillFocused(target) {
    if (!target || target.isConnected === false) return false;
    if (!doc) return true;
    if (
      target.nodeType === 1 &&
      doc.body &&
      typeof doc.body.contains === "function" &&
      !doc.body.contains(target)
    ) {
      return false;
    }
    var zylon = typeof doc.querySelector === "function" ? doc.querySelector(".zylon-focus") : null;
    if (zylon) {
      return zylon === target ||
        (typeof target.contains === "function" && target.contains(zylon)) ||
        (typeof zylon.contains === "function" && zylon.contains(target));
    }
    if (doc.activeElement) {
      return doc.activeElement === target ||
        (typeof target.contains === "function" && target.contains(doc.activeElement));
    }
    return true;
  }

  function scheduleForTarget(target, delayOverride) {
    cancelPending();
    if (!active || isPrefetchBlocked()) return;
    if (!target) return;
    pendingTarget = target;
    var delay = typeof delayOverride === "number" && delayOverride >= 0 ? delayOverride : dwellMs;
    dwellTimer = scheduleTimeout(function () {
      dwellTimer = null;
      var el = pendingTarget;
      pendingTarget = null;
      if (!active || isPrefetchBlocked() || isBlockedPage()) return;
      if (doc && doc.hidden === true) return;
      if (typeof isNavBusy === "function" && isNavBusy()) {
        var rem = typeof getNavBusyRemainingMs === "function" ? getNavBusyRemainingMs() : 250;
        scheduleForTarget(el, Math.max(60, rem + 40));
        return;
      }
      if (!isStillFocused(el)) return;
      var videoId = extractVideoIdFromTile(el);
      if (!videoId || wasRecentlyPrefetched(videoId)) return;
      rememberPrefetched(videoId);
      try {
        doSponsorBlock(videoId);
      } catch (e) {}
      try {
        doReturnDislike(videoId);
      } catch (e) {}
    }, delay);
  }

  function onFocusIn(event) {
    if (!active || isPrefetchBlocked() || isBlockedPage()) {
      cancelPending();
      return;
    }
    var target = event && event.target;
    if (!target) {
      cancelPending();
      return;
    }
    var tile = null;
    if (typeof target.closest === "function") {
      tile = target.closest("ytlr-tile-renderer, yt-lockup-view-model, .zylon-focus");
    } else {
      for (var node = target; node && node !== doc; node = node.parentNode) {
        var tag = node.tagName ? String(node.tagName).toLowerCase() : "";
        if (
          tag === "ytlr-tile-renderer" ||
          tag === "yt-lockup-view-model" ||
          (node.classList && node.classList.contains("zylon-focus"))
        ) {
          tile = node;
          break;
        }
      }
    }
    tile = tile || target;
    scheduleForTarget(tile);
  }

  function processMutations(mutations) {
    if (!active || isPrefetchBlocked()) return;
    var lastFocusedTarget = null;
    for (var i = 0; i < mutations.length; i++) {
      var m = mutations[i];
      if (m && m.type === "attributes" && m.attributeName === "class") {
        var el = m.target;
        if (el && el.classList && el.classList.contains("zylon-focus")) {
          lastFocusedTarget = el;
        }
      }
    }
    if (!lastFocusedTarget) return;
    if (isBlockedPage()) {
      cancelPending();
      return;
    }
    scheduleForTarget(lastFocusedTarget);
  }

  function start() {
    if (active || isPrefetchBlocked() || !doc) return;
    active = true;
    if (typeof doc.addEventListener === "function") {
      doc.addEventListener("focusin", onFocusIn, true);
    }
    if (typeof subscribeRoute === "function") {
      unsubRoute = subscribeRoute(function () {
        cancelPending();
      });
    }
    var keyWin = d.window !== undefined ? d.window : (doc && doc.defaultView ? doc.defaultView : null);
    if (keyWin && typeof registerKeyHandler === "function") {
      unsubKey = registerKeyHandler({
        id: "focusPrefetch:cancel",
        priority: 95,
        passive: true,
        events: ["keydown"],
        window: keyWin,
        document: doc,
        allowUntrusted: true,
        allowInTextInput: true,
        handler: function (ev) {
          var kc = ev ? (ev.keyCode || ev.which || 0) : 0;
          if ((kc >= 37 && kc <= 40) || kc === 13 || kc === 27 || kc === 8 || kc === 461 || kc === 10009) {
            cancelPending();
          }
          return false;
        },
      });
    }
    if (typeof subscribeDom === "function") {
      var container = (doc.getElementById && doc.getElementById("container")) || doc.body;
      if (container) {
        observer = subscribeDom(
          function (mutations) {
            processMutations(mutations || []);
          },
          { doc: doc },
        );
      }
    }
  }

  function stop() {
    active = false;
    cancelPending();
    if (doc && typeof doc.removeEventListener === "function") {
      doc.removeEventListener("focusin", onFocusIn, true);
    }
    if (typeof unsubRoute === "function") {
      try {
        unsubRoute();
      } catch (e) {}
      unsubRoute = null;
    }
    if (typeof unsubKey === "function") {
      try {
        unsubKey();
      } catch (e) {}
      unsubKey = null;
    }
    if (typeof observer === "function") {
      try {
        observer();
      } catch (e) {}
      observer = null;
    }
  }

  function syncWithConfig() {
    if (isPrefetchBlocked()) stop();
    else start();
  }

  return {
    start: start,
    stop: stop,
    syncWithConfig: syncWithConfig,
    scheduleForTarget: scheduleForTarget,
    cancelPending: cancelPending,
    isActive: function () {
      return active;
    },
  };
}

var activePrefetcher = null;
var bootDelayTimer = null;
var domReadyListener = null;
var configChangeListener = null;

export function initFocusPrefetch() {
  if (activePrefetcher) {
    activePrefetcher.syncWithConfig();
    return activePrefetcher;
  }
  activePrefetcher = createFocusPrefetcher();
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configChangeListener = function (event) {
      var key = event && event.detail && event.detail.key;
      if (key === "performanceMode") {
        if (activePrefetcher) activePrefetcher.syncWithConfig();
      }
    };
    configChangeEmitter.addEventListener("configChange", configChangeListener);
  }
  activePrefetcher.syncWithConfig();
  return activePrefetcher;
}

export function destroyFocusPrefetch() {
  if (bootDelayTimer !== null) {
    if (typeof bootDelayTimer === "function") bootDelayTimer();
    bootDelayTimer = null;
  }
  if (domReadyListener && typeof document !== "undefined" && document && typeof document.removeEventListener === "function") {
    document.removeEventListener("DOMContentLoaded", domReadyListener);
    domReadyListener = null;
  }
  if (configChangeListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", configChangeListener);
    configChangeListener = null;
  }
  if (activePrefetcher) {
    activePrefetcher.stop();
    activePrefetcher = null;
  }
}

export var destroy = destroyFocusPrefetch;
