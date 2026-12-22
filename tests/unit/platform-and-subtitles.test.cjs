"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { blankSyntax } = require("../support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..", "..");

// ── 1. overlayState.js + pauseOnBlur.js Auto-Resume on Menu Close ────────────
function loadPauseOnBlur(initialConfig) {
  const selectorsSrc = blankSyntax(
    fs.readFileSync(path.join(ROOT, "mods/shared/ytSelectors.js"), "utf8"),
  );
  const overlaySrc = blankSyntax(
    fs.readFileSync(path.join(ROOT, "mods/features/overlayState.js"), "utf8"),
  );
  const pauseSrc =
    blankSyntax(fs.readFileSync(path.join(ROOT, "mods/shared/scheduler.js"), "utf8")) + "\n" +
    blankSyntax(fs.readFileSync(path.join(ROOT, "mods/shared/eventBus.js"), "utf8")) + "\n" +
    blankSyntax(fs.readFileSync(path.join(ROOT, "mods/features/pauseOnBlur.js"), "utf8") + "\n;initPauseOnBlur();");

  const config = Object.assign(
    { enablePauseOnBlur: true, enableAutoResumeOnMenuClose: true },
    initialConfig || {},
  );
  const timers = [];
  let nextTimerId = 1;
  const winListeners = {};
  const docListeners = {};
  const videoIdWatchers = [];
  const configListeners = [];

  const state = {
    videoId: "vid-1",
    paused: false,
    playerState: 1, // 1 = playing, 2 = paused
    pauseCalls: 0,
    playCalls: 0,
    hidden: false,
    openDomOverlay: false,
    domPanels: null,
    domPopups: null,
  };

  const fakePlayer = {
    getPlayerState: () => state.playerState,
    getVideoData: () => ({ video_id: state.videoId }),
    pauseVideo: () => {
      state.pauseCalls += 1;
      state.paused = true;
      state.playerState = 2;
    },
    playVideo: () => {
      state.playCalls += 1;
      state.paused = false;
      state.playerState = 1;
    },
  };

  const fakeVideo = {
    tagName: "VIDEO",
    get paused() {
      return state.paused;
    },
    ended: false,
    pause: () => {
      state.pauseCalls += 1;
      state.paused = true;
      state.playerState = 2;
    },
    play: () => {
      state.playCalls += 1;
      state.paused = false;
      state.playerState = 1;
    },
  };

  const fakeDoc = {
    get hidden() {
      return state.hidden;
    },
    querySelector: (sel) => {
      if (sel.includes("shorts-page") || sel.includes("browse-page") || sel.includes("search-page") || sel.includes("inline-preview-player")) return null;
      if (state.domPanels !== null && sel.includes("engagement-panel")) return state.domPanels[0] || null;
      if (state.domPopups !== null && sel.includes("popup-container")) return state.domPopups[0] || null;
      return state.openDomOverlay ? { querySelector: () => null } : null;
    },
    querySelectorAll: (sel) => {
      if (sel.includes("shorts-page") || sel.includes("browse-page") || sel.includes("search-page") || sel.includes("inline-preview-player")) return [];
      if (state.domPanels !== null && sel.includes("engagement-panel")) return state.domPanels;
      if (state.domPopups !== null && sel.includes("popup-container")) return state.domPopups;
      return state.openDomOverlay ? [{ querySelector: () => null }] : [];
    },
    addEventListener: (type, fn) => {
      docListeners[type] = docListeners[type] || [];
      docListeners[type].push(fn);
    },
  };

  const fakeWin = {
    location: { hash: "#/watch?v=vid1", href: "https://www.youtube.com/tv#/watch?v=vid1" },
    addEventListener: (type, fn) => {
      winListeners[type] = winListeners[type] || [];
      winListeners[type].push(fn);
    },
  };

  const overlayMod = new Function(
    overlaySrc + "\nreturn { classifyOverlayCommand, isOverlayOpenCommand, isOverlayCloseCommand };",
  )();

  const fakeConfigEmitter = {
    addEventListener: (type, fn) => {
      if (type === "configChange") configListeners.push(fn);
    },
  };
  const pauseMod = new Function(
    "configRead",
    "configChangeEmitter",
    "getCurrentPlayer",
    "getCurrentVideo",
    "getPlayerVideoId",
    "watchVideoId",
    "isOverlayOpenCommand",
    "isOverlayCloseCommand",
    "subscribeVisibility",
    "document",
    "window",
    "setTimeout",
    "clearTimeout",
    selectorsSrc + "\n" + pauseSrc + "\nreturn { handleOverlayCommand, pauseForOpenedOverlay, getPauseOnBlurState };",
  )(
    (k) => config[k],
    fakeConfigEmitter,
    () => fakePlayer,
    () => fakeVideo,
    (p) => (p && p.getVideoData ? p.getVideoData().video_id : state.videoId),
    (fn) => videoIdWatchers.push(fn),
    overlayMod.isOverlayOpenCommand,
    overlayMod.isOverlayCloseCommand,
    (fn, opts) => {
      const target = (opts && opts.target) || fakeDoc;
      target.addEventListener("visibilitychange", fn, !!(opts && opts.capture));
      return () => {};
    },
    fakeDoc,
    fakeWin,
    (fn, ms) => {
      const id = nextTimerId++;
      timers.push({ id, fn, ms, cleared: false });
      return id;
    },
    (id) => {
      for (const t of timers) {
        if (t.id === id) t.cleared = true;
      }
    },
  );

  return {
    config,
    state,
    overlayMod,
    pauseMod,
    flushTimers: () => {
      const pending = timers.splice(0);
      for (const t of pending) {
        if (!t.cleared) t.fn();
      }
    },
    emitVisibility: (hidden) => {
      state.hidden = hidden;
      (docListeners.visibilitychange || []).forEach((fn) =>
        fn({ stopImmediatePropagation() {} }),
      );
    },
    emitKeydown: (keyCode, key) => {
      (winListeners.keydown || []).forEach((fn) => fn({ keyCode, which: keyCode, key }));
    },
    emitVideoPlaying: () => {
      state.paused = false;
      state.playerState = 1;
      (docListeners.playing || []).forEach((fn) => fn({ target: fakeVideo }));
    },
    changeVideo: (nextId) => {
      state.videoId = nextId;
      videoIdWatchers.forEach((fn) => fn(nextId));
    },
    setConfig: (key, value) => {
      config[key] = value;
      configListeners.forEach((fn) => fn({ detail: { key, value } }));
    },
  };
}

