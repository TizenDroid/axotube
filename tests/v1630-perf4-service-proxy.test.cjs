"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const querystring = require("node:querystring");
const zlib = require("node:zlib");
const { Readable } = require("node:stream");

const ROOT = path.resolve(__dirname, "..");
const acorn = require(path.join(ROOT, "service", "node_modules", "acorn"));

const MODIFIED_SERVICE_FILES = [
  "service/proxy/rewrite.js",
  "service/proxy.js",
  "service/proxy/bundleServe.js",
  "service/httpRouter.js",
  "service/httpClient.js",
  "service/proxy/authHeaders.js",
];

function httpRequest(port, reqPath, headers) {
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
      }
    );
    req.on("error", reject);
    req.end();
  });
}

test("all Track 4 modified service/ files parse strictly as Node 4 ES5 and contain zero em-dashes", () => {
  for (const rel of MODIFIED_SERVICE_FILES) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.doesNotThrow(
      () => acorn.parse(src, { ecmaVersion: 5, sourceType: "script" }),
      rel + " must parse cleanly as strict ES5"
    );
    assert.equal(src.indexOf("\u2014"), -1, rel + " must not contain U+2014 em-dash");
  }
  const testSrc = fs.readFileSync(__filename, "utf8");
  assert.equal(testSrc.indexOf("\u2014"), -1, "test file must not contain U+2014 em-dash");
});

test("rewriteTrustedText supports fast early exit, 1-arg backward compat, and content-type-aware skipping", () => {
  const { rewriteTrustedText } = require(path.join(ROOT, "service/proxy/rewrite.js"));

  // Fast early exit on empty and non-matching text
  assert.equal(rewriteTrustedText(""), "");
  const plainJson = '{"ok":true,"items":[1,2,3],"title":"Hello World"}';
  assert.equal(rewriteTrustedText(plainJson, "application/json"), plainJson);
  assert.equal(rewriteTrustedText(plainJson), plainJson);

  // Sample containing both URL patterns and JS-only patterns
  const mixedSample = [
    'var a="https://rr1.googlevideo.com/videoplayback";',
    'var b="https://www.gstatic.com/cv/js/sender.js";',
    'var c="https://s.youtube.com/api/stats/watchtime";',
    'var d=new Set(["www.youtube.com","accounts.google.com"]);',
    "var e={u:document.location.toString(),euri:foo.bar,x:1};",
    'this.scheme="https";',
    "var f=window.location.href;",
    "var g=document.location.href;",
  ].join("\n");

  // 1-arg backward compatibility: runs full rewrite (URLs + JS rules)
  const full1Arg = rewriteTrustedText(mixedSample);
  assert.ok(full1Arg.includes("http://localhost:8081/cors-bypass/https://rr1.googlevideo.com/videoplayback"));
  assert.ok(full1Arg.includes("http://localhost:8081/cors-bypass/https://www.gstatic.com/cv/js/sender.js"));
  assert.ok(full1Arg.includes("http://localhost:8081/cors-bypass/https://s.youtube.com/api/stats/watchtime"));
  assert.ok(full1Arg.includes('Set(["www.youtube.com", "accounts.google.com", "localhost"]);'));
  assert.ok(full1Arg.includes(':document.location.toString().replace("http://localhost:8081", "https://www.youtube.com")'));
  assert.ok(full1Arg.includes('euri:document.location.toString().replace("http://localhost:8081", "https://www.youtube.com"),'));
  assert.ok(full1Arg.includes('this.scheme=(typeof location!=="undefined"&&location.protocol==="https:"?"https":"http")'));
  assert.ok(full1Arg.includes('=window.location.href.replace("http://localhost:8081", "https://www.youtube.com");'));
  assert.ok(full1Arg.includes('=document.location.href.replace("http://localhost:8081", "https://www.youtube.com")'));

  // application/json skips JS-only regexes while still rewriting URLs
  const jsonOut = rewriteTrustedText(mixedSample, "application/json; charset=utf-8");
  assert.ok(jsonOut.includes("http://localhost:8081/cors-bypass/https://rr1.googlevideo.com/videoplayback"));
  assert.ok(jsonOut.includes("http://localhost:8081/cors-bypass/https://s.youtube.com/api/stats/watchtime"));
  assert.ok(jsonOut.includes('Set(["www.youtube.com","accounts.google.com"]);'), "JSON must skip Set() JS rewrite");
  assert.ok(jsonOut.includes("u:document.location.toString(),euri:foo.bar,"), "JSON must skip location.toString and euri JS rewrites");
  assert.ok(jsonOut.includes('this.scheme="https";'), "JSON must skip this.scheme JS rewrite");
  assert.ok(jsonOut.includes("var f=window.location.href;"), "JSON must skip window.location.href JS rewrite");
  assert.ok(jsonOut.includes("var g=document.location.href;"), "JSON must skip document.location.href JS rewrite");

  // Options object with port + contentType also works
  const jsonOptsOut = rewriteTrustedText(mixedSample, { port: 9090, contentType: "application/json" });
  assert.ok(jsonOptsOut.includes("http://localhost:9090/cors-bypass/https://rr1.googlevideo.com/videoplayback"));
  assert.ok(jsonOptsOut.includes('this.scheme="https";'));

  // text/css skips JS-only and non-CSS API/HTML rules while rewriting CSS asset hosts
  const cssOut = rewriteTrustedText(mixedSample, "text/css");
  assert.ok(cssOut.includes("http://localhost:8081/cors-bypass/https://www.gstatic.com/cv/js/sender.js"));
  assert.ok(cssOut.includes('var c="https://s.youtube.com/api/stats/watchtime";'), "CSS skips s.youtube.com API rewrite");
  assert.ok(cssOut.includes('Set(["www.youtube.com","accounts.google.com"]);'), "CSS skips JS rules");
  assert.ok(cssOut.includes('this.scheme="https";'), "CSS skips this.scheme");
});

