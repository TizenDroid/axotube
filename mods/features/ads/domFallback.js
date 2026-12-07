/**
 * Lightweight cold-boot CSS + bounded DOM sweep for rare ytInitialData races
 * where a Sponsored first tile renders before response interception attaches.
 * Respects `enableAdBlock` and stays Chrome 38-47 safe (no :has(), no infinite timers,
 * never detached requestAnimationFrame).
 */
import { configRead, configChangeEmitter } from "../../config.js";
import { subscribeDom, subscribeBodyClass } from "../../shared/domBus.js";
import { setStyle, removeStyle } from "../../shared/styleManager.js";

import { subscribeRoute } from "../../shared/eventBus.js";
import { scheduleTimeout } from "../../shared/scheduler.js";
export const DOM_FALLBACK_STYLE_ID = "axotube-adblock-dom-fallback";
export const HIDDEN_TILE_ATTR = "data-axotube-ad-hidden";

export const AD_DOM_CSS =
  "ytlr-ad-slot-renderer, " +
  "ytlr-promoted-sparkles-web-renderer, " +
  "ytlr-in-feed-ad-layout-renderer, " +
  "[" + HIDDEN_TILE_ATTR + '="1"] ' +
  "{ display: none !important; }";

const AD_BADGE_SELECTOR =
  "ytlr-ad-badge-renderer, " +
  "ytlr-ad-info-renderer, " +
  '[class^="ad-badge"], ' +
  '[class*=" ad-badge"], ' +
  '[class*="ytlr-ad-badge"], ' +
  '[class*="ytLrAdBadge"], ' +
  '[idomkey="ad-badge"], ' +
  '[idomkey^="ad-badge"], ' +
  "[data-ad-badge], " +
  '[badge-style="BADGE_STYLE_TYPE_AD"], ' +
  '[data-style="BADGE_STYLE_TYPE_AD"]';

const TILE_SELECTOR = "ytlr-tile-renderer";
const PRODUCT_QR_OVERLAY_SELECTOR =
  "ytlr-watch-default ytlr-timely-action-renderer, " +
  "yt-unified-overlay-stage ytlr-timely-action-renderer, " +
  "ytlr-player-actions-container ytlr-timely-action-renderer, " +
  "ytlr-player-overlay ytlr-timely-action-renderer, " +
  "ytlr-timely-actions-overlay-renderer ytlr-timely-action-renderer, " +
  ".html5-video-player ytlr-timely-action-renderer";
const QR_INNER_SELECTOR =
  "ytlr-qr-code-renderer, ytlr-qr-code-overlay-renderer, ytlr-shopping-overlay-renderer, " +
  "ytlr-products-in-video-overlay-renderer, ytlr-product-overlay-renderer, " +
  '[class*="QrCode"], [class*="qr-code"], [class*="Shopping"], [class*="Product"]';
const PROTECTED_OVERLAY_RE = /skip sponsor|skip intro|skip outro|skip segment|skip interaction|skip selfpromo|skip preview|skip filler|skip highlight|jump to highlight|sponsorblock|sign in|link with tv|link tv|tv code|pair device|activate/i;
const COMMERCE_OVERLAY_TEXT_RE = /view products|featured products|tagged products|see products|shop products|shop now|shop this|buy now|scan qr|scan to shop|scan to buy|scan with|scan code|scan the qr|products in this video|visit advertiser/i;
const MAX_TILES_PER_SWEEP = 200;
const SWEEP_DELAYS_MS = [0, 500, 1500, 3000];
const ADBLOCK_BODY_CLASS = "axo-adblock-enabled";

let installed = false;
let pendingTimers = [];
let observer = null;
let bodyClassObserver = null;
let pendingNodes = [];
let pendingFrame = null;

function getDoc(docOverride) {
  return docOverride || (typeof document !== "undefined" ? document : null);
}

function cancelPendingFrame() {
  if (pendingFrame !== null) {
    if (typeof cancelAnimationFrame === "function") {
      try {
        cancelAnimationFrame(pendingFrame);
      } catch (e) {}
    } else {
      clearTimeout(pendingFrame);
    }
    pendingFrame = null;
  }
  pendingNodes = [];
}

function clearTimers() {
  pendingNodes = [];
  for (let i = 0; i < pendingTimers.length; i++) {
    if (typeof pendingTimers[i] === "function") pendingTimers[i]();
  }
  pendingTimers = [];
}

function ensureFallbackStyle(enabled, docOverride) {
  const doc = getDoc(docOverride);
  if (!doc) return;
  if (!enabled) {
    removeStyle(DOM_FALLBACK_STYLE_ID, doc);
    return;
  }
  setStyle(DOM_FALLBACK_STYLE_ID, AD_DOM_CSS, doc);
}

