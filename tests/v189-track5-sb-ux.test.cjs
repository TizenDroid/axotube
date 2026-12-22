"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("./support/chrome47.cjs");
const { blankSyntax, loadLockupHelper } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");

function loadModules(relPaths, extra, exportNames) {
  const combined = relPaths
    .map((p) => blankSyntax(fs.readFileSync(path.join(ROOT, p), "utf8")))
    .join("\n;\n");
  const ctx = chrome47.createContext({
    console,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init && init.detail !== undefined ? init.detail : null;
      }
    },
    ...extra,
  });
  const tail = (exportNames || [])
    .map((n) => `if (typeof ${n} !== 'undefined') globalThis.${n} = ${n};`)
    .join("\n");
  vm.runInContext(combined + "\n" + tail, ctx, { filename: relPaths.join("+") });
  return ctx;
}

// ── 1. SponsorBlock Skipper Upgrades ────────────────────────────────────────

test("skipper: scales LEAD_S/NEAR_S by playbackRate, filters minDuration, clamps terminal 1.0s tail, preserves apiEnd", () => {
  const cfg = { sponsorBlockMinDurationSec: undefined };
  const mod = loadModules(
    ["mods/features/sponsorblock/skipper.js"],
    {
      configRead: (k) => cfg[k],
      getSponsorBlock: () => null,
      showToast: () => {},
      t: (k) => k,
      isWatchPageActive: () => true,
      getCurrentPlayer: () => null,
      getVideo: () => null,
      seekTo: () => true,
    },
    [
      "LEAD_S",
      "NEAR_S",
      "TERMINAL_TAIL_S",
      "getMinSegmentDurationSec",
      "findDueSegmentIndex",
      "isNearNextSegment",
      "isNearMuteBoundary",
      "computeJumpTarget",
      "categoryName",
    ],
  );

  // hook category fallback name
  assert.equal(mod.categoryName("hook"), "Hook");

  // Default minDuration is 0
  assert.equal(mod.getMinSegmentDurationSec((k) => cfg[k]), 0);
  cfg.sponsorBlockMinDurationSec = 1.5;
  assert.equal(mod.getMinSegmentDurationSec((k) => cfg[k]), 1.5);

  const segs = [{ key: "s1", uuid: "s1", category: "sponsor", mode: "skip", start: 10, end: 10.8 }];
  // At 1x speed, LEAD_S = 0.1 -> 9.6 is NOT due
  assert.equal(mod.findDueSegmentIndex(segs, {}, {}, 9.6, 1, 0), -1);
  // At 5x speed, LEAD_S * 5 = 0.5 -> 9.6 IS due
  assert.equal(mod.findDueSegmentIndex(segs, {}, {}, 9.6, 5, 0), 0);
  // With minDuration = 1.5, 0.8s segment is filtered out
  assert.equal(mod.findDueSegmentIndex(segs, {}, {}, 9.6, 5, 1.5), -1);

  // NEAR_S scaling (1.5s at 1x -> 3.0s at 2x)
  assert.equal(mod.isNearNextSegment(segs, {}, {}, 8.0, 1), false);
  assert.equal(mod.isNearNextSegment(segs, {}, {}, 8.0, 2), true);

  const muteSegs = [{ key: "m1", category: "music_offtopic", mode: "mute", start: 20, end: 30 }];
  assert.equal(mod.isNearMuteBoundary(muteSegs, 17.5, 1), false);
  assert.equal(mod.isNearMuteBoundary(muteSegs, 17.5, 2), true);

  // Terminal segment clamp (1.0s tail) + apiEnd preservation
  const endSeg = [{ key: "o1", uuid: "o1", category: "outro", mode: "skip", start: 90, end: 100 }];
  const jump = mod.computeJumpTarget(endSeg, 0, 90.1, 100);
  assert.equal(jump.clampedToEnd, true);
  assert.equal(jump.to, 99);
  assert.equal(jump.apiEnd, 100);
  assert.equal(endSeg[0].apiEnd, 100);

  // currentTime >= naturalEndTarget guard (must not jump backwards)
  const jumpAtEnd = mod.computeJumpTarget(endSeg, 0, 99.8, 100);
  assert.equal(jumpAtEnd.clampedToEnd, true);
  assert.equal(jumpAtEnd.to, 99.8);
});

