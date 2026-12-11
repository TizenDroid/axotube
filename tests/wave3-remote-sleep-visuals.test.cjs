"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function stripEsm(src) {
  return src
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+default\s+function\s+/g, "function ")
    .replace(/export\s+(var|let|const|function)\s+/g, "$1 ")
    .replace(/export\s*\{[\s\S]*?\};?/g, "");
}

function createMockEventTarget() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(type, fn, capture) {
      const key = type + ":" + Boolean(capture);
      if (!listeners.has(key)) listeners.set(key, []);
      listeners.get(key).push(fn);
    },
    removeEventListener(type, fn, capture) {
      const key = type + ":" + Boolean(capture);
      const list = listeners.get(key);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatch(type, evt, capture = true) {
      const key = type + ":" + Boolean(capture);
      const list = (listeners.get(key) || []).slice();
      for (const fn of list) fn(evt);
    },
    listenerCount(type, capture = true) {
      const key = type + ":" + Boolean(capture);
      return (listeners.get(key) || []).length;
    },
  };
}

function createKeyEvent(overrides = {}) {
  const evt = {
    type: "keydown",
    keyCode: 0,
    which: 0,
    key: "",
    isTrusted: true,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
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
    },
    ...overrides,
  };
  return evt;
}

function loadWithKeyDispatcher(featureFiles, extraSandbox, exportList) {
  const selectorsSrc = stripEsm(
    fs.readFileSync(path.join(ROOT, "mods", "shared", "ytSelectors.js"), "utf8"),
  );
  const dispatcherSrc = stripEsm(
    fs.readFileSync(path.join(ROOT, "mods", "shared", "player", "controller.js"), "utf8"),
  ) + "\n" + stripEsm(
    fs.readFileSync(path.join(ROOT, "mods", "shared", "keyDispatcher.js"), "utf8"),
  );
  const featureSrcs = featureFiles.map((f) =>
    stripEsm(fs.readFileSync(path.join(ROOT, f), "utf8")),
  );
  const sandbox = {
    module: { exports: {} },
    console,
    reportNonFatal: () => {},
    t: (k) => k,
    showToast: () => {},
    configRead: () => undefined,
    configWrite: () => {},
    getCurrentPlayer: () => null,
    getCurrentVideo: () => null,
    getPlayerVideoId: () => null,
    tryDispatchNativeCommand: () => ({ dispatched: false }),
    Set,
    WeakSet,
    Map,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    RegExp,
    parseInt,
    isFinite,
    ...extraSandbox,
  };
  vm.runInNewContext(
    selectorsSrc +
      "\n" +
      dispatcherSrc +
      "\n" +
      featureSrcs.join("\n") +
      "\nmodule.exports = { " +
      exportList.join(", ") +
      " };",
    sandbox,
  );
  return sandbox.module.exports;
}

// ── Feature 1: Number Key Shortcuts (0–9) ────────────────────────────────────

