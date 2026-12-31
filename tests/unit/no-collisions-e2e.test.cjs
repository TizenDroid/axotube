"use strict";
const test = require("node:test");
const { injectRuntimeBuses } = require("../support/runtime-buses.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
const chrome47 = require("../support/chrome47.cjs");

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

/**
 * Real two-level DOM EventTarget harness simulating browser capture-phase
 * propagation:
 *   1. window capture listeners (in exact registration order)
 *   2. document capture listeners (in exact registration order)
 *   3. document bubble listeners
 *   4. window bubble listeners
 * Respects stopImmediatePropagation() and stopPropagation() faithfully.
 */
function createSharedDomHarness(opts = {}) {
  function makeTarget(name) {
    const cap = {};
    const bub = {};
    return {
      __name: name,
      __capture: cap,
      __bubble: bub,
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
      dispatchEvent(evt) {
        return dispatchOnChain(this === win ? [win] : [win, doc], evt);
      },
    };
  }

  function dispatchOnChain(chain, rawEvt) {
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

    // Capture phase: window -> document
    for (let t = 0; t < chain.length; t++) {
      if (evt.propagationStopped) break;
      const list = (chain[t].__capture[evt.type] || []).slice();
      for (let i = 0; i < list.length; i++) {
        list[i].call(chain[t], evt);
        if (evt.immediatePropagationStopped) break;
      }
    }

    // Bubble phase: document -> window
    if (!evt.propagationStopped) {
      for (let t = chain.length - 1; t >= 0; t--) {
        if (evt.propagationStopped) break;
        const list = (chain[t].__bubble[evt.type] || []).slice();
        for (let i = 0; i < list.length; i++) {
          list[i].call(chain[t], evt);
          if (evt.immediatePropagationStopped) break;
        }
      }
    }
    return evt;
  }

  const domElementsById = {};
  const domElementsBySelector = {};
  const appendedBodyChildren = [];

  const body = {
    nodeType: 1,
    style: {},
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (this._set.has(c)) this._set.delete(c);
          else this._set.add(c);
        } else if (force) this._set.add(c);
        else this._set.delete(c);
      },
    },
    appendChild(el) {
      el.parentNode = body;
      appendedBodyChildren.push(el);
      if (el.id) domElementsById[el.id] = el;
      return el;
    },
    removeChild(el) {
      const idx = appendedBodyChildren.indexOf(el);
      if (idx !== -1) appendedBodyChildren.splice(idx, 1);
      if (el.id && domElementsById[el.id] === el) delete domElementsById[el.id];
      el.parentNode = null;
      return el;
    },
  };

  const head = {
    appendChild() {},
  };

  const doc = makeTarget("document");
  doc.readyState = "complete";
  doc.hidden = false;
  doc.body = body;
  doc.head = head;
  doc.documentElement = body;
  doc.activeElement = null;
  doc.createElement = function (tag) {
    const el = {
      tagName: String(tag || "DIV").toUpperCase(),
      nodeType: 1,
      id: "",
      className: "",
      textContent: "",
      style: {},
      children: [],
      parentNode: null,
      appendChild(child) {
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = el.children.indexOf(child);
        if (idx !== -1) el.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      getAttribute() { return null; },
      setAttribute() {},
    };
    return el;
  };
  doc.getElementById = function (id) {
    return domElementsById[id] || null;
  };
  doc.querySelector = function (sel) {
    if (sel.startsWith("#")) {
      const id = sel.slice(1);
      if (domElementsById[id]) return domElementsById[id];
    }
    if (domElementsBySelector[sel]) return domElementsBySelector[sel];
    return null;
  };
  doc.querySelectorAll = function (sel) {
    if (sel.startsWith("#")) {
      const id = sel.slice(1);
      return domElementsById[id] ? [domElementsById[id]] : [];
    }
    if (domElementsBySelector[sel]) {
      const val = domElementsBySelector[sel];
      return Array.isArray(val) ? val : [val];
    }
    return [];
  };

  const win = makeTarget("window");
  win.document = doc;
  win.location = {
    hash: opts.hash || "#/watch?v=dQw4w9WgXcQ",
    href: "http://127.0.0.1:8081/tv",
    protocol: "http:",
    hostname: "127.0.0.1",
    port: "8081",
    reloadCalled: 0,
    reload() {
      this.reloadCalled += 1;
    },
  };
  win.__axotubeProxyUrl = "http://127.0.0.1:8081";
  win._yttv = {};
  win.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "0" });

  return {
    win,
    doc,
    domElementsById,
    domElementsBySelector,
    dispatchKey(type, keyCode, extra = {}) {
      return dispatchOnChain([win, doc], Object.assign({ type, keyCode, which: keyCode }, extra));
    },
    pressKey(keyCode, extra = {}) {
      const down = dispatchOnChain([win, doc], Object.assign({ type: "keydown", keyCode, which: keyCode }, extra));
      const press = dispatchOnChain([win, doc], Object.assign({ type: "keypress", keyCode, which: keyCode }, extra));
      const up = dispatchOnChain([win, doc], Object.assign({ type: "keyup", keyCode, which: keyCode }, extra));
      return { down, press, up };
    },
  };
}

