"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blankSyntax } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");
const readMod = (rel) => blankSyntax(fs.readFileSync(path.join(ROOT, rel), "utf8"));

test("CORE-01: player/discovery.js getCurrentVideoId has no ReferenceError and resolves from DOM/URL", () => {
  const ctx = vm.createContext({
    window: { location: { hash: "#/watch?v=dQw4w9WgXcQ" } },
    document: { querySelector: () => null, querySelectorAll: () => [] },
  });
  vm.runInContext(readMod("mods/shared/player/discovery.js") + "\n;globalThis.__m = { getCurrentVideoId };", ctx);
  assert.equal(ctx.__m.getCurrentVideoId(), "dQw4w9WgXcQ");
  assert.equal(ctx.__m.getCurrentVideoId({ getVideoData: () => ({ video_id: "abc12345678" }) }), "abc12345678");
});

test("2026 Leanback ytSelectors: unified overlay stage, getFocusedLeaf, isPlayerControlsVisible", () => {
  const stage = { tagName: "YT-UNIFIED-OVERLAY-STAGE", style: { visibility: "visible" }, className: "", parentNode: null };
  const panel = {
    tagName: "YTLR-OVERLAY-PANEL-RENDERER",
    style: {},
    className: "",
    parentNode: stage,
    getBoundingClientRect: () => ({ width: 400, height: 600 }),
    getClientRects: () => [{ width: 400, height: 600 }],
    querySelector: () => null,
  };
  const app = { tagName: "YTLR-APP", className: "zylon-focus", style: {}, parentNode: null, querySelectorAll: () => [leafBtn] };
  const leafBtn = { tagName: "YT-BUTTON-CONTAINER", className: "zylon-focus", style: {}, parentNode: app, querySelectorAll: () => [] };
  const progressBar = {
    tagName: "YTLR-PROGRESS-BAR",
    className: "zylon-hidden",
    style: { display: "none" },
    parentNode: null,
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
    getClientRects: () => [],
  };
  const doc = {
    activeElement: app,
    querySelectorAll(sel) {
      if (sel === "yt-unified-overlay-stage ytlr-overlay-panel-renderer") return [panel];
      if (sel === ".zylon-focus") return [app, leafBtn];
      if (sel === "ytlr-progress-bar") return [progressBar];
      return [];
    },
  };
  const ctx = vm.createContext({ window: {}, document: doc, Date, console });
  vm.runInContext(
    readMod("mods/shared/ytSelectors.js") +
      "\n;globalThis.__m = { hasOpenOverlayInDom, getFocusedLeaf, isPlayerControlsVisible };",
    ctx
  );

  assert.equal(ctx.__m.hasOpenOverlayInDom(doc, {}), true);
  stage.style.visibility = "hidden";
  assert.equal(ctx.__m.hasOpenOverlayInDom(doc, {}), false);

  assert.equal(ctx.__m.getFocusedLeaf(doc, {}), leafBtn);

  assert.equal(ctx.__m.isPlayerControlsVisible(doc, {}), false);
  progressBar.className = "";
  progressBar.style.display = "block";
  progressBar.getClientRects = () => [{ width: 800, height: 12 }];
  assert.equal(ctx.__m.isPlayerControlsVisible(doc, {}), true);
});

test("CORE-03: eventBus subscribeVisibility supports separate capture and bubble listeners on document", () => {
  const calls = [];
  const doc = {
    addEventListener(type, fn, cap) { calls.push(["add", type, !!cap]); },
    removeEventListener(type, fn, cap) { calls.push(["rm", type, !!cap]); },
  };
  const ctx = vm.createContext({ window: { document: doc }, document: doc });
  vm.runInContext(readMod("mods/shared/eventBus.js") + "\n;globalThis.__m = { subscribeVisibility, resetEventBus };", ctx);

  const u1 = ctx.__m.subscribeVisibility(() => {}, { document: doc, capture: true });
  const u2 = ctx.__m.subscribeVisibility(() => {}, { document: doc, capture: false });
  assert.deepEqual(calls, [
    ["add", "visibilitychange", true],
    ["add", "visibilitychange", false],
  ]);
  u1();
  u2();
  assert.deepEqual(calls.slice(2), [
    ["rm", "visibilitychange", true],
    ["rm", "visibilitychange", false],
  ]);
});

