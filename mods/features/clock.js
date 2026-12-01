// On-screen clock. Off by default. clockMode decides when it shows:
//   "always"      on every screen
//   "notPlaying"  only when no video is playing (paused, ended, or not on a video)
// When clockOnlyWhenPaused is enabled (and the clock is active), the clock hides
// during active watch-page playback and appears immediately when paused, when an
// overlay/controls menu is open, or when off the watch page.
import { configRead, configChangeEmitter } from "../config.js";
import { getCurrentPlayer, getCurrentVideo, onWatchEnter, onWatchLeave } from "../shared/playerLifecycle.js";
import { formatClock } from "../shared/clockFormat.js";
import { hasOpenOverlayInDom } from "../shared/ytSelectors.js";

const CLOCK_ID = "axo-clock";
const STYLE_ID = "axo-clock-style";
const MEDIA_EVENTS = ["play", "playing", "pause", "ended", "emptied"];
const POSITION_CLASS = {
  topLeft: "axo-clock-top-left",
  topRight: "axo-clock-top-right",
  bottomLeft: "axo-clock-bottom-left",
  bottomRight: "axo-clock-bottom-right",
};
const CSS = `
#${CLOCK_ID} {
  position: fixed;
  z-index: 9000;
  pointer-events: none;
  padding: 3vh 3vw;
  font-family: "YouTube Sans", Roboto, "Noto Sans", Arial, sans-serif;
  font-size: 4vh;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: rgba(255, 255, 255, 0.92);
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.85);
}
#${CLOCK_ID}.axo-clock-top-left { top: 0; left: 0; }
#${CLOCK_ID}.axo-clock-top-right { top: 0; right: 0; }
#${CLOCK_ID}.axo-clock-bottom-left { bottom: 0; left: 0; }
#${CLOCK_ID}.axo-clock-bottom-right { bottom: 0; right: 0; }
`;

let node = null;
let timer = null;
let startTimerId = null;
let timerSeconds = false;
let initialized = false;
let clockRouteUnsubs = [];
let clockFallbackHash = false;
let overlayObserver = null;

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS;
  (document.head || document.documentElement).appendChild(style);
}

function removeStyle() {
  const style = document.getElementById(STYLE_ID);
  if (style && style.parentNode) style.parentNode.removeChild(style);
}

// Only the watch page counts as playback. A video preview on a browse page plays in a
// tile, and it is not something the viewer is watching, so it must not hide the clock.
function onWatchRoute() {
  return /#\/watch/.test(window.location.hash || "");
}

function isVideoPlaying() {
  if (!onWatchRoute()) return false;
  // The player's own video, not the first <video> in the page.
  const player = getCurrentPlayer();
  const video = (player && player.querySelector && player.querySelector("video")) || getCurrentVideo();
  return !!(video && !video.paused && !video.ended);
}

function isClockEnabled() {
  const mode = configRead("clockMode");
  if (mode === "always" || mode === "notPlaying") return true;
  if (mode === "off") return false;
  return configRead("enableClock") === true;
}

function isOverlayOrControlsVisible() {
  if (typeof hasOpenOverlayInDom === "function") {
    try {
      if (hasOpenOverlayInDom(document)) return true;
    } catch (e) {}
  }
  if (typeof document !== "undefined" && document && typeof document.querySelector === "function") {
    try {
      const controls = document.querySelector(
        ".ytLrWatchDefaultControlsVisible, ytlr-player-controls:not(.zylon-hidden):not([aria-hidden='true']), .html5-video-player:not(.ytp-autohide) .ytp-chrome-bottom",
      );
      if (controls && (!controls.style || (controls.style.display !== "none" && controls.style.visibility !== "hidden"))) {
        return true;
      }
    } catch (e) {}
  }
  return false;
}

function shouldShow() {
  if (!isClockEnabled()) return false;
  const mode = configRead("clockMode");
  const onlyWhenPaused = !!configRead("clockOnlyWhenPaused");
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
  if (timer !== null) clearTimeout(timer);
  timer = null;
  if (startTimerId !== null) clearTimeout(startTimerId);
  startTimerId = null;
}

function msToNextMinute() {
  return 60000 - (Date.now() % 60000) + 50;
}

// With seconds shown the text changes every second. Without them it changes once a minute,
// so the clock waits for the minute instead of repainting every second.
function startTimer(seconds) {
  timerSeconds = seconds;
  timer = setTimeout(tick, seconds ? 1000 : msToNextMinute());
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
  if (overlayObserver) {
    try {
      overlayObserver.disconnect();
    } catch (e) {}
    overlayObserver = null;
  }
}

function syncOverlayObserver() {
  const needObserver = initialized && isClockEnabled() && !!configRead("clockOnlyWhenPaused");
  if (!needObserver) {
    disconnectOverlayObserver();
    return;
  }
  if (overlayObserver) return;
  if (typeof MutationObserver !== "function" || !document.body) return;
  try {
    overlayObserver = new MutationObserver(() => {
      syncClock();
    });
    overlayObserver.observe(document.body, {
      childList: true,
      attributes: true,
      attributeFilter: ["class", "style", "aria-hidden"],
    });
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
  const positionClass = POSITION_CLASS[configRead("clockPosition")] || POSITION_CLASS.topRight;
  if (node.className !== positionClass) node.className = positionClass;
  const text = formatClock(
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
  const seconds = !!configRead("clockShowSeconds");
  if (timer !== null && timerSeconds !== seconds) stopTimer();
  if (timer === null) startTimer(seconds);
}

function onHashChange() {
  syncClock();
}

function onConfigChange(event) {
  const key = event.detail && event.detail.key;
  if (
    key === "clockMode" ||
    key === "enableClock" ||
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
    startTimerId = setTimeout(start, 250);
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
  MEDIA_EVENTS.forEach((type) => {
    document.addEventListener(type, syncClock, true);
  });
  // Leaving or entering the watch page changes the answer without a media event.
  if (typeof onWatchEnter === "function" && typeof onWatchLeave === "function") {
    clockRouteUnsubs.push(onWatchEnter(onHashChange));
    clockRouteUnsubs.push(onWatchLeave(onHashChange));
  } else if (typeof window.addEventListener === "function") {
    window.addEventListener("hashchange", onHashChange);
    clockFallbackHash = true;
  }
  configChangeEmitter.addEventListener("configChange", onConfigChange);
  start();
}

export function destroyClock() {
  if (!initialized) {
    disconnectOverlayObserver();
    removeNode();
    removeStyle();
    return;
  }
  initialized = false;
  disconnectOverlayObserver();
  MEDIA_EVENTS.forEach((type) => {
    if (typeof document.removeEventListener === "function") {
      document.removeEventListener(type, syncClock, true);
    }
  });
  for (let i = 0; i < clockRouteUnsubs.length; i++) {
    try {
      clockRouteUnsubs[i]();
    } catch (e) {}
  }
  clockRouteUnsubs = [];
  if (clockFallbackHash && typeof window.removeEventListener === "function") {
    window.removeEventListener("hashchange", onHashChange);
    clockFallbackHash = false;
  }
  if (configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", onConfigChange);
  }
  removeNode();
  removeStyle();
}

export const destroy = destroyClock;

if (typeof window === "undefined" || !window.__AXOTUBE_REGISTRY_MANAGED__) {
  initClock();
}
