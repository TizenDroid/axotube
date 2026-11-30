// D-Pad Focus Prefetch for SponsorBlock & Return YouTube Dislike (RYD).
//
// When D-pad focus rests on a video tile for >= 400ms (and Performance Mode is
// off), extracts the tile's videoId and asynchronously prefetches SponsorBlock
// segments and RYD vote counts into their bounded caches so opening the video
// renders the segment bar and dislike count at 0ms latency.
//
// Fast scrolling cancels the pending dwell timer immediately, firing zero extra
// network requests. Automatically pauses when `enablePerformanceMode` is on.
import { configChangeEmitter } from "../config.js";
import { isPerformanceMode } from "../shared/performanceMode.js";
import { extractVideoIdFromThumbnailUrl } from "../shared/hqThumbnails.js";
import { prefetchSponsorBlock } from "./sponsorblock.js";
import { prefetchReturnDislike } from "./returnDislike.js";

export const FOCUS_DWELL_MS = 400;

const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

function validVideoId(id) {
  return typeof id === "string" && VIDEO_ID_RE.test(id) ? id : null;
}

export function extractVideoIdFromTile(container) {
  if (!container) return null;

  if (typeof container.getAttribute === "function") {
    const direct =
      container.getAttribute("data-video-id") ||
      container.getAttribute("video-id") ||
      container.getAttribute("content-id");
    const validDirect = validVideoId(direct);
    if (validDirect) return validDirect;
  }

  const root = container.shadowRoot || container;

  // Check <img> thumbnail URLs first.
  const img = root.querySelector ? root.querySelector("img") : null;
  if (img && img.src) {
    const fromImg = extractVideoIdFromThumbnailUrl(img.src);
    if (fromImg) return fromImg;
  }
  if (!img && root !== container && container.querySelector) {
    const lightImg = container.querySelector("img");
    if (lightImg && lightImg.src) {
      const fromLight = extractVideoIdFromThumbnailUrl(lightImg.src);
      if (fromLight) return fromLight;
    }
  }

  // Check background-image styles on container or descendants.
  if (container.style && container.style.backgroundImage) {
    const bgMatch = container.style.backgroundImage.match(/url\(['"]?(.*?)['"]?\)/);
    if (bgMatch && bgMatch[1]) {
      const fromSelfBg = extractVideoIdFromThumbnailUrl(bgMatch[1]);
      if (fromSelfBg) return fromSelfBg;
    }
  }

  const bgNodes = root.querySelectorAll
    ? root.querySelectorAll('[style*="background-image"]')
    : container.querySelectorAll
      ? container.querySelectorAll('[style*="background-image"]')
      : [];
  for (let i = 0; i < bgNodes.length; i++) {
    const style = bgNodes[i] && bgNodes[i].style;
    if (!style || !style.backgroundImage) continue;
    const m = style.backgroundImage.match(/url\(['"]?(.*?)['"]?\)/);
    if (m && m[1]) {
      const fromBg = extractVideoIdFromThumbnailUrl(m[1]);
      if (fromBg) return fromBg;
    }
  }

  // Fallback: watch link inside the tile.
  const link = root.querySelector ? root.querySelector('a[href*="v="]') : null;
  if (link && link.href) {
    const hrefMatch = /[?&]v=([a-zA-Z0-9_-]{11})/.exec(link.href);
    if (hrefMatch) return hrefMatch[1];
  }

  return null;
}

export function createFocusPrefetcher(deps) {
  const d = deps || {};
  const doc = d.document || (typeof document !== "undefined" ? document : null);
  const perfCheck = typeof d.isPerformanceMode === "function" ? d.isPerformanceMode : isPerformanceMode;
  const doSponsorBlock =
    typeof d.prefetchSponsorBlock === "function" ? d.prefetchSponsorBlock : prefetchSponsorBlock;
  const doReturnDislike =
    typeof d.prefetchReturnDislike === "function" ? d.prefetchReturnDislike : prefetchReturnDislike;
  const dwellMs = typeof d.dwellMs === "number" && d.dwellMs >= 0 ? d.dwellMs : FOCUS_DWELL_MS;

  let dwellTimer = null;
  let pendingTarget = null;
  let lastPrefetchedId = null;
  let observer = null;
  let pendingMutations = null;
  let pendingFrame = null;
  let active = false;

  function cancelPending() {
    if (dwellTimer !== null) {
      clearTimeout(dwellTimer);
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
    const zylon = typeof doc.querySelector === "function" ? doc.querySelector(".zylon-focus") : null;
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

  function scheduleForTarget(target) {
    cancelPending();
    if (!active || perfCheck()) return;
    if (!target) return;
    pendingTarget = target;
    dwellTimer = setTimeout(function () {
      dwellTimer = null;
      const el = pendingTarget;
      pendingTarget = null;
      if (!active || perfCheck()) return;
      if (!isStillFocused(el)) return;
      const videoId = extractVideoIdFromTile(el);
      if (!videoId || videoId === lastPrefetchedId) return;
      lastPrefetchedId = videoId;
      try {
        doSponsorBlock(videoId);
      } catch (e) {}
      try {
        doReturnDislike(videoId);
      } catch (e) {}
    }, dwellMs);
  }

  function onFocusIn(event) {
    if (!active || perfCheck()) {
      cancelPending();
      return;
    }
    const target = event && event.target;
    if (!target) {
      cancelPending();
      return;
    }
    let tile = null;
    if (typeof target.closest === "function") {
      tile = target.closest("ytlr-tile-renderer, .zylon-focus");
    } else {
      for (let node = target; node && node !== doc; node = node.parentNode) {
        const tag = node.tagName ? String(node.tagName).toLowerCase() : "";
        if (tag === "ytlr-tile-renderer" || (node.classList && node.classList.contains("zylon-focus"))) {
          tile = node;
          break;
        }
      }
    }
    tile = tile || target;
    scheduleForTarget(tile);
  }

  function processMutations(mutations) {
    if (!active || perfCheck()) return;
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (m.type === "attributes" && m.attributeName === "class") {
        const el = m.target;
        if (el && el.classList && el.classList.contains("zylon-focus")) {
          scheduleForTarget(el);
        }
      }
    }
  }

  function start() {
    if (active || perfCheck() || !doc) return;
    active = true;
    if (typeof doc.addEventListener === "function") {
      doc.addEventListener("focusin", onFocusIn, true);
    }
    if (typeof MutationObserver === "function") {
      const container = (doc.getElementById && doc.getElementById("container")) || doc.body;
      if (container) {
        observer = new MutationObserver(function (mutations) {
          pendingMutations = pendingMutations ? pendingMutations.concat(mutations) : mutations;
          if (pendingFrame !== null) return;
          const flush = function () {
            pendingFrame = null;
            const batch = pendingMutations || [];
            pendingMutations = null;
            processMutations(batch);
          };
          if (typeof requestAnimationFrame === "function") {
            pendingFrame = requestAnimationFrame(flush);
          } else {
            flush();
          }
        });
        observer.observe(container, {
          subtree: true,
          attributes: true,
          attributeFilter: ["class"],
        });
      }
    }
  }

  function stop() {
    active = false;
    cancelPending();
    if (doc && typeof doc.removeEventListener === "function") {
      doc.removeEventListener("focusin", onFocusIn, true);
    }
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (pendingFrame !== null) {
      if (typeof cancelAnimationFrame === "function") {
        try {
          cancelAnimationFrame(pendingFrame);
        } catch (e) {}
      }
      pendingFrame = null;
    }
    pendingMutations = null;
  }

  function syncWithConfig() {
    if (perfCheck()) stop();
    else start();
  }

  return {
    start,
    stop,
    syncWithConfig,
    scheduleForTarget,
    cancelPending,
    isActive() {
      return active;
    },
  };
}

let activePrefetcher = null;
let bootDelayTimer = null;
let domReadyListener = null;
let configChangeListener = null;

export function initFocusPrefetch() {
  if (activePrefetcher) {
    activePrefetcher.syncWithConfig();
    return activePrefetcher;
  }
  activePrefetcher = createFocusPrefetcher();
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configChangeListener = function (event) {
      if (event && event.detail && event.detail.key === "enablePerformanceMode") {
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
    clearTimeout(bootDelayTimer);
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

export const destroy = destroyFocusPrefetch;

if (typeof document !== "undefined" && (typeof window === "undefined" || !window.__AXOTUBE_REGISTRY_MANAGED__)) {
  if (document.readyState === "loading") {
    domReadyListener = function () {
      domReadyListener = null;
      bootDelayTimer = setTimeout(initFocusPrefetch, 1000);
    };
    document.addEventListener("DOMContentLoaded", domReadyListener);
  } else {
    bootDelayTimer = setTimeout(initFocusPrefetch, 1000);
  }
}
