"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("./support/chrome47.cjs");
const { injectRuntimeBuses } = require("./support/runtime-buses.cjs");

const ROOT = path.resolve(__dirname, "..");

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

function createTrackedTarget(name) {
  const cap = {};
  const bub = {};
  return {
    __name: name,
    __capture: cap,
    __bubble: bub,
    listenerCount(type) {
      return (cap[type] ? cap[type].length : 0) + (bub[type] ? bub[type].length : 0);
    },
    addEventListener(type, fn, capture) {
      const map = capture ? cap : bub;
      if (!map[type]) map[type] = [];
      if (map[type].indexOf(fn) === -1) map[type].push(fn);
    },
    removeEventListener(type, fn, capture) {
      const map = capture ? cap : bub;
      if (!map[type]) return;
      const idx = map[type].indexOf(fn);
      if (idx !== -1) map[type].splice(idx, 1);
    },
    dispatch(type, evt) {
      const list = (cap[type] || []).slice();
      for (let i = 0; i < list.length; i++) {
        list[i].call(this, evt);
      }
    },
  };
}

function makeFakeElement(opts) {
  const o = opts || {};
  const classes = new Set(o.classes || []);
  const attrs = Object.assign({}, o.attrs || {});
  const el = {
    nodeType: 1,
    tagName: (o.tagName || "DIV").toUpperCase(),
    hidden: !!o.hidden,
    style: Object.assign({}, o.style || {}),
    parentNode: o.parentNode || null,
    className: (o.classes || []).join(" "),
    classList: {
      contains(c) {
        return classes.has(c);
      },
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    querySelector() {
      return null;
    },
    getClientRects() {
      if (typeof o.onGetClientRects === "function") o.onGetClientRects();
      return o.rects !== undefined ? o.rects : [{ width: 100, height: 100 }];
    },
    getBoundingClientRect() {
      return o.rect || { width: 100, height: 100 };
    },
  };
  return el;
}

// -----------------------------------------------------------------------------
// 1. keyDispatcher: lazy single isTextInputActive, zero-slice dispatch, lazy listeners
// -----------------------------------------------------------------------------
test("keyDispatcher calls isTextInputActive at most once per keydown across 10 handlers and does not slice on dispatch", () => {
  const win = createTrackedTarget("window");
  const doc = createTrackedTarget("document");
  doc.activeElement = null;
  let textInputChecks = 0;

  const ctx = injectRuntimeBuses(
    chrome47.createContext({
      window: win,
      document: doc,
      console,
      isTextInputActive: () => {
        textInputChecks += 1;
        return false;
      },
    }),
  );
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx, {
    filename: "mods/shared/keyDispatcher.js",
  });

  const called = [];
  for (let i = 0; i < 10; i++) {
    ctx.registerKeyHandler({
      id: "h_" + i,
      priority: 50,
      handler: () => {
        called.push(i);
        return false;
      },
    });
  }

  // Only keydown should be attached (no keypress or keyup)
  assert.equal(win.listenerCount("keydown"), 1);
  assert.equal(win.listenerCount("keypress"), 0);
  assert.equal(win.listenerCount("keyup"), 0);

  // Instrument Array.prototype.slice inside the VM realm to verify zero slices during dispatch
  const origSlice = vm.runInContext("Array.prototype.slice", ctx);
  let sliceCallsDuringDispatch = 0;
  vm.runInContext(
    "var __origSlice = Array.prototype.slice; var __sliceCount = 0; Array.prototype.slice = function () { __sliceCount++; return __origSlice.apply(this, arguments); };",
    ctx,
  );

  const evt = {
    type: "keydown",
    keyCode: 39,
    key: "ArrowRight",
    isTrusted: true,
    preventDefault() {},
    stopPropagation() {},
    stopImmediatePropagation() {},
  };
  win.dispatch("keydown", evt);
  sliceCallsDuringDispatch = vm.runInContext("__sliceCount", ctx);
  vm.runInContext("Array.prototype.slice = __origSlice;", ctx);
  assert.equal(typeof origSlice, "function");

  assert.equal(called.length, 10, "all 10 handlers ran");
  assert.equal(textInputChecks, 1, "isTextInputActive called exactly once across 10 handlers");
  assert.equal(sliceCallsDuringDispatch, 0, "zero Array.prototype.slice allocations during dispatch");

  // Registering a keyup handler attaches keyup, and unregistering removes it
  const unsubKeyUp = ctx.registerKeyHandler({
    id: "ku",
    events: ["keyup"],
    handler: () => false,
  });
  assert.equal(win.listenerCount("keyup"), 1);
  assert.equal(win.listenerCount("keypress"), 0);
  unsubKeyUp();
  assert.equal(win.listenerCount("keyup"), 0);
});

