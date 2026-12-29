/**
 * Return YouTube Dislike (RYD) for YouTube TV.
 *
 * Fetches dislike counts from returnyoutubedislikeapi.com via XHR (5s timeout,
 * bounded FIFO cache), patches InnerTube /next dislike & like metadata, and
 * sets permanent data-* count labels (zero child-list mutation or focus disruption).
 */
import { configRead, configChangeEmitter } from "../config.js";
import { getJSON } from "../shared/getJSON.js";
import { requestJsonWithRetry } from "../shared/apiClient.js";
import { createBoundedCache } from "../shared/boundedCache.js";
import { watchVideoId, getCurrentVideoId } from "../shared/playerLifecycle.js";
import { subscribeDom } from "../shared/domBus.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import { hasOpenOverlayInDom, isPlayerControlsVisible } from "../shared/ytSelectors.js";

export const RYD_API_URL = "https://returnyoutubedislikeapi.com/votes?videoId=";
export const RYD_TIMEOUT_MS = 5000;
export const RYD_CACHE_MAX = 100;
export const RYD_CACHE_TTL_MS = 5 * 60 * 1000;

const ORIG_LABEL_ATTR = "data-axotube-ryd-orig";
const ORIG_ARIA_ATTR = "data-axotube-ryd-orig-aria";
const ORIG_TITLE_ATTR = "data-axotube-ryd-orig-title";
const APPLIED_VIDEO_ATTR = "data-axotube-ryd-vid";
const LIKE_LABEL_ATTR = "data-axotube-like-label";
const DISLIKE_LABEL_ATTR = "data-axotube-ryd-label";

const DISLIKE_BUTTON_SELECTORS = [
  "ytlr-like-button-renderer yt-focus-container > yt-icon-button:nth-child(2)",
  'ytlr-player-actions-container yt-icon-button[aria-label*="Dislike"],ytlr-player-actions-container yt-icon-button[aria-label*="dislike"],ytlr-player-actions-container yt-button-container[role="button"][aria-label*="Dislike"],ytlr-player-actions-container yt-button-container[role="button"][aria-label*="dislike"],ytlr-player-actions-container [role="button"][aria-label*="Dislike"],ytlr-player-actions-container [role="button"][aria-label*="dislike"]',
  'ytlr-toggle-button-renderer[aria-label*="Dislike"],ytlr-toggle-button-renderer[aria-label*="dislike"],ytlr-button-renderer[aria-label*="Dislike"],ytlr-button-renderer[aria-label*="dislike"],yt-button-container[aria-label*="Dislike"],yt-button-container[aria-label*="dislike"],button[aria-label*="Dislike"],button[aria-label*="dislike"],[role="button"][aria-label*="Dislike"],[role="button"][aria-label*="dislike"]',
];

const LABEL_CHILD_SELECTORS = ["yt-core-attributed-string", "yt-formatted-string", "span"];
const TOOLTIP_SELECTORS = [
  "ytlr-tooltip",
  "yt-tooltip-renderer",
  '[role="tooltip"]',
  "div.TamOWc",
  'ytlr-player-actions-container [class*="tooltip"],ytlr-player-actions-container [class*="Tooltip"]',
];
const RETRY_DELAYS_MS = [0, 600, 1800];

const dislikeCache = createBoundedCache(RYD_CACHE_MAX);
const likeLabelCache = createBoundedCache(RYD_CACHE_MAX);

let activeVideoId = null;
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
let cachedDislikeBtn = null;
let cachedDislikeBtnVid = null;
let appliedDomAny = false;

function clearCachedDislikeBtn() {
  cachedDislikeBtn = null;
  cachedDislikeBtnVid = null;
}

const getAttr = (el, k) => (el && typeof el.getAttribute === "function" ? el.getAttribute(k) : null);
const setAttr = (el, k, v) => { if (el && typeof el.setAttribute === "function") el.setAttribute(k, v); };
const rmAttr = (el, k) => { if (el && typeof el.removeAttribute === "function") el.removeAttribute(k); };
const isNonWatchRoute = () => {
  if (typeof location === "undefined" || !location || typeof location.hash !== "string") return false;
  const h = location.hash;
  return h.length > 0 && h.indexOf("/watch") === -1 && h.indexOf("#watch") === -1 && h.indexOf("/shorts") === -1;
};
const canApply = () => !isNonWatchRoute() && !(typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom());
const getRespVid = (r) =>
  (r.currentVideoEndpoint && r.currentVideoEndpoint.watchEndpoint && r.currentVideoEndpoint.watchEndpoint.videoId) ||
  (r.videoDetails && r.videoDetails.videoId) ||
  null;
