"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");
const acorn = require("acorn");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");
const chrome47 = require("./support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function loadEsm(relPath, sandbox, exportNames) {
  const ctx = chrome47.createContext(sandbox);
  const src = read(relPath)
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  const tail = exportNames ? "\n;globalThis.__out = { " + exportNames.join(", ") + " };" : "";
  vm.runInContext(src + tail, ctx, { filename: relPath });
  return ctx.__out;
}

const ALL_25_KEYS = [
  // Batch 3A (10)
  { key: "enableMostReplayedHeatmap", type: "boolean", default: true },
  { key: "enableJumpToPeak", type: "boolean", default: true },
  { key: "preferSponsorBlockHighlight", type: "boolean", default: true },
  { key: "hidePremiumJumpAheadPrompt", type: "boolean", default: true },
  { key: "enableQwertyKeyboard", type: "boolean", default: false },
  { key: "enableSystemKeyboard", type: "boolean", default: true },
  { key: "enableContinueWatchingShelf", type: "boolean", default: true },
  { key: "enableFidelityMode", type: "boolean", default: false },
  { key: "enableDwellPrefetch", type: "boolean", default: true },
  { key: "enableThumbnailOverSpinner", type: "boolean", default: true },
  // Batch 3B (4)
  { key: "enableSessionMemoryGuard", type: "boolean", default: true },
  { key: "enableKeylessOriginalTitles", type: "boolean", default: false },
  { key: "youtubeDataApiKey", type: "string", default: "" },
  { key: "enableWebosNoReloadSpeed", type: "boolean", default: true },
  // Batch 4A (6)
  { key: "enableDohFallback", type: "boolean", default: true },
  { key: "dohTimeoutMs", type: "number", default: 3000, min: 500, max: 10000, step: 500 },
  { key: "enableLegacyTlsProxy", type: "boolean", default: false },
  { key: "enableFcastReceiver", type: "boolean", default: false },
  { key: "fcastPort", type: "number", default: 46899, min: 1024, max: 65535, step: 1 },
  { key: "fcastLanOnlyMedia", type: "boolean", default: false },
  // Batch 4B (5)
  { key: "enableAndroidVp9RedTintFix", type: "boolean", default: false },
  { key: "enableAmbientBiasLighting", type: "boolean", default: false },
  { key: "ambientBiasIntensity", type: "number", default: 0.45, min: 0.1, max: 1.0, step: 0.05 },
  { key: "enableAndroidWatchNext", type: "boolean", default: true },
  { key: "enableAndroidVoiceSearch", type: "boolean", default: true },
];

test("Pass 2.1: all 25 Batch 3 & 4 config keys are synced across manifest, schema, config-ui, metadata, and generated files", () => {
  const manifest = JSON.parse(read("settings-manifest.json"));
  const schema = JSON.parse(read("config-schema.json"));
  const configUi = JSON.parse(read("service/web/config-ui.json"));
  const metadataSrc = read("mods/ui/settings/metadata.js");
  const generatedSrc = read("mods/ui/settings/manifestSettings.generated.js");

  assert.equal(ALL_25_KEYS.length, 25);
  for (const spec of ALL_25_KEYS) {
    const m = manifest.settings[spec.key];
    assert.ok(m, `Missing ${spec.key} in settings-manifest.json`);
    assert.equal(m.type, spec.type, `Type mismatch for ${spec.key}`);
    assert.equal(m.default, spec.default, `Default mismatch for ${spec.key}`);
    assert.ok(m.label && m.label.length <= 24, `Label too long for ${spec.key}: ${m.label}`);
    assert.ok(!m.label.includes("\u2014"), `Em-dash in label for ${spec.key}`);

    assert.equal(schema.defaults[spec.key], spec.default, `config-schema.json default mismatch for ${spec.key}`);
    assert.ok(configUi.settings[spec.key], `Missing ${spec.key} in service/web/config-ui.json`);
    assert.ok(metadataSrc.includes(spec.key + ":"), `Missing icon mapping for ${spec.key} in metadata.js`);
    assert.ok(generatedSrc.includes('"' + spec.key + '"'), `Missing ${spec.key} in manifestSettings.generated.js`);

    if (spec.type === "number") {
      assert.equal(schema.ranges[spec.key][0], spec.min, `min mismatch for ${spec.key}`);
      assert.equal(schema.ranges[spec.key][1], spec.max, `max mismatch for ${spec.key}`);
      assert.equal(configUi.settings[spec.key].step, spec.step, `step mismatch for ${spec.key}`);
    }
  }
});

