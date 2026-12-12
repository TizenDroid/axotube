"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function readRel(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function stripEsm(src) {
  return src
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+(var|let|const|function|class)\s+/g, "$1 ")
    .replace(/export\s*\{[\s\S]*?\};?/g, "");
}

test("Pass 2.1: all 9 Batch 2 config keys match across manifest, schema, config-ui, and generated TV settings", () => {
  const manifest = JSON.parse(readRel("settings-manifest.json"));
  const schema = JSON.parse(readRel("config-schema.json"));
  const configUi = JSON.parse(readRel("service/web/config-ui.json"));
  const genSrc = readRel("mods/ui/settings/manifestSettings.generated.js");

  const expected = {
    enableCleanNetworkMachine: { type: "boolean", default: false },
    enableSsaiRecovery: { type: "boolean", default: true },
    sabrFallbackMode: { type: "enum", default: "auto", enum: ["auto", "off", "progressive360p", "guestHandoff"] },
    enableLongSessionRefresh: { type: "boolean", default: true },
    sponsorBlockCategoryModes: { type: "string", default: "{}" },
    sponsorBlockMuteCategories: { type: "array", default: [] },
    sponsorBlockUndoWindowMs: { type: "number", default: 5000, range: [1000, 30000] },
    enableSponsorBlockExclusiveAccess: { type: "boolean", default: false },
    enableSponsorBlockChapter: { type: "boolean", default: false },
  };

  for (const [key, spec] of Object.entries(expected)) {
    const m = manifest.settings[key];
    assert.ok(m, `manifest must define ${key}`);
    assert.equal(m.type, spec.type, `manifest type mismatch for ${key}`);
    assert.deepEqual(m.default, spec.default, `manifest default mismatch for ${key}`);
    assert.deepEqual(schema.defaults[key], spec.default, `schema default mismatch for ${key}`);
    assert.ok(configUi.settings[key], `config-ui.json must define ${key}`);
    assert.ok(genSrc.includes(`"${key}"`), `manifestSettings.generated.js must include ${key}`);
    if (spec.enum) {
      assert.deepEqual(schema.enums[key], spec.enum, `schema enum mismatch for ${key}`);
    }
    if (spec.range) {
      assert.deepEqual(schema.ranges[key], spec.range, `schema range mismatch for ${key}`);
    }
  }
});

test("Pass 2.2: pruneResponseSinglePass strips offending properties in-place from multi-key array items without dropping legitimate videos", () => {
  const src =
    stripEsm(readRel("mods/features/ads/rules.js")) + "\n" + stripEsm(readRel("mods/shared/responsePipeline.js")) +
    "\n" +
    stripEsm(readRel("mods/features/ads/responseAds.js"));
  const ctx = {
    window: {},
    console,
    isShortsItem: () => false,
    isShortShelf: () => false,
    isLiveItem: () => false,
    isPlayablesShelf: () => false,
    isPromoShelf: () => false,
    isNewsShelf: () => false,
    isWatchedItem: () => false,
    isUpcomingItem: () => false,
    isPodcastItem: () => false,
    isMemberOnlyItem: () => false,
    isBlockedByChannelOrKeyword: () => false,
    isChannelFeed: () => false,
    isShortsDisabled: () => false,
    isFeedShelfDisabled: () => false,
    isHiddenShelfType: () => false,
    hideMixes: () => false,
    configRead: () => false,
    getVideoIdFromItem: () => null,
    getShelfTitle: () => "",
    shouldFilterFeed: () => false,
  };
  vm.runInNewContext(src, ctx);

  const payload = {
    items: [
      {
        videoDetails: { videoId: "legit123", title: "Real Video" },
        endscreen: { endscreenRenderer: { elements: [{ a: 1 }] } },
        paidContentOverlay: { paidContentOverlayRenderer: { text: "Paid" } },
      },
      {
        endscreen: { endscreenRenderer: { elements: [{ b: 2 }] } },
        trackingParams: "abc",
      },
      {
        videoDetails: { videoId: "legit456", title: "Another Real Video" },
        productsInVideoOverlayRenderer: { title: "Buy" },
      },
      {
        qrCodeRenderer: { url: "https://shop.example.com/deal" },
      },
      {
        qrCodeRenderer: { url: "https://youtube.com/activate", title: "Sign in on TV" },
      },
    ],
  };

  ctx.pruneResponseSinglePass(payload, {
    removeAds: true,
    hideShopping: true,
    hideEndScreens: true,
    hidePaidPromo: true,
  });

  // Multi-key legit videos survive with only offending properties removed; single-purpose wrappers are spliced.
  assert.equal(payload.items.length, 3, "legit videos + protected sign-in QR must remain");
  assert.equal(payload.items[0].videoDetails.videoId, "legit123");
  assert.equal(payload.items[0].endscreen, undefined);
  assert.equal(payload.items[0].paidContentOverlay, undefined);
  assert.equal(payload.items[1].videoDetails.videoId, "legit456");
  assert.equal(payload.items[1].productsInVideoOverlayRenderer, undefined);
  assert.equal(payload.items[2].qrCodeRenderer.url, "https://youtube.com/activate");
});