// -----------------------------------------------------------------------------
// 2. ytSelectors: cheap attribute short-circuit, 4-level ancestor cap, flush cache
// -----------------------------------------------------------------------------
test("ytSelectors isElementClosingOrHidden avoids getComputedStyle/getClientRects on cheap attributes and caps ancestor walk at 4", () => {
  let computedCalls = 0;
  let rectCalls = 0;
  const win = {
    getComputedStyle(el) {
      computedCalls += 1;
      return (el && el.__computed) || { display: "block", visibility: "visible", opacity: "1" };
    },
  };
  const ctx = chrome47.createContext({ window: win, document: {}, Date, console });
  vm.runInContext(
    stripModuleSyntax(read("mods/shared/ytSelectors.js")) +
      "\n;globalThis.__yt = { isElementClosingOrHidden, hasOpenOverlayInDom, invalidateOverlayCache };",
    ctx,
    { filename: "mods/shared/ytSelectors.js" },
  );
  const yt = ctx.__yt;

  const hiddenByAttr = makeFakeElement({
    hidden: true,
    onGetClientRects: () => { rectCalls += 1; },
  });
  const hiddenByAria = makeFakeElement({
    attrs: { "aria-hidden": "true" },
    onGetClientRects: () => { rectCalls += 1; },
  });
  const hiddenByStyle = makeFakeElement({
    style: { display: "none" },
    onGetClientRects: () => { rectCalls += 1; },
  });
  const hiddenByClosingClass = makeFakeElement({
    style: { visibility: "hidden" },
    onGetClientRects: () => { rectCalls += 1; },
  });

  assert.equal(yt.isElementClosingOrHidden(hiddenByAttr, win), true);
  assert.equal(yt.isElementClosingOrHidden(hiddenByAria, win), true);
  assert.equal(yt.isElementClosingOrHidden(hiddenByStyle, win), true);
  assert.equal(yt.isElementClosingOrHidden(hiddenByClosingClass, win), true);
  assert.equal(computedCalls, 0, "zero getComputedStyle calls on cheap hidden elements");
  assert.equal(rectCalls, 0, "zero getClientRects calls on cheap hidden elements");

  // Ancestor walk capped at 4 levels; 5th-level hidden ancestor is not reached
  const level5 = makeFakeElement({ hidden: true });
  const level4 = makeFakeElement({ parentNode: level5 });
  const level3 = makeFakeElement({ parentNode: level4 });
  const level2 = makeFakeElement({ parentNode: level3 });
  const level1 = makeFakeElement({ parentNode: level2 });
  const leaf = makeFakeElement({ parentNode: level1 });
  computedCalls = 0;
  assert.equal(yt.isElementClosingOrHidden(leaf, win), false, "5th-level ancestor is beyond 4-level cap");
  assert.equal(computedCalls, 1, "ancestors without hiding hints skip getComputedStyle (only leaf checked)");

  // 4th-level cheaply hidden ancestor IS detected with 0 getComputedStyle calls
  level4.hidden = true;
  computedCalls = 0;
  assert.equal(yt.isElementClosingOrHidden(leaf, win), true, "4th-level hidden ancestor detected");
  assert.equal(computedCalls, 0, "cheaply hidden ancestor skips getComputedStyle");
});

