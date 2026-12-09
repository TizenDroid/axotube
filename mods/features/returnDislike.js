/**
 * Return YouTube Dislike (RYD) for YouTube TV.
 *
 * Fetches dislike counts from returnyoutubedislikeapi.com using XMLHttpRequest
 * with a 5s native timeout (Chrome 38-47 safe, no AbortController required),
 * caches up to 100 entries in a bounded FIFO cache, formats compact counts
 * (1.2K, 3.4M, etc.), patches InnerTube /next dislike button tooltips when
 * cached, and updates the native Dislike label or focused tooltip pill in place
 * without mutating button children or disrupting focus/navigation.
 */
import { configRead, configChangeEmitter } from "../config.js";
import { getJSON } from "../shared/getJSON.js";
import { requestJsonWithRetry } from "../shared/apiClient.js";
import { createBoundedCache } from "../shared/boundedCache.js";
import { watchVideoId, getCurrentVideoId } from "../shared/playerLifecycle.js";
import { subscribeDom } from "../shared/domBus.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { registerResponseHook } from "../shared/responsePipeline.js";

export const RYD_API_URL = "https://returnyoutubedislikeapi.com/votes?videoId=";
export const RYD_TIMEOUT_MS = 5000;
export const RYD_CACHE_MAX = 100;
export const RYD_CACHE_TTL_MS = 5 * 60 * 1000;

const ORIG_LABEL_ATTR = "data-axotube-ryd-orig";
const ORIG_ARIA_ATTR = "data-axotube-ryd-orig-aria";
const ORIG_TITLE_ATTR = "data-axotube-ryd-orig-title";
const APPLIED_VIDEO_ATTR = "data-axotube-ryd-vid";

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

const TOOLTIP_SELECTORS = [
  'ytlr-tooltip',
  'yt-tooltip-renderer',
  '[idomkey="tooltip"]',
  '[idomkey*="tooltip"]',
  '[role="tooltip"]',
  '.ytLrTooltipRenderer',
  'ytlr-player-actions-container [class*="tooltip"]',
  'ytlr-player-actions-container [class*="Tooltip"]',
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
let focusWatchCleanup = null;
let responseHookRegistered = false;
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
  if (typeof focusWatchCleanup === "function") {
    try {
      focusWatchCleanup();
    } catch (e) {}
    focusWatchCleanup = null;
  }
}

function startDomWatch(videoId, count, seq) {
  stopDomWatch();
  const trigger = function () {
    if (seq !== requestSeq || activeVideoId !== videoId || !configRead("enableReturnDislike")) {
      stopDomWatch();
      return;
    }
    runCoalescedDomApply(videoId, count, seq);
  };
  if (typeof subscribeDom === "function") {
    domBusUnsub = subscribeDom(trigger, { debounceMs: 120 });
  }
  if (typeof document !== "undefined" && document && typeof document.addEventListener === "function") {
    const onFocusOrKey = function () {
      trigger();
    };
    try {
      document.addEventListener("focusin", onFocusOrKey, true);
      document.addEventListener("keyup", onFocusOrKey, true);
      focusWatchCleanup = function () {
        try { document.removeEventListener("focusin", onFocusOrKey, true); } catch (e) {}
        try { document.removeEventListener("keyup", onFocusOrKey, true); } catch (e) {}
      };
    } catch (e) {}
  }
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

function extractResponseText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node.simpleText === "string") return node.simpleText;
  if (Array.isArray(node.runs)) {
    let out = "";
    for (let i = 0; i < node.runs.length; i++) {
      if (node.runs[i] && typeof node.runs[i].text === "string") {
        out += node.runs[i].text;
      }
    }
    return out;
  }
  return "";
}

function isDislikeRenderer(obj) {
  if (!obj || typeof obj !== "object") return false;
  const iconType =
    (obj.defaultIcon && obj.defaultIcon.iconType) ||
    (obj.icon && obj.icon.iconType) ||
    (obj.toggledIcon && obj.toggledIcon.iconType) ||
    "";
  if (typeof iconType === "string" && iconType.toUpperCase().indexOf("DISLIKE") !== -1) {
    return true;
  }
  const epStatus =
    (obj.defaultServiceEndpoint && obj.defaultServiceEndpoint.likeEndpoint && obj.defaultServiceEndpoint.likeEndpoint.status) ||
    (obj.serviceEndpoint && obj.serviceEndpoint.likeEndpoint && obj.serviceEndpoint.likeEndpoint.status) ||
    "";
  if (epStatus === "DISLIKE") return true;
  if (typeof obj.targetId === "string" && obj.targetId.toLowerCase().indexOf("dislike") !== -1) {
    return true;
  }
  const tooltipText = extractResponseText(obj.tooltip || obj.defaultTooltip).trim().toLowerCase();
  if (tooltipText === "dislike" || tooltipText === "i dislike this") return true;
  const a11y =
    (obj.accessibilityData && obj.accessibilityData.accessibilityData && obj.accessibilityData.accessibilityData.label) ||
    (obj.accessibilityData && obj.accessibilityData.label) ||
    (obj.accessibility && obj.accessibility.label) ||
    "";
  if (typeof a11y === "string" && a11y.toLowerCase().indexOf("dislike") !== -1) {
    return true;
  }
  return false;
}

