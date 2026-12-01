// Unified PlayerController event bus & low-frequency player/video lifecycle watcher.
// Attaches ONE shared MutationObserver (for <video> mount/unmount and overlay
// open/close transitions) and ONE shared <video> event listener set.
// Exports the singleton PlayerController alongside backward-compatible helpers.
// ES5 / Chromium 38-47 safe.
import { queryOne, hasOpenOverlayInDom, isWatchPageActive } from "./ytSelectors.js";
import { reportNonFatal } from "./diagTelemetry.js";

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

var VALID_EVENTS = {
  videoChange: true,
  play: true,
  pause: true,
  ended: true,
  timeTick: true,
  seek: true,
  rateChange: true,
  overlayOpen: true,
  overlayClose: true,
};

var legacyListeners = { player: [], video: [], videoId: [] };
var busListeners = {};
var routeListeners = { watchEnter: [], watchLeave: [], videoChange: [] };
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
var watching = false;
var explicitlyStarted = false;
var attachedVideo = null;
var boundVideoHandlers = null;

function getDoc() {
  return typeof document !== "undefined" ? document : null;
}

function getWin() {
  return typeof window !== "undefined" ? window : null;
}

function getCurrentPlayer() {
  var doc = getDoc();
  if (!doc) return null;
  if (typeof queryOne === "function") {
    return queryOne("player", doc);
  }
  if (typeof doc.querySelector !== "function") return null;
  try {
    return doc.querySelector(".html5-video-player");
  } catch (e) {
    return null;
  }
}

function isInlinePreviewVideo(el) {
  if (!el || typeof el.closest !== "function") return false;
  try {
    return !!el.closest("ytlr-inline-preview-player, #inline-preview-player");
  } catch (e) {
    return false;
  }
}

function getCurrentVideo() {
  var doc = getDoc();
  if (!doc) return null;
  if (typeof doc.querySelectorAll === "function") {
    try {
      var list = doc.querySelectorAll("video");
      if (list && list.length) {
        for (var i = 0; i < list.length; i++) {
          if (list[i] && !isInlinePreviewVideo(list[i])) {
            return list[i];
          }
        }
        return null;
      }
    } catch (e) {}
  }
  var video = null;
  if (typeof queryOne === "function") {
    video = queryOne("video", doc);
  } else if (typeof doc.querySelector === "function") {
    try {
      video = doc.querySelector("video");
    } catch (e) {
      video = null;
    }
  }
  if (video && isInlinePreviewVideo(video)) return null;
  return video;
}

function getPlayerVideoId(player) {
  try {
    var data = player && typeof player.getVideoData === "function" && player.getVideoData();
    if (data && data.video_id) return data.video_id;
  } catch (e) {}
  var win = getWin();
  var hash = win && win.location && win.location.hash ? win.location.hash : "";
  var match = /[?&]v=([^&]+)/.exec(hash);
  return match ? match[1] : null;
}

function getCurrentVideoId() {
  var player = currentPlayer || getCurrentPlayer();
  return getPlayerVideoId(player);
}

function evaluateWatchActive() {
  var win = getWin();
  var doc = getDoc();
  if (typeof isWatchPageActive === "function") {
    try {
      return !!isWatchPageActive(win, doc);
    } catch (e) {}
  }
  var hash = win && win.location && typeof win.location.hash === "string" ? win.location.hash : "";
  return /^#\/watch(?:[?&]|$)/i.test(hash);
}

function reportLifecycleError(tag, err) {
  if (typeof reportNonFatal === "function") {
    try {
      reportNonFatal(tag, err);
    } catch (e) {}
  }
}

function notifyRouteSubscribers(kind, payload) {
  var list = routeListeners[kind];
  if (!list || !list.length) return;
  var snapshot = list.slice();
  for (var i = 0; i < snapshot.length; i++) {
    if (list.indexOf(snapshot[i]) === -1) continue;
    try {
      snapshot[i](payload);
    } catch (e) {
      reportLifecycleError("playerLifecycle:" + kind, e);
      if (typeof console !== "undefined" && console && console.warn) {
        console.warn("[AxoTube:playerLifecycle] Route listener failed for " + kind + ":", e);
      }
    }
  }
}

function safeNumber(value, fallback) {
  return typeof value === "number" && isFinite(value) ? value : fallback;
}

