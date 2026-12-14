import { getSponsorBlock } from "../core/runtimeState.js";
import { configRead } from "../config.js";
import { getCurrentPlayer, getCurrentVideo, onWatchLeave, onVideoChange } from "../shared/playerLifecycle.js";
import { getCurrentTime, getDuration, seekTo as controllerSeekTo, getStoryboardFrameAtTime } from "../shared/player/controller.js";
import { showToast } from "../ui/ytUI.js";
import {
  getFocusedLeaf,
  isPlayerControlsVisible,
  hasOpenOverlayInDom,
  isWatchPageActive,
  isTextInputActive,
} from "../shared/ytSelectors.js";
import { isSponsorBlockUndoActive as isSponsorBlockUndoActiveLazy } from "../chunks/watchLazy.js";
import { isAudioModeActive } from "../chunks/audioModeLazy.js";
import {
  registerKeyHandler,
  KEY_PRIORITIES,
  swallowNextKeyUp,
} from "../shared/keyDispatcher.js";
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

var KEY_OK = 13;
var KEY_LEFT = 37;
var KEY_RIGHT = 39;
var CONTROL_SELECTORS = ["ytlr-player-actions-container", "ytlr-progress-bar"];

var OUTSIDE_PLAYER_TAGS = {
  "YT-UNIFIED-OVERLAY-STAGE": true,
  "YTLR-GUIDE-RESPONSE": true,
  "YTLR-ENGAGEMENT-PANEL-SECTION-LIST-RENDERER": true,
  "YTLR-CLASSIC-SEARCH-PAGE": true,
  "YTLR-SEARCH-PAGE": true,
  "YTLR-BROWSE-PAGE": true,
  "YTLR-PIVOT": true,
  "YTLR-TILE-RENDERER": true,
  "YT-LOCKUP-VIEW-MODEL": true,
  "YTLR-POPUP-CONTAINER": true,
  "YTLR-DIALOG-RENDERER": true,
  "YTLR-OVERLAY-PANEL-RENDERER": true,
  "YTLR-OVERLAY-SECTION-RENDERER": true,
};

var INSIDE_PLAYER_TAGS = {
  "YTLR-WATCH-DEFAULT": true,
  "YTLR-WATCH-PAGE": true,
  "YTLR-PLAYER-ACTIONS-CONTAINER": true,
  "YTLR-PROGRESS-BAR": true,
  "YTLR-PLAYER": true,
  "YTLR-SQUEEZEBACK": true,
  "VIDEO": true,
};

var TAP_STEPS_S = [10, 30, 60];
var PROGRESSIVE_SEEK_STEPS_S = [5, 15, 30, 60];
var STREAK_WINDOW_MS = 1000;
var MIN_PRESS_MS = 100;
var HOLD_MS = 1000;
var OK_HOLD_MS = 650;
var HOLD_RATE = 2;
var REWIND_TICK_MS = 300;

// Keys we handled on keydown: their keyup is swallowed too.
var handledKeys = {};
// Presses in progress, keyed by key code.
var held = {};
var lastDownAt = {};
// Streak state for tap stacking.
var streakDir = 0;
var streakCount = 0;
var streakDelta = 0;
var streakEndedAt = -Infinity;
var pendingTarget = null;
// Progressive seek acceleration state (5 -> 15 -> 30 -> 60s).
var accelDir = 0;
var accelIndex = 0;

var initialized = false;
var unregisterKeys = null;
var fallbackListenersAttached = false;
var routeUnsubs = [];
var fallbackHashAttached = false;

function resetProgressiveSeek() {
  accelDir = 0;
  accelIndex = 0;
}

function nextProgressiveSeekStep(dir) {
  if (dir !== accelDir) {
    accelDir = dir;
    accelIndex = 0;
  }
  var step = PROGRESSIVE_SEEK_STEPS_S[Math.min(accelIndex, PROGRESSIVE_SEEK_STEPS_S.length - 1)];
  if (accelIndex < PROGRESSIVE_SEEK_STEPS_S.length - 1) accelIndex += 1;
  return step;
}

