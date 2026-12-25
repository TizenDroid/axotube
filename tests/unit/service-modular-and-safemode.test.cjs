"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const url = require("node:url");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const acorn = require("acorn");

// ── 1. Strict Node 4 ES5 verification for all new & refactored service modules ──
const NEW_SERVICE_MODULES = [
  "service/service.js",
  "service/proxy.js",
  "service/loader.js",
  "service/diagnostics.js",
  "service/routes/auth.js",
  "service/routes/config.js",
  "service/routes/updates.js",
  "service/routes/diagnostics.js",
  "service/routes/preview.js",
  "service/proxy/authHeaders.js",
  "service/proxy/attestation.js",
  "service/proxy/rewrite.js",
  "service/proxy/rewriteCache.js",
  "service/proxy/bundleServe.js",
  "service/proxy/timedtextGuard.js",
];

test("all modular service/routes/* and service/proxy/* files parse strictly as Node 4 ES5", () => {
  for (const rel of NEW_SERVICE_MODULES) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.doesNotThrow(
      () => acorn.parse(src, { ecmaVersion: 5 }),
      `${rel} must be strict ES5`,
    );
    const noComments = src.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.equal(/\bfs\.constants\b/.test(noComments), false, `${rel} must not use fs.constants (missing in Node 4)`);
  }
});

// ── 2. service/routes/auth.js functional tests ──────────────────────────────────
test("service/routes/auth.js verifies loopback, token equality, pairing codes, and rate limits", () => {
  const auth = require(path.join(ROOT, "service/routes/auth.js"));

  assert.equal(auth.isLoopback({ socket: { remoteAddress: "127.0.0.1" } }), true);
  assert.equal(auth.isLoopback({ socket: { remoteAddress: "::1" } }), true);
  assert.equal(auth.isLoopback({ socket: { remoteAddress: "::ffff:127.0.0.1" } }), true);
  assert.equal(auth.isLoopback({ socket: { remoteAddress: "192.168.1.50" } }), false);

  const token = auth.newToken();
  assert.equal(token.length, 64);
  assert.equal(auth.safeTokenEqual(token, token), true);
  assert.equal(auth.safeTokenEqual(token, "wrong"), false);

  const code = auth.newPairingCode();
  assert.match(code, /^\d{6}$/);

  const middleware = auth.createAuthMiddleware(() => token);
  let nextCalled = false;
  middleware(
    { socket: { remoteAddress: "192.168.1.10" }, get: (h) => (h === "authorization" ? `Bearer ${token}` : "") },
    { status() { throw new Error("should not fail"); } },
    () => { nextCalled = true; },
  );
  assert.equal(nextCalled, true);

  let statusCode = 0;
  let body = null;
  middleware(
    { socket: { remoteAddress: "192.168.1.10" }, get: () => "" },
    {
      status(s) {
        statusCode = s;
        return { json(j) { body = j; } };
      },
    },
    () => { throw new Error("should not call next"); },
  );
  assert.equal(statusCode, 401);
  assert.equal(body.ok, false);
});

// ── 3. service/routes/config.js functional tests ────────────────────────────────
test("service/routes/config.js persists config and enforces revision conflict checks", () => {
  const configMod = require(path.join(ROOT, "service/routes/config.js"));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-cfg-test-"));
  const store = configMod.createConfigStore({ storeDir: tmpDir });

  assert.equal(store.getRevision(), 0);
  const routes = {};
  const fakeApp = {
    get(p, fn) { routes["GET " + p] = fn; },
    post(p, fn) { routes["POST " + p] = fn; },
  };
  configMod.mountConfigRoutes(fakeApp, store);

  assert.ok(routes["GET /api/config"]);
  assert.ok(routes["GET /axotube/config"]);
  assert.ok(routes["POST /api/config"]);
  assert.ok(routes["POST /axotube/config"]);

  function callRoute(key, body) {
    let status = 200;
    let payload = null;
    routes[key](
      { body },
      {
        status(s) { status = s; return this; },
        json(j) { payload = j; },
      },
    );
    return { status, payload };
  }

  const r1 = callRoute("POST /axotube/config", { revision: 0, config: { enableAdBlock: true } });
  assert.equal(r1.status, 200);
  assert.equal(r1.payload.ok, true);
  assert.equal(r1.payload.revision, 1);

  // Stale revision must return 409 Conflict
  const rConflict = callRoute("POST /axotube/config", { revision: 0, config: { enableAdBlock: false } });
  assert.equal(rConflict.status, 409);
  assert.equal(rConflict.payload.revision, 1);

  const rGet = callRoute("GET /axotube/config");
  assert.equal(rGet.payload.revision, 1);
  assert.equal(rGet.payload.config.enableAdBlock, true);
});

