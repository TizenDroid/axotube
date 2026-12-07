"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { blankSyntax } = require("./support/module-source.cjs");

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

// ---- 1. chunkLoader.js Trusted Types CSP Fix ----

function loadChunkLoaderModule() {
  const src =
    blankSyntax(read("mods/shared/scheduler.js")) +
    "\n" +
    blankSyntax(read("mods/core/chunkLoader.js")) +
    "\nreturn { loadChunk, registerChunk, getLoadedChunk, _resetChunkLoaderForTests };";
  return new Function("getServiceUrl", "isWebOS", "AXOTUBE_VERSION", "reportNonFatal", src)(
    () => "http://127.0.0.1:8090",
    () => false,
    "1.62.0",
    () => {},
  );
}

test("chunkLoader.js wraps script.src with cached Trusted Types policy axotube-chunk-loader", async () => {
  const mod = loadChunkLoaderModule();
  mod._resetChunkLoaderForTests();

  let createPolicyCalls = 0;
  let createScriptUrlCalls = [];
  const win = {
    __AXOTUBE_CHUNK_BASE__: "https://tv.example/chunks",
    trustedTypes: {
      createPolicy(name, rules) {
        createPolicyCalls += 1;
        assert.equal(name, "axotube-chunk-loader");
        return {
          createScriptURL(u) {
            createScriptUrlCalls.push(u);
            return { __trusted: true, url: rules.createScriptURL(u) };
          },
        };
      },
    },
  };

  const assignedSrcs = [];
  const doc = {
    head: {
      appendChild(script) {
        const chunkName = script.attrs["data-axotube-chunk"];
        mod.registerChunk(chunkName, { ok: chunkName }, win);
        if (script.onload) script.onload();
      },
    },
    createElement() {
      const el = {
        attrs: {},
        setAttribute(k, v) {
          this.attrs[k] = v;
        },
      };
      Object.defineProperty(el, "src", {
        set(val) {
          if (!val || !val.__trusted) {
            throw new TypeError("This document requires 'TrustedScriptURL' assignment.");
          }
          assignedSrcs.push(val);
        },
        get() {
          return "";
        },
      });
      return el;
    },
  };

  const r1 = await mod.loadChunk("settings", { window: win, document: doc });
  const r2 = await mod.loadChunk("watch", { window: win, document: doc });
  assert.deepEqual(r1, { ok: "settings" });
  assert.deepEqual(r2, { ok: "watch" });
  assert.equal(createPolicyCalls, 1, "policy is cached once");
  assert.equal(assignedSrcs.length, 2);
  assert.equal(assignedSrcs[0].url, "https://tv.example/chunks/settings.js");
  assert.equal(assignedSrcs[1].url, "https://tv.example/chunks/watch.js");
  assert.equal(createScriptUrlCalls.length, 2);
});

test("chunkLoader.js falls back to trustedTypes.defaultPolicy when createPolicy throws", async () => {
  const mod = loadChunkLoaderModule();
  mod._resetChunkLoaderForTests();

  let defaultPolicyUsed = false;
  const win = {
    __AXOTUBE_CHUNK_BASE__: "https://tv.example/chunks",
    trustedTypes: {
      createPolicy() {
        throw new TypeError("Policy axotube-chunk-loader disallowed");
      },
      defaultPolicy: {
        createScriptURL(u) {
          defaultPolicyUsed = true;
          return { __trustedDefault: true, url: u };
        },
      },
    },
  };

  const doc = {
    head: {
      appendChild(script) {
        mod.registerChunk("subtitles", { loaded: true }, win);
        if (script.onload) script.onload();
      },
    },
    createElement() {
      const el = { setAttribute() {} };
      Object.defineProperty(el, "src", {
        set(val) {
          if (!val || !val.__trustedDefault) {
            throw new TypeError("Requires TrustedScriptURL");
          }
        },
      });
      return el;
    },
  };

  const res = await mod.loadChunk("subtitles", { window: win, document: doc });
  assert.equal(defaultPolicyUsed, true);
  assert.deepEqual(res, { loaded: true });
});

