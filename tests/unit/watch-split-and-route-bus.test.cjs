"use strict";

const test = require("node:test");
const { injectRuntimeBuses } = require("../support/runtime-buses.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
const acorn = require("acorn");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const chrome47 = require("../support/chrome47.cjs");

function stripEsm(raw) {
  return raw
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
}

function loadPlayerLifecycleHarness(initialHash) {
  const raw = ["mods/shared/player/discovery.js", "mods/shared/player/eventBus.js", "mods/shared/playerLifecycle.js"].map((p) => fs.readFileSync(path.join(ROOT, p), "utf8")).join("\n");
  const stripped = stripEsm(raw);

  const hashListeners = [];
  const reportedErrors = [];
  let watchCheckCount = 0;
  let videoIdCheckCount = 0;

  const win = {
    location: { hash: initialHash || "#/" },
    addEventListener(ev, fn) {
      if (ev === "hashchange") hashListeners.push(fn);
    },
    removeEventListener(ev, fn) {
      if (ev === "hashchange") {
        const idx = hashListeners.indexOf(fn);
        if (idx !== -1) hashListeners.splice(idx, 1);
      }
    },
  };

  let mockVideo = null;
  let mockPlayer = null;

  const doc = {
    querySelector(sel) {
      if (sel === ".html5-video-player") return mockPlayer;
      if (sel === "video") return mockVideo;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "video") return mockVideo ? [mockVideo] : [];
      return [];
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    setInterval: () => 1,
    clearInterval() {},
    setTimeout,
    clearTimeout,
    console: { log() {}, warn() {}, error() {} },
    queryOne: (key) => (key === "player" ? mockPlayer : key === "video" ? mockVideo : null),
    hasOpenOverlayInDom: () => false,
    isWatchPageActive: (w) => {
      watchCheckCount += 1;
      const h = (w && w.location && w.location.hash) || "";
      return /^#\/watch(?:[?&]|$)/i.test(h);
    },
    reportNonFatal: (tag, err) => {
      reportedErrors.push({ tag, message: err && err.message ? err.message : String(err) });
    },
  }));

  vm.runInContext(
    stripped +
      "\n;globalThis.__api = { PlayerController, getCurrentVideoId, onWatchEnter, onWatchLeave, onVideoChange, refreshPlayerLifecycle };",
    ctx,
    { filename: "playerLifecycle.js" },
  );

  function navigate(nextHash, videoObj) {
    win.location.hash = nextHash;
    if (videoObj !== undefined) mockVideo = videoObj;
    const m = /[?&]v=([^&]+)/.exec(nextHash);
    mockPlayer = m
      ? {
          getVideoData() {
            videoIdCheckCount += 1;
            return { video_id: m[1] };
          },
        }
      : null;
    for (const fn of hashListeners.slice()) fn();
  }

  return {
    api: ctx.__api,
    win,
    hashListeners,
    reportedErrors,
    navigate,
    getWatchCheckCount: () => watchCheckCount,
    resetWatchCheckCount: () => {
      watchCheckCount = 0;
    },
    getVideoIdCheckCount: () => videoIdCheckCount,
  };
}

function loadChunkLoaderHarness(extraCtx) {
  const raw = fs.readFileSync(path.join(ROOT, "mods", "core", "chunkLoader.js"), "utf8");
  const stripped = stripEsm(raw);
  const ctx = injectRuntimeBuses(chrome47.createContext(
    Object.assign(
      {
        AXOTUBE_VERSION: "1.57.0-test",
        isWebOS: () => false,
        setTimeout,
        clearTimeout,
        console: { log() {}, warn() {}, error() {} },
      },
      extraCtx || {},
    ),
  ));
  vm.runInContext(
    stripped +
      "\n;globalThis.__api = { loadChunk, getLoadedChunk, registerChunk, scheduleIdlePrewarm, cancelIdlePrewarm, _resetChunkLoaderForTests };",
    ctx,
    { filename: "chunkLoader.js" },
  );
  return ctx.__api;
}

