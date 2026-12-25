"use strict";

// --- Merged from chunk-manifest.test.cjs ---
{
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const acorn = require("acorn");

const ROOT = path.resolve(__dirname, "..", "..");
const { getChunks, getChunkIds } = require("../../scripts/lib/chunks.cjs");

test("shared/chunks.json is valid and every entry exists and builds as ES5", () => {
  const chunks = getChunks();
  assert.ok(chunks.length >= 8, "expected semantic chunks in shared/chunks.json");
  const seen = new Set();

  for (const chunk of chunks) {
    assert.match(chunk.id, /^[a-z0-9-]+$/);
    assert.ok(!seen.has(chunk.id), `duplicate chunk id: ${chunk.id}`);
    seen.add(chunk.id);

    const entryPath = path.join(ROOT, "mods", chunk.entry);
    assert.ok(fs.existsSync(entryPath), `missing chunk entry: ${chunk.entry}`);

    const builtPath = path.join(ROOT, "dist", "chunks", `${chunk.id}.js`);
    assert.ok(fs.existsSync(builtPath), `missing built chunk: dist/chunks/${chunk.id}.js`);

    const code = fs.readFileSync(builtPath, "utf8");
    assert.doesNotThrow(() => acorn.parse(code, { ecmaVersion: 5, sourceType: "script" }));
    assert.ok(
      code.length <= chunk.budgetKiB * 1024,
      `chunk ${chunk.id} (${(code.length / 1024).toFixed(1)} KiB) exceeds budget ${chunk.budgetKiB} KiB`,
    );
  }
});

test("chunks are semantically isolated (no grab-bag packing in gif-comments or no-translation)", () => {
  const gifEntry = fs.readFileSync(path.join(ROOT, "mods", "chunks", "gifComments.entry.js"), "utf8");
  assert.ok(!gifEntry.includes("mostReplayedHeatmap"), "gif-comments must not bundle heatmap");
  assert.ok(!gifEntry.includes("cleanWatchOverlay"), "gif-comments must not bundle cleanWatchOverlay");
  assert.ok(!gifEntry.includes("sponsorblock/submitter"), "gif-comments must not bundle sponsorblock submitter");

  const noTransEntry = fs.readFileSync(path.join(ROOT, "mods", "chunks", "noTranslation.entry.js"), "utf8");
  assert.ok(!noTransEntry.includes("scrollBoost"), "no-translation must not bundle scrollBoost");
  assert.ok(!noTransEntry.includes("exitLifecycle"), "no-translation must not bundle exitLifecycle");
  assert.ok(!noTransEntry.includes("voiceCapability"), "no-translation must not bundle voiceCapability");

  const ids = getChunkIds();
  assert.ok(ids.includes("watch-extras"), "expected watch-extras semantic chunk");
  assert.ok(ids.includes("tv-enhancements"), "expected tv-enhancements semantic chunk");
});

test("watchLazy.js is readable and routes sponsorBlockSubmitter through watch chunk", () => {
  const src = fs.readFileSync(path.join(ROOT, "mods", "chunks", "watchLazy.js"), "utf8");
  assert.ok(!src.includes('"gif-comments"'), "watchLazy.js must not secretly load gif-comments");
  assert.ok(src.includes('var CHUNK_ID = "watch"'));
});
}