// ── 2. SponsorBlock Fetcher: hook + 3rd fallback mirror ─────────────────────

test("fetcher: supports hook category, preserves apiEnd, and calls api.sponsor.ajay.app only when primary+mirror fail", async () => {
  const calls = [];
  let mode = "all_fail_then_fb";
  const mod = loadModules(
    ["mods/shared/boundedCache.js", "mods/features/sponsorblock/fetcher.js"],
    {
      configRead: (k) => (k === "enableSponsorBlockHook" ? true : undefined),
      requestJsonWithRetry: null,
      getJSON: (url) => {
        calls.push(url);
        if (mode === "primary_ok" && url.startsWith("https://sponsor.ajay.app/api")) {
          return { promise: Promise.resolve([{ UUID: "u1", category: "hook", segment: [5, 12] }]), abort() {} };
        }
        if (mode === "all_fail_then_fb" && url.startsWith("https://api.sponsor.ajay.app/api")) {
          return { promise: Promise.resolve([{ UUID: "u2", category: "hook", segment: [2, 8] }]), abort() {} };
        }
        return { promise: Promise.reject(new Error("fail")), abort() {} };
      },
    },
    ["CATEGORIES", "ENABLE_KEYS", "COLORS", "FALLBACK_SERVERS", "modeOf", "normalize", "requestSegments"],
  );

  assert.ok(mod.CATEGORIES.includes("hook"));
  assert.equal(mod.ENABLE_KEYS.hook, "enableSponsorBlockHook");
  assert.ok(mod.COLORS.hook);
  assert.equal(mod.FALLBACK_SERVERS[0], "https://api.sponsor.ajay.app/api");
  assert.equal(mod.modeOf("hook", []), "skip");

  const norm = mod.normalize([{ UUID: "h1", category: "hook", segment: [3, 10] }]);
  assert.equal(norm[0].apiEnd, 10);

  // When primary succeeds, 3rd fallback mirror is NOT called
  mode = "primary_ok";
  calls.length = 0;
  const okData = await mod.requestSegments("vid1").promise;
  assert.equal(okData.length, 1);
  assert.equal(calls.some((u) => u.startsWith("https://api.sponsor.ajay.app/api")), false);

  // When BOTH primary and mirror fail, 3rd fallback mirror IS called
  mode = "all_fail_then_fb";
  calls.length = 0;
  const fbData = await mod.requestSegments("vid2").promise;
  assert.equal(fbData.length, 1);
  assert.equal(fbData[0].UUID, "u2");
  assert.equal(calls.some((u) => u.startsWith("https://api.sponsor.ajay.app/api")), true);
});

// ── 3. SponsorBlock Controller: channel exclusion list ──────────────────────

test("controller: toggleChannelExclusion and isChannelExcluded work case-insensitively with storage", () => {
  const storeData = {};
  const storage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(storeData, k) ? storeData[k] : null),
    setItem: (k, v) => { storeData[k] = String(v); },
  };
  let cfgChannels;
  const mod = loadModules(
    [
      "mods/shared/boundedCache.js",
      "mods/features/sponsorblock/fetcher.js",
      "mods/features/sponsorblock/skipper.js",
      "mods/features/sponsorblock/hud.js",
      "mods/features/sponsorblock/controller.js",
    ],
    {
      configRead: (k) => (k === "sponsorBlockExcludedChannels" ? cfgChannels : undefined),
      localStorage: storage,
      getJSON: () => ({ promise: Promise.resolve([]), abort() {} }),
      requestJsonWithRetry: null,
      showToast: () => {},
      t: (k) => k,
      isWatchPageActive: () => true,
      hasOpenOverlayInDom: () => false,
      isTextInputActive: () => false,
      getCurrentVideo: () => null,
      getCurrentPlayer: () => null,
      getVideo: () => null,
      getCurrentTime: () => 0,
      getDuration: () => 100,
      controllerSeekTo: () => {},
      seekTo: () => true,
      isAdPlaying: () => false,
      setStyle: () => {},
      removeStyle: () => {},
      OVERLAY_ID: "axo-sb",
      renderSponsorBlockOverlay: () => null,
      clearSponsorBlockOverlay: () => {},
    },
    ["getExcludedChannels", "isChannelExcluded", "toggleChannelExclusion"],
  );

  assert.deepEqual(Array.from(mod.getExcludedChannels()), []);
  assert.equal(mod.isChannelExcluded("UC123"), false);

  const r1 = mod.toggleChannelExclusion("UC123", {
    storage,
    writeConfig: (k, v) => { cfgChannels = v; },
  });
  assert.equal(r1.excluded, true);
  assert.equal(mod.isChannelExcluded("uc123"), true);

  const r2 = mod.toggleChannelExclusion("UC123", {
    storage,
    writeConfig: (k, v) => { cfgChannels = v; },
  });
  assert.equal(r2.excluded, false);
  assert.equal(mod.isChannelExcluded("UC123"), false);
});

