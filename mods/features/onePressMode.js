import { getSponsorBlock } from "../core/runtimeState.js";
import { configRead } from "../config.js";
import { getCurrentPlayer, getCurrentVideo, onWatchLeave, onVideoChange } from "../shared/playerLifecycle.js";
import { showToast } from "../ui/ytUI.js";
import { hasOpenOverlayInDom, isWatchPageActive, isTextInputActive } from "../shared/ytSelectors.js";
import { isSponsorBlockUndoActive as isSponsorBlockUndoActiveLazy } from "../chunks/watchLazy.js";
import { isAudioModeActive } from "../chunks/audioModeLazy.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";
import { isSpeedControlAllowed } from "../ui/speedUI.js";
import { scheduleInterval, scheduleTimeout } from "../shared/scheduler.js";

import { subscribeRoute, subscribeVisibility } from "../shared/eventBus.js";
// One-press remote mode. On the watch page, with the controls hidden:
//   OK tap (< 650ms)    toggles play/pause (only while focus is on the player).
//   OK hold (>= 650ms)  plays at 2x speed while held (if playing), showing a
//                       brief 2x indicator, and restores the prior rate on
//                       keyup, hashchange, or window blur.
//   Left / right tap    seeks. Presses that follow each other within the
//                       streak window stack: 10s, then 30s, then 60s, and the
//                       target keeps moving from where the last press aimed.
//   Right, held         after HOLD_MS, plays at HOLD_RATE until release (or
//                       progressively seeks forward if paused).
//   Left, held          after HOLD_MS, rewinds with progressive seek
//                       acceleration (5s -> 15s -> 30s -> 60s) every
//                       REWIND_TICK_MS until release, direction change, or blur.
//
// Leanback keeps its normal behaviour whenever the press is not ours: the
// controls are visible (arrows move the progress bar), focus is on a tile, or
// Shorts / Home inline previews are showing. When the press is ours, its keydown
// and keyup are both stopped in the capture phase, so leanback never sees half a press.

const KEY_OK = 13;
const KEY_LEFT = 37;
const KEY_RIGHT = 39;
const CONTROL_SELECTORS = ["ytlr-player-page", "ytlr-player-actions-container", "ytlr-progress-bar"];

const TAP_STEPS_S = [10, 30, 60];
const PROGRESSIVE_SEEK_STEPS_S = [5, 15, 30, 60];
const STREAK_WINDOW_MS = 1000;
const MIN_PRESS_MS = 100;
const HOLD_MS = 1000;
const OK_HOLD_MS = 650;
const HOLD_RATE = 2;
const REWIND_TICK_MS = 300;
const SPEED_BADGE_ID = "axotube-hold-2x-indicator";

// Keys we handled on keydown: their keyup is swallowed too.
const handledKeys = {};
// Presses in progress, keyed by key code.
const held = {};
const lastDownAt = {};
// Streak state for tap stacking.
let streakDir = 0;
let streakCount = 0;
let streakEndedAt = -Infinity;
let pendingTarget = null;
// Progressive seek acceleration state (5 -> 15 -> 30 -> 60s).
let accelDir = 0;
let accelIndex = 0;

let initialized = false;
let unregisterKeys = null;
let fallbackListenersAttached = false;
let routeUnsubs = [];
let fallbackHashAttached = false;

function resetProgressiveSeek() {
  accelDir = 0;
  accelIndex = 0;
}

function nextProgressiveSeekStep(dir) {
  if (dir !== accelDir) {
    accelDir = dir;
    accelIndex = 0;
  }
  const step = PROGRESSIVE_SEEK_STEPS_S[Math.min(accelIndex, PROGRESSIVE_SEEK_STEPS_S.length - 1)];
  if (accelIndex < PROGRESSIVE_SEEK_STEPS_S.length - 1) accelIndex += 1;
  return step;
}

