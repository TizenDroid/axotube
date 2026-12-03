"use strict";
const test = require("node:test");
const { injectRuntimeBuses } = require("./support/runtime-buses.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const vm = require("node:vm");
const { spawn } = require("node:child_process");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");
const chrome47 = require("./support/chrome47.cjs");
const portLock = require("./support/port-lock.cjs");

const ROOT = path.resolve(__dirname, "..");
const acorn = require(path.join(ROOT, "mods", "node_modules", "acorn"));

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
  addEventListener(type, fn, capture) {
    if (!fn) return;
    const key = type + (capture ? ":capture" : "");
    if (!this.listeners.has(key)) this.listeners.set(key, new Set());
    this.listeners.get(key).add(fn);
  }
  removeEventListener(type, fn, capture) {
    const key = type + (capture ? ":capture" : "");
    const set = this.listeners.get(key);
    if (set) set.delete(fn);
  }
  emit(type, evt = {}, capture = false) {
    const key = type + (capture ? ":capture" : "");
    const set = this.listeners.get(key);
    if (!set) return;
    for (const fn of Array.from(set)) fn(evt);
  }
  count(type, capture = false) {
    const key = type + (capture ? ":capture" : "");
    const set = this.listeners.get(key);
    return set ? set.size : 0;
  }
  totalListeners() {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }
}

class FakeElement {
  constructor(tag) {
    this.tagName = String(tag || "DIV").toUpperCase();
    this.id = "";
    this.style = {};
    this.children = [];
    this.parentNode = null;
    this.textContent = "";
  }
  appendChild(child) {
    if (child.parentNode && child.parentNode !== this) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
}

// ============================================================================
// 1. PlayerController: <video> replacement & overlay command-vs-dom sync
// ============================================================================

test("PlayerController detaches ALL listeners from old <video> on SPA replacement and avoids overlay command/dom flip-flop", () => {
  let activeVideo = new FakeEventTarget();
  activeVideo.paused = true;
  activeVideo.ended = false;
  activeVideo.currentTime = 0;
  activeVideo.duration = 120;
  activeVideo.playbackRate = 1;

  let activePlayer = { getVideoData: () => ({ video_id: "vidSPA00001" }) };
  let overlayNodes = [];
  const observers = [];

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.connected = false;
      observers.push(this);
    }
    observe() {
      this.connected = true;
    }
    disconnect() {
      this.connected = false;
    }
    trigger() {
      if (this.connected) this.cb([]);
    }
  }

  const win = new FakeEventTarget();
  win.location = { hash: "#/watch?v=vidSPA00001" };

  const doc = new FakeEventTarget();
  doc.body = {};
  doc.querySelector = (sel) => {
    if (sel === "video") return activeVideo;
    if (sel === ".html5-video-player") return activePlayer;
    return null;
  };
  doc.querySelectorAll = (sel) => {
    if (sel.indexOf("ytlr-engagement-panel") !== -1) return overlayNodes;
    return [];
  };

