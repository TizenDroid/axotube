/**
 * Return YouTube Dislike (RYD) for YouTube TV.
 *
 * Fetches dislike counts from returnyoutubedislikeapi.com using XMLHttpRequest
 * with a 5s native timeout (Chrome 38-47 safe, no AbortController required),
 * caches up to 100 entries in a bounded FIFO cache, formats compact counts
 * (1.2K, 3.4M, etc.), and updates the Dislike button label on the watch screen
 * cleanly without replacing the button or disrupting focus/navigation.
 */
import { configRead, configChangeEmitter } from "../config.js";
import { getJSON } from "../shared/getJSON.js";
import { requestJsonWithRetry } from "../shared/apiClient.js";
import { createBoundedCache } from "../shared/boundedCache.js";
import { watchVideoId, getCurrentVideoId } from "../shared/playerLifecycle.js";
import { subscribeDom } from "../shared/domBus.js";
import { scheduleTimeout } from "../shared/scheduler.js";

export const RYD_API_URL = "https://returnyoutubedislikeapi.com/votes?videoId=";
export const RYD_TIMEOUT_MS = 5000;
export const RYD_CACHE_MAX = 100;
export const RYD_CACHE_TTL_MS = 5 * 60 * 1000;

const ORIG_LABEL_ATTR = "data-axotube-ryd-orig";
const APPLIED_VIDEO_ATTR = "data-axotube-ryd-vid";
const RYD_BADGE_CLASS = "axo-ryd-count";

const DISLIKE_BUTTON_SELECTORS = [
  'ytlr-player-actions-container[idomkey="transport-controls"] yt-button-container[idomkey="dislike-button"]',
  'ytlr-player-actions-container[idomkey="transport-controls"] yt-icon-button[idomkey="dislike-button"]',
  'ytlr-player-actions-container[idomkey="transport-controls"] ytlr-toggle-button-renderer[idomkey*="dislike"]',
  'ytlr-player-actions-container[idomkey="transport-controls"] ytlr-button-renderer[idomkey*="dislike"]',
  'ytlr-player-actions-container[idomkey="transport-controls"] yt-button-container[role="button"][aria-label*="Dislike"]',
  'ytlr-player-actions-container[idomkey="transport-controls"] yt-button-container[role="button"][aria-label*="dislike"]',
  'ytlr-player-actions-container yt-button-container[idomkey="dislike-button"]',
  'ytlr-player-actions-container yt-icon-button[idomkey="dislike-button"]',
  'ytlr-player-actions-container ytlr-toggle-button-renderer[idomkey*="dislike"]',
  'ytlr-player-actions-container ytlr-button-renderer[idomkey*="dislike"]',
  'ytlr-player-actions-container [role="button"][aria-label*="Dislike"]',
  'ytlr-player-actions-container [role="button"][aria-label*="dislike"]',
  'yt-button-container[idomkey="dislike-button"]',
  'yt-icon-button[idomkey="dislike-button"]',
  '[idomkey="dislike-button"]',
  'ytlr-toggle-button-renderer[idomkey*="dislike"]',
  'ytlr-button-renderer[idomkey*="dislike"]',
  'ytlr-toggle-button-renderer[aria-label*="Dislike"]',
  'ytlr-toggle-button-renderer[aria-label*="dislike"]',
  'ytlr-button-renderer[aria-label*="Dislike"]',
  'ytlr-button-renderer[aria-label*="dislike"]',
  'yt-button-container[aria-label*="Dislike"]',
  'yt-button-container[aria-label*="dislike"]',
  'button[aria-label*="Dislike"]',
  'button[aria-label*="dislike"]',
  '[role="button"][aria-label*="Dislike"]',
  '[role="button"][aria-label*="dislike"]',
];

const LABEL_CHILD_SELECTORS = [
  '[idomkey="label"]',
  '[idomkey="text"]',
  "yt-formatted-string",
  ".ytLrButtonRendererLabel",
  "span",
];

const RETRY_DELAYS_MS = [0, 600, 1800];

const dislikeCache = createBoundedCache(RYD_CACHE_MAX);

