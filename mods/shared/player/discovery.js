// Player and video element discovery helpers for playerLifecycle.
// Strictly ES5 / Chromium 38-47 safe.
import { queryOne, hasOpenOverlayInDom, isWatchPageActive, isInlinePreviewVideo } from "../ytSelectors.js";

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

function getCurrentVideo() {
  var doc = getDoc();
  if (!doc) return null;
  if (typeof doc.querySelectorAll === "function") {
    try {
      var list = doc.querySelectorAll("video");
      if (list && list.length) {
        for (var i = 0; i < list.length; i++) {
          if (list[i] && !(typeof isInlinePreviewVideo === "function" && isInlinePreviewVideo(list[i]))) {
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
  if (video && (typeof isInlinePreviewVideo === "function" && isInlinePreviewVideo(video))) return null;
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

function getCurrentVideoId(playerOverride) {
  var player = playerOverride || getCurrentPlayer();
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


function safeNumber(value, fallback) {
  return typeof value === "number" && isFinite(value) ? value : fallback;
}

function readVideoMetrics(video, prev) {
  var cur = video ? safeNumber(video.currentTime, prev ? prev.currentTime : 0) : 0;
  var dur = video && safeNumber(video.duration, 0) > 0 ? video.duration : 0;
  var rate = video && safeNumber(video.playbackRate, 0) > 0 ? video.playbackRate : 1;
  var paused = video ? !!(video.paused || video.ended) : true;
  var playing = video ? !video.paused && !video.ended : false;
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


export {
  getDoc,
  getWin,
  getCurrentPlayer,
  isInlinePreviewVideo,
  getCurrentVideo,
  getPlayerVideoId,
  getCurrentVideoId,
  evaluateWatchActive,
  safeNumber,
  readVideoMetrics,
  detectOverlayOpenInDom,
};
