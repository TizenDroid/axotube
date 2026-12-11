// Wave 2 Features (#2, #5, #6, #9) Verification Suite
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST, loadPlayerController } = require("./support/module-source.cjs");
const chrome47 = require("./support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const stripEsm = (rel) =>
  read(rel)
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);

class SimpleEvents {
  constructor() {
    this.map = new Map();
  }
  addEventListener(type, fn) {
    if (!this.map.has(type)) this.map.set(type, new Set());
    this.map.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    const s = this.map.get(type);
    if (s) s.delete(fn);
  }
  emit(type, payload = {}) {
    for (const fn of Array.from(this.map.get(type) || [])) fn({ type, ...payload });
  }
}

function makeFakeElement(tag, id) {
  const classes = new Set();
  const listeners = new Map();
  return {
    tagName: String(tag || "DIV").toUpperCase(),
    id: id || "",
    className: "",
    textContent: "",
    style: {},
    parentNode: null,
    children: [],
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
    },
    removeEventListener(ev, fn) {
      const s = listeners.get(ev);
      if (s) s.delete(fn);
    },
    click() {
      for (const fn of Array.from(listeners.get("click") || [])) fn({});
    },
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) this.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
  };
}

function makeFakeDoc() {
  const body = makeFakeElement("BODY");
  const head = makeFakeElement("HEAD");
  const extraQueryMap = new Map();
  let overlayNodes = [];
  const doc = {
    readyState: "complete",
    body,
    head,
    documentElement: body,
    _setOverlayNodes(list) {
      overlayNodes = list;
    },
    _setQuery(sel, el) {
      extraQueryMap.set(sel, el);
    },
    createElement(tag) {
      return makeFakeElement(tag);
    },
    getElementById(id) {
      for (const ch of body.children) {
        if (ch.id === id) return ch;
      }
      for (const ch of head.children) {
        if (ch.id === id) return ch;
      }
      return null;
    },
    querySelector(sel) {
      if (extraQueryMap.has(sel)) return extraQueryMap.get(sel);
      for (const [k, v] of extraQueryMap.entries()) {
        if (sel.includes(k)) return v;
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes("ytlr-engagement-panel")) return overlayNodes;
      return [];
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return doc;
}

function makeMemoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
    _map: data,
  };
}