function setTextField(obj, key, formatted) {
  if (!obj || typeof obj !== "object") return;
  const existing = obj[key];
  if (typeof existing === "string") {
    obj[key] = formatted;
  } else if (existing && typeof existing === "object") {
    obj[key] = { simpleText: formatted };
  }
}

function patchDislikeButtonRenderer(renderer, formatted) {
  if (!renderer || typeof renderer !== "object") return false;
  if (typeof renderer.tooltip === "string" || renderer.tooltip === undefined) {
    renderer.tooltip = formatted;
  } else if (typeof renderer.tooltip === "object" && renderer.tooltip !== null) {
    renderer.tooltip = { simpleText: formatted };
  }
  if (renderer.defaultTooltip !== undefined) setTextField(renderer, "defaultTooltip", formatted);
  if (renderer.toggledTooltip !== undefined) setTextField(renderer, "toggledTooltip", formatted);
  if (renderer.defaultText !== undefined) {
    setTextField(renderer, "defaultText", formatted);
  } else if (renderer.defaultIcon) {
    renderer.defaultText = { simpleText: formatted };
  }
  if (renderer.toggledText !== undefined) {
    setTextField(renderer, "toggledText", formatted);
  } else if (renderer.toggledIcon) {
    renderer.toggledText = { simpleText: formatted };
  }
  if (renderer.text !== undefined) setTextField(renderer, "text", formatted);
  if (renderer.title !== undefined) setTextField(renderer, "title", formatted);
  if (renderer.accessibilityData && renderer.accessibilityData.accessibilityData && typeof renderer.accessibilityData.accessibilityData.label === "string") {
    renderer.accessibilityData.accessibilityData.label = "Dislike (" + formatted + ")";
  } else if (renderer.accessibilityData && typeof renderer.accessibilityData.label === "string") {
    renderer.accessibilityData.label = "Dislike (" + formatted + ")";
  }
  return true;
}

/**
 * Patches dislike button tooltip and label fields inside an InnerTube /next
 * response object so YouTube TV renders the cached dislike count natively.
 * Returns the number of dislike button objects patched.
 */
export function patchDislikeCountInResponse(response, count, videoId) {
  if (!response || typeof response !== "object") return 0;
  const formatted = formatDislikeCount(count);
  if (!formatted) return 0;
  if (videoId) {
    const respVid =
      (response.currentVideoEndpoint && response.currentVideoEndpoint.watchEndpoint && response.currentVideoEndpoint.watchEndpoint.videoId) ||
      (response.videoDetails && response.videoDetails.videoId) ||
      null;
    if (respVid && respVid !== videoId) return 0;
  }

  let patched = 0;
  const stack = [response];
  let steps = 0;

  while (stack.length > 0 && steps < 10000) {
    steps++;
    const cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;

    if (cur.toggleButtonRenderer && isDislikeRenderer(cur.toggleButtonRenderer)) {
      if (patchDislikeButtonRenderer(cur.toggleButtonRenderer, formatted)) patched++;
      continue;
    }
    if (cur.buttonRenderer && isDislikeRenderer(cur.buttonRenderer)) {
      if (patchDislikeButtonRenderer(cur.buttonRenderer, formatted)) patched++;
      continue;
    }
    if (cur.dislikeButtonViewModel && typeof cur.dislikeButtonViewModel === "object") {
      const tbvm =
        cur.dislikeButtonViewModel.toggleButtonViewModel &&
        cur.dislikeButtonViewModel.toggleButtonViewModel.toggleButtonViewModel;
      if (tbvm && typeof tbvm === "object") {
        const defVm = tbvm.defaultButtonViewModel && tbvm.defaultButtonViewModel.buttonViewModel;
        const togVm = tbvm.toggledButtonViewModel && tbvm.toggledButtonViewModel.buttonViewModel;
        if (defVm && typeof defVm === "object") {
          defVm.title = formatted;
          defVm.tooltip = formatted;
          patched++;
        }
        if (togVm && typeof togVm === "object") {
          togVm.title = formatted;
          togVm.tooltip = formatted;
        }
      }
      continue;
    }

    if (Array.isArray(cur)) {
      for (let i = cur.length - 1; i >= 0; i--) {
        if (cur[i] && typeof cur[i] === "object") stack.push(cur[i]);
      }
    } else {
      const keys = Object.keys(cur);
      for (let k = 0; k < keys.length; k++) {
        const key = keys[k];
        if (key === "streamingData" || key === "responseContext" || key === "trackingParams") continue;
        const child = cur[key];
        if (child && typeof child === "object") stack.push(child);
      }
    }
  }

  return patched;
}

