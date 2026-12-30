// Off-screen row virtualizer for YouTube TV browse surfaces (Home, Channels, Search, Subscriptions).
// Keeps active focused row +/- 2 rows fully rendered; preserves exact wrapper height/minHeight on
// shelves strictly > 2 rows away while hiding inner children to skip off-screen layout/paint/decode.
// Never deletes or reparents YouTube's Incremental DOM nodes; restores synchronously before paint
// on focus move or Down/Up navigation.
// Strictly ES5 / Chromium 38-47 safe.
import { subscribeDom } from "../shared/domBus.js";
import { subscribeRoute } from "../shared/eventBus.js";
import { isNavBusy, getNavBusyRemainingMs } from "../shared/keyDispatcher.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { isWatchPageActive, hasOpenOverlayInDom } from "../shared/ytSelectors.js";
import { getDeviceBudget } from "../core/deviceBudget.js";
import { configRead } from "../config.js";

export var ROW_WINDOW_RADIUS = 2;
export var BLANK_IMG_DATA_URI = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
var BROWSE_ROOT_TAG = "ytlr-tv-browse-renderer";
var SHELF_TAG = "ytlr-shelf-renderer";
var THUMB_TAG = "ytlr-thumbnail-details";
var EVICTED_SRC_ATTR = "data-axo-src";
var EVICTED_SRCSET_ATTR = "data-axo-srcset";
var EVICTED_BG_ATTR = "data-axo-bg";
var SETTLE_DEFER_MIN_MS = 60;
var SETTLE_DEFER_PAD_MS = 40;

var initialized = false;
var boundDoc = null;
var boundWin = null;
var unsubDom = null;
var unsubRoute = null;
var onFocusInHandler = null;
var onKeyDownHandler = null;
var onResizeHandler = null;
var deferTimer = null;

var virtualizedList = [];
var virtualizedMap = typeof WeakMap === "function" ? new WeakMap() : null;
var heightCache = typeof WeakMap === "function" ? new WeakMap() : null;
var fallbackVirt = [];
var fallbackHeights = [];
var lastActiveIdx = -1;
var lastRoot = null;
var cachedBelowWindow = false;
var cachedBelowWindowRoot = null;

function isVirtualizerAllowed(win) {
  try {
    var w = win || boundWin || (typeof window !== "undefined" ? window : null);
    if (w && w.__AXOTUBE_DISABLE_ROW_VIRTUALIZER__ === true) return false;
    if (typeof configRead === "function" && configRead("enableDeviceBudget") === false) return false;
    if (typeof getDeviceBudget === "function") {
      var budget = getDeviceBudget();
      if (budget && budget.rowVirtualizer === false) return false;
    }
  } catch (e) {}
  return true;
}

function getDoc(docOverride) {
  return docOverride !== undefined ? docOverride : (boundDoc || (typeof document !== "undefined" ? document : null));
}

function getWin(winOverride, doc) {
  if (winOverride !== undefined) return winOverride;
  if (boundWin) return boundWin;
  if (doc && doc.defaultView) return doc.defaultView;
  return typeof window !== "undefined" ? window : null;
}

function getVirtEntry(shelf) {
  if (!shelf) return null;
  if (virtualizedMap) return virtualizedMap.get(shelf) || null;
  for (var i = 0; i < fallbackVirt.length; i++) {
    if (fallbackVirt[i].key === shelf) return fallbackVirt[i].val;
  }
  return null;
}

function setVirtEntry(shelf, entry) {
  if (!shelf) return;
  if (virtualizedMap) {
    if (entry) virtualizedMap.set(shelf, entry);
    else virtualizedMap.delete(shelf);
    return;
  }
  for (var i = 0; i < fallbackVirt.length; i++) {
    if (fallbackVirt[i].key === shelf) {
      if (entry) fallbackVirt[i].val = entry;
      else fallbackVirt.splice(i, 1);
      return;
    }
  }
  if (entry) fallbackVirt.push({ key: shelf, val: entry });
}

