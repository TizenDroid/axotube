const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const { injectRuntimeBuses } = require("../support/runtime-buses.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");

function loadInto(context, filename, trailing) {
  const code = fs
    .readFileSync(path.join(ROOT, filename), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  vm.runInContext(code + (trailing || ""), context, { filename });
}

test("playerLifecycle ignores pure playback noise mutations and includes player on timeTick", () => {
  let domCb = null;
  let queryPlayerCalls = 0;
  let queryVideoCalls = 0;
  let overlayChecks = 0;
  const videoListeners = {};
  const video = {
    isConnected: true,
    paused: false,
    ended: false,
    currentTime: 12,
    duration: 120,
    playbackRate: 1,
    addEventListener(type, fn) {
      videoListeners[type] = fn;
    },
    removeEventListener(type) {
      delete videoListeners[type];
    },
  };
  const player = {
    isConnected: true,
    seekTo() {},
    getVideoData: () => ({ video_id: "vid12345678" }),
    getCurrentTime: () => video.currentTime,
    getDuration: () => video.duration,
    getPlaybackRate: () => video.playbackRate,
  };
  const doc = {
    body: {},
    documentElement: {},
    readyState: "complete",
    addEventListener() {},
    removeEventListener() {},
    getElementById(id) {
      if (id === "movie_player") {
        queryPlayerCalls++;
        return player;
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "video") {
        queryVideoCalls++;
        return [video];
      }
      return [];
    },
    querySelector() {
      return null;
    },
  };
  const win = {
    location: { hash: "#/watch?v=vid12345678", href: "https://youtube.com/tv#/watch?v=vid12345678" },
    addEventListener() {},
    removeEventListener() {},
  };
  const ctx = injectRuntimeBuses(
    chrome47.createContext({
      document: doc,
      window: win,
      location: win.location,
      console: { warn() {}, error() {}, log() {} },
      setTimeout: () => 1,
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {},
      subscribeDom(cb) {
        domCb = cb;
        return () => {
          domCb = null;
        };
      },
      hasOpenOverlayInDom() {
        overlayChecks++;
        return false;
      },
      isWatchPageActive: () => true,
      isInlinePreviewVideo: () => false,
    }),
  );

  loadInto(ctx, "mods/shared/scheduler.js");
  loadInto(ctx, "mods/shared/player/discovery.js");
  loadInto(ctx, "mods/shared/player/eventBus.js");
  loadInto(ctx, "mods/shared/player/controller.js");
  loadInto(
    ctx,
    "mods/shared/playerLifecycle.js",
    "\nglobalThis.__pc = PlayerController;",
  );

  const ticks = [];
  const unsub = vm.runInContext(
    "globalThis.__pc.on('timeTick', function (e) { globalThis.__ticks.push(e); })",
    Object.assign(ctx, { __ticks: ticks }),
  );

  assert.equal(typeof domCb, "function");
  const basePlayerCalls = queryPlayerCalls;
  const baseVideoCalls = queryVideoCalls;
  const baseOverlayChecks = overlayChecks;

  // Subtitle characterData + progress bar style noise must not re-query DOM or overlays.
  domCb([
    { type: "characterData", target: { tagName: "SPAN" } },
    { type: "attributes", attributeName: "style", target: { tagName: "YTLR-PROGRESS-BAR" } },
    { type: "attributes", attributeName: "aria-valuenow", target: { tagName: "DIV" } },
  ]);
  assert.equal(queryPlayerCalls, basePlayerCalls);
  assert.equal(queryVideoCalls, baseVideoCalls);
  assert.equal(overlayChecks, baseOverlayChecks);

  // Structural childList mutations must still trigger overlay detection.
  domCb([{ type: "childList", target: { tagName: "YTLR-OVERLAY-STAGE" } }]);
  assert.ok(overlayChecks > baseOverlayChecks);

  // timeTick event carries cached player reference.
  assert.equal(typeof videoListeners.timeupdate, "function");
  video.currentTime = 15;
  videoListeners.timeupdate();
  assert.equal(ticks.length, 1);
  assert.equal(ticks[0].player, player);

  unsub();
});

test("preferredVideoQuality seedYtPlayerQuality skips duplicate default localStorage writes", () => {
  let writes = 0;
  const store = {};
  const ctx = chrome47.createContext({
    configRead: (key) => (key === "preferredVideoQuality" ? "1080p" : null),
    localStorage: {
      setItem(k, v) {
        writes++;
        store[k] = v;
      },
      getItem: (k) => store[k] || null,
    },
    console: { warn() {}, error() {}, log() {} },
  });
  loadInto(
    ctx,
    "mods/features/preferredVideoQuality.js",
    "\nglobalThis.__seed = seedYtPlayerQuality;",
  );
  assert.equal(ctx.__seed(), true);
  assert.equal(writes, 1);
  assert.equal(ctx.__seed(), true);
  assert.equal(writes, 1, "duplicate default seed call must skip localStorage.setItem");

  // External overwrite (e.g., manual quality change in YT UI) or storage clear must re-seed.
  store["yt-player-quality"] = JSON.stringify({ data: "{\"quality\":360}" });
  assert.equal(ctx.__seed(), true);
  assert.equal(writes, 2);
  delete store["yt-player-quality"];
  assert.equal(ctx.__seed(), true);
  assert.equal(writes, 3);
});

test("cdnResilience playbackGuard skips querying video on non-watch routes", () => {
  let queries = 0;
  const ctx = chrome47.createContext({
    configRead: () => true,
    debugLog() {},
    location: { hash: "#/browse" },
    document: {
      querySelector() {
        queries++;
        return null;
      },
    },
    console: { warn() {}, error() {}, log() {} },
  });
  loadInto(
    ctx,
    "mods/features/cdnResilience.js",
    "\nglobalThis.__guard = playbackGuard;",
  );
  assert.equal(ctx.__guard(1000), "idle");
  assert.equal(queries, 0);
});

test("chapters overlay skips getElementById when pill/hint are unmounted and no doc override is passed", () => {
  let lookups = 0;
  const ctx = chrome47.createContext({
    configRead: () => true,
    showToast() {},
    t: (_k, f) => f || _k,
    document: {
      getElementById() {
        lookups++;
        return null;
      },
    },
    window: { location: { hash: "#/watch?v=abc" } },
    console: { warn() {}, error() {}, log() {} },
  });
  loadInto(
    ctx,
    "mods/features/chapters/overlay.js",
    "\nglobalThis.__ov = { evaluateChapterPill, syncChapterChannelHint };",
  );
  assert.equal(ctx.__ov.evaluateChapterPill({ currentTime: 5 }), false);
  assert.equal(ctx.__ov.syncChapterChannelHint(), false);
  assert.equal(lookups, 0);
});

test("cdnResilience fetch wrapper bypasses promise wrapping for non-videoplayback URLs", () => {
  const sentinel = { thenCalls: 0, then() { this.thenCalls++; return this; } };
  const calls = [];
  const win = {
    fetch() {
      calls.push(arguments.length);
      return sentinel;
    },
  };
  const ctx = chrome47.createContext({
    window: win,
    configRead: () => true,
    debugLog() {},
    scheduleInterval: () => () => {},
    console: { warn() {}, error() {}, log() {} },
  });
  loadInto(
    ctx,
    "mods/features/cdnResilience.js",
    "\ninitCdnResilience(); globalThis.__destroyCdn = destroyCdnResilience;",
  );
  const res1 = win.fetch("https://www.youtube.com/youtubei/v1/browse");
  const res2 = win.fetch({ url: "https://i.ytimg.com/vi/abc/hqdefault.jpg" }, { method: "GET" });
  assert.equal(res1, sentinel);
  assert.equal(res2, sentinel);
  assert.equal(sentinel.thenCalls, 0);
  assert.deepEqual(calls, [1, 2]);
  ctx.__destroyCdn();
});

test("mostReplayedHeatmap stops calling getBoundingClientRect while controls are hidden", () => {
  let rectCalls = 0;
  let listenerMap = {};
  const track = {
    tagName: "DIV",
    id: "",
    children: [],
    style: {},
    querySelector: () => null,
    getBoundingClientRect() {
      rectCalls++;
      return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
    },
  };
  const overlayEl = {
    id: "axotube-most-replayed-heatmap",
    style: { bottom: "29px" },
    parentNode: null,
    firstChild: { nodeType: 1 },
    getAttribute: () => "2|10000|50|",
    setAttribute() {},
  };
  const anchor = {
    tagName: "YTLR-PROGRESS-BAR",
    isConnected: true,
    children: [track],
    style: { position: "relative" },
    appendChild(el) {
      el.parentNode = anchor;
    },
    getBoundingClientRect() {
      rectCalls++;
      return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
    },
  };
  overlayEl.parentNode = anchor;
  const doc = {
    body: { classList: { contains: () => false } },
    getElementById: (id) => (id === "axotube-most-replayed-heatmap" ? overlayEl : null),
    querySelector: (sel) => (sel === "ytlr-progress-bar" ? anchor : null),
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener() {},
    removeEventListener() {},
  };
  let nowVal = 1000;
  const fakeDate = function () { return new Date(nowVal); };
  fakeDate.now = () => nowVal;

  const ctx = chrome47.createContext({
    Date: fakeDate,
    window: win,
    document: doc,
    configRead: () => true,
    configChangeEmitter: null,
    registerResponseHook: () => () => {},
    getCurrentVideoId: () => "vid12345678",
    getCurrentTime: () => 10,
    getDuration: () => 100,
    seekTo() {},
    setStyle() {},
    removeStyle() {},
    showToast() {},
    getSponsorBlock: () => null,
    getProxyUrl: () => "",
    scheduleTimeout: () => () => {},
    observeDirectChildren: () => () => {},
    hasOpenOverlayInDom: () => false,
    PlayerController: {
      on(ev, fn) {
        listenerMap[ev] = fn;
        return () => { delete listenerMap[ev]; };
      },
    },
    console: { warn() {}, error() {}, log() {} },
  });
  loadInto(ctx, "mods/features/mostReplayedHeatmap/parser.js");
  loadInto(
    ctx,
    "mods/features/mostReplayedHeatmap.js",
    "\nglobalThis.__hm = { initMostReplayedHeatmap, destroyMostReplayedHeatmap, syncHeatmapPosition };",
  );
  ctx.__hm.initMostReplayedHeatmap();

  // First call with 0x0 rect records hidden throttle (1.5s); immediate repeats skip getBoundingClientRect.
  ctx.__hm.syncHeatmapPosition(overlayEl, anchor);
  assert.equal(rectCalls, 2);
  ctx.__hm.syncHeatmapPosition(overlayEl, anchor);
  ctx.__hm.syncHeatmapPosition(overlayEl, anchor);
  assert.equal(rectCalls, 2);

  // timeTick within the 1.5s throttle skips measuring; after 5s it retries so returning controls recover.
  nowVal = 2000;
  listenerMap.timeTick();
  assert.equal(rectCalls, 2);
  nowVal = 6000;
  listenerMap.timeTick();
  assert.equal(rectCalls, 4);

  ctx.__hm.destroyMostReplayedHeatmap();
});

test("enableAutoSubtitles defaults to false in settings/subtitles.json and generated manifest", () => {
  const src = JSON.parse(fs.readFileSync(path.join(ROOT, "settings/subtitles.json"), "utf8"));
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "settings-manifest.json"), "utf8"));
  assert.equal(src.enableAutoSubtitles.default, false);
  assert.equal(manifest.settings.enableAutoSubtitles.default, false);
  assert.ok(manifest.settings.enableAutoSubtitles.label.length <= 24);
});

