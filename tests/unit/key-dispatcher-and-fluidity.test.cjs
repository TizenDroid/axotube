"use strict";
const test = require("node:test");
const { injectRuntimeBuses } = require("../support/runtime-buses.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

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
    totalListeners() {
      let n = 0;
      for (const k of Object.keys(cap)) n += cap[k].length;
      for (const k of Object.keys(bub)) n += bub[k].length;
      return n;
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
  };
}

function dispatchChain(targets, rawEvt) {
  const evt = Object.assign(
    {
      type: "keydown",
      keyCode: 0,
      which: rawEvt.keyCode || 0,
      isTrusted: true,
      target: null,
      defaultPrevented: false,
      propagationStopped: false,
      immediatePropagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
      stopImmediatePropagation() {
        this.immediatePropagationStopped = true;
        this.propagationStopped = true;
      },
    },
    rawEvt,
  );

  for (let t = 0; t < targets.length; t++) {
    if (evt.propagationStopped) break;
    const list = (targets[t].__capture[evt.type] || []).slice();
    for (let i = 0; i < list.length; i++) {
      list[i].call(targets[t], evt);
      if (evt.immediatePropagationStopped) break;
    }
  }
  if (!evt.propagationStopped) {
    for (let t = targets.length - 1; t >= 0; t--) {
      if (evt.propagationStopped) break;
      const list = (targets[t].__bubble[evt.type] || []).slice();
      for (let i = 0; i < list.length; i++) {
        list[i].call(targets[t], evt);
        if (evt.immediatePropagationStopped) break;
      }
    }
  }
  return evt;
}

test("keyDispatcher enforces strict priority order (MODAL > AUDIO_MODE > OVERLAY_UI > RECOVERY > SHORTCUTS > PLAYER_WATCH) and guards", () => {
  const win = createTrackedTarget("window");
  const doc = createTrackedTarget("document");
  doc.activeElement = null;
  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    console,
  }));
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);

  assert.equal(ctx.KEY_PRIORITIES.MODAL, 10);
  assert.equal(ctx.KEY_PRIORITIES.AUDIO_MODE, 20);
  assert.equal(ctx.KEY_PRIORITIES.OVERLAY_UI, 30);
  assert.equal(ctx.KEY_PRIORITIES.RECOVERY, 40);
  assert.equal(ctx.KEY_PRIORITIES.SHORTCUTS, 50);
  assert.equal(ctx.KEY_PRIORITIES.PLAYER_WATCH, 60);

  const calls = [];
  const u60 = ctx.registerKeyHandler({
    id: "watch",
    priority: ctx.KEY_PRIORITIES.PLAYER_WATCH,
    handler: () => { calls.push("watch"); },
  });
  const u10 = ctx.registerKeyHandler({
    id: "modal",
    priority: ctx.KEY_PRIORITIES.MODAL,
    handler: (e) => {
      calls.push("modal");
      if (e.keyCode === 27) return { handled: true };
    },
  });
  const u30 = ctx.registerKeyHandler({
    id: "overlay",
    priority: ctx.KEY_PRIORITIES.OVERLAY_UI,
    handler: () => { calls.push("overlay"); },
  });
  const u20 = ctx.registerKeyHandler({
    id: "audio",
    priority: ctx.KEY_PRIORITIES.AUDIO_MODE,
    handler: () => { calls.push("audio"); },
  });
  const u50 = ctx.registerKeyHandler({
    id: "shortcuts",
    priority: ctx.KEY_PRIORITIES.SHORTCUTS,
    handler: () => { calls.push("shortcuts"); },
  });
  const u40 = ctx.registerKeyHandler({
    id: "recovery",
    priority: ctx.KEY_PRIORITIES.RECOVERY,
    handler: () => { calls.push("recovery"); },
  });

  // Non-handled key traverses in exact priority order regardless of registration order
  dispatchChain([win, doc], { type: "keydown", keyCode: 39 });
  assert.deepEqual(calls, ["modal", "audio", "overlay", "recovery", "shortcuts", "watch"]);

  // Handled key at MODAL stops propagation & lower-priority handlers
  calls.length = 0;
  const escEvt = dispatchChain([win, doc], { type: "keydown", keyCode: 27 });
  assert.deepEqual(calls, ["modal"]);
  assert.equal(escEvt.defaultPrevented, true);
  assert.equal(escEvt.immediatePropagationStopped, true);

  // Untrusted event is ignored by default
  calls.length = 0;
  dispatchChain([win, doc], { type: "keydown", keyCode: 39, isTrusted: false });
  assert.deepEqual(calls, []);

  // Text input active skips handlers unless allowInTextInput: true
  doc.activeElement = { tagName: "INPUT" };
  calls.length = 0;
  dispatchChain([win, doc], { type: "keydown", keyCode: 39 });
  assert.deepEqual(calls, []);

  const uText = ctx.registerKeyHandler({
    id: "textAllowed",
    priority: 15,
    allowInTextInput: true,
    handler: () => { calls.push("textAllowed"); return true; },
  });
  dispatchChain([win, doc], { type: "keydown", keyCode: 39 });
  assert.deepEqual(calls, ["textAllowed"]);
  doc.activeElement = null;

  // Unregistering all handlers detaches capture listeners cleanly
  u10(); u20(); u30(); u40(); u50(); u60(); uText();
  assert.equal(win.totalListeners(), 0);
  ctx.clearAllKeyHandlers();
  assert.equal(ctx.getRegisteredKeyHandlers().length, 0);
});