function getCachedHeight(shelf) {
  if (!shelf) return 0;
  if (heightCache) return heightCache.get(shelf) || 0;
  for (var i = 0; i < fallbackHeights.length; i++) {
    if (fallbackHeights[i].key === shelf) return fallbackHeights[i].val;
  }
  return 0;
}

function setCachedHeight(shelf, h) {
  if (!shelf || !(h > 0)) return;
  if (heightCache) {
    heightCache.set(shelf, h);
    return;
  }
  for (var i = 0; i < fallbackHeights.length; i++) {
    if (fallbackHeights[i].key === shelf) {
      fallbackHeights[i].val = h;
      return;
    }
  }
  fallbackHeights.push({ key: shelf, val: h });
}

function deleteCachedHeight(shelf) {
  if (!shelf) return;
  if (heightCache) {
    heightCache.delete(shelf);
    return;
  }
  for (var i = 0; i < fallbackHeights.length; i++) {
    if (fallbackHeights[i].key === shelf) {
      fallbackHeights.splice(i, 1);
      return;
    }
  }
}

function clearHeightCaches() {
  if (heightCache && typeof WeakMap === "function") heightCache = new WeakMap();
  fallbackHeights = [];
}

function findContainingShelfElement(node) {
  var cur = node;
  var depth = 0;
  while (cur && depth < 24) {
    var tag = cur.tagName ? String(cur.tagName).toLowerCase() : "";
    if (tag === SHELF_TAG) return cur;
    cur = cur.parentNode || null;
    depth += 1;
  }
  return null;
}

function hasClass(el, cls) {
  if (!el) return false;
  if (el.classList && typeof el.classList.contains === "function") {
    try { return !!el.classList.contains(cls); } catch (e) {}
  }
  var cn = typeof el.className === "string" ? el.className : "";
  return cn ? (" " + cn + " ").indexOf(" " + cls + " ") !== -1 : false;
}

function isHiddenNode(el) {
  if (!el) return true;
  if (el.hidden === true) return true;
  if (el.style && (el.style.display === "none" || el.style.visibility === "hidden")) return true;
  if (typeof el.getAttribute === "function") {
    try {
      if (el.getAttribute("aria-hidden") === "true") return true;
    } catch (e) {}
  }
  if (hasClass(el, "zylon-hidden")) return true;
  return false;
}