test("watchLeave teardown skips DOM scans when returnDislike, exactUploadDate, sponsorBlockBar, and sb HUD never mounted", () => {
  let qsaCalls = 0;
  let gidCalls = 0;
  const doc = {
    querySelectorAll() {
      qsaCalls++;
      return [];
    },
    getElementById() {
      gidCalls++;
      return null;
    },
    querySelector() {
      return null;
    },
    body: null,
  };
  const makeCtx = () =>
    chrome47.createContext({
      document: doc,
      window: { location: { hash: "#/" } },
      configRead: () => false,
      configChangeEmitter: null,
      createBoundedCache: () => ({ get() {}, set() {}, delete() {}, clear() {} }),
      getJSON: () => ({ promise: Promise.resolve(null), abort() {} }),
      requestJsonWithRetry: () => ({ promise: Promise.resolve(null), abort() {} }),
      watchVideoId: () => () => {},
      subscribeDom: () => () => {},
      scheduleTimeout: () => () => {},
      registerResponseHook: () => () => {},
      hasOpenOverlayInDom: () => false,
      isPlayerControlsVisible: () => false,
      isWatchPageActive: () => false,
      PlayerController: { on: () => () => {} },
      getCurrentPlayer: () => null,
      getPlayerVideoId: () => null,
      subscribeElement: () => () => {},
      subscribeRoute: () => () => {},
      observeDirectChildren: () => () => {},
      queryOne: () => null,
      YT_SELECTORS: { progressBar: ["ytlr-progress-bar"] },
      showToast() {},
      t: (_k, f) => f || _k,
      console: { warn() {}, error() {}, log() {} },
    });
  const c1 = makeCtx();
  loadInto(c1, "mods/features/returnDislike.js", "\nglobalThis.__clearRyd = clearDislikeDisplay;");
  c1.__clearRyd();
  const c2 = makeCtx();
  loadInto(c2, "mods/features/exactUploadDate.js", "\nglobalThis.__clearDate = removeExactUploadDateFromDom;");
  c2.__clearDate();
  const c3 = makeCtx();
  loadInto(c3, "mods/features/sponsorBlockBar.js", "\nglobalThis.__clearSbBar = clearSponsorBlockOverlay;");
  c3.__clearSbBar();
  const c4 = makeCtx();
  loadInto(
    c4,
    "mods/features/sponsorblock/hud.js",
    "\nglobalThis.__clearSbHud = function(){ hideSkipNotice(); hideMutePill(); unmountFullSponsorBadge(); };",
  );
  c4.__clearSbHud();
  assert.equal(qsaCalls, 0);
  assert.equal(gidCalls, 2); // hideMutePill + unmountFullSponsorBadge always check DOM; hideSkipNotice skips via flag
});