function ensureResponseHook() {
  if (responseHookRegistered) return;
  responseHookRegistered = true;
  if (typeof registerResponseHook === "function") {
    registerResponseHook(
      function returnDislikeResponseHook(r) {
        if (!r || typeof r !== "object" || !configRead("enableReturnDislike")) return;
        const vid =
          (r.currentVideoEndpoint && r.currentVideoEndpoint.watchEndpoint && r.currentVideoEndpoint.watchEndpoint.videoId) ||
          (r.videoDetails && r.videoDetails.videoId) ||
          activeVideoId ||
          null;
        if (!vid) return;
        const cached = getCachedDislikeCount(vid);
        if (typeof cached === "number") {
          patchDislikeCountInResponse(r, cached, vid);
        }
      },
      { name: "returnDislike", priority: 30 },
    );
  }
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

function findLabelTarget(button) {
  if (!button) return null;
  if (typeof button.querySelector === "function") {
    for (let i = 0; i < LABEL_CHILD_SELECTORS.length; i++) {
      const child = button.querySelector(LABEL_CHILD_SELECTORS[i]);
      if (child) return child;
    }
  }
  return null;
}

function isButtonFocused(button, doc) {
  if (!button) return false;
  if (button.classList && typeof button.classList.contains === "function") {
    if (button.classList.contains("zylon-focus") || button.classList.contains("focused")) {
      return true;
    }
  }
  if (typeof button.className === "string") {
    const cls = " " + button.className + " ";
    if (cls.indexOf(" zylon-focus ") !== -1 || cls.indexOf(" focused ") !== -1) {
      return true;
    }
  }
  if (typeof button.getAttribute === "function") {
    const classAttr = button.getAttribute("class");
    if (typeof classAttr === "string") {
      const padded = " " + classAttr + " ";
      if (padded.indexOf(" zylon-focus ") !== -1 || padded.indexOf(" focused ") !== -1) {
        return true;
      }
    }
    if (button.getAttribute("aria-selected") === "true") return true;
  }
  if (doc && doc.activeElement) {
    if (doc.activeElement === button) return true;
    if (typeof button.contains === "function") {
      try {
        if (button.contains(doc.activeElement)) return true;
      } catch (e) {}
    }
  }
  return false;
}

function findDeepestTextLeaf(el) {
  if (!el) return null;
  if (typeof el.querySelector === "function") {
    for (let i = 0; i < LABEL_CHILD_SELECTORS.length; i++) {
      try {
        const inner = el.querySelector(LABEL_CHILD_SELECTORS[i]);
        if (inner && typeof inner.textContent === "string" && inner.textContent.trim()) {
          return inner;
        }
      } catch (e) {}
    }
  }
  return el;
}

function isDislikeTooltipLeaf(leaf) {
  if (!leaf || typeof leaf.textContent !== "string") return false;
  const txt = leaf.textContent.trim().toLowerCase();
  if (txt === "dislike") return true;
  if (typeof leaf.getAttribute === "function") {
    const orig = leaf.getAttribute(ORIG_LABEL_ATTR);
    if (typeof orig === "string" && orig.trim().toLowerCase() === "dislike") {
      return true;
    }
  }
  return false;
}

function findDislikeTooltipLeaf(button, doc) {
  if (!doc) return null;
  const focused = isButtonFocused(button, doc);

  // 1. Check sibling/parent tooltip nodes directly adjacent to the dislike button
  if (button && button.parentElement && typeof button.parentElement.querySelectorAll === "function") {
    for (let i = 0; i < TOOLTIP_SELECTORS.length; i++) {
      try {
        const nodes = button.parentElement.querySelectorAll(TOOLTIP_SELECTORS[i]);
        for (let j = 0; j < nodes.length; j++) {
          const leaf = findDeepestTextLeaf(nodes[j]);
          if (leaf && isDislikeTooltipLeaf(leaf)) return leaf;
        }
      } catch (e) {}
    }
  }

  // 2. When the dislike button is focused, check document-level native tooltip pills
  if (focused && typeof doc.querySelectorAll === "function") {
    for (let i = 0; i < TOOLTIP_SELECTORS.length; i++) {
      try {
        const nodes = doc.querySelectorAll(TOOLTIP_SELECTORS[i]);
        for (let j = 0; j < nodes.length; j++) {
          const leaf = findDeepestTextLeaf(nodes[j]);
          if (leaf && isDislikeTooltipLeaf(leaf)) return leaf;
        }
      } catch (e) {}
    }
  }

  return null;
}

function updateTextLeaf(leaf, formatted, videoId) {
  if (!leaf) return false;
  if (
    typeof leaf.getAttribute === "function" &&
    leaf.getAttribute(ORIG_LABEL_ATTR) === null
  ) {
    const orig = typeof leaf.textContent === "string" ? leaf.textContent : "";
    if (typeof leaf.setAttribute === "function") {
      leaf.setAttribute(ORIG_LABEL_ATTR, orig);
    }
  }
  if (leaf.textContent !== formatted) {
    leaf.textContent = formatted;
  }
  if (typeof leaf.setAttribute === "function" && videoId) {
    leaf.setAttribute(APPLIED_VIDEO_ATTR, videoId);
  }
  return true;
}

function updateButtonAccessibility(button, formatted, videoId) {
  if (!button || typeof button.getAttribute !== "function" || typeof button.setAttribute !== "function") {
    return;
  }
  const origAria = button.getAttribute(ORIG_ARIA_ATTR);
  const curAria = button.getAttribute("aria-label");
  if (origAria === null && typeof curAria === "string" && curAria) {
    button.setAttribute(ORIG_ARIA_ATTR, curAria);
  }
  const baseAria = origAria !== null ? origAria : (curAria || "Dislike");
  const nextAria = baseAria.indexOf(formatted) !== -1 ? baseAria : baseAria + " (" + formatted + ")";
  if (curAria !== nextAria) {
    button.setAttribute("aria-label", nextAria);
  }

  const origTitle = button.getAttribute(ORIG_TITLE_ATTR);
  const curTitle = button.getAttribute("title");
  if (curTitle !== null) {
    if (origTitle === null) {
      button.setAttribute(ORIG_TITLE_ATTR, curTitle);
    }
    if (curTitle !== formatted) {
      button.setAttribute("title", formatted);
    }
  }
  if (videoId) {
    button.setAttribute(APPLIED_VIDEO_ATTR, videoId);
  }
}

/**
 * Updates an existing native Dislike button text leaf or focused native
 * tooltip pill in place without replacing the button element, mutating its
 * child list, or disrupting Incremental DOM focus/navigation. Also updates
 * aria-label/title cleanly. Returns true if a visible label or tooltip leaf
 * was updated, false otherwise.
 */
export function applyDislikeCountToDom(count, videoId, docOverride) {
  const doc = docOverride || (typeof document !== "undefined" ? document : null);
  const formatted = formatDislikeCount(count);
  if (!doc || !formatted) return false;

  const button = findDislikeButton(doc);
  if (!button) return false;

  updateButtonAccessibility(button, formatted, videoId);

  let updatedVisible = false;
  const nativeLabel = findLabelTarget(button);
  if (nativeLabel) {
    updatedVisible = updateTextLeaf(nativeLabel, formatted, videoId) || updatedVisible;
  }

  const tooltipLeaf = findDislikeTooltipLeaf(button, doc);
  if (tooltipLeaf && tooltipLeaf !== nativeLabel) {
    updatedVisible = updateTextLeaf(tooltipLeaf, formatted, videoId) || updatedVisible;
  }

  return updatedVisible;
}

/**
 * Restores any Dislike button label, tooltip, or attribute modified by RYD.
 */
export function clearDislikeDisplay(docOverride) {
  const doc = docOverride || (typeof document !== "undefined" ? document : null);
  if (!doc || typeof doc.querySelectorAll !== "function") return;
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
  const ariaModified = doc.querySelectorAll("[" + ORIG_ARIA_ATTR + "]");
  for (let j = 0; j < ariaModified.length; j++) {
    const btn = ariaModified[j];
    const origAria = typeof btn.getAttribute === "function" ? btn.getAttribute(ORIG_ARIA_ATTR) : null;
    if (typeof btn.setAttribute === "function" && origAria !== null) {
      btn.setAttribute("aria-label", origAria);
    }
    if (typeof btn.removeAttribute === "function") {
      btn.removeAttribute(ORIG_ARIA_ATTR);
      btn.removeAttribute(APPLIED_VIDEO_ATTR);
    }
  }
  const titleModified = doc.querySelectorAll("[" + ORIG_TITLE_ATTR + "]");
  for (let k = 0; k < titleModified.length; k++) {
    const btn = titleModified[k];
    const origTitle = typeof btn.getAttribute === "function" ? btn.getAttribute(ORIG_TITLE_ATTR) : null;
    if (typeof btn.setAttribute === "function" && origTitle !== null) {
      btn.setAttribute("title", origTitle);
    }
    if (typeof btn.removeAttribute === "function") {
      btn.removeAttribute(ORIG_TITLE_ATTR);
      btn.removeAttribute(APPLIED_VIDEO_ATTR);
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
  ensureResponseHook();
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
