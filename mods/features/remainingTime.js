// Shows the time remaining in place of the elapsed time in the player (e.g. -4:17),
// the way the official apps do. Off by default; the elapsed time is restored when
// it is turned off or the video is live. Ported from VacuumTube's remaining-time.
// Subscribes to PlayerController instead of attaching redundant <video> listeners.
import { configRead, configChangeEmitter } from "../config.js";
import { getCurrentPlayer, PlayerController } from "../shared/playerLifecycle.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { subscribeDom, subscribeElement } from "../shared/domBus.js";

let label = null;
let labelObserver = null;
let domObserver = null;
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

function isTextNode(node) {
  if (!node) return false;
  if (typeof Node !== "undefined" && typeof Node.TEXT_NODE === "number") {
    return node.nodeType === Node.TEXT_NODE;
  }
  return node.nodeType === 3;
}

function hasVisibleText(el) {
  if (!el) return false;
  if (typeof el.textContent === "string" && el.textContent.trim().length > 0) return true;
  return !!findFirstTextNode(el);
}

export function findLabel(docOverride) {
  const doc = docOverride || (typeof document !== "undefined" ? document : null);
  if (!doc || typeof doc.querySelector !== "function") return null;
  const counter =
    doc.querySelector('ytlr-time-counter[idomkey="time-counter"]') ||
    doc.querySelector("ytlr-time-counter");
  if (counter && hasVisibleText(counter)) return counter;
  const elapsed =
    doc.querySelector('[idomkey="time-label"] > [idomkey="elapsedTime"]') ||
    doc.querySelector('[idomkey="time-label"] [idomkey="elapsedTime"]') ||
    doc.querySelector('[idomkey="elapsedTime"]');
  if (elapsed) return elapsed.parentElement || elapsed;
  return null;
}

function findFirstTextNode(el) {
  if (!el) return null;
  if (isTextNode(el)) return el;
  const children = el.childNodes;
  if (children && children.length) {
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (isTextNode(child) && String(child.data || "").trim()) {
        return child;
      }
    }
    for (let j = 0; j < children.length; j++) {
      const found = findFirstTextNode(children[j]);
      if (found) return found;
    }
  }
  if (el.firstChild && isTextNode(el.firstChild)) return el.firstChild;
  return null;
}

function getElapsedTextNode() {
  if (!label) return null;
  if (typeof label.querySelector === "function") {
    const legacy =
      label.querySelector('[idomkey="elapsedTime"]') ||
      label.querySelector('[idomkey="current-time"]');
    if (legacy) {
      const legacyText = findFirstTextNode(legacy);
      if (legacyText) return legacyText;
    }
  }
  return findFirstTextNode(label);
}

function writeTimeText(node, valueText) {
  const current = typeof node.data === "string" ? node.data : "";
  const slashIdx = current.indexOf(" / ");
  const next = slashIdx !== -1 ? valueText + current.slice(slashIdx) : valueText;
  if (node.data !== next) node.data = next;
}

function disconnectDomObserver() {
  if (typeof domObserver === "function") {
    try {
      domObserver();
    } catch (e) {}
    domObserver = null;
  }
}

function syncDomObserver() {
  const needWatch =
    initialized &&
    !!configRead("enableRemainingTime") &&
    isWatchPage() &&
    (!label || !label.parentNode || !hasVisibleText(label));

  if (!needWatch) {
    disconnectDomObserver();
    return;
  }

  if (!domObserver && typeof subscribeDom === "function") {
    domObserver = subscribeDom(function () {
      if (!initialized || !configRead("enableRemainingTime")) {
        disconnectDomObserver();
        return;
      }
      if (!label || !label.parentNode || !hasVisibleText(label)) {
        const next = findLabel();
        if (next) {
          render();
        }
      } else {
        disconnectDomObserver();
      }
    });
  }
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
  if (!enabled && !showing) {
    disconnectDomObserver();
    return;
  }

  if (!label || !label.parentNode || !hasVisibleText(label)) setLabel(findLabel());
  syncDomObserver();
  const node = getElapsedTextNode();
  if (!node) return;

  const player = getCurrentPlayer();
  const active = enabled && !!player && isWatchPage() && !isLive(player);

  if (!active) {
    if (showing) {
      // Put the elapsed time back; YouTube does not render it while controls are hidden.
      const elapsed = Math.floor(readPlayer(player, "getCurrentTime", 0));
      writeTimeText(node, secondsToTime(elapsed));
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
  writeTimeText(node, text);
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
  disconnectDomObserver();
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