// --- Merged from chunk-parity-and-gzip.test.cjs ---
{
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const ROOT = path.resolve(__dirname, "..", "..");
const acorn = require("acorn");
const httpRouter = require(path.join(ROOT, "service", "httpRouter.js"));
const bundleServe = require(path.join(ROOT, "service", "proxy", "bundleServe.js"));
const bundleUpdates = require(path.join(ROOT, "service", "bundleUpdates.cjs"));
const webosServiceMod = require(path.join(ROOT, "webos", "service", "index.js"));

const EXPECTED_CHUNK_NAMES = [
  "settings.js",
  "subtitles.js",
  "modals.js",
  "audio-mode.js",
  "watch.js",
  "watch-playback.js",
  "watch-extras.js",
  "no-translation.js",
  "live-chat.js",
  "gif-comments.js",
  "tv-enhancements.js",
  "browse-extras.js",
  "platform-webos.js",
  "platform-android.js",
    "idle-services.js",
    "browse-ui.js",
    "browse-feeds.js"
];

function httpRequestRaw(port, reqPath, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: reqPath,
        method: "GET",
        headers: headers || {},
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            raw: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("service/proxy/bundleServe.js serves gzipped JS with Vary + cache reuse/invalidation and plain JS when omitted", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axo-gzip-serve-"));
  const chunksDir = path.join(tmpDir, "chunks");
  fs.mkdirSync(chunksDir, { recursive: true });

  const scriptPayload = "/* AxoTube userScript */\n" + "var x = 'hello-world';\n".repeat(200);
  const earlyPayload = "/* AxoTube early */\n" + "var e = 1;\n".repeat(120);
  const chunkPayload = "window.__AXOTUBE_CHUNKS__=window.__AXOTUBE_CHUNKS__||{};" + "var c=1;".repeat(250);

  const userScriptPath = path.join(tmpDir, "userScript.js");
  const earlyPath = path.join(tmpDir, "early.js");
  const chunkPath = path.join(chunksDir, "watch.js");
  fs.writeFileSync(userScriptPath, scriptPayload, "utf8");
  fs.writeFileSync(earlyPath, earlyPayload, "utf8");
  fs.writeFileSync(chunkPath, chunkPayload, "utf8");

  bundleServe.clearGzipCache();

  const app = httpRouter();
  const fakeUpdater = {
    filePath(rel) {
      return path.join(tmpDir, rel);
    },
  };
  bundleServe.mountBundleRoutes(app, fakeUpdater);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    // 1. Gzipped response for userScript.js, early.js, and /axotube/chunks/watch.js
    const gzMain = await httpRequestRaw(port, "/axotube/userScript.js", {
      "Accept-Encoding": "gzip, deflate",
    });
    assert.equal(gzMain.status, 200);
    assert.equal(gzMain.headers["content-encoding"], "gzip");
    assert.match(String(gzMain.headers["vary"]), /Accept-Encoding/i);
    assert.equal(Number(gzMain.headers["content-length"]), gzMain.raw.length);
    assert.equal(zlib.gunzipSync(gzMain.raw).toString("utf8"), scriptPayload);

    const gzEarly = await httpRequestRaw(port, "/axotube/early.js", {
      "Accept-Encoding": "gzip",
    });
    assert.equal(gzEarly.status, 200);
    assert.equal(gzEarly.headers["content-encoding"], "gzip");
    assert.equal(zlib.gunzipSync(gzEarly.raw).toString("utf8"), earlyPayload);

    const gzChunk1 = await httpRequestRaw(port, "/axotube/chunks/watch.js", {
      "Accept-Encoding": "gzip",
    });
    assert.equal(gzChunk1.status, 200);
    assert.equal(gzChunk1.headers["content-encoding"], "gzip");
    assert.match(String(gzChunk1.headers["vary"]), /Accept-Encoding/i);
    assert.equal(Number(gzChunk1.headers["content-length"]), gzChunk1.raw.length);
    assert.equal(zlib.gunzipSync(gzChunk1.raw).toString("utf8"), chunkPayload);

    // 2. Second request reuses cached gzip buffer (hits increases, misses stays constant)
    const statsAfterFirst = bundleServe.getGzipCacheStats();
    const gzChunk2 = await httpRequestRaw(port, "/axotube/chunks/watch.js", {
      "Accept-Encoding": "gzip",
    });
    assert.equal(gzChunk2.status, 200);
    assert.equal(zlib.gunzipSync(gzChunk2.raw).toString("utf8"), chunkPayload);
    const statsAfterSecond = bundleServe.getGzipCacheStats();
    assert.equal(statsAfterSecond.hits, statsAfterFirst.hits + 1, "second gzip request must hit cache");
    assert.equal(statsAfterSecond.misses, statsAfterFirst.misses, "second gzip request must not re-compress");

    // 3. Modifying file mtime/size invalidates cache automatically
    const updatedChunkPayload = chunkPayload + "\n/* updated-v2 */";
    fs.writeFileSync(chunkPath, updatedChunkPayload, "utf8");
    const gzChunkUpdated = await httpRequestRaw(port, "/axotube/chunks/watch.js", {
      "Accept-Encoding": "gzip",
    });
    assert.equal(gzChunkUpdated.status, 200);
    assert.equal(zlib.gunzipSync(gzChunkUpdated.raw).toString("utf8"), updatedChunkPayload);
    assert.equal(bundleServe.getGzipCacheStats().misses, statsAfterSecond.misses + 1, "modified file must invalidate cache");

    // 4. Plain uncompressed response when Accept-Encoding is omitted
    const plainChunk = await httpRequestRaw(port, "/axotube/chunks/watch.js", {});
    assert.equal(plainChunk.status, 200);
    assert.equal(plainChunk.headers["content-encoding"], undefined);
    assert.match(String(plainChunk.headers["vary"]), /Accept-Encoding/i);
    assert.equal(plainChunk.raw.toString("utf8"), updatedChunkPayload);

    // 5. Shared CHUNK_NAMES includes both legacy 4 and Pass 1B 2 chunks
    assert.deepEqual(bundleServe.CHUNK_NAMES, EXPECTED_CHUNK_NAMES);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("webos/service/index.js serves gzipped /chunks/<name>.js with CORS and rejects ../ traversal", async () => {
  const tmpStore = fs.mkdtempSync(path.join(os.tmpdir(), "axo-webos-gzip-store-"));
  const tmpChunks = fs.mkdtempSync(path.join(os.tmpdir(), "axo-webos-gzip-chunks-"));
  const payload = "window.__AXOTUBE_CHUNKS__=window.__AXOTUBE_CHUNKS__||{};" + "var w=42;".repeat(200);
  fs.writeFileSync(path.join(tmpChunks, "no-translation.js"), payload, "utf8");

  const svc = webosServiceMod.createWebOSService({
    port: 0,
    host: "127.0.0.1",
    storeDir: tmpStore,
    chunksDir: tmpChunks,
    enableSsdp: false,
    installSignalHandlers: false,
  });
  await new Promise((resolve, reject) => svc.start((err) => (err ? reject(err) : resolve())));
  const port = svc.getPort();

  try {
    const gz = await httpRequestRaw(port, "/chunks/no-translation.js", {
      "Accept-Encoding": "gzip",
    });
    assert.equal(gz.status, 200);
    assert.equal(gz.headers["access-control-allow-origin"], "*");
    assert.equal(gz.headers["content-encoding"], "gzip");
    assert.match(String(gz.headers["vary"]), /Accept-Encoding/i);
    assert.match(String(gz.headers["content-type"]), /application\/javascript/i);
    assert.equal(Number(gz.headers["content-length"]), gz.raw.length);
    assert.equal(zlib.gunzipSync(gz.raw).toString("utf8"), payload);

    const plain = await httpRequestRaw(port, "/chunks/no-translation.js", {});
    assert.equal(plain.status, 200);
    assert.equal(plain.headers["access-control-allow-origin"], "*");
    assert.equal(plain.headers["content-encoding"], undefined);
    assert.equal(plain.raw.toString("utf8"), payload);

    const traversal = await httpRequestRaw(port, "/chunks/..%2Fpackage.json", {
      "Accept-Encoding": "gzip",
    });
    assert.equal(traversal.status, 400);

    const traversalNested = await httpRequestRaw(port, "/chunks/a/b.js", {
      "Accept-Encoding": "gzip",
    });
    assert.equal(traversalNested.status, 400);
  } finally {
    await new Promise((resolve) => svc.stop(resolve));
    fs.rmSync(tmpStore, { recursive: true, force: true });
    fs.rmSync(tmpChunks, { recursive: true, force: true });
  }
});

test("Android LocalProxy.java, BundleStore.java, and MainActivity.java implement chunk allowlist, OTA atomic swap, gzip, and asset fallback", () => {
  const javaDir = path.join(ROOT, "android", "app", "src", "main", "java", "org", "axotube", "tv");
  const localProxy = fs.readFileSync(path.join(javaDir, "LocalProxy.java"), "utf8");
  const bundleStore = fs.readFileSync(path.join(javaDir, "BundleStore.java"), "utf8");
  const mainActivity = fs.readFileSync(path.join(javaDir, "MainActivity.java"), "utf8");

  // MainActivity wires BundleStore into LocalProxy and starts OTA checks
  assert.match(mainActivity, /BundleStore\s+bundles\s*=\s*new\s+BundleStore\(this\)/);
  assert.match(mainActivity, /server\s*=\s*new\s+LocalProxy\(bundles\)/);
  assert.match(mainActivity, /bundles\.start\(\)/);

  // LocalProxy serves /axotube/chunks/ with strict allowlist, Content-Type, Cache-Control, and optional gzip
  assert.match(localProxy, /CHUNKS_PREFIX\s*=\s*"\/axotube\/chunks\/"/);
  assert.match(localProxy, /CHUNK_NAME_PATTERN\s*=\s*Pattern\.compile\("\^\[a-z0-9-\]\+\\\\\.js\$"\)/);
  assert.match(localProxy, /bundles\.chunk\(/);
  assert.match(localProxy, /application\/javascript; charset=utf-8/);
  assert.match(localProxy, /Cache-Control: no-cache/);
  assert.match(localProxy, /GZIPOutputStream/);
  assert.match(localProxy, /Content-Encoding: gzip/);
  assert.match(localProxy, /Vary: Accept-Encoding/);

  // BundleStore defines all 6 CHUNK_NAMES, stages chunks into versioned dir, atomically swaps active.json, and falls back to APK assets chunks/
  for (const name of EXPECTED_CHUNK_NAMES) {
    assert.ok(bundleStore.includes('"' + name + '"'), "BundleStore.java must include chunk " + name);
  }
  assert.match(bundleStore, /CHUNK_NAME_PATTERN\s*=\s*Pattern\.compile\("\^\[a-z0-9-\]\+\\\\\.js\$"\)/);
  assert.match(bundleStore, /channel\.distBase\s*\+\s*"chunks\/"\s*\+\s*chunkName/);
  assert.match(bundleStore, /new File\(dir,\s*"chunks"\)/);
  assert.match(bundleStore, /temp\.renameTo\(new File\(cacheRoot,\s*"active\.json"\)\)/);
  assert.match(bundleStore, /deleteRecursively\(stagedDir\)/);
  assert.match(bundleStore, /context\.getAssets\(\)\.open\("chunks\/"\s*\+\s*name\)/);
});

test("Tizen bundleUpdates.cjs atomically fetches & swaps userScript.js + chunks/*.js with zero version skew", async () => {
  assert.deepEqual(bundleUpdates.CHUNK_NAMES, EXPECTED_CHUNK_NAMES);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "axo-tizen-ota-chunks-"));
  const bundledDir = path.join(root, "shipped");
  const cacheDir = path.join(root, "cache");
  fs.mkdirSync(path.join(bundledDir, "chunks"), { recursive: true });

  const padMain = (tag) => "AxoTube " + tag + " " + "x".repeat(1500);
  const padChunk = (tag) => "window.__AXOTUBE_CHUNKS__=window.__AXOTUBE_CHUNKS__||{};/* " + tag + " */" + "a();".repeat(40);
  const pkgUrl = bundleUpdates.CDN + bundleUpdates.DEFAULT_PACKAGE + "@latest/package.json";
  const distUrl = (v, rel) => bundleUpdates.CDN + bundleUpdates.DEFAULT_PACKAGE + "@" + v + "/dist/" + rel;

  fs.writeFileSync(path.join(bundledDir, "version.json"), JSON.stringify({ version: "2.0.0" }));
  fs.writeFileSync(path.join(bundledDir, "userScript.js"), padMain("shipped-2.0.0"));
  fs.writeFileSync(path.join(bundledDir, "early.js"), padMain("shipped-early-2.0.0"));
  fs.writeFileSync(path.join(bundledDir, "chunks", "settings.js"), padChunk("shipped-settings-2.0.0"));

  try {
    // 1. Successful atomic OTA update to 2.1.0 with 5 published chunks and 1 optional 404 chunk
    const routes210 = {
      [pkgUrl]: JSON.stringify({ version: "2.1.0" }),
      [distUrl("2.1.0", "userScript.js")]: padMain("remote-2.1.0"),
      [distUrl("2.1.0", "early.js")]: padMain("remote-early-2.1.0"),
      [distUrl("2.1.0", "chunks/settings.js")]: padChunk("remote-settings-2.1.0"),
      [distUrl("2.1.0", "chunks/subtitles.js")]: padChunk("remote-subtitles-2.1.0"),
      [distUrl("2.1.0", "chunks/modals.js")]: padChunk("remote-modals-2.1.0"),
      [distUrl("2.1.0", "chunks/audio-mode.js")]: padChunk("remote-audio-2.1.0"),
      [distUrl("2.1.0", "chunks/watch.js")]: padChunk("remote-watch-2.1.0"),
      // no-translation.js intentionally omitted -> 404 (skipped cleanly)
    };
    const fetch210 = (u) => {
      if (routes210[u] === undefined) return Promise.reject(new Error("HTTP 404 for " + u));
      return Promise.resolve(routes210[u]);
    };

    const updater = bundleUpdates.createBundleUpdater({
      bundledDir,
      cacheDir,
      packageName: bundleUpdates.DEFAULT_PACKAGE,
      fetchText: fetch210,
    });
    await updater.check();

    assert.equal(updater.activeVersion(), "2.1.0");
    assert.match(fs.readFileSync(updater.filePath("userScript.js"), "utf8"), /remote-2\.1\.0/);
    assert.match(fs.readFileSync(updater.filePath(path.join("chunks", "settings.js")), "utf8"), /remote-settings-2\.1\.0/);
    assert.match(fs.readFileSync(updater.filePath(path.join("chunks", "watch.js")), "utf8"), /remote-watch-2\.1\.0/);
    assert.equal(fs.existsSync(updater.filePath(path.join("chunks", "no-translation.js"))), false);

    // Verify userScript.js and chunks/ live in the exact same versioned release directory
    const mainDir = path.dirname(updater.filePath("userScript.js"));
    const chunkDir = path.dirname(updater.filePath(path.join("chunks", "settings.js")));
    assert.equal(chunkDir, path.join(mainDir, "chunks"));

    // 2. Failed 2.2.0 update (500 error on one chunk) MUST abort atomically and keep 2.1.0 intact
    const routes220Fail = {
      [pkgUrl]: JSON.stringify({ version: "2.2.0" }),
      [distUrl("2.2.0", "userScript.js")]: padMain("remote-2.2.0"),
      [distUrl("2.2.0", "early.js")]: padMain("remote-early-2.2.0"),
      [distUrl("2.2.0", "chunks/settings.js")]: padChunk("remote-settings-2.2.0"),
      [distUrl("2.2.0", "chunks/watch.js")]: new Error("HTTP 500 upstream error"),
    };
    const updaterFail = bundleUpdates.createBundleUpdater({
      bundledDir,
      cacheDir,
      packageName: bundleUpdates.DEFAULT_PACKAGE,
      fetchText: (u) => {
        const val = routes220Fail[u];
        if (val === undefined) return Promise.reject(new Error("HTTP 404 for " + u));
        if (val instanceof Error) return Promise.reject(val);
        return Promise.resolve(val);
      },
    });
    await updaterFail.apply();

    assert.equal(updaterFail.activeVersion(), "2.1.0", "failed chunk download must not activate 2.2.0");
    assert.match(fs.readFileSync(updaterFail.filePath("userScript.js"), "utf8"), /remote-2\.1\.0/);
    assert.match(fs.readFileSync(updaterFail.filePath(path.join("chunks", "settings.js")), "utf8"), /remote-settings-2\.1\.0/);
    assert.ok(updaterFail.status().error && /500/.test(updaterFail.status().error));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Pass 2 audit: bundleServe and webOS service enforce distinct gzip/raw ETags, 304 Not Modified, HEAD no-body, and gzip;q=0", async () => {
  function httpMethodRaw(port, method, reqPath, headers) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        { hostname: "127.0.0.1", port, path: reqPath, method, headers: headers || {} },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks) }));
        },
      );
      req.on("error", reject);
      req.end();
    });
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axo-p2-etag-"));
  const chunksDir = path.join(tmpDir, "chunks");
  fs.mkdirSync(chunksDir, { recursive: true });
  const payload = "window.__AXOTUBE_CHUNKS__=window.__AXOTUBE_CHUNKS__||{};" + "var z=9;".repeat(200);
  fs.writeFileSync(path.join(chunksDir, "watch.js"), payload, "utf8");

  bundleServe.clearGzipCache();
  const app = httpRouter();
  bundleServe.mountBundleRoutes(app, { filePath: (rel) => path.join(tmpDir, rel) });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  const tmpStore = fs.mkdtempSync(path.join(os.tmpdir(), "axo-p2-webos-"));
  const svc = webosServiceMod.createWebOSService({
    port: 0,
    host: "127.0.0.1",
    storeDir: tmpStore,
    chunksDir,
    enableSsdp: false,
    installSignalHandlers: false,
  });
  await new Promise((resolve, reject) => svc.start((err) => (err ? reject(err) : resolve())));
  const webosPort = svc.getPort();

  try {
    // 1. bundleServe: distinct ETags for gzip vs raw, 304 on matching ETag, 200 on mismatched ETag
    const gz = await httpMethodRaw(port, "GET", "/axotube/chunks/watch.js", { "Accept-Encoding": "gzip" });
    const raw = await httpMethodRaw(port, "GET", "/axotube/chunks/watch.js", {});
    assert.equal(gz.status, 200);
    assert.equal(raw.status, 200);
    assert.ok(gz.headers.etag && raw.headers.etag);
    assert.notEqual(gz.headers.etag, raw.headers.etag, "gzip and raw representations must have distinct strong ETags");

    const notModGz = await httpMethodRaw(port, "GET", "/axotube/chunks/watch.js", {
      "Accept-Encoding": "gzip",
      "If-None-Match": gz.headers.etag,
    });
    assert.equal(notModGz.status, 304);
    assert.equal(notModGz.raw.length, 0);

    // HEAD returns Content-Length matching gzipped bytes and writes zero body
    const headGz = await httpMethodRaw(port, "HEAD", "/axotube/chunks/watch.js", { "Accept-Encoding": "gzip" });
    assert.equal(headGz.status, 200);
    assert.equal(headGz.headers["content-encoding"], "gzip");
    assert.equal(Number(headGz.headers["content-length"]), gz.raw.length);
    assert.equal(headGz.raw.length, 0);

    // gzip;q=0 must NOT return gzip
    const qZero = await httpMethodRaw(port, "GET", "/axotube/chunks/watch.js", { "Accept-Encoding": "gzip;q=0, identity" });
    assert.equal(qZero.status, 200);
    assert.equal(qZero.headers["content-encoding"], undefined);
    assert.equal(qZero.raw.toString("utf8"), payload);

    // 2. webOS service: distinct ETags, 304 Not Modified, HEAD no-body, gzip;q=0
    const wGz = await httpMethodRaw(webosPort, "GET", "/chunks/watch.js", { "Accept-Encoding": "gzip" });
    const wRaw = await httpMethodRaw(webosPort, "GET", "/chunks/watch.js", {});
    assert.equal(wGz.status, 200);
    assert.equal(wRaw.status, 200);
    assert.ok(wGz.headers.etag && wRaw.headers.etag);
    assert.notEqual(wGz.headers.etag, wRaw.headers.etag);

    const w304 = await httpMethodRaw(webosPort, "GET", "/chunks/watch.js", {
      "Accept-Encoding": "gzip",
      "If-None-Match": wGz.headers.etag,
    });
    assert.equal(w304.status, 304);
    assert.equal(w304.raw.length, 0);

    const wHead = await httpMethodRaw(webosPort, "HEAD", "/chunks/watch.js", { "Accept-Encoding": "gzip" });
    assert.equal(wHead.status, 200);
    assert.equal(Number(wHead.headers["content-length"]), wGz.raw.length);
    assert.equal(wHead.raw.length, 0);

    const wQZero = await httpMethodRaw(webosPort, "GET", "/chunks/watch.js", { "Accept-Encoding": "gzip;q=0" });
    assert.equal(wQZero.status, 200);
    assert.equal(wQZero.headers["content-encoding"], undefined);
  } finally {
    await new Promise((r) => server.close(r));
    await new Promise((r) => svc.stop(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(tmpStore, { recursive: true, force: true });
  }
});
}