function resolveAdScopeRoot(doc, selectors) {
  if (!doc) return null;
  if (selectors && typeof doc.querySelector === "function") {
    for (var i = 0; i < selectors.length; i++) {
      try {
        var el = doc.querySelector(selectors[i]);
        if (el && typeof el.querySelectorAll === "function") return el;
      } catch (e) {}
    }
  }
  if (typeof doc.getElementById === "function") {
    try {
      var container = doc.getElementById("container");
      if (container && typeof container.querySelectorAll === "function") return container;
    } catch (e) {}
  }
  return doc;
}

function unhideAdTiles(docOverride) {
  const doc = getDoc(docOverride);
  const scope = resolveAdScopeRoot(doc, null);
  if (!scope || typeof scope.querySelectorAll !== "function") return 0;
  let hidden = scope.querySelectorAll("[" + HIDDEN_TILE_ATTR + '="1"]');
  if ((!hidden || !hidden.length) && scope !== doc && typeof doc.querySelectorAll === "function") {
    hidden = doc.querySelectorAll("[" + HIDDEN_TILE_ATTR + '="1"]');
  }
  let count = 0;
  for (let i = 0; i < hidden.length; i++) {
    if (typeof hidden[i].removeAttribute === "function") {
      hidden[i].removeAttribute(HIDDEN_TILE_ATTR);
    }
    count++;
  }
  return count;
}

function inspectTile(tile) {
  if (!tile || typeof tile.querySelector !== "function") return false;
  if (
    typeof tile.getAttribute === "function" &&
    tile.getAttribute(HIDDEN_TILE_ATTR) === "1"
  ) {
    return false;
  }
  if (tile.querySelector(AD_BADGE_SELECTOR)) {
    if (typeof tile.setAttribute === "function") {
      tile.setAttribute(HIDDEN_TILE_ATTR, "1");
    }
    return true;
  }
  return false;
}

/**
 * Bounded DOM sweep: marks any rendered tile containing an ad-badge element so
 * the fallback stylesheet hides it. Returns the number of newly hidden tiles.
 */
function inspectProductQrOverlay(el) {
  if (!el || typeof el.querySelector !== "function") return false;
  if (typeof el.getAttribute === "function" && el.getAttribute(HIDDEN_TILE_ATTR) === "1") return false;
  const txt = String(el.textContent || "");
  if (PROTECTED_OVERLAY_RE.test(txt)) return false;
  if (el.querySelector(QR_INNER_SELECTOR) || COMMERCE_OVERLAY_TEXT_RE.test(txt)) {
    if (typeof el.setAttribute === "function") {
      el.setAttribute(HIDDEN_TILE_ATTR, "1");
    }
    return true;
  }
  return false;
}

export function sweepAdTiles(docOverride) {
  const doc = getDoc(docOverride);
  if (!doc) return 0;
  const tileScope = resolveAdScopeRoot(doc, [
    "ytlr-surface-page.zylon-focus",
    "ytlr-classic-search-page.zylon-focus",
    "ytlr-browse-page.zylon-focus",
    "ytlr-search-page.zylon-focus",
  ]);
  if (!tileScope || typeof tileScope.querySelectorAll !== "function") return 0;
  const tiles = tileScope.querySelectorAll(TILE_SELECTOR);
  const limit = Math.min(tiles.length, MAX_TILES_PER_SWEEP);
  let hiddenCount = 0;
  for (let i = 0; i < limit; i++) {
    if (inspectTile(tiles[i])) hiddenCount++;
  }
  try {
    const watchScope = resolveAdScopeRoot(doc, [
      "ytlr-watch-default",
      "yt-unified-overlay-stage",
      "ytlr-player-overlay",
      ".html5-video-player",
    ]);
    const overlays = watchScope && typeof watchScope.querySelectorAll === "function"
      ? watchScope.querySelectorAll(PRODUCT_QR_OVERLAY_SELECTOR)
      : [];
    const oLimit = Math.min(overlays.length, 40);
    for (let j = 0; j < oLimit; j++) {
      if (inspectProductQrOverlay(overlays[j])) hiddenCount++;
    }
  } catch (e) {}
  return hiddenCount;
}

