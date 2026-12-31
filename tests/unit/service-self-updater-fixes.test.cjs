"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
const { createServiceUpdater } = require(path.join(ROOT, "service", "serviceUpdater.cjs"));
const { resolveProxyPaths, resolveServiceVersion } = require(path.join(ROOT, "service", "proxy", "paths.js"));
const { mountUpdateRoutes } = require(path.join(ROOT, "service", "routes", "updates.js"));
const diagnosticsPath = require.resolve(path.join(ROOT, "service", "diagnostics.js"));

const CDN = "https://cdn.jsdelivr.net/npm/";
const MIN = 200 * 1000;

function coreBody(version) {
  return Buffer.from("// core " + version + "\n/* " + "x".repeat(MIN + 1000) + " */\n", "utf8");
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function manifestFor(version, bytes) {
  return JSON.stringify({
    version: version,
    file: "service-core.js",
    bytes: bytes.length,
    sha256: sha256(bytes),
  });
}

function fakeCdn(routes) {
  const requests = [];
  function lookup(url) {
    requests.push(url);
    if (!Object.prototype.hasOwnProperty.call(routes, url)) {
      return Promise.reject(new Error("404 " + url));
    }
    const val = routes[url];
    return val instanceof Error ? Promise.reject(val) : Promise.resolve(val);
  }
  return {
    requests: requests,
    fetchText: function (url) {
      return lookup(url).then(function (v) {
        return Buffer.isBuffer(v) ? v.toString("utf8") : String(v);
      });
    },
    fetchBytes: function (url) {
      return lookup(url).then(function (v) {
        return Buffer.isBuffer(v) ? v : Buffer.from(String(v), "utf8");
      });
    },
  };
}

function remoteRoutes(version, bytesOverride) {
  const bytes = bytesOverride || coreBody(version);
  return {
    [CDN + "axotube@latest/package.json"]: JSON.stringify({ version: version }),
    [CDN + "axotube@" + version + "/dist/service-core.json"]: manifestFor(version, bytes),
    [CDN + "axotube@" + version + "/dist/service-core.js"]: bytes,
  };
}

// ---------------------------------------------------------------------------
// 1. serviceUpdater.cjs: runningVersion, current field, and onStatus hook
// ---------------------------------------------------------------------------
test("serviceUpdater reports current (not ready) when running a cached core matching remote", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "axo-su-running-"));
  const cache = path.join(dir, "service-cache");
  fs.mkdirSync(cache, { recursive: true });
  const cachedBytes = coreBody("1.32.0");
  fs.writeFileSync(path.join(cache, "core-1.32.0.js"), cachedBytes);
  fs.writeFileSync(
    path.join(cache, "meta.json"),
    JSON.stringify({ version: "1.32.0", sha256: sha256(cachedBytes), file: "core-1.32.0.js" }),
  );

  const cdn = fakeCdn(remoteRoutes("1.32.0"));
  const statusEvents = [];
  const updater = createServiceUpdater({
    cacheDir: cache,
    shippedVersion: "1.31.0",
    runningVersion: "1.32.0",
    fetchText: cdn.fetchText,
    fetchBytes: cdn.fetchBytes,
    onStatus: function (s) {
      statusEvents.push(Object.assign({}, s));
    },
  });

  assert.equal(updater.status().current, "1.32.0");
  const status = await updater.check();
  assert.equal(status.state, "current");
  assert.equal(status.current, "1.32.0");
  assert.equal(status.latest, "1.32.0");
  assert.equal(cdn.requests.filter((u) => u.includes("service-core")).length, 0);
  assert.equal(statusEvents.length, 1);
  assert.equal(statusEvents[0].state, "current");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("serviceUpdater downloads newer version when remote > runningVersion > shippedVersion", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "axo-su-upgrade-"));
  const cache = path.join(dir, "service-cache");
  fs.mkdirSync(cache, { recursive: true });
  const v32 = coreBody("1.32.0");
  fs.writeFileSync(path.join(cache, "core-1.32.0.js"), v32);
  fs.writeFileSync(
    path.join(cache, "meta.json"),
    JSON.stringify({ version: "1.32.0", sha256: sha256(v32), file: "core-1.32.0.js" }),
  );

  const cdn = fakeCdn(remoteRoutes("1.33.0"));
  const statusEvents = [];
  const updater = createServiceUpdater({
    cacheDir: cache,
    shippedVersion: "1.31.0",
    runningVersion: "1.32.0",
    fetchText: cdn.fetchText,
    fetchBytes: cdn.fetchBytes,
    onStatus: function (s) {
      statusEvents.push(Object.assign({}, s));
    },
  });

  const status = await updater.check();
  assert.equal(status.state, "ready");
  assert.equal(status.current, "1.32.0");
  assert.equal(status.latest, "1.33.0");
  const updatedMeta = JSON.parse(fs.readFileSync(path.join(cache, "meta.json"), "utf8"));
  assert.match(updatedMeta.file, /^service-core-1\.33\.0-[a-f0-9]{8}\.js$/);
  assert.equal(fs.existsSync(path.join(cache, updatedMeta.file)), true);
  assert.equal(statusEvents.length, 1);
  assert.equal(statusEvents[0].state, "ready");

  // Second check while still running 1.32.0 sees 1.33.0 cached and stays ready without re-downloading.
  const before = cdn.requests.length;
  const second = await updater.check();
  assert.equal(second.state, "ready");
  assert.equal(cdn.requests.slice(before).filter((u) => u.includes("service-core")).length, 0);
  assert.equal(statusEvents.length, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("serviceUpdater invokes onStatus on error", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "axo-su-err-"));
  const cache = path.join(dir, "service-cache");
  const cdn = fakeCdn({ [CDN + "axotube@latest/package.json"]: new Error("offline") });
  const seen = [];
  const updater = createServiceUpdater({
    cacheDir: cache,
    shippedVersion: "1.31.0",
    fetchText: cdn.fetchText,
    fetchBytes: cdn.fetchBytes,
    onStatus: function (s) {
      seen.push(Object.assign({}, s));
    },
  });
  const status = await updater.check();
  assert.equal(status.state, "error");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].state, "error");
  assert.match(seen[0].error, /offline/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 2. service/proxy/paths.js & service/routes/updates.js:
//    resolveProxyPaths, resolveServiceVersion, and /axotube/update* routes
// ---------------------------------------------------------------------------
test("proxy/paths.js resolves DATA_DIR, BUNDLED_DIR, BUNDLE_CACHE_DIR, SERVICE_VERSION when run from service-cache/", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "axo-proxy-paths-"));
  const shippedDist = path.join(base, "standalone", "service", "dist");
  const serviceCache = path.join(shippedDist, "service-cache");
  const userscriptDir = path.join(base, "standalone", "userscript");
  fs.mkdirSync(serviceCache, { recursive: true });
  fs.mkdirSync(userscriptDir, { recursive: true });
  fs.writeFileSync(path.join(userscriptDir, "userScript.js"), "// bundled");
  fs.writeFileSync(path.join(shippedDist, "version.json"), JSON.stringify({ version: "1.50.0" }));

  // Case 1: global.axotubeServiceVersion set (running downloaded 1.52.0 from service-cache/)
  const g1 = { axotubeDataDir: shippedDist, axotubeServiceVersion: "1.52.0" };
  const p1 = resolveProxyPaths({ globalObj: g1, dirname: serviceCache, fs, path, os });
  const v1 = resolveServiceVersion({
    globalObj: g1,
    dirname: serviceCache,
    shippedDir: p1.SHIPPED_DIR,
    dataDir: p1.DATA_DIR,
    fs,
    path,
  });
  assert.equal(p1.DATA_DIR, shippedDist);
  assert.equal(p1.BUNDLED_DIR, userscriptDir);
  assert.equal(p1.BUNDLE_CACHE_DIR, path.join(shippedDist, "bundle-cache"));
  assert.equal(v1, "1.52.0");

  // Case 2: global.axotubeServiceVersion absent -> reads DATA_DIR/version.json even though __dirname is service-cache/
  const g2 = { axotubeDataDir: shippedDist };
  const p2 = resolveProxyPaths({ globalObj: g2, dirname: serviceCache, fs, path, os });
  const v2 = resolveServiceVersion({
    globalObj: g2,
    dirname: serviceCache,
    shippedDir: p2.SHIPPED_DIR,
    dataDir: p2.DATA_DIR,
    fs,
    path,
  });
  assert.equal(v2, "1.50.0");

  fs.rmSync(base, { recursive: true, force: true });
});