test("Home inline preview playing + Hold-OK: isWatchPageActive returns false and onePressMode does NOT trigger 2x speed", () => {
  let now = 50000;
  const timers = new Map();
  let nextId = 1;
  const win = createTrackedTarget("window");
  win.location = { hash: "#/" };
  win.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1" });
  const doc = createTrackedTarget("document");
  doc.body = { appendChild() {} };
  doc.activeElement = null;

  const previewVideo = {
    tagName: "VIDEO",
    paused: false,
    ended: false,
    playbackRate: 1,
    currentTime: 10,
    duration: 120,
    parentNode: null,
  };
  const inlinePreview = {
    tagName: "YTLR-INLINE-PREVIEW-PLAYER",
    id: "inline-preview-player",
    nodeType: 1,
    classList: { contains: (c) => c === "zylon-focus" },
    style: {},
    parentNode: doc,
    getAttribute: () => null,
    querySelector: (sel) => (sel === "video" ? previewVideo : sel === ".zylon-focus" ? previewVideo : null),
  };
  previewVideo.parentNode = inlinePreview;

  doc.querySelector = (sel) => {
    if (sel === "ytlr-inline-preview-player" || sel === "#inline-preview-player") return inlinePreview;
    if (sel === "video") return previewVideo;
    return null;
  };
  doc.querySelectorAll = (sel) => {
    if (sel.includes("inline-preview-player")) return [inlinePreview];
    return [];
  };

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    console,
    configRead: (k) => k === "enableOnePressMode",
    getCurrentVideo: () => previewVideo,
    getCurrentPlayer: () => ({ setPlaybackRate(r) { previewVideo.playbackRate = r; } }),
    isWithinUndoWallWindow: () => false,
    isAudioModeActive: () => false,
    showToast() {},
    Date: { now: () => now },
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn, every: ms }); return id; },
    clearInterval: (id) => timers.delete(id),
  }));
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/diagTelemetry.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/core/runtimeState.js")) + "\n" + stripModuleSyntax(read("mods/features/onePressMode.js")) + "\n;initOnePressMode();", ctx);

  // Even if hash temporarily looks like watch while inline preview is active, isWatchPageActive rejects it
  win.location.hash = "#/watch?v=preview123";
  assert.equal(ctx.isWatchPageActive(win, doc), false);

  win.location.hash = "#/";
  assert.equal(ctx.isWatchPageActive(win, doc), false);

  // Hold OK (13) on Home tile while preview <video> plays
  const downEvt = dispatchChain([win, doc], { type: "keydown", keyCode: 13, target: inlinePreview });
  assert.equal(downEvt.immediatePropagationStopped, false, "onePressMode must NOT swallow OK on Home preview");
  assert.equal(downEvt.defaultPrevented, false);

  // Advance past 650ms hold threshold
  for (const [, t] of timers) t.fn();
  assert.equal(previewVideo.playbackRate, 1, "2x speed must NEVER trigger on Home inline preview");

  const upEvt = dispatchChain([win, doc], { type: "keyup", keyCode: 13, target: inlinePreview });
  assert.equal(upEvt.immediatePropagationStopped, false);
});