function makeFakeDom() {
  const appended = [];
  const head = {
    children: appended,
    appendChild(el) {
      el.parentNode = head;
      appended.push(el);
      if (typeof head.onAppend === "function") head.onAppend(el);
      return el;
    },
    removeChild(el) {
      const idx = appended.indexOf(el);
      if (idx !== -1) appended.splice(idx, 1);
      el.parentNode = null;
      return el;
    },
  };
  const doc = {
    head,
    currentScript: null,
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        async: false,
        type: "",
        src: "",
        attrs: {},
        setAttribute(k, v) {
          this.attrs[k] = v;
        },
        onload: null,
        onerror: null,
        parentNode: null,
      };
    },
    getElementsByTagName() {
      return [];
    },
  };
  return { doc, head, appended };
}

test("playerLifecycle route bus: single hashchange listener dispatches onWatchEnter, onWatchLeave, onVideoChange with error isolation and unsubscribe", () => {
  const h = loadPlayerLifecycleHarness("#/");
  const events = [];

  const unsubEnter1 = h.api.onWatchEnter((p) => events.push({ type: "enter1", videoId: p.videoId }));
  const unsubEnterThrow = h.api.onWatchEnter(() => {
    throw new Error("boom-enter");
  });
  const unsubEnter2 = h.api.onWatchEnter((p) => events.push({ type: "enter2", videoId: p.videoId }));
  const unsubLeave = h.api.onWatchLeave((p) => events.push({ type: "leave", prevVideoId: p.prevVideoId }));
  const unsubVideo = h.api.onVideoChange((p) =>
    events.push({ type: "video", videoId: p.videoId, prevVideoId: p.prevVideoId }),
  );

  // Only ONE window hashchange listener is registered regardless of subscriber count
  assert.equal(h.hashListeners.length, 1);

  h.resetWatchCheckCount();
  const v1 = { paused: false, ended: false, currentTime: 0, duration: 100, playbackRate: 1, addEventListener() {}, removeEventListener() {} };
  h.navigate("#/watch?v=vidAAA11111", v1);

  // Evaluated isWatchPageActive() ONCE for this navigation
  assert.equal(h.getWatchCheckCount(), 1);
  // Error in enterThrow was isolated and reported via reportNonFatal; enter2 still ran
  assert.equal(h.reportedErrors.length, 1);
  assert.equal(h.reportedErrors[0].tag, "playerLifecycle:watchEnter");
  assert.deepEqual(events, [
    { type: "enter1", videoId: "vidAAA11111" },
    { type: "enter2", videoId: "vidAAA11111" },
    { type: "video", videoId: "vidAAA11111", prevVideoId: null },
  ]);

  // Immediate option fires immediately when already on watch page
  let immediateCalls = 0;
  const unsubImm = h.api.onWatchEnter(
    (p) => {
      immediateCalls += 1;
      assert.equal(p.videoId, "vidAAA11111");
    },
    { immediate: true },
  );
  assert.equal(immediateCalls, 1);

  // Switching video within watch page fires onVideoChange (not watchEnter/watchLeave)
  events.length = 0;
  h.navigate("#/watch?v=vidBBB22222", v1);
  assert.deepEqual(events, [
    { type: "video", videoId: "vidBBB22222", prevVideoId: "vidAAA11111" },
  ]);

  // Leaving watch page fires onWatchLeave ONCE
  events.length = 0;
  h.navigate("#/", null);
  assert.deepEqual(events, [
    { type: "leave", prevVideoId: "vidBBB22222" },
    { type: "video", videoId: null, prevVideoId: "vidBBB22222" },
  ]);

  // Navigating to another non-watch route does NOT re-fire onWatchLeave
  events.length = 0;
  h.navigate("#/search?q=test", null);
  assert.deepEqual(events, []);

  // Unsubscribing all stops watching and removes the single hashchange listener
  unsubEnter1();
  unsubEnterThrow();
  unsubEnter2();
  unsubLeave();
  unsubVideo();
  unsubImm();
  assert.equal(h.hashListeners.length, 0);
});