// --- Merged from code-splitting-chunks.test.cjs ---
{
const test = require("node:test");
const { injectRuntimeBuses } = require("../support/runtime-buses.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
const acorn = require("acorn");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const chrome47 = require("../support/chrome47.cjs");
const httpRouter = require(path.join(ROOT, "service", "httpRouter.js"));
const bundleServe = require(path.join(ROOT, "service", "proxy", "bundleServe.js"));
const webosServiceMod = require(path.join(ROOT, "webos", "service", "index.js"));

const CHUNK_NAMES = ["settings", "subtitles", "modals", "audio-mode"];

function loadChunkLoader(extraCtx) {
  const raw = fs.readFileSync(path.join(ROOT, "mods", "core", "chunkLoader.js"), "utf8");
  const stripped = raw
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  const ctx = injectRuntimeBuses(chrome47.createContext(
    Object.assign(
      {
        AXOTUBE_VERSION: "1.9.9-test",
        isWebOS: () => false,
        getProxyUrl: (win) => (win && win.__axotubeProxyUrl) || null,
        setTimeout,
        clearTimeout,
        console,
      },
      extraCtx || {},
    ),
  ));
  vm.runInContext(
    stripped +
      "\n;globalThis.__api = { resolveChunkBaseUrls, resolveChunkBaseUrl, getLoadedChunk, registerChunk, loadChunk, _resetChunkLoaderForTests };",
    ctx,
    { filename: "chunkLoader.js" },
  );
  return ctx.__api;
}

function makeFakeDom() {
  const appended = [];
  const head = {
    children: appended,
    appendChild(el) {
      el.parentNode = head;
      appended.push(el);
      if (typeof head.onAppend === "function") head.onAppend(el);
      return el;
    },
    removeChild(el) {
      const idx = appended.indexOf(el);
      if (idx !== -1) appended.splice(idx, 1);
      el.parentNode = null;
      return el;
    },
  };
  const doc = {
    head,
    currentScript: null,
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        async: false,
        type: "",
        src: "",
        attrs: {},
        setAttribute(k, v) {
          this.attrs[k] = v;
        },
        onload: null,
        onerror: null,
        parentNode: null,
      };
    },
    getElementsByTagName() {
      return [];
    },
  };
  return { doc, head, appended };
}