/**
 * Mounts all real key-handling modules onto the shared window + document harness
 * in real boot order (matching mods/userScript.js).
 */
function mountAllKeyHandlers(opts = {}) {
  const harness = createSharedDomHarness(opts);
  const { win, doc } = harness;

  const cfg = Object.assign(
    {
      remoteKeyRed: "none",
      remoteKeyGreen: "none",
      remoteKeyYellow: "none",
      remoteKeyBlue: "none",
      remoteKeyInfo: "none",
      remoteKeyChannelUp: "none",
      remoteKeyChannelDown: "none",
      enableOnePressMode: true,
      enableSponsorBlock: true,
      enableSponsorBlockUndoSkip: true,
      enableAudioOnlyMode: true,
      audioModeShowClock: false,
      audioModeDropVideoQuality: false,
      enablePauseOnBlur: true,
      enableAutoResumeOnMenuClose: true,
      enableScreenDimming: false,
      enableFixedUI: false,
      showWelcomeToast: false,
      videoSpeed: 1,
      speedSettingsIncrement: 0.25,
      enableSpeedControlsButton: true,
      enableWebosPointerAutoHide: false,
      webosWheelAction: "off",
    },
    opts.cfg || {},
  );

  const actions = [];
  const video = {
    currentTime: 100,
    duration: 600,
    paused: false,
    ended: false,
    playbackRate: 1,
    volume: 1,
    addEventListener() {},
    removeEventListener() {},
    pause() {
      this.paused = true;
      actions.push("video:pause");
    },
    play() {
      this.paused = false;
      actions.push("video:play");
    },
  };
  harness.domElementsBySelector["video"] = video;

  const player = {
    pauseVideo() {
      video.paused = true;
      actions.push("player:pause");
    },
    playVideo() {
      video.paused = false;
      actions.push("player:play");
    },
    getPlayerState() {
      return video.paused ? 2 : 1;
    },
    getVideoData() {
      return { video_id: "dQw4w9WgXcQ", title: "Test Video", author: "Test Channel" };
    },
    setPlaybackRate(r) {
      video.playbackRate = r;
      actions.push("player:rate:" + r);
    },
  };

  // Track navigation to diagnostics
  let navHref = win.location.href;
  Object.defineProperty(win.location, "href", {
    get() { return navHref; },
    set(v) {
      navHref = v;
      actions.push("diagnostics:navigate:" + v);
    },
  });
  const origReload = win.location.reload.bind(win.location);
  win.location.reload = function () {
    actions.push("playbackRecovery:reload:" + win.location.hash);
    return origReload();
  };

  const configChangeEmitter = {
    addEventListener() {},
    removeEventListener() {},
  };

  const timers = [];
  let nextTimerId = 1;
  const fakeSetTimeout = (fn, ms) => {
    const id = nextTimerId++;
    timers.push({ id, fn, ms, cleared: false });
    return id;
  };
  const fakeClearTimeout = (id) => {
    const t = timers.find((x) => x.id === id);
    if (t) t.cleared = true;
  };

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    location: win.location,
    setTimeout: opts.useFakeTimers ? fakeSetTimeout : setTimeout,
    clearTimeout: opts.useFakeTimers ? fakeClearTimeout : clearTimeout,
    setInterval: () => 99999,
    clearInterval: () => {},
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    configRead: (k) => cfg[k],
    configWrite: (k, v) => { cfg[k] = v; },
    configChangeEmitter,
    t: (k) => k,
    AXOTUBE_VERSION: "1.52.0",
    css: "",
    updateStyle: () => {},
    showToast: (title, sub) => actions.push(`toast:${title}:${sub || ""}`),
    modernUI: () => actions.push("ui:settings"),
    showModal: (header, content, id) => actions.push(`modal:${id}`),
    buttonItem: (title, icon, commands) => ({ compactLinkRenderer: { title, icon, commands } }),
    overlayPanelItemListRenderer: (items, selectedIndex) => ({ items, selectedIndex }),
    dispatchNativeCommand: (cmd) => {
      if (cmd && cmd.signalAction && cmd.signalAction.signal === "POPUP_BACK") {
        actions.push("native:POPUP_BACK");
      }
      if (typeof ctx.handleOverlayCommand === "function") {
        ctx.handleOverlayCommand(cmd);
      }
    },
    resolveCommand: () => {},
    patchResolveCommand: () => {},
    watchNativeResolverPatches: () => {},
    pipToFullscreen: () => actions.push("ui:pipExit"),
    getCommandExecutor: () => null,
    isReducedMotion: () => false,
    isLowMemory: () => false,
    getCurrentVideo: () => video,
    getCurrentPlayer: () => player,
    getPlayerVideoId: () => "dQw4w9WgXcQ",
    watchVideo: () => () => {},
    watchVideoId: () => () => {},
    PlayerController: undefined,
    formatClock: () => "12:00",
    dispatchShortcutAction: (actionId) => {
      actions.push("shortcut:" + actionId);
      return true;
    },
    isTextInputFocused: (d) => {
      const el = d && d.activeElement;
      if (!el) return false;
      const tag = String(el.tagName || "").toUpperCase();
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !!el.isContentEditable;
    },
    voteOnSegment: () => Promise.resolve({ ok: true }),
    SponsorBlockHandler: class {
      constructor(id) { this.videoID = id; }
      load() {}
      attach() {}
      destroy() {}
    },
    __AXOTUBE_REGISTRY_MANAGED__: true,
  }));

  // 1. Load shared selectors & overlay state
  vm.runInContext(stripModuleSyntax(read("mods/core/runtimeState.js")) + "\n;exposeDebugHandle(window);", ctx, { filename: "runtimeState.js" });
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx, { filename: "ytSelectors.js" });
  vm.runInContext(stripModuleSyntax(read("mods/shared/featureDeps.js")), ctx, { filename: "featureDeps.js" });
  vm.runInContext(stripModuleSyntax(read("mods/features/overlayState.js")), ctx, { filename: "overlayState.js" });

  // 2. Load Tizen remoteShortcuts & webOS magicRemote (pre-boot on document capture)
  const loadPlatform = () => {
    vm.runInContext(
      "(function(){\n" +
        stripModuleSyntax(read("mods/platforms/tizen/remoteShortcuts.js")) +
        "\nglobalThis.initTizenRemoteShortcuts = initTizenRemoteShortcuts;\n})();",
      ctx,
      { filename: "tizen/remoteShortcuts.js" },
    );
    vm.runInContext(
      "(function(){\n" +
        stripModuleSyntax(read("mods/platforms/webos/magicRemote.js")) +
        "\nglobalThis.initWebOSMagicRemote = initWebOSMagicRemote;\n})();",
      ctx,
      { filename: "webos/magicRemote.js" },
    );
  };

  const loadUiAndSpeed = () => {
    vm.runInContext(
      "(function(){\n" +
        stripModuleSyntax(read("mods/shared/styleManager.js")) + "\n" +
        stripModuleSyntax(read("mods/ui/ui.js")) +
        "\nexecute_once_dom_loaded();\n})();",
      ctx,
      { filename: "ui.js" },
    );
    vm.runInContext(
      "(function(){\n" +
        stripModuleSyntax(read("mods/ui/speedUI.js")) +
        "\ninitSpeedUI();\nglobalThis.speedSettings = speedSettings;\n})();",
      ctx,
      { filename: "speedUI.js" },
    );
  };

  if (opts.uiBeforePlatform) {
    loadUiAndSpeed();
    loadPlatform();
  } else {
    loadPlatform();
  }

  if (opts.platform === "webos") {
    ctx.initWebOSMagicRemote({ window: win, document: doc, configRead: (k) => cfg[k] });
  } else {
    ctx.initTizenRemoteShortcuts({ window: win, document: doc, configRead: (k) => cfg[k] });
  }

  if (!opts.uiBeforePlatform) {
    loadUiAndSpeed();
  }

  // 3. Load audioMode (exports isAudioModeActive, enterAudioMode, exitAudioMode)
  vm.runInContext(
    "(function(){\n" +
      stripModuleSyntax(read("mods/features/audioMode/platform.js")) + "\n" + stripModuleSyntax(read("mods/features/audioMode/overlay.js")) + "\n" + stripModuleSyntax(read("mods/features/audioMode.js")) +
      "\nglobalThis.isAudioModeActive = isAudioModeActive;\nglobalThis.enterAudioMode = enterAudioMode;\nglobalThis.exitAudioMode = exitAudioMode;\nglobalThis.initAudioMode = initAudioMode;\n})();",
    ctx,
    { filename: "audioMode.js" },
  );

  // 4. Load SponsorBlock skipper + hud + orchestrator (window capture)
  vm.runInContext(
    "(function(){\n" +
      stripModuleSyntax(read("mods/features/sponsorblock/skipper.js")) +
      "\nglobalThis.isWithinUndoWallWindow = isWithinUndoWallWindow;\nglobalThis.joinNames = joinNames;\n})();",
    ctx,
    { filename: "sponsorblock/skipper.js" },
  );
  vm.runInContext(
    "(function(){\n" +
      stripModuleSyntax(read("mods/features/sponsorblock/hud.js")) +
      "\nglobalThis.KEY_BACK = KEY_BACK;\nglobalThis.KEY_LEFT = KEY_LEFT;\nglobalThis.handleUndoKeyPress = handleUndoKeyPress;\nglobalThis.unmountFullSponsorBadge = unmountFullSponsorBadge;\nglobalThis.voteLastSkippedSegment = voteLastSkippedSegment;\n})();",
    ctx,
    { filename: "sponsorblock/hud.js" },
  );
  vm.runInContext(
    "(function(){\n" +
      stripModuleSyntax(read("mods/features/sponsorblock.js")) +
      "\ninitSponsorBlock();\n})();",
    ctx,
    { filename: "sponsorblock.js" },
  );

  // 5. Load pauseOnBlur (window capture)
  vm.runInContext(
    "(function(){\n" +
      stripModuleSyntax(read("mods/features/pauseOnBlur.js")) +
      "\nglobalThis.initPauseOnBlur = initPauseOnBlur;\nglobalThis.handleOverlayCommand = handleOverlayCommand;\nglobalThis.markOverlayTransition = markOverlayTransition;\nglobalThis.getPauseOnBlurState = getPauseOnBlurState;\n})();",
    ctx,
    { filename: "pauseOnBlur.js" },
  );
  ctx.initPauseOnBlur();

  // 6. Load onePressMode (window capture)
  vm.runInContext(
    "(function(){\n" +
      stripModuleSyntax(read("mods/features/onePressMode.js")) +
      "\ninitOnePressMode();\n})();",
    ctx,
    { filename: "onePressMode.js" },
  );

  // 7. Load playbackRecovery (window capture)
  vm.runInContext(
    "(function(){\n" +
      stripModuleSyntax(read("mods/features/playbackRecovery.js")) +
      "\ninitPlaybackRecovery();\nglobalThis.__armPlaybackRecovery = arm;\n})();",
    ctx,
    { filename: "playbackRecovery.js" },
  );

  // 8. Load standaloneDiagnostics (window capture)
  vm.runInContext(
    "(function(){\n" +
      stripModuleSyntax(read("mods/features/standaloneDiagnostics.js")) +
      "\ninitStandaloneDiagnostics();\n})();",
    ctx,
    { filename: "standaloneDiagnostics.js" },
  );

  return {
    harness,
    ctx,
    cfg,
    actions,
    video,
    player,
    timers,
    clearActions() {
      actions.length = 0;
    },
    flushTimers(maxMs = Infinity) {
      const pending = timers.filter((t) => !t.cleared && t.ms <= maxMs);
      for (const t of pending) {
        t.cleared = true;
        t.fn();
      }
    },
  };
}