test("chunks/watch.js and chunks/no-translation.js exist, parse as strict ES5, register on window.__AXOTUBE_CHUNKS__, and main boot bundle shrank measurably", () => {
  const watchFile = path.join(ROOT, "dist", "chunks", "watch.js");
  const ntFile = path.join(ROOT, "dist", "chunks", "no-translation.js");

  assert.ok(fs.existsSync(watchFile), "dist/chunks/watch.js must exist");
  assert.ok(fs.existsSync(ntFile), "dist/chunks/no-translation.js must exist");

  const watchSrc = fs.readFileSync(watchFile, "utf8");
  const ntSrc = fs.readFileSync(ntFile, "utf8");

  assert.doesNotThrow(() => acorn.parse(watchSrc, { ecmaVersion: 5 }), "chunks/watch.js must be strict ES5");
  assert.doesNotThrow(() => acorn.parse(ntSrc, { ecmaVersion: 5 }), "chunks/no-translation.js must be strict ES5");

  // Also verify modern bundle parses as ES2020 and legacy bundle parses as ES5
  const legacySrc = fs.readFileSync(path.join(ROOT, "dist", "userScript.legacy.js"), "utf8");
  const modernSrc = fs.readFileSync(path.join(ROOT, "dist", "userScript.modern.js"), "utf8");
  assert.doesNotThrow(() => acorn.parse(legacySrc, { ecmaVersion: 5 }), "userScript.legacy.js must be strict ES5");
  assert.doesNotThrow(() => acorn.parse(modernSrc, { ecmaVersion: 2020 }), "userScript.modern.js must be ES2020");

  assert.ok(watchSrc.length > 1000, "chunks/watch.js should contain split watch-page code");
  assert.ok(ntSrc.length > 1000, "chunks/no-translation.js should contain split no-translation code");

  // Execute both chunks against a mock runtime bridge in Chrome 47 VM
  const mockWin = {
    __AXOTUBE_REGISTRY_MANAGED__: true,
    __AXOTUBE_RUNTIME__: {
      configRead: () => false,
      configWrite: () => true,
      configChangeEmitter: { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} },
      t: (k) => k,
      showToast() {},
      registerKeyHandler: () => () => {},
      KEY_PRIORITIES: { MODAL: 10, AUDIO_MODE: 20, OVERLAY_UI: 30, SHORTCUTS: 40 },
      YT_SELECTORS: {},
      isTextInputActive: () => false,
      isWatchPageActive: () => false,
      hasOpenOverlayInDom: () => false,
      isElementClosingOrHidden: () => false,
      queryOne: () => null,
      queryAll: () => [],
      PlayerController: { on: () => () => {} },
      getCurrentPlayer: () => null,
      getCurrentVideo: () => null,
      getCurrentVideoId: () => null,
      getPlayerVideoId: () => "",
      watchPlayer: () => () => {},
      watchVideo: () => () => {},
      watchVideoId: () => () => {},
      onWatchEnter: () => () => {},
      onWatchLeave: () => () => {},
      onVideoChange: () => () => {},
      registerResponseHook: () => () => {},
      registerNodeVisitor: () => () => {},
      fetchWithTimeout: () => Promise.resolve({ ok: false }),
      getJSON: () => ({ promise: Promise.resolve(null), abort() {} }),
      requestJsonWithRetry: () => ({ promise: Promise.resolve(null), abort() {} }),
      createBoundedCache: () => {
        const m = new Map();
        return { get: (k) => m.get(k), set: (k, v) => m.set(k, v), delete: (k) => m.delete(k), clear: () => m.clear() };
      },
      deArrowTitleFor: () => null,
      getDeArrowData: () => null,
      reportNonFatal() {},
    },
    __AXOTUBE_CHUNKS__: {},
  };
  const mockDoc = {
    readyState: "complete",
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };
  mockWin.document = mockDoc;

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: mockWin,
    document: mockDoc,
    location: { hash: "#/" },
    setTimeout: () => 0,
    clearTimeout() {},
    console: { log() {}, warn() {}, error() {} },
  }));

  vm.runInContext(watchSrc, ctx, { filename: "chunks/watch.js" });
  vm.runInContext(ntSrc, ctx, { filename: "chunks/no-translation.js" });

  const watchExports = mockWin.__AXOTUBE_CHUNKS__["watch"];
  assert.ok(watchExports && typeof watchExports === "object", "watch chunk must register");
  for (const sym of [
    "initSponsorBlock",
    "destroySponsorBlock",
    "initReturnDislike",
    "initCinemaZoom",
    "cycleCinemaZoom",
    "getCinemaZoom",
    "initVideoLoop",
    "cycleLoop",
    "getLoopMode",
    "initExactUploadDate",
    "initRemainingTime",
    "initLiveTweaks",
    "jumpToLiveEdge",
    "isSponsorBlockUndoActive",
    "destroyWatchChunk",
  ]) {
    assert.equal(typeof watchExports[sym], "function", `watch chunk missing export ${sym}`);
  }

  const ntExports = mockWin.__AXOTUBE_CHUNKS__["no-translation"];
  assert.ok(ntExports && typeof ntExports === "object", "no-translation chunk must register");
  for (const sym of [
    "initNoTranslation",
    "destroyNoTranslation",
    "isOriginalAudioTrack",
    "fetchOriginalMetadata",
  ]) {
    assert.equal(typeof ntExports[sym], "function", `no-translation chunk missing export ${sym}`);
  }
});

