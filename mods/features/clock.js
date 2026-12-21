// On-screen clock. Off by default. clockMode decides when it shows:
//   "always"      on every screen
//   "notPlaying"  only when no video is playing (paused, ended, or not on a video)
// When clockOnlyWhenPaused is enabled (and the clock is active), the clock hides
// during active watch-page playback and appears immediately when paused, when an
// overlay/controls menu is open, or when off the watch page.
import { configRead, configChangeEmitter } from "../config.js";
import { subscribeDom } from "../shared/domBus.js";
import { getCurrentPlayer, getCurrentVideo, onWatchEnter, onWatchLeave } from "../shared/playerLifecycle.js";
import { formatClock } from "../shared/clockFormat.js";
import { hasOpenOverlayInDom, isPlayerControlsVisible, isElementClosingOrHidden } from "../shared/ytSelectors.js";
import { setStyle, removeStyle } from "../shared/styleManager.js";

import { subscribeRoute } from "../shared/eventBus.js";
import { scheduleTimeout } from "../shared/scheduler.js";

var CLOCK_ID = "axo-clock";
var STYLE_ID = "axo-clock-style";
var MEDIA_EVENTS = ["play", "playing", "pause", "ended", "emptied"];
var POSITION_CLASS = {
  topLeft: "axo-clock-top-left",
  topRight: "axo-clock-top-right",
  bottomLeft: "axo-clock-bottom-left",
  bottomRight: "axo-clock-bottom-right",
};
var CSS =
  "\n#" + CLOCK_ID + " {\n" +
  "  position: fixed;\n" +
  "  z-index: 9000;\n" +
  "  pointer-events: none;\n" +
  "  padding: 3vh 3vw;\n" +
  '  font-family: "YouTube Sans", Roboto, "Noto Sans", Arial, sans-serif;\n' +
  "  font-size: 4vh;\n" +
  "  line-height: 1;\n" +
  "  font-variant-numeric: tabular-nums;\n" +
  "  color: rgba(255, 255, 255, 0.92);\n" +
  "  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.85);\n" +
  "}\n" +
  "#" + CLOCK_ID + ".axo-clock-top-left { top: 0; left: 0; }\n" +
  "#" + CLOCK_ID + ".axo-clock-top-right { top: 0; right: 0; }\n" +
  "#" + CLOCK_ID + ".axo-clock-bottom-left { bottom: 0; left: 0; }\n" +
  "#" + CLOCK_ID + ".axo-clock-bottom-right { bottom: 0; right: 0; }\n";

var node = null;
var timer = null;
var startTimerId = null;
var timerSeconds = false;
var initialized = false;
var clockRouteUnsubs = [];
var clockFallbackHash = false;
var overlayObserver = null;

function ensureStyle() {
  setStyle(STYLE_ID, CSS, { preferNonceStyle: true });
}

function removeClockStyle() {
  removeStyle(STYLE_ID);
}

// Only the watch page counts as playback. A video preview on a browse page plays in a
// tile, and it is not something the viewer is watching, so it must not hide the clock.
function onWatchRoute() {
  return /#\/watch/.test(window.location.hash || "");
}

function isVideoPlaying() {
  if (!onWatchRoute()) return false;
  // The player's own video, not the first <video> in the page.
  var player = getCurrentPlayer();
  var video = (player && player.querySelector && player.querySelector("video")) || getCurrentVideo();
  return !!(video && !video.paused && !video.ended);
}

function isClockEnabled() {
  var mode = configRead("clockMode");
  if (mode === "always" || mode === "notPlaying") return true;
  return false;
}

function isZeroRectElement(el) {
  if (!el) return true;
  if (typeof el.getBoundingClientRect === "function") {
    try {
      var rect = el.getBoundingClientRect();
      if (rect && rect.width === 0 && rect.height === 0) return true;
    } catch (e) {}
  }
  return false;
}

function isControlElementVisible(el) {
  if (!el) return false;
  if (el.style) {
    if (el.style.display === "none" || el.style.visibility === "hidden" || el.style.opacity === "0") {
      return false;
    }
  }
  if (isZeroRectElement(el)) return false;
  if (typeof isElementClosingOrHidden === "function") {
    try {
      if (isElementClosingOrHidden(el)) return false;
    } catch (e) {}
  }
  if (typeof window !== "undefined" && window && typeof window.getComputedStyle === "function") {
    try {
      var st = window.getComputedStyle(el);
      if (st && (st.display === "none" || st.visibility === "hidden" || st.opacity === "0")) {
        return false;
      }
    } catch (e) {}
  }
  return true;
}

export function isOverlayOrControlsVisible() {
  if (typeof hasOpenOverlayInDom === "function") {
    try {
      if (hasOpenOverlayInDom(document)) return true;
    } catch (e) {}
  }
  if (typeof isPlayerControlsVisible === "function") {
    try {
      if (isPlayerControlsVisible(document)) return true;
    } catch (e) {}
  }
  if (typeof document !== "undefined" && document) {
    var selector =
      'ytlr-watch-default ytlr-player-actions-container:not(.zylon-hidden):not([aria-hidden="true"]), ' +
      'ytlr-player-actions-container:not(.zylon-hidden):not([aria-hidden="true"]), ' +
      ".html5-video-player:not(.ytp-autohide) .ytp-chrome-bottom";
    try {
      if (typeof document.querySelectorAll === "function") {
        var matches = document.querySelectorAll(selector);
        for (var i = 0; matches && i < matches.length; i++) {
          if (isControlElementVisible(matches[i])) return true;
        }
      } else if (typeof document.querySelector === "function") {
        var controls = document.querySelector(selector);
        if (isControlElementVisible(controls)) return true;
      }
    } catch (e) {}
  }
  return false;
}

