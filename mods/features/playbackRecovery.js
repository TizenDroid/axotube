// When YouTube's player shows its error overlay, offer a retry from the same point.
// The blue key reloads the watch page with a start time, so playback resumes where
// it stopped. Also runs a lightweight Auto-Unstall Watchdog while playing on the
// watch page (8s soft seek nudge, 15s reload-at-timestamp with 60s anti-loop guard).
import { configRead, configChangeEmitter } from "../config.js";
import { t } from "../translations/t.js";
import { showToast } from "../ui/ytUI.js";
import { PlayerController, onWatchEnter, onWatchLeave } from "../shared/playerLifecycle.js";
import { getVideo, getCurrentTime, seekTo, isAdPlaying, isErrorState } from "../shared/player/controller.js";
import { isWatchPageActive, hasOpenOverlayInDom, isTextInputActive } from "../shared/ytSelectors.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { subscribeDom } from "../shared/domBus.js";
import { scheduleInterval, scheduleTimeout } from "../shared/scheduler.js";

import { subscribeRoute } from "../shared/eventBus.js";
var KEY_BLUE = 406;
var CHECK_DELAY_MS = 500;
var TV_ERROR_OVERLAY_SELECTOR = "ytlr-error-screen-renderer, ytlr-player-error-message-renderer, ytlr-player-error-renderer";

export var AUTO_UNSTALL_POLL_MS = 2000;
export var AUTO_UNSTALL_NUDGE_MS = 8000;
export var AUTO_UNSTALL_RELOAD_MS = 15000;
export var AUTO_UNSTALL_COOLDOWN_MS = 60000;
var UNSTALL_STORAGE_KEY = "axotube_unstall_reload";

var retryArmed = false;
var checkTimer = null;
var startTimer = null;
var destroyed = false;
var bodyObserver = null;
var unsubVideoChange = null;
var unsubWatchEnter = null;
var unsubWatchLeave = null;
var fallbackHashAttached = false;
var unregisterKeys = null;
var fallbackKeyAttached = false;
var configListener = null;

// Auto-Unstall Watchdog state
var unstallTimer = null;
var boundVideo = null;
var lastObservedTime = null;
var stallStartedAt = null;
var nudgedThisStall = false;
var lastReloadAtByVideo = {};

function currentSeconds() {
  var ct = getCurrentTime();
  if (typeof ct !== "number" || !isFinite(ct)) return 0;
  return Math.max(0, Math.floor(ct));
}

function formatTime(seconds) {
  var m = Math.floor(seconds / 60);
  var s = seconds % 60;
  return m + ":" + (s < 10 ? "0" + s : String(s));
}

// The TV's YouTube keeps its place in the hash, for example #/watch?v=ID. Returns
// that hash with t set to the given seconds, or null when this is not a watch page.
function hashWithStartTime(hash, seconds, appendSuffix) {
  var q = hash.indexOf("?");
  if (q === -1 || !/\/watch$/.test(hash.slice(0, q))) return null;
  var parts = hash.slice(q + 1).split("&").filter(function (part) {
    return part && part.split("=")[0] !== "t";
  });
  parts.push("t=" + seconds + (appendSuffix ? "s" : ""));
  return hash.slice(0, q + 1) + parts.join("&");
}

function extractVideoIdFromHash(hash) {
  var m = /[?&]v=([^&]+)/.exec(String(hash || ""));
  return m ? m[1] : null;
}

function errorVisible() {
  if (isErrorState()) return true;
  if (typeof document === "undefined" || !document || typeof document.querySelector !== "function") {
    return false;
  }
  var el = document.querySelector(TV_ERROR_OVERLAY_SELECTOR);
  return !!el && el.offsetWidth > 0 && el.offsetHeight > 0;
}

function isWatchActive() {
  var win = typeof window !== "undefined" ? window : null;
  var doc = typeof document !== "undefined" ? document : null;
  var loc = (win && win.location) || (typeof location !== "undefined" ? location : null);
  var effectiveWin = win && win.location ? win : loc ? { location: loc, getComputedStyle: win && win.getComputedStyle } : null;
  if (typeof isWatchPageActive === "function") return isWatchPageActive(effectiveWin, doc);
  return !!(loc && String(loc.hash || "").indexOf("#/watch") === 0);
}

function isAutoUnstallEnabled() {
  if (typeof configRead === "function") {
    return configRead("enableAutoUnstall") !== false;
  }
  return true;
}

function getLastReloadTimestamp(videoId) {
  var ts = lastReloadAtByVideo[videoId] || 0;
  try {
    if (typeof sessionStorage !== "undefined" && sessionStorage && typeof sessionStorage.getItem === "function") {
      var raw = sessionStorage.getItem(UNSTALL_STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.id === videoId && typeof parsed.ts === "number" && parsed.ts > ts) {
          ts = parsed.ts;
        }
      }
    }
  } catch (e) {}
  return ts;
}