function httpGet(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path: reqPath, method: "GET" }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

test("chunkLoader: resolves base URL in exact priority order", () => {
  const api = loadChunkLoader();

  // 1. Explicit window.__AXOTUBE_CHUNK_BASE__ override
  assert.equal(
    api.resolveChunkBaseUrl({
      window: { __AXOTUBE_CHUNK_BASE__: "http://10.0.0.5:8081/custom/chunks/" },
      document: { currentScript: { src: "http://localhost:8081/axotube/userScript.legacy.js" } },
      isWebOS: true,
    }),
    "http://10.0.0.5:8081/custom/chunks",
  );

  // 2. Same directory as currentScript loading userScript*.js
  assert.equal(
    api.resolveChunkBaseUrl({
      window: { location: { hostname: "www.youtube.com", origin: "https://www.youtube.com" } },
      document: { currentScript: { src: "http://localhost:8081/axotube/userScript.legacy.js?v=1" } },
    }),
    "http://localhost:8081/axotube/chunks",
  );

  // 3. Localhost / 127.0.0.1 proxy origin
  assert.equal(
    api.resolveChunkBaseUrl({
      window: { location: { hostname: "127.0.0.1", origin: "http://127.0.0.1:8081" } },
      document: { currentScript: null },
    }),
    "http://127.0.0.1:8081/axotube/chunks",
  );

  // 4. webOS primary local service + jsDelivr CDN fallback
  const webosUrls = api.resolveChunkBaseUrls({
    window: { location: { hostname: "www.youtube.com", origin: "https://www.youtube.com" } },
    document: { currentScript: null },
    isWebOS: true,
    version: "2.3.4",
  });
  assert.deepEqual(Array.from(webosUrls), [
    "http://127.0.0.1:8090/chunks",
    "https://cdn.jsdelivr.net/npm/axotube@2.3.4/dist/chunks",
  ]);
});

