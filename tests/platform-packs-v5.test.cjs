"use strict";
// Platform-Specific Feature Packs (Wave 2 / v5) verification:
//   - Shared remote shortcut dispatcher (all 8 actions + toasts + text-input guard)
//   - Pack 1: Samsung Tizen remoteShortcuts + powerAndTuning
//   - Pack 2: Android TV bridge + mediaSession + autoFrameRate + codecPreference + pictureInPicture
//             + MainActivity.java & AndroidManifest.xml static verification
//   - Pack 3: LG webOS magicRemote + lunaBridge
const test = require("node:test");
const { injectRuntimeBuses } = require("./support/runtime-buses.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function stripEsm(src) {
  return src
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
}

function makeEventBus() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatch(type, evt) {
      const list = (listeners.get(type) || []).slice();
      for (const fn of list) fn(evt);
    },
    count(type) {
      return (listeners.get(type) || []).length;
    },
  };
}

function makeLocalStorage(initial) {
  const store = Object.assign({}, initial || {});
  return {
    getItem(k) {
      return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null;
    },
    setItem(k, v) {
      store[k] = String(v);
    },
    removeItem(k) {
      delete store[k];
    },
    _store: store,
  };
}

// ── Shared Remote Shortcut Dispatcher ────────────────────────────────────────

function loadSharedShortcuts() {
  const src = stripEsm(read("mods/platforms/shared/remoteShortcuts/helpers.js")) + "\n" + stripEsm(read("mods/platforms/shared/remoteShortcuts/handlers.js")) + "\n" + stripEsm(read("mods/platforms/shared/remoteShortcuts.js"));
  const ctx = injectRuntimeBuses(vm.createContext({
    configRead: () => undefined,
    configWrite: () => true,
    showToast: () => {},
    showVideoDetailsModal: () => {},
    playNextInQueue: () => false,
    playPrevInQueue: () => false,
    getCurrentPlayer: () => null,
    getCurrentVideo: () => null,
    getPlayerVideoId: () => null,
    t: () => "",
    Math,
    Number,
    String,
    Array,
    Object,
    isFinite,
    console,
  }));
  vm.runInContext(
    src +
      "\n;globalThis.__out = { REMOTE_SHORTCUT_ACTIONS, isTextInputFocused, dispatchShortcutAction };",
    ctx,
    { filename: "remoteShortcuts.js" },
  );
  return ctx.__out;
}

