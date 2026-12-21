// Voice Capability Fix: forces voice capability flags on
// window.tectonicConfig.featureSwitches when enableVoiceCapabilityFix is true.
// Strictly ES5 / Chromium 47+ safe.
import { configRead, configChangeEmitter } from "../config.js";
import { scheduleTimeout } from "../shared/scheduler.js";

var RETRY_ATTEMPTS = 50;
var RETRY_DELAY_MS = 200;

var initialized = false;
var retryTimer = null;
var retries = 0;
var configListener = null;
var savedDefaults = null;

function isEnabled() {
  if (typeof configRead !== "function") return true;
  var val = configRead("enableVoiceCapabilityFix");
  return val === undefined ? true : !!val;
}

function getFeatureSwitches(winOverride) {
  var win = winOverride || (typeof window !== "undefined" ? window : null);
  if (!win || !win.tectonicConfig || typeof win.tectonicConfig.featureSwitches !== "object") {
    return null;
  }
  return win.tectonicConfig.featureSwitches;
}

export function applyVoiceCapability(enabledOverride, winOverride) {
  var sw = getFeatureSwitches(winOverride);
  if (!sw) return false;
  var enabled = enabledOverride !== undefined ? !!enabledOverride : isEnabled();

  if (!savedDefaults) {
    savedDefaults = {
      forceVoiceEnabled: sw.forceVoiceEnabled,
      forceVoiceIncapable: sw.forceVoiceIncapable,
      disableForceVoiceIncapable: sw.disableForceVoiceIncapable,
    };
  }

  if (enabled) {
    sw.forceVoiceEnabled = true;
    sw.forceVoiceIncapable = false;
    sw.disableForceVoiceIncapable = true;
  } else if (savedDefaults) {
    if (savedDefaults.forceVoiceEnabled !== undefined) {
      sw.forceVoiceEnabled = savedDefaults.forceVoiceEnabled;
    } else {
      delete sw.forceVoiceEnabled;
    }
    if (savedDefaults.forceVoiceIncapable !== undefined) {
      sw.forceVoiceIncapable = savedDefaults.forceVoiceIncapable;
    } else {
      delete sw.forceVoiceIncapable;
    }
    if (savedDefaults.disableForceVoiceIncapable !== undefined) {
      sw.disableForceVoiceIncapable = savedDefaults.disableForceVoiceIncapable;
    } else {
      delete sw.disableForceVoiceIncapable;
    }
  }
  return true;
}

function clearRetry() {
  if (retryTimer) {
    if (typeof retryTimer === "function") retryTimer();
    retryTimer = null;
  }
}

function tryApply() {
  if (applyVoiceCapability()) return;
  retries += 1;
  if (retries >= RETRY_ATTEMPTS) return;
  retryTimer = scheduleTimeout(tryApply, RETRY_DELAY_MS);
}

export function initVoiceCapability() {
  if (initialized) return;
  initialized = true;
  retries = 0;
  if (isEnabled()) {
    tryApply();
  }
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configListener = function (ev) {
      var key = ev && ev.detail ? ev.detail.key : null;
      if (key === "enableVoiceCapabilityFix") {
        clearRetry();
        if (isEnabled()) {
          retries = 0;
          tryApply();
        } else {
          applyVoiceCapability(false);
        }
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
}

export function destroyVoiceCapability() {
  initialized = false;
  clearRetry();
  if (configListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    try {
      configChangeEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
    configListener = null;
  }
  if (savedDefaults) {
    applyVoiceCapability(false);
  }
  savedDefaults = null;
}