function isSafeBrowseRoute(win, doc) {
  if (!doc) return false;
  if (doc.hidden === true) return false;
  if (win && win.location && typeof win.location.hash === "string") {
    if (/^#\/watch(?:[?&]|$)/i.test(win.location.hash)) return false;
  }
  if (typeof isWatchPageActive === "function") {
    try {
      if (isWatchPageActive(win, doc)) return false;
    } catch (e) {}
  }
  if (typeof hasOpenOverlayInDom === "function") {
    try {
      if (hasOpenOverlayInDom(doc, win)) return false;
    } catch (e2) {}
  }
  return true;
}

function findActiveBrowseRoot(doc) {
  if (!doc || typeof doc.getElementsByTagName !== "function") return null;
  var roots = null;
  try { roots = doc.getElementsByTagName(BROWSE_ROOT_TAG); } catch (e) {}
  if (!roots || !roots.length) return null;
  var fallback = null;
  for (var i = 0; i < roots.length; i++) {
    var r = roots[i];
    if (!r || isHiddenNode(r)) continue;
    if (hasClass(r, "zylon-focus")) return r;
    if (!fallback) fallback = r;
  }
  return fallback;
}

function isNestedShelf(shelf, root) {
  var cur = shelf.parentNode;
  var depth = 0;
  while (cur && cur !== root && depth < 10) {
    if (cur.tagName && String(cur.tagName).toLowerCase() === SHELF_TAG) return true;
    cur = cur.parentNode;
    depth += 1;
  }
  return false;
}

function collectShelves(root) {
  var out = [];
  if (!root || typeof root.getElementsByTagName !== "function") return out;
  var list = null;
  try { list = root.getElementsByTagName(SHELF_TAG); } catch (e) {}
  if (!list || !list.length) return out;
  for (var i = 0; i < list.length; i++) {
    var shelf = list[i];
    if (!shelf || !shelf.parentNode) continue;
    if (isNestedShelf(shelf, root)) continue;
    out.push(shelf);
  }
  return out;
}

function findContainingShelfIndex(node, shelves) {
  if (!node || !shelves || !shelves.length) return -1;
  var cur = node;
  var depth = 0;
  while (cur && depth < 24) {
    var tag = cur.tagName ? String(cur.tagName).toLowerCase() : "";
    if (tag === SHELF_TAG) {
      var idx = shelves.indexOf(cur);
      if (idx !== -1) return idx;
    }
    cur = cur.parentNode || null;
    depth += 1;
  }
  return -1;
}

function resolveActiveShelfIndex(doc, root, shelves) {
  if (doc && doc.activeElement) {
    var fromActive = findContainingShelfIndex(doc.activeElement, shelves);
    if (fromActive !== -1) return fromActive;
  }
  if (root && typeof root.getElementsByClassName === "function") {
    var focused = null;
    try { focused = root.getElementsByClassName("zylon-focus"); } catch (e) {}
    if (focused && focused.length) {
      for (var i = focused.length - 1; i >= 0; i--) {
        var idx = findContainingShelfIndex(focused[i], shelves);
        if (idx !== -1) return idx;
      }
    }
  }
  if (lastRoot === root && lastActiveIdx >= 0 && lastActiveIdx < shelves.length) {
    return lastActiveIdx;
  }
  return 0;
}

function measureShelfHeight(shelf) {
  if (!shelf) return 0;
  var h = 0;
  if (typeof shelf.offsetHeight === "number" && shelf.offsetHeight > 0) {
    h = shelf.offsetHeight;
  } else if (typeof shelf.getBoundingClientRect === "function") {
    try {
      var rect = shelf.getBoundingClientRect();
      if (rect && typeof rect.height === "number" && rect.height > 0) h = rect.height;
    } catch (e) {}
  }
  if (h > 0) h = Math.round(h);
  return h;
}

function evictShelfImages(shelf) {
  if (!shelf || typeof shelf.getElementsByTagName !== "function") return 0;
  var evicted = 0;
  var imgs = null;
  try { imgs = shelf.getElementsByTagName("img"); } catch (e) {}
  if (imgs && imgs.length) {
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      if (!img || typeof img.getAttribute !== "function" || typeof img.setAttribute !== "function") continue;
      if (img.getAttribute(EVICTED_SRC_ATTR)) continue;
      var src = img.getAttribute("src") || img.src || "";
      if (!src || src.indexOf("data:") === 0) continue;
      try {
        img.setAttribute(EVICTED_SRC_ATTR, src);
        var srcset = img.getAttribute("srcset");
        if (srcset) {
          img.setAttribute(EVICTED_SRCSET_ATTR, srcset);
          if (typeof img.removeAttribute === "function") img.removeAttribute("srcset");
        }
        img.src = BLANK_IMG_DATA_URI;
        if (img.getAttribute("src") !== BLANK_IMG_DATA_URI) {
          img.setAttribute("src", BLANK_IMG_DATA_URI);
        }
        evicted += 1;
      } catch (e2) {}
    }
  }
  var thumbs = null;
  try { thumbs = shelf.getElementsByTagName(THUMB_TAG); } catch (e3) {}
  if (thumbs && thumbs.length) {
    for (var j = 0; j < thumbs.length; j++) {
      var t = thumbs[j];
      if (!t || !t.style || typeof t.getAttribute !== "function" || typeof t.setAttribute !== "function") continue;
      if (t.getAttribute(EVICTED_BG_ATTR)) continue;
      var bg = t.style.backgroundImage;
      if (!bg || typeof bg !== "string" || bg === "none") continue;
      if (bg.indexOf("url(") === -1 || bg.indexOf("data:") !== -1) continue;
      try {
        t.setAttribute(EVICTED_BG_ATTR, bg);
        t.style.backgroundImage = "none";
        evicted += 1;
      } catch (e4) {}
    }
  }
  return evicted;
}

