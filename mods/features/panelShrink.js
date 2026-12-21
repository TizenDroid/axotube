// Shrinks the video while an engagement panel is on screen (description, comments,
// and the other panels that use the same shell). Only on the watch page, and only
// when enablePanelShrink is on. The size is panelShrinkPercent (50, 60 or 70).
//
// The open state is read from the page, not from commands. Escape and other closers
// do not always send a command, and panels overlap. Open/closing state is checked
// via visibility, opacity, aria-hidden, and zylon-hidden.
import { configRead, configChangeEmitter } from "../config.js";
import { queryOne, isElementClosingOrHidden } from "../shared/ytSelectors.js";
import { subscribeDom, subscribeElement } from "../shared/domBus.js";
import { setStyle, removeStyle } from "../shared/styleManager.js";

import { subscribeRoute } from "../shared/eventBus.js";
import { scheduleTimeout } from "../shared/scheduler.js";

var BODY_CLASS = "axo-panel-shrink";
var STYLE_ID = "axo-panel-shrink-style";
var PANEL_SELECTOR =
  "yt-unified-overlay-stage ytlr-overlay-panel-renderer, ytlr-engagement-panel-section-list-renderer";
var PANEL_INNER_SELECTOR = "ytlr-animated-overlay";

function buildPanelShrinkCss(scale) {
  return (
    "\nbody.app-quality-root." + BODY_CLASS + " ytlr-player-container,\n" +
    "body." + BODY_CLASS + " ytlr-player-container {\n" +
    "  -webkit-transform: scale(" + scale + ") !important;\n" +
    "  transform: scale(" + scale + ") !important;\n" +
    "  -webkit-transform-origin: 0 0 !important;\n" +
    "  transform-origin: 0 0 !important;\n" +
    "  -webkit-transition: -webkit-transform 0.25s ease;\n" +
    "  transition: transform 0.25s ease;\n" +
    "}\n"
  );
}

function resolveScaleString() {
  var pct = Number(configRead("panelShrinkPercent"));
  var num = isFinite(pct) && pct > 0 ? pct / 100 : 0.6;
  return String(num);
}

function isNodeClosingOrHiddenFallback(el) {
  if (!el) return true;
  if (el.hidden === true) return true;
  if (el.classList && typeof el.classList.contains === "function") {
    if (el.classList.contains("zylon-hidden")) {
      return true;
    }
  }
  if (typeof el.getAttribute === "function") {
    try {
      if (el.getAttribute("aria-hidden") === "true" || el.getAttribute("hidden") !== null) {
        return true;
      }
    } catch (e) {}
  }
  if (el.style) {
    if (el.style.display === "none" || el.style.visibility === "hidden" || el.style.opacity === "0") {
      return true;
    }
  }
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    try {
      var st = window.getComputedStyle(el);
      if (st && (st.display === "none" || st.visibility === "hidden" || st.opacity === "0")) {
        return true;
      }
    } catch (e) {}
  }
  return false;
}

// Pure check on a panel root element (or null when there is no panel).
// Open: the root exists and neither it nor its inner overlay is closing or hidden.

var CLOSING_STALE_MS = 450;
var closingFirstSeen = typeof WeakMap === "function" ? new WeakMap() : null;

function isVisiblyActivePanelNode(el) {
  if (!el) return false;
  if (el.hidden === true) return false;
  if (el.classList && typeof el.classList.contains === "function" && el.classList.contains("zylon-hidden")) {
    return false;
  }
  if (typeof el.getAttribute === "function") {
    try {
      if (el.getAttribute("aria-hidden") === "true" || el.getAttribute("hidden") !== null) {
        return false;
      }
    } catch (e) {}
  }
  if (el.style) {
    if (el.style.display === "none" || el.style.visibility === "hidden" || el.style.opacity === "0") {
      return false;
    }
  }
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    try {
      var st = window.getComputedStyle(el);
      if (st && (st.display === "none" || st.visibility === "hidden" || st.opacity === "0")) {
        return false;
      }
    } catch (e) {}
  }
  return true;
}

// 2026 YouTube TV fix: Comments / engagement side-panels can retain a stray
// "closing" class after rapid close/reopen transitions, trapping D-pad focus.
export function cleanupStrayClosingClass(root, opts) {
  if (!root) return 0;
  var o = opts || {};
  var nowMs = typeof o.nowMs === "number" ? o.nowMs : Date.now();
  var force = !!o.force;
  var candidates = [root];
  if (typeof root.querySelectorAll === "function") {
    try {
      var nested = root.querySelectorAll(".closing");
      for (var i = 0; i < nested.length; i++) {
        if (nested[i] && candidates.indexOf(nested[i]) === -1) {
          candidates.push(nested[i]);
        }
      }
    } catch (e) {}
  }
  var cleaned = 0;
  for (var j = 0; j < candidates.length; j++) {
    var node = candidates[j];
    if (!node || !node.classList || typeof node.classList.contains !== "function") continue;
    if (!node.classList.contains("closing")) {
      if (closingFirstSeen) {
        try { closingFirstSeen.delete(node); } catch (e) {}
      }
      continue;
    }
    if (!isVisiblyActivePanelNode(node)) {
      if (closingFirstSeen) {
        try { closingFirstSeen.delete(node); } catch (e) {}
      }
      continue;
    }
    var hasFocus = false;
    try {
      if (node.classList.contains("zylon-focus")) hasFocus = true;
      else if (typeof node.querySelector === "function" && node.querySelector(".zylon-focus")) hasFocus = true;
    } catch (e) {}
    var explicitOpen = false;
    try {
      if (typeof node.getAttribute === "function" && node.getAttribute("aria-hidden") === "false") {
        explicitOpen = true;
      }
    } catch (e) {}
    var stale = false;
    if (closingFirstSeen) {
      var first = closingFirstSeen.get(node);
      if (first === undefined) {
        closingFirstSeen.set(node, nowMs);
      } else if (nowMs - first >= CLOSING_STALE_MS) {
        stale = true;
      }
    }
    if (force || hasFocus || explicitOpen || stale) {
      try {
        node.classList.remove("closing");
        if (closingFirstSeen) closingFirstSeen.delete(node);
        cleaned += 1;
      } catch (e) {}
    }
  }
  return cleaned;
}

