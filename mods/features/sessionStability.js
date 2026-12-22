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
import { onVideoChange, onWatchLeave, getCurrentPlayer, getCurrentVideo, getPlayerVideoId } from "../shared/playerLifecycle.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { getServiceUrl, getProxyUrl } from "../core/runtimeState.js";

export var DEFAULT_MAX_RETAINED_SHELVES = 12;
export var DEFAULT_IDLE_TRIM_INTERVAL_MS = 60000;
export var DEFAULT_MEMORY_PRESSURE_RATIO = 0.8;
export var HEARTBEAT_INTERVAL_MS = 3000;
export var STANDBY_GAP_THRESHOLD_MS = 15000;
export var LONG_SLEEP_THRESHOLD_MS = 300000; // 5 minutes
export var WAKE_RELOAD_COOLDOWN_MS = 60000;
export var WAKE_READY_MAX_WAIT_MS = 60000;
export var WAKE_READY_MAX_ATTEMPTS = 15;
export var WAKE_RELOAD_STORAGE_KEY = "axotube_wake_reload_ts";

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

// Smart Wake-Up & Standby Recovery state
var heartbeatTimerId = null;
var lastHeartbeatTick = 0;
var wakeRecoverySeq = 0;
var wakeRetryTimerId = null;
var wakeOnlineListener = null;
var wakeOnlineTarget = null;
var lastWakeReloadAt = 0;
var totalStandbyWakes = 0;
var lastWakeGapMs = 0;
var lastWakeAction = null;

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

function releaseShelfMediaTextures(node) {
  if (!node) return;
  try {
    if (node.style && node.style.backgroundImage) {
      node.style.backgroundImage = "";
    }
  } catch (e) {}
  try {
    if (typeof node.querySelectorAll === "function") {
      var imgs = node.querySelectorAll("img");
      for (var i = 0; i < imgs.length; i++) {
        var img = imgs[i];
        if (!img) continue;
        try {
          if (typeof img.removeAttribute === "function") img.removeAttribute("srcset");
        } catch (e) {}
        try {
          img.src = "";
        } catch (e) {}
      }
      var bgNodes = node.querySelectorAll('[style*="background-image"]');
      for (var j = 0; j < bgNodes.length; j++) {
        var bgEl = bgNodes[j];
        if (bgEl && bgEl.style && bgEl.style.backgroundImage) {
          bgEl.style.backgroundImage = "";
        }
      }
    }
  } catch (e) {}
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

  if (!doc) {
    return { shelvesTrimmed: 0, overlaysPruned: overlaysRemoved };
  }

  var watchActive =
    typeof options.isWatchPageActive === "function"
      ? options.isWatchPageActive(win, doc)
      : typeof isWatchPageActive === "function"
        ? isWatchPageActive(win, doc)
        : false;
  if (watchActive) {
    return { shelvesTrimmed: 0, overlaysPruned: overlaysRemoved };
  }
  var shelves = collectShelves(doc);
  if (shelves.length <= maxRetained) {
    return { shelvesTrimmed: 0, overlaysPruned: overlaysRemoved };
  }

  var activeEl = doc.activeElement || null;
  var protectedFlags = [];
  var anchorIdx = -1;
  for (var i = 0; i < shelves.length; i++) {
    var isProt = isProtectedNode(shelves[i], activeEl);
    protectedFlags.push(isProt);
    if (isProt && anchorIdx === -1) {
      anchorIdx = i;
    }
  }
  if (anchorIdx === -1) {
    anchorIdx = shelves.length - 1;
  }

  var excess = shelves.length - maxRetained;
  // Build candidate indices sorted by farthest distance from anchorIdx.
  // Never trim protected nodes (focused shelf, active video/player, watch container).
  var candidates = [];
  for (var j = 0; j < shelves.length; j++) {
    if (protectedFlags[j]) continue;
    // During Watch, only trim browse shelves strictly outside watch-default/player-page.
    if (watchActive && shelves[j] && typeof shelves[j].closest === "function") {
      try {
        if (shelves[j].closest("ytlr-watch-default, ytlr-player-page, #movie_player")) continue;
      } catch (e) {}
    }
    candidates.push({ index: j, dist: Math.abs(j - anchorIdx) });
  }
  candidates.sort(function (a, b) {
    return b.dist - a.dist;
  });

  var trimmed = 0;
  for (var k = 0; k < candidates.length && trimmed < excess; k++) {
    var shelf = shelves[candidates[k].index];
    releaseShelfMediaTextures(shelf);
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
    totalStandbyWakes: totalStandbyWakes,
    lastWakeGapMs: lastWakeGapMs,
    lastWakeAction: lastWakeAction,
  };
}