function restoreShelfImages(shelf) {
  if (!shelf || typeof shelf.getElementsByTagName !== "function") return 0;
  var restored = 0;
  var imgs = null;
  try { imgs = shelf.getElementsByTagName("img"); } catch (e) {}
  if (imgs && imgs.length) {
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      if (!img || typeof img.getAttribute !== "function") continue;
      var saved = img.getAttribute(EVICTED_SRC_ATTR);
      if (saved) {
        try {
          var cur = img.getAttribute("src") || img.src || "";
          if (!cur || cur === BLANK_IMG_DATA_URI) {
            img.src = saved;
            if (typeof img.setAttribute === "function" && img.getAttribute("src") !== saved) {
              img.setAttribute("src", saved);
            }
          }
          if (typeof img.removeAttribute === "function") img.removeAttribute(EVICTED_SRC_ATTR);
          restored += 1;
        } catch (e2) {}
      }
      var savedSet = img.getAttribute(EVICTED_SRCSET_ATTR);
      if (savedSet) {
        try {
          if (!img.getAttribute("srcset") && typeof img.setAttribute === "function") {
            img.setAttribute("srcset", savedSet);
          }
          if (typeof img.removeAttribute === "function") img.removeAttribute(EVICTED_SRCSET_ATTR);
        } catch (e3) {}
      }
    }
  }
  var thumbs = null;
  try { thumbs = shelf.getElementsByTagName(THUMB_TAG); } catch (e4) {}
  if (thumbs && thumbs.length) {
    for (var j = 0; j < thumbs.length; j++) {
      var t = thumbs[j];
      if (!t || !t.style || typeof t.getAttribute !== "function") continue;
      var savedBg = t.getAttribute(EVICTED_BG_ATTR);
      if (savedBg) {
        try {
          var curBg = t.style.backgroundImage;
          if (!curBg || curBg === "none") {
            t.style.backgroundImage = savedBg;
          }
          if (typeof t.removeAttribute === "function") t.removeAttribute(EVICTED_BG_ATTR);
          restored += 1;
        } catch (e5) {}
      }
    }
  }
  return restored;
}

function restoreShelf(shelf) {
  var state = getVirtEntry(shelf);
  if (!state) return false;
  setVirtEntry(shelf, null);
  var idx = virtualizedList.indexOf(shelf);
  if (idx !== -1) virtualizedList.splice(idx, 1);

  if (shelf && shelf.style) {
    shelf.style.height = state.height;
    shelf.style.minHeight = state.minHeight;
    shelf.style.overflow = state.overflow;
    shelf.style.visibility = state.visibility;
    shelf.style.pointerEvents = state.pointerEvents;
  }
  restoreShelfImages(shelf);
  if (shelf && typeof shelf.removeAttribute === "function") {
    try { shelf.removeAttribute("data-axo-virt"); } catch (e) {}
  }
  return true;
}

function virtualizeShelf(shelf, heightPx) {
  if (!shelf || !shelf.style || !(heightPx > 0)) return false;
  if (getVirtEntry(shelf)) return false;
  if (isHiddenNode(shelf)) return false;
  var state = {
    height: shelf.style.height || "",
    minHeight: shelf.style.minHeight || "",
    overflow: shelf.style.overflow || "",
    visibility: shelf.style.visibility || "",
    pointerEvents: shelf.style.pointerEvents || "",
    heightPx: heightPx
  };
  // Keep layout box and inner DOM children intact (no display:none) so Zylon
  // focus hit-testing and other mods' inline display writes stay safe.
  shelf.style.height = heightPx + "px";
  shelf.style.minHeight = heightPx + "px";
  shelf.style.overflow = "hidden";
  shelf.style.visibility = "hidden";
  shelf.style.pointerEvents = "none";
  if (typeof shelf.setAttribute === "function") {
    try { shelf.setAttribute("data-axo-virt", "1"); } catch (e) {}
  }
  evictShelfImages(shelf);
  setVirtEntry(shelf, state);
  if (virtualizedList.indexOf(shelf) === -1) virtualizedList.push(shelf);
  return true;
}

