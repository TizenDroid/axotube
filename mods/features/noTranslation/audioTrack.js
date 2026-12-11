// Original audio track detection and switching for Disable Forced Translations.
// Strictly ES5 / Chromium 38-47 safe.
import { configRead } from "../../config.js";
import { getCurrentPlayer, getPlayerVideoId } from "../../shared/playerLifecycle.js";
import { isWatchPageActive } from "../../shared/ytSelectors.js";
import { hasSwitchedAudio, markSwitchedAudio } from "./cache.js";

function getTrackField(track, key) {
  if (!track || typeof track !== "object") return undefined;
  if (track[key] !== undefined && track[key] !== null) return track[key];
  if (track.captionTrack && typeof track.captionTrack === "object") {
    if (track.captionTrack[key] !== undefined && track.captionTrack[key] !== null) {
      return track.captionTrack[key];
    }
  }
  return undefined;
}

function getLanguageInfo(track) {
  if (!track || typeof track !== "object") return null;
  if (typeof track.getLanguageInfo === "function") {
    try {
      var info = track.getLanguageInfo();
      if (info && typeof info === "object") return info;
    } catch (e) {}
  }
  return null;
}

function readLangInfoField(info, methodName, propName) {
  if (!info || typeof info !== "object") return undefined;
  if (typeof info[methodName] === "function") {
    try {
      return info[methodName]();
    } catch (e) {}
  }
  if (propName && info[propName] !== undefined && info[propName] !== null) {
    return info[propName];
  }
  return undefined;
}

function getTrackStringName(track) {
  if (!track || typeof track !== "object") return "";
  if (typeof track.toString === "function" && track.toString !== Object.prototype.toString) {
    try {
      var str = track.toString();
      if (typeof str === "string" && str !== "[object Object]") return str;
    } catch (e) {}
  }
  return "";
}

function hasAutoDubbedFlag(track, langInfo) {
  if (track && typeof track.isAutoDubbed === "function") {
    try {
      if (track.isAutoDubbed()) return true;
    } catch (e) {}
  } else if (getTrackField(track, "isAutoDubbed") === true) {
    return true;
  }
  var infoAuto = readLangInfoField(langInfo, "getIsAutoDubbed", "isAutoDubbed");
  if (infoAuto === true) return true;
  return false;
}

function isDefaultAudioTrack(track, langInfo) {
  var infoDefault = readLangInfoField(langInfo, "getIsDefault", "isDefault");
  if (infoDefault === true) return true;
  if (getTrackField(track, "isDefault") === true) return true;
  return false;
}

export function isOriginalAudioTrack(track) {
  if (!track || typeof track !== "object") return false;
  if (getTrackField(track, "isOriginal") === true) return true;
  var langInfo = getLanguageInfo(track);
  var infoId = String(readLangInfoField(langInfo, "getId", "id") || "");
  if (infoId) {
    if (/\.4$/.test(infoId) || infoId.toLowerCase().indexOf("original") !== -1) {
      return true;
    }
  }
  var infoName = String(readLangInfoField(langInfo, "getName", "name") || "").toLowerCase();
  if (infoName.indexOf("original") !== -1) return true;
  var strName = getTrackStringName(track).toLowerCase();
  if (strName.indexOf("original") !== -1) return true;
  var audioTrackId = String(getTrackField(track, "audioTrackId") || "");
  if (audioTrackId) {
    if (/\.4$/.test(audioTrackId) || audioTrackId.toLowerCase().indexOf("original") !== -1) {
      return true;
    }
  }
  var displayName = String(getTrackField(track, "displayName") || "").toLowerCase();
  if (displayName.indexOf("original") !== -1) return true;
  var name = String(getTrackField(track, "name") || "").toLowerCase();
  if (name.indexOf("original") !== -1) return true;
  var id = String(getTrackField(track, "id") || "").toLowerCase();
  if (id.indexOf("original") !== -1 || /\.4$/.test(id)) return true;
  var xtags = String(getTrackField(track, "xtags") || "").toLowerCase();
  if (xtags.indexOf("acont=original") !== -1) return true;
  return false;
}