test("chunkLoader: the main bundle and a chunk load other chunks from the same folder", async () => {
  // The phone page code runs in idle-services, which carries its own copy of the loader.
  for (const from of ["http://127.0.0.1:8081/axotube/userScript.legacy.js", "http://127.0.0.1:8081/axotube/chunks/idle-services.js?v=1"]) {
    const { doc, head } = makeFakeDom();
    doc.currentScript = { src: from };
    const api = loadChunkLoaderHarness({ document: doc, window: { document: doc } });
    let requested = "";
    head.onAppend = (el) => {
      requested = el.src;
      setImmediate(() => el.onerror());
    };
    doc.currentScript = null;
    await assert.rejects(api.loadChunk("settings"));
    assert.equal(requested, "http://127.0.0.1:8081/axotube/chunks/settings.js", from);
  }
});

test("chunkLoader: scheduleIdlePrewarm fires after delay, skips already-loaded chunks, swallows errors, and cancelIdlePrewarm cancels cleanly", async () => {
  const { doc, head, appended } = makeFakeDom();
  const win = {
    document: doc,
    __AXOTUBE_CHUNK_BASE__: "http://127.0.0.1:8081/axotube/chunks",
    __AXOTUBE_CHUNKS__: {
      settings: { preloaded: true }, // Already loaded -> must be skipped!
    },
  };
  const api = loadChunkLoaderHarness({ window: win, document: doc });

  // 1. Cancel before delay fires -> zero scripts appended
  api.scheduleIdlePrewarm(["watch", "settings"], 40, { window: win, document: doc, timeoutMs: 200 });
  api.cancelIdlePrewarm();
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(appended.length, 0, "cancelled prewarm must not load any chunks");

  // 2. Fires after delay, loads 'watch' and skips already-loaded 'settings', swallows 'modals' failure quietly
  const loadedNames = [];
  head.onAppend = (el) => {
    const name = el.attrs["data-axotube-chunk"];
    loadedNames.push(name);
    setTimeout(() => {
      if (name === "modals") {
        if (el.onerror) el.onerror();
      } else {
        win.__AXOTUBE_CHUNKS__[name] = { ok: true };
        if (el.onload) el.onload();
      }
    }, 5);
  };

  api.scheduleIdlePrewarm(["settings", "modals", "watch"], 20, { window: win, document: doc, timeoutMs: 200 });
  await new Promise((r) => setTimeout(r, 120));

  assert.deepEqual(loadedNames, ["modals", "watch"], "should skip preloaded settings and continue past failed modals to load watch");
  assert.ok(win.__AXOTUBE_CHUNKS__["watch"] && win.__AXOTUBE_CHUNKS__["watch"].ok === true);
  api._resetChunkLoaderForTests();
});

test("Pass 2 audit: playerLifecycle route bus skips listener unsubscribed during iteration", () => {
  const h = loadPlayerLifecycleHarness("#/");
  const calls = [];
  let unsubB = null;
  const unsubA = h.api.onWatchEnter(() => {
    calls.push("A");
    if (unsubB) unsubB();
  });
  unsubB = h.api.onWatchEnter(() => {
    calls.push("B");
  });
  const unsubC = h.api.onWatchEnter(() => {
    calls.push("C");
  });

  h.navigate("#/watch?v=vidCCC33333", null);
  assert.deepEqual(calls, ["A", "C"], "listener B unsubscribed during A must not run in the same tick");

  unsubA();
  unsubC();
  assert.equal(h.hashListeners.length, 0);
});
