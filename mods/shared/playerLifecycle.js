// Unified PlayerController event bus & low-frequency player/video lifecycle coordinator.
// Delegates DOM discovery to ./player/discovery.js and pub/sub to ./player/eventBus.js.
// Strictly ES5 / Chromium 38-47 safe.
import { subscribeDom } from "./domBus.js";
import { scheduleInterval } from "./scheduler.js";
import {
  getDoc,
  getWin,
  getCurrentPlayer,
  getCurrentVideo,
  getPlayerVideoId,
  getCurrentVideoId as discoveryGetCurrentVideoId,
  evaluateWatchActive,
  readVideoMetrics,
  detectOverlayOpenInDom,
} from "./player/discovery.js";
import {
  seekTo as controllerSeekTo,
  getCurrentTime as getPlayerCurrentTime,
  getDuration as getPlayerDuration,
  isAdPlaying as isPlayerAdPlaying,
  isErrorState as isPlayerErrorState,
} from "./player/controller.js";
import {
  reportLifecycleError,
  notifyRouteSubscribers,
  notifyLegacy,
  emitEvent,
  hasAnySubscribers,
  addLegacyListener,
  addRouteListener,
  addBusListener,
  removeBusListener,
  clearAllSubscribers,
} from "./player/eventBus.js";

import { subscribeRoute } from "./eventBus.js";
var DISCOVERY_INTERVAL_MS = 2000;
var TIME_TICK_THROTTLE_MS = 250;

var VIDEO_EVENT_NAMES = [
  "play",
  "playing",
  "pause",
  "ended",
  "timeupdate",
  "seeking",
  "seeked",
  "ratechange",
  "loadedmetadata",
  "durationchange",
];

var lastWatchActive = false;

var currentPlayer = null;
var currentVideo = null;
var currentVideoId = null;
var overlayOpen = false;
var lastDomOverlayOpen = false;
var lastPlaying = false;
var lastPaused = true;
var lastCurrentTime = 0;
var lastDuration = 0;
var lastPlaybackRate = 1;
var lastTimeTickAt = 0;

var discoveryTimer = null;
var sharedObserver = null;
var unsubRoute = null;
var watching = false;
var explicitlyStarted = false;
var attachedVideo = null;
var boundVideoHandlers = null;

function getCurrentVideoId() {
  return discoveryGetCurrentVideoId(currentPlayer);
}

function seekPlayerVideo(video, targetSeconds, playerOverride) {
  return controllerSeekTo(targetSeconds, {
    video: video || currentVideo || undefined,
    player: playerOverride !== undefined ? playerOverride : (getCurrentPlayer() || currentPlayer || undefined),
  });
}

function syncVideoMetrics(video, playerOverride) {
  var player = playerOverride !== undefined ? playerOverride : (currentPlayer || getCurrentPlayer());
  var m = readVideoMetrics(video, { currentTime: lastCurrentTime }, player);
  lastCurrentTime = m.currentTime;
  lastDuration = m.duration;
  lastPlaybackRate = m.playbackRate;
  lastPlaying = m.isPlaying;
  lastPaused = m.isPaused;
  return m;
}

function detachVideoListeners() {
  if (!attachedVideo || !boundVideoHandlers) {
    attachedVideo = null;
    boundVideoHandlers = null;
    return;
  }
  if (typeof attachedVideo.removeEventListener === "function") {
    for (var i = 0; i < VIDEO_EVENT_NAMES.length; i++) {
      var evName = VIDEO_EVENT_NAMES[i];
      try {
        attachedVideo.removeEventListener(evName, boundVideoHandlers[evName]);
      } catch (e) {}
    }
  }
  attachedVideo = null;
  boundVideoHandlers = null;
}

