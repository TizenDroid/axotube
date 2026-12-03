"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");
const chrome47 = require("./support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..");

function loadEsmIntoContext(relPath, context, exportNames) {
  const src = fs
    .readFileSync(path.join(ROOT, relPath), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  const tail = exportNames
    ? "\n;globalThis.__out = { " + exportNames.join(", ") + " };"
    : "";
  vm.runInContext(src + tail, context, { filename: relPath });
  return context.__out;
}

class FakeEventTarget {
  constructor() {
    this.listeners = new Map();
  }
  addEventListener(type, fn) {
    if (!fn) return;
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    const set = this.listeners.get(type);
    if (set) set.delete(fn);
  }
  emit(type, evt = {}) {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) fn({ type, ...evt });
  }
  count(type) {
    const set = this.listeners.get(type);
    return set ? set.size : 0;
  }
}

function makePlayerControllerEnv() {
  const observers = [];
  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.disconnected = false;
      this.target = null;
      this.opts = null;
      observers.push(this);
    }
    observe(target, opts) {
      this.target = target;
      this.opts = opts;
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger() {
      if (!this.disconnected) this.cb([]);
    }
  }

  let now = 1000;
  let nextTimer = 0;
  const intervals = new Map();
  let currentPlayer = null;
  let currentVideo = null;
  let overlayNodes = [];

  const win = new FakeEventTarget();
  win.location = { hash: "#/watch?v=vidA", href: "https://www.youtube.com/tv#/watch?v=vidA" };

  const doc = new FakeEventTarget();
  doc.body = { tagName: "BODY" };
  doc.documentElement = { tagName: "HTML" };
  doc.querySelector = (sel) => {
    if (sel === ".html5-video-player") return currentPlayer;
    if (sel === "video") return currentVideo;
    return null;
  };
  doc.querySelectorAll = (sel) => {
    if (sel.indexOf("ytlr-engagement-panel") !== -1 || sel.indexOf("ytlr-popup-container") !== -1) {
      return overlayNodes;
    }
    return [];
  };

  const FakeDate = { now: () => now };

  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    location: win.location,
    MutationObserver: FakeMutationObserver,
    Date: FakeDate,
    setInterval: (fn, ms) => {
      const id = ++nextTimer;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval: (id) => intervals.delete(id),
    console: { warn() {}, error() {}, log() {} },
  });

  loadEsmIntoContext("mods/shared/ytSelectors.js", ctx, ["YT_SELECTORS", "queryOne", "queryAll", "isElementClosingOrHidden", "hasOpenOverlayInDom", "checkSelectorHealth"]);
  loadEsmIntoContext("mods/shared/domBus.js", ctx, ["subscribeDom", "subscribeBodyClass", "subscribeElement", "resetDomBus"]);
  loadEsmIntoContext("mods/shared/scheduler.js", ctx, ["scheduleInterval", "resetScheduler"]);
  loadEsmIntoContext("mods/shared/player/discovery.js", ctx, []);
  loadEsmIntoContext("mods/shared/player/eventBus.js", ctx, []);
  const mod = loadEsmIntoContext("mods/shared/playerLifecycle.js", ctx, [
    "PlayerController",
    "getCurrentPlayer",
    "getCurrentVideo",
    "getPlayerVideoId",
    "refreshPlayerLifecycle",
    "watchPlayer",
    "watchVideo",
    "watchVideoId",
  ]);

  return {
    mod,
    ctx,
    win,
    doc,
    observers,
    intervals,
    advanceNow: (ms) => {
      now += ms;
    },
    setPlayer: (p) => {
      currentPlayer = p;
    },
    setVideo: (v) => {
      currentVideo = v;
    },
    setOverlayNodes: (nodes) => {
      overlayNodes = nodes;
    },
  };
}

function makeFakeVideo(overrides = {}) {
  const v = new FakeEventTarget();
  v.currentTime = 0;
  v.duration = 120;
  v.playbackRate = 1;
  v.paused = true;
  v.ended = false;
  v.seeking = false;
  return Object.assign(v, overrides);
}

function makeFakePlayer(videoId) {
  const p = new FakeEventTarget();
  p.videoId = videoId;
  p.getVideoData = () => ({ video_id: p.videoId, title: "Title " + p.videoId, author: "Chan" });
  return p;
}

