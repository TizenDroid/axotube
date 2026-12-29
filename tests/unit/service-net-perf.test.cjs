"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");

function loadMod(relPath, exportsList, extras) {
  const src = fs
    .readFileSync(path.join(ROOT, relPath), "utf8")
    .replace(/^import .*$/gm, "")
    .replace(/^export\s+(const|let|var|function)\s+/gm, "$1 ");
  const sandbox = Object.assign({ module: { exports: {} }, console }, extras || {});
  vm.runInNewContext(
    src + "\nmodule.exports = { " + exportsList.join(", ") + " };",
    sandbox,
    { filename: relPath },
  );
  return sandbox.module.exports;
}

test("responsePipeline bounded recursive walk handles REMOVE_NODE, in-place replace, metadata cleanup, and cycles", () => {
  const pipe = loadMod(
    "mods/shared/responsePipeline.js",
    [
      "registerNodeVisitor",
      "runSinglePassVisitors",
      "walkJsonTree",
      "REMOVE_NODE",
      "resetPipelineForTests",
    ],
    {
      configRead: () => true,
      setPipelineMetricsState: () => {},
      scheduleTimeout: () => () => {},
      scanYttv: () => null,
    },
  );

  // Acyclic fast path: REMOVE_NODE on object prop + array elem + empty metadata wrapper cleanup + replace
  pipe.resetPipelineForTests();
  pipe.registerNodeVisitor(["adSlotRenderer"], () => pipe.REMOVE_NODE, { name: "rmAd", priority: 1 });
  pipe.registerNodeVisitor(["replaceMe"], (_node, ctx) => {
    ctx.parent[ctx.key] = { replaced: true };
  }, { name: "rep", priority: 2 });

  const tree = {
    list: [
      { adSlotRenderer: { id: 1 }, trackingParams: "abc" },
      { keep: 1 },
      { adSlotRenderer: { id: 2 } },
      { replaceMe: { old: true } },
    ],
    topAd: { adSlotRenderer: { id: 3 } },
  };
  pipe.runSinglePassVisitors(tree, { text: JSON.stringify(tree), acyclic: true });
  assert.equal(tree.list.length, 2, "removed both ad-only and metadata-only wrapper array entries");
  assert.deepEqual(tree.list[0], { keep: 1 });
  assert.deepEqual(tree.list[1].replaceMe, { replaced: true });
  assert.deepEqual(tree.topAd, {});

  // Cycle safety when acyclic is NOT set (default for walkJsonTree)
  const cyclic = { name: "root", child: null };
  cyclic.child = cyclic;
  let visits = 0;
  pipe.walkJsonTree(cyclic, [{ types: ["*"], fn: () => { visits++; } }]);
  assert.equal(visits, 1, "cyclic self-reference visited exactly once");
});

test("ads/rules textMayHaveAdBadge & isAdItem(item, true) skip deep badge walk while keeping explicit ad checks", () => {
  const rules = loadMod("mods/features/ads/rules.js", [
    "textMayHaveAdBadge",
    "isAdItem",
  ]);
  assert.equal(rules.textMayHaveAdBadge('{"tileRenderer":{"contentId":"abc"}}'), false);
  assert.equal(rules.textMayHaveAdBadge('{"style":"BADGE_STYLE_TYPE_AD"}'), true);
  assert.equal(rules.textMayHaveAdBadge('{"adDisclosureBannerViewModel":{}}'), true);

  const deepBadgeTile = {
    tileRenderer: {
      metadata: {
        badges: [{ metadataBadgeRenderer: { style: "BADGE_STYLE_TYPE_AD" } }],
      },
    },
  };
  assert.equal(rules.isAdItem(deepBadgeTile, false), true, "full walk detects nested ad badge");
  assert.equal(rules.isAdItem(deepBadgeTile, true), false, "skipBadgeWalk avoids deep scan");
  assert.equal(
    rules.isAdItem({ tileRenderer: { contentType: "TILE_CONTENT_TYPE_VIDEO_AD" } }, true),
    true,
    "explicit contentType ad still caught when skipBadgeWalk=true",
  );
  assert.equal(rules.isAdItem({ adSlotRenderer: {} }, true), true, "explicit adSlotRenderer still caught");
});