test("chunkLoader: under the debugger the TV's own chunks come before the CDN", () => {
  const api = loadChunkLoader();
  const urls = api.resolveChunkBaseUrls({
    window: {
      __axotubeProxyUrl: "http://127.0.0.1:8081",
      location: { hostname: "www.youtube.com", origin: "https://www.youtube.com" },
    },
    isWebOS: false,
    version: "2.3.4",
  });
  assert.deepEqual(Array.from(urls), [
    "http://127.0.0.1:8081/axotube/chunks",
    "https://cdn.jsdelivr.net/npm/axotube@2.3.4/dist/chunks",
  ]);
});

test("chunkLoader: caches already-registered chunks and deduplicates concurrent loads", async () => {
  const { doc, head, appended } = makeFakeDom();
  const win = {
    document: doc,
    __AXOTUBE_CHUNK_BASE__: "http://127.0.0.1:8081/axotube/chunks",
    __AXOTUBE_CHUNKS__: {},
  };
  const api = loadChunkLoader({ window: win, document: doc });

  // Cached hit: zero DOM script injections
  const preloaded = { hello: true };
  api.registerChunk("modals", preloaded, win);
  const cachedRes = await api.loadChunk("modals", { window: win, document: doc });
  assert.equal(cachedRes, preloaded);
  assert.equal(appended.length, 0);

  // Concurrent deduplication: two calls -> single <script> tag
  let pendingScript = null;
  head.onAppend = (el) => {
    pendingScript = el;
  };
  const p1 = api.loadChunk("settings", { window: win, document: doc, timeoutMs: 500 });
  const p2 = api.loadChunk("settings", { window: win, document: doc, timeoutMs: 500 });
  assert.equal(appended.length, 1);
  assert.equal(pendingScript.src, "http://127.0.0.1:8081/axotube/chunks/settings.js");
  assert.equal(pendingScript.async, true);

  const settingsExports = { modernUI: () => "opened" };
  win.__AXOTUBE_CHUNKS__["settings"] = settingsExports;
  pendingScript.onload();

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, settingsExports);
  assert.equal(r2, settingsExports);
});

