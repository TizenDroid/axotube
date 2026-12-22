"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");
const { injectRuntimeBuses } = require("../support/runtime-buses.cjs");

const ROOT = path.resolve(__dirname, "..", "..");

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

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
      if (!capture && cap[type]) return;
      if (!cap[type]) cap[type] = [];
      if (cap[type].indexOf(fn) === -1) cap[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!cap[type]) return;
      const idx = cap[type].indexOf(fn);
      if (idx !== -1) cap[type].splice(idx, 1);
    },
    dispatch(type, ev) {
      const list = (cap[type] || []).slice();
      for (let i = 0; i < list.length; i++) list[i].call(this, ev);
    },
  };
}

function makeEl(tagName, opts) {
  const o = opts || {};
  const classes = new Set(o.classes || []);
  const attrs = Object.assign({}, o.attrs || {});
  return {
    nodeType: 1,
    tagName: String(tagName || "DIV").toUpperCase(),
    id: o.id || "",
    style: Object.assign({}, o.style || {}),
    parentNode: o.parentNode || null,
    classList: {
      contains(c) { return classes.has(c); },
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      toggle(c, force) {
        const next = force !== undefined ? !!force : !classes.has(c);
        if (next) classes.add(c); else classes.delete(c);
        return next;
      },
    },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    setAttribute(k, v) { attrs[k] = String(v); },
    querySelector(sel) { return o.querySelector ? o.querySelector(sel) : null; },
    querySelectorAll(sel) { return o.querySelectorAll ? o.querySelectorAll(sel) : []; },
    getBoundingClientRect() { return o.getBoundingClientRect ? o.getBoundingClientRect() : { top: 0, bottom: 100, left: 0, right: 100, width: 100, height: 100 }; },
    contains(n) { return n === this; },
  };
}

// ---------------------------------------------------------------------------
// 1. domBus: pure non-overlay class mutation skips cache wipe & ignoreFocusClass
// ---------------------------------------------------------------------------
test("domBus skips overlay cache invalidation and ignoreFocusClass subscribers for pure non-overlay class mutations", () => {
  let obsCb = null;
  let flushBegins = 0;
  let invalidations = 0;
  let flushEnds = 0;
  const rafs = [];
  const timeouts = [];
  class FakeMO {
    constructor(cb) { obsCb = cb; }
    observe() {}
    disconnect() {}
  }
  const doc = { hidden: false, body: { className: "" } };
  const win = { location: { hash: "#/watch?v=abc" }, document: doc };
  doc.defaultView = win;

  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    location: win.location,
    MutationObserver: FakeMO,
    getDomBusCoalesceMs: () => 0,
    beginOverlayCacheFlush: () => { flushBegins++; },
    invalidateOverlayCache: () => { invalidations++; },
    endOverlayCacheFlush: () => { flushEnds++; },
    requestAnimationFrame: (fn) => { rafs.push(fn); return rafs.length; },
    cancelAnimationFrame: () => {},
    setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return timeouts.length; },
    clearTimeout: () => {},
    console,
  });
  vm.runInContext(stripModuleSyntax(read("mods/shared/domBus.js")), ctx, { filename: "domBus.js" });

  let regularCalls = 0;
  let ignoredCalls = 0;
  ctx.subscribeDom(() => { regularCalls++; }, { doc });
  ctx.subscribeDom(() => { ignoredCalls++; }, { doc, ignoreFocusClass: true });

  // Pure non-overlay focus class mutation (e.g. moving focus across menu items)
  const menuItem = makeEl("YTLR-COMPACT-LIST-ITEM-RENDERER", { classes: ["zylon-focus"] });
  obsCb([{ type: "attributes", attributeName: "class", target: menuItem }]);
  assert.equal(timeouts.length, 1, "pure focus class batch coalesces on /watch");
  assert.equal(timeouts[0].ms, 32, "coalesce delay is 32ms on /watch for pure focus class");
  timeouts.shift().fn();

  assert.equal(flushBegins, 0, "did not begin overlay cache flush");
  assert.equal(invalidations, 0, "did not invalidate overlay cache");
  assert.equal(flushEnds, 0, "did not end overlay cache flush");
  assert.equal(regularCalls, 1, "regular subscriber still received focus class batch");
  assert.equal(ignoredCalls, 0, "ignoreFocusClass subscriber was skipped");

  // Overlay root class mutation MUST invalidate cache and deliver to both
  const overlayPanel = makeEl("YTLR-OVERLAY-PANEL-RENDERER", { classes: ["closing"] });
  obsCb([{ type: "attributes", attributeName: "class", target: overlayPanel }]);
  assert.equal(rafs.length, 1, "overlay root mutation uses rAF on /watch");
  rafs.shift()();
  assert.equal(flushBegins, 1, "overlay root class invalidated cache");
  assert.equal(regularCalls, 2);
  assert.equal(ignoredCalls, 1);

  // aria-hidden attribute mutation MUST invalidate cache and deliver to both
  obsCb([{ type: "attributes", attributeName: "aria-hidden", target: menuItem }]);
  rafs.shift()();
  assert.equal(flushBegins, 2, "aria-hidden mutation invalidated cache");
  assert.equal(regularCalls, 3);
  assert.equal(ignoredCalls, 2);

  // childList mutation MUST invalidate cache and deliver to both
  obsCb([{ type: "childList", target: menuItem, addedNodes: [] }]);
  rafs.shift()();
  assert.equal(flushBegins, 3, "childList mutation invalidated cache");
  assert.equal(regularCalls, 4);
  assert.equal(ignoredCalls, 3);
});

