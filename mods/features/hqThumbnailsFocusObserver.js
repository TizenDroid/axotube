// High-Quality Thumbnails for Focused Items
// Fixes issue where focused thumbnails revert to default quality.
//
// Two things keep this cheap and calm:
//  - It watches class, image-source, and focused thumbnail background-image changes.
//    Unfocused inline style animations are ignored immediately.
//  - A better image is loaded first, and only then shown in place of the old one, so a tile
//    does not flash to a blank or to the small image while the sharp one arrives.

import { configChangeEmitter, configRead } from "../config.js";
import { subscribeDom } from "../shared/domBus.js";
import { isWatchPageActive, hasOpenOverlayInDom } from "../shared/ytSelectors.js";
import { hqThumbnailMode, isUltraPerformance } from "../shared/performanceMode.js";
import { getDeviceBudget } from "../core/deviceBudget.js";
import {
  resolveThumbnailFile,
  resolveThumbnailQuality,
} from "../shared/hqThumbnails.js";

import { scheduleTimeout } from "../shared/scheduler.js";
import { isNavBusy, getNavBusyRemainingMs } from "../shared/keyDispatcher.js";

var YTIMG_VIDEO_ID_RE = /(?:^|\/\/)[^/]*ytimg\.com\/vi(?:_webp)?\/([a-zA-Z0-9_-]+)\//i;
var YTIMG_FILE_RE = /\/(maxresdefault|sddefault|hqdefault|mqdefault|default)(_live)?\.(?:jpg|webp)(?:[?#]|$)/i;
var AB_YTIMG_HOST_RE = /^https?:\/\/i[1-9]\d*\.ytimg\.com\//i;
var BG_URL_RE = /url\(['"]?([^'")]+)['"]?\)/i;

function getHqMode() {
  if (typeof hqThumbnailMode === "function") {
    return hqThumbnailMode();
  }
  return configRead("enableHqThumbnails") ? "eager" : "off";
}

function isYtimgThumbnailUrl(url) {
  if (typeof url !== "string") return false;
  if (AB_YTIMG_HOST_RE.test(url)) return false;
  return YTIMG_VIDEO_ID_RE.test(url);
}

function extractVideoIdFromUrl(url) {
  if (!url || typeof url !== "string") return null;
  var m = YTIMG_VIDEO_ID_RE.exec(url);
  return m ? m[1] : null;
}

function extractFileFromUrl(url) {
  if (!url || typeof url !== "string") return "default.jpg";
  var m = YTIMG_FILE_RE.exec(url);
  return m ? m[1].toLowerCase() + (m[2] ? m[2].toLowerCase() : "") + ".jpg" : "default.jpg";
}

function hasLiveSuffix(url) {
  if (!url || typeof url !== "string") return false;
  var m = YTIMG_FILE_RE.exec(url);
  return !!(m && m[2]);
}

function applyLiveSuffix(file, isLive) {
  if (!isLive || typeof file !== "string") return file;
  if (/_live\.(?:jpg|webp)$/i.test(file)) return file;
  return file.replace(/(\.(?:jpg|webp))$/i, "_live$1");
}

// Marks a tile as handled for one preference and one video.
function lockFor(preferred, videoId) {
  return preferred + ":" + videoId;
}

function currentPreference() {
  var preferred = resolveThumbnailQuality(configRead("hqThumbnailQuality"));
  if (getHqMode() === "hover" && preferred === "max") {
    preferred = "sd";
  }
  try {
    var ultra = typeof isUltraPerformance === "function" && isUltraPerformance();
    var budget = typeof getDeviceBudget === "function" ? getDeviceBudget() : null;
    if (ultra) {
      if (preferred === "max" || preferred === "sd" || preferred === "hq") return "mq";
    } else if (budget && budget.tier === 0) {
      if (preferred === "max" || preferred === "sd") return "hq";
    }
  } catch (e) {}
  return preferred;
}

// A tile is upgraded only once focus has rested on it this long. Tiles passed on the way are
// never upgraded: a new image decoded and painted in the middle of a move is the stutter.
const FOCUS_SETTLE_MS = 150;

export function upgradeThumbnailQuality(element) {
  if (getHqMode() === "off") return;
  if (!element || element.isConnected === false) return;

  let currentUrl = "";
  let isBackgroundImage = false;

  if (element.tagName === "IMG" && element.src) {
    currentUrl = element.src;
  } else if (element.style && element.style.backgroundImage) {
    let bgMatch = BG_URL_RE.exec(element.style.backgroundImage);
    if (bgMatch && bgMatch[1]) {
      currentUrl = bgMatch[1];
      isBackgroundImage = true;
    }
  }

  if (!isYtimgThumbnailUrl(currentUrl)) return;

  let videoId = extractVideoIdFromUrl(currentUrl);
  if (!videoId) return;

  const preferred = currentPreference();
  const lock = lockFor(preferred, videoId);
  if (element.getAttribute("data-hq-upgraded") === lock) return;
  element.setAttribute("data-hq-upgraded", lock);

  const currentFile = extractFileFromUrl(currentUrl);
  const isLive = hasLiveSuffix(currentUrl);

  const applyFile = function (file) {
    if (!element || element.isConnected === false) return;
    const finalFile = applyLiveSuffix(file, isLive);
    if (finalFile === currentFile && currentUrl.indexOf("/vi_webp/") === -1) return;
    const finalUrl = "https://i.ytimg.com/vi/" + videoId + "/" + finalFile;
    // resolveThumbnailFile has already loaded this image, so the swap is not seen.
    if (isBackgroundImage) {
      element.style.backgroundImage = 'url("' + finalUrl + '")';
    } else {
      element.removeAttribute("srcset");
      element.src = finalUrl;
    }
  };

  resolveThumbnailFile(videoId, preferred, applyFile, Image);
}

let activeStopObserver = null;
let activeClearSettle = null;
let focusConfigListener = null;

function initFocusObserver() {
  let findTargetsAndUpgrade = function (container) {
    if (getHqMode() === "off") return;
    if (!container) return;
    let root = container.shadowRoot || container;

    let img = root.querySelector ? root.querySelector("img") : null;
    if (!img && root !== container && container.querySelector) {
      img = container.querySelector("img");
    }
    if (img) upgradeThumbnailQuality(img);

    let bgElements = [];
    if (root.querySelectorAll) {
      bgElements = root.querySelectorAll('ytlr-thumbnail-details, [style*="background-image"]');
    } else if (container.querySelectorAll) {
      bgElements = container.querySelectorAll('ytlr-thumbnail-details, [style*="background-image"]');
    }
    for (let b = 0; b < bgElements.length; b++) {
      upgradeThumbnailQuality(bgElements[b]);
    }

    if (container.style && container.style.backgroundImage) {
      upgradeThumbnailQuality(container);
    }
  };

  let getScopeRoot = function () {
    return (typeof document !== "undefined" && document.getElementById && document.getElementById("container")) || document;
  };

  let settleTimer = null;
  let settleTarget = null;
  activeClearSettle = function () {
    if (typeof settleTimer === "function") settleTimer();
    settleTimer = null;
    settleTarget = null;
  };
  let runSettleUpgrade = function () {
    settleTimer = null;
    const target = settleTarget;
    settleTarget = null;
    if (getHqMode() === "off") return;
    if (!target || target.isConnected === false) return;
    if (typeof isNavBusy === "function" && isNavBusy()) {
      var rem = typeof getNavBusyRemainingMs === "function" ? getNavBusyRemainingMs() : 250;
      settleTarget = target;
      settleTimer = scheduleTimeout(runSettleUpgrade, Math.max(60, rem + 40));
      return;
    }
    const scopeRoot = getScopeRoot();
    const focused = (scopeRoot && scopeRoot.querySelector ? scopeRoot.querySelector(".zylon-focus") : null) || document.querySelector(".zylon-focus");
    if (!focused) return;
    // Still the focused tile, or one that contains it, or one inside it.
    if (focused !== target && !target.contains(focused) && !focused.contains(target)) return;
    findTargetsAndUpgrade(target);
  };
  let scheduleUpgrade = function (container) {
    if (getHqMode() === "off") return;
    settleTarget = container;
    if (typeof settleTimer === "function") settleTimer();
    settleTimer = scheduleTimeout(runSettleUpgrade, FOCUS_SETTLE_MS);
  };

  let closestFocused = function (element) {
    let current = element;
    let depth = 0;
    while (current && depth < 16) {
      if (current.classList && current.classList.contains("zylon-focus")) {
        return current;
      }
      let nextParent = current.parentElement;
      if (!nextParent && current.getRootNode) {
        let rootNode = current.getRootNode();
        nextParent = (rootNode && rootNode.host) || null;
      }
      current = nextParent;
      depth += 1;
    }
    return null;
  };

  let isInsideOverlayStage = function (el) {
    var node = el;
    var depth = 0;
    while (node && depth < 10) {
      if (node.tagName && String(node.tagName).toLowerCase() === "yt-unified-overlay-stage") return true;
      node = node.parentNode;
      depth += 1;
    }
    return false;
  };

  let isInsideWatchNextShelf = function (el) {
    if (!el) return false;
    var node = el;
    var depth = 0;
    while (node && depth < 14) {
      var tag = node.tagName ? String(node.tagName).toLowerCase() : "";
      if (
        tag === "ytlr-pivot" ||
        tag === "ytlr-watch-next-shelf" ||
        tag === "ytlr-pivot-shelf-renderer" ||
        tag === "ytlr-pivot-renderer"
      ) {
        return true;
      }
      node = node.parentNode || (node.getRootNode ? node.getRootNode().host : null) || null;
      depth += 1;
    }
    return false;
  };

  let processMutations = function (mutations) {
    if (getHqMode() === "off" || !mutations || !mutations.length) return;
    var guardChecked = false;
    var onWatchPage = false;
    var overlayOpen = false;
    var ensureGuards = function () {
      if (guardChecked) return !overlayOpen;
      guardChecked = true;
      onWatchPage = typeof isWatchPageActive === "function" && isWatchPageActive();
      overlayOpen = typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(typeof document !== "undefined" ? document : null);
      return !overlayOpen;
    };
    var navBusyNow = typeof isNavBusy === "function" && isNavBusy();
    try {
      let focusedEl = null;
      let focusedLookupDone = false;
      const preferred = currentPreference();
      for (let m = 0; m < mutations.length; m++) {
        let mutation = mutations[m];
        if (!mutation || !mutation.type) continue;
        let element = mutation.target;

        if (mutation.type === "attributes" && mutation.attributeName === "class") {
          if (element && element.classList && element.classList.contains("zylon-focus")) {
            if (!ensureGuards()) return;
            if (isInsideOverlayStage(element)) continue;
            if (onWatchPage && !isInsideWatchNextShelf(element)) continue;
            scheduleUpgrade(element);
          }
          continue;
        }

        if (mutation.type === "attributes" && mutation.attributeName === "style") {
          let tag = element && element.tagName ? String(element.tagName).toLowerCase() : "";
          let bgStyle = element && element.style ? element.style.backgroundImage : "";
          if (!bgStyle || !isYtimgThumbnailUrl(bgStyle)) continue;
          if (tag !== "ytlr-thumbnail-details" && bgStyle.indexOf("ytimg.com") === -1) continue;
          if (!ensureGuards()) return;
          if (isInsideOverlayStage(element)) continue;
          if (onWatchPage && !isInsideWatchNextShelf(element)) continue;
          let focusedBgParent = closestFocused(element);
          if (focusedBgParent) {
            let bgMatch = BG_URL_RE.exec(bgStyle);
            let liveBgId = extractVideoIdFromUrl(bgMatch ? bgMatch[1] : "");
            let lockedBg = element.getAttribute ? element.getAttribute("data-hq-upgraded") : null;
            if (lockedBg && liveBgId && lockedBg === lockFor(preferred, liveBgId)) continue;
            if (element.removeAttribute) element.removeAttribute("data-hq-upgraded");
            if (navBusyNow) scheduleUpgrade(focusedBgParent);
            else upgradeThumbnailQuality(element);
          }
          continue;
        }

        if (mutation.type === "attributes") {
          if (mutation.attributeName !== "src" && mutation.attributeName !== "srcset") continue;
          if (!element || element.tagName !== "IMG") continue;
          let attr =
            mutation.attributeName === "src"
              ? element.getAttribute("src")
              : element.getAttribute("srcset");
          if (!isYtimgThumbnailUrl(attr)) continue;
          if (!ensureGuards()) return;
          if (isInsideOverlayStage(element)) continue;
          if (onWatchPage && !isInsideWatchNextShelf(element)) continue;

          let focusedParent = closestFocused(element);
          if (focusedParent) {
            // Our own swap changes src too; a tile already upgraded for this preference and
            // video is left alone, so a swap does not start another round.
            let lockedValue = element.getAttribute("data-hq-upgraded");
            let liveVideoId = extractVideoIdFromUrl(element.src || "");
            if (lockedValue && lockedValue === lockFor(preferred, liveVideoId)) continue;
            element.removeAttribute("data-hq-upgraded");
            if (navBusyNow) scheduleUpgrade(focusedParent);
            else upgradeThumbnailQuality(element);
          }
          continue;
        }

        if (mutation.type === "childList") {
          if (!mutation.addedNodes || mutation.addedNodes.length === 0) continue;
          if (!ensureGuards()) return;
          if (isInsideOverlayStage(element)) continue;
          if (onWatchPage && !isInsideWatchNextShelf(element)) continue;
          if (!focusedLookupDone) {
            focusedLookupDone = true;
            let scopeRoot = getScopeRoot();
            focusedEl = (scopeRoot && scopeRoot.querySelector ? scopeRoot.querySelector(".zylon-focus") : null) || document.querySelector(".zylon-focus");
          }
          let upgradedOnce = false;
          for (let n = 0; n < mutation.addedNodes.length; n++) {
            let node = mutation.addedNodes[n];
            if (node.nodeType !== 1) continue;

            if (
              focusedEl &&
              (focusedEl === node || focusedEl.contains(node) || node.contains(focusedEl))
            ) {
              if (!upgradedOnce) {
                scheduleUpgrade(focusedEl);
                upgradedOnce = true;
                break;
              }
            } else if (!focusedEl && node.querySelectorAll) {
              let focusedChildren = node.querySelectorAll(".zylon-focus");
              for (let c = 0; c < focusedChildren.length; c++) {
                scheduleUpgrade(focusedChildren[c]);
              }
            }
          }
        }
      }
    } catch (err) {
      console.error("[AxoTube:hqThumbnailsFocusObserver] Focus handling failed:", err);
    }
  };

  let observer = null;

  let startObserver = function () {
    if (getHqMode() === "off") return;
    if (observer || typeof subscribeDom !== "function") return;
    let container = document.getElementById("container") || document.body;
    if (!container) return;
    observer = subscribeDom(
      function (mutations) {
        if (getHqMode() === "off") return;
        processMutations(mutations || []);
      },
      { debounceMs: 100 },
    );
  };

  let stopObserver = function () {
    if (typeof observer === "function") {
      try {
        observer();
      } catch (e) {}
      observer = null;
    }
  };
  activeStopObserver = stopObserver;

  let syncWithConfig = function () {
    if (getHqMode() !== "off") startObserver();
    else stopObserver();
  };

  // Performance-mode switches change the thumbnail mode, so they re-sync too.
  let syncKeys = [
    "enableHqThumbnails",
    "hqThumbnailQuality",
    "performanceMode",
    "enableReducedMotion",
    "enableLowMemoryMode",
  ];
  focusConfigListener = function (event) {
    if (event.detail && syncKeys.indexOf(event.detail.key) !== -1) syncWithConfig();
  };
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configChangeEmitter.addEventListener("configChange", focusConfigListener);
  }

  syncWithConfig();
}

let focusObserverBooted = false;
let focusDomListener = null;
let focusBootTimer = null;

export function initHqThumbnailsFocusObserver() {
  if (focusObserverBooted) return;
  focusObserverBooted = true;
  if (typeof document !== "undefined" && document.readyState === "loading") {
    focusDomListener = function () {
      focusBootTimer = scheduleTimeout(initFocusObserver, 1000);
    };
    document.addEventListener("DOMContentLoaded", focusDomListener);
  } else {
    focusBootTimer = scheduleTimeout(initFocusObserver, 1000);
  }
}

export function destroyHqThumbnailsFocusObserver() {
  focusObserverBooted = false;
  if (focusBootTimer) {
    if (typeof focusBootTimer === "function") focusBootTimer();
    focusBootTimer = null;
  }
  if (typeof activeClearSettle === "function") {
    activeClearSettle();
    activeClearSettle = null;
  }
  if (typeof activeStopObserver === "function") {
    activeStopObserver();
    activeStopObserver = null;
  }
  if (focusConfigListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", focusConfigListener);
    focusConfigListener = null;
  }
  if (focusDomListener && typeof document !== "undefined" && typeof document.removeEventListener === "function") {
    document.removeEventListener("DOMContentLoaded", focusDomListener);
    focusDomListener = null;
  }
}