function attachVideoListeners(video) {
  if (video === attachedVideo) return;
  detachVideoListeners();
  if (!video || typeof video.addEventListener !== "function") return;

  attachedVideo = video;
  lastTimeTickAt = 0;

  var handlePlay = function () {
    var m = syncVideoMetrics(video);
    lastPlaying = true;
    lastPaused = false;
    emitEvent("play", {
      videoId: currentVideoId,
      video: video,
      currentTime: m.currentTime,
      duration: m.duration,
      playbackRate: m.playbackRate,
    });
  };

  var handlePause = function () {
    var m = syncVideoMetrics(video);
    lastPlaying = false;
    lastPaused = true;
    emitEvent("pause", {
      videoId: currentVideoId,
      video: video,
      currentTime: m.currentTime,
      duration: m.duration,
    });
  };

  var handleEnded = function () {
    syncVideoMetrics(video);
    lastPlaying = false;
    lastPaused = true;
    emitEvent("ended", {
      videoId: currentVideoId,
      video: video,
    });
  };

  var handleTimeUpdate = function () {
    var now = Date.now();
    if (lastTimeTickAt > 0 && now - lastTimeTickAt < TIME_TICK_THROTTLE_MS) {
      return;
    }
    lastTimeTickAt = now;
    var m = syncVideoMetrics(video);
    emitEvent("timeTick", {
      videoId: currentVideoId,
      video: video,
      player: currentPlayer,
      currentTime: m.currentTime,
      duration: m.duration,
      playbackRate: m.playbackRate,
    });
  };

  var handleMetadataOrDuration = function () {
    lastTimeTickAt = Date.now();
    var m = syncVideoMetrics(video);
    emitEvent("timeTick", {
      videoId: currentVideoId,
      video: video,
      player: currentPlayer,
      currentTime: m.currentTime,
      duration: m.duration,
      playbackRate: m.playbackRate,
    });
  };

  var handleSeeking = function () {
    var m = syncVideoMetrics(video);
    emitEvent("seek", {
      videoId: currentVideoId,
      video: video,
      currentTime: m.currentTime,
      phase: "seeking",
    });
  };

  var handleSeeked = function () {
    var m = syncVideoMetrics(video);
    emitEvent("seek", {
      videoId: currentVideoId,
      video: video,
      currentTime: m.currentTime,
      phase: "seeked",
    });
  };

  var handleRateChange = function () {
    var m = syncVideoMetrics(video);
    emitEvent("rateChange", {
      videoId: currentVideoId,
      video: video,
      playbackRate: m.playbackRate,
    });
  };

  boundVideoHandlers = {
    play: handlePlay,
    playing: handlePlay,
    pause: handlePause,
    ended: handleEnded,
    timeupdate: handleTimeUpdate,
    seeking: handleSeeking,
    seeked: handleSeeked,
    ratechange: handleRateChange,
    loadedmetadata: handleMetadataOrDuration,
    durationchange: handleMetadataOrDuration,
  };

  for (var i = 0; i < VIDEO_EVENT_NAMES.length; i++) {
    var evName = VIDEO_EVENT_NAMES[i];
    try {
      video.addEventListener(evName, boundVideoHandlers[evName]);
    } catch (e) {}
  }

  syncVideoMetrics(video);
}

function notifyOverlayState(isOpen, source) {
  var nextOpen = !!isOpen;
  var src = source || "manual";
  if (nextOpen === overlayOpen) return false;
  overlayOpen = nextOpen;
  emitEvent(nextOpen ? "overlayOpen" : "overlayClose", { source: src });
  return true;
}

function notifyVideoChange(videoId) {
  var nextId = videoId || null;
  if (nextId === currentVideoId) return false;
  var prevId = currentVideoId;
  currentVideoId = nextId;
  var payload = {
    videoId: currentVideoId,
    prevVideoId: prevId,
    previousVideoId: prevId,
    video: currentVideo,
    player: currentPlayer,
  };
  notifyLegacy("videoId", currentVideoId, prevId);
  emitEvent("videoChange", payload);
  notifyRouteSubscribers("videoChange", payload);
  return true;
}