function showActionToast(title, subtitle) {
  if (typeof showToast !== "function") return;
  try {
    showToast(title, subtitle || "");
  } catch (e) {
    if (typeof reportNonFatal === "function") reportNonFatal("onePressMode:showToast", e);
  }
}

var SEEK_PREVIEW_ID = "axo-seek-preview";
var SEEK_PREVIEW_HIDE_MS = 1400;
var seekPreviewTimer = null;
var holdSpeedPillActive = false;

function formatSeekTime(seconds) {
  var total = Math.max(0, Math.floor(Number(seconds) || 0));
  var hrs = Math.floor(total / 3600);
  var mins = Math.floor((total % 3600) / 60);
  var secs = total % 60;
  var secStr = secs < 10 ? "0" + secs : String(secs);
  if (hrs > 0) {
    var minStr = mins < 10 ? "0" + mins : String(mins);
    return hrs + ":" + minStr + ":" + secStr;
  }
  return mins + ":" + secStr;
}

function hideSeekPreview() {
  holdSpeedPillActive = false;
  if (seekPreviewTimer !== null) {
    if (typeof seekPreviewTimer === "function") {
      try { seekPreviewTimer(); } catch (e) {}
    }
    seekPreviewTimer = null;
  }
  if (typeof document === "undefined" || !document || typeof document.getElementById !== "function") return;
  var el = document.getElementById(SEEK_PREVIEW_ID);
  if (el && el.parentNode && typeof el.parentNode.removeChild === "function") {
    el.parentNode.removeChild(el);
  }
}

