// Shows the time remaining in place of the elapsed time in the player (e.g. -4:17),
// the way the official apps do. Off by default; the elapsed time is restored when
// it is turned off or the video is live. Ported from VacuumTube's remaining-time.
// Subscribes to PlayerController instead of attaching redundant <video> listeners.
import { configRead, configChangeEmitter } from "../config.js";
import { getCurrentPlayer, PlayerController, onWatchLeave } from "../shared/playerLifecycle.js";
import {
  getCurrentTime,
  getDuration,
  getPlaybackRate,
  isAdPlaying,
  isLive as isPlayerLive,
} from "../shared/player/controller.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { subscribeDom, subscribeElement } from "../shared/domBus.js";

let label = null;
let labelObserver = null;
let domObserver = null;
let showing = false;
let initialized = false;
let unsubscribers = [];
let configListener = null;
let lastRenderKey = "";
let lastRenderedText = "";
let lastFindLabelAt = 0;
let writingOwnText = false;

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
  const counter = doc.querySelector("ytlr-time-counter");
  if (counter && hasVisibleText(counter)) return counter;
  const elapsed = doc.querySelector(".ytp-time-current");
  if (elapsed && hasVisibleText(elapsed)) return elapsed;
  if (typeof doc.querySelectorAll === "function") {
    const spans = doc.querySelectorAll("ytlr-progress-bar span");
    for (let i = 0; spans && i < spans.length; i++) {
      const sp = spans[i];
      const txt = sp && typeof sp.textContent === "string" ? sp.textContent.trim() : "";
      if (/^-?\d+:\d{2}(?::\d{2})?$/.test(txt)) return sp;
    }
  }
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
    const current = label.querySelector(".ytp-time-current");
    if (current) {
      const currentText = findFirstTextNode(current);
      if (currentText) return currentText;
    }
  }
  return findFirstTextNode(label);
}

function writeTimeText(node, valueText) {
  const current = typeof node.data === "string" ? node.data : "";
  const slashIdx = current.indexOf(" / ");
  const next = slashIdx !== -1 ? valueText + current.slice(slashIdx) : valueText;
  if (node.data !== next) {
    writingOwnText = true;
    try {
      node.data = next;
    } finally {
      writingOwnText = false;
    }
  }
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
    domObserver = subscribeDom(
      function (mutations) {
        if (!initialized || !configRead("enableRemainingTime")) {
          disconnectDomObserver();
          return;
        }
        if (mutations && mutations.length) {
          var hasChild = false;
          for (var i = 0; i < mutations.length; i++) {
            if (mutations[i] && mutations[i].type === "childList") {
              hasChild = true;
              break;
            }
          }
          if (!hasChild) return;
        }
        if (!label || !label.parentNode || !hasVisibleText(label)) {
          const next = findLabel();
          if (next) {
            render();
          }
        } else {
          disconnectDomObserver();
        }
      },
      { debounceMs: 250, ignoreFocusClass: true },
    );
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
  lastRenderKey = "";
  lastRenderedText = "";
  if (label && typeof subscribeElement === "function") {
    labelObserver = subscribeElement(
      label,
      function () {
        if (writingOwnText) return;
        render();
      },
      { characterData: true, childList: true, subtree: true },
    );
  }
}

export function formatEndingTime(remainingSeconds, nowMsOverride) {
  var base = typeof nowMsOverride === "number" && isFinite(nowMsOverride) ? nowMsOverride : Date.now();
  var finish = new Date(base + Math.max(0, remainingSeconds) * 1000);
  var h = finish.getHours();
  var m = finish.getMinutes();
  var suffix = h >= 12 ? "PM" : "AM";
  var h12 = h % 12;
  if (h12 === 0) h12 = 12;
  return h12 + ":" + pad(m) + " " + suffix;
}

function render(evt, isTimeTick) {
  const enabled = !!configRead("enableRemainingTime");
  if (!enabled && !showing) {
    disconnectDomObserver();
    return;
  }

  const hasLabel = !!(label && label.parentNode && hasVisibleText(label));
  if (!hasLabel) {
    const now = Date.now();
    if (isTimeTick && lastFindLabelAt > 0 && now - lastFindLabelAt < 1000) {
      return;
    }
    lastFindLabelAt = now;
    setLabel(findLabel());
  }
  syncDomObserver();
  const node = getElapsedTextNode();
  if (!node) return;

  const player = (evt && typeof evt === "object" && evt.player) || getCurrentPlayer();
  const duration = Math.floor(getDuration({ player: player }));
  const active =
    enabled &&
    !!player &&
    isWatchPage() &&
    duration > 0 &&
    !isPlayerLive({ player: player }) &&
    !isAdPlaying({ player: player });

  if (!active) {
    if (showing) {
      // Put the elapsed time back; YouTube does not render it while controls are hidden.
      const elapsed = Math.floor(getCurrentTime({ player: player }));
      writeTimeText(node, secondsToTime(elapsed));
    }
    showing = false;
    lastRenderKey = "";
    lastRenderedText = "";
    return;
  }

  const elapsed = Math.floor(getCurrentTime({ player: player }));
  const rate = getPlaybackRate({ player: player }) || 1;
  const showEnding = configRead("showEndingTime") === true;
  const minuteKey = showEnding ? "|" + Math.floor(Date.now() / 60000) : "";
  const key = elapsed + "|" + duration + "|" + rate + "|" + (showEnding ? "1" : "0") + minuteKey;
  if (showing && key === lastRenderKey && lastRenderedText) {
    const curData = typeof node.data === "string" ? node.data : "";
    if (curData === lastRenderedText || curData.indexOf(lastRenderedText + " / ") === 0) {
      return;
    }
  }
  const remaining = Math.round(Math.max(0, (duration - elapsed) / rate)); // speed-adjusted
  var text = "-" + secondsToTime(remaining);
  if (showEnding) {
    text = text + " \u00b7 ends " + formatEndingTime(remaining);
  }

  showing = true;
  lastRenderKey = key;
  lastRenderedText = text;
  writeTimeText(node, text);
}

export function initRemainingTime() {
  if (initialized) return;
  initialized = true;

  if (typeof PlayerController !== "undefined" && PlayerController && typeof PlayerController.on === "function") {
    unsubscribers.push(PlayerController.on("timeTick", function (evt) {
      render(evt, true);
    }));
    unsubscribers.push(PlayerController.on("play", render));
    unsubscribers.push(PlayerController.on("pause", render));
    unsubscribers.push(PlayerController.on("seek", render));
    unsubscribers.push(PlayerController.on("rateChange", render));
    unsubscribers.push(PlayerController.on("videoChange", function (evt) {
      lastRenderKey = "";
      lastRenderedText = "";
      lastFindLabelAt = 0;
      render(evt);
    }));
  }
  if (typeof onWatchLeave === "function") {
    unsubscribers.push(onWatchLeave(function () {
      disconnectDomObserver();
      setLabel(null);
      lastRenderKey = "";
      lastRenderedText = "";
      lastFindLabelAt = 0;
    }));
  }

  if (
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configListener = function (event) {
      if (event && event.detail && (event.detail.key === "enableRemainingTime" || event.detail.key === "showEndingTime")) render();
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
  lastRenderKey = "";
  lastRenderedText = "";
  lastFindLabelAt = 0;
  writingOwnText = false;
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