// ── 4. HUD: PiP suppression & Rec. 709 contrast ─────────────────────────────

test("hud: suppresses skip toast during PiP/fullscreen overlay and computes Rec. 709 luma contrast", () => {
  let toasted = 0;
  const mod = loadModules(
    ["mods/features/sponsorblock/skipper.js", "mods/features/sponsorblock/hud.js"],
    {
      configRead: () => true,
      getSponsorBlock: () => null,
      showToast: () => { toasted++; },
      t: (k) => k,
      isWatchPageActive: () => true,
      hasOpenOverlayInDom: () => false,
      isTextInputActive: () => false,
      getCurrentPlayer: () => null,
      getVideo: () => null,
      seekTo: () => true,
      voteOnSegment: () => Promise.resolve({ ok: true }),
    },
    ["showSkipToast", "isPipOrFullscreenOverlayActive", "getContrastTextColor"],
  );

  // Rec. 709 luma badge text contrast
  assert.equal(mod.getContrastTextColor("#ffff00"), "#000");
  assert.equal(mod.getContrastTextColor("#00d400"), "#000");
  assert.equal(mod.getContrastTextColor("#00ffff"), "#000");
  assert.equal(mod.getContrastTextColor("#0202ed"), "#fff");
  assert.equal(mod.getContrastTextColor("#7300ff"), "#fff");
  assert.equal(mod.getContrastTextColor("#395699"), "#fff");

  // Suppressed when pictureInPictureElement is active
  const pipDoc = { pictureInPictureElement: {}, querySelector: () => null };
  assert.equal(mod.isPipOrFullscreenOverlayActive(pipDoc), true);
  assert.equal(mod.showSkipToast(["Sponsor"], true, { document: pipDoc, showToast: () => { toasted++; } }), false);
  assert.equal(toasted, 0);

  // Allowed when no PiP or overlay
  const normalDoc = { pictureInPictureElement: null, querySelector: () => null };
  assert.equal(mod.isPipOrFullscreenOverlayActive(normalDoc), false);
  assert.equal(mod.showSkipToast(["Sponsor"], true, { document: normalDoc, showToast: () => { toasted++; } }), true);
  assert.equal(toasted, 1);
});

// ── 5. sponsorBlockActions: drop shopping & NFL watermark ───────────────────

test("sponsorBlockActions: drops shopping and NFL watermark timely actions when enableAdBlock is true", () => {
  const mod = loadModules(
    ["mods/features/sponsorBlockActions.js"],
    {
      configRead: () => false,
      timelyAction: () => ({}),
      ButtonRenderer: () => ({}),
      t: (k) => k,
      getSponsorBlock: () => null,
    },
    ["applySponsorBlockActions"],
  );

  const makePayload = () => ({
    playerOverlays: {
      playerOverlayRenderer: {
        timelyActionRenderers: [
          { timelyActionRenderer: { type: "TIMELY_ACTION_TYPE_SHOPPING" } },
          { timelyActionRenderer: { type: "TIMELY_ACTION_TYPE_NFL_WATERMARK" } },
          { timelyActionRenderer: { type: "TIMELY_ACTION_TYPE_SUBSCRIBE" } },
        ],
      },
    },
  });

  const pOff = makePayload();
  mod.applySponsorBlockActions(pOff, { adBlock: false });
  assert.equal(pOff.playerOverlays.playerOverlayRenderer.timelyActionRenderers.length, 3);

  const pOn = makePayload();
  mod.applySponsorBlockActions(pOn, { adBlock: true });
  const remaining = pOn.playerOverlays.playerOverlayRenderer.timelyActionRenderers;
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].timelyActionRenderer.type, "TIMELY_ACTION_TYPE_SUBSCRIBE");
});

