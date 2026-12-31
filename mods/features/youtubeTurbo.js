// YouTube TV Engine & UI Turbo Optimizer.
// Tier A (medium, balanced, ultra): telemetry/tracing removal + non-visual list/memory optimizations.
// Tier B (balanced, ultra): animation/low-memory overrides + prefetch/preview disablement.
// Early, zero-domBus flag patching lives in ./youtubeTurboEarly.js.
// Strictly ES5 / Chromium 38-47 safe.
import { configChangeEmitter } from "../config.js";
import { getPerformanceMode } from "../shared/performanceMode.js";
import { subscribeBodyClass } from "../shared/domBus.js";
import {
  STATE_KEY,
  TURBO_TIER_A_FLAGS,
  TURBO_TIER_B_FLAGS,
  TURBO_FLAGS,
  TIER_B_FLAG_KEYS,
  isTurboMode,
  getSharedState,
  restoreFlagsByKeys,
  restoreAllFlags,
  installHooks,
  applyAllRuntimeObjects,
  resolveTargetWindow,
  readEarlyPerformanceMode,
  installEarlyYoutubeTurbo,
} from "./youtubeTurboEarly.js";

export {
  TURBO_TIER_A_FLAGS,
  TURBO_TIER_B_FLAGS,
  TURBO_FLAGS,
  readEarlyPerformanceMode,
  installEarlyYoutubeTurbo,
};

var turboInitialized = false;
var turboConfigListener = null;
var turboDomListener = null;
var turboBodyClassUnsub = null;
var activeWin = null;
var activeDoc = null;

function disconnectTurboBodyObserver() {
  if (typeof turboBodyClassUnsub === "function") {
    try {
      turboBodyClassUnsub();
    } catch (e) {}
    turboBodyClassUnsub = null;
  }
}

function ensureTurboBodyObserver(doc) {
  if (turboBodyClassUnsub || typeof subscribeBodyClass !== "function") return;
  var targetDoc = doc || activeDoc || (typeof document !== "undefined" ? document : null);
  if (!targetDoc || !targetDoc.body) return;
  turboBodyClassUnsub = subscribeBodyClass(function () {
    var mode = getPerformanceMode();
    if (isTurboMode(mode)) applyTurboBodyClasses(mode, doc || activeDoc);
  });
}

export function applyTurboBodyClasses(mode, docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc || !doc.body || !doc.body.classList) return false;
  var wantMedium = mode === "medium";
  var wantBalanced = mode === "balanced" || mode === "ultra";
  var wantUltra = mode === "ultra";
  try {
    var cl = doc.body.classList;
    var hasContains = typeof cl.contains === "function";
    if (!hasContains || cl.contains("axotube-perf-medium") !== wantMedium) {
      cl.toggle("axotube-perf-medium", wantMedium);
    }
    if (!hasContains || cl.contains("axotube-perf-balanced") !== wantBalanced) {
      cl.toggle("axotube-perf-balanced", wantBalanced);
    }
    if (!hasContains || cl.contains("axotube-perf-ultra") !== wantUltra) {
      cl.toggle("axotube-perf-ultra", wantUltra);
    }
    return true;
  } catch (e) {
    return false;
  }
}

export function applyYoutubeTurbo(winOverride, docOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  var mode = getPerformanceMode();
  var active = isTurboMode(mode);

  if (win) {
    var state = getSharedState(win);
    state.mode = mode;
    if (active) {
      state.active = true;
      if (mode === "medium") restoreFlagsByKeys(state, TIER_B_FLAG_KEYS);
      installHooks(win, state);
      applyAllRuntimeObjects(win, state);
    } else {
      state.active = false;
      restoreAllFlags(state);
    }
  }

  applyTurboBodyClasses(mode, doc);
  if (active) ensureTurboBodyObserver(doc);
  else disconnectTurboBodyObserver();
  return mode;
}

export function initYoutubeTurbo(winOverride, docOverride) {
  activeWin = resolveTargetWindow(winOverride);
  activeDoc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;

  if (turboInitialized) {
    applyYoutubeTurbo(activeWin, activeDoc);
    return;
  }
  turboInitialized = true;

  applyYoutubeTurbo(activeWin, activeDoc);

  if (activeDoc && !activeDoc.body && typeof activeDoc.addEventListener === "function" && !turboDomListener) {
    turboDomListener = function () {
      var curMode = getPerformanceMode();
      applyTurboBodyClasses(curMode, activeDoc);
      if (isTurboMode(curMode)) ensureTurboBodyObserver(activeDoc);
    };
    activeDoc.addEventListener("DOMContentLoaded", turboDomListener);
  }

  if (!turboConfigListener && configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    turboConfigListener = function (event) {
      var key = event && event.detail ? event.detail.key : null;
      if (key === "performanceMode") {
        applyYoutubeTurbo(activeWin, activeDoc);
      }
    };
    configChangeEmitter.addEventListener("configChange", turboConfigListener);
  }
}

export function destroyYoutubeTurbo(winOverride, docOverride) {
  var win = resolveTargetWindow(winOverride, activeWin || (typeof window !== "undefined" ? window : null));
  var doc = docOverride !== undefined ? docOverride : activeDoc || (typeof document !== "undefined" ? document : null);

  turboInitialized = false;

  if (turboConfigListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", turboConfigListener);
    turboConfigListener = null;
  }

  if (turboDomListener && doc && typeof doc.removeEventListener === "function") {
    doc.removeEventListener("DOMContentLoaded", turboDomListener);
    turboDomListener = null;
  }

  disconnectTurboBodyObserver();

  if (win && win[STATE_KEY]) {
    win[STATE_KEY].active = false;
    win[STATE_KEY].mode = "off";
    restoreAllFlags(win[STATE_KEY]);
  }

  applyTurboBodyClasses("off", doc);
  activeWin = null;
  activeDoc = null;
}
