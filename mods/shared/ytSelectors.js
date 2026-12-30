// Centralized YouTube TV (Leanback) DOM selector registry & health checker (ES5-safe).

import { setSelectorHealthState } from "../core/runtimeState.js";

var OVERLAY_PANELS = [
  "yt-unified-overlay-stage ytlr-overlay-panel-renderer",
  "ytlr-engagement-panel-section-list-renderer",
];
var OVERLAY_POPUPS = [
  "yt-unified-overlay-stage ytlr-overlay-section-renderer",
  "yt-unified-overlay-stage ytlr-animated-overlay",
  "yt-unified-overlay-stage ytlr-dialog-layout-renderer",
  "yt-unified-overlay-stage ytlr-dialog-renderer",
  "ytlr-popup-container ytlr-overlay-section-renderer",
  "ytlr-popup-container ytlr-overlay-panel-renderer",
  "ytlr-popup-container ytlr-dialog-renderer",
];
var OVERLAY_MODALS = [
  "ytlr-dialog-layout-renderer",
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

var TILE_TITLE_FALLBACK_SELECTORS = [
  "ytlr-tile-metadata-renderer yt-core-attributed-string",
  "ytlr-tile-metadata-renderer yt-formatted-string",
  "yt-lockup-metadata-view-model yt-core-attributed-string",
  "yt-lockup-metadata-view-model yt-formatted-string",
  "yt-formatted-string.title",
  ".title",
  "h3",
  '[role="heading"]',
];

var YT_SELECTORS = {
  video: ["video", ".html5-video-player video", "ytlr-player video"],
  player: ["#movie_player", ".html5-video-player", "ytlr-player", "#ytlr-player__player-container-player"],
  playerContainer: ["ytlr-player-container", "#ytlr-player__player-container"],
  watchPage: ["ytlr-watch-default", "ytlr-watch-page", "ytlr-player-page", "ytlr-watch-metadata"],
  browsePage: ["ytlr-surface-page", "ytlr-tv-browse-renderer", "ytlr-browse-page"],
  searchPage: ["ytlr-classic-search-page", "ytlr-search-page"],
  inlinePreview: ["ytlr-playback-preview", "ytlr-inline-preview-player", "#inline-preview-player"],
  progressBar: [
    "ytlr-progress-bar",
    "ytlr-multi-markers-player-bar-renderer",
    ".ytp-progress-bar",
  ],
  playhead: ["ytlr-playhead"],
  playerControls: [
    "ytlr-player-actions-container",
    "ytlr-progress-bar",
  ],
  toast: [
    "yt-overlay-toast-renderer",
    "yt-toast-stage yt-overlay-toast-renderer",
    "ytlr-toast",
    "paper-toast",
  ],
  thumbnail: ["ytlr-thumbnail-details", "ytlr-tile-renderer ytlr-thumbnail-details"],
  overlayContainer: [
    "yt-unified-overlay-stage",
    "ytlr-popup-container",
    "ytlr-overlay-layer",
    "ytlr-engagement-panel-section-list-renderer",
  ],
  overlayPanels: OVERLAY_PANELS,
  overlayPanelInner: ["ytlr-animated-overlay"],
  overlayPopups: OVERLAY_POPUPS,
  overlayModals: OVERLAY_MODALS,
  overlayAll: OVERLAY_PANELS.concat(OVERLAY_POPUPS, OVERLAY_MODALS),
  tile: ["ytlr-tile-renderer", "yt-lockup-view-model"],
  focusedTile: ["ytlr-tile-renderer.zylon-focus", "yt-lockup-view-model.zylon-focus", ".zylon-focus"],
  liveBadge: [
    ".ytp-live-badge",
    "ytlr-live-badge",
    'yt-badge[aria-label="LIVE"]',
    "yt-thumbnail-badge-view-model",
    'ytlr-badge-renderer[aria-label="LIVE"]',
    'ytlr-badge-renderer[aria-label="Live"]',
    '[aria-label="LIVE"]',
    '[aria-label="Live"]',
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

var OVERLAY_DIRECT_IDS = [
  "axo-video-details-modal",
  "axotube-share-qr-modal",
  "axo-audio-mode-overlay",
  "axo-sleep-timer-overlay",
];
var OVERLAY_DIRECT_TAGS = [
  "ytlr-engagement-panel-section-list-renderer",
  "ytlr-dialog-layout-renderer",
  "ytlr-modal-dialog-renderer",
  "ytlr-modal-overlay-renderer",
  "ytlr-dialog-renderer",
];
var OVERLAY_STAGE_CHILD_SELECTOR =
  "ytlr-overlay-panel-renderer, ytlr-overlay-section-renderer, ytlr-animated-overlay, ytlr-dialog-layout-renderer, ytlr-dialog-renderer";
var OVERLAY_POPUP_CHILD_SELECTOR =
  "ytlr-overlay-section-renderer, ytlr-overlay-panel-renderer, ytlr-dialog-renderer";
var CORE_HEALTH_KEYS = ["video", "player", "watchPage", "overlayContainer", "tile"];

function resolveRoot(root) {
  if (root) return root;
  return typeof document !== "undefined" ? document : null;
}

function resolveWin(winOverride, doc) {
  if (winOverride !== undefined) return winOverride;
  if (doc && doc.defaultView) return doc.defaultView;
  return typeof window !== "undefined" ? window : null;
}

function getPageType(doc) {
  var d = resolveRoot(doc);
  if (!d || !d.body) return "";
  var body = d.body;
  if (body.classList && typeof body.classList.length === "number") {
    try {
      for (var i = 0; i < body.classList.length; i++) {
        var cls = String(body.classList[i] || "");
        if (cls.indexOf("WEB_PAGE_TYPE_") === 0) return cls;
      }
    } catch (e) {}
  }
  if (typeof body.className === "string" && body.className) {
    var parts = body.className.split(/\s+/);
    for (var j = 0; j < parts.length; j++) {
      if (parts[j] && parts[j].indexOf("WEB_PAGE_TYPE_") === 0) return parts[j];
    }
  }
  return "";
}

var TILE_NON_TITLE_ANCESTORS = {
  "yt-badge": 1,
  "ytlr-badge-renderer": 1,
  "ytlr-line": 1,
  "ytlr-line-renderer": 1,
  "yt-metadata-row": 1,
  "yt-thumbnail-badge-view-model": 1,
};

function isInsideTileBadgeOrLine(el, stopEl) {
  var node = el;
  var depth = 0;
  while (node && node !== stopEl && depth < 8) {
    var tag = node.tagName ? String(node.tagName).toLowerCase() : "";
    if (TILE_NON_TITLE_ANCESTORS[tag]) return true;
    if (typeof node.getAttribute === "function") {
      try {
        if (node.getAttribute("idomkey") === "label") return true;
      } catch (e) {}
    }
    node = node.parentNode;
    depth += 1;
  }
  return false;
}

function findTileTitleElement(tileEl) {
  if (!tileEl) return null;
  var ownerDoc = tileEl.ownerDocument || (typeof document !== "undefined" ? document : null);
  if (typeof tileEl.querySelector === "function") {
    var metaCandidates = ["ytlr-tile-metadata-renderer", "yt-lockup-metadata-view-model"];
    for (var m = 0; m < metaCandidates.length; m++) {
      try {
        var meta = tileEl.querySelector(metaCandidates[m]);
        if (meta && typeof meta.getAttribute === "function") {
          var labelledBy = meta.getAttribute("aria-labelledby");
          if (typeof labelledBy === "string" && labelledBy.trim()) {
            var firstId = labelledBy.trim().split(/\s+/)[0];
            if (firstId) {
              var byId =
                (ownerDoc && typeof ownerDoc.getElementById === "function"
                  ? ownerDoc.getElementById(firstId)
                  : null) ||
                tileEl.querySelector('[id="' + firstId.replace(/"/g, '\\"') + '"]');
              if (byId && !isInsideTileBadgeOrLine(byId, tileEl)) return byId;
            }
          }
        }
      } catch (e) {}
    }
    var hasQsa = typeof tileEl.querySelectorAll === "function";
    for (var i = 0; i < TILE_TITLE_FALLBACK_SELECTORS.length; i++) {
      try {
        if (hasQsa) {
          var list = tileEl.querySelectorAll(TILE_TITLE_FALLBACK_SELECTORS[i]);
          for (var j = 0; list && j < list.length; j++) {
            if (list[j] && !isInsideTileBadgeOrLine(list[j], tileEl)) return list[j];
          }
        } else {
          var el = tileEl.querySelector(TILE_TITLE_FALLBACK_SELECTORS[i]);
          if (el && !isInsideTileBadgeOrLine(el, tileEl)) return el;
        }
      } catch (e) {}
    }
  }
  return null;
}

function isVirtualListWrapper(el) {
  return !!(
    el &&
    el.tagName &&
    String(el.tagName).toLowerCase() === "div" &&
    el.parentNode &&
    el.parentNode.tagName &&
    String(el.parentNode.tagName).toLowerCase() === "yt-virtual-list"
  );
}

function getActiveScopeRoot(doc, scopeType) {
  var d = resolveRoot(doc);
  if (!d) return null;
  if (typeof d.querySelector === "function") {
    var candidates;
    if (scopeType === "watch" || scopeType === "player") {
      candidates = [
        "ytlr-watch-default",
        "ytlr-watch-page",
        "ytlr-player-page",
        "ytlr-player-container",
        ".html5-video-player",
      ];
    } else if (scopeType === "browse") {
      candidates = [
        "ytlr-surface-page.zylon-focus",
        "ytlr-classic-search-page.zylon-focus",
        "ytlr-browse-page.zylon-focus",
        "ytlr-search-page.zylon-focus",
      ];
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
    try { if (el.classList.contains(className)) return true; } catch (e) {}
  }
  return typeof el.className === "string" && (" " + el.className + " ").replace(/\s+/g, " ").indexOf(" " + className + " ") !== -1;
}

function hasZeroRect(el) {
  if (!el) return true;
  if (typeof el.getClientRects === "function" && typeof el.getBoundingClientRect === "function") {
    try {
      var rects = el.getClientRects();
      if (!rects || !rects.length) return true;
      for (var i = 0; i < rects.length; i++) {
        var r = rects[i];
        if (r && (typeof r.width !== "number" || typeof r.height !== "number" || (r.width > 0 && r.height > 0))) return false;
      }
      return true;
    } catch (e) {}
  }
  return false;
}

var OVERLAY_CACHE_TTL_MS = 150;
var overlayCacheDoc = null;
var overlayCacheValue = false;
var overlayCacheTime = 0;
var overlayCacheValid = false;
var overlayCacheFlushDepth = 0;
var watchActiveFlushValid = false;
var watchActiveFlushWin = null;
var watchActiveFlushDoc = null;
var watchActiveFlushHash = "";
var watchActiveFlushValue = false;
var computedHiddenCache = null;
var ttlHiddenCache = null;
var ttlHiddenCacheAt = 0;
var ttlHiddenCacheGen = -1;
var ttlHiddenCacheWin = null;

function getOverlayCacheNow() {
  if (typeof performance !== "undefined" && performance && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now ? Date.now() : new Date().getTime();
}

function invalidateOverlayCache() {
  overlayCacheValid = false;
  overlayCacheDoc = null;
  overlayCacheTime = 0;
  watchActiveFlushValid = false;
  watchActiveFlushWin = null;
  watchActiveFlushDoc = null;
  watchActiveFlushHash = "";
  computedHiddenCache = null;
  ttlHiddenCache = null;
  ttlHiddenCacheAt = 0;
  ttlHiddenCacheGen = -1;
  ttlHiddenCacheWin = null;
}

function beginOverlayCacheFlush() {
  if (overlayCacheFlushDepth === 0) {
    invalidateOverlayCache();
    if (typeof WeakMap === "function") computedHiddenCache = new WeakMap();
  }
  overlayCacheFlushDepth += 1;
}

function endOverlayCacheFlush() {
  if (overlayCacheFlushDepth > 0) {
    overlayCacheFlushDepth -= 1;
  }
  if (overlayCacheFlushDepth === 0) {
    watchActiveFlushValid = false;
    watchActiveFlushWin = null;
    watchActiveFlushDoc = null;
    watchActiveFlushHash = "";
    computedHiddenCache = null;
  }
}

function isCheaplyClosingOrHidden(el) {
  if (!el) return true;
  if (el.hidden === true) return true;
  if (el.style) {
    if (el.style.display === "none") return true;
    if (el.style.visibility === "hidden") return true;
    if (el.style.opacity === "0") return true;
  }
  if (typeof el.getAttribute === "function") {
    try {
      if (el.getAttribute("aria-hidden") === "true") return true;
      if (el.getAttribute("hidden") !== null) return true;
    } catch (e) {}
  }
  if (hasClass(el, "zylon-hidden")) return true;
  return false;
}

function hasComputedHiddenStyle(el, win) {
  if (!el || !win || typeof win.getComputedStyle !== "function") return false;
  if (computedHiddenCache && computedHiddenCache.has(el)) {
    return computedHiddenCache.get(el);
  }
  var useTtl = typeof win.__AXOTUBE_INVALIDATE_GCS_CACHE__ === "function" && typeof WeakMap === "function";
  var now = 0;
  if (useTtl) {
    now = getOverlayCacheNow();
    var curGen = typeof win.__AXOTUBE_GCS_GEN__ === "number" ? win.__AXOTUBE_GCS_GEN__ : -1;
    if (
      ttlHiddenCache &&
      ttlHiddenCacheWin === win &&
      ttlHiddenCacheGen === curGen &&
      now - ttlHiddenCacheAt >= 0 &&
      now - ttlHiddenCacheAt < OVERLAY_CACHE_TTL_MS
    ) {
      if (ttlHiddenCache.has(el)) {
        var cachedVal = ttlHiddenCache.get(el);
        if (computedHiddenCache) computedHiddenCache.set(el, cachedVal);
        return cachedVal;
      }
    } else {
      ttlHiddenCache = new WeakMap();
      ttlHiddenCacheAt = now;
      ttlHiddenCacheGen = curGen;
      ttlHiddenCacheWin = win;
    }
  }
  var hidden = false;
  try {
    var st = win.getComputedStyle(el);
    if (st && (st.display === "none" || st.visibility === "hidden" || st.opacity === "0")) {
      hidden = true;
    }
  } catch (e) {}
  if (computedHiddenCache) {
    computedHiddenCache.set(el, hidden);
  }
  if (useTtl && ttlHiddenCache) {
    ttlHiddenCache.set(el, hidden);
  }
  return hidden;
}

var HIDDEN_CHECK_ROOT_TAGS = {
  "ytlr-surface-page": 1,
  "ytlr-watch-default": 1,
  "ytlr-watch-page": 1,
  "ytlr-player-page": 1,
  "ytlr-browse-page": 1,
  "ytlr-search-page": 1,
  "ytlr-classic-search-page": 1,
  "ytlr-shorts-page": 1,
  "ytlr-playback-preview": 1,
  "ytlr-inline-preview-player": 1,
  "ytlr-overlay-panel-renderer": 1,
  "ytlr-overlay-section-renderer": 1,
  "ytlr-animated-overlay": 1,
  "ytlr-engagement-panel-section-list-renderer": 1,
  "ytlr-modal-dialog-renderer": 1,
  "ytlr-dialog-renderer": 1,
  "yt-unified-overlay-stage": 1,
  "ytlr-popup-container": 1,
  "ytlr-player": 1,
  "ytlr-screen": 1,
  "ytlr-section-list-renderer": 1,
  "ytlr-pivot": 1,
  "ytlr-watch-next-shelf": 1,
  "ytlr-video-with-context-renderer": 1,
};

function hasAncestorHidingHint(el) {
  if (!el) return false;
  if (el.style && (el.style.display || el.style.visibility || el.style.opacity)) {
    return true;
  }
  if (typeof el.getAttribute === "function") {
    if (el.getAttribute("active") === "false") return true;
  }
  var cls = typeof el.className === "string" ? el.className : "";
  if (cls) {
    var lower = cls.toLowerCase();
    if (
      lower.indexOf("hidden") !== -1 ||
      lower.indexOf("hide") !== -1 ||
      lower.indexOf("close") !== -1 ||
      lower.indexOf("closing") !== -1 ||
      lower.indexOf("collapsed") !== -1 ||
      lower.indexOf("invisible") !== -1 ||
      lower.indexOf("zylon-inactive") !== -1 ||
      lower.indexOf("offscreen") !== -1
    ) {
      return true;
    }
  }
  return false;
}

function isSelfClosingOrHidden(el, win) {
  if (isCheaplyClosingOrHidden(el)) return true;
  if (hasComputedHiddenStyle(el, win)) return true;
  return false;
}

function isElementClosingOrHidden(el, win) {
  if (isCheaplyClosingOrHidden(el)) return true;
  var w = resolveWin(win, el && el.ownerDocument);
  var innerList = YT_SELECTORS.overlayPanelInner;
  var innerNodes = null;
  if (typeof el.getElementsByTagName === "function") {
    for (var i = 0; i < innerList.length; i++) {
      try {
        var inList = el.getElementsByTagName(innerList[i]);
        if (inList && inList.length) {
          var innerFast = inList[0];
          if (isCheaplyClosingOrHidden(innerFast)) return true;
          if (!innerNodes) innerNodes = [];
          innerNodes.push(innerFast);
        }
      } catch (e) {}
    }
  } else if (typeof el.querySelector === "function") {
    for (var qi = 0; qi < innerList.length; qi++) {
      try {
        var inner = el.querySelector(innerList[qi]);
        if (inner) {
          if (isCheaplyClosingOrHidden(inner)) return true;
          if (!innerNodes) innerNodes = [];
          innerNodes.push(inner);
        }
      } catch (e) {}
    }
  }
  var parent = el.parentNode;
  var depth = 0;
  while (parent && depth < 4) {
    if (parent.nodeType && parent.nodeType !== 1) break;
    if (isCheaplyClosingOrHidden(parent)) return true;
    if (hasAncestorHidingHint(parent) && hasComputedHiddenStyle(parent, w)) return true;
    parent = parent.parentNode;
    depth += 1;
  }
  if (hasComputedHiddenStyle(el, w)) return true;
  if (innerNodes) {
    for (var j = 0; j < innerNodes.length; j++) {
      if (hasComputedHiddenStyle(innerNodes[j], w)) return true;
    }
  }
  if (hasZeroRect(el)) return true;
  return false;
}

function hasVisibleInList(list, w) {
  if (!list || !list.length) return false;
  for (var i = 0; i < list.length; i++) {
    if (!isElementClosingOrHidden(list[i], w)) return true;
  }
  return false;
}

function hasVisibleInScopedContainers(container, tagName, childSelector, w) {
  var containers = container.getElementsByTagName(tagName);
  if (!containers || !containers.length) return false;
  for (var c = 0; c < containers.length; c++) {
    var root = containers[c];
    if (!root || (root.children && root.children.length === 0)) continue;
    if (typeof root.querySelectorAll !== "function") continue;
    var matches = root.querySelectorAll(childSelector);
    if (hasVisibleInList(matches, w)) return true;
  }
  return false;
}

function checkOpenOverlayFast(container, w) {
  var i;
  if (typeof container.getElementById === "function") {
    for (i = 0; i < OVERLAY_DIRECT_IDS.length; i++) {
      var byId = container.getElementById(OVERLAY_DIRECT_IDS[i]);
      if (byId && !isElementClosingOrHidden(byId, w)) return true;
    }
  }
  for (i = 0; i < OVERLAY_DIRECT_TAGS.length; i++) {
    if (hasVisibleInList(container.getElementsByTagName(OVERLAY_DIRECT_TAGS[i]), w)) return true;
  }
  if (typeof container.getElementsByClassName === "function") {
    if (hasVisibleInList(container.getElementsByClassName("axo-settings-open"), w)) return true;
  }
  if (hasVisibleInScopedContainers(container, "yt-unified-overlay-stage", OVERLAY_STAGE_CHILD_SELECTOR, w)) return true;
  if (hasVisibleInScopedContainers(container, "ytlr-popup-container", OVERLAY_POPUP_CHILD_SELECTOR, w)) return true;
  if (typeof container.querySelectorAll === "function") {
    if (hasVisibleInList(container.querySelectorAll("[role='dialog']"), w)) return true;
  }
  return false;
}

function hasOpenOverlayInDom(doc, win, opts) {
  var container = resolveRoot(doc);
  if (!container) return false;
  var bypassCache = !!(opts && opts.bypassCache);
  var canUseCache =
    !bypassCache &&
    (overlayCacheFlushDepth > 0 ||
      (typeof performance !== "undefined" && performance && typeof performance.now === "function"));
  if (canUseCache && overlayCacheValid && overlayCacheDoc === container) {
    var nowCached = getOverlayCacheNow();
    if (nowCached - overlayCacheTime >= 0 && nowCached - overlayCacheTime < OVERLAY_CACHE_TTL_MS) {
      return overlayCacheValue;
    }
  }
  var w = resolveWin(win, container);
  var result = false;
  var prevCache = computedHiddenCache;
  if (!prevCache && typeof WeakMap === "function") computedHiddenCache = new WeakMap();
  try {
    if (typeof container.getElementsByTagName === "function") {
      result = checkOpenOverlayFast(container, w);
    } else {
      result = hasVisibleInList(queryAll("overlayAll", container), w);
    }
  } catch (e) {} finally {
    computedHiddenCache = prevCache;
  }
  if (canUseCache) {
    overlayCacheDoc = container;
    overlayCacheValue = result;
    overlayCacheTime = getOverlayCacheNow();
    overlayCacheValid = true;
  }
  return result;
}

function isNodeHiddenInTree(win, doc, el) {
  var node = el;
  var depth = 0;
  while (node && node !== doc && depth < 12) {
    if (node.nodeType && node.nodeType !== 1) break;
    if (isCheaplyClosingOrHidden(node)) return true;
    var tag = node.tagName ? String(node.tagName).toLowerCase() : "";
    if (
      node === el ||
      HIDDEN_CHECK_ROOT_TAGS[tag] ||
      hasAncestorHidingHint(node)
    ) {
      if (hasComputedHiddenStyle(node, win)) return true;
    }
    node = node.parentNode;
    depth += 1;
  }
  return false;
}

function hasFocusChild(el, win, doc) {
  if (!el || typeof el.querySelectorAll !== "function") return false;
  try {
    var d = el.querySelectorAll(".zylon-focus");
    for (var i = 0; d && i < d.length; i++) {
      if (d[i] && d[i] !== el && !isNodeHiddenInTree(win, doc, d[i])) return true;
    }
  } catch (e) {}
  return false;
}

function getFocusedLeaf(doc, win) {
  var d = resolveRoot(doc);
  if (!d) return null;
  var w = resolveWin(win, d);
  var active = null;
  try { active = d.activeElement || null; } catch (e) {}
  if (active) {
    var tag = String(active.tagName || "").toUpperCase();
    if (tag && tag !== "BODY" && tag !== "HTML" && !isNodeHiddenInTree(w, d, active) && !hasFocusChild(active, w, d)) {
      return active;
    }
  }
  var list = null;
  if (typeof d.getElementsByClassName === "function") {
    try { list = d.getElementsByClassName("zylon-focus"); } catch (e) {}
  } else if (typeof d.querySelectorAll === "function") {
    try { list = d.querySelectorAll(".zylon-focus"); } catch (e) {}
  }
  if (list && list.length) {
    // O(n) single pass picking the last-deepest visible .zylon-focus element (stable on Chromium 38-56).
    var bestEl = null;
    var bestDepth = -1;
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (!el || isCheaplyClosingOrHidden(el)) continue;
      var depth = 0;
      var cur = el;
      while (cur && cur.parentNode && depth < 64) { cur = cur.parentNode; depth += 1; }
      if (depth >= bestDepth && !isNodeHiddenInTree(w, d, el)) {
        bestEl = el;
        bestDepth = depth;
      }
    }
    if (bestEl) return bestEl;
  }
  return active;
}

function isPlayerControlsVisible(doc, win) {
  var d = resolveRoot(doc);
  if (!d) return false;
  var w = resolveWin(win, d);
  var prevCache = computedHiddenCache;
  if (!prevCache && typeof WeakMap === "function") computedHiddenCache = new WeakMap();
  try {
    if (typeof d.getElementsByTagName === "function") {
      var tags = ["ytlr-progress-bar", "ytlr-player-actions-container"];
      for (var t = 0; t < tags.length; t++) {
        var list = null;
        try { list = d.getElementsByTagName(tags[t]); } catch (e) {}
        for (var j = 0; list && j < list.length; j++) {
          if (list[j] && !isNodeHiddenInTree(w, d, list[j]) && !hasZeroRect(list[j])) return true;
        }
      }
      return false;
    }
    var nodes = queryAll(["ytlr-progress-bar", "ytlr-player-actions-container"], d);
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i] && !isNodeHiddenInTree(w, d, nodes[i]) && !hasZeroRect(nodes[i])) return true;
    }
    return false;
  } finally {
    computedHiddenCache = prevCache;
  }
}

function hasVisibleFocusedElement(win, doc, selector, tagFallback) {
  if (!doc) return false;
  var requireFocusClass = typeof selector === "string" && selector.indexOf(".zylon-focus") !== -1;
  var i;
  // Fast path: live O(1) tag/id lookup avoids up to 3 full-DOM CSS selector queries per check.
  if (tagFallback && typeof tagFallback === "string") {
    if (tagFallback.charAt(0) === "#" && typeof doc.getElementById === "function") {
      try {
        var byId = doc.getElementById(tagFallback.slice(1));
        if (!byId) return false;
        return (!requireFocusClass || hasClass(byId, "zylon-focus")) && !isNodeHiddenInTree(win, doc, byId);
      } catch (e) {}
    } else if (tagFallback.charAt(0) !== "." && typeof doc.getElementsByTagName === "function") {
      try {
        var byTag = doc.getElementsByTagName(tagFallback);
        if (!byTag || !byTag.length) return false;
        for (i = 0; i < byTag.length; i++) {
          var tNode = byTag[i];
          if (
            tNode &&
            (!requireFocusClass || hasClass(tNode, "zylon-focus")) &&
            !isNodeHiddenInTree(win, doc, tNode)
          ) {
            return true;
          }
        }
        return false;
      } catch (e) {}
    }
  }
  var scope = getActiveScopeRoot(doc, "container") || doc;
  if (typeof scope.querySelectorAll === "function") {
    try {
      var focusedNodes = scope.querySelectorAll(selector);
      if (focusedNodes && focusedNodes.length) {
        for (i = 0; i < focusedNodes.length; i++) {
          var node = focusedNodes[i];
          if (
            node &&
            (!requireFocusClass || hasClass(node, "zylon-focus")) &&
            !isNodeHiddenInTree(win, doc, node)
          ) {
            return true;
          }
        }
      }
    } catch (e) {}
  }
  if (typeof doc.querySelector === "function") {
    try {
      var direct = doc.querySelector(selector);
      if (
        direct &&
        (!requireFocusClass || hasClass(direct, "zylon-focus")) &&
        !isNodeHiddenInTree(win, doc, direct)
      ) {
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
  if (!doc) return false;
  var preview = null;
  var selectors = YT_SELECTORS.inlinePreview;
  var hasTag = typeof doc.getElementsByTagName === "function";
  var hasId = typeof doc.getElementById === "function";
  var hasQs = typeof doc.querySelector === "function";
  for (var i = 0; i < selectors.length; i++) {
    try {
      var sel = selectors[i];
      var candidate = null;
      if (sel.charAt(0) === "#" && hasId) {
        candidate = doc.getElementById(sel.slice(1));
      } else if (sel.charAt(0) !== "." && sel.indexOf(" ") === -1 && hasTag) {
        var cList = doc.getElementsByTagName(sel);
        if (cList && cList.length) {
          for (var ci = 0; ci < cList.length; ci++) {
            if (cList[ci] && !isNodeHiddenInTree(win, doc, cList[ci])) {
              candidate = cList[ci];
              break;
            }
          }
        }
      } else if (hasQs) {
        candidate = doc.querySelector(sel);
      }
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
  if (hasTag) {
    var watchTags = YT_SELECTORS.watchPage;
    for (var wt = 0; wt < watchTags.length; wt++) {
      try {
        var wList = doc.getElementsByTagName(watchTags[wt]);
        for (var wi = 0; wList && wi < wList.length; wi++) {
          if (wList[wi] && !isNodeHiddenInTree(win, doc, wList[wi])) return false;
        }
      } catch (e) {}
    }
    return true;
  }
  var watchNodes = queryAll("watchPage", doc);
  for (var j = 0; j < watchNodes.length; j++) {
    if (!isNodeHiddenInTree(win, doc, watchNodes[j])) {
      return false;
    }
  }
  return true;
}

// Canonical Real-TV watch-page detector (ES5-safe).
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
  if (
    overlayCacheFlushDepth > 0 &&
    watchActiveFlushValid &&
    watchActiveFlushWin === w &&
    watchActiveFlushDoc === d &&
    watchActiveFlushHash === hash
  ) {
    return watchActiveFlushValue;
  }
  var pageType = getPageType(d);
  if (pageType && pageType !== "WEB_PAGE_TYPE_WATCH") {
    if (overlayCacheFlushDepth > 0) {
      watchActiveFlushValid = true;
      watchActiveFlushWin = w;
      watchActiveFlushDoc = d;
      watchActiveFlushHash = hash;
      watchActiveFlushValue = false;
    }
    return false;
  }
  var nonWatch = [
    "ytlr-playback-preview",
    "ytlr-shorts-page",
    "ytlr-surface-page",
    "ytlr-classic-search-page",
    "ytlr-browse-page",
    "ytlr-search-page",
    "ytlr-inline-preview-player",
    "#inline-preview-player",
  ];
  var active = true;
  for (var i = 0; i < nonWatch.length; i++) {
    if (hasVisibleFocusedElement(w, d, nonWatch[i] + ".zylon-focus", nonWatch[i])) {
      active = false;
      break;
    }
  }
  if (active && hasActiveInlinePreview(w, d)) {
    active = false;
  }
  if (overlayCacheFlushDepth > 0) {
    watchActiveFlushValid = true;
    watchActiveFlushWin = w;
    watchActiveFlushDoc = d;
    watchActiveFlushHash = hash;
    watchActiveFlushValue = active;
  }
  return active;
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
      if (closestFn.call(el, "ytlr-playback-preview, ytlr-inline-preview-player, #inline-preview-player")) return true;
    } catch (e) {}
  }
  var node = el.parentNode;
  var depth = 0;
  while (node && depth < 12) {
    var tag = node.tagName ? String(node.tagName).toLowerCase() : "";
    if (tag === "ytlr-playback-preview" || tag === "ytlr-inline-preview-player" || node.id === "inline-preview-player") {
      return true;
    }
    node = node.parentNode;
    depth += 1;
  }
  return false;
}


var VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
var VIDEO_ID_PARAM_RE = /[?&#]v=([A-Za-z0-9_-]{11})/;
var VIDEO_ID_PATH_RE = /(?:youtu\.be\/|\/shorts\/|\/embed\/|\/live\/)([A-Za-z0-9_-]{11})/;

function extractVideoId(input) {
  if (!input) return "";
  var str = String(input).trim();
  if (!str) return "";
  if (VIDEO_ID_RE.test(str)) return str;
  var m = VIDEO_ID_PARAM_RE.exec(str);
  if (m && m[1]) return m[1];
  var pMatch = VIDEO_ID_PATH_RE.exec(str);
  if (pMatch && pMatch[1]) return pMatch[1];
  return "";
}

function getCurrentVideoId(winOverride) {
  var win = winOverride || (typeof window !== "undefined" ? window : null);
  if (!win || !win.location) return "";
  var hash = win.location.hash ? String(win.location.hash) : "";
  var fromHash = extractVideoId(hash);
  if (fromHash) return fromHash;
  var href = win.location.href ? String(win.location.href) : "";
  return extractVideoId(href);
}

export {
  extractVideoId,
  getCurrentVideoId,
  YT_SELECTORS,
  queryOne,
  queryAll,
  isElementClosingOrHidden,
  hasOpenOverlayInDom,
  invalidateOverlayCache,
  beginOverlayCacheFlush,
  endOverlayCacheFlush,
  getFocusedLeaf,
  isPlayerControlsVisible,
  isWatchPageActive,
  isTextInputActive,
  isInlinePreviewVideo,
  checkSelectorHealth,
  getActiveScopeRoot,
  getPageType,
  findTileTitleElement,
  isVirtualListWrapper,
};