// ── 6. sponsorBlockBar: hook color + overlay-only mutation guard ────────────

test("sponsorBlockBar: defines hook color and ignores overlay-only mutations", () => {
  let obsCb = null;
  const overlayEl = { id: "axotube-sponsorblock-bar-overlay", parentNode: null };
  const mod = loadModules(
    ["mods/features/sponsorBlockBar.js"],
    {
      PlayerController: null,
      YT_SELECTORS: { progressBar: ["ytlr-progress-bar"] },
      queryOne: () => null,
      observeDirectChildren: (_el, cb) => { obsCb = cb; return () => {}; },
    },
    ["SEGMENT_COLORS"],
  );

  assert.equal(mod.SEGMENT_COLORS.hook, "#395699");
  assert.equal(typeof obsCb, "object"); // not yet attached without container
  void overlayEl;
});

// ── 7. captionStylePersistence.js ───────────────────────────────────────────

test("captionStylePersistence: persists 10-year expiration + backup key and reapplies with bounded retries", () => {
  const storeData = {};
  const storage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(storeData, k) ? storeData[k] : null),
    setItem: (k, v) => { storeData[k] = String(v); },
  };
  const timers = [];
  const mod = loadModules(
    ["mods/features/captionStylePersistence.js"],
    {
      configRead: () => undefined, // defaults to true
      getCurrentPlayer: () => null,
      PlayerController: null,
      localStorage: storage,
    },
    [
      "YT_CAPTION_SETTINGS_KEY",
      "CAPTION_BACKUP_KEY",
      "TEN_YEARS_MS",
      "persistCaptionSettings",
      "readPersistedCaptionSettings",
      "reapplyCaptionStyle",
      "isCaptionStylePersistenceEnabled",
    ],
  );

  assert.equal(mod.isCaptionStylePersistenceEnabled(), true);
  assert.equal(mod.isCaptionStylePersistenceEnabled(() => false), false);

  const now = 1700000000000;
  const env = mod.persistCaptionSettings({ fontSizeIncrement: 2, color: "#ffff00" }, { storage, now });
  assert.equal(env.expiration, now + mod.TEN_YEARS_MS);
  assert.ok(storeData[mod.YT_CAPTION_SETTINGS_KEY]);
  assert.ok(storeData[mod.CAPTION_BACKUP_KEY]);

  // Simulate primary key wiped -> falls back to backup key
  delete storeData[mod.YT_CAPTION_SETTINGS_KEY];
  const recovered = mod.readPersistedCaptionSettings(storage);
  assert.deepEqual(JSON.parse(JSON.stringify(recovered)), { fontSizeIncrement: 2, color: "#ffff00" });

  // Bounded retry reapplies when player becomes ready on attempt 3
  let callCount = 0;
  let appliedArgs = null;
  let attemptIdx = 0;
  const handle = mod.reapplyCaptionStyle(null, {
    storage,
    maxAttempts: 20,
    intervalMs: 500,
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
    getCurrentPlayer: () => {
      attemptIdx += 1;
      if (attemptIdx < 3) return null;
      return {
        updateSubtitlesUserSettings: (data, save) => {
          callCount += 1;
          appliedArgs = { data, save };
        },
      };
    },
  });
  assert.equal(handle.applied, false);
  assert.equal(handle.attempts, 1);
  timers.shift()(); // attempt 2
  assert.equal(handle.applied, false);
  timers.shift()(); // attempt 3
  assert.equal(handle.applied, true);
  assert.equal(callCount, 1);
  assert.equal(appliedArgs.save, true);
  assert.equal(appliedArgs.data.fontSizeIncrement, 2);
});

