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
}

function makeAudioModeEnv(configOverrides = {}) {
  const cfg = Object.assign(
    {
      enableAudioOnlyMode: true,
      audioModeShowClock: true,
      audioModeDropVideoQuality: true,
      clockFormat: "24h",
      clockShowSeconds: false,
    },
    configOverrides,
  );

  const win = new FakeEventTarget();
  win.location = { hash: "#/watch?v=vid12345678", href: "https://www.youtube.com/tv#/watch?v=vid12345678" };
  const doc = new FakeEventTarget();
  doc.body = new FakeElement("body");
  doc.documentElement = new FakeElement("html");
  doc.createElement = (tag) => new FakeElement(tag);
  doc.getElementById = (id) => {
    function find(node) {
      if (node.id === id) return node;
      for (const ch of node.children || []) {
        const hit = find(ch);
        if (hit) return hit;
      }
      return null;
    }
    return find(doc.body);
  };

  const configEmitter = new FakeEventTarget();
  const intervals = new Map();
  let nextTimerId = 0;

  const qualityCalls = [];
  let videoData = { video_id: "vid12345678", title: "Lo-Fi Beats", author: "Chill Channel" };
  let currentQuality = "hd1080";
  const player = {
    getVideoData: () => videoData,
    getPlaybackQuality: () => currentQuality,
    getAvailableQualityLevels: () => ["hd1080", "hd720", "small", "tiny"],
    setPlaybackQualityRange: (minQ, maxQ) => {
      qualityCalls.push([minQ, maxQ]);
    },
  };

  const pcListeners = new Map();
  const playerController = {
    on(eventName, fn) {
      if (!pcListeners.has(eventName)) pcListeners.set(eventName, new Set());
      pcListeners.get(eventName).add(fn);
      return () => pcListeners.get(eventName).delete(fn);
    },
    emit(eventName, payload) {
      const set = pcListeners.get(eventName);
      if (set) for (const fn of Array.from(set)) fn(payload);
    },
    count(eventName) {
      const set = pcListeners.get(eventName);
      return set ? set.size : 0;
    },
  };

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    configRead: (k) => cfg[k],
    configChangeEmitter: configEmitter,
    PlayerController: playerController,
    getCurrentPlayer: () => player,
    formatClock: (d) => {
      const h = d.getHours();
      const m = d.getMinutes();
      return (h < 10 ? "0" + h : String(h)) + ":" + (m < 10 ? "0" + m : String(m));
    },
    setInterval: (fn, ms) => {
      const id = ++nextTimerId;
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
    "AUDIO_MODE_OVERLAY_ID",
    "AUDIO_MODE_HUD_ID",
    "DRIFT_INTERVAL_MS",
    "HUD_POSITIONS",
    "enterAudioMode",
    "exitAudioMode",
    "toggleAudioMode",
    "isAudioModeActive",
    "initAudioMode",
    "destroyAudioMode",
  ]);

  return {
    mod,
    cfg,
    win,
    doc,
    configEmitter,
    intervals,
    player,
    qualityCalls,
    playerController,
    setVideoData: (d) => {
      videoData = d;
    },
    setCurrentQuality: (q) => {
      currentQuality = q;
    },
  };
}

// ============================================================================
// Feature 1: OLED Screen-Off / Audio-Only Mode
// ============================================================================

