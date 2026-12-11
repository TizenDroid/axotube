// Centralized SABR/SSDAI-safe Player Controller.
// Prefers YouTube player API methods over raw HTMLVideoElement properties so
// server-side ad insertion (SSDAI) and SABR stream offsets never desync playback.
// Strictly ES5 / Chromium 38-47 safe.
import {
  getCurrentPlayer,
  getCurrentVideo,
  getPlayerVideoId,
} from "./discovery.js";

var QUALITY_LEVEL_LABELS = {
  highres: "4320p",
  hd2160: "2160p",
  hd1440: "1440p",
  hd1080: "1080p",
  hd720: "720p",
  large: "480p",
  medium: "360p",
  small: "240p",
  tiny: "144p",
};

function getPlayer(opts) {
  if (opts && opts.player !== undefined) return opts.player;
  return getCurrentPlayer();
}

function getVideo(opts) {
  if (opts && opts.video !== undefined) return opts.video;
  return getCurrentVideo();
}

function getVideoId(opts) {
  var player = getPlayer(opts);
  return getPlayerVideoId(player);
}

function getCurrentTime(opts) {
  var player = getPlayer(opts);
  if (player && typeof player.getCurrentTime === "function") {
    try {
      var pt = player.getCurrentTime();
      if (typeof pt === "number" && isFinite(pt)) return pt;
    } catch (e) {}
  }
  var video = getVideo(opts);
  if (video && typeof video.currentTime === "number" && isFinite(video.currentTime)) {
    return video.currentTime;
  }
  return 0;
}

function getDuration(opts) {
  var player = getPlayer(opts);
  if (player && typeof player.getDuration === "function") {
    try {
      var pd = player.getDuration();
      if (typeof pd === "number" && isFinite(pd) && pd > 0) return pd;
    } catch (e) {}
  }
  var video = getVideo(opts);
  if (video && typeof video.duration === "number" && isFinite(video.duration) && video.duration > 0) {
    return video.duration;
  }
  return 0;
}

function getPlaybackRate(opts) {
  var player = getPlayer(opts);
  if (player && typeof player.getPlaybackRate === "function") {
    try {
      var pr = player.getPlaybackRate();
      if (typeof pr === "number" && isFinite(pr) && pr > 0) return pr;
    } catch (e) {}
  }
  var video = getVideo(opts);
  if (video && typeof video.playbackRate === "number" && isFinite(video.playbackRate) && video.playbackRate > 0) {
    return video.playbackRate;
  }
  return 1;
}

function getPlayerState(opts) {
  var player = getPlayer(opts);
  if (player && typeof player.getPlayerState === "function") {
    try {
      var state = player.getPlayerState();
      if (typeof state === "number" && isFinite(state)) return state;
    } catch (e) {}
  }
  return null;
}

function getPlayerStateObject(opts) {
  var player = getPlayer(opts);
  if (player && typeof player.getPlayerStateObject === "function") {
    try {
      var obj = player.getPlayerStateObject();
      if (obj && typeof obj === "object") return obj;
    } catch (e) {}
  }
  return null;
}

function isAdPlaying(opts) {
  var player = getPlayer(opts);
  if (!player) return false;
  try {
    if (typeof player.getAdState === "function" && player.getAdState() === 1) {
      return true;
    }
  } catch (e) {}
  try {
    var data = typeof player.getVideoData === "function" ? player.getVideoData() : null;
    if (data && data.isAd) return true;
  } catch (e) {}
  return false;
}

function isLive(opts) {
  var player = getPlayer(opts);
  if (!player || typeof player.getVideoData !== "function") return false;
  try {
    var data = player.getVideoData();
    return !!(data && data.isLive);
  } catch (e) {
    return false;
  }
}

function isErrorState(opts) {
  var st = getPlayerStateObject(opts);
  return !!(st && st.isError);
}

function seekTo(targetSeconds, opts) {
  var o = opts || {};
  var target = Number(targetSeconds);
  if (!isFinite(target)) return false;
  if (target < 0) target = 0;

  if (o.clampToDuration !== false) {
    var dur = getDuration(o);
    if (dur > 0 && target > dur - 0.1) {
      target = Math.max(0, dur - 0.1);
    }
  }

  var player = getPlayer(o);
  if (player && typeof player.seekTo === "function") {
    try {
      player.seekTo(target, o.allowSeekAhead !== false);
      return true;
    } catch (e) {}
  }

  if (o.allowRawFallback === false) return false;

  var video = getVideo(o);
  if (!video) return false;
  try {
    video.currentTime = target;
    return true;
  } catch (e) {
    return false;
  }
}

function seekBy(deltaSeconds, opts) {
  var delta = Number(deltaSeconds);
  if (!isFinite(delta)) return false;
  return seekTo(getCurrentTime(opts) + delta, opts);
}

function getAvailableQualityData(opts) {
  var player = getPlayer(opts);
  if (!player) return [];
  if (typeof player.getAvailableQualityData === "function") {
    try {
      var data = player.getAvailableQualityData();
      if (Array.isArray(data) && data.length > 0) return data;
    } catch (e) {}
  }
  if (typeof player.getAvailableQualityLevels === "function") {
    try {
      var levels = player.getAvailableQualityLevels();
      if (Array.isArray(levels) && levels.length > 0) {
        var mapped = [];
        for (var i = 0; i < levels.length; i++) {
          var lvl = levels[i];
          if (typeof lvl !== "string" || !lvl || lvl === "auto") continue;
          mapped.push({
            quality: lvl,
            qualityLabel: QUALITY_LEVEL_LABELS[lvl] || lvl,
          });
        }
        return mapped;
      }
    } catch (e) {}
  }
  return [];
}

function setQualityRange(minQ, maxQ, opts) {
  var player = getPlayer(opts);
  if (!player) return false;
  var upper = maxQ !== undefined ? maxQ : minQ;
  if (typeof player.setPlaybackQualityRange === "function") {
    try {
      player.setPlaybackQualityRange(minQ, upper);
      return true;
    } catch (e) {}
  }
  if (typeof player.setPlaybackQuality === "function") {
    try {
      player.setPlaybackQuality(minQ);
      return true;
    } catch (e) {}
  }
  return false;
}

export {
  getPlayer,
  getVideo,
  getVideoId,
  getCurrentTime,
  getDuration,
  getPlaybackRate,
  getPlayerState,
  getPlayerStateObject,
  isAdPlaying,
  isLive,
  isErrorState,
  seekTo,
  seekBy,
  getAvailableQualityData,
  setQualityRange,
};