// ── 4. service/routes/preview.js functional tests ───────────────────────────────
test("service/routes/preview.js validates preview payloads and caps sections/tiles", () => {
  const preview = require(path.join(ROOT, "service/routes/preview.js"));
  const valid = preview.validatePreviewPayload({
    sections: [{ title: "Trending", tiles: [{ title: "V1", action_data: "abc" }] }],
  });
  assert.equal(valid.tileCount, 1);
  assert.equal(preview.validatePreviewPayload({ sections: "bad" }), null);

  const tooManyTiles = { sections: [{ tiles: Array.from({ length: 101 }, () => ({})) }] };
  assert.equal(preview.validatePreviewPayload(tooManyTiles), null);
});

// ── 5. service/routes/updates.js & diagnostics.js functional tests ──────────────
test("service/routes/updates.js and diagnostics.js wire all required endpoints", () => {
  const updates = require(path.join(ROOT, "service/routes/updates.js"));
  const diagRoutes = require(path.join(ROOT, "service/routes/diagnostics.js"));
  const diagnostics = require(path.join(ROOT, "service/diagnostics.js"));

  const routes = {};
  const fakeApp = {
    get(p, fn) { routes["GET " + p] = fn; },
    post(p, fn) { routes["POST " + p] = fn; },
  };
  const fakeUpdater = {
    status: () => ({ current: "1.0.0", latest: "1.0.0", available: false, error: null }),
    check: () => Promise.resolve(),
    apply: () => Promise.resolve(),
  };

  updates.mountUpdateRoutes(fakeApp, { bundleUpdater: fakeUpdater, diagnostics });
  diagRoutes.mountProxyDiagnosticsRoutes(fakeApp, { bundleUpdater: fakeUpdater, diagnostics });

  for (const ep of [
    "GET /axotube/update/status",
    "GET /axotube/bundle/status",
    "POST /axotube/update/check",
    "POST /axotube/update/apply",
    "GET /axotube/diagnostics",
    "GET /axotube/diagnostics.json",
  ]) {
    assert.ok(routes[ep], `missing route ${ep}`);
  }

  let diagJson = null;
  routes["GET /axotube/diagnostics.json"]({}, { json(j) { diagJson = j; } });
  assert.ok(diagJson && diagJson.service && diagJson.watchdog, "diagnostics.json must include service and watchdog");
});