// ── Helper to load mods/platforms/* cleanly in Node without Rollup JSON plugin ─
async function loadPlatforms(hooks) {
  const webosShared = await import(pathToFileURL(path.join(ROOT, "mods/shared/webos.js")).href);
  const readMod = (rel) =>
    blankSyntax(fs.readFileSync(path.join(ROOT, rel), "utf8")).replace(
      /^export default /gm,
      "const __default = ",
    );

  const webosInitCalls = [];
  const tizenMod = new Function(
    "initTizenRemoteShortcuts",
    "destroyTizenRemoteShortcuts",
    "initTizenPowerAndTuning",
    "destroyTizenPowerAndTuning",
    "getTizenHardwareProfile",
    readMod("mods/platforms/tizen/index.js") +
      "\nreturn { default: tizenPlatform, id, label, capabilities, detect, setUserAgent, exitApp, init, destroy };",
  )(() => true, () => true, () => true, () => true, () => null);

  const webosMod = new Function(
    "isWebOS",
    "getWebOSVersion",
    "extractLaunchParams",
    "hasLaunchTarget",
    "handleWebOSLaunch",
    "initWebOSRelaunch",
    "initWebOSCastBlock",
    "isWebOSSimulator",
    "initWebOSScreensaverFix",
    "initWebOSMagicRemote",
    "destroyWebOSMagicRemote",
    "initWebOSLunaBridge",
    "destroyWebOSLunaBridge",
    "getWebOSHardwareProfile",
    "showLunaToast",
    readMod("mods/platforms/webos/index.js") +
      "\nreturn { default: webosPlatform, id, label, capabilities, detect, getWebOSVersion, isWebOS25, isLegacyWebOS, isWebOSSimulator, extractLaunchParams, hasLaunchTarget, handleWebOSLaunch, init, destroy };",
  )(
    webosShared.isWebOS,
    webosShared.getWebOSVersion,
    webosShared.extractLaunchParams,
    webosShared.hasLaunchTarget,
    webosShared.handleWebOSLaunch,
    (hooks && hooks.initWebOSRelaunch) || (() => webosInitCalls.push("relaunch")),
    (hooks && hooks.initWebOSCastBlock) || (() => webosInitCalls.push("castBlock")),
    () => false,
    (hooks && hooks.initWebOSScreensaverFix) || (() => webosInitCalls.push("screensaver")),
    () => true,
    () => true,
    () => true,
    () => true,
    () => null,
    () => false,
  );

  const androidMod = new Function(
    "isWebOS",
    "initAndroidBridge",
    "destroyAndroidBridge",
    "getHardwareCodecs",
    "initAndroidMediaSession",
    "destroyAndroidMediaSession",
    "initAndroidHomeChannel",
    "destroyAndroidHomeChannel",
    readMod("mods/platforms/android/index.js") +
      "\nreturn { default: androidPlatform, id, label, capabilities, detect, init, destroy };",
  )(webosShared.isWebOS, () => true, () => true, () => null, () => true, () => true, () => true, () => true);

  const registry = new Function(
    "tizenPlatform",
    "webosPlatform",
    "androidPlatform",
    readMod("mods/platforms/index.js") +
      "\nreturn { PLATFORMS, detectPlatform, getPlatform, getPlatformCapabilities, isTizen, isWebOS, isAndroid, initActivePlatform };",
  )(tizenMod.default, webosMod.default, androidMod.default);

  return { registry, tizen: tizenMod, webos: webosMod, android: androidMod, webosInitCalls };
}