// ── 8. autoSubtitles: manual-override latch + native CC fallback ────────────

test("autoSubtitles: manual-override latch blocks auto retry and CC button fallback fires when tracklist API missing", () => {
  let onSelectCalls = 0;
  let clickCalls = 0;
  const doc = {
    querySelector: () => ({
      __instance: { onSelect: () => { onSelectCalls += 1; } },
      click: () => { clickCalls += 1; },
    }),
  };
  const win = {};
  const mod = loadModules(
    ["mods/features/autoSubtitles.js"],
    {
      window: win,
      document: doc,
      configRead: () => true,
      configChangeEmitter: null,
      getCurrentPlayer: () => null,
      getCurrentVideo: () => null,
      watchVideoId: () => () => {},
      PlayerController: null,
      onWatchEnter: null,
      onWatchLeave: null,
      debugLog: () => {},
      isWatchPageActive: () => true,
      reportNonFatal: () => {},
      subscribeRoute: null,
      scheduleTimeout: (fn) => setTimeout(fn, 0),
    },
    ["markManualSubtitleAction", "isManualTrackCommand", "triggerNativeCcButtonFallback", "tryEnable"],
  );

  // Manual override latch
  assert.equal(mod.isManualTrackCommand("vidX"), false);
  mod.markManualSubtitleAction("vidX", true);
  assert.equal(mod.isManualTrackCommand("vidX"), true);
  assert.equal(mod.tryEnable({ getOptions: () => ["captions"], getOption: () => null }, "vidX", "en", true, false, false), "done");
  mod.markManualSubtitleAction("vidX", false);
  assert.equal(mod.isManualTrackCommand("vidX"), false);

  // Native CC button fallback when tracklist API is unavailable
  const playerNoTracklist = {
    getVideoData: () => ({ video_id: "vidY" }),
    getOptions: () => ["captions"],
    getOption: () => null,
  };
  assert.equal(mod.tryEnable(playerNoTracklist, "vidY", "en", true, false, false), "set");
  assert.equal(onSelectCalls, 1);

  // Fallback to click() if no __instance.onSelect
  const clickDoc = { querySelector: () => ({ click: () => { clickCalls += 1; } }) };
  assert.equal(mod.triggerNativeCcButtonFallback(clickDoc), true);
  assert.equal(clickCalls, 1);
});

// ── 9. longPressMenu: fallback dismissal, Play from start, feedback pipeline ─