const validNum = (n) => typeof n === "number" && isFinite(n);
const rydEnabled = () => configRead("enableReturnDislike");

function clearDomApplyFrame() {
  if (domApplyFrame === null) return;
  try { (typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : clearTimeout)(domApplyFrame); } catch (e) {}
  domApplyFrame = null;
}

function clearRetryTimers() {
  clearDomApplyFrame();
  for (let i = 0; i < retryTimers.length; i++) {
    if (typeof retryTimers[i] === "function") retryTimers[i]();
  }
  retryTimers = [];
}

function stopDomWatch() {
  if (typeof domBusUnsub === "function") { try { domBusUnsub(); } catch (e) {} domBusUnsub = null; }
  if (typeof focusWatchCleanup === "function") { try { focusWatchCleanup(); } catch (e) {} focusWatchCleanup = null; }
}

function resetState() {
  const seq = ++requestSeq;
  clearRetryTimers();
  stopDomWatch();
  clearCachedDislikeBtn();
  if (activeRequest) { try { activeRequest.abort(); } catch (e) {} activeRequest = null; }
  clearDislikeDisplay();
  return seq;
}

function isInActions(el) {
  for (let cur = el, d = 0; cur && d < 8; d++, cur = cur.parentNode || cur.parentElement) {
    const tag = typeof cur.tagName === "string" ? cur.tagName.toLowerCase() : "";
    if (tag === "ytlr-like-button-renderer" || tag === "ytlr-player-actions-container") return true;
  }
  return false;
}

function isNavOrActionKey(e) {
  if (!e) return false;
  const code = e.keyCode || e.which || 0;
  return code === 13 || code === 37 || code === 38 || code === 39 || code === 40 || code === 27 || code === 8 || code === 461 || code === 10009;
}

function hasRelevantDomMutation(mutations) {
  if (!mutations || !mutations.length) return true;
  for (let i = 0; i < mutations.length; i++) {
    const m = mutations[i];
    if (!m) continue;
    if (m.type === "childList") return true;
    if (m.type === "attributes" && (m.attributeName === "aria-label" || m.attributeName === "class")) return true;
  }
  return false;
}

function startDomWatch(videoId, count, seq) {
  stopDomWatch();
  const trigger = (mutations) => {
    if (seq !== requestSeq || activeVideoId !== videoId || !rydEnabled()) { stopDomWatch(); return; }
    if (Array.isArray(mutations) && !hasRelevantDomMutation(mutations)) return;
    if (typeof isPlayerControlsVisible === "function" && !isPlayerControlsVisible()) return;
    if (canApply()) runCoalescedDomApply(videoId, count, seq);
  };
  if (typeof subscribeDom === "function") domBusUnsub = subscribeDom(trigger, { debounceMs: 120, ignoreFocusClass: true });
  if (typeof document !== "undefined" && document && typeof document.addEventListener === "function") {
    const onFocusIn = (e) => {
      if (!e || !e.target || isInActions(e.target)) {
        if (seq !== requestSeq || activeVideoId !== videoId || !rydEnabled()) { stopDomWatch(); return; }
        if (canApply()) runCoalescedDomApply(videoId, count, seq);
      }
    };
    const onKeyUp = (e) => {
      if (e && e.repeat) return;
      const inAct = e && isInActions(e.target);
      if (e && (e.keyCode === 13 || e.which === 13) && inAct && videoId) {
        likeLabelCache.delete(videoId);
      }
      if (!inAct && !isNavOrActionKey(e)) return;
      if (canApply() && (typeof isPlayerControlsVisible !== "function" || isPlayerControlsVisible())) {
        runCoalescedDomApply(videoId, count, seq);
      }
    };
    try {
      document.addEventListener("focusin", onFocusIn, true);
      document.addEventListener("keyup", onKeyUp, true);
      focusWatchCleanup = () => {
        try { document.removeEventListener("focusin", onFocusIn, true); } catch (e) {}
        try { document.removeEventListener("keyup", onKeyUp, true); } catch (e) {}
      };
    } catch (e) {}
  }
}