  const intervals = new Map();
  let nextTimerId = 0;

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    MutationObserver: FakeMutationObserver,
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame: () => {},
    setInterval: (fn, ms) => {
      const id = ++nextTimerId;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval: (id) => intervals.delete(id),
    console: { warn() {}, error() {}, log() {} },
  }));

  loadEsmIntoContext("mods/shared/ytSelectors.js", ctx, ["YT_SELECTORS", "queryOne", "queryAll", "isElementClosingOrHidden", "hasOpenOverlayInDom", "checkSelectorHealth"]);
  loadEsmIntoContext("mods/shared/domBus.js", ctx, ["subscribeDom", "subscribeBodyClass", "subscribeElement", "resetDomBus"]);
  loadEsmIntoContext("mods/shared/scheduler.js", ctx, ["scheduleInterval", "resetScheduler"]);
  loadEsmIntoContext("mods/shared/player/discovery.js", ctx, []);
  loadEsmIntoContext("mods/shared/player/eventBus.js", ctx, []);
  const { PlayerController, refreshPlayerLifecycle } = loadEsmIntoContext(
    "mods/shared/playerLifecycle.js",
    ctx,
    ["PlayerController", "refreshPlayerLifecycle"],
  );

  const plays = [];
  const overlays = [];
  const u1 = PlayerController.on("play", (e) => plays.push(e.video));
  const u2 = PlayerController.on("overlayOpen", (e) => overlays.push(["open", e.source]));
  const u3 = PlayerController.on("overlayClose", (e) => overlays.push(["close", e.source]));

  const firstVideo = activeVideo;
  assert.equal(firstVideo.totalListeners(), 10, "all 10 video events attached to first <video>");

  // Replace <video> during SPA navigation
  const secondVideo = new FakeEventTarget();
  secondVideo.paused = false;
  secondVideo.ended = false;
  secondVideo.currentTime = 5;
  secondVideo.duration = 200;
  secondVideo.playbackRate = 1;
  activeVideo = secondVideo;
  activePlayer = { getVideoData: () => ({ video_id: "vidSPA00002" }) };

  refreshPlayerLifecycle();
  assert.equal(firstVideo.totalListeners(), 0, "old <video> must have ZERO remaining listeners");
  assert.equal(secondVideo.totalListeners(), 10, "new <video> must have all 10 listeners attached");

  // Firing play on old video does nothing; firing play on new video notifies
  firstVideo.emit("play");
  assert.equal(plays.length, 0);
  secondVideo.emit("play");
  assert.equal(plays.length, 1);
  assert.equal(plays[0], secondVideo);

  // Command notifies overlayOpen BEFORE DOM mounts -> unrelated DOM mutation must NOT flip-flop to overlayClose!
  PlayerController.notifyOverlayState(true, "command");
  assert.deepEqual(overlays, [["open", "command"]]);
  observers[0].trigger(); // unrelated DOM mutation while overlayNodes is still []
  assert.deepEqual(overlays, [["open", "command"]], "must not emit spurious overlayClose before DOM mounts");

  // Overlay DOM mounts -> must NOT emit duplicate overlayOpen
  overlayNodes = [{ style: {} }];
  observers[0].trigger();
  assert.deepEqual(overlays, [["open", "command"]], "must not emit duplicate overlayOpen when DOM catches up");

  // Overlay DOM closes -> emits overlayClose ONCE
  overlayNodes = [];
  observers[0].trigger();
  assert.deepEqual(overlays, [
    ["open", "command"],
    ["close", "dom"],
  ]);

  u1();
  u2();
  u3();
  assert.equal(secondVideo.totalListeners(), 0, "unsubscribing all listeners detaches from <video>");
  assert.equal(intervals.size, 0, "discovery interval stopped when no subscribers remain");
});

// ============================================================================
// 2. Single-Pass Response Pipeline: Visitor priority & consecutive REMOVE_NODE
// ============================================================================

test("responsePipeline visitor priorities guarantee adblock (10) runs before hideWatched (15), hq (20), deArrow (30), and smartHubPreview (50)", () => {
  const adblockSrc = fs.readFileSync(path.join(ROOT, "mods/features/adblock.js"), "utf8");
  const hideSrc = fs.readFileSync(path.join(ROOT, "mods/features/hideWatchedVideos.js"), "utf8");
  const hqSrc = fs.readFileSync(path.join(ROOT, "mods/features/hqThumbnails.js"), "utf8");
  const deArrowSrc = fs.readFileSync(path.join(ROOT, "mods/features/deArrow.js"), "utf8");
  const smartHubSrc = fs.readFileSync(path.join(ROOT, "mods/platforms/tizen/smartHubPreview.js"), "utf8");

  const extractPriority = (src, name) => {
    const m = src.match(new RegExp(`name:\\s*["']${name}["'][\\s\\S]{0,60}?priority:\\s*(\\d+)`));
    assert.ok(m, `Expected priority for visitor ${name}`);
    return Number(m[1]);
  };

  const pAdblock = extractPriority(adblockSrc, "adblock");
  const pHide = extractPriority(hideSrc, "hideWatchedVideos");
  const pHq = extractPriority(hqSrc, "hqThumbnails");
  const pDeArrow = extractPriority(deArrowSrc, "deArrow");
  const pSmartHub = extractPriority(smartHubSrc, "tizenSmartHubPreview");

  assert.ok(pAdblock < pHide, `adblock (${pAdblock}) < hideWatchedVideos (${pHide})`);
  assert.ok(pHide < pHq, `hideWatchedVideos (${pHide}) < hqThumbnails (${pHq})`);
  assert.ok(pHq < pDeArrow, `hqThumbnails (${pHq}) < deArrow (${pDeArrow})`);
  assert.ok(pDeArrow < pSmartHub, `deArrow (${pDeArrow}) < tizenSmartHubPreview (${pSmartHub})`);
});

