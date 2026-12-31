// Zero-responsePipeline, zero-config.js early portion of codecPreference.js.
// Patches MediaSource.isTypeSupported, HTMLVideoElement.prototype.canPlayType,
// and navigator.mediaCapabilities.decodingInfo before YouTube probes codecs.
// Strictly ES5 / Chromium 38-56 safe.
import { readEarlyConfig } from "../shared/earlyConfig.js";

export var FAMILY_CODECS = {
  avc1: ["avc1"],
  vp9: ["vp09", "vp9"],
  av01: ["av01"],
};

var HW_FLAG_FOR_FAMILY = {
  avc1: "avc",
  vp9: "vp9",
  av01: "av1",
};

export function resolveEffectivePreference(preference, hw) {
  var effectivePref = preference;
  if (hw && FAMILY_CODECS[effectivePref]) {
    var hwKey = HW_FLAG_FOR_FAMILY[effectivePref];
    if (hwKey && hw[hwKey] === false) {
      // Do not force a software-only codec on Android TV hardware.
      effectivePref = "any";
    }
  }
  return effectivePref;
}

export function resolveBlockedPrefixes(preference, hwCodecs, priority) {
  var hw = hwCodecs && typeof hwCodecs === "object" && !Array.isArray(hwCodecs) ? hwCodecs : null;
  var effectivePref = resolveEffectivePreference(preference, hw);

  var blocked = [];
  if (priority !== "resolution" && FAMILY_CODECS[effectivePref]) {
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

function readEarlyHardwareCodecs(win) {
  try {
    var bridge = win && (win.AxoTubeAndroid || win.androidBridge);
    if (!bridge || typeof bridge.getHardwareCodecs !== "function") return null;
    var hw = bridge.getHardwareCodecs();
    if (!hw || typeof hw !== "object" || Array.isArray(hw)) return null;
    return hw;
  } catch (e) {
    return null;
  }
}

export function installCodecProbeOnly(preference, hwCodecs, priority) {
  if (typeof window === "undefined") return false;
  var blocked = resolveBlockedPrefixes(preference, hwCodecs, priority);
  var installedAny = false;

  if (blocked.length === 0) {
    if (window.MediaSource && window.MediaSource.isTypeSupported && window.MediaSource.isTypeSupported.__axoNative) {
      window.MediaSource.isTypeSupported = window.MediaSource.isTypeSupported.__axoNative;
    }
    var hveRestore = window.HTMLVideoElement;
    if (hveRestore && hveRestore.prototype && hveRestore.prototype.canPlayType && hveRestore.prototype.canPlayType.__axoNative) {
      try {
        hveRestore.prototype.canPlayType = hveRestore.prototype.canPlayType.__axoNative;
      } catch (e) {}
    }
    var navRestore = window.navigator;
    var mcRestore = navRestore && navRestore.mediaCapabilities;
    if (mcRestore && mcRestore.decodingInfo && mcRestore.decodingInfo.__axoNative) {
      try {
        mcRestore.decodingInfo = mcRestore.decodingInfo.__axoNative;
      } catch (e) {}
    }
    return false;
  }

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

  var hve = window.HTMLVideoElement;
  if (hve && hve.prototype && typeof hve.prototype.canPlayType === "function") {
    var nativeCanPlayType = hve.prototype.canPlayType.__axoNative || hve.prototype.canPlayType;
    var wrappedCanPlayType = function (type) {
      if (isBlockedCodecString(type, blocked)) return "";
      return nativeCanPlayType.call(this, type);
    };
    wrappedCanPlayType.__axoNative = nativeCanPlayType;
    try {
      hve.prototype.canPlayType = wrappedCanPlayType;
      installedAny = true;
    } catch (e) {}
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

export function installEarlyCodecProbe(winOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  if (!win || win.__axotubeCodecProbeOwner) return false;
  win.__axotubeCodecProbeOwner = true;
  var pref = readEarlyConfig("videoPreferredCodec", "any", win);
  var priorityRaw = readEarlyConfig("codecPriority", "resolution", win);
  var priority = priorityRaw === "codec" || priorityRaw === "resolution" ? priorityRaw : "codec";
  return installCodecProbeOnly(pref, readEarlyHardwareCodecs(win), priority);
}