function showSeekPreview(targetTime, deltaLabel, opts) {
  if (typeof document === "undefined" || !document || typeof document.createElement !== "function") return false;
  var host = document.body || document.documentElement;
  if (!host || typeof host.appendChild !== "function") return false;
  var o = opts || {};
  var isStatusOnly = typeof o.statusLabel === "string";

  var frame = null;
  if (!isStatusOnly && typeof getStoryboardFrameAtTime === "function") {
    try {
      frame = getStoryboardFrameAtTime(targetTime, { player: getCurrentPlayer() });
    } catch (e) {
      frame = null;
    }
  }
  var hasFrame = !!(frame && frame.url);

  var container = typeof document.getElementById === "function" ? document.getElementById(SEEK_PREVIEW_ID) : null;
  var thumb = null;
  var caption = null;
  if (!container) {
    container = document.createElement("div");
    if (!container || typeof container.appendChild !== "function") return false;
    container.id = SEEK_PREVIEW_ID;
    if (container.style) {
      container.style.position = "fixed";
      container.style.left = "50%";
      container.style.bottom = "110px";
      container.style.transform = "translateX(-50%)";
      container.style.zIndex = "999998";
      container.style.pointerEvents = "none";
      container.style.textAlign = "center";
      container.style.color = "#ffffff";
      container.style.backgroundColor = "rgba(18, 18, 20, 0.90)";
      container.style.border = "1px solid rgba(255, 255, 255, 0.16)";
      container.style.boxShadow = "0 8px 24px rgba(0, 0, 0, 0.55)";
      container.style.fontFamily = '"YouTube Sans", Roboto, Arial, sans-serif';
    }
    thumb = document.createElement("div");
    thumb.className = "axo-seek-preview-thumb";
    if (thumb.style) {
      thumb.style.width = "192px";
      thumb.style.height = "108px";
      thumb.style.borderRadius = "6px";
      thumb.style.backgroundColor = "#111111";
      thumb.style.backgroundRepeat = "no-repeat";
    }
    caption = document.createElement("div");
    caption.className = "axo-seek-preview-caption";
    if (caption.style) {
      caption.style.fontWeight = "700";
      caption.style.whiteSpace = "nowrap";
    }
    container.appendChild(thumb);
    container.appendChild(caption);
    host.appendChild(container);
  } else {
    thumb = container.firstChild;
    caption = container.lastChild;
  }

  if (hasFrame) {
    var cols = frame.columns > 0 ? frame.columns : 1;
    var rows = frame.rows > 0 ? frame.rows : 1;
    var col = Math.max(0, Math.min(cols - 1, Number(frame.column) || 0));
    var row = Math.max(0, Math.min(rows - 1, Number(frame.row) || 0));
    var posX = cols > 1 ? (col / (cols - 1)) * 100 : 0;
    var posY = rows > 1 ? (row / (rows - 1)) * 100 : 0;
    var safeUrl = String(frame.url).replace(/"/g, '\\"');
    if (container.style) {
      container.style.padding = "8px";
      container.style.borderRadius = "10px";
    }
    if (thumb && thumb.style) {
      thumb.style.display = "block";
      thumb.style.backgroundImage = 'url("' + safeUrl + '")';
      thumb.style.backgroundSize = (cols * 100) + "% " + (rows * 100) + "%";
      thumb.style.backgroundPosition = posX + "% " + posY + "%";
    }
    if (caption && caption.style) {
      caption.style.marginTop = "6px";
      caption.style.fontSize = "14px";
    }
  } else {
    if (container.style) {
      container.style.padding = "10px 20px";
      container.style.borderRadius = "9999px";
    }
    if (thumb && thumb.style) {
      thumb.style.display = "none";
    }
    if (caption && caption.style) {
      caption.style.marginTop = "0";
      caption.style.fontSize = "18px";
    }
  }

  if (caption) {
    if (isStatusOnly) {
      caption.textContent = String(o.statusLabel || "");
    } else {
      var ts = formatSeekTime(targetTime);
      caption.textContent = deltaLabel ? deltaLabel + " • " + ts : ts;
    }
  }

  if (seekPreviewTimer !== null && typeof seekPreviewTimer === "function") {
    try { seekPreviewTimer(); } catch (e2) {}
    seekPreviewTimer = null;
  }
  if (!o.persist) {
    holdSpeedPillActive = false;
    if (typeof scheduleTimeout === "function") {
      seekPreviewTimer = scheduleTimeout(hideSeekPreview, o.hideMs || SEEK_PREVIEW_HIDE_MS);
    }
  }
  return true;
}

function showStatusPill(label, opts) {
  var o = opts || {};
  return showSeekPreview(0, "", {
    statusLabel: String(label || ""),
    persist: !!o.persist,
    hideMs: o.hideMs || 1000,
  });
}

function showHoldSpeedIndicator(visible) {
  if (!visible) {
    if (holdSpeedPillActive) {
      hideSeekPreview();
    }
    return;
  }
  if (showStatusPill("2x", { persist: true })) {
    holdSpeedPillActive = true;
  } else {
    showActionToast("2x", "");
  }
}

function isInsideInlinePreview(el) {
  var node = el;
  var depth = 0;
  var doc = typeof document !== "undefined" ? document : null;
  while (node && node !== doc && depth < 12) {
    var tag = node.tagName ? String(node.tagName).toUpperCase() : "";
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
    var bodyIsWatch = !!(
      document &&
      document.body &&
      document.body.classList &&
      document.body.classList.contains("WEB_PAGE_TYPE_WATCH")
    );
    if (!bodyIsWatch && (String(hash).indexOf("#/watch") !== 0 || !/[?&]v=[^&]+/.test(hash))) return false;
    var shorts = document.querySelector("ytlr-shorts-page");
    if (shorts && shorts.classList && shorts.classList.contains("zylon-focus")) return false;
    var browse = document.querySelector("ytlr-browse-page, ytlr-search-page, ytlr-classic-search-page");
    if (browse && browse.classList && browse.classList.contains("zylon-focus") && !isHiddenByAncestor(browse)) {
      return false;
    }
  }
  if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(document, window)) return false;
  return true;
}

