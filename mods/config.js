import { nativeHost } from "./shared/nativeHost.js";
import settingsManifest from "../settings-manifest.json";
import configPolicy from "../shared/configPolicy.js";

const CONFIG_KEY = settingsManifest.storageKey || "axotube:config:v2";
const LEGACY_CONFIG_KEY = settingsManifest.legacyStorageKey || "ytaf-configuration";
const CONFIG_VERSION = settingsManifest.schemaVersion || 2;
const nativeJSONParse = JSON.parse;
const nativeJSONStringify = JSON.stringify;
// Deep copy through the native JSON functions captured at load, so copies are
// never run through the response filters installed on JSON.parse later.
const clone = (value) => nativeJSONParse(nativeJSONStringify(value));
export const cloneJSON = clone;

const defaultConfig = clone(configPolicy.getManifestDefaults());
// Outside the real Tizen host keep the existing browser/dev default.
defaultConfig.enableFixedUI =
  nativeHost() ? settingsManifest.settings.enableFixedUI.default : true;

export const validateConfigValue = configPolicy.validateConfigValue;
export const getConfigVersion = configPolicy.getConfigVersion;
export const migrateConfigData = configPolicy.migrateConfigData;

let localConfig;

function buildEnvelope(data) {
  return {
    version: CONFIG_VERSION,
    updatedAt: new Date().toISOString(),
    data: clone(data),
  };
}

function tryPersistConfig() {
  try {
    if (!window.localStorage) return false;
    window.localStorage[CONFIG_KEY] = nativeJSONStringify(buildEnvelope(localConfig));
    return true;
  } catch (err) {
    if (err && (err.name === "QuotaExceededError" || err.name === "NS_ERROR_DOM_QUOTA_REACHED" || err.name === "QUOTA_EXCEEDED_ERR" || err.code === 22)) {
      console.warn("[AxoTube:config] localStorage quota exceeded; replacing axotube config only");
      try {
        if (typeof window.localStorage.removeItem === "function") {
          window.localStorage.removeItem(CONFIG_KEY);
        } else {
          delete window.localStorage[CONFIG_KEY];
        }
        window.localStorage[CONFIG_KEY] = nativeJSONStringify(buildEnvelope(localConfig));
        return true;
      } catch (e2) {
        console.error("[AxoTube:config] Failed to persist axotube config:", e2);
        return false;
      }
    }
    console.error("[AxoTube:config] Failed to persist config:", err);
    return false;
  }
}

function applyMigratedData(migratedData) {
  Object.keys(migratedData).forEach((key) => {
    if (validateConfigValue(key, migratedData[key])) {
      localConfig[key] = clone(migratedData[key]);
    }
  });
}

function hasExplicitKey(parsed, key) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  if (parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data)) {
    return Object.prototype.hasOwnProperty.call(parsed.data, key);
  }
  return Object.prototype.hasOwnProperty.call(parsed, key);
}

function initConfig() {
  localConfig = clone(defaultConfig);
  try {
    if (!window.localStorage) return;
    if (window.localStorage[CONFIG_KEY]) {
      try {
        const parsed = nativeJSONParse(window.localStorage[CONFIG_KEY]);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const result = migrateConfigData(parsed);
          applyMigratedData(result.data);
          if (!hasExplicitKey(parsed, "enableFixedUI")) {
            localConfig.enableFixedUI = defaultConfig.enableFixedUI;
          }
          if (result.migrated) tryPersistConfig();
          return;
        }
      } catch (v2Err) {
        console.warn("[AxoTube:config] Corrupt v2 config; falling back to legacy/defaults:", v2Err);
      }
    }
    if (window.localStorage[LEGACY_CONFIG_KEY]) {
      const legacyParsed = nativeJSONParse(window.localStorage[LEGACY_CONFIG_KEY]);
      if (!legacyParsed || typeof legacyParsed !== "object" || Array.isArray(legacyParsed)) return;
      const result = migrateConfigData(legacyParsed);
      applyMigratedData(result.data);
      if (!hasExplicitKey(legacyParsed, "enableFixedUI")) {
        localConfig.enableFixedUI = defaultConfig.enableFixedUI;
      }
      tryPersistConfig();
    }
  } catch (err) {
    console.warn("[AxoTube:config] Config read failed; using defaults:", err);
  }
}

initConfig();

// Values are validated on load (initConfig) and on write (configWrite), so a
// read is a plain lookup. configRead runs per tile and per response filter, and
// re-validating on every call was pure overhead.
export function configRead(key) {
  if (!Object.prototype.hasOwnProperty.call(defaultConfig, key)) {
    console.warn("[AxoTube:config] Unknown config key", key);
    return undefined;
  }
  if (localConfig[key] === undefined) localConfig[key] = clone(defaultConfig[key]);
  return localConfig[key];
}

export function configWrite(key, value) {
  if (!validateConfigValue(key, value)) {
    console.warn("[AxoTube:config] Rejected invalid config value", key, value);
    return false;
  }
  localConfig[key] = clone(value);
  const persisted = tryPersistConfig();
  configChangeEmitter.dispatchEvent(
    new CustomEvent("configChange", { detail: { key, value: clone(value) } }),
  );
  return persisted;
}

export const configChangeEmitter = new EventTarget();

export function configSnapshot() {
  return clone(localConfig);
}

export { nativeJSONParse, nativeJSONStringify };