test("responsePipeline consecutive REMOVE_NODE pruning never skips adjacent elements and counts removedCount accurately", () => {
  const win = {};
  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    configRead: () => true,
    console: { error() {}, warn() {}, log() {} },
    performance: { now: () => Date.now() },
  }));

  const pipeline = loadEsmIntoContext("mods/shared/responsePipeline.js", ctx, [
    "REMOVE_NODE",
    "registerNodeVisitor",
    "runSinglePassVisitors",
    "resetPipelineForTests",
    "getPipelineMetrics",
  ]);
  pipeline.resetPipelineForTests();

  const downstreamSeen = [];
  pipeline.registerNodeVisitor(
    "tileRenderer",
    (node) => {
      if (node.isAd) return pipeline.REMOVE_NODE;
    },
    { name: "adblock", priority: 10 },
  );
  pipeline.registerNodeVisitor(
    "tileRenderer",
    (node) => {
      downstreamSeen.push(node.contentId);
    },
    { name: "smartHubPreview", priority: 50 },
  );

  const root = {
    contents: {
      tvBrowseRenderer: {
        items: [
          { tileRenderer: { contentId: "ad1", isAd: true } },
          { tileRenderer: { contentId: "ad2", isAd: true } },
          { tileRenderer: { contentId: "good1", isAd: false } },
          { tileRenderer: { contentId: "ad3", isAd: true } },
          { tileRenderer: { contentId: "ad4", isAd: true } },
          { tileRenderer: { contentId: "good2", isAd: false } },
        ],
      },
    },
  };

  pipeline.runSinglePassVisitors(root, { endpoint: "browse" });

  assert.deepEqual(
    root.contents.tvBrowseRenderer.items.map((x) => x.tileRenderer.contentId),
    ["good1", "good2"],
    "consecutive ad tiles pruned without skipping adjacent elements",
  );
  assert.deepEqual(downstreamSeen, ["good1", "good2"], "downstream visitor never saw pruned ad tiles");
  const metrics = pipeline.getPipelineMetrics();
  assert.equal(metrics.removedCount, 4, "removedCount must not double-count single-key wrappers");
  assert.equal(metrics.passCount, 1);
  assert.ok(metrics.totalNodesVisited > 0);
});

// ============================================================================
// 3. OLED Audio-Only Mode: all passthrough keyCodes/keys & throwing player APIs
// ============================================================================

