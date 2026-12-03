// Centralized YouTube TV (Leanback) DOM selector registry & health checker.
// Single source of truth for player, overlay, progress bar, tile, and live-stream
// selectors with ordered primary + fallback resolution.
// Strictly ES5 / Chromium 38-47 safe (no const/let, no arrows, no NodeList.forEach,
// no unguarded .closest()).

import { setSelectorHealthState } from "../core/runtimeState.js";

var OVERLAY_CLOSING_CLASS = "frHKed";

var OVERLAY_PANELS = ["ytlr-engagement-panel-section-list-renderer"];
var OVERLAY_POPUPS = [
  "ytlr-popup-container ytlr-overlay-section-renderer",
  "ytlr-popup-container ytlr-overlay-panel-renderer",
  "ytlr-popup-container ytlr-dialog-renderer",
];
var OVERLAY_MODALS = [
  "ytlr-modal-dialog-renderer",
  "ytlr-modal-overlay-renderer",
  "ytlr-dialog-renderer",
  "[role='dialog']",
  "#axo-video-details-modal",
  "#axotube-share-qr-modal",
  "#axo-audio-mode-overlay",
  "#axo-sleep-timer-overlay",
  ".axo-settings-open",
];

var YT_SELECTORS = {
  video: ["video", ".html5-video-player video", "ytlr-player video"],
  player: [".html5-video-player", "ytlr-player", "#ytlr-player__player-container-player"],
  playerContainer: ["ytlr-player-container", "#ytlr-player__player-container"],
  watchPage: ["ytlr-watch-default", "ytlr-player-page", "ytlr-watch-metadata"],
  inlinePreview: ["ytlr-inline-preview-player", "#inline-preview-player"],
  progressBar: [
    'ytlr-multi-markers-player-bar-renderer [idomkey="progress-bar"]',
    'ytlr-progress-bar [idomkey="slider"]',
    "ytlr-progress-bar",
    "ytlr-multi-markers-player-bar-renderer",
    ".ytp-progress-bar",
  ],
  overlayContainer: [
    "ytlr-popup-container",
    "ytlr-overlay-layer",
    "ytlr-engagement-panel-section-list-renderer",
  ],
  overlayPanels: OVERLAY_PANELS,
  overlayPanelInner: ["ytlr-animated-overlay"],
  overlayPopups: OVERLAY_POPUPS,
  overlayModals: OVERLAY_MODALS,
  overlayClosingClass: OVERLAY_CLOSING_CLASS,
  overlayAll: OVERLAY_PANELS.concat(OVERLAY_POPUPS, OVERLAY_MODALS),
  tile: ["ytlr-tile-renderer"],
  focusedTile: ["ytlr-tile-renderer.zylon-focus", ".zylon-focus"],
  liveBadge: [
    ".ytp-live-badge",
    "ytlr-live-badge",
    '[idomkey="live-badge"]',
    ".ytLrLiveBadge",
    'ytlr-badge-renderer[aria-label="LIVE"]',
    'ytlr-badge-renderer[aria-label="Live"]',
  ],
  liveChat: [
    "ytlr-live-chat-text-message-renderer",
    "yt-live-chat-text-message-renderer",
  ],
  liveSuperChat: [
    "ytlr-live-chat-paid-message-renderer",
    "yt-live-chat-paid-message-renderer",
    "ytlr-live-chat-paid-sticker-renderer",
    "yt-live-chat-paid-sticker-renderer",
    "yt-live-chat-ticker-paid-message-item-renderer",
  ],
  livePoll: [
    "ytlr-live-chat-poll-renderer",
    "yt-live-chat-poll-renderer",
    "ytlr-poll-renderer",
  ],
};

var CORE_HEALTH_KEYS = ["video", "player", "watchPage", "overlayContainer", "tile"];

function resolveRoot(root) {
  if (root) return root;
  return typeof document !== "undefined" ? document : null;
}

