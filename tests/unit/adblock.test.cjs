"use strict";

// --- Merged from adblock-filters.test.cjs ---
{
// Runs the real mods/features/adblock.js response filter against synthetic
// YouTube payloads. The filter is captured from the response pipeline stub.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadBundle } = require("../helpers/adblockBundle.cjs");

function loadFilter(settings) {
  return loadBundle(settings).filters[0];
}

const tile = (id) => ({ tileRenderer: { contentId: id } });

test("ad slots inside horizontal lists are removed on every response path, not only browse", () => {
  const filter = loadFilter({ enableAdBlock: true, enableShorts: true });
  const json = {
    contents: {
      sectionListRenderer: {
        contents: [
          {
            shelfRenderer: {
              content: { horizontalListRenderer: { items: [{ adSlotRenderer: {} }, tile("a")] } },
            },
          },
        ],
      },
    },
  };
  filter(json);
  const items =
    json.contents.sectionListRenderer.contents[0].shelfRenderer.content.horizontalListRenderer
      .items;
  assert.deepEqual(
    items.map((i) => Object.keys(i)[0]),
    ["tileRenderer"],
    "search-style ad slot removed",
  );
});

test("premium upsell shelves (hideLogo) and promo shelves are removed", () => {
  const filter = loadFilter({ enableAdBlock: true, enableShorts: true });
  const json = {
    contents: {
      sectionListRenderer: {
        contents: [
          {
            shelfRenderer: {
              tvhtml5Metadata: { hideLogo: true },
              content: { horizontalListRenderer: { items: [tile("u")] } },
            },
          },
          { promoShelfRenderer: {} },
          { shelfRenderer: { content: { horizontalListRenderer: { items: [tile("keep")] } } } },
        ],
      },
    },
  };
  filter(json);
  const shelves = json.contents.sectionListRenderer.contents;
  assert.equal(shelves.length, 1, `remaining shelves: ${shelves.length}`);
  assert.ok(shelves[0].shelfRenderer, "the normal shelf survives");
});

test("with ad blocking off, ad slots and upsell shelves are kept", () => {
  const filter = loadFilter({ enableAdBlock: false, enableShorts: true });
  const json = {
    contents: {
      sectionListRenderer: {
        contents: [
          {
            shelfRenderer: {
              tvhtml5Metadata: { hideLogo: true },
              content: { horizontalListRenderer: { items: [{ adSlotRenderer: {} }] } },
            },
          },
        ],
      },
    },
  };
  filter(json);
  const shelf = json.contents.sectionListRenderer.contents[0].shelfRenderer;
  assert.equal(shelf.content.horizontalListRenderer.items.length, 1);
});
}