// ── Test 1: Default Red / Green / Yellow / Blue (all "none") ─────────────────
test("E2E: Default Red/Green/Yellow/Blue presses each fire AT MOST ONE built-in action", () => {
  const env = mountAllKeyHandlers({ platform: "tizen" });

  // Red (403) -> ONLY standaloneDiagnostics
  env.clearActions();
  env.harness.pressKey(403);
  assert.deepEqual(env.actions, ["diagnostics:navigate:http://127.0.0.1:8081/axotube/diagnostics"]);

  // Green (404) -> ONLY ui.js Settings
  env.clearActions();
  env.harness.pressKey(404);
  assert.deepEqual(env.actions, ["ui:settings"]);

  // Yellow (405) -> NOTHING
  env.clearActions();
  env.harness.pressKey(405);
  assert.deepEqual(env.actions, []);

  // Blue (406, retryArmed = false) -> ONLY speedUI.js Speed Panel
  env.clearActions();
  env.harness.pressKey(406);
  assert.deepEqual(env.actions, ["modal:axo-speed"]);
});

// ── Test 2: Synthetic untrusted Yellow (405, isTrusted: false) from webOS ────
test("E2E: Synthetic untrusted Yellow (405, isTrusted: false) from webOS screensaver triggers ZERO actions", () => {
  const env = mountAllKeyHandlers({
    platform: "webos",
    cfg: {
      remoteKeyYellow: "openVideoDetails",
      remoteKeyRed: "toggleSponsorBlock",
      remoteKeyGreen: "toggleAudioMode",
      remoteKeyBlue: "toggle2xSpeed",
    },
  });

  env.clearActions();
  env.harness.pressKey(405, { isTrusted: false });
  assert.deepEqual(env.actions, []);

  // Also check untrusted 403/404/406 never trigger built-in or custom handlers
  env.harness.pressKey(403, { isTrusted: false });
  env.harness.pressKey(404, { isTrusted: false });
  env.harness.pressKey(406, { isTrusted: false });
  assert.deepEqual(env.actions, []);
});

