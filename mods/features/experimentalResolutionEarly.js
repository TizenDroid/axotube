// Zero-config.js early portion of experimentalResolution.js.
// Installs h5vcc.system.getVideoContainerSizeOverride and MediaSource capability checks
// before YouTube probes the display.
// Strictly ES5 / Chromium 38-56 safe.
import { readEarlyConfig } from "../shared/earlyConfig.js";

var CAP_SIZES = { "1440p": "2560x1440", "2160p": "3840x2160" };

var checks = {
  width: function (value) { return Number(value) > 0 && Number(value) <= 7680; },
  height: function (value) { return Number(value) > 0 && Number(value) <= 4320; },
  framerate: function (value) { return Number(value) > 0 && Number(value) <= 120; },
  bitrate: function (value) { return Number(value) > 0 && Number(value) <= 200000000; },
  eotf: function (value) {
    return value === "bt709" || ((value === "smpte2084" || value === "arib-std-b67") && isHdrDisplay());
  },
  channels: function (value) { return Number(value) > 0 && Number(value) <= 8; },
  cryptoblockformat: function (value) { return value === "subsample"; },
  "decode-to-texture": function (value) { return value === "true" || value === "false"; },
};

function getActivePlaybackRate() {
  try {
    if (typeof document !== "undefined" && document && typeof document.querySelector === "function") {
      var video = document.querySelector("video");
      if (video && typeof video.playbackRate === "number" && isFinite(video.playbackRate)) {
        return video.playbackRate;
      }
    }
  } catch (e) {}
  return 1;
}

function isVp9OrAv1Codec(codecValue) {
  var lower = String(codecValue || "").toLowerCase();
  return lower.indexOf("vp9") !== -1 || lower.indexOf("vp09") !== -1 || lower.indexOf("av01") !== -1;
}

function normalizeSpeedFramerate(framerateVal, probeHeight, probeCodec) {
  var fps = Number(framerateVal);
  if (!isFinite(fps) || fps <= 0) return fps;
  var rate = getActivePlaybackRate();
  if (rate > 1 && rate <= 2 && probeHeight <= 1080 && isVp9OrAv1Codec(probeCodec)) {
    return fps / rate;
  }
  return fps;
}

function isHdrDisplay() {
  return !!(window.matchMedia && window.matchMedia("(dynamic-range: high)").matches);
}

function isHdrCodec(codec) {
  var parts = codec.split(".");
  var transfer =
    parts[0] === "vp09" ? parts[6] : parts[0] === "av01" ? parts[7] : undefined;
  return transfer === "16" || transfer === "18";
}

export function installContainerOverride(getCap) {
  window.h5vcc = window.h5vcc || {};
  window.h5vcc.system = window.h5vcc.system || {};
  window.h5vcc.system.getVideoContainerSizeOverride = function () {
    var cap = typeof getCap === "function" ? getCap() : readEarlyConfig("experimentalMaxResolution", "1440p");
    return CAP_SIZES[cap] || CAP_SIZES["1440p"];
  };
}

export function installCapabilityChecks() {
  if (!window.MediaSource || typeof MediaSource.isTypeSupported !== "function") return;
  var nativeIsTypeSupported = MediaSource.isTypeSupported.bind(MediaSource);

  MediaSource.isTypeSupported = function (type) {
    var parts = String(type).split(";");
    var kept = [parts[0].trim()];
    var probeHeight = 0;
    var probeCodec = "";
    var p;
    for (p = 1; p < parts.length; p++) {
      var prm = parts[p].trim();
      var eqIdx = prm.indexOf("=");
      var k = (eqIdx === -1 ? prm : prm.slice(0, eqIdx)).trim().toLowerCase();
      var v = (eqIdx === -1 ? "" : prm.slice(eqIdx + 1)).trim().replace(/^"|"$/g, "");
      if (k === "height") probeHeight = Number(v) || 0;
      else if (k === "codecs") probeCodec = v;
    }

    for (var i = 1; i < parts.length; i++) {
      var param = parts[i].trim();
      var eq = param.indexOf("=");
      var key = (eq === -1 ? param : param.slice(0, eq)).trim().toLowerCase();
      var value = (eq === -1 ? "" : param.slice(eq + 1))
        .trim()
        .replace(/^"|"$/g, "");

      if (key === "codecs") {
        var codecs = value.split(",");
        for (var c = 0; c < codecs.length; c++) {
          if (isHdrCodec(codecs[c].trim()) && !isHdrDisplay()) return false;
        }
        kept.push(param);
      } else if (key === "framerate") {
        var normalizedFps = normalizeSpeedFramerate(value, probeHeight, probeCodec);
        if (!checks.framerate(normalizedFps)) return false;
      } else if (checks[key]) {
        if (!checks[key](value)) return false;
      } else {
        kept.push(param);
      }
    }

    return nativeIsTypeSupported(kept.join("; "));
  };
}

export function installEarlyExperimentalResolution(winOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  if (!win || win.__axotubeResolutionOwner) return false;
  win.__axotubeResolutionOwner = true;
  if (readEarlyConfig("enableExperimentalResolution", false, win)) {
    try {
      installContainerOverride(function () {
        return readEarlyConfig("experimentalMaxResolution", "1440p", win);
      });
      installCapabilityChecks();
      return true;
    } catch (e) {}
  }
  return false;
}