test("Feature 1: navigation mode dispatches 1 Home, 2 Search, 5 Subscriptions, 3 Subtitles, 4 Stats for Nerds, 0 Restart/Reload (standard & numpad)", () => {
  const dispatchedCmds = [];
  const toasts = [];
  let reloaded = 0;
  let statsToggled = 0;
  let activeCaptionTrack = {};

  const winTarget = createMockEventTarget();
  const win = {
    ...winTarget,
    location: {
      hash: "#/",
      reload() {
        reloaded += 1;
      },
    },
  };
  const doc = {
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const video = { currentTime: 42, duration: 200, paused: false, ended: false };
  const player = {
    loadModule() {},
    getOption(_mod, opt) {
      if (opt === "track") return activeCaptionTrack;
      if (opt === "tracklist") return [{ languageCode: "en", displayName: "English" }];
      return null;
    },
    setOption(_mod, opt, val) {
      if (opt === "track") activeCaptionTrack = val;
    },
    toggleVideoInfo() {
      statsToggled += 1;
    },
  };

  const mod = loadWithKeyDispatcher(
    ["mods/shared/featureDeps.js", "mods/features/numberKeyShortcuts.js"],
    {
      window: win,
      document: doc,
      configRead: (k) => (k === "numberKeyMode" ? "navigation" : k === "autoSubtitleLanguage" ? "en" : undefined),
      getCurrentPlayer: () => player,
      getCurrentVideo: () => video,
      tryDispatchNativeCommand: (cmd) => {
        dispatchedCmds.push(cmd);
        return { dispatched: true };
      },
      showToast: (title, msg) => toasts.push({ title, msg }),
    },
    [
      "initNumberKeyShortcuts",
      "destroyNumberKeyShortcuts",
      "getRegisteredKeyHandlers",
      "KEY_PRIORITIES",
    ],
  );

  assert.equal(mod.initNumberKeyShortcuts(), true);
  const handlers = mod.getRegisteredKeyHandlers();
  assert.equal(handlers.length, 1);
  assert.equal(handlers[0].id, "numberKeyShortcuts");
  assert.equal(handlers[0].priority, mod.KEY_PRIORITIES.SHORTCUTS);

  // Off watch page: 1 -> FEtopics, 2 -> FEsearch, 5 -> FEsubscriptions, 0 -> reload
  const e1 = createKeyEvent({ keyCode: 49, key: "1" });
  win.dispatch("keydown", e1);
  assert.equal(e1.defaultPrevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(dispatchedCmds[0])), { browseEndpoint: { browseId: "FEtopics" } });

  const e2 = createKeyEvent({ keyCode: 98, key: "2" }); // Numpad 2
  win.dispatch("keydown", e2);
  assert.equal(e2.defaultPrevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(dispatchedCmds[1])), { searchEndpoint: { query: "" } });

  const e5 = createKeyEvent({ keyCode: 53, key: "5" });
  win.dispatch("keydown", e5);
  assert.equal(e5.defaultPrevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(dispatchedCmds[2])), { browseEndpoint: { browseId: "FEsubscriptions" } });

  // 3 and 4 off watch page -> no-op
  const e3Off = createKeyEvent({ keyCode: 51, key: "3" });
  win.dispatch("keydown", e3Off);
  assert.equal(e3Off.defaultPrevented, false);
  assert.deepEqual(JSON.parse(JSON.stringify(activeCaptionTrack)), {});

  const e0Off = createKeyEvent({ keyCode: 48, key: "0" });
  win.dispatch("keydown", e0Off);
  assert.equal(e0Off.defaultPrevented, true);
  assert.equal(reloaded, 1);

  // Switch to watch page: 3 toggles captions on/off, 4 toggles stats, 0 restarts video
  win.location.hash = "#/watch?v=abc123";
  const e3On = createKeyEvent({ keyCode: 51, key: "3" });
  win.dispatch("keydown", e3On);
  assert.equal(e3On.defaultPrevented, true);
  assert.equal(activeCaptionTrack.languageCode, "en");

  const e3Again = createKeyEvent({ keyCode: 99, key: "3" }); // Numpad 3
  win.dispatch("keydown", e3Again);
  assert.equal(e3Again.defaultPrevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(activeCaptionTrack)), {});

  const e4 = createKeyEvent({ keyCode: 52, key: "4" });
  win.dispatch("keydown", e4);
  assert.equal(e4.defaultPrevented, true);
  assert.equal(statsToggled, 1);

  const e0Watch = createKeyEvent({ keyCode: 96, key: "0" }); // Numpad 0
  win.dispatch("keydown", e0Watch);
  assert.equal(e0Watch.defaultPrevented, true);
  assert.equal(video.currentTime, 0);
  assert.equal(reloaded, 1); // Did NOT reload on watch page

  // Cleanup
  assert.equal(mod.destroyNumberKeyShortcuts(), true);
  assert.equal(mod.getRegisteredKeyHandlers().length, 0);
  assert.equal(win.listenerCount("keydown", true), 0);
});

