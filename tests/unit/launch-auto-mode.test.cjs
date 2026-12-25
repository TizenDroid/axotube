"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const launchSettings = require("../../service/launchSettings.js");
const { createLauncher } = require("../../service/cdp/launcher.js");

function withTempLaunchFile(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-launch-auto-"));
  const file = path.join(dir, "axotube-launch.json");
  const prev = process.env.AXOTUBE_LAUNCH_FILE;
  process.env.AXOTUBE_LAUNCH_FILE = file;
  try {
    fn(file, dir);
  } finally {
    if (prev === undefined) delete process.env.AXOTUBE_LAUNCH_FILE;
    else process.env.AXOTUBE_LAUNCH_FILE = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function makeFakeSession() {
  return {
    closed: false,
    browserVersion: { browser: "Chrome/69.0.3497.100", chromiumMajor: 69 },
    send(method, params, cb) {
      if (method === "Page.addScriptToEvaluateOnNewDocument" || method === "Page.addScriptToEvaluateOnLoad") {
        cb(null, { identifier: "1" });
        return;
      }
      cb(null, {});
    },
    setOnClose() {},
    close() { this.closed = true; },
  };
}

function makeDeps(overrides) {
  const state = {
    settings: { mode: "auto", debugger: false, revision: 0, autoFallback: null },
    fallbackWrites: [],
    devModeCalls: 0,
    debugLaunchCalls: 0,
    attachCalls: 0,
    normalLaunches: 0,
    running: false,
  };
  const deps = Object.assign({
    supported: () => true,
    appId: () => "testpkg.YouTube",
    appRunning: (id, cb) => cb(null, state.running),
    checkDeveloperMode: (cb) => {
      state.devModeCalls += 1;
      cb(null, { ok: true, developerMode: "1", developerIP: "127.0.0.1", ip: "192.168.1.10" });
    },
    debugLaunch: (id, cb) => {
      state.debugLaunchCalls += 1;
      cb(null, 7011, { latencyMs: 12, protocol: "sdb" });
    },
    attach: (opts, cb) => {
      state.attachCalls += 1;
      cb(null, makeFakeSession());
    },
    launchNormal: () => { state.normalLaunches += 1; },
    readBundle: (name) => `/* ${name} */`,
    readSettings: () => state.settings,
    setAutoFallback: (reason, revision) => {
      const fb = { reason, revision, at: Date.now() };
      state.fallbackWrites.push(fb);
      state.settings = Object.assign({}, state.settings, { autoFallback: fb });
      return true;
    },
    clearAutoFallback: () => {
      state.settings = Object.assign({}, state.settings, { autoFallback: null });
      return true;
    },
    saveLaunch: () => {},
    loadLaunch: () => null,
    schedule: (fn) => { fn(); return null; },
    now: () => 1000,
    postCloseDelayMs: 0,
    healthPing: false,
  }, overrides || {});
  return { deps, state };
}

test("launchSettings defaults to mode=auto when no file exists", () => {
  withTempLaunchFile(() => {
    const s = launchSettings.read();
    assert.equal(s.mode, "auto");
    assert.equal(s.debugger, false);
    assert.equal(s.revision, 0);
    assert.equal(s.autoFallback, null);
  });
});

test("launchSettings migrates legacy debugger boolean files", () => {
  withTempLaunchFile((file) => {
    fs.writeFileSync(file, JSON.stringify({ debugger: true, revision: 3 }), "utf8");
    const on = launchSettings.read();
    assert.equal(on.mode, "debugger");
    assert.equal(on.debugger, true);
    assert.equal(on.revision, 3);

    fs.writeFileSync(file, JSON.stringify({ debugger: false, revision: 4 }), "utf8");
    const off = launchSettings.read();
    assert.equal(off.mode, "proxy");
    assert.equal(off.debugger, false);
    assert.equal(off.revision, 4);
  });
});

test("launchSettings setMode validates mode, increments revision, and clears autoFallback", () => {
  withTempLaunchFile(() => {
    assert.equal(launchSettings.setMode("invalid"), false);
    assert.equal(launchSettings.setMode("auto"), true);
    assert.equal(launchSettings.setAutoFallback("SDB_AUTH_REQUIRED", 1), true);

    let s = launchSettings.read();
    assert.equal(s.mode, "auto");
    assert.equal(s.revision, 1);
    assert.equal(s.autoFallback.reason, "SDB_AUTH_REQUIRED");
    assert.equal(s.autoFallback.revision, 1);

    assert.equal(launchSettings.setMode("auto"), true);
    s = launchSettings.read();
    assert.equal(s.revision, 2);
    assert.equal(s.autoFallback, null);

    assert.equal(launchSettings.setDebugger(true), true);
    assert.equal(launchSettings.read().mode, "debugger");
    assert.equal(launchSettings.setDebugger(false), true);
    assert.equal(launchSettings.read().mode, "proxy");
  });
});

test("auto mode with DEV_MODE_OFF returns proxy immediately without SDB or persisting autoFallback", () => {
  const { deps, state } = makeDeps({
    checkDeveloperMode: (cb) => {
      state.devModeCalls += 1;
      cb(null, { ok: false, developerMode: "0", developerIP: "127.0.0.1" });
    },
  });
  const launcher = createLauncher(deps);
  let reply = null;
  launcher.next("", (r) => { reply = r; });

  assert.equal(reply.action, "proxy");
  assert.equal(reply.mode, "auto");
  assert.equal(state.devModeCalls, 1);
  assert.equal(state.debugLaunchCalls, 0);
  assert.equal(state.fallbackWrites.length, 0);
});

test("auto mode with DEV_IP_MISMATCH returns proxy immediately without SDB or persisting autoFallback", () => {
  const { deps, state } = makeDeps({
    checkDeveloperMode: (cb) => {
      state.devModeCalls += 1;
      cb(null, { ok: true, developerMode: "1", developerIP: "192.168.1.99", ip: "192.168.1.10" });
    },
  });
  const launcher = createLauncher(deps);
  let reply = null;
  launcher.next("", (r) => { reply = r; });

  assert.equal(reply.action, "proxy");
  assert.equal(reply.mode, "auto");
  assert.equal(state.devModeCalls, 1);
  assert.equal(state.debugLaunchCalls, 0);
  assert.equal(state.fallbackWrites.length, 0);
});

test("auto mode caches SDB_AUTH_REQUIRED fallback and skips SDB on subsequent boots", () => {
  const { deps, state } = makeDeps({
    debugLaunch: (id, cb) => {
      state.debugLaunchCalls += 1;
      const err = new Error("SDB authentication required");
      err.code = "SDB_AUTH_REQUIRED";
      cb(err, 0, { latencyMs: 5, protocol: "sdb" });
    },
  });
  const launcher = createLauncher(deps);
  let first = null;
  launcher.next("", (r) => { first = r; });
  assert.equal(first.action, "exit");
  assert.equal(state.debugLaunchCalls, 1);
  assert.equal(state.fallbackWrites.length, 1);
  assert.equal(state.fallbackWrites[0].reason, "SDB_AUTH_REQUIRED");

  // Second boot with the same revision skips checkDeveloperMode and debugLaunch completely.
  const devBefore = state.devModeCalls;
  const sdbBefore = state.debugLaunchCalls;
  let second = null;
  launcher.next("", (r) => { second = r; });
  assert.equal(second.action, "proxy");
  assert.equal(second.mode, "auto");
  assert.equal(second.reason, "SDB_AUTH_REQUIRED");
  assert.equal(state.devModeCalls, devBefore);
  assert.equal(state.debugLaunchCalls, sdbBefore);
});

test("auto mode with Dev Mode on and 127.0.0.1 launches via SDB/CDP", () => {
  const { deps, state } = makeDeps();
  const launcher = createLauncher(deps);
  let reply = null;
  launcher.next("", (r) => { reply = r; });

  assert.equal(reply.action, "exit");
  assert.equal(reply.mode, "auto");
  assert.equal(state.devModeCalls, 1);
  assert.equal(state.debugLaunchCalls, 1);
  assert.equal(state.attachCalls, 1);
  assert.equal(launcher.isAttached(), true);
  assert.equal(state.fallbackWrites.length, 0);
});

test("auto mode accepts 1.0.0.127 and matching TV LAN IP as local developerIP", () => {
  for (const info of [
    { ok: true, developerMode: "1", developerIP: "1.0.0.127", ip: "192.168.1.10" },
    { ok: true, developerMode: "1", developerIP: "192.168.1.10", ip: "192.168.1.10" },
  ]) {
    const { deps, state } = makeDeps({
      checkDeveloperMode: (cb) => {
        state.devModeCalls += 1;
        cb(null, info);
      },
    });
    const launcher = createLauncher(deps);
    let reply = null;
    launcher.next("", (r) => { reply = r; });

    assert.equal(reply.action, "exit");
    assert.equal(reply.mode, "auto");
    assert.equal(state.debugLaunchCalls, 1);
    assert.equal(state.attachCalls, 1);
    assert.equal(state.fallbackWrites.length, 0);
  }
});

test("service /api/launch GET and POST support mode and legacy debugger boolean", () => {
  const serviceSrc = fs.readFileSync(path.join(__dirname, "../../service/service.js"), "utf8");
  const getMatch = serviceSrc.match(/app\.get\("\/api\/launch"[\s\S]*?\n\}\);/);
  const postMatch = serviceSrc.match(/app\.post\("\/api\/launch"[\s\S]*?\n\}\);/);
  assert.ok(getMatch && postMatch, "/api/launch handlers should exist in service/service.js");

  withTempLaunchFile(() => {
    const routes = {};
    const app = {
      get: (p, fn) => { routes[`GET ${p}`] = fn; },
      post: (p, fn) => { routes[`POST ${p}`] = fn; },
    };
    const runner = new Function("app", "launchSettings", `${getMatch[0]}\n${postMatch[0]}`);
    runner(app, launchSettings);

    function call(method, body) {
      let statusCode = 200;
      let payload = null;
      const res = {
        status(code) { statusCode = code; return res; },
        json(obj) { payload = obj; },
      };
      routes[`${method} /api/launch`]({ body }, res);
      return { statusCode, payload };
    }

    const initial = call("GET");
    assert.equal(initial.statusCode, 200);
    assert.equal(initial.payload.mode, "auto");
    assert.equal(initial.payload.debugger, false);
    assert.equal(initial.payload.autoFallback, null);

    const setDbg = call("POST", { debugger: true });
    assert.equal(setDbg.statusCode, 200);
    assert.equal(setDbg.payload.mode, "debugger");
    assert.equal(setDbg.payload.debugger, true);

    const setProxy = call("POST", { debugger: false });
    assert.equal(setProxy.statusCode, 200);
    assert.equal(setProxy.payload.mode, "proxy");
    assert.equal(setProxy.payload.debugger, false);

    const setAuto = call("POST", { mode: "auto" });
    assert.equal(setAuto.statusCode, 200);
    assert.equal(setAuto.payload.mode, "auto");
    assert.equal(setAuto.payload.debugger, false);

    const badMode = call("POST", { mode: "bogus" });
    assert.equal(badMode.statusCode, 400);
  });
});