function flushObservedNodes() {
  pendingFrame = null;
  const nodes = pendingNodes;
  pendingNodes = [];
  if (!configRead("enableAdBlock") || nodes.length === 0) return;
  let scanned = 0;
  for (let i = 0; i < nodes.length && scanned < MAX_TILES_PER_SWEEP; i++) {
    const node = nodes[i];
    if (!node || node.nodeType !== 1) continue;
    const tag = String(node.tagName || "").toLowerCase();
    if (tag === TILE_SELECTOR) {
      inspectTile(node);
      scanned++;
    } else if (typeof node.querySelectorAll === "function") {
      const tiles = node.querySelectorAll(TILE_SELECTOR);
      for (let j = 0; j < tiles.length && scanned < MAX_TILES_PER_SWEEP; j++) {
        inspectTile(tiles[j]);
        scanned++;
      }
    }
  }
}

function startDomSubscription(docOverride) {
  if (observer || typeof subscribeDom !== "function") return;
  const doc = getDoc(docOverride);
  if (!doc) return;
  const root = (typeof doc.getElementById === "function" && doc.getElementById("container")) || doc.body;
  if (!root) return;
  observer = subscribeDom(
    function (mutations) {
      if (!mutations) return;
      for (let i = 0; i < mutations.length; i++) {
        const added = mutations[i] && mutations[i].addedNodes;
        if (!added) continue;
        for (let j = 0; j < added.length; j++) {
          const node = added[j];
          if (node && node.nodeType === 1) pendingNodes.push(node);
        }
      }
      if (pendingNodes.length === 0) return;
      flushObservedNodes();
    },
    { doc: doc },
  );
}

function stopDomSubscription() {
  if (typeof observer === "function") {
    try {
      observer();
    } catch (e) {}
    observer = null;
  }
  pendingNodes = [];
}

function startBodyClassSubscription(docOverride) {
  if (bodyClassObserver || typeof subscribeBodyClass !== "function") return;
  const doc = getDoc(docOverride);
  if (!doc) return;
  bodyClassObserver = subscribeBodyClass(
    function (nextClassName) {
      if (!configRead("enableAdBlock")) return;
      const clsStr = " " + String(nextClassName || "").replace(/\s+/g, " ") + " ";
      if (clsStr.indexOf(" " + ADBLOCK_BODY_CLASS + " ") === -1) {
        syncAdBlockBodyClass(true, doc);
      }
    },
    { doc: doc },
  );
}

function stopBodyClassSubscription() {
  if (typeof bodyClassObserver === "function") {
    try {
      bodyClassObserver();
    } catch (e) {}
    bodyClassObserver = null;
  }
}

function scheduleBoundedSweeps(docOverride) {
  clearTimers();
  for (let i = 0; i < SWEEP_DELAYS_MS.length; i++) {
    const delay = SWEEP_DELAYS_MS[i];
    if (delay === 0) {
      sweepAdTiles(docOverride);
    } else {
      pendingTimers.push(
        scheduleTimeout(() => {
          if (configRead("enableAdBlock")) sweepAdTiles(docOverride);
        }, delay),
      );
    }
  }
}

function syncAdBlockBodyClass(enabled, docOverride) {
  const doc = getDoc(docOverride);
  const body = doc && doc.body;
  if (!body) return;
  if (body.classList && typeof body.classList.add === "function") {
    if (enabled) body.classList.add(ADBLOCK_BODY_CLASS);
    else body.classList.remove(ADBLOCK_BODY_CLASS);
  } else if (typeof body.className === "string") {
    const parts = body.className.split(/\s+/).filter(function (c) { return c && c !== ADBLOCK_BODY_CLASS; });
    if (enabled) parts.push(ADBLOCK_BODY_CLASS);
    body.className = parts.join(" ");
  }
}

export function syncDomAdFallback(docOverride) {
  const enabled = !!configRead("enableAdBlock");
  syncAdBlockBodyClass(enabled, docOverride);
  ensureFallbackStyle(enabled, docOverride);
  if (enabled) {
    startBodyClassSubscription(docOverride);
    scheduleBoundedSweeps(docOverride);
    startDomSubscription(docOverride);
  } else {
    clearTimers();
    stopBodyClassSubscription();
    stopDomSubscription();
    unhideAdTiles(docOverride);
  }
}

export function installDomAdFallback() {
  if (installed) return;
  installed = true;

  const doc = getDoc();
  if (doc) {
    if (doc.readyState === "loading" && typeof doc.addEventListener === "function") {
      doc.addEventListener("DOMContentLoaded", () => syncDomAdFallback());
    } else {
      syncDomAdFallback();
    }
  }

  if (typeof subscribeRoute === "function") {
    subscribeRoute(function () {
      if (configRead("enableAdBlock")) {
        syncAdBlockBodyClass(true);
        scheduleBoundedSweeps();
      }
    });
  }

  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configChangeEmitter.addEventListener("configChange", (event) => {
      if (event && event.detail && event.detail.key === "enableAdBlock") {
        syncDomAdFallback();
      }
    });
  }
}