test("Feature 1: seekPercent mode seeks 0%-90% on watch page with toast, no-op on browse, and isolates text inputs / overlays / untrusted events", () => {
  const toasts = [];
  const winTarget = createMockEventTarget();
  const win = {
    ...winTarget,
    location: { hash: "#/browse" },
  };
  let overlayOpen = false;
  const doc = {
    activeElement: null,
    querySelector: (sel) => (overlayOpen && sel.includes("ytlr-modal-dialog-renderer") ? { style: {} } : null),
    querySelectorAll: (sel) => (overlayOpen && sel.includes("ytlr-modal-dialog-renderer") ? [{ style: {} }] : []),
  };
  const video = { currentTime: 10, duration: 200, paused: false, ended: false };

  const mod = loadWithKeyDispatcher(
    ["mods/shared/featureDeps.js", "mods/features/numberKeyShortcuts.js"],
    {
      window: win,
      document: doc,
      configRead: (k) => (k === "numberKeyMode" ? "seekPercent" : undefined),
      getCurrentVideo: () => video,
      showToast: (title, msg) => toasts.push({ title, msg }),
    },
    ["initNumberKeyShortcuts", "destroyNumberKeyShortcuts"],
  );

  mod.initNumberKeyShortcuts();

  // Off watch page -> strict no-op
  const eBrowse = createKeyEvent({ keyCode: 53, key: "5" });
  win.dispatch("keydown", eBrowse);
  assert.equal(eBrowse.defaultPrevented, false);
  assert.equal(video.currentTime, 10);

  // On watch page -> 5 => 50% (100s = 1:40), 9 => 90% (180s = 3:00), 0 => 0% (0:00)
  win.location.hash = "#/watch?v=xyz789";
  const e5 = createKeyEvent({ keyCode: 53, key: "5" });
  win.dispatch("keydown", e5);
  assert.equal(e5.defaultPrevented, true);
  assert.equal(video.currentTime, 100);
  assert.equal(toasts[0].msg, "50% (1:40)");

  const e9 = createKeyEvent({ keyCode: 105, key: "9" }); // Numpad 9
  win.dispatch("keydown", e9);
  assert.equal(e9.defaultPrevented, true);
  assert.equal(video.currentTime, 180);
  assert.equal(toasts[1].msg, "90% (3:00)");

  const e0 = createKeyEvent({ keyCode: 48, key: "0" });
  win.dispatch("keydown", e0);
  assert.equal(e0.defaultPrevented, true);
  assert.equal(video.currentTime, 0);
  assert.equal(toasts[2].msg, "0% (0:00)");

  // Guard 1: Text input active (e.g. Search or PIN input) -> NEVER hijack
  doc.activeElement = { tagName: "INPUT" };
  video.currentTime = 50;
  const eInput = createKeyEvent({ keyCode: 50, key: "2", target: { tagName: "INPUT" } });
  win.dispatch("keydown", eInput);
  assert.equal(eInput.defaultPrevented, false);
  assert.equal(video.currentTime, 50);
  doc.activeElement = null;

  // Guard 2: Open modal/overlay -> NEVER hijack
  overlayOpen = true;
  const eModal = createKeyEvent({ keyCode: 51, key: "3" });
  win.dispatch("keydown", eModal);
  assert.equal(eModal.defaultPrevented, false);
  assert.equal(video.currentTime, 50);
  overlayOpen = false;

  // Guard 3: Untrusted event -> NEVER hijack
  const eUntrusted = createKeyEvent({ keyCode: 52, key: "4", isTrusted: false });
  win.dispatch("keydown", eUntrusted);
  assert.equal(eUntrusted.defaultPrevented, false);
  assert.equal(video.currentTime, 50);

  mod.destroyNumberKeyShortcuts();
});

// ── Feature 2: Tizen 4 Legacy Play (415) / Pause (19) + Refresh Feed ─────────

