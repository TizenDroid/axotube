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
    .replace(/export\s+(var|let|const|function)\s+/g, "$1 ")
    .replace(/export\s*\{[\s\S]*?\};?/g, "");
}

// =============================================================================
// 1. Live Bugfix: customUI.js native Prev/Next preservation & memoized identity
// =============================================================================

test("1. customUI.js preserves native Kabuki skipPreviousButton/skipNextButton and memoizes fallback & bar buttons (===)", () => {
  const src = stripEsm(readRel("mods/ui/customUI.js"));
  let localeSuffix = "";
  const cfg = {
    enablePatchingVideoPlayer: true,
    enablePreviousNextButtons: true,
    enableSpeedControlsButton: true,
    enableLoopButton: true,
    enableMPButton: true,
    enableSwapMPWithPIP: false,
    enableSuperThanksButton: false,
    enableChaptersButton: false,
    enableCinemaZoomButton: false,
  };

  const nativePrevObj = {
    icon: { iconType: "SKIP_PREVIOUS" },
    trackingParams: "CAB_PREV",
    isDisabled: true,
  };
  const nativeNextObj = {
    icon: { iconType: "SKIP_NEXT" },
    trackingParams: "CAB_NEXT",
    isDisabled: false,
  };
  let returnNative = true;

  const nativeSettingsItem = { type: "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS" };
  const nativeLikeItem = { type: "TRANSPORT_CONTROLS_BUTTON_TYPE_LIKE" };

  function FakeKabukiContainer() {
    this.getSettingActions = function () {
      var m = "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS";
      return [nativeSettingsItem];
    };
    this.getEngagementActions = function () {
      var m = "TRANSPORT_CONTROLS_BUTTON_TYPE_LIKE";
      return [nativeLikeItem];
    };
    this.F = function () {
      var marker = "skipNextButton skipPreviousButton";
      return returnNative ? nativePrevObj : undefined;
    };
    this.B = function () {
      var marker = "skipPreviousButton skipNextButton";
      return returnNative ? nativeNextObj : null;
    };
  }

  const win = {
    _yttv: { fW: FakeKabukiContainer },
    addEventListener() {},
    removeEventListener() {},
  };

  const sandbox = {
    module: { exports: {} },
    window: win,
    document: { readyState: "complete", querySelector: () => null },
    location: { hash: "#/watch?v=test1234567" },
    console,
    WeakMap,
    WeakSet,
    Map,
    Set,
    Reflect,
    setTimeout,
    clearTimeout,
    t: (k) => k + localeSuffix,
    configRead: (k) => cfg[k],
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    ButtonRenderer: (sel, title, icon, action) => ({ sel, title, icon, action }),
    isSpeedControlAllowed: () => true,
    getLoopButtonLabel: () => "Loop: Off" + localeSuffix,
    hasChaptersForVideo: () => false,
    scheduleTimeout: () => () => {},
    onWatchEnter: () => () => {},
    subscribeRoute: () => () => {},
    extractAssignedFunctions: () => [
      { left: "this.getSettingActions", rhs: "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS" },
      { left: "this.getEngagementActions", rhs: "props.data.engagementActions" },
      { left: "this.F", rhs: "skipNextButton skipPreviousButton" },
      { left: "this.B", rhs: "skipPreviousButton skipNextButton" },
    ],
  };

  vm.runInNewContext(src + "\nmodule.exports = { initCustomUI, destroyCustomUI };", sandbox);
  sandbox.module.exports.initCustomUI();

  const cInst = new win._yttv.fW();

  // Case A: Native Kabuki renderer present -> returned directly with === identity, trackingParams, isDisabled preserved
  assert.strictEqual(cInst.F(), nativePrevObj);
  assert.strictEqual(cInst.F(), cInst.F());
  assert.strictEqual(cInst.F().isDisabled, true);
  assert.strictEqual(cInst.F().trackingParams, "CAB_PREV");

  assert.strictEqual(cInst.B(), nativeNextObj);
  assert.strictEqual(cInst.B(), cInst.B());
  assert.strictEqual(cInst.B().trackingParams, "CAB_NEXT");

  // Case B: Native renderer absent -> memoized fallback ButtonRenderer has strict === identity
  returnNative = false;
  const prev1 = cInst.F();
  const prev2 = cInst.F();
  assert.ok(prev1 && prev1.icon === "SKIP_PREVIOUS");
  assert.strictEqual(prev1, prev2, "fallback Prev button must be strictly === memoized");

  const next1 = cInst.B();
  const next2 = cInst.B();
  assert.ok(next1 && next1.icon === "SKIP_NEXT");
  assert.strictEqual(next1, next2, "fallback Next button must be strictly === memoized");

  // Case C: Locale label change invalidates memoized fallback cleanly
  localeSuffix = "_fr";
  const prevFr = cInst.F();
  assert.notStrictEqual(prevFr, prev1);
  assert.strictEqual(prevFr, cInst.F());

  // Case D: Injected setting/engagement button arrays & entries stay strictly === across renders
  const s1 = cInst.getSettingActions();
  const s2 = cInst.getSettingActions();
  assert.strictEqual(s1, s2, "settingActionGroup array reference should be stable across renders");
  const e1 = cInst.getEngagementActions();
  const e2 = cInst.getEngagementActions();
  assert.strictEqual(e1, e2, "engagementActionButton array reference should be stable across renders");

  sandbox.module.exports.destroyCustomUI();
});