test("adStrip strips pure ad renderers, keeps nav clickTrackingParams, dedupes thumbnails, and skips oversized bodies", () => {
  const adStrip = require(path.join(ROOT, "service", "proxy", "adStrip.js"));
  const payload = {
    contents: [
      { adSlotRenderer: { id: "a1" } },
      {
        tileRenderer: {
          clickTrackingParams: "STRIP_ME",
          navigationEndpoint: {
            clickTrackingParams: "KEEP_ME",
            watchEndpoint: { videoId: "vid1" },
          },
          thumbnails: [
            { url: "https://i.ytimg.com/vi/x/hq.jpg", width: 480, height: 360 },
            { url: "https://i.ytimg.com/vi/x/hq.jpg", width: 480, height: 360 },
          ],
        },
      },
    ],
  };
  const res = adStrip.stripInnertubeAds(JSON.stringify(payload), "/youtubei/v1/browse");
  assert.equal(res.skipped, false);
  assert.equal(res.dedupedThumbnails, 1);
  assert.equal(res.strippedCount, 3);
  const out = JSON.parse(res.text);
  assert.equal(out.contents.length, 1);
  assert.equal(out.contents[0].tileRenderer.clickTrackingParams, undefined);
  assert.equal(out.contents[0].tileRenderer.navigationEndpoint.clickTrackingParams, "KEEP_ME");
  assert.equal(out.contents[0].tileRenderer.thumbnails.length, 1);

  const huge = "x".repeat(adStrip.MAX_BYTES + 10);
  const hugeRes = adStrip.stripInnertubeAds(huge, "/youtubei/v1/browse");
  assert.equal(hugeRes.skipped, true);
});

test("dnsCache deduplicates concurrent misses and isolates explicit IPv6 family lookups", async () => {
  const dnsCache = require(path.join(ROOT, "service", "proxy", "dnsCache.js"));
  let calls = [];
  const lookup = dnsCache.createBoundedLookup({
    isolated: true,
    timeoutMs: 1000,
    ttlMs: 60000,
    lookup: (host, opts, cb) => {
      calls.push({ host, family: opts && opts.family });
      setTimeout(() => {
        if (opts && opts.family === 6) cb(null, "2001:db8::1", 6);
        else cb(null, "93.184.216.34", 4);
      }, 20);
    },
    resolve4: (_host, cb) => cb(new Error("unused")),
  });

  const [r1, r2, r3] = await Promise.all([
    new Promise((res, rej) => lookup("example.test", { family: 4 }, (e, a, f) => (e ? rej(e) : res({ a, f })))),
    new Promise((res, rej) => lookup("example.test", { family: 4 }, (e, a, f) => (e ? rej(e) : res({ a, f })))),
    new Promise((res, rej) => lookup("example.test", { family: 0 }, (e, a, f) => (e ? rej(e) : res({ a, f })))),
  ]);
  assert.deepEqual(r1, { a: "93.184.216.34", f: 4 });
  assert.deepEqual(r2, { a: "93.184.216.34", f: 4 });
  assert.deepEqual(r3, { a: "93.184.216.34", f: 4 });
  assert.equal(calls.length, 1, "3 concurrent lookups shared 1 upstream DNS query");

  const r6 = await new Promise((res, rej) =>
    lookup("example.test", { family: 6 }, (e, a, f) => (e ? rej(e) : res({ a, f }))),
  );
  assert.deepEqual(r6, { a: "2001:db8::1", f: 6 });
  assert.equal(calls.length, 2, "explicit IPv6 lookup did not reuse cached IPv4 address");
});