// ── Test 3: Explicitly remapped Green (remoteKeyGreen = "toggleAudioMode") ───
test("E2E: Explicitly remapped Green fires ONLY custom action (never ui.js Settings), regardless of registration order", () => {
  for (const uiBeforePlatform of [false, true]) {
    const env = mountAllKeyHandlers({
      platform: "tizen",
      uiBeforePlatform,
      cfg: { remoteKeyGreen: "toggleAudioMode" },
    });

    env.clearActions();
    env.harness.pressKey(404);
    assert.deepEqual(
      env.actions,
      ["shortcut:toggleAudioMode"],
      `Expected ONLY shortcut:toggleAudioMode (uiBeforePlatform=${uiBeforePlatform})`,
    );
  }
});

// ── Test 4: Blue (406) when playbackRecovery is retryArmed ───────────────────
test("E2E: Blue (406) when playbackRecovery is retryArmed wins cleanly; speedUI does NOT open Speed Panel", () => {
  const env = mountAllKeyHandlers({ platform: "tizen" });
  env.ctx.__armPlaybackRecovery();
  env.clearActions();

  env.harness.pressKey(406);
  assert.equal(env.actions.length, 1);
  assert.ok(env.actions[0].startsWith("playbackRecovery:reload:#/watch?"));
  assert.ok(!env.actions.includes("modal:axo-speed"), "speedUI must NOT open when playbackRecovery wins");
});