export function formatDislikeCount(count) {
  if (!validNum(count) || count < 0) return "";
  if (count >= 999950000) return (count / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
  if (count >= 999950) return (count / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  if (count >= 1000) return (count / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
  return String(Math.round(count));
}

export function getCachedVoteData(videoId, now) {
  if (!videoId) return undefined;
  const entry = dislikeCache.get(videoId);
  if (!entry) return undefined;
  if ((typeof now === "number" ? now : Date.now()) - entry.ts > RYD_CACHE_TTL_MS) {
    dislikeCache.delete(videoId);
    return undefined;
  }
  return {
    likes: validNum(entry.likes) ? entry.likes : null,
    dislikes: entry.dislikes,
    rating: validNum(entry.rating) ? entry.rating : null,
  };
}

export function getCachedDislikeCount(videoId, now) {
  const data = getCachedVoteData(videoId, now);
  return data ? data.dislikes : undefined;
}

export function setCachedVoteData(videoId, data, now) {
  if (!videoId || !data || !validNum(data.dislikes)) return;
  dislikeCache.set(videoId, {
    likes: validNum(data.likes) ? data.likes : null,
    dislikes: data.dislikes,
    rating: validNum(data.rating) ? data.rating : null,
    ts: typeof now === "number" ? now : Date.now(),
  });
}

export function setCachedDislikeCount(videoId, dislikes, now) {
  if (!videoId || !validNum(dislikes)) return;
  const prev = dislikeCache.get(videoId) || {};
  setCachedVoteData(videoId, { likes: prev.likes, dislikes, rating: prev.rating }, now);
}

export function clearDislikeCache() { dislikeCache.clear(); likeLabelCache.clear(); }

function extractResponseText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node.simpleText === "string") return node.simpleText;
  if (Array.isArray(node.runs)) {
    let out = "";
    for (let i = 0; i < node.runs.length; i++) {
      if (node.runs[i] && typeof node.runs[i].text === "string") out += node.runs[i].text;
    }
    return out;
  }
  return "";
}

function setAriaLabel(obj, label) {
  const ad = obj && obj.accessibilityData;
  if (ad && ad.accessibilityData && typeof ad.accessibilityData.label === "string") ad.accessibilityData.label = label;
  else if (ad && typeof ad.label === "string") ad.label = label;
}

function isDislikeRenderer(o) {
  if (!o || typeof o !== "object") return false;
  const ic = (o.defaultIcon && o.defaultIcon.iconType) || (o.icon && o.icon.iconType) || (o.toggledIcon && o.toggledIcon.iconType) || "";
  if (typeof ic === "string" && ic.toUpperCase().indexOf("DISLIKE") !== -1) return true;
  const ep = (o.defaultServiceEndpoint && o.defaultServiceEndpoint.likeEndpoint) || (o.serviceEndpoint && o.serviceEndpoint.likeEndpoint);
  if (ep && ep.status === "DISLIKE") return true;
  if (typeof o.targetId === "string" && o.targetId.toLowerCase().indexOf("dislike") !== -1) return true;
  const tt = extractResponseText(o.tooltip || o.defaultTooltip).trim().toLowerCase();
  if (tt === "dislike" || tt === "i dislike this") return true;
  const a = (o.accessibilityData && ((o.accessibilityData.accessibilityData && o.accessibilityData.accessibilityData.label) || o.accessibilityData.label)) || (o.accessibility && o.accessibility.label) || "";
  return typeof a === "string" && a.toLowerCase().indexOf("dislike") !== -1;
}

function setTextField(obj, key, formatted) {
  const ex = obj && obj[key];
  if (typeof ex === "string") obj[key] = formatted;
  else if (ex && typeof ex === "object") obj[key] = { simpleText: formatted };
}

function patchDislikeButtonRenderer(r, formatted) {
  if (!r || typeof r !== "object") return false;
  if (typeof r.tooltip === "string" || r.tooltip === undefined) r.tooltip = formatted;
  else if (r.tooltip && typeof r.tooltip === "object") r.tooltip = { simpleText: formatted };
  const f = ["defaultTooltip", "toggledTooltip", "defaultText", "toggledText", "text", "title"];
  for (let i = 0; i < f.length; i++) if (r[f[i]] !== undefined) setTextField(r, f[i], formatted);
  if (r.defaultText === undefined && r.defaultIcon) r.defaultText = { simpleText: formatted };
  if (r.toggledText === undefined && r.toggledIcon) r.toggledText = { simpleText: formatted };
  setAriaLabel(r, "Dislike (" + formatted + ")");
  return true;
}

function captureLikeFromRenderer(lbr, fallbackVid) {
  const vid = (lbr.target && lbr.target.videoId) || fallbackVid;
  if (!vid) return;
  let lbl = validNum(lbr.likeCount) && lbr.likeCount >= 0 ? formatDislikeCount(lbr.likeCount) : "";
  if (!lbl) {
    const s = extractResponseText(lbr.likeCountText).trim();
    const m = s.match(/^(\d+(?:\.\d+)?)\s*([kmb])$/i);
    lbl = m ? m[1] + m[2].toUpperCase() : s && s.length <= 12 && /\d/.test(s) ? s.toUpperCase() : "";
  }
  if (lbl) likeLabelCache.set(vid, lbl);
}

function captureLikeFromNext(r, vid) {
  const acts = r && r.transportControls && r.transportControls.transportControlsRenderer && r.transportControls.transportControlsRenderer.engagementActions;
  if (!Array.isArray(acts)) return;
  for (let i = 0; i < acts.length; i++) {
    const lbr = acts[i] && acts[i].button && acts[i].button.likeButtonRenderer;
    if (lbr && typeof lbr === "object") { captureLikeFromRenderer(lbr, vid); break; }
  }
}

function parseLikeFromAria(aria) {
  if (typeof aria !== "string" || !aria) return "";
  const m = aria.match(/(?:along with\s+|like[^0-9]{0,24})([\d.,]+)\s*(thousand|million|billion|[kmb])?\b/i) || aria.match(/([\d.,]+)\s*(thousand|million|billion|[kmb])?\s+likes?\b/i);
  if (!m) return "";
  const n = parseFloat(m[1].replace(/,/g, ""));
  if (!validNum(n) || n < 0) return "";
  const u = (m[2] || "").toLowerCase();
  return formatDislikeCount(n * (u === "billion" || u === "b" ? 1e9 : u === "million" || u === "m" ? 1e6 : u === "thousand" || u === "k" ? 1e3 : 1));
}

export function patchDislikeCountInResponse(response, count, videoId) {
  if (!response || typeof response !== "object") return 0;
  if (!validNum(count) || count <= 0) return 0;
  const formatted = formatDislikeCount(count);
  if (!formatted) return 0;
  const respVid = getRespVid(response);
  if (videoId && respVid && respVid !== videoId) return 0;

  let patched = 0;
  const stack = [response];
  for (let steps = 0; stack.length > 0 && steps < 10000; steps++) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;

    if (cur.likeButtonRenderer && typeof cur.likeButtonRenderer === "object") {
      const lbr = cur.likeButtonRenderer;
      if (!videoId || !lbr.target || !lbr.target.videoId || lbr.target.videoId === videoId) {
        captureLikeFromRenderer(lbr, videoId);
        if (!lbr.hideDislikeButton) {
          const dk = ["dislikeCountText", "dislikeCountWithDislikeText", "dislikeCountWithUndislikeText"];
          for (let d = 0; d < dk.length; d++) if (lbr[dk[d]] !== undefined) setTextField(lbr, dk[d], formatted);
          if (lbr.dislikeCountText === undefined) lbr.dislikeCountText = { simpleText: formatted };
          if (lbr.accessibilityData) setAriaLabel(lbr, "Dislike (" + formatted + ")");
          else if (lbr.dislikeButton && lbr.dislikeButton.toggleButtonRenderer) patchDislikeButtonRenderer(lbr.dislikeButton.toggleButtonRenderer, formatted);
          patched++;
        }
      }
      continue;
    }
    const tr = cur.toggleButtonRenderer || cur.buttonRenderer;
    if (tr && isDislikeRenderer(tr)) {
      if (patchDislikeButtonRenderer(tr, formatted)) patched++;
      continue;
    }
    const vm = cur.dislikeButtonViewModel && cur.dislikeButtonViewModel.toggleButtonViewModel && cur.dislikeButtonViewModel.toggleButtonViewModel.toggleButtonViewModel;
    if (vm && typeof vm === "object") {
      const d = vm.defaultButtonViewModel && vm.defaultButtonViewModel.buttonViewModel;
      const t = vm.toggledButtonViewModel && vm.toggledButtonViewModel.buttonViewModel;
      if (d && typeof d === "object") { d.title = d.tooltip = formatted; patched++; }
      if (t && typeof t === "object") { t.title = t.tooltip = formatted; }
      continue;
    }

    if (Array.isArray(cur)) {
      for (let i = cur.length - 1; i >= 0; i--) if (cur[i] && typeof cur[i] === "object") stack.push(cur[i]);
    } else {
      const keys = Object.keys(cur);
      for (let k = 0; k < keys.length; k++) {
        const key = keys[k];
        if (key === "streamingData" || key === "responseContext" || key === "trackingParams") continue;
        if (cur[key] && typeof cur[key] === "object") stack.push(cur[key]);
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
        if (!r || typeof r !== "object" || !rydEnabled()) return;
        const vid = getRespVid(r) || activeVideoId;
        if (!vid) return;
        const cached = getCachedDislikeCount(vid);
        if (typeof cached === "number") patchDislikeCountInResponse(r, cached, vid);
        else captureLikeFromNext(r, vid);
      },
      { name: "returnDislike", priority: 30 },
    );
  }
}