// ── 1. SponsorBlock Split Modules (#2 & #6) ─────────────────────────────────
function loadSponsorBlockSplit(opts = {}) {
  let nowMs = opts.startNow || 1700000000000;
  const doc = opts.doc || makeFakeDoc();
  const win = new SimpleEvents();
  win.location = { hash: opts.hash || "#/watch?v=dQw4w9WgXcQ" };
  const config = Object.assign(
    {
      enableSponsorBlock: true,
      enableSponsorBlockSponsor: true,
      enableSponsorBlockIntro: true,
      enableSponsorBlockOutro: true,
      enableSponsorBlockInteraction: true,
      enableSponsorBlockSelfPromo: true,
      enableSponsorBlockPreview: true,
      enableSponsorBlockFiller: true,
      enableSponsorBlockMusicOfftopic: true,
      enableSponsorBlockHighlight: true,
      enableSponsorBlockToasts: true,
      enableSponsorBlockBar: true,
      enableSponsorBlockUndoSkip: true,
      enableSponsorBlockFullBadge: true,
      sponsorBlockManualSkips: [],
    },
    opts.config || {},
  );
  const configEmitter = new SimpleEvents();
  const toasts = [];
  const storage = opts.storage || makeMemoryStorage();
  const fetchCalls = [];

  const video = new SimpleEvents();
  video.currentTime = opts.startTime || 0;
  video.duration = opts.duration || 600;
  video.paused = false;
  video.seeking = false;
  doc._setQuery("video", video);

  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    location: win.location,
    localStorage: storage,
    configRead: (k) => config[k],
    configChangeEmitter: configEmitter,
    showToast: (title, msg) => toasts.push({ title, msg }),
    t: (k, vars) => (vars && vars.segment ? `${k}:${vars.segment}` : k),
    getCurrentVideo: () => video,
    getCurrentPlayer: () => null,
    getPlayerVideoId: () => "dQw4w9WgXcQ",
    watchVideo: () => () => {},
    PlayerController: { on: () => () => {} },
    OVERLAY_ID: "axotube-sponsorblock-bar-overlay",
    renderSponsorBlockOverlay: () => {},
    clearSponsorBlockOverlay: () => {},
    getJSON: (url) => ({
      promise: Promise.resolve(opts.entries || []),
      abort() {},
    }),
    requestJsonWithRetry: undefined,
    fetch: (url, init) => {
      fetchCalls.push({ url, init });
      if (opts.failVote) return Promise.resolve({ ok: false, status: 500 });
      return Promise.resolve({ ok: true, status: 200 });
    },
    createBoundedCache: () => {
      const m = new Map();
      return {
        get: (k) => m.get(k),
        set: (k, v) => m.set(k, v),
        has: (k) => m.has(k),
        delete: (k) => m.delete(k),
        clear: () => m.clear(),
      };
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout,
    clearTimeout,
    Date: { now: () => nowMs },
    console: { log() {}, warn() {}, error() {} },
  });

  const combined = [
    stripEsm("mods/shared/ytSelectors.js"),
    stripEsm("mods/shared/player/controller.js"),
    "var controllerSeekTo = seekTo;",
    stripEsm("mods/features/sponsorblock/fetcher.js"),
    stripEsm("mods/features/sponsorblock/skipper.js"),
    stripEsm("mods/features/sponsorblock/hud.js"),
    stripEsm("mods/shared/styleManager.js"),
    stripEsm("mods/features/sponsorblock/controller.js"),
    stripEsm("mods/core/runtimeState.js"),
  stripEsm("mods/features/sponsorblock.js"),
  ].join("\n");

  vm.runInContext(combined + "\n;exposeDebugHandle(window);initSponsorBlock();", ctx, { filename: "sponsorblock-split.js" });
  return {
    ctx,
    win,
    doc,
    video,
    config,
    configEmitter,
    toasts,
    storage,
    fetchCalls,
    advanceNow(ms) {
      nowMs += ms;
    },
    setConfig(k, v) {
      config[k] = v;
      configEmitter.emit("configChange", { detail: { key: k, value: v } });
    },
  };
}

test("SponsorBlock split: 5s Undo Skip via Left key seeks back & exempts segment from re-skipping", async () => {
  const entries = [
    { UUID: "seg-uuid-1", category: "sponsor", segment: [30, 60], actionType: "skip", votes: 5, videoDuration: 600 },
  ];
  const env = loadSponsorBlockSplit({ entries });
  await new Promise((r) => setImmediate(r));

  // Trigger skip at t=30
  env.video.currentTime = 30;
  env.video.emit("timeupdate");
  assert.equal(env.video.currentTime, 60);
  env.video.emit("seeked");
  assert.ok(env.win.__AXOTUBE__.sponsorblock.lastSkippedSegment);
  assert.equal(env.win.__AXOTUBE__.sponsorblock.lastSkippedSegment.uuid, "seg-uuid-1");
  assert.ok(env.toasts.some((t) => t.msg.includes("sponsorblock.toasts.skippingUndo")));

  // Press Left within 5s window (at +2000ms) with no overlay open -> should undo
  env.advanceNow(2000);
  let prevented = false;
  env.win.emit("keydown", {
    keyCode: 37,
    preventDefault() { prevented = true; },
    stopPropagation() {},
    stopImmediatePropagation() {},
  });
  assert.equal(prevented, true);
  assert.equal(env.video.currentTime, 30);
  assert.equal(env.win.__AXOTUBE__.sponsorblock.exemptUuids["seg-uuid-1"], true);

  // Even after seeked and re-playing through 30..45, segment is exempted and NOT re-skipped!
  env.video.emit("seeked");
  env.video.currentTime = 31;
  env.video.emit("timeupdate");
  assert.equal(env.video.currentTime, 31);
  env.video.currentTime = 45;
  env.video.emit("timeupdate");
  assert.equal(env.video.currentTime, 45);
});