function isHiddenByAncestor(el) {
  for (var node = el; node && node !== document && node !== document.documentElement; node = node.parentNode) {
    if (node.hidden === true) return true;
    if (node.getAttribute && (node.getAttribute("aria-hidden") === "true" || node.getAttribute("hidden") !== null)) return true;
    if (node.classList && node.classList.contains("zylon-hidden")) return true;
    if (node.style && (node.style.display === "none" || node.style.visibility === "hidden")) return true;
    if (typeof window.getComputedStyle === "function") {
      var style = window.getComputedStyle(node);
      if (style && (style.display === "none" || style.visibility === "hidden")) return true;
    }
  }
  return false;
}

function controlsVisible() {
  if (typeof isPlayerControlsVisible === "function") {
    try {
      return isPlayerControlsVisible(document, window);
    } catch (e) {
      if (typeof reportNonFatal === "function") reportNonFatal("onePressMode:controlsVisible", e);
    }
  }
  for (var i = 0; i < CONTROL_SELECTORS.length; i++) {
    var el = null;
    try {
      el = document.querySelector(CONTROL_SELECTORS[i]);
    } catch (e) {
      if (typeof reportNonFatal === "function") reportNonFatal("onePressMode:controlsSelector", e);
    }
    if (!el || isHiddenByAncestor(el)) continue;
    if (el.style && (el.style.visibility === "hidden" || el.style.display === "none" || el.style.opacity === "0")) continue;
    var style = typeof window.getComputedStyle === "function" ? window.getComputedStyle(el) : null;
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
  if (!target) return false;
  if (typeof target.closest === "function") {
    try {
      var tile = target.closest("ytlr-tile-renderer, yt-lockup-view-model");
      return !!tile && !isHiddenByAncestor(tile);
    } catch (e) {}
  }
  var node = target;
  var depth = 0;
  var doc = typeof document !== "undefined" ? document : null;
  while (node && node !== doc && depth < 16) {
    var tag = node.tagName ? String(node.tagName).toUpperCase() : "";
    if (tag === "YTLR-TILE-RENDERER" || tag === "YT-LOCKUP-VIEW-MODEL") {
      return !isHiddenByAncestor(node);
    }
    node = node.parentNode;
    depth += 1;
  }
  return false;
}

function resolveLeafFocus() {
  if (typeof getFocusedLeaf === "function") {
    try {
      return getFocusedLeaf(document, window);
    } catch (e) {
      if (typeof reportNonFatal === "function") reportNonFatal("onePressMode:getFocusedLeaf", e);
    }
  }
  if (typeof document === "undefined" || !document) return null;
  var active = null;
  try {
    active = document.activeElement || null;
  } catch (e) {}
  if (active) {
    var tag = active.tagName ? String(active.tagName).toUpperCase() : "";
    if (tag && tag !== "BODY" && tag !== "HTML" && !isHiddenByAncestor(active)) {
      return active;
    }
  }
  if (typeof document.querySelectorAll === "function") {
    try {
      var list = document.querySelectorAll(".zylon-focus");
      var best = null;
      var bestDepth = -1;
      for (var i = 0; list && i < list.length; i++) {
        var el = list[i];
        if (!el || isHiddenByAncestor(el)) continue;
        var hasChildFocus = false;
        if (typeof el.querySelector === "function") {
          try {
            hasChildFocus = !!el.querySelector(".zylon-focus");
          } catch (e) {}
        }
        if (hasChildFocus) continue;
        var depth = 0;
        var cur = el;
        while (cur && cur.parentNode && depth < 64) {
          cur = cur.parentNode;
          depth += 1;
        }
        if (depth >= bestDepth) {
          bestDepth = depth;
          best = el;
        }
      }
      if (best) return best;
    } catch (e) {
      if (typeof reportNonFatal === "function") reportNonFatal("onePressMode:focusSelector", e);
    }
  }
  return active;
}

// Inspect only the leaf focused element (via getFocusedLeaf) so ancestor chains
// carrying .zylon-focus (YTLR-APP -> YTLR-WATCH-PAGE -> YTLR-WATCH-DEFAULT) do
// not falsely report outside-player focus on 2026 Leanback.
function focusIsOutsidePlayer() {
  var leaf = resolveLeafFocus();
  if (!leaf) return false;

  var leafTag = leaf.tagName ? String(leaf.tagName).toUpperCase() : "";
  if (leafTag === "BODY" || leafTag === "HTML") return false;

  var inWatchOrPlayer = false;
  var inSurfacePage = false;
  var doc = typeof document !== "undefined" ? document : null;
  var node = leaf;
  var depth = 0;

  while (node && node !== doc && depth < 24) {
    var tag = node.tagName ? String(node.tagName).toUpperCase() : "";
    if (tag) {
      if (OUTSIDE_PLAYER_TAGS[tag]) {
        return true;
      }
      if (tag === "YTLR-SURFACE-PAGE") {
        inSurfacePage = true;
      }
      if (INSIDE_PLAYER_TAGS[tag]) {
        inWatchOrPlayer = true;
      }
    }
    node = node.parentNode;
    depth += 1;
  }

  if (inSurfacePage && !inWatchOrPlayer) return true;
  if (inWatchOrPlayer) return false;
  return true;
}

function isInsidePlayerControls(el) {
  if (!el) return false;
  var node = el;
  var depth = 0;
  var doc = typeof document !== "undefined" ? document : null;
  while (node && node !== doc && depth < 16) {
    var tag = node.tagName ? String(node.tagName).toUpperCase() : "";
    if (tag === "YTLR-PLAYER-ACTIONS-CONTAINER" || tag === "YTLR-PROGRESS-BAR") {
      return !isHiddenByAncestor(node);
    }
    node = node.parentNode;
    depth += 1;
  }
  return false;
}

function canExecutePlayerAction(target) {
  if (!isWatching()) return false;
  if (isInsideInlinePreview(target)) return false;
  var activeEl = typeof document !== "undefined" ? document.activeElement : null;
  if (isInsideInlinePreview(activeEl)) return false;
  var video = getCurrentVideo();
  if (video && isInsideInlinePreview(video)) return false;
  if (
    isInsidePlayerControls(target) ||
    isInsidePlayerControls(activeEl) ||
    isInsidePlayerControls(resolveLeafFocus())
  ) {
    return false;
  }
  if (focusIsOnTile(target) || focusIsOutsidePlayer() || controlsVisible()) return false;
  return true;
}

function isSponsorBlockUndoActive() {
  if (configRead("enableSponsorBlock") === false) return false;
  if (configRead("enableSponsorBlockUndoSkip") === false) return false;
  if (typeof isSponsorBlockUndoActiveLazy === "function") {
    return isSponsorBlockUndoActiveLazy();
  }
  var sb = typeof getSponsorBlock === "function" ? getSponsorBlock() : null;
  if (!sb || !sb.lastSkippedSegment) return false;
  if (typeof isWithinUndoWallWindow === "function") {
    return isWithinUndoWallWindow(sb.lastSkippedSegment, Date.now());
  }
  return false;
}

function togglePlayback(video) {
  var player = getCurrentPlayer();
  var playing = !video.paused;
  try {
    var state = player && player.getPlayerStateObject && player.getPlayerStateObject();
    if (state && typeof state.isPlaying === "boolean") playing = state.isPlaying;
  } catch (e) {
    if (typeof reportNonFatal === "function") reportNonFatal("onePressMode:getPlayerState", e);
  }

  try {
    if (player && typeof (playing ? player.pauseVideo : player.playVideo) === "function") {
      if (playing) player.pauseVideo();
      else player.playVideo();
      if (!showStatusPill(playing ? "Paused" : "Playing", { hideMs: 1000 })) showActionToast(playing ? "Paused" : "Playing", "");
      return;
    }
  } catch (e) {
    if (typeof reportNonFatal === "function") reportNonFatal("onePressMode:togglePlayback", e);
  }

  if (playing) video.pause();
  else video.play();
  if (!showStatusPill(playing ? "Paused" : "Playing", { hideMs: 1000 })) showActionToast(playing ? "Paused" : "Playing", "");
}

function setRate(video, rate) {
  var player = getCurrentPlayer();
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
  var duration = getDuration({ video: video });
  if (!(duration > 0)) return null;
  return Math.max(0, Math.min(duration, t));
}

function seekTo(video, t) {
  var target = clampTarget(video, t);
  if (target === null) return;
  controllerSeekTo(target, { video: video, clampToDuration: false });
}

function stopPress(event) {
  if (typeof event.preventDefault === "function") event.preventDefault();
  if (typeof event.stopPropagation === "function") event.stopPropagation();
  if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
}

function tapStep(dir, now) {
  var continuing = dir === streakDir && now - streakEndedAt <= STREAK_WINDOW_MS;
  streakCount = continuing ? streakCount + 1 : 0;
  streakDir = dir;
  if (!continuing) {
    pendingTarget = null;
    streakDelta = 0;
  }
  return TAP_STEPS_S[Math.min(streakCount, TAP_STEPS_S.length - 1)];
}

function startProgressiveSeekTicker(entry, dir) {
  resetProgressiveSeek();
  if (typeof scheduleInterval !== "function") return;
  entry.ticker = scheduleInterval(REWIND_TICK_MS, function () {
    if (!canExecutePlayerAction(typeof document !== "undefined" ? document.activeElement : null)) {
      onBlur();
      return;
    }
    var v = getCurrentVideo();
    if (!v) return;
    pendingTarget = null;
    var step = nextProgressiveSeekStep(dir);
    var prevTime = getCurrentTime({ video: v });
    var nextTarget = clampTarget(v, prevTime + dir * step);
    if (nextTarget !== null) {
      seekTo(v, nextTarget);
      var appliedHoldDelta = Math.round(nextTarget - prevTime);
      streakDelta += appliedHoldDelta;
      var holdDeltaStr = (streakDelta > 0 ? "+" : "") + streakDelta + "s";
      showSeekPreview(nextTarget, holdDeltaStr);
    }
  });
}

function onOkHoldStart(video) {
  var entry = held[KEY_OK];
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
  var entry = held[code];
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
    showHoldSpeedIndicator(true);
  } else if (code === KEY_LEFT) {
    startProgressiveSeekTicker(entry, -1);
  }
}

