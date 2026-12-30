"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");
const { injectRuntimeBuses } = require("../support/runtime-buses.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function stripModuleSyntax(src) {
  return src
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+default\s+/gm, "")
    .replace(/^\s*export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, "")
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, "");
}

function makeTarget() {
  const cap = {};
  return {
    addEventListener(type, fn, capture) {
      const k = capture ? "c:" + type : "b:" + type;
      if (!cap[k]) cap[k] = [];
      if (cap[k].indexOf(fn) === -1) cap[k].push(fn);
    },
    removeEventListener(type, fn, capture) {
      const k = capture ? "c:" + type : "b:" + type;
      if (!cap[k]) return;
      const i = cap[k].indexOf(fn);
      if (i !== -1) cap[k].splice(i, 1);
    },
    dispatch(type, ev, capture) {
      const k = capture ? "c:" + type : "b:" + type;
      const list = (cap[k] || []).slice();
      for (let i = 0; i < list.length; i++) list[i].call(this, ev);
    },
  };
}

test("keyDispatcher marks nav busy for vertical, horizontal, Enter/Back, and Page/Channel keys", () => {
  let now = 1000;
  const win = makeTarget();
  const doc = makeTarget();
  doc.activeElement = null;
  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    Date: { now: () => now },
    console,
  }));
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);

  ctx.registerKeyHandler({ id: "noop", handler: () => false });

  // Horizontal Right (39) -> 250ms
  win.dispatch("keydown", { type: "keydown", keyCode: 39, isTrusted: true }, true);
  assert.equal(ctx.getNavBusyRemainingMs(), 250);

  // Vertical Down (40) -> 360ms
  now += 500;
  win.dispatch("keydown", { type: "keydown", keyCode: 40, isTrusted: true }, true);
  assert.equal(ctx.getNavBusyRemainingMs(), 360);

  // Enter/OK (13) -> 450ms
  now += 500;
  win.dispatch("keydown", { type: "keydown", keyCode: 13, isTrusted: true }, true);
  assert.equal(ctx.getNavBusyRemainingMs(), 450);

  // Back / Tizen Return (10009) -> 450ms
  now += 500;
  win.dispatch("keydown", { type: "keydown", keyCode: 10009, isTrusted: true }, true);
  assert.equal(ctx.getNavBusyRemainingMs(), 450);

  // Channel Up (427) -> 320ms
  now += 500;
  win.dispatch("keydown", { type: "keydown", keyCode: 427, isTrusted: true }, true);
  assert.equal(ctx.getNavBusyRemainingMs(), 320);

  ctx.clearAllKeyHandlers();
});

test("scrollBoost keeps vertical Down queued tap past 350ms, drops stale horizontal tap, and short-circuits hasBlockingUi via hasOpenOverlayInDom", () => {
  let now = 1000;
  let moving = true;
  let queryCalls = 0;
  const intervals = [];
  const fired = [];

  class FakeVL {}
  FakeVL.prototype.onKeyDown = function (ev) {
    fired.push({ kc: ev.keyCode, at: now });
  };
  const vlInst = new FakeVL();
  vlInst.j = { isActive: () => moving };
  const vlEl = { __instance: vlInst };

  const doc = {
    activeElement: null,
    querySelector(sel) {
      if (sel === "yt-virtual-list") return vlEl;
      queryCalls++;
      return null;
    },
  };
  const ctx = chrome47.createContext({
    window: { tectonicConfig: { featureSwitches: {} } },
    document: doc,
    configRead: () => true,
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    hasOpenOverlayInDom: () => false,
    getDeviceBudget: () => null,
    scheduleTimeout: () => () => {},
    scheduleInterval: (ms, fn) => {
      const rec = { ms, fn, stopped: false };
      intervals.push(rec);
      return () => { rec.stopped = true; };
    },
    Date: { now: () => now },
    console,
  });
  vm.runInContext(stripModuleSyntax(read("mods/features/scrollBoost.js")), ctx);
  assert.equal(ctx.wrapVirtualListPrototype(doc, { now: () => now }), true);

  // Press Down (40) while scrolling -> queued
  vlInst.onKeyDown({ keyCode: 40, repeat: false });
  assert.equal(ctx.getQueueForComponent(vlInst).length, 1);
  assert.equal(queryCalls, 0, "hasBlockingUi must short-circuit via hasOpenOverlayInDom");
  assert.equal(intervals[0].ms, 16, "drain tick must be 16ms");

  // Advance 450ms (longer than old 350ms cutoff, shorter than 650ms vertical cap)
  now += 450;
  moving = false;
  intervals[0].fn();
  assert.equal(fired.length, 1, "vertical Down tap must survive a 450ms scroll");
  assert.equal(fired[0].kc, 40);

  // Horizontal Right (39) tap expires after 400ms
  moving = true;
  now += 200;
  vlInst.onKeyDown({ keyCode: 39, repeat: false });
  assert.equal(ctx.getQueueForComponent(vlInst).length, 1);
  now += 450;
  moving = false;
  intervals[intervals.length - 1].fn();
  assert.equal(fired.length, 1, "horizontal Right tap must expire past 400ms");
});