test("audioMode.js is ES5-safe and mounts pure #000000 overlay with drifting anti-burn-in HUD", () => {
  const src = fs.readFileSync(path.join(ROOT, "mods/features/audioMode.js"), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  assert.doesNotThrow(() => acorn.parse(src, { ecmaVersion: 5 }), "audioMode.js must be ES5-safe");

  const env = makeAudioModeEnv();
  const { mod, doc, intervals, playerController, qualityCalls } = env;

  mod.initAudioMode();
  assert.equal(mod.isAudioModeActive(), false);
  assert.equal(mod.enterAudioMode(), true);
  assert.equal(mod.isAudioModeActive(), true);

  const overlay = doc.getElementById(mod.AUDIO_MODE_OVERLAY_ID);
  assert.ok(overlay, "blackout overlay mounted");
  assert.equal(overlay.style.position, "fixed");
  assert.equal(overlay.style.zIndex, "2147483647");
  assert.equal(overlay.style.background, "#000000");

  const hud = doc.getElementById(mod.AUDIO_MODE_HUD_ID);
  assert.ok(hud, "anti-burn-in HUD mounted");
  assert.equal(hud.style.opacity, "0.22");
  assert.equal(hud.children[1].textContent, "Lo-Fi Beats");
  assert.equal(hud.children[2].textContent, "Chill Channel");
  const initialPos = { top: hud.style.top, left: hud.style.left };

  // Trigger consolidated scheduler heartbeat until 45s drift timer fires -> position changes
  assert.equal(intervals.size, 1, "single consolidated scheduler heartbeat active");
  const heartbeat = Array.from(intervals.values())[0];
  assert.ok(heartbeat, "scheduler heartbeat scheduled");
  const ticksNeeded = Math.ceil(mod.DRIFT_INTERVAL_MS / heartbeat.ms);
  for (let i = 0; i < ticksNeeded; i++) heartbeat.fn();
  assert.notEqual(hud.style.top + "," + hud.style.left, initialPos.top + "," + initialPos.left);

  // PlayerController videoChange updates HUD title & channel dynamically
  env.setVideoData({ video_id: "nextVid99999", title: "Ambient Rain", author: "Sleep Sounds" });
  playerController.emit("videoChange", { videoId: "nextVid99999", player: env.player });
  assert.equal(hud.children[1].textContent, "Ambient Rain");
  assert.equal(hud.children[2].textContent, "Sleep Sounds");

  // Video quality dropped to tiny
  assert.deepEqual(qualityCalls, [["tiny", "tiny"]]);

  // Exit restores previous quality & removes overlay + timers
  assert.equal(mod.exitAudioMode(), true);
  assert.equal(mod.isAudioModeActive(), false);
  assert.equal(doc.getElementById(mod.AUDIO_MODE_OVERLAY_ID), null);
  assert.equal(intervals.size, 0);
  assert.deepEqual(qualityCalls, [
    ["tiny", "tiny"],
    ["hd1080", "hd1080"],
  ]);

  mod.destroyAudioMode();
  assert.equal(playerController.count("videoChange"), 0);
});

test("audioMode.js passes through volume & play/pause keys without waking, and wakes+consumes D-pad/OK keys", () => {
  const env = makeAudioModeEnv();
  const { mod, win } = env;

  mod.initAudioMode();
  mod.enterAudioMode();
  assert.equal(win.count("keydown", true), 1, "capture-phase keydown listener attached");

  // VolumeUp (447), VolumeDown (448), VolumeMute (449), MediaPlayPause (179), MediaPlay (415), MediaPause (19)
  for (const code of [447, 448, 449, 179, 415, 19]) {
    let prevented = false;
    let stopped = false;
    win.emit(
      "keydown",
      {
        keyCode: code,
        preventDefault: () => { prevented = true; },
        stopImmediatePropagation: () => { stopped = true; },
      },
      true,
    );
    assert.equal(mod.isAudioModeActive(), true, "keyCode " + code + " must NOT wake screen");
    assert.equal(prevented, false, "keyCode " + code + " must NOT be prevented");
    assert.equal(stopped, false, "keyCode " + code + " must NOT be stopped");
  }

  // D-pad OK (13) wakes screen and consumes the keypress
  let okPrevented = false;
  let okStopped = false;
  win.emit(
    "keydown",
    {
      keyCode: 13,
      preventDefault: () => { okPrevented = true; },
      stopImmediatePropagation: () => { okStopped = true; },
    },
    true,
  );
  assert.equal(mod.isAudioModeActive(), false, "OK key must wake screen");
  assert.equal(okPrevented, true, "wake key must be prevented");
  assert.equal(okStopped, true, "wake key must stopImmediatePropagation");
  assert.equal(win.count("keydown", true), 0, "keydown listener detached on wake");

  mod.destroyAudioMode();
});

test("audioMode.js wakes cleanly on config disable and destroyAudioMode(), and supports toggleAudioMode shortcut", () => {
  const env = makeAudioModeEnv();
  const { mod, configEmitter, cfg } = env;

  mod.initAudioMode();
  assert.equal(mod.toggleAudioMode(), true);
  assert.equal(mod.isAudioModeActive(), true);

  // Toggling enableAudioOnlyMode OFF wakes cleanly
  cfg.enableAudioOnlyMode = false;
  configEmitter.emit("configChange", { detail: { key: "enableAudioOnlyMode", value: false } });
  assert.equal(mod.isAudioModeActive(), false);
  assert.equal(mod.enterAudioMode(), false, "refuses to enter while disabled");

  // Re-enable, enter, and destroyAudioMode() cleans up everything
  cfg.enableAudioOnlyMode = true;
  assert.equal(mod.enterAudioMode(), true);
  assert.equal(mod.isAudioModeActive(), true);
  mod.destroyAudioMode();
  assert.equal(mod.isAudioModeActive(), false);
  assert.equal(configEmitter.count("configChange"), 0);

  // Verify remoteShortcuts.js exposes and dispatches toggleAudioMode
  const rsCtx = injectRuntimeBuses(chrome47.createContext({
    configRead: (k) => k === "enableAudioOnlyMode",
    configWrite: () => {},
    showToast: () => {},
    showVideoDetailsModal: () => {},
    getCurrentPlayer: () => null,
    getCurrentVideo: () => null,
    getPlayerVideoId: () => null,
    toggleAudioMode: () => { rsCtx.__toggled = true; return true; },
    t: (k) => k,
  }));
  loadEsmIntoContext("mods/platforms/shared/remoteShortcuts/helpers.js", rsCtx, ["isTextInputFocused", "isWatchActive", "resolveVideoDetails", "togglePlayerSubtitles", "refreshFeedAction"]);
  loadEsmIntoContext("mods/platforms/shared/remoteShortcuts/handlers.js", rsCtx, ["executeShortcutAction"]);
  const rs = loadEsmIntoContext("mods/platforms/shared/remoteShortcuts.js", rsCtx, [
    "REMOTE_SHORTCUT_ACTIONS",
    "dispatchShortcutAction",
  ]);
  assert.ok(rs.REMOTE_SHORTCUT_ACTIONS.includes("toggleAudioMode"));
  assert.equal(rs.dispatchShortcutAction("toggleAudioMode"), true);
  assert.equal(rsCtx.__toggled, true);

  // Verify resolveCommand.js handles AXO_TOGGLE_AUDIO_MODE and longPressMenu.js includes audioModeMenuItem
  const rcSrc = fs.readFileSync(path.join(ROOT, "mods/resolveCommand.js"), "utf8");
  assert.ok(rcSrc.includes('case "AXO_TOGGLE_AUDIO_MODE":'));
  const lpSrc = fs.readFileSync(path.join(ROOT, "mods/features/longPressMenu.js"), "utf8");
  assert.ok(lpSrc.includes("AXO_TOGGLE_AUDIO_MODE"));
  assert.ok(lpSrc.includes("audioModeMenuItem"));
});

// ============================================================================
// Feature 2: Samsung Smart Hub Preview Suggestions
// ============================================================================

function makeSmartHubEnv(overrides = {}) {
  const cfg = Object.assign({ enableTizenSmartHubPreview: true }, overrides.cfg || {});
  let nowTs = 1000000;
  const previewCalls = [];
  const fetchCalls = [];
  const dispatchedCommands = [];
  let actionDataCb = null;
  let actionDataUnset = false;
  let appControlData = overrides.appControlData || [];

  const win = new FakeEventTarget();
  win.location = { hash: "#/" };
  win.queuedVideos = overrides.queuedVideos || { videos: [] };
  win.webapis = {
    preview: {
      setPreviewData: (jsonStr, onOk, onErr) => {
        previewCalls.push(JSON.parse(jsonStr));
        if (onOk) onOk();
      },
      setActionDataEventListener: (cb) => {
        actionDataCb = cb;
      },
      unsetActionDataEventListener: () => {
        actionDataUnset = true;
        actionDataCb = null;
      },
    },
  };
  win.tizen = {
    application: {
      getCurrentApplication: () => ({
        getRequestedAppControl: () => ({
          appControl: { data: appControlData },
        }),
      }),
    },
  };

  const pipelineCtx = injectRuntimeBuses(chrome47.createContext({
    configRead: () => true,
    console: { error() {}, warn() {} },
    performance: { now: () => 0 },
  }));
  const pipeline = loadEsmIntoContext("mods/shared/responsePipeline.js", pipelineCtx, [
    "registerNodeVisitor",
    "runSinglePassVisitors",
    "resetPipelineForTests",
  ]);

  const pcListeners = new Map();
  const playerController = {
    on(ev, fn) {
      if (!pcListeners.has(ev)) pcListeners.set(ev, new Set());
      pcListeners.get(ev).add(fn);
      return () => pcListeners.get(ev).delete(fn);
    },
    emit(ev, payload) {
      const set = pcListeners.get(ev);
      if (set) for (const fn of Array.from(set)) fn(payload);
    },
    count(ev) {
      const set = pcListeners.get(ev);
      return set ? set.size : 0;
    },
  };

  const configEmitter = new FakeEventTarget();

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    configRead: (k) => cfg[k],
    configChangeEmitter: configEmitter,
    registerNodeVisitor: pipeline.registerNodeVisitor,
    PlayerController: playerController,
    getCurrentPlayer: () => overrides.player || null,
    getHostBridge: () => ({ getControlBaseUrl: () => "http://127.0.0.1:8090" }),
    dispatchNativeCommand: (cmd) => {
      dispatchedCommands.push(cmd);
      return true;
    },
    fetch: (url, opts) => {
      fetchCalls.push({ url, method: opts && opts.method, body: opts && JSON.parse(opts.body) });
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
    },
    Date: { now: () => nowTs },
    console: { warn() {}, error() {}, log() {} },
  }));

  loadEsmIntoContext("mods/shared/featureDeps.js", ctx);
  loadEsmIntoContext("mods/shared/lockupHelper.js", ctx, []);
  loadEsmIntoContext("mods/platforms/tizen/smartHubExtractor.js", ctx, []);
  loadEsmIntoContext("mods/platforms/tizen/smartHubBridge.js", ctx, []);
  const mod = loadEsmIntoContext("mods/platforms/tizen/smartHubPreview.js", ctx, [
    "MAX_PREVIEW_TILES",
    "PREVIEW_THROTTLE_MS",
    "extractVideoSuggestion",
    "buildSmartHubPreviewPayload",
    "publishSmartHubPreview",
    "parseActionData",
    "handleSmartHubAppControl",
    "getCollectedSuggestions",
    "initTizenSmartHubPreview",
    "destroyTizenSmartHubPreview",
  ]);

  return {
    mod,
    pipeline,
    win,
    previewCalls,
    fetchCalls,
    dispatchedCommands,
    playerController,
    configEmitter,
    advanceNow: (ms) => { nowTs += ms; },
    setAppControlData: (d) => { appControlData = d; },
    getActionDataCb: () => actionDataCb,
    isActionDataUnset: () => actionDataUnset,
  };
}