test("shared remoteShortcuts dispatches all 8 customizable actions and shows toast notifications", () => {
  const mod = loadSharedShortcuts();
  assert.deepEqual(Array.from(mod.REMOTE_SHORTCUT_ACTIONS), [
    "none",
    "toggleSponsorBlock",
    "toggle2xSpeed",
    "openVideoDetails",
    "toggleForceEnglishSubtitles",
    "toggleSubtitles",
    "queueNext",
    "queuePrev",
    "toggleAudioMode",
    "jumpToHighlight",
    "undoSponsorSkip",
    "jumpToLiveEdge",
    "cycleCinemaZoom",
    "cycleLoop",
    "openShareQr",
    "refreshFeed",
    "cycleSleepTimer",
    "openChapterStrip",
    "nextChapter",
    "prevChapter",
    "cycleWebosAudioOutput",
  ]);

  const cfg = {
    enableSponsorBlock: true,
    videoSpeed: 1,
    autoSubtitleForceEnglishAuto: false,
    autoSubtitleLanguage: "en",
  };
  const toasts = [];
  let detailsOpened = null;
  let queuedNext = 0;
  let queuedPrev = 0;
  let activeTrack = null;

  const video = { playbackRate: 1 };
  const player = {
    getVideoData: () => ({ video_id: "vid123", title: "Demo Video", author: "AxoChannel" }),
    loadModule: () => {},
    getOption: (modName, key) => {
      if (key === "track") return activeTrack;
      if (key === "tracklist") return [{ languageCode: "en", displayName: "English" }];
      return null;
    },
    setOption: (modName, key, val) => {
      if (key === "track") activeTrack = val;
    },
  };

  const deps = {
    window: { location: { hash: "#/watch?v=vid123", href: "https://www.youtube.com/tv#/watch?v=vid123" } },
    configRead: (k) => cfg[k],
    configWrite: (k, v) => {
      cfg[k] = v;
      return true;
    },
    showToast: (title, sub) => toasts.push([title, sub]),
    showVideoDetailsModal: (d) => {
      detailsOpened = d;
    },
    playNextInQueue: () => {
      queuedNext += 1;
      return true;
    },
    playPrevInQueue: () => {
      queuedPrev += 1;
      return true;
    },
    getCurrentPlayer: () => player,
    getCurrentVideo: () => video,
    t: () => "",
  };

  assert.equal(mod.dispatchShortcutAction("none", deps), false);
  assert.equal(toasts.length, 0);

  // toggleSponsorBlock
  assert.equal(mod.dispatchShortcutAction("toggleSponsorBlock", deps), true);
  assert.equal(cfg.enableSponsorBlock, false);
  assert.equal(toasts[toasts.length - 1][0], "SponsorBlock");

  // toggle2xSpeed (1x -> 2x -> 1x)
  assert.equal(mod.dispatchShortcutAction("toggle2xSpeed", deps), true);
  assert.equal(cfg.videoSpeed, 2);
  assert.equal(video.playbackRate, 2);
  assert.equal(mod.dispatchShortcutAction("toggle2xSpeed", deps), true);
  assert.equal(cfg.videoSpeed, 1);
  assert.equal(video.playbackRate, 1);

  // openVideoDetails
  assert.equal(mod.dispatchShortcutAction("openVideoDetails", deps), true);
  assert.equal(detailsOpened.videoId, "vid123");
  assert.equal(detailsOpened.title, "Demo Video");

  // toggleForceEnglishSubtitles
  assert.equal(mod.dispatchShortcutAction("toggleForceEnglishSubtitles", deps), true);
  assert.equal(cfg.autoSubtitleForceEnglishAuto, true);

  // toggleSubtitles (off -> on -> off)
  assert.equal(mod.dispatchShortcutAction("toggleSubtitles", deps), true);
  assert.equal(activeTrack.languageCode, "en");
  assert.equal(mod.dispatchShortcutAction("toggleSubtitles", deps), true);
  assert.equal(Object.keys(activeTrack).length, 0);

  // queueNext & queuePrev
  assert.equal(mod.dispatchShortcutAction("queueNext", deps), true);
  assert.equal(queuedNext, 1);
  assert.equal(mod.dispatchShortcutAction("queuePrev", deps), true);
  assert.equal(queuedPrev, 1);

  // isTextInputFocused
  assert.equal(mod.isTextInputFocused({ activeElement: { tagName: "INPUT" } }), true);
  assert.equal(mod.isTextInputFocused({ activeElement: { tagName: "TEXTAREA" } }), true);
  assert.equal(mod.isTextInputFocused({ activeElement: { tagName: "DIV", isContentEditable: true } }), true);
  assert.equal(mod.isTextInputFocused({ activeElement: { tagName: "BODY" } }), false);
});

// ── Pack 1: Samsung Tizen ────────────────────────────────────────────────────

function loadTizenRemoteShortcuts() {
  const shared = loadSharedShortcuts();
  const src = stripEsm(read("mods/platforms/tizen/remoteShortcuts.js"));
  const ctx = injectRuntimeBuses(vm.createContext({
    configRead: () => "none",
    dispatchShortcutAction: shared.dispatchShortcutAction,
    isTextInputFocused: shared.isTextInputFocused,
    Array,
    Object,
    String,
    console,
  }));
  vm.runInContext(
    src +
      "\n;globalThis.__out = { TIZEN_REMOTE_KEYS, TIZEN_LEGACY_MEDIA_KEYS, TIZEN_KEYCODE_TO_SETTING, initTizenRemoteShortcuts, destroyTizenRemoteShortcuts };",
    ctx,
    { filename: "tizen/remoteShortcuts.js" },
  );
  return ctx.__out;
}

