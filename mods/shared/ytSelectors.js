// Centralized YouTube TV (Leanback) DOM selector registry & health checker.
// Single source of truth for player, overlay, progress bar, tile, and live-stream
// selectors with ordered primary + fallback resolution.
// Strictly ES5 / Chromium 38-47 safe (no const/let, no arrows, no NodeList.forEach,
// no unguarded .closest()).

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
  ".axo-settings-open",
];

var YT_SELECTORS = {
  video: ["video", ".html5-video-player video", "ytlr-player video"],
  player: [".html5-video-player", "ytlr-player", "#ytlr-player__player-container-player"],
  playerContainer: ["ytlr-player-container", "#ytlr-player__player-container"],
  watchPage: ["ytlr-watch-default", "ytlr-player-page", "ytlr-watch-metadata"],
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
  if (hasClass(el, YT_SELECTORS.overlayClosingClass)) return true;
  if (el.style) {
    if (el.style.display === "none") return true;
    if (el.style.visibility === "hidden") return true;
  }
  if (typeof el.getAttribute === "function") {
    try {
      if (el.getAttribute("aria-hidden") === "true") return true;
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

  if (typeof window !== "undefined" && window) {
    try {
      window.__AXOTUBE_SELECTOR_HEALTH__ = report;
    } catch (e) {}
  }

  return report;
}

export {
  YT_SELECTORS,
  queryOne,
  queryAll,
  isElementClosingOrHidden,
  hasOpenOverlayInDom,
  checkSelectorHealth,
};
