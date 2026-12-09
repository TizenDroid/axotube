"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const acorn = require(path.join(__dirname, "..", "mods", "node_modules", "acorn"));
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");

function stripEsm(src) {
  return src
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
}

function createFakeEmitter() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    dispatchEvent(evt) {
      const set = listeners.get(evt.type);
      if (set) {
        for (const fn of Array.from(set)) fn(evt);
      }
    },
  };
}

function createFakeClassList() {
  const set = new Set();
  return {
    add(c) { set.add(c); },
    remove(c) { set.delete(c); },
    contains(c) { return set.has(c); },
    toggle(c, force) {
      if (force === undefined) {
        if (set.has(c)) { set.delete(c); return false; }
        set.add(c); return true;
      }
      if (force) { set.add(c); return true; }
      set.delete(c); return false;
    },
  };
}

function loadPerformanceModeModule(initialConfig) {
  const src = fs.readFileSync(path.join(ROOT, "mods", "shared", "performanceMode.js"), "utf8");
  const emitter = createFakeEmitter();
  const store = Object.assign(
    {
      performanceMode: "off",
      enablePerformanceMode: false,
      enableReducedMotion: false,
      enableLowMemoryMode: false,
      enablePreviews: true,
      enableHqThumbnails: true,
    },
    initialConfig || {},
  );
  const writes = [];

  const configRead = (key) => store[key];
  const configWrite = (key, value) => {
    store[key] = value;
    writes.push({ key, value });
    emitter.dispatchEvent({ type: "configChange", detail: { key, value } });
    return true;
  };

  const transformed = stripEsm(src) + `
module.exports = {
  getPerformanceMode,
  isMediumPerformance,
  isPerformanceMode,
  isUltraPerformance,
  isTurboYouTubeEnabled,
  isReducedMotion,
  isLowMemory,
  previewsEnabled,
  hqThumbnailMode,
  shouldAllowDeArrow,
  shouldAllowAvatarUpgrade,
  shouldAllowFocusPrefetch,
  shouldAllowIdlePrewarm,
  shouldAllowThumbnailFallbackProbe,
  getDomBusCoalesceMs,
  initPerformanceMode,
  destroyPerformanceMode,
};
`;

  const sandbox = {
    configRead,
    configWrite,
    configChangeEmitter: emitter,
    module: { exports: {} },
    console,
  };
  vm.runInNewContext(transformed, sandbox, { filename: "performanceMode.js" });
  return { mod: sandbox.module.exports, store, writes, emitter, configRead, configWrite };
}

function loadYoutubeTurboModule(perfEnv) {
  const src = fs.readFileSync(path.join(ROOT, "mods", "features", "youtubeTurbo.js"), "utf8");
  const transformed = stripEsm(src) + `
module.exports = {
  TURBO_TIER_A_FLAGS,
  TURBO_TIER_B_FLAGS,
  TURBO_FLAGS,
  readEarlyPerformanceMode,
  installEarlyYoutubeTurbo,
  applyTurboBodyClasses,
  applyYoutubeTurbo,
  initYoutubeTurbo,
  destroyYoutubeTurbo,
};
`;

  const sandbox = {
    configChangeEmitter: perfEnv.emitter,
    getPerformanceMode: perfEnv.mod.getPerformanceMode,
    module: { exports: {} },
    console,
    Object,
    Array,
    JSON,
  };
  vm.runInNewContext(transformed, sandbox, { filename: "youtubeTurbo.js" });
  return sandbox.module.exports;
}

test("1. settings-manifest.json defines performanceMode and preserves legacy keys", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, "settings-manifest.json"), "utf8"),
  );
  const s = manifest.settings;
  assert.ok(s.performanceMode, "performanceMode must exist in settings-manifest.json");
  assert.equal(s.performanceMode.type, "string");
  assert.equal(s.performanceMode.default, "off");
  assert.deepEqual(s.performanceMode.enum, ["off", "medium", "balanced", "ultra"]);
  assert.equal(s.performanceMode.section, "system");
  assert.equal(s.performanceMode.group, "Speed & Memory");
  assert.equal(s.performanceMode.order, 9);
  assert.equal(s.performanceMode.tier, "simple");
  assert.equal(s.performanceMode.control, "select");
  assert.deepEqual(s.performanceMode.options, {
    off: "Off",
    medium: "Medium (Keep Visuals)",
    balanced: "Balanced (Old TVs)",
    ultra: "Ultra (Max Speed)",
  });

  // Backward-compatible legacy keys remain present
  assert.ok(s.enablePerformanceMode, "enablePerformanceMode must remain");
  assert.ok(s.enableLowMemoryMode, "enableLowMemoryMode must remain");
  assert.ok(s.enableReducedMotion, "enableReducedMotion must remain");
});