// ---------------------------------------------------------------------------
// Smart Wake-Up & Standby Recovery (3-second wall-clock heartbeat)
// Detects silent TV standby wakes (gap > 15s even without visibilitychange),
// waits for BOTH navigator.onLine and local AxoTube service reachability
// (/api/health or /health) with bounded backoff, then softly rebuilds the
// player for < 5m sleeps or performs a reload-loop-guarded reload for >= 5m.
// ---------------------------------------------------------------------------

function resolveWakeBaseUrls(opts) {
  var options = opts || {};
  if (Array.isArray(options.healthUrls) && options.healthUrls.length > 0) {
    return options.healthUrls;
  }
  var urls = [];
  var svc = null;
  var proxy = null;
  try {
    if (typeof options.serviceUrl === "string" && options.serviceUrl) svc = options.serviceUrl;
    else if (typeof getServiceUrl === "function") svc = getServiceUrl(options.window);
  } catch (e) {}
  try {
    if (typeof options.proxyUrl === "string" && options.proxyUrl) proxy = options.proxyUrl;
    else if (typeof getProxyUrl === "function") proxy = getProxyUrl(options.window);
  } catch (e2) {}

  if (svc) {
    var cleanSvc = String(svc).replace(/\/+$/, "");
    urls.push(cleanSvc + "/api/health");
    urls.push(cleanSvc + "/health");
  }
  if (proxy && proxy !== svc) {
    var cleanProxy = String(proxy).replace(/\/+$/, "");
    urls.push(cleanProxy + "/api/health");
    urls.push(cleanProxy + "/health");
  }
  if (urls.length === 0) {
    urls.push("/api/health");
    urls.push("/health");
  }
  return urls;
}

function isNavigatorOnline(opts) {
  var options = opts || {};
  var nav =
    options.navigator ||
    (options.window && options.window.navigator) ||
    (typeof navigator !== "undefined" ? navigator : null);
  if (!nav || typeof nav.onLine === "undefined") return true;
  return nav.onLine !== false;
}

function probeSingleUrl(url, opts, cb) {
  var options = opts || {};
  var fetchFn =
    typeof options.fetch === "function"
      ? options.fetch
      : typeof fetch === "function"
        ? fetch
        : null;
  var done = false;
  function finish(ok) {
    if (done) return;
    done = true;
    cb(!!ok);
  }
  if (fetchFn) {
    try {
      var p = fetchFn(url, { method: "GET", cache: "no-store" });
      if (p && typeof p.then === "function") {
        p.then(
          function (res) {
            finish(!!(res && (res.ok || (typeof res.status === "number" && res.status >= 200 && res.status < 300))));
          },
          function () {
            finish(false);
          }
        );
        return;
      }
    } catch (e) {
      finish(false);
      return;
    }
  }
  var XhrCtor =
    (options.window && options.window.XMLHttpRequest) ||
    (typeof XMLHttpRequest !== "undefined" ? XMLHttpRequest : null);
  if (XhrCtor) {
    try {
      var xhr = new XhrCtor();
      xhr.open("GET", url, true);
      xhr.timeout = 2500;
      xhr.onload = function () {
        finish(xhr.status >= 200 && xhr.status < 300);
      };
      xhr.onerror = function () { finish(false); };
      xhr.ontimeout = function () { finish(false); };
      xhr.send();
      return;
    } catch (e2) {}
  }
  finish(false);
}