function refreshPlayerLifecycle() {
  var watchActive = evaluateWatchActive();
  var player = getCurrentPlayer();
  var video = getCurrentVideo();
  // Never emit videoChange / videoId for Home/Browse inline previews so
  // watch-only features (SponsorBlock, captions, RYD, chapters, heatmap, etc.)
  // never wake up during browsing.
  var videoId = watchActive ? getPlayerVideoId(player) : null;
  var oldPlayer = currentPlayer;
  var oldVideo = currentVideo;
  var oldVideoId = currentVideoId;
  var prevWatchActive = lastWatchActive;

  currentPlayer = player;
  currentVideo = video;
  currentVideoId = videoId;
  lastWatchActive = watchActive;

  if (video !== oldVideo) {
    attachVideoListeners(video);
  } else if (video) {
    syncVideoMetrics(video, player);
  }

  if (player !== oldPlayer) notifyLegacy("player", player, oldPlayer);
  if (video !== oldVideo) notifyLegacy("video", video, oldVideo);
  if (watchActive && !prevWatchActive) {
    notifyRouteSubscribers("watchEnter", {
      videoId: videoId,
      video: video,
      player: player,
    });
  } else if (!watchActive && prevWatchActive) {
    notifyRouteSubscribers("watchLeave", {
      prevVideoId: oldVideoId,
    });
  }
  if (videoId !== oldVideoId) {
    var vcPayload = {
      videoId: videoId,
      prevVideoId: oldVideoId,
      previousVideoId: oldVideoId,
      video: video,
      player: player,
    };
    notifyLegacy("videoId", videoId, oldVideoId);
    emitEvent("videoChange", vcPayload);
    notifyRouteSubscribers("videoChange", vcPayload);
  }
}

var BROWSE_TILE_ATTRS = {
  "class": true,
  "style": true,
  "tabindex": true,
  "aria-label": true,
  "data-hq-upgraded": true,
};

var BROWSE_TILE_TAGS = {
  "ytlr-tile-renderer": true,
  "yt-lockup-view-model": true,
  "ytlr-thumbnail-details": true,
  "ytlr-tile-header-renderer": true,
  "ytlr-tile-metadata-renderer": true,
  "ytlr-shelf-renderer": true,
  "yt-virtual-list": true,
  "ytlr-avatar-lockup": true,
};

var OVERLAY_SENSITIVE_ATTRS = {
  "class": true,
  "hidden": true,
  "aria-hidden": true,
  "aria-modal": true,
  "role": true,
  "open": true,
  "style": true,
};

var PLAYBACK_NOISE_TAGS = {
  "ytlr-progress-bar": true,
  "ytlr-time-counter": true,
  "ytlr-multi-markers-player-bar-renderer": true,
  "ytlr-caption-window-container": true,
  "ytlr-caption-window": true,
  "ytp-caption-window-container": true,
  "ytp-progress-bar": true,
};

var PLAYBACK_STYLE_ONLY_ATTRS = {
  "style": true,
  "aria-valuenow": true,
  "aria-valuetext": true,
};

function isNodeStillConnected(el) {
  if (!el) return false;
  if (typeof el.isConnected === "boolean") return el.isConnected;
  if (typeof document !== "undefined" && document && document.body && typeof document.body.contains === "function") {
    try { return !!document.body.contains(el); } catch (e) {}
  }
  return !!el.parentNode;
}

function isInsidePlaybackNoiseContainer(el) {
  var cur = el;
  var depth = 0;
  while (cur && depth < 4) {
    var t = cur.tagName ? String(cur.tagName).toLowerCase() : "";
    if (PLAYBACK_NOISE_TAGS[t]) return true;
    cur = cur.parentNode;
    depth += 1;
  }
  return false;
}

function isPurePlaybackNoiseBatch(records) {
  if (!records || !records.length) return false;
  // Only skip playback noise when player/video are already attached and watch state is settled.
  if (!currentVideo || !currentPlayer) return false;
  if (!isNodeStillConnected(currentVideo) || !isNodeStillConnected(currentPlayer)) return false;
  for (var i = 0; i < records.length; i++) {
    var rec = records[i];
    if (!rec) return false;
    if (rec.type === "characterData") continue;
    if (rec.type === "attributes") {
      var attr = rec.attributeName;
      if (attr && PLAYBACK_STYLE_ONLY_ATTRS[attr]) {
        if (attr === "aria-valuenow" || attr === "aria-valuetext") continue;
        var target = rec.target;
        var tag = target && target.tagName ? String(target.tagName).toLowerCase() : "";
        if (PLAYBACK_NOISE_TAGS[tag] || (tag === "span" && isInsidePlaybackNoiseContainer(target))) continue;
      }
    }
    return false;
  }
  return true;
}