test("chunkLoader.js falls back to fetch + eval when Trusted Types blocks policy and script.src throws TypeError", async () => {
  const mod = loadChunkLoaderModule();
  mod._resetChunkLoaderForTests();

  const fetchedUrls = [];
  const win = {
    __AXOTUBE_CHUNK_BASE__: "https://tv.example/chunks",
    trustedTypes: {
      createPolicy() {
        throw new TypeError("Policy disallowed");
      },
    },
    fetch(url) {
      fetchedUrls.push(url);
      return Promise.resolve({
        ok: true,
        status: 200,
        text() {
          return Promise.resolve("globalThis.__axoTestEvalChunk = { fromEval: true };");
        },
      });
    },
  };

  // Register chunk from evaluated code by hooking globalThis.__axoTestEvalChunk -> win.__AXOTUBE_CHUNKS__
  win.fetch = function (url) {
    fetchedUrls.push(url);
    return Promise.resolve({
      ok: true,
      status: 200,
      text() {
        mod.registerChunk("modals", { fromFetchEval: true }, win);
        return Promise.resolve("void 0;");
      },
    });
  };

  const doc = {
    head: {
      appendChild() {
        throw new Error("should not appendChild after script.src TypeError");
      },
    },
    createElement() {
      const el = { setAttribute() {} };
      Object.defineProperty(el, "src", {
        set() {
          throw new TypeError("This document requires 'TrustedScriptURL' assignment.");
        },
      });
      return el;
    },
  };

  const res = await mod.loadChunk("modals", { window: win, document: doc });
  assert.deepEqual(res, { fromFetchEval: true });
  assert.deepEqual(fetchedUrls, ["https://tv.example/chunks/modals.js"]);
});

// ---- 2. clock.js clockOnlyWhenPaused 0x0 filter ----

test("clock.js ignores 0x0 hidden control elements so clockOnlyWhenPaused hides during active playback", () => {
  const src =
    blankSyntax(read("mods/shared/scheduler.js")) +
    "\n" +
    blankSyntax(read("mods/shared/eventBus.js")) +
    "\n" +
    blankSyntax(read("mods/shared/styleManager.js")) +
    "\n" +
    blankSyntax(read("mods/features/clock.js")) +
    "\nreturn { isOverlayOrControlsVisible, syncClock, initClock, destroyClock };";

  const zeroFocusContainer = {
    tagName: "YT-FOCUS-CONTAINER",
    style: { display: "", visibility: "", opacity: "" },
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
  };
  const visibleControls = {
    tagName: "YTLR-PLAYER-ACTIONS-CONTAINER",
    style: { display: "", visibility: "", opacity: "" },
    getBoundingClientRect: () => ({ width: 1200, height: 120 }),
  };

  let matchedControls = [zeroFocusContainer];
  const body = {
    children: [],
    appendChild(n) {
      n.parentNode = this;
      this.children.push(n);
      return n;
    },
    removeChild(n) {
      this.children = this.children.filter((c) => c !== n);
      n.parentNode = null;
    },
  };
  const doc = {
    body,
    head: { appendChild() {} },
    documentElement: { appendChild() {} },
    getElementById: (id) => body.children.find((c) => c.id === id) || null,
    createElement: () => ({ id: "", className: "", textContent: "", parentNode: null }),
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll: () => matchedControls,
    querySelector: () => matchedControls[0] || null,
  };
  const win = {
    location: { hash: "#/watch?v=dQw4w9WgXcQ" },
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
  };

  const cfg = {
    clockMode: "always",
    clockOnlyWhenPaused: true,
    clockFormat: "24h",
    clockPosition: "topRight",
    clockShowSeconds: false,
  };
  const playingVideo = { paused: false, ended: false };

  const api = new Function(
    "configRead",
    "configChangeEmitter",
    "subscribeDom",
    "getCurrentPlayer",
    "getCurrentVideo",
    "onWatchEnter",
    "onWatchLeave",
    "formatClock",
    "hasOpenOverlayInDom",
    "isPlayerControlsVisible",
    "isElementClosingOrHidden",
    "document",
    "window",
    src,
  )(
    (k) => cfg[k],
    { addEventListener() {}, removeEventListener() {} },
    () => () => {},
    () => ({ querySelector: () => playingVideo }),
    () => playingVideo,
    null,
    null,
    () => "10:00",
    () => false,
    () => false,
    undefined,
    doc,
    win,
  );

  assert.equal(api.isOverlayOrControlsVisible(), false, "0x0 element must not count as visible controls");
  api.syncClock();
  assert.equal(body.children.some((c) => c.id === "axo-clock"), false, "clock hidden while playing with 0x0 controls");

  matchedControls = [zeroFocusContainer, visibleControls];
  assert.equal(api.isOverlayOrControlsVisible(), true, "non-zero visible control element counts as visible");
  api.syncClock();
  assert.equal(body.children.some((c) => c.id === "axo-clock"), true, "clock shows when visible controls appear");
  api.destroyClock();
});