test("Feature 2: Tizen registers MediaPlay & MediaPause safely per-key, handles 415/19 via keyDispatcher at PLAYER_WATCH, and cleans up", () => {
  const registered = [];
  const unregistered = [];
  const docTarget = createMockEventTarget();
  const doc = {
    ...docTarget,
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const win = {
    document: doc,
    location: { hash: "#/watch?v=tizen1" },
    tizen: {
      tvinputdevice: {
        registerKeyBatch(keys) {
          for (const k of keys) registered.push("batch:" + k);
        },
        registerKey(k) {
          if (k === "MediaPlay") {
            registered.push("key:" + k);
          } else if (k === "MediaPause") {
            throw new Error("Unsupported key on newer remote");
          }
        },
        unregisterKey(k) {
          unregistered.push(k);
        },
      },
    },
  };

  let playCalls = 0;
  let pauseCalls = 0;
  const video = {
    paused: true,
    play() {
      playCalls += 1;
      this.paused = false;
      return Promise.resolve();
    },
    pause() {
      pauseCalls += 1;
      this.paused = true;
    },
  };

  const mod = loadWithKeyDispatcher(
    ["mods/platforms/tizen/remoteShortcuts.js"],
    {
      window: win,
      document: doc,
      dispatchShortcutAction: () => false,
      isTextInputFocused: () => false,
      getCurrentVideo: () => video,
    },
    [
      "initTizenRemoteShortcuts",
      "destroyTizenRemoteShortcuts",
      "getRegisteredKeyHandlers",
      "KEY_PRIORITIES",
      "TIZEN_LEGACY_MEDIA_KEYS",
    ],
  );

  assert.deepEqual(Array.from(mod.TIZEN_LEGACY_MEDIA_KEYS), ["MediaPlay", "MediaPause"]);
  assert.equal(mod.initTizenRemoteShortcuts({ window: win, document: doc, getCurrentVideo: () => video }), true);

  // MediaPlay registered per-key, MediaPause throw caught without aborting
  assert.ok(registered.includes("key:MediaPlay"));

  const handlers = mod.getRegisteredKeyHandlers();
  const legacyHandler = handlers.find((h) => h.id === "tizenLegacyMediaKeys");
  assert.ok(legacyHandler, "tizenLegacyMediaKeys registered via keyDispatcher");
  assert.equal(legacyHandler.priority, mod.KEY_PRIORITIES.PLAYER_WATCH);

  // Key 415 (MediaPlay) calls video.play() when paused on watch page
  const ePlay = createKeyEvent({ keyCode: 415, key: "MediaPlay" });
  doc.dispatch("keydown", ePlay);
  assert.equal(ePlay.defaultPrevented, true);
  assert.equal(playCalls, 1);
  assert.equal(video.paused, false);

  // Key 19 (MediaPause) calls video.pause() when playing on watch page
  const ePause = createKeyEvent({ keyCode: 19, key: "MediaPause" });
  doc.dispatch("keydown", ePause);
  assert.equal(ePause.defaultPrevented, true);
  assert.equal(pauseCalls, 1);
  assert.equal(video.paused, true);

  // Off watch page -> ignored
  win.location.hash = "#/browse";
  const ePlayOff = createKeyEvent({ keyCode: 415, key: "MediaPlay" });
  doc.dispatch("keydown", ePlayOff);
  assert.equal(ePlayOff.defaultPrevented, false);
  assert.equal(playCalls, 1);

  // Teardown cleans both handlers & unregisters keys
  assert.equal(mod.destroyTizenRemoteShortcuts(), true);
  assert.equal(mod.getRegisteredKeyHandlers().length, 0);
  assert.ok(unregistered.includes("MediaPlay"));
});

test("Feature 2: refreshFeed action reloads current browse feed or navigates Home from watch page", () => {
  const cmds = [];
  const toasts = [];
  let reloaded = 0;

  const mod = loadWithKeyDispatcher(
    ["mods/platforms/shared/remoteShortcuts/helpers.js", "mods/platforms/shared/remoteShortcuts/handlers.js", "mods/platforms/shared/remoteShortcuts.js"],
    {
      showVideoDetailsModal: () => {},
      toggleAudioMode: () => {},
      jumpToHighlight: () => {},
      undoLastSkip: () => {},
      jumpToLiveEdge: () => {},
      cycleCinemaZoom: () => {},
      cycleLoopMode: () => {},
      openShareQrModal: () => {},
      cycleSleepTimer: () => {},
    },
    ["REMOTE_SHORTCUT_ACTIONS", "dispatchShortcutAction", "refreshFeedAction"],
  );

  assert.ok(mod.REMOTE_SHORTCUT_ACTIONS.includes("refreshFeed"));
  assert.ok(mod.REMOTE_SHORTCUT_ACTIONS.includes("cycleSleepTimer"));

  // On Subscriptions browse page with native resolver -> re-dispatches FEsubscriptions
  const okSub = mod.dispatchShortcutAction("refreshFeed", {
    window: { location: { hash: "#/browse/FEsubscriptions", reload() { reloaded += 1; } } },
    document: { querySelector: () => null, querySelectorAll: () => [] },
    tryDispatchNativeCommand: (c) => {
      cmds.push(c);
      return { dispatched: true };
    },
    showToast: (title, msg) => toasts.push({ title, msg }),
  });
  assert.equal(okSub, true);
  assert.deepEqual(JSON.parse(JSON.stringify(cmds[0])), { browseEndpoint: { browseId: "FEsubscriptions" } });

  // On Home without native resolver -> falls back to window.location.reload()
  const okReload = mod.dispatchShortcutAction("refreshFeed", {
    window: { location: { hash: "#/", reload() { reloaded += 1; } } },
    document: { querySelector: () => null, querySelectorAll: () => [] },
    tryDispatchNativeCommand: () => ({ dispatched: false }),
    showToast: () => {},
  });
  assert.equal(okReload, true);
  assert.equal(reloaded, 1);
});

// ── Feature 3: Sleep Timer ───────────────────────────────────────────────────

test("Feature 3: Sleep Timer countdown pauses video, mounts wakeable blackout overlay, supports exitApp, endOfVideo, cycle, and full cleanup", () => {
  const scheduled = [];
  const cleared = [];
  let nextTimerId = 1;
  let nowMs = 1000000;
  let exitAppFlag = false;
  const cmds = [];
  const toasts = [];

  const winTarget = createMockEventTarget();
  const docTarget = createMockEventTarget();
  const bodyChildren = [];
  const body = {
    children: bodyChildren,
    appendChild(el) {
      el.parentNode = this;
      bodyChildren.push(el);
      return el;
    },
    removeChild(el) {
      const idx = bodyChildren.indexOf(el);
      if (idx !== -1) bodyChildren.splice(idx, 1);
      el.parentNode = null;
    },
  };
  const doc = {
    ...docTarget,
    body,
    getElementById: (id) => bodyChildren.find((c) => c.id === id) || null,
    createElement: (tag) => ({
      tagName: tag.toUpperCase(),
      id: "",
      style: {},
      textContent: "",
      children: [],
      attrs: {},
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
      appendChild(c) {
        c.parentNode = this;
        this.children.push(c);
        return c;
      },
    }),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const win = {
    ...winTarget,
    document: doc,
    location: { hash: "#/watch?v=sleep1" },
  };
  let pauseCount = 0;
  const video = {
    paused: false,
    pause() {
      pauseCount += 1;
      this.paused = true;
    },
  };

  const deps = {
    window: win,
    document: doc,
    configRead: (k) => (k === "sleepTimerExitApp" ? exitAppFlag : undefined),
    getCurrentVideo: () => video,
    tryDispatchNativeCommand: (c) => {
      cmds.push(c);
      return { dispatched: true };
    },
    showToast: (title, msg) => toasts.push({ title, msg }),
    setTimeout: (fn, delay) => {
      const id = nextTimerId++;
      scheduled.push({ id, fn, delay });
      return id;
    },
    clearTimeout: (id) => cleared.push(id),
    now: () => nowMs,
  };

  const mod = loadWithKeyDispatcher(
    ["mods/shared/featureDeps.js", "mods/features/sleepTimer.js"],
    { window: win, document: doc },
    [
      "SLEEP_TIMER_MODES",
      "SLEEP_TIMER_OVERLAY_ID",
      "initSleepTimer",
      "setSleepTimer",
      "cycleSleepTimer",
      "getSleepTimerState",
      "getSleepTimerLabel",
      "cancelSleepTimer",
      "destroySleepTimer",
      "getRegisteredKeyHandlers",
    ],
  );

  mod.initSleepTimer(deps);

  // 1. Cycle through all modes
  assert.equal(mod.cycleSleepTimer(deps), 15);
  assert.equal(mod.getSleepTimerState().active, true);
  assert.equal(mod.getSleepTimerState().mode, 15);
  assert.equal(mod.getSleepTimerState().remainingMinutes, 15);
  assert.equal(scheduled[0].delay, 15 * 60 * 1000);

  // Advance clock by 5 minutes -> remainingMinutes should be 10
  nowMs += 5 * 60 * 1000;
  assert.equal(mod.getSleepTimerState().remainingMinutes, 10);

  // Expire countdown -> pauses video & mounts wakeable blackout overlay
  scheduled[0].fn();
  assert.equal(pauseCount, 1);
  assert.equal(mod.getSleepTimerState().active, false);
  assert.equal(mod.getSleepTimerState().sleeping, true);
  assert.ok(doc.getElementById(mod.SLEEP_TIMER_OVERLAY_ID));

  // Pressing a trusted key wakes/dismisses overlay and consumes the event
  const wakeEvt = createKeyEvent({ keyCode: 13, key: "Enter" });
  win.dispatch("keydown", wakeEvt);
  assert.equal(wakeEvt.defaultPrevented, true);
  assert.equal(mod.getSleepTimerState().sleeping, false);
  assert.equal(doc.getElementById(mod.SLEEP_TIMER_OVERLAY_ID), null);
  assert.equal(mod.getRegisteredKeyHandlers().length, 0);

  // 2. endOfVideo mode + sleepTimerExitApp: true
  exitAppFlag = true;
  video.paused = false;
  assert.equal(mod.setSleepTimer("endOfVideo", deps), true);
  assert.equal(doc.listenerCount("ended", true), 1);

  doc.dispatch("ended", { target: { tagName: "VIDEO" } }, true);
  assert.equal(pauseCount, 2);
  assert.equal(doc.listenerCount("ended", true), 0);
  assert.deepEqual(JSON.parse(JSON.stringify(cmds[0])), { signalAction: { signal: "EXIT_APP" } });
  assert.equal(doc.getElementById(mod.SLEEP_TIMER_OVERLAY_ID), null);

  // 3. Cancel & destroy cleanup
  exitAppFlag = false;
  mod.setSleepTimer(30, deps);
  const timerIdToClear = scheduled[scheduled.length - 1].id;
  assert.equal(mod.cancelSleepTimer(deps), true);
  assert.ok(cleared.includes(timerIdToClear));
  assert.equal(mod.getSleepTimerState().active, false);

  mod.setSleepTimer("endOfVideo", deps);
  assert.equal(doc.listenerCount("ended", true), 1);
  assert.equal(mod.destroySleepTimer(), true);
  assert.equal(doc.listenerCount("ended", true), 0);
  assert.equal(mod.getRegisteredKeyHandlers().length, 0);
});

// ── Feature 4: Clock Only When Paused ────────────────────────────────────────

test("Feature 4: clockOnlyWhenPaused hides clock while playing on watch page, shows when paused / overlay open / off watch page, and cleans up", () => {
  const bodyChildren = [];
  const body = {
    children: bodyChildren,
    appendChild(n) {
      n.parentNode = this;
      bodyChildren.push(n);
      return n;
    },
    removeChild(n) {
      const idx = bodyChildren.indexOf(n);
      if (idx !== -1) bodyChildren.splice(idx, 1);
      n.parentNode = null;
    },
  };
  const head = { appendChild() {} };
  const docTarget = createMockEventTarget();
  const winTarget = createMockEventTarget();
  let overlayOpen = false;
  let observerDisconnected = false;

  const doc = {
    ...docTarget,
    body,
    head,
    documentElement: head,
    getElementById: (id) => bodyChildren.find((c) => c.id === id) || null,
    createElement: () => ({ id: "", className: "", textContent: "", parentNode: null }),
    querySelector: (sel) => (overlayOpen && sel.includes("ytlr-modal-dialog-renderer") ? { style: {} } : null),
    querySelectorAll: (sel) => (overlayOpen && sel.includes("ytlr-modal-dialog-renderer") ? [{ style: {} }] : []),
  };
  const win = {
    ...winTarget,
    __AXOTUBE_REGISTRY_MANAGED__: true,
    location: { hash: "#/watch?v=clk1" },
  };
  const mainVideo = { paused: false, ended: false };
  const player = { querySelector: () => mainVideo };
  const cfg = {
    clockMode: "always",
    clockOnlyWhenPaused: true,
    clockFormat: "24h",
    clockPosition: "topRight",
    clockShowSeconds: false,
  };
  const cfgEmitter = createMockEventTarget();

  const selectorsSrc = stripEsm(
    fs.readFileSync(path.join(ROOT, "mods", "shared", "ytSelectors.js"), "utf8"),
  );
  const domBusSrc = stripEsm(
    fs.readFileSync(path.join(ROOT, "mods", "shared", "domBus.js"), "utf8"),
  );
  const clockSrc = stripEsm(
    fs.readFileSync(path.join(ROOT, "mods", "shared", "styleManager.js"), "utf8") + "\nvar removeManagedStyle = removeStyle;\n" + fs.readFileSync(path.join(ROOT, "mods", "features", "clock.js"), "utf8"),
  );

  const sandbox = {
    module: { exports: {} },
    configRead: (k) => cfg[k],
    configChangeEmitter: cfgEmitter,
    getCurrentPlayer: () => player,
    getCurrentVideo: () => mainVideo,
    formatClock: () => "21:30",
    document: doc,
    window: win,
    setTimeout: () => 1,
    clearTimeout: () => {},
    Date,
    MutationObserver: function MockObserver() {
      this.observe = () => {};
      this.disconnect = () => {
        observerDisconnected = true;
      };
    },
  };
  vm.runInNewContext(
    stripEsm(fs.readFileSync(path.join(ROOT, "mods", "shared", "scheduler.js"), "utf8")) + "\n" + stripEsm(fs.readFileSync(path.join(ROOT, "mods", "shared", "eventBus.js"), "utf8")) + "\n" + selectorsSrc + "\n" + domBusSrc + "\n" + clockSrc + "\nmodule.exports = { initClock, syncClock, destroyClock };",
    sandbox,
  );
  const mod = sandbox.module.exports;
  const shown = () => bodyChildren.some((c) => c.id === "axo-clock");

  mod.initClock();
  // Active playback on watch page -> hidden
  assert.equal(shown(), false);

  // Pause video -> shown immediately
  mainVideo.paused = true;
  doc.dispatch("pause", {}, true);
  assert.equal(shown(), true);

  // Resume video -> hidden again
  mainVideo.paused = false;
  doc.dispatch("playing", {}, true);
  assert.equal(shown(), false);

  // Overlay/modal open while playing -> shown immediately
  overlayOpen = true;
  mod.syncClock();
  assert.equal(shown(), true);
  overlayOpen = false;
  mod.syncClock();
  assert.equal(shown(), false);

  // Leave watch page -> shown immediately
  win.location.hash = "#/browse";
  win.dispatch("hashchange", {}, false);
  assert.equal(shown(), true);

  // destroyClock cleans up listeners & observer
  mod.destroyClock();
  assert.equal(shown(), false);
  assert.equal(observerDisconnected, true);
  assert.equal(doc.listenerCount("pause", true), 0);
  assert.equal(win.listenerCount("hashchange", false), 0);
});

// ── Feature 5: Reduced Thumbnail Brightness (Dark-Room Mode) ─────────────────

test("Feature 5: Reduced Thumbnail Brightness toggles body.axo-dim-thumbnails and CSS defines 0.75 / 0.9 focus rules", () => {
  const uiCss = fs.readFileSync(path.join(ROOT, "mods", "ui", "ui.css"), "utf8");
  assert.match(uiCss, /body\.axo-dim-thumbnails\s+ytlr-thumbnail-details\s+img/);
  assert.match(uiCss, /body\.axo-dim-thumbnails\s+ytlr-tile-renderer\s+img/);
  assert.match(uiCss, /body\.axo-dim-thumbnails\s+ytlr-thumbnail-details/);
  assert.match(uiCss, /filter:\s*brightness\(0\.75\)/);
  assert.match(uiCss, /filter:\s*brightness\(0\.9\d*\)/);

  const uiJs = fs.readFileSync(path.join(ROOT, "mods", "ui", "ui.js"), "utf8");
  assert.ok(uiJs.includes("applyReducedThumbnailBrightness"));
  assert.ok(uiJs.includes("axo-dim-thumbnails"));
  assert.ok(uiJs.includes("enableReducedThumbnailBrightness"));

  // Runtime test of applyReducedThumbnailBrightness logic
  const classes = new Set();
  const mockDoc = {
    body: {
      classList: {
        toggle(cls, force) {
          if (force) classes.add(cls);
          else classes.delete(cls);
        },
        contains(cls) {
          return classes.has(cls);
        },
      },
    },
  };
  let dimEnabled = true;
  const fnBodyMatch = uiJs.match(/export function applyReducedThumbnailBrightness[\s\S]*?\n\}/);
  assert.ok(fnBodyMatch, "applyReducedThumbnailBrightness function exported in mods/ui/ui.js");
  const fn = new Function(
    "configRead",
    "console",
    fnBodyMatch[0].replace(/^export\s+/, "") + "\nreturn applyReducedThumbnailBrightness;",
  )((k) => (k === "enableReducedThumbnailBrightness" ? dimEnabled : false), console);

  assert.equal(fn(mockDoc), true);
  assert.equal(classes.has("axo-dim-thumbnails"), true);

  dimEnabled = false;
  assert.equal(fn(mockDoc), false);
  assert.equal(classes.has("axo-dim-thumbnails"), false);
});

// ── Cross-Cutting Wiring: Manifest, Translations, Settings, Commands, userScript ──

test("Wave 3 wiring: manifest, en.json, treeBuilder, resolveCommand, and userScript include all 5 features", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "settings-manifest.json"), "utf8"));
  assert.deepEqual(manifest.settings.numberKeyMode.enum, ["off", "navigation", "seekPercent"]);
  assert.equal(manifest.settings.numberKeyMode.default, "off");
  assert.equal(manifest.settings.sleepTimerExitApp.default, false);
  assert.equal(manifest.settings.clockOnlyWhenPaused.default, false);
  assert.equal(manifest.settings.enableReducedThumbnailBrightness.default, false);
  assert.ok(manifest.settings.remoteKeyRed.enum.includes("refreshFeed"));
  assert.ok(manifest.settings.remoteKeyRed.enum.includes("cycleSleepTimer"));

  const en = JSON.parse(
    fs.readFileSync(path.join(ROOT, "mods", "translations", "resources", "en.json"), "utf8"),
  );
  assert.ok(en.settings.remoteShortcuts.actions.refreshFeed);
  assert.ok(en.settings.remoteShortcuts.actions.cycleSleepTimer);
  assert.ok(en.settings.playerControls.numberKeys.navigation);
  assert.ok(en.settings.playback.sleepTimer.exitApp);
  assert.ok(en.settings.home.refreshFeed);
  assert.ok(en.settings.appearance.clock.onlyWhenPaused);
  assert.ok(en.settings.appearance.reducedThumbnailBrightness);
  assert.ok(en.player.sleepTimer);

  const resolveCmd = fs.readFileSync(path.join(ROOT, "mods", "resolveCommand.js"), "utf8");
  assert.ok(resolveCmd.includes("AXO_CYCLE_SLEEP_TIMER"));
  assert.ok(resolveCmd.includes("AXO_REFRESH_FEED"));
  assert.ok(resolveCmd.includes("getSleepTimerLabel"));

  const userScript = fs.readFileSync(path.join(ROOT, "mods", "userScript.js"), "utf8");
  assert.ok(userScript.includes("initNumberKeyShortcuts"));
  assert.ok(userScript.includes("destroyNumberKeyShortcuts"));
  assert.ok(userScript.includes("initSleepTimer"));
  assert.ok(userScript.includes("destroySleepTimer"));
});