function showHoldSpeedIndicator(visible) {
  if (typeof document === "undefined") return;
  if (!visible) {
    if (typeof document.getElementById === "function") {
      const existing = document.getElementById(SPEED_BADGE_ID);
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    }
    return;
  }
  if (typeof showToast === "function") {
    try {
      showToast("2x", "");
    } catch (e) {
      if (typeof reportNonFatal === "function") reportNonFatal("onePressMode:showToast", e);
    }
  }
  if (typeof document.createElement !== "function" || !document.body) return;
  let badge = typeof document.getElementById === "function" ? document.getElementById(SPEED_BADGE_ID) : null;
  if (!badge) {
    badge = document.createElement("div");
    badge.id = SPEED_BADGE_ID;
    badge.textContent = "2x";
    if (badge.style) {
      badge.style.position = "fixed";
      badge.style.top = "36px";
      badge.style.right = "48px";
      badge.style.padding = "6px 14px";
      badge.style.borderRadius = "6px";
      badge.style.backgroundColor = "rgba(0, 0, 0, 0.78)";
      badge.style.color = "#ffffff";
      badge.style.fontSize = "22px";
      badge.style.fontWeight = "600";
      badge.style.zIndex = "999999";
      badge.style.pointerEvents = "none";
    }
    if (typeof document.body.appendChild === "function") {
      document.body.appendChild(badge);
    }
  }
}

function isInsideInlinePreview(el) {
  let node = el;
  let depth = 0;
  const doc = typeof document !== "undefined" ? document : null;
  while (node && node !== doc && depth < 12) {
    const tag = node.tagName ? String(node.tagName).toUpperCase() : "";
    if (tag === "YTLR-INLINE-PREVIEW-PLAYER" || node.id === "inline-preview-player") {
      return true;
    }
    node = node.parentNode;
    depth += 1;
  }
  return false;
}

function isWatching() {
  if (typeof isAudioModeActive === "function" && isAudioModeActive()) return false;
  if (typeof isWatchPageActive === "function") {
    if (!isWatchPageActive(window, document)) return false;
  } else {
    var hash = (window.location && window.location.hash) || "";
    if (String(hash).indexOf("#/watch") !== 0 || !/[?&]v=[^&]+/.test(hash)) return false;
    var shorts = document.querySelector("ytlr-shorts-page");
    if (shorts && shorts.classList && shorts.classList.contains("zylon-focus")) return false;
    var browse = document.querySelector("ytlr-browse-page, ytlr-search-page");
    if (browse && browse.classList && browse.classList.contains("zylon-focus") && !isHiddenByAncestor(browse)) {
      return false;
    }
  }
  if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(document)) return false;
  return true;
}

function isHiddenByAncestor(el) {
  for (let node = el; node && node !== document && node !== document.documentElement; node = node.parentNode) {
    if (node.hidden === true) return true;
    if (node.getAttribute && (node.getAttribute("aria-hidden") === "true" || node.getAttribute("hidden") !== null)) return true;
    if (node.classList && node.classList.contains("zylon-hidden")) return true;
    if (node.style && (node.style.display === "none" || node.style.visibility === "hidden")) return true;
    if (typeof window.getComputedStyle === "function") {
      const style = window.getComputedStyle(node);
      if (style && (style.display === "none" || style.visibility === "hidden")) return true;
    }
  }
  return false;
}

function controlsVisible() {
  for (let i = 0; i < CONTROL_SELECTORS.length; i++) {
    let el = null;
    try {
      el = document.querySelector(CONTROL_SELECTORS[i]);
    } catch (e) {
      if (typeof reportNonFatal === "function") reportNonFatal("onePressMode:controlsSelector", e);
    }
    if (!el || isHiddenByAncestor(el)) continue;
    if (el.style && (el.style.visibility === "hidden" || el.style.display === "none" || el.style.opacity === "0")) continue;
    const style = typeof window.getComputedStyle === "function" ? window.getComputedStyle(el) : null;
    if (
      (!style || (style.visibility !== "hidden" && parseFloat(style.opacity) > 0)) &&
      el.getClientRects().length > 0
    ) {
      return true;
    }
  }
  return false;
}