test("CORE-05 & CORE-06: keyDispatcher unifies window/document priority order and suppresses trailing keyup", () => {
  const winListeners = {};
  const docListeners = {};
  const win = {
    addEventListener(t, fn) { (winListeners[t] = winListeners[t] || []).push(fn); },
    removeEventListener(t, fn) { winListeners[t] = (winListeners[t] || []).filter((x) => x !== fn); },
  };
  const doc = {
    addEventListener(t, fn) { (docListeners[t] = docListeners[t] || []).push(fn); },
    removeEventListener(t, fn) { docListeners[t] = (docListeners[t] || []).filter((x) => x !== fn); },
  };
  win.document = doc;

  const ctx = vm.createContext({ window: win, document: doc, Date, isTextInputActive: () => false });
  vm.runInContext(
    readMod("mods/shared/keyDispatcher.js") +
      "\n;globalThis.__m = { registerKeyHandler, consumeKeyUp, clearAllKeyHandlers, KEY_PRIORITIES };",
    ctx
  );

  const order = [];
  // Register lower-priority handler on window FIRST, higher-priority handler on document SECOND
  ctx.__m.registerKeyHandler({
    id: "low-win",
    priority: 50,
    target: win,
    window: win,
    document: doc,
    handler: () => { order.push("low-win"); return false; },
  });
  ctx.__m.registerKeyHandler({
    id: "high-doc",
    priority: 10,
    target: doc,
    window: win,
    document: doc,
    handler: () => { order.push("high-doc"); return { handled: true, swallowKeyUp: true }; },
  });

  const downEv = { keyCode: 13, key: "Enter", prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } };
  for (const fn of winListeners.keydown || []) fn(downEv);
  // Propagating same event to doc must not double-dispatch
  for (const fn of docListeners.keydown || []) fn(downEv);

  assert.deepEqual(order, ["high-doc"], "higher-priority doc handler must beat lower-priority win handler");
  assert.equal(downEv.prevented, true);

  // Trailing keyup for keyCode 13 must be swallowed even after handler unregisters
  const upEv = { keyCode: 13, key: "Enter", prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } };
  for (const fn of winListeners.keyup || []) fn(upEv);
  assert.equal(upEv.prevented, true, "trailing keyup must be suppressed");
  ctx.__m.clearAllKeyHandlers();
});

test("CORE-07: responsePipeline runs typed and wildcard visitors in strict unified priority order", () => {
  const ctx = vm.createContext({ console, Date, configRead: () => true });
  vm.runInContext(readMod("mods/shared/responsePipeline.js") + "\n;globalThis.__m = { walkJsonTree };", ctx);

  const order = [];
  ctx.__m.walkJsonTree({ tileRenderer: { id: "t1" } }, [
    { types: ["tileRenderer"], priority: 20, fn: () => order.push("typed-20") },
    { types: ["*"], priority: 10, fn: (_n, c) => { if (c.key === "tileRenderer") order.push("wild-10"); } },
    { types: ["tileRenderer"], priority: 5, fn: () => order.push("typed-5") },
    { types: ["*"], priority: 30, fn: (_n, c) => { if (c.key === "tileRenderer") order.push("wild-30"); } },
  ]);
  assert.deepEqual(order, ["typed-5", "wild-10", "typed-20", "wild-30"]);
});

test("CORE-10: scheduler preserves elapsed time across heartbeat resets without starving longer intervals", () => {
  let now = 1000;
  let intervalCb = null;
  let intervalMs = 0;
  const si = (fn, ms) => { intervalCb = fn; intervalMs = ms; return 1; };
  const ci = () => {};
  const ctx = vm.createContext({
    Date: { now: () => now },
    document: { hidden: false },
    window: { setInterval: si, clearInterval: ci },
    setInterval: si,
    clearInterval: ci,
  });
  vm.runInContext(readMod("mods/shared/scheduler.js") + "\n;globalThis.__m = { scheduleInterval, resetScheduler };", ctx);

  let slowRuns = 0;
  let fastRuns = 0;
  ctx.__m.scheduleInterval(5000, () => { slowRuns++; });
  // Advance 3000ms before adding a faster 1000ms task (triggers heartbeat reset)
  now += 3000;
  ctx.__m.scheduleInterval(1000, () => { fastRuns++; });
  assert.equal(intervalMs, 1000);
  // Advance 2000ms (total 5000ms elapsed since slow task registered)
  now += 1000;
  intervalCb();
  now += 1000;
  intervalCb();
  assert.equal(slowRuns, 1, "slow 5000ms task must fire at t=5000ms without starvation");
  assert.equal(fastRuns, 2);
  ctx.__m.resetScheduler();
});