// ---- 3. ui.js: Screen Dimming, enableFixedUI, launchToOnStartup, reloadHomeOnStartup ----

function makeUiHarness(opts) {
  const o = opts || {};
  const cfg = Object.assign(
    {
      enableScreenDimming: false,
      dimmingOpacity: 0.5,
      dimmingTimeout: 60,
      enableFixedUI: false,
      enableReducedMotion: false,
      enableLowMemoryMode: false,
      enableReducedThumbnailBrightness: false,
      showWelcomeToast: false,
      launchToOnStartup: null,
      reloadHomeOnStartup: false,
      remoteKeyGreen: "none",
    },
    o.cfg || {},
  );

  const timers = [];
  let nextTimerId = 1;
  const scheduleTimeout = (fn, ms) => {
    const entry = { id: nextTimerId++, fn, ms, cancelled: false };
    timers.push(entry);
    return () => {
      entry.cancelled = true;
    };
  };

  const configListeners = [];
  const configChangeEmitter = {
    addEventListener(type, fn) {
      if (type === "configChange") configListeners.push(fn);
    },
    removeEventListener(type, fn) {
      const idx = configListeners.indexOf(fn);
      if (idx !== -1) configListeners.splice(idx, 1);
    },
    emit(key, value) {
      cfg[key] = value;
      for (const fn of configListeners.slice()) {
        fn({ detail: { key, value } });
      }
    },
  };

  const bodyClasses = new Set(o.initialBodyClasses || []);
  let bodyClassCb = null;
  let bodyClassUnsubCount = 0;
  const subscribeBodyClass = (cb) => {
    bodyClassCb = cb;
    return () => {
      bodyClassUnsubCount += 1;
      bodyClassCb = null;
    };
  };

  const routeListeners = [];
  const subscribeRoute = (fn) => {
    routeListeners.push(fn);
    return () => {
      const idx = routeListeners.indexOf(fn);
      if (idx !== -1) routeListeners.splice(idx, 1);
    };
  };

  const containerProps = {};
  const container = o.noContainer
    ? null
    : {
        style: {
          setProperty(k, v) {
            containerProps[k] = v;
          },
        },
      };
  const bodyProps = {};
  const body = {
    style: {
      setProperty(k, v) {
        bodyProps[k] = v;
      },
    },
    classList: {
      add: (c) => bodyClasses.add(c),
      remove: (c) => bodyClasses.delete(c),
      contains: (c) => bodyClasses.has(c),
      toggle: (c, force) => {
        if (force) bodyClasses.add(c);
        else bodyClasses.delete(c);
      },
    },
  };

  let videoPlayer = o.videoPlayer !== undefined ? o.videoPlayer : null;
  const doc = {
    readyState: "complete",
    body,
    getElementById: (id) => (id === "container" ? container : null),
    querySelector: (sel) => (sel === ".html5-video-player" ? videoPlayer : null),
    addEventListener() {},
    removeEventListener() {},
  };

  const tectonicConfig = {
    clientData: { legacyApplicationQuality: "limited-memory" },
    featureSwitches: { enableAnimations: false, enableOnScrollLinearAnimation: false, enableListAnimations: false },
  };
  const loc = { hash: o.hash !== undefined ? o.hash : "#/" };
  const win = {
    _yttv: {},
    tectonicConfig,
    location: loc,
  };

  const resolvedCommands = [];
  let resolverReady = o.resolverReady !== undefined ? o.resolverReady : true;

  const src = blankSyntax(read("mods/ui/ui.js")) + "\nreturn { initUI, destroyUI, parseLaunchToCommand };";
  const api = new Function(
    "getReleaseBootLoader",
    "isPipPlaying",
    "css",
    "configRead",
    "configChangeEmitter",
    "updateStyle",
    "showToast",
    "modernUI",
    "resolveCommand",
    "patchResolveCommand",
    "pipToFullscreen",
    "getCommandExecutor",
    "t",
    "AXOTUBE_VERSION",
    "hasNativeResolver",
    "watchNativeResolverPatches",
    "isReducedMotion",
    "isLowMemory",
    "isTextInputActive",
    "setStyle",
    "removeStyle",
    "registerKeyHandler",
    "KEY_PRIORITIES",
    "subscribeBodyClass",
    "subscribeRoute",
    "scheduleInterval",
    "scheduleTimeout",
    "document",
    "window",
    "location",
    src,
  )(
    () => null,
    () => false,
    "",
    (k) => cfg[k],
    configChangeEmitter,
    () => {},
    () => {},
    () => {},
    (cmd) => {
      resolvedCommands.push(cmd);
      if (o.onResolveCommand) o.onResolveCommand(cmd, loc);
    },
    () => {},
    () => {},
    () => null,
    (k) => k,
    "1.62.0",
    () => resolverReady,
    () => {},
    () => !!cfg.enableReducedMotion,
    () => !!cfg.enableLowMemoryMode,
    () => false,
    () => {},
    () => {},
    () => () => {},
    { OVERLAY_UI: 30 },
    subscribeBodyClass,
    subscribeRoute,
    () => () => {},
    scheduleTimeout,
    doc,
    win,
    loc,
  );

  return {
    api,
    cfg,
    timers,
    configChangeEmitter,
    containerProps,
    bodyProps,
    bodyClasses,
    tectonicConfig,
    loc,
    resolvedCommands,
    triggerBodyClass: () => {
      if (bodyClassCb) bodyClassCb();
    },
    getBodyClassUnsubCount: () => bodyClassUnsubCount,
    setResolverReady: (v) => {
      resolverReady = v;
    },
    setVideoPlayer: (p) => {
      videoPlayer = p;
    },
    runTimersUpTo(maxMs) {
      const pending = timers.filter((t) => !t.cancelled && t.ms <= maxMs);
      for (const t of pending) {
        if (!t.cancelled) {
          t.cancelled = true;
          t.fn();
        }
      }
    },
  };
}

