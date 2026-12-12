/**
 * Separate Fidelity Mode: Dwell Prefetch & Thumbnail-Over-Spinner Cover.
 *
 * - Controlled by a SEPARATE `enableFidelityMode` toggle (default false), with
 *   sub-toggles `enableDwellPrefetch` (default true) and
 *   `enableThumbnailOverSpinner` (default true) when Fidelity Mode is ON.
 * - Dwell Prefetch: waits >= 450ms on a focused video tile (canceling immediately
 *   on focus change / arrow press / scroll), then prefetches maxresdefault/hqdefault
 *   thumbnail into a bounded LRU cache and warms /youtubei/v1/player metadata
 *   (max 1 in-flight, rate-limited, deduped, disabled in low-memory / high perf mode).
 * - Thumbnail-Over-Spinner: when entering #/watch?v=..., mounts #axo-fidelity-thumb-cover
 *   over YouTube's black loading spinner and fades it out smoothly when <video> fires
 *   `playing` / `loadeddata` with readyState >= 2, backed by a hard 4500ms safety timeout.
 *
 * Strictly ES5 / Chromium 47+ safe.
 */
import { configRead, configChangeEmitter } from "../config.js";
import { subscribeRoute } from "../shared/eventBus.js";
import { isPerformanceMode, isLowMemory } from "../shared/performanceMode.js";
import { extractVideoIdFromThumbnailUrl } from "../shared/hqThumbnails.js";
import { setStyle, removeStyle } from "../shared/styleManager.js";
import { getCurrentVideo } from "../shared/playerLifecycle.js";

export var THUMB_COVER_ID = "axo-fidelity-thumb-cover";
export var FIDELITY_STYLE_ID = "axo-fidelity-mode-style";
export var DWELL_MS = 450;
export var SAFETY_TIMEOUT_MS = 4500;
export var FADE_DURATION_MS = 220;
export var MIN_WARM_INTERVAL_MS = 600;
export var MAX_THUMB_CACHE = 64;
export var MAX_META_CACHE = 48;

var VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

function createLruCache(maxSize) {
  var order = [];
  var store = {};
  return {
    get: function (key) {
      if (!Object.prototype.hasOwnProperty.call(store, key)) return undefined;
      var idx = order.indexOf(key);
      if (idx !== -1) {
        order.splice(idx, 1);
        order.push(key);
      }
      return store[key];
    },
    has: function (key) {
      return Object.prototype.hasOwnProperty.call(store, key);
    },
    set: function (key, value) {
      var idx = order.indexOf(key);
      if (idx !== -1) order.splice(idx, 1);
      order.push(key);
      store[key] = value;
      while (order.length > maxSize) {
        var evicted = order.shift();
        delete store[evicted];
      }
      return value;
    },
    size: function () {
      return order.length;
    },
    clear: function () {
      order = [];
      store = {};
    },
  };
}

export var prefetchedThumbnails = createLruCache(MAX_THUMB_CACHE);
export var warmedMetadataCache = createLruCache(MAX_META_CACHE);

var initialized = false;
var activeDwellController = null;
var activeCoverController = null;
var unsubRoute = null;
var configListener = null;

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

export function isFidelityModeActive(readCfg) {
  return readBoolConfig("enableFidelityMode", false, readCfg) === true;
}

export function isDwellPrefetchAllowed(readCfg, perfDeps) {
  if (!isFidelityModeActive(readCfg)) return false;
  if (!readBoolConfig("enableDwellPrefetch", true, readCfg)) return false;
  var p = perfDeps || {};
  var lowMem = typeof p.isLowMemory === "function" ? p.isLowMemory() : isLowMemory();
  var perfHigh = typeof p.isPerformanceMode === "function" ? p.isPerformanceMode() : isPerformanceMode();
  return !lowMem && !perfHigh;
}

