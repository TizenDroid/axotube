"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const acorn = require("acorn");

const ROOT = path.resolve(__dirname, "..", "..");
const rewrite = require(path.join(ROOT, "service", "proxy", "rewrite.js"));
const adStrip = require(path.join(ROOT, "service", "proxy", "adStrip.js"));
const bundleCache = require(path.join(ROOT, "service", "proxy", "bundleCache.js"));

test("Option 1.5 CSS surgery strips backdrop-filter, blur(), and non-focus box-shadow while preserving focus rings & non-blur filters", () => {
  const input = [
    ".card { background: #111; box-shadow: 0 8px 24px rgba(0,0,0,0.6); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); color: #fff; }",
    ".card:focus, .tile.zylon-focus { box-shadow: 0 0 0 3px #fff; outline: none; }",
    ".ring-only { box-shadow: 0 0 0 2px #f00; border-radius: 4px; }",
    ".dimmed { filter: brightness(0.75); -webkit-filter: brightness(0.75); }",
    ".blurred { filter: blur(10px); -webkit-filter: blur(10px); opacity: 0.9; }",
    ".none-shadow { box-shadow: none; }",
    "@media (min-width: 1280px) { .overlay { backdrop-filter: blur(8px); box-shadow: 0 4px 12px #000; padding: 8px; } }",
  ].join("\n");

  const out = rewrite.stripExpensiveCssDeclarations(input);
  assert.ok(!out.includes("backdrop-filter"), "backdrop-filter removed");
  assert.ok(!out.includes("0 8px 24px"), "blurred card drop shadow removed");
  assert.ok(!out.includes("0 4px 12px"), "blurred @media shadow removed");
  assert.ok(!out.includes("blur(10px)"), "filter: blur removed");
  assert.ok(out.includes("0 0 0 3px #fff"), "focus selector box-shadow preserved");
  assert.ok(out.includes("0 0 0 2px #f00"), "solid 0-blur ring preserved");
  assert.ok(out.includes("brightness(0.75)"), "non-blur filter preserved");
  assert.ok(out.includes("box-shadow: none"), "box-shadow: none preserved");
  assert.ok(out.includes("opacity: 0.9"), "sibling declaration preserved");
  assert.ok(out.includes("padding: 8px"), "sibling @media declaration preserved");
  assert.equal((out.match(/\{/g) || []).length, (out.match(/\}/g) || []).length, "braces balanced");

  // R3: token-level blur(...) stripping in filter / -webkit-filter preserves sibling functions & !important
  const mixedFilterInput = [
    ".x { filter: brightness(0.8) blur(10px) saturate(1.2); }",
    ".y { -webkit-filter: blur(var(--r, 4px)) brightness(0.85) !important; }",
    ".z { filter: blur(10px) !important; color: #fff; }",
    ".tail-semi-omit { filter: contrast(1.1) blur(6px) }",
    ".not-hover:not(:hover) { opacity: 0.7; }",
  ].join("\n");
  const mixedOut = rewrite.stripExpensiveCssDeclarations(mixedFilterInput);
  assert.ok(!mixedOut.includes("blur("), "all blur(...) tokens stripped");
  assert.ok(mixedOut.includes("brightness(0.8) saturate(1.2)"), "non-blur functions preserved in .x");
  assert.ok(mixedOut.includes("brightness(0.85) !important"), "non-blur function + !important preserved in .y");
  assert.ok(!/\.z\s*\{[^}]*filter\s*:/.test(mixedOut), "blur-only !important declaration dropped completely");
  assert.ok(mixedOut.includes("color: #fff"), "sibling declaration in .z preserved");
  assert.ok(mixedOut.includes("contrast(1.1)"), "trailing declaration without semicolon preserves non-blur token");
  assert.ok(mixedOut.includes(".not-hover:not(:hover)"), ":not(:hover) selector preserved");

  // Unbalanced CSS fails open untouched
  const broken = ".a { box-shadow: 0 4px 10px #000;";
  assert.equal(rewrite.stripExpensiveCssDeclarations(broken), broken);

  // Inline HTML <style> surgery leaves non-style tags & nonces untouched
  const html = '<head><style nonce="abcd"> .x { backdrop-filter: blur(4px); color: red; } </style></head>';
  const htmlOut = rewrite.rewriteHtmlInlineStyles(html);
  assert.ok(htmlOut.includes('nonce="abcd"'));
  assert.ok(!htmlOut.includes("backdrop-filter"));
  assert.ok(htmlOut.includes("color: red"));
});