// ── 6. service/proxy/authHeaders.js functional tests ────────────────────────────
test("service/proxy/authHeaders.js forwards x-goog-authuser/authorization/cookie for stats & ptracking", () => {
  const authHeaders = require(path.join(ROOT, "service/proxy/authHeaders.js"));
  const protocol = JSON.parse(fs.readFileSync(path.join(ROOT, "shared/host-protocol.json"), "utf8"));

  for (const h of protocol.cookieCorsHosts) {
    assert.equal(authHeaders.COOKIE_CORS_HOSTS[h], true, `COOKIE_CORS_HOSTS must include ${h}`);
  }

  const tracker = authHeaders.createAuthHeaderTracker();
  tracker.rememberYoutubeAuthorization(
    { headers: { authorization: "SAPISIDHASH test-sig", "x-goog-authuser": "2" } },
    url.parse("https://www.youtube.com/youtubei/v1/player"),
  );

  // Watch-history request to s.youtube.com/api/stats/watchtime gets credentials + unprefixed cookies
  const statsHeaders = tracker.buildUpstreamHeaders(
    { headers: { cookie: "__LocalSecure-3PSID=abc; __LocalHost-SID=xyz" } },
    url.parse("https://s.youtube.com/api/stats/watchtime?docid=abc"),
    true,
  );
  assert.equal(statsHeaders.authorization, "SAPISIDHASH test-sig");
  assert.equal(statsHeaders["x-goog-authuser"], "2");
  assert.equal(statsHeaders.cookie, "__Secure-3PSID=abc; __Host-SID=xyz");

  // /ptracking also receives credentials
  const ptrackHeaders = tracker.buildUpstreamHeaders(
    { headers: {} },
    url.parse("https://www.youtube.com/ptracking?video_id=xyz"),
    true,
  );
  assert.equal(ptrackHeaders.authorization, "SAPISIDHASH test-sig");
  assert.equal(ptrackHeaders["x-goog-authuser"], "2");

  // googlevideo.com stays cookie-free and auth-free on cors-bypass
  const gvHeaders = tracker.buildUpstreamHeaders(
    { headers: { cookie: "SECRET=1", authorization: "Bearer secret" } },
    url.parse("https://rr1---sn.googlevideo.com/videoplayback"),
    true,
  );
  assert.equal(gvHeaders.cookie, undefined);
  assert.equal(gvHeaders.authorization, undefined);
});

// ── 7. service/proxy/rewrite.js & bundleServe.js functional tests ───────────────
test("service/proxy/rewrite.js rewrites s.youtube.com (plain, escaped, protocol-relative) and injects safeMode", () => {
  const rewrite = require(path.join(ROOT, "service/proxy/rewrite.js"));

  const sample = [
    'var a="https://s.youtube.com/api/stats/watchtime";',
    'var b="https:\\/\\/s.youtube.com\\/api\\/stats\\/playback";',
    'var c="//s.youtube.com/ptracking";',
  ].join("\n");

  const out = rewrite.rewriteTrustedText(sample, 8081);
  assert.ok(out.includes("http://localhost:8081/cors-bypass/https://s.youtube.com/api/stats/watchtime"));
  assert.ok(out.includes("http:\\/\\/localhost:8081\\/cors-bypass\\/https:\\/\\/s.youtube.com\\/api\\/stats\\/playback"));
  assert.ok(out.includes('"http://localhost:8081/cors-bypass/https://s.youtube.com/ptracking"'));
  // Idempotence check
  assert.equal(rewrite.rewriteTrustedText(out, 8081), out);

  const injected = rewrite.injectPageBundles("<html><head></head><body></body></html>", {
    port: 8081,
    selectedBundle: "userScript.modern.js",
    safeMode: true,
  });
  assert.ok(injected.includes("window.__AXOTUBE_SAFE_MODE__=true;"));
  assert.ok(injected.includes("/axotube/early.js"));
  assert.ok(injected.includes("/axotube/userScript.modern.js"));
});

test("service/proxy/bundleServe.js picks modern bundle for Chromium >= 88 and legacy for older TVs", () => {
  const bundleServe = require(path.join(ROOT, "service/proxy/bundleServe.js"));
  const modernUa = "Mozilla/5.0 Chrome/114.0.5735.196 Safari/537.36";
  const tizenUa = "Mozilla/5.0 (SMART-TV; Tizen 3.0) Chrome/47.0.2526.69 TV Safari/537.36";
  assert.equal(bundleServe.selectUserScriptBundle(modernUa), "userScript.modern.js");
  assert.equal(bundleServe.selectUserScriptBundle(tizenUa), "userScript.legacy.js");
});