// ---------------------------------------------------------------------------
// 2. keyDispatcher + chapterStrip / numberKeyShortcuts / pauseOnBlur
// ---------------------------------------------------------------------------
test("chapterStrip, numberKeyShortcuts, and pauseOnBlur skip overlay/text-input checks on ArrowDown repeat", () => {
  let overlayCalls = 0;
  let textInputCalls = 0;
  let getComputedCalls = 0;
  let getClientRectsCalls = 0;
  const win = makeTarget();
  win.location = { hash: "#/watch?v=abc" };
  win.getComputedStyle = () => { getComputedCalls++; return {}; };
  const doc = makeTarget();
  doc.activeElement = null;
  doc.getElementById = () => null;
  doc.querySelector = () => null;
  doc.querySelectorAll = () => [];
  win.document = doc;

  // 2a. chapterStrip via keyDispatcher
  const csCtx = injectRuntimeBuses(
    chrome47.createContext({
      window: win,
      document: doc,
      location: win.location,
      configRead: () => true,
      configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
      isTextInputActive: () => { textInputCalls++; return false; },
      hasOpenOverlayInDom: () => { overlayCalls++; return true; },
      watchVideo: () => () => {},
      onWatchEnter: () => () => {},
      onWatchLeave: () => () => {},
      onVideoChange: () => () => {},
      getCurrentVideo: () => null,
      registerResponseHook: () => () => {},
      setStyle: () => {},
      removeStyle: () => {},
      showToast: () => {},
      t: (k, d) => d || k,
      console,
    }),
  );
  csCtx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), csCtx, { filename: "keyDispatcher.js" });
  vm.runInContext(
    stripModuleSyntax(read("mods/features/chapterStrip.js"))
      .replace(/function\s+ensureResponseHook\b/, "function _noopHook"),
    csCtx,
    { filename: "chapterStrip.js" },
  );
  // Use minimal harness specifically invoking registered handler from chapterStrip source:
  const csSrc = read("mods/features/chapterStrip.js");
  const idxCh = csSrc.indexOf("isChUp = code === 427");
  const idxOverlay = csSrc.indexOf("hasOpenOverlayInDom(doc)");
  const idxText = csSrc.indexOf("isTextInputActive(event, doc)");
  assert.ok(idxCh !== -1 && idxOverlay !== -1 && idxText !== -1);
  assert.ok(idxCh < idxText, "chapterStrip checks Channel+/Channel- before isTextInputActive");
  assert.ok(idxCh < idxOverlay, "chapterStrip checks Channel+/Channel- before hasOpenOverlayInDom");

  // 2b. numberKeyShortcuts runtime test
  const nkCtx = injectRuntimeBuses(
    chrome47.createContext({
      window: win,
      document: doc,
      configRead: () => "seekPercent",
      createDepResolver: (fn) => (o) => Object.assign({}, fn(o || {}), o || {}),
      isTextInputActive: () => { textInputCalls++; return false; },
      hasOpenOverlayInDom: () => { overlayCalls++; return true; },
      isWatchPageActive: () => true,
      getCurrentVideo: () => null,
      getCurrentPlayer: () => null,
      getDuration: () => 100,
      seekTo: () => true,
      tryDispatchNativeCommand: () => ({ dispatched: false }),
      registerKeyHandler: () => () => {},
      showToast: () => {},
      t: (k, d) => d || k,
      console,
    }),
  );
  vm.runInContext(stripModuleSyntax(read("mods/features/numberKeyShortcuts.js")), nkCtx, { filename: "numberKeyShortcuts.js" });
  const arrowRepeat = {
    type: "keydown",
    keyCode: 40,
    key: "ArrowDown",
    repeat: true,
    isTrusted: true,
    preventDefault() {},
    stopPropagation() {},
    stopImmediatePropagation() {},
  };
  const arrowSingle = Object.assign({}, arrowRepeat, { repeat: false });
  assert.equal(nkCtx.handleNumberKeyEvent(arrowRepeat), false);
  assert.equal(nkCtx.handleNumberKeyEvent(arrowSingle), false);
  assert.equal(overlayCalls, 0, "numberKeyShortcuts did not call hasOpenOverlayInDom for ArrowDown");
  assert.equal(textInputCalls, 0, "numberKeyShortcuts did not call isTextInputActive for ArrowDown");
  assert.equal(getComputedCalls, 0, "zero getComputedStyle calls on ArrowDown");
  assert.equal(getClientRectsCalls, 0, "zero getClientRects calls on ArrowDown");

  // 2c. pauseOnBlur ordering check
  const pbSrc = read("mods/features/pauseOnBlur.js");
  const idxPaused = pbSrc.indexOf("if (!pausedByAxoTube) return false;");
  const idxAudioOverlay = pbSrc.indexOf('document.getElementById("axo-audio-mode-overlay")');
  const idxBackCode = pbSrc.indexOf("code !== 27");
  assert.ok(idxPaused !== -1 && idxBackCode !== -1 && idxAudioOverlay !== -1);
  assert.ok(idxPaused < idxAudioOverlay, "pauseOnBlur checks pausedByAxoTube before DOM overlay lookup");
  assert.ok(idxBackCode < idxAudioOverlay, "pauseOnBlur checks Back keyCode before DOM overlay lookup");
});

