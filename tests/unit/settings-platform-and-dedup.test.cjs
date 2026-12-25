const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "../..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "settings-manifest.json"), "utf8"));
const configPolicy = require(path.join(ROOT, "shared/configPolicy.js"));

function loadMetadataWithPlatform(platformId, caps) {
  const metadataPath = path.join(ROOT, "mods/ui/settings/metadata.js");
  let src = fs.readFileSync(metadataPath, "utf8");
  // Strip ESM imports/exports for lightweight isolated execution
  src = src
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/\bexport\s+function\s+/g, "function ")
    .replace(/\bexport\s+var\s+/g, "var ")
    .replace(/^\s*export\s+\{[\s\S]*?\};?\s*$/gm, "");

  const sandbox = {
    Array,
    Object,
    String,
    Number,
    Math,
    JSON,
    console,
    isWebOS: () => platformId === "webos",
    getActivePlatformId: () => platformId,
    getPlatformCapabilities: () => caps || {},
    nativeHost: () => null,
    configRead: () => undefined,
    writeClientSetting: () => {},
    t: (k) => k,
    MANIFEST_SECTIONS: manifest.sections,
    MANIFEST_SETTINGS: Object.keys(manifest.settings).map((k) => ({ key: k, ...manifest.settings[k] })),
    MANIFEST_THEME_COLORS: manifest.themePresetColors,
  };
  vm.runInNewContext(src, sandbox, { filename: metadataPath });
  return sandbox;
}

const REMOVED_DUPLICATE_KEYS = [
  "enableAndroidVoiceSearch",
  "enableAndroidWatchNext",
  "clockOnlyWhenPaused",
  "enableFixedUI",
  "enableKeylessOriginalTitles",
  "enableWebosExperimentalSpeed",
];

const ANDROID_ONLY_NO_CAP = [
  "enableAndroidBackgroundAudio",
  "enableAndroidVp9RedTintFix",
  "enableAndroidAmbilight",
];

const WEBOS_ONLY_NO_CAP = [
  "enableWebosHardwareScreenOff",
  "enableWebosNoReloadSpeed",
];

test("duplicate settings are removed from manifest and replacements remain", () => {
  for (const key of REMOVED_DUPLICATE_KEYS) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(manifest.settings, key),
      false,
      `Expected ${key} to be removed from settings-manifest.json`
    );
  }
  for (const key of [
    "enableVoiceCapabilityFix",
    "enableAndroidHomeChannel",
    "clockMode",
    "enableReducedMotion",
    "enableNoTranslationTitles",
    "enableWebosNoReloadSpeed",
  ]) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(manifest.settings, key),
      true,
      `Expected consolidated key ${key} to exist in settings-manifest.json`
    );
  }
});

test("isSettingAllowed enforces platform filtering on Tizen (hides android & webos settings even without requiresCapability)", () => {
  const tizenCaps = {
    hasLocalProxy: true,
    hasControlServer: true,
    hasNativeUpdater: true,
    supportsColorKeys: true,
    supportsExtendedRemoteKeys: true,
    supportsScreenWake: true,
    supportsSmartHubPreview: true,
    supportsUserAgentOverride: true,
    supportsHomeChannel: false,
    supportsSystemPip: false,
    supportsFrameRateSwitch: false,
    supportsMagicRemote: false,
    supportsNativeToast: false,
  };
  const { isSettingAllowed } = loadMetadataWithPlatform("tizen", tizenCaps);

  for (const key of Object.keys(manifest.settings)) {
    const entry = manifest.settings[key];
    if (Array.isArray(entry.platforms) && entry.platforms.length && entry.platforms.indexOf("tizen") === -1) {
      assert.equal(isSettingAllowed(entry, tizenCaps), false, `Tizen should hide ${key}`);
    }
  }
  for (const key of ANDROID_ONLY_NO_CAP.concat(WEBOS_ONLY_NO_CAP)) {
    assert.equal(
      isSettingAllowed(manifest.settings[key], tizenCaps),
      false,
      `Tizen must explicitly hide ${key} even without requiresCapability`
    );
  }
  assert.equal(isSettingAllowed(manifest.settings.enableTizenSmartHubPreview, tizenCaps), true);
  assert.equal(isSettingAllowed(manifest.settings.enableVoiceCapabilityFix, tizenCaps), true);
});

