/**
 * Lightweight cold-boot CSS + bounded DOM sweep for rare ytInitialData races
 * where a Sponsored first tile or DOM-only QR/product/survey overlay renders
 * before response interception attaches.
 * Respects `enableAdBlock`, stays strictly scoped away from Multiview containers,
 * and stays Chrome 38-47 safe (no :has(), no infinite timers, never detached rAF).
 */
import { configRead, configChangeEmitter } from "../../config.js";
import { subscribeDom, subscribeBodyClass } from "../../shared/domBus.js";
import { setStyle, removeStyle } from "../../shared/styleManager.js";

import { subscribeRoute } from "../../shared/eventBus.js";
import { scheduleTimeout } from "../../shared/scheduler.js";
import { isNavBusy, getNavBusyRemainingMs } from "../../shared/keyDispatcher.js";
export const DOM_FALLBACK_STYLE_ID = "axotube-adblock-dom-fallback";
export const HIDDEN_TILE_ATTR = "data-axotube-ad-hidden";

export const AD_DOM_CSS =
  "ytlr-ad-slot-renderer, " +
  "ytlr-ad-action-interstitial-renderer, " +
  "ytlr-promoted-sparkles-web-renderer, " +
  "ytlr-in-feed-ad-layout-renderer, " +
  "ytlr-promo-shelf-renderer, " +
  "ytlr-midroll-ad-transition-overlay, " +
  "ytlr-ad-hover-text-button-renderer, " +
  "ytlr-ad-disclosure-banner-view-model, " +
  "ytlr-ad-overlay-renderer, " +
  "ytlr-single-question-survey-renderer, " +
  "ytlr-multi-question-survey-renderer, " +
  "ytlr-inline-survey-renderer, " +
  "ytlr-survey-trigger-renderer, " +
  "ytlr-shopping-overlay-renderer, " +
  "ytlr-shopping-shelf-renderer, " +
  "ytlr-product-list-renderer, " +
  "ytlr-merchandise-shelf-renderer, " +
  "ytlr-products-in-video-overlay-renderer, " +
  "ytlr-in-video-qr-code-renderer, " +
  '[class*="ytlr-shopping-"], ' +
  "[" + HIDDEN_TILE_ATTR + '="1"] ' +
  "{ display: none !important; }";

var AD_BADGE_SELECTOR =
  "ytlr-ad-info-renderer, " +
  "ytlr-promo-shelf-renderer, " +
  "ytlr-midroll-ad-transition-overlay, " +
  "ytlr-ad-hover-text-button-renderer, " +
  "ytlr-ad-disclosure-banner-view-model, " +
  "ytlr-ad-overlay-renderer, " +
  "ytlr-single-question-survey-renderer, " +
  "ytlr-multi-question-survey-renderer, " +
  "ytlr-inline-survey-renderer, " +
  "ytlr-survey-trigger-renderer, " +
  '[class^="ad-badge"], ' +
  '[class*=" ad-badge"], ' +
  "[data-ad-badge], " +
  '[badge-style="BADGE_STYLE_TYPE_AD"], ' +
  '[data-style="BADGE_STYLE_TYPE_AD"]';

var TILE_SELECTOR = "ytlr-tile-renderer, yt-lockup-view-model";
var PRODUCT_QR_OVERLAY_SELECTOR =
  "ytlr-watch-default ytlr-timely-action-renderer, " +
  "yt-unified-overlay-stage ytlr-timely-action-renderer, " +
  "ytlr-player-actions-container ytlr-timely-action-renderer, " +
  "ytlr-player-overlay ytlr-timely-action-renderer, " +
  "ytlr-timely-actions-overlay-renderer ytlr-timely-action-renderer, " +
  ".html5-video-player ytlr-timely-action-renderer, " +
  "ytlr-watch-default ytlr-qr-code-overlay-renderer, " +
  "ytlr-watch-default ytlr-in-video-qr-code-renderer, " +
  "ytlr-watch-default ytlr-shopping-overlay-renderer, " +
  "ytlr-watch-default ytlr-products-in-video-overlay-renderer, " +
  "ytlr-watch-default ytlr-single-question-survey-renderer, " +
  "ytlr-watch-default ytlr-multi-question-survey-renderer, " +
  "ytlr-watch-default ytlr-inline-survey-renderer";