// ── 8. Crash-Loop Safe Mode & Boot Watchdog tests ───────────────────────────────
test("Boot Watchdog trips Safe Mode on 3rd rapid failure within 10s, resets on markBootHealthy, exits on clearSafeMode", async () => {
  const mem = new Map();
  const mockStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  globalThis.window = {
    __AXOTUBE_SAFE_MODE__: false,
    location: { search: "", href: "http://localhost:8081/tv" },
    addEventListener: () => {},
  };
  globalThis.document = {
    documentElement: null,
    addEventListener: () => {},
    getElementById: () => null,
  };

  const runtimeState = await import(url.pathToFileURL(path.join(ROOT, "mods/core/runtimeState.js")).href);
  const bootLoader = await import(url.pathToFileURL(path.join(ROOT, "mods/ui/bootLoader.js")).href);
  const registry = await import(url.pathToFileURL(path.join(ROOT, "mods/core/featureRegistry.js")).href);

  // Start clean
  bootLoader.clearSafeMode({ storage: mockStorage });
  assert.equal(bootLoader.isSafeModeActive({ storage: mockStorage }), false);

  // 1st failure at t=1000
  const s1 = bootLoader.recordBootStart({ storage: mockStorage, now: 1000 });
  assert.equal(s1.safeMode, false);
  assert.equal(s1.attempts.length, 1);

  // 2nd failure at t=4000
  const s2 = bootLoader.recordBootStart({ storage: mockStorage, now: 4000 });
  assert.equal(s2.safeMode, false);
  assert.equal(s2.attempts.length, 2);

  // 3rd rapid failure at t=8000 (within 10s window) -> trips Safe Mode!
  const s3 = bootLoader.recordBootStart({ storage: mockStorage, now: 8000 });
  assert.equal(s3.safeMode, true);
  assert.equal(s3.reason, "crash-loop");
  assert.equal(runtimeState.getSafeMode(), true);
  assert.equal(bootLoader.isSafeModeActive({ storage: mockStorage }), true);

  // FeatureRegistry skips non-essential features while keeping essential recovery modules active
  registry.resetFeatureRegistry();
  const ran = [];
  registry.registerFeature({ id: "platform", stage: "pre-boot", init: () => ran.push("platform") });
  registry.registerFeature({ id: "adblock", stage: "boot", init: () => ran.push("adblock") });
  registry.registerFeature({ id: "settings", stage: "boot", init: () => ran.push("settings") });
  registry.registerFeature({ id: "updater", stage: "boot", init: () => ran.push("updater") });
  registry.registerFeature({ id: "sponsorblock", stage: "player", init: () => ran.push("sponsorblock") });
  registry.registerFeature({ id: "webConfig", stage: "idle", init: () => ran.push("webConfig") });
  registry.registerFeature({ id: "standaloneDiagnostics", stage: "idle", init: () => ran.push("standaloneDiagnostics") });
  registry.registerFeature({ id: "pictureInPicture", stage: "idle", init: () => ran.push("pictureInPicture") });

  const metrics = registry.bootFeatures({
    safeMode: true,
    setTimeout: (fn) => fn(), // run idle stage synchronously for assertion
  });
  assert.deepEqual(ran.sort(), ["platform", "settings", "standaloneDiagnostics", "updater", "webConfig"]);
  const adblockMetric = metrics.find((m) => m.id === "adblock");
  const sbMetric = metrics.find((m) => m.id === "sponsorblock");
  assert.equal(adblockMetric.status, "skipped");
  assert.equal(sbMetric.status, "skipped");

  // clearSafeMode exits cleanly
  const cleared = bootLoader.clearSafeMode({ storage: mockStorage });
  assert.equal(cleared.safeMode, false);
  assert.equal(cleared.attempts.length, 0);
  assert.equal(runtimeState.getSafeMode(), false);
  assert.equal(bootLoader.isSafeModeActive({ storage: mockStorage }), false);

  // markBootHealthy resets counter so 2 failures + healthy + 2 failures never trips Safe Mode
  bootLoader.recordBootStart({ storage: mockStorage, now: 20000 });
  bootLoader.recordBootStart({ storage: mockStorage, now: 21000 });
  const healthy = bootLoader.markBootHealthy({ storage: mockStorage });
  assert.equal(healthy.attempts.length, 0);
  const afterHealthy = bootLoader.recordBootStart({ storage: mockStorage, now: 22000 });
  assert.equal(afterHealthy.safeMode, false);
  assert.equal(afterHealthy.attempts.length, 1);

  // ?axotube_safe_mode=1 URL query immediately trips Safe Mode
  const urlTripped = bootLoader.recordBootStart({
    storage: mockStorage,
    now: 23000,
    search: "?axotube_safe_mode=1",
  });
  assert.equal(urlTripped.safeMode, true);
  assert.equal(urlTripped.reason, "url-param");
  bootLoader.clearSafeMode({ storage: mockStorage });
});