test("Watch page Hold-OK triggers 2x speed and restores cleanly on keyup, blur, and hashchange", () => {
  let now = 10000;
  const timers = new Map();
  let nextId = 1;
  const win = createTrackedTarget("window");
  win.location = { hash: "#/watch?v=realwatch" };
  win.getComputedStyle = () => ({ display: "block", visibility: "hidden", opacity: "0" });
  const doc = createTrackedTarget("document");
  doc.body = { appendChild() {} };
  doc.activeElement = null;
  doc.querySelector = () => null;
  doc.querySelectorAll = () => [];

  const watchVideo = {
    tagName: "VIDEO",
    paused: false,
    ended: false,
    playbackRate: 1.25,
    currentTime: 50,
    duration: 600,
    parentNode: null,
  };
  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    console,
    configRead: (k) => k === "enableOnePressMode",
    getCurrentVideo: () => watchVideo,
    getCurrentPlayer: () => ({ setPlaybackRate(r) { watchVideo.playbackRate = r; } }),
    isWithinUndoWallWindow: () => false,
    isAudioModeActive: () => false,
    showToast() {},
    Date: { now: () => now },
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn, every: ms }); return id; },
    clearInterval: (id) => timers.delete(id),
  }));
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/diagTelemetry.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/core/runtimeState.js")) + "\n" + stripModuleSyntax(read("mods/features/onePressMode.js")) + "\n;initOnePressMode();", ctx);

  // 1. Keyup restore
  dispatchChain([win, doc], { type: "keydown", keyCode: 13 });
  for (const [id, t] of timers) { timers.delete(id); t.fn(); }
  assert.equal(watchVideo.playbackRate, 2);
  dispatchChain([win, doc], { type: "keyup", keyCode: 13 });
  assert.equal(watchVideo.playbackRate, 1.25);

  // 2. Blur restore
  now += 500;
  dispatchChain([win, doc], { type: "keydown", keyCode: 13 });
  for (const [id, t] of timers) { timers.delete(id); t.fn(); }
  assert.equal(watchVideo.playbackRate, 2);
  for (const fn of win.__bubble.blur || []) fn();
  assert.equal(watchVideo.playbackRate, 1.25);

  // 3. Hashchange restore
  now += 500;
  dispatchChain([win, doc], { type: "keydown", keyCode: 13 });
  for (const [id, t] of timers) { timers.delete(id); t.fn(); }
  assert.equal(watchVideo.playbackRate, 2);
  for (const fn of win.__bubble.hashchange || []) fn();
  assert.equal(watchVideo.playbackRate, 1.25);
});

