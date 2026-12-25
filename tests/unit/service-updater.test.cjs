"use strict";

// --- Merged from service-updater.test.cjs ---
{
// The service updater downloads a newer core into the service cache. These tests
// run it against a fake CDN and check what it accepts, what it refuses, and that
// what it writes is exactly what the loader reads.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const { createServiceUpdater } = require(path.join(ROOT, "service", "serviceUpdater.cjs"));

const CDN = "https://cdn.jsdelivr.net/npm/";
const MIN = 200 * 1000;

// A core-sized, loadable body: the loader will run this as a service.
function coreBody(version) {
  const head =
    "global.axotubeListenStarted = true;\n" +
    "setTimeout(function () { global.axotubeOnHealthy(); }, 20);\n" +
    "setInterval(function () {}, 1000);\n" +
    "// version " + version + "\n";
  return Buffer.from(head + "/* padding " + "x".repeat(MIN + 1000) + " */\n", "utf8");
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

// A fake CDN: text and byte responses by URL, and a log of every request.
function fakeCdn(routes) {
  const requests = [];
  function lookup(url) {
    requests.push(url);
    if (!Object.prototype.hasOwnProperty.call(routes, url)) {
      return Promise.reject(new Error("404 " + url));
    }
    const value = routes[url];
    return value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
  }
  return {
    requests: requests,
    fetchText: function (url) {
      return lookup(url).then(function (value) {
        return Buffer.isBuffer(value) ? value.toString("utf8") : String(value);
      });
    },
    fetchBytes: function (url) {
      return lookup(url).then(function (value) {
        return Buffer.isBuffer(value) ? value : Buffer.from(String(value), "utf8");
      });
    },
  };
}

function makeCacheDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-updater-"));
  return { dir: dir, cache: path.join(dir, "service-cache") };
}

function remoteRoutes(remoteVersion, shippedBytesOverride) {
  const bytes = shippedBytesOverride || coreBody(remoteVersion);
  return {
    [CDN + "axotube@latest/package.json"]: JSON.stringify({ version: remoteVersion }),
    [CDN + "axotube@" + remoteVersion + "/dist/service-core.json"]: manifestFor(remoteVersion, bytes),
    [CDN + "axotube@" + remoteVersion + "/dist/service-core.js"]: bytes,
  };
}

function updaterFor(cache, cdn, extra) {
  const notes = [];
  const updater = createServiceUpdater(
    Object.assign(
      {
        cacheDir: cache,
        shippedVersion: "1.31.0",
        fetchText: cdn.fetchText,
        fetchBytes: cdn.fetchBytes,
        notify: function (text) {
          notes.push(text);
        },
        log: function () {},
      },
      extra || {},
    ),
  );
  return { updater: updater, notes: notes };
}

test("does nothing when the published version is not newer than the shipped one", async () => {
  const { dir, cache } = makeCacheDir();
  const cdn = fakeCdn(remoteRoutes("1.31.0"));
  const { updater, notes } = updaterFor(cache, cdn);
  const status = await updater.check();
  assert.equal(status.state, "current");
  assert.equal(
    cdn.requests.filter((u) => u.includes("service-core")).length,
    0,
    "no core is downloaded when nothing is newer",
  );
  assert.deepEqual(notes, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("downloads a newer core, checks it, writes it, and tells the user once", async () => {
  const { dir, cache } = makeCacheDir();
  const bytes = coreBody("1.32.0");
  const cdn = fakeCdn(remoteRoutes("1.32.0", bytes));
  const { updater, notes } = updaterFor(cache, cdn);
  const status = await updater.check();
  assert.equal(status.state, "ready");
  assert.equal(status.latest, "1.32.0");

  const expectedFile = "service-core-1.32.0-" + sha256(bytes).slice(0, 8) + ".js";
  const meta = JSON.parse(fs.readFileSync(path.join(cache, "meta.json"), "utf8"));
  assert.deepEqual(meta, { version: "1.32.0", sha256: sha256(bytes), file: expectedFile });
  assert.deepEqual(fs.readFileSync(path.join(cache, expectedFile)), bytes);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /1\.32\.0/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a second check does not download the same version again", async () => {
  const { dir, cache } = makeCacheDir();
  const cdn = fakeCdn(remoteRoutes("1.32.0"));
  const { updater, notes } = updaterFor(cache, cdn);
  await updater.check();
  const before = cdn.requests.length;
  const status = await updater.check();
  assert.equal(status.state, "ready");
  const later = cdn.requests.slice(before);
  assert.equal(later.filter((u) => u.includes("service-core")).length, 0);
  assert.equal(notes.length, 1, "the user is told once, not on every check");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("refuses a core whose bytes fail the published checksum, and writes nothing", async () => {
  const { dir, cache } = makeCacheDir();
  const honest = coreBody("1.32.0");
  const tampered = Buffer.from(honest.toString("utf8").replace("padding", "PADDING"), "utf8");
  const routes = remoteRoutes("1.32.0", honest);
  routes[CDN + "axotube@1.32.0/dist/service-core.js"] = tampered;
  const cdn = fakeCdn(routes);
  const { updater, notes } = updaterFor(cache, cdn);
  const status = await updater.check();
  assert.equal(status.state, "error");
  assert.match(status.error, /checksum/);
  assert.equal(fs.existsSync(path.join(cache, "meta.json")), false);
  assert.equal(fs.existsSync(path.join(cache, "core-1.32.0.js")), false);
  assert.deepEqual(notes, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("refuses a truncated core (fewer bytes than the manifest says)", async () => {
  const { dir, cache } = makeCacheDir();
  const full = coreBody("1.32.0");
  const routes = remoteRoutes("1.32.0", full);
  const manifest = JSON.parse(routes[CDN + "axotube@1.32.0/dist/service-core.json"]);
  manifest.bytes = full.length + 5000;
  routes[CDN + "axotube@1.32.0/dist/service-core.json"] = JSON.stringify(manifest);
  const cdn = fakeCdn(routes);
  const { updater } = updaterFor(cache, cdn);
  const status = await updater.check();
  assert.equal(status.state, "error");
  assert.match(status.error, /truncated/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("refuses a core that is far too small to be the service", async () => {
  const { dir, cache } = makeCacheDir();
  const tiny = Buffer.from("setInterval(function () {}, 1000);\n", "utf8");
  const cdn = fakeCdn(remoteRoutes("1.32.0", tiny));
  const { updater } = updaterFor(cache, cdn);
  const status = await updater.check();
  assert.equal(status.state, "error");
  assert.match(status.error, /suspicious size/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("refuses a core that is far too large", async () => {
  const { dir, cache } = makeCacheDir();
  const huge = Buffer.alloc(5 * 1024 * 1024 + 10, "a");
  const cdn = fakeCdn(remoteRoutes("1.32.0", huge));
  const { updater } = updaterFor(cache, cdn);
  const status = await updater.check();
  assert.equal(status.state, "error");
  assert.match(status.error, /suspicious size/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("refuses a version that was already rolled back, without downloading it", async () => {
  const { dir, cache } = makeCacheDir();
  const cdn = fakeCdn(remoteRoutes("1.32.0"));
  const { updater } = updaterFor(cache, cdn, { isRejected: (v) => v === "1.32.0" });
  const status = await updater.check();
  assert.equal(status.state, "rejected");
  assert.equal(cdn.requests.filter((u) => u.includes("service-core")).length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a manifest for a different version is refused", async () => {
  const { dir, cache } = makeCacheDir();
  const bytes = coreBody("1.32.0");
  const routes = remoteRoutes("1.32.0", bytes);
  routes[CDN + "axotube@1.32.0/dist/service-core.json"] = manifestFor("1.33.0", bytes);
  const cdn = fakeCdn(routes);
  const { updater } = updaterFor(cache, cdn);
  const status = await updater.check();
  assert.equal(status.state, "error");
  assert.match(status.error, /does not match/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a published package.json without a usable version is refused", async () => {
  const { dir, cache } = makeCacheDir();
  const routes = remoteRoutes("1.32.0");
  routes[CDN + "axotube@latest/package.json"] = JSON.stringify({ version: "latest" });
  const cdn = fakeCdn(routes);
  const { updater } = updaterFor(cache, cdn);
  const status = await updater.check();
  assert.equal(status.state, "error");
  assert.match(status.error, /no usable version/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a network failure is reported as a status and never rejects", async () => {
  const { dir, cache } = makeCacheDir();
  const routes = {};
  routes[CDN + "axotube@latest/package.json"] = new Error("ENOTFOUND cdn.jsdelivr.net");
  const cdn = fakeCdn(routes);
  const { updater } = updaterFor(cache, cdn);
  const status = await updater.check();
  assert.equal(status.state, "error");
  assert.match(status.error, /ENOTFOUND/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("concurrent checks share one request", async () => {
  const { dir, cache } = makeCacheDir();
  const cdn = fakeCdn(remoteRoutes("1.31.0"));
  const { updater } = updaterFor(cache, cdn);
  const a = updater.check();
  const b = updater.check();
  assert.equal(a, b, "the same in-flight promise is returned");
  await a;
  assert.equal(cdn.requests.filter((u) => u.endsWith("package.json")).length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("installing a newer core removes the older downloaded copies", async () => {
  const { dir, cache } = makeCacheDir();
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, "core-1.31.5.js"), "old");
  const cdn = fakeCdn(remoteRoutes("1.32.0"));
  const { updater } = updaterFor(cache, cdn);
  await updater.check();
  const meta = JSON.parse(fs.readFileSync(path.join(cache, "meta.json"), "utf8"));
  assert.equal(fs.existsSync(path.join(cache, "core-1.31.5.js")), false);
  assert.match(meta.file, /^service-core-1\.32\.0-[a-f0-9]{8}\.js$/);
  assert.equal(fs.existsSync(path.join(cache, meta.file)), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("without a cache folder the updater stays disabled and asks nothing", async () => {
  const cdn = fakeCdn(remoteRoutes("1.32.0"));
  const { updater } = updaterFor(null, cdn);
  const status = await updater.check();
  assert.equal(status.state, "disabled");
  assert.equal(cdn.requests.length, 0);
});

test("what the updater writes is what the loader starts", async () => {
  const { dir, cache } = makeCacheDir();
  const bytes = coreBody("1.32.0");
  const cdn = fakeCdn(remoteRoutes("1.32.0", bytes));
  const { updater } = updaterFor(cache, cdn);
  const status = await updater.check();
  assert.equal(status.state, "ready");

  // Lay out a WGT the way the TV has it, with the updater's cache in place.
  const dist = path.join(dir, "service", "dist");
  fs.mkdirSync(dist, { recursive: true });
  fs.copyFileSync(path.join(ROOT, "service", "loader.js"), path.join(dist, "index.js"));
  fs.writeFileSync(path.join(dist, "core.js"), coreBody("1.31.0"));
  fs.writeFileSync(path.join(dist, "version.json"), JSON.stringify({ version: "1.31.0" }));
  fs.renameSync(cache, path.join(dist, "service-cache"));

  const run = spawnSync(process.execPath, ["index.js"], {
    cwd: dist,
    encoding: "utf8",
    timeout: 1500,
    env: Object.assign({}, process.env, { AXOTUBE_HEALTH_TIMEOUT_MS: "45000" }),
  });
  const out = (run.stdout || "") + (run.stderr || "");
  assert.match(out, /1\.32\.0 \(downloaded\) is answering/);
  fs.rmSync(dir, { recursive: true, force: true });
});
}

// --- Merged from updater-origin.test.cjs ---
{
// The updater's update calls must reach the proxy wherever the page is served
// from. On the CDP path the page is youtube.com, so the launcher names the proxy
// through window.__axotubeProxyUrl. The function is read from the source and run
// against stub windows, so the real code is what is tested.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const src = fs.readFileSync(path.join(ROOT, "mods", "features", "updater.js"), "utf8");
const fnSource = /function proxyUrl\(path\) \{[\s\S]*?\r?\n\}\r?\n/.exec(src);

function proxyUrlFor(win, p) {
  assert.ok(fnSource, "proxyUrl is defined in updater.js");
  const sandbox = { window: win };
  chrome47.createContext(sandbox);
  const rs = fs.readFileSync(path.join(ROOT, "mods", "core", "runtimeState.js"), "utf8").replace(/^export\s+\{[\s\S]*?\};?\s*$/gm, "").replace(/^export\s+(?=(?:var|function)\b)/gm, "");
  vm.runInContext(rs + "\n" + fnSource[0] + ";\nresult = proxyUrl(" + JSON.stringify(p) + ");", Object.assign(sandbox, { result: null }));
  return sandbox.result;
}

test("on the CDP path (youtube.com) the update calls go to the proxy, not the page origin", () => {
  const win = { location: { origin: "https://www.youtube.com" }, __axotubeProxyUrl: "http://127.0.0.1:8081" };
  assert.equal(proxyUrlFor(win, "/axotube/update/check"), "http://127.0.0.1:8081/axotube/update/check");
});

test("on the proxy path the page origin is used, as before", () => {
  const win = { location: { origin: "http://localhost:8081" } };
  assert.equal(proxyUrlFor(win, "/axotube/update/apply"), "http://localhost:8081/axotube/update/apply");
});

test("a page with no origin falls back to the default proxy address", () => {
  assert.equal(proxyUrlFor({ location: {} }, "/axotube/update/check"), "http://localhost:8081/axotube/update/check");
});
}

// --- bundleUpdater race test (from audit-10-fixes.test.cjs) ---
{
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ROOT = path.resolve(__dirname, "..", "..");
const bundleUpdates = require(path.join(ROOT, "service", "bundleUpdates.cjs"));

test("bundleUpdater serializes overlapping check() and apply() without ENOENT race", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "axo-bundle-race-"));
  const bundledDir = path.join(tmpRoot, "bundled");
  const cacheDir = path.join(tmpRoot, "cache");
  fs.mkdirSync(bundledDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(bundledDir, "version.json"), JSON.stringify({ version: "1.91.0" }));
  fs.writeFileSync(path.join(bundledDir, "userScript.js"), "/* AxoTube */" + "x".repeat(1200));
  fs.writeFileSync(path.join(bundledDir, "early.js"), "/* AxoTube */" + "x".repeat(1200));

  let fetchCalls = 0;
  const updater = bundleUpdates.createBundleUpdater({
    bundledDir,
    cacheDir,
    packageName: "axotube",
    fetchText(url) {
      fetchCalls += 1;
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          if (url.endsWith("package.json")) {
            resolve(JSON.stringify({ version: "1.92.0" }));
            return;
          }
          if (url.indexOf("/chunks/") !== -1) {
            const err = new Error("HTTP 404");
            err.status = 404;
            reject(err);
            return;
          }
          resolve("/* AxoTube 1.92.0 */" + "y".repeat(1200));
        }, 15);
      });
    },
  });

  const [r1, r2, r3] = await Promise.all([updater.check(), updater.apply(), updater.apply()]);
  assert.equal(r1.version, "1.92.0");
  assert.equal(r2.version, "1.92.0");
  assert.equal(r3.version, "1.92.0");
  assert.equal(updater.status().current, "1.92.0");
  assert.equal(updater.status().error, null);
  assert.ok(fetchCalls >= 1);
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});
}