var QR_INNER_SELECTOR =
  "ytlr-qr-code-renderer, ytlr-qr-code-overlay-renderer, ytlr-in-video-qr-code-renderer, " +
  "ytlr-shopping-overlay-renderer, ytlr-shopping-shelf-renderer, ytlr-product-list-renderer, " +
  "ytlr-merchandise-shelf-renderer, ytlr-products-in-video-overlay-renderer, ytlr-product-overlay-renderer, " +
  "ytlr-single-question-survey-renderer, ytlr-multi-question-survey-renderer, ytlr-inline-survey-renderer, " +
  '[class*="QrCode"], [class*="qr-code"], [class*="Shopping"], [class*="ytlr-shopping-"], [class*="Product"]';
var PROTECTED_OVERLAY_RE = /skip sponsor|skip intro|skip outro|skip segment|skip interaction|skip selfpromo|skip preview|skip filler|skip highlight|jump to highlight|sponsorblock|sign in|link with tv|link tv|tv code|pair device|activate/i;
var COMMERCE_OVERLAY_TEXT_RE = /view products|featured products|tagged products|see products|shop products|shop now|shop this|buy now|scan qr|scan to shop|scan to buy|scan with|scan code|scan the qr|products in this video|visit advertiser|take survey|skip survey|answer survey/i;
var MAX_TILES_PER_SWEEP = 200;
var SWEEP_DELAYS_MS = [0, 500, 1500, 3000];
var ADBLOCK_BODY_CLASS = "axo-adblock-enabled";
var UPDATE_REMINDER_BODY_CLASS = "axotube-hide-update-reminder";
export const UPDATE_REMINDER_ATTR = "data-axotube-update-reminder";
var UPDATE_REMINDER_TEXT_RE = /no longer (?:fully )?supports|newer device|unsupported device|device is no longer supported|update (?:your )?(?:youtube|app|device|tv)/i;

var installed = false;
var pendingTimers = [];
var observer = null;
var bodyClassObserver = null;
var pendingNodes = [];
var pendingFrame = null;

function getDoc(docOverride) {
  return docOverride || (typeof document !== "undefined" ? document : null);
}

// Strict Multiview containment guard so ad DOM sweeps never touch Multiview UI.
export function isInsideMultiview(el) {
  var cur = el;
  var depth = 0;
  while (cur && depth < 12) {
    var tag = String(cur.tagName || "").toLowerCase();
    if (tag.indexOf("multiview") !== -1) return true;
    var cls = typeof cur.className === "string" ? cur.className.toLowerCase() : "";
    if (cls.indexOf("multiview") !== -1) return true;
    if (typeof cur.getAttribute === "function" && cur.getAttribute("data-multiview") !== null) {
      return true;
    }
    cur = cur.parentElement || cur.parentNode;
    depth++;
  }
  return false;
}

