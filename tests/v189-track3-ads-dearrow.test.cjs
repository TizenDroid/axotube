// Unit tests for Pass 1 Track 3:
// DeArrow bugfixes, AdBlock/Shorts/Ask-AI/YouChat/playback-cap/deep continuations,
// thumbnail focus effects, YouThere activity keepalive, frozen playbackContext
// stringify hardening, telemetry pathname-only & XHR reuse fixes, Comments
// ResizeObserver 0-height fix, videoPreviews webOS teardown & disabled fast-path,
// and resolveCommand guards/PREF cookie preservation/monotonicNow.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadBundle } = require("./helpers/adblockBundle.cjs");

const ROOT = path.resolve(__dirname, "..");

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
  hideAskAiButton: true,
};

function loadModule(relPaths, extraCtx) {
  const src = relPaths
    .map((rel) =>
      fs
        .readFileSync(path.join(ROOT, rel), "utf8")
        .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
        .replace(/^export\s+default\s+/gm, "")
        .replace(/^export\s+\{[\s\S]*?\};?\s*$/gm, "")
        .replace(/^export\s+(?=(function|const|let|var)\b)/gm, ""),
    )
    .join("\n;\n");
  const ctx = vm.createContext(
    Object.assign(
      {
        console,
        JSON,
        Promise,
        Object,
        Array,
        Date,
        Number,
        String,
        Boolean,
        RegExp,
        Math,
        encodeURIComponent,
        isFinite,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        configRead: () => undefined,
        createBoundedCache: () => {
          const m = new Map();
          return {
            get: (k) => m.get(k),
            has: (k) => m.has(k),
            set: (k, v) => m.set(k, v),
            delete: (k) => m.delete(k),
            clear: () => m.clear(),
            size: () => m.size,
          };
        },
        getDeviceBudget: () => ({ deArrowCacheMax: 64, deArrowConcurrency: 4 }),
        shouldAllowDeArrow: () => true,
        previewsEnabled: () => false,
        isBootHeld: () => false,
        cloneJSON: (x) => JSON.parse(JSON.stringify(x)),
        getLockupInlinePlayback: () => null,
        subscribeRoute: () => () => {},
      },
      extraCtx || {},
    ),
  );
  vm.runInContext(src, ctx, { filename: relPaths.join("+") });
  return ctx;
}

// ---------------------------------------------------------------------------
// 1. DeArrow Bugfixes
// ---------------------------------------------------------------------------
test("DeArrow: filters original/negative votes, prioritizes locked, strips '>' prefix, height 720", () => {
  const ctx = loadModule(["mods/features/deArrow.js"]);

  const title = ctx.deArrowTitleFor({
    titles: [
      { title: "Original Clickbait", votes: 100, original: true, locked: true },
      { title: "Downvoted", votes: -2, original: false, locked: true },
      { title: "Popular Unlocked", votes: 50, original: false, locked: false },
      { title: ">Clean >Locked Title", votes: 1, original: false, locked: true },
    ],
  });
  assert.equal(title, "Clean Locked Title");

  assert.equal(
    ctx.deArrowTitleFor({
      titles: [
        { title: "Only Original", votes: 10, original: true },
        { title: "Negative", votes: -1, original: false },
      ],
    }),
    null,
  );

  const thumbs = ctx.deArrowThumbnailsFor("dQw4w9WgXcQ", {
    thumbnails: [
      { timestamp: 1, votes: 99, original: true, locked: true },
      { timestamp: 2, votes: -3, original: false },
      { timestamp: 15, votes: 10, original: false, locked: false },
      { timestamp: 42.5, votes: 2, original: false, locked: true },
    ],
  });
  assert.equal(thumbs.length, 1);
  assert.equal(thumbs[0].height, 720);
  assert.equal(thumbs[0].width, 1280);
  assert.ok(thumbs[0].url.includes("time=42.5"));
});