export function engagementPanelOpen(root) {
  if (!root) return false;
  if (typeof isElementClosingOrHidden === "function") {
    return !isElementClosingOrHidden(root);
  }
  if (isNodeClosingOrHiddenFallback(root)) return false;
  var inner = typeof root.querySelector === "function" ? root.querySelector(PANEL_INNER_SELECTOR) : null;
  if (!inner) return true;
  return !isNodeClosingOrHiddenFallback(inner);
}

function onWatchPage() {
  return /#\/watch/.test(location.hash || "");
}

function ensureStyle(scale) {
  var s = scale || resolveScaleString();
  setStyle(STYLE_ID, buildPanelShrinkCss(s), { preferNonceStyle: true });
}

var lastScale = null;
var rootObserver = null;
var innerObserver = null;
var observedRoot = null;
var observedInner = null;
var frame = null;

// Runs only while a panel can open: the watch page, with the feature on. Watching the
// container all the time meant every tile added during a browse-page scroll scheduled a sync.
var containerObserver = null;
var observedContainer = null;
function syncContainerObserver(wanted) {
  var container = wanted ? document.getElementById("container") || document.body : null;
  if (container === observedContainer && !!containerObserver === wanted) return;
  if (typeof containerObserver === "function") {
    try {
      containerObserver();
    } catch (e) {}
  }
  containerObserver = null;
  observedContainer = container;
  if (!container || typeof subscribeDom !== "function") return;
  containerObserver = subscribeDom(scheduleSync, { debounceMs: 50, ignoreFocusClass: true });
}

function sync() {
  frame = null;
  if (!document.body) return;
  var wanted = !!configRead("enablePanelShrink") && onWatchPage();
  syncContainerObserver(wanted);
  var root = wanted
    ? typeof queryOne === "function"
      ? queryOne("overlayPanels", document)
      : document.querySelector(PANEL_SELECTOR)
    : null;
  if (
    root &&
    ((root.classList && typeof root.classList.contains === "function" && root.classList.contains("closing")) ||
      (typeof root.querySelector === "function" && root.querySelector(".closing")))
  ) {
    cleanupStrayClosingClass(root);
  }
  attachRootObserver(root);

  var scale = resolveScaleString();
  if (scale !== lastScale) {
    lastScale = scale;
    ensureStyle(scale);
  }

  var on = !!configRead("enablePanelShrink") && onWatchPage() && engagementPanelOpen(root);
  if (document.body.classList.contains(BODY_CLASS) !== on) document.body.classList.toggle(BODY_CLASS, on);
}

function scheduleSync() {
  if (frame !== null) return;
  frame = requestAnimationFrame(sync);
}

// Watches the panel root and its direct inner overlay for class, style, and aria-hidden changes.
function attachRootObserver(root) {
  var inner = root && typeof root.querySelector === "function" ? root.querySelector(PANEL_INNER_SELECTOR) : null;
  if (root === observedRoot && inner === observedInner) return;
  if (root !== observedRoot) {
    if (typeof rootObserver === "function") {
      try {
        rootObserver();
      } catch (e) {}
    }
    rootObserver = null;
    observedRoot = root;
    if (root && typeof subscribeElement === "function") {
      rootObserver = subscribeElement(root, scheduleSync, {
        attributes: true,
        attributeFilter: ["class", "style", "aria-hidden"],
      });
    }
  }
  if (inner !== observedInner) {
    if (typeof innerObserver === "function") {
      try {
        innerObserver();
      } catch (e) {}
    }
    innerObserver = null;
    observedInner = inner;
    if (inner && inner !== root && typeof subscribeElement === "function") {
      innerObserver = subscribeElement(inner, scheduleSync, {
        attributes: true,
        attributeFilter: ["class", "style", "aria-hidden"],
      });
    }
  }
}

var panelHashUnsub = null;
var panelStartTimer = null;
var panelConfigListener = null;
var panelInitialized = false;

function start() {
  if (!panelInitialized) return;
  if (!document.body) {
    panelStartTimer = scheduleTimeout(start, 250);
    return;
  }
  panelHashUnsub = typeof subscribeRoute === "function" ? subscribeRoute(scheduleSync) : null;
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    panelConfigListener = function (event) {
      var key = event.detail && event.detail.key;
      if (key === "enablePanelShrink" || key === "panelShrinkPercent") scheduleSync();
    };
    configChangeEmitter.addEventListener("configChange", panelConfigListener);
  }
  sync();
}

export function initPanelShrink() {
  if (panelInitialized) return;
  panelInitialized = true;
  start();
}

export function destroyPanelShrink() {
  panelInitialized = false;
  if (panelStartTimer) {
    if (typeof panelStartTimer === "function") panelStartTimer();
    panelStartTimer = null;
  }
  if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    if (typeof panelHashUnsub === "function") { panelHashUnsub(); panelHashUnsub = null; }
  }
  if (panelConfigListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", panelConfigListener);
    panelConfigListener = null;
  }
  if (frame !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(frame);
    frame = null;
  }
  syncContainerObserver(false);
  attachRootObserver(null);
  lastScale = null;
  if (typeof document !== "undefined" && document.body && document.body.classList) {
    document.body.classList.remove(BODY_CLASS);
  }
  removeStyle(STYLE_ID);
}