export function isAutoDubbedAudioTrack(track) {
  if (!track || typeof track !== "object") return false;
  if (isOriginalAudioTrack(track)) return false;
  var langInfo = getLanguageInfo(track);
  if (hasAutoDubbedFlag(track, langInfo)) return true;
  var infoId = String(readLangInfoField(langInfo, "getId", "id") || "").toLowerCase();
  if (/\.10$/.test(infoId) || infoId.indexOf("dub") !== -1 || infoId.indexOf("auto") !== -1) {
    return true;
  }
  var audioTrackId = String(getTrackField(track, "audioTrackId") || "").toLowerCase();
  if (/\.10$/.test(audioTrackId) || audioTrackId.indexOf("dub") !== -1 || audioTrackId.indexOf("auto") !== -1) {
    return true;
  }
  var id = String(getTrackField(track, "id") || "").toLowerCase();
  if (/\.10$/.test(id) || id.indexOf("dub") !== -1) {
    return true;
  }
  var infoName = String(readLangInfoField(langInfo, "getName", "name") || "").toLowerCase();
  var strName = getTrackStringName(track).toLowerCase();
  var displayName = String(getTrackField(track, "displayName") || "").toLowerCase();
  var name = String(getTrackField(track, "name") || "").toLowerCase();
  var combined = infoName + " " + strName + " " + displayName + " " + name;
  if (
    combined.indexOf("auto-dubbed") !== -1 ||
    combined.indexOf("auto dubbed") !== -1 ||
    combined.indexOf("dubbed") !== -1 ||
    combined.indexOf("translated") !== -1
  ) {
    return true;
  }
  var xtags = String(getTrackField(track, "xtags") || "").toLowerCase();
  if (xtags.indexOf("acont=dubbed") !== -1) return true;
  return false;
}

export function selectOriginalAudioTrack(tracks) {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  var hasDubbed = false;
  var defaultNonDubbed = null;
  for (var i = 0; i < tracks.length; i++) {
    var t = tracks[i];
    if (isOriginalAudioTrack(t)) return t;
    if (isAutoDubbedAudioTrack(t)) {
      hasDubbed = true;
    } else if (!defaultNonDubbed && isDefaultAudioTrack(t, getLanguageInfo(t))) {
      defaultNonDubbed = t;
    }
  }
  if (hasDubbed && defaultNonDubbed) return defaultNonDubbed;
  return null;
}

export function applyOriginalAudioTrack(playerOverride, videoIdOverride, opts) {
  var options = opts || {};
  var readCfg = typeof options.configRead === "function" ? options.configRead : configRead;
  if (!readCfg("enableNoTranslationAudio")) return false;
  if (!options.skipWatchCheck) {
    var win = options.window !== undefined ? options.window : typeof window !== "undefined" ? window : null;
    var doc = options.document !== undefined ? options.document : typeof document !== "undefined" ? document : null;
    if (typeof isWatchPageActive === "function" && !isWatchPageActive(win, doc)) {
      return false;
    }
  }
  var player = playerOverride || getCurrentPlayer();
  if (!player || typeof player.getAvailableAudioTracks !== "function" || typeof player.setAudioTrack !== "function") {
    return false;
  }
  var videoId = videoIdOverride || getPlayerVideoId(player);
  if (!videoId) return false;
  if (!options.force && hasSwitchedAudio(videoId)) return false;

  var tracks = null;
  try {
    tracks = player.getAvailableAudioTracks();
  } catch (e) {
    return false;
  }
  if (!Array.isArray(tracks) || tracks.length === 0) return false;

  var originalTrack = selectOriginalAudioTrack(tracks);
  if (!originalTrack) return false;

  var activeTrack = null;
  if (typeof player.getAudioTrack === "function") {
    try {
      activeTrack = player.getAudioTrack();
    } catch (e) {
      activeTrack = null;
    }
  }
  if (activeTrack && isOriginalAudioTrack(activeTrack)) {
    markSwitchedAudio(videoId);
    return false;
  }
  var shouldSwitch = !activeTrack || isAutoDubbedAudioTrack(activeTrack) || !isOriginalAudioTrack(activeTrack);
  if (!shouldSwitch) return false;

  try {
    player.setAudioTrack(originalTrack);
    markSwitchedAudio(videoId);
    return true;
  } catch (e) {
    return false;
  }
}