test("httpRouter.js computes req.pathname cheaply and parses req.query lazily only on access", async () => {
  const httpRouter = require(path.join(ROOT, "service/httpRouter.js"));
  const app = httpRouter();

  let parseCalls = 0;
  const origParse = querystring.parse;
  querystring.parse = function () {
    parseCalls += 1;
    return origParse.apply(this, arguments);
  };

  let passthroughPathname = "";
  let passthroughHasGetter = false;
  let queryResult = null;
  let querySameRef = false;

  app.get("/media/segment.ts", function (req, res) {
    passthroughPathname = req.pathname;
    const desc = Object.getOwnPropertyDescriptor(req, "query");
    passthroughHasGetter = !!(desc && typeof desc.get === "function");
    res.status(200).send("ok");
  });

  app.get("/api/search", function (req, res) {
    const q1 = req.query;
    const q2 = req.query;
    querySameRef = q1 === q2;
    queryResult = { pathname: req.pathname, path: req.path, q: q1.q, page: q1.page };
    res.json(queryResult);
  });

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const port = server.address().port;

  try {
    // Request with query string that does NOT touch req.query -> zero querystring.parse calls
    const r1 = await httpRequest(port, "/media/segment.ts?itag=251&range=0-9999&rn=4");
    assert.equal(r1.status, 200);
    assert.equal(passthroughPathname, "/media/segment.ts");
    assert.equal(passthroughHasGetter, true);
    assert.equal(parseCalls, 0, "querystring.parse must not run when req.query is never accessed");

    // Request that DOES access req.query twice -> parses exactly once and caches
    const r2 = await httpRequest(port, "/api/search?q=axotube&page=2#frag");
    assert.equal(r2.status, 200);
    assert.equal(parseCalls, 1, "querystring.parse must run once when req.query is accessed");
    assert.equal(querySameRef, true, "repeat req.query access must return cached object");
    assert.deepEqual(queryResult, {
      pathname: "/api/search",
      path: "/api/search",
      q: "axotube",
      page: "2",
    });
  } finally {
    querystring.parse = origParse;
    await new Promise((resolve) => server.close(resolve));
  }
});