function probeHealthEndpoints(opts, cb) {
  var options = opts || {};
  if (typeof options.probeHealth === "function") {
    try {
      var r = options.probeHealth();
      if (r && typeof r.then === "function") {
        r.then(
          function (ok) { cb(!!ok); },
          function () { cb(false); }
        );
      } else {
        cb(!!r);
      }
    } catch (e) {
      cb(false);
    }
    return;
  }
  var urls = resolveWakeBaseUrls(options);
  var idx = 0;
  function tryNext() {
    if (idx >= urls.length) {
      cb(false);
      return;
    }
    var url = urls[idx++];
    probeSingleUrl(url, options, function (ok) {
      if (ok) cb(true);
      else tryNext();
    });
  }
  tryNext();
}

function clearPendingWakeWait() {
  if (wakeRetryTimerId !== null) {
    try {
      if (typeof clearTimeout === "function") clearTimeout(wakeRetryTimerId);
    } catch (e) {}
    wakeRetryTimerId = null;
  }
  if (wakeOnlineListener && wakeOnlineTarget && typeof wakeOnlineTarget.removeEventListener === "function") {
    try {
      wakeOnlineTarget.removeEventListener("online", wakeOnlineListener, false);
    } catch (e2) {}
  }
  wakeOnlineListener = null;
  wakeOnlineTarget = null;
}

export function waitForNetworkAndServiceReady(opts, callback) {
  var options = opts || {};
  var cb = typeof callback === "function" ? callback : function () {};
  var clock = typeof options.now === "function" ? options.now : defaultNow;
  var setFn = typeof options.setTimeout === "function" ? options.setTimeout : typeof setTimeout === "function" ? setTimeout : null;
  var clearFn = typeof options.clearTimeout === "function" ? options.clearTimeout : typeof clearTimeout === "function" ? clearTimeout : null;
  var maxWaitMs = typeof options.maxWaitMs === "number" && options.maxWaitMs > 0 ? options.maxWaitMs : WAKE_READY_MAX_WAIT_MS;
  var maxAttempts = typeof options.maxAttempts === "number" && options.maxAttempts > 0 ? options.maxAttempts : WAKE_READY_MAX_ATTEMPTS;
  var baseDelayMs = typeof options.baseDelayMs === "number" && options.baseDelayMs >= 0 ? options.baseDelayMs : 1000;
  var maxDelayMs = typeof options.maxDelayMs === "number" && options.maxDelayMs >= baseDelayMs ? options.maxDelayMs : 5000;
  var startedAt = clock();
  var attempts = 0;
  var cancelled = false;
  var localTimer = null;
  var seq = ++wakeRecoverySeq;

  clearPendingWakeWait();

  function cleanup() {
    if (localTimer !== null && clearFn) {
      try { clearFn(localTimer); } catch (e) {}
      localTimer = null;
    }
    if (wakeRetryTimerId === localTimer) wakeRetryTimerId = null;
    if (wakeOnlineListener && wakeOnlineTarget && typeof wakeOnlineTarget.removeEventListener === "function") {
      try { wakeOnlineTarget.removeEventListener("online", wakeOnlineListener, false); } catch (e2) {}
    }
    wakeOnlineListener = null;
    wakeOnlineTarget = null;
  }

  function finish(ready, reason) {
    if (cancelled) return;
    cancelled = true;
    cleanup();
    cb({ ready: !!ready, reason: reason || (ready ? "ready" : "timeout"), attempts: attempts });
  }

  function scheduleRetry() {
    if (cancelled || seq !== wakeRecoverySeq) return;
    var elapsed = clock() - startedAt;
    if (attempts >= maxAttempts || elapsed >= maxWaitMs) {
      finish(false, isNavigatorOnline(options) ? "service-unreachable" : "offline");
      return;
    }
    var expDelay = baseDelayMs * Math.pow(2, Math.min(attempts - 1, 3));
    var delay = Math.min(maxDelayMs, Math.max(baseDelayMs, expDelay));
    if (!setFn) {
      finish(false, "no-timer");
      return;
    }
    localTimer = setFn(function () {
      localTimer = null;
      wakeRetryTimerId = null;
      attempt();
    }, delay);
    wakeRetryTimerId = localTimer;
  }

  function attempt() {
    if (cancelled || seq !== wakeRecoverySeq) return;
    attempts++;
    if (!isNavigatorOnline(options)) {
      scheduleRetry();
      return;
    }
    probeHealthEndpoints(options, function (ok) {
      if (cancelled || seq !== wakeRecoverySeq) return;
      if (ok) {
        finish(true, "ready");
      } else {
        scheduleRetry();
      }
    });
  }

  var win = options.window || (typeof window !== "undefined" ? window : null);
  if (win && typeof win.addEventListener === "function") {
    wakeOnlineTarget = win;
    wakeOnlineListener = function () {
      if (cancelled || seq !== wakeRecoverySeq) return;
      if (localTimer !== null && clearFn) {
        try { clearFn(localTimer); } catch (e) {}
        localTimer = null;
        wakeRetryTimerId = null;
      }
      attempt();
    };
    try {
      win.addEventListener("online", wakeOnlineListener, false);
    } catch (e) {}
  }

  attempt();

  return function cancel() {
    cancelled = true;
    cleanup();
  };
}