test("Tizen remoteShortcuts registers batch keys, maps 403-406/457/427/428, ignores inputs, and cleans up on destroy()", () => {
  const mod = loadTizenRemoteShortcuts();
  const doc = makeEventBus();
  doc.activeElement = { tagName: "BODY" };

  let batchRegistered = null;
  let batchUnregistered = null;
  const win = {
    tizen: {
      tvinputdevice: {
        registerKeyBatch: (keys) => {
          batchRegistered = keys;
        },
        unregisterKeyBatch: (keys) => {
          batchUnregistered = keys;
        },
      },
    },
  };

  const dispatched = [];
  const cfg = {
    remoteKeyRed: "toggleSponsorBlock",
    remoteKeyGreen: "toggle2xSpeed",
    remoteKeyYellow: "openVideoDetails",
    remoteKeyBlue: "toggleForceEnglishSubtitles",
    remoteKeyInfo: "openVideoDetails",
    remoteKeyChannelUp: "queueNext",
    remoteKeyChannelDown: "queuePrev",
  };

  assert.equal(
    mod.initTizenRemoteShortcuts({
      window: win,
      document: doc,
      configRead: (k) => cfg[k],
      dispatchShortcutAction: (a) => dispatched.push(a),
    }),
    true,
  );
  assert.deepEqual(Array.from(batchRegistered), Array.from(mod.TIZEN_REMOTE_KEYS));
  assert.equal(doc.count("keydown"), 1);

  for (const code of [403, 404, 405, 406, 457, 427, 428]) {
    doc.dispatch("keydown", { keyCode: code, preventDefault() {}, stopPropagation() {} });
  }
  assert.deepEqual(dispatched, [
    "toggleSponsorBlock",
    "toggle2xSpeed",
    "openVideoDetails",
    "toggleForceEnglishSubtitles",
    "openVideoDetails",
    "queueNext",
    "queuePrev",
  ]);

  // Ignore when typing in input
  doc.activeElement = { tagName: "INPUT" };
  doc.dispatch("keydown", { keyCode: 403, preventDefault() {}, stopPropagation() {} });
  assert.equal(dispatched.length, 7);

  // Destroy unregisters keys and removes listener
  assert.equal(mod.destroyTizenRemoteShortcuts(), true);
  assert.equal(doc.count("keydown"), 0);
  assert.deepEqual(Array.from(batchUnregistered), Array.from(mod.TIZEN_REMOTE_KEYS));

  // Per-key fallback for older Tizen 4 sets without registerKeyBatch
  const singleRegistered = [];
  const singleUnregistered = [];
  const legacyWin = {
    tizen: {
      tvinputdevice: {
        registerKey: (k) => singleRegistered.push(k),
        unregisterKey: (k) => singleUnregistered.push(k),
      },
    },
  };
  assert.equal(
    mod.initTizenRemoteShortcuts({
      window: legacyWin,
      document: doc,
      configRead: (k) => cfg[k],
      dispatchShortcutAction: () => {},
    }),
    true,
  );
  const expectedLegacyKeys = Array.from(mod.TIZEN_REMOTE_KEYS).concat(Array.from(mod.TIZEN_LEGACY_MEDIA_KEYS));
  assert.deepEqual(Array.from(singleRegistered), expectedLegacyKeys);
  mod.destroyTizenRemoteShortcuts();
  assert.deepEqual(Array.from(singleUnregistered), expectedLegacyKeys);
});

function loadTizenPowerAndTuning() {
  const src = stripEsm(read("mods/platforms/tizen/powerAndTuning.js"));
  const ctx = injectRuntimeBuses(vm.createContext({
    configRead: () => true,
    configWrite: () => true,
    configChangeEmitter: makeEventBus(),
    watchVideo: () => () => {},
    watchPlayer: () => () => {},
    getCurrentVideo: () => null,
    JSON,
    String,
    Number,
    Object,
    Array,
    parseInt,
    console,
  }));
  vm.runInContext(
    src +
      "\n;globalThis.__out = { TIZEN_AUTOTUNE_STORAGE_KEY, parseTizenMajorVersion, initTizenPowerAndTuning, destroyTizenPowerAndTuning, getTizenHardwareProfile };",
    ctx,
    { filename: "tizen/powerAndTuning.js" },
  );
  return ctx.__out;
}

