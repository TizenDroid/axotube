// Shrinks the video while an engagement panel is on screen (description, comments,
// and the other panels that use the same shell). Only on the watch page, and only
// when enablePanelShrink is on. The size is panelShrinkPercent (50, 60 or 70).
//
// The open state is read from the page, not from commands. Escape and other closers
// do not always send a command, and panels overlap. Open/closing state is checked
// via visibility, opacity, aria-hidden, zylon-hidden, and legacy closing class.
import { configRead, configChangeEmitter } from "../config.js";
import { queryOne, isElementClosingOrHidden } from "../shared/ytSelectors.js";
import { subscribeDom, subscribeElement } from "../shared/domBus.js";
import { setStyle, removeStyle } from "../shared/styleManager.js";

import { subscribeRoute } from "../shared/eventBus.js";
import { scheduleTimeout } from "../shared/scheduler.js";

const BODY_CLASS = "axo-panel-shrink";
const STYLE_ID = "axo-panel-shrink-style";
const PANEL_SELECTOR =
  "yt-unified-overlay-stage ytlr-overlay-panel-renderer, ytlr-engagement-panel-section-list-renderer";
const PANEL_INNER_SELECTOR = "ytlr-animated-overlay";
const LEGACY_CLOSING_CLASS = "frHKed";
const CSS = `
body.${BODY_CLASS} ytlr-player-container {
  transform: scale(var(--axo-panel-scale, 0.6));
  transform-origin: 0 0;
  transition: transform 0.25s ease;
}
`;

function isNodeClosingOrHiddenFallback(el) {
  if (!el) return true;
  if (el.hidden === true) return true;
  if (el.classList && typeof el.classList.contains === "function") {
    if (el.classList.contains("zylon-hidden") || el.classList.contains(LEGACY_CLOSING_CLASS)) {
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
export function engagementPanelOpen(root) {
  if (!root) return false;
  if (typeof isElementClosingOrHidden === "function") {
    return !isElementClosingOrHidden(root);
  }
  if (isNodeClosingOrHiddenFallback(root)) return false;
  const inner = typeof root.querySelector === "function" ? root.querySelector(PANEL_INNER_SELECTOR) : null;
  if (!inner) return true;
  return !isNodeClosingOrHiddenFallback(inner);
}

function onWatchPage() {
  return /#\/watch/.test(location.hash || "");
}

function ensureStyle() {
  setStyle(STYLE_ID, CSS, { preferNonceStyle: true });
}

let lastScale = null;
let rootObserver = null;
let observedRoot = null;
let frame = null;

// Runs only while a panel can open: the watch page, with the feature on. Watching the
// container all the time meant every tile added during a browse-page scroll scheduled a sync.
let containerObserver = null;
let observedContainer = null;
function syncContainerObserver(wanted) {
  const container = wanted ? document.getElementById("container") || document.body : null;
  if (container === observedContainer && !!containerObserver === wanted) return;
  if (typeof containerObserver === "function") {
    try {
      containerObserver();
    } catch (e) {}
  }
  containerObserver = null;
  observedContainer = container;
  if (!container || typeof subscribeDom !== "function") return;
  containerObserver = subscribeDom(scheduleSync);
}

function sync() {
  frame = null;
  if (!document.body) return;
  const wanted = !!configRead("enablePanelShrink") && onWatchPage();
  syncContainerObserver(wanted);
  const root = wanted
    ? typeof queryOne === "function"
      ? queryOne("overlayPanels", document)
      : document.querySelector(PANEL_SELECTOR)
    : null;
  attachRootObserver(root);
  ensureStyle();

  const on = !!configRead("enablePanelShrink") && onWatchPage() && engagementPanelOpen(root);
  if (document.body.classList.contains(BODY_CLASS) !== on) document.body.classList.toggle(BODY_CLASS, on);

  const scale = String(Number(configRead("panelShrinkPercent")) / 100);
  if (scale !== lastScale) {
    lastScale = scale;
    document.documentElement.style.setProperty("--axo-panel-scale", scale);
  }
}

function scheduleSync() {
  if (frame !== null) return;
  frame = requestAnimationFrame(sync);
}

// Watches the panel root's class, style, and aria-hidden changes for closing transitions.
function attachRootObserver(root) {
  if (root === observedRoot) return;
  if (typeof rootObserver === "function") {
    try {
      rootObserver();
    } catch (e) {}
  }
  rootObserver = null;
  observedRoot = root;
  if (!root || typeof subscribeElement !== "function") return;
  rootObserver = subscribeElement(root, scheduleSync, {
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "style", "aria-hidden"],
  });
}

let panelHashUnsub = null;
let panelStartTimer = null;
let panelConfigListener = null;
let panelInitialized = false;

function start() {
  if (!panelInitialized) return;
  if (!document.body) {
    panelStartTimer = scheduleTimeout(start, 250);
    return;
  }
  panelHashUnsub = typeof subscribeRoute === "function" ? subscribeRoute(scheduleSync) : null;
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    panelConfigListener = (event) => {
      const key = event.detail && event.detail.key;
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