test("isSettingAllowed enforces platform filtering on Android (hides tizen & webos settings)", () => {
  const androidCaps = {
    hasNativeUpdater: true,
    supportsHomeChannel: true,
    supportsSystemPip: true,
    supportsFrameRateSwitch: true,
    supportsColorKeys: false,
    supportsExtendedRemoteKeys: false,
    supportsScreenWake: false,
    supportsSmartHubPreview: false,
    supportsUserAgentOverride: false,
    supportsMagicRemote: false,
    supportsNativeToast: false,
  };
  const { isSettingAllowed } = loadMetadataWithPlatform("android", androidCaps);

  for (const key of Object.keys(manifest.settings)) {
    const entry = manifest.settings[key];
    if (Array.isArray(entry.platforms) && entry.platforms.length && entry.platforms.indexOf("android") === -1) {
      assert.equal(isSettingAllowed(entry, androidCaps), false, `Android should hide ${key}`);
    }
  }
  for (const key of ANDROID_ONLY_NO_CAP) {
    assert.equal(isSettingAllowed(manifest.settings[key], androidCaps), true, `Android should show ${key}`);
  }
  assert.equal(isSettingAllowed(manifest.settings.enableTizenSmartHubPreview, androidCaps), false);
  assert.equal(isSettingAllowed(manifest.settings.enableWebosNoReloadSpeed, androidCaps), false);
});

test("isSettingAllowed enforces platform filtering on webOS (hides tizen & android settings)", () => {
  const webosCaps = {
    hasNativeUpdater: false,
    supportsColorKeys: true,
    supportsMagicRemote: true,
    supportsNativeToast: true,
    supportsExtendedRemoteKeys: false,
    supportsScreenWake: false,
    supportsSmartHubPreview: false,
    supportsUserAgentOverride: false,
    supportsHomeChannel: false,
    supportsSystemPip: false,
    supportsFrameRateSwitch: false,
  };
  const { isSettingAllowed } = loadMetadataWithPlatform("webos", webosCaps);

  for (const key of Object.keys(manifest.settings)) {
    const entry = manifest.settings[key];
    if (Array.isArray(entry.platforms) && entry.platforms.length && entry.platforms.indexOf("webos") === -1) {
      assert.equal(isSettingAllowed(entry, webosCaps), false, `webOS should hide ${key}`);
    }
  }
  for (const key of WEBOS_ONLY_NO_CAP) {
    assert.equal(isSettingAllowed(manifest.settings[key], webosCaps), true, `webOS should show ${key}`);
  }
  assert.equal(isSettingAllowed(manifest.settings.enableTizenSmartHubPreview, webosCaps), false);
  assert.equal(isSettingAllowed(manifest.settings.enableAndroidBackgroundAudio, webosCaps), false);
});

test("configPolicy.migrateConfigData preserves backwards compatibility for all 6 consolidated settings", () => {
  const migrated = configPolicy.migrateConfigData({
    version: 3,
    data: {
      enableAndroidVoiceSearch: false,
      enableAndroidWatchNext: false,
      clockMode: "always",
      clockOnlyWhenPaused: true,
      enableFixedUI: false,
      enableKeylessOriginalTitles: true,
      enableWebosExperimentalSpeed: false,
    },
  });

  assert.equal(migrated.data.enableVoiceCapabilityFix, false);
  assert.equal(migrated.data.enableAndroidHomeChannel, false);
  assert.equal(migrated.data.clockMode, "notPlaying");
  assert.equal(migrated.data.enableReducedMotion, true);
  assert.equal(migrated.data.enableNoTranslationTitles, true);
  assert.equal(migrated.data.enableWebosNoReloadSpeed, false);

  // Explicit new key always wins over legacy key
  const explicit = configPolicy.migrateConfigData({
    version: 3,
    data: {
      enableVoiceCapabilityFix: true,
      enableAndroidVoiceSearch: false,
      enableAndroidHomeChannel: true,
      enableAndroidWatchNext: false,
      enableReducedMotion: false,
      enableFixedUI: false,
      enableWebosNoReloadSpeed: true,
      enableWebosExperimentalSpeed: false,
    },
  });
  assert.equal(explicit.data.enableVoiceCapabilityFix, true);
  assert.equal(explicit.data.enableAndroidHomeChannel, true);
  assert.equal(explicit.data.enableReducedMotion, false);
  assert.equal(explicit.data.enableWebosNoReloadSpeed, true);
});