const isOuterContainer = (el) => !!(el && typeof el.tagName === "string" && el.tagName.toLowerCase() === "yt-focus-container");

function isDislikeCandidate(el) {
  if (!el || typeof el.getAttribute !== "function" || isOuterContainer(el)) return false;
  const attrs = ["aria-label", "title", "data-icon", "icon"];
  for (let i = 0; i < attrs.length; i++) {
    const v = el.getAttribute(attrs[i]);
    if (typeof v === "string" && v.toLowerCase().indexOf("dislike") !== -1) return true;
  }
  if (typeof el.textContent === "string" && el.textContent.trim().toLowerCase() === "dislike") return true;
  try { return !!(typeof el.querySelector === "function" && el.querySelector('[aria-label*="Dislike"],[aria-label*="dislike"]')); } catch (e) { return false; }
}

function findDislikeButton(doc) {
  if (!doc || typeof doc.querySelector !== "function") return null;
  for (let i = 0; i < DISLIKE_BUTTON_SELECTORS.length; i++) {
    try {
      const el = doc.querySelector(DISLIKE_BUTTON_SELECTORS[i]);
      if (el && !isOuterContainer(el) && getAttr(el, "idomkey") !== "like-button") return el;
    } catch (e) {}
  }
  if (typeof doc.querySelectorAll === "function") {
    try {
      const c = doc.querySelectorAll('ytlr-player-actions-container yt-icon-button,ytlr-player-actions-container ytlr-button-renderer,ytlr-player-actions-container ytlr-toggle-button-renderer,ytlr-player-actions-container yt-button-container[role="button"],ytlr-player-actions-container [role="button"]');
      for (let j = 0; j < c.length; j++) if (isDislikeCandidate(c[j])) return c[j];
    } catch (e) {}
  }
  return null;
}

