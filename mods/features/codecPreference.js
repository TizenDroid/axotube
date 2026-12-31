import { configRead, configChangeEmitter } from "../config.js";
import { getHostBridge } from "../shared/nativeHost.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import {
  FAMILY_CODECS,
  resolveEffectivePreference,
  resolveBlockedPrefixes,
  installCodecProbeOnly,
} from "./codecPreferenceEarly.js";

export { resolveBlockedPrefixes };

// Preferred video codec with Resolution vs. Codec priority support.
// Early probe patching lives in ./codecPreferenceEarly.js so early.js never
// bundles responsePipeline.js, config.js, scheduler.js, or nativeHost.js.
// Strictly ES5 / Chromium 38-56 safe.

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

  if (installCodecProbeOnly(preference, hw, priority)) {
    installedAny = true;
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
