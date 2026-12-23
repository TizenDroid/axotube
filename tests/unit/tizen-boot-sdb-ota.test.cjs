"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
const acorn = require("acorn");

process.env.AXOTUBE_LOADER_NO_AUTOSTART = "1";
const loader = require(path.join(ROOT, "service", "loader.js"));
const serviceUpdater = require(path.join(ROOT, "service", "serviceUpdater.cjs"));
const sdb = require(path.join(ROOT, "service", "cdp", "sdb.js"));
const cdp = require(path.join(ROOT, "service", "cdp", "cdp.js"));
const websocket = require(path.join(ROOT, "service", "cdp", "websocket.js"));
const launcher = require(path.join(ROOT, "service", "cdp", "launcher.js"));

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeCoreBytes(label) {
  const pad = " ".repeat(85 * 1000);
  return Buffer.from("// fake core " + label + "\nmodule.exports = { label: " + JSON.stringify(label) + " };\n" + pad, "utf8");
}

// ============================================================================
// 0. Hard constraints: ES5 syntax and Chromium 47 CSS
// ============================================================================

test("all assigned service/ runtime files are strict ES5", () => {
  const es5Files = [
    "service/loader.js",
    "service/serviceUpdater.cjs",
    "service/cdp/sdb.js",
    "service/cdp/cdp.js",
    "service/cdp/launcher.js",
    "service/cdp/websocket.js",
    "service/service.js",
    "service/standalone.js",
  ];
  for (const rel of es5Files) {
    const abs = path.join(ROOT, rel);
    const src = fs.readFileSync(abs, "utf8");
    assert.doesNotThrow(() => {
      acorn.parse(src, { ecmaVersion: 5, allowReturnOutsideFunction: true });
    }, rel + " must be valid ES5");
  }
});

test("standalone/index.html script is strict ES5 and CSS is Chromium 47+ safe", () => {
  const html = fs.readFileSync(path.join(ROOT, "standalone", "index.html"), "utf8");

  const styleMatch = /<style>([\s\S]*?)<\/style>/i.exec(html);
  assert.ok(styleMatch, "expected <style> block");
  const css = styleMatch[1];
  assert.equal(/\binset\s*:/.test(css), false, "CSS must not use inset:");
  assert.equal(/\bgap\s*:/.test(css), false, "CSS must not use gap:");
  assert.equal(/backdrop-filter\s*:/.test(css), false, "CSS must not use backdrop-filter:");

  const scriptMatch = /<script>([\s\S]*?)<\/script>/i.exec(html);
  assert.ok(scriptMatch, "expected <script> block");
  assert.doesNotThrow(() => {
    acorn.parse(scriptMatch[1], { ecmaVersion: 5 });
  }, "standalone/index.html <script> must be valid ES5");
});

// ============================================================================
// 1. Versioned OTA Core Files, require.cache Purging, Rollback & Pruning
// ============================================================================

