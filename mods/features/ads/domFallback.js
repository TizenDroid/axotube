/**
 * Lightweight cold-boot CSS + bounded DOM sweep for rare ytInitialData races
 * where a Sponsored first tile renders before response interception attaches.
 * Respects `enableAdBlock` and stays Chrome 38–47 safe (no :has(), no infinite timers,
 * never detached requestAnimationFrame).
 */
import { configRead, configChangeEmitter } from "../../config.js";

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

let installed = false;
let pendingTimers = [];
let observer = null;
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
  cancelPendingFrame();
  for (let i = 0; i < pendingTimers.length; i++) {
    clearTimeout(pendingTimers[i]);
  }
  pendingTimers = [];
}

function ensureFallbackStyle(enabled, docOverride) {
  const doc = getDoc(docOverride);
  if (!doc) return;
  let style = typeof doc.getElementById === "function" ? doc.getElementById(DOM_FALLBACK_STYLE_ID) : null;
  if (!enabled) {
    if (style && style.parentNode) style.parentNode.removeChild(style);
    else if (style) style.textContent = "";
    return;
  }
  if (!style) {
    if (typeof doc.createElement !== "function") return;
    style = doc.createElement("style");
    style.id = DOM_FALLBACK_STYLE_ID;
    const target = doc.head || doc.documentElement;
    if (target && typeof target.appendChild === "function") {
      target.appendChild(style);
    }
  }
  if (style.textContent !== AD_DOM_CSS) {
    style.textContent = AD_DOM_CSS;
  }
}

function unhideAdTiles(docOverride) {
  const doc = getDoc(docOverride);
  if (!doc || typeof doc.querySelectorAll !== "function") return 0;
  const hidden = doc.querySelectorAll("[" + HIDDEN_TILE_ATTR + '="1"]');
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
  if (!doc || typeof doc.querySelectorAll !== "function") return 0;
  const tiles = doc.querySelectorAll(TILE_SELECTOR);
  const limit = Math.min(tiles.length, MAX_TILES_PER_SWEEP);
  let hiddenCount = 0;
  for (let i = 0; i < limit; i++) {
    if (inspectTile(tiles[i])) hiddenCount++;
  }
  try {
    const overlays = doc.querySelectorAll(PRODUCT_QR_OVERLAY_SELECTOR);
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

function startMutationObserver(docOverride) {
  if (observer || typeof MutationObserver !== "function") return;
  const doc = getDoc(docOverride);
  if (!doc) return;
  const root = (typeof doc.getElementById === "function" && doc.getElementById("container")) || doc.body;
  if (!root) return;
  observer = new MutationObserver(function (mutations) {
    for (let i = 0; i < mutations.length; i++) {
      const added = mutations[i] && mutations[i].addedNodes;
      if (!added) continue;
      for (let j = 0; j < added.length; j++) {
        const node = added[j];
        if (node && node.nodeType === 1) pendingNodes.push(node);
      }
    }
    if (pendingNodes.length === 0 || pendingFrame !== null) return;
    if (typeof requestAnimationFrame === "function") {
      pendingFrame = requestAnimationFrame(flushObservedNodes);
    } else {
      pendingFrame = setTimeout(flushObservedNodes, 16);
    }
  });
  observer.observe(root, { childList: true, subtree: true });
}

function stopMutationObserver() {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  cancelPendingFrame();
}

function scheduleBoundedSweeps(docOverride) {
  clearTimers();
  for (let i = 0; i < SWEEP_DELAYS_MS.length; i++) {
    const delay = SWEEP_DELAYS_MS[i];
    if (delay === 0) {
      sweepAdTiles(docOverride);
    } else {
      pendingTimers.push(
        setTimeout(() => {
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
  const cls = "axo-adblock-enabled";
  if (body.classList && typeof body.classList.add === "function") {
    if (enabled) body.classList.add(cls);
    else body.classList.remove(cls);
  } else if (typeof body.className === "string") {
    const parts = body.className.split(/\s+/).filter(function (c) { return c && c !== cls; });
    if (enabled) parts.push(cls);
    body.className = parts.join(" ");
  }
}

export function syncDomAdFallback(docOverride) {
  const enabled = !!configRead("enableAdBlock");
  syncAdBlockBodyClass(enabled, docOverride);
  ensureFallbackStyle(enabled, docOverride);
  if (enabled) {
    scheduleBoundedSweeps(docOverride);
    startMutationObserver(docOverride);
  } else {
    clearTimers();
    stopMutationObserver();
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

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("hashchange", () => {
      if (configRead("enableAdBlock")) scheduleBoundedSweeps();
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