function getLastWakeReloadTimestamp(opts) {
  var ts = lastWakeReloadAt || 0;
  var storage =
    (opts && opts.sessionStorage) ||
    (opts && opts.window && opts.window.sessionStorage) ||
    (typeof sessionStorage !== "undefined" ? sessionStorage : null);
  try {
    if (storage && typeof storage.getItem === "function") {
      var raw = storage.getItem(WAKE_RELOAD_STORAGE_KEY);
      if (raw) {
        var parsed = Number(raw);
        if (isFinite(parsed) && parsed > ts) ts = parsed;
      }
    }
  } catch (e) {}
  return ts;
}

function recordWakeReloadTimestamp(now, opts) {
  lastWakeReloadAt = now;
  var storage =
    (opts && opts.sessionStorage) ||
    (opts && opts.window && opts.window.sessionStorage) ||
    (typeof sessionStorage !== "undefined" ? sessionStorage : null);
  try {
    if (storage && typeof storage.setItem === "function") {
      storage.setItem(WAKE_RELOAD_STORAGE_KEY, String(now));
    }
  } catch (e) {}
}

function softRebuildPlayerAfterWake(opts) {
  var options = opts || {};
  var win = options.window || (typeof window !== "undefined" ? window : null);
  var doc = options.document || (win && win.document) || (typeof document !== "undefined" ? document : null);
  var player =
    typeof options.getPlayer === "function"
      ? options.getPlayer()
      : typeof getCurrentPlayer === "function"
        ? getCurrentPlayer()
        : null;
  var video =
    typeof options.getVideo === "function"
      ? options.getVideo()
      : typeof getCurrentVideo === "function"
        ? getCurrentVideo()
        : (doc && typeof doc.querySelector === "function" ? doc.querySelector("video") : null);

  var savedTime = 0;
  if (video && typeof video.currentTime === "number" && isFinite(video.currentTime) && video.currentTime >= 0) {
    savedTime = video.currentTime;
  } else if (player && typeof player.getCurrentTime === "function") {
    try {
      var pt = player.getCurrentTime();
      if (typeof pt === "number" && isFinite(pt) && pt >= 0) savedTime = pt;
    } catch (e) {}
  }

  var videoId = null;
  if (typeof options.getVideoId === "function") {
    videoId = options.getVideoId();
  } else if (typeof getPlayerVideoId === "function" && player) {
    try { videoId = getPlayerVideoId(player); } catch (e2) {}
  }
  if (!videoId && player && typeof player.getVideoData === "function") {
    try {
      var vd = player.getVideoData();
      if (vd && vd.video_id) videoId = vd.video_id;
    } catch (e3) {}
  }
  if (!videoId) {
    var loc = (options.location) || (win && win.location) || (typeof location !== "undefined" ? location : null);
    var hash = loc ? String(loc.hash || "") : "";
    var m = /[?&]v=([^&]+)/.exec(hash);
    if (m) videoId = m[1];
  }

  var isActiveOrStalled = false;
  if (video && !video.ended) {
    isActiveOrStalled = !video.paused || video.readyState < 3;
  } else if (player && videoId) {
    isActiveOrStalled = true;
  }

  flushManagedCaches({ reason: "standbyWake", aggressive: false, now: options.now ? options.now() : defaultNow() });

  if (!isActiveOrStalled) {
    return { action: "soft-idle", savedTime: savedTime, videoId: videoId };
  }

  var sec = Math.max(0, Math.floor(savedTime));
  if (player && videoId && typeof player.loadVideoById === "function") {
    try {
      player.loadVideoById(videoId, sec);
      return { action: "soft-rebuild-loadVideoById", savedTime: savedTime, videoId: videoId };
    } catch (e4) {}
  }

  if (video) {
    try {
      if (typeof video.load === "function" && video.readyState < 2) {
        video.load();
      }
      if (savedTime > 0) {
        video.currentTime = savedTime;
      }
      if (typeof video.play === "function") {
        var playRes = video.play();
        if (playRes && typeof playRes.catch === "function") playRes.catch(function () {});
      }
      return { action: "soft-rebuild-video", savedTime: savedTime, videoId: videoId };
    } catch (e5) {}
  }

  return { action: "soft-noop", savedTime: savedTime, videoId: videoId };
}