test("ui.js enableScreenDimming works on Home without .html5-video-player and reacts dynamically to dimmingOpacity and dimmingTimeout", () => {
  const h = makeUiHarness({
    hash: "#/",
    videoPlayer: null,
    cfg: { enableScreenDimming: true, dimmingOpacity: 0.5, dimmingTimeout: 5 },
  });
  h.api.initUI();

  // Dimming timer armed at 5000ms
  h.runTimersUpTo(5000);
  assert.equal(h.containerProps.opacity, "0.5", "dims #container on Home without .html5-video-player");

  // Dynamic dimmingOpacity change while already dimmed updates opacity immediately
  h.configChangeEmitter.emit("dimmingOpacity", 0.8);
  assert.equal(Number(h.containerProps.opacity).toFixed(1), "0.2", "immediately updates dimmed opacity");

  // Dynamic dimmingTimeout change re-arms timer immediately
  h.configChangeEmitter.emit("dimmingTimeout", 1);
  assert.equal(h.containerProps.opacity, "1", "re-arming resets opacity before new timeout");
  const activeDimTimers = h.timers.filter((t) => !t.cancelled && t.ms === 1000);
  assert.ok(activeDimTimers.length >= 1, "new 1s dimming timer armed");
  activeDimTimers[activeDimTimers.length - 1].fn();
  assert.equal(Number(h.containerProps.opacity).toFixed(1), "0.2", "re-dims after new 1s timeout");

  // Falls back to document.body when #container is missing
  h.api.destroyUI();
  const hBody = makeUiHarness({
    hash: "#/",
    noContainer: true,
    videoPlayer: null,
    cfg: { enableScreenDimming: true, dimmingOpacity: 0.4, dimmingTimeout: 2 },
  });
  hBody.api.initUI();
  hBody.runTimersUpTo(2000);
  assert.equal(Number(hBody.bodyProps.opacity).toFixed(1), "0.6", "dims document.body when #container is absent");
  hBody.api.destroyUI();
});