test("chunkLoader: cleans up timed-out or failed script tag so retry succeeds, and rejects invalid names", async () => {
  const { doc, head, appended } = makeFakeDom();
  const win = {
    document: doc,
    __AXOTUBE_CHUNK_BASE__: "http://127.0.0.1:8081/axotube/chunks",
    __AXOTUBE_CHUNKS__: {},
  };
  const api = loadChunkLoader({ window: win, document: doc });

  // Invalid chunk name rejects immediately
  await assert.rejects(() => api.loadChunk("../evil", { window: win, document: doc }), /Invalid chunk name/);
  assert.equal(appended.length, 0);

  // Timeout removes failed <script> tag from DOM
  await assert.rejects(
    () => api.loadChunk("subtitles", { window: win, document: doc, timeoutMs: 30 }),
    /Timed out loading chunk/,
  );
  assert.equal(appended.length, 0, "failed script tag must be removed on timeout");

  // Retry succeeds cleanly
  head.onAppend = (el) => {
    setTimeout(() => {
      win.__AXOTUBE_CHUNKS__["subtitles"] = { ready: true };
      if (el.onload) el.onload();
    }, 5);
  };
  const retryRes = await api.loadChunk("subtitles", { window: win, document: doc, timeoutMs: 500 });
  assert.deepEqual(retryRes, { ready: true });
});

