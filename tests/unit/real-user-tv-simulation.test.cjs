"use strict";
// Comprehensive end-to-end real-user Samsung Tizen 4 N5470 TV session simulation.
// Loads the real AxoTube modules into a two-level window -> document capture-phase DOM
// with keyDispatcher, configPolicy, ytSelectors, onePressMode, speedUI, ui,
// standaloneDiagnostics, audioMode, pauseOnBlur, videoDetailsModal, sponsorblock,
// tizen/remoteShortcuts, webos/magicRemote, webos/index (+ relaunch, castBlock,
// screensaverFix), and service/proxy + service/service timer cleanup.
const test = require("node:test");
const { injectRuntimeBuses } = require("../support/runtime-buses.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const configPolicy = require(path.join(ROOT, "shared", "configPolicy.js"));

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

function loadModule(rel, ctx, exportNames) {
  const src = stripModuleSyntax(read(rel));
  const retObj = exportNames.map((n) => `${n}: typeof ${n} !== "undefined" ? ${n} : undefined`).join(", ");
  const wrapped = `(function() {\n${src}\nreturn { ${retObj} };\n})()`;
  const exported = vm.runInContext(wrapped, ctx, { filename: rel });
  for (const k of exportNames) {
    if (exported[k] !== undefined) ctx[k] = exported[k];
  }
  return exported;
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

function createFakeTimers() {
  let now = 100000;
  let nextId = 1;
  const timeouts = new Map();
  const intervals = new Map();
  return {
    get now() {
      return now;
    },
    set now(v) {
      now = v;
    },
    advance(ms) {
      now += ms;
      for (const [id, t] of Array.from(timeouts.entries())) {
        if (t.at <= now) {
          timeouts.delete(id);
          t.fn();
        }
      }
      for (const [id, t] of Array.from(intervals.entries())) {
        if (t.at <= now) {
          t.at = now + t.every;
          t.fn();
        }
      }
    },
    activeIntervalCount() {
      return intervals.size;
    },
    activeTimeoutCount() {
      return timeouts.size;
    },
    setTimeout(fn, ms) {
      const id = nextId++;
      timeouts.set(id, { at: now + (ms || 0), fn });
      return id;
    },
    clearTimeout(id) {
      timeouts.delete(id);
    },
    setInterval(fn, ms) {
      const id = nextId++;
      intervals.set(id, { at: now + (ms || 0), every: ms || 0, fn });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
  };
}

function createSimpleNode(tag, props) {
  const children = [];
  const classes = new Set((props && props.classes) || []);
  const attrs = Object.assign({}, (props && props.attrs) || {});
  return Object.assign(
    {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      style: {},
      children,
      parentNode: null,
      textContent: "",
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        contains(c) { return classes.has(c); },
        toggle(c, force) {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c);
            else classes.add(c);
          } else if (force) classes.add(c);
          else classes.delete(c);
        },
      },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
      setAttribute(k, v) { attrs[k] = String(v); },
      appendChild(el) {
        el.parentNode = this;
        children.push(el);
        return el;
      },
      removeChild(el) {
        const i = children.indexOf(el);
        if (i !== -1) children.splice(i, 1);
        el.parentNode = null;
        return el;
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      addEventListener() {},
      removeEventListener() {},
    },
    props || {},
  );
}

// ── Scenario 1: Boot & v2 -> v3 Upgrade ──────────────────────────────────────
test("Scenario 1: Boot & v2->v3 Upgrade auto-migrates old 1.54.4 colliding color-key config to v3 ('none') and persists", () => {
  const oldV2Envelope = {
    version: 2,
    updatedAt: "2026-11-01T00:00:00.000Z",
    data: {
      remoteKeyRed: "toggleSponsorBlock",
      remoteKeyGreen: "toggle2xSpeed",
      remoteKeyYellow: "openVideoDetails",
      remoteKeyBlue: "toggleForceEnglishSubtitles",
      enableOnePressMode: true,
      enablePauseOnBlur: true,
    },
  };

  // Run real shared/configPolicy.js migration
  const migrated = configPolicy.migrateConfigData(oldV2Envelope);
  assert.equal(migrated.migrated, true, "v2 envelope triggers migration");
  assert.equal(migrated.version, configPolicy.getConfigVersion());
  assert.ok(migrated.version >= 3, "migrated version must be >= 3");
  assert.equal(migrated.data.remoteKeyRed, "none", "Red remapped default cleared to 'none'");
  assert.equal(migrated.data.remoteKeyGreen, "none", "Green remapped default cleared to 'none'");
  assert.equal(migrated.data.remoteKeyYellow, "none", "Yellow remapped default cleared to 'none'");
  assert.equal(migrated.data.remoteKeyBlue, "none", "Blue remapped default cleared to 'none'");
  assert.equal(migrated.data.enableOnePressMode, true, "non-colliding user flags preserved");

  // Verify persistence in a realistic localStorage boot through configPolicy
  const store = { [configPolicy.STORAGE_KEY]: JSON.stringify(oldV2Envelope) };
  const loaded = JSON.parse(store[configPolicy.STORAGE_KEY]);
  const upgraded = configPolicy.migrateConfigData(loaded);
  store[configPolicy.STORAGE_KEY] = JSON.stringify({
    version: upgraded.version,
    updatedAt: upgraded.updatedAt,
    data: upgraded.data,
  });
  const reRead = JSON.parse(store[configPolicy.STORAGE_KEY]);
  assert.equal(reRead.version, configPolicy.getConfigVersion());
  assert.equal(reRead.data.remoteKeyGreen, "none");
  assert.equal(reRead.data.remoteKeyBlue, "none");
});

// ── Scenarios 2, 3, 4, 5, 6, 7: Full Real-User Tizen 4 N5470 TV Session ─────
test("Scenarios 2-7: Full Samsung Tizen 4 N5470 user session (Home preview -> Search -> Watch -> Three-Dots Speed -> Audio Mode -> Modal & SB Undo)", () => {
  const timers = createFakeTimers();
  const win = createTrackedTarget("window");
  const doc = createTrackedTarget("document");
  const emitter = createTrackedTarget("configChangeEmitter");
  const actions = [];
  const nativeCommands = [];

  const body = createSimpleNode("body");
  const head = createSimpleNode("head");

  // Active DOM state switches between Home (with inline preview), Search, and Watch
  let currentMode = "home"; // "home" | "search" | "watch"
  let openPopup = false;

  const previewVideo = createSimpleNode("video", {
    paused: false,
    ended: false,
    playbackRate: 1,
    currentTime: 8,
    duration: 45,
    play() { this.paused = false; },
    pause() { this.paused = true; },
  });
  const inlinePreview = createSimpleNode("ytlr-inline-preview-player", {
    id: "inline-preview-player",
    classes: ["zylon-focus"],
    querySelector(sel) {
      if (sel === "video" || sel === ".zylon-focus") return previewVideo;
      return null;
    },
  });
  inlinePreview.appendChild(previewVideo);

  const watchVideo = createSimpleNode("video", {
    paused: false,
    ended: false,
    playbackRate: 1,
    currentTime: 42,
    duration: 600,
    play() { this.paused = false; actions.push("video:play"); },
    pause() { this.paused = true; actions.push("video:pause"); },
  });
  const watchPageEl = createSimpleNode("ytlr-watch-page", {
    querySelector(sel) { return sel === "video" ? watchVideo : null; },
  });
  const popupContainerEl = createSimpleNode("ytlr-popup-container");

  win.location = {
    hash: "#/",
    href: "http://127.0.0.1:8081/tv#/",
    port: "8081",
    hostname: "127.0.0.1",
    protocol: "http:",
    assign(u) { actions.push("navigate:" + u); },
  };
  win.navigator = {
    userAgent:
      "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.3 (KHTML, like Gecko) SamsungBrowser/2.1 TV Safari/537.3",
  };
  win._yttv = {};
  win.document = doc;
  win.getComputedStyle = (el) => {
    if (el === popupContainerEl) {
      return { display: openPopup ? "block" : "none", visibility: openPopup ? "visible" : "hidden", opacity: openPopup ? "1" : "0" };
    }
    if (el === inlinePreview) {
      return { display: currentMode === "home" ? "block" : "none", visibility: currentMode === "home" ? "visible" : "hidden", opacity: currentMode === "home" ? "1" : "0" };
    }
    return { display: "block", visibility: "visible", opacity: "1" };
  };

  doc.readyState = "complete";
  doc.body = body;
  doc.head = head;
  doc.hidden = false;
  doc.activeElement = null;
  doc.createElement = (tag) => createSimpleNode(tag);
  doc.getElementById = (id) => {
    for (const child of body.children) {
      if (child.id === id) return child;
    }
    return null;
  };
  doc.querySelector = (sel) => {
    if (currentMode === "home") {
      if (sel.includes("inline-preview-player")) return inlinePreview;
      if (sel === "video") return previewVideo;
    }
    if (currentMode === "watch") {
      if (sel.includes("ytlr-watch-page")) return watchPageEl;
      if (sel === "video") return watchVideo;
    }
    if (openPopup && sel.includes("ytlr-popup-container")) return popupContainerEl;
    return null;
  };
  doc.querySelectorAll = (sel) => {
    if (currentMode === "home" && sel.includes("inline-preview-player")) return [inlinePreview];
    if (openPopup && sel.includes("ytlr-popup-container")) return [popupContainerEl];
    return [];
  };

  const cfg = configPolicy.migrateConfigData({
    version: 2,
    data: {
      remoteKeyRed: "toggleSponsorBlock",
      remoteKeyGreen: "toggle2xSpeed",
      remoteKeyYellow: "openVideoDetails",
      remoteKeyBlue: "toggleForceEnglishSubtitles",
      enableOnePressMode: true,
      enablePauseOnBlur: true,
      enableAutoResumeOnMenuClose: true,
      enableAudioOnlyMode: true,
      audioModeShowClock: true,
      audioModeDropVideoQuality: false,
      videoSpeed: 1,
      speedSettingsIncrement: 0.25,
    },
  }).data;

  let undoWallActive = false;
  const activeVideo = () => (currentMode === "watch" ? watchVideo : previewVideo);
  const activePlayer = () => ({
    setPlaybackRate(r) { activeVideo().playbackRate = r; },
    pauseVideo() { activeVideo().pause(); },
    playVideo() { activeVideo().play(); },
    getVideoData() { return { video_id: "dQw4w9WgXcQ", title: "Demo Track", author: "AxoChannel" }; },
  });

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    location: win.location,
    navigator: win.navigator,
    console,
    css: "",
    AXOTUBE_VERSION: "1.52.0",
    t: (k) => k,
    Date: Object.assign(function FakeDate(v) { return new Date(v === undefined ? timers.now : v); }, { now: () => timers.now }),
    setTimeout: (fn, ms) => timers.setTimeout(fn, ms),
    clearTimeout: (id) => timers.clearTimeout(id),
    setInterval: (fn, ms) => timers.setInterval(fn, ms),
    clearInterval: (id) => timers.clearInterval(id),
    configRead: (k) => cfg[k],
    configWrite: (k, v) => { cfg[k] = v; },
    configChangeEmitter: emitter,
    getCurrentVideo: () => activeVideo(),
    getCurrentPlayer: () => activePlayer(),
    watchVideo: () => {},
    PlayerController: {
      on() { return () => {}; },
      notifyOverlayState() {},
    },
    formatClock: () => "14:52",
    isWithinUndoWallWindow: () => undoWallActive,
    updateStyle() {},
    showToast(title, msg) { actions.push("toast:" + title + ":" + (msg || "")); },
    modernUI() { actions.push("ui:settings"); },
    showModal(title, _content, id) { actions.push("modal:" + (id || title)); },
    OverlayPanelHeaderRenderer: (a, b, c) => ({ a, b, c }),
    overlayPanelItemListRenderer: (items, idx) => ({ items, idx }),
    buttonItem: (a, b, c) => ({ a, b, c }),
    resolveCommand(cmd) { nativeCommands.push(cmd); },
    dispatchNativeCommand(cmd) {
      nativeCommands.push(cmd);
      ctx.handleOverlayCommand(cmd);
    },
    patchResolveCommand() {},
    pipToFullscreen() {},
    getCommandExecutor: () => null,
    watchNativeResolverPatches() {},
    isReducedMotion: () => false,
    isLowMemory: () => false,
    debugLogsOn: () => false,
    deArrowTitleFor: () => null,
    getDeArrowData: () => null,
    getOriginalTile: () => null,
    formatDislikeCount: (n) => String(n),
    getCachedVoteData: () => ({ likes: 120, dislikes: 4 }),
    fetchVoteData: () => Promise.resolve(null),
    getCachedSponsorBlockSegments: () => [],
    fetchSponsorBlockSegments: () => Promise.resolve([]),
    dispatchShortcutAction(action) { actions.push("shortcut:" + action); },
    isTextInputFocused: () => !!(doc.activeElement && doc.activeElement.tagName === "INPUT"),
  }));
  ctx.window = win;

  // Load real modules in isolated module closures sharing the same window/document
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx, { filename: "ytSelectors.js" });
  vm.runInContext(stripModuleSyntax(read("mods/shared/diagTelemetry.js")), ctx, { filename: "diagTelemetry.js" });
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx, { filename: "keyDispatcher.js" });
  loadModule("mods/features/overlayState.js", ctx, ["isOverlayOpenCommand", "isOverlayCloseCommand"]);
  loadModule("mods/features/pauseOnBlur.js", ctx, ["initPauseOnBlur", "destroyPauseOnBlur", "handleOverlayCommand", "markOverlayTransition", "getPauseOnBlurState"]);
  vm.runInContext(stripModuleSyntax(read("mods/shared/featureDeps.js")), ctx, { filename: "featureDeps.js" });
  vm.runInContext(stripModuleSyntax(read("mods/features/audioMode/platform.js")) + "\n" + stripModuleSyntax(read("mods/features/audioMode/overlay.js")), ctx);
  loadModule("mods/features/audioMode.js", ctx, ["initAudioMode", "destroyAudioMode", "enterAudioMode", "exitAudioMode", "isAudioModeActive"]);
  vm.runInContext(stripModuleSyntax(read("mods/core/runtimeState.js")), ctx);
  loadModule("mods/features/onePressMode.js", ctx, ["initOnePressMode", "destroyOnePressMode"]);
  loadModule("mods/ui/speedUI.js", ctx, ["initSpeedUI", "speedSettings", "destroySpeedUI"]);
  loadModule("mods/shared/styleManager.js", ctx, ["setStyle", "removeStyle", "hasStyle", "clearAllStyles"]);
  loadModule("mods/ui/ui.js", ctx, ["initUI", "destroyUI"]);
  ctx.initOnePressMode();
  ctx.initSpeedUI();
  ctx.initUI();
  loadModule("mods/features/standaloneDiagnostics.js", ctx, ["initStandaloneDiagnostics", "destroyStandaloneDiagnostics"]);
  loadModule("mods/features/videoDetailsModal.js", ctx, ["showVideoDetailsModal"]);
  loadModule("mods/platforms/tizen/remoteShortcuts.js", ctx, ["initTizenRemoteShortcuts", "destroyTizenRemoteShortcuts"]);
  loadModule("mods/platforms/webos/magicRemote.js", ctx, ["initWebOSMagicRemote", "destroyWebOSMagicRemote"]);

  ctx.initPauseOnBlur();
  ctx.initAudioMode({
    window: win,
    document: doc,
    setInterval: (fn, ms) => timers.setInterval(fn, ms),
    clearInterval: (id) => timers.clearInterval(id),
  });
  ctx.initTizenRemoteShortcuts({ window: win, document: doc });

  // ── Scenario 2: Home Screen with Playing Inline Preview ────────────────────
  currentMode = "home";
  win.location.hash = "#/";
  actions.length = 0;

  // Hold OK (13) for 800ms on Home inline preview -> onePressMode MUST NOT fire 2x
  const homeOkDown = dispatchChain([win, doc], { type: "keydown", keyCode: 13, target: inlinePreview });
  assert.equal(homeOkDown.defaultPrevented, false, "Home Hold-OK must flow cleanly to native menu");
  assert.equal(homeOkDown.immediatePropagationStopped, false);
  timers.advance(800);
  assert.equal(previewVideo.playbackRate, 1, "onePressMode must NOT engage 2x on Home inline preview");
  dispatchChain([win, doc], { type: "keyup", keyCode: 13, target: inlinePreview });

  // Green (404) opens AxoTube Settings on Home
  dispatchChain([win, doc], { type: "keydown", keyCode: 404 });
  assert.ok(actions.includes("ui:settings"), "Green opens AxoTube Settings on Home");

  // Blue (406) does NOT pop Speed Panel on Home
  actions.length = 0;
  dispatchChain([win, doc], { type: "keydown", keyCode: 406 });
  assert.ok(!actions.includes("modal:axo-speed"), "Blue must NOT pop Speed Panel on Home");

  // ── Scenario 3: Search Text Input ──────────────────────────────────────────
  currentMode = "search";
  win.location.hash = "#/search";
  const searchInput = createSimpleNode("input");
  doc.activeElement = searchInput;
  actions.length = 0;

  // Temporarily mount webOS magicRemote with a custom Red mapping to verify it also skips text inputs
  cfg.remoteKeyRed = "toggleSponsorBlock";
  ctx.initWebOSMagicRemote({ window: win, document: doc });

  for (const code of [13, 403, 404, 405, 406]) {
    const ev = dispatchChain([win, doc], { type: "keydown", keyCode: code, target: searchInput });
    assert.equal(ev.immediatePropagationStopped, false, `Key ${code} must not be swallowed in Search input`);
  }
  assert.deepEqual(actions, [], "No shortcuts or UI actions may fire while Search input is focused");

  ctx.destroyWebOSMagicRemote();
  cfg.remoteKeyRed = "none";
  doc.activeElement = null;

  // ── Scenario 4: Watch Page Fluid Playback ──────────────────────────────────
  currentMode = "watch";
  win.location.hash = "#/watch?v=dQw4w9WgXcQ";
  watchVideo.paused = false;
  watchVideo.playbackRate = 1;
  actions.length = 0;

  // Short OK tap (<650ms) toggles play/pause
  dispatchChain([win, doc], { type: "keydown", keyCode: 13 });
  timers.advance(120);
  dispatchChain([win, doc], { type: "keyup", keyCode: 13 });
  assert.equal(watchVideo.paused, true, "Short OK tap pauses playing video");
  watchVideo.paused = false;

  // Hold-OK (>=650ms) engages 2x speed, keyup cleanly restores 1x
  timers.advance(500);
  dispatchChain([win, doc], { type: "keydown", keyCode: 13 });
  timers.advance(700);
  assert.equal(watchVideo.playbackRate, 2, "Hold-OK >=650ms engages 2x speed");
  dispatchChain([win, doc], { type: "keyup", keyCode: 13 });
  assert.equal(watchVideo.playbackRate, 1, "keyup cleanly restores 1x speed");

  // Hold-OK then blur cleanly restores 1x (never stuck in 2x!)
  timers.advance(500);
  dispatchChain([win, doc], { type: "keydown", keyCode: 13 });
  timers.advance(700);
  assert.equal(watchVideo.playbackRate, 2);
  for (const fn of (win.__bubble.blur || []).slice()) fn();
  assert.equal(watchVideo.playbackRate, 1, "blur cleanly restores 1x speed");
  assert.equal(watchVideo.paused, true, "pauseOnBlur pauses playback on window blur");
  watchVideo.paused = false;

  // Hold-OK then hashchange cleanly restores 1x (never stuck in 2x!)
  timers.advance(500);
  dispatchChain([win, doc], { type: "keydown", keyCode: 13 });
  timers.advance(700);
  assert.equal(watchVideo.playbackRate, 2);
  for (const fn of (win.__bubble.hashchange || []).slice()) fn();
  assert.equal(watchVideo.playbackRate, 1, "hashchange cleanly restores 1x speed");

  // ── Scenario 5: Three-Dots -> Speed Panel Transition ───────────────────────
  actions.length = 0;
  nativeCommands.length = 0;
  watchVideo.paused = false;

  // Simulate Three-Dots menu opening (pauseOnBlur pauses playback)
  openPopup = true;
  ctx.handleOverlayCommand({ openPopupAction: { popupType: "OVERLAY_PANEL" } });
  assert.equal(ctx.getPauseOnBlurState().pausedByAxoTube, true, "pauseOnBlur records pause on Three-Dots open");
  assert.equal(watchVideo.paused, true);

  // Open Speed Panel from Three-Dots (fromPlaybackSettings: true)
  ctx.speedSettings({ fromPlaybackSettings: true });
  assert.ok(
    nativeCommands.some((c) => c && c.signalAction && c.signalAction.signal === "POPUP_BACK"),
    "Three-Dots -> Speed Panel dispatches POPUP_BACK",
  );
  // Advance past 60ms modal open delay and 200ms resume check - pauseOnBlur must NOT prematurely auto-resume
  timers.advance(250);
  assert.ok(actions.includes("modal:axo-speed"), "Speed Panel opens after 60ms transition delay");
  assert.equal(watchVideo.paused, true, "pauseOnBlur must NOT prematurely auto-resume during Three-Dots -> Speed transition");
  openPopup = false;
  watchVideo.paused = false;

  // ── Scenario 6: OLED Audio Mode Isolation ──────────────────────────────────
  actions.length = 0;
  assert.equal(ctx.enterAudioMode({
    window: win,
    document: doc,
    setInterval: (fn, ms) => timers.setInterval(fn, ms),
    clearInterval: (id) => timers.clearInterval(id),
  }), true);
  assert.equal(ctx.isAudioModeActive(), true);
  assert.ok(timers.activeIntervalCount() >= 2, "Audio Mode HUD starts drift + clock intervals");

  // Pressing Green (404) wakes Audio Mode and is consumed (does NOT open Settings!)
  const wakeDown = dispatchChain([win, doc], { type: "keydown", keyCode: 404 });
  assert.equal(wakeDown.immediatePropagationStopped, true, "Audio Mode (priority 20) consumes wake keydown");
  assert.equal(ctx.isAudioModeActive(), false, "Audio Mode exits cleanly on wake key");
  assert.ok(!actions.includes("ui:settings"), "Wake Green key must NOT leak to ui.js Settings");
  assert.equal(timers.activeIntervalCount(), 0, "Exiting Audio Mode clears all HUD intervals");

  // Matching wake keyup (404) is swallowed
  const wakeUp = dispatchChain([win, doc], { type: "keyup", keyCode: 404 });
  assert.equal(wakeUp.immediatePropagationStopped, true, "Audio Mode swallows matching wake keyup");

  // ── Scenario 7: Video Details Modal & SponsorBlock Undo ────────────────────
  // 7a. Video Details Modal (MODAL = 10) intercepts Back without leaking to pauseOnBlur
  let pauseBlurSawBack = false;
  const unregBlurProbe = ctx.registerKeyHandler({
    id: "pauseBlurProbe",
    priority: ctx.KEY_PRIORITIES.OVERLAY_UI,
    window: win,
    document: doc,
    handler: () => { pauseBlurSawBack = true; },
  });
  ctx.showVideoDetailsModal({ videoId: "dQw4w9WgXcQ", title: "Demo Track" }, { window: win, dispatchNativeCommand: () => true });
  const modalBack = dispatchChain([win, doc], { type: "keydown", keyCode: 27 });
  assert.equal(modalBack.defaultPrevented, true);
  assert.equal(modalBack.immediatePropagationStopped, true);
  assert.equal(pauseBlurSawBack, false, "Video Details Modal Back must not leak to pauseOnBlur");
  unregBlurProbe();

  // 7b. SponsorBlock Undo yields cleanly from onePressMode (Left key 37)
  undoWallActive = true;
  ctx.setSponsorBlock({
    lastSkippedSegment: { uuid: "u1", startTime: 20, endTime: 40, skippedAt: timers.now },
  });
  watchVideo.currentTime = 42;
  const undoLeft = dispatchChain([win, doc], { type: "keydown", keyCode: 37 });
  assert.equal(undoLeft.immediatePropagationStopped, false, "onePressMode yields Left (37) when SponsorBlock Undo window is active");
  assert.equal(watchVideo.currentTime, 42, "onePressMode does not seek during SponsorBlock Undo window");
  undoWallActive = false;
  ctx.setSponsorBlock(null);

  // Cleanup shared session
  ctx.destroyAudioMode();
  ctx.destroyOnePressMode();
  ctx.destroySpeedUI();
  ctx.destroyUI();
  ctx.destroyPauseOnBlur();
  ctx.destroyStandaloneDiagnostics();
  ctx.destroyTizenRemoteShortcuts();
  ctx.clearAllKeyHandlers();
});

