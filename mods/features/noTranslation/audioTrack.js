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

export function isOriginalAudioTrack(track) {
  if (!track || typeof track !== "object") return false;
  if (getTrackField(track, "isOriginal") === true) return true;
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
  if (getTrackField(track, "isAutoDubbed") === true) return true;
  var audioTrackId = String(getTrackField(track, "audioTrackId") || "").toLowerCase();
  if (/\.10$/.test(audioTrackId) || audioTrackId.indexOf("dub") !== -1 || audioTrackId.indexOf("auto") !== -1) {
    return true;
  }
  var displayName = String(getTrackField(track, "displayName") || "").toLowerCase();
  var name = String(getTrackField(track, "name") || "").toLowerCase();
  var combined = displayName + " " + name;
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
  for (var i = 0; i < tracks.length; i++) {
    if (isOriginalAudioTrack(tracks[i])) return tracks[i];
  }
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