test("destroy() teardown on onePressMode, standaloneDiagnostics, ui, and webos/screensaverFix leaves 0 leaked listeners", () => {
  // 1. onePressMode & standaloneDiagnostics
  {
    const win = createTrackedTarget("window");
    win.location = { hash: "#/watch?v=abc", port: "8081", hostname: "127.0.0.1", protocol: "http:" };
    win.__AXOTUBE_REGISTRY_MANAGED__ = true;
    const doc = createTrackedTarget("document");
    const ctx = injectRuntimeBuses(chrome47.createContext({
      window: win,
      document: doc,
      console,
      configRead: () => false,
      getCurrentVideo: () => null,
      getCurrentPlayer: () => null,
      isWithinUndoWallWindow: () => false,
      isAudioModeActive: () => false,
    }));
    ctx.window = win;
    vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
    vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
    vm.runInContext(stripModuleSyntax(read("mods/shared/diagTelemetry.js")), ctx);
    vm.runInContext(stripModuleSyntax(read("mods/core/runtimeState.js")) + "\n" + stripModuleSyntax(read("mods/features/onePressMode.js")), ctx);

    const diagCtx = injectRuntimeBuses(chrome47.createContext({
      window: win,
      document: doc,
      console,
      configRead: () => false,
      isAudioModeActive: () => false,
    }));
    diagCtx.window = win;
    vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), diagCtx);
    vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), diagCtx);
    vm.runInContext(stripModuleSyntax(read("mods/shared/diagTelemetry.js")), diagCtx);
    vm.runInContext(stripModuleSyntax(read("mods/core/runtimeState.js")) + "\n" + stripModuleSyntax(read("mods/features/standaloneDiagnostics.js")), diagCtx);

    assert.equal(win.totalListeners(), 0);
    ctx.initOnePressMode();
    diagCtx.initStandaloneDiagnostics();
    assert.ok(win.totalListeners() > 0);
    ctx.destroyOnePressMode();
    diagCtx.destroyStandaloneDiagnostics();
    assert.equal(win.totalListeners(), 0, "window has 0 listeners after destroy");
    assert.equal(doc.totalListeners(), 0, "document has 0 listeners after destroy");

    // Re-init -> destroy cycle
    ctx.initOnePressMode();
    diagCtx.initStandaloneDiagnostics();
    ctx.destroyOnePressMode();
    diagCtx.destroyStandaloneDiagnostics();
    assert.equal(win.totalListeners(), 0);
    assert.equal(doc.totalListeners(), 0);
  }

  // 2. ui.js
  {
    const win = createTrackedTarget("window");
    win._yttv = {};
    win.location = { hash: "#/" };
    const doc = createTrackedTarget("document");
    doc.readyState = "complete";
    doc.body = { classList: { toggle() {}, contains() { return false; }, remove() {} } };
    doc.head = { appendChild() {} };
    doc.querySelector = () => null;
    doc.createElement = () => ({ textContent: "" });
    doc.getElementById = () => null;
    const emitter = createTrackedTarget("configChangeEmitter");
    const ctx = injectRuntimeBuses(chrome47.createContext({
      window: win,
      document: doc,
      location: win.location,
      console,
      css: "",
      AXOTUBE_VERSION: "1.52.0",
      t: (k) => k,
      configRead: () => false,
      configChangeEmitter: emitter,
      updateStyle() {},
      showToast() {},
      modernUI() {},
      resolveCommand() {},
      patchResolveCommand() {},
      pipToFullscreen() {},
      getCommandExecutor: () => null,
      watchNativeResolverPatches() {},
      isReducedMotion: () => false,
      isLowMemory: () => false,
      setTimeout: () => 1,
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {},
    }));
    ctx.window = win;
    vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
    vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
    vm.runInContext(stripModuleSyntax(read("mods/core/runtimeState.js")) + "\n" + stripModuleSyntax(read("mods/shared/styleManager.js")) + "\n" + stripModuleSyntax(read("mods/ui/ui.js")) + "\n;initUI();", ctx);
    assert.ok(win.totalListeners() > 0 || doc.totalListeners() > 0);
    ctx.destroyUI();
    assert.equal(win.totalListeners(), 0, "ui.js leaves 0 window listeners");
    assert.equal(doc.totalListeners(), 0, "ui.js leaves 0 document listeners");
    assert.equal(emitter.totalListeners(), 0, "ui.js leaves 0 configChangeEmitter listeners");

    ctx.initUI();
    ctx.destroyUI();
    assert.equal(win.totalListeners(), 0);
    assert.equal(doc.totalListeners(), 0);
    assert.equal(emitter.totalListeners(), 0);
  }

  // 3. webos/screensaverFix.js
  {
    const win = createTrackedTarget("window");
    win.innerWidth = 1920;
    win.innerHeight = 1080;
    win.setInterval = setInterval;
    win.setTimeout = setTimeout;
    const doc = createTrackedTarget("document");
    doc.body = { classList: { contains: () => false } };
    doc.querySelector = () => null;
    doc.getElementById = () => null;
    const ctx = injectRuntimeBuses(chrome47.createContext({
      window: win,
      document: doc,
      console,
      debugLogsOn: () => false,
      isWebOS: () => true,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    }));
    ctx.window = win;
    vm.runInContext(stripModuleSyntax(read("mods/platforms/webos/screensaverFix.js")), ctx);
    assert.equal(ctx.initWebOSScreensaverFix(), true);
    assert.ok(win.totalListeners() > 0);
    assert.ok(doc.totalListeners() > 0);
    assert.equal(ctx.destroyWebOSScreensaverFix(), true);
    assert.equal(win.totalListeners(), 0, "screensaverFix leaves 0 window listeners");
    assert.equal(doc.totalListeners(), 0, "screensaverFix leaves 0 document listeners");

    assert.equal(ctx.initWebOSScreensaverFix(), true);
    assert.equal(ctx.destroyWebOSScreensaverFix(), true);
    assert.equal(win.totalListeners(), 0);
    assert.equal(doc.totalListeners(), 0);
  }
});