let activeVideoId = null;
let activeCount = null;
let activeRequest = null;
let requestSeq = 0;
let retryTimers = [];
let domApplyFrame = null;
let domBusUnsub = null;
let initialized = false;
let configChangeListener = null;
let unwatchVideoId = null;

function clearDomApplyFrame() {
  if (domApplyFrame !== null) {
    if (typeof cancelAnimationFrame === "function") {
      try {
        cancelAnimationFrame(domApplyFrame);
      } catch (e) {}
    } else {
      clearTimeout(domApplyFrame);
    }
    domApplyFrame = null;
  }
}

function clearRetryTimers() {
  clearDomApplyFrame();
  for (let i = 0; i < retryTimers.length; i++) {
    if (typeof retryTimers[i] === "function") retryTimers[i]();
  }
  retryTimers = [];
}

function stopDomWatch() {
  if (typeof domBusUnsub === "function") {
    try {
      domBusUnsub();
    } catch (e) {}
    domBusUnsub = null;
  }
}

function startDomWatch(videoId, count, seq) {
  stopDomWatch();
  if (typeof subscribeDom !== "function") return;
  domBusUnsub = subscribeDom(
    function () {
      if (seq !== requestSeq || activeVideoId !== videoId || !configRead("enableReturnDislike")) {
        stopDomWatch();
        return;
      }
      runCoalescedDomApply(videoId, count, seq);
    },
    { debounceMs: 120 },
  );
}

function abortActiveRequest() {
  if (activeRequest) {
    try {
      activeRequest.abort();
    } catch (e) {}
    activeRequest = null;
  }
}

function requestRydUrl(videoId) {
  const url = RYD_API_URL + encodeURIComponent(videoId);
  if (typeof requestJsonWithRetry === "function") {
    return requestJsonWithRetry(url, {
      service: "ryd",
      timeoutMs: RYD_TIMEOUT_MS,
      maxRetries: 2,
      backoffMs: [400, 1000],
      requestKey: url,
    });
  }
  return getJSON(url, RYD_TIMEOUT_MS);
}

/**
 * Formats a dislike count compactly: 950 -> "950", 1200 -> "1.2K", 3400000 -> "3.4M".
 */