function readVideoMetrics(video) {
  var cur = video ? safeNumber(video.currentTime, lastCurrentTime) : 0;
  var dur = video && safeNumber(video.duration, 0) > 0 ? video.duration : 0;
  var rate = video && safeNumber(video.playbackRate, 0) > 0 ? video.playbackRate : 1;
  var paused = video ? !!(video.paused || video.ended) : true;
  var playing = video ? !video.paused && !video.ended : false;
  lastCurrentTime = cur;
  lastDuration = dur;
  lastPlaybackRate = rate;
  lastPaused = paused;
  lastPlaying = playing;
  return {
    currentTime: cur,
    duration: dur,
    playbackRate: rate,
    isPaused: paused,
    isPlaying: playing,
  };
}

function detectOverlayOpenInDom() {
  var doc = getDoc();
  if (!doc) return false;
  if (typeof hasOpenOverlayInDom === "function") {
    return hasOpenOverlayInDom(doc);
  }
  return false;
}

function notifyLegacy(kind, value, previous) {
  var live = legacyListeners[kind];
  var list = live.slice();
  for (var i = 0; i < list.length; i++) {
    if (live.indexOf(list[i]) === -1) continue;
    try {
      list[i](value, previous);
    } catch (e) {
      if (typeof console !== "undefined" && console && console.warn) {
        console.warn("[AxoTube:playerLifecycle] Listener failed:", e);
      }
    }
  }
}

function emitEvent(eventName, payload) {
  var list = busListeners[eventName];
  if (!list || !list.length) return;
  var snapshot = list.slice();
  for (var i = 0; i < snapshot.length; i++) {
    if (list.indexOf(snapshot[i]) === -1) continue;
    try {
      snapshot[i](payload);
    } catch (e) {
      if (typeof console !== "undefined" && console && console.warn) {
        console.warn("[AxoTube:PlayerController] Listener failed for " + eventName + ":", e);
      }
    }
  }
}

function hasAnySubscribers() {
  if (
    legacyListeners.player.length ||
    legacyListeners.video.length ||
    legacyListeners.videoId.length ||
    routeListeners.watchEnter.length ||
    routeListeners.watchLeave.length ||
    routeListeners.videoChange.length
  ) {
    return true;
  }
  for (var key in busListeners) {
    if (Object.prototype.hasOwnProperty.call(busListeners, key) && busListeners[key].length) {
      return true;
    }
  }
  return false;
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
    var m = readVideoMetrics(video);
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
    var m = readVideoMetrics(video);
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
    readVideoMetrics(video);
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
    var m = readVideoMetrics(video);
    emitEvent("timeTick", {
      videoId: currentVideoId,
      video: video,
      currentTime: m.currentTime,
      duration: m.duration,
      playbackRate: m.playbackRate,
    });
  };

  var handleMetadataOrDuration = function () {
    lastTimeTickAt = Date.now();
    var m = readVideoMetrics(video);
    emitEvent("timeTick", {
      videoId: currentVideoId,
      video: video,
      currentTime: m.currentTime,
      duration: m.duration,
      playbackRate: m.playbackRate,
    });
  };

  var handleSeeking = function () {
    var m = readVideoMetrics(video);
    emitEvent("seek", {
      videoId: currentVideoId,
      video: video,
      currentTime: m.currentTime,
      phase: "seeking",
    });
  };

  var handleSeeked = function () {
    var m = readVideoMetrics(video);
    emitEvent("seek", {
      videoId: currentVideoId,
      video: video,
      currentTime: m.currentTime,
      phase: "seeked",
    });
  };

  var handleRateChange = function () {
    var m = readVideoMetrics(video);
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

  readVideoMetrics(video);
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
  var videoId = getPlayerVideoId(player);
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
    readVideoMetrics(video);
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

function onDomMutation() {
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
  if (sharedObserver || typeof MutationObserver !== "function") return;
  var doc = getDoc();
  var root = doc && (doc.body || doc.documentElement);
  if (!root) return;
  try {
    sharedObserver = new MutationObserver(onDomMutation);
    sharedObserver.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style"],
    });
  } catch (e) {
    sharedObserver = null;
  }
}