function getActiveScopeRoot(doc, scopeType) {
  var d = resolveRoot(doc);
  if (!d) return null;
  if (typeof d.querySelector === "function") {
    var candidates;
    if (scopeType === "watch" || scopeType === "player") {
      candidates = ["ytlr-watch-default", "ytlr-player-page", "ytlr-player-container", ".html5-video-player"];
    } else if (scopeType === "browse") {
      candidates = ["ytlr-browse-page.zylon-focus", "ytlr-search-page.zylon-focus"];
    } else {
      candidates = [];
    }
    for (var i = 0; i < candidates.length; i++) {
      try {
        var found = d.querySelector(candidates[i]);
        if (found) return found;
      } catch (e) {}
    }
  }
  if (typeof d.getElementById === "function") {
    try {
      var container = d.getElementById("container");
      if (container) return container;
    } catch (e) {}
  }
  return d;
}

function resolveSelectorList(key) {
  if (!key) return [];
  if (Object.prototype.toString.call(key) === "[object Array]") {
    return key;
  }
  if (typeof key === "string") {
    var entry = YT_SELECTORS[key];
    if (Object.prototype.toString.call(entry) === "[object Array]") {
      return entry;
    }
    if (typeof entry === "string") {
      return [entry];
    }
    return [key];
  }
  return [];
}

function queryOne(key, root) {
  var container = resolveRoot(root);
  if (!container || typeof container.querySelector !== "function") return null;
  var list = resolveSelectorList(key);
  for (var i = 0; i < list.length; i++) {
    var sel = list[i];
    if (!sel) continue;
    try {
      var el = container.querySelector(sel);
      if (el) return el;
    } catch (e) {}
  }
  return null;
}

function queryAll(key, root) {
  var container = resolveRoot(root);
  var out = [];
  if (!container) return out;
  var list = resolveSelectorList(key);
  var hasQsa = typeof container.querySelectorAll === "function";
  var hasQs = typeof container.querySelector === "function";
  if (!hasQsa && !hasQs) return out;

  for (var i = 0; i < list.length; i++) {
    var sel = list[i];
    if (!sel) continue;
    try {
      if (hasQsa) {
        var nodes = container.querySelectorAll(sel);
        if (nodes && nodes.length) {
          for (var j = 0; j < nodes.length; j++) {
            var node = nodes[j];
            if (node && out.indexOf(node) === -1) {
              out.push(node);
            }
          }
        }
      } else if (hasQs) {
        var single = container.querySelector(sel);
        if (single && out.indexOf(single) === -1) {
          out.push(single);
        }
      }
    } catch (e) {}
  }
  return out;
}

function hasClass(el, className) {
  if (!el || !className) return false;
  if (el.classList && typeof el.classList.contains === "function") {
    try {
      if (el.classList.contains(className)) return true;
    } catch (e) {}
  }
  if (typeof el.className === "string" && el.className) {
    var parts = el.className.split(/\s+/);
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] === className) return true;
    }
  }
  return false;
}

function isSelfClosingOrHidden(el) {
  if (!el) return true;
  if (el.hidden === true) return true;
  if (hasClass(el, YT_SELECTORS.overlayClosingClass)) return true;
  if (el.style) {
    if (el.style.display === "none") return true;
    if (el.style.visibility === "hidden") return true;
  }
  if (typeof el.getAttribute === "function") {
    try {
      if (el.getAttribute("aria-hidden") === "true") return true;
      if (el.getAttribute("hidden") !== null) return true;
    } catch (e) {}
  }
  return false;
}

function isElementClosingOrHidden(el) {
  if (isSelfClosingOrHidden(el)) return true;
  if (typeof el.querySelector === "function") {
    var innerList = YT_SELECTORS.overlayPanelInner;
    for (var i = 0; i < innerList.length; i++) {
      try {
        var inner = el.querySelector(innerList[i]);
        if (inner && isSelfClosingOrHidden(inner)) {
          return true;
        }
      } catch (e) {}
    }
  }
  var parent = el.parentNode;
  var depth = 0;
  while (parent && depth < 6) {
    if (parent.nodeType && parent.nodeType !== 1) break;
    if (isSelfClosingOrHidden(parent)) return true;
    parent = parent.parentNode;
    depth += 1;
  }
  return false;
}