test("serviceUpdater writes version-and-hash stamped core files, retains active+previous, and prunes older cores", async () => {
  const cacheDir = makeTmpDir("axotube-ota-");
  try {
    // Seed an ancient core file that should be pruned once 2 newer versions exist.
    fs.writeFileSync(path.join(cacheDir, "service-core-1.84.0-00001111.js"), "// old", "utf8");
    fs.writeFileSync(path.join(cacheDir, "core-1.83.0.js"), "// legacy old", "utf8");

    const bytes186 = makeFakeCoreBytes("1.86.0");
    const sha186 = serviceUpdater.sha256Hex(bytes186);
    const expectedFile186 = serviceUpdater.versionedCoreFilename("1.86.0", sha186);
    assert.match(expectedFile186, /^service-core-1\.86\.0-[0-9a-f]{8}\.js$/);

    const updater1 = serviceUpdater.createServiceUpdater({
      cacheDir,
      shippedVersion: "1.85.0",
      runningVersion: "1.85.0",
      fetchText: async (url) => {
        if (url.endsWith("package.json")) return JSON.stringify({ version: "1.86.0" });
        return JSON.stringify({ version: "1.86.0", sha256: sha186, bytes: bytes186.length });
      },
      fetchBytes: async () => bytes186,
    });
    const st1 = await updater1.check();
    assert.equal(st1.state, "ready");
    assert.equal(fs.existsSync(path.join(cacheDir, expectedFile186)), true);

    const meta1 = JSON.parse(fs.readFileSync(path.join(cacheDir, "service-core.json"), "utf8"));
    assert.equal(meta1.file, expectedFile186);
    assert.equal(meta1.version, "1.86.0");
    assert.equal(meta1.sha256, sha186);

    // Second update to 1.87.0: must retain 1.87.0 (active) + 1.86.0 (previous rollback) and prune older files.
    const bytes187 = makeFakeCoreBytes("1.87.0");
    const sha187 = serviceUpdater.sha256Hex(bytes187);
    const expectedFile187 = serviceUpdater.versionedCoreFilename("1.87.0", sha187);

    const updater2 = serviceUpdater.createServiceUpdater({
      cacheDir,
      shippedVersion: "1.85.0",
      runningVersion: "1.86.0",
      fetchText: async (url) => {
        if (url.endsWith("package.json")) return JSON.stringify({ version: "1.87.0" });
        return JSON.stringify({ version: "1.87.0", sha256: sha187, bytes: bytes187.length });
      },
      fetchBytes: async () => bytes187,
    });
    const st2 = await updater2.check();
    assert.equal(st2.state, "ready");

    const files = fs.readdirSync(cacheDir);
    assert.ok(files.includes(expectedFile187), "active 1.87.0 core must exist");
    assert.ok(files.includes(expectedFile186), "previous 1.86.0 rollback core must be retained");
    assert.equal(files.includes("service-core-1.84.0-00001111.js"), false, "older versioned core must be pruned");
    assert.equal(files.includes("core-1.83.0.js"), false, "legacy core must be pruned");

    const meta2 = JSON.parse(fs.readFileSync(path.join(cacheDir, "service-core.json"), "utf8"));
    assert.equal(meta2.file, expectedFile187);
    assert.equal(meta2.previousFile, expectedFile186);
    assert.equal(meta2.previousVersion, "1.86.0");
    assert.equal(meta2.previousSha256, sha186);

    // Rolling back broken 1.87.0 must promote verified previous 1.86.0 core.
    loader.removeCache(cacheDir, "1.87.0");
    assert.equal(fs.existsSync(path.join(cacheDir, expectedFile187)), false);
    const rolled = loader.readCache(cacheDir);
    assert.ok(rolled);
    assert.equal(rolled.version, "1.86.0");
    assert.equal(path.basename(rolled.file), expectedFile186);
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("loader.purgeCoreRequireCache purges prior service-core*.js and target path without touching unrelated modules", () => {
  const fakeCache = {
    "/opt/usr/apps/pkg/data/service-cache/service-core-1.85.0-deadbeef.js": { id: 1 },
    "/opt/usr/apps/pkg/data/service-cache/service-core.js": { id: 2 },
    "/opt/usr/apps/pkg/dist/core.js": { id: 3 },
    "/opt/usr/apps/pkg/data/service-cache/core-1.84.0.js": { id: 4 },
    "/opt/usr/apps/pkg/dist/custom-target.js": { id: 5 },
    "/opt/usr/apps/pkg/dist/httpRouter.js": { id: 6 },
  };
  const removed = loader.purgeCoreRequireCache("/opt/usr/apps/pkg/dist/custom-target.js", fakeCache);
  assert.equal(removed.length, 5);
  assert.deepEqual(Object.keys(fakeCache), ["/opt/usr/apps/pkg/dist/httpRouter.js"]);
});

// ============================================================================
// 2. Bulletproof SDB/CDP Timeouts, CLSE Cleanup, 1000ms Delay & App Lock Fallback
// ============================================================================

test("SDB, WebSocket, and CDP enforce strict 3-5s default timeouts", () => {
  assert.ok(sdb.CONNECT_TIMEOUT_MS >= 3000 && sdb.CONNECT_TIMEOUT_MS <= 5000);
  assert.ok(sdb.CNXN_TIMEOUT_MS >= 3000 && sdb.CNXN_TIMEOUT_MS <= 5000);
  assert.ok(sdb.OPEN_TIMEOUT_MS >= 3000 && sdb.OPEN_TIMEOUT_MS <= 5000);
  assert.ok(sdb.REPLY_TIMEOUT_MS >= 5000 && sdb.REPLY_TIMEOUT_MS <= 15000);
  assert.equal(sdb.POST_CLOSE_DELAY_MS, 1000);
  assert.ok(websocket.DEFAULT_HANDSHAKE_TIMEOUT_MS >= 3000 && websocket.DEFAULT_HANDSHAKE_TIMEOUT_MS <= 5000);
  assert.ok(cdp.CALL_TIMEOUT_MS >= 3000 && cdp.CALL_TIMEOUT_MS <= 5000);
  assert.ok(cdp.DISCOVERY_TIMEOUT_MS >= 3000 && cdp.DISCOVERY_TIMEOUT_MS <= 5000);
});

test("binary SDB sends A_CLSE and closes socket cleanly on both success and error", async () => {
  const receivedClse = [];
  let closedCount = 0;
  let mode = "success";

  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on("close", () => { closedCount += 1; });
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const parsed = sdb.decodePackets(buf);
      buf = parsed.rest;
      for (const pkt of parsed.packets) {
        if (pkt.command === sdb.SDB_COMMANDS.A_CNXN) {
          socket.write(sdb.encodePacket(sdb.SDB_COMMANDS.A_CNXN, 0x01000000, 4096, "device::\0"));
        } else if (pkt.command === sdb.SDB_COMMANDS.A_OPEN) {
          socket.write(sdb.encodePacket(sdb.SDB_COMMANDS.A_OKAY, 42, pkt.arg0, null));
          if (mode === "success") {
            socket.write(sdb.encodePacket(sdb.SDB_COMMANDS.A_WRTE, 42, pkt.arg0, "successfully launched pid = 1234 with debug 1 port: 37846\n"));
          } else if (mode === "applock") {
            socket.write(sdb.encodePacket(sdb.SDB_COMMANDS.A_WRTE, 42, pkt.arg0, "App Lock PIN code required to launch app\n"));
          }
          // mode === "silent": never send WRTE, let timeout fire
        } else if (pkt.command === sdb.SDB_COMMANDS.A_CLSE) {
          receivedClse.push({ localId: pkt.arg0, remoteId: pkt.arg1 });
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    // 1. Success path: returns port AND sends A_CLSE + destroys socket
    mode = "success";
    const okPort = await new Promise((resolve, reject) => {
      sdb.debugLaunch("axotubeapp.AxoTubeStandalone", {
        host: "127.0.0.1",
        port,
        protocol: "binary",
        timeoutMs: 1500,
        keepOpenMs: 0,
      }, (err, p) => (err ? reject(err) : resolve(p)));
    });
    assert.equal(okPort, 37846);
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(receivedClse.length >= 1, "client must send A_CLSE on success");
    assert.equal(closedCount, 1, "socket must be closed on success");

    // 2. App Lock PIN path: returns SDB_APP_LOCK immediately without retry loop
    mode = "applock";
    const lockErr = await new Promise((resolve) => {
      sdb.debugLaunch("axotubeapp.AxoTubeStandalone", {
        host: "127.0.0.1",
        port,
        protocol: "binary",
        retries: 2,
        timeoutMs: 1500,
      }, (err) => resolve(err));
    });
    assert.ok(lockErr);
    assert.equal(lockErr.code, "SDB_APP_LOCK");
    assert.equal(sdb.isRetryableError(lockErr), false);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(closedCount, 2, "socket must be closed on App Lock error");

    // 3. Silent SDB hang: strict timeout fires and tags err.silent = true
    mode = "silent";
    const start = Date.now();
    const timeoutErr = await new Promise((resolve) => {
      sdb.debugLaunch("axotubeapp.AxoTubeStandalone", {
        host: "127.0.0.1",
        port,
        protocol: "binary",
        retries: 0,
        timeoutMs: 200,
      }, (err) => resolve(err));
    });
    const elapsed = Date.now() - start;
    assert.ok(timeoutErr);
    assert.equal(timeoutErr.code, "SDB_TIMEOUT");
    assert.equal(timeoutErr.silent, true);
    assert.ok(elapsed < 1200, "timeout must fire promptly (" + elapsed + "ms)");
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(closedCount, 3, "socket must be closed on timeout");
  } finally {
    server.close();
  }
});

test("launcher waits 1000ms post-close delay before SDB debug launch and stops immediately on App Lock", () => {
  const scheduled = [];
  let debugCalls = 0;
  let normalLaunched = 0;
  const appLockErr = new Error("Samsung App Lock PIN prompt detected");
  appLockErr.code = "SDB_APP_LOCK";
  appLockErr.appLock = true;

  let running = true;
  const l = launcher.createLauncher({
    supported: () => true,
    appId: () => "axotubeapp.AxoTubeStandalone",
    appRunning: (_id, cb) => cb(null, running),
    checkDeveloperMode: (cb) => cb(null, { ok: true, ip: "192.168.1.50", developerIP: "127.0.0.1", developerMode: "1" }),
    debugLaunch: (_id, cb) => {
      debugCalls += 1;
      cb(appLockErr, null, { protocol: "binary", latencyMs: 12 });
    },
    attach: () => { throw new Error("should not attach"); },
    launchNormal: () => { normalLaunched += 1; },
    readBundle: () => "",
    readSettings: () => ({ debugger: true, revision: 1 }),
    schedule: (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; },
    now: () => 1000,
  });

  let firstReply = null;
  l.next("", (r) => { firstReply = r; });
  assert.equal(firstReply.action, "exit");
  assert.equal(debugCalls, 0, "must not launch debug while app is still running");
  // Simulate app exiting on next poll
  running = false;
  scheduled.shift().fn();
  assert.equal(debugCalls, 0, "must not launch debug before 1000ms post-close delay elapses");
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 1000, "default post-close delay must be 1000ms");

  // Run the 1000ms delayed debugLaunch -> hits SDB_APP_LOCK
  scheduled.shift().fn();
  assert.equal(debugCalls, 1);
  assert.equal(normalLaunched, 1);
  assert.equal(l.getState(), "failed");
  assert.equal(l.getTelemetry().failureClass, "SDB_APP_LOCK");

  // Next two polls must stay in proxy mode (never retry into an App Lock PIN loop)
  let r2 = null;
  let r3 = null;
  l.next("", (r) => { r2 = r; });
  l.next("", (r) => { r3 = r; });
  assert.equal(r2.action, "proxy");
  assert.equal(r3.action, "proxy");
  assert.equal(debugCalls, 1, "App Lock must not retry SDB launch");
});

// ============================================================================
// 3. Tizen 3/4 CDP Fallback & Mods-Loaded Health Ping
// ============================================================================

test("cdp.registerPersistentScript falls back to Page.addScriptToEvaluateOnLoad on Chromium 47/56", async () => {
  const calls = [];
  const fakeSession = {
    send(method, params, cb) {
      calls.push({ method, params });
      if (method === "Page.addScriptToEvaluateOnNewDocument") {
        const err = new Error("'Page.addScriptToEvaluateOnNewDocument' wasn't found");
        err.cdpCode = -32601;
        return cb(err, null);
      }
      if (method === "Page.addScriptToEvaluateOnLoad") {
        return cb(null, { identifier: "legacy-1" });
      }
      cb(null, {});
    },
  };

  const res = await new Promise((resolve, reject) => {
    cdp.registerPersistentScript(fakeSession, "window.__X = 1;", (err, r) => (err ? reject(err) : resolve(r)));
  });
  assert.equal(res.method, "Page.addScriptToEvaluateOnLoad");
  assert.equal(res.identifier, "legacy-1");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].params.scriptSource, "window.__X = 1;");
});

test("buildInjectedSource sets window.__AXOTUBE_MODS_LOADED__ = true after main bundle runs", () => {
  const source = launcher.buildInjectedSource("window.e = 1;", "window.m = 2;");
  const sandbox = { console };
  sandbox.window = sandbox;
  sandbox.window.top = sandbox;
  sandbox.document = { readyState: "complete", addEventListener() {} };
  vm.runInNewContext(source, sandbox);
  assert.equal(sandbox.__AXOTUBE_MODS_LOADED__, true);
  assert.equal(sandbox.e, 1);
  assert.equal(sandbox.m, 2);
});

test("cdp.verifyModsLoaded retries injection once and fails cleanly if mods never load", async () => {
  // Case A: fails 2 checks, retry injection sets flag, passes on verification check
  let loaded = false;
  let injectedRetry = false;
  const sessionA = {
    closed: false,
    send(method, params, cb) {
      if (method === "Runtime.evaluate" && params.expression === "!!window.__AXOTUBE_MODS_LOADED__") {
        return cb(null, { result: { value: loaded } });
      }
      if (method === "Runtime.evaluate" && params.expression.indexOf("RETRY_PAYLOAD") !== -1) {
        injectedRetry = true;
        loaded = true;
        return cb(null, { result: {} });
      }
      cb(null, {});
    },
  };
  const resA = await new Promise((resolve, reject) => {
    cdp.verifyModsLoaded(sessionA, {
      maxAttempts: 2,
      intervalMs: 10,
      initialDelayMs: 0,
      retrySource: "/* RETRY_PAYLOAD */",
    }, (err, r) => (err ? reject(err) : resolve(r)));
  });
  assert.equal(injectedRetry, true);
  assert.equal(resA.loaded, true);
  assert.equal(resA.retriedInjection, true);

  // Case B: never loads even after retry -> fails with MODS_HEALTH_PING_FAILED
  const sessionB = {
    closed: false,
    send(_method, _params, cb) {
      cb(null, { result: { value: false } });
    },
  };
  const errB = await new Promise((resolve) => {
    cdp.verifyModsLoaded(sessionB, {
      maxAttempts: 2,
      intervalMs: 10,
      initialDelayMs: 0,
      retrySource: "/* RETRY_PAYLOAD */",
    }, (err) => resolve(err));
  });
  assert.ok(errB);
  assert.equal(errB.code, "MODS_HEALTH_PING_FAILED");
});

test("launcher falls back to proxy URL when post-navigation mods health ping fails", () => {
  const navigated = [];
  const queue = [];
  let sessionClosed = false;
  const fakeSession = {
    closed: false,
    onClose: null,
    addEventListener: () => () => {},
    setOnClose(fn) { this.onClose = fn; },
    close() { sessionClosed = true; this.closed = true; },
    send(method, params, cb) {
      if (method === "Page.navigate") {
        navigated.push(params.url);
        return cb(null, {});
      }
      if (method === "Runtime.evaluate") {
        return cb(null, { result: { value: false } });
      }
      cb(null, { identifier: "s1" });
    },
  };

  const l = launcher.createLauncher({
    supported: () => true,
    appId: () => "axotubeapp.AxoTubeStandalone",
    appRunning: (_id, cb) => cb(null, false),
    checkDeveloperMode: (cb) => cb(null, { ok: true, ip: "192.168.1.50", developerIP: "127.0.0.1", developerMode: "1" }),
    debugLaunch: (_id, cb) => cb(null, 9222, { protocol: "binary", latencyMs: 10 }),
    attach: (_opts, cb) => cb(null, fakeSession),
    launchNormal: () => {},
    readBundle: () => "void 0;",
    readSettings: () => ({ debugger: true, revision: 1 }),
    schedule: (fn, ms) => { queue.push({ fn, ms }); return queue.length; },
    now: () => 1000,
    postCloseDelayMs: 0,
    healthPing: { maxAttempts: 2, intervalMs: 50, initialDelayMs: 50 },
  });

  l.next("", () => {});
  assert.equal(l.getState(), "attached");
  assert.equal(navigated.length, 1);

  // Drain all scheduled health ping attempts + retry check
  let guard = 0;
  while (queue.length && guard < 20) {
    guard += 1;
    queue.shift().fn();
  }

  assert.equal(l.getState(), "failed");
  assert.equal(l.getTelemetry().failureClass, "MODS_HEALTH_PING_FAILED");
  assert.equal(navigated.length, 2, "must navigate to fallback proxy URL on health ping failure");
  assert.ok(navigated[1].startsWith("http://localhost:8081/tv?"), "second navigation must be proxy fallback");
  assert.equal(sessionClosed, true);
});

// ============================================================================
// 4. standalone/index.html: web.service=false Guard & Multi-Gen Launch Order
// ============================================================================

function runIndexHtmlInVm(tizenMock, fetchMock) {
  const html = fs.readFileSync(path.join(ROOT, "standalone", "index.html"), "utf8");
  const script = /<script>([\s\S]*?)<\/script>/i.exec(html)[1];
  const statusEl = { textContent: "", className: "" };
  const progressBar = { style: { display: "" } };
  const timers = [];

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    tizen: tizenMock,
    location: { href: "" },
    fetch: fetchMock || (() => Promise.reject(new Error("no network"))),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    document: {
      readyState: "complete",
      hidden: false,
      addEventListener() {},
      getElementById(id) { return id === "status" ? statusEl : null; },
      getElementsByClassName(cls) { return cls === "progress-container" ? [progressBar] : []; },
    },
  };
  sandbox.window = sandbox;
  sandbox.window.addEventListener = () => {};

  vm.runInNewContext(script, sandbox);
  return { sandbox, statusEl, progressBar, timers };
}