function shouldShow() {
  if (!isClockEnabled()) return false;
  var mode = configRead("clockMode");
  var onlyWhenPaused = !!configRead("clockOnlyWhenPaused");
  if (onlyWhenPaused) {
    if (!onWatchRoute()) return true;
    if (isOverlayOrControlsVisible()) return true;
    return !isVideoPlaying();
  }
  if (mode === "always") return true;
  if (mode === "notPlaying") return !isVideoPlaying();
  return true;
}

function stopTimer() {
  if (typeof timer === "function") timer();
  timer = null;
  if (typeof startTimerId === "function") startTimerId();
  startTimerId = null;
}

function msToNextMinute() {
  return 60000 - (Date.now() % 60000) + 50;
}

// With seconds shown the text changes every second. Without them it changes once a minute,
// so the clock waits for the minute instead of repainting every second.
function startTimer(seconds) {
  timerSeconds = seconds;
  timer = scheduleTimeout(tick, seconds ? 1000 : msToNextMinute());
}

function tick() {
  timer = null;
  if (!node) return;
  render();
  startTimer(timerSeconds);
}

function removeNode() {
  stopTimer();
  if (node && node.parentNode) node.parentNode.removeChild(node);
  node = null;
}

function disconnectOverlayObserver() {
  if (typeof overlayObserver === "function") {
    try {
      overlayObserver();
    } catch (e) {}
    overlayObserver = null;
  }
}

function syncOverlayObserver() {
  var needObserver = initialized && isClockEnabled() && !!configRead("clockOnlyWhenPaused");
  if (!needObserver) {
    disconnectOverlayObserver();
    return;
  }
  if (overlayObserver) return;
  if (typeof subscribeDom !== "function" || !document.body) return;
  try {
    overlayObserver = subscribeDom(
      function () {
        syncClock();
      },
      { debounceMs: 120, ignoreFocusClass: true }
    );
  } catch (e) {
    overlayObserver = null;
  }
}

function render() {
  if (!node) {
    node = document.createElement("div");
    node.id = CLOCK_ID;
    document.body.appendChild(node);
  }
  var positionClass = POSITION_CLASS[configRead("clockPosition")] || POSITION_CLASS.topRight;
  if (node.className !== positionClass) node.className = positionClass;
  var text = formatClock(
    new Date(),
    configRead("clockFormat"),
    !!configRead("clockShowSeconds"),
  );
  if (node.textContent !== text) node.textContent = text;
}

export function syncClock() {
  if (!document.body) return;
  if (!shouldShow()) {
    removeNode();
    return;
  }
  ensureStyle();
  render();
  var seconds = !!configRead("clockShowSeconds");
  if (timer !== null && timerSeconds !== seconds) stopTimer();
  if (timer === null) startTimer(seconds);
}

function onHashChange() {
  syncClock();
}

function onConfigChange(event) {
  var key = event.detail && event.detail.key;
  if (
    key === "clockMode" ||
    key === "clockOnlyWhenPaused" ||
    key === "clockFormat" ||
    key === "clockPosition" ||
    key === "clockShowSeconds"
  ) {
    syncOverlayObserver();
    syncClock();
  }
}

function start() {
  startTimerId = null;
  if (!initialized) return;
  if (!document.body) {
    startTimerId = scheduleTimeout(start, 250);
    return;
  }
  syncOverlayObserver();
  syncClock();
}

export function initClock() {
  if (initialized) {
    syncOverlayObserver();
    syncClock();
    return;
  }
  initialized = true;
  // Playback state changes come as media events, which do not bubble, so listen
  // in the capture phase on the document.
  MEDIA_EVENTS.forEach(function (type) {
    document.addEventListener(type, syncClock, true);
  });
  // Leaving or entering the watch page changes the answer without a media event.
  if (typeof onWatchEnter === "function" && typeof onWatchLeave === "function") {
    clockRouteUnsubs.push(onWatchEnter(onHashChange));
    clockRouteUnsubs.push(onWatchLeave(onHashChange));
  } else if (typeof subscribeRoute === "function") {
    clockRouteUnsubs.push(subscribeRoute(onHashChange));
  }
  configChangeEmitter.addEventListener("configChange", onConfigChange);
  start();
}

export function destroyClock() {
  if (!initialized) {
    disconnectOverlayObserver();
    removeNode();
    removeClockStyle();
    return;
  }
  initialized = false;
  disconnectOverlayObserver();
  MEDIA_EVENTS.forEach(function (type) {
    if (typeof document.removeEventListener === "function") {
      document.removeEventListener(type, syncClock, true);
    }
  });
  for (var i = 0; i < clockRouteUnsubs.length; i++) {
    try {
      clockRouteUnsubs[i]();
    } catch (e) {}
  }
  clockRouteUnsubs = [];
  if (clockFallbackHash && typeof window.removeEventListener === "function") {
    // route listener unsubscribed via clockRouteUnsubs
    clockFallbackHash = false;
  }
  if (configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", onConfigChange);
  }
  removeNode();
  removeClockStyle();
}

export const destroy = destroyClock;