test("Tizen powerAndTuning manages tizen.power screen-wake and auto-tunes Tizen 4/5 once while respecting overrides", () => {
  const mod = loadTizenPowerAndTuning();
  const powerCalls = [];
  const video = Object.assign(makeEventBus(), { paused: true, ended: false });
  const player = makeEventBus();
  const doc = Object.assign(makeEventBus(), { hidden: false, querySelector: () => null });
  const storage = makeLocalStorage();
  const win = {
    localStorage: storage,
    tizen: {
      power: {
        request: (res, state) => powerCalls.push(["request", res, state]),
        release: (res) => powerCalls.push(["release", res]),
      },
      systeminfo: {
        getCapability: () => "4.0",
        getPropertyValue: (prop, ok) => ok({ model: "UN55NU7100", manufacturer: "Samsung", buildVersion: "T-KTM2LAKUC" }),
      },
    },
  };
  const cfg = { enableTizenScreenWake: true, enableLowMemoryMode: false, videoPreferredCodec: "any" };
  const writes = [];
  const emitter = makeEventBus();

  let videoWatcherCb = null;
  let playerWatcherCb = null;

  assert.equal(
    mod.initTizenPowerAndTuning({
      window: win,
      document: doc,
      navigator: { userAgent: "Tizen 4.0" },
      configRead: (k) => cfg[k],
      configWrite: (k, v) => {
        cfg[k] = v;
        writes.push([k, v]);
        return true;
      },
      configChangeEmitter: emitter,
      watchVideo: (cb) => {
        videoWatcherCb = cb;
        cb(video);
        return () => {};
      },
      watchPlayer: (cb) => {
        playerWatcherCb = cb;
        cb(player);
        return () => {};
      },
      getCurrentVideo: () => video,
    }),
    true,
  );

  // Auto-tuned Tizen 4 hardware
  assert.equal(cfg.enableLowMemoryMode, true);
  assert.equal(cfg.videoPreferredCodec, "avc1");
  assert.equal(storage.getItem(mod.TIZEN_AUTOTUNE_STORAGE_KEY), "1");
  assert.equal(win.__AXOTUBE_HARDWARE_PROFILE__.model, "UN55NU7100");
  assert.equal(win.__AXOTUBE_HARDWARE_PROFILE__.autoTuned, true);

  // Screen wake lifecycle
  video.paused = false;
  video.dispatch("playing", {});
  assert.deepEqual(powerCalls[powerCalls.length - 1], ["request", "SCREEN", "SCREEN_NORMAL"]);

  video.paused = true;
  video.dispatch("pause", {});
  assert.deepEqual(powerCalls[powerCalls.length - 1], ["release", "SCREEN"]);

  // Player state 1 requests wake; visibility hidden releases it
  player.dispatch("onStateChange", 1);
  assert.deepEqual(powerCalls[powerCalls.length - 1], ["request", "SCREEN", "SCREEN_NORMAL"]);
  doc.hidden = true;
  doc.dispatch("visibilitychange", {});
  assert.deepEqual(powerCalls[powerCalls.length - 1], ["release", "SCREEN"]);

  // Destroy releases wake cleanly
  doc.hidden = false;
  player.dispatch("onStateChange", 1);
  mod.destroyTizenPowerAndTuning();
  assert.deepEqual(powerCalls[powerCalls.length - 1], ["release", "SCREEN"]);
});

// ── Pack 2: Android TV ───────────────────────────────────────────────────────

function loadAndroidBridge() {
  const src = stripEsm(read("mods/platforms/android/bridge.js"));
  const registered = {};
  const ctx = injectRuntimeBuses(vm.createContext({
    registerHostHooks: (h) => Object.assign(registered, h),
    configRead: () => true,
    configChangeEmitter: makeEventBus(),
    JSON,
    Math,
    Number,
    String,
    Object,
    console,
  }));
  vm.runInContext(
    src +
      "\n;globalThis.__out = { getAndroidBridge, setPreferredRefreshRate, enterPictureInPicture, setAutoPipOnLeave, updateMediaSession, getHardwareCodecs, initAndroidBridge, destroyAndroidBridge };",
    ctx,
    { filename: "android/bridge.js" },
  );
  return { mod: ctx.__out, registered };
}

test("Android bridge wraps window.AndroidBridge and wires HostBridge hooks", () => {
  const { mod, registered } = loadAndroidBridge();
  const calls = [];
  const win = {
    AndroidBridge: {
      setPreferredRefreshRate: (fps) => {
        calls.push(["fps", fps]);
        return fps <= 0 ? "reset" : "ok:24.00";
      },
      enterPictureInPicture: () => {
        calls.push(["pip"]);
        return true;
      },
      setAutoPipOnLeave: (en) => calls.push(["autoPip", en]),
      updateMediaSession: (t, c, s, p, d) => calls.push(["ms", t, c, s, p, d]),
      getHardwareCodecsJson: () =>
        JSON.stringify({ av1: false, vp9: true, hevc: true, avc: true, hdr: { hdr10: true, hlg: true, dolbyVision: false } }),
    },
  };

  assert.equal(mod.initAndroidBridge({ window: win, configRead: () => true, configChangeEmitter: makeEventBus() }), true);
  assert.equal(registered.setPreferredRefreshRate(24), true);
  assert.equal(registered.setPreferredRefreshRate(0), true);
  assert.equal(registered.enterPip(), true);
  assert.equal(registered.updateMediaSession("Title", "Chan", "playing", 1500, 60000), true);

  const hw = registered.getHardwareCodecs();
  assert.equal(hw.av1, false);
  assert.equal(hw.vp9, true);
  assert.equal(hw.hdr.hdr10, true);
  assert.equal(hw.hdr.dolbyVision, false);
  assert.equal(win.__AXOTUBE_HARDWARE_PROFILE__.platform, "android");

  mod.destroyAndroidBridge();
  assert.equal(registered.setPreferredRefreshRate, null);
});