test("standalone/index.html attempts launch even when web.service=false (Tizen 5.5) and shows firmware error only if launch fails (Tizen 10)", () => {
  // Case A: Tizen 5.5 falsely reports web.service=false, but service launches fine -> boots normally
  let launchCallsA = 0;
  let fetchCallsA = 0;
  const tizenMock55 = {
    systeminfo: {
      getCapability(cap) {
        if (cap === "http://tizen.org/feature/web.service") return false;
        if (cap === "http://tizen.org/feature/platform.version") return "5.5";
        return "";
      },
    },
    application: {
      getCurrentApplication: () => ({ appInfo: { packageId: "axotubeapp", version: "1.86.1" } }),
      launchAppControl: (_ctrl, _id, onOk) => { launchCallsA += 1; if (onOk) onOk(); },
      launch: (_id, onOk) => { launchCallsA += 1; if (onOk) onOk(); },
    },
    ApplicationControl: function (op, uri) { this.operation = op; this.uri = uri; },
    ApplicationControlData: function (k, v) { this.key = k; this.value = v; },
  };

  const resA = runIndexHtmlInVm(tizenMock55, () => {
    fetchCallsA += 1;
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
  });

  assert.ok(launchCallsA >= 1, "must still attempt to launch service when Tizen 5.5 reports web.service=false");
  assert.ok(fetchCallsA >= 1, "must proceed to health polling once launch succeeds");
  assert.notEqual(resA.statusEl.className, "error-state");

  // Case B: Tizen 10 reports web.service=false and all launch strategies fail -> shows clear firmware error
  let launchCallsB = 0;
  const tizenMock10 = {
    systeminfo: {
      getCapability(cap) {
        if (cap === "http://tizen.org/feature/web.service") return false;
        if (cap === "http://tizen.org/feature/platform.version") return "10.0";
        return "";
      },
    },
    application: {
      getCurrentApplication: () => ({ appInfo: { packageId: "axotubeapp", version: "1.86.1" } }),
      launchAppControl: (_ctrl, _id, _onOk, onErr) => { launchCallsB += 1; if (onErr) onErr(new Error("unsupported")); },
      launch: (_id, _onOk, onErr) => { launchCallsB += 1; if (onErr) onErr(new Error("unsupported")); },
    },
    ApplicationControl: function (op, uri) { this.operation = op; this.uri = uri; },
  };

  const resB = runIndexHtmlInVm(tizenMock10);
  assert.equal(launchCallsB, 3, "should attempt all 3 launch strategies before reporting web.service failure");
  assert.equal(resB.progressBar.style.display, "none", "progress indicator should hide on fatal firmware error");
  assert.equal(resB.statusEl.className, "error-state");
  assert.match(resB.statusEl.textContent, /web\.service/i);
});