test("videoDetailsModal Back dismissal stops propagation & webos/magicRemote skips isTextInputActive()", () => {
  // 1. videoDetailsModal
  {
    const win = createTrackedTarget("window");
    const doc = createTrackedTarget("document");
    doc.activeElement = null;
    win.document = doc;
    let pauseBlurCalls = 0;
    const ctx = injectRuntimeBuses(chrome47.createContext({
      window: win,
      document: doc,
      console,
      t: (k) => k,
      showModal() {},
      OverlayPanelHeaderRenderer: (a, b, c) => ({ a, b, c }),
      overlayPanelItemListRenderer: (items, idx) => ({ items, idx }),
      buttonItem: (a, b, c) => ({ a, b, c }),
      deArrowTitleFor: () => null,
      getDeArrowData: () => null,
      getOriginalTile: () => null,
      formatDislikeCount: (n) => String(n),
      getCachedVoteData: () => ({ likes: 10, dislikes: 1 }),
      fetchVoteData: () => Promise.resolve(null),
      getCachedSponsorBlockSegments: () => [],
      fetchSponsorBlockSegments: () => Promise.resolve([]),
    }));
    ctx.window = win;
    vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
    vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
    vm.runInContext(stripModuleSyntax(read("mods/features/videoDetailsModal.js")), ctx);

    ctx.registerKeyHandler({
      id: "pauseOnBlurSim",
      priority: ctx.KEY_PRIORITIES.OVERLAY_UI,
      handler: () => { pauseBlurCalls += 1; },
    });

    ctx.showVideoDetailsModal({ videoId: "v123", title: "Test" }, { window: win, dispatchNativeCommand: () => true });

    // Untrusted Back is ignored
    const untrusted = dispatchChain([win, doc], { type: "keydown", keyCode: 27, isTrusted: false });
    assert.equal(untrusted.immediatePropagationStopped, false);

    // Back inside text input is ignored
    doc.activeElement = { tagName: "INPUT" };
    const inInput = dispatchChain([win, doc], { type: "keydown", keyCode: 27 });
    assert.equal(inInput.immediatePropagationStopped, false);
    doc.activeElement = null;

    // Trusted Back outside text input dismisses modal and stops propagation before pauseOnBlur
    const backEvt = dispatchChain([win, doc], { type: "keydown", keyCode: 27 });
    assert.equal(backEvt.defaultPrevented, true);
    assert.equal(backEvt.immediatePropagationStopped, true);
    assert.equal(pauseBlurCalls, 0, "Back dismissal must not leak to pauseOnBlur");
  }

  // 2. webos/magicRemote
  {
    const win = createTrackedTarget("window");
    const doc = createTrackedTarget("document");
    doc.activeElement = null;
    win.document = doc;
    let dispatched = 0;
    const ctx = injectRuntimeBuses(chrome47.createContext({
      window: win,
      document: doc,
      console,
      configRead: (k) => (k === "remoteKeyRed" ? "toggleSponsorBlock" : false),
      showToast() {},
      getCurrentVideo: () => null,
      PlayerController: null,
      dispatchShortcutAction: () => { dispatched += 1; },
      isTextInputFocused: () => false,
      setTimeout,
      clearTimeout,
    }));
    ctx.window = win;
    vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
    vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
    vm.runInContext(stripModuleSyntax(read("mods/platforms/webos/magicRemote.js")), ctx);

    ctx.initWebOSMagicRemote({ window: win, document: doc });
    // Even if isTextInputFocused returns false, event.target being an INPUT is caught by isTextInputActive
    dispatchChain([win, doc], { type: "keydown", keyCode: 403, target: { tagName: "INPUT" } });
    assert.equal(dispatched, 0, "magicRemote skips when event.target is a text input");
    ctx.destroyWebOSMagicRemote();
  }
});