test("ytSelectors.isWatchPageActive uses getElementsByTagName fast path and caches within overlay cache flush", () => {
  let qsaCalls = 0;
  let tagCalls = 0;
  const body = { className: "WEB_PAGE_TYPE_WATCH", classList: { length: 1, 0: "WEB_PAGE_TYPE_WATCH" } };
  const doc = {
    body,
    getElementById: () => null,
    getElementsByTagName: () => { tagCalls++; return []; },
    querySelectorAll: () => { qsaCalls++; return []; },
    querySelector: () => null,
  };
  const win = { location: { hash: "#/watch?v=abc123" }, document: doc };
  const ctx = chrome47.createContext({ window: win, document: doc, console });
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);

  ctx.beginOverlayCacheFlush();
  assert.equal(ctx.isWatchPageActive(win, doc), true);
  assert.equal(qsaCalls, 0, "must not call querySelectorAll when getElementsByTagName is available");
  const firstTagCalls = tagCalls;
  assert.ok(firstTagCalls > 0);
  // Second call within same flush must hit cache
  assert.equal(ctx.isWatchPageActive(win, doc), true);
  assert.equal(tagCalls, firstTagCalls, "second call inside domBus flush must reuse cached result");
  ctx.endOverlayCacheFlush();
});

test("videoPreviews skips focusin/focusout/keydown DOM walks on #/watch when no preview videos are tracked", () => {
  let closestCalls = 0;
  let videoQueryCalls = 0;
  const doc = makeTarget();
  doc.getElementsByTagName = (tag) => {
    if (tag === "video") videoQueryCalls++;
    return [];
  };
  const win = makeTarget();
  win.location = { hash: "#/watch?v=real123" };
  win.navigator = { userAgent: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 5.0)" };
  win.document = doc;

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    location: win.location,
    configRead: () => true,
    cloneJSON: (v) => JSON.parse(JSON.stringify(v)),
    previewsEnabled: () => true,
    isBootHeld: () => false,
    getLockupInlinePlayback: () => null,
    getDeviceBudget: () => null,
    getCurrentPlayer: () => null,
    isWatchPageActive: () => true,
    isPipPlaying: () => false,
    subscribeRoute: () => () => {},
    console,
  }));
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/features/videoPreviews.js")), ctx);
  assert.equal(ctx.initPreviewTeardown({ window: win, document: doc }), true);

  const target = { tagName: "DIV", closest: () => { closestCalls++; return null; } };
  doc.dispatch("focusin", { target }, true);
  doc.dispatch("focusout", { target, relatedTarget: null }, true);
  doc.dispatch("keydown", { type: "keydown", keyCode: 40 }, true);

  assert.equal(closestCalls, 0, "must not call closest() on #/watch with 0 tracked previews");
  assert.equal(videoQueryCalls, 0, "must not scan <video> tags on #/watch with 0 tracked previews");
  ctx.destroyPreviewTeardown();
});

test("focusPrefetch skips isBlockedPage for irrelevant mutations, coalesces focus batch, and cancels on route change", () => {
  let domCb = null;
  let routeCb = null;
  let blockedChecks = 0;
  let scheduled = [];
  const doc = makeTarget();
  doc.body = { contains: () => true };
  doc.getElementById = () => doc.body;
  doc.querySelector = () => null;

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: { location: { hash: "#/" } },
    document: doc,
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    subscribeDom: (cb) => { domCb = cb; return () => {}; },
    subscribeRoute: (cb) => { routeCb = cb; return () => {}; },
    shouldAllowFocusPrefetch: () => true,
    isPerformanceMode: () => false,
    isBotCheckCircuitOpen: () => false,
    extractVideoIdFromThumbnailUrl: () => "dQw4w9WgXcQ",
    prefetchSponsorBlock: () => {},
    prefetchReturnDislike: () => {},
    isWatchPageActive: () => { blockedChecks++; return false; },
    hasOpenOverlayInDom: () => false,
    isNavBusy: () => false,
    getNavBusyRemainingMs: () => 0,
    getDeviceBudget: () => null,
    scheduleTimeout: (fn, ms) => {
      const rec = { fn, ms, canceled: false };
      scheduled.push(rec);
      return () => { rec.canceled = true; };
    },
    console,
  }));
  vm.runInContext(stripModuleSyntax(read("mods/features/focusPrefetch.js")), ctx);
  const fp = ctx.createFocusPrefetcher({
    document: doc,
    shouldAllowFocusPrefetch: () => true,
    isWatchPageActive: () => { blockedChecks++; return false; },
    hasOpenOverlayInDom: () => false,
  });
  fp.start();

  // Irrelevant style/childList mutations must NOT call isBlockedPage()
  domCb([{ type: "attributes", attributeName: "style", target: {} }, { type: "childList", target: {} }]);
  assert.equal(blockedChecks, 0, "must skip isBlockedPage when no .zylon-focus class mutation occurred");

  // Multiple .zylon-focus class mutations in one batch coalesce into ONE scheduleTimeout
  const t1 = { classList: { contains: (c) => c === "zylon-focus" } };
  const t2 = { classList: { contains: (c) => c === "zylon-focus" } };
  domCb([
    { type: "attributes", attributeName: "class", target: t1 },
    { type: "attributes", attributeName: "class", target: t2 },
  ]);
  assert.equal(blockedChecks, 1, "must check isBlockedPage once per focus batch");
  assert.equal(scheduled.length, 1, "must schedule once for the last focused tile in batch");

  // Route change cancels pending timer immediately
  routeCb();
  assert.equal(scheduled[0].canceled, true, "route change must cancel pending focus prefetch");
  fp.stop();
});

