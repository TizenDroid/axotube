// 3.4 Memory Leak & Long-Session Stability Overhaul.
// Keeps 6+ hour sessions on 512MB-1GB TVs responsive by:
//   1. Idle & route-change DOM trimming of far-away Home/Browse shelves and stale overlays
//      (never touching the focused shelf or active watch player).
//   2. Central managed-cache & cleanup-hook registry that flushes expired/pressure caches
//      on video transitions, visibilitychange, and memory pressure.
//   3. Zero-GC hot-path helpers (throttle, debounce, rAF coalescer) without per-call array allocations.
// Strictly ES5 / Chromium 38-47 safe.

import { configRead, configChangeEmitter } from "../config.js";
import { scheduleInterval } from "../shared/scheduler.js";
import { subscribeRoute, subscribeVisibility } from "../shared/eventBus.js";
import { onVideoChange, onWatchLeave } from "../shared/playerLifecycle.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";

export var DEFAULT_MAX_RETAINED_SHELVES = 12;
export var DEFAULT_IDLE_TRIM_INTERVAL_MS = 60000;
export var DEFAULT_MEMORY_PRESSURE_RATIO = 0.8;

var SHELF_SELECTORS = [
  "ytlr-browse-renderer ytlr-shelf-renderer",
  "ytlr-tv-surface-content-renderer ytlr-shelf-renderer",
  "ytlr-shelf-renderer",
  "[data-axo-shelf]",
];

var STALE_OVERLAY_SELECTORS = [
  "[data-axo-stale='1']",
  "[data-axo-overlay-stale='1']",
  ".axo-stale-overlay",
];

var managedCaches = Object.create ? Object.create(null) : {};
var cleanupHooks = Object.create ? Object.create(null) : {};

var initialized = false;
var unsubscribers = [];
var stopIdleInterval = null;
var configListener = null;

var totalShelvesTrimmed = 0;
var totalOverlaysPruned = 0;
var totalCacheFlushes = 0;
var totalPressureEvents = 0;

function isMemoryGuardEnabled(readCfg) {
  var reader = typeof readCfg === "function" ? readCfg : configRead;
  try {
    var val = reader("enableSessionMemoryGuard");
    return val === undefined ? true : !!val;
  } catch (e) {
    return true;
  }
}

function defaultNow() {
  return Date.now ? Date.now() : new Date().getTime();
}

// ---------------------------------------------------------------------------
// Zero-GC Hot Path Helpers
// ---------------------------------------------------------------------------

export function createZeroGcThrottle(fn, waitMs, nowFn) {
  var wait = typeof waitMs === "number" && isFinite(waitMs) && waitMs > 0 ? waitMs : 16;
  var clock = typeof nowFn === "function" ? nowFn : defaultNow;
  var lastRun = 0;
  var hasRun = false;

  function throttled(a0, a1, a2, a3) {
    var now = clock();
    if (!hasRun || now - lastRun >= wait) {
      hasRun = true;
      lastRun = now;
      return fn(a0, a1, a2, a3);
    }
    return undefined;
  }

  throttled.cancel = function () {
    hasRun = false;
    lastRun = 0;
  };

  return throttled;
}

