"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const vm = require("node:vm");
const zlib = require("node:zlib");
const { createRequire } = require("node:module");

const ROOT = path.resolve(__dirname, "..", "..");
const chrome47 = require(path.join(ROOT, "tests", "support", "chrome47.cjs"));
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require(
  path.join(ROOT, "tests", "support", "module-source.cjs"),
);

function loadModInto(ctx, relPath, trailing) {
  const full = path.join(ROOT, relPath);
  const code = fs
    .readFileSync(full, "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  vm.runInContext(code + (trailing || ""), ctx, { filename: full });
}

test("bundleCache: cold-boot 1970 set() racing with scanExistingAsync() must promote ts above existing 2026 entries and not invert LRU on restart", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axo-r3-bc-lru-"));
  const bcPath = path.join(ROOT, "service", "proxy", "bundleCache.js");
  const BC_REQ = createRequire(bcPath);

  try {
    const ts2026a = Date.UTC(2026, 2, 1, 10, 0, 0);
    const ts2026b = Date.UTC(2026, 2, 1, 11, 0, 0);

    for (const [k, ts] of [
      ["entry-A-2026-old", ts2026a],
      ["entry-B-2026-mid", ts2026b],
    ]) {
      const id = crypto.createHash("sha1").update(k).digest("hex");
      const buf = Buffer.from("payload-" + k);
      fs.writeFileSync(path.join(tmpDir, id + ".gz"), buf);
      fs.writeFileSync(
        path.join(tmpDir, id + ".json"),
        JSON.stringify({
          key: k,
          contentType: "application/javascript",
          etag: "",
          rawLength: buf.length,
          bytes: buf.length,
          isGzipped: true,
          ts,
        }),
      );
    }

    let fakeNow = 5000;
    const FakeDate = class extends Date {
      static now() {
        return fakeNow;
      }
    };
    FakeDate.UTC = Date.UTC;

    const mod1 = { exports: {} };
    vm.runInNewContext(
      fs.readFileSync(bcPath, "utf8"),
      {
        require: BC_REQ,
        module: mod1,
        exports: mod1.exports,
        Buffer,
        Date: FakeDate,
        Math,
        Object,
        String,
        Number,
        Array,
        JSON,
        Error,
        console,
      },
      { filename: bcPath },
    );

    const coldCache = mod1.exports.createBundleDiskCache({ cacheDir: tmpDir, maxEntries: 3 });
    // Trigger set() immediately while scanExistingAsync() is still scanning A and B from disk.
    const okC = await new Promise((r) =>
      coldCache.set(
        "entry-C-coldboot",
        { gzip: Buffer.from("payload-C"), contentType: "application/javascript" },
        r,
      ),
    );
    assert.equal(okC, true);
    await new Promise((r) => setTimeout(r, 100));

    // NTP syncs to 2026, write D (maxEntries = 3 evicts oldest A).
    fakeNow = Date.UTC(2026, 2, 1, 12, 0, 0);
    const okD = await new Promise((r) =>
      coldCache.set(
        "entry-D-ntp",
        { gzip: Buffer.from("payload-D"), contentType: "application/javascript" },
        r,
      ),
    );
    assert.equal(okD, true);
    await new Promise((r) => setTimeout(r, 50));

    const idC = coldCache.hashKey("entry-C-coldboot");
    const metaC = JSON.parse(fs.readFileSync(path.join(tmpDir, idC + ".json"), "utf8"));
    assert.ok(
      metaC.ts > ts2026b,
      `cold-boot entry C must not retain 1970 ts=${metaC.ts} alongside existing 2026 entries (ts2026b=${ts2026b})`,
    );

    // Restart cache from disk and write E -> B (older 2026) must be evicted before C (newer cold-boot).
    const mod2 = { exports: {} };
    vm.runInNewContext(
      fs.readFileSync(bcPath, "utf8"),
      {
        require: BC_REQ,
        module: mod2,
        exports: mod2.exports,
        Buffer,
        Date: FakeDate,
        Math,
        Object,
        String,
        Number,
        Array,
        JSON,
        Error,
        console,
      },
      { filename: bcPath },
    );
    const restartedCache = mod2.exports.createBundleDiskCache({ cacheDir: tmpDir, maxEntries: 3 });
    await new Promise((r) => setTimeout(r, 80));

    const okE = await new Promise((r) =>
      restartedCache.set(
        "entry-E-after-restart",
        { gzip: Buffer.from("payload-E"), contentType: "application/javascript" },
        r,
      ),
    );
    assert.equal(okE, true);
    await new Promise((r) => setTimeout(r, 50));

    const hitC = await new Promise((r) => restartedCache.get("entry-C-coldboot", (_e, v) => r(v)));
    const hitB = await new Promise((r) => restartedCache.get("entry-B-2026-mid", (_e, v) => r(v)));
    assert.ok(hitC, "cold-boot entry C must survive restart eviction ahead of older 2026 entry B");
    assert.equal(hitB, null, "older 2026 entry B should be evicted before newer cold-boot entry C");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("early.js getComputedStyle WeakMap-unavailable fallback evicts detached node so re-attach does not serve stale style", () => {
  let gcsCalls = 0;
  const doc = {
    documentElement: { nodeType: 1, isConnected: true },
    body: { nodeType: 1, isConnected: true },
  };
  const win = {
    document: doc,
    addEventListener() {},
    getComputedStyle(el) {
      gcsCalls++;
      return { el, call: gcsCalls };
    },
    setTimeout,
    clearTimeout,
  };
  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    WeakMap: undefined,
    location: { search: "", hash: "" },
    installCorsShim: () => {},
    initExperimentalResolution: () => {},
    initCodecPreference: () => {},
    installEarlyFlags: () => {},
    installEarlyYoutubeTurbo: () => {},
  });
  loadModInto(ctx, "mods/early.js");

  const el = { nodeType: 1, isConnected: true };
  const s1 = win.getComputedStyle(el);
  assert.equal(win.getComputedStyle(el), s1);
  assert.equal(gcsCalls, 1);

  // Detach element: must bypass cache and purge fallback entry.
  el.isConnected = false;
  const s2 = win.getComputedStyle(el);
  assert.equal(gcsCalls, 2);
  assert.notEqual(s2, s1);

  // Re-attach within 100ms TTL: must NOT serve pre-detach s1 from fallback cache.
  el.isConnected = true;
  const s3 = win.getComputedStyle(el);
  assert.equal(gcsCalls, 3, "re-attached element must recompute instead of serving pre-detach cached entry");
  assert.notEqual(s3, s1);
});

test("proxy.js: gzipped DISK-HIT promotes gzip-only L1 entry that serves subsequent identity request, and canCacheAsset=false blocks disk write on gzip branch", async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "axo-r3-proxy-"));
  const tmpBundleCache = path.join(tmpData, "yt-bundle-cache");
  fs.mkdirSync(tmpBundleCache, { recursive: true });

  const proxyPath = path.join(ROOT, "service", "proxy.js");
  const PROXY_REQUIRE = createRequire(proxyPath);
  const httpRouter = PROXY_REQUIRE("./httpRouter.js");
  let server;
  function testRouter() {
    const app = httpRouter();
    const origListen = app.listen.bind(app);
    app.listen = (_port, _host, cb) => {
      const fn = typeof _host === "function" ? _host : cb;
      server = origListen(0, "127.0.0.1", fn);
      return server;
    };
    return app;
  }
  Object.assign(testRouter, httpRouter);

  let upstreamHandler = null;
  function fakeFetch(url, opts) {
    return upstreamHandler(url, opts);
  }
  fakeFetch.cachedDnsLookup = (_h, _o, cb) => cb(null, "127.0.0.1", 4);
  fakeFetch.setDohFallbackEnabled = () => {};
  fakeFetch.getDnsStatus = () => ({ degraded: false });
  fakeFetch.createAbortController = () => ({ signal: {}, abort() {} });

  const ctx = {
    module: { exports: {} },
    exports: {},
    require(name) {
      if (name === "./httpRouter.js") return testRouter;
      if (name === "./httpClient.js") return fakeFetch;
      if (name === "./proxy/paths.js") {
        return {
          resolveProxyPaths: () => ({
            DATA_DIR: tmpData,
            SHIPPED_DIR: path.join(ROOT, "service"),
            BUNDLED_DIR: path.join(ROOT, "standalone", "userscript"),
            BUNDLE_CACHE_DIR: path.join(tmpData, "bundles"),
          }),
          resolveServiceVersion: () => "1.94.0-r3test",
        };
      }
      if (name === "./bundleUpdates.cjs") {
        return {
          DEFAULT_PACKAGE: "axotube",
          createBundleUpdater: () => ({
            check: () => Promise.resolve(),
            status: () => ({ version: "1.94.0", error: null }),
            filePath: (n) => path.join(ROOT, "standalone", "userscript", n),
          }),
        };
      }
      if (name === "./cdp/launcher.js") {
        return { mountRoutes: () => ({ refreshScripts() {} }) };
      }
      return PROXY_REQUIRE(name);
    },
    __dirname: path.dirname(proxyPath),
    global: {},
    process: Object.assign({}, process, { once() {}, removeListener() {} }),
    Buffer,
    URL,
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  };

  try {
    vm.runInNewContext(fs.readFileSync(proxyPath, "utf8"), ctx, { filename: proxyPath });
    if (!server.listening) await new Promise((r) => server.once("listening", r));
    const port = server.address().port;
    const origin = "http://127.0.0.1:" + port;

    function httpGet(reqPath, headers) {
      return new Promise((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, path: reqPath, method: "GET", headers }, (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        });
        req.on("error", reject);
        req.end();
      });
    }

    const bundleUrlPath = "/s/tv/abcdef12/tv-player.js";
    const immKey = "1.94.0-r3test|" + origin + "|https://www.youtube.com" + bundleUrlPath;
    const rawJs = "var __axotubeR3='disk_hit_" + "x".repeat(1500) + "';";
    const gzBuf = zlib.gzipSync(Buffer.from(rawJs, "utf8"));

    const { createBundleDiskCache } = require(path.join(ROOT, "service", "proxy", "bundleCache.js"));
    const seeder = createBundleDiskCache({ cacheDir: tmpBundleCache, autoScan: false });
    await new Promise((res) =>
      seeder.set(immKey, { raw: Buffer.from(rawJs), gzip: gzBuf, contentType: "application/javascript", etag: '"r3"' }, res),
    );

    upstreamHandler = () => Promise.reject(new Error("unexpected upstream hit"));

    const r1 = await httpGet(bundleUrlPath, { Host: "127.0.0.1:" + port, "Accept-Encoding": "gzip" });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers["x-axotube-rewrite-cache"], "DISK-HIT");
    assert.equal(zlib.gunzipSync(r1.body).toString("utf8"), rawJs);

    const l1 = ctx.module.exports.rewriteCache.get(immKey);
    assert.ok(l1);
    assert.equal(l1.raw, null);
    assert.ok(Buffer.isBuffer(l1.gzip));

    const r2 = await httpGet(bundleUrlPath, { Host: "127.0.0.1:" + port, "Accept-Encoding": "identity" });
    assert.equal(r2.status, 200);
    assert.equal(r2.headers["x-axotube-rewrite-cache"], "HIT");
    assert.equal(r2.headers["content-encoding"], undefined);
    assert.equal(r2.body.toString("utf8"), rawJs);

    // canCacheAsset === false on gzip branch must not write ytBundleDiskCache
    const nonCachePath = "/s/_/kabuki/_/js/k=test/m=base";
    const nonCacheKey = "1.94.0-r3test|" + origin + "|https://www.youtube.com" + nonCachePath;
    const bigBody = "var __x = 1; /* " + "y".repeat(2000) + " */";
    upstreamHandler = () =>
      Promise.resolve({
        status: 200,
        headers: {
          get: (k) => (k.toLowerCase() === "content-type" ? "application/javascript" : null),
          raw: () => ({ "content-type": ["application/javascript"] }),
        },
        body: Readable.from([Buffer.from(bigBody, "utf8")]),
        text: () => Promise.resolve(bigBody),
      });

    const r3 = await httpGet(nonCachePath, { Host: "127.0.0.1:" + port, "Accept-Encoding": "gzip" });
    assert.equal(r3.status, 200);
    assert.equal(r3.headers["content-encoding"], "gzip");
    await new Promise((r) => setTimeout(r, 80));

    const expectedHash = crypto.createHash("sha1").update(nonCacheKey).digest("hex");
    assert.ok(!fs.readdirSync(tmpBundleCache).some((f) => f.startsWith(expectedHash)));
    assert.equal(ctx.module.exports.rewriteCache.get(nonCacheKey), null);
  } finally {
    if (ctx.module && ctx.module.exports && typeof ctx.module.exports.stop === "function") {
      await new Promise((r) => ctx.module.exports.stop(r));
    }
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});
