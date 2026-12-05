"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const acorn = require(path.join(ROOT, "mods", "node_modules", "acorn"));
const cdp = require(path.join(ROOT, "service", "cdp", "cdp.js"));
const launcher = require(path.join(ROOT, "service", "cdp", "launcher.js"));
const httpRouter = require(path.join(ROOT, "service", "httpRouter.js"));
const updateRoutes = require(path.join(ROOT, "service", "routes", "updates.js"));

function loadLoaderNoAutostart() {
  const prev = process.env.AXOTUBE_LOADER_NO_AUTOSTART;
  process.env.AXOTUBE_LOADER_NO_AUTOSTART = "1";
  const loaderPath = path.join(ROOT, "service", "loader.js");
  delete require.cache[require.resolve(loaderPath)];
  try {
    return require(loaderPath);
  } finally {
    if (prev === undefined) delete process.env.AXOTUBE_LOADER_NO_AUTOSTART;
    else process.env.AXOTUBE_LOADER_NO_AUTOSTART = prev;
  }
}

function makeFakeLauncherDeps(sessionSendImpl) {
  let appRunningCalls = 0;
  let closeHandler = null;
  const sentMethods = [];
  const fakeSession = {
    closed: false,
    browserVersion: { browser: "Chrome/56.0.2924.0", chromiumMajor: 56 },
    send(method, params, cb) {
      sentMethods.push({ method, params });
      sessionSendImpl(method, params, cb);
    },
    setOnClose(fn) {
      closeHandler = fn;
    },
    close() {
      fakeSession.closed = true;
      if (closeHandler) closeHandler();
    },
  };

  const deps = {
    supported: () => true,
    appId: () => "axotubeapp.AxoTubeStandalone",
    appRunning: (_appId, cb) => {
      appRunningCalls += 1;
      cb(null, false);
    },
    debugLaunch: (_appId, cb) => cb(null, 9222, { protocol: "binary", latencyMs: 12 }),
    checkDeveloperMode: (cb) => cb(null, { ok: true, ip: "192.168.1.50", developerIP: "127.0.0.1", developerMode: "1" }),
    attach: (_opts, cb) => cb(null, fakeSession),
    launchNormal: () => {},
    readBundle: (name) => "/* " + name + " */",
    readSettings: () => ({ debugger: true, revision: 1 }),
    schedule: (fn, ms) => setTimeout(fn, Math.min(ms, 10)),
    now: () => Date.now(),
  };

  return { deps, sentMethods, fakeSession, getAppRunningCalls: () => appRunningCalls };
}

test("Bug 1: launcher.js tolerates Page.setBypassCSP -32601 on Chromium 47-56 and completes attach + navigation", () => {
  const { deps, sentMethods } = makeFakeLauncherDeps((method, _params, cb) => {
    if (method === "Page.enable") return cb(null, {});
    if (method === "Page.setBypassCSP") {
      const err = new Error("'Page.setBypassCSP' wasn't found");
      err.cdpCode = -32601;
      return cb(err, null);
    }
    if (method === "Page.addScriptToEvaluateOnNewDocument") {
      const err = new Error("'Page.addScriptToEvaluateOnNewDocument' wasn't found");
      err.cdpCode = -32601;
      return cb(err, null);
    }
    if (method === "Page.addScriptToEvaluateOnLoad") {
      return cb(null, { identifier: "legacy-1" });
    }
    if (method === "Page.navigate") {
      return cb(null, { frameId: "main-frame" });
    }
    cb(null, {});
  });

  const l = launcher.createLauncher(deps);
  let reply = null;
  l.next("", (body) => {
    reply = body;
  });

  try {
    assert.equal(reply.action, "exit");
    assert.equal(l.getState(), "attached");
    const telemetry = l.getTelemetry();
    assert.equal(telemetry.method, "Page.addScriptToEvaluateOnLoad");
    assert.equal(telemetry.failureClass, null);
    assert.equal(telemetry.failureReason, "");
    const methods = sentMethods.map((m) => m.method);
    assert.ok(methods.includes("Page.setBypassCSP"));
    assert.ok(methods.includes("Page.addScriptToEvaluateOnLoad"));
    assert.ok(methods.includes("Page.navigate"));
  } finally {
    l.stop();
  }
});