function dispatchStandbyWakeEvent(gapMs, action, opts) {
  var win = (opts && opts.window) || (typeof window !== "undefined" ? window : null);
  if (!win || typeof win.dispatchEvent !== "function") return;
  var detail = { gapMs: gapMs, action: action };
  try {
    var ev;
    if (typeof win.CustomEvent === "function") {
      ev = new win.CustomEvent("axotube:standbywake", { detail: detail });
    } else if (typeof CustomEvent === "function") {
      ev = new CustomEvent("axotube:standbywake", { detail: detail });
    } else {
      ev = { type: "axotube:standbywake", detail: detail };
    }
    win.dispatchEvent(ev);
  } catch (e) {}
}

export function recoverFromStandbyWake(gapMs, opts, callback) {
  var options = opts || {};
  var cb = typeof callback === "function" ? callback : function () {};
  var clock = typeof options.now === "function" ? options.now : defaultNow;
  var longSleepMs =
    typeof options.longSleepThresholdMs === "number" && options.longSleepThresholdMs > 0
      ? options.longSleepThresholdMs
      : LONG_SLEEP_THRESHOLD_MS;

  return waitForNetworkAndServiceReady(options, function (status) {
    if (!status || !status.ready) {
      lastWakeAction = "aborted-" + ((status && status.reason) || "not-ready");
      cb({ action: lastWakeAction, gapMs: gapMs, ready: false });
      return;
    }

    if (gapMs >= longSleepMs) {
      var now = clock();
      var lastReload = getLastWakeReloadTimestamp(options);
      var cooldownMs =
        typeof options.reloadCooldownMs === "number" && options.reloadCooldownMs >= 0
          ? options.reloadCooldownMs
          : WAKE_RELOAD_COOLDOWN_MS;
      if (lastReload > 0 && now - lastReload < cooldownMs) {
        lastWakeAction = "reload-guarded";
        dispatchStandbyWakeEvent(gapMs, lastWakeAction, options);
        cb({ action: lastWakeAction, gapMs: gapMs, ready: true, reloaded: false });
        return;
      }
      recordWakeReloadTimestamp(now, options);
      lastWakeAction = "reload";
      dispatchStandbyWakeEvent(gapMs, lastWakeAction, options);
      var loc =
        options.location ||
        (options.window && options.window.location) ||
        (typeof location !== "undefined" ? location : null);
      try {
        if (loc && typeof loc.reload === "function") loc.reload();
      } catch (e) {}
      cb({ action: lastWakeAction, gapMs: gapMs, ready: true, reloaded: true });
      return;
    }

    var softResult = softRebuildPlayerAfterWake(options);
    lastWakeAction = softResult.action;
    dispatchStandbyWakeEvent(gapMs, lastWakeAction, options);
    cb({
      action: softResult.action,
      gapMs: gapMs,
      ready: true,
      reloaded: false,
      savedTime: softResult.savedTime,
      videoId: softResult.videoId,
    });
  });
}