test("routes/updates.js /axotube/update, /axotube/update/check, and /axotube/update/apply integrate axotubeServiceUpdater", async () => {
  const routes = {};
  const fakeApp = {
    get: function (p, handler) {
      routes["GET " + p] = handler;
    },
    post: function (p, handler) {
      routes["POST " + p] = handler;
    },
  };

  let bundleStatus = { current: "1.52.0", latest: "1.52.0", available: false, error: null };
  let bundleCheckCount = 0;
  let bundleApplyCount = 0;
  const fakeBundleUpdater = {
    status: function () {
      return bundleStatus;
    },
    check: function () {
      bundleCheckCount += 1;
      return Promise.resolve(bundleStatus);
    },
    apply: function () {
      bundleApplyCount += 1;
      return Promise.resolve(bundleStatus);
    },
  };

  let serviceStatus = { state: "idle", current: "1.52.0", latest: null, error: null, checkedAt: null };
  let serviceCheckCount = 0;

  const diagBundleCalls = [];
  const diagServiceCalls = [];
  const diagRecords = [];
  const fakeDiagnostics = {
    setBundle: function (s) {
      diagBundleCalls.push(s);
    },
    setServiceUpdate: function (s) {
      diagServiceCalls.push(s);
    },
    record: function (lvl, msg) {
      diagRecords.push({ lvl: lvl, msg: msg });
    },
  };

  let bundlesChangedCount = 0;
  const hadUpdater = Object.prototype.hasOwnProperty.call(global, "axotubeServiceUpdater");
  const prevUpdater = global.axotubeServiceUpdater;
  global.axotubeServiceUpdater = {
    status: function () {
      return serviceStatus;
    },
    check: function () {
      serviceCheckCount += 1;
      serviceStatus = { state: "ready", current: "1.52.0", latest: "1.53.0", error: null, checkedAt: 12345 };
      return Promise.resolve(serviceStatus);
    },
  };

  try {
    mountUpdateRoutes(fakeApp, {
      bundleUpdater: fakeBundleUpdater,
      onBundlesChanged: function () { bundlesChangedCount += 1; },
      diagnostics: fakeDiagnostics,
    });

    function invoke(key) {
      return new Promise(function (resolve) {
        routes[key]({}, {
          status: function () { return this; },
          json: function (payload) {
            resolve(payload);
          },
        });
      });
    }

    // GET /axotube/update
    const getRes = await invoke("GET /axotube/update");
    assert.equal(getRes.current, "1.52.0");
    assert.equal(getRes.service.state, "idle");

    // POST /axotube/update/check
    const checkRes = await invoke("POST /axotube/update/check");
    assert.equal(bundleCheckCount, 1);
    assert.equal(serviceCheckCount, 1);
    assert.equal(bundlesChangedCount, 1);
    assert.equal(checkRes.current, "1.52.0");
    assert.equal(checkRes.service.state, "ready");
    assert.equal(checkRes.service.latest, "1.53.0");
    assert.equal(diagServiceCalls.length, 1);
    assert.equal(diagServiceCalls[0].latest, "1.53.0");

    // POST /axotube/update/apply
    const applyRes = await invoke("POST /axotube/update/apply");
    assert.equal(bundleApplyCount, 1);
    assert.equal(serviceCheckCount, 2);
    assert.equal(bundlesChangedCount, 2);
    assert.equal(applyRes.service.state, "ready");
    assert.equal(diagServiceCalls.length, 2);

    // Without axotubeServiceUpdater, service is null
    global.axotubeServiceUpdater = null;
    const noSvcRes = await invoke("GET /axotube/update");
    assert.equal(noSvcRes.service, null);
  } finally {
    if (hadUpdater) global.axotubeServiceUpdater = prevUpdater;
    else delete global.axotubeServiceUpdater;
  }
});

