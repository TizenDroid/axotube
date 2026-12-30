"use strict";

// --- Merged from manifest-tv-settings-sync.test.cjs ---
{
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const acorn = require("acorn");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const buildPages = require(path.join(ROOT, "scripts", "build-web-pages.cjs"));

const MANIFEST = JSON.parse(read("settings-manifest.json"));
const SCHEMA = JSON.parse(read("config-schema.json"));

function loadTreeBuilderWithGenerated(generatedSource, initialConfig = {}, capsOverride = null, webos = false) {
  const config = Object.assign({ settingsMode: "advanced" }, initialConfig);
  const hostWindow = { h5vcc: { tizentube: { GetVersion: () => "1.0", SetFrameRate() {} } } };
  const source = [
    generatedSource,
    read("mods/ui/settings/metadata.js"),
    read("mods/ui/settings/sidebarOrder.js"),
    read("mods/ui/settings/subscriptionChannels.js"),
    read("mods/ui/settings/sections.js"),
    read("mods/ui/settings/treeBuilder.js"),
  ].join("\n");

  const ctx = chrome47.createContext({
    t: (k) => k,
    AXOTUBE_VERSION: "test",
    configSchema: SCHEMA,
    configRead: (k) => config[k],
    writeClientSetting: () => true,
    getSleepTimerLabel: () => "Off",
    getPairingInfo: () => null,
    getSidebarEntries: () => [],
    getPinnedChannels: () => [{ id: "UCaaaaaaaaaaaaaaaaaaaaaa", title: "A", stored: "UCaaaaaaaaaaaaaaaaaaaaaa|A" }],
    getServiceStatus: () => ({ checked: true, service: null, proxy: null }),
    refreshStatus: () => {},
    window: hostWindow,
    nativeHost: () => hostWindow.h5vcc.tizentube,
    isWebOS: () => webos,
    isSafeModeActive: () => false,
    ...(capsOverride ? { getPlatformCapabilities: () => capsOverride } : {}),
    console,
  });

  const stripped = source
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  vm.runInContext(
    stripped + "\n;globalThis.__api = { MANIFEST_SECTIONS, MANIFEST_SETTINGS, buildSettingsTree, renderManifestSetting, isSettingAllowed, areDependenciesMet };",
    ctx,
    { filename: "treeBuilder-sync-test.js" },
  );
  return { api: ctx.__api, config };
}

function collectRenderedKeys(nodes, out = new Set()) {
  for (const node of nodes || []) {
    if (!node) continue;
    if (node.key !== undefined) out.add(node.key);
    else if (node.arrayToEdit !== undefined) out.add(node.arrayToEdit);
    else if (typeof node.value === "string" && !node.options && !node.action && !node.segment) out.add(node.value);
    if (node.arrayToEdit === undefined && Array.isArray(node.options)) collectRenderedKeys(node.options, out);
  }
  return out;
}

test("manifestSettings.generated.js represents every non-hidden setting and skips hidden keys", () => {
  const genSrc = read("mods/ui/settings/manifestSettings.generated.js");
  // Strict ES5 parse check (stripping ES module `export ` prefix)
  assert.doesNotThrow(
    () => acorn.parse(genSrc.replace(/^export /gm, ""), { ecmaVersion: 5, sourceType: "script" }),
    "manifestSettings.generated.js must be strict ES5 safe",
  );

  const h = loadTreeBuilderWithGenerated(genSrc);
  const byKey = new Map(Array.from(h.api.MANIFEST_SETTINGS, (e) => [e.key, e]));

  const expectedNonHidden = Object.entries(MANIFEST.settings)
    .filter(([, s]) => !s.hidden && s.control !== "hidden")
    .map(([k]) => k);
  const expectedHidden = Object.entries(MANIFEST.settings)
    .filter(([, s]) => s.hidden || s.control === "hidden")
    .map(([k]) => k);

  for (const key of expectedNonHidden) {
    assert.ok(byKey.has(key), `non-hidden setting "${key}" must exist in MANIFEST_SETTINGS`);
  }
  for (const key of expectedHidden) {
    assert.ok(!byKey.has(key), `hidden setting "${key}" must be excluded from MANIFEST_SETTINGS`);
  }
});

test("treeBuilder.js automatically renders every standard non-hidden manifest setting", () => {
  const genSrc = read("mods/ui/settings/manifestSettings.generated.js");
  const allCaps = {
    hasLocalProxy: true,
    hasControlServer: true,
    hasNativeUpdater: true,
    hasDialCasting: true,
    supportsUserAgentOverride: true,
    hasHardwareBackKey: true,
    supportsColorKeys: true,
    supportsExtendedRemoteKeys: true,
    supportsScreenWake: true,
    supportsFrameRateSwitch: true,
    supportsSystemPip: true,
    supportsMagicRemote: true,
    supportsNativeToast: true,
    supportsSmartHubPreview: true,
    supportsHomeChannel: true,
  };
  const h = loadTreeBuilderWithGenerated(genSrc, {
    settingsMode: "advanced",
    enableSponsorBlock: true,
    enablePatchingVideoPlayer: true,
    enablePreviews: true,
    enablePauseOnBlur: true,
    enableAudioOnlyMode: true,
    watchedVideosMode: "dim",
    enableHqThumbnails: true,
    enableAutoSubtitles: true,
    enablePanelShrink: true,
    clockMode: "always",
    enableScreenDimming: true,
    enableWhoIsWatchingMenu: true,
    enableExperimentalResolution: true,
    enableFidelityMode: true,
    autoFrameRate: true,
    syslogEnabled: true,
  }, allCaps);
  const renderedKeys = collectRenderedKeys(h.api.buildSettingsTree());

  const standardControls = new Set(["switch", "select", "range"]);
  for (const [key, s] of Object.entries(MANIFEST.settings)) {
    if (s.hidden || s.control === "hidden" || key === "settingsMode") continue;
    if (!standardControls.has(s.control)) continue;
    assert.ok(renderedKeys.has(key), `treeBuilder.js must render non-hidden manifest setting "${key}"`);
  }
});

test("adding new non-hidden settings to settings-manifest.json auto-generates and renders in TV tree", () => {
  const cloned = JSON.parse(JSON.stringify(MANIFEST));
  cloned.settings.enableSyntheticTestToggle = {
    type: "boolean",
    default: false,
    section: "playback",
    group: "Test",
    order: 99,
    label: "Synthetic test toggle",
    description: "Verifies automatic TV toggle generation.",
    control: "switch",
    tier: "simple",
  };
  cloned.settings.syntheticTestEnum = {
    type: "string",
    default: "alpha",
    section: "browse",
    group: "Test",
    order: 99,
    label: "Synthetic test picker",
    description: "Verifies automatic TV enum picker generation.",
    control: "select",
    enum: ["alpha", "beta"],
    options: { alpha: "Alpha Mode", beta: "Beta Mode" },
  };
  cloned.settings.syntheticTestRange = {
    type: "number",
    default: 20,
    section: "appearance",
    group: "Test",
    order: 99,
    label: "Synthetic test range",
    description: "Verifies automatic TV numeric range generation.",
    control: "range",
    min: 10,
    max: 50,
    step: 10,
    unit: "%",
    requiresCapability: "supportsScreenWake",
    dependsOn: ["enableSyntheticTestToggle"],
  };

  const generatedSrc = buildPages.generateTvSettingsModule(cloned);
  const h = loadTreeBuilderWithGenerated(generatedSrc, { settingsMode: "advanced", enableSyntheticTestToggle: false });
  const advKeysOff = collectRenderedKeys(h.api.buildSettingsTree());
  assert.ok(advKeysOff.has("enableSyntheticTestToggle"), "new boolean setting auto-rendered in Advanced tree");
  assert.ok(advKeysOff.has("syntheticTestEnum"), "new enum setting auto-rendered in Advanced tree");
  assert.ok(!advKeysOff.has("syntheticTestRange"), "dependent range setting hidden while parent toggle is off");

  h.config.enableSyntheticTestToggle = true;
  const advKeysOn = collectRenderedKeys(h.api.buildSettingsTree());
  assert.ok(advKeysOn.has("syntheticTestRange"), "dependent range setting auto-rendered when parent toggle is on");
  h.config.enableSyntheticTestToggle = false;

  // Simple mode auto-includes tier:'simple' synthetic toggle and excludes advanced-only synthetic enum
  h.config.settingsMode = "simple";
  const simpleKeys = collectRenderedKeys(h.api.buildSettingsTree());
  assert.ok(simpleKeys.has("enableSyntheticTestToggle"), "tier:simple setting auto-rendered in Simple mode");
  assert.ok(!simpleKeys.has("syntheticTestEnum"), "advanced-only setting excluded from Simple mode");

  // Capability gating and dependency evaluation
  const rangeEntry = Array.from(h.api.MANIFEST_SETTINGS).find((e) => e.key === "syntheticTestRange");
  assert.equal(h.api.isSettingAllowed(rangeEntry, { supportsScreenWake: false }), false);
  assert.equal(h.api.isSettingAllowed(rangeEntry, { supportsScreenWake: true }), true);
  assert.equal(h.api.areDependenciesMet(rangeEntry), false);
  h.config.enableSyntheticTestToggle = true;
  assert.equal(h.api.areDependenciesMet(rangeEntry), true);
});

test("enableAutoUnstall is declared in manifest (default true) and dist/chunks/settings.js is strict ES5", () => {
  assert.equal(MANIFEST.settings.enableAutoUnstall.type, "boolean");
  assert.equal(MANIFEST.settings.enableAutoUnstall.default, true);
  assert.equal(MANIFEST.settings.enableAutoUnstall.section, "playback");
  assert.equal(MANIFEST.settings.enableAutoUnstall.label, "Auto-fix frozen video");
  const chunkSrc = read("dist/chunks/settings.js");
  assert.doesNotThrow(
    () => acorn.parse(chunkSrc, { ecmaVersion: 5, sourceType: "script" }),
    "dist/chunks/settings.js must parse as strict ES5",
  );
});

test("syslog sits in the Experimental menu, with its server shown while it is on", () => {
  const genSrc = read("mods/ui/settings/manifestSettings.generated.js");
  const experimental = (config, caps = { hasControlServer: true }) => {
    const h = loadTreeBuilderWithGenerated(genSrc, config, caps);
    const system = h.api.buildSettingsTree().find((n) => n && n.name === "settings.sections.system.title");
    const menu = system.options.find((n) => n && n.name === "settings.submenus.experimental.title");
    assert.ok(!system.options.some((n) => n && n.value === "syslogEnabled"), "not repeated at the end of System");
    return { keys: collectRenderedKeys(menu.options), texts: Array.from(menu.options).filter((n) => n && n.text).map((n) => n.text) };
  };

  const off = experimental({ syslogEnabled: false });
  assert.ok(off.keys.has("syslogEnabled"));
  assert.ok(!off.keys.has("syslogPort"));
  assert.deepEqual(off.texts, []);

  const on = experimental({ syslogEnabled: true, syslogHost: "192.168.1.10", syslogPort: 514 });
  assert.ok(on.keys.has("syslogPort"));
  assert.deepEqual(on.texts, ["settings.syslog.target"]);
  assert.deepEqual(experimental({ syslogEnabled: true, syslogHost: "" }).texts, ["settings.syslog.noServer"]);
});

test("Watch Later and Liked Videos can be hidden as rows and as tiles on the TV", () => {
  const h = loadTreeBuilderWithGenerated(read("mods/ui/settings/manifestSettings.generated.js"), {}, {});
  const browse = h.api.buildSettingsTree().find((n) => n && n.name === "settings.sections.browse.title");
  const menu = browse.options.find((n) => n && n.name === "settings.submenus.hideElements.title");
  const library = Array.from(menu.options).find((n) => n && n.name === "settings.submenus.hideLibrary.title");
  assert.deepEqual(
    Array.from(library.options).filter((n) => /^hiddenSpecialPlaylist/.test(n.arrayToEdit)).map((n) => [n.arrayToEdit, Array.from(n.options, (o) => `${o.value}: ${o.name}`).join(", ")]),
    [
      ["hiddenSpecialPlaylistShelves", "WL: Watch Later, LL: Liked Videos"],
      ["hiddenSpecialPlaylistTiles", "WL: Watch Later, LL: Liked Videos"],
    ],
  );
});

test("Hide Elements and its submenus hold the same settings on the TV and on the phone page", () => {
  const h = loadTreeBuilderWithGenerated(read("mods/ui/settings/manifestSettings.generated.js"), {}, { hasControlServer: true });
  const browse = h.api.buildSettingsTree().find((n) => n && n.name === "settings.sections.browse.title");
  const menu = browse.options.find((n) => n && n.name === "settings.submenus.hideElements.title");
  const text = (key) => key.split(".").reduce((node, part) => node[part], JSON.parse(read("mods/translations/resources/en.json")));
  const groups = {};
  const labels = (nodes) => Array.from(nodes, (n) => (n.arrayToEdit ? MANIFEST.settings[n.arrayToEdit].label : n.name === hiddenChannels ? text(n.name) : n.name));
  // The hidden channels are a list of their own, not a submenu of settings.
  const hiddenChannels = "settings.browsing.hiddenChannels.title";
  const isSubmenu = (n) => !!n.options && !n.arrayToEdit && n.name !== hiddenChannels;
  groups["Hide Elements"] = labels(menu.options.filter((n) => !isSubmenu(n)));
  for (const sub of menu.options.filter(isSubmenu)) groups[`Hide Elements: ${text(sub.name)}`] = labels(sub.options);
  const phone = {};
  Object.values(JSON.parse(read("service/web/config-ui.json")).settings)
    .filter((s) => /^Hide Elements/.test(s.group))
    .sort((a, b) => a.order - b.order)
    .forEach((s) => { (phone[s.group] = phone[s.group] || []).push(s.label); });
  assert.deepEqual(Object.keys(phone), ["Hide Elements", "Hide Elements: Library", "Hide Elements: Subscriptions"]);
  assert.deepEqual(groups, phone);
  const all = Object.values(phone).flat();
  assert.equal(browse.options.some((n) => n && all.includes(n.name)), false, "not listed a second time outside the menu");
});

test("the log categories can be picked on the TV while detailed logs are on", () => {
  const genSrc = read("mods/ui/settings/manifestSettings.generated.js");
  const categories = (enableDebugLogs) => {
    const h = loadTreeBuilderWithGenerated(genSrc, { enableDebugLogs }, { hasControlServer: true });
    const system = h.api.buildSettingsTree().find((n) => n && n.name === "settings.sections.system.title");
    const menu = system.options.find((n) => n && n.name === "settings.submenus.experimental.title");
    return Array.from(menu.options).find((n) => n && n.arrayToEdit === "logCategories");
  };
  assert.equal(categories(false), undefined);
  const node = categories(true);
  assert.deepEqual(Array.from(node.options, (o) => o.value), Object.keys(MANIFEST.settings.logCategories.options));
  assert.equal(node.options[0].name, "Navigation");
});

test("the player buttons to hide are one list under Player Buttons", () => {
  const h = loadTreeBuilderWithGenerated(read("mods/ui/settings/manifestSettings.generated.js"), {}, { hasControlServer: true });
  const playback = h.api.buildSettingsTree().find((n) => n && n.name === "settings.sections.playback.title");
  const menu = playback.options.find((n) => n && n.name === "settings.submenus.playerButtons.title");
  const nodes = Array.from(menu.options).filter((n) => n && n.arrayToEdit === "hiddenPlayerButtons");
  assert.equal(nodes.length, 1);
  assert.deepEqual(Array.from(nodes[0].options, (o) => o.value), Object.keys(MANIFEST.settings.hiddenPlayerButtons.options));
  assert.equal(playback.options.some((n) => n && n.arrayToEdit === "hiddenPlayerButtons"), false);
});

test("the Library tabs to hide can be picked in Hide Elements > Library, once", () => {
  const genSrc = read("mods/ui/settings/manifestSettings.generated.js");
  const h = loadTreeBuilderWithGenerated(genSrc, {}, { hasControlServer: true });
  const browse = h.api.buildSettingsTree().find((n) => n && n.name === "settings.sections.browse.title");
  const menu = browse.options.find((n) => n && n.name === "settings.submenus.hideElements.title");
  const library = Array.from(menu.options).find((n) => n && n.name === "settings.submenus.hideLibrary.title");
  const nodes = Array.from(library.options).filter((n) => n && n.arrayToEdit === "hiddenLibraryTabs");
  assert.equal(nodes.length, 1);
  assert.deepEqual(Array.from(nodes[0].options, (o) => o.name), Object.values(MANIFEST.settings.hiddenLibraryTabs.options));
  assert.equal(browse.options.some((n) => n && n.arrayToEdit === "hiddenLibraryTabs"), false);
});
}

// --- Merged from settings-platform-and-dedup.test.cjs ---
{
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

  assert.equal(migrated.data.enableAndroidHomeChannel, false);
  assert.equal(migrated.data.clockMode, "notPlaying");
  assert.equal(migrated.data.enableReducedMotion, true);
  assert.equal(migrated.data.enableNoTranslationTitles, true);
  assert.equal(migrated.data.enableWebosNoReloadSpeed, false);

  // Explicit new key always wins over legacy key
  const explicit = configPolicy.migrateConfigData({
    version: 3,
    data: {
      enableAndroidHomeChannel: true,
      enableAndroidWatchNext: false,
      enableReducedMotion: false,
      enableFixedUI: false,
      enableWebosNoReloadSpeed: true,
      enableWebosExperimentalSpeed: false,
    },
  });
  assert.equal(explicit.data.enableAndroidHomeChannel, true);
  assert.equal(explicit.data.enableReducedMotion, false);
  assert.equal(explicit.data.enableWebosNoReloadSpeed, true);
});
}