export function createZeroGcDebounce(fn, waitMs, opts) {
  var wait = typeof waitMs === "number" && isFinite(waitMs) && waitMs >= 0 ? waitMs : 100;
  var o = opts || {};
  var setFn = typeof o.setTimeout === "function" ? o.setTimeout : typeof setTimeout === "function" ? setTimeout : null;
  var clearFn = typeof o.clearTimeout === "function" ? o.clearTimeout : typeof clearTimeout === "function" ? clearTimeout : null;

  var timerId = null;
  var pending = false;
  var lastA0;
  var lastA1;
  var lastA2;
  var lastA3;

  function invoke() {
    timerId = null;
    if (!pending) return;
    pending = false;
    var a0 = lastA0;
    var a1 = lastA1;
    var a2 = lastA2;
    var a3 = lastA3;
    lastA0 = undefined;
    lastA1 = undefined;
    lastA2 = undefined;
    lastA3 = undefined;
    fn(a0, a1, a2, a3);
  }

  function debounced(a0, a1, a2, a3) {
    lastA0 = a0;
    lastA1 = a1;
    lastA2 = a2;
    lastA3 = a3;
    pending = true;
    if (timerId !== null && clearFn) {
      try { clearFn(timerId); } catch (e) {}
      timerId = null;
    }
    if (setFn) {
      timerId = setFn(invoke, wait);
    } else {
      invoke();
    }
  }

  debounced.cancel = function () {
    pending = false;
    lastA0 = undefined;
    lastA1 = undefined;
    lastA2 = undefined;
    lastA3 = undefined;
    if (timerId !== null && clearFn) {
      try { clearFn(timerId); } catch (e) {}
    }
    timerId = null;
  };

  debounced.flush = function () {
    if (timerId !== null && clearFn) {
      try { clearFn(timerId); } catch (e) {}
      timerId = null;
    }
    if (pending) invoke();
  };

  return debounced;
}

export function createRafCoalescer(fn, rafFn, cancelRafFn) {
  var req =
    typeof rafFn === "function"
      ? rafFn
      : typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : null;
  var cancelReq =
    typeof cancelRafFn === "function"
      ? cancelRafFn
      : typeof cancelAnimationFrame === "function"
        ? cancelAnimationFrame
        : null;

  var rafId = null;
  var scheduled = false;
  var lastA0;
  var lastA1;
  var lastA2;
  var lastA3;

  function flushFrame() {
    rafId = null;
    if (!scheduled) return;
    scheduled = false;
    var a0 = lastA0;
    var a1 = lastA1;
    var a2 = lastA2;
    var a3 = lastA3;
    lastA0 = undefined;
    lastA1 = undefined;
    lastA2 = undefined;
    lastA3 = undefined;
    fn(a0, a1, a2, a3);
  }

  function coalesced(a0, a1, a2, a3) {
    lastA0 = a0;
    lastA1 = a1;
    lastA2 = a2;
    lastA3 = a3;
    if (scheduled) return;
    scheduled = true;
    if (req) {
      rafId = req(flushFrame);
    } else {
      flushFrame();
    }
  }

  coalesced.cancel = function () {
    scheduled = false;
    lastA0 = undefined;
    lastA1 = undefined;
    lastA2 = undefined;
    lastA3 = undefined;
    if (rafId !== null && cancelReq) {
      try { cancelReq(rafId); } catch (e) {}
    }
    rafId = null;
  };

  return coalesced;
}

// ---------------------------------------------------------------------------
// Central Managed Cache & Cleanup Hook Registry
// ---------------------------------------------------------------------------

export function registerManagedCache(name, cache) {
  if (!name || typeof name !== "string" || !cache || typeof cache !== "object") {
    return function () {};
  }
  managedCaches[name] = cache;
  return function unregister() {
    if (managedCaches[name] === cache) {
      delete managedCaches[name];
    }
  };
}

export function unregisterManagedCache(name) {
  if (!name || typeof name !== "string") return false;
  if (Object.prototype.hasOwnProperty.call(managedCaches, name)) {
    delete managedCaches[name];
    return true;
  }
  return false;
}

export function registerCleanupHook(name, fn) {
  if (!name || typeof name !== "string" || typeof fn !== "function") {
    return function () {};
  }
  cleanupHooks[name] = fn;
  return function unregister() {
    if (cleanupHooks[name] === fn) {
      delete cleanupHooks[name];
    }
  };
}

export function unregisterCleanupHook(name) {
  if (!name || typeof name !== "string") return false;
  if (Object.prototype.hasOwnProperty.call(cleanupHooks, name)) {
    delete cleanupHooks[name];
    return true;
  }
  return false;
}