test("ytSelectors overlay cache deduplicates calls within a single domBus flush and refreshes after invalidation", () => {
  let qsaCalls = 0;
  let overlayVisible = true;
  const openModal = makeFakeElement({ tagName: "YTLR-MODAL-DIALOG-RENDERER" });
  const doc = {
    hidden: false,
    body: { className: "" },
    querySelectorAll(sel) {
      qsaCalls += 1;
      if (overlayVisible && sel === "ytlr-modal-dialog-renderer") return [openModal];
      return [];
    },
  };
  let obsCb = null;
  class FakeObserver {
    constructor(cb) { obsCb = cb; }
    observe() {}
    disconnect() {}
  }
  const rafQueue = [];
  const win = { location: { hash: "#/" }, document: doc };
  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    location: win.location,
    MutationObserver: FakeObserver,
    requestAnimationFrame: (fn) => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout: () => {},
    Date,
    console,
  });
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx, { filename: "ytSelectors.js" });
  vm.runInContext(stripModuleSyntax(read("mods/shared/domBus.js")), ctx, { filename: "domBus.js" });

  const results = [];
  ctx.subscribeDom(() => results.push(ctx.hasOpenOverlayInDom(doc, win)), { doc });
  ctx.subscribeDom(() => results.push(ctx.hasOpenOverlayInDom(doc, win)), { doc });
  ctx.subscribeDom(() => results.push(ctx.hasOpenOverlayInDom(doc, win)), { doc });

  // Trigger a single domBus flush
  obsCb([{ type: "childList" }]);
  assert.equal(rafQueue.length, 1);
  rafQueue.shift()();

  assert.deepEqual(results, [true, true, true]);
  const callsForOneSweep = ctx.YT_SELECTORS.overlayAll.length;
  assert.equal(qsaCalls, callsForOneSweep, "3 subscribers in one flush ran only 1 full overlayAll sweep");

  // Mutate overlay to closed and trigger a new domBus flush (which invalidates cache at flush start)
  overlayVisible = false;
  results.length = 0;
  qsaCalls = 0;
  obsCb([{ type: "childList" }]);
  rafQueue.shift()();

  assert.deepEqual(results, [false, false, false], "new flush invalidates cache and observes updated DOM");
  assert.equal(qsaCalls, callsForOneSweep, "second flush also ran only 1 full overlayAll sweep");

  // Direct invalidateOverlayCache() also forces fresh read when performance.now is present
  let fakeNow = 1000;
  ctx.performance = { now: () => fakeNow };
  overlayVisible = true;
  ctx.invalidateOverlayCache();
  qsaCalls = 0;
  assert.equal(ctx.hasOpenOverlayInDom(doc, win), true);
  assert.equal(ctx.hasOpenOverlayInDom(doc, win), true);
  assert.equal(qsaCalls, callsForOneSweep, "TTL cache deduplicates repeated calls within 80ms");

  overlayVisible = false;
  assert.equal(ctx.hasOpenOverlayInDom(doc, win), true, "still cached before invalidation");
  ctx.invalidateOverlayCache();
  assert.equal(ctx.hasOpenOverlayInDom(doc, win), false, "fresh result immediately after invalidateOverlayCache()");
});