function releaseEntry(code, entry, triggerShortOk) {
  if (!entry) return;
  if (typeof entry.timer === "function") entry.timer();
  if (typeof entry.ticker === "function") {
    try {
      entry.ticker();
    } catch (e) {}
  }
  if (entry.rateBefore !== undefined) {
    var v = getCurrentVideo();
    if (v) setRate(v, entry.rateBefore);
  }
  if (entry.okHoldActive || (code === KEY_RIGHT && entry.rateBefore !== undefined)) {
    showHoldSpeedIndicator(false);
  } else if (
    code === KEY_OK &&
    triggerShortOk &&
    canExecutePlayerAction(typeof document !== "undefined" ? document.activeElement : null)
  ) {
    var vid = getCurrentVideo();
    if (vid) togglePlayback(vid);
  }
  if (code !== KEY_OK) {
    resetProgressiveSeek();
    if (entry.rateBefore !== undefined) {
      streakDir = 0;
      streakCount = 0;
      streakDelta = 0;
      streakEndedAt = -Infinity;
      pendingTarget = null;
    } else {
      streakEndedAt = Date.now();
    }
  }
}

function onKeyDown(event) {
  if (!event || event.isTrusted === false) return false;
  var code = event.keyCode;
  if (code !== KEY_OK && code !== KEY_LEFT && code !== KEY_RIGHT) return false;
  if (typeof isTextInputActive === "function" && isTextInputActive(event, document)) return false;
  if (!configRead("enableOnePressMode")) return false;
  // Leanback owns the press in these cases, so it is not stopped here.
  if (!canExecutePlayerAction(event.target)) return false;
  // Yield Left key to SponsorBlock during its 5s Undo Skip window so we don't seek -10s on top of Undo.
  if (code === KEY_LEFT && isSponsorBlockUndoActive()) return false;

  var video = getCurrentVideo();
  if (!video) return false;

  // Auto-repeat while the key is already down: the hold is running, nothing new.
  if (held[code]) {
    stopPress(event);
    return { handled: true };
  }

  var now = Date.now();
  // Contact bounce right after a press is not a new press.
  if (lastDownAt[code] !== undefined && now - lastDownAt[code] < MIN_PRESS_MS) {
    stopPress(event);
    return { handled: true, swallowKeyUp: true };
  }
  lastDownAt[code] = now;

  if (code === KEY_OK) {
    held[code] = {
      okHoldActive: false,
      timer: scheduleTimeout(function () {
        onOkHoldStart(getCurrentVideo());
      }, OK_HOLD_MS),
    };
  } else {
    var dir = code === KEY_LEFT ? -1 : 1;
    if (accelDir !== 0 && accelDir !== dir) resetProgressiveSeek();
    var step = tapStep(dir, now) * dir;
    var base = streakCount > 0 && pendingTarget !== null ? pendingTarget : getCurrentTime({ video: video });
    var target = clampTarget(video, base + step);
    if (target !== null) {
      var appliedTapDelta = Math.round(target - base);
      pendingTarget = target;
      seekTo(video, target);
      streakDelta += appliedTapDelta;
      var deltaStr = (streakDelta > 0 ? "+" : "") + streakDelta + "s";
      showSeekPreview(target, deltaStr);
    }
    held[code] = {
      timer: scheduleTimeout(function () {
        onHoldStart(code, getCurrentVideo());
      }, HOLD_MS),
    };
  }

  handledKeys[code] = true;
  stopPress(event);
  return { handled: true };
}

