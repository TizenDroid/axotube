import { configRead, configChangeEmitter } from "../config.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { installContainerOverride, installCapabilityChecks } from "./experimentalResolutionEarly.js";

// Installed once, by whichever bundle loads first. The early bundle wins when
// the proxy injects it, so the late userscript does not wrap things again.
// Early patching lives in ./experimentalResolutionEarly.js so early.js never
// bundles config.js or scheduler.js.
var OWNER_KEY = "__axotubeResolutionOwner";
var listenerAttached = false;
var expResConfigListener = null;

export function initExperimentalResolution() {
  if (typeof window === "undefined") return;
  if (!window[OWNER_KEY]) {
    window[OWNER_KEY] = true;
    if (configRead("enableExperimentalResolution")) {
      try {
        installContainerOverride(function () {
          return configRead("experimentalMaxResolution");
        });
        installCapabilityChecks();
      } catch (e) {
        console.warn("[AxoTube:experimentalResolution] Could not install overrides:", e);
      }
    }
  }

  if (!listenerAttached && configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    listenerAttached = true;
    expResConfigListener = function (event) {
      var key = event && event.detail && event.detail.key ? event.detail.key : "";
      if (key === "enableExperimentalResolution") {
        scheduleTimeout(function () {
          location.reload();
        }, 300);
      } else if (key === "experimentalMaxResolution" && configRead("enableExperimentalResolution")) {
        scheduleTimeout(function () {
          location.reload();
        }, 300);
      }
    };
    configChangeEmitter.addEventListener("configChange", expResConfigListener);
  }
}

export function destroyExperimentalResolution() {
  if (expResConfigListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", expResConfigListener);
    expResConfigListener = null;
    listenerAttached = false;
  }
}