export function restoreAllVirtualizedRows() {
  var count = 0;
  var snap = virtualizedList.slice();
  for (var i = 0; i < snap.length; i++) {
    if (restoreShelf(snap[i])) count += 1;
  }
  virtualizedList.length = 0;
  lastActiveIdx = -1;
  lastRoot = null;
  return count;
}

function clearDeferTimer() {
  if (typeof deferTimer === "function") {
    try { deferTimer(); } catch (e) {}
  }
  deferTimer = null;
}

function scheduleDeferredReconcile(delayMs) {
  if (deferTimer || typeof scheduleTimeout !== "function") return;
  var ms = typeof delayMs === "number" && delayMs > 0 ? delayMs : SETTLE_DEFER_MIN_MS;
  deferTimer = scheduleTimeout(function () {
    deferTimer = null;
    if (!initialized) return;
    reconcileBrowseRows(boundDoc, boundWin);
  }, ms);
}

export function reconcileBrowseRows(docOverride, winOverride, opts) {
  var o = opts || {};
  var doc = getDoc(docOverride);
  var win = getWin(winOverride, doc);
  if (!isVirtualizerAllowed(win) || !isSafeBrowseRoute(win, doc)) {
    restoreAllVirtualizedRows();
    return { activeIdx: -1, total: 0, virtualized: 0, restored: 0 };
  }
  var root = findActiveBrowseRoot(doc);
  if (!root) {
    restoreAllVirtualizedRows();
    return { activeIdx: -1, total: 0, virtualized: 0, restored: 0 };
  }
  if (lastRoot && lastRoot !== root) {
    restoreAllVirtualizedRows();
  }
  var shelves = collectShelves(root);
  var total = shelves.length;
  var windowSize = ROW_WINDOW_RADIUS * 2 + 1;
  if (total <= windowSize) {
    var smallActiveIdx = typeof o.activeIdx === "number" && o.activeIdx >= 0 && o.activeIdx < total
      ? o.activeIdx
      : resolveActiveShelfIndex(doc, root, shelves);
    var cleared = restoreAllVirtualizedRows();
    lastRoot = root;
    lastActiveIdx = total > 0 ? smallActiveIdx : -1;
    cachedBelowWindow = true;
    cachedBelowWindowRoot = root;
    return { activeIdx: lastActiveIdx, total: total, virtualized: 0, restored: cleared };
  }
  cachedBelowWindow = false;
  cachedBelowWindowRoot = null;

  var activeIdx = typeof o.activeIdx === "number" && o.activeIdx >= 0 && o.activeIdx < total
    ? o.activeIdx
    : resolveActiveShelfIndex(doc, root, shelves);
  lastRoot = root;
  lastActiveIdx = activeIdx;

  var minKeep = activeIdx - ROW_WINDOW_RADIUS;
  var maxKeep = activeIdx + ROW_WINDOW_RADIUS;
  var navBusy = !o.ignoreNavBusy && typeof isNavBusy === "function" && isNavBusy();
  var toHide = [];
  var needsDefer = false;

  // Phase 1 (READ-ONLY): Batch-measure uncached visible off-screen shelves BEFORE any style writes.
  if (!o.restoreOnly) {
    for (var m = 0; m < total; m++) {
      if (m >= minKeep && m <= maxKeep) continue;
      var mShelf = shelves[m];
      if (getVirtEntry(mShelf) || isHiddenNode(mShelf)) continue;
      var cached = getCachedHeight(mShelf);
      if (cached > 0) {
        toHide.push({ shelf: mShelf, height: cached });
        continue;
      }
      if (navBusy) {
        needsDefer = true;
        continue;
      }
      var measured = measureShelfHeight(mShelf);
      if (measured > 0) {
        setCachedHeight(mShelf, measured);
        toHide.push({ shelf: mShelf, height: measured });
      }
    }
  }

  // Phase 2 (WRITE-ONLY): Restore rows entering the active window synchronously (zero layout reads).
  var restored = 0;
  for (var r = 0; r < total; r++) {
    if (r >= minKeep && r <= maxKeep && getVirtEntry(shelves[r])) {
      if (restoreShelf(shelves[r])) restored += 1;
    }
  }
  // Also restore any tracked virtualized shelf no longer belonging to the active root.
  for (var v = virtualizedList.length - 1; v >= 0; v--) {
    if (shelves.indexOf(virtualizedList[v]) === -1) {
      if (restoreShelf(virtualizedList[v])) restored += 1;
    }
  }

  if (o.restoreOnly) {
    return { activeIdx: activeIdx, total: total, virtualized: 0, restored: restored };
  }

  // Phase 3 (WRITE-ONLY): Hide off-screen shelf children while preserving exact wrapper height.
  var virtualized = 0;
  for (var h = 0; h < toHide.length; h++) {
    if (virtualizeShelf(toHide[h].shelf, toHide[h].height)) virtualized += 1;
  }

  if (needsDefer) {
    var rem = typeof getNavBusyRemainingMs === "function" ? getNavBusyRemainingMs() : 250;
    scheduleDeferredReconcile(Math.max(SETTLE_DEFER_MIN_MS, rem + SETTLE_DEFER_PAD_MS));
  }

  return { activeIdx: activeIdx, total: total, virtualized: virtualized, restored: restored };
}