test("standalone/index.html starts the service again when the TV stopped it", async () => {
  const boot = async (serviceAnswers) => {
    let starts = 0;
    const tizenMock = {
      systeminfo: { getCapability: (cap) => (cap.endsWith("platform.version") ? "6.5" : true) },
      application: {
        getCurrentApplication: () => ({ appInfo: { packageId: "axotubeapp", version: "1.91.1" } }),
        launchAppControl: (_ctrl, id, onOk) => {
          if (id === "axotubeapp.StandaloneService") starts += 1;
          onOk();
        },
      },
      ApplicationControl: function () {},
      ApplicationControlData: function () {},
    };
    const page = runIndexHtmlInVm(tizenMock, (url) => {
      const body = serviceAnswers(url, starts);
      return body ? Promise.resolve({ ok: true, json: () => Promise.resolve(body) }) : Promise.reject(new Error("refused"));
    });
    // The request deadlines (2000 ms and more) are left out: every fake request answers.
    for (let i = 0; i < 80 && !page.sandbox.location.href; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      page.timers.splice(0).filter((t) => t.ms <= 1000).forEach((t) => t.fn());
    }
    return { starts, href: page.sandbox.location.href };
  };
  const health = { ok: true, version: "1.91.1" };

  // Stopped before it answered once.
  const early = await boot((url, starts) => starts >= 2 && (url.includes("/health") ? health : { action: "proxy" }));
  assert.equal(early.starts, 2);
  assert.match(early.href, /\/tv\?/);

  // Stopped while the page waits for the debugger.
  let asked = 0;
  const late = await boot((url, starts) => {
    if (url.includes("/health")) return health;
    asked += 1;
    if (starts >= 2) return { action: "proxy" };
    return asked === 1 ? { action: "wait" } : null;
  });
  assert.equal(late.starts, 2);
  assert.match(late.href, /\/tv\?/);
});