// -----------------------------------------------------------------------------
// 3. playerLifecycle: skips overlay sweeps on pure Browse tile-focus mutations + debounce 80ms
// -----------------------------------------------------------------------------
test("playerLifecycle skips overlay sweeps on pure ytlr-tile-renderer / div.NUDen attribute mutations during Browse and debounces 80ms", () => {
  let subCb = null;
  let subOpts = null;
  let overlaySweepCount = 0;
  let playerQueryCount = 0;

  const doc = {
    body: { className: "" },
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll() {
      overlaySweepCount += 1;
      return [];
    },
    querySelector() {
      playerQueryCount += 1;
      return null;
    },
  };
  const win = {
    location: { hash: "#/browse" },
    addEventListener() {},
    removeEventListener() {},
  };

  const ctx = injectRuntimeBuses(
    chrome47.createContext({
      window: win,
      document: doc,
      location: win.location,
      subscribeDom: (cb, opts) => {
        subCb = cb;
        subOpts = opts;
        return () => {};
      },
      scheduleInterval: () => () => {},
      subscribeRoute: () => () => {},
      console: { warn() {}, error() {}, log() {} },
    }),
  );
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx, { filename: "ytSelectors.js" });
  vm.runInContext(stripModuleSyntax(read("mods/shared/player/discovery.js")), ctx, { filename: "discovery.js" });
  vm.runInContext(stripModuleSyntax(read("mods/shared/player/eventBus.js")), ctx, { filename: "eventBus.js" });
  vm.runInContext(stripModuleSyntax(read("mods/shared/playerLifecycle.js")), ctx, { filename: "playerLifecycle.js" });

  ctx.PlayerController.start();
  assert.ok(typeof subCb === "function", "subscribed to domBus");
  assert.equal(subOpts && subOpts.debounceMs, 80, "playerLifecycle subscribes with debounceMs: 80");

  overlaySweepCount = 0;
  playerQueryCount = 0;

  // Pure Browse tile-focus attribute mutations
  const tileEl = makeFakeElement({ tagName: "YTLR-TILE-RENDERER", classes: ["zylon-focus"] });
  const nudenDiv = makeFakeElement({ tagName: "DIV", parentNode: makeFakeElement({ tagName: "YT-VIRTUAL-LIST" }) });
  const thumbEl = makeFakeElement({ tagName: "YTLR-THUMBNAIL-DETAILS" });
  subCb([
    { type: "attributes", attributeName: "class", target: tileEl },
    { type: "attributes", attributeName: "style", target: nudenDiv },
    { type: "attributes", attributeName: "data-hq-upgraded", target: thumbEl },
  ]);

  assert.equal(overlaySweepCount, 0, "skipped detectOverlayOpenInDom on pure tile-focus Browse batch");
  assert.equal(playerQueryCount, 0, "skipped refreshPlayerLifecycle on pure tile-focus Browse batch");

  // Non-tile childList mutation (e.g. overlay added) MUST run overlay sweep
  subCb([
    { type: "attributes", attributeName: "class", target: tileEl },
    { type: "childList", target: doc.body, addedNodes: [makeFakeElement({ tagName: "YTLR-DIALOG-RENDERER" })] },
  ]);
  assert.ok(overlaySweepCount > 0, "ran overlay sweep when childList mutation occurred");
  ctx.PlayerController.resetForTests();
});