function findLikeButton(doc, dislikeBtn) {
  const ch = dislikeBtn && dislikeBtn.parentElement && dislikeBtn.parentElement.children;
  if (ch) {
    for (let i = 0; i < ch.length; i++) {
      if (ch[i] && ch[i] !== dislikeBtn && getAttr(ch[i], "idomkey") === "like-button") return ch[i];
    }
  }
  if (doc && typeof doc.querySelector === "function") {
    try {
      const el = doc.querySelector("ytlr-like-button-renderer yt-focus-container > yt-icon-button:first-child");
      if (el && el !== dislikeBtn && !isOuterContainer(el) && getAttr(el, "idomkey") !== "dislike-button") return el;
    } catch (e) {}
  }
  return null;
}

function resolveLikeLabel(likeBtn, videoId) {
  const vid = videoId || activeVideoId;
  if (vid) {
    const cached = likeLabelCache.get(vid);
    if (cached) return cached;
    const votes = getCachedVoteData(vid);
    if (votes && validNum(votes.likes)) return formatDislikeCount(votes.likes);
  }
  if (!likeBtn) return "";
  const own = parseLikeFromAria(getAttr(likeBtn, "aria-label"));
  if (own) return own;
  try {
    return typeof likeBtn.querySelector === "function"
      ? parseLikeFromAria(getAttr(likeBtn.querySelector('yt-button-container[aria-label],[role="button"][aria-label]'), "aria-label"))
      : "";
  } catch (e) { return ""; }
}