test("hideWatchedVideos ignores container style churn & defers scan during navBusy, and qwertyKeyboard uses getElementsByTagName", () => {
  // 1. hideWatchedVideos
  let hwCb = null;
  let navBusy = false;
  let scanCalls = 0;
  let deferredTimers = [];
  const hwDoc = {
    body: { classList: { add() {}, remove() {}, contains: () => false } },
    querySelectorAll: () => { scanCalls++; return []; },
  };
  const hwCtx = injectRuntimeBuses(chrome47.createContext({
    window: { location: { hash: "#/" } },
    location: { hash: "#/" },
    document: hwDoc,
    configRead: (k) => (k === "watchedVideosMode" ? "dim" : k === "hideWatchedVideosPages" ? [] : 80),
    configWrite: () => {},
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    subscribeDom: (cb) => { hwCb = cb; return () => {}; },
    subscribeBodyClass: () => () => {},
    registerNodeVisitor: () => {},
    isUltraPerformance: () => false,
    isWatchPageActive: () => false,
    isNavBusy: () => navBusy,
    getNavBusyRemainingMs: () => 180,
    ShelfRenderer: () => ({}),
    isAdItem: () => false,
    unwrapCard: () => null,
    getLockupVideoId: () => null,
    getLockupWatchedPercent: () => 0,
    subscribeRoute: () => () => {},
    scheduleTimeout: (fn, ms) => { deferredTimers.push({ fn, ms }); return () => {}; },
    console,
  }));
  vm.runInContext(stripModuleSyntax(read("mods/features/hideWatchedVideos.js")), hwCtx);
  hwCtx.syncWatchedDimMode();
  scanCalls = 0;

  // Container transform style churn + empty childList removal must do 0 scans
  hwCb([
    { type: "attributes", attributeName: "style", target: { nodeType: 1, tagName: "DIV", style: { transform: "translateY(-100px)" } } },
    { type: "childList", target: { nodeType: 1, tagName: "DIV" }, addedNodes: [] },
  ]);
  assert.equal(scanCalls, 0, "must ignore container transform style churn and empty removals");

  // Added tile node during navBusy defers scan until nav settles
  navBusy = true;
  const newNode = { nodeType: 1, querySelectorAll: () => { scanCalls++; return []; } };
  hwCb([{ type: "childList", target: hwDoc.body, addedNodes: [newNode] }]);
  assert.equal(scanCalls, 0, "must defer added-node scan while nav is busy");
  assert.equal(deferredTimers.length, 1);
  navBusy = false;
  deferredTimers[0].fn();
  assert.equal(scanCalls, 1, "must flush deferred scan once nav settles");

  // 2. qwertyKeyboard
  let qCalls = 0;
  let tagCalls = 0;
  const qDoc = {
    getElementsByTagName: () => { tagCalls++; return []; },
    querySelector: () => { qCalls++; return null; },
  };
  const qCtx = injectRuntimeBuses(chrome47.createContext({
    window: { location: { hash: "#/" } },
    document: qDoc,
    configRead: () => false,
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    subscribeRoute: () => () => {},
    registerKeyHandler: () => () => {},
    setStyle: () => {},
    removeStyle: () => {},
    tryDispatchNativeCommand: () => false,
    console,
  }));
  vm.runInContext(stripModuleSyntax(read("mods/features/qwertyKeyboard.js")), qCtx);
  assert.equal(qCtx.isSearchScreenActive({ location: { hash: "#/" } }, qDoc), false);
  assert.equal(qCalls, 0, "qwertyKeyboard must not call querySelector when getElementsByTagName is available");
  assert.ok(tagCalls > 0);
});

test("ytSelectors skips getComputedStyle on plain layout ancestors with transform cssText", () => {
  let gcsCalls = 0;
  const win = {
    location: { hash: "#/watch?v=abc123" },
    getComputedStyle: () => {
      gcsCalls++;
      return { display: "block", visibility: "visible", opacity: "1" };
    },
  };
  const doc = { body: { className: "" }, getElementById: () => null, getElementsByTagName: () => [], querySelectorAll: () => [], querySelector: () => null };
  const wrapper = {
    nodeType: 1,
    tagName: "DIV",
    className: "row-container",
    style: { cssText: "transform: translateY(-200px);" },
    parentNode: doc.body,
    getAttribute: () => null,
  };
  const overlay = {
    nodeType: 1,
    tagName: "YTLR-DIALOG-RENDERER",
    className: "",
    style: {},
    parentNode: wrapper,
    getAttribute: () => null,
    getElementsByTagName: () => [],
    getClientRects: () => [{ width: 100, height: 100 }],
    getBoundingClientRect: () => ({ width: 100, height: 100 }),
  };
  overlay.ownerDocument = doc;
  doc.defaultView = win;
  const ctx = chrome47.createContext({ window: win, document: doc, console });
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);

  assert.equal(ctx.isElementClosingOrHidden(overlay, win), false);
  // Only the overlay itself should trigger getComputedStyle (NOT wrapper with transform cssText)
  assert.equal(gcsCalls, 1, "ancestor with transform cssText must not trigger getComputedStyle");
});