test("2. shared/configPolicy.js is strict ES5 and migrates legacy enablePerformanceMode", () => {
  const policySrc = fs.readFileSync(path.join(ROOT, "shared", "configPolicy.js"), "utf8");
  assert.doesNotThrow(
    () => acorn.parse(policySrc, { ecmaVersion: 5 }),
    "shared/configPolicy.js must be strict ES5 (Node 4 compatible)",
  );

  const policy = require(path.join(ROOT, "shared", "configPolicy.js"));
  assert.equal(policy.validateConfigValue("performanceMode", "off"), true);
  assert.equal(policy.validateConfigValue("performanceMode", "medium"), true);
  assert.equal(policy.validateConfigValue("performanceMode", "balanced"), true);
  assert.equal(policy.validateConfigValue("performanceMode", "ultra"), true);
  assert.equal(policy.validateConfigValue("performanceMode", "turbo"), false);
  assert.equal(policy.validateConfigValue("performanceMode", true), false);

  // Legacy migration: enablePerformanceMode=true without performanceMode -> "balanced"
  const migrated = policy.migrateConfigData({
    version: 3,
    data: { enablePerformanceMode: true },
  });
  assert.equal(migrated.data.performanceMode, "balanced");

  // Explicit performanceMode="ultra" is preserved
  const explicitUltra = policy.migrateConfigData({
    version: 3,
    data: { enablePerformanceMode: true, performanceMode: "ultra" },
  });
  assert.equal(explicitUltra.data.performanceMode, "ultra");

  // Explicit performanceMode="off" is not overwritten by legacy enablePerformanceMode=true
  const explicitOff = policy.migrateConfigData({
    version: 3,
    data: { enablePerformanceMode: true, performanceMode: "off" },
  });
  assert.equal(explicitOff.data.performanceMode, "off");

  // Explicit performanceMode="medium" is preserved
  const explicitMedium = policy.migrateConfigData({
    version: 3,
    data: { enablePerformanceMode: false, performanceMode: "medium" },
  });
  assert.equal(explicitMedium.data.performanceMode, "medium");
});