function findLabelTarget(btn) {
  if (!btn || typeof btn.querySelector !== "function") return null;
  for (let i = 0; i < LABEL_CHILD_SELECTORS.length; i++) {
    try { const c = btn.querySelector(LABEL_CHILD_SELECTORS[i]); if (c) return c; } catch (e) {}
  }
  return null;
}

function isButtonFocused(btn, doc) {
  if (!btn) return false;
  if (btn.classList && typeof btn.classList.contains === "function" && (btn.classList.contains("zylon-focus") || btn.classList.contains("focused"))) return true;
  const cls = " " + (typeof btn.className === "string" ? btn.className : getAttr(btn, "class") || "") + " ";
  if (cls.indexOf(" zylon-focus ") !== -1 || cls.indexOf(" focused ") !== -1 || getAttr(btn, "aria-selected") === "true") return true;
  if (doc && doc.activeElement) {
    if (doc.activeElement === btn) return true;
    try { if (typeof btn.contains === "function" && btn.contains(doc.activeElement)) return true; } catch (e) {}
  }
  return false;
}

function findTooltipIn(root) {
  if (!root || typeof root.querySelectorAll !== "function") return null;
  for (let i = 0; i < TOOLTIP_SELECTORS.length; i++) {
    try {
      const nodes = root.querySelectorAll(TOOLTIP_SELECTORS[i]);
      for (let j = 0; j < nodes.length; j++) {
        let leaf = nodes[j];
        if (leaf && typeof leaf.querySelector === "function") {
          for (let k = 0; k < LABEL_CHILD_SELECTORS.length; k++) {
            try {
              const inner = leaf.querySelector(LABEL_CHILD_SELECTORS[k]);
              if (inner && typeof inner.textContent === "string" && inner.textContent.trim()) { leaf = inner; break; }
            } catch (e) {}
          }
        }
        if (!leaf || typeof leaf.textContent !== "string") continue;
        const orig = getAttr(leaf, ORIG_LABEL_ATTR);
        if (leaf.textContent.trim().toLowerCase() === "dislike" || (typeof orig === "string" && orig.trim().toLowerCase() === "dislike")) return leaf;
      }
    } catch (e) {}
  }
  return null;
}

function updateTextLeaf(leaf, formatted, videoId) {
  if (!leaf) return false;
  if (getAttr(leaf, ORIG_LABEL_ATTR) === null) setAttr(leaf, ORIG_LABEL_ATTR, typeof leaf.textContent === "string" ? leaf.textContent : "");
  if (leaf.textContent !== formatted) leaf.textContent = formatted;
  if (videoId) setAttr(leaf, APPLIED_VIDEO_ATTR, videoId);
  return true;
}

const stripAriaCount = (s) => s.replace(/\s*\([\d,]+(?:\.\d+)?[KMB]?\)$/i, "");

