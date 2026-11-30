import { configRead } from "../config.js";
import { getCurrentPlayer, getCurrentVideo } from "../shared/playerLifecycle.js";
import { showToast } from "../ui/ytUI.js";

// One-press remote mode. On the watch page, with the controls hidden:
//   OK tap (< 350ms)    toggles play/pause (only while focus is on the player).
//   OK hold (>= 350ms)  plays at 2x speed while held (if playing), showing a
//                       brief 2x indicator, and restores the prior rate on
//                       keyup or window blur.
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
// Shorts are showing. When the press is ours, its keydown and keyup are both
// stopped in the capture phase, so leanback never sees half a press.

const KEY_OK = 13;
const KEY_LEFT = 37;
const KEY_RIGHT = 39;
const CONTROL_SELECTORS = ["ytlr-player-page", "ytlr-player-actions-container", "ytlr-progress-bar"];

const TAP_STEPS_S = [10, 30, 60];
const PROGRESSIVE_SEEK_STEPS_S = [5, 15, 30, 60];
const STREAK_WINDOW_MS = 1000;
const MIN_PRESS_MS = 100;
const HOLD_MS = 1000;
const OK_HOLD_MS = 350;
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
    } catch (e) {}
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

function isWatching() {
  if (!/[?&]v=[^&]+/.test(window.location.hash || "")) return false;
  const shorts = document.querySelector("ytlr-shorts-page");
  if (shorts && shorts.classList && shorts.classList.contains("zylon-focus")) return false;
  return true;
}

function isHiddenByAncestor(el) {
  for (let node = el; node && node !== document; node = node.parentNode) {
    if (node.getAttribute && node.getAttribute("aria-hidden") === "true") return true;
    if (node.classList && node.classList.contains("zylon-hidden")) return true;
    const style = window.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return true;
  }
  return false;
}

function controlsVisible() {
  for (let i = 0; i < CONTROL_SELECTORS.length; i++) {
    const el = document.querySelector(CONTROL_SELECTORS[i]);
    if (!el || isHiddenByAncestor(el)) continue;
    const style = window.getComputedStyle(el);
    if (
      style.visibility !== "hidden" &&
      parseFloat(style.opacity) > 0 &&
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
  const focused = document.querySelectorAll(".zylon-focus");
  for (let i = 0; i < focused.length; i++) {
    const el = focused[i];
    if (isHiddenByAncestor(el)) continue;
    const inPlayer = el.closest && el.closest("ytlr-player-page, ytlr-player-actions-container, ytlr-progress-bar");
    if (!inPlayer) return true;
  }
  return false;
}

function togglePlayback(video) {
  const player = getCurrentPlayer();
  let playing = !video.paused;
  try {
    const state = player && player.getPlayerStateObject && player.getPlayerStateObject();
    if (state && typeof state.isPlaying === "boolean") playing = state.isPlaying;
  } catch (e) {}

  try {
    if (player && typeof (playing ? player.pauseVideo : player.playVideo) === "function") {
      if (playing) player.pauseVideo();
      else player.playVideo();
      return;
    }
  } catch (e) {}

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
  } catch (e) {}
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
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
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
  entry.ticker = setInterval(() => {
    const v = getCurrentVideo();
    if (!v) return;
    pendingTarget = null;
    const step = nextProgressiveSeekStep(dir);
    seekTo(v, v.currentTime + dir * step);
  }, REWIND_TICK_MS);
}

function onOkHoldStart(video) {
  const entry = held[KEY_OK];
  if (!entry) return;
  entry.timer = null;
  if (!video || video.paused) return;
  entry.okHoldActive = true;
  entry.rateBefore = video.playbackRate || 1;
  setRate(video, HOLD_RATE);
  showHoldSpeedIndicator(true);
}

function onHoldStart(code, video) {
  const entry = held[code];
  if (!entry) return;
  entry.timer = null;
  if (code === KEY_RIGHT) {
    if (!video) return;
    if (video.paused) {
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
  if (entry.timer) clearTimeout(entry.timer);
  if (entry.ticker) clearInterval(entry.ticker);
  if (entry.rateBefore !== undefined) {
    const v = getCurrentVideo();
    if (v) setRate(v, entry.rateBefore);
  }
  if (entry.okHoldActive) {
    showHoldSpeedIndicator(false);
  } else if (code === KEY_OK && triggerShortOk) {
    const v = getCurrentVideo();
    if (v) togglePlayback(v);
  }
  if (code !== KEY_OK) {
    resetProgressiveSeek();
    streakEndedAt = Date.now();
  }
}

function onKeyDown(event) {
  const code = event.keyCode;
  if (code !== KEY_OK && code !== KEY_LEFT && code !== KEY_RIGHT) return;
  if (!configRead("enableOnePressMode") || !isWatching()) return;
  // Leanback owns the press in these cases, so it is not stopped here.
  if (focusIsOnTile(event.target) || focusIsOutsidePlayer() || controlsVisible()) return;

  const video = getCurrentVideo();
  if (!video) return;

  // Auto-repeat while the key is already down: the hold is running, nothing new.
  if (held[code]) {
    stopPress(event);
    return;
  }

  const now = Date.now();
  // Contact bounce right after a press is not a new press.
  if (lastDownAt[code] !== undefined && now - lastDownAt[code] < MIN_PRESS_MS) {
    stopPress(event);
    return;
  }
  lastDownAt[code] = now;

  if (code === KEY_OK) {
    held[code] = {
      okHoldActive: false,
      timer: setTimeout(() => onOkHoldStart(getCurrentVideo()), OK_HOLD_MS),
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
    held[code] = { timer: setTimeout(() => onHoldStart(code, getCurrentVideo()), HOLD_MS) };
  }

  handledKeys[code] = true;
  stopPress(event);
}

function onKeyUp(event) {
  const code = event.keyCode;
  if (!handledKeys[code]) return;
  delete handledKeys[code];
  stopPress(event);

  const entry = held[code];
  delete held[code];
  releaseEntry(code, entry, true);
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

window.addEventListener("keydown", onKeyDown, true);
window.addEventListener("keyup", onKeyUp, true);
window.addEventListener("blur", onBlur, false);
if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("visibilitychange", onVisibilityChange, false);
}