// --- Merged from adblock-modules.test.cjs ---
{
// Tests for the modular ad filters: banner, player tracking, optional shelves,
// empty-shelf cleanup, bounded fallback, telemetry hooks, circuit breaker,
// text pre-scan, and the recommendation-safety rules.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadBundle } = require("../helpers/adblockBundle.cjs");

const BASE = {
  enableAdBlock: true,
  enableShorts: true,
  enableSigninReminder: false,
  enablePaidPromotionOverlay: false,
  enableHideEndScreenCards: false,
  enableYouThereRenderer: true,
  enableSponsorBlockHighlight: false,
  sponsorBlockManualSkips: [],
  videoPreferredCodec: "any",
  sortSubscriptionsByAlphabet: false,
  blockPlayerAdTracking: true,
  blockAdTelemetry: true,
  blockViewStatsTelemetry: false,
  removeLiveVideos: false,
  removeTopLiveGames: false,
  removeMostRelevant: false,
};

const tile = (id) => ({ tileRenderer: { contentId: id } });
const shelf = (title, items) => ({
  shelfRenderer: { title: { runs: [{ text: title }] }, content: { horizontalListRenderer: { items } } },
});
const browse = (contents) => ({
  contents: {
    tvBrowseRenderer: {
      content: { tvSurfaceContentRenderer: { content: { sectionListRenderer: { contents } } } },
    },
  },
});
const titlesOf = (json) =>
  json.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents.map(
    (s) => (s.shelfRenderer ? s.shelfRenderer.title.runs[0].text : Object.keys(s)[0]),
  );
const browseContents = (json) =>
  json.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents;

function run(settings, json, text) {
  const { filters } = loadBundle(Object.assign({}, BASE, settings));
  filters[0](json, text);
  return json;
}

test("full-width home banner (tvMastheadRenderer) is removed; recommendation shelves stay", () => {
  const json = browse([
    { tvMastheadRenderer: { title: "banner" } },
    shelf("Recommended", [tile("a")]),
    shelf("Recommended live", [tile("b")]),
  ]);
  run({ removeLiveVideos: true, removeTopLiveGames: true, removeMostRelevant: true }, json);
  assert.deepEqual(titlesOf(json), ["Recommended", "Recommended live"]);
});

test("optional shelves are removed only when their own toggle is on", () => {
  const liveJson = browse([shelf("Live", [tile("1")]), shelf("Live now", [tile("2")])]);
  run({ removeLiveVideos: true }, liveJson);
  assert.deepEqual(titlesOf(liveJson), []);

  const topJson = browse([shelf("Top live games", [tile("3")]), shelf("Live", [tile("4")])]);
  run({ removeTopLiveGames: true }, topJson);
  assert.deepEqual(titlesOf(topJson), ["Live"]);

  const relJson = browse([shelf("Most relevant", [tile("5")])]);
  run({ removeMostRelevant: true }, relJson);
  assert.deepEqual(titlesOf(relJson), []);

  const offJson = browse([shelf("Live", [tile("6")]), shelf("Most relevant", [tile("7")])]);
  run({}, offJson);
  assert.deepEqual(titlesOf(offJson), ["Live", "Most relevant"]);
});

test("a recommendation shelf is never removed by the optional toggles", () => {
  const json = browse([shelf("Live recommendations", [tile("r")]), shelf("Most relevant recommended", [tile("s")])]);
  run({ removeLiveVideos: true, removeMostRelevant: true }, json);
  assert.deepEqual(titlesOf(json), ["Live recommendations", "Most relevant recommended"]);
});

test("a shelf emptied by our ad filter is removed, but an already-empty shelf is left alone", () => {
  const json = browse([
    shelf("Only ad", [{ adSlotRenderer: {} }]),
    shelf("Already empty", []),
    shelf("Keeps content", [{ adSlotRenderer: {} }, tile("x")]),
  ]);
  run({}, json);
  assert.deepEqual(titlesOf(json), ["Already empty", "Keeps content"]);
});

test("a shelf emptied by hiding watched videos is removed, with and without the ad filter", () => {
  for (const enableAdBlock of [true, false]) {
    const json = browse([
      shelf("All watched", [tile("watched1"), tile("watched2")]),
      shelf("One left", [tile("watched3"), tile("new")]),
      shelf("Already empty", []),
      shelf("Ad and watched", [{ adSlotRenderer: {} }, tile("watched4")]),
    ]);
    const { filters, ctx } = loadBundle(Object.assign({}, BASE, { enableAdBlock }));
    ctx.hideVideo = (items) =>
      items.filter((item) => !item.tileRenderer || !item.tileRenderer.contentId.startsWith("watched"));
    filters[0](json);
    assert.deepEqual(
      titlesOf(json),
      enableAdBlock ? ["One left", "Already empty"] : ["One left", "Already empty", "Ad and watched"],
    );
    assert.equal(browseContents(json)[0].shelfRenderer.content.horizontalListRenderer.items.length, 1);
  }
});

test("a row of Shorts sent as plain videos is recognised by the icon in its heading", () => {
  // Shape of the Subscriptions page on a Tizen 5.5 TV: no row type, no mark on the tiles.
  const icon = { iconType: "YOUTUBE_SHORTS_FILL_24" };
  const heading = (i) => ({
    shelfHeaderRenderer: { avatarLockup: { avatarLockupRenderer: { title: { runs: [{ text: "Shorts" }] }, icon: i } } },
  });
  const row = (title, extra) => {
    const s = shelf(title, [tile("a"), tile("b")]);
    Object.assign(s.shelfRenderer, extra);
    return s;
  };
  const make = () =>
    browse([
      row("both icons", { icon, headerRenderer: heading(icon) }),
      row("row icon", { icon }),
      row("heading icon", { headerRenderer: heading(icon) }),
      row("Shorts and socks", { icon: { iconType: "SUBSCRIPTIONS" } }),
      row("no icon", { headerRenderer: heading(undefined) }),
    ]);
  assert.deepEqual(titlesOf(run({ enableShorts: false }, make())), ["Shorts and socks", "no icon"]);
  assert.equal(titlesOf(run({ enableShorts: true }, make())).length, 5);
});

test("the first rows of a channel tab on Subscriptions are cleaned like those of a page", () => {
  const shorts = () => {
    const s = shelf("Shorts", [tile("s1")]);
    s.shelfRenderer.icon = { iconType: "YOUTUBE_SHORTS_FILL_24" };
    return s;
  };
  const clean = (contents) => {
    const list = { contents, continuations: [{ nextContinuationData: { continuation: "next" } }] };
    const { filters, ctx } = loadBundle(Object.assign({}, BASE, { enableShorts: false }));
    ctx.hideVideo = (items) => items.filter((item) => !item.tileRenderer.contentId.startsWith("watched"));
    filters[0]({ continuationContents: { tvSurfaceContentContinuation: { content: { sectionListRenderer: list } } } });
    assert.equal(list.continuations.length, 1, "YouTube can still load more");
    return list.contents.map((s) => s.shelfRenderer.title.runs[0].text);
  };
  assert.deepEqual(
    clean([shelf("All watched", [tile("watched1")]), shorts(), shelf("One left", [tile("watched2"), tile("new")])]),
    ["One left"],
  );
  assert.deepEqual(clean([shelf("All watched", [tile("watched1")]), shorts()]), []);
});

test("a channel tab with a grid instead of rows is left alone", () => {
  const json = { continuationContents: { tvSurfaceContentContinuation: { content: { gridRenderer: { items: [tile("a")] } } } } };
  run({ enableShorts: false }, json);
  assert.equal(json.continuationContents.tvSurfaceContentContinuation.content.gridRenderer.items.length, 1);
});

test("player ad tracking (attestation, adBreakHeartbeatParams) is stripped, including nested playerResponse", () => {
  const make = () => ({
    attestation: { a: 1 },
    adBreakHeartbeatParams: "x",
    streamingData: {},
    playerResponse: { attestation: { b: 2 }, adBreakHeartbeatParams: "y", videoDetails: {} },
  });
  const on = run({}, make());
  assert.equal("attestation" in on, true);
  assert.equal("adBreakHeartbeatParams" in on, false);
  assert.equal("attestation" in on.playerResponse, true);
  assert.equal("adBreakHeartbeatParams" in on.playerResponse, false);
  assert.ok(on.playerResponse.videoDetails, "other player fields kept");

  const off = run({ blockPlayerAdTracking: false }, make());
  assert.ok("attestation" in off);
  assert.ok("attestation" in off.playerResponse);
});

test("text pre-scan: responses without ad markers are judged ad-free; unknown text is scanned", () => {
  const { ctx } = loadBundle(BASE);
  assert.equal(ctx.textMayHaveAds('{"contents":{"plain":"hello"}}'), false);
  assert.equal(ctx.textMayHaveAds('{"adSlotRenderer":{}}'), true);
  assert.equal(ctx.textMayHaveAds(undefined), true);
});

test("bounded fallback finds an ad key at depth 8 and ignores depth 9", () => {
  const { ctx } = loadBundle(BASE);
  const root = {};
  let node = root;
  for (let i = 0; i < 8; i++) {
    node.c = {};
    node = node.c;
  }
  node.playerAds = true; // depth 8: searched
  node.c = { playerAds: true }; // depth 9: beyond the limit
  const result = ctx.boundedAdSearch(root, { player: false });
  assert.equal(node.playerAds.length, 0);
  assert.equal(node.c.playerAds, true);
  assert.equal(result.removed, 1);
});

test("bounded fallback stops at the node cap and reports truncation", () => {
  const { ctx } = loadBundle(BASE);
  const list = [];
  for (let i = 0; i < 3000; i++) list.push({ adSlots: [1] });
  const root = { list };
  const result = ctx.boundedAdSearch(root, { player: false });
  assert.equal(result.truncated, true);
  assert.ok(result.removed < 3000, "not every item is reached under the cap");
});

test("bounded fallback removes only exact ad keys, never content items", () => {
  const { ctx } = loadBundle(BASE);
  const root = { list: [tile("keep"), { adSlotRenderer: {} }, { tileRenderer: { contentId: "keep2" } }] };
  ctx.boundedAdSearch(root, { player: false });
  assert.deepEqual(root.list.map((i) => Object.keys(i)[0]), ["tileRenderer", "tileRenderer"]);
});

test("large response: fallback runs after known paths and keeps recommendations", () => {
  const padding = "x".repeat(11000);
  const json = browse([
    { tvMastheadRenderer: {} },
    shelf("Recommended", [tile("a"), { adSlotRenderer: {} }]),
    { promoShelfRenderer: { pad: padding } },
  ]);
  const text = JSON.stringify(json) + padding;
  const { filters, window } = loadBundle(BASE);
  filters[0](json, text);
  assert.deepEqual(titlesOf(json), ["Recommended"]);
  assert.equal(json.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents[0].shelfRenderer.content.horizontalListRenderer.items.length, 1);
  assert.ok(window.__AXOTUBE__.adblockStats.bannerRemoved >= 1);
});

test("telemetry rules: ad tracking on by default, view stats blocks qoe/atr only, watch-history never blocked", () => {
  const { ctx } = loadBundle(BASE);
  const on = { ads: true, viewStats: false };
  const allOn = { ads: true, viewStats: true, eventLogging: true };
  assert.equal(ctx.shouldBlockRequestUrl("https://x/pagead/conversion", on), true);
  assert.equal(ctx.shouldBlockRequestUrl("https://x/eligibility_check", on), true);
  assert.equal(ctx.shouldBlockRequestUrl("https://x/ptracking?a=1", allOn), false);
  assert.equal(ctx.shouldBlockRequestUrl("https://x/api/stats/watchtime", allOn), false);
  assert.equal(ctx.shouldBlockRequestUrl("https://x/api/stats/playback", allOn), false);
  assert.equal(ctx.shouldBlockRequestUrl("https://x/api/stats/qoe", on), false);
  assert.equal(ctx.shouldBlockRequestUrl("https://x/api/stats/qoe", allOn), true);
  assert.equal(ctx.shouldBlockRequestUrl("https://x/api/stats/atr", allOn), false);
  assert.equal(ctx.shouldBlockRequestUrl("https://x/youtubei/v1/log_event", { ads: true, viewStats: true }), false);
  assert.equal(ctx.shouldBlockRequestUrl("https://x/youtubei/v1/log_event", allOn), true);
  assert.equal(ctx.shouldBlockRequestUrl("https://x/pagead/x", { ads: false, viewStats: true }), false);
});

test("ad tracking and ad telemetry are decoupled from enableAdBlock via blockPlayerAdTracking and blockAdTelemetry", () => {
  const make = () => ({ attestation: { a: 1 }, adBreakHeartbeatParams: "x", playerResponse: { videoDetails: {} } });

  // With enableAdBlock: false, default blockPlayerAdTracking (not false) still strips player tracking.
  const { filters: filtersBlocked } = loadBundle({ ...BASE, enableAdBlock: false, blockPlayerAdTracking: true });
  const rBlocked = make();
  filtersBlocked[0](rBlocked, JSON.stringify(rBlocked) + "adSlot");
  assert.ok(!("adBreakHeartbeatParams" in rBlocked) && ("attestation" in rBlocked), "player tracking stripped when blockPlayerAdTracking is true while preserving attestation");

  // Explicitly setting blockPlayerAdTracking: false preserves player tracking.
  const { filters: filtersAllowed } = loadBundle({ ...BASE, enableAdBlock: false, blockPlayerAdTracking: false });
  const rAllowed = make();
  filtersAllowed[0](rAllowed, JSON.stringify(rAllowed) + "adSlot");
  assert.ok("adBreakHeartbeatParams" in rAllowed && "attestation" in rAllowed, "player tracking kept when blockPlayerAdTracking is false");

  const callsBlocked = [];
  function FakeXHR1() {}
  FakeXHR1.prototype.open = function (method, url) {
    callsBlocked.push(url);
  };
  const win1 = { XMLHttpRequest: FakeXHR1, fetch: () => Promise.resolve("ok") };
  const { ctx: ctx1 } = loadBundle({ ...BASE, enableAdBlock: false, blockAdTelemetry: true });
  ctx1.installTelemetryHooks(win1);
  new win1.XMLHttpRequest().open("POST", "https://x/pagead/y", true);
  assert.deepEqual(callsBlocked, ["data:application/json,{}"], "pagead blocked when blockAdTelemetry is true even if enableAdBlock is false");

  const callsAllowed = [];
  function FakeXHR2() {}
  FakeXHR2.prototype.open = function (method, url) {
    callsAllowed.push(url);
  };
  const win2 = { XMLHttpRequest: FakeXHR2, fetch: () => Promise.resolve("ok") };
  const { ctx: ctx2 } = loadBundle({ ...BASE, enableAdBlock: false, blockAdTelemetry: false });
  ctx2.installTelemetryHooks(win2);
  new win2.XMLHttpRequest().open("POST", "https://x/pagead/y", true);
  assert.deepEqual(callsAllowed, ["https://x/pagead/y"], "pagead passes when blockAdTelemetry is false");
});

test("telemetry hooks: XHR rewritten to a blank JSON document, fetch and beacon blocked, others pass", () => {
  const calls = [];
  function FakeXHR() {}
  FakeXHR.prototype.open = function (method, url) {
    calls.push(["xhr", method, url]);
  };
  const win = {
    XMLHttpRequest: FakeXHR,
    fetch: (input) => {
      calls.push(["fetch", input]);
      return Promise.resolve("ok");
    },
    navigator: {
      sendBeacon: (url) => {
        calls.push(["beacon", url]);
        return true;
      },
    },
  };
  const { ctx } = loadBundle(BASE);
  ctx.installTelemetryHooks(win);

  new win.XMLHttpRequest().open("POST", "https://x/pagead/y", true);
  new win.XMLHttpRequest().open("POST", "https://x/youtubei/v1/log_event", true);
  win.fetch("https://x/eligibility_check?q");
  win.fetch("https://x/ptracking?q");
  win.fetch("https://x/youtubei/v1/next");
  assert.equal(win.navigator.sendBeacon("https://x/pagead/z"), true);

  assert.deepEqual(calls[0], ["xhr", "GET", "data:application/json,{}"]);
  assert.deepEqual(calls[1], ["xhr", "POST", "https://x/youtubei/v1/log_event"]);
  assert.deepEqual(calls[2], ["fetch", "data:application/json,{}"]);
  assert.deepEqual(calls[3], ["fetch", "https://x/ptracking?q"]);
  assert.deepEqual(calls[4], ["fetch", "https://x/youtubei/v1/next"]);
  assert.equal(calls.length, 5, "beacon to a blocked URL is not sent");
});

test("circuit breaker: a filter section is disabled after 5 errors, with one warning", () => {
  const { ctx } = loadBundle(BASE);
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (msg) => warnings.push(msg);
  try {
    let calls = 0;
    for (let i = 0; i < 9; i++) {
      ctx.runGuarded("test-section", () => {
        calls++;
        throw new Error("boom");
      });
    }
    assert.equal(calls, 5, "the section runs until the breaker opens");
    assert.equal(warnings.length, 1);
  } finally {
    console.warn = originalWarn;
  }
});

test("playback stringify fix sets the no-ad flag only during the call and restores the caller's object", () => {
  const { window } = loadBundle(BASE);
  const ctxObj = { playbackContext: { contentPlaybackContext: {} } };
  const out = window.JSON.stringify(ctxObj);
  assert.ok(out.indexOf('"isInlinePlaybackNoAd":true') !== -1);
  assert.equal(
    Object.prototype.hasOwnProperty.call(ctxObj.playbackContext.contentPlaybackContext, "isInlinePlaybackNoAd"),
    false,
  );
});

test("stats counters record what was removed", () => {
  const json = browse([shelf("Only ad", [{ adSlotRenderer: {} }])]);
  const { filters, window } = loadBundle(BASE);
  filters[0](json);
  assert.equal(window.__AXOTUBE__.adblockStats.emptyShelfRemoved, 1);
});

test("playback stringify fix skips attestationRequest, captionsRequested, and settingItemIds payloads", () => {
  const { window } = loadBundle(BASE);
  const att = { attestationRequest: { challenge: "abc" }, playbackContext: { contentPlaybackContext: {} } };
  const cap = { captionsRequested: true, playbackContext: { contentPlaybackContext: {} } };
  const set = { settingItemIds: ["a"], playbackContext: { contentPlaybackContext: {} } };
  assert.equal(window.JSON.stringify(att).indexOf("isInlinePlaybackNoAd"), -1);
  assert.equal(window.JSON.stringify(cap).indexOf("isInlinePlaybackNoAd"), -1);
  assert.equal(window.JSON.stringify(set).indexOf("isInlinePlaybackNoAd"), -1);
});

test("ads log: one line with everything removed, and none while the category is off", async () => {
  const video = () => ({ videoDetails: { videoId: "a" }, adPlacements: [{}, {}], playerAds: [{}], adSlots: [] });
  const logged = async (categories) => {
    const lines = [];
    const { filters, ctx } = loadBundle(Object.assign({}, BASE, { enableDebugLogs: true, logCategories: categories }));
    ctx.console = { log: (...a) => lines.push(a.join(" ")), warn() {}, error() {} };
    filters[0](video(), JSON.stringify(video()));
    await new Promise((resolve) => setTimeout(resolve, 600));
    return lines;
  };
  assert.deepEqual(await logged(["ads"]), ["[AxoTube:ads] videoAdsRemoved=3"]);
  assert.deepEqual(await logged(["playback"]), []);
});

test("ad slots of a normal video are not skipped as ads inside the stream; real ad ranges still are", () => {
  // Slots as in a two hour video on a TV: each one lasts until the next. YouTube shows
  // "USDAI" in the player stats of normal videos too.
  const slot = (start, end) => ({
    adPlacementRenderer: {
      config: { adPlacementConfig: { adTimeOffset: { offsetStartMilliseconds: String(start), offsetEndMilliseconds: String(end) } } },
    },
  });
  const { ctx } = loadBundle(Object.assign({}, BASE));
  const state = (videoId, time) =>
    ctx.detectSsaiAdState(
      {
        getStatsForNerds: () => ({ debug_info: "USDAI, SABR, vd:gp, s:8" }),
        getVideoData: () => ({ video_id: videoId }),
        getCurrentTime: () => time,
        getDuration: () => 7232,
      },
      { duration: 7232, currentTime: time },
      null,
    );
  ctx.extractSsaiAdCuepoints({
    videoDetails: { videoId: "normal" },
    adPlacements: [slot(832000, 1389500), slot(1389500, 2104550)],
  });
  assert.equal(state("normal", 840).isSsaiAd, false);
  assert.equal(state("normal", 1391).isSsaiAd, false);

  ctx.extractSsaiAdCuepoints({ videoDetails: { videoId: "stitched" }, cueRanges: [{ startTimeMs: 60000, endTimeMs: 75000 }] });
  assert.equal(state("stitched", 65).cuepointEnd, 75);
  assert.equal(state("stitched", 80).isSsaiAd, false);
});
}