test("httpClient.js bounded TTL DNS cache caches hits, expires after TTL, evicts LRU, and wires pooled agents", async () => {
  const httpClient = require(path.join(ROOT, "service/httpClient.js"));

  assert.equal(typeof httpClient.createDnsLookupCache, "function");
  assert.equal(typeof httpClient.cachedDnsLookup, "function");
  assert.equal(httpClient.httpAgent.keepAlive, true);
  assert.equal(httpClient.httpsAgent.keepAlive, true);
  assert.equal(httpClient.httpAgent.maxSockets, 24);
  assert.equal(httpClient.httpsAgent.maxSockets, 24);
  assert.equal(httpClient.httpAgent.options.lookup, httpClient.cachedDnsLookup);
  assert.equal(httpClient.httpsAgent.options.lookup, httpClient.cachedDnsLookup);

  let fakeNow = 10000;
  let underlyingCalls = 0;
  const fakeLookup = (host, opts, cb) => {
    const callback = typeof opts === "function" ? opts : cb;
    const all = typeof opts === "object" && opts && opts.all;
    underlyingCalls += 1;
    if (host === "fail.example") {
      return process.nextTick(() => callback(new Error("ENOTFOUND")));
    }
    if (all) {
      return process.nextTick(() => callback(null, [{ address: "198.51.100." + underlyingCalls, family: 4 }]));
    }
    return process.nextTick(() => callback(null, "203.0.113." + underlyingCalls, 4));
  };

  const cachedLookup = httpClient.createDnsLookupCache({
    ttlMs: 5000,
    maxEntries: 2,
    lookup: fakeLookup,
    now: () => fakeNow,
  });

  const runLookup = (host, opts) =>
    new Promise((resolve, reject) => {
      if (opts !== undefined) {
        cachedLookup(host, opts, (err, addr, fam) => (err ? reject(err) : resolve({ addr, fam })));
      } else {
        cachedLookup(host, (err, addr, fam) => (err ? reject(err) : resolve({ addr, fam })));
      }
    });

  // 1. Miss then hit within TTL
  const r1 = await runLookup("www.youtube.com");
  assert.equal(r1.addr, "203.0.113.1");
  assert.equal(r1.fam, 4);
  assert.equal(underlyingCalls, 1);

  const r2 = await runLookup("www.youtube.com");
  assert.equal(r2.addr, "203.0.113.1");
  assert.equal(underlyingCalls, 1, "repeat lookup within TTL must hit cache");
  assert.equal(cachedLookup.stats().hits, 1);

  // 2. TTL expiry triggers fresh lookup
  fakeNow += 5001;
  const r3 = await runLookup("www.youtube.com");
  assert.equal(r3.addr, "203.0.113.2");
  assert.equal(underlyingCalls, 2, "expired entry must re-query DNS");

  // 3. LRU eviction when maxEntries (2) is exceeded
  await runLookup("yt3.ggpht.com");
  assert.equal(cachedLookup.stats().entries, 2);
  await runLookup("s.youtube.com");
  assert.equal(cachedLookup.stats().entries, 2, "cache must remain bounded to maxEntries");

  // 4. { all: true } mode works and caches
  const all1 = await runLookup("all.youtube.com", { all: true });
  assert.ok(Array.isArray(all1.addr));
  const callsBeforeAllHit = underlyingCalls;
  const all2 = await runLookup("all.youtube.com", { all: true });
  assert.deepEqual(all2.addr, all1.addr);
  assert.equal(underlyingCalls, callsBeforeAllHit, "all:true repeat lookup must hit cache");

  // 5. Errors are not cached
  await assert.rejects(() => runLookup("fail.example"), /ENOTFOUND/);
  const callsAfterFail = underlyingCalls;
  await assert.rejects(() => runLookup("fail.example"), /ENOTFOUND/);
  assert.equal(underlyingCalls, callsAfterFail + 1, "errors must not be cached");
});