test("standalone/index.html tries launchAppControl BEFORE launch on Tizen 3/4", () => {
  const order = [];
  const tizenMock = {
    systeminfo: {
      getCapability(cap) {
        if (cap === "http://tizen.org/feature/web.service") return true;
        if (cap === "http://tizen.org/feature/platform.version") return "3.0";
        return "";
      },
    },
    application: {
      getCurrentApplication: () => ({ appInfo: { packageId: "axotubeapp", version: "1.86.0" } }),
      launchAppControl(ctrl, serviceId, onOk, onErr) {
        order.push({ api: "launchAppControl", op: ctrl.operation, uri: ctrl.uri || null, serviceId });
        onErr(new Error("control failed"));
      },
      launch(serviceId, onOk) {
        order.push({ api: "launch", serviceId });
        onOk();
      },
    },
    ApplicationControl: function (op, uri) { this.operation = op; this.uri = uri; },
    ApplicationControlData: function (k, v) { this.key = k; this.value = v; },
  };

  const { sandbox } = runIndexHtmlInVm(tizenMock);
  assert.deepEqual(Array.from(sandbox.__AXOTUBE_BOOT__.getLaunchStrategyOrder(3)), ["launchAppControl", "launch", "wrt:service"]);
  assert.deepEqual(Array.from(sandbox.__AXOTUBE_BOOT__.getLaunchStrategyOrder(4)), ["launchAppControl", "launch", "wrt:service"]);
  assert.equal(order[0].api, "launchAppControl");
  assert.equal(order[0].uri, null);
  assert.equal(order[1].api, "launch");
});