test("SponsorBlock split: Left key does NOT capture after 5s window or when overlay is open", async () => {
  const entries = [
    { UUID: "seg-uuid-2", category: "sponsor", segment: [10, 40], actionType: "skip", votes: 5, videoDuration: 600 },
  ];
  const env = loadSponsorBlockSplit({ entries });
  await new Promise((r) => setImmediate(r));

  env.video.currentTime = 10;
  env.video.emit("timeupdate");
  env.video.emit("seeked");
  assert.equal(env.video.currentTime, 40);

  // Overlay open blocks Left key capture
  env.doc._setOverlayNodes([makeFakeElement("DIV")]);
  let preventedOverlay = false;
  env.win.emit("keydown", {
    keyCode: 37,
    preventDefault() { preventedOverlay = true; },
    stopPropagation() {},
    stopImmediatePropagation() {},
  });
  assert.equal(preventedOverlay, false);
  assert.equal(env.video.currentTime, 40);

  // Close overlay, advance past 5000ms window -> Left key no longer captured
  env.doc._setOverlayNodes([]);
  env.advanceNow(5500);
  let preventedExpired = false;
  env.win.emit("keydown", {
    keyCode: 37,
    preventDefault() { preventedExpired = true; },
    stopPropagation() {},
    stopImmediatePropagation() {},
  });
  assert.equal(preventedExpired, false);
  assert.equal(env.video.currentTime, 40);
});

test("SponsorBlock split: jumpToHighlight seeks to poi_highlight and shows toast", async () => {
  const entries = [
    { UUID: "hl-1", category: "poi_highlight", segment: [142.5, 142.5], actionType: "poi", votes: 12, videoDuration: 600 },
  ];
  const env = loadSponsorBlockSplit({ entries });
  await new Promise((r) => setImmediate(r));

  const ok = env.ctx.jumpToHighlight();
  assert.equal(ok, true);
  assert.equal(env.video.currentTime, 142.5);
  assert.ok(env.toasts.some((t) => t.msg.includes("sponsorblock.toasts.jumpedToHighlight")));
});

test("SponsorBlock split: actionType 'full' records hasFullSponsor and mounts/unmounts #axo-sb-full-badge", async () => {
  const entries = [
    { UUID: "full-1", category: "sponsor", segment: [0, 0], actionType: "full", votes: 10, videoDuration: 600 },
  ];
  const env = loadSponsorBlockSplit({ entries });
  await new Promise((r) => setImmediate(r));

  assert.equal(env.win.__AXOTUBE__.sponsorblock.hasFullSponsor, true);
  assert.equal(env.doc.getElementById("axo-sb-full-badge"), null, "floating #axo-sb-full-badge must never mount");

  env.setConfig("enableSponsorBlockFullBadge", false);
  assert.equal(env.doc.getElementById("axo-sb-full-badge"), null);

  env.setConfig("enableSponsorBlockFullBadge", true);
  assert.equal(env.doc.getElementById("axo-sb-full-badge"), null);

  env.ctx.destroySponsorBlock();
  assert.equal(env.doc.getElementById("axo-sb-full-badge"), null);
});