export function isThumbnailOverSpinnerAllowed(readCfg) {
  if (!isFidelityModeActive(readCfg)) return false;
  return readBoolConfig("enableThumbnailOverSpinner", true, readCfg) === true;
}

function validVideoId(id) {
  return typeof id === "string" && VIDEO_ID_RE.test(id) ? id : null;
}

export function extractVideoIdFromElement(el) {
  if (!el) return null;
  if (typeof el.getAttribute === "function") {
    var attrId =
      el.getAttribute("data-video-id") ||
      el.getAttribute("video-id") ||
      el.getAttribute("content-id");
    var valid = validVideoId(attrId);
    if (valid) return valid;
  }
  var root = el.shadowRoot || el;
  if (typeof root.querySelector === "function") {
    var img = root.querySelector("img");
    if (img && img.src) {
      var fromImg = extractVideoIdFromThumbnailUrl(img.src);
      if (fromImg) return fromImg;
    }
    var link = root.querySelector('a[href*="v="]');
    if (link && link.href) {
      var m = /[?&]v=([a-zA-Z0-9_-]{11})/.exec(link.href);
      if (m) return m[1];
    }
  }
  if (el.style && el.style.backgroundImage) {
    var bgMatch = el.style.backgroundImage.match(/url\(['"]?(.*?)['"]?\)/);
    if (bgMatch && bgMatch[1]) {
      var fromBg = extractVideoIdFromThumbnailUrl(bgMatch[1]);
      if (fromBg) return fromBg;
    }
  }
  return null;
}

export function extractWatchVideoId(winOverride) {
  var win = getWin(winOverride);
  if (!win || !win.location) return null;
  var hash = String(win.location.hash || "");
  if (hash.indexOf("#/watch") !== 0 && hash.indexOf("#watch") !== 0) return null;
  var m = /[?&]v=([a-zA-Z0-9_-]{11})/.exec(hash);
  return m ? m[1] : null;
}

export function createDwellPrefetcher(deps) {
  var d = deps || {};
  var doc = getDoc(d.document);
  var win = getWin(d.window);
  var readCfg = d.configRead;
  var dwellMs = typeof d.dwellMs === "number" && d.dwellMs >= 0 ? d.dwellMs : DWELL_MS;
  var setTimer = typeof d.setTimeout === "function" ? d.setTimeout : setTimeout;
  var clearTimer = typeof d.clearTimeout === "function" ? d.clearTimeout : clearTimeout;
  var nowFn = typeof d.now === "function" ? d.now : function () { return Date.now(); };
  var ImageCtor = d.Image || (typeof Image === "function" ? Image : null);
  var fetchFn = typeof d.fetch === "function" ? d.fetch : (typeof fetch === "function" ? fetch : null);
  var thumbCache = d.thumbCache || prefetchedThumbnails;
  var metaCache = d.metaCache || warmedMetadataCache;
  var perfDeps = { isLowMemory: d.isLowMemory, isPerformanceMode: d.isPerformanceMode };

  var dwellTimerId = null;
  var pendingVideoId = null;
  var inFlightMeta = 0;
  var lastWarmAt = 0;
  var destroyed = false;
  var boundFocusIn = null;
  var boundScroll = null;
  var boundKeyDown = null;

  function cancelPending() {
    if (dwellTimerId !== null) {
      clearTimer(dwellTimerId);
      dwellTimerId = null;
    }
    pendingVideoId = null;
  }

  function prefetchThumbnail(videoId) {
    if (!videoId || thumbCache.has(videoId)) return thumbCache.get(videoId) || null;
    var maxResUrl = "https://i.ytimg.com/vi/" + videoId + "/maxresdefault.jpg";
    var hqUrl = "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";

    if (!ImageCtor) {
      thumbCache.set(videoId, hqUrl);
      return hqUrl;
    }

    try {
      var img = new ImageCtor();
      img.onload = function () {
        if (destroyed) return;
        // YouTube returns a 120x90 placeholder when maxresdefault does not exist.
        if (img.naturalWidth && img.naturalWidth <= 120) {
          thumbCache.set(videoId, hqUrl);
          try {
            var fallbackImg = new ImageCtor();
            fallbackImg.src = hqUrl;
          } catch (e2) {}
        } else {
          thumbCache.set(videoId, maxResUrl);
        }
      };
      img.onerror = function () {
        if (destroyed) return;
        thumbCache.set(videoId, hqUrl);
        try {
          var fallbackImg = new ImageCtor();
          fallbackImg.src = hqUrl;
        } catch (e3) {}
      };
      img.src = maxResUrl;
    } catch (e) {
      thumbCache.set(videoId, hqUrl);
    }
    return maxResUrl;
  }

  function warmPlayerMetadata(videoId) {
    if (!videoId || !fetchFn) return false;
    if (metaCache.has(videoId)) return false;
    if (inFlightMeta >= 1) return false;
    var now = nowFn();
    if (now - lastWarmAt < MIN_WARM_INTERVAL_MS) return false;

    lastWarmAt = now;
    inFlightMeta++;
    metaCache.set(videoId, { warmedAt: now });

    try {
      var req = fetchFn("/youtubei/v1/player", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId: videoId }),
      });
      if (req && typeof req.then === "function") {
        req.then(
          function () {
            inFlightMeta = Math.max(0, inFlightMeta - 1);
          },
          function () {
            inFlightMeta = Math.max(0, inFlightMeta - 1);
          }
        );
      } else {
        inFlightMeta = Math.max(0, inFlightMeta - 1);
      }
      return true;
    } catch (e) {
      inFlightMeta = Math.max(0, inFlightMeta - 1);
      return false;
    }
  }

  function onFocusTile(tileEl) {
    cancelPending();
    if (destroyed || !isDwellPrefetchAllowed(readCfg, perfDeps)) return false;
    var videoId = extractVideoIdFromElement(tileEl);
    if (!videoId) return false;

    pendingVideoId = videoId;
    dwellTimerId = setTimer(function () {
      dwellTimerId = null;
      var targetId = pendingVideoId;
      pendingVideoId = null;
      if (destroyed || !targetId || !isDwellPrefetchAllowed(readCfg, perfDeps)) return;
      prefetchThumbnail(targetId);
      warmPlayerMetadata(targetId);
    }, dwellMs);
    return true;
  }

  function start() {
    if (boundFocusIn || boundScroll || boundKeyDown) return;
    destroyed = false;
    if (doc && typeof doc.addEventListener === "function") {
      boundFocusIn = function (ev) {
        onFocusTile(ev && ev.target ? ev.target : doc.activeElement);
      };
      doc.addEventListener("focusin", boundFocusIn, true);
    }
    if (win && typeof win.addEventListener === "function") {
      boundScroll = function () {
        cancelPending();
      };
      boundKeyDown = function (ev) {
        var code = ev ? (ev.keyCode || ev.which || 0) : 0;
        if (code === 37 || code === 38 || code === 39 || code === 40) {
          cancelPending();
        }
      };
      win.addEventListener("scroll", boundScroll, true);
      win.addEventListener("keydown", boundKeyDown, true);
    }
  }

  function destroy() {
    destroyed = true;
    cancelPending();
    if (boundFocusIn && doc && typeof doc.removeEventListener === "function") {
      doc.removeEventListener("focusin", boundFocusIn, true);
      boundFocusIn = null;
    }
    if (boundScroll && win && typeof win.removeEventListener === "function") {
      win.removeEventListener("scroll", boundScroll, true);
      boundScroll = null;
    }
    if (boundKeyDown && win && typeof win.removeEventListener === "function") {
      win.removeEventListener("keydown", boundKeyDown, true);
      boundKeyDown = null;
    }
  }

  return {
    start: start,
    destroy: destroy,
    onFocusTile: onFocusTile,
    cancelPending: cancelPending,
    getInFlightCount: function () { return inFlightMeta; },
  };
}