test("ui.js enableFixedUI dynamic toggle OFF unsubscribes body class observer and restores legacyApplicationQuality", () => {
  const h = makeUiHarness({
    initialBodyClasses: ["app-quality-root"],
    cfg: { enableFixedUI: true },
  });
  h.api.initUI();

  assert.equal(h.tectonicConfig.clientData.legacyApplicationQuality, "full-animation");
  assert.equal(h.bodyClasses.has("app-quality-root"), false);

  h.configChangeEmitter.emit("enableFixedUI", false);
  assert.equal(h.getBodyClassUnsubCount(), 1, "unsubBodyClass cleaned up");
  assert.equal(h.tectonicConfig.clientData.legacyApplicationQuality, "limited-memory", "legacyApplicationQuality restored");

  // Re-adding app-quality-root must no longer be stripped
  h.bodyClasses.add("app-quality-root");
  h.triggerBodyClass();
  assert.equal(h.bodyClasses.has("app-quality-root"), true);
  h.api.destroyUI();
});

test("ui.js launchToOnStartup supports JSON commands and plain tab names with deferred retry", () => {
  const h = makeUiHarness({
    hash: "#/",
    resolverReady: false,
    cfg: { launchToOnStartup: "subscriptions" },
    onResolveCommand(cmd, loc) {
      loc.hash = "#/browse?c=" + cmd.browseEndpoint.browseId;
    },
  });

  // Verify parseLaunchToCommand for all required tab names and JSON
  assert.deepEqual(h.api.parseLaunchToCommand("subscriptions"), { browseEndpoint: { browseId: "FEsubscriptions" } });
  assert.deepEqual(h.api.parseLaunchToCommand("history"), { browseEndpoint: { browseId: "FEhistory" } });
  assert.deepEqual(h.api.parseLaunchToCommand("library"), { browseEndpoint: { browseId: "FElibrary" } });
  assert.deepEqual(h.api.parseLaunchToCommand("music"), { browseEndpoint: { browseId: "FEtopics_music" } });
  assert.deepEqual(h.api.parseLaunchToCommand("gaming"), { browseEndpoint: { browseId: "FEtopics_gaming" } });
  assert.deepEqual(h.api.parseLaunchToCommand("home"), { browseEndpoint: { browseId: "FEwhat_to_watch" } });
  assert.deepEqual(
    h.api.parseLaunchToCommand('{"browseEndpoint":{"browseId":"FEhistory"}}'),
    { browseEndpoint: { browseId: "FEhistory" } },
  );

  h.api.initUI();
  assert.equal(h.resolvedCommands.length, 0, "does not fire synchronously on early boot");

  // First timer at 600ms skips because resolver is not ready yet
  h.runTimersUpTo(600);
  assert.equal(h.resolvedCommands.length, 0);

  // Resolver becomes ready before 1500ms retry
  h.setResolverReady(true);
  h.runTimersUpTo(1500);
  assert.equal(h.resolvedCommands.length, 1);
  assert.deepEqual(h.resolvedCommands[0], { browseEndpoint: { browseId: "FEsubscriptions" } });
  assert.equal(h.loc.hash, "#/browse?c=FEsubscriptions");

  // 3000ms timer should not dispatch again because target route was reached
  h.runTimersUpTo(3000);
  assert.equal(h.resolvedCommands.length, 1);
  h.api.destroyUI();
});

test("ui.js reloadHomeOnStartup dispatches FEwhat_to_watch refresh even when already on #/", () => {
  const h = makeUiHarness({
    hash: "#/",
    cfg: { reloadHomeOnStartup: true },
  });
  h.api.initUI();
  h.runTimersUpTo(600);
  assert.equal(h.resolvedCommands.length, 1);
  assert.deepEqual(h.resolvedCommands[0], { browseEndpoint: { browseId: "FEwhat_to_watch" } });
  h.api.destroyUI();
});

// ---- 4. theme.js direct themePreset reactivity ----

