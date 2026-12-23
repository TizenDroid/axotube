import { configRead } from "../config.js";
import { isAiSuperResolutionFormat, isVoiceBoostFormat } from "../shared/xtagsDecoder.js";

// Filters streamingData.adaptiveFormats before stream init:
// 1. Optional AI Super-Resolution stripping (blockAiSuperResolution)
// 2. Opt-in 30fps cap (cap30fps, default false — never a hard cap)
// 3. Preferred video codec filtering with resolution/codec priority and black-screen guard
// 4. Pre-stream quality lock (preferredVideoQuality, nearest <= target height, skipping hover previews and SABR)
// 5. Proper 5.1 Dolby passthrough (preferDolby51Passthrough: prioritize ac-3 itag 380 / ec-3 itag 328
//    over non-Dolby 5.1 tracks that Samsung TVs flatten to stereo over HDMI-ARC/optical)
// 6. Opt-in Voice Boost (vb=1 / isVb) audio blocking with silence guard
// Strictly ES5 safe.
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
  if (lower.indexOf("audio/") === 0 || matchesPreferredCodec(lower, preferredCodec)) return false;
  for (var i = 0; i < KNOWN_VIDEO_CODEC_MARKERS.length; i++) {
    if (lower.indexOf(KNOWN_VIDEO_CODEC_MARKERS[i]) !== -1) return true;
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

function getFormatFps(format) {
  if (!format || typeof format !== "object") return 0;
  if (typeof format.fps === "number" && isFinite(format.fps) && format.fps > 0) {
    return Math.floor(format.fps);
  }
  if (typeof format.qualityLabel === "string") {
    var m = /^\d{3,4}p(\d{2,3})/i.exec(format.qualityLabel.trim());
    if (m) return parseInt(m[1], 10);
  }
  return 0;
}

function parseTargetQualityHeight(quality) {
  if (!quality || typeof quality !== "string") return 0;
  var clean = quality.trim().toLowerCase();
  if (!clean || clean === "auto") return 0;
  var m = /^(\d{3,4})p?$/.exec(clean);
  if (!m) return 0;
  var h = parseInt(m[1], 10);
  return isFinite(h) && h >= 144 && h <= 4320 ? h : 0;
}

function getCanPlayTypeChecker(opts) {
  if (opts && typeof opts.canPlayType === "function") return opts.canPlayType;
  if (typeof document === "undefined" || !document) return null;
  try {
    var video =
      typeof document.querySelector === "function" ? document.querySelector("video") : null;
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

function optVal(opts, key, type, defVal) {
  if (opts && typeof opts[key] === type) return opts[key];
  if (typeof configRead === "function") {
    try {
      var val = configRead(key);
      if (typeof val === type) return val;
    } catch (e) {}
  }
  return defVal;
}

function isDolby51AudioFormat(format) {
  if (!format || typeof format !== "object" || !isAudioMime(format.mimeType)) return false;
  var itag = Number(format.itag);
  if (itag === 380 || itag === 328) return true;
  if (!/e?ac-?3/i.test(String(format.mimeType || ""))) return false;
  var ch = Number(format.audioChannels);
  return !isFinite(ch) || ch === 0 || ch >= 6;
}

function isNonDolby51AudioFormat(format) {
  if (!format || typeof format !== "object" || !isAudioMime(format.mimeType) || isDolby51AudioFormat(format)) {
    return false;
  }
  var ch = Number(format.audioChannels);
  return isFinite(ch) && ch >= 6;
}

function stripAiSuperResolution(streamingData) {
  var formats = streamingData.adaptiveFormats;
  var nonUpscaled = 0;
  var hasUpscaled = false;
  for (var i = 0; i < formats.length; i++) {
    var fmt = formats[i];
    if (!fmt || isAudioMime(fmt.mimeType)) continue;
    if (isAiSuperResolutionFormat(fmt)) hasUpscaled = true;
    else nonUpscaled++;
  }
  if (!hasUpscaled || nonUpscaled === 0) return;
  streamingData.adaptiveFormats = formats.filter(function (format) {
    return !!format && (isAudioMime(format.mimeType) || !isAiSuperResolutionFormat(format));
  });
}

function applyOptIn30fpsCap(streamingData) {
  var formats = streamingData.adaptiveFormats;
  var hasLow = false;
  var hasHigh = false;
  for (var i = 0; i < formats.length; i++) {
    var fmt = formats[i];
    if (!fmt || isAudioMime(fmt.mimeType)) continue;
    if (getFormatFps(fmt) > 30) hasHigh = true;
    else hasLow = true;
  }
  if (!hasHigh || !hasLow) return;
  streamingData.adaptiveFormats = formats.filter(function (format) {
    return !!format && (isAudioMime(format.mimeType) || getFormatFps(format) <= 30);
  });
}

function applyPreStreamQualityLock(streamingData, targetHeight, canPlayType) {
  var formats = streamingData.adaptiveFormats;
  var bestBelow = 0;
  var lowestAbove = 0;
  for (var i = 0; i < formats.length; i++) {
    var fmt = formats[i];
    if (!fmt || isAudioMime(fmt.mimeType)) continue;
    var h = getFormatHeight(fmt);
    if (h <= 0 || (canPlayType && fmt.mimeType && canPlayType(fmt.mimeType) === "")) continue;
    if (h <= targetHeight) {
      if (h > bestBelow) bestBelow = h;
    } else if (lowestAbove === 0 || h < lowestAbove) {
      lowestAbove = h;
    }
  }
  var locked = bestBelow > 0 ? bestBelow : lowestAbove;
  if (locked <= 0) return;
  streamingData.adaptiveFormats = formats.filter(function (format) {
    return !!format && (isAudioMime(format.mimeType) || getFormatHeight(format) === locked);
  });
}

function applyDolby51Passthrough(streamingData, canPlayType) {
  var formats = streamingData.adaptiveFormats;
  var hasPlayableDolby = false;
  var hasNonDolby = false;
  var i;
  for (i = 0; i < formats.length; i++) {
    var fmt = formats[i];
    if (!fmt || !isAudioMime(fmt.mimeType)) continue;
    if (isDolby51AudioFormat(fmt)) {
      if (!canPlayType || !fmt.mimeType || canPlayType(fmt.mimeType) !== "") hasPlayableDolby = true;
    } else if (isNonDolby51AudioFormat(fmt)) {
      hasNonDolby = true;
    }
  }
  if (!hasPlayableDolby) return;

  var ec3 = [];
  var ac3 = [];
  var otherAudio = [];
  var videos = [];
  for (i = 0; i < formats.length; i++) {
    var item = formats[i];
    if (!item) continue;
    if (!isAudioMime(item.mimeType)) {
      videos.push(item);
    } else if (hasNonDolby && isNonDolby51AudioFormat(item)) {
      continue;
    } else if (isDolby51AudioFormat(item)) {
      if (Number(item.itag) === 328 || /eac-?3|ec-3/i.test(String(item.mimeType || ""))) ec3.push(item);
      else ac3.push(item);
    } else {
      otherAudio.push(item);
    }
  }
  streamingData.adaptiveFormats = videos.concat(ec3, ac3, otherAudio);
}

function applyVoiceBoostBlock(streamingData) {
  var formats = streamingData.adaptiveFormats;
  var hasVb = false;
  var nonVb = 0;
  for (var i = 0; i < formats.length; i++) {
    var fmt = formats[i];
    if (!fmt || !isAudioMime(fmt.mimeType)) continue;
    if (isVoiceBoostFormat(fmt)) hasVb = true;
    else nonVb++;
  }
  if (!hasVb || nonVb === 0) return;
  streamingData.adaptiveFormats = formats.filter(function (format) {
    return !!format && (!isAudioMime(format.mimeType) || !isVoiceBoostFormat(format));
  });
}

function isSabrStreamingData(streamingData) {
  return !!(
    streamingData &&
    typeof streamingData.serverAbrStreamingUrl === "string" &&
    streamingData.serverAbrStreamingUrl.length > 0
  );
}

function consumeForcedProgressiveFallback() {
  var win = typeof window !== "undefined" ? window : null;
  if (!win) return false;
  var forced = false;
  if (win.__AXOTUBE_SABR_FORCE_ITAG__ === 18) {
    win.__AXOTUBE_SABR_FORCE_ITAG__ = null;
    forced = true;
  }
  try {
    if (win.sessionStorage && typeof win.sessionStorage.getItem === "function") {
      var raw = win.sessionStorage.getItem("axotube_sabr_force_itag18");
      if (raw) {
        win.sessionStorage.removeItem("axotube_sabr_force_itag18");
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed.ts === "number" && Date.now() - parsed.ts <= 60000) {
          forced = true;
        }
      }
    }
  } catch (e) {}
  return forced;
}

function filterStreamingData(streamingData, preferredCodec, codecPriority, f) {
  if (!streamingData || !Array.isArray(streamingData.adaptiveFormats)) return;
  if (consumeForcedProgressiveFallback() && Array.isArray(streamingData.formats)) {
    var itag18 = streamingData.formats.filter(function (fmt) {
      return fmt && Number(fmt.itag) === 18;
    });
    if (itag18.length > 0) {
      streamingData.formats = itag18;
      streamingData.adaptiveFormats = [];
      delete streamingData.serverAbrStreamingUrl;
      return;
    }
  }
  var isSabr = isSabrStreamingData(streamingData);
  if (f.blockAi) stripAiSuperResolution(streamingData);
  if (f.cap30) applyOptIn30fpsCap(streamingData);

  if (preferredCodec && preferredCodec !== "any") {
    var formats = streamingData.adaptiveFormats;
    var hasPref = false;
    var hasPlayable = false;
    var heights = {};
    for (var i = 0; i < formats.length; i++) {
      var fmt = formats[i];
      if (fmt && matchesPreferredCodec(fmt.mimeType, preferredCodec)) {
        hasPref = true;
        var h = getFormatHeight(fmt);
        if (h > 0) heights[h] = true;
        if (!f.canPlayType || f.canPlayType(fmt.mimeType) !== "") hasPlayable = true;
      }
    }
    if (hasPref && (!f.canPlayType || hasPlayable)) {
      if (codecPriority === "resolution") {
        streamingData.adaptiveFormats = formats.filter(function (format) {
          if (!format) return false;
          if (isAudioMime(format.mimeType)) return true;
          var height = getFormatHeight(format);
          return !(height > 0 && heights[height]) || matchesPreferredCodec(format.mimeType, preferredCodec);
        });
      } else {
        streamingData.adaptiveFormats = formats.filter(function (format) {
          if (!format) return false;
          if (isAudioMime(format.mimeType)) return true;
          return isSabr
            ? !isExplicitlyBlockedVideoCodec(format.mimeType, preferredCodec)
            : matchesPreferredCodec(format.mimeType, preferredCodec);
        });
      }
    }
  }

  // On SABR (serverAbrStreamingUrl present), stripping adaptiveFormats down to a
  // single height breaks YouTube TV's server-driven ABR/MSE initialization and
  // forces fallback to progressive itag=18 (HTTP 403 / ~60s stall / seek failure).
  // Quality targeting on SABR is handled by preferredVideoQuality.js via
  // localStorage['yt-player-quality'] and player.setPlaybackQualityRange().
  if (!isSabr && !f.isPreview && f.targetHeight > 0) {
    applyPreStreamQualityLock(streamingData, f.targetHeight, f.canPlayType);
  }
  if (f.preferDolby) applyDolby51Passthrough(streamingData, f.canPlayType);
  if (f.blockVb) applyVoiceBoostBlock(streamingData);
}

export function applyStreamFormatFilter(r, preferredCodec, codecPriority, opts) {
  if (!r || typeof r !== "object") return;
  var f = {
    blockAi: optVal(opts, "blockAiSuperResolution", "boolean", false),
    cap30: optVal(opts, "cap30fps", "boolean", false),
    targetHeight: parseTargetQualityHeight(optVal(opts, "preferredVideoQuality", "string", "auto")),
    preferDolby: optVal(opts, "preferDolby51Passthrough", "boolean", true),
    blockVb: optVal(opts, "blockVoiceBoostAudio", "boolean", false),
    isPreview: !!(opts && opts.isPreview) || (!r.playabilityStatus && !!r.previewPlayabilityStatus),
    canPlayType: getCanPlayTypeChecker(opts)
  };
  if ((!preferredCodec || preferredCodec === "any") && !f.blockAi && !f.cap30 && !f.targetHeight && !f.preferDolby && !f.blockVb) {
    return;
  }
  if (r.streamingData) filterStreamingData(r.streamingData, preferredCodec, codecPriority, f);
  if (r.playerResponse && r.playerResponse.streamingData) {
    filterStreamingData(r.playerResponse.streamingData, preferredCodec, codecPriority, f);
  }
}