// =============================================================================
// 2. Single-Pass Adblock Pruning (QR, Product, Survey, End-Card, Paid Promo)
//    + DOM Fallback Multiview Guard
// =============================================================================

test("2.1 Single-pass adblock prunes QR, product/shopping, survey, end-screen, and paid promo with zero regression on videos & cycle safety", () => {
  const rulesSrc = stripEsm(readRel("mods/features/ads/rules.js"));
  const respSrc = stripEsm(readRel("mods/features/ads/responseAds.js"));
  const pipeSrc = stripEsm(readRel("mods/shared/responsePipeline.js"));

  const sandbox = {
    module: { exports: {} },
    console,
    configRead: () => true,
    WeakSet,
    Set,
  };
  vm.runInNewContext(
    rulesSrc +
      "\n" +
      pipeSrc +
      "\n" +
      respSrc +
      "\nmodule.exports = { pruneResponseSinglePass, textMayHaveAds, isAdItem, isSurveyItem, isEndscreenKey };",
    sandbox
  );
  const { pruneResponseSinglePass, textMayHaveAds } = sandbox.module.exports;

  const payload = {
    adPlacements: [{ adPlacementRenderer: { id: "p1" } }],
    adBreakHeartbeatParams: "hb123",
    paidContentOverlay: { paidContentOverlayRenderer: { text: { simpleText: "Includes paid promotion" } } },
    endscreen: {
      endscreenRenderer: {
        elements: [{ endscreenElementRenderer: { title: "Promoted end card" } }],
      },
    },
    playerOverlays: {
      playerOverlayRenderer: {
        adActionInterstitialRenderer: { title: "Scan QR" },
        inVideoQrCodeOverlayRenderer: { url: "https://shop.example" },
        qrCodeRenderer: { title: { simpleText: "Scan QR to buy now" } },
        shoppingOverlayRenderer: { title: "Shop" },
        productsInVideoOverlayRenderer: { title: "Products" },
        playerOverlayEndscreenRenderer: { title: "Endscreen" },
        // Protected sign-in QR prompt MUST survive
        signInBox: {
          qrCodeRenderer: { title: { simpleText: "Sign in with TV code" } },
        },
      },
    },
    contents: {
      sectionListRenderer: {
        contents: [
          { adSlotRenderer: { id: "slot1" } },
          { adPlacementRenderer: { id: "place1" } },
          { promotedSparklesWebRenderer: { id: "sp1" } },
          { productListRenderer: { items: [] } },
          { merchandiseShelfRenderer: { items: [] } },
          { singleQuestionSurveyRenderer: { question: "How was this?" } },
          { multiQuestionSurveyRenderer: { questions: [] } },
          { inlineSurveyRenderer: { title: "Feedback" } },
          { surveyTriggerRenderer: { id: "st1" } },
          {
            shelfRenderer: {
              title: { simpleText: "Recommended" },
              content: {
                horizontalListRenderer: {
                  items: [
                    { tileRenderer: { contentId: "normalVid1", title: { simpleText: "Normal Video" } } },
                    { lockupViewModel: { contentId: "normalVid2", metadata: { title: "Another Video" } } },
                  ],
                },
              },
            },
          },
        ],
      },
    },
    videoDetails: { videoId: "normalVid1", title: "Normal Video" },
    streamingData: { formats: [{ itag: 18 }] },
  };

  assert.equal(textMayHaveAds(JSON.stringify(payload)), true);

  // Add a circular reference to verify cycle safety
  payload.selfCycle = payload;

  const stats = pruneResponseSinglePass(payload, {
    removeAds: true,
    hideShopping: true,
    hideEndScreens: true,
    hidePaidPromo: true,
    stripPlayerTracking: true,
  });

  assert.ok(stats.removed >= 15, "should remove all ad/QR/product/survey/endscreen/paid-promo entries");
  assert.equal(Array.isArray(payload.adPlacements), true);
  assert.equal(payload.adPlacements.length, 0);
  assert.equal("adBreakHeartbeatParams" in payload, false);
  assert.equal("paidContentOverlay" in payload, false);
  assert.equal("endscreen" in payload, false);

  const por = payload.playerOverlays.playerOverlayRenderer;
  assert.equal("adActionInterstitialRenderer" in por, false);
  assert.equal("inVideoQrCodeOverlayRenderer" in por, false);
  assert.equal("qrCodeRenderer" in por, false);
  assert.equal("shoppingOverlayRenderer" in por, false);
  assert.equal("productsInVideoOverlayRenderer" in por, false);
  assert.equal("playerOverlayEndscreenRenderer" in por, false);
  assert.ok(por.signInBox && por.signInBox.qrCodeRenderer, "sign-in QR prompt must be preserved");

  const sections = payload.contents.sectionListRenderer.contents;
  assert.equal(sections.length, 1, "only normal Recommended shelf should remain");
  const items = sections[0].shelfRenderer.content.horizontalListRenderer.items;
  assert.equal(items.length, 2, "normal video items must not be touched");
  assert.equal(items[0].tileRenderer.contentId, "normalVid1");
  assert.equal(items[1].lockupViewModel.contentId, "normalVid2");
  assert.equal(payload.videoDetails.videoId, "normalVid1");
  assert.equal(payload.streamingData.formats[0].itag, 18);
});