function isPureBrowseTileFocusBatch(records) {
  if (!records || !records.length) return false;
  for (var i = 0; i < records.length; i++) {
    var rec = records[i];
    if (!rec || rec.type !== "attributes") return false;
    var attr = rec.attributeName;
    if (!attr || !BROWSE_TILE_ATTRS[attr]) return false;
    var target = rec.target;
    if (!target) return false;
    var tag = target.tagName ? String(target.tagName).toLowerCase() : "";
    var isVirtualListRow =
      tag === "div" &&
      target.parentNode &&
      String(target.parentNode.tagName || "").toLowerCase() === "yt-virtual-list";
    if (!BROWSE_TILE_TAGS[tag] && !isVirtualListRow) {
      return false;
    }
  }
  return true;
}

function isWatchHashNow() {
  var win = getWin();
  var hash = win && win.location && typeof win.location.hash === "string" ? win.location.hash : "";
  return /^#\/watch(?:[?&]|$)/i.test(hash);
}

function onDomMutation(records) {
  if (isPureBrowseTileFocusBatch(records) || isPurePlaybackNoiseBatch(records)) {
    return;
  }
  refreshPlayerLifecycle();
  var domOpen = detectOverlayOpenInDom();
  if (domOpen !== lastDomOverlayOpen) {
    lastDomOverlayOpen = domOpen;
    if (domOpen !== overlayOpen) {
      notifyOverlayState(domOpen, "dom");
    }
  }
}

function attachSharedObserver() {
  if (sharedObserver || typeof subscribeDom !== "function") return;
  var doc = getDoc();
  var root = doc && (doc.body || doc.documentElement);
  if (!root) return;
  try {
    sharedObserver = subscribeDom(onDomMutation, { doc: doc, debounceMs: 80, ignoreFocusClass: true });
  } catch (e) {
    sharedObserver = null;
  }
}

function detachSharedObserver() {
  if (!sharedObserver) return;
  try {
    sharedObserver();
  } catch (e) {}
  sharedObserver = null;
}

function onDomContentLoaded() {
  attachSharedObserver();
  refreshPlayerLifecycle();
}

function startWatching() {
  if (watching) return;
  watching = true;
  var win = getWin();
  var doc = getDoc();
  if (typeof subscribeRoute === "function") {
    unsubRoute = subscribeRoute(refreshPlayerLifecycle, { window: win });
  }
  if (doc && typeof doc.addEventListener === "function") {
    doc.addEventListener("DOMContentLoaded", onDomContentLoaded);
  }
  discoveryTimer = typeof scheduleInterval === "function" ? scheduleInterval(DISCOVERY_INTERVAL_MS, refreshPlayerLifecycle) : null;
  attachSharedObserver();
  lastDomOverlayOpen = detectOverlayOpenInDom();
  overlayOpen = lastDomOverlayOpen;
  lastWatchActive = evaluateWatchActive();
  refreshPlayerLifecycle();
}

function stopWatching() {
  if (!watching) return;
  watching = false;
  if (typeof discoveryTimer === "function") {
    try {
      discoveryTimer();
    } catch (e) {}
    discoveryTimer = null;
  }
  detachSharedObserver();
  detachVideoListeners();
  var doc = getDoc();
  if (typeof unsubRoute === "function") {
    try { unsubRoute(); } catch (e) {}
    unsubRoute = null;
  }
  if (doc && typeof doc.removeEventListener === "function") {
    doc.removeEventListener("DOMContentLoaded", onDomContentLoaded);
  }
  currentPlayer = null;
  currentVideo = null;
  currentVideoId = null;
  lastWatchActive = false;
  overlayOpen = false;
  lastDomOverlayOpen = false;
  lastPlaying = false;
  lastPaused = true;
  lastCurrentTime = 0;
  lastDuration = 0;
  lastPlaybackRate = 1;
  lastTimeTickAt = 0;
}

function maybeStopWatching() {
  if (!explicitlyStarted && !hasAnySubscribers()) {
    stopWatching();
  }
}

function subscribeLegacy(kind, listener) {
  if (typeof listener !== "function") return function () {};
  // Start watching BEFORE registering the listener so the initial
  // refreshPlayerLifecycle() inside startWatching() does not double-invoke
  // the newly added first subscriber.
  startWatching();
  var unsub = addLegacyListener(kind, listener);
  if (kind === "player" && currentPlayer) {
    try { listener(currentPlayer, null); } catch (e) { reportLifecycleError("playerLifecycle:player", e); }
  } else if (kind === "video" && currentVideo) {
    try { listener(currentVideo, null); } catch (e) { reportLifecycleError("playerLifecycle:video", e); }
  } else if (kind === "videoId" && currentVideoId) {
    try { listener(currentVideoId, null); } catch (e) { reportLifecycleError("playerLifecycle:videoId", e); }
  }
  return function () {
    unsub();
    maybeStopWatching();
  };
}