test("SponsorBlock split: voteOnSegment persists 32-char hex userID and voteLastSkippedSegment sends vote", async () => {
  const entries = [
    { UUID: "vote-uuid-99", category: "sponsor", segment: [20, 50], actionType: "skip", votes: 3, videoDuration: 600 },
  ];
  const env = loadSponsorBlockSplit({ entries });
  await new Promise((r) => setImmediate(r));

  env.video.currentTime = 20;
  env.video.emit("timeupdate");
  env.video.emit("seeked");

  const resUp = await env.ctx.voteLastSkippedSegment(1);
  assert.equal(resUp.ok, true);
  assert.equal(resUp.uuid, "vote-uuid-99");
  assert.equal(resUp.voteType, 1);
  assert.match(resUp.userID, /^[0-9a-f]{32}$/);
  assert.equal(env.storage.getItem("axotube:sb:uid"), resUp.userID);
  assert.ok(env.fetchCalls[0].url.includes("voteOnSponsorTime?UUID=vote-uuid-99"));
  assert.ok(env.fetchCalls[0].url.includes("type=1"));

  // Second vote reuses exact same persisted userID
  const resDown = await env.ctx.voteLastSkippedSegment(0);
  assert.equal(resDown.ok, true);
  assert.equal(resDown.userID, resUp.userID);
  assert.ok(env.fetchCalls[1].url.includes("type=0"));
});

// ── 2. Live Stream Edge Sync & Compact Chat (#9) ────────────────────────────
function loadLiveTweaks(opts = {}) {
  const doc = opts.doc || makeFakeDoc();
  const config = Object.assign(
    {
      enableCompactLiveChat: false,
      hideLiveSuperChats: false,
      hideLivePolls: false,
    },
    opts.config || {},
  );
  const configEmitter = new SimpleEvents();
  const bus = new Map();
  const playerController = {
    on(ev, fn) {
      if (!bus.has(ev)) bus.set(ev, new Set());
      bus.get(ev).add(fn);
      return () => {
        const s = bus.get(ev);
        if (s) s.delete(fn);
      };
    },
    emit(ev, payload) {
      for (const fn of Array.from(bus.get(ev) || [])) fn(payload);
    },
    listenerCount() {
      let n = 0;
      for (const s of bus.values()) n += s.size;
      return n;
    },
  };
  const toasts = [];
  let currentVideo = opts.video || null;

  const win = {
    location: { hash: "#/watch?v=live123", href: "https://www.youtube.com/tv#/watch?v=live123" },
    addEventListener() {},
    removeEventListener() {},
  };
  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    configRead: (k) => config[k],
    configChangeEmitter: configEmitter,
    PlayerController: playerController,
    getCurrentVideo: () => currentVideo,
    getCurrentPlayer: () => null,
    getPlayerVideoId: () => "",
    showToast: (title, msg) => toasts.push({ title, msg }),
    t: (k) => k,
    console: { log() {}, warn() {}, error() {} },
  });

  vm.runInContext(stripEsm("mods/shared/featureDeps.js") + "\n" + stripEsm("mods/shared/player/controller.js") + "\n" + stripEsm("mods/features/liveTweaks.js"), ctx, { filename: "mods/features/liveTweaks.js" });
  return {
    ctx,
    doc,
    config,
    configEmitter,
    playerController,
    toasts,
    setVideo(v) {
      currentVideo = v;
    },
    setConfig(k, v) {
      config[k] = v;
      configEmitter.emit("configChange", { detail: { key: k, value: v } });
    },
  };
}

