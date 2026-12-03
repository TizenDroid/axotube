import { configRead, configChangeEmitter } from "../config.js";
import { getHostBridge } from "../shared/nativeHost.js";

import { scheduleTimeout } from "../shared/scheduler.js";
// Preferred video codec. When a family is chosen, the other families are
// refused through MediaSource.isTypeSupported, so YouTube's adaptive selection
// only sees the preferred one. Same idea as h264ify (adapted from its MIT
// licensed approach). "any" changes nothing unless Android TV reports a codec
// has no hardware decoder (e.g. software-only AV1).
//
// Read at load and applied through the MediaSource chain, so a change reloads.

var FAMILY_CODECS = {
  avc1: ["avc1"],
  vp9: ["vp09", "vp9"],
  av01: ["av01"],
};

var HW_FLAG_FOR_FAMILY = {
  avc1: "avc",
  vp9: "vp9",
  av01: "av1",
};

function readHardwareCodecs() {
  if (typeof getHostBridge !== "function") return null;
  try {
    var bridge = getHostBridge();
    if (!bridge || typeof bridge.getHardwareCodecs !== "function") return null;
    var hw = bridge.getHardwareCodecs();
    if (!hw || typeof hw !== "object" || Array.isArray(hw)) return null;
    return hw;
  } catch (e) {
    return null;
  }
}

export function resolveBlockedPrefixes(preference, hwCodecs) {
  var hw = hwCodecs && typeof hwCodecs === "object" && !Array.isArray(hwCodecs) ? hwCodecs : null;
  var effectivePref = preference;

  if (hw && FAMILY_CODECS[effectivePref]) {
    var hwKey = HW_FLAG_FOR_FAMILY[effectivePref];
    if (hwKey && hw[hwKey] === false) {
      // Do not force a software-only codec on Android TV hardware.
      effectivePref = "any";
    }
  }

  var blocked = [];
  if (FAMILY_CODECS[effectivePref]) {
    var families = Object.keys(FAMILY_CODECS);
    for (var i = 0; i < families.length; i++) {
      var family = families[i];
      if (family !== effectivePref) {
        blocked = blocked.concat(FAMILY_CODECS[family]);
      }
    }
  }

  // On Android TV with hardware codec detection, avoid software-only AV1 decoding.
  if (hw && hw.av1 === false && blocked.indexOf("av01") === -1) {
    blocked.push("av01");
  }

  return blocked;
}

export function installCodecPreference(preference, hwCodecsOverride) {
  if (!window.MediaSource || typeof MediaSource.isTypeSupported !== "function") return false;
  var hw = hwCodecsOverride !== undefined ? hwCodecsOverride : readHardwareCodecs();
  var blocked = resolveBlockedPrefixes(preference, hw);
  if (blocked.length === 0) return false;

  var nativeIsTypeSupported = MediaSource.isTypeSupported.bind(MediaSource);
  MediaSource.isTypeSupported = function (type) {
    var lower = String(type).toLowerCase();
    if (lower.indexOf("codecs") !== -1) {
      for (var i = 0; i < blocked.length; i++) {
        if (lower.indexOf(blocked[i]) !== -1) return false;
      }
    }
    return nativeIsTypeSupported(type);
  };
  return true;
}

var OWNER_KEY = "__axotubeCodecOwner";
var codecConfigListener = null;

export function initCodecPreference() {
  if (typeof window === "undefined" || window[OWNER_KEY]) return;
  window[OWNER_KEY] = true;
  try {
    installCodecPreference(configRead("videoPreferredCodec"));
  } catch (e) {
    console.warn("[AxoTube:codecPreference] Could not install codec preference:", e);
  }

  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    codecConfigListener = function (event) {
      if ((event.detail && event.detail.key ? event.detail.key : "") === "videoPreferredCodec") {
        scheduleTimeout(function () {
          location.reload();
        }, 300);
      }
    };
    configChangeEmitter.addEventListener("configChange", codecConfigListener);
  }
}

export function destroyCodecPreference() {
  if (codecConfigListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", codecConfigListener);
    codecConfigListener = null;
  }
}