function watchPlayer(listener) { return subscribeLegacy("player", listener); }
function watchVideo(listener) { return subscribeLegacy("video", listener); }
function watchVideoId(listener) { return subscribeLegacy("videoId", listener); }

function subscribeLifecycleRoute(kind, cb) {
  if (typeof cb !== "function") return function () {};
  startWatching();
  var unsub = addRouteListener(kind, cb);
  return function () {
    unsub();
    maybeStopWatching();
  };
}

function onWatchEnter(cb, opts) {
  if (typeof cb !== "function") {
    throw new TypeError("A route listener must be a function");
  }
  startWatching();
  if (opts && opts.immediate) {
    refreshPlayerLifecycle();
  }
  var unsub = subscribeLifecycleRoute("watchEnter", cb);
  if (opts && opts.immediate && lastWatchActive) {
    try {
      cb({
        videoId: currentVideoId || getCurrentVideoId(),
        video: currentVideo || getCurrentVideo(),
        player: currentPlayer || getCurrentPlayer(),
      });
    } catch (e) {
      reportLifecycleError("playerLifecycle:watchEnter", e);
      if (typeof console !== "undefined" && console && console.warn) {
        console.warn("[AxoTube:playerLifecycle] Route listener failed for watchEnter:", e);
      }
    }
  }
  return unsub;
}

function onWatchLeave(cb) {
  return subscribeLifecycleRoute("watchLeave", cb);
}

function onVideoChange(cb) {
  return subscribeLifecycleRoute("videoChange", cb);
}


function on(eventName, handler) {
  if (!addBusListener(eventName, handler)) {
    return function () {};
  }
  startWatching();
  return function () {
    off(eventName, handler);
  };
}

function off(eventName, handler) {
  removeBusListener(eventName, handler);
  maybeStopWatching();
}

function getState() {
  var video = currentVideo || getCurrentVideo();
  var player = currentPlayer || getCurrentPlayer();
  var metrics = video
    ? syncVideoMetrics(video, player)
    : {
        currentTime: lastCurrentTime,
        duration: lastDuration,
        playbackRate: lastPlaybackRate,
        isPlaying: lastPlaying,
        isPaused: lastPaused,
      };
  return {
    videoId: currentVideoId,
    isPlaying: metrics.isPlaying,
    isPaused: metrics.isPaused,
    currentTime: metrics.currentTime,
    duration: metrics.duration,
    playbackRate: metrics.playbackRate,
    overlayOpen: overlayOpen,
    video: video,
    player: player,
  };
}

function start() {
  explicitlyStarted = true;
  startWatching();
}

function stop() {
  explicitlyStarted = false;
  stopWatching();
}


function resetForTests() {
  explicitlyStarted = false;
  clearAllSubscribers();
  stopWatching();
  lastWatchActive = false;
  currentPlayer = null;
  currentVideo = null;
  currentVideoId = null;
  overlayOpen = false;
  lastDomOverlayOpen = false;
  lastPlaying = false;
  lastPaused = true;
  lastCurrentTime = 0;
  lastDuration = 0;
  lastPlaybackRate = 1;
  lastTimeTickAt = 0;
}

var PlayerController = {
  on: on,
  off: off,
  getState: getState,
  notifyVideoChange: notifyVideoChange,
  notifyOverlayState: notifyOverlayState,
  onWatchEnter: onWatchEnter,
  onWatchLeave: onWatchLeave,
  onVideoChange: onVideoChange,
  start: start,
  stop: stop,
  resetForTests: resetForTests,
};

export {
  PlayerController,
  getCurrentPlayer,
  getCurrentVideo,
  getCurrentVideoId,
  getPlayerVideoId,
  getPlayerCurrentTime,
  getPlayerDuration,
  isPlayerAdPlaying,
  isPlayerErrorState,
  onWatchEnter,
  onWatchLeave,
  onVideoChange,
  refreshPlayerLifecycle,
  seekPlayerVideo,
  watchPlayer,
  watchVideo,
  watchVideoId,
};