function focusIsOnTile(target) {
  const tile = target && target.closest ? target.closest("ytlr-tile-renderer") : null;
  return !!tile && !isHiddenByAncestor(tile);
}

// Leanback marks the focused element with zylon-focus. If that focus is anywhere
// outside the player (a settings item, a sidebar tile, a suggestion), the press
// belongs to that element and must not seek or pause this video. This is what
// keeps arrows working in menus and OK from pausing while you browse.
function focusIsOutsidePlayer() {
  let focused = [];
  try {
    focused = document.querySelectorAll(".zylon-focus");
  } catch (e) {
    if (typeof reportNonFatal === "function") reportNonFatal("onePressMode:focusSelector", e);
    return false;
  }
  for (let i = 0; i < focused.length; i++) {
    const el = focused[i];
    if (isHiddenByAncestor(el)) continue;
    const inPlayer = el.closest && el.closest("ytlr-player-page, ytlr-player-actions-container, ytlr-progress-bar");
    if (!inPlayer) return true;
  }
  return false;
}

function canExecutePlayerAction(target) {
  if (!isWatching()) return false;
  if (isInsideInlinePreview(target)) return false;
  const activeEl = typeof document !== "undefined" ? document.activeElement : null;
  if (isInsideInlinePreview(activeEl)) return false;
  const video = getCurrentVideo();
  if (video && isInsideInlinePreview(video)) return false;
  if (focusIsOnTile(target) || focusIsOutsidePlayer() || controlsVisible()) return false;
  return true;
}

function isSponsorBlockUndoActive() {
  if (configRead("enableSponsorBlock") === false) return false;
  if (configRead("enableSponsorBlockUndoSkip") === false) return false;
  if (typeof isSponsorBlockUndoActiveLazy === "function") {
    return isSponsorBlockUndoActiveLazy();
  }
  const sb = typeof getSponsorBlock === "function" ? getSponsorBlock() : null;
  if (!sb || !sb.lastSkippedSegment) return false;
  if (typeof isWithinUndoWallWindow === "function") {
    return isWithinUndoWallWindow(sb.lastSkippedSegment, Date.now());
  }
  return false;
}

function togglePlayback(video) {
  const player = getCurrentPlayer();
  let playing = !video.paused;
  try {
    const state = player && player.getPlayerStateObject && player.getPlayerStateObject();
    if (state && typeof state.isPlaying === "boolean") playing = state.isPlaying;
  } catch (e) {
    if (typeof reportNonFatal === "function") reportNonFatal("onePressMode:getPlayerState", e);
  }

  try {
    if (player && typeof (playing ? player.pauseVideo : player.playVideo) === "function") {
      if (playing) player.pauseVideo();
      else player.playVideo();
      return;
    }
  } catch (e) {
    if (typeof reportNonFatal === "function") reportNonFatal("onePressMode:togglePlayback", e);
  }

  if (playing) video.pause();
  else video.play();
}

function setRate(video, rate) {
  const player = getCurrentPlayer();
  try {
    if (player && typeof player.setPlaybackRate === "function") {
      player.setPlaybackRate(rate);
      return;
    }
  } catch (e) {
    if (typeof reportNonFatal === "function") reportNonFatal("onePressMode:setPlaybackRate", e);
  }
  video.playbackRate = rate;
}

function clampTarget(video, t) {
  const duration = video.duration;
  if (!(duration > 0)) return null;
  return Math.max(0, Math.min(duration, t));
}

function seekTo(video, t) {
  const target = clampTarget(video, t);
  if (target === null) return;
  video.currentTime = target;
}

function stopPress(event) {
  if (typeof event.preventDefault === "function") event.preventDefault();
  if (typeof event.stopPropagation === "function") event.stopPropagation();
  if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
}