test("Bug 1: launcher.js still fails cleanly on non-method-not-found Page.setBypassCSP error", () => {
  const { deps, sentMethods } = makeFakeLauncherDeps((method, _params, cb) => {
    if (method === "Page.enable") return cb(null, {});
    if (method === "Page.setBypassCSP") {
      return cb(new Error("CDP socket closed"), null);
    }
    cb(null, {});
  });

  const l = launcher.createLauncher(deps);
  l.next("", () => {});

  try {
    assert.equal(l.getState(), "failed");
    const status = l.status();
    assert.match(status.reason, /Page\.setBypassCSP: CDP socket closed/);
    const methods = sentMethods.map((m) => m.method);
    assert.ok(!methods.includes("Page.navigate"), "should not navigate after fatal transport error");
  } finally {
    l.stop();
  }
});

test("Bug 2: loader.js resolves persistent Tizen apps_rw/<pkg>/data and never pollutes non-Tizen HOME", () => {
  const loader = loadLoaderNoAutostart();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-tizen-datadir-"));
  try {
    const fakeHome = path.join(root, "home", "owner");
    const pkg = "axotubeapp";
    const appsRwPkg = path.join(fakeHome, "apps_rw", pkg);
    const shippedDir = path.join(root, "opt", "usr", "apps", pkg, "res", "wgt", "service", "dist");
    fs.mkdirSync(appsRwPkg, { recursive: true });
    fs.mkdirSync(shippedDir, { recursive: true });

    assert.equal(loader.detectPackageId(shippedDir), pkg);
    assert.equal(loader.detectPackageId("C:\\tizen\\apps\\myPkg123\\res\\wgt\\service\\dist"), "myPkg123");

    const dataDir = loader.chooseDataDir({
      shippedDir: shippedDir,
      homeDir: fakeHome,
      tmpDir: path.join(root, "tmp"),
    });
    assert.equal(dataDir, path.join(appsRwPkg, "data"));
    assert.equal(fs.existsSync(dataDir), true);

    const cacheDir = loader.chooseCacheDir(dataDir, { tmpDir: path.join(root, "tmp") });
    assert.equal(cacheDir, path.join(appsRwPkg, "data", "service-cache"));
    assert.equal(fs.existsSync(cacheDir), true);

    // Non-Tizen desktop machine: even if shippedDir contains /apps/<pkg>/,
    // HOME has no apps_rw folder so loader must NOT create HOME/apps_rw.
    const desktopHome = path.join(root, "desktop-home");
    fs.mkdirSync(desktopHome, { recursive: true });
    const desktopDataDir = loader.chooseDataDir({
      shippedDir: shippedDir,
      homeDir: desktopHome,
      tmpDir: path.join(root, "tmp"),
    });
    assert.equal(desktopDataDir, shippedDir);
    assert.equal(fs.existsSync(path.join(desktopHome, "apps_rw")), false, "must not pollute desktop HOME");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Bug 2: loader.js boots cached core from persistent apps_rw/<pkg>/data/service-cache and sets axotubeShippedDir + axotubeDataDir", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-tizen-boot-"));
  const pkg = "axotubeapp";
  const fakeHome = path.join(root, "home", "owner");
  const persistentData = path.join(fakeHome, "apps_rw", pkg, "data");
  const persistentCache = path.join(persistentData, "service-cache");
  const shippedDist = path.join(root, "opt", "usr", "apps", pkg, "res", "wgt", "service", "dist");
  try {
    fs.mkdirSync(persistentCache, { recursive: true });
    fs.mkdirSync(shippedDist, { recursive: true });

    fs.copyFileSync(path.join(ROOT, "service", "loader.js"), path.join(shippedDist, "index.js"));
    fs.writeFileSync(path.join(shippedDist, "version.json"), JSON.stringify({ version: "1.58.1" }), "utf8");
    fs.writeFileSync(
      path.join(shippedDist, "core.js"),
      'console.log("BOOTED_SHIPPED"); global.axotubeOnHealthy(); process.exit(0);\n',
      "utf8"
    );

    const cachedSource = [
      'console.log("BOOTED_CACHED:" + JSON.stringify({ shipped: global.axotubeShippedDir, data: global.axotubeDataDir, cache: global.axotubeServiceCacheDir, ver: global.axotubeServiceVersion }));',
      'global.axotubeOnHealthy();',
      'process.exit(0);',
    ].join("\n");
    const sha256 = crypto.createHash("sha256").update(cachedSource, "utf8").digest("hex");
    fs.writeFileSync(path.join(persistentCache, "core-1.60.0.js"), cachedSource, "utf8");
    fs.writeFileSync(
      path.join(persistentCache, "meta.json"),
      JSON.stringify({ version: "1.60.0", sha256: sha256, file: "core-1.60.0.js" }),
      "utf8"
    );

    // Make shippedDist read-only to simulate Tizen /opt/usr/apps/<pkg>/res/wgt/service/dist
    fs.chmodSync(shippedDist, 0o555);

    const result = spawnSync(process.execPath, ["index.js"], {
      cwd: shippedDist,
      encoding: "utf8",
      timeout: 5000,
      env: Object.assign({}, process.env, { HOME: fakeHome }),
    });
    const out = (result.stdout || "") + (result.stderr || "");
    assert.equal(result.status, 0, "loader exited non-zero: " + out);
    const match = /BOOTED_CACHED:(\{.*\})/.exec(out);
    assert.ok(match, "expected cached core 1.60.0 to boot; output was:\n" + out);
    const info = JSON.parse(match[1]);
    assert.equal(info.ver, "1.60.0");
    assert.equal(fs.realpathSync(info.shipped), fs.realpathSync(shippedDist));
    assert.equal(fs.realpathSync(info.data), fs.realpathSync(persistentData));
    assert.equal(fs.realpathSync(info.cache), fs.realpathSync(persistentCache));
  } finally {
    try { fs.chmodSync(shippedDist, 0o755); } catch (_e) {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Bug 2: proxy.js resolves BUNDLED_DIR and version.json via global.axotubeShippedDir when axotubeDataDir is separate", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-proxy-dirs-"));
  try {
    const shippedWgt = path.join(root, "wgt");
    const shippedDist = path.join(shippedWgt, "service", "dist");
    const shippedUserscript = path.join(shippedWgt, "userscript");
    const shippedChunks = path.join(shippedUserscript, "chunks");
    const persistentData = path.join(root, "apps_rw", "axotubeapp", "data");

    fs.mkdirSync(shippedDist, { recursive: true });
    fs.mkdirSync(shippedChunks, { recursive: true });
    fs.mkdirSync(persistentData, { recursive: true });

    fs.writeFileSync(path.join(shippedDist, "version.json"), JSON.stringify({ version: "1.60.0" }), "utf8");
    fs.writeFileSync(path.join(shippedUserscript, "userScript.js"), "/* shipped userscript */", "utf8");
    fs.writeFileSync(path.join(shippedUserscript, "early.js"), "/* shipped early */", "utf8");
    fs.writeFileSync(path.join(shippedChunks, "settings.js"), "/* shipped chunk */", "utf8");

    const proxySrc = fs.readFileSync(path.join(ROOT, "service", "proxy.js"), "utf8");
    assert.match(proxySrc, /var SHIPPED_DIR = global\.axotubeShippedDir \|\| __dirname;/);
    assert.match(proxySrc, /path\.join\(SHIPPED_DIR, "\.\.", "\.\.", "userscript"\)/);
    assert.match(proxySrc, /path\.join\(SHIPPED_DIR, "version\.json"\)/);
    assert.match(proxySrc, /path\.join\(SHIPPED_DIR, "\.\.", "\.\.", "userscript", "chunks"\)/);

    // Evaluate the exact path-resolution expressions against our separate shipped & data dirs
    const SHIPPED_DIR = shippedDist;
    const DATA_DIR = persistentData;
    const candidates = [
      path.join(SHIPPED_DIR, "..", "..", "userscript"),
      path.join(SHIPPED_DIR, "..", "standalone", "userscript"),
      path.join(DATA_DIR, "..", "..", "userscript"),
      path.join(DATA_DIR, "..", "standalone", "userscript"),
    ];
    let resolvedBundled = candidates[0];
    for (let i = 0; i < candidates.length; i++) {
      if (fs.existsSync(path.join(candidates[i], "userScript.js"))) {
        resolvedBundled = candidates[i];
        break;
      }
    }
    assert.equal(resolvedBundled, shippedUserscript);

    const versionFiles = [path.join(SHIPPED_DIR, "version.json"), path.join(DATA_DIR, "version.json")];
    let resolvedVersion = "unknown";
    for (let j = 0; j < versionFiles.length; j++) {
      try {
        const v = JSON.parse(fs.readFileSync(versionFiles[j], "utf8")).version;
        if (v) {
          resolvedVersion = v;
          break;
        }
      } catch (_e) {}
    }
    assert.equal(resolvedVersion, "1.60.0");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Bug 2: POST /axotube/service/restart responds 200 and invokes injected restartService callback", async () => {
  const app = httpRouter();
  const events = [];
  let restarted = false;
  let resolveRestart;
  const restartPromise = new Promise((resolve) => {
    resolveRestart = resolve;
  });

  updateRoutes.mountUpdateRoutes(app, {
    bundleUpdater: { status: () => ({ current: "1.60.0", latest: "1.60.0", available: false }) },
    diagnostics: {
      record(level, msg) { events.push({ level, msg }); },
      setBundle() {},
      setServiceUpdate() {},
    },
    restartService() {
      restarted = true;
      resolveRestart();
    },
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    const response = await new Promise((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port, path: "/axotube/service/restart", method: "POST" },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (c) => { body += c; });
          res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
        }
      );
      req.on("error", reject);
      req.end();
    });

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { ok: true, restarting: true });
    assert.ok(events.some((e) => e.level === "info" && e.msg === "service restart requested"));

    await restartPromise;
    assert.equal(restarted, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Bug 2: diagnostics.html and generated diagnosticsPage.js expose Restart service button wired to /axotube/service/restart", () => {
  const html = fs.readFileSync(path.join(ROOT, "service", "web", "diagnostics.html"), "utf8");
  const pageJs = fs.readFileSync(path.join(ROOT, "service", "diagnosticsPage.js"), "utf8");
  assert.match(html, /id="restartServiceBtn"/);
  assert.match(html, /\/axotube\/service\/restart/);
  assert.match(pageJs, /restartServiceBtn/);
  assert.match(pageJs, /\/axotube\/service\/restart/);
});

