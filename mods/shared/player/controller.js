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

function isLifaAdPlaying(opts) {
  var player = getPlayer(opts);
  if (!player || typeof player.isLifaAdPlaying !== "function") return false;
  try {
    return player.isLifaAdPlaying() === true;
  } catch (e) {
    return false;
  }
}

function isAdPlaying(opts) {
  var player = getPlayer(opts);
  if (!player) return false;
  if (isLifaAdPlaying({ player: player })) return true;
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

function qualityLevelToLabel(level) {
  if (typeof level !== "string" || !level) return null;
  if (Object.prototype.hasOwnProperty.call(QUALITY_LEVEL_LABELS, level)) {
    return QUALITY_LEVEL_LABELS[level];
  }
  if (/^\d{3,4}p/i.test(level)) {
    return String(parseInt(level, 10)) + "p";
  }
  return level;
}

function getPlaybackQuality(opts) {
  var player = getPlayer(opts);
  if (!player || typeof player.getPlaybackQuality !== "function") return null;
  try {
    var q = player.getPlaybackQuality();
    if (typeof q === "string" && q) return q;
  } catch (e) {}
  return null;
}

function getMaxPlaybackQuality(opts) {
  var player = getPlayer(opts);
  if (!player || typeof player.getMaxPlaybackQuality !== "function") return null;
  try {
    var q = player.getMaxPlaybackQuality();
    if (typeof q === "string" && q) return q;
  } catch (e) {}
  return null;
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

// -----------------------------------------------------------------------------
// Live-verified Storyboard API
// -----------------------------------------------------------------------------

function getNumberOfStoryboardLevels(opts) {
  var player = getPlayer(opts);
  if (!player || typeof player.getNumberOfStoryboardLevels !== "function") return 0;
  try {
    var count = player.getNumberOfStoryboardLevels();
    if (typeof count === "number" && isFinite(count) && count > 0) {
      return Math.floor(count);
    }
  } catch (e) {}
  return 0;
}

function normalizeStoryboardLevel(raw, levelIndex) {
  if (!raw || typeof raw !== "object") return null;
  var width = Number(raw.width || raw.tileWidth || 0);
  var height = Number(raw.height || raw.tileHeight || 0);
  var intervalMs = Number(raw.intervalMs || raw.interval || 0);
  var columns = Number(raw.columns || raw.cols || 0);
  var rows = Number(raw.rows || 0);
  var count = Number(raw.count || raw.frameCount || 0);
  if (!(width > 0) && !(height > 0) && !(intervalMs > 0)) return null;
  return {
    index: levelIndex,
    width: width > 0 ? width : 0,
    height: height > 0 ? height : 0,
    intervalMs: intervalMs > 0 ? intervalMs : 0,
    columns: columns > 0 ? columns : 1,
    rows: rows > 0 ? rows : 1,
    count: count > 0 ? Math.floor(count) : 0,
    raw: raw,
  };
}

function getStoryboardLevel(levelIndex, opts) {
  var player = getPlayer(opts);
  if (!player || typeof player.getStoryboardLevel !== "function") return null;
  var idx = Math.floor(Number(levelIndex));
  if (!isFinite(idx) || idx < 0) return null;
  try {
    var raw = player.getStoryboardLevel(idx);
    return normalizeStoryboardLevel(raw, idx);
  } catch (e) {
    return null;
  }
}

function getBestStoryboardLevel(opts) {
  var count = getNumberOfStoryboardLevels(opts);
  if (count <= 0) return null;
  for (var idx = count - 1; idx >= 0; idx--) {
    var lvl = getStoryboardLevel(idx, opts);
    if (lvl && lvl.intervalMs > 0) return lvl;
  }
  for (var fallbackIdx = count - 1; fallbackIdx >= 0; fallbackIdx--) {
    var fallbackLvl = getStoryboardLevel(fallbackIdx, opts);
    if (fallbackLvl) return fallbackLvl;
  }
  return null;
}

function upgradeStoryboardUrl(url, opts) {
  if (typeof url !== "string" || !url) return "";
  var proto = (opts && typeof opts.protocol === "string")
    ? opts.protocol
    : (typeof location !== "undefined" && location && typeof location.protocol === "string" ? location.protocol : "");
  if (proto === "https:" && /^http:\/\/i\d*\.ytimg\.com\//i.test(url)) {
    return "https://" + url.slice(7);
  }
  return url;
}

function getStoryboardFrameAtTime(seconds, opts) {
  var player = getPlayer(opts);
  if (!player || typeof player.getStoryboardFrame !== "function") return null;
  var sec = Number(seconds);
  if (!isFinite(sec)) return null;
  if (sec < 0) sec = 0;

  var level = (opts && opts.level) ? opts.level : getBestStoryboardLevel({ player: player });
  if (!level || !(level.intervalMs > 0)) return null;

  var frameIndex = Math.floor((sec * 1000) / level.intervalMs);
  if (frameIndex < 0) frameIndex = 0;
  if (level.count > 0 && frameIndex >= level.count) {
    frameIndex = level.count - 1;
  }

  var frame = null;
  try {
    frame = player.getStoryboardFrame(frameIndex, level.index);
  } catch (e) {
    return null;
  }
  if (!frame || typeof frame !== "object") return null;

  var rawUrl = typeof frame.url === "string" ? frame.url : "";
  var url = upgradeStoryboardUrl(rawUrl, opts);
  if (!url) return null;

  var columns = Number(frame.columns || frame.cols || level.columns || 1);
  if (!(columns > 0)) columns = 1;
  var rows = Number(frame.rows || level.rows || 1);
  if (!(rows > 0)) rows = 1;

  var column = typeof frame.column === "number" && isFinite(frame.column)
    ? Math.floor(frame.column)
    : (typeof frame.col === "number" && isFinite(frame.col) ? Math.floor(frame.col) : 0);
  if (column < 0) column = 0;
  if (column >= columns) column = columns - 1;
  var row = typeof frame.row === "number" && isFinite(frame.row) ? Math.floor(frame.row) : 0;
  if (row < 0) row = 0;
  if (row >= rows) row = rows - 1;

  var tileWidth = Number(frame.tileWidth || frame.width || level.width || 160);
  if (!(tileWidth > 0)) tileWidth = 160;
  var tileHeight = Number(frame.tileHeight || frame.height || level.height || 90);
  if (!(tileHeight > 0)) tileHeight = 90;

  var width = Number(frame.width || tileWidth);
  if (!(width > 0)) width = tileWidth;
  var height = Number(frame.height || tileHeight);
  if (!(height > 0)) height = tileHeight;

  return {
    url: url,
    column: column,
    columns: columns,
    row: row,
    rows: rows,
    width: width,
    height: height,
    tileWidth: tileWidth,
    tileHeight: tileHeight,
    bgPositionX: -(column * tileWidth),
    bgPositionY: -(row * tileHeight),
    levelIndex: level.index,
    frameIndex: frameIndex,
  };
}

// -----------------------------------------------------------------------------
// Live-verified Audio Track API
// -----------------------------------------------------------------------------

function getAvailableAudioTracks(opts) {
  var player = getPlayer(opts);
  if (!player || typeof player.getAvailableAudioTracks !== "function") return [];
  try {
    var tracks = player.getAvailableAudioTracks();
    return Array.isArray(tracks) ? tracks : [];
  } catch (e) {
    return [];
  }
}

function getAudioTrack(opts) {
  var player = getPlayer(opts);
  if (!player || typeof player.getAudioTrack !== "function") return null;
  try {
    var track = player.getAudioTrack();
    return track && typeof track === "object" ? track : null;
  } catch (e) {
    return null;
  }
}

function setAudioTrack(track, opts) {
  var player = getPlayer(opts);
  if (!player || !track || typeof player.setAudioTrack !== "function") return false;
  try {
    player.setAudioTrack(track);
    return true;
  } catch (e) {
    return false;
  }
}

// -----------------------------------------------------------------------------
// Live-verified Geometry & Player State APIs
// -----------------------------------------------------------------------------

function getVideoContentRect(opts) {
  var player = getPlayer(opts);
  if (player && typeof player.getVideoContentRect === "function") {
    try {
      var rect = player.getVideoContentRect();
      if (rect && typeof rect === "object" && typeof rect.width === "number" && typeof rect.height === "number") {
        return {
          left: typeof rect.left === "number" ? rect.left : 0,
          top: typeof rect.top === "number" ? rect.top : 0,
          width: rect.width,
          height: rect.height,
        };
      }
    } catch (e) {}
  }
  var video = getVideo(opts);
  if (video && typeof video.getBoundingClientRect === "function") {
    try {
      var vRect = video.getBoundingClientRect();
      if (vRect && typeof vRect === "object") {
        return {
          left: typeof vRect.left === "number" ? vRect.left : 0,
          top: typeof vRect.top === "number" ? vRect.top : 0,
          width: typeof vRect.width === "number" ? vRect.width : 0,
          height: typeof vRect.height === "number" ? vRect.height : 0,
        };
      }
    } catch (e2) {}
  }
  return null;
}

function getBandwidthEstimate(opts) {
  var player = getPlayer(opts);
  if (!player || typeof player.getBandwidthEstimate !== "function") return null;
  try {
    var bw = player.getBandwidthEstimate();
    if (typeof bw === "number" && isFinite(bw) && bw >= 0) return bw;
  } catch (e) {}
  return null;
}

function getAccumulatedWatchTime(opts) {
  var player = getPlayer(opts);
  if (!player || typeof player.getAccumulatedWatchTime !== "function") return null;
  try {
    var wt = player.getAccumulatedWatchTime();
    if (typeof wt === "number" && isFinite(wt) && wt >= 0) return wt;
  } catch (e) {}
  return null;
}

function getSubtitlesUserSettings(opts) {
  var player = getPlayer(opts);
  if (!player || typeof player.getSubtitlesUserSettings !== "function") return null;
  try {
    var settings = player.getSubtitlesUserSettings();
    return settings && typeof settings === "object" ? settings : null;
  } catch (e) {
    return null;
  }
}

function updateSubtitlesUserSettings(settings, opts) {
  var player = getPlayer(opts);
  if (!player || !settings || typeof settings !== "object" || typeof player.updateSubtitlesUserSettings !== "function") {
    return false;
  }
  try {
    player.updateSubtitlesUserSettings(settings);
    return true;
  } catch (e) {
    return false;
  }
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
  isLifaAdPlaying,
  isLive,
  isErrorState,
  seekTo,
  seekBy,
  getAvailableQualityData,
  qualityLevelToLabel,
  getPlaybackQuality,
  getMaxPlaybackQuality,
  setQualityRange,
  getNumberOfStoryboardLevels,
  getStoryboardLevel,
  getBestStoryboardLevel,
  getStoryboardFrameAtTime,
  getAvailableAudioTracks,
  getAudioTrack,
  setAudioTrack,
  getVideoContentRect,
  getBandwidthEstimate,
  getAccumulatedWatchTime,
  getSubtitlesUserSettings,
  updateSubtitlesUserSettings,
};