export function formatDislikeCount(count) {
  if (typeof count !== "number" || !isFinite(count) || count < 0) return "";
  if (count >= 999950000) {
    return (count / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
  }
  if (count >= 999950) {
    return (count / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  }
  if (count >= 1000) {
    return (count / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
  }
  return String(Math.round(count));
}

export function getCachedVoteData(videoId, now) {
  if (!videoId) return undefined;
  const entry = dislikeCache.get(videoId);
  if (!entry) return undefined;
  const ts = typeof now === "number" ? now : Date.now();
  if (ts - entry.ts > RYD_CACHE_TTL_MS) {
    dislikeCache.delete(videoId);
    return undefined;
  }
  return {
    likes: typeof entry.likes === "number" && isFinite(entry.likes) ? entry.likes : null,
    dislikes: entry.dislikes,
    rating: typeof entry.rating === "number" && isFinite(entry.rating) ? entry.rating : null,
  };
}

export function getCachedDislikeCount(videoId, now) {
  const data = getCachedVoteData(videoId, now);
  return data ? data.dislikes : undefined;
}

export function setCachedVoteData(videoId, data, now) {
  if (!videoId || !data || typeof data.dislikes !== "number" || !isFinite(data.dislikes)) return;
  dislikeCache.set(videoId, {
    likes: typeof data.likes === "number" && isFinite(data.likes) ? data.likes : null,
    dislikes: data.dislikes,
    rating: typeof data.rating === "number" && isFinite(data.rating) ? data.rating : null,
    ts: typeof now === "number" ? now : Date.now(),
  });
}

export function setCachedDislikeCount(videoId, dislikes, now) {
  if (!videoId || typeof dislikes !== "number" || !isFinite(dislikes)) return;
  const prev = dislikeCache.get(videoId);
  dislikeCache.set(videoId, {
    likes: prev && typeof prev.likes === "number" ? prev.likes : null,
    dislikes: dislikes,
    rating: prev && typeof prev.rating === "number" ? prev.rating : null,
    ts: typeof now === "number" ? now : Date.now(),
  });
}

export function clearDislikeCache() {
  dislikeCache.clear();
}

function isOuterLikeDislikeContainer(el) {
  if (!el) return false;
  var tag = typeof el.tagName === "string" ? el.tagName.toLowerCase() : "";
  if (tag === "yt-focus-container") return true;
  if (typeof el.getAttribute === "function") {
    var key = el.getAttribute("idomkey");
    if (key === "like-dislike-container") return true;
  }
  return false;
}

function isDislikeCandidate(el) {
  if (!el || typeof el.getAttribute !== "function") return false;
  if (isOuterLikeDislikeContainer(el)) return false;
  var attrs = ["aria-label", "idomkey", "title", "data-icon", "icon"];
  for (var i = 0; i < attrs.length; i++) {
    var val = el.getAttribute(attrs[i]);
    if (typeof val === "string" && val.toLowerCase().indexOf("dislike") !== -1) {
      return true;
    }
  }
  var txt = typeof el.textContent === "string" ? el.textContent.trim().toLowerCase() : "";
  if (txt === "dislike") return true;
  if (typeof el.querySelector === "function") {
    try {
      if (el.querySelector('[idomkey="dislike-button"], [aria-label*="Dislike"], [aria-label*="dislike"]')) {
        return true;
      }
    } catch (e) {}
  }
  return false;
}

function findDislikeButton(doc) {
  if (!doc || typeof doc.querySelector !== "function") return null;
  for (let i = 0; i < DISLIKE_BUTTON_SELECTORS.length; i++) {
    try {
      const el = doc.querySelector(DISLIKE_BUTTON_SELECTORS[i]);
      if (el && !isOuterLikeDislikeContainer(el)) return el;
    } catch (e) {}
  }
  if (typeof doc.querySelectorAll === "function") {
    try {
      const candidates = doc.querySelectorAll(
        'ytlr-player-actions-container ytlr-button-renderer, ytlr-player-actions-container ytlr-toggle-button-renderer, ytlr-player-actions-container yt-button-container[role="button"], ytlr-player-actions-container [role="button"]'
      );
      for (let j = 0; j < candidates.length; j++) {
        if (isDislikeCandidate(candidates[j])) return candidates[j];
      }
    } catch (e) {}
  }
  return null;
}

function isInjectedBadge(el) {
  if (!el) return false;
  if (el.classList && typeof el.classList.contains === "function") {
    if (el.classList.contains(RYD_BADGE_CLASS)) return true;
  }
  if (typeof el.className === "string" && el.className.indexOf(RYD_BADGE_CLASS) !== -1) {
    return true;
  }
  return false;
}

function findLabelTarget(button) {
  if (!button) return null;
  if (typeof button.querySelector === "function") {
    for (let i = 0; i < LABEL_CHILD_SELECTORS.length; i++) {
      const child = button.querySelector(LABEL_CHILD_SELECTORS[i]);
      if (child && !isInjectedBadge(child)) return child;
    }
  }
  return null;
}

function ensureInjectedBadge(button, doc) {
  if (!button) return null;
  if (typeof button.querySelector === "function") {
    const existing = button.querySelector("." + RYD_BADGE_CLASS);
    if (existing) return existing;
  }
  if (!doc || typeof doc.createElement !== "function" || typeof button.appendChild !== "function") {
    return null;
  }
  const span = doc.createElement("span");
  span.className = RYD_BADGE_CLASS;
  if (span.style) {
    span.style.marginLeft = "6px";
    span.style.fontSize = "0.9em";
    span.style.lineHeight = "1";
    span.style.verticalAlign = "middle";
    span.style.whiteSpace = "nowrap";
    span.style.pointerEvents = "none";
  }
  button.appendChild(span);
  return span;
}

/**
 * Updates the watch-screen Dislike button label in place without replacing the
 * button element or changing focus/tabindex. For icon-only 2026 Leanback
 * buttons, appends a clean <span class="axo-ryd-count"> without clobbering
 * the icon SVG. Returns true if updated.
 */
export function applyDislikeCountToDom(count, videoId, docOverride) {
  const doc = docOverride || (typeof document !== "undefined" ? document : null);
  const formatted = formatDislikeCount(count);
  if (!doc || !formatted) return false;

  const button = findDislikeButton(doc);
  if (!button) return false;

  const nativeLabel = findLabelTarget(button);
  if (nativeLabel) {
    if (
      typeof nativeLabel.getAttribute === "function" &&
      nativeLabel.getAttribute(ORIG_LABEL_ATTR) === null
    ) {
      const orig = typeof nativeLabel.textContent === "string" ? nativeLabel.textContent : "";
      if (typeof nativeLabel.setAttribute === "function") {
        nativeLabel.setAttribute(ORIG_LABEL_ATTR, orig);
      }
    }
    if (nativeLabel.textContent !== formatted) {
      nativeLabel.textContent = formatted;
    }
    if (typeof nativeLabel.setAttribute === "function" && videoId) {
      nativeLabel.setAttribute(APPLIED_VIDEO_ATTR, videoId);
    }
    return true;
  }

  // Icon-only 2026 Leanback dislike-button: inject/update a sibling span inside button.
  const badge = ensureInjectedBadge(button, doc);
  if (!badge) return false;
  if (badge.textContent !== formatted) {
    badge.textContent = formatted;
  }
  if (typeof badge.setAttribute === "function" && videoId) {
    badge.setAttribute(APPLIED_VIDEO_ATTR, videoId);
  }
  return true;
}

/**
 * Restores any Dislike button label modified by RYD and removes injected badges.
 */
export function clearDislikeDisplay(docOverride) {
  const doc = docOverride || (typeof document !== "undefined" ? document : null);
  if (!doc || typeof doc.querySelectorAll !== "function") return;
  const injected = doc.querySelectorAll("." + RYD_BADGE_CLASS);
  for (let b = 0; b < injected.length; b++) {
    const badge = injected[b];
    if (badge && badge.parentNode && typeof badge.parentNode.removeChild === "function") {
      try {
        badge.parentNode.removeChild(badge);
      } catch (e) {}
    }
  }
  const modified = doc.querySelectorAll("[" + ORIG_LABEL_ATTR + "]");
  for (let i = 0; i < modified.length; i++) {
    const el = modified[i];
    const orig = typeof el.getAttribute === "function" ? el.getAttribute(ORIG_LABEL_ATTR) : "";
    el.textContent = orig || "";
    if (typeof el.removeAttribute === "function") {
      el.removeAttribute(ORIG_LABEL_ATTR);
      el.removeAttribute(APPLIED_VIDEO_ATTR);
    }
  }
}

function runCoalescedDomApply(videoId, count, seq) {
  if (seq !== requestSeq || activeVideoId !== videoId || !configRead("enableReturnDislike")) return;
  if (domApplyFrame !== null) return;
  const exec = function () {
    domApplyFrame = null;
    if (seq !== requestSeq || activeVideoId !== videoId || !configRead("enableReturnDislike")) return;
    if (applyDislikeCountToDom(count, videoId)) clearRetryTimers();
  };
  if (typeof requestAnimationFrame === "function") {
    domApplyFrame = requestAnimationFrame(exec);
  } else {
    exec();
  }
}

function scheduleDomApply(videoId, count, seq) {
  clearRetryTimers();
  startDomWatch(videoId, count, seq);
  for (let i = 0; i < RETRY_DELAYS_MS.length; i++) {
    const delay = RETRY_DELAYS_MS[i];
    if (delay === 0) {
      if (applyDislikeCountToDom(count, videoId)) return;
    } else {
      retryTimers.push(
        scheduleTimeout(() => {
          runCoalescedDomApply(videoId, count, seq);
        }, delay),
      );
    }
  }
}

/**
 * Fetches full vote data ({ likes, dislikes, rating }) for `videoId` (using
 * bounded cache when fresh). Resolves to object or null on failure.
 */
export function fetchVoteData(videoId, options) {
  const opts = options || {};
  if (!videoId || (!opts.ignoreConfig && !configRead("enableReturnDislike"))) {
    return Promise.resolve(null);
  }
  const cached = getCachedVoteData(videoId);
  if (cached !== undefined) {
    return Promise.resolve(cached);
  }

  const req = requestRydUrl(videoId);
  if (opts.trackActive) activeRequest = req;
  return req.promise
    .then((data) => {
      if (opts.trackActive && activeRequest === req) activeRequest = null;
      if (!data || typeof data.dislikes !== "number" || !isFinite(data.dislikes)) {
        return null;
      }
      const voteData = {
        likes: typeof data.likes === "number" && isFinite(data.likes) ? data.likes : null,
        dislikes: data.dislikes,
        rating: typeof data.rating === "number" && isFinite(data.rating) ? data.rating : null,
      };
      setCachedVoteData(videoId, voteData);
      return voteData;
    })
    .catch(() => {
      if (opts.trackActive && activeRequest === req) activeRequest = null;
      return null;
    });
}

/**
 * Fetches dislike count for `videoId` (using bounded cache when fresh).
 * Resolves to a number, or null on failure/timeout/disabled.
 */
export function fetchDislikes(videoId) {
  return fetchVoteData(videoId, { trackActive: true }).then((voteData) => {
    return voteData ? voteData.dislikes : null;
  });
}

/**
 * Lightweight background prefetch for D-pad focus dwell: populates the bounded
 * RYD cache without disturbing the currently playing watch request or DOM.
 */
export function prefetchReturnDislike(videoId) {
  if (!videoId || !configRead("enableReturnDislike")) {
    return Promise.resolve(null);
  }
  const cached = getCachedVoteData(videoId);
  if (cached !== undefined) {
    return Promise.resolve(cached);
  }
  return fetchVoteData(videoId, { trackActive: false });
}

export function syncReturnDislike(videoId) {
  const seq = ++requestSeq;
  clearRetryTimers();
  stopDomWatch();
  abortActiveRequest();
  clearDislikeDisplay();

  activeVideoId = videoId || null;
  activeCount = null;

  if (!configRead("enableReturnDislike") || !videoId) {
    return;
  }

  fetchDislikes(videoId).then((count) => {
    if (seq !== requestSeq || activeVideoId !== videoId || !configRead("enableReturnDislike")) return;
    if (count === null) return;
    activeCount = count;
    scheduleDomApply(videoId, count, seq);
  });
}

export function initReturnDislike() {
  if (!activeVideoId && typeof getCurrentVideoId === "function") {
    activeVideoId = getCurrentVideoId() || null;
  }
  if (!unwatchVideoId && typeof watchVideoId === "function") {
    unwatchVideoId = watchVideoId((videoId) => {
      activeVideoId = videoId || null;
      if (initialized) syncReturnDislike(videoId);
    });
  }
  if (initialized) {
    if (activeVideoId) syncReturnDislike(activeVideoId);
    return;
  }
  initialized = true;
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configChangeListener = (event) => {
      if (!event || !event.detail || event.detail.key !== "enableReturnDislike") return;
      if (!configRead("enableReturnDislike")) {
        requestSeq++;
        clearRetryTimers();
        stopDomWatch();
        abortActiveRequest();
        activeCount = null;
        clearDislikeDisplay();
      } else {
        const vid = activeVideoId || (typeof getCurrentVideoId === "function" ? getCurrentVideoId() : null);
        if (vid) syncReturnDislike(vid);
      }
    };
    configChangeEmitter.addEventListener("configChange", configChangeListener);
  }
  if (activeVideoId) syncReturnDislike(activeVideoId);
}

export function destroyReturnDislike() {
  initialized = false;
  requestSeq++;
  clearRetryTimers();
  stopDomWatch();
  abortActiveRequest();
  activeCount = null;
  clearDislikeDisplay();
  if (typeof unwatchVideoId === "function") {
    try { unwatchVideoId(); } catch (e) {}
    unwatchVideoId = null;
  }
  if (configChangeListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", configChangeListener);
    configChangeListener = null;
  }
}

export const destroy = destroyReturnDislike;