test("domBus accumulates debounced batches without concat()", () => {
  const src = read("mods/shared/domBus.js");
  assert.ok(!src.includes("s.pb.concat("), "domBus deliver must push in place instead of .concat()");
  let obsCb = null;
  const timeouts = [];
  class FakeMO {
    constructor(cb) { obsCb = cb; }
    observe() {}
    disconnect() {}
  }
  const doc = { hidden: false, body: { className: "" } };
  const win = { location: { hash: "#/" }, document: doc };
  doc.defaultView = win;
  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    location: win.location,
    MutationObserver: FakeMO,
    getDomBusCoalesceMs: () => 0,
    beginOverlayCacheFlush: () => {},
    invalidateOverlayCache: () => {},
    endOverlayCacheFlush: () => {},
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame: () => {},
    setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return timeouts.length; },
    clearTimeout: () => {},
    console,
  });
  vm.runInContext(stripModuleSyntax(src), ctx);
  let received = null;
  ctx.subscribeDom((batch) => { received = batch; }, { doc, debounceMs: 50 });
  const m1 = { type: "childList", target: doc.body, addedNodes: [] };
  const m2 = { type: "childList", target: doc.body, addedNodes: [] };
  obsCb([m1]);
  obsCb([m2]);
  timeouts[timeouts.length - 1].fn();
  assert.equal(received.length, 2);
  assert.equal(received[0], m1);
  assert.equal(received[1], m2);
});

test("focusPrefetch cancels on navigation keydown and dedupes recently prefetched IDs across bounces", () => {
  let now = 5000;
  let routeCb = null;
  const scheduled = [];
  const sbCalls = [];
  const rydCalls = [];
  const win = makeTarget();
  win.location = { hash: "#/" };
  const doc = makeTarget();
  doc.hidden = false;
  doc.defaultView = win;
  doc.body = { contains: () => true };
  doc.getElementById = () => doc.body;
  doc.querySelector = () => null;

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    Date: { now: () => now },
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    subscribeDom: () => () => {},
    subscribeRoute: (cb) => { routeCb = cb; return () => {}; },
    shouldAllowFocusPrefetch: () => true,
    isPerformanceMode: () => false,
    isBotCheckCircuitOpen: () => false,
    extractVideoIdFromThumbnailUrl: (u) => u,
    prefetchSponsorBlock: (id) => sbCalls.push(id),
    prefetchReturnDislike: (id) => rydCalls.push(id),
    isWatchPageActive: () => false,
    hasOpenOverlayInDom: () => false,
    getDeviceBudget: () => null,
    scheduleTimeout: (fn, ms) => {
      const rec = { fn, ms, canceled: false };
      scheduled.push(rec);
      return () => { rec.canceled = true; };
    },
    console,
  }));
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/focusPrefetch.js")), ctx);

  const fp = ctx.createFocusPrefetcher({ window: win, document: doc, dwellMs: 400 });
  fp.start();

  const tileA = { isConnected: true, getAttribute: (k) => (k === "data-video-id" ? "vidAAAAAAAA" : null) };
  const tileB = { isConnected: true, getAttribute: (k) => (k === "data-video-id" ? "vidBBBBBBBB" : null) };

  fp.scheduleForTarget(tileA);
  // Pressing Down immediately cancels pending dwell timer
  win.dispatch("keydown", { type: "keydown", keyCode: 40, isTrusted: true }, true);
  assert.equal(scheduled[0].canceled, true, "Down key must immediately cancel pending prefetch timer");

  // While navBusy (360ms for Down), timer reschedules for remainder instead of firing mid-scroll
  fp.scheduleForTarget(tileA);
  scheduled[scheduled.length - 1].fn();
  assert.equal(sbCalls.length, 0, "must defer while navBusy is active after Down");

  // Once navBusy settles, dwell completes for A, then B, then bouncing back to A must NOT re-fire
  now += 500;
  scheduled[scheduled.length - 1].fn();
  fp.scheduleForTarget(tileB);
  scheduled[scheduled.length - 1].fn();
  fp.scheduleForTarget(tileA);
  scheduled[scheduled.length - 1].fn();
  assert.deepEqual(sbCalls, ["vidAAAAAAAA", "vidBBBBBBBB"]);
  assert.deepEqual(rydCalls, ["vidAAAAAAAA", "vidBBBBBBBB"]);

  fp.stop();
  ctx.clearAllKeyHandlers();
});