test("2.1b domFallback.js covers DOM-only QR/product/survey overlays while strictly sparing Multiview containers", () => {
  const domSrc = stripEsm(readRel("mods/features/ads/domFallback.js"));
  const sandbox = {
    module: { exports: {} },
    configRead: () => true,
    configChangeEmitter: null,
    subscribeDom: null,
    subscribeBodyClass: null,
    setStyle: () => {},
    removeStyle: () => {},
    subscribeRoute: null,
    scheduleTimeout: () => () => {},
  };
  vm.runInNewContext(
    domSrc + "\nmodule.exports = { AD_DOM_CSS, HIDDEN_TILE_ATTR, isInsideMultiview, sweepAdTiles };",
    sandbox
  );
  const { AD_DOM_CSS, HIDDEN_TILE_ATTR, isInsideMultiview, sweepAdTiles } = sandbox.module.exports;

  assert.ok(AD_DOM_CSS.includes("ytlr-single-question-survey-renderer"));
  assert.ok(AD_DOM_CSS.includes("ytlr-shopping-overlay-renderer"));
  assert.ok(AD_DOM_CSS.includes("ytlr-in-video-qr-code-renderer"));

  function makeEl(tag, opts) {
    const attrs = {};
    return {
      tagName: tag.toUpperCase(),
      className: (opts && opts.className) || "",
      textContent: (opts && opts.text) || "",
      parentElement: (opts && opts.parent) || null,
      getAttribute: (k) => (k in attrs ? attrs[k] : (opts && opts.attrs && opts.attrs[k]) || null),
      setAttribute: (k, v) => { attrs[k] = String(v); },
      removeAttribute: (k) => { delete attrs[k]; },
      querySelector: (sel) => (opts && opts.matchSelector ? opts.matchSelector(sel) : null),
      _attrs: attrs,
    };
  }

  const multiviewParent = makeEl("ytlr-multiview-container", { className: "multiview-grid" });
  const multiviewTile = makeEl("ytlr-tile-renderer", {
    parent: multiviewParent,
    matchSelector: () => ({}),
  });
  const normalAdOverlay = makeEl("ytlr-single-question-survey-renderer", { text: "Take survey" });
  const signInOverlay = makeEl("ytlr-timely-action-renderer", { text: "Sign in with TV code" });

  assert.equal(isInsideMultiview(multiviewTile), true);
  assert.equal(isInsideMultiview(normalAdOverlay), false);

  const fakeDoc = {
    querySelector: () => null,
    getElementById: () => null,
    querySelectorAll: (sel) => {
      if (sel.includes("ytlr-tile-renderer")) return [multiviewTile];
      return [normalAdOverlay, signInOverlay];
    },
  };

  const hiddenCount = sweepAdTiles(fakeDoc);
  assert.equal(hiddenCount, 1);
  assert.equal(multiviewTile._attrs[HIDDEN_TILE_ATTR], undefined, "Multiview tile must never be hidden");
  assert.equal(normalAdOverlay._attrs[HIDDEN_TILE_ATTR], "1", "DOM-only survey overlay should be hidden");
  assert.equal(signInOverlay._attrs[HIDDEN_TILE_ATTR], undefined, "Sign-in overlay must be preserved");
});

