// One validation and migration policy for the TV browser and the paired Node config store.
// CommonJS is intentional: the service can require it, while Rollup bundles
// the same implementation into the Chromium 38-47 browser script. Plain ES5 on
// purpose: both runtimes run it as written.
var settingsManifest = require("../settings-manifest.json");

var CONFIG_SCHEMA_VERSION = settingsManifest.schemaVersion || 3;
var STORAGE_KEY = settingsManifest.storageKey || "axotube:config:v2";

// Wave 2 v5 shipped colliding color-key defaults in schema v2. Users upgrading
// from v2 who still carry those exact defaults are migrated to "none" (built-in).
var V2_COLLIDING_COLOR_KEY_DEFAULTS = {
  remoteKeyRed: "toggleSponsorBlock",
  remoteKeyGreen: "toggle2xSpeed",
  remoteKeyYellow: "openVideoDetails",
  remoteKeyBlue: "toggleForceEnglishSubtitles",
};

function cloneValue(val) {
  if (Array.isArray(val)) return val.slice();
  if (val && typeof val === "object") {
    var out = {};
    var keys = Object.keys(val);
    for (var i = 0; i < keys.length; i++) {
      out[keys[i]] = cloneValue(val[keys[i]]);
    }
    return out;
  }
  return val;
}

function getManifestDefaults() {
  var defaults = {};
  var settings = settingsManifest.settings || {};
  var keys = Object.keys(settings);
  for (var i = 0; i < keys.length; i++) {
    defaults[keys[i]] = cloneValue(settings[keys[i]].default);
  }
  return defaults;
}

function getConfigVersion() {
  return CONFIG_SCHEMA_VERSION;
}

function validateConfigValue(key, value) {
  var settings = settingsManifest.settings || {};
  if (!Object.prototype.hasOwnProperty.call(settings, key)) return false;
  var def = settings[key];
  var expected = def.default;

  if (expected === null) return value === null || typeof value === "string";
  if (Array.isArray(expected)) {
    return Array.isArray(value) && value.every(function (item) { return typeof item === "string"; });
  }
  if (typeof expected === "number") {
    if (typeof value !== "number" || !isFinite(value)) return false;
    if (typeof def.min === "number" && value < def.min) return false;
    if (typeof def.max === "number" && value > def.max) return false;
    return true;
  }
  if (typeof value !== typeof expected) return false;

  var allowed = def.enum;
  // Array.prototype.includes is Node 6+; the TV service runs Node 4.
  if (allowed && allowed.indexOf(value) === -1) return false;
  if (key === "routeColor" && !/^#[0-9a-f]{6}$/i.test(value)) return false;
  // The global URL constructor is missing on Node 4, so check the scheme directly.
  if (key === "routeBackgroundUrl" && value) {
    if (!/^https?:\/\/\S+$/i.test(value)) return false;
  }
  return true;
}

function applyMigratesFrom(sourceObj, targetData) {
  var settings = settingsManifest.settings || {};
  var keys = Object.keys(settings);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var def = settings[key];
    if (!def.migratesFrom) continue;
    if (Object.prototype.hasOwnProperty.call(sourceObj, key)) continue;
    var legacyKeys = Array.isArray(def.migratesFrom) ? def.migratesFrom : [def.migratesFrom];
    for (var j = 0; j < legacyKeys.length; j++) {
      var oldKey = legacyKeys[j];
      if (Object.prototype.hasOwnProperty.call(sourceObj, oldKey)) {
        if (validateConfigValue(key, sourceObj[oldKey])) {
          targetData[key] = cloneValue(sourceObj[oldKey]);
        }
        break;
      }
    }
  }
}

function migrateV2ColorKeyCollisions(sourceVersion, targetData) {
  if (sourceVersion >= 3) return;
  var keys = Object.keys(V2_COLLIDING_COLOR_KEY_DEFAULTS);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (targetData[key] === V2_COLLIDING_COLOR_KEY_DEFAULTS[key]) {
      targetData[key] = "none";
    }
  }
}