test("smartHubPreview.js extracts up to 12 deduplicated, ad-free, non-Short tiles in official Samsung Preview schema", () => {
  const src = fs.readFileSync(path.join(ROOT, "mods/platforms/tizen/smartHubPreview.js"), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  assert.doesNotThrow(() => acorn.parse(src, { ecmaVersion: 5 }), "smartHubPreview.js must be ES5-safe");

  const env = makeSmartHubEnv({
    player: {
      getVideoData: () => ({ video_id: "currPlay001", title: "Currently Playing", author: "Live Host" }),
    },
  });
  const { mod, pipeline, previewCalls, fetchCalls } = env;

  mod.initTizenSmartHubPreview();

  const items = [];
  // Add an ad tile (must be skipped)
  items.push({
    tileRenderer: {
      contentId: "adVideo0001",
      style: "TILE_STYLE_YTLR_AD",
      metadata: { tileMetadataRenderer: { title: { simpleText: "Buy Now Ad" } } },
    },
  });
  // Add a Shorts tile (must be skipped)
  items.push({
    tileRenderer: {
      contentId: "shortVid001",
      style: "TILE_STYLE_YTLR_SHORTS",
      onSelectCommand: { reelWatchEndpoint: { videoId: "shortVid001" } },
      metadata: { tileMetadataRenderer: { title: { simpleText: "Quick Short" } } },
    },
  });
  // Add 15 normal videos (including a duplicate) across tileRenderer, videoRenderer, gridVideoRenderer
  for (let i = 1; i <= 15; i++) {
    const id = "vidItem" + String(i).padStart(4, "0");
    if (i % 3 === 1) {
      items.push({
        tileRenderer: {
          contentId: id,
          style: "TILE_STYLE_YTLR_DEFAULT",
          onSelectCommand: { watchEndpoint: { videoId: id } },
          metadata: {
            tileMetadataRenderer: {
              title: { simpleText: "Tile Video " + i },
              lines: [{ lineRenderer: { items: [{ lineItemRenderer: { text: { runs: [{ text: "Channel " + i }] } } }] } }],
            },
          },
        },
      });
    } else if (i % 3 === 2) {
      items.push({
        videoRenderer: {
          videoId: id,
          title: { runs: [{ text: "Video Renderer " + i }] },
          shortBylineText: { runs: [{ text: "Creator " + i }] },
        },
      });
    } else {
      items.push({
        gridVideoRenderer: {
          videoId: id,
          title: { simpleText: "Grid Video " + i },
          ownerText: { simpleText: "Grid Channel " + i },
        },
      });
    }
  }
  // Add duplicate of first video
  items.push({
    videoRenderer: {
      videoId: "vidItem0001",
      title: { simpleText: "Duplicate Video 1" },
    },
  });

  pipeline.runSinglePassVisitors({ contents: { tvBrowseRenderer: { items } } }, { endpoint: "browse" });

  const collected = mod.getCollectedSuggestions();
  assert.equal(collected.length, 12, "capped at 12 deduplicated videos");
  assert.ok(!collected.some((v) => v.videoId === "adVideo0001"), "ads skipped");
  assert.ok(!collected.some((v) => v.videoId === "shortVid001"), "Shorts skipped");

  // Initial push happened on first tile; subsequent push within 10min is throttled
  assert.equal(previewCalls.length, 1, "initial push called setPreviewData");
  const throttled = mod.publishSmartHubPreview();
  assert.equal(throttled.published, false);
  assert.equal(throttled.reason, "throttled");

  // Force push publishes all 12 tiles + Continue Watching section
  const forced = mod.publishSmartHubPreview({ force: true });
  assert.equal(forced.published, true);
  assert.equal(forced.usedWebapis, true);
  assert.equal(forced.postedControl, true);
  assert.equal(previewCalls.length, 2);

  const payload = previewCalls[1];
  assert.equal(payload.sections.length, 2);
  assert.equal(payload.sections[0].title, "Continue Watching");
  assert.equal(payload.sections[0].position, 0);
  assert.equal(payload.sections[0].tiles[0].action_data, JSON.stringify({ videoId: "currPlay001" }));

  const rec = payload.sections[1];
  assert.equal(rec.title, "Recommended");
  assert.equal(rec.position, 1);
  assert.equal(rec.tiles.length, 12);
  assert.equal(rec.tiles[0].image_url, "https://i.ytimg.com/vi/vidItem0001/mqdefault.jpg");
  assert.equal(rec.tiles[0].image_ratio, "16by9");
  assert.equal(rec.tiles[0].is_playable, true);
  assert.equal(rec.tiles[0].position, 0);
  assert.equal(rec.tiles[0].action_data, JSON.stringify({ videoId: "vidItem0001" }));

  // Verify Control Server POST /axotube/preview was invoked
  assert.equal(fetchCalls.length, 2);
  assert.equal(fetchCalls[1].url, "http://127.0.0.1:8090/axotube/preview");
  assert.equal(fetchCalls[1].method, "POST");
  assert.equal(fetchCalls[1].body.sections.length, 2);

  // Advance past 10-minute throttle window -> allows fresh publish
  env.advanceNow(mod.PREVIEW_THROTTLE_MS + 1000);
  const afterWindow = mod.publishSmartHubPreview({
    suggestions: [{ videoId: "freshVid001", title: "Fresh", subtitle: "Sub" }],
  });
  assert.equal(afterWindow.published, true);

  mod.destroyTizenSmartHubPreview();
  assert.equal(env.isActionDataUnset(), true);
});

test("smartHubPreview.js handles appcontrol PAYLOAD deep links, actionData listener, and destroy() cleanup", () => {
  const env = makeSmartHubEnv({
    appControlData: [
      { key: "PAYLOAD", value: [JSON.stringify({ values: JSON.stringify({ videoId: "deepLink001" }) })] },
    ],
  });
  const { mod, win, dispatchedCommands } = env;

  mod.initTizenSmartHubPreview();
  assert.equal(win.location.hash, "#/watch?v=deepLink001");
  assert.deepEqual(JSON.parse(JSON.stringify(dispatchedCommands[0])), { watchEndpoint: { videoId: "deepLink001" } });

  // Runtime appcontrol event navigates to new video
  env.setAppControlData([
    { key: "PAYLOAD", value: [JSON.stringify({ videoId: "deepLink002" })] },
  ]);
  win.emit("appcontrol");
  assert.equal(win.location.hash, "#/watch?v=deepLink002");

  // webapis.preview.setActionDataEventListener callback navigates too
  const cb = env.getActionDataCb();
  assert.equal(typeof cb, "function");
  cb(JSON.stringify({ videoId: "actionEvt03" }));
  assert.equal(win.location.hash, "#/watch?v=actionEvt03");

  // destroy() unregisters listeners cleanly
  mod.destroyTizenSmartHubPreview();
  assert.equal(win.count("appcontrol"), 0);
  assert.equal(env.playerController.count("videoChange"), 0);
  assert.equal(env.configEmitter.count("configChange"), 0);
  assert.equal(env.isActionDataUnset(), true);
});

test("standalone/config.xml includes Smart Hub preview metadata, app-control, and privileges", () => {
  const xml = fs.readFileSync(path.join(ROOT, "standalone/config.xml"), "utf8");
  assert.match(xml, /key="http:\/\/samsung\.com\/tv\/metadata\/use\.preview"\s+value="bg_service"/);
  assert.match(xml, /key="http:\/\/samsung\.com\/tv\/metadata\/previewsupport"\s+value="true"/);
  assert.match(xml, /<tizen:app-control>[\s\S]*http:\/\/tizen\.org\/appcontrol\/operation\/view[\s\S]*<\/tizen:app-control>/);
  assert.ok(xml.includes("http://tizen.org/privilege/application.launch"));
  assert.ok(xml.includes("http://tizen.org/privilege/application.info"));
});

test("smartHubPreview is included in Tizen bundle and tree-shaken out of webOS and Android bundles", () => {
  const tizenBundle = fs.readFileSync(path.join(ROOT, "standalone/userscript/userScript.js"), "utf8");
  const webosBundle = fs.readFileSync(path.join(ROOT, "dist/platforms/webos/userScript.js"), "utf8");
  const androidBundle = fs.readFileSync(path.join(ROOT, "dist/platforms/android/userScript.js"), "utf8");

  assert.ok(tizenBundle.includes("setPreviewData"), "Tizen bundle must include smartHubPreview setPreviewData");
  assert.ok(tizenBundle.includes("setActionDataEventListener"), "Tizen bundle must include smartHubPreview actionData listener");
  assert.ok(tizenBundle.includes("/axotube/preview"), "Tizen bundle must include /axotube/preview push");
  assert.ok(!webosBundle.includes("setPreviewData"), "webOS bundle must tree-shake out smartHubPreview");
  assert.ok(!webosBundle.includes("setActionDataEventListener"), "webOS bundle must tree-shake out actionData listener");
  assert.ok(!webosBundle.includes("/axotube/preview"), "webOS bundle must tree-shake out /axotube/preview");
  assert.ok(!androidBundle.includes("setPreviewData"), "Android bundle must tree-shake out smartHubPreview");
  assert.ok(!androidBundle.includes("setActionDataEventListener"), "Android bundle must tree-shake out actionData listener");
  assert.ok(!androidBundle.includes("/axotube/preview"), "Android bundle must tree-shake out /axotube/preview");
});

// ============================================================================
// Service Endpoint: GET /axotube/preview.json & POST /axotube/preview
// ============================================================================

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

test("service/service.js is Node 4 ES5 compliant and serves GET /axotube/preview.json & POST /axotube/preview", async () => {
  const svcSrc = fs.readFileSync(path.join(ROOT, "service/service.js"), "utf8");
  assert.doesNotThrow(() => acorn.parse(svcSrc, { ecmaVersion: 5 }), "service/service.js must be ES5");

  await portLock.acquire();
  try {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-preview-svc-"));
    const child = spawn(
      process.execPath,
      [
        "-e",
        `global.axotubeDataDir = ${JSON.stringify(tmpDir)}; require(${JSON.stringify(path.join(ROOT, "service/service.js"))});`,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    try {
      // Wait for port 8090 to listen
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
      assert.equal(ready, true, "service control server on 8090 became ready");

      // Initial GET returns empty sections
      const initial = await httpJson("GET", "/axotube/preview.json");
      assert.equal(initial.status, 200);
      assert.deepEqual(initial.json, { sections: [] });

      // Invalid POST returns 400
      const bad = await httpJson("POST", "/axotube/preview", { notSections: true });
      assert.equal(bad.status, 400);
      assert.equal(bad.json.ok, false);

      // Valid POST persists to preview-data.json and returns { ok: true, tileCount }
      const samplePayload = {
        sections: [
          {
            title: "Recommended",
            position: 0,
            tiles: [
              {
                title: "Test Tile",
                subtitle: "Test Channel",
                image_url: "https://i.ytimg.com/vi/abc12345678/mqdefault.jpg",
                image_ratio: "16by9",
                action_data: JSON.stringify({ videoId: "abc12345678" }),
                is_playable: true,
                position: 0,
              },
            ],
          },
        ],
      };
      const posted = await httpJson("POST", "/axotube/preview", samplePayload);
      assert.equal(posted.status, 200);
      assert.deepEqual(posted.json, { ok: true, tileCount: 1 });

      // Verify disk persistence
      const diskPath = path.join(tmpDir, "preview-data.json");
      assert.ok(fs.existsSync(diskPath), "preview-data.json written to axotubeDataDir");
      assert.deepEqual(JSON.parse(fs.readFileSync(diskPath, "utf8")), samplePayload);

      // Subsequent GET returns cached payload
      const cached = await httpJson("GET", "/axotube/preview.json");
      assert.equal(cached.status, 200);
      assert.deepEqual(cached.json, samplePayload);
    } finally {
      child.kill("SIGTERM");
      await new Promise((r) => child.once("exit", r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } finally {
    portLock.release();
  }
});