// =============================================================================
// 3. Clean Playback Without Network Interception (enableCleanNetworkMachine)
// =============================================================================

test("3. enableCleanNetworkMachine injects network_machine flags in earlyFlags.js and bypasses network hooks in adblock.js", () => {
  const earlySrc = stripEsm(readRel("mods/shared/earlyFlags.js"));
  const earlySandbox = { module: { exports: {} }, console, JSON, Object, Array };
  vm.runInNewContext(
    earlySrc +
      "\nmodule.exports = { CLEAN_NETWORK_MACHINE_FLAGS, computeSafeEarlyFlags, sanitizeSerializedExperimentFlags, installEarlyFlags };",
    earlySandbox
  );
  const ef = earlySandbox.module.exports;

  // Default (off): network_machine flags NOT injected
  const defaultFlags = ef.computeSafeEarlyFlags({ enableAdBlock: true });
  assert.equal("tvhtml5_disable_ad_network_machine" in defaultFlags, false);
  assert.equal("enable_client_sabr_ad_insertion" in defaultFlags, false);

  // Enabled (opt-in): network_machine flags injected on all surfaces
  const cleanFlags = ef.computeSafeEarlyFlags({ enableAdBlock: true, enableCleanNetworkMachine: true });
  assert.equal(cleanFlags.network_machine, false);
  assert.equal(cleanFlags.kevlar_watch_ads_disabled, true);
  assert.equal(cleanFlags.disable_new_pause_state3, true);
  assert.equal(cleanFlags.web_enable_ad_signals_in_it_context, false);
  assert.equal(cleanFlags.tvhtml5_disable_ad_network_machine, true);
  assert.equal(cleanFlags.enable_client_sabr_ad_insertion, false);

  const serialized = ef.sanitizeSerializedExperimentFlags(
    "foo=1&web_enable_ad_signals_in_it_context=true",
    cleanFlags,
    true
  );
  assert.ok(serialized.includes("web_enable_ad_signals_in_it_context=false"));
  assert.ok(serialized.includes("tvhtml5_disable_ad_network_machine=true"));
  assert.ok(serialized.includes("enable_client_sabr_ad_insertion=false"));

  // adblock.js skips installTelemetryHooks and installPlaybackStringifyFix when enableCleanNetworkMachine === true
  const adblockSrc = stripEsm(readRel("mods/features/adblock.js"));
  let telemetryCalled = 0;
  let stringifyFixCalled = 0;
  let pipelineInstalled = 0;
  const adbSandbox = {
    module: { exports: {} },
    console,
    window: {},
    configRead: (k) => (k === "enableCleanNetworkMachine" || k === "enableAdBlock" ? true : false),
    PatchSettings: () => {},
    filterGuideItems: () => {},
    initCustomGuideAction: () => {},
    initAvatarQuality: () => {},
    initDeArrow: () => {},
    initHqThumbnails: () => {},
    installResponsePipeline: () => { pipelineInstalled++; },
    registerNodeVisitor: () => {},
    REMOVE_NODE: { __remove: true },
    hasKnownTopLevelKey: () => true,
    textMayHaveAds: () => true,
    isAdItem: () => false,
    isShortsItem: () => false,
    isAdShelf: () => false,
    isBannerShelf: () => false,
    isEndscreenKey: () => false,
    isPaidPromoKey: () => false,
    isDynamicAdOrQrKey: () => false,
    runGuarded: (_n, fn) => fn(),
    bump: () => {},
    debugLog: () => {},
    applyTopLevelAdFields: () => {},
    removeBrowseAdSlots: (c) => c,
    isSuperThanksItem: () => false,
    isShoppingItem: () => false,
    isAskAiItem: () => false,
    isAiDisclosedVideo: () => false,
    isProtectedQrRenderer: () => false,
    SHOPPING_RENDERER_KEYS: [],
    SHOPPING_RENDERER_KEY_SET: {},
    textMayHaveCommerceClutter: () => false,
    stripPlayerTracking: () => 0,
    initPlayerTrackingVisitor: () => true,
    extractSsaiAdCuepoints: () => [],
    processShelves: () => {},
    decorateItems: (i) => i,
    boundedAdSearch: () => ({ removed: 0, nodes: 0 }),
    FALLBACK_MIN_TEXT_LENGTH: 10000,
    installDomAdFallback: () => {},
    applyStreamFormatFilter: () => {},
    applyPlayerNotices: () => {},
    applySigninPromptFilter: (c) => c,
    applySponsorBlockActions: () => {},
    injectQueuedVideosShelf: () => {},
    applySeparateWatchedShelf: () => {},
    installPlaybackStringifyFix: () => { stringifyFixCalled++; },
    installTelemetryHooks: () => { telemetryCalled++; },
  };
  vm.runInNewContext(
    adblockSrc + "\nmodule.exports = { initAdblock, isCleanNetworkMachineEnabled, shouldSkipPlayerNetworkInterception };",
    adbSandbox
  );
  const adb = adbSandbox.module.exports;
  assert.equal(adb.isCleanNetworkMachineEnabled(), true);
  assert.equal(adb.shouldSkipPlayerNetworkInterception("https://www.youtube.com/youtubei/v1/player"), true);
  assert.equal(adb.shouldSkipPlayerNetworkInterception("https://www.youtube.com/youtubei/v1/browse"), false);
  adb.initAdblock();
  assert.equal(telemetryCalled, 0, "telemetry fetch/XHR hooks must be skipped in clean network_machine mode");
  assert.equal(stringifyFixCalled, 0, "playback stringify mutation must be skipped in clean network_machine mode");
  assert.equal(pipelineInstalled, 1, "clean JSON response pruning pipeline must still install");
});