test("Android mediaSession syncs playback state and handles native transport callbacks", () => {
  const src = stripEsm(read("mods/platforms/android/mediaSession.js"));
  const ctx = injectRuntimeBuses(vm.createContext({
    updateMediaSession: () => true,
    watchVideo: () => () => {},
    watchPlayer: () => () => {},
    getCurrentPlayer: () => null,
    getCurrentVideo: () => null,
    playNextInQueue: () => false,
    playPrevInQueue: () => false,
    Date,
    Math,
    Number,
    String,
    isFinite,
    console,
  }));
  vm.runInContext(
    src + "\n;globalThis.__out = { initAndroidMediaSession, destroyAndroidMediaSession };",
    ctx,
    { filename: "android/mediaSession.js" },
  );
  const mod = ctx.__out;

  const win = {};
  const updates = [];
  let played = 0;
  let paused = 0;
  let nextCalled = 0;
  let prevCalled = 0;
  const video = Object.assign(makeEventBus(), {
    paused: false,
    ended: false,
    currentTime: 12.5,
    duration: 120,
    play() {
      played += 1;
      this.paused = false;
      return Promise.resolve();
    },
    pause() {
      paused += 1;
      this.paused = true;
    },
  });
  const player = {
    getVideoData: () => ({ title: "Android Video", author: "Creator" }),
    nextVideo: () => {
      nextCalled += 1;
    },
    previousVideo: () => {
      prevCalled += 1;
    },
  };

  assert.equal(
    mod.initAndroidMediaSession({
      window: win,
      watchVideo: (cb) => {
        cb(video);
        return () => {};
      },
      watchPlayer: (cb) => {
        cb(player);
        return () => {};
      },
      getCurrentPlayer: () => player,
      getCurrentVideo: () => video,
      updateMediaSession: (t, c, s, p, d) => updates.push({ t, c, s, p, d }),
      playNextInQueue: () => false,
      playPrevInQueue: () => false,
    }),
    true,
  );

  assert.ok(updates.length >= 1);
  assert.equal(updates[updates.length - 1].t, "Android Video");
  assert.equal(updates[updates.length - 1].s, "playing");

  win.__AXOTUBE_ANDROID_MEDIA_ACTION__("pause");
  assert.equal(paused, 1);
  win.__AXOTUBE_ANDROID_MEDIA_ACTION__("play");
  assert.equal(played, 1);
  win.__AXOTUBE_ANDROID_MEDIA_ACTION__("next");
  assert.equal(nextCalled, 1);
  win.__AXOTUBE_ANDROID_MEDIA_ACTION__("prev");
  assert.equal(prevCalled, 1);
  win.__AXOTUBE_ANDROID_MEDIA_ACTION__("seekTo", 45000);
  assert.equal(video.currentTime, 45);

  mod.destroyAndroidMediaSession();
  assert.equal(win.__AXOTUBE_ANDROID_MEDIA_ACTION__, undefined);
});

test("autoFrameRate calls HostBridge.setPreferredRefreshRate on Android TV and resets to 0 on leave", () => {
  const src = stripEsm(read("mods/features/autoFrameRate.js"));
  const rateCalls = [];
  const win = Object.assign(makeEventBus(), {
    location: { href: "http://localhost:8081/tv#/watch?v=abc", hash: "#/watch?v=abc" },
    AndroidBridge: {},
  });
  const doc = makeEventBus();
  const player = Object.assign(makeEventBus(), {
    getStatsForNerds: () => ({ resolution: "1920x1080@24" }),
    getVideoData: () => ({ video_id: "abc" }),
  });
  const video = Object.assign(makeEventBus(), { paused: false, ended: false, seeking: false });

  const ctx = injectRuntimeBuses(vm.createContext({
    window: win,
    document: doc,
    nativeHost: () => null,
    getHostBridge: () => ({
      getCapabilities: () => ({ supportsFrameRateSwitch: true }),
      setPreferredRefreshRate: (fps) => {
        rateCalls.push(fps);
        return true;
      },
    }),
    configRead: (k) => (k === "autoFrameRate" ? true : 0),
    configChangeEmitter: makeEventBus(),
    getCurrentPlayer: () => player,
    getCurrentVideo: () => video,
    getPlayerVideoId: () => "abc",
    watchPlayer: (cb) => cb(player),
    watchVideo: () => {},
    watchVideoId: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    parseFloat,
    console,
  }));
  vm.runInContext(src + "\n;initAutoFrameRate();", ctx, { filename: "autoFrameRate.js" });

  player.dispatch("onPlaybackStartExternal", {});
  assert.deepEqual(rateCalls, [24]);

  // Leaving watch page resets to 0
  win.location.href = "http://localhost:8081/tv#/";
  win.location.hash = "#/";
  win.dispatch("hashchange", {});
  assert.deepEqual(rateCalls, [24, 0]);
});