// ── Test 5: Audio Mode active -> ONLY Audio Mode wakes on Green/Blue/Red/OK/Left/Right ─
test("E2E: Audio Mode active -> pressing Green, Blue, Red, OK, Left, or Right ONLY wakes Audio Mode", () => {
  const testKeys = [
    { name: "Green", code: 404 },
    { name: "Blue", code: 406 },
    { name: "Red", code: 403 },
    { name: "OK", code: 13 },
    { name: "Left", code: 37 },
    { name: "Right", code: 39 },
  ];

  for (const { name, code } of testKeys) {
    const env = mountAllKeyHandlers({ platform: "tizen" });
    assert.equal(env.ctx.enterAudioMode(), true, `enterAudioMode should succeed before ${name}`);
    assert.equal(env.ctx.isAudioModeActive(), true);
    env.clearActions();
    const beforeTime = env.video.currentTime;

    env.harness.pressKey(code);

    assert.equal(env.ctx.isAudioModeActive(), false, `Audio Mode must wake on ${name} (${code})`);
    assert.deepEqual(
      env.actions,
      [],
      `NO other handler may fire when waking Audio Mode with ${name} (${code}); got: ${JSON.stringify(env.actions)}`,
    );
    assert.equal(env.video.currentTime, beforeTime, `Video must not seek when waking Audio Mode with ${name}`);
  }
});

