import { configRead, configChangeEmitter } from "../config.js";
import { getHostBridge } from "../shared/nativeHost.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import { scheduleTimeout } from "../shared/scheduler.js";

// Preferred video codec with Resolution vs. Codec priority support.
// - "codec" (Strict Codec Lock): refuses non-preferred video codec families via
//   MediaSource.isTypeSupported and navigator.mediaCapabilities.decodingInfo.
// - "resolution" (Prefer Higher Resolution, default): keeps VP9/AV1 available
//   in isTypeSupported so 1080p/4K streams are not capped, and registers a
//   responsePipeline hook that filters adaptiveFormats per resolution tier
//   (keeping preferred codec at heights where it exists, while preserving
//   higher-resolution codecs where the preferred codec is unavailable).
// Android TV hardware-only AV1 blocking (hw.av1 === false) stays active in both modes.
// Strictly ES5 / Chromium 38-56 safe.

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

function normalizePriority(priorityOverride) {
  if (priorityOverride === "resolution" || priorityOverride === "codec") {
    return priorityOverride;
  }
  try {
    if (typeof configRead === "function") {
      var cfgVal = configRead("codecPriority");
      if (cfgVal === "resolution" || cfgVal === "codec") {
        return cfgVal;
      }
    }
  } catch (e) {}
  return "codec";
}

function resolveEffectivePreference(preference, hw) {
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

function matchesCodecFamily(mimeType, family) {
  if (!mimeType || typeof mimeType !== "string") return false;
  var prefixes = FAMILY_CODECS[family];
  if (!prefixes) return false;
  var lower = mimeType.toLowerCase();
  for (var i = 0; i < prefixes.length; i++) {
    if (lower.indexOf(prefixes[i]) !== -1) return true;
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

function isAudioFormat(format) {
  return !!(format && typeof format.mimeType === "string" && format.mimeType.toLowerCase().indexOf("audio/") === 0);
}

export function filterAdaptiveFormatsByResolutionPriority(streamingData, preferredCodec, hwCodecs) {
  if (!streamingData || !Array.isArray(streamingData.adaptiveFormats)) return false;
  var hw = hwCodecs && typeof hwCodecs === "object" && !Array.isArray(hwCodecs) ? hwCodecs : null;
  var effectivePref = resolveEffectivePreference(preferredCodec, hw);
  if (!FAMILY_CODECS[effectivePref]) return false;

  var formats = streamingData.adaptiveFormats;
  var heightsWithPreferred = {};
  var i;
  for (i = 0; i < formats.length; i++) {
    var f = formats[i];
    if (!f || isAudioFormat(f)) continue;
    var h = getFormatHeight(f);
    if (h > 0 && matchesCodecFamily(f.mimeType, effectivePref)) {
      heightsWithPreferred[h] = true;
    }
  }

  var filtered = [];
  var changed = false;
  for (i = 0; i < formats.length; i++) {
    var fmt = formats[i];
    if (!fmt) {
      changed = true;
      continue;
    }
    if (isAudioFormat(fmt)) {
      filtered.push(fmt);
      continue;
    }
    var height = getFormatHeight(fmt);
    if (height > 0 && heightsWithPreferred[height]) {
      if (matchesCodecFamily(fmt.mimeType, effectivePref)) {
        filtered.push(fmt);
      } else {
        changed = true;
      }
    } else {
      filtered.push(fmt);
    }
  }

  if (changed && filtered.length > 0) {
    streamingData.adaptiveFormats = filtered;
    return true;
  }
  return false;
}

export function applyCodecPriorityResponseFilter(response, preferredCodec, priority, hwCodecs) {
  if (!response || typeof response !== "object") return false;
  if (priority !== "resolution") return false;
  if (!preferredCodec || preferredCodec === "any") return false;
  var changed = false;
  if (response.streamingData) {
    if (filterAdaptiveFormatsByResolutionPriority(response.streamingData, preferredCodec, hwCodecs)) {
      changed = true;
    }
  }
  if (response.playerResponse && response.playerResponse.streamingData) {
    if (filterAdaptiveFormatsByResolutionPriority(response.playerResponse.streamingData, preferredCodec, hwCodecs)) {
      changed = true;
    }
  }
  return changed;
}

var OWNER_KEY = "__axotubeCodecOwner";
var codecConfigListener = null;
var detachResponseHook = null;

function detachCodecResponseHook() {
  if (typeof detachResponseHook === "function") {
    try {
      detachResponseHook();
    } catch (e) {}
    detachResponseHook = null;
  }
}

export function installCodecPreference(preference, hwCodecsOverride, priorityOverride) {
  if (typeof window === "undefined") return false;
  var hw = hwCodecsOverride !== undefined ? hwCodecsOverride : readHardwareCodecs();
  var priority = normalizePriority(priorityOverride);
  var effectivePref = resolveEffectivePreference(preference, hw);
  var blocked = resolveBlockedPrefixes(preference, hw, priority);

  var installedAny = false;

  detachCodecResponseHook();
  if (
    priority === "resolution" &&
    FAMILY_CODECS[effectivePref] &&
    typeof registerResponseHook === "function"
  ) {
    detachResponseHook = registerResponseHook(
      function (response) {
        applyCodecPriorityResponseFilter(response, effectivePref, "resolution", hw);
      },
      { name: "codecPriorityResolution", priority: 35 }
    );
    installedAny = true;
  }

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
    return installedAny;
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

export function initCodecPreference() {
  if (typeof window === "undefined") return;
  if (!window[OWNER_KEY]) {
    window[OWNER_KEY] = true;
    try {
      installCodecPreference(configRead("videoPreferredCodec"), undefined, configRead("codecPriority"));
    } catch (e) {
      console.warn("[AxoTube:codecPreference] Could not install codec preference:", e);
    }
  }

  if (!codecConfigListener && configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    codecConfigListener = function (event) {
      var key = event && event.detail && event.detail.key ? event.detail.key : "";
      if (key === "videoPreferredCodec" || key === "codecPriority") {
        scheduleTimeout(function () {
          location.reload();
        }, 300);
      }
    };
    configChangeEmitter.addEventListener("configChange", codecConfigListener);
  }
}

export function destroyCodecPreference() {
  detachCodecResponseHook();
  if (codecConfigListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", codecConfigListener);
    codecConfigListener = null;
  }
}