function tapStep(dir, now) {
  const continuing = dir === streakDir && now - streakEndedAt <= STREAK_WINDOW_MS;
  streakCount = continuing ? streakCount + 1 : 0;
  streakDir = dir;
  if (!continuing) pendingTarget = null;
  return TAP_STEPS_S[Math.min(streakCount, TAP_STEPS_S.length - 1)];
}

function startProgressiveSeekTicker(entry, dir) {
  resetProgressiveSeek();
  if (typeof scheduleInterval !== "function") return;
  entry.ticker = scheduleInterval(REWIND_TICK_MS, () => {
    if (!canExecutePlayerAction(typeof document !== "undefined" ? document.activeElement : null)) {
      onBlur();
      return;
    }
    const v = getCurrentVideo();
    if (!v) return;
    pendingTarget = null;
    const step = nextProgressiveSeekStep(dir);
    seekTo(v, v.currentTime + dir * step);
  });
}

function onOkHoldStart(video) {
  const entry = held[KEY_OK];
  if (!entry) return;
  entry.timer = null;
  if (
    (typeof isSpeedControlAllowed === "function" && !isSpeedControlAllowed()) ||
    !canExecutePlayerAction(typeof document !== "undefined" ? document.activeElement : null) ||
    !video ||
    video.paused
  ) {
    showHoldSpeedIndicator(false);
    return;
  }
  entry.okHoldActive = true;
  entry.rateBefore = video.playbackRate || 1;
  setRate(video, HOLD_RATE);
  showHoldSpeedIndicator(true);
}

function onHoldStart(code, video) {
  const entry = held[code];
  if (!entry) return;
  entry.timer = null;
  if (!canExecutePlayerAction(typeof document !== "undefined" ? document.activeElement : null)) {
    showHoldSpeedIndicator(false);
    return;
  }
  if (code === KEY_RIGHT) {
    if (!video) return;
    if (video.paused || (typeof isSpeedControlAllowed === "function" && !isSpeedControlAllowed())) {
      startProgressiveSeekTicker(entry, 1);
      return;
    }
    entry.rateBefore = video.playbackRate || 1;
    setRate(video, HOLD_RATE);
  } else if (code === KEY_LEFT) {
    startProgressiveSeekTicker(entry, -1);
  }
}

function releaseEntry(code, entry, triggerShortOk) {
  if (!entry) return;
  if (typeof entry.timer === "function") entry.timer();
  if (typeof entry.ticker === "function") { try { entry.ticker(); } catch (e) {} }
  if (entry.rateBefore !== undefined) {
    const v = getCurrentVideo();
    if (v) setRate(v, entry.rateBefore);
  }
  if (entry.okHoldActive) {
    showHoldSpeedIndicator(false);
  } else if (
    code === KEY_OK &&
    triggerShortOk &&
    canExecutePlayerAction(typeof document !== "undefined" ? document.activeElement : null)
  ) {
    const v = getCurrentVideo();
    if (v) togglePlayback(v);
  }
  if (code !== KEY_OK) {
    resetProgressiveSeek();
    streakEndedAt = Date.now();
  }
}