// ---------------------------------------------------------------------------
// 2. AdBlock, Shorts, Ask AI, Sign-in Cap, Deep Continuations, Focus Effects
// ---------------------------------------------------------------------------
test("isAdFlagTrue and reelWatchEndpoint string 'false' truthiness fix", () => {
  const { ctx } = loadBundle(BASE);
  const res = {
    entries: [
      { command: { reelWatchEndpoint: { adClientParams: { isAd: "false" } } } },
      { command: { reelWatchEndpoint: { adClientParams: { isAd: "true" } } } },
      { command: { reelWatchEndpoint: { adClientParams: { isAd: true } } } },
      { command: { reelWatchEndpoint: { reelVideoType: "REEL_VIDEO_TYPE_AD" } } },
      { command: { reelWatchEndpoint: { videoId: "normal12345" } } },
    ],
  };
  ctx.applyTopLevelAdFields(res);
  assert.equal(res.entries.length, 2);
  assert.equal(res.entries[0].command.reelWatchEndpoint.adClientParams.isAd, "false");
  assert.equal(res.entries[1].command.reelWatchEndpoint.videoId, "normal12345");
});

test("rules.js recognizes TILE_CONTENT_TYPE_VIDEO_AD, REEL_VIDEO_TYPE_AD, Shorts renderers, and isShorts===true", () => {
  const { ctx } = loadBundle(BASE);
  assert.equal(ctx.isAdItem({ tileRenderer: { contentType: "TILE_CONTENT_TYPE_VIDEO_AD" } }), true);
  assert.equal(ctx.isAdItem({ lockupViewModel: { contentType: "TILE_CONTENT_TYPE_VIDEO_AD" } }), true);
  assert.equal(
    ctx.isAdItem({ reelItemRenderer: { navigationEndpoint: { reelWatchEndpoint: { reelVideoType: "REEL_VIDEO_TYPE_AD" } } } }),
    true,
  );
  assert.equal(
    ctx.isAdItem({
      shortsLockupViewModel: {
        onTap: { innertubeCommand: { reelWatchEndpoint: { adClientParams: { isAd: "true" } } } },
      },
    }),
    true,
  );
  assert.equal(
    ctx.isAdItem({
      shortsLockupViewModel: {
        onTap: { innertubeCommand: { reelWatchEndpoint: { adClientParams: { isAd: "false" } } } },
      },
    }),
    false,
  );

  assert.equal(ctx.isShortsItem({ reelItemRenderer: {} }), true);
  assert.equal(ctx.isShortsItem({ shortsLockupViewModel: {} }), true);
  assert.equal(ctx.isShortsItem({ reelShelfRenderer: {} }), true);
  assert.equal(ctx.isShortsItem({ isShorts: true }), true);
  assert.equal(ctx.isShortsItem({ tileRenderer: { isShorts: true } }), true);
  assert.equal(ctx.isShortsItem({ lockupViewModel: { isShorts: true } }), true);
});

test("shelves.js prunes SHORTS_GRID, reelShelfRenderer, verticalListRenderer, expandedShelfContentsRenderer, and applies focus effects", () => {
  const { ctx } = loadBundle(BASE);
  const shelves = [
    { shelfRenderer: { tvhtml5ShelfRendererType: "TVHTML5_SHELF_RENDERER_TYPE_SHORTS_GRID", content: { gridRenderer: { items: [{ tileRenderer: {} }] } } } },
    { reelShelfRenderer: { items: [{ reelItemRenderer: {} }] } },
    { shelfRenderer: { content: { verticalListRenderer: { items: [{ adSlotRenderer: {} }] } } } },
    { shelfRenderer: { content: { expandedShelfContentsRenderer: { items: [{ adSlotRenderer: {} }] } } } },
    {
      shelfRenderer: {
        tvhtml5Style: { effects: ["TVHTML5_SHELF_EFFECT_ENLARGE_FOCUSED_ITEM"] },
        content: { horizontalListRenderer: { items: [{ tileRenderer: { contentId: "keep1234567" } }] } },
      },
    },
  ];
  ctx.processShelves(shelves, {
    removeAds: true,
    removeShorts: true,
    addPreviews: false,
    disableEnlargingThumbnails: true,
    enableShrinkingThumbnails: true,
  });
  assert.equal(shelves.length, 1);
  assert.deepEqual(shelves[0].shelfRenderer.tvhtml5Style.effects, [
    "TVHTML5_SHELF_EFFECT_SHRINK_UNFOCUSED_ITEMS",
  ]);
});

