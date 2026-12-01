// When YouTube's player shows its error overlay, offer a retry from the same point.
// The blue key reloads the watch page with a start time, so playback resumes where
// it stopped. The overlay is found by its class (.ytp-error), so a YouTube change
// to that class would turn this off, and nothing else.
import { t } from "../translations/t.js";
import { showToast } from "../ui/ytUI.js";
import { PlayerController, onWatchEnter, onWatchLeave } from "../shared/playerLifecycle.js";
import { isWatchPageActive, hasOpenOverlayInDom, isTextInputActive } from "../shared/ytSelectors.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";

const KEY_BLUE = 406;
const CHECK_DELAY_MS = 500;
const ERROR_SELECTOR = ".ytp-error";

let retryArmed = false;
let checkTimer = null;
let startTimer = null;
let destroyed = false;
let bodyObserver = null;
let unsubVideoChange = null;
let unsubWatchEnter = null;
let unsubWatchLeave = null;
let fallbackHashAttached = false;
let unregisterKeys = null;
let fallbackKeyAttached = false;

function currentSeconds() {
  const video = document.querySelector("video");
  if (!video || !isFinite(video.currentTime)) return 0;
  return Math.max(0, Math.floor(video.currentTime));
}

function formatTime(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m + ":" + (s < 10 ? "0" + s : String(s));
}

// The TV's YouTube keeps its place in the hash, for example #/watch?v=ID. Returns
// that hash with t set to the given seconds, or null when this is not a watch page.
function hashWithStartTime(hash, seconds) {
  const q = hash.indexOf("?");
  if (q === -1 || !/\/watch$/.test(hash.slice(0, q))) return null;
  const parts = hash.slice(q + 1).split("&").filter((part) => part && part.split("=")[0] !== "t");
  parts.push("t=" + seconds);
  return hash.slice(0, q + 1) + parts.join("&");
}

function errorVisible() {
  const el = document.querySelector(ERROR_SELECTOR);
  return !!el && el.offsetWidth > 0 && el.offsetHeight > 0;
}

function isWatchActive() {
  var win = typeof window !== "undefined" ? window : null;
  var doc = typeof document !== "undefined" ? document : null;
  var loc = (win && win.location) || (typeof location !== "undefined" ? location : null);
  var effectiveWin = win && win.location ? win : loc ? { location: loc, getComputedStyle: win && win.getComputedStyle } : null;
  if (typeof isWatchPageActive === "function") {
    return isWatchPageActive(effectiveWin, doc);
  }
  var hash = (loc && loc.hash) || "";
  return /^#\/watch(?:[?&]|$)/i.test(hash) && /[?&]v=[^&]+/.test(hash);
}

function arm() {
  if (retryArmed || !isWatchActive()) return;
  retryArmed = true;
  showToast(t("app.name"), t("playback.retryPrompt", { time: formatTime(currentSeconds()) }), null);
}

function retry() {
  retryArmed = false;
  const hash = hashWithStartTime(location.hash, currentSeconds());
  if (hash) location.hash = hash;
  window.location.reload();
}

function checkNow() {
  checkTimer = null;
  if (errorVisible()) arm();
  else retryArmed = false;
}

function scheduleCheck() {
  if (checkTimer === null) checkTimer = setTimeout(checkNow, CHECK_DELAY_MS);
}

// The error overlay exists only on the watch page, so the whole-page observer runs only there.
function syncBodyObserver() {
  if (!document.body) return;
  const onWatch = isWatchActive();
  if (!onWatch) retryArmed = false;
  if (onWatch && !bodyObserver) {
    bodyObserver = new MutationObserver(scheduleCheck);
    bodyObserver.observe(document.body, { childList: true, subtree: true });
  } else if (!onWatch && bodyObserver) {
    bodyObserver.disconnect();
    bodyObserver = null;
    if (checkTimer !== null) {
      clearTimeout(checkTimer);
      checkTimer = null;
    }
  }
}

function onErrorEvent(event) {
  if (event.target && event.target.tagName === "VIDEO" && isWatchActive()) arm();
}

function onKeyDownEvent(event) {
  if (event && event.keyCode === KEY_BLUE && retryArmed) {
    if (event.isTrusted === false) return false;
    if (!isWatchActive()) {
      retryArmed = false;
      return false;
    }
    if (typeof isTextInputActive === "function" && isTextInputActive(event, document)) return false;
    if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(document)) return false;
    if (typeof event.preventDefault === "function") event.preventDefault();
    if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
    event.stopPropagation();
    retry();
    return { handled: true };
  }
  return false;
}

function start() {
  startTimer = null;
  if (destroyed) return;
  if (!document.body) {
    startTimer = setTimeout(start, 200);
    return;
  }
  syncBodyObserver();
  if (typeof onWatchEnter === "function" && typeof onWatchLeave === "function") {
    if (!unsubWatchEnter) unsubWatchEnter = onWatchEnter(syncBodyObserver);
    if (!unsubWatchLeave) unsubWatchLeave = onWatchLeave(syncBodyObserver);
  } else if (typeof window !== "undefined" && window && typeof window.addEventListener === "function") {
    window.addEventListener("hashchange", syncBodyObserver);
    fallbackHashAttached = true;
  }
  if (
    !unsubVideoChange &&
    typeof PlayerController !== "undefined" &&
    PlayerController &&
    typeof PlayerController.on === "function"
  ) {
    unsubVideoChange = PlayerController.on("videoChange", function () {
      retryArmed = false;
      syncBodyObserver();
    });
  }
}

export function initPlaybackRecovery() {
  destroyed = false;
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("error", onErrorEvent, true);
  }
  if (typeof registerKeyHandler === "function") {
    unregisterKeys = registerKeyHandler({
      id: "playbackRecovery",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.RECOVERY : 40,
      events: ["keydown"],
      handler: onKeyDownEvent,
    });
  } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("keydown", onKeyDownEvent, true);
    fallbackKeyAttached = true;
  }
  start();
}

export function destroyPlaybackRecovery() {
  destroyed = true;
  retryArmed = false;
  if (startTimer !== null) {
    clearTimeout(startTimer);
    startTimer = null;
  }
  if (checkTimer !== null) {
    clearTimeout(checkTimer);
    checkTimer = null;
  }
  if (bodyObserver) {
    bodyObserver.disconnect();
    bodyObserver = null;
  }
  if (typeof unsubVideoChange === "function") {
    try {
      unsubVideoChange();
    } catch (e) {}
    unsubVideoChange = null;
  }
  if (typeof unregisterKeys === "function") {
    try {
      unregisterKeys();
    } catch (e) {}
    unregisterKeys = null;
  }
  if (typeof unsubWatchEnter === "function") {
    try { unsubWatchEnter(); } catch (e) {}
    unsubWatchEnter = null;
  }
  if (typeof unsubWatchLeave === "function") {
    try { unsubWatchLeave(); } catch (e) {}
    unsubWatchLeave = null;
  }
  if (typeof window !== "undefined" && window && typeof window.removeEventListener === "function") {
    if (fallbackHashAttached) {
      window.removeEventListener("hashchange", syncBodyObserver);
      fallbackHashAttached = false;
    }
    if (fallbackKeyAttached) {
      window.removeEventListener("keydown", onKeyDownEvent, true);
      fallbackKeyAttached = false;
    }
  }
  if (typeof document !== "undefined" && document && typeof document.removeEventListener === "function") {
    document.removeEventListener("error", onErrorEvent, true);
  }
}

export const destroy = destroyPlaybackRecovery;

initPlaybackRecovery();