function hasOpenOverlayInDom(doc) {
  var container = resolveRoot(doc);
  if (!container) return false;
  try {
    var nodes = queryAll("overlayAll", container);
    for (var i = 0; i < nodes.length; i++) {
      if (!isElementClosingOrHidden(nodes[i])) {
        return true;
      }
    }
  } catch (e) {}
  return false;
}

function isNodeHiddenInTree(win, doc, el) {
  var node = el;
  var depth = 0;
  while (node && node !== doc && depth < 12) {
    if (node.nodeType && node.nodeType !== 1) break;
    if (isSelfClosingOrHidden(node) || hasClass(node, "zylon-hidden")) return true;
    if (win && typeof win.getComputedStyle === "function") {
      try {
        var st = win.getComputedStyle(node);
        if (st && (st.display === "none" || st.visibility === "hidden")) return true;
      } catch (e) {}
    }
    node = node.parentNode;
    depth += 1;
  }
  return false;
}

function hasVisibleFocusedElement(win, doc, selector, tagFallback) {
  if (!doc) return false;
  var scope = getActiveScopeRoot(doc, "container") || doc;
  var i;
  if (typeof scope.querySelectorAll === "function") {
    try {
      var focusedNodes = scope.querySelectorAll(selector);
      if (focusedNodes && focusedNodes.length) {
        for (i = 0; i < focusedNodes.length; i++) {
          if (focusedNodes[i] && !isNodeHiddenInTree(win, doc, focusedNodes[i])) {
            return true;
          }
        }
      }
    } catch (e) {}
  }
  if (typeof doc.querySelector === "function") {
    try {
      var direct = doc.querySelector(selector);
      if (direct && !isNodeHiddenInTree(win, doc, direct)) {
        return true;
      }
    } catch (e) {}
    if (tagFallback) {
      try {
        var fallback = doc.querySelector(tagFallback);
        if (fallback && hasClass(fallback, "zylon-focus") && !isNodeHiddenInTree(win, doc, fallback)) {
          return true;
        }
      } catch (e) {}
    }
  }
  return false;
}

function hasActiveInlinePreview(win, doc) {
  if (!doc || typeof doc.querySelector !== "function") return false;
  var preview = null;
  var selectors = YT_SELECTORS.inlinePreview;
  for (var i = 0; i < selectors.length; i++) {
    try {
      var candidate = doc.querySelector(selectors[i]);
      if (candidate && !isNodeHiddenInTree(win, doc, candidate)) {
        preview = candidate;
        break;
      }
    } catch (e) {}
  }
  if (!preview) return false;
  if (hasClass(preview, "zylon-focus")) return true;
  if (typeof preview.querySelector === "function") {
    try {
      if (preview.querySelector(".zylon-focus")) return true;
    } catch (e) {}
    try {
      var previewVideo = preview.querySelector("video");
      if (previewVideo && !previewVideo.paused && !previewVideo.ended) return true;
    } catch (e) {}
  }
  // If an inline preview player is visible and no visible watch page root exists, treat as preview.
  var watchNodes = queryAll("watchPage", doc);
  for (var j = 0; j < watchNodes.length; j++) {
    if (!isNodeHiddenInTree(win, doc, watchNodes[j])) {
      return false;
    }
  }
  return true;
}