test("TRANSPORT_CONTROLS_BUTTON_TYPE_YOUCHAT_BUTTON recognized in isAskAiItem() and customUI.js", () => {
  const { ctx } = loadBundle(BASE);
  assert.equal(ctx.isAskAiItem({ type: "TRANSPORT_CONTROLS_BUTTON_TYPE_YOUCHAT_BUTTON" }), true);
  assert.equal(ctx.isAskAiItem({ type: "TRANSPORT_CONTROLS_BUTTON_TYPE_ASK" }), true);
  const customUiSrc = fs.readFileSync(path.join(ROOT, "mods/ui/customUI.js"), "utf8");
  assert.ok(customUiSrc.includes("TRANSPORT_CONTROLS_BUTTON_TYPE_YOUCHAT_BUTTON"));
  assert.ok(customUiSrc.includes("hideAskAiButton"));
});

test("playback-cap openPopupAction stripped when enableAdBlock && !enableSigninReminder", () => {
  const makeResp = () => ({
    contents: {},
    onResponseReceivedActions: [
      { openPopupAction: { uniqueId: "playback-cap" } },
      { openPopupAction: { uniqueId: "keep-dialog" } },
    ],
  });

  const stripped = makeResp();
  const b1 = loadBundle({ ...BASE, enableAdBlock: true, enableSigninReminder: false });
  b1.filters[0](stripped);
  assert.equal(stripped.onResponseReceivedActions.length, 1);
  assert.equal(stripped.onResponseReceivedActions[0].openPopupAction.uniqueId, "keep-dialog");

  const kept = makeResp();
  const b2 = loadBundle({ ...BASE, enableAdBlock: true, enableSigninReminder: true });
  b2.filters[0](kept);
  assert.equal(kept.onResponseReceivedActions.length, 2);
});