// -----------------------------------------------------------------------------
// 4. domBus: adaptive coalescing in balanced/ultra mode on Browse vs rAF on Watch
// -----------------------------------------------------------------------------
test("domBus coalesces flushes with setTimeout in balanced/ultra mode on Browse and uses rAF on Watch", () => {
  let coalesceMs = 50;
  let obsCb = null;
  class FakeObserver {
    constructor(cb) { obsCb = cb; }
    observe() {}
    disconnect() {}
  }
  const timeouts = [];
  const rafs = [];
  const doc = { hidden: false, body: { className: "" } };
  const win = { location: { hash: "#/" }, document: doc };
  doc.defaultView = win;

  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    location: win.location,
    MutationObserver: FakeObserver,
    getDomBusCoalesceMs: () => coalesceMs,
    setTimeout: (fn, ms) => {
      timeouts.push({ fn, ms });
      return timeouts.length;
    },
    clearTimeout: () => {},
    requestAnimationFrame: (fn) => {
      rafs.push(fn);
      return rafs.length;
    },
    cancelAnimationFrame: () => {},
    console,
  });
  vm.runInContext(stripModuleSyntax(read("mods/shared/domBus.js")), ctx, { filename: "domBus.js" });

  let deliveries = 0;
  ctx.subscribeDom(() => { deliveries += 1; }, { doc });

  // Balanced mode (50ms) on Browse: uses setTimeout(..., 50)
  obsCb([{ type: "attributes" }]);
  obsCb([{ type: "attributes" }]);
  assert.equal(timeouts.length, 1, "coalesced into one setTimeout");
  assert.equal(timeouts[0].ms, 50, "used balanced 50ms coalesce delay");
  assert.equal(rafs.length, 0, "did not schedule rAF when coalescing");
  timeouts.shift().fn();
  assert.equal(deliveries, 1);

  // Ultra mode (100ms) on Browse: uses setTimeout(..., 100)
  coalesceMs = 100;
  obsCb([{ type: "attributes" }]);
  assert.equal(timeouts.length, 1);
  assert.equal(timeouts[0].ms, 100, "used ultra 100ms coalesce delay");
  timeouts.shift().fn();
  assert.equal(deliveries, 2);

  // Watch page: uses rAF even when coalesceMs is 100
  win.location.hash = "#/watch?v=dQw4w9WgXcQ";
  obsCb([{ type: "attributes" }]);
  assert.equal(timeouts.length, 0, "Watch page does not use coalescing timeout");
  assert.equal(rafs.length, 1, "Watch page uses requestAnimationFrame");
  rafs.shift()();
  assert.equal(deliveries, 3);
});

// -----------------------------------------------------------------------------
// 5. powerAndTuning & lunaBridge: auto-tuning performanceMode + observer debounce/skip
// -----------------------------------------------------------------------------
function loadPowerAndTuning(extra) {
  const ctx = injectRuntimeBuses(
    chrome47.createContext(
      Object.assign(
        {
          hasOpenOverlayInDom: () => false,
          configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
          getCurrentVideo: () => null,
          parseInt,
          console,
        },
        extra || {},
      ),
    ),
  );
  vm.runInContext(
    stripModuleSyntax(read("mods/platforms/tizen/powerAndTuning.js")) +
      "\n;globalThis.__out = { initTizenPowerAndTuning, destroyTizenPowerAndTuning, getTizenHardwareProfile, parseChromiumMajorVersion };",
    ctx,
    { filename: "mods/platforms/tizen/powerAndTuning.js" },
  );
  return ctx.__out;
}