// ---------------------------------------------------------------------------
// 3. service.js resolveStoreDir prefers global.axotubeDataDir over __dirname
// ---------------------------------------------------------------------------
test("service.js resolveStoreDir prefers writable global.axotubeDataDir over __dirname", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "axo-svc-store-"));
  const dataDir = path.join(base, "shipped");
  const cacheDir = path.join(base, "service-cache");
  fs.mkdirSync(dataDir);
  fs.mkdirSync(cacheDir);

  const servicePath = path.join(ROOT, "service", "service.js");
  const serviceRequire = require("node:module").createRequire(servicePath);
  const fakeServer = { listen() { return this; }, on() {}, close(cb) { if (cb) cb(); } };
  const fakeRouter = () => ({
    use() {},
    get() {},
    post() {},
    all() {},
    listen(_port, _host, cb) { if (cb) cb(); return fakeServer; },
  });
  Object.assign(fakeRouter, serviceRequire("./httpRouter.js"));

  const mod = { exports: {} };
  const ctx = {
    module: mod,
    exports: mod.exports,
    require(name) {
      if (name === "./httpRouter.js") return fakeRouter;
      if (name === "./webConfigPage.js") return { webConfigPage: "<html></html>" };
      if (name === "./dialServer.js") {
        return {
          parseFormBody: () => ({}),
          createDialServer: () => ({
            startSsdp() {},
            stopSsdp() {},
            handleHttpRequest() { return false; },
            getYouTubeApp() { return { state: "stopped", pid: null, additionalData: {} }; },
          }),
        };
      }
      if (name === "fs") {
        return Object.assign({}, fs, {
          readFileSync(p, enc) {
            if (String(p).includes("axotube-config.json")) return JSON.stringify({ config: {}, revision: 0, authToken: "a".repeat(64) });
            return fs.readFileSync(p, enc);
          },
          writeFileSync() {},
          renameSync() {},
        });
      }
      return serviceRequire(name);
    },
    __dirname: cacheDir,
    global: { isAxoTubeStandalone: true },
    Buffer,
    URL,
    setTimeout() { return 1; },
    clearTimeout() {},
    setInterval() { return 1; },
    clearInterval() {},
    console: { log() {}, warn() {}, error() {} },
  };
  vm.runInNewContext(fs.readFileSync(servicePath, "utf8"), ctx, { filename: servicePath });
  const { resolveStoreDir } = mod.exports;
  assert.equal(typeof resolveStoreDir, "function");

  assert.equal(resolveStoreDir({ globalObj: { axotubeDataDir: dataDir }, dirname: cacheDir, fs, os }), dataDir);
  assert.equal(resolveStoreDir({ globalObj: {}, dirname: cacheDir, fs, os }), cacheDir);
  if (typeof mod.exports.stop === "function") mod.exports.stop();
  fs.rmSync(base, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 4. diagnostics.js & diagnostics.html / diagnosticsPage.js
// ---------------------------------------------------------------------------
test("diagnostics.js tracks service.update in summary() and exportText()", () => {
  delete require.cache[diagnosticsPath];
  const diagnostics = require(diagnosticsPath);
  diagnostics.setServiceVersion("1.52.0");
  diagnostics.setServiceUpdate({
    state: "ready",
    current: "1.52.0",
    latest: "1.53.0",
    error: null,
    checkedAt: 1700000000000,
  });

  const sum = diagnostics.summary();
  assert.equal(sum.service.version, "1.52.0");
  assert.equal(sum.service.update.state, "ready");
  assert.equal(sum.service.update.latest, "1.53.0");

  const txt = diagnostics.exportText("192.168.1.5");
  assert.match(txt, /service update: state ready, latest 1\.53\.0/);

  diagnostics.setServiceUpdate({
    state: "error",
    current: "1.52.0",
    latest: null,
    error: "ENOTFOUND",
    checkedAt: 1700000001000,
  });
  const errTxt = diagnostics.exportText("192.168.1.5");
  assert.match(errTxt, /service update: state error, error ENOTFOUND/);

  delete require.cache[diagnosticsPath];
});

test("diagnosticsPage.js is in sync with diagnostics.html and renders service update states", () => {
  const html = fs.readFileSync(path.join(ROOT, "service", "web", "diagnostics.html"), "utf8");
  const generated = require(path.join(ROOT, "service", "diagnosticsPage.js")).diagnosticsPage;
  assert.equal(generated, html.replace(/\r\n/g, "\n"));
  assert.match(generated, /update " \+ su\.latest \+ " ready/);
  assert.match(generated, /update " \+ su\.latest \+ " rejected/);
});

// ---------------------------------------------------------------------------
// 5. standalone.js wires runningVersion and onStatus to diagnostics
// ---------------------------------------------------------------------------
test("standalone.js passes runningVersion and onStatus diagnostics hook", () => {
  const src = fs.readFileSync(path.join(ROOT, "service", "standalone.js"), "utf8");
  assert.match(src, /runningVersion:\s*global\.axotubeServiceVersion \|\| global\.axotubeServiceShippedVersion/);
  assert.match(src, /diagnostics\.setServiceUpdate\(status\)/);
  assert.match(src, /diagnostics\.record\(/);
});

// ---------------------------------------------------------------------------
// 6. Frontend updater.js & en.json

test("en.json contains serviceUpdateReady, serviceUpdateFailed, and updater restart modal keys", () => {
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, "mods", "translations", "resources", "en.json"), "utf8"));
  assert.equal(
    en.toasts.serviceUpdateReady,
    "Service {{version}} is ready. Restart AxoTube or the TV to finish the update.",
  );
  assert.equal(en.toasts.serviceUpdateFailed, "Could not check for service updates.");
  assert.equal(en.updater.restartTitle, "Restart Required");
  assert.match(en.updater.restartBody, /\{\{version\}\}/);
  assert.equal(en.updater.restartNow, "Close & Apply");
  assert.equal(en.updater.restartLater, "Later");
  assert.ok(en.updater.restarting);
});