function updateButtonAccessibility(btn, formatted, videoId) {
  if (!btn || typeof btn.getAttribute !== "function" || typeof btn.setAttribute !== "function") return;
  const origAria = btn.getAttribute(ORIG_ARIA_ATTR);
  const curAria = btn.getAttribute("aria-label");
  const cleanCur = typeof curAria === "string" ? stripAriaCount(curAria) : "";
  if (origAria === null && cleanCur) btn.setAttribute(ORIG_ARIA_ATTR, cleanCur);
  const baseAria = stripAriaCount(origAria !== null ? origAria : cleanCur || "Dislike");
  const esc = formatted.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const nextAria = new RegExp("(?:^|[\\s(])" + esc + "(?:$|[\\s)])").test(baseAria) ? baseAria : baseAria + " (" + formatted + ")";
  if (curAria !== nextAria) btn.setAttribute("aria-label", nextAria);
  const curTitle = btn.getAttribute("title");
  if (curTitle !== null) {
    if (btn.getAttribute(ORIG_TITLE_ATTR) === null) btn.setAttribute(ORIG_TITLE_ATTR, curTitle);
    if (curTitle !== formatted) btn.setAttribute("title", formatted);
  }
  if (videoId) btn.setAttribute(APPLIED_VIDEO_ATTR, videoId);
}

export function applyDislikeCountToDom(count, videoId, docOverride) {
  const doc = docOverride || (typeof document !== "undefined" ? document : null);
  if (!validNum(count) || count <= 0) return false;
  const formatted = formatDislikeCount(count);
  if (!doc || !formatted) return false;
  let button = null;
  if (!docOverride && cachedDislikeBtn && cachedDislikeBtnVid === videoId && cachedDislikeBtn.isConnected !== false) {
    if (doc.body && typeof doc.body.contains === "function") {
      try {
        if (doc.body.contains(cachedDislikeBtn)) button = cachedDislikeBtn;
      } catch (e) {}
    } else {
      button = cachedDislikeBtn;
    }
  }
  if (!button) {
    button = findDislikeButton(doc);
    if (!docOverride && button) {
      cachedDislikeBtn = button;
      cachedDislikeBtnVid = videoId || null;
    }
  }
  if (!button) return false;

  updateButtonAccessibility(button, formatted, videoId);
  appliedDomAny = true;
  if (getAttr(button, DISLIKE_LABEL_ATTR) !== formatted) {
    setAttr(button, DISLIKE_LABEL_ATTR, formatted);
  }
  const likeBtn = findLikeButton(doc, button);
  if (likeBtn) {
    const likeLbl = resolveLikeLabel(likeBtn, videoId);
    if (likeLbl) {
      if (getAttr(likeBtn, LIKE_LABEL_ATTR) !== likeLbl) setAttr(likeBtn, LIKE_LABEL_ATTR, likeLbl);
    } else {
      rmAttr(likeBtn, LIKE_LABEL_ATTR);
    }
  }
  for (let pNode = button.parentNode, d = 0; pNode && d < 4; d++, pNode = pNode.parentNode) {
    if (typeof pNode.tagName === "string" && pNode.tagName.toLowerCase() === "ytlr-like-button-renderer") {
      if (getAttr(pNode, "data-axotube-counts-visible") !== "1") setAttr(pNode, "data-axotube-counts-visible", "1");
      break;
    }
  }

  let updated = false;
  const nativeLabel = findLabelTarget(button);
  if (nativeLabel) updated = updateTextLeaf(nativeLabel, formatted, videoId) || updated;
  const tooltipLeaf = findTooltipIn(button.parentElement) || (isButtonFocused(button, doc) ? findTooltipIn(doc) : null);
  if (tooltipLeaf && tooltipLeaf !== nativeLabel) updated = updateTextLeaf(tooltipLeaf, formatted, videoId) || updated;
  return updated;
}

export function clearDislikeDisplay(docOverride) {
  if (!appliedDomAny && !docOverride) return;
  appliedDomAny = false;
  const doc = docOverride || (typeof document !== "undefined" ? document : null);
  if (!doc || typeof doc.querySelectorAll !== "function") return;
  const restore = (attr, target, isText) => {
    const nodes = doc.querySelectorAll("[" + attr + "]");
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (target) {
        const orig = getAttr(el, attr);
        if (isText) el.textContent = orig || "";
        else if (orig !== null) setAttr(el, target, orig);
      }
      rmAttr(el, attr);
      rmAttr(el, APPLIED_VIDEO_ATTR);
    }
  };
  restore(ORIG_LABEL_ATTR, "textContent", true);
  restore(ORIG_ARIA_ATTR, "aria-label", false);
  restore(ORIG_TITLE_ATTR, "title", false);
  restore(DISLIKE_LABEL_ATTR);
  restore(LIKE_LABEL_ATTR);
  restore("data-axotube-counts-visible");
}