test("Pass 2.2: all 9 new mods/ features are registered in userScript.js and detectWebosPlatform is exposed", () => {
  const userScript = read("mods/userScript.js");
  const expectedIds = [
    "sessionStability",
    "qwertyKeyboard",
    "continueWatchingShelf",
    "fidelityMode",
    "originalTitles",
    "mostReplayedHeatmap",
    "webosNoReloadSpeed",
    "ambientBiasLighting",
    "androidTvUpgrades",
  ];
  for (const id of expectedIds) {
    assert.match(userScript, new RegExp('id:\\s*"' + id + '"'), `Missing feature registration for ${id}`);
  }

  const sharedWebos = read("mods/shared/webos.js");
  const webosPlatform = read("mods/platforms/webos/index.js");
  assert.match(sharedWebos, /export\s*\{\s*detectWebosPlatform\s*\}/);
  assert.match(webosPlatform, /detectWebosPlatform/);
});

test("Pass 2.3: mostReplayedHeatmap respects preferSponsorBlockHighlight=false even before highlightSec", () => {
  const sought = [];
  const win = {
    __axotubeSponsorBlockHighlight: { segment: [50, 50], start: 50, end: 50 },
  };
  const mod = loadEsm(
    "mods/features/mostReplayedHeatmap.js",
    {
      configRead: (k) => (k === "preferSponsorBlockHighlight" ? false : true),
      seekTo: (sec) => {
        sought.push(sec);
        return true;
      },
      getCurrentTime: () => 5,
      getDuration: () => 200,
      getCurrentVideoId: () => "vidAudit123",
      showToast: () => {},
    },
    ["jumpAheadSmart"]
  );

  const markers = [
    { startSec: 10, endSec: 20, intensity: 0.2 },
    { startSec: 115, endSec: 125, intensity: 1.0 },
  ];
  const res = mod.jumpAheadSmart({
    videoId: "vidAudit123",
    markers,
    duration: 200,
    currentTime: 5,
    window: win,
    configRead: (k) => (k === "preferSponsorBlockHighlight" ? false : true),
  });
  assert.equal(res.jumped, true);
  assert.equal(res.kind, "most_replayed");
  assert.equal(sought[0], 120);
});

test("Pass 2.4: sponsorblock/controller.js publishes and clears window.__axotubeSponsorBlockHighlight", () => {
  const src = read("mods/features/sponsorblock/controller.js");
  assert.match(src, /window\.__axotubeSponsorBlockHighlight\s*=\s*segments\s*&&\s*segments\.highlight/);
  assert.match(src, /window\.__axotubeSponsorBlockHighlight\s*=\s*null;/);
});

test("Pass 2.5: qwertyKeyboard uses OVERLAY_UI priority, rejects #/watch, aria-hidden, and yt-unified-overlay-stage", () => {
  const src = read("mods/features/qwertyKeyboard.js");
  assert.match(src, /KEY_PRIORITIES\.OVERLAY_UI/);
  assert.doesNotMatch(src, /KEY_PRIORITIES\.MODAL/);

  const mod = loadEsm("mods/features/qwertyKeyboard.js", {}, ["isSearchScreenActive", "shouldIgnoreKeyboardEvent"]);

  // Watch page with lingering search DOM must NOT be treated as active search screen
  const watchWin = { location: { hash: "#/watch?v=dQw4w9WgXcQ" } };
  const docWithSearch = {
    querySelector: (sel) => (sel.includes("ytlr-search-container") ? { style: {}, getAttribute: () => null } : null),
  };
  assert.equal(mod.isSearchScreenActive(watchWin, docWithSearch), false);

  // aria-hidden="true" search container must NOT be treated as active
  const homeWin = { location: { hash: "#/" } };
  const hiddenSearchDoc = {
    querySelector: () => ({ style: {}, getAttribute: (k) => (k === "aria-hidden" ? "true" : null) }),
  };
  assert.equal(mod.isSearchScreenActive(homeWin, hiddenSearchDoc), false);

  // 2026 Leanback yt-unified-overlay-stage modal must cause shouldIgnoreKeyboardEvent -> true
  const searchWin = { location: { hash: "#/search" } };
  const overlayDoc = {
    querySelector: (sel) => (sel.includes("yt-unified-overlay-stage") ? { style: {} } : null),
    activeElement: null,
  };
  assert.equal(mod.shouldIgnoreKeyboardEvent({ key: "a" }, overlayDoc, searchWin), true);
});

test("Pass 2.6: fidelityMode createDwellPrefetcher().start() is idempotent and does not leak duplicate listeners", () => {
  const added = [];
  const doc = {
    addEventListener: (t, fn) => added.push(["doc", t, fn]),
    removeEventListener: () => {},
  };
  const win = {
    addEventListener: (t, fn) => added.push(["win", t, fn]),
    removeEventListener: () => {},
  };
  const mod = loadEsm("mods/features/fidelityMode.js", { setTimeout, clearTimeout }, ["createDwellPrefetcher"]);
  const prefetcher = mod.createDwellPrefetcher({ document: doc, window: win });
  prefetcher.start();
  const countAfterFirst = added.length;
  prefetcher.start();
  prefetcher.start();
  assert.equal(added.length, countAfterFirst, "Repeated start() must not attach duplicate listeners");
  prefetcher.destroy();
});