test("deep continuation containers (gridContinuation, sectionListContinuation, tvSecondaryNavRenderer, pivot) are filtered", () => {
  const { filters } = loadBundle({ ...BASE, enableAdBlock: true, enableShorts: false });
  const resp = {
    contents: {
      tvBrowseRenderer: {
        content: {
          tvSecondaryNavRenderer: {
            sections: [
              {
                tvSecondaryNavSectionRenderer: {
                  tabs: [
                    {
                      tabRenderer: {
                        content: {
                          tvSurfaceContentRenderer: {
                            content: {
                              sectionListRenderer: {
                                contents: [
                                  { adSlotRenderer: {} },
                                  {
                                    shelfRenderer: {
                                      content: {
                                        horizontalListRenderer: {
                                          items: [{ shortsLockupViewModel: {} }],
                                        },
                                      },
                                    },
                                  },
                                ],
                              },
                            },
                          },
                        },
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      },
      singleColumnWatchNextResults: {
        pivot: {
          sectionListRenderer: {
            contents: [{ adSlotRenderer: {} }, { shelfRenderer: { content: { horizontalListRenderer: { items: [{ tileRenderer: { contentId: "vid12345678" } }] } } } }],
          },
        },
      },
    },
    continuationContents: {
      sectionListContinuation: {
        contents: [{ adSlotRenderer: {} }],
      },
      gridContinuation: {
        items: [{ adSlotRenderer: {} }, { shortsLockupViewModel: {} }, { tileRenderer: { contentId: "keepGrid123" } }],
      },
    },
  };
  filters[0](resp);
  assert.equal(
    resp.contents.tvBrowseRenderer.content.tvSecondaryNavRenderer.sections[0].tvSecondaryNavSectionRenderer.tabs[0].tabRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents.length,
    0,
  );
  assert.equal(resp.contents.singleColumnWatchNextResults.pivot.sectionListRenderer.contents.length, 1);
  assert.equal(resp.continuationContents.sectionListContinuation.contents.length, 0);
  assert.equal(resp.continuationContents.gridContinuation.items.length, 1);
  assert.equal(resp.continuationContents.gridContinuation.items[0].tileRenderer.contentId, "keepGrid123");
});

test("hookPendingEarlyBrowse filters pre-injection home feed response", async () => {
  const payload = {
    contents: {
      tvBrowseRenderer: {
        content: {
          tvSurfaceContentRenderer: {
            content: {
              sectionListRenderer: {
                contents: [{ adSlotRenderer: {} }, { shelfRenderer: { content: { horizontalListRenderer: { items: [{ tileRenderer: { contentId: "ok123456789" } }] } } } }],
              },
            },
          },
        },
      },
    },
  };
  const win = { pendingEarlyBrowse: Promise.resolve(payload) };
  const { ctx } = loadBundle(BASE, win);
  assert.equal(ctx.hookPendingEarlyBrowse(win), true);
  assert.equal(ctx.hookPendingEarlyBrowse(win), false); // idempotent
  const out = await win.pendingEarlyBrowse;
  assert.equal(
    out.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents.length,
    1,
  );
});

// ---------------------------------------------------------------------------
// 3. YouThere Activity Keepalive
// ---------------------------------------------------------------------------
test("YouThere activity keepalive refreshes window._lact only when enabled and video actively playing", () => {
  let capturedFn = null;
  let cleared = null;
  const fakeWin = { _lact: 0 };
  const fakeVideo = { paused: false, ended: false };
  const fakeDoc = { querySelector: () => fakeVideo };
  const ctx = loadModule(["mods/features/playerNotices.js"], {
    configRead: (k) => (k === "enableYouThereRenderer" ? true : undefined),
    dropItemsWithKey: (l) => l,
  });

  const ok = ctx.initYouThereActivityKeepalive({
    window: fakeWin,
    document: fakeDoc,
    intervalMs: 60000,
    setInterval: (fn) => {
      capturedFn = fn;
      return 123;
    },
    clearInterval: (id) => {
      cleared = id;
    },
  });
  assert.equal(ok, true);
  assert.equal(typeof capturedFn, "function");

  capturedFn();
  assert.ok(fakeWin._lact > 0);

  const prev = fakeWin._lact;
  fakeVideo.paused = true;
  assert.equal(ctx.refreshYouThereActivity({ window: fakeWin, document: fakeDoc, enabled: true }), false);
  assert.equal(fakeWin._lact, prev);

  ctx.destroyYouThereActivityKeepalive({ clearInterval: (id) => { cleared = id; } });
  assert.equal(cleared, 123);
});

// ---------------------------------------------------------------------------
// 4. PlaybackContext Frozen Object Hardening & Telemetry Fixes
// ---------------------------------------------------------------------------
test("playbackContextStringify handles frozen objects without throwing and bypasses botguardData", () => {
  const win = { JSON: { stringify: JSON.stringify } };
  const ctx = loadModule(["mods/features/playbackContextStringify.js"], { window: win });
  ctx.installPlaybackStringifyFix();

  const frozenPayload = Object.freeze({
    playbackContext: Object.freeze({
      contentPlaybackContext: Object.freeze({ signatureTimestamp: 12345 }),
    }),
  });
  const parsed = JSON.parse(ctx.JSON.stringify(frozenPayload));
  assert.equal(parsed.playbackContext.contentPlaybackContext.isInlinePlaybackNoAd, true);
  assert.equal(parsed.playbackContext.contentPlaybackContext.signatureTimestamp, 12345);
  assert.equal("isInlinePlaybackNoAd" in frozenPayload.playbackContext.contentPlaybackContext, false);

  const botguardPayload = {
    botguardData: "tok",
    playbackContext: { contentPlaybackContext: { signatureTimestamp: 1 } },
  };
  const bgParsed = JSON.parse(ctx.JSON.stringify(botguardPayload));
  assert.equal(bgParsed.playbackContext.contentPlaybackContext.isInlinePlaybackNoAd, undefined);
});

test("telemetry endpoints match pathname-only and hooks reset blocked flag on reused XHR", () => {
  const { ctx } = loadBundle(BASE);
  const flags = { ads: true, adBlock: true, viewStats: true, eventLogging: true };
  assert.equal(ctx.shouldBlockRequestUrl("https://www.youtube.com/youtubei/v1/browse?ref=/pagead/test", flags), false);
  assert.equal(ctx.shouldBlockRequestUrl("https://www.youtube.com/pagead/conversion?id=1", flags), true);

  const sent = [];
  function FakeXHR() {}
  FakeXHR.prototype.open = function () {};
  FakeXHR.prototype.send = function (body) {
    sent.push(body);
  };
  const win = { XMLHttpRequest: FakeXHR };
  ctx.installTelemetryHooks(win);
  const xhr = new win.XMLHttpRequest();
  xhr.open("POST", "https://www.youtube.com/pagead/conversion", true);
  xhr.send("secret-ad-body");
  xhr.open("POST", "https://www.youtube.com/youtubei/v1/browse", true);
  xhr.send("real-body");
  assert.equal(sent[0], undefined);
  assert.equal(sent[1], "real-body");
});

// ---------------------------------------------------------------------------
// 5. Comments Panel 0-Height ResizeObserver Fix
// ---------------------------------------------------------------------------
test("commentsPanelFix drops 0-height ResizeObserver entries for closing engagement panels", () => {
  let received = null;
  function FakeRO(cb) {
    this.cb = cb;
  }
  const fakeWin = { ResizeObserver: FakeRO };
  const ctx = loadModule(["mods/features/commentsPanelFix.js"], {
    window: fakeWin,
    configRead: (k) => (k === "enableCommentsPanelFix" ? undefined : undefined), // defaults true
  });
  assert.equal(ctx.initCommentsPanelFix(fakeWin), true);

  const ro = new fakeWin.ResizeObserver((entries) => {
    received = entries;
  });
  const closingPanel = {
    tagName: "YTLR-ENGAGEMENT-PANEL-SECTION-LIST-RENDERER",
    className: "frHKed",
    getAttribute: () => null,
    parentNode: null,
  };
  const openPanel = {
    tagName: "YTLR-ENGAGEMENT-PANEL-SECTION-LIST-RENDERER",
    className: "open",
    getAttribute: () => null,
    parentNode: null,
  };

  ro.cb([{ target: closingPanel, contentRect: { height: 0 } }], ro);
  assert.equal(received, null);

  ro.cb([{ target: openPanel, contentRect: { height: 0 } }], ro);
  assert.equal(received.length, 1);

  ctx.destroyCommentsPanelFix();
  assert.equal(fakeWin.ResizeObserver, FakeRO);
});

// ---------------------------------------------------------------------------
// 6. videoPreviews webOS & resolveCommand guards / PREF cookie / monotonicNow
// ---------------------------------------------------------------------------
test("videoPreviews recognizes webOS teardown target", () => {
  const ctx = loadModule(["mods/features/videoPreviews.js"]);
  assert.equal(ctx.isTizenPreviewTeardownTarget({ navigator: { userAgent: "Mozilla/5.0 (Web0S; Linux/SmartTV)" } }), true);
  assert.equal(ctx.isTizenPreviewTeardownTarget({ webOS: {} }), true);
  assert.equal(ctx.isTizenPreviewTeardownTarget({ navigator: { userAgent: "Mozilla/5.0 (Linux; Tizen 5.0)" } }), true);
  assert.equal(ctx.isTizenPreviewTeardownTarget({ navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64)" } }), false);
});

test("resolveCommand preserves PREF cookie flags, blocks Watch inline playback hijack, and provides monotonicNow", () => {
  const ctx = loadModule(["mods/resolveCommand.js"]);
  assert.equal(ctx.updatePrefCookieLanguage("PREF=tz=Asia.Kolkata&f6=400; SID=abc", "ja"), "tz=Asia.Kolkata&f6=400&hl=ja");
  assert.equal(ctx.updatePrefCookieLanguage("PREF=hl=en&f6=400", "de"), "hl=de&f6=400");
  assert.equal(ctx.updatePrefCookieLanguage("", "fr"), "hl=fr");

  const docPlaying = { querySelector: () => ({ paused: false, ended: false }) };
  const locWatch = { hash: "#/watch?v=aaaaaaaaaaa", search: "" };
  assert.equal(
    ctx.shouldBlockInlinePlaybackOnWatch(
      { startInlinePlaybackCommand: { videoId: "bbbbbbbbbbb" } },
      docPlaying,
      locWatch,
    ),
    true,
  );
  assert.equal(
    ctx.shouldBlockInlinePlaybackOnWatch(
      { startInlinePlaybackCommand: { videoId: "aaaaaaaaaaa" } },
      docPlaying,
      locWatch,
    ),
    false,
  );
  assert.equal(typeof ctx.monotonicNow(), "number");
  assert.ok(ctx.monotonicNow() >= 0);
});