test("settings renderPanel pauses confirmed inline preview on Home while preserving MDX/Cast, PiP, and /watch", () => {
  let stopCalls = 0;
  let pauseCalls = 0;
  let onWatch = false;
  let pipActive = false;
  let hasPreviewContainer = false;
  const previewContainer = { tagName: "YTLR-INLINE-PREVIEW-PLAYER", id: "inline-preview-player", style: {}, getAttribute: () => null };
  const fakeVideo = { paused: false, parentNode: null, pause() { pauseCalls++; } };
  const doc = {
    body: { classList: { contains: () => false } },
    getElementById: (id) => (id === "inline-preview-player" && hasPreviewContainer ? previewContainer : null),
    getElementsByTagName: (tag) => {
      if (tag === "video") return [fakeVideo];
      if (tag === "ytlr-inline-preview-player" && hasPreviewContainer) return [previewContainer];
      return [];
    },
  };
  const win = { location: { hash: "#/" } };
  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    t: (k) => k,
    configRead: () => false,
    generateQRCode: () => null,
    getServiceStatus: () => ({}),
    getCurrentPlayer: () => ({ getPlayerState: () => 1, stopVideo: () => { stopCalls++; } }),
    isWatchPageActive: () => onWatch,
    isPipPlaying: () => pipActive,
    showModal: () => {},
    buttonItem: (a, b, c) => ({ a, b, c }),
    overlayPanelItemListRenderer: (rows, idx) => ({ rows, idx }),
    overlayMessageRenderer: (t) => ({ t }),
    QrCodeRenderer: (q) => ({ q }),
    segmentMode: () => "auto",
    secondsLabel: (s) => String(s),
    console,
  });
  vm.runInContext(stripModuleSyntax(read("mods/ui/settings/renderers.js")), ctx);

  // 1. On Home with NO inline preview container (e.g. Cast/MDX or pre-hash watch) -> MUST NOT stop or pause
  ctx.renderPanel("root", false, 0, [], new Map());
  assert.equal(stopCalls, 0);
  assert.equal(pauseCalls, 0);

  // 2. On Home with confirmed visible inline preview container & video -> stops player and pauses preview video
  hasPreviewContainer = true;
  fakeVideo.parentNode = previewContainer;
  ctx.renderPanel("root", false, 0, [], new Map());
  assert.equal(stopCalls, 1);
  assert.equal(pauseCalls, 1);

  // 3. With PiP active -> MUST NOT stop or pause
  pipActive = true;
  ctx.renderPanel("root", false, 0, [], new Map());
  assert.equal(stopCalls, 1);
  assert.equal(pauseCalls, 1);

  // 4. On /watch -> MUST NOT stop or pause
  pipActive = false;
  onWatch = true;
  win.location.hash = "#/watch?v=abc";
  ctx.renderPanel("root", false, 0, [], new Map());
  assert.equal(stopCalls, 1);
  assert.equal(pauseCalls, 1);
});

test("Round 2: ytSelectors caches getComputedStyle per flush and isPlayerControlsVisible uses getElementsByTagName", () => {
  let gcsCalls = 0;
  let qsaCalls = 0;
  const win = {
    location: { hash: "#/watch?v=abc123" },
    getComputedStyle: () => {
      gcsCalls++;
      return { display: "none", visibility: "hidden", opacity: "0" };
    },
  };
  const pb = {
    nodeType: 1,
    tagName: "YTLR-PROGRESS-BAR",
    className: "controls-hidden",
    style: {},
    parentNode: null,
    getAttribute: () => null,
    getClientRects: () => [],
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
  };
  const doc = {
    body: { className: "" },
    getElementById: () => null,
    getElementsByTagName: (tag) => (tag === "ytlr-progress-bar" ? [pb] : []),
    querySelectorAll: () => { qsaCalls++; return []; },
    querySelector: () => null,
  };
  pb.parentNode = doc.body;
  const ctx = chrome47.createContext({ window: win, document: doc, console });
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);

  ctx.beginOverlayCacheFlush();
  assert.equal(ctx.isPlayerControlsVisible(doc, win), false);
  assert.equal(ctx.isPlayerControlsVisible(doc, win), false);
  assert.equal(qsaCalls, 0, "isPlayerControlsVisible must use getElementsByTagName fast path");
  assert.equal(gcsCalls, 1, "repeated check within same domBus flush must reuse cached getComputedStyle result");
  ctx.endOverlayCacheFlush();
});