function restoreRangeForTarget(doc, win, delta) {
  if (!isSafeBrowseRoute(win, doc)) return;
  var root = findActiveBrowseRoot(doc);
  if (!root) return;
  var shelves = collectShelves(root);
  if (!shelves.length) return;
  var activeIdx = resolveActiveShelfIndex(doc, root, shelves);
  var targetIdx = activeIdx + delta;
  if (targetIdx < 0) targetIdx = 0;
  if (targetIdx >= shelves.length) targetIdx = shelves.length - 1;
  var minKeep = targetIdx - ROW_WINDOW_RADIUS;
  var maxKeep = targetIdx + ROW_WINDOW_RADIUS;
  if (minKeep < 0) minKeep = 0;
  if (maxKeep >= shelves.length) maxKeep = shelves.length - 1;
  for (var i = minKeep; i <= maxKeep; i++) {
    if (getVirtEntry(shelves[i])) restoreShelf(shelves[i]);
  }
}

export function getVirtualizedRowCount() {
  return virtualizedList.length;
}

export function initRowVirtualizer(opts) {
  if (initialized) return true;
  var o = opts || {};
  var doc = o.document !== undefined ? o.document : (typeof document !== "undefined" ? document : null);
  var win = o.window !== undefined ? o.window : (doc && doc.defaultView ? doc.defaultView : (typeof window !== "undefined" ? window : null));
  if (!doc || !win) return false;

  initialized = true;
  boundDoc = doc;
  boundWin = win;

  onFocusInHandler = function (ev) {
    if (!initialized || !isVirtualizerAllowed(win)) return;
    if (!virtualizedList.length && cachedBelowWindow && cachedBelowWindowRoot) return;
    if (!virtualizedList.length && !isSafeBrowseRoute(win, doc)) return;
    var target = ev && ev.target;
    if (!target) return;
    var root = findActiveBrowseRoot(doc);
    if (!root) return;
    var shelves = collectShelves(root);
    if (!shelves.length) return;
    var idx = findContainingShelfIndex(target, shelves);
    if (idx === -1) return;
    lastRoot = root;
    lastActiveIdx = idx;
    // Synchronously restore active +/- 2 rows BEFORE paint; defer hiding unmeasured rows until nav settles.
    reconcileBrowseRows(doc, win, { activeIdx: idx });
  };

  onKeyDownHandler = function (ev) {
    if (!initialized || !isVirtualizerAllowed(win) || !virtualizedList.length) return;
    var kc = ev ? (ev.keyCode || ev.which || 0) : 0;
    if (kc === 40) restoreRangeForTarget(doc, win, 1);
    else if (kc === 38) restoreRangeForTarget(doc, win, -1);
    else if (kc === 33 || kc === 34 || kc === 35 || kc === 36) {
      // Multi-row jump (PageUp/PageDown/End/Home): restore all shelves synchronously before Zylon moves focus.
      restoreAllVirtualizedRows();
    }
  };

  onResizeHandler = function () {
    if (!initialized) return;
    clearHeightCaches();
    restoreAllVirtualizedRows();
    scheduleDeferredReconcile(120);
  };

  if (typeof doc.addEventListener === "function") {
    doc.addEventListener("focusin", onFocusInHandler, true);
    doc.addEventListener("keydown", onKeyDownHandler, true);
  }
  if (typeof win.addEventListener === "function") {
    win.addEventListener("resize", onResizeHandler, false);
  }
  if (typeof subscribeRoute === "function") {
    unsubRoute = subscribeRoute(function () {
      cachedBelowWindow = false;
      cachedBelowWindowRoot = null;
      clearDeferTimer();
      restoreAllVirtualizedRows();
      clearHeightCaches();
      scheduleDeferredReconcile(180);
    }, { window: win });
  }
  if (typeof subscribeDom === "function") {
    unsubDom = subscribeDom(
      function (batch) {
        if (!initialized) return;
        if (!batch || !batch.length) {
          clearHeightCaches();
        } else {
          for (var b = 0; b < batch.length; b++) {
            var m = batch[b];
            if (!m) continue;
            var t = m.target;
            var tTag = t && t.tagName ? String(t.tagName).toLowerCase() : "";
            if (m.type === "attributes") {
              var attr = m.attributeName;
              if (tTag === SHELF_TAG && (attr === "style" || attr === "data-axo-virt")) {
                continue;
              }
              if (tTag === "img" && (attr === EVICTED_SRC_ATTR || attr === EVICTED_SRCSET_ATTR)) {
                continue;
              }
              if (tTag === "img" && (attr === "src" || attr === "srcset") && t && typeof t.getAttribute === "function" && t.getAttribute(EVICTED_SRC_ATTR)) {
                continue;
              }
              if (tTag === THUMB_TAG && attr === EVICTED_BG_ATTR) {
                continue;
              }
              if (tTag === THUMB_TAG && attr === "style" && t && typeof t.getAttribute === "function" && t.getAttribute(EVICTED_BG_ATTR)) {
                continue;
              }
            }
            var owningShelf = findContainingShelfElement(t);
            if (owningShelf) {
              deleteCachedHeight(owningShelf);
            } else {
              clearHeightCaches();
              break;
            }
          }
        }
        cachedBelowWindow = false;
        cachedBelowWindowRoot = null;
        if (!isSafeBrowseRoute(win, doc)) {
          if (virtualizedList.length) restoreAllVirtualizedRows();
          return;
        }
        if (typeof isNavBusy === "function" && isNavBusy()) {
          var rem = typeof getNavBusyRemainingMs === "function" ? getNavBusyRemainingMs() : 250;
          scheduleDeferredReconcile(Math.max(SETTLE_DEFER_MIN_MS, rem + SETTLE_DEFER_PAD_MS));
          return;
        }
        reconcileBrowseRows(doc, win);
      },
      { doc: doc, debounceMs: 120, ignoreFocusClass: true }
    );
  }
  scheduleDeferredReconcile(120);

  return true;
}

export function destroyRowVirtualizer() {
  initialized = false;
  clearDeferTimer();
  if (boundDoc && typeof boundDoc.removeEventListener === "function") {
    if (onFocusInHandler) boundDoc.removeEventListener("focusin", onFocusInHandler, true);
    if (onKeyDownHandler) boundDoc.removeEventListener("keydown", onKeyDownHandler, true);
  }
  if (boundWin && typeof boundWin.removeEventListener === "function") {
    if (onResizeHandler) boundWin.removeEventListener("resize", onResizeHandler, false);
  }
  if (typeof unsubRoute === "function") {
    try { unsubRoute(); } catch (e) {}
    unsubRoute = null;
  }
  if (typeof unsubDom === "function") {
    try { unsubDom(); } catch (e2) {}
    unsubDom = null;
  }
  restoreAllVirtualizedRows();
  clearHeightCaches();
  cachedBelowWindow = false;
  cachedBelowWindowRoot = null;
  fallbackVirt = [];
  onFocusInHandler = null;
  onKeyDownHandler = null;
  onResizeHandler = null;
  boundDoc = null;
  boundWin = null;
}
