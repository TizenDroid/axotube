// Asks YouTube's client for its memory-saving mode (feature switch
// enable_memory_saving_mode), the same switch VacuumTube sets for limited-memory
// devices. The switch is written to window.environment, the config object the
// client reads at startup. Off by default.
//
// Intercepts window.environment, environment.feature_switches, and
// feature_switches.enable_memory_saving_mode so YouTube cannot overwrite the
// flag after assignment while low memory mode is enabled, and restores the
// underlying value cleanly when disabled.
import { isLowMemory } from "../shared/performanceMode.js";

function patchFeatureSwitches(switches) {
  if (!switches || typeof switches !== "object") return;
  if (switches.__axoLowMemPatched) {
    return;
  }
  var rawValue = switches.enable_memory_saving_mode;
  try {
    Object.defineProperty(switches, "enable_memory_saving_mode", {
      configurable: true,
      enumerable: true,
      get: function () {
        return isLowMemory() ? true : rawValue;
      },
      set: function (val) {
        rawValue = val;
      },
    });
    Object.defineProperty(switches, "__axoLowMemPatched", {
      configurable: true,
      enumerable: false,
      writable: true,
      value: true,
    });
  } catch (e) {
    if (isLowMemory()) {
      try {
        switches.enable_memory_saving_mode = true;
      } catch (e2) {}
    }
  }
}

export function applyLowMemory(env) {
  if (!env || typeof env !== "object") return;
  if (env.__axoEnvLowMemPatched) {
    if (env.feature_switches && typeof env.feature_switches === "object") {
      patchFeatureSwitches(env.feature_switches);
    }
    return;
  }
  var currentSwitches = env.feature_switches;
  if (isLowMemory() && (!currentSwitches || typeof currentSwitches !== "object")) {
    currentSwitches = {};
  }
  if (currentSwitches && typeof currentSwitches === "object") {
    patchFeatureSwitches(currentSwitches);
  }
  try {
    Object.defineProperty(env, "feature_switches", {
      configurable: true,
      enumerable: true,
      get: function () {
        if (isLowMemory() && (!currentSwitches || typeof currentSwitches !== "object")) {
          currentSwitches = {};
          patchFeatureSwitches(currentSwitches);
        }
        return currentSwitches;
      },
      set: function (val) {
        currentSwitches = val;
        if (currentSwitches && typeof currentSwitches === "object") {
          patchFeatureSwitches(currentSwitches);
        }
      },
    });
    Object.defineProperty(env, "__axoEnvLowMemPatched", {
      configurable: true,
      enumerable: false,
      writable: true,
      value: true,
    });
  } catch (e) {
    if (isLowMemory()) {
      try {
        if (!env.feature_switches || typeof env.feature_switches !== "object") {
          env.feature_switches = {};
        }
        env.feature_switches.enable_memory_saving_mode = true;
      } catch (e2) {}
    }
  }
}

var environment;
var lowMemoryInstalled = false;

export function initLowMemoryMode() {
  if (lowMemoryInstalled || typeof window === "undefined") return;
  lowMemoryInstalled = true;
  try {
    var existing = window.environment;
    Object.defineProperty(window, "environment", {
      configurable: true,
      get: function () {
        return environment;
      },
      set: function (value) {
        applyLowMemory(value);
        environment = value;
      },
    });
    environment = existing;
    applyLowMemory(existing);
  } catch (err) {
    console.warn("[AxoTube:lowMemoryMode] low memory mode unavailable:", err);
  }
}

export function destroyLowMemoryMode() {
  lowMemoryInstalled = false;
  environment = undefined;
}
