// Performance mode is a four-level switch ("off" | "medium" | "balanced" | "ultra") that
// tunes animations, memory use, thumbnail upgrades, telemetry, and background
// work across the app.
//
// Older builds had separate "enablePerformanceMode", "reduce motion", and
// "low memory" switches. Those keys remain backward-compatible and stay synced
// with performanceMode when changed.
import { configRead, configWrite, configChangeEmitter } from "../config.js";

export function getPerformanceMode() {
  var mode = configRead("performanceMode");
  if (mode === "ultra" || mode === "balanced" || mode === "medium") return mode;
  return configRead("enablePerformanceMode") ? "balanced" : "off";
}

export function isMediumPerformance() {
  return getPerformanceMode() === "medium";
}

export function isPerformanceMode() {
  var mode = getPerformanceMode();
  return mode === "balanced" || mode === "ultra";
}

export function isUltraPerformance() {
  return getPerformanceMode() === "ultra";
}

export function isTurboYouTubeEnabled() {
  return getPerformanceMode() !== "off";
}

export function isReducedMotion() {
  return isPerformanceMode() || !!configRead("enableReducedMotion");
}

export function isLowMemory() {
  return isPerformanceMode() || !!configRead("enableLowMemoryMode");
}

export function previewsEnabled() {
  return !!configRead("enablePreviews") && !isPerformanceMode();
}

// "eager": every tile gets high-quality art when the response is parsed.
// "hover": only the focused tile is upgraded, when it gets focus.
// "off":   default-quality art only.
export function hqThumbnailMode() {
  if (isUltraPerformance() || !configRead("enableHqThumbnails")) return "off";
  if (getPerformanceMode() === "balanced") return "hover";
  return isReducedMotion() || isLowMemory() ? "hover" : "eager";
}

export function shouldAllowDeArrow() {
  return !isUltraPerformance();
}

export function shouldAllowAvatarUpgrade() {
  return !isUltraPerformance();
}

export function shouldAllowFocusPrefetch() {
  return !isPerformanceMode();
}

export function shouldAllowIdlePrewarm() {
  return !isPerformanceMode();
}

export function shouldAllowThumbnailFallbackProbe() {
  return getPerformanceMode() === "off" && !!configRead("enableHqThumbnails");
}

export function getDomBusCoalesceMs() {
  var mode = getPerformanceMode();
  if (mode === "ultra") return 100;
  if (mode === "balanced") return 50;
  if (mode === "medium") return 32;
  return 0;
}

var perfListener = null;
var syncing = false;

export function initPerformanceMode() {
  if (perfListener || !configChangeEmitter || typeof configChangeEmitter.addEventListener !== "function") return;
  perfListener = function (event) {
    if (syncing) return;
    var key = event && event.detail ? event.detail.key : null;
    if (key === "performanceMode") {
      var mode = configRead("performanceMode");
      var isOn = mode === "balanced" || mode === "ultra";
      syncing = true;
      try {
        if (!!configRead("enablePerformanceMode") !== isOn) {
          configWrite("enablePerformanceMode", isOn);
        }
        if (!isOn) {
          configWrite("enableReducedMotion", false);
          configWrite("enableLowMemoryMode", false);
        }
      } finally {
        syncing = false;
      }
    } else if (key === "enablePerformanceMode") {
      var enabled = !!configRead("enablePerformanceMode");
      var currentMode = configRead("performanceMode");
      syncing = true;
      try {
        if (enabled) {
          if (currentMode !== "balanced" && currentMode !== "ultra") {
            configWrite("performanceMode", "balanced");
          }
        } else {
          if (currentMode !== "off" && currentMode !== "medium") {
            configWrite("performanceMode", "off");
          }
          configWrite("enableReducedMotion", false);
          configWrite("enableLowMemoryMode", false);
        }
      } finally {
        syncing = false;
      }
    }
  };
  configChangeEmitter.addEventListener("configChange", perfListener);
}

export function destroyPerformanceMode() {
  if (perfListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", perfListener);
  }
  perfListener = null;
  syncing = false;
}
