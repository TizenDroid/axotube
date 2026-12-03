// Shows the time remaining in place of the elapsed time in the player (e.g. -4:17),
// the way the official apps do. Off by default; the elapsed time is restored when
// it is turned off or the video is live. Ported from VacuumTube's remaining-time.
// Subscribes to PlayerController instead of attaching redundant <video> listeners.
import { configRead, configChangeEmitter } from "../config.js";
import { getCurrentPlayer, PlayerController } from "../shared/playerLifecycle.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { subscribeElement } from "../shared/domBus.js";

let label = null;
let labelObserver = null;
let showing = false;
let initialized = false;
let unsubscribers = [];
let configListener = null;

function pad(n) {
  return n < 10 ? "0" + n : String(n);
}

function secondsToTime(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours > 0 ? hours + ":" + pad(minutes) + ":" + pad(seconds) : minutes + ":" + pad(seconds);
}

function isWatchPage() {
  var win = typeof window !== "undefined" ? window : null;
  var doc = typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function") {
    return isWatchPageActive(win, doc);
  }
  return /#\/watch/.test((win && win.location && win.location.hash) || "");
}

function findLabel() {
  const elapsed = document.querySelector('[idomkey="time-label"] > [idomkey="elapsedTime"]');
  return elapsed ? elapsed.parentElement : null;
}

function getElapsedTextNode() {
  const node = label ? label.querySelector('[idomkey="elapsedTime"]') : null;
  const text = node ? node.firstChild : null;
  return text && text.nodeType === Node.TEXT_NODE ? text : null;
}

// Youtube re-renders the time label when the controls appear, so it is
// observed and the remaining time is written again whenever that happens.
function setLabel(next) {
  if (next === label) return;
  if (typeof labelObserver === "function") {
    try {
      labelObserver();
    } catch (e) {}
  }
  labelObserver = null;
  label = next;
  showing = false;
  if (label && typeof subscribeElement === "function") {
    labelObserver = subscribeElement(
      label,
      function () {
        render();
      },
      { characterData: true, childList: true, subtree: true },
    );
  }
}

function readPlayer(player, method, fallback) {
  try {
    const value = player && typeof player[method] === "function" ? player[method]() : fallback;
    return value === undefined ? fallback : value;
  } catch (err) {
    return fallback;
  }
}

function isLive(player) {
  const data = readPlayer(player, "getVideoData", null);
  return !!(data && data.isLive);
}

function render() {
  const enabled = !!configRead("enableRemainingTime");
  if (!enabled && !showing) return;

  if (!label || !label.parentNode) setLabel(findLabel());
  const node = getElapsedTextNode();
  if (!node) return;

  const player = getCurrentPlayer();
  const active = enabled && !!player && isWatchPage() && !isLive(player);

  if (!active) {
    if (showing) {
      // Put the elapsed time back; YouTube does not render it while controls are hidden.
      const elapsed = Math.floor(readPlayer(player, "getCurrentTime", 0));
      node.data = secondsToTime(elapsed);
    }
    showing = false;
    return;
  }

  const duration = Math.floor(readPlayer(player, "getDuration", 0));
  const elapsed = Math.floor(readPlayer(player, "getCurrentTime", 0));
  const rate = readPlayer(player, "getPlaybackRate", 1) || 1;
  const remaining = Math.round(Math.max(0, (duration - elapsed) / rate)); // speed-adjusted
  const text = "-" + secondsToTime(remaining);

  showing = true;
  if (node.data !== text) node.data = text;
}

export function initRemainingTime() {
  if (initialized) return;
  initialized = true;

  if (typeof PlayerController !== "undefined" && PlayerController && typeof PlayerController.on === "function") {
    unsubscribers.push(PlayerController.on("timeTick", render));
    unsubscribers.push(PlayerController.on("play", render));
    unsubscribers.push(PlayerController.on("pause", render));
    unsubscribers.push(PlayerController.on("seek", render));
    unsubscribers.push(PlayerController.on("rateChange", render));
    unsubscribers.push(PlayerController.on("videoChange", render));
  }

  if (
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configListener = function (event) {
      if (event && event.detail && event.detail.key === "enableRemainingTime") render();
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }

  render();
}

export function destroyRemainingTime() {
  if (!initialized) return;
  initialized = false;
  for (let i = 0; i < unsubscribers.length; i++) {
    try {
      unsubscribers[i]();
    } catch (e) {}
  }
  unsubscribers = [];
  if (typeof labelObserver === "function") {
    try {
      labelObserver();
    } catch (e) {}
    labelObserver = null;
  }
  label = null;
  showing = false;
  if (
    configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }
}

export const destroy = destroyRemainingTime;