test("Round 2: focusPrefetch skips automatic browse prefetch on Channel and History pages", () => {
  const sbCalls = [];
  const rydCalls = [];
  const scheduled = [];
  const win = makeTarget();
  win.location = { hash: "#/browse?c=UC1234567890" };
  const doc = makeTarget();
  doc.hidden = false;
  doc.defaultView = win;
  doc.body = { contains: () => true };
  doc.getElementById = () => doc.body;
  doc.querySelector = () => null;

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    subscribeDom: () => () => {},
    subscribeRoute: () => () => {},
    shouldAllowFocusPrefetch: () => true,
    isPerformanceMode: () => false,
    isBotCheckCircuitOpen: () => false,
    extractVideoIdFromThumbnailUrl: (u) => u,
    prefetchSponsorBlock: (id) => sbCalls.push(id),
    prefetchReturnDislike: (id) => rydCalls.push(id),
    isWatchPageActive: () => false,
    hasOpenOverlayInDom: () => false,
    getDeviceBudget: () => null,
    scheduleTimeout: (fn, ms) => {
      const rec = { fn, ms, canceled: false };
      scheduled.push(rec);
      return () => { rec.canceled = true; };
    },
    console,
  }));
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/focusPrefetch.js")), ctx);

  const fp = ctx.createFocusPrefetcher({ window: win, document: doc, dwellMs: 400 });
  fp.start();
  const tile = { isConnected: true, getAttribute: (k) => (k === "data-video-id" ? "chanVid1234" : null) };

  // Channel page -> blocked
  fp.scheduleForTarget(tile);
  scheduled[scheduled.length - 1].fn();
  assert.equal(sbCalls.length, 0);
  assert.equal(rydCalls.length, 0);

  // History page -> blocked
  win.location.hash = "#/browse?c=FEhistory";
  fp.scheduleForTarget(tile);
  scheduled[scheduled.length - 1].fn();
  assert.equal(sbCalls.length, 0);
  assert.equal(rydCalls.length, 0);

  // Home page -> allowed
  win.location.hash = "#/";
  fp.scheduleForTarget(tile);
  scheduled[scheduled.length - 1].fn();
  assert.deepEqual(sbCalls, ["chanVid1234"]);
  assert.deepEqual(rydCalls, ["chanVid1234"]);

  fp.stop();
  ctx.clearAllKeyHandlers();
});

test("Round 2: hideWatchedVideos skips non-tile leaf addedNodes and continueWatching caches parsed list", () => {
  let hwCb = null;
  let scanCalls = 0;
  const hwDoc = {
    body: { classList: { add() {}, remove() {}, contains: () => false } },
    querySelectorAll: () => { scanCalls++; return []; },
  };
  const hwCtx = injectRuntimeBuses(chrome47.createContext({
    window: { location: { hash: "#/" } },
    location: { hash: "#/" },
    document: hwDoc,
    configRead: (k) => (k === "watchedVideosMode" ? "dim" : k === "hideWatchedVideosPages" ? [] : 80),
    configWrite: () => {},
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    subscribeDom: (cb) => { hwCb = cb; return () => {}; },
    subscribeBodyClass: () => () => {},
    registerNodeVisitor: () => {},
    isUltraPerformance: () => false,
    isWatchPageActive: () => false,
    isNavBusy: () => false,
    getNavBusyRemainingMs: () => 0,
    ShelfRenderer: () => ({}),
    isAdItem: () => false,
    unwrapCard: () => null,
    getLockupVideoId: () => null,
    getLockupWatchedPercent: () => 0,
    subscribeRoute: () => () => {},
    scheduleTimeout: () => () => {},
    console,
  }));
  vm.runInContext(stripModuleSyntax(read("mods/features/hideWatchedVideos.js")), hwCtx);
  hwCtx.syncWatchedDimMode();
  scanCalls = 0;
  hwCb([{
    type: "childList",
    target: hwDoc.body,
    addedNodes: [
      { nodeType: 1, tagName: "SPAN", querySelectorAll: () => { scanCalls++; return []; } },
      { nodeType: 1, tagName: "IMG", querySelectorAll: () => { scanCalls++; return []; } },
      { nodeType: 1, tagName: "YT-ICON", querySelectorAll: () => { scanCalls++; return []; } },
    ],
  }]);
  assert.equal(scanCalls, 0, "must skip non-tile inline leaf addedNodes");

  let parseCalls = 0;
  const store = { data: {} };
  const fakeStorage = {
    getItem: (k) => store.data[k] || null,
    setItem: (k, v) => { store.data[k] = String(v); },
  };
  const cwCtx = chrome47.createContext({
    window: { localStorage: fakeStorage, location: { hash: "#/" } },
    document: null,
    configRead: () => true,
    nativeJSONParse: (s) => { parseCalls++; return JSON.parse(s); },
    nativeJSONStringify: (o) => JSON.stringify(o),
    PlayerController: null,
    getCurrentPlayer: () => null,
    registerResponseHook: null,
    ShelfRenderer: () => ({}),
    console,
  });
  vm.runInContext(stripModuleSyntax(read("mods/features/continueWatchingShelf.js")), cwCtx);
  cwCtx.recordWatchProgress({ videoId: "vid1", title: "T1", currentTime: 30, duration: 200, updatedAt: 1000 }, fakeStorage);
  parseCalls = 0;
  const l1 = cwCtx.getContinueWatchingList(fakeStorage);
  const l2 = cwCtx.getContinueWatchingList(fakeStorage);
  assert.equal(l1.length, 1);
  assert.equal(l2.length, 1);
  assert.equal(parseCalls, 0, "repeated reads with unchanged raw string must reuse cached list");
});