function recordReloadTimestamp(videoId, now) {
  lastReloadAtByVideo[videoId] = now;
  try {
    if (typeof sessionStorage !== "undefined" && sessionStorage && typeof sessionStorage.setItem === "function") {
      sessionStorage.setItem(UNSTALL_STORAGE_KEY, JSON.stringify({ id: videoId, ts: now }));
    }
  } catch (e) {}
}

function resetStallState() {
  lastObservedTime = null;
  stallStartedAt = null;
  nudgedThisStall = false;
}

function stopUnstallPoll() {
  if (typeof unstallTimer === "function") {
    try {
      unstallTimer();
    } catch (e) {}
    unstallTimer = null;
  }
  resetStallState();
}

function onVideoPlay() {
  if (destroyed || !isAutoUnstallEnabled() || !isWatchActive()) return;
  startUnstallPoll();
}

function onVideoPauseOrEnd() {
  stopUnstallPoll();
}

function detachVideoListeners() {
  if (boundVideo && typeof boundVideo.removeEventListener === "function") {
    try { boundVideo.removeEventListener("play", onVideoPlay); } catch (e) {}
    try { boundVideo.removeEventListener("playing", onVideoPlay); } catch (e) {}
    try { boundVideo.removeEventListener("pause", onVideoPauseOrEnd); } catch (e) {}
    try { boundVideo.removeEventListener("ended", onVideoPauseOrEnd); } catch (e) {}
  }
  boundVideo = null;
}

function attachVideoListeners(video) {
  if (boundVideo === video) return;
  detachVideoListeners();
  boundVideo = video;
  if (boundVideo && typeof boundVideo.addEventListener === "function") {
    boundVideo.addEventListener("play", onVideoPlay);
    boundVideo.addEventListener("playing", onVideoPlay);
    boundVideo.addEventListener("pause", onVideoPauseOrEnd);
    boundVideo.addEventListener("ended", onVideoPauseOrEnd);
  }
}

export function checkAutoUnstallTick(nowOverride) {
  if (destroyed || !isAutoUnstallEnabled() || !isWatchActive()) {
    stopUnstallPoll();
    return "inactive";
  }
  if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(document)) {
    resetStallState();
    return "overlay";
  }
  var video = getVideo();
  if (!video || video.paused || video.ended) {
    stopUnstallPoll();
    return "not-playing";
  }
  if (video.seeking || isAdPlaying()) {
    resetStallState();
    return video.seeking ? "seeking" : "ad";
  }
  attachVideoListeners(video);

  var now = typeof nowOverride === "number" ? nowOverride : Date.now();
  var ct = getCurrentTime({ video: video });
  var rs = typeof video.readyState === "number" ? video.readyState : 4;

  if (rs >= 3) {
    lastObservedTime = ct;
    stallStartedAt = null;
    nudgedThisStall = false;
    return "playing";
  }

  if (lastObservedTime === null || ct !== lastObservedTime) {
    lastObservedTime = ct;
    stallStartedAt = now;
    nudgedThisStall = false;
    return "stalling";
  }

  if (stallStartedAt === null) {
    stallStartedAt = now;
    return "stalling";
  }

  var stalledMs = now - stallStartedAt;
  if (stalledMs >= AUTO_UNSTALL_NUDGE_MS && !nudgedThisStall) {
    nudgedThisStall = true;
    try {
      seekTo(ct + 0.25, { video: video });
      lastObservedTime = ct + 0.25;
    } catch (e) {}
    try {
      var appName = typeof t === "function" ? t("app.name") : "AxoTube";
      showToast(appName, "Unstalling playback...", null);
    } catch (e) {}
    return "nudged";
  }

  if (stalledMs >= AUTO_UNSTALL_RELOAD_MS) {
    var loc = (typeof window !== "undefined" && window && window.location) || (typeof location !== "undefined" ? location : null);
    var hash = (loc && loc.hash) || "";
    var vid = extractVideoIdFromHash(hash) || "__watch__";
    var lastTs = getLastReloadTimestamp(vid);
    if (lastTs > 0 && now - lastTs < AUTO_UNSTALL_COOLDOWN_MS) {
      return "cooldown";
    }
    recordReloadTimestamp(vid, now);
    stopUnstallPoll();
    var sec = Math.max(0, Math.floor(ct));
    var nextHash = hashWithStartTime(hash, sec, true);
    if (nextHash && loc) {
      loc.hash = nextHash;
    } else if (vid && vid !== "__watch__" && loc) {
      loc.hash = "#/watch?v=" + vid + "&t=" + sec + "s";
    }
    if (typeof window !== "undefined" && window && window.location && typeof window.location.reload === "function") {
      window.location.reload();
    }
    return "reloaded";
  }

  return "stalling";
}