test("R3 mostReplayedHeatmap & sponsorBlockBar: clear* falls back to getElementById when detached ref exists or render throws after appendChild", () => {
  // 1) mostReplayedHeatmap: detached ref + mid-render throw after appendChild
  let hmGidCalls = 0;
  let hmAppended = null;
  let hmThrowOnPath = false;
  const hmFallbackEl = {
    id: "axotube-most-replayed-heatmap",
    parentNode: {
      removed: false,
      removeChild(el) {
        if (el === hmFallbackEl) {
          this.removed = true;
          el.parentNode = null;
        }
      },
    },
  };
  const hmAnchor = {
    tagName: "YTLR-PROGRESS-BAR",
    isConnected: true,
    children: [],
    style: { position: "relative" },
    appendChild(el) {
      hmAppended = el;
      el.parentNode = hmAnchor;
    },
    removeChild(el) {
      if (el.parentNode === hmAnchor) el.parentNode = null;
    },
    getBoundingClientRect: () => ({ top: 0, bottom: 30, left: 0, right: 1000, width: 1000, height: 30 }),
  };
  let useHmFallback = false;
  const hmDoc = {
    body: { classList: { contains: () => false } },
    getElementById(id) {
      hmGidCalls += 1;
      if (id === "axotube-most-replayed-heatmap") return useHmFallback ? hmFallbackEl : hmAppended;
      return null;
    },
    querySelector: (sel) => (sel === "ytlr-progress-bar" ? hmAnchor : null),
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, removeChild() {} }),
    createElementNS: () => {
      if (hmThrowOnPath) throw new Error("mid-render SVG failure");
      return { style: {}, setAttribute() {}, appendChild() {} };
    },
  };
  const hmCtx = chrome47.createContext({
    window: { innerWidth: 1280, innerHeight: 720, addEventListener() {}, removeEventListener() {} },
    document: hmDoc,
    configRead: () => true,
    configChangeEmitter: null,
    registerResponseHook: () => () => {},
    getCurrentVideoId: () => "vid12345678",
    getCurrentTime: () => 0,
    getDuration: () => 100,
    seekTo() {},
    setStyle() {},
    removeStyle() {},
    showToast() {},
    getSponsorBlock: () => null,
    getProxyUrl: () => "",
    scheduleTimeout: () => () => {},
    observeDirectChildren: () => () => {},
    hasOpenOverlayInDom: () => false,
    PlayerController: { on: () => () => {} },
    console: { warn() {}, error() {}, log() {} },
  });
  loadInto(hmCtx, "mods/features/mostReplayedHeatmap/parser.js");
  loadInto(
    hmCtx,
    "mods/features/mostReplayedHeatmap.js",
    "\nglobalThis.__hm = { renderHeatmapOverlay, clearHeatmapOverlay };",
  );

  // Case A: render throws AFTER appendChild -> clearHeatmapOverlay must still remove appended node via getElementById fallback
  hmThrowOnPath = true;
  assert.throws(() => {
    hmCtx.__hm.renderHeatmapOverlay(
      [{ startSec: 0, endSec: 10, intensity: 0.9 }, { startSec: 10, endSec: 20, intensity: 0.4 }],
      100,
    );
  }, /mid-render SVG failure/);
  assert.ok(hmAppended && hmAppended.parentNode === hmAnchor);
  const gidBeforeClear = hmGidCalls;
  assert.equal(hmCtx.__hm.clearHeatmapOverlay(), true);
  assert.equal(hmAppended.parentNode, null, "appended heatmap removed after mid-render throw");
  assert.ok(hmGidCalls >= gidBeforeClear, "clearHeatmapOverlay cleaned up appended element");

  // Case B: if mountedHeatmapEl becomes detached (parentNode === null) while a real DOM node still exists, clearHeatmapOverlay falls back to getElementById
  hmThrowOnPath = false;
  hmAppended = null;
  const rendered = hmCtx.__hm.renderHeatmapOverlay(
    [{ startSec: 0, endSec: 10, intensity: 0.9 }, { startSec: 10, endSec: 20, intensity: 0.4 }],
    100,
  );
  assert.ok(rendered);
  rendered.parentNode = null; // simulate detached tracked ref
  useHmFallback = true; // getElementById will now return hmFallbackEl
  assert.equal(hmFallbackEl.parentNode.removed, false);
  const gidBeforeDetachedClear = hmGidCalls;
  assert.equal(hmCtx.__hm.clearHeatmapOverlay(), true);
  assert.ok(hmGidCalls > gidBeforeDetachedClear, "detached ref must fall back to doc.getElementById()");
  assert.equal(hmFallbackEl.parentNode, null, "orphaned heatmap DOM node removed via getElementById fallback");

  // 2) sponsorBlockBar: detached ref + mid-render throw after appendChild
  let sbGidCalls = 0;
  let sbAppended = null;
  let sbThrowOnSegment = false;
  const sbFallbackEl = {
    id: "axotube-sponsorblock-bar-overlay",
    parentNode: {
      removed: false,
      removeChild(el) {
        if (el === sbFallbackEl) {
          this.removed = true;
          el.parentNode = null;
        }
      },
    },
  };
  const sbContainer = {
    tagName: "YTLR-PROGRESS-BAR",
    style: { position: "relative" },
    children: [],
    appendChild(el) {
      sbAppended = el;
      el.parentNode = sbContainer;
    },
    removeChild(el) {
      if (el.parentNode === sbContainer) el.parentNode = null;
    },
    querySelector: () => null,
    getBoundingClientRect: () => ({ left: 0, right: 1000, width: 1000, height: 10 }),
  };
  let createCount = 0;
  let useSbFallback = false;
  const sbDoc = {
    location: { hash: "#/watch?v=abc" },
    getElementById(id) {
      sbGidCalls += 1;
      if (id === "axotube-sponsorblock-bar-overlay") return useSbFallback ? sbFallbackEl : sbAppended;
      return null;
    },
    querySelector: (sel) => (sel === "ytlr-progress-bar" ? sbContainer : null),
    createElement() {
      createCount += 1;
      if (sbThrowOnSegment && createCount > 1) throw new Error("mid-render SB segment failure");
      return { style: {}, setAttribute() {}, removeAttribute() {}, appendChild() {}, removeChild() {} };
    },
  };
  const sbCtx = chrome47.createContext({
    document: sbDoc,
    window: { location: { hash: "#/watch?v=abc" } },
    configRead: () => false,
    configChangeEmitter: null,
    watchVideoId: () => () => {},
    subscribeDom: () => () => {},
    scheduleTimeout: () => () => {},
    hasOpenOverlayInDom: () => false,
    isPlayerControlsVisible: () => true,
    isWatchPageActive: () => true,
    PlayerController: { on: () => () => {} },
    getCurrentPlayer: () => null,
    getPlayerVideoId: () => null,
    subscribeElement: () => () => {},
    subscribeRoute: () => () => {},
    observeDirectChildren: () => () => {},
    queryOne: () => sbContainer,
    YT_SELECTORS: { progressBar: ["ytlr-progress-bar"] },
    showToast() {},
    t: (_k, f) => f || _k,
    console: { warn() {}, error() {}, log() {} },
  });
  loadInto(
    sbCtx,
    "mods/features/sponsorBlockBar.js",
    "\nglobalThis.__sb = { renderSponsorBlockOverlay, clearSponsorBlockOverlay };",
  );

  // Case A: render throws AFTER appendChild -> clearSponsorBlockOverlay still cleans up sbAppended
  sbThrowOnSegment = true;
  createCount = 0;
  assert.throws(() => {
    sbCtx.__sb.renderSponsorBlockOverlay([{ category: "sponsor", start: 5, end: 15 }], 100);
  }, /mid-render SB segment failure/);
  assert.ok(sbAppended && sbAppended.parentNode === sbContainer);
  sbCtx.__sb.clearSponsorBlockOverlay();
  assert.equal(sbAppended.parentNode, null, "appended SB overlay removed after mid-render throw");

  // Case B: detached sbOverlayEl falls back to getElementById and removes sbFallbackEl
  sbThrowOnSegment = false;
  sbAppended = null;
  const sbRendered = sbCtx.__sb.renderSponsorBlockOverlay([{ category: "sponsor", start: 5, end: 15 }], 100);
  assert.ok(sbRendered);
  sbRendered.parentNode = null;
  useSbFallback = true;
  const sbGidBefore = sbGidCalls;
  sbCtx.__sb.clearSponsorBlockOverlay();
  assert.ok(sbGidCalls > sbGidBefore, "detached SB ref must fall back to doc.getElementById()");
  assert.equal(sbFallbackEl.parentNode, null, "orphaned SB overlay removed via getElementById fallback");
});