test("liveTweaks: detects live stream, applies chat classes, jumpToLiveEdge seeks to end - 1, and cleans up", () => {
  const liveVideo = {
    duration: Infinity,
    currentTime: 100,
    seekable: { length: 1, start: () => 0, end: () => 118 },
  };
  const env = loadLiveTweaks({
    video: liveVideo,
    config: {
      enableCompactLiveChat: true,
      hideLiveSuperChats: true,
      hideLivePolls: false,
    },
  });

  env.ctx.initLiveTweaks();
  assert.equal(env.ctx.isLiveStream(liveVideo, env.doc), true);
  assert.equal(env.ctx.getLiveEdgeDrift(liveVideo), 18);

  // No top-left/corner drift pill overlay is mounted
  assert.equal(env.doc.getElementById("axo-live-drift-pill"), null, "live drift pill overlay must not be mounted");

  // Body classes applied on init & live config change
  assert.equal(env.doc.body.classList.contains("axo-compact-live-chat"), true);
  assert.equal(env.doc.body.classList.contains("axo-hide-live-superchats"), true);
  assert.equal(env.doc.body.classList.contains("axo-hide-live-polls"), false);
  env.setConfig("hideLivePolls", true);
  assert.equal(env.doc.body.classList.contains("axo-hide-live-polls"), true);

  // jumpToLiveEdge seeks to seekableEnd - 1 (117)
  const jumped = env.ctx.jumpToLiveEdge();
  assert.equal(jumped, true);
  assert.equal(liveVideo.currentTime, 117);
  assert.equal(env.doc.getElementById("axo-live-drift-pill"), null);

  // Non-live VOD returns false
  const vod = { duration: 600, currentTime: 10, seekable: { length: 1, start: () => 0, end: () => 600 } };
  assert.equal(env.ctx.isLiveStream(vod, env.doc), false);

  // destroyLiveTweaks cleans up classes and PlayerController subscriptions
  liveVideo.currentTime = 90;
  env.playerController.emit("timeTick", { video: liveVideo });
  assert.equal(env.doc.getElementById("axo-live-drift-pill"), null);
  env.ctx.destroyLiveTweaks();
  assert.equal(env.doc.getElementById("axo-live-drift-pill"), null);
  assert.equal(env.doc.body.classList.contains("axo-compact-live-chat"), false);
  assert.equal(env.doc.body.classList.contains("axo-hide-live-superchats"), false);
  assert.equal(env.doc.body.classList.contains("axo-hide-live-polls"), false);
  assert.equal(env.playerController.listenerCount(), 0);
});