export function checkMemoryPressure(perfOverride, thresholdOverride) {
  var perf =
    perfOverride !== undefined
      ? perfOverride
      : typeof performance !== "undefined"
        ? performance
        : null;
  var threshold =
    typeof thresholdOverride === "number" && isFinite(thresholdOverride) && thresholdOverride > 0
      ? thresholdOverride
      : DEFAULT_MEMORY_PRESSURE_RATIO;

  if (!perf || !perf.memory) {
    return {
      supported: false,
      ratio: 0,
      usedBytes: 0,
      limitBytes: 0,
      pressured: false,
    };
  }
  var used = Number(perf.memory.usedJSHeapSize) || 0;
  var limit = Number(perf.memory.jsHeapSizeLimit) || 0;
  if (limit <= 0) {
    return {
      supported: false,
      ratio: 0,
      usedBytes: used,
      limitBytes: limit,
      pressured: false,
    };
  }
  var ratio = used / limit;
  return {
    supported: true,
    ratio: ratio,
    usedBytes: used,
    limitBytes: limit,
    pressured: ratio >= threshold,
  };
}

export function flushManagedCaches(opts) {
  var options = opts || {};
  var aggressive = !!options.aggressive;
  var reason = typeof options.reason === "string" ? options.reason : "manual";
  var prunedEntries = 0;
  var clearedCaches = 0;
  var hooksRun = 0;

  var cacheNames = Object.keys(managedCaches);
  for (var i = 0; i < cacheNames.length; i++) {
    var cache = managedCaches[cacheNames[i]];
    if (!cache) continue;
    try {
      if (typeof cache.pruneExpired === "function") {
        var pruned = cache.pruneExpired(options.now);
        if (typeof pruned === "number" && pruned > 0) prunedEntries += pruned;
      }
      if (aggressive && !cache.preserveOnPressure && typeof cache.clear === "function") {
        cache.clear();
        clearedCaches++;
      }
    } catch (e) {}
  }

  var hookNames = Object.keys(cleanupHooks);
  var hookCtx = { reason: reason, aggressive: aggressive };
  for (var j = 0; j < hookNames.length; j++) {
    var hook = cleanupHooks[hookNames[j]];
    if (typeof hook !== "function") continue;
    try {
      hook(hookCtx);
      hooksRun++;
    } catch (e) {}
  }

  totalCacheFlushes++;
  if (aggressive) totalPressureEvents++;

  return {
    reason: reason,
    aggressive: aggressive,
    prunedEntries: prunedEntries,
    clearedCaches: clearedCaches,
    hooksRun: hooksRun,
  };
}

// ---------------------------------------------------------------------------
// Idle DOM Trimming (Offscreen Shelves & Stale Overlays)
// ---------------------------------------------------------------------------

function elementContains(parent, child) {
  if (!parent || !child) return false;
  if (parent === child) return true;
  if (typeof parent.contains === "function") {
    try {
      return !!parent.contains(child);
    } catch (e) {}
  }
  var cur = child;
  while (cur) {
    if (cur === parent) return true;
    cur = cur.parentNode || null;
  }
  return false;
}

function isProtectedNode(el, activeEl) {
  if (!el) return true;
  if (activeEl && elementContains(el, activeEl)) return true;

  var tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "VIDEO" || tag === "YTLR-WATCH-DEFAULT" || tag === "YTLR-PLAYER-PAGE") {
    return true;
  }
  if (el.id === "movie_player") return true;

  var cls = typeof el.className === "string" ? el.className : "";
  if (
    cls.indexOf("zylon-focus") !== -1 ||
    cls.indexOf("is-focused") !== -1 ||
    cls.indexOf("html5-video-player") !== -1
  ) {
    return true;
  }

  if (typeof el.getAttribute === "function") {
    if (el.getAttribute("focused") !== null || el.getAttribute("data-axo-keep") === "1") {
      return true;
    }
  }

  if (typeof el.querySelector === "function") {
    try {
      if (
        el.querySelector(".zylon-focus, [focused], .is-focused, video, #movie_player, .html5-video-player, ytlr-watch-default")
      ) {
        return true;
      }
    } catch (e) {}
  }

  return false;
}

function removeDomNode(node) {
  if (!node) return false;
  try {
    if (typeof node.remove === "function") {
      node.remove();
      return true;
    }
    if (node.parentNode && typeof node.parentNode.removeChild === "function") {
      node.parentNode.removeChild(node);
      return true;
    }
  } catch (e) {}
  return false;
}

