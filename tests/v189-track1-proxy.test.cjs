"use strict";

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("node:fs");
var os = require("node:os");
var path = require("node:path");
var URL = require("node:url");
var http = require("node:http");

var ROOT = path.resolve(__dirname, "..");
var proxy = require("../service/proxy.js");
var adStrip = require("../service/proxy/adStrip.js");
var authHeaders = require("../service/proxy/authHeaders.js");
var bundleServe = require("../service/proxy/bundleServe.js");
var httpClient = require("../service/httpClient.js");
var dialServer = require("../service/dialServer.js");
var bundleUpdates = require("../service/bundleUpdates.cjs");

test.after(function () {
  if (proxy && typeof proxy.stop === "function") {
    proxy.stop();
  }
});

test("1. Loopback gzip skip predicate recognizes 127.0.0.1, ::1, ::ffff:127.0.0.1 and excludes LAN IPs", function () {
  assert.equal(proxy.isLoopbackClient({ socket: { remoteAddress: "127.0.0.1" } }), true);
  assert.equal(proxy.isLoopbackClient({ socket: { remoteAddress: "::1" } }), true);
  assert.equal(proxy.isLoopbackClient({ socket: { remoteAddress: "::ffff:127.0.0.1" } }), true);
  assert.equal(proxy.isLoopbackClient({ connection: { remoteAddress: "127.0.0.2" } }), true);
  assert.equal(proxy.isLoopbackClient({ socket: { remoteAddress: "192.168.1.42" } }), false);
  assert.equal(proxy.isLoopbackClient({ socket: { remoteAddress: "10.0.0.5" } }), false);
  assert.equal(proxy.isLoopbackClient({}), false);

  var proxySrc = fs.readFileSync(path.join(ROOT, "service/proxy.js"), "utf8");
  assert.ok(proxySrc.indexOf("clientWantsGzip && !skipLoopbackGzip && rawBuf.length >= GZIP_MIN_BYTES") !== -1);
  // CI #287 guard preserved
  assert.ok(proxySrc.indexOf("if (proxyStopped) {\n    try {\n      server.close();") !== -1);
});

test("2a. Immutable bundle detection and rewriteCache ETag storage", function () {
  assert.equal(proxy.isImmutableBundleUrl("https://www.youtube.com/s/tv/html5/abc123/tv-player.js"), true);
  assert.equal(proxy.isImmutableBundleUrl("https://www.youtube.com/s/player/def456/base.js?v=1"), true);
  assert.equal(proxy.isImmutableBundleUrl("https://www.youtube.com/s/tv/abc123/main.css"), true);
  assert.equal(proxy.isImmutableBundleUrl("https://www.youtube.com/tv"), false);
  assert.equal(proxy.isImmutableBundleUrl("https://www.youtube.com/youtubei/v1/browse"), false);

  var cache = proxy.createRewriteCache(4, 1024 * 1024);
  var raw = Buffer.from("console.log('ok');", "utf8");
  cache.set("http://127.0.0.1:8081|https://www.youtube.com/s/tv/x.js", {
    raw: raw,
    gzip: null,
    contentType: "application/javascript",
    etag: '"etag-123"'
  });
  var hit = cache.get("http://127.0.0.1:8081|https://www.youtube.com/s/tv/x.js");
  assert.ok(hit);
  assert.equal(hit.etag, '"etag-123"');
});

