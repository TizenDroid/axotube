import { configRead, configChangeEmitter } from "../config.js";
import { getHostBridge } from "../shared/nativeHost.js";

import { scheduleTimeout } from "../shared/scheduler.js";
// Preferred video codec. When a family is chosen, the other families are
// refused through MediaSource.isTypeSupported and navigator.mediaCapabilities.decodingInfo,
// so YouTube's adaptive selection only sees the preferred one. Same idea as h264ify
// (adapted from its MIT licensed approach). "any" changes nothing unless Android TV
// reports a codec has no hardware decoder (e.g. software-only AV1).
//
// Read at load and applied through the MediaSource / MediaCapabilities chain,
// so a change reloads.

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

function isBlockedCodecString(mimeType, blocked) {
  if (!mimeType || !blocked || !blocked.length) return false;
  var lower = String(mimeType).toLowerCase();
  if (lower.indexOf("codecs") !== -1) {
    for (var i = 0; i < blocked.length; i++) {
      if (lower.indexOf(blocked[i]) !== -1) return true;
    }
  }
  return false;
}

export function installCodecPreference(preference, hwCodecsOverride) {
  if (typeof window === "undefined") return false;
  var hw = hwCodecsOverride !== undefined ? hwCodecsOverride : readHardwareCodecs();
  var blocked = resolveBlockedPrefixes(preference, hw);
  if (blocked.length === 0) return false;

  var installedAny = false;

  if (window.MediaSource && typeof window.MediaSource.isTypeSupported === "function") {
    var nativeIsTypeSupported =
      window.MediaSource.isTypeSupported.__axoNative ||
      window.MediaSource.isTypeSupported.bind(window.MediaSource);
    var wrappedIsTypeSupported = function (type) {
      if (isBlockedCodecString(type, blocked)) return false;
      return nativeIsTypeSupported(type);
    };
    wrappedIsTypeSupported.__axoNative = nativeIsTypeSupported;
    window.MediaSource.isTypeSupported = wrappedIsTypeSupported;
    installedAny = true;
  }

  var nav = window.navigator;
  var mc = nav && nav.mediaCapabilities;
  if (mc && typeof mc.decodingInfo === "function") {
    var nativeDecodingInfo = mc.decodingInfo.__axoNative || mc.decodingInfo.bind(mc);
    var wrappedDecodingInfo = function (config) {
      try {
        var contentType =
          config && config.video && typeof config.video.contentType === "string"
            ? config.video.contentType
            : "";
        if (isBlockedCodecString(contentType, blocked)) {
          if (typeof Promise === "function") {
            return Promise.resolve({
              supported: false,
              smooth: false,
              powerEfficient: false,
            });
          }
        }
      } catch (e) {}
      return nativeDecodingInfo(config);
    };
    wrappedDecodingInfo.__axoNative = nativeDecodingInfo;
    try {
      mc.decodingInfo = wrappedDecodingInfo;
      installedAny = true;
    } catch (e) {}
  }

  return installedAny;
}

var OWNER_KEY = "__axotubeCodecOwner";
var codecConfigListener = null;

export function initCodecPreference() {
  if (typeof window === "undefined") return;
  if (!window[OWNER_KEY]) {
    window[OWNER_KEY] = true;
    try {
      installCodecPreference(configRead("videoPreferredCodec"));
    } catch (e) {
      console.warn("[AxoTube:codecPreference] Could not install codec preference:", e);
    }
  }

  if (!codecConfigListener && configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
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