function startUnstallPoll() {
  if (destroyed || !isAutoUnstallEnabled() || !isWatchActive()) {
    stopUnstallPoll();
    return;
  }
  var video = getVideo();
  if (!video) {
    stopUnstallPoll();
    return;
  }
  attachVideoListeners(video);
  if (video.paused || video.ended) {
    stopUnstallPoll();
    return;
  }
  if (unstallTimer === null && typeof scheduleInterval === "function") {
    resetStallState();
    unstallTimer = scheduleInterval(AUTO_UNSTALL_POLL_MS, function () {
      checkAutoUnstallTick();
    });
  }
}

export function resetAutoUnstallStateForTests() {
  stopUnstallPoll();
  detachVideoListeners();
  lastReloadAtByVideo = {};
  try {
    if (typeof sessionStorage !== "undefined" && sessionStorage && typeof sessionStorage.removeItem === "function") {
      sessionStorage.removeItem(UNSTALL_STORAGE_KEY);
    }
  } catch (e) {}
}

function arm() {
  if (retryArmed || !isWatchActive()) return;
  retryArmed = true;
  showToast(t("app.name"), t("playback.retryPrompt", { time: formatTime(currentSeconds()) }), null);
}

function retry() {
  retryArmed = false;
  var hash = hashWithStartTime(location.hash, currentSeconds(), false);
  if (hash) location.hash = hash;
  window.location.reload();
}

function checkNow() {
  checkTimer = null;
  if (errorVisible()) arm();
  else retryArmed = false;
  if (isWatchActive() && isAutoUnstallEnabled()) {
    var v = getVideo();
    if (v) {
      attachVideoListeners(v);
      if (!v.paused && !v.ended && unstallTimer === null) startUnstallPoll();
    }
  }
}

function scheduleCheck() {
  if (checkTimer === null) checkTimer = scheduleTimeout(checkNow, CHECK_DELAY_MS);
}

// The error overlay exists only on the watch page, so the whole-page observer runs only there.
function syncBodyObserver() {
  if (!document.body) return;
  var onWatch = isWatchActive();
  if (!onWatch) {
    retryArmed = false;
    stopUnstallPoll();
    detachVideoListeners();
  } else if (isAutoUnstallEnabled()) {
    var v = getVideo();
    if (v) {
      attachVideoListeners(v);
      if (!v.paused && !v.ended) startUnstallPoll();
    }
  }
  if (onWatch && !bodyObserver && typeof subscribeDom === "function") {
    bodyObserver = subscribeDom(scheduleCheck);
  } else if (!onWatch && bodyObserver) {
    if (typeof bodyObserver === "function") {
      try {
        bodyObserver();
      } catch (e) {}
    }
    bodyObserver = null;
    if (checkTimer !== null) {
      if (typeof checkTimer === "function") checkTimer();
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
    startTimer = scheduleTimeout(start, 200);
    return;
  }
  syncBodyObserver();
  if (typeof onWatchEnter === "function" && typeof onWatchLeave === "function") {
    if (!unsubWatchEnter) unsubWatchEnter = onWatchEnter(syncBodyObserver);
    if (!unsubWatchLeave) unsubWatchLeave = onWatchLeave(syncBodyObserver);
  } else if (typeof subscribeRoute === "function") {
    fallbackHashAttached = subscribeRoute(syncBodyObserver);
  }
  if (
    !unsubVideoChange &&
    typeof PlayerController !== "undefined" &&
    PlayerController &&
    typeof PlayerController.on === "function"
  ) {
    unsubVideoChange = PlayerController.on("videoChange", function () {
      retryArmed = false;
      stopUnstallPoll();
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
  if (
    !configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configListener = function (event) {
      if (!event || !event.detail || event.detail.key !== "enableAutoUnstall") return;
      if (destroyed) return;
      if (isAutoUnstallEnabled()) {
        if (isWatchActive()) startUnstallPoll();
      } else {
        stopUnstallPoll();
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
  start();
}

export function destroyPlaybackRecovery() {
  destroyed = true;
  retryArmed = false;
  stopUnstallPoll();
  detachVideoListeners();
  if (startTimer !== null) {
    if (typeof startTimer === "function") startTimer();
    startTimer = null;
  }
  if (checkTimer !== null) {
    if (typeof checkTimer === "function") checkTimer();
    checkTimer = null;
  }
  if (typeof bodyObserver === "function") {
    try {
      bodyObserver();
    } catch (e) {}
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
  if (
    configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    try {
      configChangeEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
    configListener = null;
  }
  if (typeof window !== "undefined" && window && typeof window.removeEventListener === "function") {
    if (fallbackHashAttached) {
      if (typeof fallbackHashAttached === "function") fallbackHashAttached();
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

export var destroy = destroyPlaybackRecovery;