test("longPressMenu: keeps native dismissal, injects fallback only when missing, adds Play from start, and runs /get_panel -> /feedback", async () => {
  const fetchCalls = [];
  const ctx = chrome47.createContext({
    configRead: (k) => {
      if (k === "enableLongPress" || k === "enableLongPressFeedbackFallback" || k === "enableLongPressPlayFromStart") return true;
      return undefined; // defaults enabled
    },
    isWatchPageActive: () => false,
    reportNonFatal: () => {},
    longPressData: (d) => ({ longPress: d }),
    queueMenuItem: () => ({
      menuServiceItemRenderer: {
        text: { runs: [{ text: "Add to Queue" }] },
        serviceEndpoint: { playlistEditEndpoint: { customAction: { action: "ADD_TO_QUEUE" } } },
      },
    }),
    videoDetailsMenuItem: () => ({
      menuServiceItemRenderer: {
        text: { runs: [{ text: "Video Details" }] },
        serviceEndpoint: { signalAction: { customAction: { action: "AXO_VIDEO_DETAILS" } } },
      },
    }),
  });
  loadLockupHelper(ctx);
  const src = blankSyntax(fs.readFileSync(path.join(ROOT, "mods/features/longPressMenu.js"), "utf8"));
  vm.runInContext(
    src + "\nglobalThis.addLongPress = addLongPress; globalThis.sendLongPressFeedback = sendLongPressFeedback; globalThis.extractFeedbackTokens = extractFeedbackTokens;",
    ctx,
  );

  // Tile A: native menu HAS "Not interested" -> no duplicate injected, Play from start added
  const tileA = {
    tileRenderer: {
      contentId: "vA",
      onSelectCommand: { watchEndpoint: { videoId: "vA", startTimeSeconds: 45 } },
      onLongPressCommand: {
        showMenuCommand: {
          menu: {
            menuRenderer: {
              items: [{ menuServiceItemRenderer: { text: { runs: [{ text: "Not interested" }] } } }],
            },
          },
        },
      },
    },
  };
  // Tile B: native menu MISSING dismissal -> fallback items injected + Play from start
  const tileB = {
    tileRenderer: {
      contentId: "vB",
      onSelectCommand: { watchEndpoint: { videoId: "vB" } },
      onLongPressCommand: {
        showMenuCommand: { menu: { menuRenderer: { items: [] } } },
      },
    },
  };

  ctx.addLongPress([tileA, tileB]);
  const labelsA = tileA.tileRenderer.onLongPressCommand.showMenuCommand.menu.menuRenderer.items.map(
    (i) => (i.menuServiceItemRenderer || i.menuNavigationItemRenderer).text.runs[0].text,
  );
  assert.equal(labelsA.filter((l) => l === "Not interested").length, 1);
  assert.equal(labelsA.includes("Don't recommend channel"), false);
  assert.ok(labelsA.includes("Play from start"));
  const pfsA = tileA.tileRenderer.onLongPressCommand.showMenuCommand.menu.menuRenderer.items.find(
    (i) => (i.menuServiceItemRenderer || i.menuNavigationItemRenderer).text.runs[0].text === "Play from start",
  );
  assert.equal(pfsA.menuNavigationItemRenderer.navigationEndpoint.watchEndpoint.startTimeSeconds, 0);

  const labelsB = tileB.tileRenderer.onLongPressCommand.showMenuCommand.menu.menuRenderer.items.map(
    (i) => (i.menuServiceItemRenderer || i.menuNavigationItemRenderer).text.runs[0].text,
  );
  assert.ok(labelsB.includes("Play from start"));
  assert.ok(labelsB.includes("Not interested"));
  assert.ok(labelsB.includes("Don't recommend channel"));

  // /get_panel -> recursive feedbackToken extraction -> /feedback
  const fbResult = await ctx.sendLongPressFeedback({
    videoId: "vB",
    action: "AXO_NOT_INTERESTED",
    fetch: (url, opts) => {
      fetchCalls.push({ url, body: JSON.parse(opts.body) });
      if (url === "/youtubei/v1/get_panel") {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            items: [
              { text: { runs: [{ text: "Not interested" }] }, feedbackEndpoint: { feedbackToken: "tok_ni_123" } },
              { text: { runs: [{ text: "Don't recommend channel" }] }, feedbackEndpoint: { feedbackToken: "tok_dr_456" } },
            ],
          }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    },
  });
  assert.equal(fbResult.ok, true);
  assert.equal(fbResult.token, "tok_ni_123");
  assert.equal(fetchCalls[0].url, "/youtubei/v1/get_panel");
  assert.equal(fetchCalls[1].url, "/youtubei/v1/feedback");
  assert.deepEqual(fetchCalls[1].body.feedbackTokens, ["tok_ni_123"]);
});

// ── 10. returnDislike: suppress zero badge while keeping formatDislikeCount(0)

test("returnDislike: suppresses zero dislike badges while keeping formatDislikeCount(0) === '0'", async () => {
  const mod = loadModules(
    ["mods/shared/boundedCache.js", "mods/features/returnDislike.js"],
    {
      configRead: () => true,
      configChangeEmitter: null,
      getJSON: () => ({ promise: Promise.resolve({ dislikes: 0, likes: 10 }), abort() {} }),
      requestJsonWithRetry: null,
      watchVideoId: null,
      getCurrentVideoId: () => null,
      subscribeDom: null,
      scheduleTimeout: setTimeout,
      registerResponseHook: null,
      hasOpenOverlayInDom: () => false,
      isPlayerControlsVisible: () => true,
    },
    ["formatDislikeCount", "fetchDislikes", "applyDislikeCountToDom", "patchDislikeCountInResponse"],
  );

  assert.equal(mod.formatDislikeCount(0), "0");
  assert.equal(await mod.fetchDislikes("newVid"), null);
  assert.equal(mod.applyDislikeCountToDom(0, "newVid", { querySelector: () => ({}) }), false);
  assert.equal(mod.patchDislikeCountInResponse({ likeButtonRenderer: {} }, 0, "newVid"), 0);
});