function cancelPendingFrame() {
  if (pendingFrame !== null) {
    if (typeof pendingFrame === "function") {
      try {
        pendingFrame();
      } catch (e) {}
    } else if (typeof cancelAnimationFrame === "function") {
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
  for (var i = 0; i < pendingTimers.length; i++) {
    if (typeof pendingTimers[i] === "function") pendingTimers[i]();
  }
  pendingTimers = [];
}

function ensureFallbackStyle(enabled, docOverride) {
  var doc = getDoc(docOverride);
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
  var doc = getDoc(docOverride);
  var scope = resolveAdScopeRoot(doc, null);
  if (!scope || typeof scope.querySelectorAll !== "function") return 0;
  var hidden = scope.querySelectorAll("[" + HIDDEN_TILE_ATTR + '="1"]');
  if ((!hidden || !hidden.length) && scope !== doc && typeof doc.querySelectorAll === "function") {
    hidden = doc.querySelectorAll("[" + HIDDEN_TILE_ATTR + '="1"]');
  }
  var count = 0;
  for (var i = 0; i < hidden.length; i++) {
    if (typeof hidden[i].removeAttribute === "function") {
      hidden[i].removeAttribute(HIDDEN_TILE_ATTR);
    }
    count++;
  }
  return count;
}

function inspectTile(tile) {
  if (!tile || typeof tile.querySelector !== "function") return false;
  if (isInsideMultiview(tile)) return false;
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
 * Bounded DOM sweep: marks any rendered tile containing an ad-badge element or
 * DOM-only QR/product/survey overlay so the fallback stylesheet hides it.
 * Never touches Multiview containers or protected sign-in/SponsorBlock overlays.
 */
function inspectProductQrOverlay(el) {
  if (!el || typeof el.querySelector !== "function") return false;
  if (isInsideMultiview(el)) return false;
  if (typeof el.getAttribute === "function" && el.getAttribute(HIDDEN_TILE_ATTR) === "1") return false;
  var txt = String(el.textContent || "");
  if (PROTECTED_OVERLAY_RE.test(txt)) return false;
  var tag = String(el.tagName || "").toLowerCase();
  var isDirectOverlayTag =
    tag === "ytlr-qr-code-overlay-renderer" ||
    tag === "ytlr-in-video-qr-code-renderer" ||
    tag === "ytlr-shopping-overlay-renderer" ||
    tag === "ytlr-products-in-video-overlay-renderer" ||
    tag === "ytlr-single-question-survey-renderer" ||
    tag === "ytlr-multi-question-survey-renderer" ||
    tag === "ytlr-inline-survey-renderer";
  if (isDirectOverlayTag || el.querySelector(QR_INNER_SELECTOR) || COMMERCE_OVERLAY_TEXT_RE.test(txt)) {
    if (typeof el.setAttribute === "function") {
      el.setAttribute(HIDDEN_TILE_ATTR, "1");
    }
    return true;
  }
  return false;
}

export function sweepAdTiles(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc) return 0;
  var tileScope = resolveAdScopeRoot(doc, [
    "ytlr-surface-page.zylon-focus",
    "ytlr-classic-search-page.zylon-focus",
    "ytlr-browse-page.zylon-focus",
    "ytlr-search-page.zylon-focus",
  ]);
  if (!tileScope || typeof tileScope.querySelectorAll !== "function") return 0;
  var tiles = tileScope.querySelectorAll(TILE_SELECTOR);
  var limit = Math.min(tiles.length, MAX_TILES_PER_SWEEP);
  var hiddenCount = 0;
  for (var i = 0; i < limit; i++) {
    if (inspectTile(tiles[i])) hiddenCount++;
  }
  try {
    var watchScope = resolveAdScopeRoot(doc, [
      "ytlr-watch-default",
      "yt-unified-overlay-stage",
      "ytlr-player-overlay",
      ".html5-video-player",
    ]);
    var overlays =
      watchScope && typeof watchScope.querySelectorAll === "function"
        ? watchScope.querySelectorAll(PRODUCT_QR_OVERLAY_SELECTOR)
        : [];
    var oLimit = Math.min(overlays.length, 40);
    for (var j = 0; j < oLimit; j++) {
      if (inspectProductQrOverlay(overlays[j])) hiddenCount++;
    }
  } catch (e) {}
  return hiddenCount;
}

function scheduleObservedFlush() {
  if (pendingFrame !== null) return;
  var delay = 16;
  if (typeof isNavBusy === "function" && isNavBusy()) {
    var rem = typeof getNavBusyRemainingMs === "function" ? getNavBusyRemainingMs() : 200;
    delay = Math.max(80, rem + 32);
  }
  if (typeof scheduleTimeout === "function") {
    pendingFrame = scheduleTimeout(flushObservedNodes, delay);
  } else if (typeof setTimeout === "function") {
    var tid = setTimeout(flushObservedNodes, delay);
    pendingFrame = function () {
      clearTimeout(tid);
    };
  } else {
    flushObservedNodes();
  }
}

function flushObservedNodes() {
  pendingFrame = null;
  if (pendingNodes.length === 0) return;
  if (!configRead("enableAdBlock")) {
    pendingNodes = [];
    return;
  }
  if (typeof isNavBusy === "function" && isNavBusy()) {
    scheduleObservedFlush();
    return;
  }
  var nodes = pendingNodes;
  pendingNodes = [];
  var scanned = 0;
  for (var i = 0; i < nodes.length && scanned < MAX_TILES_PER_SWEEP; i++) {
    var node = nodes[i];
    if (!node || node.nodeType !== 1) continue;
    var tag = String(node.tagName || "").toLowerCase();
    if (tag === "ytlr-tile-renderer" || tag === "yt-lockup-view-model") {
      inspectTile(node);
      scanned++;
    } else if (typeof node.querySelectorAll === "function") {
      var tiles = node.querySelectorAll(TILE_SELECTOR);
      for (var j = 0; j < tiles.length && scanned < MAX_TILES_PER_SWEEP; j++) {
        inspectTile(tiles[j]);
        scanned++;
      }
    }
  }
}

function startDomSubscription(docOverride) {
  if (observer || typeof subscribeDom !== "function") return;
  var doc = getDoc(docOverride);
  if (!doc) return;
  var root = (typeof doc.getElementById === "function" && doc.getElementById("container")) || doc.body;
  if (!root) return;
  observer = subscribeDom(
    function (mutations) {
      if (!mutations) return;
      for (var i = 0; i < mutations.length; i++) {
        var added = mutations[i] && mutations[i].addedNodes;
        if (!added) continue;
        for (var j = 0; j < added.length; j++) {
          var node = added[j];
          if (node && node.nodeType === 1) pendingNodes.push(node);
        }
      }
      if (pendingNodes.length === 0) return;
      scheduleObservedFlush();
    },
    { doc: doc, ignoreFocusClass: true },
  );
}

function stopDomSubscription() {
  if (typeof observer === "function") {
    try {
      observer();
    } catch (e) {}
    observer = null;
  }
  cancelPendingFrame();
}

function startBodyClassSubscription(docOverride) {
  if (bodyClassObserver || typeof subscribeBodyClass !== "function") return;
  var doc = getDoc(docOverride);
  if (!doc) return;
  bodyClassObserver = subscribeBodyClass(
    function (nextClassName) {
      if (configRead("hideUpdateReminder") !== false) {
        var uStr = " " + String(nextClassName || "").replace(/\s+/g, " ") + " ";
        if (uStr.indexOf(" " + UPDATE_REMINDER_BODY_CLASS + " ") === -1) {
          syncBodyClassFlag(UPDATE_REMINDER_BODY_CLASS, true, doc);
        }
      }
      if (!configRead("enableAdBlock")) return;
      var clsStr = " " + String(nextClassName || "").replace(/\s+/g, " ") + " ";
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
  for (var i = 0; i < SWEEP_DELAYS_MS.length; i++) {
    var delay = SWEEP_DELAYS_MS[i];
    if (delay === 0) {
      if (docOverride || typeof isNavBusy !== "function" || !isNavBusy()) {
        sweepAdTiles(docOverride);
      } else {
        var rem = typeof getNavBusyRemainingMs === "function" ? getNavBusyRemainingMs() : 150;
        pendingTimers.push(
          scheduleTimeout(function () {
            if (configRead("enableAdBlock")) sweepAdTiles(docOverride);
          }, Math.max(60, rem + 32)),
        );
      }
    } else {
      pendingTimers.push(
        scheduleTimeout(function () {
          if (!configRead("enableAdBlock")) return;
          if (!docOverride && typeof isNavBusy === "function" && isNavBusy()) return;
          sweepAdTiles(docOverride);
        }, delay),
      );
    }
  }
}

function syncBodyClassFlag(className, enabled, docOverride) {
  var doc = getDoc(docOverride);
  var body = doc && doc.body;
  if (!body) return;
  if (body.classList && typeof body.classList.add === "function") {
    if (enabled) body.classList.add(className);
    else body.classList.remove(className);
  } else if (typeof body.className === "string") {
    var parts = body.className.split(/\s+/).filter(function (c) {
      return c && c !== className;
    });
    if (enabled) parts.push(className);
    body.className = parts.join(" ");
  }
}

function isAlertWrapperParent(parent) {
  if (!parent || typeof parent.setAttribute !== "function") return false;
  var tag = String(parent.tagName || "").toLowerCase();
  if (
    !tag ||
    tag === "body" ||
    tag === "html" ||
    tag === "ytlr-app" ||
    tag === "ytlr-browse-page" ||
    tag === "ytlr-surface-page" ||
    tag === "ytlr-watch-default" ||
    tag === "ytlr-section-list-renderer" ||
    parent.id === "container"
  ) {
    return false;
  }
  var role =
    typeof parent.getAttribute === "function"
      ? String(parent.getAttribute("role") || "").toLowerCase()
      : "";
  if (role === "alert" || role === "banner" || role === "status") return true;
  if (
    typeof parent.getAttribute === "function" &&
    parent.getAttribute("aria-live")
  ) {
    return true;
  }
  if (
    tag.indexOf("alert") !== -1 ||
    tag.indexOf("banner") !== -1 ||
    tag === "ytlr-item-section-renderer"
  ) {
    return true;
  }
  if (parent.children && parent.children.length === 1) {
    return true;
  }
  return false;
}

export function sweepUpdateReminders(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc || typeof doc.querySelectorAll !== "function") return 0;
  var hideOn = configRead("hideUpdateReminder") !== false;
  syncBodyClassFlag(UPDATE_REMINDER_BODY_CLASS, hideOn, doc);
  if (!hideOn) {
    var marked = doc.querySelectorAll("[" + UPDATE_REMINDER_ATTR + '="1"]');
    for (var m = 0; m < marked.length; m++) {
      if (typeof marked[m].removeAttribute === "function") {
        marked[m].removeAttribute(UPDATE_REMINDER_ATTR);
      }
    }
    return 0;
  }
  var alerts = doc.querySelectorAll("ytlr-alert-with-actions-renderer");
  var hidden = 0;
  for (var i = 0; i < alerts.length; i++) {
    var el = alerts[i];
    var txt = String((el && el.textContent) || "");
    if (!UPDATE_REMINDER_TEXT_RE.test(txt)) continue;
    if (typeof el.setAttribute === "function" && el.getAttribute(UPDATE_REMINDER_ATTR) !== "1") {
      el.setAttribute(UPDATE_REMINDER_ATTR, "1");
      hidden++;
    }
    var parent = el.parentElement || el.parentNode;
    if (isAlertWrapperParent(parent)) {
      parent.setAttribute(UPDATE_REMINDER_ATTR, "1");
    }
  }
  return hidden;
}

function syncAdBlockBodyClass(enabled, docOverride) {
  syncBodyClassFlag(ADBLOCK_BODY_CLASS, enabled, docOverride);
}

export function syncDomAdFallback(docOverride) {
  var enabled = !!configRead("enableAdBlock");
  syncAdBlockBodyClass(enabled, docOverride);
  sweepUpdateReminders(docOverride);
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

  var doc = getDoc();
  if (doc) {
    // Apply CSS hiding & body class immediately (zero layout cost, prevents ad flash),
    // but defer querySelectorAll sweeps and MutationObserver setup past Home first paint.
    var bootEnabled = !!configRead("enableAdBlock");
    syncAdBlockBodyClass(bootEnabled, doc);
    ensureFallbackStyle(bootEnabled, doc);
    var startDeferredFallback = function () {
      syncDomAdFallback();
    };
    if (typeof scheduleTimeout === "function") {
      scheduleTimeout(startDeferredFallback, 250);
    } else if (doc.readyState === "loading" && typeof doc.addEventListener === "function") {
      doc.addEventListener("DOMContentLoaded", startDeferredFallback);
    } else {
      startDeferredFallback();
    }
  }

  if (typeof subscribeRoute === "function") {
    subscribeRoute(function () {
      sweepUpdateReminders();
      if (configRead("enableAdBlock")) {
        syncAdBlockBodyClass(true);
        scheduleBoundedSweeps();
      }
    });
  }

  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configChangeEmitter.addEventListener("configChange", function (event) {
      if (event && event.detail && (event.detail.key === "enableAdBlock" || event.detail.key === "hideUpdateReminder")) {
        syncDomAdFallback();
      }
    });
  }
}