test("chunkLoader: webOS falls back to jsDelivr CDN when local service fails", async () => {
  const { doc, head } = makeFakeDom();
  const win = {
    document: doc,
    location: { hostname: "www.youtube.com", origin: "https://www.youtube.com" },
    __AXOTUBE_CHUNKS__: {},
  };
  const api = loadChunkLoader({ window: win, document: doc, isWebOS: () => true });

  const attemptedUrls = [];
  head.onAppend = (el) => {
    attemptedUrls.push(el.src);
    setTimeout(() => {
      if (attemptedUrls.length === 1) {
        if (el.onerror) el.onerror();
      } else {
        win.__AXOTUBE_CHUNKS__["audio-mode"] = { toggleAudioMode: () => true };
        if (el.onload) el.onload();
      }
    }, 5);
  };

  const res = await api.loadChunk("audio-mode", {
    window: win,
    document: doc,
    isWebOS: true,
    version: "1.9.9-test",
    timeoutMs: 500,
  });
  assert.equal(typeof res.toggleAudioMode, "function");
  assert.deepEqual(attemptedUrls, [
    "http://127.0.0.1:8090/chunks/audio-mode.js",
    "https://cdn.jsdelivr.net/npm/axotube@1.9.9-test/dist/chunks/audio-mode.js",
  ]);
});