// ── Scenario 8: Full Teardown & Zero-Leak Re-Init (Client + webOS + Service) ─
test("Scenario 8: Full Teardown & Zero-Leak Re-Init clears all listeners and intervals across client, webOS platform, and service", () => {
  // 8A. audioMode interval & listener teardown + re-init
  {
    const timers = createFakeTimers();
    const win = createTrackedTarget("window");
    win.location = { hash: "#/watch?v=teardown1" };
    const doc = createTrackedTarget("document");
    doc.body = createSimpleNode("body");
    doc.createElement = (tag) => createSimpleNode(tag);
    doc.getElementById = () => null;
    const emitter = createTrackedTarget("configChangeEmitter");

    const ctx = injectRuntimeBuses(chrome47.createContext({
      window: win,
      document: doc,
      console,
      configRead: (k) => (k === "enableAudioOnlyMode" || k === "audioModeShowClock"),
      configChangeEmitter: emitter,
      getCurrentPlayer: () => null,
      PlayerController: null,
      formatClock: () => "12:00",
      showToast: () => {},
      setInterval: (fn, ms) => timers.setInterval(fn, ms),
      clearInterval: (id) => timers.clearInterval(id),
    }));
    ctx.window = win;
    vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
    vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
    vm.runInContext(stripModuleSyntax(read("mods/shared/featureDeps.js")), ctx);
    vm.runInContext(stripModuleSyntax(read("mods/features/audioMode/platform.js")) + "\n" + stripModuleSyntax(read("mods/features/audioMode/overlay.js")) + "\n" + stripModuleSyntax(read("mods/features/audioMode.js")), ctx);

    const deps = {
      window: win,
      document: doc,
      setInterval: (fn, ms) => timers.setInterval(fn, ms),
      clearInterval: (id) => timers.clearInterval(id),
    };
    ctx.initAudioMode(deps);
    ctx.enterAudioMode(deps);
    assert.equal(timers.activeIntervalCount(), 2, "audioMode starts 2 HUD intervals");
    ctx.destroyAudioMode();
    assert.equal(timers.activeIntervalCount(), 0, "destroyAudioMode clears all intervals");
    assert.equal(win.totalListeners(), 0, "destroyAudioMode leaves 0 window listeners");
    assert.equal(emitter.totalListeners(), 0, "destroyAudioMode leaves 0 config listeners");

    // Re-init -> enter -> exit -> destroy cycle
    ctx.initAudioMode(deps);
    ctx.enterAudioMode(deps);
    assert.equal(timers.activeIntervalCount(), 2);
    ctx.exitAudioMode(deps);
    assert.equal(timers.activeIntervalCount(), 0, "exitAudioMode clears all intervals");
    ctx.destroyAudioMode();
    assert.equal(win.totalListeners(), 0);
  }

  // 8B. webOS platform (index + relaunch + castBlock + screensaverFix + magicRemote + lunaBridge)
  {
    const timers = createFakeTimers();
    const win = createTrackedTarget("window");
    const doc = createTrackedTarget("document");
    const origFetch = function origFetch() { return Promise.resolve({ ok: true }); };
    win.fetch = origFetch;
    win.innerWidth = 1920;
    win.innerHeight = 1080;
    win.webOSSystem = { isSimulated: false };
    win.navigator = { userAgent: "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36" };
    win.setInterval = (fn, ms) => timers.setInterval(fn, ms);
    win.setTimeout = (fn, ms) => timers.setTimeout(fn, ms);
    doc.body = createSimpleNode("body");
    doc.querySelector = () => null;
    doc.getElementById = () => null;

    const ctx = injectRuntimeBuses(chrome47.createContext({
      window: win,
      document: doc,
      navigator: win.navigator,
      console,
      debugLogsOn: () => false,
      isWebOS: () => true,
      getWebOSVersion: () => 25,
      extractLaunchParams: () => null,
      hasLaunchTarget: () => false,
      handleWebOSLaunch: () => {},
      configRead: () => false,
      configWrite: () => {},
      registerHostHooks: () => () => {},
      showToast: () => {},
      getCurrentVideo: () => null,
      PlayerController: null,
      dispatchShortcutAction: () => {},
      isTextInputFocused: () => false,
      setTimeout: (fn, ms) => timers.setTimeout(fn, ms),
      clearTimeout: (id) => timers.clearTimeout(id),
      setInterval: (fn, ms) => timers.setInterval(fn, ms),
      clearInterval: (id) => timers.clearInterval(id),
    }));
    ctx.window = win;
    vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx, { filename: "ytSelectors.js" });
    vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx, { filename: "keyDispatcher.js" });
    loadModule("mods/platforms/webos/relaunch.js", ctx, ["initWebOSRelaunch", "destroyWebOSRelaunch"]);
    loadModule("mods/platforms/webos/castBlock.js", ctx, ["initWebOSCastBlock", "destroyWebOSCastBlock", "isWebOSSimulator"]);
    loadModule("mods/platforms/webos/screensaverFix.js", ctx, ["initWebOSScreensaverFix", "destroyWebOSScreensaverFix"]);
    loadModule("mods/platforms/webos/magicRemote.js", ctx, ["initWebOSMagicRemote", "destroyWebOSMagicRemote"]);
    loadModule("mods/platforms/webos/lunaBridge.js", ctx, ["initWebOSLunaBridge", "destroyWebOSLunaBridge", "getWebOSHardwareProfile", "showLunaToast"]);
    loadModule("mods/platforms/webos/index.js", ctx, ["init", "destroy", "destroyWebOSPlatform"]);

    const preCastFetch = win.fetch;
    assert.equal(ctx.init(), true, "webos platform initializes");
    assert.ok(win.fetch !== preCastFetch && win.fetch.__axoCastBlocked === true, "castBlock wrapped window.fetch");
    assert.ok(doc.listenerCount("webOSRelaunch") === 1, "relaunch attached document listener");
    assert.ok(win.totalListeners() > 0 && doc.totalListeners() > 0, "webos listeners active");

    assert.equal(ctx.destroyWebOSPlatform(), true, "destroyWebOSPlatform succeeds");
    assert.equal(win.fetch, preCastFetch, "destroyWebOSCastBlock restored original window.fetch");
    assert.equal(doc.listenerCount("webOSRelaunch"), 0, "destroyWebOSRelaunch removed listener");
    assert.equal(win.totalListeners(), 0, "destroyWebOSPlatform leaves 0 window listeners");
    assert.equal(doc.totalListeners(), 0, "destroyWebOSPlatform leaves 0 document listeners");
    assert.equal(timers.activeIntervalCount(), 0, "destroyWebOSPlatform leaves 0 intervals");

    // Re-init -> destroy cycle
    assert.equal(ctx.init(), true);
    assert.equal(ctx.destroyWebOSPlatform(), true);
    assert.equal(win.fetch, preCastFetch);
    assert.equal(win.totalListeners(), 0);
    assert.equal(doc.totalListeners(), 0);
  }

  // 8C. service/proxy.js & service/service.js timer cleanup on stop()
  {
    const proxySrc = read("service/proxy.js");
    const serviceSrc = read("service/service.js");

    // Verify no bare unstored setInterval() calls exist in service/proxy.js or service/service.js
    assert.ok(!/^\s*setInterval\s*\(/m.test(proxySrc), "service/proxy.js must store every setInterval handle");
    assert.ok(!/^\s*setInterval\s*\(/m.test(serviceSrc), "service/service.js must store every setInterval handle");
    assert.ok(proxySrc.includes("clearInterval(bundleCheckTimer)"), "service/proxy.js clears bundleCheckTimer");
    assert.ok(proxySrc.includes("clearTimeout(bundleRetryTimer)"), "service/proxy.js clears bundleRetryTimer");
    assert.ok(proxySrc.includes('process.once("SIGTERM"') && proxySrc.includes('process.once("SIGINT"') && proxySrc.includes('process.once("exit"'), "service/proxy.js wires shutdown hooks");
    assert.ok(serviceSrc.includes("clearInterval(appContextTimer)"), "service/service.js clears appContextTimer");
    assert.ok(serviceSrc.includes("clearInterval(wakeTimer)"), "service/service.js clears wakeTimer");
    assert.ok(serviceSrc.includes("clearTimeout(castRestartTimer)"), "service/service.js clears castRestartTimer");
    assert.ok(serviceSrc.includes('process.once("SIGTERM"') && serviceSrc.includes('process.once("SIGINT"') && serviceSrc.includes('process.once("exit"'), "service/service.js wires shutdown hooks");

    // Execute service/service.js in an isolated VM with spy setInterval/clearInterval to prove 0 leaked handles on stop()
    const createdIntervals = new Set();
    const createdTimeouts = new Set();
    let nextTimerId = 1;
    const procListeners = {};
    const fakeProcess = {
      once(ev, fn) {
        if (!procListeners[ev]) procListeners[ev] = [];
        procListeners[ev].push(fn);
      },
      removeListener(ev, fn) {
        if (!procListeners[ev]) return;
        const i = procListeners[ev].indexOf(fn);
        if (i !== -1) procListeners[ev].splice(i, 1);
      },
    };
    const fakeApp = {
      use() {},
      get() {},
      post() {},
      all() {},
      listen(_port, cb) {
        if (typeof cb === "function") cb();
        return {
          on() {},
          close(done) { if (typeof done === "function") done(); },
        };
      },
    };
    const fakeRouter = () => fakeApp;
    fakeRouter.json = () => () => {};
    fakeRouter.cors = () => () => {};
    let dialStopped = false;
    const mod = { exports: {} };
    const fakeRequire = (id) => {
      if (id === "./node4-compat.js") return {};
      if (id === "./dialServer.js") {
        return {
          parseFormBody: () => ({}),
          createDialServer: () => ({
            startSsdp: () => {},
            stopSsdp: () => { dialStopped = true; },
            handleHttpRequest: () => false,
            getYouTubeApp: () => ({ state: "stopped", pid: null, additionalData: {} }),
          }),
        };
      }
      if (id === "./httpRouter.js") return fakeRouter;
      if (id === "fs") return { accessSync() {} };
      if (id === "os") return { tmpdir: () => "/tmp" };
      if (id === "crypto") return require("node:crypto");
      if (id === "./webConfigPage.js") return { webConfigPage: "<html></html>" };
      if (id === "./launchSettings.js") return { read: () => ({ debugger: false }), setDebugger: () => true };
      if (id === "./diagnostics.js") return { record() {}, setServiceVersion() {} };
      if (id === "./routes/auth.js") {
        return {
          newToken: () => "tok",
          mountAuthRoutes: () => ({ requireApiAuth: (_r, _s, n) => n() }),
          isLoopback: () => true,
          safeTokenEqual: () => true,
        };
      }
      if (id === "./routes/config.js") {
        return {
          createConfigStore: () => ({ getAuthToken: () => "tok" }),
          mountConfigRoutes() {},
          sanitizeConfig: (x) => x,
          migrateStoredConfig: (x) => x,
        };
      }
      if (id === "./routes/diagnostics.js") return { mountControlDiagnosticsRoutes() {} };
      if (id === "./routes/qr.js") return { mountQrRoutes() {} };
      if (id === "./routes/commands.js") return require(path.join(ROOT, "service", "routes", "commands.js"));
      if (id === "./devAccess.js") return { shared: { mount() {}, status: () => ({ state: "off" }) }, isResultRequest: () => false };
      if (id === "../package.json") return require(path.join(ROOT, "package.json"));
      if (id === "./shared/httpUtils.cjs") return require(path.join(ROOT, "service", "shared", "httpUtils.cjs"));
      if (id === "./routes/preview.js") {
        return {
          createPreviewStore: () => ({}),
          mountPreviewRoutes() {},
          validatePreviewPayload: () => true,
          loadPreviewStore: () => ({}),
        };
      }
      throw new Error("Unexpected require: " + id);
    };

    const sCtx = vm.createContext({
      require: fakeRequire,
      module: mod,
      exports: mod.exports,
      __dirname: path.join(ROOT, "service"),
      global: {},
      process: fakeProcess,
      console: { log() {}, warn() {}, error() {} },
      Buffer,
      Date,
      setInterval: () => {
        const id = { _id: nextTimerId++, unref() {} };
        createdIntervals.add(id);
        return id;
      },
      clearInterval: (id) => createdIntervals.delete(id),
      setTimeout: (fn) => {
        const id = { _id: nextTimerId++, fn, unref() {} };
        createdTimeouts.add(id);
        return id;
      },
      clearTimeout: (id) => createdTimeouts.delete(id),
    });
    vm.runInContext(serviceSrc, sCtx, { filename: "service/service.js" });
    for (const t of Array.from(createdTimeouts)) {
      if (typeof t.fn === "function") {
        createdTimeouts.delete(t);
        t.fn();
      }
    }

    assert.equal(createdIntervals.size, 2, "service.js creates 2 intervals (appContextTimer + wakeTimer)");
    assert.equal(typeof mod.exports.stop, "function", "service.js exports stop()");
    let stopCbCalled = false;
    mod.exports.stop(() => { stopCbCalled = true; });
    assert.equal(stopCbCalled, true, "service.js stop() invokes callback");
    assert.equal(dialStopped, true, "service.js stop() stops dialServer");
    assert.equal(createdIntervals.size, 0, "service.js stop() clears ALL intervals");
    assert.equal(createdTimeouts.size, 0, "service.js stop() clears ALL timeouts");
    assert.equal((procListeners.SIGTERM || []).length, 0, "service.js stop() removes SIGTERM listener");
    assert.equal((procListeners.SIGINT || []).length, 0, "service.js stop() removes SIGINT listener");
    assert.equal((procListeners.exit || []).length, 0, "service.js stop() removes exit listener");
  }
});