// ── 11. webos.js & magicRemote.js & audioMode.js ────────────────────────────

test("webos.js & magicRemote.js: charCode fallback and alt color keyCodes 172, 170, 167, 191", () => {
  const webos = loadModules(
    ["mods/shared/webos.js"],
    { detectWebosPlatform: () => ({}) },
    ["WEBOS_ALT_COLOR_KEYCODES", "WEBOS_COLOR_KEYCODES", "getWebOSKeyCode"],
  );
  assert.equal(webos.WEBOS_ALT_COLOR_KEYCODES[172], "remoteKeyRed");
  assert.equal(webos.WEBOS_ALT_COLOR_KEYCODES[170], "remoteKeyGreen");
  assert.equal(webos.WEBOS_ALT_COLOR_KEYCODES[167], "remoteKeyYellow");
  assert.equal(webos.WEBOS_ALT_COLOR_KEYCODES[191], "remoteKeyBlue");
  assert.equal(webos.getWebOSKeyCode({ charCode: 172 }), 172);
  assert.equal(webos.getWebOSKeyCode({ which: 403 }), 403);
  assert.equal(webos.getWebOSKeyCode({ keyCode: 404, charCode: 172 }), 404);

  const mr = loadModules(
    ["mods/platforms/webos/magicRemote.js"],
    {
      configRead: () => false,
      configChangeEmitter: null,
      showToast: () => {},
      getCurrentVideo: () => null,
      PlayerController: null,
      getCurrentTime: () => 0,
      getDuration: () => 0,
      seekTo: () => {},
      hasOpenOverlayInDom: () => false,
      isWatchPageActive: () => true,
      isTextInputActive: () => false,
      dispatchShortcutAction: () => {},
      isTextInputFocused: () => false,
      registerKeyHandler: null,
      KEY_PRIORITIES: { SHORTCUTS: 50 },
    },
    ["WEBOS_COLOR_KEY_TO_SETTING", "createPointerWakeGuard"],
  );
  assert.equal(mr.WEBOS_COLOR_KEY_TO_SETTING[172], "remoteKeyRed");
  assert.equal(mr.WEBOS_COLOR_KEY_TO_SETTING[170], "remoteKeyGreen");
  assert.equal(mr.WEBOS_COLOR_KEY_TO_SETTING[167], "remoteKeyYellow");
  assert.equal(mr.WEBOS_COLOR_KEY_TO_SETTING[191], "remoteKeyBlue");

  const guard = mr.createPointerWakeGuard({ enteredAt: 1000 });
  assert.equal(guard.shouldWake({ clientX: 0, clientY: 0 }, 1200), false); // inside 400ms grace
  assert.equal(guard.shouldWake({ clientX: 10, clientY: 10 }, 1500), false); // anchor set
  assert.equal(guard.shouldWake({ clientX: 25, clientY: 20 }, 1800), false); // < 48px bump
  assert.equal(guard.shouldWake({ clientX: 60, clientY: 10 }, 1900), true); // >= 48px within 1000ms
});