test("audioMode passes through ALL TV & browser media keyCodes (447/448/449/173/174/175/179/415/19) and key names, handles throwing player APIs", () => {
  const cfg = {
    enableAudioOnlyMode: true,
    audioModeShowClock: true,
    audioModeDropVideoQuality: true,
  };
  const win = new FakeEventTarget();
  win.location = { hash: "#/watch?v=aud001", href: "https://www.youtube.com/tv#/watch?v=aud001" };
  const doc = new FakeEventTarget();
  doc.body = new FakeElement("body");
  doc.documentElement = new FakeElement("html");
  doc.createElement = (tag) => new FakeElement(tag);
  doc.getElementById = () => null;

  const configEmitter = new FakeEventTarget();
  const intervals = new Map();
  let tid = 0;

  // Player whose quality methods throw on first call
  let throwOnSet = true;
  const qualityCalls = [];
  let currentPlayer = {
    getVideoData: () => ({ video_id: "aud001", title: "Ambient", author: "Artist" }),
    getPlaybackQuality: () => {
      throw new Error("unavailable");
    },
    setPlaybackQualityRange: (minQ, maxQ) => {
      if (throwOnSet) throw new Error("boom");
      qualityCalls.push([minQ, maxQ]);
    },
  };

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    configRead: (k) => cfg[k],
    configChangeEmitter: configEmitter,
    PlayerController: { on: () => () => {} },
    getCurrentPlayer: () => currentPlayer,
    formatClock: () => "20:30",
    setInterval: (fn, ms) => {
      const id = ++tid;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval: (id) => intervals.delete(id),
    console: { warn() {}, error() {}, log() {} },
  }));

  loadEsmIntoContext("mods/shared/featureDeps.js", ctx);
  loadEsmIntoContext("mods/shared/scheduler.js", ctx, ["scheduleInterval", "resetScheduler"]);
  loadEsmIntoContext("mods/features/audioMode/platform.js", ctx, []);
  loadEsmIntoContext("mods/features/audioMode/overlay.js", ctx, []);
  const mod = loadEsmIntoContext("mods/features/audioMode.js", ctx, [
    "initAudioMode",
    "enterAudioMode",
    "exitAudioMode",
    "destroyAudioMode",
    "isAudioModeActive",
    "destroy",
  ]);

  assert.equal(mod.destroy, mod.destroyAudioMode, "destroy alias exported");
  assert.equal(mod.initAudioMode(), true, "does not auto-init on import");
  assert.equal(mod.enterAudioMode(), true, "enters safely even when player quality APIs throw");

  // All numeric passthrough keyCodes must NOT wake the blackout
  const numericCodes = [447, 448, 449, 173, 174, 175, 179, 415, 19];
  for (const code of numericCodes) {
    let prevented = false;
    win.emit("keydown", { keyCode: code, preventDefault: () => { prevented = true; } }, true);
    assert.equal(mod.isAudioModeActive(), true, `keyCode ${code} must NOT wake audio mode`);
    assert.equal(prevented, false, `keyCode ${code} must pass through untouched`);
  }

  // All standard event.key names must NOT wake the blackout
  const keyNames = [
    "AudioVolumeUp",
    "AudioVolumeDown",
    "AudioVolumeMute",
    "MediaPlayPause",
    "MediaPlay",
    "MediaPause",
  ];
  for (const key of keyNames) {
    let prevented = false;
    win.emit("keydown", { key, keyCode: 0, preventDefault: () => { prevented = true; } }, true);
    assert.equal(mod.isAudioModeActive(), true, `key ${key} must NOT wake audio mode`);
    assert.equal(prevented, false, `key ${key} must pass through untouched`);
  }

  // Live toggle audioModeShowClock off -> clears drift/clock timers; toggle back on -> recreates timers
  configEmitter.emit("configChange", { detail: { key: "audioModeShowClock", value: false } });
  assert.equal(intervals.size, 0, "toggling clock off clears drift & clock intervals");
  configEmitter.emit("configChange", { detail: { key: "audioModeShowClock", value: true } });
  assert.equal(intervals.size, 1, "toggling clock back on restarts consolidated scheduler heartbeat");

  // Re-enter with working player quality API and verify live player replacement restores quality on new player
  mod.exitAudioMode();
  throwOnSet = false;
  currentPlayer.getPlaybackQuality = () => "hd1080";
  mod.enterAudioMode();
  assert.deepEqual(qualityCalls[0], ["tiny", "tiny"]);

  const replacedCalls = [];
  currentPlayer = {
    setPlaybackQualityRange: (a, b) => replacedCalls.push([a, b]),
  };
  mod.destroyAudioMode();
  assert.equal(mod.isAudioModeActive(), false);
  assert.equal(intervals.size, 0);
  assert.deepEqual(replacedCalls, [["hd1080", "hd1080"]], "restores saved quality on live player");
});

// ============================================================================
// 4. Smart Hub Preview: cyclic actionData safety, visitor unregister, service.js bounds
// ============================================================================

test("smartHubPreview parseActionData handles cyclic objects safely and destroy unregisters responsePipeline visitor", () => {
  const pipelineCtx = injectRuntimeBuses(chrome47.createContext({
    window: {},
    configRead: () => true,
    console: { error() {}, warn() {} },
    performance: { now: () => 0 },
  }));
  const pipeline = loadEsmIntoContext("mods/shared/responsePipeline.js", pipelineCtx, [
    "registerNodeVisitor",
    "getPipelineMetrics",
    "resetPipelineForTests",
  ]);
  pipeline.resetPipelineForTests();

  const win = new FakeEventTarget();
  win.location = { hash: "#/" };
  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    configRead: () => true,
    configChangeEmitter: new FakeEventTarget(),
    registerNodeVisitor: pipeline.registerNodeVisitor,
    PlayerController: { on: () => () => {} },
    getCurrentPlayer: () => null,
    getHostBridge: () => null,
    dispatchNativeCommand: () => true,
    fetch: null,
    Date: { now: () => 1000 },
    console: { warn() {}, error() {}, log() {} },
  }));

  loadEsmIntoContext("mods/shared/featureDeps.js", ctx);
  loadEsmIntoContext("mods/platforms/tizen/smartHubExtractor.js", ctx, []);
  loadEsmIntoContext("mods/platforms/tizen/smartHubBridge.js", ctx, []);
  const mod = loadEsmIntoContext("mods/platforms/tizen/smartHubPreview.js", ctx, [
    "parseActionData",
    "initTizenSmartHubPreview",
    "destroyTizenSmartHubPreview",
  ]);

  // Cyclic object must return null without RangeError
  const cyclic = {};
  cyclic.values = cyclic;
  assert.equal(mod.parseActionData(cyclic), null);

  // Double-encoded & direct JSON & object inputs
  assert.deepEqual(
    JSON.parse(JSON.stringify(mod.parseActionData(JSON.stringify({ values: JSON.stringify({ videoId: "doubleEnc01" }) })))),
    { videoId: "doubleEnc01" },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(mod.parseActionData(JSON.stringify({ videoId: "directEnc02" })))),
    { videoId: "directEnc02" },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(mod.parseActionData({ videoId: "objectVal03" }))),
    { videoId: "objectVal03" },
  );

  mod.initTizenSmartHubPreview();
  assert.equal(pipeline.getPipelineMetrics().visitorCount, 1);
  mod.destroyTizenSmartHubPreview();
  assert.equal(pipeline.getPipelineMetrics().visitorCount, 0, "destroyTizenSmartHubPreview must unregister visitor");
});

