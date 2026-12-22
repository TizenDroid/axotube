import { configRead } from "../config.js";
import { isAiSuperResolutionFormat } from "../shared/xtagsDecoder.js";

// Keeps only the preferred video codec in adaptive formats when one is available.
// Audio formats are always kept. Handles nested playerResponse.streamingData and
// preserves SABR-compatible formats unless codec preference explicitly blocks them.
// In "resolution" priority mode, filtering is applied per height tier so higher
// resolutions (e.g. 1080p/4K VP9/AV1) are preserved when the preferred codec is
// unavailable at that height. Strictly ES5 safe.
var KNOWN_VIDEO_CODEC_MARKERS = ["avc1", "vp9", "vp09", "av01", "hev1", "hvc1"];

function isAudioMime(mimeType) {
  return !!(mimeType && typeof mimeType === "string" && mimeType.toLowerCase().indexOf("audio/") === 0);
}

function matchesPreferredCodec(mimeType, preferredCodec) {
  if (!mimeType || typeof mimeType !== "string") return false;
  var lower = mimeType.toLowerCase();
  var pref = String(preferredCodec || "").toLowerCase();
  if (pref === "vp9" || pref === "vp09") {
    return lower.indexOf("vp9") !== -1 || lower.indexOf("vp09") !== -1;
  }
  return lower.indexOf(pref) !== -1;
}

function isExplicitlyBlockedVideoCodec(mimeType, preferredCodec) {
  if (!mimeType || typeof mimeType !== "string") return false;
  var lower = mimeType.toLowerCase();
  if (lower.indexOf("audio/") === 0) return false;
  if (matchesPreferredCodec(lower, preferredCodec)) return false;
  for (var i = 0; i < KNOWN_VIDEO_CODEC_MARKERS.length; i++) {
    if (lower.indexOf(KNOWN_VIDEO_CODEC_MARKERS[i]) !== -1) {
      return true;
    }
  }
  return false;
}

function getFormatHeight(format) {
  if (!format || typeof format !== "object") return 0;
  if (typeof format.height === "number" && isFinite(format.height) && format.height > 0) {
    return Math.floor(format.height);
  }
  if (typeof format.qualityLabel === "string") {
    var m = /^(\d{3,4})p/i.exec(format.qualityLabel.trim());
    if (m) return parseInt(m[1], 10);
  }
  return 0;
}

function getCanPlayTypeChecker() {
  if (typeof document === "undefined" || !document) return null;
  try {
    var video =
      typeof document.querySelector === "function"
        ? document.querySelector("video")
        : null;
    if (!video && typeof document.createElement === "function") {
      video = document.createElement("video");
    }
    if (video && typeof video.canPlayType === "function") {
      return function (mimeType) {
        try {
          return video.canPlayType(mimeType);
        } catch (e) {
          return "";
        }
      };
    }
  } catch (e) {}
  return null;
}

function shouldBlockAiSuperResolution(opts) {
  if (opts && typeof opts.blockAiSuperResolution === "boolean") {
    return opts.blockAiSuperResolution;
  }
  if (typeof configRead === "function") {
    try {
      return configRead("blockAiSuperResolution") === true;
    } catch (e) {}
  }
  return false;
}

function stripAiSuperResolution(streamingData) {
  if (!streamingData || !Array.isArray(streamingData.adaptiveFormats)) return;
  var formats = streamingData.adaptiveFormats;
  var nonUpscaledVideoCount = 0;
  var hasUpscaledVideo = false;
  var i;
  for (i = 0; i < formats.length; i++) {
    var fmt = formats[i];
    if (!fmt || isAudioMime(fmt.mimeType)) continue;
    if (typeof isAiSuperResolutionFormat === "function" && isAiSuperResolutionFormat(fmt)) {
      hasUpscaledVideo = true;
    } else {
      nonUpscaledVideoCount++;
    }
  }
  if (!hasUpscaledVideo || nonUpscaledVideoCount === 0) return;

  streamingData.adaptiveFormats = formats.filter(function (format) {
    if (!format) return false;
    if (isAudioMime(format.mimeType)) return true;
    return !(typeof isAiSuperResolutionFormat === "function" && isAiSuperResolutionFormat(format));
  });
}

function filterStreamingData(streamingData, preferredCodec, codecPriority, opts) {
  if (!streamingData || !Array.isArray(streamingData.adaptiveFormats)) return;

  if (shouldBlockAiSuperResolution(opts)) {
    stripAiSuperResolution(streamingData);
  }

  if (!preferredCodec || preferredCodec === "any") return;

  var formats = streamingData.adaptiveFormats;
  var hasPreferredCodec = false;
  var hasPlayablePreferred = false;
  var canPlayType = getCanPlayTypeChecker();
  var heightsWithPreferred = {};
  var i;
  for (i = 0; i < formats.length; i++) {
    var fmt = formats[i];
    if (fmt && matchesPreferredCodec(fmt.mimeType, preferredCodec)) {
      hasPreferredCodec = true;
      var h = getFormatHeight(fmt);
      if (h > 0) heightsWithPreferred[h] = true;
      if (canPlayType) {
        if (canPlayType(fmt.mimeType) !== "") {
          hasPlayablePreferred = true;
        }
      } else {
        hasPlayablePreferred = true;
      }
    }
  }
  if (!hasPreferredCodec) return;
  // Black-screen guard: if the TV engine reports none of the preferred formats
  // are playable, leave adaptiveFormats untouched.
  if (canPlayType && !hasPlayablePreferred) return;

  if (codecPriority === "resolution") {
    streamingData.adaptiveFormats = formats.filter(function (format) {
      if (!format) return false;
      if (format.mimeType && format.mimeType.indexOf("audio/") === 0) return true;
      var height = getFormatHeight(format);
      if (height > 0 && heightsWithPreferred[height]) {
        return matchesPreferredCodec(format.mimeType, preferredCodec);
      }
      return true;
    });
    return;
  }

  var isSabr = typeof streamingData.serverAbrStreamingUrl === "string" && streamingData.serverAbrStreamingUrl.length > 0;
  streamingData.adaptiveFormats = formats.filter(function (format) {
    if (!format) return false;
    if (format.mimeType && format.mimeType.indexOf("audio/") === 0) return true;
    if (isSabr) {
      return !isExplicitlyBlockedVideoCodec(format.mimeType, preferredCodec);
    }
    return matchesPreferredCodec(format.mimeType, preferredCodec);
  });
}

export function applyStreamFormatFilter(r, preferredCodec, codecPriority, opts) {
  if (!r || typeof r !== "object") return;
  var blockAi = shouldBlockAiSuperResolution(opts);
  if ((!preferredCodec || preferredCodec === "any") && !blockAi) return;
  if (r.streamingData) {
    filterStreamingData(r.streamingData, preferredCodec, codecPriority, opts);
  }
  if (r.playerResponse && r.playerResponse.streamingData) {
    filterStreamingData(r.playerResponse.streamingData, preferredCodec, codecPriority, opts);
  }
}