test("Option 1.5 JS telemetry sink surgery neutralizes unambiguous sinks, stays valid JS, and protects playback/history/MDX/ytcsi.now", () => {
  const sample = [
    'var u="https://example.com";',
    "ytcsi.tick=function(a,b){var x={k:a,v:b};console.log(x);};",
    "ytcsi.now=function(){return Date.now();};",
    "Proto.prototype.logInteraction=function(ev){if(ev){send({a:1});}};",
    "Proto.prototype.logGelEvent=function(ev){queue.push(ev);};",
    "Proto.prototype.logKeypress=function(k){report(k);};",
    "Proto.prototype.logClientEvent=function(e){sendPlaybackHistory('/api/stats/playback',e);};",
    "Proto.prototype.sendWatchReport=function(){return '/api/stats/watchtime';};",
    "Proto.prototype.flushLogs=function(){var s=\"}\";return s;};",
    "Proto.prototype.logCsi=function(s){return /[}\"'`]/.test(s);};",
    "Proto.prototype.logInteractionEvent=function(x,y){return x/2+y/3;};",
    "Proto.prototype.logClientEvent=function(x){var t=`a}b`;return t+x;};",
  ].join("");

  const out = rewrite.neutralizeJsTelemetrySinks(sample);
  // Must remain strictly valid JavaScript!
  acorn.parse(out, { ecmaVersion: 2015, sourceType: "script" });
  assert.ok(out.includes("ytcsi.tick=function(a,b){}"), "ytcsi.tick neutralized");
  assert.ok(out.includes("ytcsi.now=function(){return Date.now();}"), "ytcsi.now preserved");
  assert.ok(out.includes("Proto.prototype.logInteraction=function(ev){}"), "logInteraction neutralized");
  assert.ok(out.includes("Proto.prototype.logGelEvent=function(ev){}"), "logGelEvent neutralized");
  assert.ok(out.includes("Proto.prototype.logKeypress=function(k){}"), "logKeypress neutralized");
  assert.ok(out.includes("Proto.prototype.flushLogs=function(){}"), "string brace handled & flushLogs neutralized");
  assert.ok(out.includes("Proto.prototype.logCsi=function(s){}"), "regex literal with braces/quotes handled safely");
  assert.ok(out.includes("return x/2+y/3;"), "division immediately after identifier bails conservatively instead of entering regex mode");
  assert.ok(out.includes("var t=`a}b`"), "template literal body skipped conservatively without corruption");
  assert.ok(out.includes("sendPlaybackHistory('/api/stats/playback',e)"), "playback/history sink preserved");
  assert.ok(out.includes("sendWatchReport=function(){return '/api/stats/watchtime';}"), "watchtime preserved");

  // Single-line comment guard on short lines
  const commented = "// Proto.prototype.logKeypress=function(k){report(k);}\nvar ok=1;";
  assert.equal(rewrite.neutralizeJsTelemetrySinks(commented), commented);

  // URL guard skips /axotube/ bundles and covers /s/_/kabuki/
  assert.equal(rewrite.isYoutubeJsBundleUrl("http://localhost:8081/axotube/userScript.legacy.js"), false);
  assert.equal(rewrite.isYoutubeJsBundleUrl("https://www.youtube.com/s/_/kabuki/_/js/k=kabuki.base.en_US/m=base"), true);
  assert.equal(rewrite.isYoutubeJsBundleUrl("https://www.youtube.com/s/tv/html5/abcdef12/m=base"), true);
  assert.equal(rewrite.isYoutubeJsBundleUrl("https://www.youtube.com/s/player/1234abcd/tv-player-ias.js"), true);
});