// ============================================================================
// Refactor 1: Unified PlayerController Event Bus
// ============================================================================

test("PlayerController uses ONE shared MutationObserver and ONE <video> listener set across multiple subscribers", () => {
  const env = makePlayerControllerEnv();
  const { PlayerController } = env.mod;

  const video = makeFakeVideo({ currentTime: 10, duration: 200, playbackRate: 1.25 });
  const player = makeFakePlayer("abc12345678");
  env.setVideo(video);
  env.setPlayer(player);

  const playEventsA = [];
  const playEventsB = [];
  const pauseEvents = [];
  const endedEvents = [];
  const tickEvents = [];
  const seekEvents = [];
  const rateEvents = [];
  const videoChangeEvents = [];
  const overlayEvents = [];

  const u1 = PlayerController.on("play", (e) => playEventsA.push(e));
  const u2 = PlayerController.on("play", (e) => playEventsB.push(e));
  const u3 = PlayerController.on("pause", (e) => pauseEvents.push(e));
  const u4 = PlayerController.on("ended", (e) => endedEvents.push(e));
  const u5 = PlayerController.on("timeTick", (e) => tickEvents.push(e));
  const u6 = PlayerController.on("seek", (e) => seekEvents.push(e));
  const u7 = PlayerController.on("rateChange", (e) => rateEvents.push(e));
  const u8 = PlayerController.on("videoChange", (e) => videoChangeEvents.push(e));
  const u9 = PlayerController.on("overlayOpen", (e) => overlayEvents.push(["open", e.source]));
  const u10 = PlayerController.on("overlayClose", (e) => overlayEvents.push(["close", e.source]));

  // Only ONE MutationObserver and ONE listener per video event despite 10 subscribers!
  assert.equal(env.observers.length, 1);
  assert.equal(env.observers[0].disconnected, false);
  assert.equal(env.intervals.size, 1);
  assert.equal(video.count("play"), 1);
  assert.equal(video.count("playing"), 1);
  assert.equal(video.count("pause"), 1);
  assert.equal(video.count("ended"), 1);
  assert.equal(video.count("timeupdate"), 1);
  assert.equal(video.count("seeking"), 1);
  assert.equal(video.count("seeked"), 1);
  assert.equal(video.count("ratechange"), 1);
  assert.equal(video.count("loadedmetadata"), 1);
  assert.equal(video.count("durationchange"), 1);

  // play
  video.paused = false;
  video.emit("play");
  assert.equal(playEventsA.length, 1);
  assert.equal(playEventsB.length, 1);
  assert.equal(playEventsA[0].videoId, "abc12345678");
  assert.equal(playEventsA[0].currentTime, 10);
  assert.equal(playEventsA[0].duration, 200);
  assert.equal(playEventsA[0].playbackRate, 1.25);

  const st1 = PlayerController.getState();
  assert.equal(st1.videoId, "abc12345678");
  assert.equal(st1.isPlaying, true);
  assert.equal(st1.isPaused, false);
  assert.equal(st1.playbackRate, 1.25);

  // timeTick throttling: immediate emit, throttled within 250ms, emits again after 250ms
  video.currentTime = 11;
  video.emit("timeupdate");
  assert.equal(tickEvents.length, 1);
  video.currentTime = 11.1;
  env.advanceNow(100);
  video.emit("timeupdate");
  assert.equal(tickEvents.length, 1, "throttled within 250ms");
  video.currentTime = 12;
  env.advanceNow(200);
  video.emit("timeupdate");
  assert.equal(tickEvents.length, 2, "emitted after throttle window");

  // seek (seeking + seeked)
  video.currentTime = 45;
  video.emit("seeking");
  video.emit("seeked");
  assert.equal(seekEvents.length, 2);
  assert.equal(seekEvents[0].phase, "seeking");
  assert.equal(seekEvents[1].phase, "seeked");
  assert.equal(seekEvents[1].currentTime, 45);

  // rateChange
  video.playbackRate = 2;
  video.emit("ratechange");
  assert.equal(rateEvents.length, 1);
  assert.equal(rateEvents[0].playbackRate, 2);

  // pause & ended
  video.paused = true;
  video.emit("pause");
  assert.equal(pauseEvents.length, 1);
  assert.equal(pauseEvents[0].currentTime, 45);

  video.ended = true;
  video.emit("ended");
  assert.equal(endedEvents.length, 1);
  assert.equal(endedEvents[0].videoId, "abc12345678");

  // overlayOpen / overlayClose via DOM MutationObserver and notifyOverlayState
  env.setOverlayNodes([{ style: {}, classList: { contains: () => false } }]);
  env.observers[0].trigger();
  assert.deepEqual(overlayEvents.at(-1), ["open", "dom"]);
  assert.equal(PlayerController.getState().overlayOpen, true);

  env.setOverlayNodes([]);
  env.observers[0].trigger();
  assert.deepEqual(overlayEvents.at(-1), ["close", "dom"]);
  assert.equal(PlayerController.getState().overlayOpen, false);

  PlayerController.notifyOverlayState(true, "command");
  PlayerController.notifyOverlayState(true, "command"); // idempotent
  PlayerController.notifyOverlayState(false, "command");
  assert.deepEqual(overlayEvents.slice(-2), [
    ["open", "command"],
    ["close", "command"],
  ]);

  // videoChange via notifyVideoChange
  PlayerController.notifyVideoChange("xyz98765432");
  assert.equal(videoChangeEvents.length, 1);
  assert.equal(videoChangeEvents[0].previousVideoId, "abc12345678");
  assert.equal(videoChangeEvents[0].videoId, "xyz98765432");

  // Clean unsubscribe tears down shared observer, interval, and video listeners
  [u1, u2, u3, u4, u5, u6, u7, u8, u9, u10].forEach((u) => u());
  assert.equal(env.observers[0].disconnected, true);
  assert.equal(env.intervals.size, 0);
  assert.equal(video.count("play"), 0);
  assert.equal(video.count("timeupdate"), 0);
});