function collectShelves(doc) {
  if (!doc || typeof doc.querySelectorAll !== "function") return [];
  for (var i = 0; i < SHELF_SELECTORS.length; i++) {
    try {
      var list = doc.querySelectorAll(SHELF_SELECTORS[i]);
      if (list && list.length > 0) {
        var out = [];
        for (var j = 0; j < list.length; j++) out.push(list[j]);
        return out;
      }
    } catch (e) {}
  }
  return [];
}

export function pruneStaleOverlays(opts) {
  var options = opts || {};
  var doc = options.document !== undefined ? options.document : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.querySelectorAll !== "function") return 0;

  var activeEl = doc.activeElement || null;
  var removed = 0;
  var seen = [];
  for (var i = 0; i < STALE_OVERLAY_SELECTORS.length; i++) {
    try {
      var nodes = doc.querySelectorAll(STALE_OVERLAY_SELECTORS[i]);
      if (!nodes || !nodes.length) continue;
      for (var j = 0; j < nodes.length; j++) {
        var node = nodes[j];
        if (!node || seen.indexOf(node) !== -1 || isProtectedNode(node, activeEl)) continue;
        seen.push(node);
        if (removeDomNode(node)) {
          removed++;
          totalOverlaysPruned++;
        }
      }
    } catch (e) {}
  }
  return removed;
}

export function trimOffscreenShelves(opts) {
  var options = opts || {};
  var win = options.window !== undefined ? options.window : typeof window !== "undefined" ? window : null;
  var doc = options.document !== undefined ? options.document : typeof document !== "undefined" ? document : null;
  var maxRetained =
    typeof options.maxRetainedShelves === "number" && isFinite(options.maxRetainedShelves) && options.maxRetainedShelves >= 1
      ? Math.floor(options.maxRetainedShelves)
      : DEFAULT_MAX_RETAINED_SHELVES;

  var overlaysRemoved = pruneStaleOverlays({ document: doc });

  // Never trim browse shelves while watch page is active.
  var watchActive =
    typeof options.isWatchPageActive === "function"
      ? options.isWatchPageActive(win, doc)
      : typeof isWatchPageActive === "function"
        ? isWatchPageActive(win, doc)
        : false;
  if (watchActive || !doc) {
    return { shelvesTrimmed: 0, overlaysPruned: overlaysRemoved };
  }

  var shelves = collectShelves(doc);
  if (shelves.length <= maxRetained) {
    return { shelvesTrimmed: 0, overlaysPruned: overlaysRemoved };
  }

  var activeEl = doc.activeElement || null;
  var anchorIdx = -1;
  for (var i = 0; i < shelves.length; i++) {
    if (isProtectedNode(shelves[i], activeEl)) {
      anchorIdx = i;
      break;
    }
  }
  if (anchorIdx === -1) {
    anchorIdx = shelves.length - 1;
  }

  var excess = shelves.length - maxRetained;
  // Build candidate indices sorted by farthest distance from anchorIdx.
  var candidates = [];
  for (var j = 0; j < shelves.length; j++) {
    if (isProtectedNode(shelves[j], activeEl)) continue;
    candidates.push({ index: j, dist: Math.abs(j - anchorIdx) });
  }
  candidates.sort(function (a, b) {
    return b.dist - a.dist;
  });

  var trimmed = 0;
  for (var k = 0; k < candidates.length && trimmed < excess; k++) {
    var shelf = shelves[candidates[k].index];
    if (removeDomNode(shelf)) {
      trimmed++;
      totalShelvesTrimmed++;
    }
  }

  return { shelvesTrimmed: trimmed, overlaysPruned: overlaysRemoved };
}