test("Round 3: customUI skips _yttv scan on Home DOMContentLoaded and patches immediately on watch entry", () => {
  let yttvReads = 0;
  let enterCb = null;
  let leaveCb = null;
  const timers = [];
  const winListeners = {};
  const win = {
    location: { hash: "#/" },
    get _yttv() { yttvReads++; return {}; },
    addEventListener: (t, fn) => { winListeners[t] = fn; },
    removeEventListener: (t) => { delete winListeners[t]; },
  };
  const doc = {
    readyState: "loading",
    getElementsByTagName: () => [],
  };
  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    location: win.location,
    configRead: (k) => k === "enablePatchingVideoPlayer",
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    extractAssignedFunctions: () => [],
    ButtonRenderer: () => ({}),
    isSpeedControlAllowed: () => true,
    getLoopButtonLabel: () => "Loop",
    hasChaptersForVideo: () => false,
    t: (k) => k,
    onWatchEnter: (cb) => { enterCb = cb; return () => {}; },
    onWatchLeave: (cb) => { leaveCb = cb; return () => {}; },
    subscribeRoute: () => () => {},
    scheduleTimeout: (fn, ms) => {
      const rec = { fn, ms, canceled: false };
      timers.push(rec);
      return () => { rec.canceled = true; };
    },
    console,
  });
  vm.runInContext(stripModuleSyntax(read("mods/ui/customUI.js")), ctx);
  ctx.initCustomUI();

  // DOMContentLoaded on Home MUST NOT read/scan window._yttv
  if (winListeners.DOMContentLoaded) winListeners.DOMContentLoaded();
  assert.equal(yttvReads, 0, "Home DOMContentLoaded must do 0 _yttv scans");

  // Entering /watch patches immediately behind YouTube's watch loader (zero pop-in)
  win.location.hash = "#/watch?v=abc123";
  enterCb();
  assert.ok(yttvReads > 0, "onWatchEnter must scan window._yttv behind the watch loader");

  // Leaving /watch cleans up cleanly without throwing
  leaveCb();
  ctx.destroyCustomUI();
});

test("Round 3: ytSelectors getFocusedLeaf uses O(1) getElementsByClassName + depth sort and TTL gCS cache", () => {
  let qsaCalls = 0;
  let gcsCalls = 0;
  const win = {
    location: { hash: "#/watch?v=abc123" },
    __AXOTUBE_INVALIDATE_GCS_CACHE__: () => {},
    getComputedStyle: () => {
      gcsCalls++;
      return { display: "block", visibility: "visible", opacity: "1" };
    },
  };
  const doc = {
    activeElement: { tagName: "BODY" },
    body: { tagName: "BODY", className: "", parentNode: null },
    getElementById: () => null,
    getElementsByTagName: () => [],
    querySelectorAll: () => { qsaCalls++; return []; },
    querySelector: () => null,
  };
  const parentFocus = {
    nodeType: 1, tagName: "YTLR-WATCH-DEFAULT", className: "zylon-focus", style: {}, parentNode: doc.body,
    getAttribute: () => null,
  };
  const deepFocus = {
    nodeType: 1, tagName: "YTLR-BUTTON-RENDERER", className: "zylon-focus", style: {}, parentNode: parentFocus,
    getAttribute: () => null,
  };
  doc.getElementsByClassName = (c) => (c === "zylon-focus" ? [parentFocus, deepFocus] : []);

  const ctx = chrome47.createContext({ window: win, document: doc, console });
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);

  // First lookup picks deepest visible .zylon-focus without any querySelectorAll
  assert.equal(ctx.getFocusedLeaf(doc, win), deepFocus);
  assert.equal(qsaCalls, 0, "getFocusedLeaf must not call querySelectorAll");
  const firstGcs = gcsCalls;
  // Second lookup inside 150ms TTL reuses ttlHiddenCache
  assert.equal(ctx.getFocusedLeaf(doc, win), deepFocus);
  assert.equal(gcsCalls, firstGcs, "repeated getFocusedLeaf inside 150ms TTL must hit cached gCS results");
  // Invalidate clears TTL cache cleanly
  ctx.invalidateOverlayCache();
  assert.equal(ctx.getFocusedLeaf(doc, win), deepFocus);
  assert.ok(gcsCalls > firstGcs, "invalidateOverlayCache must clear TTL gCS cache");
});

test("Round 3: domBus coalesces pure non-overlay style batches to 48ms on Browse during navBusy", () => {
  let obsCb = null;
  const timeouts = [];
  class FakeMO {
    constructor(cb) { obsCb = cb; }
    observe() {}
    disconnect() {}
  }
  const doc = { hidden: false, body: { className: "" } };
  const win = { location: { hash: "#/" }, document: doc };
  doc.defaultView = win;
  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    location: win.location,
    MutationObserver: FakeMO,
    getDomBusCoalesceMs: () => 0,
    isNavBusy: () => true,
    beginOverlayCacheFlush: () => {},
    invalidateOverlayCache: () => {},
    endOverlayCacheFlush: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return timeouts.length; },
    clearTimeout: () => {},
    console,
  });
  vm.runInContext(stripModuleSyntax(read("mods/shared/domBus.js")), ctx);
  ctx.subscribeDom(() => {}, { doc });
  obsCb([{ type: "attributes", attributeName: "style", target: { tagName: "DIV" } }]);
  assert.equal(timeouts.length, 1);
  assert.equal(timeouts[0].ms, 48, "pure non-overlay style batch must coalesce to 48ms during navBusy on Browse");
});