test("3. Settings UI wiring: sections.js, metadata.js, and en.json", () => {
  const sectionsSrc = fs.readFileSync(
    path.join(ROOT, "mods", "ui", "settings", "sections.js"),
    "utf8",
  );
  assert.match(
    sectionsSrc,
    /speedMemorySub\s*=\s*sec\("settings\.submenus\.speedMemory",\s*"SPARK",\s*picks\(\["performanceMode",\s*"enablePerformanceMode"/,
    "performanceMode must be first in speedMemorySub",
  );

  const metadataSrc = fs.readFileSync(
    path.join(ROOT, "mods", "ui", "settings", "metadata.js"),
    "utf8",
  );
  assert.match(
    metadataSrc,
    /performanceMode:\s*"SPARK"/,
    "performanceMode icon must be registered in metadata.js",
  );

  const en = JSON.parse(
    fs.readFileSync(path.join(ROOT, "mods", "translations", "resources", "en.json"), "utf8"),
  );
  assert.ok(en.settings.system.performanceMode, "en.json must define settings.system.performanceMode");
  assert.equal(en.settings.system.performanceMode.off, "Off");
  assert.equal(en.settings.system.performanceMode.medium, "Medium (Keep Visuals)");
  assert.equal(en.settings.system.performanceMode.balanced, "Balanced (Old TVs)");
  assert.equal(en.settings.system.performanceMode.ultra, "Ultra (Max Speed)");
});

test("4. mods/shared/performanceMode.js implements exact export contract across all 4 tiers", () => {
  // Mode: off
  let env = loadPerformanceModeModule({
    performanceMode: "off",
    enablePerformanceMode: false,
    enableHqThumbnails: true,
    enablePreviews: true,
  });
  assert.equal(env.mod.getPerformanceMode(), "off");
  assert.equal(env.mod.isPerformanceMode(), false);
  assert.equal(env.mod.isUltraPerformance(), false);
  assert.equal(env.mod.isTurboYouTubeEnabled(), false);
  assert.equal(env.mod.hqThumbnailMode(), "eager");
  assert.equal(env.mod.previewsEnabled(), true);
  assert.equal(env.mod.shouldAllowDeArrow(), true);
  assert.equal(env.mod.shouldAllowAvatarUpgrade(), true);
  assert.equal(env.mod.shouldAllowFocusPrefetch(), true);
  assert.equal(env.mod.shouldAllowIdlePrewarm(), true);
  assert.equal(env.mod.shouldAllowThumbnailFallbackProbe(), true);
  assert.equal(env.mod.isMediumPerformance(), false);
  assert.equal(env.mod.getDomBusCoalesceMs(), 0);

  // Mode: medium (Keep Visuals)
  env = loadPerformanceModeModule({
    performanceMode: "medium",
    enablePerformanceMode: false,
    enableHqThumbnails: true,
    enablePreviews: true,
  });
  assert.equal(env.mod.getPerformanceMode(), "medium");
  assert.equal(env.mod.isMediumPerformance(), true);
  assert.equal(env.mod.isPerformanceMode(), false);
  assert.equal(env.mod.isUltraPerformance(), false);
  assert.equal(env.mod.isTurboYouTubeEnabled(), true);
  assert.equal(env.mod.isReducedMotion(), false);
  assert.equal(env.mod.isLowMemory(), false);
  assert.equal(env.mod.hqThumbnailMode(), "eager");
  assert.equal(env.mod.previewsEnabled(), true);
  assert.equal(env.mod.shouldAllowDeArrow(), true);
  assert.equal(env.mod.shouldAllowAvatarUpgrade(), true);
  assert.equal(env.mod.shouldAllowFocusPrefetch(), true);
  assert.equal(env.mod.shouldAllowIdlePrewarm(), true);
  assert.equal(env.mod.shouldAllowThumbnailFallbackProbe(), false);
  assert.equal(env.mod.getDomBusCoalesceMs(), 32);

  // Mode: balanced
  env = loadPerformanceModeModule({
    performanceMode: "balanced",
    enableHqThumbnails: true,
    enablePreviews: true,
  });
  assert.equal(env.mod.getPerformanceMode(), "balanced");
  assert.equal(env.mod.isPerformanceMode(), true);
  assert.equal(env.mod.isUltraPerformance(), false);
  assert.equal(env.mod.isTurboYouTubeEnabled(), true);
  assert.equal(env.mod.isReducedMotion(), true);
  assert.equal(env.mod.isLowMemory(), true);
  assert.equal(env.mod.hqThumbnailMode(), "hover");
  assert.equal(env.mod.previewsEnabled(), false);
  assert.equal(env.mod.shouldAllowDeArrow(), true);
  assert.equal(env.mod.shouldAllowAvatarUpgrade(), true);
  assert.equal(env.mod.shouldAllowFocusPrefetch(), false);
  assert.equal(env.mod.shouldAllowIdlePrewarm(), false);
  assert.equal(env.mod.shouldAllowThumbnailFallbackProbe(), false);
  assert.equal(env.mod.getDomBusCoalesceMs(), 50);

  // Mode: ultra
  env = loadPerformanceModeModule({
    performanceMode: "ultra",
    enableHqThumbnails: true,
    enablePreviews: true,
  });
  assert.equal(env.mod.getPerformanceMode(), "ultra");
  assert.equal(env.mod.isPerformanceMode(), true);
  assert.equal(env.mod.isUltraPerformance(), true);
  assert.equal(env.mod.isTurboYouTubeEnabled(), true);
  assert.equal(env.mod.hqThumbnailMode(), "off");
  assert.equal(env.mod.previewsEnabled(), false);
  assert.equal(env.mod.shouldAllowDeArrow(), false);
  assert.equal(env.mod.shouldAllowAvatarUpgrade(), false);
  assert.equal(env.mod.shouldAllowFocusPrefetch(), false);
  assert.equal(env.mod.shouldAllowIdlePrewarm(), false);
  assert.equal(env.mod.shouldAllowThumbnailFallbackProbe(), false);
  assert.equal(env.mod.getDomBusCoalesceMs(), 100);

  // Legacy fallback: enablePerformanceMode=true when performanceMode="off"
  env = loadPerformanceModeModule({
    performanceMode: "off",
    enablePerformanceMode: true,
  });
  assert.equal(env.mod.getPerformanceMode(), "balanced");
  assert.equal(env.mod.isPerformanceMode(), true);

  // Bidirectional sync on configChange
  env = loadPerformanceModeModule({
    performanceMode: "off",
    enablePerformanceMode: false,
    enableReducedMotion: true,
    enableLowMemoryMode: true,
  });
  env.mod.initPerformanceMode();

  env.configWrite("performanceMode", "ultra");
  assert.equal(env.store.enablePerformanceMode, true);

  env.configWrite("performanceMode", "off");
  assert.equal(env.store.enablePerformanceMode, false);
  assert.equal(env.store.enableReducedMotion, false);
  assert.equal(env.store.enableLowMemoryMode, false);

  env.configWrite("enablePerformanceMode", true);
  assert.equal(env.store.performanceMode, "balanced");

  env.configWrite("enablePerformanceMode", false);
  assert.equal(env.store.performanceMode, "off");

  // Writing enablePerformanceMode=false must NOT overwrite performanceMode="medium"
  env.configWrite("performanceMode", "medium");
  assert.equal(env.store.enablePerformanceMode, false);
  env.configWrite("enablePerformanceMode", false);
  assert.equal(env.store.performanceMode, "medium");

  // Switching from balanced to medium clears enablePerformanceMode without resetting to off
  env.configWrite("performanceMode", "balanced");
  assert.equal(env.store.enablePerformanceMode, true);
  env.configWrite("performanceMode", "medium");
  assert.equal(env.store.performanceMode, "medium");
  assert.equal(env.store.enablePerformanceMode, false);
  env.mod.destroyPerformanceMode();
});

test("5. youtubeTurbo.js is strict ES5, has 0 MutationObserver/setInterval, and patches/restores all 28 flags cleanly", () => {
  const turboSrc = fs.readFileSync(
    path.join(ROOT, "mods", "features", "youtubeTurbo.js"),
    "utf8",
  );
  assert.doesNotThrow(
    () => acorn.parse(stripEsm(turboSrc), { ecmaVersion: 5 }),
    "mods/features/youtubeTurbo.js must parse as strict ES5",
  );
  const strippedComments = turboSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.equal(/\bMutationObserver\b/.test(strippedComments), false);
  assert.equal(/(?:^|[^\w.])(?:window\.)?setInterval\s*\(/m.test(strippedComments), false);

  const perfEnv = loadPerformanceModeModule({ performanceMode: "balanced" });
  perfEnv.mod.initPerformanceMode();
  const turbo = loadYoutubeTurboModule(perfEnv);

  // Verify early localStorage reader
  assert.equal(
    turbo.readEarlyPerformanceMode({
      localStorage: {
        "axotube:config:v2": JSON.stringify({ version: 3, data: { performanceMode: "ultra" } }),
      },
    }),
    "ultra",
  );
  assert.equal(
    turbo.readEarlyPerformanceMode({
      localStorage: {
        "axotube:config:v2": JSON.stringify({ enablePerformanceMode: true }),
      },
    }),
    "balanced",
  );
  assert.equal(
    turbo.readEarlyPerformanceMode({
      localStorage: {
        "axotube:config:v2": "{bad-json",
      },
    }),
    "off",
  );

  // Simulate pre-boot early install BEFORE ytcfg / environment / tectonicConfig exist
  const fakeWin = {
    localStorage: {
      "axotube:config:v2": JSON.stringify({ version: 3, data: { performanceMode: "balanced" } }),
    },
  };
  const fakeDoc = { body: { classList: createFakeClassList() } };

  assert.equal(turbo.installEarlyYoutubeTurbo(fakeWin), true);

  // Now YouTube scripts define ytcfg, environment, and tectonicConfig
  const ytcfgStore = {
    LIVING_ROOM_APP_QUALITY: "TV_APP_QUALITY_FULL_ANIMATION",
    enable_animation: true,
    web_attention_logging_enabled: true,
    EXPERIMENT_FLAGS: {
      web_prefetch_preload_video: true,
      web_session_replay_sample_rate: 0.5,
    },
  };
  fakeWin.ytcfg = {
    d() { return ytcfgStore; },
    set(k, v) {
      if (typeof k === "object" && k) Object.assign(ytcfgStore, k);
      else ytcfgStore[k] = v;
    },
  };
  fakeWin.environment = {
    feature_switches: {
      is_limited_animation: false,
      enable_memory_saving_mode: false,
      csi_on_gel: true,
    },
    flags: {
      enable_on_focus_play_iff_paused: true,
    },
  };
  fakeWin.tectonicConfig = {
    featureSwitches: {
      web_component_pruning: false,
      web_tracing_enabled_spans: ["browse", "watch"],
    },
  };

  // Every single TURBO_FLAGS key must be applied immediately upon assignment (26 flags: web_component_pruning & cow_optimize_idom_compat removed)
  const expectedKeys = Object.keys(turbo.TURBO_FLAGS);
  assert.equal(expectedKeys.length, 26);
  assert.equal("web_component_pruning" in turbo.TURBO_FLAGS, false);
  assert.equal("cow_optimize_idom_compat" in turbo.TURBO_FLAGS, false);
  for (const key of expectedKeys) {
    assert.deepEqual(ytcfgStore[key], turbo.TURBO_FLAGS[key], `ytcfg.d().${key} patched`);
    assert.deepEqual(ytcfgStore.EXPERIMENT_FLAGS[key], turbo.TURBO_FLAGS[key], `EXPERIMENT_FLAGS.${key} patched`);
    assert.deepEqual(fakeWin.environment.feature_switches[key], turbo.TURBO_FLAGS[key], `env.feature_switches.${key} patched`);
    assert.deepEqual(fakeWin.environment.flags[key], turbo.TURBO_FLAGS[key], `env.flags.${key} patched`);
    assert.deepEqual(fakeWin.tectonicConfig.featureSwitches[key], turbo.TURBO_FLAGS[key], `tectonicConfig.featureSwitches.${key} patched`);
  }

  // Init full youtubeTurbo (hands off from early state) and verify body classes
  turbo.initYoutubeTurbo(fakeWin, fakeDoc);
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-balanced"), true);
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-ultra"), false);

  // Switch to ultra
  perfEnv.configWrite("performanceMode", "ultra");
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-balanced"), true);
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-ultra"), true);

  // Switch back to off -> body classes removed AND original flag values cleanly restored
  perfEnv.configWrite("performanceMode", "off");
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-balanced"), false);
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-ultra"), false);

  assert.equal(ytcfgStore.LIVING_ROOM_APP_QUALITY, "TV_APP_QUALITY_FULL_ANIMATION");
  assert.equal(ytcfgStore.enable_animation, true);
  assert.equal(ytcfgStore.web_attention_logging_enabled, true);
  assert.equal(Object.prototype.hasOwnProperty.call(ytcfgStore, "steel_limited_animation"), false);
  assert.equal(ytcfgStore.EXPERIMENT_FLAGS.web_prefetch_preload_video, true);
  assert.equal(ytcfgStore.EXPERIMENT_FLAGS.web_session_replay_sample_rate, 0.5);
  assert.equal(fakeWin.environment.feature_switches.is_limited_animation, false);
  assert.equal(fakeWin.environment.feature_switches.csi_on_gel, true);
  assert.equal(fakeWin.environment.flags.enable_on_focus_play_iff_paused, true);
  assert.equal(fakeWin.tectonicConfig.featureSwitches.web_component_pruning, false);
  assert.deepEqual(fakeWin.tectonicConfig.featureSwitches.web_tracing_enabled_spans, ["browse", "watch"]);

  turbo.destroyYoutubeTurbo(fakeWin, fakeDoc);
  perfEnv.mod.destroyPerformanceMode();
});

test("6. mods/early.js installs early YouTube Turbo hooks", () => {
  const earlySrc = fs.readFileSync(path.join(ROOT, "mods", "early.js"), "utf8");
  assert.match(earlySrc, /installEarlyYoutubeTurbo/);
});

test("7. mods/ui/ui.css contains balanced and ultra turbo rules without contain: paint", () => {
  const cssSrc = fs.readFileSync(path.join(ROOT, "mods", "ui", "ui.css"), "utf8");
  assert.match(cssSrc, /body\.axotube-perf-balanced\s+div\.NUDen/);
  assert.match(cssSrc, /body\.axotube-perf-balanced\s+yt-virtual-list/);
  assert.match(cssSrc, /body\.axotube-perf-balanced\s+ytlr-tile-renderer[\s\S]*?contain:\s*layout style;/);
  assert.equal(/contain:\s*[^;]*paint/i.test(cssSrc), false, "Must NOT use contain: paint");
  assert.match(cssSrc, /body\.axotube-perf-balanced\s+ytlr-playback-preview\s*\{\s*display:\s*none\s*!important;/);
  assert.match(cssSrc, /body\.axotube-perf-ultra[\s\S]*?box-shadow:\s*none\s*!important;/);
  assert.match(cssSrc, /body\.axotube-perf-ultra[\s\S]*?backdrop-filter:\s*none\s*!important;/);
  assert.match(cssSrc, /body\.axotube-perf-ultra[\s\S]*?-webkit-backdrop-filter:\s*none\s*!important;/);
});

test("8. Hot-path fixes in mods/ui/ui.js, mods/ui/theme.js, and mods/userScript.js", () => {
  // ui.js: isPipPlaying() before querySelector on ArrowRight + throttled armDimmingTimer
  const uiSrc = fs.readFileSync(path.join(ROOT, "mods", "ui", "ui.js"), "utf8");
  assert.match(
    uiSrc,
    /if\s*\(\s*isPipPlaying\(\)\s*&&\s*document\.querySelector\("ytlr-search-text-box > \.zylon-focus"\)\s*\)/,
    "ui.js must check isPipPlaying() before querySelector on ArrowRight",
  );
  assert.match(uiSrc, /DIM_ARM_THROTTLE_MS\s*=\s*1000/);
  assert.match(uiSrc, /key === "performanceMode"/);

  // theme.js: caches lastAppliedCss and skips setStyle when CSS is unchanged
  const themeSrc = fs.readFileSync(path.join(ROOT, "mods", "ui", "theme.js"), "utf8");
  let setStyleCalls = 0;
  const themeStore = {
    routeColor: "#0f0f0f",
    routeBackgroundUrl: "",
    useCustomBackground: false,
    themePreset: "default",
    textTheme: "default",
  };
  const themeSandbox = {
    configRead: (k) => themeStore[k],
    configChangeEmitter: createFakeEmitter(),
    setStyle: () => { setStyleCalls += 1; },
    removeStyle: () => {},
    subscribeRoute: () => () => {},
    scheduleTimeout: () => () => {},
    URL,
    module: { exports: {} },
  };
  const themeTransformed = stripEsm(themeSrc) + "\nmodule.exports = { updateStyle, destroyTheme };\n";
  vm.runInNewContext(themeTransformed, themeSandbox, { filename: "theme.js" });

  themeSandbox.module.exports.updateStyle();
  themeSandbox.module.exports.updateStyle();
  themeSandbox.module.exports.updateStyle();
  assert.equal(setStyleCalls, 1, "updateStyle must skip DOM rewrites when CSS is unchanged");

  themeStore.themePreset = "navy";
  themeSandbox.module.exports.updateStyle();
  assert.equal(setStyleCalls, 2, "updateStyle must rewrite when CSS actually changes");

  themeSandbox.module.exports.destroyTheme();
  themeSandbox.module.exports.updateStyle();
  assert.equal(setStyleCalls, 3, "destroyTheme must clear CSS cache so next updateStyle writes");

  // userScript.js: registers youtubeTurbo in pre-boot and gates idle prewarm
  const usSrc = fs.readFileSync(path.join(ROOT, "mods", "userScript.js"), "utf8");
  assert.match(usSrc, /id:\s*"youtubeTurbo",\s*stage:\s*"pre-boot"/);
  assert.match(usSrc, /shouldAllowIdlePrewarm\(\)/);
  assert.match(usSrc, /shouldAllowFocusPrefetch\(\)/);
});

test("9. Zero em-dashes (U+2014) in all modified and created files", () => {
  const ownedFiles = [
    "settings-manifest.json",
    "shared/configPolicy.js",
    "mods/shared/performanceMode.js",
    "mods/ui/settings/sections.js",
    "mods/ui/settings/metadata.js",
    "mods/translations/resources/en.json",
    "mods/features/youtubeTurbo.js",
    "mods/early.js",
    "mods/ui/ui.js",
    "mods/ui/ui.css",
    "mods/ui/theme.js",
    "mods/userScript.js",
    "tests/v1630-perf1-youtube-turbo.test.cjs",
  ];
  for (const rel of ownedFiles) {
    const content = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.equal(content.includes("\u2014"), false, `${rel} must not contain U+2014 em-dash`);
  }
});

test("10. Pass 2: youtubeTurbo.js and ui.js persist body classes across Leanback body.className overwrites", () => {
  const ytSrc = fs.readFileSync(path.join(ROOT, "mods", "features", "youtubeTurbo.js"), "utf8");
  assert.match(ytSrc, /import\s*\{\s*subscribeBodyClass\s*\}\s*from\s*"\.\.\/shared\/domBus\.js"/);

  let mode = "ultra";
  let bodyClassCb = null;
  let unsubCalls = 0;
  const classes = new Set();
  const fakeDoc = {
    body: {
      classList: {
        contains: (c) => classes.has(c),
        toggle: (c, force) => {
          if (force) classes.add(c);
          else classes.delete(c);
        },
      },
    },
  };
  const fakeWin = {};

  const transformed = ytSrc
    .replace(/import\s*\{[^}]+\}\s*from\s*"\.\.\/config\.js";/g, "")
    .replace(/import\s*\{[^}]+\}\s*from\s*"\.\.\/shared\/performanceMode\.js";/g, "")
    .replace(/import\s*\{[^}]+\}\s*from\s*"\.\.\/shared\/domBus\.js";/g, "")
    .replace(/export\s+var\s+/g, "var ")
    .replace(/export\s+function\s+/g, "function ");

  const sandbox = {
    module: { exports: {} },
    exports: {},
    window: fakeWin,
    document: fakeDoc,
    configChangeEmitter: { addEventListener: () => {}, removeEventListener: () => {} },
    getPerformanceMode: () => mode,
    subscribeBodyClass: (cb) => {
      bodyClassCb = cb;
      return () => {
        unsubCalls++;
        bodyClassCb = null;
      };
    },
  };
  vm.runInNewContext(
    transformed + "\nmodule.exports = { initYoutubeTurbo, applyYoutubeTurbo, destroyYoutubeTurbo };",
    sandbox
  );

  sandbox.module.exports.initYoutubeTurbo(fakeWin, fakeDoc);
  assert.equal(classes.has("axotube-perf-balanced"), true);
  assert.equal(classes.has("axotube-perf-ultra"), true);
  assert.equal(typeof bodyClassCb, "function", "must subscribe to subscribeBodyClass when active");

  // Simulate YouTube TV Leanback overwriting document.body.className on route change
  classes.clear();
  classes.add("WEB_PAGE_TYPE_BROWSE");
  bodyClassCb();
  assert.equal(classes.has("axotube-perf-balanced"), true, "must restore axotube-perf-balanced");
  assert.equal(classes.has("axotube-perf-ultra"), true, "must restore axotube-perf-ultra");

  // Switching to off must remove classes and unsubscribe
  mode = "off";
  sandbox.module.exports.applyYoutubeTurbo(fakeWin, fakeDoc);
  assert.equal(classes.has("axotube-perf-balanced"), false);
  assert.equal(classes.has("axotube-perf-ultra"), false);
  assert.equal(unsubCalls, 1, "must unsubscribe body class observer when mode is off");

  // Re-enabling balanced and destroying must also unsubscribe
  mode = "balanced";
  sandbox.module.exports.applyYoutubeTurbo(fakeWin, fakeDoc);
  assert.equal(typeof bodyClassCb, "function");
  sandbox.module.exports.destroyYoutubeTurbo(fakeWin, fakeDoc);
  assert.equal(unsubCalls, 2, "destroyYoutubeTurbo must unsubscribe body class observer");

  const uiSrc = fs.readFileSync(path.join(ROOT, "mods", "ui", "ui.js"), "utf8");
  assert.match(uiSrc, /function syncUiClassObserver\(/);
  assert.match(uiSrc, /disconnectUiClassObserver\(\)/);
});
test("11. Medium performance mode strips Tier A only, preserves Tier B/visuals, switches dynamically, and persists body class", () => {
  const perfEnv = loadPerformanceModeModule({
    performanceMode: "medium",
    enablePerformanceMode: false,
    enableHqThumbnails: true,
    enablePreviews: true,
  });
  perfEnv.mod.initPerformanceMode();
  const turbo = loadYoutubeTurboModule(perfEnv);

  // Early localStorage reader recognizes "medium"
  assert.equal(
    turbo.readEarlyPerformanceMode({
      localStorage: {
        "axotube:config:v2": JSON.stringify({ version: 3, data: { performanceMode: "medium" } }),
      },
    }),
    "medium",
  );

  // Pre-boot early install in medium mode
  const fakeWin = {
    localStorage: {
      "axotube:config:v2": JSON.stringify({ version: 3, data: { performanceMode: "medium" } }),
    },
  };
  const fakeDoc = { body: { classList: createFakeClassList() } };

  assert.equal(turbo.installEarlyYoutubeTurbo(fakeWin), true);

  const ytcfgStore = {
    LIVING_ROOM_APP_QUALITY: "TV_APP_QUALITY_FULL_ANIMATION",
    enable_animation: true,
    web_attention_logging_enabled: true,
    enable_high_performance_list: false,
    EXPERIMENT_FLAGS: {
      web_prefetch_preload_video: true,
      web_session_replay_sample_rate: 0.5,
    },
  };
  fakeWin.ytcfg = {
    d() { return ytcfgStore; },
    set(k, v) {
      if (typeof k === "object" && k) Object.assign(ytcfgStore, k);
      else ytcfgStore[k] = v;
    },
  };
  fakeWin.environment = {
    feature_switches: {
      is_limited_animation: false,
      enable_memory_saving_mode: false,
      csi_on_gel: true,
    },
    flags: {
      enable_on_focus_play_iff_paused: true,
    },
  };
  fakeWin.tectonicConfig = {
    featureSwitches: {
      web_component_pruning: false,
      web_tracing_enabled_spans: ["browse", "watch"],
      enable_animation: true,
    },
  };

  const tierAKeys = Object.keys(turbo.TURBO_TIER_A_FLAGS);
  const tierBKeys = Object.keys(turbo.TURBO_TIER_B_FLAGS);
  assert.equal(tierAKeys.length, 15);
  assert.equal(tierBKeys.length, 11);

  // In medium mode: ALL Tier A flags must be patched
  for (const key of tierAKeys) {
    assert.deepEqual(ytcfgStore[key], turbo.TURBO_TIER_A_FLAGS[key], `medium ytcfg.d().${key} patched`);
    assert.deepEqual(ytcfgStore.EXPERIMENT_FLAGS[key], turbo.TURBO_TIER_A_FLAGS[key], `medium EXPERIMENT_FLAGS.${key} patched`);
    assert.deepEqual(fakeWin.environment.feature_switches[key], turbo.TURBO_TIER_A_FLAGS[key], `medium env.feature_switches.${key} patched`);
    assert.deepEqual(fakeWin.environment.flags[key], turbo.TURBO_TIER_A_FLAGS[key], `medium env.flags.${key} patched`);
    assert.deepEqual(fakeWin.tectonicConfig.featureSwitches[key], turbo.TURBO_TIER_A_FLAGS[key], `medium tectonicConfig.featureSwitches.${key} patched`);
  }

  // In medium mode: Tier B flags must remain untouched (original values preserved, unowned keys absent)
  assert.equal(ytcfgStore.LIVING_ROOM_APP_QUALITY, "TV_APP_QUALITY_FULL_ANIMATION");
  assert.equal(ytcfgStore.enable_animation, true);
  assert.equal(Object.prototype.hasOwnProperty.call(ytcfgStore, "steel_limited_animation"), false);
  assert.equal(ytcfgStore.EXPERIMENT_FLAGS.web_prefetch_preload_video, true);
  assert.equal(fakeWin.environment.feature_switches.is_limited_animation, false);
  assert.equal(fakeWin.environment.feature_switches.enable_memory_saving_mode, false);
  assert.equal(fakeWin.environment.flags.enable_on_focus_play_iff_paused, true);
  assert.equal(fakeWin.tectonicConfig.featureSwitches.enable_animation, true);

  // Init full youtubeTurbo -> axotube-perf-medium ONLY
  turbo.initYoutubeTurbo(fakeWin, fakeDoc);
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-medium"), true);
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-balanced"), false);
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-ultra"), false);

  // Dynamic switch: medium -> balanced -> Tier B flags now patched, body class switches
  perfEnv.configWrite("performanceMode", "balanced");
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-medium"), false);
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-balanced"), true);
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-ultra"), false);
  for (const key of tierBKeys) {
    assert.deepEqual(ytcfgStore[key], turbo.TURBO_TIER_B_FLAGS[key], `balanced ytcfg.d().${key} patched`);
  }

  // Dynamic switch: balanced -> ultra
  perfEnv.configWrite("performanceMode", "ultra");
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-medium"), false);
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-balanced"), true);
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-ultra"), true);

  // Dynamic switch: ultra -> medium -> Tier B flags MUST be cleanly restored while Tier A stays patched!
  perfEnv.configWrite("performanceMode", "medium");
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-medium"), true);
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-balanced"), false);
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-ultra"), false);
  assert.equal(ytcfgStore.LIVING_ROOM_APP_QUALITY, "TV_APP_QUALITY_FULL_ANIMATION");
  assert.equal(ytcfgStore.enable_animation, true);
  assert.equal(Object.prototype.hasOwnProperty.call(ytcfgStore, "steel_limited_animation"), false);
  assert.equal(ytcfgStore.EXPERIMENT_FLAGS.web_prefetch_preload_video, true);
  assert.equal(fakeWin.environment.feature_switches.is_limited_animation, false);
  assert.equal(fakeWin.environment.flags.enable_on_focus_play_iff_paused, true);
  assert.equal(fakeWin.tectonicConfig.featureSwitches.enable_animation, true);
  for (const key of tierAKeys) {
    assert.deepEqual(ytcfgStore[key], turbo.TURBO_TIER_A_FLAGS[key], `ultra->medium keeps Tier A ${key}`);
  }

  // Dynamic switch: medium -> off -> Tier A flags cleanly restored too
  perfEnv.configWrite("performanceMode", "off");
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-medium"), false);
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-balanced"), false);
  assert.equal(fakeDoc.body.classList.contains("axotube-perf-ultra"), false);
  assert.equal(ytcfgStore.web_attention_logging_enabled, true);
  assert.equal(ytcfgStore.enable_high_performance_list, false);
  assert.equal(ytcfgStore.EXPERIMENT_FLAGS.web_session_replay_sample_rate, 0.5);
  assert.equal(fakeWin.environment.feature_switches.csi_on_gel, true);
  assert.equal(fakeWin.tectonicConfig.featureSwitches.web_component_pruning, false);
  assert.deepEqual(fakeWin.tectonicConfig.featureSwitches.web_tracing_enabled_spans, ["browse", "watch"]);

  turbo.destroyYoutubeTurbo(fakeWin, fakeDoc);
  perfEnv.mod.destroyPerformanceMode();

  // Verify axotube-perf-medium persists across Leanback body.className overwrite
  const ytSrc = fs.readFileSync(path.join(ROOT, "mods", "features", "youtubeTurbo.js"), "utf8");
  let obsMode = "medium";
  let bodyClassCb = null;
  const classes = new Set();
  const obsDoc = {
    body: {
      classList: {
        contains: (c) => classes.has(c),
        toggle: (c, force) => {
          if (force) classes.add(c);
          else classes.delete(c);
        },
      },
    },
  };
  const obsWin = {};
  const transformed = ytSrc
    .replace(/import\s*\{[^}]+\}\s*from\s*"\.\.\/config\.js";/g, "")
    .replace(/import\s*\{[^}]+\}\s*from\s*"\.\.\/shared\/performanceMode\.js";/g, "")
    .replace(/import\s*\{[^}]+\}\s*from\s*"\.\.\/shared\/domBus\.js";/g, "")
    .replace(/export\s+var\s+/g, "var ")
    .replace(/export\s+function\s+/g, "function ");
  const obsSandbox = {
    module: { exports: {} },
    exports: {},
    window: obsWin,
    document: obsDoc,
    configChangeEmitter: { addEventListener: () => {}, removeEventListener: () => {} },
    getPerformanceMode: () => obsMode,
    subscribeBodyClass: (cb) => {
      bodyClassCb = cb;
      return () => { bodyClassCb = null; };
    },
  };
  vm.runInNewContext(
    transformed + "\nmodule.exports = { initYoutubeTurbo, destroyYoutubeTurbo };",
    obsSandbox,
  );
  obsSandbox.module.exports.initYoutubeTurbo(obsWin, obsDoc);
  assert.equal(classes.has("axotube-perf-medium"), true);
  assert.equal(classes.has("axotube-perf-balanced"), false);
  assert.equal(classes.has("axotube-perf-ultra"), false);
  classes.clear();
  classes.add("WEB_PAGE_TYPE_BROWSE");
  bodyClassCb();
  assert.equal(classes.has("axotube-perf-medium"), true, "must restore axotube-perf-medium after className overwrite");
  assert.equal(classes.has("axotube-perf-balanced"), false);
  assert.equal(classes.has("axotube-perf-ultra"), false);
  obsSandbox.module.exports.destroyYoutubeTurbo(obsWin, obsDoc);

  // Verify ui.css medium rules
  const cssSrc = fs.readFileSync(path.join(ROOT, "mods", "ui", "ui.css"), "utf8");
  assert.match(cssSrc, /body\.axotube-perf-medium\s+ytlr-tile-renderer[\s\S]*?contain:\s*layout style;/);
  assert.match(cssSrc, /body\.axotube-perf-medium\s+div\.NUDen\s*\{\s*transition-duration:\s*0\.12s\s*!important;/);
  assert.equal(/body\.axotube-perf-medium\s+ytlr-playback-preview/.test(cssSrc), false, "medium must NOT hide ytlr-playback-preview");
});

test("12. Pass 2: initYoutubeTurbo/destroyYoutubeTurbo ignore featureRegistry ctx arg and update window.environment.flags dynamically", () => {
  const turboSrc = fs.readFileSync(path.join(ROOT, "mods", "features", "youtubeTurbo.js"), "utf8");
  const transformed = turboSrc
    .replace(/import\s+\{[^}]+\}\s+from\s+["'][^"']+["'];?\n?/g, "")
    .replace(/export\s+var\s+/g, "var ")
    .replace(/export\s+function\s+/g, "function ");

  let currentMode = "medium";
  const listeners = [];
  const win = {
    environment: {
      flags: {
        web_attention_logging_enabled: true,
        enable_memory_logging: true,
        web_prefetch_preload_video: true,
        enable_on_focus_play_iff_paused: true,
      },
      feature_switches: {},
    },
  };
  const classes = new Set();
  const doc = {
    body: {
      classList: {
        contains: (c) => classes.has(c),
        toggle: (c, force) => (force ? classes.add(c) : classes.delete(c)),
      },
    },
  };
  const sandbox = {
    module: { exports: {} },
    exports: {},
    window: win,
    document: doc,
    configChangeEmitter: {
      addEventListener: (_t, fn) => listeners.push(fn),
      removeEventListener: (_t, fn) => {
        const idx = listeners.indexOf(fn);
        if (idx >= 0) listeners.splice(idx, 1);
      },
    },
    getPerformanceMode: () => currentMode,
    subscribeBodyClass: () => () => {},
  };
  vm.runInNewContext(
    transformed + "\nmodule.exports = { initYoutubeTurbo, destroyYoutubeTurbo };",
    sandbox,
  );

  // Simulate featureRegistry calling feature.init(ctx) where ctx has configRead/configWrite
  const fakeRegistryCtx = { configRead: () => currentMode, configWrite: () => {} };
  sandbox.module.exports.initYoutubeTurbo(fakeRegistryCtx);

  assert.equal(win.environment.flags.web_attention_logging_enabled, false, "medium strips Tier A");
  assert.equal(win.environment.flags.web_prefetch_preload_video, true, "medium preserves Tier B");

  const emitChange = (nextMode) => {
    currentMode = nextMode;
    for (const fn of listeners.slice()) fn({ detail: { key: "performanceMode", value: nextMode } });
  };

  emitChange("balanced");
  assert.equal(win.environment.flags.web_prefetch_preload_video, false, "balanced patches Tier B");
  assert.equal(win.environment.flags.enable_on_focus_play_iff_paused, false, "balanced patches Tier B focus play");

  emitChange("medium");
  assert.equal(win.environment.flags.web_attention_logging_enabled, false, "returning to medium keeps Tier A stripped");
  assert.equal(win.environment.flags.web_prefetch_preload_video, true, "returning to medium restores Tier B");
  assert.equal(win.environment.flags.enable_on_focus_play_iff_paused, true, "returning to medium restores Tier B focus play");

  emitChange("off");
  assert.equal(win.environment.flags.web_attention_logging_enabled, true, "off restores Tier A");
  assert.equal(win.environment.flags.enable_memory_logging, true, "off restores Tier A memory logging");

  sandbox.module.exports.destroyYoutubeTurbo(fakeRegistryCtx);
});