test("reportNonFatal throttles per tag (60s), buffers on window.__axotubeDiagErrors, never throws, and wires into standaloneDiagnostics", () => {
  let now = 100000;
  const win = createTrackedTarget("window");
  win.location = { hash: "#/", port: "8081", hostname: "127.0.0.1", protocol: "http:" };
  win.__AXOTUBE_REGISTRY_MANAGED__ = true;
  const doc = createTrackedTarget("document");
  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    console,
    Date: { now: () => now },
    configRead: () => false,
    isAudioModeActive: () => false,
  }));
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/core/runtimeState.js")), ctx);
  vm.runInContext("exposeDebugHandle(window);", ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/diagTelemetry.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/standaloneDiagnostics.js")) + "\n;initStandaloneDiagnostics();", ctx);

  assert.equal(ctx.reportNonFatal("tagA", new Error("first failure")), true);
  assert.equal(ctx.reportNonFatal("tagA", new Error("throttled failure")), false);
  assert.equal(ctx.reportNonFatal("tagB", "second tag"), true);

  now += 61000;
  assert.equal(ctx.reportNonFatal("tagA", new Error("after window")), true);

  // Never throws even on weird objects
  const badObj = { toString() { throw new Error("boom"); } };
  assert.doesNotThrow(() => ctx.reportNonFatal("tagC", badObj));

  assert.equal(win.__AXOTUBE__.diagErrors.length, 4);
  const summary = win.__AXOTUBE__.getDiagnosticsSummary();
  assert.equal(summary.nonFatalErrors.length, 4);
  assert.equal(summary.nonFatalErrors[0].tag, "tagA");
});

test("keyDispatcher reports throwing handler via reportNonFatal and continues to lower-priority handlers", () => {
  const win = createTrackedTarget("window");
  const doc = createTrackedTarget("document");
  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    console,
    Date: { now: () => 123456 },
  }));
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/core/runtimeState.js")), ctx);
  vm.runInContext("exposeDebugHandle(window);", ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/diagTelemetry.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);

  let lowerRan = false;
  ctx.registerKeyHandler({
    id: "throwingModal",
    priority: ctx.KEY_PRIORITIES.MODAL,
    window: win,
    document: doc,
    handler: () => {
      throw new Error("modal crash");
    },
  });
  ctx.registerKeyHandler({
    id: "lowerShortcuts",
    priority: ctx.KEY_PRIORITIES.SHORTCUTS,
    window: win,
    document: doc,
    handler: () => {
      lowerRan = true;
      return { handled: true };
    },
  });

  dispatchChain([win], { type: "keydown", keyCode: 13, isTrusted: true });
  assert.equal(lowerRan, true, "lower-priority handler must still run after higher-priority throws");
  assert.equal(win.__AXOTUBE__.diagErrors.length, 1);
  assert.equal(win.__AXOTUBE__.diagErrors[0].tag, "keyDispatcher:throwingModal");
  assert.equal(win.__AXOTUBE__.diagErrors[0].message, "modal crash");
  ctx.clearAllKeyHandlers();
});