test("2b. bundleServe serves immutable Cache-Control when ?v= is present and no-cache otherwise", function () {
  var tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-t1-bs-"));
  var file = path.join(tmpDir, "userScript.js");
  fs.writeFileSync(file, "/* AxoTube */\nconsole.log(1);\n", "utf8");

  function runServe(url) {
    return new Promise(function (resolve) {
      var headers = {};
      var statusCode = 200;
      var res = {
        headersSent: false,
        setHeader: function (k, v) { headers[k.toLowerCase()] = v; },
        getHeader: function (k) { return headers[k.toLowerCase()]; },
        status: function (s) { statusCode = s; return res; },
        end: function () { resolve({ status: statusCode, headers: headers }); },
        writeHead: function (s) { statusCode = s; },
        on: function () { return res; },
        once: function () { return res; },
        emit: function () { return false; },
        removeListener: function () { return res; },
        write: function () { return true; }
      };
      var req = {
        method: "GET",
        url: url,
        originalUrl: url,
        headers: {}
      };
      bundleServe.serveScript(file, req, res);
    });
  }

  return Promise.all([
    runServe("/axotube/userScript.js?v=1.8.9"),
    runServe("/axotube/userScript.js")
  ]).then(function (results) {
    assert.equal(results[0].headers["cache-control"], "public, max-age=31536000, immutable");
    assert.equal(results[1].headers["cache-control"], "no-cache");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

test("3. adStrip handles /youtubei/v1/guide, strips tracking/bloat & non-nav clickTrackingParams, preserves trackingParams/attestation/frameworkUpdates, removes masthead ads, and deduplicates thumbnail arrays", function () {
  assert.equal(adStrip.shouldStripPath("/youtubei/v1/guide"), true);
  assert.equal(adStrip.shouldStripPath("/youtubei/v1/guide?prettyPrint=false"), true);

  var payload = {
    serviceTrackingParams: [{ service: "GFEEDBACK" }],
    loggingDirectives: { trackingParams: "ld" },
    loggingContext: { vssLoggingContext: {} },
    loggingUrls: [{ baseUrl: "https://example.com" }],
    interactionLoggingCommandMetadata: { screenVisualElement: {} },
    clientVeSpec: { uiType: 1 },
    impressionCommands: [{ log: true }],
    clickTrackingParams: "strip-me-non-nav",
    trackingParams: "keep-me",
    attestation: { botguardData: { program: "keep-me-att" } },
    frameworkUpdates: { entityBatchUpdate: { mutations: [] } },
    masthead: { videoMastheadAdRenderer: { id: "ad" } },
    navigationEndpoint: {
      clickTrackingParams: "keep-me-nav",
      watchEndpoint: { videoId: "dQw4w9WgXcQ" }
    },
    comment: {
      thumbnails: [
        { url: "https://i.ytimg.com/a.jpg", width: 48, height: 48 },
        { url: "https://i.ytimg.com/a.jpg", width: 48, height: 48 },
        { url: "https://i.ytimg.com/b.jpg", width: 96, height: 96 }
      ]
    }
  };

  var res = adStrip.stripInnertubeAds(")]}'\n" + JSON.stringify(payload), "/youtubei/v1/browse");
  assert.equal(res.skipped, false);
  assert.equal(res.dedupedThumbnails, 1);

  var out = JSON.parse(res.text.slice(5));
  assert.equal(out.serviceTrackingParams, undefined);
  assert.equal(out.loggingDirectives, undefined);
  assert.equal(out.loggingContext, undefined);
  assert.equal(out.loggingUrls, undefined);
  assert.equal(out.interactionLoggingCommandMetadata, undefined);
  assert.equal(out.clientVeSpec, undefined);
  assert.equal(out.impressionCommands, undefined);
  assert.equal(out.clickTrackingParams, undefined);
  assert.equal(out.masthead, undefined);

  // Must always preserve
  assert.equal(out.trackingParams, "keep-me");
  assert.deepEqual(out.attestation, { botguardData: { program: "keep-me-att" } });
  assert.deepEqual(out.frameworkUpdates, { entityBatchUpdate: { mutations: [] } });
  assert.equal(out.navigationEndpoint.clickTrackingParams, "keep-me-nav");

  // Deduplicated thumbnails array
  assert.equal(out.comment.thumbnails.length, 2);
  assert.equal(out.comment.thumbnails[0].url, "https://i.ytimg.com/a.jpg");
  assert.equal(out.comment.thumbnails[1].url, "https://i.ytimg.com/b.jpg");

  // Ensure proxy.js no longer has double-parse fallback for /browse
  var proxySrc = fs.readFileSync(path.join(ROOT, "service/proxy.js"), "utf8");
  assert.equal(proxySrc.indexOf("isBrowseJsonPath(req.url)"), -1);
});

test("4. Proxy header hygiene, Node >= 10 maxHeaderSize, redirect rewriting, prettyPrint=false, no per-chunk UMP concat, single DNS cache", function () {
  var expectedSkip = [
    "keep-alive",
    "cross-origin-opener-policy",
    "cross-origin-embedder-policy",
    "cross-origin-resource-policy",
    "report-to",
    "nel",
    "alt-svc"
  ];
  for (var i = 0; i < expectedSkip.length; i++) {
    assert.equal(proxy.PASSTHROUGH_SKIP_HEADERS[expectedSkip[i]], true, "passthrough skip " + expectedSkip[i]);
    assert.equal(proxy.REWRITE_SKIP_HEADERS[expectedSkip[i]], true, "rewrite skip " + expectedSkip[i]);
  }

  assert.equal(proxy.AGENT_MAX_HEADER_SIZE, 1024 * 1024);

  // Redirect rewriting covers m/music/tv.youtube.com
  assert.equal(
    authHeaders.rewriteNonCorsRedirect("https://m.youtube.com/watch?v=123", "https://www.youtube.com/", "http://127.0.0.1:8081"),
    "http://127.0.0.1:8081/watch?v=123"
  );
  assert.equal(
    authHeaders.rewriteNonCorsRedirect("https://music.youtube.com/explore", "https://www.youtube.com/", "http://127.0.0.1:8081"),
    "http://127.0.0.1:8081/explore"
  );

  // prettyPrint=false appended only on POST /youtubei/v1/ when absent
  var postParsed = proxy.ensurePrettyPrintFalse(URL.parse("https://www.youtube.com/youtubei/v1/browse?key=abc"), "POST");
  assert.equal(postParsed.search, "?key=abc&prettyPrint=false");

  var alreadyParsed = proxy.ensurePrettyPrintFalse(URL.parse("https://www.youtube.com/youtubei/v1/browse?prettyPrint=true"), "POST");
  assert.equal(alreadyParsed.search, "?prettyPrint=true");

  var getParsed = proxy.ensurePrettyPrintFalse(URL.parse("https://www.youtube.com/youtubei/v1/browse"), "GET");
  assert.equal(getParsed.search, null);

  // onUmpData has no per-chunk Buffer.concat
  var proxySrc = fs.readFileSync(path.join(ROOT, "service/proxy.js"), "utf8");
  assert.ok(proxySrc.indexOf("finishUmpSniff") !== -1);
  assert.ok(proxySrc.indexOf("Buffer.concat(chunks, umpBytes)") !== -1);

  // httpClient consolidated DNS cache layer (no createDnsLookupCache wrapping resilientDnsLookup)
  var httpClientSrc = fs.readFileSync(path.join(ROOT, "service/httpClient.js"), "utf8");
  assert.equal(httpClientSrc.indexOf("lookup: resilientDnsLookup"), -1);
  assert.equal(typeof httpClient.cachedDnsLookup, "function");
  assert.equal(typeof httpClient.cachedDnsLookup.stats, "function");
  assert.equal(typeof httpClient.cachedDnsLookup.clear, "function");
});

test("5. Telemetry short-circuit blocks pure ad-tracking and NEVER blocks playback/watchtime/ptracking", function () {
  assert.equal(proxy.isAdTrackingEndpoint(URL.parse("https://www.youtube.com/pagead/viewthroughconversion/123")), true);
  assert.equal(proxy.isAdTrackingEndpoint(URL.parse("https://www.youtube.com/pcs/activeview?x=1")), true);
  assert.equal(proxy.isAdTrackingEndpoint(URL.parse("https://www.youtube.com/api/stats/atr?ns=yt")), true);
  assert.equal(proxy.isAdTrackingEndpoint(URL.parse("https://www.youtube.com/api/stats/qoe?docid=abc")), true);

  assert.equal(proxy.isAdTrackingEndpoint(URL.parse("https://www.youtube.com/api/stats/playback?docid=abc")), false);
  assert.equal(proxy.isAdTrackingEndpoint(URL.parse("https://www.youtube.com/api/stats/watchtime?docid=abc")), false);
  assert.equal(proxy.isAdTrackingEndpoint(URL.parse("https://www.youtube.com/ptracking?video_id=abc")), false);
  assert.equal(proxy.isAdTrackingEndpoint(URL.parse("https://www.youtube.com/youtubei/v1/player")), false);
});

test("6. DIAL server selects subnet-matching LOCATION IP and service.js handles yumi callback", function () {
  var dial = dialServer.createDialServer({ enableSsdp: false });
  var ifaces = [
    { address: "10.0.0.5", netmask: "255.255.255.0" },
    { address: "192.168.1.50", netmask: "255.255.255.0" }
  ];
  assert.equal(dial.selectLocationIpForRemote("192.168.1.99", ifaces), "192.168.1.50");
  assert.equal(dial.selectLocationIpForRemote("10.0.0.22", ifaces), "10.0.0.5");

  var dialSrc = fs.readFileSync(path.join(ROOT, "service/dialServer.js"), "utf8");
  assert.ok(dialSrc.indexOf("rejoinSsdpMulticast(sock)") !== -1);
  assert.ok(dialSrc.indexOf("buildSsdpResponse(rinfo.address)") !== -1);

  var serviceSrc = fs.readFileSync(path.join(ROOT, "service/service.js"), "utf8");
  assert.ok(serviceSrc.indexOf('setAppState("running")') !== -1);
  assert.ok(serviceSrc.indexOf('callback("")') !== -1);
});

test("7. bundleUpdates verifies optional SHA-256 digests and rejects mismatches before swapping meta.json", async function () {
  var goodUserScript = "/* AxoTube */\n" + "a".repeat(1100);
  var goodEarly = "/* AxoTube */\n" + "b".repeat(1100);
  var badUserScript = "/* AxoTube */\n" + "c".repeat(1100);

  var shaGoodUser = bundleUpdates.computeSha256(goodUserScript);
  var shaGoodEarly = bundleUpdates.computeSha256(goodEarly);

  assert.equal(bundleUpdates.verifyDigest(goodUserScript, shaGoodUser), true);
  assert.equal(bundleUpdates.verifyDigest(badUserScript, shaGoodUser), false);
  assert.equal(bundleUpdates.verifyDigest(badUserScript, null), true);

  var tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-t1-upd-"));
  var bundledDir = path.join(tmpRoot, "bundled");
  var cacheDir = path.join(tmpRoot, "cache");
  fs.mkdirSync(bundledDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(bundledDir, "version.json"), JSON.stringify({ version: "1.0.0" }), "utf8");
  fs.writeFileSync(path.join(bundledDir, "userScript.js"), goodUserScript, "utf8");
  fs.writeFileSync(path.join(bundledDir, "early.js"), goodEarly, "utf8");

  // Case A: mismatch rejects before writing meta.json
  var updaterBad = bundleUpdates.createBundleUpdater({
    bundledDir: bundledDir,
    cacheDir: cacheDir,
    fetchText: function (url) {
      if (url.endsWith("package.json")) {
        return Promise.resolve(JSON.stringify({
          version: "2.0.0",
          sha256: { "userScript.js": shaGoodUser, "early.js": shaGoodEarly }
        }));
      }
      if (url.endsWith("/userScript.js")) return Promise.resolve(badUserScript);
      if (url.endsWith("/early.js")) return Promise.resolve(goodEarly);
      var err = new Error("404");
      err.status = 404;
      return Promise.reject(err);
    }
  });
  await updaterBad.check();
  assert.equal(fs.existsSync(path.join(cacheDir, "meta.json")), false);
  assert.ok(String(updaterBad.status().error || "").indexOf("sha256") !== -1);

  // Case B: valid digests swap meta.json cleanly
  var updaterGood = bundleUpdates.createBundleUpdater({
    bundledDir: bundledDir,
    cacheDir: cacheDir,
    fetchText: function (url) {
      if (url.endsWith("package.json")) {
        return Promise.resolve(JSON.stringify({
          version: "2.0.0",
          sha256: { "userScript.js": shaGoodUser, "early.js": shaGoodEarly }
        }));
      }
      if (url.endsWith("/userScript.js")) return Promise.resolve(goodUserScript);
      if (url.endsWith("/early.js")) return Promise.resolve(goodEarly);
      var err = new Error("404");
      err.status = 404;
      return Promise.reject(err);
    }
  });
  await updaterGood.check();
  assert.equal(fs.existsSync(path.join(cacheDir, "meta.json")), true);
  assert.equal(updaterGood.activeVersion(), "2.0.0");

  fs.rmSync(tmpRoot, { recursive: true, force: true });
});