test("Option 1.5 aggressive adStrip trims non-nav trackingParams, dead telemetry, and redundant thumbnail sizes on /next /browse /search", () => {
  const makeMultiThumb = (id) => [
    { url: "https://i.ytimg.com/vi/" + id + "/1.jpg", width: 120, height: 90 },
    { url: "https://i.ytimg.com/vi/" + id + "/2.jpg", width: 168, height: 94 },
    { url: "https://i.ytimg.com/vi/" + id + "/3.jpg", width: 246, height: 138 },
    { url: "https://i.ytimg.com/vi/" + id + "/4.jpg", width: 336, height: 188 },
    { url: "https://i.ytimg.com/vi/" + id + "/5.jpg", width: 480, height: 360 },
    { url: "https://i.ytimg.com/vi/" + id + "/6.jpg", width: 640, height: 480 },
    { url: "https://i.ytimg.com/vi/" + id + "/7.jpg", width: 1280, height: 720 },
  ];
  const payload = {
    contents: [
      {
        tileRenderer: {
          trackingParams: "STRIP_OUTER_TRACKING",
          visibilityLoggingDirectives: { types: "1,2,3" },
          clientEventData: { foo: "bar" },
          navigationEndpoint: {
            trackingParams: "KEEP_NAV_TRACKING",
            clickTrackingParams: "KEEP_NAV_CLICK",
            watchEndpoint: { videoId: "vid1" },
          },
          thumbnail: { thumbnails: makeMultiThumb("vid1") },
        },
      },
      {
        continuationItemRenderer: {
          continuationEndpoint: {
            continuationCommand: {
              token: "CONT_TOK",
              trackingParams: "KEEP_CONT_TRACKING",
            },
          },
        },
      },
    ],
  };
  const raw = JSON.stringify(payload);
  const res = adStrip.stripInnertubeAds(raw, "/youtubei/v1/next");
  assert.equal(res.skipped, false);
  assert.ok(res.text.length < raw.length, "trimmed payload is smaller");
  const out = JSON.parse(res.text);
  const tile = out.contents[0].tileRenderer;
  assert.equal(tile.trackingParams, undefined, "outer non-nav trackingParams stripped on /next");
  assert.equal(tile.visibilityLoggingDirectives, undefined, "dead telemetry stripped");
  assert.equal(tile.clientEventData, undefined, "clientEventData stripped");
  assert.equal(tile.navigationEndpoint.trackingParams, "KEEP_NAV_TRACKING", "nav trackingParams kept");
  assert.equal(tile.navigationEndpoint.clickTrackingParams, "KEEP_NAV_CLICK", "nav clickTrackingParams kept");
  assert.equal(
    out.contents[1].continuationItemRenderer.continuationEndpoint.continuationCommand.trackingParams,
    "KEEP_CONT_TRACKING",
    "continuation trackingParams kept",
  );
  assert.equal(tile.thumbnail.thumbnails.length, 3, "7 thumbnail sizes trimmed to smallest + mid + largest");
  assert.equal(tile.thumbnail.thumbnails[0].width, 120, "smallest fallback kept");
  assert.equal(tile.thumbnail.thumbnails[1].width, 480, "mid option kept");
  assert.equal(tile.thumbnail.thumbnails[2].width, 1280, "crisp HD 1280px kept");

  // /player keeps outer trackingParams untouched!
  const playerRes = adStrip.stripInnertubeAds(
    JSON.stringify({ responseContext: { trackingParams: "KEEP_PLAYER" }, playabilityStatus: { status: "OK" } }),
    "/youtubei/v1/player",
  );
  assert.equal(JSON.parse(playerRes.text).responseContext.trackingParams, "KEEP_PLAYER");
});