test("isOverlayCloseCommand detects POPUP_BACK, hideEngagementPanelEndpoint, closePopupAction, and nested executor commands", () => {
  const { overlayMod } = loadPauseOnBlur();
  assert.equal(overlayMod.isOverlayCloseCommand({ signalAction: { signal: "POPUP_BACK" } }), true);
  assert.equal(overlayMod.isOverlayCloseCommand({ hideEngagementPanelEndpoint: { panelIdentifier: "comments" } }), true);
  assert.equal(overlayMod.isOverlayCloseCommand({ closePopupAction: { popupId: "menu" } }), true);
  assert.equal(
    overlayMod.isOverlayCloseCommand({
      commandExecutorCommand: {
        commands: [{ customAction: { action: "NOOP" } }, { signalAction: { signal: "POPUP_BACK" } }],
      },
    }),
    true,
  );
  assert.equal(overlayMod.isOverlayCloseCommand({ signalAction: { signal: "RELOAD_PAGE" } }), false);
  assert.equal(overlayMod.isOverlayCloseCommand(null), false);
});

test("pauseOnBlur auto-resumes when AxoTube paused a playing video and menu closes", () => {
  const h = loadPauseOnBlur({ enablePauseOnBlur: true, enableAutoResumeOnMenuClose: true });
  h.pauseMod.handleOverlayCommand({ openPopupAction: { popupType: "MODAL", popup: {} } });
  assert.equal(h.state.pauseCalls, 1);
  assert.equal(h.pauseMod.getPauseOnBlurState().pausedByAxoTube, true);

  h.pauseMod.handleOverlayCommand({ signalAction: { signal: "POPUP_BACK" } });
  h.flushTimers();
  assert.equal(h.state.playCalls, 1, "resumes playback after POPUP_BACK");
  assert.equal(h.pauseMod.getPauseOnBlurState().pausedByAxoTube, false);

  // Also works for hideEngagementPanelEndpoint
  h.pauseMod.handleOverlayCommand({ showEngagementPanelEndpoint: { panelIdentifier: "comments" } });
  assert.equal(h.state.pauseCalls, 2);
  h.pauseMod.handleOverlayCommand({ hideEngagementPanelEndpoint: { panelIdentifier: "comments" } });
  h.flushTimers();
  assert.equal(h.state.playCalls, 2, "resumes playback after hideEngagementPanelEndpoint");
});