var FIDELITY_COVER_CSS = [
  "#axo-fidelity-thumb-cover {",
  "  position: fixed;",
  "  top: 0;",
  "  left: 0;",
  "  right: 0;",
  "  bottom: 0;",
  "  z-index: 9990;",
  "  pointer-events: none;",
  "  background-color: #000000;",
  "  opacity: 1;",
  "  transition: opacity 220ms ease-out;",
  "}",
  "#axo-fidelity-thumb-cover img {",
  "  display: block;",
  "  width: 100%;",
  "  height: 100%;",
  "  object-fit: cover;",
  "}",
].join("\n");

export function createThumbnailCoverController(deps) {
  var d = deps || {};
  var doc = getDoc(d.document);
  var readCfg = d.configRead;
  var setTimer = typeof d.setTimeout === "function" ? d.setTimeout : setTimeout;
  var clearTimer = typeof d.clearTimeout === "function" ? d.clearTimeout : clearTimeout;
  var safetyTimeoutMs =
    typeof d.safetyTimeoutMs === "number" && d.safetyTimeoutMs > 0
      ? d.safetyTimeoutMs
      : SAFETY_TIMEOUT_MS;
  var fadeMs = typeof d.fadeMs === "number" && d.fadeMs >= 0 ? d.fadeMs : FADE_DURATION_MS;
  var thumbCache = d.thumbCache || prefetchedThumbnails;
  var getVideoFn = typeof d.getCurrentVideo === "function" ? d.getCurrentVideo : getCurrentVideo;

  var safetyTimerId = null;
  var fadeTimerId = null;
  var boundVideo = null;
  var onPlayingHandler = null;
  var onLoadedDataHandler = null;
  var dismissed = false;

  function clearTimers() {
    if (safetyTimerId !== null) {
      clearTimer(safetyTimerId);
      safetyTimerId = null;
    }
    if (fadeTimerId !== null) {
      clearTimer(fadeTimerId);
      fadeTimerId = null;
    }
  }

  function detachVideo() {
    if (boundVideo && typeof boundVideo.removeEventListener === "function") {
      if (onPlayingHandler) boundVideo.removeEventListener("playing", onPlayingHandler);
      if (onLoadedDataHandler) boundVideo.removeEventListener("loadeddata", onLoadedDataHandler);
    }
    boundVideo = null;
    onPlayingHandler = null;
    onLoadedDataHandler = null;
  }

  function removeCoverNode() {
    if (!doc || typeof doc.getElementById !== "function") return false;
    var el = doc.getElementById(THUMB_COVER_ID);
    if (el && el.parentNode && typeof el.parentNode.removeChild === "function") {
      el.parentNode.removeChild(el);
      return true;
    }
    return false;
  }

  function dismiss(immediate) {
    if (dismissed && !immediate) return false;
    dismissed = true;
    clearTimers();
    detachVideo();

    if (!doc || typeof doc.getElementById !== "function") return false;
    var el = doc.getElementById(THUMB_COVER_ID);
    if (!el) return false;

    if (immediate || fadeMs === 0) {
      return removeCoverNode();
    }

    if (el.style) el.style.opacity = "0";
    fadeTimerId = setTimer(function () {
      fadeTimerId = null;
      removeCoverNode();
    }, fadeMs);
    return true;
  }

  function mount(videoId, videoOverride) {
    dismiss(true);
    if (!videoId || !doc || !doc.body || !isThumbnailOverSpinnerAllowed(readCfg)) {
      return null;
    }

    dismissed = false;
    setStyle(FIDELITY_STYLE_ID, FIDELITY_COVER_CSS, doc);

    var cover = doc.createElement("div");
    cover.id = THUMB_COVER_ID;
    cover.className = "axo-fidelity-thumb-cover";
    if (cover.style) {
      cover.style.position = "fixed";
      cover.style.top = "0";
      cover.style.left = "0";
      cover.style.right = "0";
      cover.style.bottom = "0";
      cover.style.pointerEvents = "none";
      cover.style.opacity = "1";
    }
    if (typeof cover.setAttribute === "function") {
      cover.setAttribute("data-video-id", videoId);
      cover.setAttribute("aria-hidden", "true");
    }

    var img = doc.createElement("img");
    img.src =
      thumbCache.get(videoId) || ("https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg");
    img.alt = "";
    cover.appendChild(img);
    doc.body.appendChild(cover);

    var video = videoOverride !== undefined ? videoOverride : getVideoFn();
    if (video) {
      if (typeof video.readyState === "number" && video.readyState >= 2 && video.paused === false) {
        dismiss(false);
        return cover;
      }
      if (typeof video.addEventListener === "function") {
        boundVideo = video;
        onPlayingHandler = function () {
          if (typeof video.readyState !== "number" || video.readyState >= 2) {
            dismiss(false);
          }
        };
        onLoadedDataHandler = function () {
          if (typeof video.readyState === "number" && video.readyState >= 2) {
            dismiss(false);
          }
        };
        video.addEventListener("playing", onPlayingHandler);
        video.addEventListener("loadeddata", onLoadedDataHandler);
      }
    }

    // Hard safety timeout so cover can NEVER get stuck over a video.
    safetyTimerId = setTimer(function () {
      safetyTimerId = null;
      dismiss(false);
    }, safetyTimeoutMs);

    return cover;
  }

  function destroy() {
    dismiss(true);
    removeStyle(FIDELITY_STYLE_ID, doc);
  }

  return {
    mount: mount,
    dismiss: dismiss,
    destroy: destroy,
  };
}