test("Option 1.5 bundleCache persists immutable bundles on disk, enforces byte/entry caps, and reads across restart", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-bcache-test-"));
  try {
    const cache1 = bundleCache.createBundleDiskCache({
      cacheDir: dir,
      maxEntries: 2,
      maxBytes: 1024,
      maxEntryBytes: 600,
      autoScan: false,
    });
    const ok1 = await new Promise((r) =>
      cache1.set("http://localhost:8081|https://www.youtube.com/s/tv/aaa/m=base", {
        gzip: Buffer.from("A".repeat(400)),
        rawLength: 1200,
        contentType: "application/javascript",
        etag: '"e1"',
      }, r),
    );
    assert.equal(ok1, true);

    const ok2 = await new Promise((r) =>
      cache1.set("http://localhost:8081|https://www.youtube.com/s/tv/bbb/m=main", {
        gzip: Buffer.from("B".repeat(400)),
        rawLength: 1000,
        contentType: "application/javascript",
        etag: '"e2"',
      }, r),
    );
    assert.equal(ok2, true);

    // Oversized single entry rejected
    const okBig = await new Promise((r) =>
      cache1.set("http://localhost:8081|https://www.youtube.com/s/tv/big/m=big", {
        gzip: Buffer.from("Z".repeat(700)),
        rawLength: 700,
        contentType: "application/javascript",
        etag: '"ebig"',
      }, r),
    );
    assert.equal(okBig, false);

    // Third entry evicts oldest (m=base) to respect maxEntries=2 / maxBytes=1024
    const ok3 = await new Promise((r) =>
      cache1.set("http://localhost:8081|https://www.youtube.com/s/player/ccc/tv-player.js", {
        gzip: Buffer.from("C".repeat(400)),
        rawLength: 900,
        contentType: "application/javascript",
        etag: '"e3"',
      }, r),
    );
    assert.equal(ok3, true);
    assert.ok(cache1.stats().entries <= 2);
    assert.ok(cache1.stats().bytes <= 1024);
    assert.ok(cache1.stats().evictions >= 1);

    // New instance (simulating proxy restart) hits disk cache for m=main
    const cache2 = bundleCache.createBundleDiskCache({
      cacheDir: dir,
      maxEntries: 2,
      maxBytes: 1024,
      maxEntryBytes: 600,
      autoScan: false,
    });
    const hit = await new Promise((r) =>
      cache2.get("http://localhost:8081|https://www.youtube.com/s/tv/bbb/m=main", (_e, val) => r(val)),
    );
    assert.ok(hit, "disk cache hit after restart");
    assert.equal(hit.isGzipped, true);
    assert.equal(hit.etag, '"e2"');
    assert.equal(hit.buf.length, 400);
    assert.equal(hit.contentType, "application/javascript");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Round 3 CSS surgery drops @media print, hover-only rules, and shimmer/pulse animations while keeping mixed :hover,:focus", () => {
  const input = [
    "@media print { .no-print { display: none; } body { color: #000; } }",
    ".tile:hover { background: #222; }",
    ".btn:hover, .btn:focus { background: #444; }",
    ".skel { animation: shimmer 1.2s infinite linear; background: #181818; }",
    ".spin { animation: spin 0.8s linear infinite; }",
  ].join("\n");
  const out = rewrite.stripExpensiveCssDeclarations(input);
  assert.ok(!out.includes("@media print"), "@media print removed");
  assert.ok(!out.includes(".no-print"), "nested print rule removed");
  assert.ok(!out.includes(".tile:hover"), "mouse hover-only rule removed");
  assert.ok(out.includes(".btn:hover, .btn:focus"), "mixed hover+focus rule preserved");
  assert.ok(!out.includes("shimmer"), "shimmer animation removed");
  assert.ok(out.includes("background: #181818"), "skeleton background preserved");
  assert.ok(out.includes("animation: spin"), "spinner animation preserved");
  assert.equal((out.match(/\{/g) || []).length, (out.match(/\}/g) || []).length, "braces balanced");
});

test("Round 3 JS telemetry surgery neutralizes logClick/logImpression/sendGelEvent", () => {
  const sample = [
    "A.prototype.logClick=function(e){send(e);};",
    "A.prototype.logImpression=function(e){queue(e);};",
    "A.prototype.sendGelEvent=function(e){post(e);};",
    "A.prototype.reportCsi=function(e){csi(e);};",
  ].join("");
  const out = rewrite.neutralizeJsTelemetrySinks(sample);
  acorn.parse(out, { ecmaVersion: 5, sourceType: "script" });
  assert.ok(out.includes("logClick=function(e){}"));
  assert.ok(out.includes("logImpression=function(e){}"));
  assert.ok(out.includes("sendGelEvent=function(e){}"));
  assert.ok(out.includes("reportCsi=function(e){}"));
});