test("standalone/index.html uses wrt:service launch path first on Tizen 9/10 with clean fallback", () => {
  const order = [];
  const tizenMock = {
    systeminfo: {
      getCapability(cap) {
        if (cap === "http://tizen.org/feature/web.service") return true;
        if (cap === "http://tizen.org/feature/platform.version") return "9.0";
        return "";
      },
    },
    application: {
      getCurrentApplication: () => ({ appInfo: { packageId: "axotubeapp", version: "1.86.0" } }),
      launchAppControl(ctrl, serviceId, onOk, onErr) {
        order.push({ api: "launchAppControl", op: ctrl.operation, uri: ctrl.uri || null, serviceId });
        if (ctrl.uri === "wrt:service") {
          onOk();
        } else {
          onErr(new Error("not needed"));
        }
      },
      launch(serviceId, onOk) {
        order.push({ api: "launch", serviceId });
        onOk();
      },
    },
    ApplicationControl: function (op, uri) { this.operation = op; this.uri = uri; },
    ApplicationControlData: function (k, v) { this.key = k; this.value = v; },
  };

  const { sandbox } = runIndexHtmlInVm(tizenMock);
  assert.deepEqual(Array.from(sandbox.__AXOTUBE_BOOT__.getLaunchStrategyOrder(9)), ["wrt:service", "launchAppControl", "launch"]);
  assert.deepEqual(Array.from(sandbox.__AXOTUBE_BOOT__.getLaunchStrategyOrder(10)), ["wrt:service", "launchAppControl", "launch"]);
  assert.equal(order[0].api, "launchAppControl");
  assert.equal(order[0].uri, "wrt:service");
});

test("service.js defers optional heavy subsystems off synchronous module load", () => {
  // Verify statically and via exported lazy state contract without binding port 8090 in parallel.
  const src = fs.readFileSync(path.join(ROOT, "service", "service.js"), "utf8");
  assert.match(src, /function startBackgroundWatchers\(\)/);
  assert.match(src, /getLazySubsystemState\s*:/);
  assert.match(src, /DEFERRED_BOOT_DELAY_MS/);

  const standaloneSrc = fs.readFileSync(path.join(ROOT, "service", "standalone.js"), "utf8");
  assert.match(standaloneSrc, /DEFERRED_UPDATER_DELAY_MS/);
  assert.match(standaloneSrc, /function initServiceUpdater\(\)/);
});