function loadUpdaterModule(overrides) {
  const raw = fs.readFileSync(path.join(ROOT, "mods", "features", "updater.js"), "utf8");
  const body = raw
    .replace(/^import .*$/gm, "")
    .replace(/^export \{ applyUpdate, restartServiceAndExit \};$/m, "")
    .replace(/^export default checkForUpdates;$/m, "")
    .replace(/try \{\s*if \(configRead\("enableUpdater"\)[\s\S]*?\} catch \(err\) \{[\s\S]*?\}/, "");

  const toasts = [];
  const modals = [];
  const fetchCalls = [];
  const nativeCommands = [];
  let reloads = 0;
  let tizenExits = 0;
  let windowCloses = 0;
  let nextResponse = null;

  const opts = overrides || {};

  const sandbox = {
    window: opts.window || {
      location: {
        origin: "http://localhost:8081",
        reload: function () {
          reloads += 1;
        },
      },
      tizen: {
        application: {
          getCurrentApplication: function () {
            return {
              exit: function () {
                tizenExits += 1;
              },
            };
          },
        },
      },
      close: function () {
        windowCloses += 1;
      },
    },
    document: {
      querySelector: function () {
        return null;
      },
    },
    fetch: opts.fetch || function (url, init) {
      fetchCalls.push({ url: url, init: init });
      return Promise.resolve({
        ok: true,
        status: 200,
        json: function () {
          return Promise.resolve(nextResponse);
        },
      });
    },
    debugLogsOn: function () {
      return false;
    },
    t: function (key, vars) {
      return key + (vars ? ":" + JSON.stringify(vars) : "");
    },
    buttonItem: function (meta, icon, commands) {
      return { meta: meta, icon: icon, commands: commands };
    },
    overlayPanelItemListRenderer: function (items) {
      return items;
    },
    showModal: function (head, content, id, dismissable) {
      modals.push({ head: head, content: content, id: id, dismissable: dismissable });
    },
    showToast: function (title, msg) {
      toasts.push({ title: title, msg: msg });
    },
    configRead: function () {
      return false;
    },
    tryDispatchNativeCommand: opts.tryDispatchNativeCommand || function (cmd) {
      nativeCommands.push(cmd);
      return { dispatched: true };
    },
    scheduleTimeout: opts.scheduleTimeout || function (fn, ms) {
      const id = setTimeout(fn, ms);
      return function () { clearTimeout(id); };
    },
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    console: console,
    Promise: Promise,
    Date: Date,
    Math: Math,
    Error: Error,
  };

  vm.createContext(sandbox);
  vm.runInContext(
    body.replace(/^export\s+(?=(?:function|const|let|var)\b)/gm, "") +
      "\nthis._exports = { checkForUpdates, applyUpdate, restartServiceAndExit };",
    sandbox,
  );

  return {
    exports: sandbox._exports,
    toasts: toasts,
    modals: modals,
    fetchCalls: fetchCalls,
    nativeCommands: nativeCommands,
    getReloads: () => reloads,
    getTizenExits: () => tizenExits,
    getWindowCloses: () => windowCloses,
    setNextResponse: (r) => { nextResponse = r; },
  };
}

test("mods/features/updater.js shows Restart Required modal when status.service is ready", async () => {
  const ctx = loadUpdaterModule();
  const { checkForUpdates, applyUpdate } = ctx.exports;
  const flush = () => new Promise((r) => setTimeout(r, 10));

  // 1) Automatic check with service ready -> shows restart modal once
  ctx.setNextResponse({ current: "1.52.0", latest: "1.52.0", available: false, service: { state: "ready", latest: "1.53.0" } });
  checkForUpdates(false);
  await flush();
  assert.equal(ctx.modals.length, 1);
  assert.equal(ctx.modals[0].id, "axo-service-restart-modal");
  assert.equal(ctx.modals[0].head.title, "updater.restartTitle");
  assert.match(ctx.modals[0].head.subtitle, /1\.53\.0/);
  assert.equal(ctx.modals[0].content[0].commands[0].customAction.action, "AXO_SERVICE_RESTART_EXIT");
  assert.equal(ctx.modals[0].content[1].commands[0].signalAction.signal, "POPUP_BACK");

  // Second automatic check -> suppressed (at most once per session)
  checkForUpdates(false);
  await flush();
  assert.equal(ctx.modals.length, 1);

  // Manual check -> shows immediate checking toast then opens restart modal again
  checkForUpdates(true);
  await flush();
  assert.equal(ctx.toasts.length, 1);
  assert.equal(ctx.toasts[0].msg, "toasts.checkingForUpdates");
  assert.equal(ctx.modals.length, 2);
  assert.equal(ctx.modals[1].id, "axo-service-restart-modal");

  // 2) Service error on manual check -> shows serviceUpdateFailed; automatic stays quiet
  ctx.setNextResponse({ current: "1.52.0", latest: "1.52.0", available: false, service: { state: "error", error: "timeout" } });
  checkForUpdates(false);
  await flush();
  assert.equal(ctx.toasts.length, 1);

  checkForUpdates(true);
  await flush();
  assert.equal(ctx.toasts.length, 3);
  assert.equal(ctx.toasts[1].msg, "toasts.checkingForUpdates");
  assert.equal(ctx.toasts[2].msg, "toasts.serviceUpdateFailed");

  // 3) Up to date (service current) on manual check -> shows upToDate
  ctx.setNextResponse({ current: "1.52.0", latest: "1.52.0", available: false, service: { state: "current", latest: "1.52.0" } });
  checkForUpdates(true);
  await flush();
  assert.equal(ctx.toasts.length, 5);
  assert.equal(ctx.toasts[3].msg, "toasts.checkingForUpdates");
  assert.match(ctx.toasts[4].msg, /toasts\.upToDate/);

  // 4) Bundle available -> shows bundle update modal first
  ctx.setNextResponse({ current: "1.52.0", latest: "1.53.0", available: true, service: { state: "ready", latest: "1.53.0" } });
  checkForUpdates(true);
  await flush();
  assert.equal(ctx.modals.length, 3);
  assert.equal(ctx.modals[2].id, "axo-update-modal");

  // 5) applyUpdate with service ready -> shows Restart Required modal instead of immediate reload
  ctx.setNextResponse({ current: "1.53.0", latest: "1.53.0", available: false, service: { state: "ready", latest: "1.53.0" } });
  applyUpdate();
  await flush();
  assert.equal(ctx.getReloads(), 0);
  assert.equal(ctx.modals.length, 4);
  assert.equal(ctx.modals[3].id, "axo-service-restart-modal");
  assert.match(ctx.modals[3].head.subtitle, /1\.53\.0/);
});

test("mods/features/updater.js restartServiceAndExit posts restart and exits gracefully across paths", async () => {
  const flush = () => new Promise((r) => setTimeout(r, 15));

  // 1) Normal path: POST /axotube/service/restart + EXIT_APP native command, dedupes repeat clicks
  const ctx1 = loadUpdaterModule();
  ctx1.exports.restartServiceAndExit();
  ctx1.exports.restartServiceAndExit(); // duplicate call ignored
  await flush();
  assert.equal(ctx1.fetchCalls.length, 1);
  assert.equal(ctx1.fetchCalls[0].url, "http://localhost:8081/axotube/service/restart");
  assert.equal(ctx1.fetchCalls[0].init.method, "POST");
  assert.equal(ctx1.nativeCommands.length, 1);
  assert.equal(ctx1.nativeCommands[0].signalAction.signal, "EXIT_APP");
  assert.equal(ctx1.toasts[0].msg, "updater.restarting");

  // 2) Fetch rejection + native command unavailable -> falls back to tizen.application.getCurrentApplication().exit()
  const ctx2 = loadUpdaterModule({
    fetch: () => Promise.reject(new Error("connection reset")),
    tryDispatchNativeCommand: () => ({ dispatched: false }),
  });
  ctx2.exports.restartServiceAndExit();
  await flush();
  assert.equal(ctx2.getTizenExits(), 1);
  assert.equal(ctx2.getWindowCloses(), 0);

  // 3) No native command and no tizen API -> falls back to window.close()
  let closed = 0;
  const ctx3 = loadUpdaterModule({
    tryDispatchNativeCommand: () => ({ dispatched: false }),
    window: {
      location: { origin: "http://localhost:8081", reload: () => {} },
      close: () => { closed += 1; },
    },
  });
  ctx3.exports.restartServiceAndExit();
  await flush();
  assert.equal(closed, 1);

  // 4) Hanging fetch -> exits via fallback timer
  let scheduledFn = null;
  const ctx4 = loadUpdaterModule({
    fetch: () => new Promise(() => {}),
    scheduleTimeout: (fn) => {
      scheduledFn = fn;
      return () => {};
    },
  });
  ctx4.exports.restartServiceAndExit();
  assert.equal(ctx4.nativeCommands.length, 0);
  assert.equal(typeof scheduledFn, "function");
  scheduledFn();
  assert.equal(ctx4.nativeCommands.length, 1);
  assert.equal(ctx4.nativeCommands[0].signalAction.signal, "EXIT_APP");
});

test("routes/updates.js update routes handle a rejecting serviceUpdater.check cleanly without breaking bundle updates", async () => {
  const routes = {};
  const fakeApp = {
    get: function (p, handler) { routes["GET " + p] = handler; },
    post: function (p, handler) { routes["POST " + p] = handler; },
  };
  const bundleStatus = { current: "1.52.0", latest: "1.52.0", available: false, error: null };
  const fakeBundleUpdater = {
    status: function () { return bundleStatus; },
    check: function () { return Promise.resolve(bundleStatus); },
    apply: function () { return Promise.resolve(bundleStatus); },
  };
  const fakeDiagnostics = { setBundle: function () {}, setServiceUpdate: function () {}, record: function () {} };

  const hadUpdater = Object.prototype.hasOwnProperty.call(global, "axotubeServiceUpdater");
  const prevUpdater = global.axotubeServiceUpdater;
  global.axotubeServiceUpdater = {
    status: function () { return { state: "idle", current: "1.52.0", latest: null, error: null, checkedAt: null }; },
    check: function () { return Promise.reject(new Error("boom")); },
  };

  try {
    mountUpdateRoutes(fakeApp, {
      bundleUpdater: fakeBundleUpdater,
      onBundlesChanged: function () {},
      diagnostics: fakeDiagnostics,
    });

    function invoke(key) {
      return new Promise(function (resolve) {
        routes[key]({}, {
          status: function () { return this; },
          json: function (payload) { resolve(payload); },
        });
      });
    }

    const checkRes = await invoke("POST /axotube/update/check");
    assert.equal(checkRes.current, "1.52.0");
    assert.equal(checkRes.error, null);
    assert.equal(checkRes.service.state, "error");
    assert.match(checkRes.service.error, /boom/);

    const applyRes = await invoke("POST /axotube/update/apply");
    assert.equal(applyRes.current, "1.52.0");
    assert.equal(applyRes.service.state, "error");
  } finally {
    if (hadUpdater) global.axotubeServiceUpdater = prevUpdater;
    else delete global.axotubeServiceUpdater;
  }
});

test("mods/features/updater.js surfaces ready service update modal on auto-check even if bundle check errors, and reloads on apply when service check errors", async () => {
  const ctx = loadUpdaterModule();
  const { checkForUpdates, applyUpdate } = ctx.exports;
  const flush = () => new Promise((r) => setTimeout(r, 10));

  // Bundle error + service ready on auto check -> shows Restart Required modal once
  ctx.setNextResponse({ current: "1.52.0", latest: null, available: false, error: "HTTP 503", service: { state: "ready", latest: "1.54.0" } });
  checkForUpdates(false);
  await flush();
  assert.equal(ctx.modals.length, 1);
  assert.equal(ctx.modals[0].id, "axo-service-restart-modal");
  assert.match(ctx.modals[0].head.subtitle, /1\.54\.0/);

  // Manual check with bundle error + service ready -> shows checking toast then updateCheckFailed
  checkForUpdates(true);
  await flush();
  assert.equal(ctx.toasts.length, 2);
  assert.equal(ctx.toasts[0].msg, "toasts.checkingForUpdates");
  assert.equal(ctx.toasts[1].msg, "toasts.updateCheckFailed");

  // applyUpdate with bundle ok + service error -> still reloads cleanly
  ctx.setNextResponse({ current: "1.53.0", latest: "1.53.0", available: false, error: null, service: { state: "error", error: "timeout" } });
  applyUpdate();
  await flush();
  assert.equal(ctx.getReloads(), 1);
});