test("dist/service.js parses cleanly as strict ES5", () => {
  const distServicePath = path.join(ROOT, "dist", "service.js");
  const code = fs.readFileSync(distServicePath, "utf8");
  assert.doesNotThrow(() => {
    acorn.parse(code, { ecmaVersion: 5 });
  });
});

test("Bug 1: cdp.isMethodNotFoundError catches Chromium 47-56 variants and ignores transport errors", () => {
  assert.equal(cdp.isMethodNotFoundError(new Error("'Page.setBypassCSP' wasn't found")), true);
  assert.equal(cdp.isMethodNotFoundError(new Error("Method not found")), true);
  assert.equal(cdp.isMethodNotFoundError({ code: -32601, message: "" }), true);
  assert.equal(cdp.isMethodNotFoundError({ cdpCode: -32601, message: "" }), true);
  assert.equal(cdp.isMethodNotFoundError(new Error("CDP socket closed")), false);
  assert.equal(cdp.isMethodNotFoundError(new Error("Page.setBypassCSP timed out")), false);
});

test("Bug 2: POST /axotube/service/restart is idempotent on rapid double-clicks", async () => {
  const app = httpRouter();
  const events = [];
  let restartCount = 0;
  let resolveRestart;
  const restartPromise = new Promise((resolve) => {
    resolveRestart = resolve;
  });

  updateRoutes.mountUpdateRoutes(app, {
    bundleUpdater: { status: () => ({ current: "1.60.0", latest: "1.60.0", available: false }) },
    diagnostics: {
      record(level, msg) { events.push({ level, msg }); },
      setBundle() {},
      setServiceUpdate() {},
    },
    restartService() {
      restartCount += 1;
      resolveRestart();
    },
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  function postRestart() {
    return new Promise((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port, path: "/axotube/service/restart", method: "POST" },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (c) => { body += c; });
          res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
        }
      );
      req.on("error", reject);
      req.end();
    });
  }

  try {
    const [r1, r2] = await Promise.all([postRestart(), postRestart()]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.deepEqual(r1.body, { ok: true, restarting: true });
    assert.deepEqual(r2.body, { ok: true, restarting: true });

    await restartPromise;
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(restartCount, 1, "restartService must only be invoked once");
    assert.equal(
      events.filter((e) => e.msg === "service restart requested").length,
      1,
      "restart event must only be recorded once"
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Bug 2: diagnostics.html disables restart button while restarting and skips disabled buttons in navButtons", () => {
  const html = fs.readFileSync(path.join(ROOT, "service", "web", "diagnostics.html"), "utf8");
  assert.match(html, /btn\.disabled = true/);
  assert.match(html, /!b\.disabled/);
});