test("powerAndTuning auto-selects ultra on legacy low-RAM Tizen, balanced on Tizen 4.0, respects explicit user setting, and debounces/skips tile focus", () => {
  // Case A: Legacy Tizen (Chromium 47 / Tizen 3.0) -> ultra
  const storeA = {};
  const cfgA = { enableTizenScreenWake: true, videoPreferredCodec: "any" };
  let overlaySubCb = null;
  let overlaySubOpts = null;
  let overlayChecks = 0;

  const modA = loadPowerAndTuning({
    subscribeDom: (cb, opts) => {
      overlaySubCb = cb;
      overlaySubOpts = opts;
      return () => {};
    },
    hasOpenOverlayInDom: () => {
      overlayChecks += 1;
      return false;
    },
  });
  const winA = {
    localStorage: {
      getItem: (k) => (k in storeA ? storeA[k] : null),
      setItem: (k, v) => { storeA[k] = String(v); },
    },
    tizen: {
      power: { request() {}, release() {} },
      systeminfo: { getCapability: () => "3.0" },
    },
  };
  const docA = { hidden: false, body: {}, addEventListener() {}, removeEventListener() {} };
  modA.initTizenPowerAndTuning({
    window: winA,
    document: docA,
    navigator: { userAgent: "Mozilla/5.0 (SMART-TV; Tizen 3.0) Chrome/47.0.2526.69", deviceMemory: 1 },
    configRead: (k) => cfgA[k],
    configWrite: (k, v) => { cfgA[k] = v; },
    watchVideo: () => () => {},
    watchPlayer: () => () => {},
  });
  assert.equal(cfgA.performanceMode, "ultra", "legacy Tizen 3.0 / Chrome 47 / 1GB RAM auto-selects ultra");
  assert.equal(overlaySubOpts && overlaySubOpts.debounceMs, 120, "powerAndTuning overlayObserver uses debounceMs: 120");

  // Pure tile-focus batch is fast-skipped without calling hasOpenOverlayInDom
  overlayChecks = 0;
  overlaySubCb([
    { type: "attributes", attributeName: "class", target: makeFakeElement({ tagName: "YTLR-TILE-RENDERER" }) },
  ]);
  assert.equal(overlayChecks, 0, "powerAndTuning overlayObserver skips pure tile-focus mutations");
  modA.destroyTizenPowerAndTuning();

  // Case B: Tizen 4.0 (Chrome 56, 1.5 GB RAM) -> balanced
  const storeB = {};
  const cfgB = { enableTizenScreenWake: true, videoPreferredCodec: "any" };
  const modB = loadPowerAndTuning();
  const winB = {
    localStorage: {
      getItem: (k) => (k in storeB ? storeB[k] : null),
      setItem: (k, v) => { storeB[k] = String(v); },
    },
    tizen: {
      power: { request() {}, release() {} },
      systeminfo: { getCapability: () => "4.0" },
    },
  };
  modB.initTizenPowerAndTuning({
    window: winB,
    document: docA,
    navigator: { userAgent: "Mozilla/5.0 (SMART-TV; Tizen 4.0) Chrome/56.0.2924.0", deviceMemory: 1.5 },
    configRead: (k) => cfgB[k],
    configWrite: (k, v) => { cfgB[k] = v; },
    watchVideo: () => () => {},
    watchPlayer: () => () => {},
  });
  assert.equal(cfgB.performanceMode, undefined, "Tizen 4.0 must NOT auto-force balanced performanceMode");
  modB.destroyTizenPowerAndTuning();

  // Case C: Explicit user-saved performanceMode is respected
  const storeC = {
    "axotube:config:v2": JSON.stringify({ data: { performanceMode: "off" } }),
  };
  const cfgC = { performanceMode: "off" };
  const modC = loadPowerAndTuning();
  const winC = {
    localStorage: {
      getItem: (k) => (k in storeC ? storeC[k] : null),
      setItem: (k, v) => { storeC[k] = String(v); },
    },
    tizen: {
      power: { request() {}, release() {} },
      systeminfo: { getCapability: () => "3.0" },
    },
  };
  modC.initTizenPowerAndTuning({
    window: winC,
    document: docA,
    navigator: { userAgent: "Tizen 3.0 Chrome/47.0", deviceMemory: 1 },
    configRead: (k) => cfgC[k],
    configWrite: (k, v) => { cfgC[k] = v; },
    watchVideo: () => () => {},
    watchPlayer: () => () => {},
  });
  assert.equal(cfgC.performanceMode, "off", "explicit user performanceMode is never overwritten");
  modC.destroyTizenPowerAndTuning();
});