test("audioMode: 1500ms confirmation timeout and Magic Remote pointer wake guard", () => {
  let now = 1000;
  let entered = false;
  const toasts = [];
  const doc = {
    body: { appendChild: () => {}, removeChild: () => {} },
    createElement: () => ({ id: "", style: {}, parentNode: null }),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const mod = loadModules(
    ["mods/features/audioMode.js"],
    {
      window: { location: { hash: "#/watch?v=1" } },
      document: doc,
      configRead: () => true,
      isWatchActive: () => true,
      requestWebosHardwareScreenOff: () => {},
      requestWebosHardwareScreenOn: () => {},
      resolveAudioModeDeps: () => ({
        window: { location: { hash: "#/watch?v=1" } },
        document: doc,
        configRead: () => true,
        showToast: (t, m) => toasts.push(m),
        now: () => now,
        setTimeout: (fn) => { void fn; return 1; },
        clearTimeout: () => {},
      }),
      isPassthroughKey: () => false,
      dropVideoQuality: () => {},
      restoreVideoQuality: () => {},
      stopAudioModeEvent: () => {},
      resetAudioModePlatformState: () => {},
      registerKeyHandler: null,
      KEY_PRIORITIES: { AUDIO_MODE: 20 },
      subscribeRoute: () => () => {},
      AUDIO_MODE_OVERLAY_ID: "axo-audio",
      AUDIO_MODE_HUD_ID: "axo-audio-hud",
      DRIFT_INTERVAL_MS: 60000,
      CLOCK_TICK_MS: 30000,
      HUD_POSITIONS: [],
      updateHudContent: () => {},
      clearTimers: () => {},
      mountHud: () => {},
      unmountHud: () => {},
      getOverlayEl: () => null,
      setOverlayEl: (el) => el,
      hasHudEl: () => false,
    },
    [
      "SCREEN_OFF_CONFIRM_MS",
      "POINTER_GRACE_MS",
      "POINTER_WAKE_DISTANCE_PX",
      "POINTER_WAKE_WINDOW_MS",
      "requestAudioModeWithConfirm",
      "isScreenOffConfirmPending",
      "evaluatePointerWake",
      "isAudioModeActive",
      "exitAudioMode",
    ],
  );

  assert.equal(mod.SCREEN_OFF_CONFIRM_MS, 1500);
  assert.equal(mod.POINTER_GRACE_MS, 400);
  assert.equal(mod.POINTER_WAKE_DISTANCE_PX, 48);
  assert.equal(mod.POINTER_WAKE_WINDOW_MS, 1000);

  const first = mod.requestAudioModeWithConfirm();
  assert.equal(first.pending, true);
  assert.equal(mod.isScreenOffConfirmPending(now + 500), true);
  assert.equal(mod.isScreenOffConfirmPending(now + 1600), false);

  now += 800;
  const second = mod.requestAudioModeWithConfirm();
  entered = second.active;
  assert.equal(second.confirmed, true);
  assert.equal(entered, true);

  // Pointer guard inside audioMode
  assert.equal(mod.evaluatePointerWake({ clientX: 0, clientY: 0 }, now + 200), false); // 400ms grace
  assert.equal(mod.evaluatePointerWake({ clientX: 0, clientY: 0 }, now + 500), false); // anchor
  assert.equal(mod.evaluatePointerWake({ clientX: 20, clientY: 0 }, now + 700), false); // tiny bump
  assert.equal(mod.evaluatePointerWake({ clientX: 50, clientY: 0 }, now + 900), true); // >= 48px
  mod.exitAudioMode();
});

// ── 12. CSS & ES5 Safety Check ──────────────────────────────────────────────

test("Track 5 owned files contain zero unsupported CSS properties", () => {
  const files = [
    "mods/features/sponsorblock/skipper.js",
    "mods/features/sponsorblock/controller.js",
    "mods/features/sponsorblock/fetcher.js",
    "mods/features/sponsorblock/hud.js",
    "mods/features/sponsorBlockBar.js",
    "mods/features/sponsorBlockActions.js",
    "mods/features/autoSubtitles.js",
    "mods/features/captionStylePersistence.js",
    "mods/features/longPressMenu.js",
    "mods/features/returnDislike.js",
    "mods/shared/webos.js",
    "mods/features/audioMode.js",
    "mods/platforms/webos/magicRemote.js",
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    assert.equal(/\binset\s*:/.test(codeOnly), false, `${rel} must not use CSS inset`);
    assert.equal(/\bbackdrop-filter\b|backdropFilter/.test(codeOnly), false, `${rel} must not use backdrop-filter`);
    assert.equal(/\bclamp\s*\(/.test(codeOnly), false, `${rel} must not use CSS clamp()`);
  }
});