export function runMaintenancePass(opts) {
  var options = opts || {};
  var readCfg = typeof options.configRead === "function" ? options.configRead : configRead;
  if (!isMemoryGuardEnabled(readCfg)) {
    return { skipped: true, shelvesTrimmed: 0, overlaysPruned: 0, pressure: null, flush: null };
  }

  var pressure = checkMemoryPressure(options.performance, options.pressureThreshold);
  var aggressive = !!options.aggressive || pressure.pressured;
  var reason = options.reason || (pressure.pressured ? "memoryPressure" : "idle");

  var domResult = trimOffscreenShelves(options);
  var flushResult = flushManagedCaches({
    reason: reason,
    aggressive: aggressive,
    now: options.now,
  });

  return {
    skipped: false,
    shelvesTrimmed: domResult.shelvesTrimmed,
    overlaysPruned: domResult.overlaysPruned,
    pressure: pressure,
    flush: flushResult,
  };
}

export function getSessionStabilityStats() {
  return {
    initialized: initialized,
    registeredCaches: Object.keys(managedCaches).length,
    registeredHooks: Object.keys(cleanupHooks).length,
    totalShelvesTrimmed: totalShelvesTrimmed,
    totalOverlaysPruned: totalOverlaysPruned,
    totalCacheFlushes: totalCacheFlushes,
    totalPressureEvents: totalPressureEvents,
  };
}

export function resetSessionStabilityRegistry() {
  managedCaches = Object.create ? Object.create(null) : {};
  cleanupHooks = Object.create ? Object.create(null) : {};
  totalShelvesTrimmed = 0;
  totalOverlaysPruned = 0;
  totalCacheFlushes = 0;
  totalPressureEvents = 0;
}

export function initSessionStability(opts) {
  if (initialized) return;
  initialized = true;

  var options = opts || {};
  var intervalMs =
    typeof options.intervalMs === "number" && isFinite(options.intervalMs) && options.intervalMs > 0
      ? options.intervalMs
      : DEFAULT_IDLE_TRIM_INTERVAL_MS;

  if (typeof scheduleInterval === "function") {
    stopIdleInterval = scheduleInterval(intervalMs, function () {
      if (!initialized) return;
      runMaintenancePass({ reason: "idle", maxRetainedShelves: options.maxRetainedShelves });
    });
  }

  if (typeof subscribeRoute === "function") {
    unsubscribers.push(
      subscribeRoute(function () {
        if (!initialized) return;
        runMaintenancePass({ reason: "routeChange", maxRetainedShelves: options.maxRetainedShelves });
      })
    );
  }

  if (typeof onVideoChange === "function") {
    unsubscribers.push(
      onVideoChange(function () {
        if (!initialized || !isMemoryGuardEnabled()) return;
        var pressure = checkMemoryPressure();
        flushManagedCaches({
          reason: "videoChange",
          aggressive: pressure.pressured,
        });
      })
    );
  }

  if (typeof onWatchLeave === "function") {
    unsubscribers.push(
      onWatchLeave(function () {
        if (!initialized) return;
        runMaintenancePass({ reason: "watchLeave", maxRetainedShelves: options.maxRetainedShelves });
      })
    );
  }

  if (typeof subscribeVisibility === "function") {
    unsubscribers.push(
      subscribeVisibility(function () {
        if (!initialized || !isMemoryGuardEnabled()) return;
        var hidden = false;
        try {
          hidden = typeof document !== "undefined" && !!document && document.hidden === true;
        } catch (e) {}
        if (hidden) {
          flushManagedCaches({ reason: "visibilityHidden", aggressive: true });
        }
      })
    );
  }

  if (
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configListener = function (event) {
      var key = event && event.detail && event.detail.key;
      if (key === "enableSessionMemoryGuard" && isMemoryGuardEnabled()) {
        runMaintenancePass({ reason: "configEnabled", maxRetainedShelves: options.maxRetainedShelves });
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
}

export function destroySessionStability() {
  if (!initialized) return;
  initialized = false;

  if (typeof stopIdleInterval === "function") {
    try { stopIdleInterval(); } catch (e) {}
    stopIdleInterval = null;
  }

  for (var i = 0; i < unsubscribers.length; i++) {
    try { unsubscribers[i](); } catch (e) {}
  }
  unsubscribers = [];

  if (
    configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }
}

export var destroy = destroySessionStability;