// Canonical Real-TV watch-page detector (ES5 / Chromium 38-47 safe).
// Returns true ONLY when:
//   - location.hash matches /^#\/watch(?:[?&]|$)/i AND contains [?&]v=[^&]+
//   - NOT on Shorts (ytlr-shorts-page.zylon-focus)
//   - NOT on visible focused Browse/Search (ytlr-browse-page.zylon-focus / ytlr-search-page.zylon-focus)
//   - NOT on an active Home/Browse inline preview (ytlr-inline-preview-player / #inline-preview-player)
function isWatchPageActive(win, doc) {
  var w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  var d =
    doc !== undefined
      ? doc
      : w && w.document
        ? w.document
        : typeof document !== "undefined"
          ? document
          : null;
  if (!w || !w.location) return false;
  var hash = "";
  try {
    hash = String(w.location.hash || "");
  } catch (e) {
    return false;
  }
  if (!/^#\/watch(?:[?&]|$)/i.test(hash) || !/[?&]v=[^&]+/.test(hash)) {
    return false;
  }
  if (!d) return true;
  if (hasVisibleFocusedElement(w, d, "ytlr-shorts-page.zylon-focus", "ytlr-shorts-page")) {
    return false;
  }
  if (hasVisibleFocusedElement(w, d, "ytlr-browse-page.zylon-focus", "ytlr-browse-page")) {
    return false;
  }
  if (hasVisibleFocusedElement(w, d, "ytlr-search-page.zylon-focus", "ytlr-search-page")) {
    return false;
  }
  if (hasVisibleFocusedElement(w, d, "ytlr-inline-preview-player.zylon-focus", "ytlr-inline-preview-player")) {
    return false;
  }
  if (hasVisibleFocusedElement(w, d, "#inline-preview-player.zylon-focus", "#inline-preview-player")) {
    return false;
  }
  if (hasActiveInlinePreview(w, d)) {
    return false;
  }
  return true;
}

function isTextInputElement(el) {
  if (!el) return false;
  var tag = "";
  try {
    tag = String(el.tagName || "").toUpperCase();
  } catch (e) {}
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  return false;
}

function isTextInputActive(event, doc) {
  if (event && event.target && isTextInputElement(event.target)) return true;
  var d = resolveRoot(doc);
  if (d && d.activeElement && isTextInputElement(d.activeElement)) return true;
  return false;
}

function checkSelectorHealth(doc) {
  var container = resolveRoot(doc);
  var results = {};
  var missingKeys = [];
  var okCount = 0;

  for (var i = 0; i < CORE_HEALTH_KEYS.length; i++) {
    var key = CORE_HEALTH_KEYS[i];
    var list = resolveSelectorList(key);
    var matchedSelector = null;
    if (container && typeof container.querySelector === "function") {
      for (var j = 0; j < list.length; j++) {
        try {
          if (container.querySelector(list[j])) {
            matchedSelector = list[j];
            break;
          }
        } catch (e) {}
      }
    }
    var ok = matchedSelector !== null;
    if (ok) okCount += 1;
    else missingKeys.push(key);
    results[key] = {
      ok: ok,
      matchedSelector: matchedSelector,
      selectors: list.slice(),
    };
  }

  var report = {
    checkedAt: Date.now(),
    okCount: okCount,
    totalCount: CORE_HEALTH_KEYS.length,
    missingKeys: missingKeys,
    results: results,
  };

  if (typeof setSelectorHealthState === "function") {
    try {
      setSelectorHealthState(report);
    } catch (e) {}
  }

  return report;
}

function isInlinePreviewVideo(el) {
  if (!el) return false;
  var closestFn = el["closest"];
  if (typeof closestFn === "function") {
    try {
      if (closestFn.call(el, "ytlr-inline-preview-player, #inline-preview-player")) return true;
    } catch (e) {}
  }
  var node = el.parentNode;
  var depth = 0;
  while (node && depth < 12) {
    var tag = node.tagName ? String(node.tagName).toLowerCase() : "";
    if (tag === "ytlr-inline-preview-player" || node.id === "inline-preview-player") {
      return true;
    }
    node = node.parentNode;
    depth += 1;
  }
  return false;
}

export {
  YT_SELECTORS,
  queryOne,
  queryAll,
  isElementClosingOrHidden,
  hasOpenOverlayInDom,
  isWatchPageActive,
  isTextInputActive,
  isInlinePreviewVideo,
  checkSelectorHealth,
  getActiveScopeRoot,
};