// ── Test 6: SponsorBlock 5s Undo active + Left (37) ──────────────────────────
test("E2E: SponsorBlock 5s Undo active + Left (37) fires ONLY Undo, NOT onePressMode -10s seek", () => {
  const env = mountAllKeyHandlers({ platform: "tizen" });
  let undoCalled = 0;
  env.ctx.setSponsorBlock({
    lastSkippedSegment: {
      uuid: "seg-1",
      startTime: 45,
      endTime: 90,
      skippedAt: Date.now() - 500,
    },
    tryUndoLastSkip(opts) {
      undoCalled += 1;
      env.actions.push("sponsorblock:undo:" + (opts && opts.fromLeftKey ? "left" : "back"));
      env.video.currentTime = 45;
      return true;
    },
  });

  env.clearActions();
  env.video.currentTime = 95;
  env.harness.pressKey(37);

  assert.equal(undoCalled, 1, "SponsorBlock undo must fire once");
  assert.deepEqual(env.actions, ["sponsorblock:undo:left"]);
  assert.equal(env.video.currentTime, 45, "onePressMode must NOT also seek -10s after Undo");
});

// ── Test 7: Three-Dots playback-settings -> Speed Panel + pauseOnBlur guard ──
test("E2E: Three-Dots without native speed injects Speed item, dispatches POPUP_BACK + axo-speed, and pauseOnBlur does NOT prematurely resume", () => {
  const env = mountAllKeyHandlers({ platform: "tizen", useFakeTimers: true });

  // Load real resolveCommand.js patched onto a native resolver
  const dispatchedNative = [];
  const nativeInstance = {
    resolveCommand(cmd) {
      dispatchedNative.push(cmd);
    },
  };
  const rcCtx = injectRuntimeBuses(chrome47.createContext({
    window: env.harness.win,
    document: env.harness.doc,
    configRead: (k) => env.cfg[k],
    configWrite: (k, v) => { env.cfg[k] = v; },
    t: (k) => k,
    nativeHost: () => null,
    enablePip: () => {},
    cleanupPipStyles: () => {},
    handleOverlayCommand: (cmd) => env.ctx.handleOverlayCommand(cmd),
    isPlayerBarPatched: () => env.cfg.enablePatchingVideoPlayer !== false,
    applyDeArrowPeek: () => {},
    showVideoDetailsModal: () => {},
    dismissVideoDetailsModal: () => {},
    VIDEO_DETAILS_MODAL_ID: "axotube_video_details_modal",
    toggleAudioMode: () => {},
    jumpToHighlight: () => {},
    undoLastSkip: () => {},
    voteLastSkippedSegment: () => {},
    jumpToLiveEdge: () => {},
    cycleCinemaZoom: () => {},
    getCinemaZoomLabel: () => "Default",
    cycleLoopMode: () => {},
    getLoopButtonLabel: () => "Loop: Off",
    openShareQrModal: () => {},
    openChapterStrip: () => {},
    closeChapterStrip: () => {},
    jumpNextChapter: () => {},
    jumpPrevChapter: () => {},
    cycleSleepTimer: () => {},
    getSleepTimerLabel: () => "Off",
    dismissShareQrModal: () => {},
    cycleSleepTimer: () => {},
    getSleepTimerLabel: () => "Off",
    refreshFeedAction: () => true,
    clearSafeMode: () => {},
    restartCastReceiver: () => {},
    modernUI: () => {},
    handleSettingsAction: () => {},
    writeClientSetting: () => {},
    speedSettings: (params) => env.ctx.speedSettings(params),
    showToast: () => {},
    buttonItem: (title, icon, commands) => ({
      compactLinkRenderer: {
        title: { simpleText: title.title },
        subtitle: title.subtitle ? { simpleText: title.subtitle } : undefined,
        icon: icon ? { iconType: icon.icon } : undefined,
        serviceEndpoint: { commandExecutorCommand: { commands } },
      },
    }),
    checkForUpdates: () => {},
    applyUpdate: () => {},
    restartServiceAndExit: () => {},
    dispatchNativeCommand: (cmd) => nativeInstance.resolveCommand(cmd),
    registerNativeResolverPatcher: (patcher) => patcher(nativeInstance),
  }));
  vm.runInContext(
    stripModuleSyntax(read("mods/resolveCommand.js")) + "\npatchResolveCommand();",
    rcCtx,
    { filename: "resolveCommand.js" },
  );

  // 1. User opens Three-Dots playback-settings (no native speed item!) while video is playing.
  // The floating player bar owns Speed when it is enabled, so disable it here to
  // exercise the Three-Dots fallback path.
  env.cfg.enablePatchingVideoPlayer = false;
  assert.equal(env.video.paused, false);
  const playbackSettingsCmd = {
    openPopupAction: {
      uniqueId: "playback-settings",
      popupType: "MODAL",
      popup: {
        overlaySectionRenderer: {
          overlay: {
            overlayTwoPanelRenderer: {
              actionPanel: {
                overlayPanelRenderer: {
                  content: {
                    overlayPanelItemListRenderer: {
                      items: [
                        { compactLinkRenderer: { icon: { iconType: "CLOSED_CAPTION" }, title: { simpleText: "Captions" } } },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
  nativeInstance.resolveCommand(playbackSettingsCmd);
  // pauseOnBlur must pause playback
  assert.equal(env.video.paused, true, "pauseOnBlur should pause playing video when Three-Dots opens");
  assert.equal(env.ctx.getPauseOnBlurState().pausedByAxoTube, true);

  // Verify Speed item was injected
  const items =
    playbackSettingsCmd.openPopupAction.popup.overlaySectionRenderer.overlay.overlayTwoPanelRenderer
      .actionPanel.overlayPanelRenderer.content.overlayPanelItemListRenderer.items;
  const speedItem = items.find((i) => i.compactLinkRenderer?.icon?.iconType === "SLOW_MOTION_VIDEO");
  assert.ok(speedItem, "Speed item must be injected into playback-settings when native speed item is absent");

  // With the player bar enabled again, Speed must leave the Three-Dots menu because
  // the bar carries it instead.
  delete env.cfg.enablePatchingVideoPlayer;
  const barCmd = JSON.parse(JSON.stringify(playbackSettingsCmd));
  nativeInstance.resolveCommand(barCmd);
  const barItems =
    barCmd.openPopupAction.popup.overlaySectionRenderer.overlay.overlayTwoPanelRenderer.actionPanel
      .overlayPanelRenderer.content.overlayPanelItemListRenderer.items;
  assert.equal(
    barItems.some((i) => i.compactLinkRenderer?.icon?.iconType === "SLOW_MOTION_VIDEO"),
    false,
    "Speed item must move to the player bar when it is enabled",
  );

  // 2. User clicks the injected Speed item
  env.clearActions();
  nativeInstance.resolveCommand(speedItem.compactLinkRenderer.serviceEndpoint);

  // POPUP_BACK dispatched immediately, modal NOT yet opened until 60ms timer
  assert.ok(env.actions.includes("native:POPUP_BACK"), "POPUP_BACK must be dispatched to close Three-Dots");
  assert.ok(!env.actions.includes("modal:axo-speed"), "axo-speed must wait 60ms after POPUP_BACK");

  // Even if pauseOnBlur's 120ms timer would have fired, markOverlayTransition(300) blocks premature resume!
  env.flushTimers(59);
  assert.equal(env.video.paused, true, "pauseOnBlur must NOT prematurely resume during the 60ms gap");
  assert.ok(!env.actions.includes("player:play") && !env.actions.includes("video:play"));

  // At 60ms, axo-speed opens and video remains paused
  env.flushTimers(60);
  assert.ok(env.actions.includes("modal:axo-speed"), "axo-speed modal must open at 60ms");
  assert.equal(env.video.paused, true, "Video must remain paused while axo-speed modal is open");
  assert.equal(env.ctx.getPauseOnBlurState().pausedByAxoTube, true);
});

// ── Test 8: Long-press menu strictly gates watch-only actions off Home tiles ─
test("E2E: longPressMenu does NOT inject watch-only actions onto Home tiles, and DOES inject them on Watch", () => {
  function runLongPressAt(hash) {
    const win = { location: { hash } };
    const doc = { querySelector: () => null, querySelectorAll: () => [] };
    const ctx = injectRuntimeBuses(chrome47.createContext({
      window: win,
      document: doc,
      configRead: (k) => (k === "enableLongPressFeedbackFallback" || k === "enableLongPressPlayFromStart" ? false : true),
      cloneJSON: (v) => JSON.parse(JSON.stringify(v)),
      longPressData: (data) => ({
        showMenuCommand: {
          menu: {
            menuRenderer: {
              items: [
                { menuServiceItemRenderer: { text: { runs: [{ text: "Add to Queue" }] }, serviceEndpoint: { playlistEditEndpoint: { customAction: { action: "ADD_TO_QUEUE" } } } } },
                { menuServiceItemRenderer: { text: { runs: [{ text: "Video Details" }] }, serviceEndpoint: { signalAction: { customAction: { action: "AXO_VIDEO_DETAILS" } } } } },
              ],
            },
          },
        },
      }),
      queueMenuItem: () => ({ menuServiceItemRenderer: { serviceEndpoint: { playlistEditEndpoint: { customAction: { action: "ADD_TO_QUEUE" } } } } }),
      videoDetailsMenuItem: () => ({ menuServiceItemRenderer: { serviceEndpoint: { signalAction: { customAction: { action: "AXO_VIDEO_DETAILS" } } } } }),
      audioModeMenuItem: () => ({ menuServiceItemRenderer: { serviceEndpoint: { signalAction: { customAction: { action: "AXO_TOGGLE_AUDIO_MODE" } } } } }),
      sbJumpHighlightMenuItem: () => ({ menuServiceItemRenderer: { serviceEndpoint: { signalAction: { customAction: { action: "AXO_SB_JUMP_HIGHLIGHT" } } } } }),
      sbUpvoteMenuItem: () => ({ menuServiceItemRenderer: { serviceEndpoint: { signalAction: { customAction: { action: "AXO_SB_UPVOTE" } } } } }),
      sbDownvoteMenuItem: () => ({ menuServiceItemRenderer: { serviceEndpoint: { signalAction: { customAction: { action: "AXO_SB_DOWNVOTE" } } } } }),
      liveEdgeMenuItem: () => ({ menuServiceItemRenderer: { serviceEndpoint: { signalAction: { customAction: { action: "AXO_JUMP_TO_LIVE_EDGE" } } } } }),
    }));
    vm.runInContext(
      stripModuleSyntax(read("mods/shared/ytSelectors.js")) +
        "\n" +
        stripModuleSyntax(read("mods/shared/lockupHelper.js")) +
        "\n" +
        stripModuleSyntax(read("mods/features/longPressMenu.js")) +
        "\nglobalThis.addLongPress = addLongPress;",
      ctx,
      { filename: "longPressMenu.js" },
    );
    const tile = {
      tileRenderer: {
        style: "TILE_STYLE_YTLR_DEFAULT",
        contentId: "dQw4w9WgXcQ",
        onSelectCommand: { watchEndpoint: { videoId: "dQw4w9WgXcQ" } },
        onLongPressCommand: {
          showMenuCommand: {
            menu: { menuRenderer: { items: [] } },
          },
        },
      },
    };
    ctx.addLongPress([tile]);
    return tile.tileRenderer.onLongPressCommand.showMenuCommand.menu.menuRenderer.items.map(
      (i) =>
        i.menuServiceItemRenderer?.serviceEndpoint?.playlistEditEndpoint?.customAction?.action ||
        i.menuServiceItemRenderer?.serviceEndpoint?.signalAction?.customAction?.action,
    );
  }

  const homeActions = runLongPressAt("#/");
  assert.deepEqual(homeActions, ["ADD_TO_QUEUE", "AXO_VIDEO_DETAILS"]);

  // Live-edge jump now lives on the player bar / remote shortcuts, not the long-press menu.
  const watchActions = runLongPressAt("#/watch?v=dQw4w9WgXcQ");
  assert.deepEqual(watchActions, [
    "ADD_TO_QUEUE",
    "AXO_VIDEO_DETAILS",
    "AXO_TOGGLE_AUDIO_MODE",
    "AXO_SB_JUMP_HIGHLIGHT",
    "AXO_SB_UPVOTE",
    "AXO_SB_DOWNVOTE",
  ]);
});
