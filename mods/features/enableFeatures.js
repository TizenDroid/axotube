// Enable features that aren't enabled by default due to YT seeing the TV as a low-end device
import { configChangeEmitter } from "../config.js";
import { previewsEnabled } from "../shared/performanceMode.js";

import { scheduleTimeout } from "../shared/scheduler.js";
let retryTimer = null;
let retryAttempts = 0;
const MAX_RETRY_ATTEMPTS = 20;
const RETRY_DELAY_MS = 500;

let efConfigListener = null;
let efLoadListener = null;
let efInitialized = false;

function scheduleRetry() {
  if (retryAttempts >= MAX_RETRY_ATTEMPTS) return;
  retryAttempts += 1;
  retryTimer = scheduleTimeout(() => enableFeatures(false), RETRY_DELAY_MS);
}

function enableFeatures(resetRetryBudget = false) {
  if (resetRetryBudget) retryAttempts = 0;

  if (retryTimer) {
    if (typeof retryTimer === "function") retryTimer();
    retryTimer = null;
  }

  if (!window._yttv) {
    scheduleRetry();
    return;
  }

  let featureMap = null;
  try {
    featureMap = Object.values(window._yttv).find(
      (a) => a instanceof Map && a.has("ENABLE_PREVIEWS_WITH_SOUND"),
    );
  } catch (e) {
    featureMap = null;
  }

  if (!featureMap) {
    scheduleRetry();
    return;
  }

  retryAttempts = 0;
  featureMap.set("ENABLE_PREVIEWS_WITH_SOUND", previewsEnabled());
}

export function initEnableFeatures() {
  if (efInitialized) return;
  efInitialized = true;
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    efConfigListener = () => enableFeatures(true);
    configChangeEmitter.addEventListener("configChange", efConfigListener);
  }
  if (typeof document !== "undefined" && document.readyState === "complete") {
    enableFeatures(true);
  } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    efLoadListener = () => enableFeatures(true);
    window.addEventListener("load", efLoadListener);
  }
}

export function destroyEnableFeatures() {
  efInitialized = false;
  if (retryTimer) {
    if (typeof retryTimer === "function") retryTimer();
    retryTimer = null;
  }
  if (efConfigListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", efConfigListener);
    efConfigListener = null;
  }
  if (efLoadListener && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("load", efLoadListener);
    efLoadListener = null;
  }
}