test("Round 3 proxy __axotubeTrimmed marker skips redundant trackingParams regex and cleans up marker in responsePipeline", () => {
  const trimmed = adStrip.stripInnertubeAds(
    JSON.stringify({
      contents: [{ tileRenderer: { trackingParams: "STRIP", navigationEndpoint: { trackingParams: "KEEP_NAV", watchEndpoint: { videoId: "v1" } } } }],
    }),
    "/youtubei/v1/next",
  );
  const parsedMarker = JSON.parse(trimmed.text);
  assert.equal(parsedMarker.__axotubeTrimmed, 1, "adStrip stamps __axotubeTrimmed on trimmed /next");

  const vm = require("node:vm");
  const pipeSrc = fs
    .readFileSync(path.join(ROOT, "mods", "shared", "responsePipeline.js"), "utf8")
    .replace(/^import .*$/gm, "")
    .replace(/^export\s+(var|function)\s+/gm, "$1 ");
  const sandbox = {
    module: { exports: {} },
    console,
    configRead: () => true,
    setPipelineMetricsState: () => {},
    scheduleTimeout: () => () => {},
    scanYttv: () => null,
  };
  vm.runInNewContext(pipeSrc + "\nmodule.exports={installResponsePipeline,resetPipelineForTests};", sandbox);
  sandbox.module.exports.resetPipelineForTests();
  const patchedParse = sandbox.module.exports.installResponsePipeline([]);
  const result = patchedParse(trimmed.text);
  assert.equal(result.__axotubeTrimmed, undefined, "marker cleaned from parsed object");
  assert.equal(
    result.contents[0].tileRenderer.navigationEndpoint.trackingParams,
    "KEEP_NAV",
    "nav trackingParams preserved untouched (regex skipped)",
  );
});