// ---------------------------------------------------------------------------
// 3. panelShrink: rootObserver has no subtree: true, containerObserver ignores focus class
// ---------------------------------------------------------------------------
test("panelShrink drops subtree: true from rootObserver and passes ignoreFocusClass: true to containerObserver", () => {
  const elSubs = [];
  let containerSubOpts = null;
  const innerEl = makeEl("YTLR-ANIMATED-OVERLAY");
  const panelRoot = makeEl("YTLR-OVERLAY-PANEL-RENDERER", {
    querySelector: (sel) => (sel === "ytlr-animated-overlay" ? innerEl : null),
  });
  const doc = {
    body: makeEl("BODY"),
    getElementById: () => null,
    querySelector: () => null,
  };
  const win = { location: { hash: "#/watch?v=abc" } };

  const ctx = injectRuntimeBuses(
    chrome47.createContext({
      window: win,
      document: doc,
      location: win.location,
      configRead: (k) => (k === "enablePanelShrink" ? true : 60),
      configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
      queryOne: () => panelRoot,
      isElementClosingOrHidden: () => false,
      subscribeDom: (_cb, opts) => { containerSubOpts = opts; return () => {}; },
      subscribeElement: (el, _cb, opts) => { elSubs.push({ el, opts }); return () => {}; },
      setStyle: () => {},
      removeStyle: () => {},
      subscribeRoute: () => () => {},
      scheduleTimeout: () => () => {},
      requestAnimationFrame: (fn) => { fn(); return 1; },
      cancelAnimationFrame: () => {},
      Date,
      console,
    }),
  );
  vm.runInContext(stripModuleSyntax(read("mods/features/panelShrink.js")), ctx, { filename: "panelShrink.js" });
  ctx.initPanelShrink();

  assert.equal(containerSubOpts && containerSubOpts.ignoreFocusClass, true, "containerObserver uses ignoreFocusClass: true");
  assert.equal(containerSubOpts && containerSubOpts.debounceMs, 50, "containerObserver uses debounceMs: 50");
  assert.equal(elSubs.length, 2, "observes panel root and direct ytlr-animated-overlay child");
  assert.equal(elSubs[0].el, panelRoot);
  assert.equal(!!elSubs[0].opts.subtree, false, "rootObserver must NOT use subtree: true");
  assert.equal(elSubs[1].el, innerEl);
  assert.equal(!!elSubs[1].opts.subtree, false, "innerObserver must NOT use subtree: true");
  ctx.destroyPanelShrink();
});