test("Pass 2.7: fcastReceiver blocks integer, hex, octal IPv4 and hex IPv6-mapped SSRF bypass URLs", () => {
  const fcast = require(path.join(ROOT, "service", "fcastReceiver.js"));
  assert.equal(fcast.isAllowedLocalMediaUrl("http://2852039166/latest/meta-data/"), false);
  assert.equal(fcast.isAllowedLocalMediaUrl("http://0xa9fea9fe/latest/meta-data/"), false);
  assert.equal(fcast.isAllowedLocalMediaUrl("http://0251.0376.0251.0376/latest/meta-data/"), false);
  assert.equal(fcast.isAllowedLocalMediaUrl("http://[::ffff:a9fe:a9fe]/latest/meta-data/"), false);
  assert.equal(fcast.isAllowedLocalMediaUrl("http://192.168.1.50:8080/video.mp4", { lanOnlyMedia: true }), true);
});

test("Pass 2.8: POST /api/diagnostics/clean-boot executes Clean-Boot Recovery and diagnostics.html exposes the button", () => {
  const diagnosticsRoutes = require(path.join(ROOT, "service", "routes", "diagnostics.js"));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axo-cleanboot-route-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "cert.pem"), "bad-cert");
    fs.writeFileSync(path.join(tmpDir, "auth-token.json"), '{"token":"keep-me"}');

    const handlers = {};
    const fakeApp = {
      get: () => {},
      post: (route, fn) => {
        handlers[route] = fn;
      },
    };
    const recorded = [];
    diagnosticsRoutes.mountControlDiagnosticsRoutes(fakeApp, {
      diagnostics: {
        summary: () => ({}),
        exportText: () => "",
        lanAddress: () => null,
        qrGif: () => null,
        record: (lvl, msg) => recorded.push([lvl, msg]),
      },
      storeDir: tmpDir,
    });

    assert.equal(typeof handlers["/api/diagnostics/clean-boot"], "function");
    let responsePayload = null;
    handlers["/api/diagnostics/clean-boot"](
      { body: {} },
      {
        headersSent: false,
        status: () => ({ json: (p) => { responsePayload = p; } }),
        json: (p) => { responsePayload = p; },
      }
    );

    assert.equal(responsePayload.ok, true);
    assert.ok(responsePayload.result.removedFiles.some((p) => p.endsWith("cert.pem")));
    assert.ok(fs.existsSync(path.join(tmpDir, "auth-token.json")), "Auth file must be preserved");
    assert.equal(fs.existsSync(path.join(tmpDir, "cert.pem")), false, "Corrupted cert must be removed");
    assert.ok(recorded.some((e) => e[1].includes("clean-boot recovery")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const diagHtml = read("service/web/diagnostics.html");
  const diagPage = read("service/diagnosticsPage.js");
  assert.ok(diagHtml.includes('id="cleanBootBtn"'), "diagnostics.html missing cleanBootBtn");
  assert.ok(diagHtml.includes("/api/diagnostics/clean-boot"), "diagnostics.html missing clean-boot endpoint call");
  assert.ok(diagPage.includes("cleanBootBtn"), "diagnosticsPage.js out of sync with diagnostics.html");
});

test("Pass 2.9: service/service.js, service/proxy.js, and service/routes/diagnostics.js parse as strict Node 4 ES5", () => {
  const files = [
    "service/service.js",
    "service/proxy.js",
    "service/routes/diagnostics.js",
    "service/fcastReceiver.js",
    "service/dialServer.js",
    "service/shared/dohResolver.cjs",
    "service/shared/legacyTlsProxy.cjs",
    "service/shared/cleanBootRecovery.cjs",
  ];
  for (const rel of files) {
    const src = read(rel);
    assert.doesNotThrow(
      () => acorn.parse(src, { ecmaVersion: 5, sourceType: "script" }),
      `${rel} must parse cleanly as strict ES5`
    );
  }

  const serviceSrc = read("service/service.js");
  assert.match(serviceSrc, /enableFcastReceiver\s*===\s*true/);
  assert.match(serviceSrc, /require\("\.\/fcastReceiver\.js"\)/);

  const proxySrc = read("service/proxy.js");
  assert.match(proxySrc, /require\("\.\/shared\/dohResolver\.cjs"\)/);
  assert.match(proxySrc, /require\("\.\/shared\/legacyTlsProxy\.cjs"\)/);
  assert.match(proxySrc, /lookup:\s*proxyDnsLookup/);
});
