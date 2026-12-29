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