test("pauseOnBlur does NOT auto-resume if the user manually paused before opening the menu", () => {
  const h = loadPauseOnBlur({ enablePauseOnBlur: true, enableAutoResumeOnMenuClose: true });
  h.state.paused = true;
  h.state.playerState = 2;

  h.pauseMod.handleOverlayCommand({ openPopupAction: { popupType: "MODAL", popup: {} } });
  assert.equal(h.state.pauseCalls, 0);
  assert.equal(h.pauseMod.getPauseOnBlurState().pausedByAxoTube, false);

  h.pauseMod.handleOverlayCommand({ signalAction: { signal: "POPUP_BACK" } });
  h.flushTimers();
  assert.equal(h.state.playCalls, 0, "user-paused video stays paused");
});

test("pauseOnBlur does NOT auto-resume after navigating to a different video", () => {
  const h = loadPauseOnBlur({ enablePauseOnBlur: true, enableAutoResumeOnMenuClose: true });
  h.pauseMod.handleOverlayCommand({ openPopupAction: { popupType: "MODAL", popup: {} } });
  assert.equal(h.pauseMod.getPauseOnBlurState().pausedByAxoTube, true);

  h.changeVideo("vid-2");
  assert.equal(h.pauseMod.getPauseOnBlurState().pausedByAxoTube, false);

  h.pauseMod.handleOverlayCommand({ signalAction: { signal: "POPUP_BACK" } });
  h.flushTimers();
  assert.equal(h.state.playCalls, 0, "does not resume a different video");
});

test("pauseOnBlur respects enableAutoResumeOnMenuClose toggle and DOM overlay check", () => {
  // Toggle off -> never resumes
  const off = loadPauseOnBlur({ enablePauseOnBlur: true, enableAutoResumeOnMenuClose: false });
  off.pauseMod.handleOverlayCommand({ openPopupAction: { popupType: "MODAL", popup: {} } });
  assert.equal(off.state.pauseCalls, 1);
  off.pauseMod.handleOverlayCommand({ signalAction: { signal: "POPUP_BACK" } });
  off.flushTimers();
  assert.equal(off.state.playCalls, 0, "stays paused when enableAutoResumeOnMenuClose is false");

  // Another overlay still open in DOM -> waits and does not resume
  const stacked = loadPauseOnBlur({ enablePauseOnBlur: true, enableAutoResumeOnMenuClose: true });
  stacked.pauseMod.handleOverlayCommand({ openPopupAction: { popupType: "MODAL", popup: {} } });
  stacked.state.openDomOverlay = true;
  stacked.pauseMod.handleOverlayCommand({ signalAction: { signal: "POPUP_BACK" } });
  stacked.flushTimers();
  assert.equal(stacked.state.playCalls, 0, "does not resume while another overlay is still open");

  // Once DOM overlay is gone and Back key fires, resumes cleanly
  stacked.state.openDomOverlay = false;
  stacked.emitKeydown(27, "Escape");
  stacked.flushTimers();
  assert.equal(stacked.state.playCalls, 1, "resumes after DOM-only Back/Escape close");
});