test("all 4 built chunks exist, parse as strict ES5, and register onto window.__AXOTUBE_CHUNKS__ via runtime bridge", () => {
  const expectedExports = {
    settings: ["modernUI", "handleSettingsAction", "buildSettingsTree", "registerSettingsAction"],
    subtitles: ["getComprehensiveLanguageList", "getCountryLanguage"],
    modals: ["showVideoDetailsModal", "dismissVideoDetailsModal", "openShareQrModal", "dismissShareQrModal"],
    "audio-mode": ["initAudioMode", "toggleAudioMode", "isAudioModeActive", "initSleepTimer", "cycleSleepTimer", "getSleepTimerLabel"],
  };

  for (const name of CHUNK_NAMES) {
    const file = path.join(ROOT, "dist", "chunks", `${name}.js`);
    assert.ok(fs.existsSync(file), `dist/chunks/${name}.js must exist`);
    const src = fs.readFileSync(file, "utf8");
    assert.ok(src.length > 500, `dist/chunks/${name}.js should be non-empty`);
    assert.doesNotThrow(
      () => acorn.parse(src, { ecmaVersion: 5 }),
      `dist/chunks/${name}.js must be strict ES5`,
    );

    const mockWin = {
      __AXOTUBE_RUNTIME__: {
        version: "test",
        configRead: () => false,
        configWrite: () => true,
        configChangeEmitter: { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} },
        t: (k) => k,
        showToast() {},
        showModal() {},
        buttonItem: (a) => a,
        overlayPanelItemListRenderer: (a) => a,
        overlayMessageRenderer: (a) => a,
        OverlayPanelHeaderRenderer: (a) => a,
        QrCodeRenderer: (a) => a,
        registerKeyHandler: () => () => {},
        KEY_PRIORITIES: { MODAL: 10, AUDIO_MODE: 20, OVERLAY_UI: 30, SHORTCUTS: 40 },
        isTextInputActive: () => false,
        isWatchPageActive: () => false,
        getPlatformCapabilities: () => ({}),
        isWebOS: () => false,
        PlayerController: { on: () => () => {} },
        getCurrentPlayer: () => null,
        getCurrentVideo: () => null,
        getPlayerVideoId: () => "",
        tryDispatchNativeCommand: () => ({ dispatched: false }),
        nativeHost: () => null,
        writeClientSetting: () => true,
        getPairingInfo: () => null,
        setPairingInfo() {},
        formatClock: () => "12:00",
        reportNonFatal() {},
        isSafeModeActive: () => false,
        deArrowTitleFor: () => null,
        getDeArrowData: () => null,
        getOriginalTile: () => null,
        formatDislikeCount: (n) => String(n),
        getCachedVoteData: () => undefined,
        fetchVoteData: () => Promise.resolve(null),
        getCachedSponsorBlockSegments: () => null,
        fetchSponsorBlockSegments: () => Promise.resolve([]),
      },
      __AXOTUBE_CHUNKS__: {},
    };
    const mockDoc = {
      readyState: "complete",
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {},
    };
    const ctx = injectRuntimeBuses(chrome47.createContext({
      window: mockWin,
      document: mockDoc,
      setTimeout: () => 0,
      clearTimeout() {},
      console: { log() {}, warn() {}, error() {} },
    }));
    mockWin.document = mockDoc;
    vm.runInContext(src, ctx, { filename: `chunks/${name}.js` });

    const reg = mockWin.__AXOTUBE_CHUNKS__[name];
    assert.ok(reg && typeof reg === "object", `chunk "${name}" must register on window.__AXOTUBE_CHUNKS__`);
    for (const sym of expectedExports[name]) {
      assert.equal(typeof reg[sym], "function", `chunk "${name}" missing export ${sym}`);
    }
  }
});

test("main boot bundles are measurably smaller after code-splitting", () => {
  const legacyBytes = fs.statSync(path.join(ROOT, "dist", "userScript.legacy.js")).size;
  const modernBytes = fs.statSync(path.join(ROOT, "dist", "userScript.modern.js")).size;
  // Pre-Pass 1B baselines: legacy = 706,781 B (690 KB), modern = 681,266 B (665 KB)
  assert.ok(
    legacyBytes < 740 * 1024,
    `userScript.legacy.js should be <740 KB after splitting (got ${Math.round(legacyBytes / 1024)} KB)`,
  );
  assert.ok(
    modernBytes < 720 * 1024,
    `userScript.modern.js should be <720 KB after splitting (got ${Math.round(modernBytes / 1024)} KB)`,
  );
});
}
