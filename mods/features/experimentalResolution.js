import { configRead, configChangeEmitter } from "../config.js";

import { scheduleTimeout } from "../shared/scheduler.js";
// Experimental: lets YouTube offer 1440p and 2160p on a TV whose screen is
// smaller. Ported from VacuumTube (h5vcc container size override and the
// MediaSource.isTypeSupported checks), which it reads as the TV's real
// capability. Off by default, and separate from the preferred quality setting.
//
// Two parts, both read once at load, so a change reloads the app:
//  1. YouTube sizes its offered formats from the video container size. The
//     TV screen is usually 1920x1080, so 1440p and 2160p never appear in the
//     list and the quality setting silently falls back. Reporting a larger
//     container makes them available.
//  2. Chromium accepts every mime parameter and ignores width, height, frame
//     rate and so on. YouTube reads that as "no HFR/HDR support" and caps at
//     720p30. Sane values are kept and absurd ones rejected, as the reference client does.
//
// Whether the TV can actually decode the chosen resolution is not checked
// here. A 2160p VP9 stream can stutter on a Full HD model, which is why the
// cap defaults to 1440p.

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

function installContainerOverride() {
  window.h5vcc = window.h5vcc || {};
  window.h5vcc.system = window.h5vcc.system || {};
  window.h5vcc.system.getVideoContainerSizeOverride = function () {
    var cap = configRead("experimentalMaxResolution");
    return CAP_SIZES[cap] || CAP_SIZES["1440p"];
  };
}

function installCapabilityChecks() {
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
        // Sane values are validated above and then dropped, so the native check
        // sees only the base type and codecs. Absurd values are rejected.
        if (!checks[key](value)) return false;
      } else {
        kept.push(param);
      }
    }

    return nativeIsTypeSupported(kept.join("; "));
  };
}

// Installed once, by whichever bundle loads first. The early bundle wins when
// the proxy injects it, so the late userscript does not wrap things again.
var OWNER_KEY = "__axotubeResolutionOwner";
var listenerAttached = false;
var expResConfigListener = null;

export function initExperimentalResolution() {
  if (typeof window === "undefined") return;
  if (!window[OWNER_KEY]) {
    window[OWNER_KEY] = true;
    if (configRead("enableExperimentalResolution")) {
      try {
        installContainerOverride();
        installCapabilityChecks();
      } catch (e) {
        console.warn("[AxoTube:experimentalResolution] Could not install overrides:", e);
      }
    }
  }

  // Both settings are read at load, so a change restarts the app to apply it.
  // The max setting only matters while the unlock is on, so it does not reload
  // otherwise. Registered per-bundle outside OWNER_KEY so settings changes still
  // reload even when early.js installed the overrides first.
  if (!listenerAttached && configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    listenerAttached = true;
    expResConfigListener = function (event) {
      var key = event && event.detail && event.detail.key ? event.detail.key : "";
      if (key === "enableExperimentalResolution") {
        scheduleTimeout(function () {
          location.reload();
        }, 300);
      } else if (key === "experimentalMaxResolution" && configRead("enableExperimentalResolution")) {
        scheduleTimeout(function () {
          location.reload();
        }, 300);
      }
    };
    configChangeEmitter.addEventListener("configChange", expResConfigListener);
  }
}

export function destroyExperimentalResolution() {
  if (expResConfigListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", expResConfigListener);
    expResConfigListener = null;
    listenerAttached = false;
  }
}