// =============================================================================
// 4. Server-Side Ad (SSAI / USDAI / SSAP) Detection & Bounded Safe Recovery
// =============================================================================

test("4. SSAI/USDAI detection & bounded safe auto-skip / fast-forward / post-ad recovery never loops", () => {
  const rulesSrc = stripEsm(readRel("mods/features/ads/rules.js"));
  const playerSrc = stripEsm(readRel("mods/features/ads/player.js"));
  const fallbackSrc = stripEsm(readRel("mods/features/ads/fallback.js"));

  const sandbox = {
    module: { exports: {} },
    console,
    configRead: () => true,
    bump: () => {},
    debugLog: () => {},
    registerResponseVisitor: null,
    walkJsonTree: null,
  };
  vm.runInNewContext(
    rulesSrc +
      "\n" +
      playerSrc +
      "\n" +
      fallbackSrc +
      "\nmodule.exports = { extractSsaiAdCuepoints, getSsaiCuepoints, clearSsaiCuepointsForTests, detectSsaiAdState, attemptSsaiAdRecovery, resetSsaiRecoveryStateForTests, SSAI_MAX_RETRIES_PER_AD, SSAI_SKIP_COOLDOWN_MS, SSAI_FAST_FORWARD_RATE };",
    sandbox
  );
  const mod = sandbox.module.exports;
  mod.clearSsaiCuepointsForTests();
  mod.resetSsaiRecoveryStateForTests();

  // Extract cuepoint from player response
  const cuepoints = mod.extractSsaiAdCuepoints({
    videoDetails: { videoId: "vidSSAI1" },
    adPlacements: [
      {
        adPlacementRenderer: {
          config: {
            adPlacementConfig: {
              adTimeOffset: { offsetStartMilliseconds: "60000", offsetEndMilliseconds: "75000" },
            },
          },
        },
      },
    ],
  });
  assert.equal(cuepoints.length, 1);
  assert.equal(cuepoints[0].start, 60);
  assert.equal(cuepoints[0].end, 75);

  let skipAdCalls = 0;
  const seeks = [];
  let reloadCalls = 0;
  const video = { currentTime: 62, duration: 15, muted: false, playbackRate: 1, paused: false, ended: false, readyState: 4 };
  const player = {
    getStatsForNerds: () => ({ debug_info: "USDAI, SABR, vd:gp, wa, s:4 t:62.00 b:60.000-75.000 P", ad_playing: true }),
    getAdState: () => 1,
    getCurrentTime: () => video.currentTime,
    getDuration: () => 300,
    getVideoData: () => ({ video_id: "vidSSAI1", isAd: true }),
    skipAd: () => { skipAdCalls++; },
    seekTo: (t) => { seeks.push(t); /* simulate SSAI manifest blocking seek by NOT advancing video.currentTime */ },
  };

  const detected = mod.detectSsaiAdState(player, video, null);
  assert.equal(detected.isSsaiAd, true);
  assert.equal(detected.isUsdai, true);
  assert.equal(detected.cuepointEnd, 75);

  // Retry 1 (t=1000): calls skipAd()
  assert.equal(mod.attemptSsaiAdRecovery({ player, video, now: 1000, videoId: "vidSSAI1", ssaiState: detected }), "skipAd");
  assert.equal(skipAdCalls, 1);

  // Within cooldown (t=2000): returns cooldown without acting
  assert.equal(mod.attemptSsaiAdRecovery({ player, video, now: 2000, videoId: "vidSSAI1", ssaiState: detected }), "cooldown");

  // Retry 2 (t=6000): seeks past cuepointEnd (75 + 0.5 = 75.5)
  assert.equal(mod.attemptSsaiAdRecovery({ player, video, now: 6000, videoId: "vidSSAI1", ssaiState: detected }), "seeked");
  assert.deepEqual(seeks, [75.5]);

  // Retry 3 (t=11000): previous seek was blocked (currentTime still 62) -> falls back to mute + fastForward
  assert.equal(mod.attemptSsaiAdRecovery({ player, video, now: 11000, videoId: "vidSSAI1", ssaiState: detected }), "fastForward");
  assert.equal(video.muted, true);
  assert.equal(video.playbackRate, mod.SSAI_FAST_FORWARD_RATE);

  // Retry 4 (t=20000): retry budget exhausted -> NEVER loops!
  assert.equal(mod.attemptSsaiAdRecovery({ player, video, now: 20000, videoId: "vidSSAI1", ssaiState: detected }), "budget-exhausted");

  // Ad ends -> restores muted=false and playbackRate=1
  const noAd = { isSsaiAd: false, isAd: false };
  assert.equal(mod.attemptSsaiAdRecovery({ player, video, now: 21000, videoId: "vidSSAI1", ssaiState: noAd }), "restored");
  assert.equal(video.muted, false);
  assert.equal(video.playbackRate, 1);

  // Post-ad black-screen/buffer stall (readyState=2): nudge then reload
  video.readyState = 2;
  assert.equal(
    mod.attemptSsaiAdRecovery({
      player,
      video,
      now: 22000,
      videoId: "vidSSAI1",
      ssaiState: noAd,
      onReload: () => { reloadCalls++; },
    }),
    "post-ad-nudge"
  );
  assert.equal(
    mod.attemptSsaiAdRecovery({
      player,
      video,
      now: 26000,
      videoId: "vidSSAI1",
      ssaiState: noAd,
      onReload: () => { reloadCalls++; },
    }),
    "post-ad-reload"
  );
  assert.equal(reloadCalls, 1);
});