// Migrates a parsed axotube:config:v2 envelope (or flat settings map) into a
// canonical v3 envelope, applying v2->v3 color-key collision migration.
function migrateConfigData(raw) {
  var data = getManifestDefaults();
  var nowIso = new Date().toISOString();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      version: CONFIG_SCHEMA_VERSION,
      updatedAt: nowIso,
      data: data,
      migrated: false,
    };
  }

  var isEnvelope =
    typeof raw.version === "number" &&
    raw.data &&
    typeof raw.data === "object" &&
    !Array.isArray(raw.data);

  var source = isEnvelope ? raw.data : raw;
  var sourceVersion = isEnvelope ? raw.version : 2;
  var migrated = !isEnvelope || sourceVersion < CONFIG_SCHEMA_VERSION;

  var sourceKeys = Object.keys(source);
  for (var i = 0; i < sourceKeys.length; i++) {
    var key = sourceKeys[i];
    if (validateConfigValue(key, source[key])) {
      data[key] = cloneValue(source[key]);
    }
  }

  applyMigratesFrom(source, data);
  migrateV2ColorKeyCollisions(sourceVersion, data);
  // Migrate legacy enableHideWatchedVideos=true to watchedVideosMode="hide" when unset.
  if (
    source.enableHideWatchedVideos === true &&
    !Object.prototype.hasOwnProperty.call(source, "watchedVideosMode")
  ) {
    data.watchedVideosMode = "hide";
  }
  // Migrate legacy enablePerformanceMode=true to performanceMode="balanced" when unset.
  if (
    source.enablePerformanceMode === true &&
    !Object.prototype.hasOwnProperty.call(source, "performanceMode")
  ) {
    data.performanceMode = "balanced";
  }
  // Consolidate autoSubtitleForceEnglishAuto -> enableAutoSubtitles + autoSubtitleLanguage="en" + autoSubtitleAllowAuto=true
  if (
    source.autoSubtitleForceEnglishAuto === true &&
    !Object.prototype.hasOwnProperty.call(source, "autoSubtitleLanguage")
  ) {
    data.enableAutoSubtitles = true;
    data.autoSubtitleLanguage = "en";
    data.autoSubtitleAllowAuto = true;
  } else if (source.autoSubtitleForceEnglishAuto === true) {
    data.enableAutoSubtitles = true;
    data.autoSubtitleLanguage = "en";
    data.autoSubtitleAllowAuto = true;
  }
  // Consolidate enableAndroidVoiceSearch -> enableVoiceCapabilityFix
  if (
    source.enableAndroidVoiceSearch === false &&
    !Object.prototype.hasOwnProperty.call(source, "enableVoiceCapabilityFix")
  ) {
    data.enableVoiceCapabilityFix = false;
  }
  // Consolidate enableAndroidWatchNext -> enableAndroidHomeChannel
  if (
    source.enableAndroidWatchNext === false &&
    !Object.prototype.hasOwnProperty.call(source, "enableAndroidHomeChannel")
  ) {
    data.enableAndroidHomeChannel = false;
  }
  // Consolidate clockOnlyWhenPaused -> clockMode: "notPlaying"
  if (
    source.clockOnlyWhenPaused === true &&
    (!Object.prototype.hasOwnProperty.call(source, "clockMode") || source.clockMode === "always")
  ) {
    data.clockMode = "notPlaying";
  }
  // Consolidate enableFixedUI (inverse) -> enableReducedMotion
  if (
    Object.prototype.hasOwnProperty.call(source, "enableFixedUI") &&
    typeof source.enableFixedUI === "boolean" &&
    !Object.prototype.hasOwnProperty.call(source, "enableReducedMotion")
  ) {
    data.enableReducedMotion = !source.enableFixedUI;
  }
  // Consolidate enableKeylessOriginalTitles -> enableNoTranslationTitles
  if (
    source.enableKeylessOriginalTitles === true &&
    !Object.prototype.hasOwnProperty.call(source, "enableNoTranslationTitles")
  ) {
    data.enableNoTranslationTitles = true;
  }
  // Consolidate enableWebosExperimentalSpeed -> enableWebosNoReloadSpeed
  if (
    Object.prototype.hasOwnProperty.call(source, "enableWebosExperimentalSpeed") &&
    typeof source.enableWebosExperimentalSpeed === "boolean" &&
    !Object.prototype.hasOwnProperty.call(source, "enableWebosNoReloadSpeed")
  ) {
    data.enableWebosNoReloadSpeed = source.enableWebosExperimentalSpeed;
  }

  return {
    version: CONFIG_SCHEMA_VERSION,
    updatedAt: isEnvelope && typeof raw.updatedAt === "string" ? raw.updatedAt : nowIso,
    data: data,
    migrated: migrated,
  };
}

module.exports = {
  validateConfigValue: validateConfigValue,
  getConfigVersion: getConfigVersion,
  migrateConfigData: migrateConfigData,
  getManifestDefaults: getManifestDefaults,
  STORAGE_KEY: STORAGE_KEY,
};