function handleRouteSync() {
  if (!isFidelityModeActive()) {
    if (activeCoverController) activeCoverController.dismiss(true);
    return;
  }
  var videoId = extractWatchVideoId();
  if (videoId && isThumbnailOverSpinnerAllowed()) {
    if (!activeCoverController) activeCoverController = createThumbnailCoverController();
    activeCoverController.mount(videoId);
  } else if (activeCoverController) {
    activeCoverController.dismiss(true);
  }
}

export function initFidelityMode() {
  if (initialized) return;
  initialized = true;

  activeDwellController = createDwellPrefetcher();
  activeCoverController = createThumbnailCoverController();

  if (isFidelityModeActive()) {
    activeDwellController.start();
  }

  if (typeof subscribeRoute === "function") {
    unsubRoute = subscribeRoute(function () {
      handleRouteSync();
    });
  }

  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configListener = function (event) {
      var key = event && event.detail ? event.detail.key : "";
      if (
        key === "enableFidelityMode" ||
        key === "enableDwellPrefetch" ||
        key === "enableThumbnailOverSpinner" ||
        key === "performanceMode" ||
        key === "enablePerformanceMode" ||
        key === "enableLowMemoryMode"
      ) {
        if (isFidelityModeActive()) {
          if (activeDwellController) activeDwellController.start();
          handleRouteSync();
        } else {
          if (activeDwellController) activeDwellController.destroy();
          if (activeCoverController) activeCoverController.dismiss(true);
        }
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }

  handleRouteSync();
}

export function destroyFidelityMode() {
  initialized = false;
  if (activeDwellController) {
    activeDwellController.destroy();
    activeDwellController = null;
  }
  if (activeCoverController) {
    activeCoverController.destroy();
    activeCoverController = null;
  }
  if (typeof unsubRoute === "function") {
    try {
      unsubRoute();
    } catch (e) {}
    unsubRoute = null;
  }
  if (configListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }
  removeStyle(FIDELITY_STYLE_ID);
}

export var init = initFidelityMode;
export var destroy = destroyFidelityMode;