// ── 3. Android TV Home Channel & Watch Next (#5) ────────────────────────────
test("Android homeChannel.js: extracts up to 12 ad-free non-Short items, pushes Home Channel & Watch Next, and destroys cleanly", () => {
  let nowMs = 1700000000000;
  const homeCalls = [];
  const watchNextCalls = [];
  const win = {
    location: { hash: "#/watch?v=dQw4w9WgXcQ" },
    AndroidBridge: {
      publishHomeChannel: (json) => homeCalls.push(JSON.parse(json)),
      publishWatchNext: (json) => watchNextCalls.push(JSON.parse(json)),
    },
  };
  const config = { enableAndroidHomeChannel: true };
  const configEmitter = new SimpleEvents();
  const bus = new Map();
  const playerController = {
    on(ev, fn) {
      if (!bus.has(ev)) bus.set(ev, new Set());
      bus.get(ev).add(fn);
      return () => {
        const s = bus.get(ev);
        if (s) s.delete(fn);
      };
    },
    emit(ev, payload) {
      for (const fn of Array.from(bus.get(ev) || [])) fn(payload);
    },
    listenerCount() {
      let n = 0;
      for (const s of bus.values()) n += s.size;
      return n;
    },
  };
  let visitorFn = null;
  let visitorOpts = null;
  let visitorUnregistered = false;

  const ctx = chrome47.createContext({
    window: win,
    configRead: (k) => config[k],
    configChangeEmitter: configEmitter,
    registerNodeVisitor: (keys, fn, opts) => {
      visitorFn = fn;
      visitorOpts = opts;
      return () => {
        visitorUnregistered = true;
      };
    },
    PlayerController: playerController,
    getCurrentPlayer: () => ({
      getVideoData: () => ({ video_id: "dQw4w9WgXcQ", title: "Test Song", author: "Test Channel" }),
    }),
    getCurrentVideo: () => ({ currentTime: 120, duration: 300 }),
    getPlayerVideoId: () => "dQw4w9WgXcQ",
    getAndroidBridge: (w) => (w && w.AndroidBridge) || null,
    Date: { now: () => nowMs },
    console: { log() {}, warn() {}, error() {} },
  });

  vm.runInContext(stripEsm("mods/shared/featureDeps.js") + "\n" + stripEsm("mods/shared/player/controller.js") + "\n" + stripEsm("mods/shared/lockupHelper.js") + "\n" + stripEsm("mods/platforms/android/homeChannel.js"), ctx, {
    filename: "mods/platforms/android/homeChannel.js",
  });

  ctx.initAndroidHomeChannel({ now: () => nowMs });
  assert.equal(visitorOpts.priority, 50, "visitor must run at low priority 50 after adblock");

  // Feed ad, short, duplicate, and 14 valid videos -> capped at 12 deduplicated
  visitorFn({ isAd: true, contentId: "AdVid000001", metadata: { tileMetadataRenderer: { title: { simpleText: "Ad" } } } }, { key: "tileRenderer" });
  visitorFn({ style: "TILE_STYLE_YTLR_SHORTS", contentId: "Short000001", metadata: { tileMetadataRenderer: { title: { simpleText: "Short" } } } }, { key: "tileRenderer" });

  for (let i = 1; i <= 14; i++) {
    const vid = "VidId0000" + String(i).padStart(2, "0");
    const tile = {
      contentId: vid,
      onSelectCommand: { watchEndpoint: { videoId: vid } },
      metadata: {
        tileMetadataRenderer: {
          title: { simpleText: "Video " + i },
          lines: [{ lineRenderer: { items: [{ lineItemRenderer: { text: { simpleText: "Channel " + i } } }] } }],
        },
      },
    };
    visitorFn(tile, { key: "tileRenderer" });
    if (i === 1) visitorFn(tile, { key: "tileRenderer" }); // duplicate ignored
  }

  assert.equal(ctx.getCollectedHomeChannelItems().length, 12);
  assert.equal(homeCalls.length, 1, "initial push succeeded; subsequent pushes within 5m throttled");

  // Advance 5 minutes and force/publish again
  nowMs += 5 * 60 * 1000 + 1000;
  const pubRes = ctx.publishHomeChannelItems();
  assert.equal(pubRes.published, true);
  assert.equal(homeCalls[1].items.length, 12);

  // Watch Next on pause & ended
  playerController.emit("pause", { video: { currentTime: 120, duration: 300 } });
  assert.equal(watchNextCalls.length, 1);
  assert.equal(watchNextCalls[0].videoId, "dQw4w9WgXcQ");
  assert.equal(watchNextCalls[0].positionMs, 120000);
  assert.equal(watchNextCalls[0].durationMs, 300000);
  assert.equal(watchNextCalls[0].completed, false);

  playerController.emit("ended", { video: { currentTime: 300, duration: 300 } });
  assert.equal(watchNextCalls.length, 2);
  assert.equal(watchNextCalls[1].completed, true);

  // Cleanup
  ctx.destroyAndroidHomeChannel();
  assert.equal(visitorUnregistered, true);
  assert.equal(playerController.listenerCount(), 0);
});

test("Android Java & Manifest static verification (SmartChannelPublisher, MainActivity, AndroidManifest)", () => {
  const publisher = read("android/app/src/main/java/org/axotube/tv/SmartChannelPublisher.java");
  assert.ok(publisher.includes("Build.VERSION.SDK_INT < Build.VERSION_CODES.O"), "must guard API 26+");
  assert.ok(publisher.includes("content://android.media.tv/channel"), "must use channel URI");
  assert.ok(publisher.includes("content://android.media.tv/preview_program"), "must use preview_program URI");
  assert.ok(publisher.includes("content://android.media.tv/watch_next_program"), "must use watch_next_program URI");
  assert.ok(publisher.includes("axotube_tv_channel_id"), "must persist channel ID in SharedPreferences");
  assert.ok(publisher.includes("axotube://watch?v="), "must set watch deep-link intent_uri");
  assert.ok(publisher.includes("axotube://home"), "must set home app_link_intent_uri");
  assert.ok(!publisher.includes("androidx."), "must use zero AndroidX dependencies");

  const mainActivity = read("android/app/src/main/java/org/axotube/tv/MainActivity.java");
  assert.ok(mainActivity.includes("public void publishHomeChannel("));
  assert.ok(mainActivity.includes("public void publishWatchNext("));
  assert.ok(mainActivity.includes("Executors.newSingleThreadExecutor()"));
  assert.ok(mainActivity.includes("onNewIntent(Intent intent)"));
  assert.ok(mainActivity.includes("^[A-Za-z0-9_-]{11}$"), "must validate deep-link videoId");

  const manifest = read("android/app/src/main/AndroidManifest.xml");
  assert.ok(manifest.includes("com.android.providers.tv.permission.WRITE_EPG_DATA"));
  assert.ok(manifest.includes('android:scheme="axotube" android:host="watch"'));
  assert.ok(manifest.includes('android:scheme="axotube" android:host="home"'));
});