test("R3 ytSelectors: ttlHiddenCache invalidates on __AXOTUBE_GCS_GEN__ bump and checks all 6 restored HIDDEN_CHECK_ROOT_TAGS", () => {
  let gcsCalls = 0;
  let hidden = false;
  const win = {
    location: { hash: "#/watch?v=abc123" },
    __AXOTUBE_GCS_GEN__: 0,
    __AXOTUBE_INVALIDATE_GCS_CACHE__: () => { win.__AXOTUBE_GCS_GEN__ += 1; },
    getComputedStyle: () => {
      gcsCalls += 1;
      return hidden
        ? { display: "none", visibility: "hidden", opacity: "0" }
        : { display: "block", visibility: "visible", opacity: "1" };
    },
  };
  const doc = {
    activeElement: null,
    body: { tagName: "BODY", className: "", parentNode: null },
    getElementById: () => null,
    getElementsByTagName: () => [],
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  const focusEl = {
    nodeType: 1,
    tagName: "YTLR-BUTTON-RENDERER",
    className: "zylon-focus",
    style: {},
    parentNode: doc.body,
    getAttribute: () => null,
  };
  doc.getElementsByClassName = (c) => (c === "zylon-focus" ? [focusEl] : []);

  const ctx = chrome47.createContext({ window: win, document: doc, console });
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);

  // Within 150ms TTL, same generation hits ttlHiddenCache; bumping __AXOTUBE_GCS_GEN__ invalidates immediately
  assert.equal(ctx.getFocusedLeaf(doc, win), focusEl);
  assert.equal(gcsCalls, 1);
  assert.equal(ctx.getFocusedLeaf(doc, win), focusEl);
  assert.equal(gcsCalls, 1);

  hidden = true;
  win.__AXOTUBE_INVALIDATE_GCS_CACHE__();
  assert.equal(ctx.getFocusedLeaf(doc, win), null, "generation bump must invalidate ttlHiddenCache");
  assert.equal(gcsCalls, 2);

  // All 6 restored container tags in HIDDEN_CHECK_ROOT_TAGS trigger getComputedStyle even without inline hiding hints
  hidden = true;
  const restoredTags = [
    "YTLR-PLAYER",
    "YTLR-SCREEN",
    "YTLR-SECTION-LIST-RENDERER",
    "YTLR-PIVOT",
    "YTLR-WATCH-NEXT-SHELF",
    "YTLR-VIDEO-WITH-CONTEXT-RENDERER",
  ];
  for (const tag of restoredTags) {
    const before = gcsCalls;
    const container = {
      nodeType: 1,
      tagName: tag,
      className: "",
      style: {},
      parentNode: doc.body,
      getAttribute: () => null,
      getElementsByTagName: () => [],
    };
    const child = {
      nodeType: 1,
      tagName: "DIV",
      className: "",
      style: {},
      parentNode: container,
      getAttribute: () => null,
      getElementsByTagName: () => [],
      getClientRects: () => [{ width: 100, height: 40 }],
      getBoundingClientRect: () => ({ width: 100, height: 40 }),
    };
    assert.equal(ctx.isElementClosingOrHidden(child, win), true, tag + " hidden via computed style must hide child");
    assert.ok(gcsCalls > before, tag + " must be checked via getComputedStyle");
  }
});

test("R3 customUI: synchronous ensureWatchPatch patches on watch without deferral timers or loadeddata listeners", () => {
  const timers = [];
  let videoListeners = 0;
  let yttvReads = 0;
  let patchedFn = null;
  const origFn = function () { return "orig"; };
  const ref = { fn: origFn };
  const win = {
    location: { hash: "#/watch?v=abc123" },
    get _yttv() {
      yttvReads += 1;
      return { a: ref };
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const doc = {
    readyState: "complete",
    getElementsByTagName: (tag) => (tag === "video" ? [{
      addEventListener() { videoListeners += 1; },
      removeEventListener() {},
    }] : []),
  };
  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    location: win.location,
    configRead: (k) => k === "enablePatchingVideoPlayer",
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    extractAssignedFunctions: () => [{ ref: { fn: () => {} }, fn: () => {} }],
    ButtonRenderer: () => ({}),
    isSpeedControlAllowed: () => true,
    getLoopButtonLabel: () => "Loop",
    hasChaptersForVideo: () => false,
    t: (k) => k,
    onWatchEnter: () => () => {},
    onWatchLeave: () => () => {},
    subscribeRoute: () => () => {},
    scheduleTimeout: (fn, ms) => {
      const rec = { fn, ms };
      timers.push(rec);
      return () => {};
    },
    console,
  });
  const src = read("mods/ui/customUI.js");
  assert.ok(!src.includes("scheduleDeferredWatchPatch"), "dead scheduleDeferredWatchPatch helper removed");
  assert.ok(!src.includes("WATCH_DEFER_MS"), "dead WATCH_DEFER_MS removed");
  vm.runInContext(stripModuleSyntax(src), ctx);
  // Ensure applyPatches runs cleanly synchronously without scheduling deferral timers
  ctx.initCustomUI();
  assert.ok(yttvReads > 0, "patches immediately on watch route");
  assert.equal(videoListeners, 0, "must not attach dead loadeddata deferral listener to <video>");
  assert.equal(timers.filter((t) => t.ms === 1800).length, 0, "must not schedule dead 1800ms watch-deferral timer");
  ctx.destroyCustomUI();
});
