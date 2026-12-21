// Unit tests for Pass 1 Track 2:
// - mods/core/deviceBudget.js
// - mods/features/adblock.js fast-paths
// - mods/features/creatorHearts.js
// - mods/features/cdnResilience.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("./support/chrome47.cjs");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");
const { loadBundle } = require("./helpers/adblockBundle.cjs");

const ROOT = path.resolve(__dirname, "..");

function loadEs5Module(relPath, globals, exportNames) {
  const source = fs
    .readFileSync(path.join(ROOT, relPath), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  const ctx = chrome47.createContext(globals || {});
  const exportsTrailer =
    "\n;" +
    exportNames
      .map((name) => `globalThis.${name} = typeof ${name} !== "undefined" ? ${name} : undefined;`)
      .join("\n");
  vm.runInContext(source + exportsTrailer, ctx, { filename: relPath });
  return ctx;
}

// ============================================================
// 1. deviceBudget
// ============================================================

test("deviceBudget: classifies lean/balanced/full from deviceMemory", () => {
  const m = loadEs5Module(
    "mods/core/deviceBudget.js",
    { configRead: () => true },
    ["classifyDeviceBudget", "getDeviceBudget", "resetDeviceBudgetCache"]
  );

  const lean = m.classifyDeviceBudget({ deviceMemory: 1 });
  assert.equal(lean.tier, 0);
  assert.equal(lean.name, "lean");
  assert.equal(lean.deArrowCacheMax, 40);
  assert.equal(lean.deArrowConcurrency, 2);
  assert.equal(lean.creatorHeartsCacheMax, 30);
  assert.equal(lean.maxPendingRequests, 2);

  const balanced = m.classifyDeviceBudget({ deviceMemory: 2 });
  assert.equal(balanced.tier, 1);
  assert.equal(balanced.name, "balanced");
  assert.equal(balanced.deArrowCacheMax, 80);
  assert.equal(balanced.deArrowConcurrency, 3);
  assert.equal(balanced.creatorHeartsCacheMax, 60);
  assert.equal(balanced.maxPendingRequests, 4);

  const full = m.classifyDeviceBudget({ deviceMemory: 4 });
  assert.equal(full.tier, 2);
  assert.equal(full.name, "full");
  assert.equal(full.deArrowCacheMax, 160);
  assert.equal(full.deArrowConcurrency, 4);
  assert.equal(full.creatorHeartsCacheMax, 120);
  assert.equal(full.maxPendingRequests, 6);
});

test("deviceBudget: classifies from jsHeapSizeLimit and Tizen UA and takes lowest tier", () => {
  const m = loadEs5Module(
    "mods/core/deviceBudget.js",
    { configRead: () => true },
    ["classifyDeviceBudget"]
  );

  const heapLean = m.classifyDeviceBudget({ jsHeapSizeLimit: 128 * 1048576 });
  assert.equal(heapLean.name, "lean");

  const heapBalanced = m.classifyDeviceBudget({ jsHeapSizeLimit: 256 * 1048576 });
  assert.equal(heapBalanced.name, "balanced");

  const tizen4 = m.classifyDeviceBudget({ userAgent: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.36" });
  assert.equal(tizen4.name, "lean");

  const tizen5 = m.classifyDeviceBudget({ userAgent: "Mozilla/5.0 (SMART-TV; LINUX; Tizen/5.5) AppleWebKit/537.36" });
  assert.equal(tizen5.name, "balanced");

  const tizen7 = m.classifyDeviceBudget({ userAgent: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36" });
  assert.equal(tizen7.name, "full");

  // Most conservative (lowest) tier wins when signals disagree
  const mixed = m.classifyDeviceBudget({
    deviceMemory: 4,
    jsHeapSizeLimit: 512 * 1048576,
    userAgent: "Tizen 4.0",
  });
  assert.equal(mixed.tier, 0);
  assert.equal(mixed.name, "lean");

  // Missing signals default to full
  const absent = m.classifyDeviceBudget({});
  assert.equal(absent.tier, 2);
  assert.equal(absent.name, "full");
});

test("deviceBudget: getDeviceBudget respects enableDeviceBudget=false and caches", () => {
  let enabled = false;
  const nav = { deviceMemory: 1, userAgent: "Tizen 4.0" };
  const m = loadEs5Module(
    "mods/core/deviceBudget.js",
    {
      configRead: (k) => (k === "enableDeviceBudget" ? enabled : undefined),
      navigator: nav,
    },
    ["getDeviceBudget", "resetDeviceBudgetCache"]
  );

  assert.equal(m.getDeviceBudget().name, "full");

  enabled = true;
  m.resetDeviceBudgetCache();
  const b1 = m.getDeviceBudget();
  assert.equal(b1.name, "lean");

  // Mutating navigator after caching returns cached value until reset
  nav.deviceMemory = 8;
  nav.userAgent = "Tizen 8.0";
  assert.equal(m.getDeviceBudget().name, "lean");

  m.resetDeviceBudgetCache();
  assert.equal(m.getDeviceBudget().name, "full");
});

// ============================================================
// 2. adblock fast-paths
// ============================================================

test("adblock: isInnertubePayload identifies InnerTube objects quickly", () => {
  const { ctx } = loadBundle({ enableAdBlock: true });
  assert.equal(ctx.isInnertubePayload(null), false);
  assert.equal(ctx.isInnertubePayload("hello"), false);
  assert.equal(ctx.isInnertubePayload([]), false);
  assert.equal(ctx.isInnertubePayload({ foo: "bar" }), false);
  assert.equal(ctx.isInnertubePayload({ contents: {} }), true);
  assert.equal(ctx.isInnertubePayload({ streamingData: {} }), true);
  assert.equal(ctx.isInnertubePayload({ playabilityStatus: { status: "OK" } }), true);
  assert.equal(ctx.isInnertubePayload({ continuationContents: {} }), true);
});

test("adblock: WeakSet dedup skips already-cleaned objects and sets isInlinePlaybackNoAd in-place", () => {
  const { filters, ctx } = loadBundle({ enableAdBlock: true, enableShorts: true });
  const filter = filters[0];

  const payload = {
    playabilityStatus: { status: "OK" },
    adPlacements: [{ adPlacementRenderer: {} }],
  };
  filter(payload);
  assert.equal(payload.isInlinePlaybackNoAd, true, "sets isInlinePlaybackNoAd in place");
  assert.equal(ctx.isPayloadCleaned(payload), true, "marks payload cleaned");
  assert.equal(payload.adPlacements.length, 0);

  // Mutating after marking cleaned should be skipped by O(1) dedup on second pass
  payload.adPlacements = [{ adPlacementRenderer: {} }];
  filter(payload);
  assert.equal(payload.adPlacements.length, 1, "second pass skipped due to WeakSet dedup");

  // Resetting cache allows cleaning again
  ctx.resetAdblockCleanedCache();
  filter(payload);
  assert.equal(payload.adPlacements.length, 0);
});

test("adblock: URL-gated Response.prototype.json fast-path skips non-InnerTube URLs", async () => {
  const { ctx } = loadBundle({ enableAdBlock: true });
  assert.equal(ctx.isInnertubeUrl("https://www.youtube.com/youtubei/v1/player?prettyPrint=false"), true);
  assert.equal(ctx.isInnertubeUrl("/youtubei/v1/browse"), true);
  assert.equal(ctx.isInnertubeUrl("https://sponsor.ajay.app/api/branding"), false);
  assert.equal(ctx.isInnertubeUrl(""), false);

  function FakeResponse(url, data) {
    this.url = url;
    this._data = data;
  }
  FakeResponse.prototype.json = function () {
    return Promise.resolve(this._data);
  };

  let filterCalls = 0;
  const installed = ctx.installResponseJsonFastPath(
    { Response: FakeResponse },
    (obj) => {
      filterCalls += 1;
      obj._filtered = true;
    }
  );
  assert.equal(installed, true);

  const nonItResp = new FakeResponse("https://example.com/data.json", { contents: {} });
  const r1 = await nonItResp.json();
  assert.equal(filterCalls, 0, "non-InnerTube URL bypassed filter completely");
  assert.equal(r1._filtered, undefined);

  const itResp = new FakeResponse("https://www.youtube.com/youtubei/v1/next", { contents: {} });
  const r2 = await itResp.json();
  assert.equal(filterCalls, 1, "InnerTube URL ran filter");
  assert.equal(r2._filtered, true);
});

// ============================================================
// 3. creatorHearts
// ============================================================

test("creatorHearts: extractHeartedComments extracts entity mutations and commentRenderers", () => {
  const m = loadEs5Module(
    "mods/features/creatorHearts.js",
    {
      configRead: () => true,
      getDeviceBudget: () => ({ creatorHeartsCacheMax: 30 }),
    },
    ["extractHeartedComments", "annotateCommentNode", "initCreatorHearts", "destroyCreatorHearts"]
  );

  const webResp = {
    frameworkUpdates: {
      entityBatchUpdate: {
        mutations: [
          {
            entityKey: "tb1",
            payload: {
              engagementToolbarStateEntityPayload: {
                key: "tb1",
                heartState: "TOOLBAR_HEART_STATE_HEARTED",
                heartActiveTooltip: "Loved by @Channel",
              },
            },
          },
          {
            payload: {
              commentViewModel: {
                commentId: "UgxHearted1",
                toolbarStateKey: "tb1",
              },
            },
          },
          {
            payload: {
              commentEntityPayload: {
                properties: { commentId: "UgxHearted2" },
                toolbar: {
                  heartState: "TOOLBAR_HEART_STATE_HEARTED",
                  // No tooltip -> should fallback to "Liked by creator"
                },
              },
            },
          },
          {
            payload: {
              commentEntityPayload: {
                properties: { commentId: "UgxNotHearted" },
                toolbar: { heartState: "TOOLBAR_HEART_STATE_UNHEARTED" },
              },
            },
          },
        ],
      },
    },
    continuationContents: {
      itemSectionContinuation: {
        contents: [
          {
            commentThreadRenderer: {
              comment: {
                commentRenderer: {
                  commentId: "UgxRendererHeart",
                  toolbar: {
                    heartState: "TOOLBAR_HEART_STATE_HEARTED",
                    heartActiveTooltip: "Hearted by Creator",
                  },
                },
              },
            },
          },
        ],
      },
    },
  };

  const hearts = m.extractHeartedComments(webResp);
  assert.equal(hearts.UgxHearted1, "Loved by @Channel");
  assert.equal(hearts.UgxHearted2, "Liked by creator");
  assert.equal(hearts.UgxRendererHeart, "Hearted by Creator");
  assert.equal(hearts.UgxNotHearted, undefined);
});

test("creatorHearts: annotateCommentNode appends cleanly without duplicating", () => {
  const m = loadEs5Module(
    "mods/features/creatorHearts.js",
    {
      configRead: () => true,
      getDeviceBudget: () => ({ creatorHeartsCacheMax: 30 }),
    },
    ["annotateCommentNode"]
  );

  // InnerTube commentRenderer (simpleText)
  const cr = { commentId: "c1", publishedTimeText: { simpleText: "2 days ago" } };
  assert.equal(m.annotateCommentNode(cr, "Liked by creator"), true);
  assert.equal(cr.publishedTimeText.simpleText, "2 days ago · ❤ Liked by creator");
  assert.equal(m.annotateCommentNode(cr, "Liked by creator"), false, "no duplicate");

  // InnerTube commentRenderer (runs)
  const crRuns = { commentId: "c2", publishedTimeText: { runs: [{ text: "5 hours ago" }] } };
  assert.equal(m.annotateCommentNode(crRuns, "Loved by @Dev"), true);
  assert.equal(crRuns.publishedTimeText.runs.length, 2);
  assert.equal(crRuns.publishedTimeText.runs[1].text, " · ❤ Loved by @Dev");
  assert.equal(m.annotateCommentNode(crRuns, "Loved by @Dev"), false);

  // Rendered DOM comment element
  const attrs = {};
  const timeEl = { textContent: "1 week ago" };
  const domEl = {
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => { attrs[k] = v; },
    querySelector: () => timeEl,
  };
  assert.equal(m.annotateCommentNode(domEl, "Liked by creator"), true);
  assert.equal(timeEl.textContent, "1 week ago · ❤ Liked by creator");
  assert.equal(m.annotateCommentNode(domEl, "Liked by creator"), false, "no duplicate on DOM");
});

// ============================================================
// 4. cdnResilience
// ============================================================

function makeMemoryStorage() {
  const store = {};
  return {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
    _raw: store,
  };
}

test("cdnResilience: 2-strike gate requires distinct requestId within 600000ms", () => {
  const ls = makeMemoryStorage();
  const m = loadEs5Module(
    "mods/features/cdnResilience.js",
    { configRead: () => true, localStorage: ls },
    ["recordCdnFailure", "isHostBlacklisted", "getCdnResilienceStats"]
  );

  const host = "rr1---sn-h557snl6.googlevideo.com";
  // Strike 1
  assert.equal(m.recordCdnFailure(host, { now: 1000, requestId: "req-a" }), false);
  assert.equal(m.isHostBlacklisted(host), false);

  // Duplicate requestId does NOT promote
  assert.equal(m.recordCdnFailure(host, { now: 2000, requestId: "req-a" }), false);
  assert.equal(m.isHostBlacklisted(host), false);

  // Strike outside 10-min window resets the window
  assert.equal(m.recordCdnFailure(host, { now: 700000, requestId: "req-b" }), false);
  assert.equal(m.isHostBlacklisted(host), false);

  // Distinct requestId within 600000ms promotes to blacklisted & persists
  assert.equal(m.recordCdnFailure(host, { now: 750000, requestId: "req-c" }), true);
  assert.equal(m.isHostBlacklisted(host), true);

  const persisted = JSON.parse(ls.getItem("tt-problem-cdns-v1"));
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].host, host);
});

test("cdnResilience: enforces 50-host cap pruned oldest-first", () => {
  const ls = makeMemoryStorage();
  const m = loadEs5Module(
    "mods/features/cdnResilience.js",
    { configRead: () => true, localStorage: ls },
    ["recordCdnFailure", "isHostBlacklisted", "getCdnResilienceStats"]
  );

  for (let i = 1; i <= 55; i++) {
    const h = `rr1---sn-test${i}.googlevideo.com`;
    m.recordCdnFailure(h, { now: 1000 + i * 10, requestId: `r1-${i}` });
    m.recordCdnFailure(h, { now: 1001 + i * 10, requestId: `r2-${i}` });
  }

  assert.equal(m.getCdnResilienceStats().blacklistedCount, 50);
  assert.equal(m.isHostBlacklisted("rr1---sn-test1.googlevideo.com"), false, "oldest evicted");
  assert.equal(m.isHostBlacklisted("rr1---sn-test5.googlevideo.com"), false, "5th oldest evicted");
  assert.equal(m.isHostBlacklisted("rr1---sn-test6.googlevideo.com"), true, "6th kept");
  assert.equal(m.isHostBlacklisted("rr1---sn-test55.googlevideo.com"), true, "newest kept");
});

test("cdnResilience: mn/fvip/fallback_count rewrite, 5-min hostPins, auto-unpin on fallback fail", () => {
  const ls = makeMemoryStorage();
  const m = loadEs5Module(
    "mods/features/cdnResilience.js",
    { configRead: () => true, localStorage: ls },
    ["rewriteFallbackUrl", "recordCdnFailure", "getCdnResilienceStats"]
  );

  const origUrl =
    "https://rr1---sn-h557snl6.googlevideo.com/videoplayback?id=abc&mn=sn-h557snl6,sn-bom-cvhs&fvip=1&expire=99999";
  const rewritten = m.rewriteFallbackUrl(origUrl, { now: 10000 });
  assert.ok(rewritten.indexOf("https://rr1---sn-bom-cvhs.googlevideo.com/videoplayback?") === 0);
  assert.ok(rewritten.indexOf("fvip=2") !== -1);
  assert.ok(rewritten.indexOf("fallback_count=1") !== -1);

  const stats = m.getCdnResilienceStats(10000);
  assert.equal(stats.fallbackCount, 1);
  assert.equal(stats.pinnedCount, 1);
  assert.equal(stats.lastFallbackHost, "rr1---sn-bom-cvhs.googlevideo.com");
  assert.equal(stats.lastPopCode, "BOM");

  // Auto-unpin when fallback host itself fails
  m.recordCdnFailure("rr1---sn-bom-cvhs.googlevideo.com", { now: 20000, requestId: "fb-1" });
  assert.equal(m.getCdnResilienceStats(20000).pinnedCount, 0, "fallback failure unpins host");
});

test("cdnResilience: cdnCode extracts 3-letter POP code", () => {
  const m = loadEs5Module(
    "mods/features/cdnResilience.js",
    { configRead: () => true },
    ["cdnCode"]
  );

  assert.equal(m.cdnCode("rr3---sn-bom50n-cvhe.googlevideo.com"), "BOM");
  assert.equal(m.cdnCode("https://rr2---sn-npoe7n7s.googlevideo.com/videoplayback"), "NPO");
  assert.equal(m.cdnCode("rr1---sn-del123.googlevideo.com"), "DEL");
  assert.equal(m.cdnCode("example.com"), "");
  assert.equal(m.cdnCode(""), "");
});