// =============================================================================
// 5. SABR Silent HTTP 200 Stall Detection, Opt-in Fallbacks, IPv6 Tip, 6h Refresh
// =============================================================================

test("5. SABR silent HTTP 200 freeze (readyState=4) triggers escalating recovery, opt-in fallbacks, rate-limited IPv6 tip, and 6h+ refresh", () => {
  const ctrlSrc = stripEsm(readRel("mods/shared/player/controller.js"));
  const prSrc = stripEsm(readRel("mods/features/playbackRecovery.js"));

  const cfg = {
    enableAutoUnstall: true,
    enableSsaiRecovery: false,
    enableLongSessionRefresh: true,
    sabrFallbackMode: "auto",
  };
  const toasts = [];
  const loadVideoCalls = [];
  const qualityCalls = [];
  const store = {};
  let perfEntries = [
    {
      name: "https://rr1---sn.googlevideo.com/videoplayback?sabr=1&rn=12&expire=9999999999",
      responseStatus: 200,
      responseEnd: 9500,
      transferSize: 1024,
    },
  ];

  const video = {
    paused: false,
    ended: false,
    seeking: false,
    currentTime: 42,
    readyState: 4, // Silent freeze: readyState is HAVE_ENOUGH_DATA yet currentTime is stuck!
    buffered: { length: 1, start: () => 30, end: () => 70 },
    addEventListener() {},
    removeEventListener() {},
  };

  let debugInfo = "USDAI, SABR, vd:gp, wa, s:4 t:42.00 b:30.000-70.000 P";
  const player = {
    getStatsForNerds: () => ({ debug_info: debugInfo }),
    getCurrentTime: () => video.currentTime,
    getDuration: () => 600,
    seekTo: (t) => { video.currentTime = t; },
    loadVideoById: (a, b) => { loadVideoCalls.push([a, b]); },
    setPlaybackQualityRange: (minQ, maxQ) => { qualityCalls.push([minQ, maxQ]); },
  };

  const loc = { hash: "#/watch?v=sabrVid999", reload() {} };
  const win = {
    location: loc,
    performance: { now: () => 10000, getEntriesByType: () => perfEntries },
    addEventListener() {},
    removeEventListener() {},
  };

  const sandbox = {
    module: { exports: {} },
    console,
    Date,
    setTimeout,
    clearTimeout,
    window: win,
    performance: win.performance,
    location: loc,
    sessionStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    document: {
      body: {},
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {},
    },
    configRead: (k) => (k in cfg ? cfg[k] : undefined),
    configChangeEmitter: null,
    t: (k) => (k === "app.name" ? "AxoTube" : k),
    showToast: (title, msg) => toasts.push({ title, msg }),
    PlayerController: null,
    getCurrentPlayer: () => player,
    getCurrentVideo: () => video,
    getPlayerVideoId: () => "sabrVid999",
    onWatchEnter: () => () => {},
    onWatchLeave: () => () => {},
    isWatchPageActive: () => true,
    hasOpenOverlayInDom: () => false,
    isTextInputActive: () => false,
    registerKeyHandler: () => () => {},
    KEY_PRIORITIES: { RECOVERY: 40 },
    subscribeDom: () => () => {},
    subscribeRoute: () => () => {},
    scheduleInterval: () => () => {},
    scheduleTimeout: () => () => {},
  };

  vm.runInNewContext(
    ctrlSrc +
      "\n" +
      prSrc +
      "\nmodule.exports = { checkAutoUnstallTick, resetAutoUnstallStateForTests, parseSabrDebugInfo, countRecentSabrHttp200, applySabrFallbackMode, maybeShowIpv6TipToast, checkLongSessionRefresh, LONG_SESSION_REFRESH_MS, SABR_SILENT_NUDGE_MS, SABR_SILENT_RELOAD_MS };",
    sandbox
  );
  const pr = sandbox.module.exports;
  pr.resetAutoUnstallStateForTests();

  // Verify debug_info + HTTP 200 SABR parser
  const parsed = pr.parseSabrDebugInfo(player);
  assert.equal(parsed.isSabr, true);
  assert.equal(parsed.isUsdai, true);
  assert.equal(parsed.bufferStart, 30);
  assert.equal(parsed.bufferEnd, 70);
  assert.equal(pr.countRecentSabrHttp200(10000, 30000).count, 1);

  // Tick 1 (t=1000): establishes baseline currentTime=42
  assert.equal(pr.checkAutoUnstallTick(1000), "playing");
  // Tick 2 (t=3000): readyState=4 but currentTime still 42 -> SABR silent freeze stalling!
  assert.equal(pr.checkAutoUnstallTick(3000), "stalling");
  // Tick 3 (t=9500, >= 6s SABR nudge threshold): soft nudge +0.25s
  assert.equal(pr.checkAutoUnstallTick(9500), "nudged");
  assert.equal(video.currentTime, 42.25);
  // Tick 4 (t=16000, >= 12s SABR reload threshold): seamless loadVideoById at exact timestamp 42
  assert.equal(pr.checkAutoUnstallTick(16000), "reloaded");
  assert.deepEqual(loadVideoCalls[0], ["sabrVid999", 42]);

  // Opt-in fallback modes: progressive360p & guestHandoff
  const p360 = pr.applySabrFallbackMode("progressive360p", { player, videoId: "sabrVid999", seconds: 42, now: 20000 });
  assert.equal(p360, "progressive360p");
  assert.equal(win.__AXOTUBE_SABR_FORCE_ITAG__, 18);
  assert.deepEqual(qualityCalls[0], ["medium", "medium"]);

  const guest = pr.applySabrFallbackMode("guestHandoff", { player, videoId: "sabrVid999", seconds: 42, now: 21000 });
  assert.equal(guest, "guestHandoff");
  assert.equal(win.__AXOTUBE_GUEST_HANDOFF__.videoId, "sabrVid999");

  // IPv6 tip toast is rate-limited
  const tipCountBefore = toasts.length;
  assert.equal(pr.maybeShowIpv6TipToast("ATTESTATION_REQUIRED", 30000), true);
  assert.equal(pr.maybeShowIpv6TipToast("ATTESTATION_REQUIRED", 35000), false, "IPv6 tip must be rate-limited");
  assert.equal(toasts.length, tipCountBefore + 1);
  assert.ok(toasts[toasts.length - 1].msg.includes("IPv6"));

  // 6+ hour long-session mid-stream refresh (330 min = LONG_SESSION_REFRESH_MS)
  pr.resetAutoUnstallStateForTests();
  const baseTs = 100000;
  assert.equal(pr.checkLongSessionRefresh(baseTs, { player, video, videoId: "longVid1", seconds: 1200 }), false);
  video.readyState = 2; // natural buffer boundary after 5.5h
  const refreshed = pr.checkLongSessionRefresh(baseTs + pr.LONG_SESSION_REFRESH_MS + 1000, {
    player,
    video,
    videoId: "longVid1",
    seconds: 19800,
  });
  assert.equal(refreshed, true);
  assert.deepEqual(loadVideoCalls[loadVideoCalls.length - 1], ["longVid1", 19800]);
});