test("CORE-11: fetchWithTimeout links caller AbortSignal instead of overwriting it", async () => {
  let capturedSignal = null;
  const ctx = vm.createContext({
    AbortController,
    Promise,
    Error,
    scheduleTimeout: () => () => {},
    fetch: (_url, opts) => {
      capturedSignal = opts.signal;
      return new Promise((_res, rej) => {
        opts.signal.addEventListener("abort", () => rej(new Error("aborted-by-caller")));
      });
    },
  });
  vm.runInContext(readMod("mods/shared/fetch.js") + "\n;globalThis.__m = { createFetchWithTimeout };", ctx);

  const callerCtrl = new AbortController();
  const f = ctx.__m.createFetchWithTimeout(5000);
  const p = f("https://example.test", { signal: callerCtrl.signal });
  assert.ok(capturedSignal);
  callerCtrl.abort();
  await assert.rejects(p, /aborted-by-caller/);
});

test("styleManager: dedicated axotube-theme-style with CSP nonce re-appends after late YouTube stylesheets", () => {
  const headChildren = [];
  let headMutCb = null;
  const makeEl = (tag, id, nonce) => ({
    tagName: tag.toUpperCase(),
    id: id || "",
    nonce: nonce || "",
    textContent: "",
    parentNode: null,
    getAttribute(k) { return k === "nonce" ? this.nonce || null : null; },
    setAttribute(k, v) { if (k === "nonce") this.nonce = v; },
  });
  const ytStyle = makeEl("style", "yt-base", "csp-123");
  headChildren.push(ytStyle);
  const head = {
    get lastChild() { return headChildren[headChildren.length - 1] || null; },
    appendChild(el) {
      const idx = headChildren.indexOf(el);
      if (idx !== -1) headChildren.splice(idx, 1);
      el.parentNode = head;
      headChildren.push(el);
      return el;
    },
    removeChild(el) {
      const idx = headChildren.indexOf(el);
      if (idx !== -1) headChildren.splice(idx, 1);
      el.parentNode = null;
    },
  };
  const doc = {
    head,
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => headChildren.find((c) => c.id === id) || null,
    querySelectorAll: (sel) => (sel === "style[nonce]" ? headChildren.filter((c) => c.nonce) : []),
    querySelector: (sel) => (sel === "style[nonce]" ? headChildren.find((c) => c.nonce) || null : null),
  };

  const ctx = vm.createContext({
    document: doc,
    subscribeElement: (_el, cb) => { headMutCb = cb; return () => { headMutCb = null; }; },
  });
  vm.runInContext(readMod("mods/shared/styleManager.js") + "\n;globalThis.__m = { setStyle, clearAllStyles };", ctx);

  ctx.__m.setStyle("axo-theme", "body { background: #000; }", { doc, preferNonceStyle: true });
  const dedicated = doc.getElementById("axotube-theme-style");
  assert.ok(dedicated, "dedicated axotube-theme-style must be created");
  assert.equal(dedicated.nonce, "csp-123");
  assert.equal(head.lastChild, dedicated);

  // Simulate YouTube injecting a late stylesheet
  const lateYt = makeEl("style", "yt-late", "csp-123");
  head.appendChild(lateYt);
  assert.equal(head.lastChild, lateYt);
  headMutCb([{ addedNodes: [lateYt] }]);
  assert.equal(head.lastChild, dedicated, "axotube-theme-style must re-append to end of head");
  ctx.__m.clearAllStyles(doc);
});

test("CORE-09: watchLazy keeps early-response buffer alive until BOTH exactUploadDate and chapterStrip are destroyed", () => {
  let hookFn = null;
  let unregCalls = 0;
  let replayed = null;
  const ctx = vm.createContext({
    loadChunk: () => Promise.resolve({ syncWatchFeatures: (_e, _i, q) => { replayed = q.slice(); } }),
    getLoadedChunk: () => null,
    onWatchEnter: () => () => {},
    registerResponseHook: (fn) => { hookFn = fn; return () => { unregCalls++; }; },
    reportNonFatal: () => {},
    t: (_k, fb) => fb,
  });
  vm.runInContext(
    readMod("mods/chunks/watchLazy.js") +
      "\n;globalThis.__m = { initExactUploadDateLazy, destroyExactUploadDateLazy, initChapterStripLazy, destroyChapterStripLazy, ensureWatchChunkLoaded };",
    ctx
  );

  ctx.__m.initExactUploadDateLazy();
  ctx.__m.initChapterStripLazy();
  hookFn({ videoDetails: { videoId: "vid12345678", publishDate: "2026-01-01" } });

  // Destroying only exactUploadDate must NOT clear the buffer while chapterStrip is still enabled
  ctx.__m.destroyExactUploadDateLazy();
  assert.equal(unregCalls, 0);

  // Loading watch chunk replays the buffered response for chapterStrip
  return ctx.__m.ensureWatchChunkLoaded().then(() => {
    assert.equal(replayed.length, 1);
    assert.equal(replayed[0].videoDetails.videoId, "vid12345678");
  });
});