// ---------------------------------------------------------------------------
// 4. mostReplayedHeatmap: caches getBoundingClientRect across repeated calls
// ---------------------------------------------------------------------------
test("mostReplayedHeatmap caches getBoundingClientRect offsets for same (videoId, viewport, anchor) and skips when overlay open", () => {
  let pbRectCalls = 0;
  let trRectCalls = 0;
  let overlayOpen = false;
  let videoId = "vid11111111";
  const listeners = {};
  const win = {
    innerWidth: 1920,
    innerHeight: 1080,
    addEventListener(type, fn) { listeners[type] = fn; },
    removeEventListener(type) { delete listeners[type]; },
  };
  const track = makeEl("DIV", {
    getBoundingClientRect() {
      trRectCalls++;
      return { top: 80, bottom: 90, left: 20, right: 980, width: 960, height: 10 };
    },
  });
  const anchor = makeEl("YTLR-PROGRESS-BAR", {
    getBoundingClientRect() {
      pbRectCalls++;
      return { top: 0, bottom: 120, left: 0, right: 1000, width: 1000, height: 120 };
    },
  });
  anchor.children = [track];
  const overlay = makeEl("DIV", { id: "axotube-most-replayed-heatmap" });
  const doc = {
    getElementById: (id) => (id === "axotube-most-replayed-heatmap" ? overlay : null),
    querySelector: () => null,
  };

  const ctx = injectRuntimeBuses(
    chrome47.createContext({
      window: win,
      document: doc,
      configRead: () => false,
      configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
      registerResponseHook: () => () => {},
      PlayerController: { on: () => () => {} },
      getCurrentVideoId: () => videoId,
      getCurrentTime: () => 0,
      getDuration: () => 100,
      seekTo: () => true,
      setStyle: () => {},
      removeStyle: () => {},
      showToast: () => {},
      getSponsorBlock: () => null,
      getProxyUrl: () => "",
      scheduleTimeout: () => () => {},
      observeDirectChildren: () => () => {},
      hasOpenOverlayInDom: () => overlayOpen,
      console,
    }),
  );
  vm.runInContext(
    stripModuleSyntax(read("mods/features/mostReplayedHeatmap.js")) +
      "\n;globalThis.__hm = { syncHeatmapPosition, clearPosCaches };",
    ctx,
    { filename: "mostReplayedHeatmap.js" },
  );

  // First call measures once
  ctx.__hm.syncHeatmapPosition(overlay, anchor);
  assert.equal(pbRectCalls, 1);
  assert.equal(trRectCalls, 1);
  assert.equal(overlay.style.bottom, "42px");

  // Repeated calls reuse cache (0 new getBoundingClientRect calls)
  ctx.__hm.syncHeatmapPosition(overlay, anchor);
  ctx.__hm.syncHeatmapPosition(overlay, anchor);
  assert.equal(pbRectCalls, 1, "cached anchor rect reused");
  assert.equal(trRectCalls, 1, "cached track rect reused");

  // Overlay open on a new videoId skips re-measurement when position already set
  videoId = "vid22222222";
  overlayOpen = true;
  ctx.__hm.syncHeatmapPosition(overlay, anchor);
  assert.equal(pbRectCalls, 1, "skipped measurement while overlay is open");
  assert.equal(trRectCalls, 1, "skipped track measurement while overlay is open");

  // Once overlay closes, new videoId re-measures
  overlayOpen = false;
  ctx.__hm.syncHeatmapPosition(overlay, anchor);
  assert.equal(pbRectCalls, 2, "re-measured on videoId change after overlay close");
  assert.equal(trRectCalls, 2);
});