test("codecPreference consults HostBridge.getHardwareCodecs so unsupported SW AV1 is not forced", () => {
  const src = stripEsm(read("mods/features/codecPreference.js"));
  const win = { MediaSource: { isTypeSupported: () => true } };
  const ctx = injectRuntimeBuses(vm.createContext({
    window: win,
    MediaSource: win.MediaSource,
    location: { reload: () => {} },
    configRead: () => "av01",
    configChangeEmitter: makeEventBus(),
    getHostBridge: () => ({
      getHardwareCodecs: () => ({ av1: false, vp9: true, avc: true }),
    }),
    Object,
    Array,
    String,
    setTimeout,
    console,
  }));
  vm.runInContext(src + "\n;initCodecPreference();globalThis.__out = { resolveBlockedPrefixes };", ctx, {
    filename: "codecPreference.js",
  });

  // SW-only AV1 requested -> does NOT block vp9/avc1, blocks av01 instead
  const blocked = ctx.__out.resolveBlockedPrefixes("av01", { av1: false, vp9: true, avc: true });
  assert.ok(blocked.includes("av01"));
  assert.ok(!blocked.includes("vp9"));
  assert.ok(!blocked.includes("avc1"));

  // HW AV1 supported -> normal preference blocking works
  const hwBlocked = ctx.__out.resolveBlockedPrefixes("av01", { av1: true, vp9: true, avc: true });
  assert.ok(hwBlocked.includes("vp9"));
  assert.ok(hwBlocked.includes("avc1"));
  assert.ok(!hwBlocked.includes("av01"));

  // Installed MediaSource wrapper blocks av01 while allowing vp9
  assert.equal(win.MediaSource.isTypeSupported('video/mp4; codecs="av01.0.04M.08"'), false);
  assert.equal(win.MediaSource.isTypeSupported('video/webm; codecs="vp09.00.10.08"'), true);
});

test("pictureInPicture hooks native Android System PiP when enableAndroidSystemPip is true", () => {
  const src = stripEsm(read("mods/features/pictureInPicture.js"));
  let enteredSystemPip = 0;
  const win = { AndroidBridge: {}, addEventListener: () => {} };
  const doc = { readyState: "complete", querySelector: () => null };
  const ctx = injectRuntimeBuses(vm.createContext({
    window: win,
    document: doc,
    hasNativeResolver: () => false,
    tryDispatchNativeCommand: () => ({ dispatched: false }),
    getHostBridge: () => ({
      getCapabilities: () => ({ supportsSystemPip: true }),
      enterPip: () => {
        enteredSystemPip += 1;
        return true;
      },
    }),
    configRead: (k) => (k === "enableAndroidSystemPip" ? true : false),
    Object,
    Map,
    Math,
    setTimeout: () => 1,
    clearTimeout: () => {},
    console,
  }));
  vm.runInContext(read("mods/core/runtimeState.js").replace(/^export\s+\{[\s\S]*?\};?\s*$/gm, "").replace(/^export\s+(?=(?:var|function)\b)/gm, "") + "\n;exposeDebugHandle(window);\n" + src + "\n;initPictureInPicture();globalThis.__out = { enablePip, tryAndroidSystemPip };", ctx, {
    filename: "pictureInPicture.js",
  });

  ctx.__out.enablePip();
  assert.equal(enteredSystemPip, 1);

  win.__AXOTUBE_ANDROID_PIP_CHANGE__(true);
  assert.equal(win.__AXOTUBE__.isAndroidSystemPipActive, true);
  win.__AXOTUBE_ANDROID_PIP_CHANGE__(false);
  assert.equal(win.__AXOTUBE__.isAndroidSystemPipActive, false);
});