function detachSharedObserver() {
  if (!sharedObserver) return;
  try {
    sharedObserver.disconnect();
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
  if (win && typeof win.addEventListener === "function") {
    win.addEventListener("hashchange", refreshPlayerLifecycle);
  }
  if (doc && typeof doc.addEventListener === "function") {
    doc.addEventListener("DOMContentLoaded", onDomContentLoaded);
  }
  discoveryTimer = setInterval(refreshPlayerLifecycle, DISCOVERY_INTERVAL_MS);
  attachSharedObserver();
  lastDomOverlayOpen = detectOverlayOpenInDom();
  overlayOpen = lastDomOverlayOpen;
  lastWatchActive = evaluateWatchActive();
  refreshPlayerLifecycle();
}

function stopWatching() {
  if (!watching) return;
  watching = false;
  if (discoveryTimer !== null) {
    clearInterval(discoveryTimer);
    discoveryTimer = null;
  }
  detachSharedObserver();
  detachVideoListeners();
  var win = getWin();
  var doc = getDoc();
  if (win && typeof win.removeEventListener === "function") {
    win.removeEventListener("hashchange", refreshPlayerLifecycle);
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
  if (typeof listener !== "function") {
    throw new TypeError("A lifecycle listener must be a function");
  }
  // Refresh before adding this listener so it receives exactly one initial
  // snapshot, even when discovering a replacement also notifies older clients.
  startWatching();
  refreshPlayerLifecycle();
  legacyListeners[kind].push(listener);
  var value =
    kind === "player" ? currentPlayer : kind === "video" ? currentVideo : currentVideoId;
  try {
    listener(value, null);
  } catch (e) {
    if (typeof console !== "undefined" && console && console.warn) {
      console.warn("[AxoTube:playerLifecycle] Listener failed:", e);
    }
  }

  return function unsubscribe() {
    var index = legacyListeners[kind].indexOf(listener);
    if (index !== -1) legacyListeners[kind].splice(index, 1);
    maybeStopWatching();
  };
}

function watchPlayer(listener) {
  return subscribeLegacy("player", listener);
}
function watchVideo(listener) {
  return subscribeLegacy("video", listener);
}
function watchVideoId(listener) {
  return subscribeLegacy("videoId", listener);
}

function subscribeRoute(kind, cb) {
  if (typeof cb !== "function") {
    throw new TypeError("A route listener must be a function");
  }
  startWatching();
  var list = routeListeners[kind];
  if (list.indexOf(cb) === -1) {
    list.push(cb);
  }
  return function unsubscribe() {
    var idx = list.indexOf(cb);
    if (idx !== -1) list.splice(idx, 1);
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
  var unsub = subscribeRoute("watchEnter", cb);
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
  return subscribeRoute("watchLeave", cb);
}

function onVideoChange(cb) {
  return subscribeRoute("videoChange", cb);
}

function on(eventName, handler) {
  if (!VALID_EVENTS[eventName]) {
    throw new TypeError("Unknown PlayerController event: " + String(eventName));
  }
  if (typeof handler !== "function") {
    throw new TypeError("A PlayerController listener must be a function");
  }
  startWatching();
  if (!busListeners[eventName]) busListeners[eventName] = [];
  if (busListeners[eventName].indexOf(handler) === -1) {
    busListeners[eventName].push(handler);
  }
  return function unsubscribe() {
    off(eventName, handler);
  };
}

function off(eventName, handler) {
  var list = busListeners[eventName];
  if (!list) return;
  var index = list.indexOf(handler);
  if (index !== -1) list.splice(index, 1);
  maybeStopWatching();
}

function getState() {
  var video = currentVideo || getCurrentVideo();
  var player = currentPlayer || getCurrentPlayer();
  var metrics = video
    ? readVideoMetrics(video)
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
  legacyListeners.player.length = 0;
  legacyListeners.video.length = 0;
  legacyListeners.videoId.length = 0;
  routeListeners.watchEnter.length = 0;
  routeListeners.watchLeave.length = 0;
  routeListeners.videoChange.length = 0;
  for (var key in busListeners) {
    if (Object.prototype.hasOwnProperty.call(busListeners, key)) {
      busListeners[key].length = 0;
    }
  }
  stopWatching();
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
  onWatchEnter,
  onWatchLeave,
  onVideoChange,
  refreshPlayerLifecycle,
  watchPlayer,
  watchVideo,
  watchVideoId,
};