test("Android homeChannel.js is tree-shaken out of Tizen & webOS bundles", () => {
  const tizenBundlePath = path.join(ROOT, "dist/platforms/tizen/userScript.legacy.js");
  const webosBundlePath = path.join(ROOT, "dist/platforms/webos/userScript.legacy.js");
  const androidBundlePath = path.join(ROOT, "dist/platforms/android/userScript.legacy.js");

  assert.ok(fs.existsSync(tizenBundlePath), "Tizen bundle must exist");
  assert.ok(fs.existsSync(webosBundlePath), "webOS bundle must exist");
  assert.ok(fs.existsSync(androidBundlePath), "Android bundle must exist");

  const tizen = fs.readFileSync(tizenBundlePath, "utf8");
  assert.ok(!tizen.includes("publishHomeChannel"), "Tizen bundle must not include Android homeChannel");
  assert.ok(!tizen.includes("publishWatchNext"), "Tizen bundle must not include androidHomeChannel visitor");

  const webos = fs.readFileSync(webosBundlePath, "utf8");
  assert.ok(!webos.includes("publishHomeChannel"), "webOS bundle must not include Android homeChannel");
  assert.ok(!webos.includes("publishWatchNext"), "webOS bundle must not include androidHomeChannel visitor");

  const android = fs.readFileSync(androidBundlePath, "utf8");
  assert.ok(android.includes("publishHomeChannel"), "Android bundle must include publishHomeChannel");
  assert.ok(android.includes("publishWatchNext"), "Android bundle must include androidHomeChannel visitor");
});

test("Wave 2 manifest, translations, resolveCommand, and remoteShortcuts wiring", () => {
  const manifest = JSON.parse(read("settings-manifest.json"));
  const expectedKeys = [
    "enableSponsorBlockUndoSkip",
    "enableSponsorBlockHighlight",
    "enableSponsorBlockFullBadge",
    "enableCompactLiveChat",
    "hideLiveSuperChats",
    "hideLivePolls",
    "enableAndroidHomeChannel",
  ];
  for (const k of expectedKeys) {
    assert.ok(manifest.settings[k], `Missing setting in manifest: ${k}`);
  }
  assert.equal(manifest.settings.enableAndroidHomeChannel.requiresCapability, "supportsHomeChannel");
  for (const act of ["jumpToHighlight", "undoSponsorSkip", "jumpToLiveEdge"]) {
    assert.ok(manifest.settings.remoteKeyRed.enum.includes(act), `remoteKeyRed missing ${act}`);
  }

  const resolveSrc = read("mods/resolveCommand.js");
  for (const cmd of [
    "AXO_SB_JUMP_HIGHLIGHT",
    "AXO_SB_UNDO_SKIP",
    "AXO_SB_UPVOTE",
    "AXO_SB_DOWNVOTE",
    "AXO_JUMP_TO_LIVE_EDGE",
  ]) {
    assert.ok(resolveSrc.includes(cmd), `resolveCommand.js missing ${cmd}`);
  }
});