test("Pass 2.3: attemptSsaiAdRecovery resets per-video state on videoId change and never leaks lastContentTime across videos", () => {
  const src =
    stripEsm(readRel("mods/features/ads/player.js")) +
    "\n" +
    stripEsm(readRel("mods/features/ads/fallback.js"));
  const ctx = {
    window: {},
    document: { querySelector: () => null },
    console,
    Date,
    Math,
    isFinite,
    configRead: () => true,
    t: (k) => k,
    showToast: () => {},
    log: () => {},
    debugLog: () => {},
    getActiveVideo: () => null,
    getActivePlayer: () => null,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(src, ctx);

  ctx.resetSsaiRecoveryStateForTests();
  const video = { currentTime: 600, paused: false, ended: false, readyState: 4, muted: false, playbackRate: 1 };

  // Video A plays content at t=600, then hits an SSAI ad that enters fastForward
  ctx.attemptSsaiAdRecovery({ player: null, video, now: 1000, videoId: "vidA", ssaiState: { isSsaiAd: false, isAd: false } });
  const r1 = ctx.attemptSsaiAdRecovery({
    player: null,
    video,
    now: 2000,
    videoId: "vidA",
    ssaiState: { isSsaiAd: true, isAd: true, cuepointEnd: null, reason: "stats" },
  });
  assert.equal(r1, "fastForward");
  assert.equal(video.muted, true);
  assert.equal(video.playbackRate, 16);

  // Switch to Video B: must restore muted/playbackRate and reset state cleanly
  video.currentTime = 5;
  video.readyState = 1;
  let reloadedWith = null;
  const r2 = ctx.attemptSsaiAdRecovery({
    player: null,
    video,
    now: 7000,
    videoId: "vidB",
    ssaiState: { isSsaiAd: false, isAd: false },
    onReload: (vid, sec) => {
      reloadedWith = { vid, sec };
    },
  });
  assert.equal(r2, "idle");
  assert.equal(video.muted, false, "fast-forward mute must restore on videoId change");
  assert.equal(video.playbackRate, 1, "fast-forward playbackRate must restore on videoId change");
  assert.equal(reloadedWith, null, "must not trigger post-ad reload on new video using old video state");
  assert.equal(ctx.getSsaiRecoveryStateForTests().fastForwarding, false);
  ctx.resetSsaiRecoveryStateForTests();
});

test("Pass 2.4: countRecentSabrHttp200 handles array-like PerformanceEntryList on legacy Tizen/webOS browsers", () => {
  const src = stripEsm(readRel("mods/features/playbackRecovery.js"));
  const entryList = {
    0: { name: "https://rr1.googlevideo.com/videoplayback?sabr=1&expire=9999999999", responseEnd: 9500, responseStatus: 200 },
    1: { name: "https://rr1.googlevideo.com/videoplayback?ump=1&expire=9999999999", responseEnd: 9800, transferSize: 4096 },
    length: 2,
  };
  assert.equal(Array.isArray(entryList), false);

  const ctx = {
    window: {
      location: { hash: "#/watch?v=test123", href: "https://www.youtube.com/tv#/watch?v=test123" },
      performance: {
        now: () => 10000,
        getEntriesByType: () => entryList,
      },
    },
    performance: {
      now: () => 10000,
      getEntriesByType: () => entryList,
    },
    document: { querySelector: () => null },
    console,
    Date,
    Math,
    isFinite,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    configRead: () => true,
    t: (k) => k,
    showToast: () => {},
    log: () => {},
    PlayerController: {
      on: () => () => {},
      getVideoElement: () => null,
      getPlayer: () => null,
      getCurrentVideoId: () => "test123",
    },
    isWatchPageActive: () => true,
    detectSsaiAdState: () => ({ isSsaiAd: false, isAd: false }),
    attemptSsaiAdRecovery: () => "idle",
    resetSsaiRecoveryStateForTests: () => {},
  };
  vm.runInNewContext(src, ctx);

  const res = ctx.countRecentSabrHttp200(Date.now(), 30000);
  assert.equal(res.count, 2);
});

test("Pass 2.5: SponsorBlock Mute-Only respects manual unmute mid-segment and does not re-mute or clobber on exit", () => {
  const src =
    stripEsm(readRel("mods/features/sponsorblock/skipper.js")) +
    "\n" +
    stripEsm(readRel("mods/features/sponsorblock/hud.js")) +
    "\n" +
    stripEsm(readRel("mods/features/sponsorblock/controller.js")) +
    "\nthis.SponsorBlockHandler = SponsorBlockHandler;";

  const ctx = {
    window: { location: { hash: "#/watch?v=vidMuteManual" }, dispatchEvent: () => {} },
    document: {
      body: { appendChild: () => {} },
      getElementById: () => null,
      createElement: () => ({ style: {}, setAttribute: () => {}, parentNode: { removeChild: () => {} } }),
      querySelector: () => null,
    },
    console,
    Date,
    Math,
    isFinite,
    setTimeout,
    clearTimeout,
    configRead: (k) => {
      if (k === "enableSponsorBlock") return true;
      if (k === "enableSponsorBlockToasts") return false;
      return false;
    },
    t: (k) => k,
    showToast: () => {},
    getSponsorBlock: () => null,
    hasOpenOverlayInDom: () => false,
    isWatchPageActive: () => true,
    isTextInputActive: () => false,
    fetchSegments: () => Promise.resolve([]),
    voteOnSegment: () => Promise.resolve({ ok: true }),
    setStyle: () => {},
    removeStyle: () => {},
    OVERLAY_ID: "axo-sb-bar",
    renderSponsorBlockOverlay: () => {},
    clearSponsorBlockOverlay: () => {},
    segmentCache: {},
    colorOf: () => "#00d400",
    modeOf: () => "skip",
    normalize: (x) => x,
    requestSegments: () => Promise.resolve([]),
    getCurrentVideo: () => null,
    getCurrentTime: () => 0,
    getDuration: () => 120,
    controllerSeekTo: () => {},
    isAdPlaying: () => false,
    updateSponsorBlockProgressBar: () => {},
    clearSponsorBlockProgressBar: () => {},
    PlayerController: { getVideoElement: () => null, getPlayer: () => null },
  };
  vm.runInNewContext(src, ctx);

  const handler = new ctx.SponsorBlockHandler("vidMuteManual");
  const video = {
    muted: false,
    paused: false,
    seeking: false,
    currentTime: 15,
    duration: 120,
    addEventListener() {},
    removeEventListener() {},
  };
  handler.video = video;
  handler.muteSegments = [
    { key: "m1", uuid: "m1", category: "sponsor", start: 10, end: 30, mode: "mute", actionType: "mute" },
  ];

  // Enter mute segment -> auto-mutes
  handler.syncMuteState(15);
  assert.equal(video.muted, true);

  // User manually unmutes mid-segment -> stays unmuted on subsequent ticks
  video.muted = false;
  handler.syncMuteState(18);
  assert.equal(video.muted, false);
  handler.syncMuteState(22);
  assert.equal(video.muted, false);

  // User manually re-mutes before exit -> on exit, must not clobber because userOverrode=true
  video.muted = true;
  handler.syncMuteState(35);
  assert.equal(video.muted, true, "must not overwrite user's manual mute choice on segment exit");
  handler.destroy();
});