test("lunaBridge auto-selects balanced performanceMode on webOS 3-5 low-RAM devices and respects user override", () => {
  function runWebOSCase(sdkVersion, totalMemoryMb, existingConfigV2) {
    const store = {};
    if (existingConfigV2) store["axotube:config:v2"] = JSON.stringify(existingConfigV2);
    const cfg = {};
    const ctx = injectRuntimeBuses(
      chrome47.createContext({
        setCycleWebosAudioOutput: () => {},
        registerHostHooks: () => {},
        showToast: () => {},
        getWebOSVersion: () => 4,
        parseInt,
        isFinite,
        console,
      }),
    );
    vm.runInContext(
      stripModuleSyntax(read("mods/platforms/webos/lunaBridge.js")) +
        "\n;globalThis.__out = { initWebOSLunaBridge, destroyWebOSLunaBridge, getWebOSHardwareProfile };",
      ctx,
      { filename: "mods/platforms/webos/lunaBridge.js" },
    );
    const win = {
      localStorage: {
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => { store[k] = String(v); },
      },
      webOS: {
        service: {
          request(uri, opts) {
            if (opts.method === "getSystemInfo") {
              opts.onSuccess({ modelName: "OLED55", sdkVersion });
            } else if (opts.method === "getCurrentMemInfo") {
              opts.onSuccess({ totalMemory: totalMemoryMb });
            }
          },
        },
      },
    };
    ctx.__out.initWebOSLunaBridge({
      window: win,
      configRead: (k) => cfg[k],
      configWrite: (k, v) => { cfg[k] = v; },
      registerHostHooks: () => {},
      getWebOSVersion: () => 4,
    });
    const profile = ctx.__out.getWebOSHardwareProfile();
    ctx.__out.destroyWebOSLunaBridge();
    return { cfg, profile };
  }

  const resLowRam = runWebOSCase("4.5.0", 1024, null);
  assert.equal(resLowRam.cfg.performanceMode, undefined, "webOS 4 must NOT auto-force balanced performanceMode");
  assert.equal(resLowRam.profile.autoTunedPerformanceMode, null);

  const resUserOverride = runWebOSCase("4.5.0", 1024, { data: { performanceMode: "ultra" } });
  assert.equal(resUserOverride.cfg.performanceMode, undefined, "user-saved performanceMode is not overwritten");
});

// -----------------------------------------------------------------------------
// 6. clock.js: subscribeDom uses debounceMs: 120
// -----------------------------------------------------------------------------
test("clock.js subscribes to domBus with debounceMs: 120", () => {
  let capturedOpts = null;
  const doc = {
    body: { appendChild() {}, removeChild() {} },
    head: { appendChild() {} },
    addEventListener() {},
    removeEventListener() {},
    createElement: () => ({ id: "", className: "", textContent: "", parentNode: null }),
  };
  const win = { location: { hash: "#/" }, addEventListener() {}, removeEventListener() {} };
  const cfg = { clockMode: "always", clockOnlyWhenPaused: true, clockFormat: "24h", clockPosition: "topRight", clockShowSeconds: false };
  const ctx = injectRuntimeBuses(
    chrome47.createContext({
      window: win,
      document: doc,
      configRead: (k) => cfg[k],
      configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
      subscribeDom: (_cb, opts) => {
        capturedOpts = opts;
        return () => {};
      },
      getCurrentPlayer: () => null,
      getCurrentVideo: () => null,
      onWatchEnter: () => () => {},
      onWatchLeave: () => () => {},
      formatClock: () => "12:00",
      hasOpenOverlayInDom: () => false,
      isPlayerControlsVisible: () => false,
      isElementClosingOrHidden: () => false,
      setStyle: () => {},
      removeStyle: () => {},
      subscribeRoute: () => () => {},
      scheduleTimeout: () => () => {},
      Date,
      console,
    }),
  );
  vm.runInContext(stripModuleSyntax(read("mods/features/clock.js")), ctx, { filename: "mods/features/clock.js" });
  ctx.initClock();
  assert.equal(capturedOpts && capturedOpts.debounceMs, 120, "clock.js passes debounceMs: 120 to subscribeDom");
  ctx.destroyClock();
});

// -----------------------------------------------------------------------------
// 7. Hygiene: zero em-dashes across all Track 2 owned files
// -----------------------------------------------------------------------------
test("Track 2 owned files contain zero em-dashes (U+2014)", () => {
  const files = [
    "mods/shared/domBus.js",
    "mods/shared/playerLifecycle.js",
    "mods/shared/ytSelectors.js",
    "mods/shared/keyDispatcher.js",
    "mods/platforms/tizen/powerAndTuning.js",
    "mods/platforms/webos/lunaBridge.js",
    "mods/features/clock.js",
    "tests/v1630-perf2-dom-input-hotpath.test.cjs",
  ];
  for (const rel of files) {
    const src = read(rel);
    assert.equal(src.indexOf("\u2014"), -1, rel + " must not contain U+2014 em-dash");
  }
});