function runCoalescedDomApply(videoId, count, seq) {
  if (seq !== requestSeq || activeVideoId !== videoId || !rydEnabled() || !canApply() || domApplyFrame !== null) return;
  const exec = () => {
    domApplyFrame = null;
    if (seq !== requestSeq || activeVideoId !== videoId || !rydEnabled() || !canApply()) return;
    if (applyDislikeCountToDom(count, videoId)) clearRetryTimers();
  };
  if (typeof requestAnimationFrame === "function") domApplyFrame = requestAnimationFrame(exec);
  else exec();
}

function scheduleDomApply(videoId, count, seq) {
  clearRetryTimers();
  startDomWatch(videoId, count, seq);
  for (let i = 0; i < RETRY_DELAYS_MS.length; i++) {
    const delay = RETRY_DELAYS_MS[i];
    if (delay === 0) { if (applyDislikeCountToDom(count, videoId)) return; }
    else retryTimers.push(scheduleTimeout(() => runCoalescedDomApply(videoId, count, seq), delay));
  }
}

export function fetchVoteData(videoId, options) {
  const opts = options || {};
  if (!videoId || (!opts.ignoreConfig && !rydEnabled())) return Promise.resolve(null);
  const cached = getCachedVoteData(videoId);
  if (cached !== undefined) return Promise.resolve(cached);

  const url = RYD_API_URL + encodeURIComponent(videoId);
  const req = typeof requestJsonWithRetry === "function"
    ? requestJsonWithRetry(url, { service: "ryd", timeoutMs: RYD_TIMEOUT_MS, maxRetries: 2, backoffMs: [400, 1000], requestKey: url })
    : getJSON(url, RYD_TIMEOUT_MS);
  if (opts.trackActive) activeRequest = req;
  return req.promise
    .then((d) => {
      if (opts.trackActive && activeRequest === req) activeRequest = null;
      if (!d || !validNum(d.dislikes)) return null;
      const voteData = { likes: validNum(d.likes) ? d.likes : null, dislikes: d.dislikes, rating: validNum(d.rating) ? d.rating : null };
      setCachedVoteData(videoId, voteData);
      return voteData;
    })
    .catch(() => {
      if (opts.trackActive && activeRequest === req) activeRequest = null;
      return null;
    });
}

export function fetchDislikes(videoId) {
  return fetchVoteData(videoId, { trackActive: true }).then((v) => (v && v.dislikes > 0 ? v.dislikes : null));
}

export function prefetchReturnDislike(videoId) {
  if (!videoId || !rydEnabled()) return Promise.resolve(null);
  const cached = getCachedVoteData(videoId);
  return cached !== undefined ? Promise.resolve(cached) : fetchVoteData(videoId, { trackActive: false });
}

export function syncReturnDislike(videoId) {
  const seq = resetState();
  activeVideoId = videoId || null;
  if (!rydEnabled() || !videoId) return;
  fetchDislikes(videoId).then((count) => {
    if (seq !== requestSeq || activeVideoId !== videoId || !rydEnabled() || count === null || !(count > 0)) return;
    scheduleDomApply(videoId, count, seq);
  });
}

export function initReturnDislike() {
  ensureResponseHook();
  if (!activeVideoId && typeof getCurrentVideoId === "function") activeVideoId = getCurrentVideoId() || null;
  if (!unwatchVideoId && typeof watchVideoId === "function") {
    unwatchVideoId = watchVideoId((vid) => {
      activeVideoId = vid || null;
      if (initialized) syncReturnDislike(vid);
    });
  }
  if (initialized) { if (activeVideoId) syncReturnDislike(activeVideoId); return; }
  initialized = true;
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configChangeListener = (event) => {
      if (!event || !event.detail || event.detail.key !== "enableReturnDislike") return;
      if (!rydEnabled()) resetState();
      else {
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
  resetState();
  if (typeof unwatchVideoId === "function") { try { unwatchVideoId(); } catch (e) {} unwatchVideoId = null; }
  if (configChangeListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", configChangeListener);
    configChangeListener = null;
  }
}

export const destroy = destroyReturnDislike;