function onKeyUp(event) {
  if (!event) return false;
  var code = event.keyCode;
  if (!handledKeys[code]) return false;
  delete handledKeys[code];
  stopPress(event);

  var entry = held[code];
  delete held[code];
  releaseEntry(code, entry, true);
  return { handled: true };
}

function onKeyEvent(event) {
  if (!event) return false;
  if (event.type === "keydown") return onKeyDown(event);
  if (event.type === "keyup") return onKeyUp(event);
  return false;
}

function onBlur() {
  var codes = Object.keys(held);
  for (var i = 0; i < codes.length; i++) {
    var code = Number(codes[i]);
    var entry = held[code];
    delete held[code];
    delete handledKeys[code];
    releaseEntry(code, entry, false);
    if (typeof swallowNextKeyUp === "function" && code > 0) {
      try {
        swallowNextKeyUp(code, 1000);
      } catch (e) {}
    }
  }
  showHoldSpeedIndicator(false);
  hideSeekPreview();
  resetProgressiveSeek();
  streakDir = 0;
  streakCount = 0;
  streakDelta = 0;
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
  for (var i = 0; i < routeUnsubs.length; i++) {
    try {
      routeUnsubs[i]();
    } catch (e) {}
  }
  routeUnsubs = [];
  if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("blur", onBlur, false);
    if (fallbackHashAttached) {
      fallbackHashAttached = false;
    }
  }
}

export var destroy = destroyOnePressMode;