// ── 9. service/loader.js safe mode propagation & watchdog helpers ───────────────
test("service/loader.js detects safe-mode flags/query and returns watchdog status", () => {
  const loaderPath = path.join(ROOT, "service/loader.js");
  delete require.cache[require.resolve(loaderPath)];
  global.__AXOTUBE_LOADER_NO_AUTOSTART__ = true;
  let loader;
  try {
    loader = require(loaderPath);
  } finally {
    delete global.__AXOTUBE_LOADER_NO_AUTOSTART__;
  }
  assert.equal(loader.hasSafeModeQuery("/tv?axotube_safe_mode=1"), true);
  assert.equal(loader.hasSafeModeQuery("/tv?v=123"), false);
  assert.equal(loader.isSafeModeFlagSet(["node", "index.js", "--safe-mode"], {}), true);
  assert.equal(loader.isSafeModeFlagSet(["node", "index.js"], { AXOTUBE_SAFE_MODE: "1" }), true);
  assert.equal(loader.isSafeModeFlagSet(["node", "index.js"], {}), false);

  const wd = loader.getWatchdogStatus({ pending: "2.0.0", attempts: 2, crashes: [1, 2], bad: ["1.9.0"] }, true);
  assert.equal(wd.safeMode, true);
  assert.equal(wd.attempts, 2);
  assert.equal(wd.crashCount, 2);
  assert.deepEqual(wd.rejectedVersions, ["1.9.0"]);
});

// ── 10. .github/workflows/release.yml structure & artifact coverage ─────────────
test(".github/workflows/release.yml is valid YAML and covers all multi-platform artifacts", () => {
  const wfPath = path.join(ROOT, ".github/workflows/release.yml");
  assert.ok(fs.existsSync(wfPath), ".github/workflows/release.yml must exist");
  const wf = fs.readFileSync(wfPath, "utf8");

  // Validate YAML syntax via Python yaml.safe_load (if PyYAML is available)
  const py = spawnSync(
    "python3",
    [
      "-c",
      `
import sys
p = sys.argv[1]
text = open(p, encoding='utf-8').read()
try:
    import yaml
    doc = yaml.safe_load(text)
    assert isinstance(doc, dict)
    assert 'jobs' in doc and isinstance(doc['jobs'], dict)
    on_key = True if True in doc else 'on'
    assert on_key in doc
    print('YAML_OK')
except ImportError:
    assert 'name:' in text and 'jobs:' in text
    print('YAML_FALLBACK_OK')
`,
      wfPath,
    ],
    { encoding: "utf8" },
  );
  assert.equal(py.status, 0, `YAML validation failed: ${py.stderr}`);
  assert.match(py.stdout, /YAML_(FALLBACK_)?OK/);

  for (const required of [
    "v*",
    "workflow_dispatch",
    "scripts/sync-version.cjs --check",
    "scripts/build-web-pages.cjs --check",
    "npm run build",
    "scripts/build-standalone.js",
    "scripts/package-wgt-unsigned.py",
    "scripts/make-bundle-package.js",
    "scripts/build-webos.js",
    "scripts/package-ipk.py",
    "npm run test:unit && npm run test:output",
    "android/copy-bundles.cjs",
    "assembleRelease",
    "assembleDebug",
    "SHA256SUMS.txt",
    "softprops/action-gh-release@v2",
  ]) {
    assert.ok(wf.includes(required), `release.yml missing required step/reference: ${required}`);
  }
});

test("service/loader.js auto-starts when required by Tizen host (require.main !== module)", () => {
  const src = fs.readFileSync(path.join(ROOT, "service/loader.js"), "utf8");
  assert.ok(!/if\s*\(\s*require\.main\s*===\s*module\s*\)/.test(src),
    "loader.js must NOT gate start() behind require.main === module (Tizen loads it via require())");
  assert.ok(/if\s*\(\s*!skipAutostart\s*\)\s*\{\s*start\(\);\s*\}/.test(src));
  assert.ok(/onStart:\s*start/.test(src));
});