test("yttvScanner preserves cold-boot 2s TTL and extends to 30s steady TTL after unchanged complete rescan", () => {
  let now = 1000;
  let getterHits = 0;
  const fakeJson = { parse: () => ({}) };
  const fakeResolver = { resolveCommand: () => {} };
  const registry = {};
  Object.defineProperty(registry, "modA", {
    enumerable: true,
    get() {
      getterHits++;
      return { JSON: fakeJson, instance: fakeResolver };
    },
  });
  const scanner = loadMod("mods/shared/yttvScanner.js", ["scanYttv", "resetYttvScannerCache"], {
    window: { _yttv: registry },
    Date: { now: () => now },
  });
  scanner.resetYttvScannerCache();
  const s1 = scanner.scanYttv(false);
  assert.equal(getterHits, 1);

  // Within 2s: cached hit
  now = 2500;
  assert.equal(scanner.scanYttv(false), s1);
  assert.equal(getterHits, 1);

  // Past 2s: key-count check promotes to steady state without re-reading getters
  now = 3500;
  assert.equal(scanner.scanYttv(false), s1);
  assert.equal(getterHits, 1);

  // Within 30s steady window: skips Object.keys/rescan completely
  now = 25000;
  assert.equal(scanner.scanYttv(false), s1);
  assert.equal(getterHits, 1);
});

test("adblock drops wildcard from typed adblock visitor and isolates rare dynamic prefixes", () => {
  const src = fs.readFileSync(path.join(ROOT, "mods", "features", "adblock.js"), "utf8");
  assert.match(src, /var ADBLOCK_TYPED_VISITOR_TYPES = \[[\s\S]*?"paidContentOverlayRenderer",\s*\];/);
  assert.equal(src.includes('name: "adblockDynamicKeys"'), true);
  assert.equal(src.includes('name: "clearAdScanCache"'), true);
});

test("rules and responseAds single-parse text scan caches are cleared cleanly", () => {
  const rules = loadMod("mods/features/ads/rules.js", ["textMayHaveAds", "textMayHaveAdBadge", "clearAdTextScanCache"]);
  const ads = loadMod("mods/features/ads/responseAds.js", ["textMayHaveCommerceClutter", "clearCommerceTextScanCache"]);
  assert.equal(rules.textMayHaveAds('{"contents":[]}'), false);
  assert.equal(rules.textMayHaveAds('{"contents":[]}'), false);
  assert.equal(rules.textMayHaveAdBadge('{"contents":[]}'), false);
  assert.equal(ads.textMayHaveCommerceClutter('{"contents":[]}'), false);
  rules.clearAdTextScanCache();
  ads.clearCommerceTextScanCache();
  assert.equal(rules.textMayHaveAds('{"adSlotRenderer":{}}'), true);
  assert.equal(ads.textMayHaveCommerceClutter('{"productsInVideoOverlayRenderer":{}}'), true);
});

test("nativeCommand caches patched instance+method and avoids rescanning _yttv on repeated dispatches", async () => {
  const native = await import(
    require("node:url").pathToFileURL(path.join(ROOT, "mods", "shared", "nativeCommand.js")).href
  );
  let patchCalls = 0;
  let hostGetterHits = 0;
  let extraGetterHits = 0;
  const inst = { resolveCommand() {} };
  const hostObj = { instance: inst };
  const roots = {};
  Object.defineProperty(roots, "host", {
    enumerable: true,
    get() {
      hostGetterHits++;
      return hostObj;
    },
  });
  Object.defineProperty(roots, "extra", {
    enumerable: true,
    get() {
      extraGetterHits++;
      return { unused: true };
    },
  });
  global.window = { _yttv: roots };
  try {
    native.registerNativeResolverPatcher((i) => {
      patchCalls++;
      if (!i.resolveCommand.__p) {
        const orig = i.resolveCommand;
        const w = function (c, ctx) { return orig.call(this, c, ctx); };
        w.__p = true;
        i.resolveCommand = w;
      }
    });
    assert.equal(patchCalls, 1);
    const extraAfterInit = extraGetterHits;
    native.dispatchNativeCommand({ a: 1 });
    const hostAfterFirst = hostGetterHits;
    native.dispatchNativeCommand({ a: 2 });
    native.hasNativeResolver();
    assert.equal(patchCalls, 1, "patcher not re-invoked for unchanged instance+method");
    assert.equal(extraGetterHits, extraAfterInit, "unrelated _yttv entries never re-read on cached dispatch");
    assert.equal(hostGetterHits - hostAfterFirst, 2, "cached check reads only cachedKey directly");
  } finally {
    native.registerNativeResolverPatcher(null);
    delete global.window;
  }
});