export function checkStandbyHeartbeatTick(nowOverride, opts, callback) {
  var options = opts || {};
  var now = typeof nowOverride === "number" && isFinite(nowOverride) ? nowOverride : defaultNow();
  var threshold =
    typeof options.standbyGapThresholdMs === "number" && options.standbyGapThresholdMs > 0
      ? options.standbyGapThresholdMs
      : STANDBY_GAP_THRESHOLD_MS;

  if (!lastHeartbeatTick) {
    lastHeartbeatTick = now;
    return { wakeDetected: false, gapMs: 0 };
  }

  var gap = now - lastHeartbeatTick;
  lastHeartbeatTick = now;

  if (gap > threshold) {
    totalStandbyWakes++;
    lastWakeGapMs = gap;
    recoverFromStandbyWake(gap, options, callback);
    return { wakeDetected: true, gapMs: gap };
  }

  return { wakeDetected: false, gapMs: gap };
}

function startStandbyHeartbeat(opts) {
  stopStandbyHeartbeat();
  var options = opts || {};
  var intervalMs =
    typeof options.heartbeatIntervalMs === "number" && isFinite(options.heartbeatIntervalMs) && options.heartbeatIntervalMs > 0
      ? options.heartbeatIntervalMs
      : HEARTBEAT_INTERVAL_MS;
  var setInt =
    typeof options.setInterval === "function"
      ? options.setInterval
      : typeof setInterval === "function"
        ? setInterval
        : null;
  if (!setInt) return;
  lastHeartbeatTick = defaultNow();
  heartbeatTimerId = setInt(function () {
    if (!initialized) return;
    checkStandbyHeartbeatTick(undefined, options);
  }, intervalMs);
}

function stopStandbyHeartbeat(opts) {
  clearPendingWakeWait();
  if (heartbeatTimerId !== null) {
    var clearInt =
      (opts && typeof opts.clearInterval === "function")
        ? opts.clearInterval
        : typeof clearInterval === "function"
          ? clearInterval
          : null;
    if (clearInt) {
      try { clearInt(heartbeatTimerId); } catch (e) {}
    }
    heartbeatTimerId = null;
  }
}

export function resetStandbyWakeStateForTests(opts) {
  stopStandbyHeartbeat(opts);
  lastHeartbeatTick = 0;
  wakeRecoverySeq = 0;
  lastWakeReloadAt = 0;
  totalStandbyWakes = 0;
  lastWakeGapMs = 0;
  lastWakeAction = null;
  var storage =
    (opts && opts.sessionStorage) ||
    (typeof sessionStorage !== "undefined" ? sessionStorage : null);
  try {
    if (storage && typeof storage.removeItem === "function") {
      storage.removeItem(WAKE_RELOAD_STORAGE_KEY);
    }
  } catch (e) {}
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

  if (options.enableStandbyHeartbeat !== false) {
    startStandbyHeartbeat(options);
  }
}

export function destroySessionStability() {
  if (!initialized) return;
  initialized = false;
  stopStandbyHeartbeat();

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