test("R3 rewriteCache + proxy.js: gzipped DISK-HIT promotes to L1, serves gunzipped to non-gzip client, and gates gzip branch on canCacheAsset", async () => {
  const rewriteCacheMod = require(path.join(ROOT, "service", "proxy", "rewriteCache.js"));
  const rc = rewriteCacheMod.createRewriteCache(4, 1024 * 1024);
  const gzSample = require("node:zlib").gzipSync(Buffer.from("console.log('ok');", "utf8"));
  assert.equal(rc.set("k1", { raw: null, gzip: gzSample, contentType: "application/javascript", etag: '"e"' }), true);
  assert.equal(rc.get("k1").gzip, gzSample);
  assert.equal(rc.get("k1").raw, null);

  const vm = require("node:vm");
  const EventEmitter = require("node:events");
  const zlib = require("node:zlib");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "axo-proxy-r3-"));
  const proxyPath = path.join(ROOT, "service", "proxy.js");
  const proxyRequire = require("node:module").createRequire(proxyPath);

  let catchAll = null;
  let nextUpstream = null;
  const fakeServer = { on() {}, close(cb) { if (cb) cb(); } };
  const fakeRouter = () => ({
    use() {},
    get() {},
    post() {},
    all(p, h) { if (p === "*") catchAll = h; },
    listen(_p, _h, cb) { if (cb) cb(); return fakeServer; },
  });
  Object.assign(fakeRouter, proxyRequire("./httpRouter.js"));

  function makeUpstreamResponse({ status, headers, bodyBuf }) {
    const body = new EventEmitter();
    body.resume = () => {};
    body.destroy = () => {};
    body.pipe = (dest) => { dest.end(bodyBuf); };
    const map = {};
    for (const [k, v] of Object.entries(headers || {})) map[k.toLowerCase()] = v;
    return {
      status,
      headers: {
        get: (k) => (Object.prototype.hasOwnProperty.call(map, k.toLowerCase()) ? map[k.toLowerCase()] : null),
        raw: () => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, [v]])),
      },
      body,
      text: () => Promise.resolve(bodyBuf.toString("utf8")),
    };
  }

  const fakeFetch = (url) => {
    if (String(url || "").indexOf("youtube.com") === -1) {
      return Promise.resolve({ ok: false, status: 404, text: () => Promise.resolve("") });
    }
    return Promise.resolve(nextUpstream());
  };
  fakeFetch.createAbortController = () => ({ signal: {}, abort() {} });
  fakeFetch.cachedDnsLookup = (_h, _o, cb) => cb(null, "127.0.0.1", 4);
  fakeFetch.setDohFallbackEnabled = () => {};

  const realPaths = proxyRequire("./proxy/paths.js");
  const mod = { exports: {} };
  const ctx = {
    module: mod,
    exports: mod.exports,
    require(name) {
      if (name === "./httpRouter.js") return fakeRouter;
      if (name === "./httpClient.js") return fakeFetch;
      if (name === "./proxy/paths.js") {
        return {
          resolveProxyPaths: (o) => realPaths.resolveProxyPaths(Object.assign({}, o, { globalObj: ctx.global })),
          resolveServiceVersion: (o) => realPaths.resolveServiceVersion(Object.assign({}, o, { globalObj: ctx.global })),
        };
      }
      if (name === "./shared/certGuard.cjs") {
        return {
          createLazyHostCertManager: () => ({}),
          isClockValid: () => true,
          getClockDiagnostics: () => ({ iso: "2026-01-01T00:00:00Z" }),
        };
      }
      return proxyRequire(name);
    },
    __dirname: path.join(ROOT, "service"),
    global: { axotubeDataDir: dir, axotubeServiceVersion: "1.94.0" },
    process: Object.assign({}, process, { on() {}, once() {}, removeListener() {} }),
    Buffer,
    setTimeout,
    clearTimeout,
    setInterval() { return 1; },
    clearInterval() {},
    console: { log() {}, warn() {}, error() {} },
  };

  function runProxyReq(reqUrl, headers = {}) {
    return new Promise((resolve) => {
      const req = new EventEmitter();
      req.method = "GET";
      req.url = reqUrl;
      req.path = reqUrl.split("?")[0];
      req.headers = Object.assign({ host: "127.0.0.1:8081" }, headers);
      req.socket = { remoteAddress: "127.0.0.1" };

      const resHeaders = {};
      const chunks = [];
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headersSent = false;
      res.finished = false;
      res.writableEnded = false;
      res.status = (s) => { res.statusCode = s; return res; };
      res.setHeader = (k, v) => { resHeaders[k.toLowerCase()] = v; };
      res.getHeader = (k) => resHeaders[k.toLowerCase()];
      res.send = (v) => res.end(Buffer.isBuffer(v) ? v : Buffer.from(String(v)));
      res.end = (buf) => {
        if (buf) chunks.push(Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf)));
        res.headersSent = true;
        res.finished = true;
        res.writableEnded = true;
        resolve({ status: res.statusCode, headers: resHeaders, body: Buffer.concat(chunks) });
      };
      catchAll(req, res);
    });
  }

  try {
    vm.runInNewContext(fs.readFileSync(proxyPath, "utf8"), ctx, { filename: proxyPath });
    assert.equal(typeof catchAll, "function");

    // 1) Seed ytBundleDiskCache with a gzipped immutable bundle (raw: null in L1 promotion)
    const jsText = "var ok=1;\n//" + "a".repeat(1200);
    const gzJs = zlib.gzipSync(Buffer.from(jsText, "utf8"));
    const immPath = "/s/tv/deadbeef/tv-base.js";
    const immUrl = "https://www.youtube.com" + immPath;
    const svcVer = vm.runInContext("SERVICE_VERSION", ctx);
    const diskKey = svcVer + "|http://127.0.0.1:8081|" + immUrl;
    const diskCache = vm.runInContext("ytBundleDiskCache", ctx);
    const l1Cache = vm.runInContext("rewriteCache", ctx);
    await new Promise((r) => diskCache.set(diskKey, {
      gzip: gzJs,
      rawLength: Buffer.byteLength(jsText),
      contentType: "application/javascript",
      etag: '"imm1"',
    }, r));

    // Request 1: non-gzip client hits DISK-HIT, promotes { raw: null, gzip } to L1, and gunzips response
    const rDisk = await runProxyReq(immPath, {});
    assert.equal(rDisk.status, 200);
    assert.equal(rDisk.headers["x-axotube-rewrite-cache"], "DISK-HIT");
    assert.equal(rDisk.headers["content-encoding"], undefined);
    assert.equal(rDisk.body.toString("utf8"), jsText);
    const promoted = l1Cache.get(diskKey);
    assert.ok(promoted && promoted.gzip && promoted.raw === null, "gzipped DISK-HIT promoted to L1");

    // Request 2: non-gzip client hits L1 HIT even though promoted.raw === null
    const rL1Plain = await runProxyReq(immPath, {});
    assert.equal(rL1Plain.status, 200);
    assert.equal(rL1Plain.headers["x-axotube-rewrite-cache"], "HIT");
    assert.equal(rL1Plain.body.toString("utf8"), jsText);

    // Request 3: gzip client hits L1 HIT and receives gzipped buffer
    const rL1Gz = await runProxyReq(immPath, { "accept-encoding": "gzip" });
    assert.equal(rL1Gz.status, 200);
    assert.equal(rL1Gz.headers["x-axotube-rewrite-cache"], "HIT");
    assert.equal(rL1Gz.headers["content-encoding"], "gzip");
    assert.equal(zlib.gunzipSync(rL1Gz.body).toString("utf8"), jsText);

    // 2) canCacheAsset gating on gzip branch: 500 error on immutable URL must NOT write to ytBundleDiskCache
    const errPath = "/s/tv/cafebabe/tv-err.js";
    const errUrl = "https://www.youtube.com" + errPath;
    const errKey = svcVer + "|http://127.0.0.1:8081|" + errUrl;
    const errBody = Buffer.from("/* server error */\n" + "x".repeat(1500), "utf8");
    nextUpstream = () => makeUpstreamResponse({
      status: 500,
      headers: { "content-type": "application/javascript" },
      bodyBuf: errBody,
    });
    const rErr = await runProxyReq(errPath, { "accept-encoding": "gzip" });
    assert.equal(rErr.status, 500);
    assert.equal(rErr.headers["content-encoding"], "gzip");
    const errCached = await new Promise((r) => diskCache.get(errKey, (_e, v) => r(v)));
    assert.equal(errCached, null, "500 immutable response must NOT be written to disk cache via gzip branch");
  } finally {
    if (typeof mod.exports.stop === "function") mod.exports.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R3 bundleCache: atomic write ordering rolls back on err4, sweeps orphan .gz/.tmp, and protects cold-boot 1970 LRU", async () => {
  const vm = require("node:vm");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "axo-bcache-r3-"));
  try {
    // 1) Atomic write ordering + err4 rollback via instrumented fs in vm
    const ops = [];
    const files = new Map();
    const fakeFs = {
      constants: { W_OK: 2 },
      existsSync: (p) => p === dir || files.has(p),
      mkdirSync() {},
      accessSync() {},
      readdir(_d, cb) { cb(null, []); },
      writeFile(p, data, encOrCb, maybeCb) {
        const cb = typeof encOrCb === "function" ? encOrCb : maybeCb;
        ops.push(["write", path.basename(p)]);
        files.set(p, Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
        cb(null);
      },
      rename(from, to, cb) {
        ops.push(["rename", path.basename(from), path.basename(to)]);
        if (to.endsWith(".json")) {
          const err = new Error("ENOSPC");
          err.code = "ENOSPC";
          cb(err);
          return;
        }
        files.set(to, files.get(from));
        files.delete(from);
        cb(null);
      },
      unlink(p, cb) {
        ops.push(["unlink", path.basename(p)]);
        files.delete(p);
        if (cb) cb(null);
      },
    };
    const bcPath = path.join(ROOT, "service", "proxy", "bundleCache.js");
    const bcRequire = require("node:module").createRequire(bcPath);
    const mod = { exports: {} };
    vm.runInNewContext(fs.readFileSync(bcPath, "utf8"), {
      module: mod,
      exports: mod.exports,
      require: (name) => (name === "fs" ? fakeFs : bcRequire(name)),
      Buffer,
      Date,
      Math,
      console,
    }, { filename: bcPath });
    const atomicCache = mod.exports.createBundleDiskCache({ cacheDir: dir, autoScan: false });
    const okWrite = await new Promise((r) => atomicCache.set("k-enospc", {
      gzip: Buffer.from("GZ"),
      rawLength: 10,
      contentType: "application/javascript",
    }, r));
    assert.equal(okWrite, false);
    const firstRenameIdx = ops.findIndex((o) => o[0] === "rename");
    const writeIndices = ops.map((o, i) => (o[0] === "write" ? i : -1)).filter((i) => i !== -1);
    assert.equal(writeIndices.length, 2, "both .gz.tmp and .json.tmp written before rename");
    assert.ok(writeIndices.every((i) => i < firstRenameIdx), "both temp writes precede first rename");
    assert.equal(Array.from(files.keys()).length, 0, "err4 rollback leaves zero orphan .gz or .tmp files");

    // 2) scanExistingAsync sweeps orphan .gz and stale .tmp files while preserving valid pairs
    const sweepDir = path.join(dir, "sweep");
    fs.mkdirSync(sweepDir, { recursive: true });
    fs.writeFileSync(path.join(sweepDir, "orphan1.gz"), "orphan");
    fs.writeFileSync(path.join(sweepDir, "stale1.gz.tmp"), "tmp");
    fs.writeFileSync(path.join(sweepDir, "stale2.json.tmp"), "tmp");
    fs.writeFileSync(path.join(sweepDir, "stale3.bump.tmp"), "tmp");
    const validId = bundleCache.createBundleDiskCache({ cacheDir: sweepDir, autoScan: false }).hashKey("valid-key");
    fs.writeFileSync(path.join(sweepDir, validId + ".gz"), Buffer.from("VAL"));
    fs.writeFileSync(path.join(sweepDir, validId + ".json"), JSON.stringify({
      key: "valid-key",
      bytes: 3,
      isGzipped: true,
      ts: Date.UTC(2026, 0, 5),
    }));
    const sweepCache = bundleCache.createBundleDiskCache({ cacheDir: sweepDir, autoScan: true });
    await new Promise((r) => setTimeout(r, 80));
    const remaining = fs.readdirSync(sweepDir).sort();
    assert.deepEqual(remaining, [validId + ".gz", validId + ".json"]);
    assert.equal(sweepCache.stats().entries, 1);

    // 3) 1970 cold-boot clock LRU protection
    const lruDir = path.join(dir, "cold-boot-lru");
    fs.mkdirSync(lruDir, { recursive: true });
    let fakeNow = 100000; // 1970 pre-NTP
    const FakeDate = {
      now: () => fakeNow,
      UTC: Date.UTC,
    };
    const modClock = { exports: {} };
    vm.runInNewContext(fs.readFileSync(bcPath, "utf8"), {
      module: modClock,
      exports: modClock.exports,
      require: bcRequire,
      Buffer,
      Date: FakeDate,
      Math,
      console,
    }, { filename: bcPath });

    // Pre-populate valid 2026 entries A (older) and B (newer) on disk
    const tmpGen = modClock.exports.createBundleDiskCache({ cacheDir: lruDir, autoScan: false });
    const idA = tmpGen.hashKey("A");
    const idB = tmpGen.hashKey("B");
    fs.writeFileSync(path.join(lruDir, idA + ".gz"), Buffer.from("A".repeat(400)));
    fs.writeFileSync(path.join(lruDir, idA + ".json"), JSON.stringify({
      key: "A", bytes: 400, isGzipped: true, ts: Date.UTC(2026, 0, 1),
    }));
    fs.writeFileSync(path.join(lruDir, idB + ".gz"), Buffer.from("B".repeat(400)));
    fs.writeFileSync(path.join(lruDir, idB + ".json"), JSON.stringify({
      key: "B", bytes: 400, isGzipped: true, ts: Date.UTC(2026, 0, 2),
    }));

    // Boot while clock is 1970, write C before scanExistingAsync finishes, then let scan finish
    const coldCache = modClock.exports.createBundleDiskCache({
      cacheDir: lruDir,
      maxEntries: 3,
      maxBytes: 1200,
      maxEntryBytes: 600,
      autoScan: true,
    });
    await new Promise((r) => coldCache.set("C", { gzip: Buffer.from("C".repeat(400)), rawLength: 400 }, r));
    await new Promise((r) => setTimeout(r, 80));
    // Touch A during 1970 clock -> must NOT downgrade A.ts to 1970
    const gotA = await new Promise((r) => coldCache.get("A", (_e, v) => r(v)));
    assert.ok(gotA);
    // Write D (exceeds maxEntries=3): oldest untouched B must be evicted, NOT cold-boot C!
    await new Promise((r) => coldCache.set("D", { gzip: Buffer.from("D".repeat(400)), rawLength: 400 }, r));
    const gotC = await new Promise((r) => coldCache.get("C", (_e, v) => r(v)));
    const gotB = await new Promise((r) => coldCache.get("B", (_e, v) => r(v)));
    assert.ok(gotC, "newly written cold-boot C must NOT be evicted ahead of older B");
    assert.equal(gotB, null, "oldest untouched B must be evicted");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