test("pauseOnBlur resumes on visibilitychange return and clears state on manual play", () => {
  const h = loadPauseOnBlur({ enablePauseOnBlur: true, enableAutoResumeOnMenuClose: true });
  h.emitVisibility(true);
  assert.equal(h.state.pauseCalls, 1);
  assert.equal(h.pauseMod.getPauseOnBlurState().pausedByAxoTube, true);

  h.emitVisibility(false);
  h.flushTimers();
  assert.equal(h.state.playCalls, 1, "resumes when returning to foreground");

  // Manual play clears pausedByAxoTube
  h.pauseMod.handleOverlayCommand({ openPopupAction: { popupType: "MODAL", popup: {} } });
  assert.equal(h.pauseMod.getPauseOnBlurState().pausedByAxoTube, true);
  h.emitVideoPlaying();
  assert.equal(h.pauseMod.getPauseOnBlurState().pausedByAxoTube, false);
});

// ── 2. Platform Modularization (mods/platforms/) ─────────────────────────────
test("mods/platforms/ detects tizen, webos, android, and browser with accurate capabilities", async () => {
  const { registry, tizen, webos } = await loadPlatforms();

  // Tizen
  const tizenWin = {
    tizen: {
      websetting: { setUserAgentString(ua) { this.lastUa = ua; } },
      application: { getCurrentApplication: () => ({ exit() { tizenWin.exited = true; } }) },
    },
  };
  assert.equal(registry.detectPlatform(tizenWin, { userAgent: "Tizen 4.0" }).id, "tizen");
  assert.equal(registry.isTizen(tizenWin, {}), true);
  assert.equal(registry.isWebOS(tizenWin, {}), false);
  assert.deepEqual(registry.getPlatformCapabilities(tizenWin, {}), {
    hasLocalProxy: true,
    hasControlServer: true,
    hasNativeUpdater: true,
    hasDialCasting: true,
    supportsUserAgentOverride: true,
    hasHardwareBackKey: true,
    supportsColorKeys: true,
    supportsExtendedRemoteKeys: true,
    supportsScreenWake: true,
    supportsFrameRateSwitch: false,
    supportsSystemPip: false,
    supportsMagicRemote: false,
    supportsNativeToast: false,
    supportsSmartHubPreview: true,
    supportsHomeChannel: false,
  });
  assert.equal(tizen.setUserAgent("TestUA", tizenWin), true);
  assert.equal(tizenWin.tizen.websetting.lastUa, "TestUA");
  assert.equal(tizen.exitApp(tizenWin), true);
  assert.equal(tizenWin.exited, true);

  // webOS
  const webosWin = { webOSSystem: {} };
  const webosNav = { userAgent: "Mozilla/5.0 (Web0S; Linux/SmartTV) webOS.TV-2025" };
  assert.equal(registry.detectPlatform(webosWin, webosNav).id, "webos");
  assert.equal(registry.isWebOS(webosWin, webosNav), true);
  assert.deepEqual(registry.getPlatformCapabilities(webosWin, webosNav), {
    hasLocalProxy: false,
    hasControlServer: true,
    hasNativeUpdater: false,
    hasDialCasting: true,
    supportsUserAgentOverride: false,
    hasHardwareBackKey: true,
    supportsColorKeys: true,
    supportsExtendedRemoteKeys: false,
    supportsScreenWake: false,
    supportsFrameRateSwitch: false,
    supportsSystemPip: false,
    supportsMagicRemote: true,
    supportsNativeToast: true,
    supportsSmartHubPreview: false,
    supportsHomeChannel: false,
  });
  assert.equal(webos.isWebOS25(webosNav.userAgent), true);
  assert.equal(webos.isLegacyWebOS("Mozilla/5.0 (Web0S; Linux/SmartTV) webOS.TV-2018"), true);

  // Android TV
  const androidWin = { AndroidBridge: {} };
  const androidNav = { userAgent: "Mozilla/5.0 (Linux; Android 12; AFTMM)" };
  assert.equal(registry.detectPlatform(androidWin, androidNav).id, "android");
  assert.equal(registry.isAndroid(androidWin, androidNav), true);
  assert.deepEqual(registry.getPlatformCapabilities(androidWin, androidNav), {
    hasLocalProxy: true,
    hasControlServer: true,
    hasNativeUpdater: true,
    hasDialCasting: true,
    supportsUserAgentOverride: false,
    hasHardwareBackKey: true,
    supportsColorKeys: false,
    supportsExtendedRemoteKeys: false,
    supportsScreenWake: false,
    supportsFrameRateSwitch: true,
    supportsSystemPip: true,
    supportsMagicRemote: false,
    supportsNativeToast: false,
    supportsSmartHubPreview: false,
    supportsHomeChannel: true,
  });

  // Browser fallback
  const browserWin = {};
  const browserNav = { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/120.0.0.0" };
  assert.equal(registry.detectPlatform(browserWin, browserNav).id, "browser");
  assert.deepEqual(registry.getPlatformCapabilities(browserWin, browserNav), {
    hasLocalProxy: false,
    hasControlServer: false,
    hasNativeUpdater: false,
    hasDialCasting: false,
    supportsUserAgentOverride: false,
    hasHardwareBackKey: false,
    supportsColorKeys: false,
    supportsExtendedRemoteKeys: false,
    supportsScreenWake: false,
    supportsFrameRateSwitch: false,
    supportsSystemPip: false,
    supportsMagicRemote: false,
    supportsNativeToast: false,
    supportsSmartHubPreview: false,
    supportsHomeChannel: false,
  });
});

test("initActivePlatform initializes ONLY the active platform module", async () => {
  const { registry, webosInitCalls } = await loadPlatforms();
  const calls = [];
  for (const id of Object.keys(registry.PLATFORMS)) {
    const orig = registry.PLATFORMS[id].init;
    registry.PLATFORMS[id].init = () => {
      calls.push(id);
      return orig();
    };
  }

  // Android TV only initializes android (not webOS hooks)
  const activeAndroid = registry.initActivePlatform({ AndroidBridge: {} }, { userAgent: "Android" });
  assert.equal(activeAndroid.id, "android");
  assert.deepEqual(calls, ["android"]);
  assert.deepEqual(webosInitCalls, []);

  // webOS initializes webOS relaunch + cast block + screensaver fix once (idempotent)
  const activeWebOS = registry.initActivePlatform({ webOSSystem: {} }, { userAgent: "Web0S" });
  assert.equal(activeWebOS.id, "webos");
  assert.deepEqual(calls, ["android", "webos"]);
  assert.deepEqual(webosInitCalls, ["relaunch", "castBlock", "screensaver"]);

  // Second call to webos.init() is idempotent
  registry.PLATFORMS.webos.init();
  assert.deepEqual(webosInitCalls, ["relaunch", "castBlock", "screensaver"]);
});

test("pauseOnBlur clears pausedByAxoTube immediately when setting is disabled", () => {
  const h = loadPauseOnBlur({ enablePauseOnBlur: true, enableAutoResumeOnMenuClose: true });
  h.pauseMod.handleOverlayCommand({ openPopupAction: { popupType: "MODAL", popup: {} } });
  assert.equal(h.pauseMod.getPauseOnBlurState().pausedByAxoTube, true);

  // Disabling enableAutoResumeOnMenuClose clears pausedByAxoTube immediately
  h.setConfig("enableAutoResumeOnMenuClose", false);
  assert.equal(h.pauseMod.getPauseOnBlurState().pausedByAxoTube, false);

  // Re-enabling it later must NOT revive stale state and resume
  h.setConfig("enableAutoResumeOnMenuClose", true);
  h.pauseMod.handleOverlayCommand({ signalAction: { signal: "POPUP_BACK" } });
  h.flushTimers();
  assert.equal(h.state.playCalls, 0, "stale pause state was cleared on disable");
});

test("pauseOnBlur handles nested popups/panels and compound close+open commands without premature resume", () => {
  const h = loadPauseOnBlur({ enablePauseOnBlur: true, enableAutoResumeOnMenuClose: true });
  // Open parent menu -> pauses video
  h.pauseMod.pauseForOpenedOverlay({ customAction: { action: "AXO_SETTINGS_SHOW" } });
  assert.equal(h.state.pauseCalls, 1);
  assert.equal(h.pauseMod.getPauseOnBlurState().pausedByAxoTube, true);

  // Compound command that closes child and opens another submenu must NOT schedule resume
  h.pauseMod.handleOverlayCommand({
    commandExecutorCommand: {
      commands: [
        { signalAction: { signal: "POPUP_BACK" } },
        { customAction: { action: "SETTINGS_OPEN" } },
      ],
    },
  });
  h.flushTimers();
  assert.equal(h.state.playCalls, 0, "compound close+open does not resume");

  // Two panels in DOM: first is closing (frHKed), second parent panel is still open
  const closingPanel = {
    getAttribute: (k) => (k === "aria-hidden" ? "true" : null),
    querySelector: () => ({ getAttribute: (k) => (k === "aria-hidden" ? "true" : null), classList: { contains: () => false } }),
  };
  const openParentPanel = {
    querySelector: () => ({ classList: { contains: () => false } }),
  };
  h.state.domPanels = [closingPanel, openParentPanel];
  h.state.domPopups = [];
  h.pauseMod.handleOverlayCommand({ signalAction: { signal: "POPUP_BACK" } });
  h.flushTimers();
  assert.equal(h.state.playCalls, 0, "does not resume while parent panel is still open behind closing child");
  assert.equal(h.pauseMod.getPauseOnBlurState().pausedByAxoTube, true);

  // Once parent panel also closes, closing resumes playback
  h.state.domPanels = [closingPanel];
  h.pauseMod.handleOverlayCommand({ hideEngagementPanelEndpoint: { panelIdentifier: "comments" } });
  h.flushTimers();
  assert.equal(h.state.playCalls, 1, "resumes once all parent overlays are closed");
});

test("pauseOnBlur visibilitychange does NOT resume if user manually paused before blur", () => {
  const h = loadPauseOnBlur({ enablePauseOnBlur: true, enableAutoResumeOnMenuClose: true });
  h.state.paused = true;
  h.state.playerState = 2;

  h.emitVisibility(true);
  assert.equal(h.state.pauseCalls, 0);
  assert.equal(h.pauseMod.getPauseOnBlurState().pausedByAxoTube, false);

  h.emitVisibility(false);
  h.flushTimers();
  assert.equal(h.state.playCalls, 0, "manually paused video stays paused on foreground return");
});

test("webosRelaunch, webosCastBlock, and webosScreensaverFix do NOT auto-execute on import", () => {
  const relaunchSrc = fs.readFileSync(path.join(ROOT, "mods/platforms/webos/relaunch.js"), "utf8");
  const castSrc = fs.readFileSync(path.join(ROOT, "mods/platforms/webos/castBlock.js"), "utf8");
  const ssSrc = fs.readFileSync(path.join(ROOT, "mods/platforms/webos/screensaverFix.js"), "utf8");

  assert.doesNotMatch(relaunchSrc, /^if\s*\(isWebOS\(\)\)/m, "webosRelaunch must not auto-execute on import");
  assert.doesNotMatch(castSrc, /^if\s*\(isWebOS\(\)/m, "webosCastBlock must not auto-execute on import");
  assert.doesNotMatch(ssSrc, /^if\s*\(isWebOS\(\)\)/m, "webosScreensaverFix must not auto-execute on import");
});

test("Tizen platform detects Samsung TV on localhost:8081 proxy origin even without window.tizen or Tizen UA", async () => {
  const { registry } = await loadPlatforms();
  assert.equal(registry.detectPlatform({ location: { port: "8081" } }, { userAgent: "Mozilla/5.0 Cobalt/22" }).id, "tizen");
  assert.equal(registry.detectPlatform({}, { userAgent: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.0)" }).id, "tizen");
  assert.equal(registry.detectPlatform({ location: { port: "8081" } }, { userAgent: "Mozilla/5.0 Android TV" }).id, "android");
  assert.equal(registry.detectPlatform({}, { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/120" }).id, "browser");
});