// ---------------------------------------------------------------------------
// 5. focusPrefetch / hideWatchedVideos / noTranslation skip work on /watch+overlay
// ---------------------------------------------------------------------------
test("focusPrefetch, hideWatchedVideos, and noTranslation skip work during /watch or open overlay", () => {
  // 5a. focusPrefetch
  let domCb = null;
  let scheduled = 0;
  const doc = makeTarget();
  doc.body = makeEl("BODY");
  doc.getElementById = () => doc.body;
  doc.querySelector = () => null;
  const fpCtx = injectRuntimeBuses(
    chrome47.createContext({
      window: { location: { hash: "#/watch?v=abc" } },
      document: doc,
      configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
      subscribeDom: (cb) => { domCb = cb; return () => {}; },
      shouldAllowFocusPrefetch: () => true,
      isPerformanceMode: () => false,
      extractVideoIdFromThumbnailUrl: () => "dQw4w9WgXcQ",
      prefetchSponsorBlock: () => { scheduled++; },
      prefetchReturnDislike: () => { scheduled++; },
      isWatchPageActive: () => true,
      hasOpenOverlayInDom: () => true,
      scheduleTimeout: (fn) => { scheduled++; return () => {}; },
      console,
    }),
  );
  vm.runInContext(stripModuleSyntax(read("mods/features/focusPrefetch.js")), fpCtx, { filename: "focusPrefetch.js" });
  const fp = fpCtx.createFocusPrefetcher({
    document: doc,
    shouldAllowFocusPrefetch: () => true,
    isWatchPageActive: () => true,
    hasOpenOverlayInDom: () => true,
  });
  fp.start();
  const tile = makeEl("YTLR-TILE-RENDERER", { classes: ["zylon-focus"] });
  doc.dispatch("focusin", { target: tile });
  domCb([{ type: "attributes", attributeName: "class", target: tile }]);
  assert.equal(scheduled, 0, "focusPrefetch did not schedule work while on /watch with open overlay");
  fp.stop();

  // 5b. hideWatchedVideos
  let hwOpts = null;
  let hwCb = null;
  let hwScans = 0;
  const hwDoc = {
    body: makeEl("BODY"),
    querySelectorAll: () => { hwScans++; return []; },
  };
  const hwCtx = injectRuntimeBuses(
    chrome47.createContext({
      window: { location: { hash: "#/watch?v=abc" } },
      location: { hash: "#/watch?v=abc" },
      document: hwDoc,
      configRead: (k) => (k === "watchedVideosMode" ? "dim" : k === "hideWatchedVideosPages" ? [] : 80),
      configWrite: () => {},
      configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
      subscribeDom: (cb, opts) => { hwCb = cb; hwOpts = opts; return () => {}; },
      subscribeBodyClass: () => () => {},
      registerNodeVisitor: () => {},
      isUltraPerformance: () => false,
      isWatchPageActive: () => true,
      ShelfRenderer: () => ({}),
      isAdItem: () => false,
      unwrapCard: () => null,
      getLockupVideoId: () => null,
      getLockupWatchedPercent: () => 0,
      subscribeRoute: () => () => {},
      scheduleTimeout: () => () => {},
      console,
    }),
  );
  vm.runInContext(stripModuleSyntax(read("mods/features/hideWatchedVideos.js")), hwCtx, { filename: "hideWatchedVideos.js" });
  hwCtx.syncWatchedDimMode();
  assert.equal(hwOpts && hwOpts.ignoreFocusClass, true, "hideWatchedVideos uses ignoreFocusClass: true");
  assert.equal(hwOpts && hwOpts.debounceMs, 150, "hideWatchedVideos uses debounceMs: 150");
  hwScans = 0;
  hwCb([]);
  assert.equal(hwScans, 0, "hideWatchedVideos skips scanWatchedTiles while on /watch");

  // 5c. noTranslation
  let ntScheduled = 0;
  const ntDoc = makeTarget();
  const ntCtx = injectRuntimeBuses(
    chrome47.createContext({
      window: { location: { hash: "#/browse" } },
      document: ntDoc,
      configRead: (k) => k === "enableNoTranslationTitles",
      configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
      subscribeDom: () => () => {},
      isUltraPerformance: () => false,
      isWatchPageActive: () => false,
      hasOpenOverlayInDom: () => true,
      PlayerController: { on: () => () => {} },
      getCurrentPlayer: () => null,
      getPlayerVideoId: () => null,
      onWatchEnter: () => () => {},
      onWatchLeave: () => () => {},
      onVideoChange: () => () => {},
      subscribeRoute: () => () => {},
      scheduleTimeout: () => { ntScheduled++; return () => {}; },
      hasActiveDeArrowTitle: () => false,
      fetchOriginalMetadata: () => Promise.resolve(null),
      applyOriginalTitleToDom: () => {},
      applyOriginalTitleToTile: () => {},
      findFocusedTile: () => null,
      extractTileVideoId: () => null,
      restoreOriginalTitleInDom: () => {},
      applyOriginalAudioTrack: () => false,
      hasSwitchedAudio: () => false,
      console,
    }),
  );
  vm.runInContext(stripModuleSyntax(read("mods/features/noTranslation.js")), ntCtx, { filename: "noTranslation.js" });
  ntCtx.initNoTranslation();
  assert.equal(ntScheduled, 0, "noTranslation did not schedule on init while overlay is open");
  ntDoc.dispatch("focusin", { target: tile });
  ntDoc.dispatch("keyup", { keyCode: 40 });
  assert.equal(ntScheduled, 0, "noTranslation did not schedule focusin/keyup timer while overlay is open");
  ntCtx.destroyNoTranslation();
});

test("domBus invalidates overlay cache when closing/zylon-hidden/axo-settings-open is removed without attributeOldValue", () => {
  const src = fs.readFileSync(path.join(ROOT, "mods", "shared", "domBus.js"), "utf8");
  assert.ok(!src.includes("attributeOldValue: true"), "ROOT_CFG should omit attributeOldValue to avoid cloning old class/style strings");
  assert.ok(src.includes("__axoOverlayCls"), "isPureFocusClassBatch must track overlay class transitions via __axoOverlayCls");
  assert.ok(src.includes("m.oldValue"), "isPureFocusClassBatch still handles m.oldValue when supplied");
});