test("bundleServe.js uses async zlib.gzip (no gzipSync) and short-TTL file existence cache", async () => {
  const src = fs.readFileSync(path.join(ROOT, "service/proxy/bundleServe.js"), "utf8");
  assert.equal(src.indexOf("gzipSync"), -1, "bundleServe.js must not call synchronous zlib.gzipSync");
  assert.ok(src.indexOf("zlib.gzip(") !== -1, "bundleServe.js must use async zlib.gzip");

  const bundleServe = require(path.join(ROOT, "service/proxy/bundleServe.js"));
  const httpRouter = require(path.join(ROOT, "service/httpRouter.js"));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axo-perf4-bundle-"));
  const jsFile = path.join(tmpDir, "userScript.js");
  const payload = "/* perf4 async gzip */\n" + "var v=123;\n".repeat(200);
  fs.writeFileSync(jsFile, payload, "utf8");

  bundleServe.clearGzipCache();

  // Verify fileExistsCached avoids repeated fs.existsSync within TTL
  let existsCalls = 0;
  const origExists = fs.existsSync;
  fs.existsSync = function (p) {
    if (p === jsFile) existsCalls += 1;
    return origExists.call(this, p);
  };
  try {
    assert.equal(bundleServe.fileExistsCached(jsFile), true);
    assert.equal(bundleServe.fileExistsCached(jsFile), true);
    assert.equal(bundleServe.fileExistsCached(jsFile), true);
    assert.equal(existsCalls, 1, "fileExistsCached must cache existence within TTL");
  } finally {
    fs.existsSync = origExists;
  }

  // Verify async gzip serving + cache hit
  const app = httpRouter();
  const updater = { filePath: (rel) => path.join(tmpDir, rel) };
  bundleServe.mountBundleRoutes(app, updater);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    const res1 = await httpRequest(port, "/axotube/userScript.js", { "Accept-Encoding": "gzip" });
    assert.equal(res1.status, 200);
    assert.equal(res1.headers["content-encoding"], "gzip");
    assert.equal(Number(res1.headers["content-length"]), res1.raw.length);
    assert.equal(zlib.gunzipSync(res1.raw).toString("utf8"), payload);

    const stats1 = bundleServe.getGzipCacheStats();
    const res2 = await httpRequest(port, "/axotube/userScript.js", { "Accept-Encoding": "gzip" });
    assert.equal(res2.status, 200);
    assert.equal(zlib.gunzipSync(res2.raw).toString("utf8"), payload);
    const stats2 = bundleServe.getGzipCacheStats();
    assert.equal(stats2.hits, stats1.hits + 1);
    assert.equal(stats2.misses, stats1.misses);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("authHeaders.js hoists static blocked header maps to module scope", () => {
  const authHeaders = require(path.join(ROOT, "service/proxy/authHeaders.js"));
  assert.ok(authHeaders.BASE_BLOCKED_HEADERS && authHeaders.BASE_BLOCKED_HEADERS.host === true);
  assert.ok(authHeaders.CORS_COOKIE_BLOCKED_HEADERS && authHeaders.CORS_COOKIE_BLOCKED_HEADERS.authorization === true);
  assert.ok(authHeaders.CORS_NO_COOKIE_BLOCKED_HEADERS && authHeaders.CORS_NO_COOKIE_BLOCKED_HEADERS.cookie === true);

  const tracker = authHeaders.createAuthHeaderTracker();
  const req = {
    headers: {
      host: "localhost:8081",
      cookie: "__LocalSecure-SID=abc",
      authorization: "SAPISIDHASH 123",
      "x-axotube-token": "secret",
      "user-agent": "TVBrowser/1.0",
    },
  };

  const normal = tracker.buildUpstreamHeaders(req, { host: "www.youtube.com", hostname: "www.youtube.com", pathname: "/tv" }, false);
  assert.equal(normal.host, "www.youtube.com");
  assert.equal(normal.authorization, "SAPISIDHASH 123");
  assert.equal(normal.cookie, "__Secure-SID=abc");
  assert.equal(normal["user-agent"], "TVBrowser/1.0");

  const corsNoCookie = tracker.buildUpstreamHeaders(req, { host: "www.gstatic.com", hostname: "www.gstatic.com", pathname: "/x.js" }, true);
  assert.equal(corsNoCookie.cookie, undefined);
  assert.equal(corsNoCookie.authorization, undefined);
  assert.equal(corsNoCookie["x-axotube-token"], undefined);
  assert.equal(corsNoCookie["user-agent"], "TVBrowser/1.0");
});

test("service/proxy.js LRU caches rewritten static JS/CSS (raw + gzip), gzips >= 1024B responses, and does not stall /tv cold start", async () => {
  const proxyPath = path.resolve(ROOT, "service/proxy.js");
  const clientPath = path.resolve(ROOT, "service/httpClient.js");
  const rewritePath = path.resolve(ROOT, "service/proxy/rewrite.js");
  const realClient = require(clientPath);
  const realRewrite = require(rewritePath);

  let rewriteCalls = 0;
  let jsEtag = '"v1"';
  const bigJsBody =
    'var u="https://rr2.googlevideo.com/videoplayback";\n' +
    "/* pad */ var x = 1;\n".repeat(120);
  const bigJsonBody = JSON.stringify({
    url: "https://s.youtube.com/api/stats/watchtime",
    jsLookalike: 'this.scheme="https";var f=window.location.href;',
    pad: "a".repeat(1400),
  });
  const smallJsBody = 'var s="https://www.gstatic.com/a.js";';

  const makeStream = (str) => {
    const s = new Readable({
      read() {
        this.push(Buffer.from(str, "utf8"));
        this.push(null);
      },
    });
    return s;
  };

  const makeHeaders = (obj) => {
    const raw = {};
    for (const k of Object.keys(obj)) raw[k.toLowerCase()] = [obj[k]];
    return {
      get: (k) => (raw[k.toLowerCase()] ? raw[k.toLowerCase()].join(", ") : null),
      raw: () => raw,
    };
  };

  const mockClient = function (url) {
    const u = String(url);
    if (u.indexOf("jsdelivr.net") !== -1 || u.indexOf("npmjs") !== -1) {
      // Simulate a very slow remote npm check (3.5s) to prove /tv does NOT stall
      return new Promise(() => {});
    }
    if (u.indexOf("/s/tv/app.js") !== -1) {
      return Promise.resolve({
        status: 200,
        ok: true,
        headers: makeHeaders({
          "content-type": "application/javascript; charset=utf-8",
          etag: jsEtag,
          "cache-control": "public, max-age=86400",
        }),
        body: makeStream(bigJsBody),
        rawIncoming: true,
      });
    }
    if (u.indexOf("/s/tv/tiny.js") !== -1) {
      return Promise.resolve({
        status: 200,
        ok: true,
        headers: makeHeaders({
          "content-type": "application/javascript; charset=utf-8",
          etag: '"tiny-1"',
        }),
        body: makeStream(smallJsBody),
        rawIncoming: true,
      });
    }
    if (u.indexOf("/youtubei/v1/browse") !== -1) {
      return Promise.resolve({
        status: 200,
        ok: true,
        headers: makeHeaders({
          "content-type": "application/json; charset=utf-8",
        }),
        body: makeStream(bigJsonBody),
        rawIncoming: true,
      });
    }
    if (u.indexOf("/tv") !== -1) {
      return Promise.resolve({
        status: 200,
        ok: true,
        headers: makeHeaders({
          "content-type": "text/html; charset=utf-8",
        }),
        body: makeStream("<html><head></head><body>" + "tv ".repeat(500) + "</body></html>"),
        rawIncoming: true,
      });
    }
    return Promise.resolve({
      status: 404,
      ok: false,
      headers: makeHeaders({ "content-type": "text/plain" }),
      body: makeStream("not found"),
      rawIncoming: true,
    });
  };
  mockClient.createAbortController = realClient.createAbortController;
  mockClient.decompressStream = realClient.decompressStream;
  mockClient.cachedDnsLookup = realClient.cachedDnsLookup;

  const mockRewrite = {
    rewriteTrustedText: function () {
      rewriteCalls += 1;
      return realRewrite.rewriteTrustedText.apply(this, arguments);
    },
    injectPageBundles: realRewrite.injectPageBundles,
  };

  // Create temp dir with local bundles so /tv cold boot sees local bundles on disk
  const tmpShipped = fs.mkdtempSync(path.join(os.tmpdir(), "axo-perf4-shipped-"));
  const userscriptDir = path.join(tmpShipped, "standalone", "userscript");
  fs.mkdirSync(userscriptDir, { recursive: true });
  fs.writeFileSync(path.join(userscriptDir, "userScript.js"), "console.log('main');", "utf8");
  fs.writeFileSync(path.join(userscriptDir, "early.js"), "console.log('early');", "utf8");

  const origShippedDir = global.axotubeShippedDir;
  const origDataDir = global.axotubeDataDir;
  global.axotubeShippedDir = path.join(tmpShipped, "standalone", "service");
  global.axotubeDataDir = tmpShipped;

  const prevClientCache = require.cache[clientPath];
  const prevRewriteCache = require.cache[rewritePath];
  const prevProxyCache = require.cache[proxyPath];
  delete require.cache[proxyPath];
  require.cache[clientPath] = { id: clientPath, filename: clientPath, loaded: true, exports: mockClient };
  require.cache[rewritePath] = { id: rewritePath, filename: rewritePath, loaded: true, exports: mockRewrite };

  let proxyMod = null;
  let testServer = null;

  try {
    proxyMod = require(proxyPath);
    proxyMod.rewriteCache.clear();

    // Unit check on createRewriteCache LRU & byte budget
    const smallCache = proxyMod.createRewriteCache(2, 20);
    assert.equal(smallCache.set("k1", { raw: Buffer.from("1234567890") }), true);
    assert.equal(smallCache.set("k2", { raw: Buffer.from("1234567890") }), true);
    assert.equal(smallCache.stats().entries, 2);
    assert.equal(smallCache.stats().bytes, 20);
    // Touch k1 so k2 is LRU
    assert.ok(smallCache.get("k1"));
    assert.equal(smallCache.set("k3", { raw: Buffer.from("12345") }), true);
    assert.equal(smallCache.get("k2"), null, "LRU entry k2 must be evicted");
    assert.ok(smallCache.get("k1"), "MRU entry k1 must remain");

    // Start ephemeral server using proxyMod.app so we never collide on port 8081
    testServer = http.createServer(proxyMod.app);
    await new Promise((resolve) => testServer.listen(0, "127.0.0.1", resolve));
    const port = testServer.address().port;

    // 1. /tv cold start must NOT stall waiting on slow remote npm check
    const t0 = Date.now();
    const tvRes = await httpRequest(port, "/tv", { "Accept-Encoding": "gzip" });
    const tvElapsed = Date.now() - t0;
    assert.equal(tvRes.status, 200);
    assert.ok(tvElapsed < 1000, "/tv must not stall 4000ms when local bundles exist (took " + tvElapsed + "ms)");
    assert.equal(tvRes.headers["content-encoding"], "gzip");
    assert.match(String(tvRes.headers["vary"]), /Accept-Encoding/i);
    assert.equal(Number(tvRes.headers["content-length"]), tvRes.raw.length);
    assert.ok(zlib.gunzipSync(tvRes.raw).toString("utf8").includes("/axotube/early.js"));

    // 2. First GET /s/tv/app.js -> cache miss, rewrites & gzips
    const callsBeforeJs = rewriteCalls;
    const js1 = await httpRequest(port, "/s/tv/app.js", { "Accept-Encoding": "gzip" });
    assert.equal(js1.status, 200);
    assert.equal(js1.headers["content-encoding"], "gzip");
    assert.match(String(js1.headers["vary"]), /Accept-Encoding/i);
    assert.equal(Number(js1.headers["content-length"]), js1.raw.length);
    const js1Text = zlib.gunzipSync(js1.raw).toString("utf8");
    assert.ok(js1Text.includes("http://127.0.0.1:" + port + "/cors-bypass/https://rr2.googlevideo.com/videoplayback"));
    assert.equal(rewriteCalls, callsBeforeJs + 1);

    // 3. Second GET /s/tv/app.js with same ETag -> LRU cache HIT, zero rewriteTrustedText calls!
    const statsBeforeHit = proxyMod.rewriteCache.stats();
    const js2 = await httpRequest(port, "/s/tv/app.js", { "Accept-Encoding": "gzip" });
    assert.equal(js2.status, 200);
    assert.equal(js2.headers["content-encoding"], "gzip");
    assert.equal(Number(js2.headers["content-length"]), js2.raw.length);
    assert.equal(zlib.gunzipSync(js2.raw).toString("utf8"), js1Text);
    assert.equal(rewriteCalls, callsBeforeJs + 1, "repeat static JS request must not re-run rewriteTrustedText");
    assert.equal(proxyMod.rewriteCache.stats().hits, statsBeforeHit.hits + 1);

    // 4. Third GET with new ETag -> cache miss and rewrites
    jsEtag = '"v2"';
    const js3 = await httpRequest(port, "/s/tv/app.js", { "Accept-Encoding": "gzip" });
    assert.equal(js3.status, 200);
    assert.equal(rewriteCalls, callsBeforeJs + 2, "changed ETag must miss cache and re-rewrite");

    // 5. Small rewritten JS (< 1024 bytes) is NOT gzipped
    const tiny = await httpRequest(port, "/s/tv/tiny.js", { "Accept-Encoding": "gzip" });
    assert.equal(tiny.status, 200);
    assert.equal(tiny.headers["content-encoding"], undefined, "responses < 1024 bytes must not be gzipped");
    assert.ok(tiny.raw.toString("utf8").includes("http://127.0.0.1:" + port + "/cors-bypass/https://www.gstatic.com/a.js"));

    // 6. JSON response >= 1024 bytes is gzipped and skips JS-only regexes
    const jsonRes = await httpRequest(port, "/youtubei/v1/browse", { "Accept-Encoding": "gzip" });
    assert.equal(jsonRes.status, 200);
    assert.equal(jsonRes.headers["content-encoding"], "gzip");
    assert.match(String(jsonRes.headers["vary"]), /Accept-Encoding/i);
    assert.equal(Number(jsonRes.headers["content-length"]), jsonRes.raw.length);
    const parsedJson = JSON.parse(zlib.gunzipSync(jsonRes.raw).toString("utf8"));
    assert.equal(parsedJson.url, "http://127.0.0.1:" + port + "/cors-bypass/https://s.youtube.com/api/stats/watchtime");
    assert.equal(parsedJson.jsLookalike, 'this.scheme="https";var f=window.location.href;');
  } finally {
    if (testServer) await new Promise((resolve) => testServer.close(resolve));
    if (proxyMod && typeof proxyMod.stop === "function") {
      await new Promise((resolve) => proxyMod.stop(resolve));
    }
    if (prevClientCache) require.cache[clientPath] = prevClientCache;
    else delete require.cache[clientPath];
    if (prevRewriteCache) require.cache[rewritePath] = prevRewriteCache;
    else delete require.cache[rewritePath];
    if (prevProxyCache) require.cache[proxyPath] = prevProxyCache;
    else delete require.cache[proxyPath];
    global.axotubeShippedDir = origShippedDir;
    global.axotubeDataDir = origDataDir;
    fs.rmSync(tmpShipped, { recursive: true, force: true });
  }
});