test("MainActivity.java and AndroidManifest.xml pass static verification for Android TV Pack 2", () => {
  const java = read("android/app/src/main/java/org/axotube/tv/MainActivity.java");
  const manifest = read("android/app/src/main/AndroidManifest.xml");

  // Balanced braces in MainActivity.java
  let depth = 0;
  for (const ch of java) {
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    assert.ok(depth >= 0, "Unexpected closing brace in MainActivity.java");
  }
  assert.equal(depth, 0, "Unbalanced braces in MainActivity.java");

  // Required imports & APIs
  assert.match(java, /import android\.app\.PictureInPictureParams;/);
  assert.match(java, /import android\.media\.MediaCodecList;/);
  assert.match(java, /import android\.media\.session\.MediaSession;/);
  assert.match(java, /import android\.webkit\.JavascriptInterface;/);
  assert.match(java, /addJavascriptInterface\((?:new AndroidBridge\(\)|bridge),\s*"AndroidBridge"\)/);
  assert.match(java, /@JavascriptInterface[\s\S]*?setPreferredRefreshRate\(/);
  assert.match(java, /@JavascriptInterface[\s\S]*?updateMediaSession\(/);
  assert.match(java, /@JavascriptInterface[\s\S]*?enterPictureInPicture\(/);
  assert.match(java, /@JavascriptInterface[\s\S]*?setAutoPipOnLeave\(/);
  assert.match(java, /@JavascriptInterface[\s\S]*?getHardwareCodecsJson\(/);
  assert.match(java, /onUserLeaveHint\(/);
  assert.match(java, /onPictureInPictureModeChanged\(/);
  assert.match(java, /getHdrCapabilities\(\)/);
  assert.match(java, /preferredDisplayModeId/);

  // AndroidManifest.xml PiP and configChanges
  assert.match(manifest, /android:supportsPictureInPicture="true"/);
  assert.match(manifest, /android:configChanges="[^"]*smallestScreenSize[^"]*"/);
  assert.match(manifest, /android:configChanges="[^"]*screenLayout[^"]*"/);
});

// ── Pack 3: LG webOS ─────────────────────────────────────────────────────────

test("webOS magicRemote handles cursorStateChange auto-hide, wheel seek/volume, middle-click, LG color keys, and destroy()", () => {
  const shared = loadSharedShortcuts();
  const src = stripEsm(read("mods/platforms/webos/magicRemote.js"));
  const ctx = injectRuntimeBuses(vm.createContext({
    configRead: () => "seek",
    showToast: () => {},
    getCurrentVideo: () => null,
    dispatchShortcutAction: shared.dispatchShortcutAction,
    isTextInputFocused: shared.isTextInputFocused,
    Date,
    Math,
    String,
    isFinite,
    Infinity,
    setTimeout,
    clearTimeout,
    console,
  }));
  vm.runInContext(
    src + "\n;globalThis.__out = { WEBOS_CURSOR_HIDDEN_CLASS, initWebOSMagicRemote, destroyWebOSMagicRemote };",
    ctx,
    { filename: "webos/magicRemote.js" },
  );
  const mod = ctx.__out;

  const classes = new Set();
  const doc = Object.assign(makeEventBus(), {
    activeElement: { tagName: "BODY" },
    body: {
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
    },
    querySelector: () => null,
  });
  const win = { location: { href: "https://www.youtube.com/tv#/watch?v=xyz", hash: "#/watch?v=xyz" } };
  const video = { paused: false, ended: false, currentTime: 30, duration: 300, volume: 0.5 };
  const cfg = {
    webosWheelAction: "seek",
    enableWebosPointerAutoHide: true,
    remoteKeyRed: "toggleSponsorBlock",
    remoteKeyGreen: "toggle2xSpeed",
    remoteKeyYellow: "openVideoDetails",
    remoteKeyBlue: "toggleForceEnglishSubtitles",
  };
  const toasts = [];
  const dispatched = [];
  let now = 1000;
  let scheduledHide = null;

  assert.equal(
    mod.initWebOSMagicRemote({
      window: win,
      document: doc,
      configRead: (k) => cfg[k],
      showToast: (t, s) => toasts.push([t, s]),
      getCurrentVideo: () => video,
      dispatchShortcutAction: (a) => dispatched.push(a),
      now: () => now,
      setTimeout: (fn) => {
        scheduledHide = fn;
        return 1;
      },
      clearTimeout: () => {
        scheduledHide = null;
      },
    }),
    true,
  );

  // cursorStateChange visible -> 3s inactivity hides cursor during active playback
  doc.dispatch("cursorStateChange", { detail: { visibility: true } });
  assert.equal(classes.has(mod.WEBOS_CURSOR_HIDDEN_CLASS), false);
  assert.equal(typeof scheduledHide, "function");
  scheduledHide();
  assert.equal(classes.has(mod.WEBOS_CURSOR_HIDDEN_CLASS), true);

  // Wheel seek +10s
  doc.dispatch("wheel", { deltaY: -100, preventDefault() {} });
  assert.equal(video.currentTime, 40);
  assert.equal(toasts[toasts.length - 1][0], "Seek");

  // Wheel volume +5%
  now += 500;
  cfg.webosWheelAction = "volume";
  doc.dispatch("wheel", { deltaY: -100, preventDefault() {} });
  assert.equal(video.volume, 0.55);
  assert.equal(toasts[toasts.length - 1][0], "Volume");

  // Middle click opens Video Details
  now += 500;
  doc.dispatch("auxclick", { button: 1, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(dispatched, ["openVideoDetails"]);

  // LG color keys 403-406
  for (const code of [403, 404, 405, 406]) {
    doc.dispatch("keydown", { keyCode: code, preventDefault() {}, stopPropagation() {} });
  }
  assert.deepEqual(dispatched, [
    "openVideoDetails",
    "toggleSponsorBlock",
    "toggle2xSpeed",
    "openVideoDetails",
    "toggleForceEnglishSubtitles",
  ]);

  // Destroy cleans up all listeners and cursor class
  assert.equal(mod.destroyWebOSMagicRemote(), true);
  assert.equal(doc.count("wheel"), 0);
  assert.equal(doc.count("keydown"), 0);
  assert.equal(doc.count("cursorStateChange"), 0);
  assert.equal(classes.has(mod.WEBOS_CURSOR_HIDDEN_CLASS), false);
});

test("webOS lunaBridge auto-tunes low-RAM/webOS<=6 TVs once and sends native LG createToast notifications", () => {
  const src = stripEsm(read("mods/platforms/webos/lunaBridge.js"));
  const registered = {};
  const ctx = injectRuntimeBuses(vm.createContext({
    configRead: () => false,
    configWrite: () => true,
    getWebOSVersion: () => 5,
    registerHostHooks: (h) => Object.assign(registered, h),
    JSON,
    Math,
    Number,
    String,
    Error,
    parseInt,
    isFinite,
    console,
  }));
  vm.runInContext(
    src +
      "\n;globalThis.__out = { WEBOS_AUTOTUNE_STORAGE_KEY, WEBOS_APP_SOURCE_ID, callLuna, showLunaToast, getWebOSHardwareProfile, initWebOSLunaBridge, destroyWebOSLunaBridge };",
    ctx,
    { filename: "webos/lunaBridge.js" },
  );
  const mod = ctx.__out;

  const lunaCalls = [];
  const storage = makeLocalStorage();
  const win = {
    localStorage: storage,
    webOS: {
      service: {
        request: (uri, opts) => {
          lunaCalls.push({ uri, method: opts.method, parameters: opts.parameters });
          if (opts.method === "getSystemInfo") {
            opts.onSuccess({ modelName: "OLED55C9", sdkVersion: "4.9.0", firmwareVersion: "05.30.10" });
          } else if (opts.method === "getCurrentMemInfo") {
            opts.onSuccess({ totalMemory: 1280 });
          } else if (opts.method === "createToast") {
            opts.onSuccess({ returnValue: true });
          }
        },
      },
    },
  };

  const cfg = { enableLowMemoryMode: false, enableWebosNativeToasts: true };
  assert.equal(
    mod.initWebOSLunaBridge({
      window: win,
      configRead: (k) => cfg[k],
      configWrite: (k, v) => {
        cfg[k] = v;
        return true;
      },
      registerHostHooks: (h) => Object.assign(registered, h),
      getWebOSVersion: () => 4,
    }),
    true,
  );

  // Auto-tuned webOS <= 6 / RAM <= 1536 MB
  assert.equal(cfg.enableLowMemoryMode, true);
  assert.equal(storage.getItem(mod.WEBOS_AUTOTUNE_STORAGE_KEY), "1");
  assert.equal(win.__AXOTUBE_HARDWARE_PROFILE__.modelName, "OLED55C9");
  assert.equal(win.__AXOTUBE_HARDWARE_PROFILE__.totalRamMb, 1280);
  assert.equal(win.__AXOTUBE_HARDWARE_PROFILE__.autoTuned, true);

  // Native LG toast via HostBridge hook
  assert.equal(registered.showNativeToast("SponsorBlock enabled"), true);
  const toastCall = lunaCalls.find((c) => c.method === "createToast");
  assert.ok(toastCall);
  assert.equal(toastCall.uri, "luna://com.webos.notification");
  assert.equal(toastCall.parameters.sourceId, "org.axotube.tv");
  assert.equal(toastCall.parameters.message, "SponsorBlock enabled");

  mod.destroyWebOSLunaBridge();
  assert.equal(registered.showNativeToast, null);
});