test("audioMode wired through keyDispatcher respects MODAL (10) > AUDIO_MODE (20) > OVERLAY_UI (30) regardless of init/enter order", () => {
  const win = createTrackedTarget("window");
  win.location = { hash: "#/watch?v=abc123" };
  const doc = createTrackedTarget("document");
  const body = {
    children: [],
    appendChild(el) {
      el.parentNode = this;
      this.children.push(el);
    },
    removeChild(el) {
      const i = this.children.indexOf(el);
      if (i !== -1) this.children.splice(i, 1);
      el.parentNode = null;
    },
  };
  doc.body = body;
  doc.createElement = (tag) => ({
    tagName: tag.toUpperCase(),
    style: {},
    children: [],
    appendChild(el) {
      el.parentNode = this;
      this.children.push(el);
    },
    removeChild(el) {
      const i = this.children.indexOf(el);
      if (i !== -1) this.children.splice(i, 1);
      el.parentNode = null;
    },
  });
  doc.getElementById = () => null;

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    console,
    configRead: (k) => (k === "enableAudioOnlyMode" ? true : k === "audioModeShowClock" ? false : false),
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    getCurrentPlayer: () => null,
    PlayerController: null,
    formatClock: () => "12:00",
    showToast: () => {},
  }));
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/diagTelemetry.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/featureDeps.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/audioMode/platform.js")) + "\n" + stripModuleSyntax(read("mods/features/audioMode/overlay.js")) + "\n" + stripModuleSyntax(read("mods/features/audioMode.js")), ctx);

  // Register OVERLAY_UI first, then enter Audio Mode (AUDIO_MODE = 20), then register MODAL (10) LAST.
  const calls = [];
  ctx.registerKeyHandler({
    id: "overlayUi",
    priority: ctx.KEY_PRIORITIES.OVERLAY_UI,
    window: win,
    document: doc,
    handler: () => {
      calls.push("OVERLAY_UI");
      return false;
    },
  });

  ctx.initAudioMode({ window: win, document: doc });
  assert.equal(ctx.enterAudioMode({ window: win, document: doc }), true);

  let modalConsumes = true;
  ctx.registerKeyHandler({
    id: "modal",
    priority: ctx.KEY_PRIORITIES.MODAL,
    window: win,
    document: doc,
    handler: () => {
      calls.push("MODAL");
      return modalConsumes ? { handled: true } : false;
    },
  });

  // 1. When MODAL consumes Escape (27), Audio Mode MUST remain active (MODAL 10 > AUDIO_MODE 20).
  dispatchChain([win], { type: "keydown", keyCode: 27, isTrusted: true });
  assert.deepEqual(calls, ["MODAL"]);
  assert.equal(ctx.isAudioModeActive(), true, "MODAL must win over AUDIO_MODE even when registered later");

  // 2. When MODAL passes through Enter (13), AUDIO_MODE (20) wakes & consumes BEFORE OVERLAY_UI (30).
  calls.length = 0;
  modalConsumes = false;
  dispatchChain([win], { type: "keydown", keyCode: 13, isTrusted: true });
  assert.deepEqual(calls, ["MODAL"]);
  assert.equal(ctx.isAudioModeActive(), false, "AUDIO_MODE must wake and block OVERLAY_UI");

  // 3. Wake keyup (13) is also swallowed before reaching OVERLAY_UI.
  dispatchChain([win], { type: "keyup", keyCode: 13, isTrusted: true });
  assert.deepEqual(calls, ["MODAL"]);

  ctx.destroyAudioMode();
  ctx.clearAllKeyHandlers();
});
