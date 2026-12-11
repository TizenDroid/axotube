// Player and video element discovery helpers for playerLifecycle.
// Strictly ES5 / Chromium 38-47 safe.
import { queryOne, hasOpenOverlayInDom, isWatchPageActive, isInlinePreviewVideo } from "../ytSelectors.js";

function getDoc() {
  return typeof document !== "undefined" ? document : null;
}

function getWin() {
  return typeof window !== "undefined" ? window : null;
}

var PLAYER_SEEK_SELECTORS = ["#movie_player", ".html5-video-player", "ytlr-player", "#ytlr-player__player-container-player"];

function findSeekablePlayer(doc) {
  if (!doc) return null;
  var i, j, list, el;
  if (typeof doc.getElementById === "function") {
    try {
      el = doc.getElementById("movie_player");
      if (el && typeof el.seekTo === "function") return el;
    } catch (e) {}
  }
  for (i = 0; i < PLAYER_SEEK_SELECTORS.length; i++) {
    try {
      if (typeof doc.querySelectorAll === "function") {
        list = doc.querySelectorAll(PLAYER_SEEK_SELECTORS[i]);
        for (j = 0; list && j < list.length; j++) {
          if (list[j] && typeof list[j].seekTo === "function") return list[j];
        }
      } else if (typeof doc.querySelector === "function") {
        el = doc.querySelector(PLAYER_SEEK_SELECTORS[i]);
        if (el && typeof el.seekTo === "function") return el;
      }
    } catch (e) {}
  }
  return null;
}

function getCurrentPlayer() {
  var doc = getDoc();
  if (!doc) return null;
  var seekable = findSeekablePlayer(doc);
  if (seekable) return seekable;
  if (typeof queryOne === "function") {
    return queryOne("player", doc);
  }
  if (typeof doc.querySelector !== "function") return null;
  try {
    return doc.querySelector("#movie_player") || doc.querySelector(".html5-video-player") || doc.querySelector("ytlr-player");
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

function readVideoMetrics(video, prev, player) {
  var cur = null;
  var dur = null;
  var rate = null;

  if (player) {
    if (typeof player.getCurrentTime === "function") {
      try {
        var pt = player.getCurrentTime();
        if (typeof pt === "number" && isFinite(pt)) cur = pt;
      } catch (e) {}
    }
    if (typeof player.getDuration === "function") {
      try {
        var pd = player.getDuration();
        if (typeof pd === "number" && isFinite(pd) && pd > 0) dur = pd;
      } catch (e) {}
    }
    if (typeof player.getPlaybackRate === "function") {
      try {
        var pr = player.getPlaybackRate();
        if (typeof pr === "number" && isFinite(pr) && pr > 0) rate = pr;
      } catch (e) {}
    }
  }

  if (cur === null) {
    cur = video ? safeNumber(video.currentTime, prev ? prev.currentTime : 0) : 0;
  }
  if (dur === null) {
    dur = video && safeNumber(video.duration, 0) > 0 ? video.duration : 0;
  }
  if (rate === null) {
    rate = video && safeNumber(video.playbackRate, 0) > 0 ? video.playbackRate : 1;
  }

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
