"use strict";
// Architectural v5 verification:
//   1. Single-source settings-manifest.json completeness, sync check, and Config v2 migration
//   2. Staged FeatureRegistry execution order, error isolation, boot metrics, idle deferral, destroy/re-init
//   3. Dual-target bundles (ES5 legacy vs ES2020 modern), size delta, and UA selection logic
//   4. Unified HostBridge and backward-compatible nativeHost()
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const acorn = require(path.join(ROOT, "mods", "node_modules", "acorn"));
const configPolicy = require(path.join(ROOT, "shared", "configPolicy.js"));
const buildWebPages = require(path.join(ROOT, "scripts", "build-web-pages.cjs"));
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function loadFeatureRegistry(winOverrides) {
  const src = (read("mods/core/runtimeState.js") + "\n;exposeDebugHandle(window);\n" + read("mods/core/featureRegistry.js"))
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  const win = Object.assign({}, winOverrides || {});
  const ctx = vm.createContext({
    window: win,
    performance: { now: () => Date.now() },
    Date,
    Math,
    Array,
    Object,
    String,
    Number,
    Error,
    console,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(
    src +
      "\n;globalThis.__reg = { STAGES, registerFeature, bootFeatures, destroyFeature, getFeatureMetrics, getFeatureBootSummary, resetFeatureRegistry };",
    ctx,
    { filename: "featureRegistry.js" },
  );
  return { reg: ctx.__reg, window: win };
}

// ── 1. Settings Manifest & Config v2 Migration ───────────────────────────────

test("settings-manifest.json is complete and synced with config-schema.json and config-ui.json", () => {
  const manifest = JSON.parse(read("settings-manifest.json"));
  assert.equal(manifest.schemaVersion, 3);
  assert.equal(manifest.storageKey, "axotube:config:v2");
  assert.equal(manifest.legacyStorageKey, "ytaf-configuration");
  assert.ok(Array.isArray(manifest.sections) && manifest.sections.length >= 7);
  assert.ok(Array.isArray(manifest.migrations) && manifest.migrations.length >= 1);

  const schema = JSON.parse(read("config-schema.json"));
  const ui = JSON.parse(read("service/web/config-ui.json"));
  assert.deepEqual(schema, buildWebPages.generateConfigSchema(manifest));
  assert.deepEqual(ui, buildWebPages.generateConfigUi(manifest));

  // Verify capability gates exist on platform-gated settings
  assert.equal(manifest.settings.enableUpdater.requiresCapability, "hasNativeUpdater");
  assert.equal(manifest.settings.userAgentProfile.requiresCapability, "supportsUserAgentOverride");
});

test("Config v2->v3 migration upgrades axotube:config:v2 envelopes and drops legacy v1 ytaf-configuration key", () => {
  assert.equal(configPolicy.getConfigVersion(), 3);
  assert.equal(configPolicy.STORAGE_KEY, "axotube:config:v2");
  assert.equal(configPolicy.LEGACY_STORAGE_KEY, undefined);

  const v2Envelope = {
    version: 2,
    updatedAt: "2026-10-01T00:00:00.000Z",
    data: {
      enableAdBlock: false,
      videoSpeed: 1.5,
      preferredVideoQuality: "1080p",
      clockMode: "always",
      remoteKeyRed: "toggleSponsorBlock", // colliding v2 default -> migrated to "none"
      invalidKey: "should-be-dropped",
      dimmingTimeout: 999999, // out of range -> falls back to default
    },
  };
  const migrated = configPolicy.migrateConfigData(v2Envelope);
  assert.equal(migrated.version, 3);
  assert.equal(migrated.migrated, true);
  assert.equal(typeof migrated.updatedAt, "string");
  assert.equal(migrated.data.enableAdBlock, false);
  assert.equal(migrated.data.videoSpeed, 1.5);
  assert.equal(migrated.data.preferredVideoQuality, "1080p");
  assert.equal(migrated.data.clockMode, "always");
  assert.equal(migrated.data.remoteKeyRed, "none");
  assert.equal(migrated.data.dimmingTimeout, 60);
  assert.equal(Object.prototype.hasOwnProperty.call(migrated.data, "invalidKey"), false);

  // Already-v3 envelope is preserved without re-migrating
  const secondPass = configPolicy.migrateConfigData({
    version: 3,
    updatedAt: "2026-11-29T00:00:00.000Z",
    data: migrated.data,
  });
  assert.equal(secondPass.migrated, false);
  assert.equal(secondPass.version, 3);
  assert.equal(secondPass.updatedAt, "2026-11-29T00:00:00.000Z");
  assert.equal(secondPass.data.videoSpeed, 1.5);
});

// ── 2. Staged FeatureRegistry & Lifecycle ────────────────────────────────────

test("FeatureRegistry executes pre-boot -> boot -> player in strict order, isolates errors, and defers idle", () => {
  const { reg, window: win } = loadFeatureRegistry();
  const order = [];
  const idleCallbacks = [];

  reg.registerFeature({
    id: "idleFeat",
    stage: "idle",
    init: () => order.push("idleFeat"),
  });
  reg.registerFeature({
    id: "playerFeat",
    stage: "player",
    init: () => order.push("playerFeat"),
  });
  reg.registerFeature({
    id: "brokenBoot",
    stage: "boot",
    init: () => {
      order.push("brokenBoot");
      throw new Error("boom");
    },
  });
  reg.registerFeature({
    id: "healthyBoot",
    stage: "boot",
    init: () => order.push("healthyBoot"),
  });
  reg.registerFeature({
    id: "preBootFeat",
    stage: "pre-boot",
    init: () => order.push("preBootFeat"),
  });

  const metrics = reg.bootFeatures({
    requestIdleCallback: (cb) => idleCallbacks.push(cb),
  });

  assert.deepEqual(order, ["preBootFeat", "brokenBoot", "healthyBoot", "playerFeat"]);
  assert.equal(idleCallbacks.length, 1);

  const byId = Object.fromEntries(metrics.map((m) => [m.id, m]));
  assert.equal(byId.preBootFeat.status, "ok");
  assert.equal(byId.brokenBoot.status, "error");
  assert.match(byId.brokenBoot.error, /boom/);
  assert.equal(byId.healthyBoot.status, "ok");
  assert.equal(byId.playerFeat.status, "ok");
  assert.equal(byId.idleFeat.status, "deferred");
  assert.ok(Array.isArray(win.__AXOTUBE__.bootMetrics));

  // Run deferred idle callback
  idleCallbacks[0]();
  assert.deepEqual(order, ["preBootFeat", "brokenBoot", "healthyBoot", "playerFeat", "idleFeat"]);
  const afterIdle = Object.fromEntries(reg.getFeatureMetrics().map((m) => [m.id, m]));
  assert.equal(afterIdle.idleFeat.status, "ok");
});

test("FeatureRegistry falls back to setTimeout(..., 150) when requestIdleCallback is unavailable", () => {
  const { reg } = loadFeatureRegistry();
  let scheduledDelay = null;
  let scheduledFn = null;
  let ran = false;

  reg.registerFeature({
    id: "idleFallbackFeat",
    stage: "idle",
    init: () => {
      ran = true;
    },
  });

  reg.bootFeatures({
    setTimeout: (fn, ms) => {
      scheduledFn = fn;
      scheduledDelay = ms;
      return 1;
    },
  });

  assert.equal(ran, false);
  assert.equal(scheduledDelay, 150);
  scheduledFn();
  assert.equal(ran, true);
});

test("FeatureRegistry calls destroy() when config toggles OFF and re-init() when toggled ON", () => {
  const { reg } = loadFeatureRegistry();
  const state = { enableSponsorBlock: true };
  const listeners = [];
  const emitter = {
    addEventListener: (type, fn) => listeners.push(fn),
    removeEventListener: () => {},
    emit: (key, value) => {
      state[key] = value;
      listeners.forEach((fn) => fn({ detail: { key, value } }));
    },
  };

  let inits = 0;
  let destroys = 0;
  reg.registerFeature({
    id: "sponsorblock",
    stage: "player",
    enabledWhen: "enableSponsorBlock",
    init: () => {
      inits += 1;
    },
    destroy: () => {
      destroys += 1;
    },
  });

  reg.bootFeatures({
    configRead: (k) => state[k],
    configChangeEmitter: emitter,
  });
  assert.equal(inits, 1);
  assert.equal(destroys, 0);

  emitter.emit("enableSponsorBlock", false);
  assert.equal(destroys, 1);

  emitter.emit("enableSponsorBlock", true);
  assert.equal(inits, 2);
});

// ── 3. Dual-Target Bundles & UA Selection ────────────────────────────────────

test("dual-target bundles exist, parse cleanly for ES5/ES2020, and modern is smaller than legacy", () => {
  const legacyPath = path.join(ROOT, "dist", "userScript.legacy.js");
  const modernPath = path.join(ROOT, "dist", "userScript.modern.js");
  const compatPath = path.join(ROOT, "dist", "userScript.js");

  assert.ok(fs.existsSync(legacyPath), "dist/userScript.legacy.js must exist");
  assert.ok(fs.existsSync(modernPath), "dist/userScript.modern.js must exist");
  assert.ok(fs.existsSync(compatPath), "dist/userScript.js must exist");

  const legacySrc = fs.readFileSync(legacyPath, "utf8");
  const modernSrc = fs.readFileSync(modernPath, "utf8");
  const compatSrc = fs.readFileSync(compatPath, "utf8");

  assert.doesNotThrow(() => acorn.parse(legacySrc, { ecmaVersion: 5 }), "legacy bundle must be ES5");
  assert.doesNotThrow(() => acorn.parse(compatSrc, { ecmaVersion: 5 }), "compat bundle must be ES5");
  assert.doesNotThrow(() => acorn.parse(modernSrc, { ecmaVersion: 2020 }), "modern bundle must be ES2020");

  assert.equal(legacySrc.length, compatSrc.length, "userScript.js is a copy of userScript.legacy.js");
  assert.ok(
    modernSrc.length < legacySrc.length,
    `expected modern (${modernSrc.length}) < legacy (${legacySrc.length})`,
  );

  // mods/userScript.js must not hard-import the 4 legacy polyfills
  const usSrc = read("mods/userScript.js");
  for (const poly of ["polyfills.js", "polyfillCorrections.js", "whatwg-fetch", "domrect-polyfill"]) {
    assert.equal(usSrc.includes(poly), false, `mods/userScript.js must not hard-import ${poly}`);
  }
});

test("UA-based bundle selection routes Chromium < 88 to legacy and Chromium >= 88 to modern", () => {
  const webosSrc = read("webos/index.js");
  const win = { navigator: { userAgent: "" }, location: { href: "" } };
  vm.runInNewContext(webosSrc, { window: win });

  const select = win.__AXOTUBE_SELECT_BUNDLE__;
  assert.equal(typeof select, "function");
  assert.equal(
    select("Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.36 Chromium/47.0.2526.0 Safari/537.36"),
    "userScript.legacy.js",
  );
  assert.equal(
    select("Mozilla/5.0 (Linux) AppleWebKit/537.36 Chrome/87.0.4280.141 Safari/537.36"),
    "userScript.legacy.js",
  );
  assert.equal(
    select("Mozilla/5.0 (Linux; Android 12; Android TV) AppleWebKit/537.36 Chrome/88.0.4324.181 Safari/537.36"),
    "userScript.modern.js",
  );
  assert.equal(
    select("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chromium/120.0.0.0 Safari/537.36"),
    "userScript.modern.js",
  );
  assert.equal(select(""), "userScript.legacy.js");
});

// ── 4. Unified HostBridge ────────────────────────────────────────────────────

test("HostBridge exposes unified methods and keeps nativeHost() backward compatible", async () => {
  const src = read("mods/shared/nativeHost.js")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  const calls = [];
  const fakeHost = {
    SetFrameRate: (fps) => calls.push(["SetFrameRate", fps]),
    SetUserAgent: (ua) => calls.push(["SetUserAgent", ua]),
    EnterPip: () => calls.push(["EnterPip"]),
    GetHardwareCodecs: () => ["vp9", "av01"],
    ShowToast: (msg) => calls.push(["ShowToast", msg]),
    Exit: () => calls.push(["Exit"]),
  };
  const ctx = vm.createContext({
    window: { h5vcc: { tizentube: fakeHost }, __axotubeServiceUrl: "http://127.0.0.1:8090" },
    location: { port: "8081", protocol: "http:", hostname: "127.0.0.1" },
    getActivePlatformId: () => "tizen",
    getPlatformCapabilities: () => ({ hasLocalProxy: true, hasControlServer: true }),
    Promise,
    Error,
    String,
    JSON,
  });
  vm.runInContext(src + "\n;globalThis.__hb = { nativeHost, createHostBridge, getHostBridge };", ctx);

  assert.equal(ctx.__hb.nativeHost(), fakeHost);
  const bridge = ctx.__hb.createHostBridge({
    fetch: (url, opts) => {
      calls.push(["fetch", url, opts.method]);
      return Promise.resolve({ ok: true, config: {}, revision: 1 });
    },
  });

  assert.equal(bridge.getPlatformId(), "tizen");
  assert.equal(bridge.getControlBaseUrl(), "http://127.0.0.1:8090");
  await bridge.readRemoteConfig();
  await bridge.writeRemoteConfig({ enableAdBlock: true }, 1);
  await bridge.checkUpdate();
  await bridge.getDiagnostics();
  assert.equal(bridge.setUserAgent("android"), true);
  assert.equal(bridge.setPreferredRefreshRate(60), true);
  assert.equal(bridge.enterPip(), true);
  assert.deepEqual(Array.from(bridge.getHardwareCodecs()), ["vp9", "av01"]);
  assert.equal(bridge.showNativeToast("hello"), true);
  assert.equal(bridge.exitApp(), true);
});