function onKeyDown(event) {
  if (!event || event.isTrusted === false) return false;
  const code = event.keyCode;
  if (code !== KEY_OK && code !== KEY_LEFT && code !== KEY_RIGHT) return false;
  if (typeof isTextInputActive === "function" && isTextInputActive(event, document)) return false;
  if (!configRead("enableOnePressMode")) return false;
  // Leanback owns the press in these cases, so it is not stopped here.
  if (!canExecutePlayerAction(event.target)) return false;
  // Yield Left key to SponsorBlock during its 5s Undo Skip window so we don't seek -10s on top of Undo.
  if (code === KEY_LEFT && isSponsorBlockUndoActive()) return false;

  const video = getCurrentVideo();
  if (!video) return false;

  // Auto-repeat while the key is already down: the hold is running, nothing new.
  if (held[code]) {
    stopPress(event);
    return { handled: true };
  }

  const now = Date.now();
  // Contact bounce right after a press is not a new press.
  if (lastDownAt[code] !== undefined && now - lastDownAt[code] < MIN_PRESS_MS) {
    stopPress(event);
    return { handled: true };
  }
  lastDownAt[code] = now;

  if (code === KEY_OK) {
    held[code] = {
      okHoldActive: false,
      timer: scheduleTimeout(() => onOkHoldStart(getCurrentVideo()), OK_HOLD_MS),
    };
  } else {
    const dir = code === KEY_LEFT ? -1 : 1;
    if (accelDir !== 0 && accelDir !== dir) resetProgressiveSeek();
    const step = tapStep(dir, now) * dir;
    const base = streakCount > 0 && pendingTarget !== null ? pendingTarget : video.currentTime;
    const target = clampTarget(video, base + step);
    if (target !== null) {
      pendingTarget = target;
      video.currentTime = target;
    }
    held[code] = { timer: scheduleTimeout(() => onHoldStart(code, getCurrentVideo()), HOLD_MS) };
  }

  handledKeys[code] = true;
  stopPress(event);
  return { handled: true };
}

function onKeyUp(event) {
  if (!event) return false;
  const code = event.keyCode;
  if (!handledKeys[code]) return false;
  delete handledKeys[code];
  stopPress(event);

  const entry = held[code];
  delete held[code];
  releaseEntry(code, entry, true);
  if (code === KEY_OK) showHoldSpeedIndicator(false);
  return { handled: true };
}

function onKeyEvent(event) {
  if (!event) return false;
  if (event.type === "keydown") return onKeyDown(event);
  if (event.type === "keyup") return onKeyUp(event);
  return false;
}

function onBlur() {
  const codes = Object.keys(held);
  for (let i = 0; i < codes.length; i++) {
    const code = Number(codes[i]);
    const entry = held[code];
    delete held[code];
    delete handledKeys[code];
    releaseEntry(code, entry, false);
  }
  showHoldSpeedIndicator(false);
  resetProgressiveSeek();
  streakDir = 0;
  streakCount = 0;
  pendingTarget = null;
}

function onVisibilityChange() {
  if (typeof document !== "undefined" && document.hidden) {
    onBlur();
  }
}

export function initOnePressMode() {
  if (initialized) return;
  initialized = true;

  if (typeof registerKeyHandler === "function") {
    unregisterKeys = registerKeyHandler({
      id: "onePressMode",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.PLAYER_WATCH : 60,
      events: ["keydown", "keyup"],
      handler: onKeyEvent,
    });
  } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    fallbackListenersAttached = true;
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("blur", onBlur, false);
  }
  if (typeof onWatchLeave === "function" && typeof onVideoChange === "function") {
    routeUnsubs.push(onWatchLeave(onBlur));
    routeUnsubs.push(onVideoChange(onBlur));
  } else if (typeof subscribeRoute === "function") {
    routeUnsubs.push(subscribeRoute(onBlur));
  }
  if (typeof subscribeVisibility === "function") {
    routeUnsubs.push(subscribeVisibility(onVisibilityChange));
  }
}

export function destroyOnePressMode() {
  if (!initialized) return;
  initialized = false;
  onBlur();

  if (typeof unregisterKeys === "function") {
    try {
      unregisterKeys();
    } catch (e) {
      if (typeof reportNonFatal === "function") reportNonFatal("onePressMode:unregisterKeys", e);
    }
    unregisterKeys = null;
  }
  if (fallbackListenersAttached && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    fallbackListenersAttached = false;
  }
  for (let i = 0; i < routeUnsubs.length; i++) {
    try {
      routeUnsubs[i]();
    } catch (e) {}
  }
  routeUnsubs = [];
  if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("blur", onBlur, false);
    if (fallbackHashAttached) {
      // fallback route listener unsubscribed via routeUnsubs
      fallbackHashAttached = false;
    }
  }
  if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
    // visibility listener unsubscribed via routeUnsubs
  }
}

export const destroy = destroyOnePressMode;