test("PlayerController isolates throwing listeners and supports resetForTests()", () => {
  const env = makePlayerControllerEnv();
  const { PlayerController } = env.mod;
  const video = makeFakeVideo();
  env.setVideo(video);

  let secondCalled = 0;
  PlayerController.on("play", () => {
    throw new Error("boom");
  });
  PlayerController.on("play", () => {
    secondCalled++;
  });

  video.paused = false;
  video.emit("play");
  assert.equal(secondCalled, 1, "second listener still runs when first throws");

  PlayerController.start();
  PlayerController.resetForTests();
  assert.equal(env.intervals.size, 0);
  assert.equal(video.count("play"), 0);
  assert.equal(PlayerController.getState().videoId, null);
});

// ============================================================================
// Refactor 2: Single-Pass Response Pipeline AST Visitor
// ============================================================================

test("responsePipeline single-pass visitor traverses tree ONCE across multiple visitors and supports REMOVE_NODE pruning", () => {
  const win = {};
  const ctx = chrome47.createContext({
    window: win,
    configRead: () => true,
    console: { error() {}, warn() {}, log() {} },
    performance: { now: () => Date.now() },
  });

  const pipeline = loadEsmIntoContext("mods/shared/responsePipeline.js", ctx, [
    "REMOVE_NODE",
    "registerNodeVisitor",
    "registerResponseHook",
    "runSinglePassVisitors",
    "getPipelineMetrics",
    "resetPipelineForTests",
  ]);

  pipeline.resetPipelineForTests();

  const seenByVisitor = { ad: 0, watched: 0, hq: 0, dearrow: 0, avatar: 0 };

  pipeline.registerNodeVisitor(
    ["adSlotRenderer", "tileRenderer"],
    (node, meta) => {
      seenByVisitor.ad++;
      if (meta.key === "adSlotRenderer") return pipeline.REMOVE_NODE;
      if (meta.key === "tileRenderer" && node.isAd) return pipeline.REMOVE_NODE;
    },
    { name: "adblock", priority: 10 },
  );

  pipeline.registerNodeVisitor(
    "tileRenderer",
    (node) => {
      seenByVisitor.watched++;
      if (node.percentWatched && node.percentWatched > 80) return pipeline.REMOVE_NODE;
    },
    { name: "hideWatched", priority: 15 },
  );

  pipeline.registerNodeVisitor(
    "tileRenderer",
    (node) => {
      seenByVisitor.hq++;
      node.hqUpgraded = true;
    },
    { name: "hqThumbnails", priority: 20 },
  );

  pipeline.registerNodeVisitor(
    "tileRenderer",
    (node) => {
      seenByVisitor.dearrow++;
      node.deArrowChecked = true;
    },
    { name: "deArrow", priority: 30 },
  );

  pipeline.registerNodeVisitor(
    "*",
    (node) => {
      seenByVisitor.avatar++;
      if (typeof node.url === "string" && node.url.indexOf("=s48") !== -1) {
        node.url = node.url.replace("=s48", "=s176");
      }
    },
    { name: "avatar", priority: 50 },
  );

  // Also register a throwing visitor to confirm error isolation
  pipeline.registerNodeVisitor(
    "tileRenderer",
    () => {
      throw new Error("bad visitor");
    },
    { name: "broken", priority: 25 },
  );

  const payload = {
    contents: {
      tvBrowseRenderer: {
        content: {
          tvSurfaceContentRenderer: {
            content: {
              sectionListRenderer: {
                contents: [
                  {
                    shelfRenderer: {
                      content: {
                        horizontalListRenderer: {
                          items: [
                            { adSlotRenderer: { id: "ad1" } },
                            { tileRenderer: { contentId: "adTile", isAd: true } },
                            { tileRenderer: { contentId: "watched1", percentWatched: 95 } },
                            {
                              tileRenderer: {
                                contentId: "good1",
                                percentWatched: 10,
                                avatar: { url: "https://yt3.ggpht.com/a=s48" },
                              },
                            },
                          ],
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
  };

  pipeline.runSinglePassVisitors(payload, { endpoint: "browse" });

  const items =
    payload.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer
      .contents[0].shelfRenderer.content.horizontalListRenderer.items;

  // Ad slot, ad tile, and watched tile all pruned cleanly from parent array!
  assert.equal(items.length, 1);
  assert.equal(items[0].tileRenderer.contentId, "good1");
  assert.equal(items[0].tileRenderer.hqUpgraded, true);
  assert.equal(items[0].tileRenderer.deArrowChecked, true);
  assert.equal(items[0].tileRenderer.avatar.url, "https://yt3.ggpht.com/a=s176");

  // Single-pass verification: passCount === 1, and pruned tiles never reached later visitors!
  const metrics = pipeline.getPipelineMetrics();
  assert.ok(metrics, "pipeline metrics must be exposed via getPipelineMetrics/runtimeState");
  assert.equal(metrics.passCount, 1);
  assert.equal(metrics.visitorCount, 6);
  assert.ok(metrics.lastNodesVisited > 0 && metrics.lastNodesVisited < 30);
  assert.equal(seenByVisitor.hq, 1, "pruned ad/watched tiles skipped by later visitors");
  assert.equal(seenByVisitor.dearrow, 1, "pruned ad/watched tiles skipped by later visitors");
});

// ============================================================================
// Refactor 3: Relocated webOS Modules & Per-Platform Tree-Shaking
// ============================================================================

test("webosCastBlock, webosRelaunch, and webosScreensaverFix are relocated to mods/platforms/webos/ with zero leftover duplicates", () => {
  // Old files must NOT exist
  assert.equal(fs.existsSync(path.join(ROOT, "mods/features/webosCastBlock.js")), false);
  assert.equal(fs.existsSync(path.join(ROOT, "mods/features/webosRelaunch.js")), false);
  assert.equal(fs.existsSync(path.join(ROOT, "mods/features/webosScreensaverFix.js")), false);

  // New files MUST exist
  const castPath = path.join(ROOT, "mods/platforms/webos/castBlock.js");
  const relaunchPath = path.join(ROOT, "mods/platforms/webos/relaunch.js");
  const ssPath = path.join(ROOT, "mods/platforms/webos/screensaverFix.js");
  assert.equal(fs.existsSync(castPath), true);
  assert.equal(fs.existsSync(relaunchPath), true);
  assert.equal(fs.existsSync(ssPath), true);

  assert.match(fs.readFileSync(castPath, "utf8"), /export function initWebOSCastBlock/);
  assert.match(fs.readFileSync(relaunchPath, "utf8"), /export function initWebOSRelaunch/);
  assert.match(fs.readFileSync(ssPath, "utf8"), /export function initWebOSScreensaverFix/);
});

test("per-platform tree-shaken bundles completely exclude other platforms' code", () => {
  const universalLegacy = fs.readFileSync(path.join(ROOT, "dist/userScript.legacy.js"), "utf8");
  const tizenLegacy = fs.readFileSync(path.join(ROOT, "standalone/userscript/userScript.legacy.js"), "utf8");
  const webosLegacy = fs.readFileSync(
    path.join(ROOT, "webos/dist/webOSUserScripts/userScript.legacy.js"),
    "utf8",
  );
  const androidLegacy = fs.readFileSync(
    path.join(ROOT, "android/app/src/main/assets/bundles/userScript.legacy.js"),
    "utf8",
  );

  const tizenModern = fs.readFileSync(path.join(ROOT, "standalone/userscript/userScript.modern.js"), "utf8");
  const webosModern = fs.readFileSync(
    path.join(ROOT, "webos/dist/webOSUserScripts/userScript.modern.js"),
    "utf8",
  );
  const androidModern = fs.readFileSync(
    path.join(ROOT, "android/app/src/main/assets/bundles/userScript.modern.js"),
    "utf8",
  );

  const TIZEN_MARKERS = ["tvinputdevice", "SCREEN_NORMAL", "axotube:tizen:autoTuned:v1"];
  const WEBOS_MARKERS = [
    "luna://com.webos.notification",
    "cursorStateChange",
    "axotube:webos:autoTuned:v1",
    "/wake_cast_core",
  ];
  const ANDROID_MARKERS = [
    "__AXOTUBE_ANDROID_MEDIA_ACTION__",
    "getHardwareCodecsJson",
    "enterPictureInPicture",
  ];

  // Universal bundle has all 3 platforms
  for (const m of [...TIZEN_MARKERS, ...WEBOS_MARKERS, ...ANDROID_MARKERS]) {
    assert.ok(universalLegacy.includes(m), "universal bundle should contain " + m);
  }

  // Tizen standalone bundles: Tizen ONLY (no webOS, no Android)
  for (const bundle of [tizenLegacy, tizenModern]) {
    for (const m of TIZEN_MARKERS) assert.ok(bundle.includes(m), "Tizen bundle must keep " + m);
    for (const m of [...WEBOS_MARKERS, ...ANDROID_MARKERS]) {
      assert.equal(bundle.includes(m), false, "Tizen bundle must exclude " + m);
    }
  }

  // webOS staged bundles: webOS ONLY (no Tizen, no Android)
  for (const bundle of [webosLegacy, webosModern]) {
    for (const m of WEBOS_MARKERS) assert.ok(bundle.includes(m), "webOS bundle must keep " + m);
    for (const m of [...TIZEN_MARKERS, ...ANDROID_MARKERS]) {
      assert.equal(bundle.includes(m), false, "webOS bundle must exclude " + m);
    }
  }

  // Android staged bundles: Android ONLY (no Tizen, no webOS)
  for (const bundle of [androidLegacy, androidModern]) {
    for (const m of ANDROID_MARKERS) assert.ok(bundle.includes(m), "Android bundle must keep " + m);
    for (const m of [...TIZEN_MARKERS, ...WEBOS_MARKERS]) {
      assert.equal(bundle.includes(m), false, "Android bundle must exclude " + m);
    }
  }

  // Per-platform legacy bundles are strictly smaller than universal, except webOS:
  // build-webos.js inlines all chunks into userScript*.js so YouTube's CSP cannot
  // block 127.0.0.1 chunk loads, which makes the webOS bundle larger by design.
  assert.ok(tizenLegacy.length < universalLegacy.length, "Tizen bundle should be smaller than universal");
  assert.ok(androidLegacy.length < universalLegacy.length, "Android bundle should be smaller than universal");
  for (const bundle of [webosLegacy, webosModern]) {
    assert.ok(bundle.includes("__AXOTUBE_CHUNKS__"), "webOS bundle must inline its chunks");
  }
});