test("theme.js resolves themePreset colors on boot and reacts immediately to direct configWrite('themePreset', 'navy')", () => {
  const src =
    blankSyntax(read("mods/shared/scheduler.js")) +
    "\n" +
    blankSyntax(read("mods/shared/eventBus.js")) +
    "\n" +
    blankSyntax(read("mods/shared/styleManager.js")) +
    "\n" +
    blankSyntax(read("mods/ui/theme.js")).replace(/export default updateStyle;?/, "") +
    "\nreturn { initTheme, destroyTheme, updateStyle, THEME_PRESET_COLORS };";

  const cfg = {
    useCustomBackground: false,
    routeBackgroundUrl: "",
    routeColor: "#0f0f0f",
    themePreset: "default",
    textTheme: "default",
  };
  const listeners = [];
  const configChangeEmitter = {
    addEventListener(type, fn) {
      if (type === "configChange") listeners.push(fn);
    },
    removeEventListener(type, fn) {
      const idx = listeners.indexOf(fn);
      if (idx !== -1) listeners.splice(idx, 1);
    },
    emit(key, value) {
      cfg[key] = value;
      for (const fn of listeners.slice()) fn({ detail: { key, value } });
    },
  };

  let styleEl = null;
  const head = {
    children: [],
    appendChild(n) {
      this.children.push(n);
      styleEl = n;
    },
  };
  const doc = {
    head,
    createElement: () => ({ textContent: "", id: "" }),
    getElementById: (id) => (styleEl && styleEl.id === id ? styleEl : null),
    querySelector: () => null,
  };

  const api = new Function(
    "configRead",
    "configChangeEmitter",
    "document",
    "window",
    "getComputedStyle",
    "setTimeout",
    src,
  )(
    (k) => cfg[k],
    configChangeEmitter,
    doc,
    { addEventListener() {}, removeEventListener() {} },
    () => ({ color: "rgb(255,255,255)" }),
    () => 0,
  );

  api.initTheme();
  assert.ok(styleEl.textContent.indexOf("--axo-bg: #0f0f0f;") !== -1);

  // Direct configWrite("themePreset", "navy") without touching routeColor
  configChangeEmitter.emit("themePreset", "navy");
  assert.ok(styleEl.textContent.indexOf("--axo-bg: #0d1b2a;") !== -1, styleEl.textContent);

  // Direct routeColor change overrides preset
  configChangeEmitter.emit("routeColor", "#112233");
  assert.ok(styleEl.textContent.indexOf("--axo-bg: #112233;") !== -1, styleEl.textContent);

  // Another direct themePreset change overrides again
  configChangeEmitter.emit("themePreset", "darkRed");
  assert.ok(styleEl.textContent.indexOf("--axo-bg: #3b0505;") !== -1, styleEl.textContent);

  api.destroyTheme();
});

// ---- 5. lowMemoryMode.js persistence against YouTube mutation/replacement ----

test("lowMemoryMode.js keeps enable_memory_saving_mode true across feature_switches mutations and restores when disabled", () => {
  const src =
    blankSyntax(read("mods/features/lowMemoryMode.js")) +
    "\nreturn { initLowMemoryMode, destroyLowMemoryMode };";

  let lowMem = true;
  const win = {};
  const api = new Function("isLowMemory", "window", src)(() => lowMem, win);

  api.initLowMemoryMode();
  win.environment = { feature_switches: { enable_memory_saving_mode: false } };
  assert.equal(win.environment.feature_switches.enable_memory_saving_mode, true);

  // YouTube mutates the property directly after assignment
  win.environment.feature_switches.enable_memory_saving_mode = false;
  assert.equal(win.environment.feature_switches.enable_memory_saving_mode, true);

  // YouTube replaces feature_switches with a brand new object
  win.environment.feature_switches = { enable_memory_saving_mode: false, other_flag: 42 };
  assert.equal(win.environment.feature_switches.enable_memory_saving_mode, true);
  assert.equal(win.environment.feature_switches.other_flag, 42);

  // Disabling low memory mode cleanly restores YouTube's underlying false value
  lowMem = false;
  assert.equal(win.environment.feature_switches.enable_memory_saving_mode, false);

  // Re-enabling immediately returns true again
  lowMem = true;
  assert.equal(win.environment.feature_switches.enable_memory_saving_mode, true);

  api.destroyLowMemoryMode();
});