function httpJson(method, urlPath, bodyObj) {
  return new Promise((resolve, reject) => {
    const payload = bodyObj !== undefined ? JSON.stringify(bodyObj) : null;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: 8090,
        path: urlPath,
        method,
        headers: payload
          ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        let raw = "";
        res.on("data", (chunk) => { raw += chunk; });
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode, json: JSON.parse(raw) });
          } catch (e) {
            resolve({ status: res.statusCode, text: raw });
          }
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test("service/service.js rejects >100 preview tiles and recovers gracefully from corrupt preview-data.json", async () => {
  await portLock.acquire();
  try {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-pass2-svc-"));
    // Pre-seed corrupt preview-data.json
    fs.writeFileSync(path.join(tmpDir, "preview-data.json"), "{not-valid-json", "utf8");

    const child = spawn(
      process.execPath,
      [
        "-e",
        `global.axotubeDataDir = ${JSON.stringify(tmpDir)}; require(${JSON.stringify(path.join(ROOT, "service/service.js"))});`,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    try {
      let ready = false;
      for (let i = 0; i < 40; i++) {
        try {
          const r = await httpJson("GET", "/axotube/preview.json");
          if (r.status === 200) {
            ready = true;
            break;
          }
        } catch (e) {}
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(ready, true, "service started with corrupt preview-data.json");

      // Corrupt file gracefully falls back to { sections: [] }
      const initial = await httpJson("GET", "/axotube/preview.json");
      assert.deepEqual(initial.json, { sections: [] });

      // >100 tiles must be rejected with 400
      const tooManyTiles = [];
      for (let i = 0; i < 101; i++) tooManyTiles.push({ title: "T" + i });
      const resTooMany = await httpJson("POST", "/axotube/preview", {
        sections: [{ title: "Big", tiles: tooManyTiles }],
      });
      assert.equal(resTooMany.status, 400, ">100 tiles must be rejected");
      assert.equal(resTooMany.json.ok, false);

      // Non-object tile entry must be rejected with 400
      const resBadTile = await httpJson("POST", "/axotube/preview", {
        sections: [{ title: "Bad", tiles: ["not-an-object"] }],
      });
      assert.equal(resBadTile.status, 400, "non-object tile must be rejected");
    } finally {
      child.kill("SIGTERM");
      await new Promise((r) => child.once("exit", r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } finally {
    portLock.release();
  }
});

// ============================================================================
// 5. All legacy bundles & service/*.js parse with acorn ES5; modern with ES2020
// ============================================================================

test("All built legacy bundles and service/*.js parse with acorn ES5; modern bundles parse with ES2020", () => {
  const es5Files = [
    "dist/userScript.legacy.js",
    "standalone/userscript/userScript.legacy.js",
    "webos/dist/webOSUserScripts/userScript.legacy.js",
    "android/app/src/main/assets/bundles/userScript.legacy.js",
  ];
  const serviceDir = path.join(ROOT, "service");
  for (const name of fs.readdirSync(serviceDir)) {
    if (name.endsWith(".js")) es5Files.push(path.join("service", name));
  }

  for (const rel of es5Files) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `Expected file to exist: ${rel}`);
    const src = fs.readFileSync(full, "utf8");
    assert.doesNotThrow(() => acorn.parse(src, { ecmaVersion: 5 }), `${rel} must parse as ES5`);
  }

  const es2020Files = [
    "dist/userScript.modern.js",
    "standalone/userscript/userScript.modern.js",
    "webos/dist/webOSUserScripts/userScript.modern.js",
    "android/app/src/main/assets/bundles/userScript.modern.js",
  ];
  for (const rel of es2020Files) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `Expected file to exist: ${rel}`);
    const src = fs.readFileSync(full, "utf8");
    assert.doesNotThrow(() => acorn.parse(src, { ecmaVersion: 2020 }), `${rel} must parse as ES2020`);
  }
});
