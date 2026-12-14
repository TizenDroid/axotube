"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("./support/chrome47.cjs");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST, loadPlayerController } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");

function readRel(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function stripEsm(src) {
  return src
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+(var|let|const|function)\s+/g, "$1 ")
    .replace(/export\s*\{[\s\S]*?\};?/g, "");
}

// -----------------------------------------------------------------------------
// 1. Player right-arrow icon stability: customUI memoization with args + ui.css
// -----------------------------------------------------------------------------
test("v1.84.0 Fix 1: customUI preserves === array identity when called with args and preserves static properties", () => {
  const src = stripEsm(readRel("mods/ui/customUI.js"));
  const cfg = {
    enablePatchingVideoPlayer: true,
    enablePreviousNextButtons: true,
    enableSpeedControlsButton: true,
    enableLoopButton: false,
    enableMPButton: true,
    enableSwapMPWithPIP: false,
    enableSuperThanksButton: false,
    enableChaptersButton: false,
    enableCinemaZoomButton: false,
  };

  const nativeSettingsItem = { type: "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS" };
  const nativeLikeItem = { type: "TRANSPORT_CONTROLS_BUTTON_TYPE_LIKE" };
  const rawSettings = [nativeSettingsItem];
  const rawEngagement = [nativeLikeItem];

  function FakeKabukiContainer() {
    this.getSettingActions = function (propsArg) {
      var m = "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS";
      return propsArg && propsArg.fresh ? [nativeSettingsItem] : rawSettings;
    };
    this.getEngagementActions = function (propsArg) {
      var m = "props.data.engagementActions";
      return propsArg && propsArg.fresh ? [nativeLikeItem] : rawEngagement;
    };
  }
  FakeKabukiContainer.kabukiMeta = "PLAYER_ACTIONS_META";

  const win = {
    _yttv: { fW: FakeKabukiContainer },
    addEventListener() {},
    removeEventListener() {},
  };

  const sandbox = {
    module: { exports: {} },
    window: win,
    document: { readyState: "loading", querySelector: () => null },
    location: { hash: "#/watch?v=abc12345678" },
    console,
    WeakMap,
    WeakSet,
    Map,
    Set,
    Reflect,
    setTimeout,
    clearTimeout,
    t: (k) => k,
    configRead: (k) => cfg[k],
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    ButtonRenderer: (sel, title, icon, action) => ({ sel, title, icon, action }),
    isSpeedControlAllowed: () => true,
    getLoopButtonLabel: () => "Loop: Off",
    hasChaptersForVideo: () => false,
    scheduleTimeout: () => () => {},
    onWatchEnter: () => () => {},
    subscribeRoute: () => () => {},
    extractAssignedFunctions: () => [
      { left: "this.getSettingActions", rhs: "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS" },
      { left: "this.getEngagementActions", rhs: "props.data.engagementActions" },
    ],
  };

  vm.runInNewContext(src + "\nmodule.exports = { initCustomUI, destroyCustomUI };", sandbox);
  sandbox.module.exports.initCustomUI();

  // Patched immediately even during readyState === "loading"
  assert.notStrictEqual(win._yttv.fW, FakeKabukiContainer);
  assert.equal(win._yttv.fW.kabukiMeta, "PLAYER_ACTIONS_META");

  const inst = new win._yttv.fW();
  // Called WITH arguments (as Kabuki does on Right-arrow focus renders): must keep === array identity!
  const s1 = inst.getSettingActions({ focused: 0 });
  const s2 = inst.getSettingActions({ focused: 1 });
  const s3 = inst.getSettingActions({ focused: 2, fresh: true });
  assert.strictEqual(s1, s2, "settingActionGroup must preserve === identity across calls with arguments");
  assert.strictEqual(s1, s3, "settingActionGroup must preserve === identity even when orig returns a fresh equivalent array");

  const e1 = inst.getEngagementActions({ focused: 0 });
  const e2 = inst.getEngagementActions({ focused: 1 });
  const e3 = inst.getEngagementActions({ focused: 2, fresh: true });
  assert.strictEqual(e1, e2, "engagementActionButton must preserve === identity across calls with arguments");
  assert.strictEqual(e1, e3, "engagementActionButton must preserve === identity even when orig returns a fresh equivalent array");

  sandbox.module.exports.destroyCustomUI();
});

// -----------------------------------------------------------------------------
// 2. Force Enable English Captions boots cleanly when PlayerController already has videoId
// -----------------------------------------------------------------------------
test("v1.84.0 Fix 2: autoSubtitles applies Force English Captions immediately on boot even if PlayerController already knows videoId, falls back on tracklist, and restores on late verify", () => {
  let now = 1000;
  let nextId = 1;
  const timers = new Map();
  const cfg = {
    enableAutoSubtitles: false,
    autoSubtitleLanguage: "en",
    autoSubtitleAllowAuto: false,
    autoSubtitleForceEnglishAuto: true,
  };

  const enAsr = { languageCode: "en", kind: "asr", vss_id: "a.en" };
  let activeTrack = {};
  let setTrackCalls = [];
  let toggleOnCalls = 0;

  const player = {
    getVideoData: () => ({ video_id: "vidForceEn01" }),
    loadModule: () => {},
    getOptions: () => ["captions"],
    getOption: (mod, key, opts) => {
      if (mod !== "captions") return null;
      if (key === "track") return activeTrack;
      if (key === "tracklist") {
        // Simulate YouTube TV build where 3-arg tracklist returns empty and 2-arg returns tracks
        return opts ? [] : [enAsr];
      }
      return null;
    },
    setOption: (mod, key, val) => {
      if (mod === "captions" && key === "track") {
        activeTrack = val;
        setTrackCalls.push(val);
      }
    },
    toggleSubtitlesOn: () => {
      toggleOnCalls += 1;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const win = {
    location: { hash: "#/watch?v=vidForceEn01" },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const ctx = chrome47.createContext({
    window: win,
    document: { querySelector: () => null },
    console,
    configRead: (k) => cfg[k],
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    getCurrentPlayer: () => player,
    getCurrentVideo: () => null,
    PlayerController: {
      on: () => () => {},
      getState: () => ({ videoId: "vidForceEn01" }),
    },
    isWatchPageActive: () => true,
    debugLog: () => {},
    reportNonFatal: () => {},
    scheduleTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return () => timers.delete(id);
    },
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  ctx.window = win;

  const src = stripEsm(readRel("mods/features/autoSubtitles.js"));
  vm.runInContext(src + "\n;globalThis.__sub = { initAutoSubtitles, destroyAutoSubtitles };", ctx);

  ctx.__sub.initAutoSubtitles();

  assert.equal(setTrackCalls.length, 1, "must apply English captions immediately on boot even when PlayerController.getState() already had videoId");
  assert.equal(activeTrack.languageCode, "en");
  assert.equal(toggleOnCalls, 1);

  // Simulate YouTube TV wiping captions at 2000ms (after first 1200ms verify, before 3000ms late verify)
  const advance = (ms) => {
    const end = now + ms;
    for (;;) {
      let next = null;
      for (const [id, t] of timers) {
        if (t.at <= end && (!next || t.at < next.t.at)) next = { id, t };
      }
      if (!next) break;
      now = next.t.at;
      timers.delete(next.id);
      next.t.fn();
    }
    now = end;
  };

  advance(1500);
  // Now simulate YouTube TV wiping captions after audioTrack switch
  activeTrack = {};
  advance(2000);
  assert.equal(activeTrack.languageCode, "en", "late 3000ms verify must restore English captions if YouTube TV wiped them");

  ctx.__sub.destroyAutoSubtitles();
});

// -----------------------------------------------------------------------------
// 3. CH+ / CH- markings & chapter switching (modal + watch player)
// -----------------------------------------------------------------------------
test("v1.84.0 Fix 3: chapterStrip renders CH-/CH+ markings in strip header & watch bar and switches chapters via CH+/CH-", () => {
  const elements = new Map();
  const makeEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      id: "",
      className: "",
      textContent: "",
      style: {},
      attrs: {},
      children: [],
      parentNode: null,
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] || null; },
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        if (child.id) elements.set(child.id, child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        if (child.id) elements.delete(child.id);
        child.parentNode = null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            if (sel === "[data-chapter-index]" && c.attrs["data-chapter-index"] !== undefined) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      addEventListener() {},
      removeEventListener() {},
    };
    return el;
  };
  const body = makeEl("body");
  let barVisible = true;
  const fakeBar = {
    getBoundingClientRect: () => (barVisible ? { top: 600, height: 20, width: 1000 } : { top: 0, height: 0, width: 0 }),
  };
  const doc = {
    body,
    documentElement: body,
    createElement: makeEl,
    getElementById: (id) => elements.get(id) || null,
    querySelector: (sel) => (sel === "ytlr-progress-bar" ? fakeBar : null),
  };
  const registeredHandlers = [];
  const win = {
    innerHeight: 720,
    location: { hash: "#/watch?v=vidChHint01" },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    addEventListener() {},
    removeEventListener() {},
  };
  const video = { currentTime: 10, duration: 300, addEventListener() {}, removeEventListener() {} };
  const toasts = [];

  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    console,
    configRead: () => true,
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    registerResponseHook: () => {},
    getCurrentPlayer: () => ({ getVideoData: () => ({ video_id: "vidChHint01" }) }),
    getCurrentVideo: () => video,
    watchVideo: () => () => {},
    onWatchEnter: () => () => {},
    onWatchLeave: () => () => {},
    onVideoChange: () => () => {},
    isWatchPageActive: () => true,
    hasOpenOverlayInDom: () => false,
    isTextInputActive: () => false,
    showToast: (title, msg) => toasts.push({ title, msg }),
    t: (k, fb) => fb || k,
    KEY_PRIORITIES: { MODAL: 10, SHORTCUTS: 50, PLAYER_WATCH: 60 },
    registerKeyHandler: (cfg) => {
      registeredHandlers.push(cfg);
      return () => {
        const idx = registeredHandlers.indexOf(cfg);
        if (idx >= 0) registeredHandlers.splice(idx, 1);
      };
    },
    scheduleTimeout: () => () => {},
    getStoryboardFrameAtTime: () => null,
  });
  ctx.window = win;
  loadPlayerController(ctx);
  const fullSrc =
    stripEsm(readRel("mods/shared/boundedCache.js")) + "\n" +
    stripEsm(readRel("mods/features/chapters/parser.js")) + "\n" +
    stripEsm(readRel("mods/features/chapters/overlay.js")) + "\n" +
    stripEsm(readRel("mods/features/chapterStrip.js")) +
    "\n;globalThis.__ch = { initChapterStrip, destroyChapterStrip, captureChaptersFromResponse, openChapterStrip, closeChapterStrip, syncChapterChannelHint, CHAPTER_CH_HINT_ID };";
  vm.runInContext(fullSrc, ctx);

  ctx.__ch.initChapterStrip();
  ctx.__ch.captureChaptersFromResponse({
    videoDetails: { videoId: "vidChHint01" },
    chapters: [
      { chapterRenderer: { title: { simpleText: "Intro" }, timeRangeStartMillis: 0 } },
      { chapterRenderer: { title: { simpleText: "Main Topic" }, timeRangeStartMillis: 60000 } },
      { chapterRenderer: { title: { simpleText: "Wrap Up" }, timeRangeStartMillis: 180000 } },
    ],
  });

  // Watch bar CH-/CH+ hint appears when progress bar is visible
  assert.equal(ctx.__ch.syncChapterChannelHint(), true);
  const hintEl = doc.getElementById("axo-chapter-ch-hint");
  assert.ok(hintEl, "watch progress bar CH-/CH+ hint should be mounted");
  const collectText = (n) => (n.textContent || "") + (n.children || []).map(collectText).join(" ");
  const hintText = collectText(hintEl);
  assert.ok(hintText.includes("CH-") && hintText.includes("CH+"), "hint must display CH- and CH+ markings");

  // Pressing CH+ (427) jumps to next chapter; CH- (428) jumps back
  const chHandler = registeredHandlers.find((h) => h.id === "chapterStripChannelKeys");
  assert.ok(chHandler, "chapterStripChannelKeys handler must be registered");
  chHandler.handler({ keyCode: 427, key: "ChannelUp", isTrusted: true });
  assert.equal(video.currentTime, 60);
  chHandler.handler({ keyCode: 428, key: "ChannelDown", isTrusted: true });
  assert.equal(video.currentTime, 0);

  // Opening chapter strip renders CH-/CH+ markings in header and navigates with CH+/CH-
  assert.equal(ctx.__ch.openChapterStrip(), true);
  const stripEl = doc.getElementById("axo-chapter-strip");
  const stripText = collectText(stripEl);
  assert.ok(stripText.includes("CH-") && stripText.includes("CH+"), "chapter strip header must show CH- and CH+ markings");
  const modalHandler = registeredHandlers.find((h) => h.id === "chapterStripModal");
  modalHandler.handler({ keyCode: 427, key: "ChannelUp", isTrusted: true });
  modalHandler.handler({ keyCode: 13, key: "Enter", isTrusted: true });
  assert.equal(video.currentTime, 60, "CH+ inside chapter strip selects next chapter");

  ctx.__ch.destroyChapterStrip();
  assert.equal(doc.getElementById("axo-chapter-ch-hint"), null);
});

// -----------------------------------------------------------------------------
// 4. One-Press Mode: zero stacked top-right toasts, single cumulative in-place pill
// -----------------------------------------------------------------------------
test("v1.84.0 Fix 4: onePressMode Left/Right taps emit zero native toasts and update a single cumulative seek HUD in-place", () => {
  let now = 1000000;
  const timers = new Map();
  let nextId = 1;
  const listeners = {};
  const toasts = [];
  const elements = new Map();

  const makeEl = (tag) => ({
    tagName: tag.toUpperCase(),
    id: "",
    className: "",
    textContent: "",
    style: {},
    children: [],
    parentNode: null,
    get firstChild() { return this.children[0] || null; },
    get lastChild() { return this.children[this.children.length - 1] || null; },
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      if (child.id) elements.set(child.id, child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      if (child.id) elements.delete(child.id);
      child.parentNode = null;
    },
  });
  const body = makeEl("body");
  const bar = { getAttribute: () => null, classList: { contains: () => false }, parentNode: null, getClientRects: () => [{}] };
  const win = {
    location: { hash: "#/watch?v=seekHudTest" },
    addEventListener(type, fn, capture) { (listeners[type] = listeners[type] || []).push({ fn, capture }); },
    removeEventListener() {},
    getComputedStyle: () => ({ display: "block", visibility: "hidden", opacity: "0" }),
  };
  const doc = {
    body,
    documentElement: body,
    createElement: makeEl,
    getElementById: (id) => elements.get(id) || null,
    querySelector: (sel) => (sel === "ytlr-progress-bar" ? bar : null),
    querySelectorAll: () => [],
  };
  const video = { currentTime: 100, duration: 600, paused: false, playbackRate: 1 };
  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    console,
    configRead: (k) => k === "enableOnePressMode",
    getCurrentVideo: () => video,
    getCurrentPlayer: () => ({}),
    showToast: (title, sub) => toasts.push({ title, sub }),
    getStoryboardFrameAtTime: () => null,
    Date: { now: () => now },
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn, every: ms }); return id; },
    clearInterval: (id) => timers.delete(id),
  });
  ctx.window = win;
  loadPlayerController(ctx);
  vm.runInContext(stripEsm(readRel("mods/shared/scheduler.js")), ctx);
  vm.runInContext(stripEsm(readRel("mods/features/onePressMode.js")) + "\n;initOnePressMode();", ctx);

  const fire = (type, code) => {
    const ev = { keyCode: code, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} };
    for (const l of listeners[type] || []) l.fn(ev);
  };
  const advance = (ms) => {
    const end = now + ms;
    for (;;) {
      let next = null;
      for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next.t.at)) next = { id, t };
      if (!next) break;
      now = next.t.at;
      if (next.t.every) next.t.at += next.t.every; else timers.delete(next.id);
      next.t.fn();
    }
    now = end;
  };
  const tap = (code) => { fire("keydown", code); advance(50); fire("keyup", code); };

  // Rapid 3x Right taps: +10s, +30s (= +40s), +60s (= +100s)
  tap(39);
  const hud = doc.getElementById("axo-seek-preview");
  assert.ok(hud, "in-place seek HUD must render even without storyboard frames");
  assert.equal(hud.lastChild.textContent, "+10s • 1:50");

  advance(250);
  tap(39);
  assert.strictEqual(doc.getElementById("axo-seek-preview"), hud, "must reuse the exact same single HUD node");
  assert.equal(hud.lastChild.textContent, "+40s • 2:20");

  advance(250);
  tap(39);
  assert.equal(hud.lastChild.textContent, "+100s • 3:20");
  assert.equal(toasts.length, 0, "must emit ZERO native top-right toasts for seek taps");

  // Auto-hides cleanly after 1400ms
  advance(1500);
  assert.equal(doc.getElementById("axo-seek-preview"), null, "seek HUD must auto-hide cleanly");
});

test("Polish 1: ytUI showToast deduplicates identical toasts and coalesces rapid same-title bursts", () => {
  let now = 10000;
  let nextId = 1;
  const timers = new Map();
  const dispatched = [];
  const ctx = vm.createContext({
    console,
    Date: { now: () => now },
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id) => timers.delete(id),
    t: (_k, fb) => fb || _k,
    dispatchNativeCommand: (cmd) => {
      const r = cmd && cmd.openPopupAction && cmd.openPopupAction.popup && cmd.openPopupAction.popup.overlayToastRenderer;
      dispatched.push({
        title: r && r.title && r.title.simpleText,
        subtitle: r && r.subtitle && r.subtitle.simpleText,
      });
    },
    hasNativeResolver: () => true,
    getHostBridge: () => null,
    configRead: () => false,
  });
  vm.runInContext(stripEsm(readRel("mods/ui/ytUI.js")), ctx);

  const advance = (ms) => {
    const end = now + ms;
    for (;;) {
      let next = null;
      for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next.t.at)) next = { id, t };
      if (!next) break;
      now = next.t.at;
      timers.delete(next.id);
      next.t.fn();
    }
    now = end;
  };

  // Identical back-to-back toast within 900ms is deduplicated
  ctx.showToast("Cinema Zoom", "Zoom (21:9)");
  now += 100;
  ctx.showToast("Cinema Zoom", "Zoom (21:9)");
  assert.equal(dispatched.length, 1);

  // Rapid burst of 4 different subtitles for the same title coalesces to leading + 1 settled trailing
  now += 50;
  ctx.showToast("Cinema Zoom", "Stretch");
  now += 80;
  ctx.showToast("Cinema Zoom", "Default");
  now += 80;
  ctx.showToast("Cinema Zoom", "Zoom (21:9)");
  now += 80;
  ctx.showToast("Cinema Zoom", "Stretch");
  assert.equal(dispatched.length, 1, "burst must not immediately spam YouTube TV toast queue");

  advance(500);
  assert.equal(dispatched.length, 2, "only final settled toast should fire after coalesce window");
  assert.equal(dispatched[1].subtitle, "Stretch");

  // Different title fires immediately without being blocked by prior title
  now += 50;
  ctx.showToast("SponsorBlock", "Skipped sponsor");
  assert.equal(dispatched.length, 3);
  assert.equal(dispatched[2].title, "SponsorBlock");

  // Cycle-back dedup (A -> B -> A) must cancel stale pending B
  now += 1000;
  ctx.showToast("Zoom", "Fit");
  now += 100;
  ctx.showToast("Zoom", "Stretch");
  now += 100;
  ctx.showToast("Zoom", "Fit");
  assert.equal(timers.size, 0, "cycling back to original subtitle must cancel pending stale toast");
  assert.equal(dispatched.length, 4);
  assert.equal(dispatched[3].subtitle, "Fit");
});

test("Polish 2: onePressMode 2x hold and Play/Pause use in-place HUD pill instead of spamming toasts", () => {
  let now = 5000;
  let nextId = 1;
  const timers = new Map();
  const listeners = {};
  const toasts = [];
  const elementsById = new Map();

  function makeEl(tag) {
    const el = {
      tagName: tag.toUpperCase(),
      _id: "",
      style: {},
      children: [],
      parentNode: null,
      textContent: "",
      get id() { return this._id; },
      set id(v) { this._id = v; if (v) elementsById.set(v, this); },
      get firstChild() { return this.children[0] || null; },
      get lastChild() { return this.children[this.children.length - 1] || null; },
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      removeChild(c) {
        const i = this.children.indexOf(c);
        if (i !== -1) this.children.splice(i, 1);
        if (c._id && elementsById.get(c._id) === c) elementsById.delete(c._id);
        c.parentNode = null;
      },
    };
    return el;
  }

  const body = makeEl("body");
  const doc = {
    body,
    documentElement: body,
    activeElement: body,
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => elementsById.get(id) || null,
    querySelector: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    location: { hash: "#/watch?v=hud2x" },
    addEventListener(type, fn, cap) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push({ fn, cap: !!cap });
    },
    removeEventListener() {},
  };
  const video = { currentTime: 40, duration: 300, paused: false, playbackRate: 1, pause() { this.paused = true; }, play() { this.paused = false; } };

  const ctx = vm.createContext({
    document: doc,
    console,
    configRead: (k) => k === "enableOnePressMode",
    getCurrentVideo: () => video,
    getCurrentPlayer: () => ({
      pauseVideo() { video.paused = true; },
      playVideo() { video.paused = false; },
      setPlaybackRate(r) { video.playbackRate = r; },
    }),
    showToast: (title, sub) => toasts.push({ title, sub }),
    getStoryboardFrameAtTime: () => null,
    Date: { now: () => now },
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn, every: ms }); return id; },
    clearInterval: (id) => timers.delete(id),
  });
  ctx.window = win;
  loadPlayerController(ctx);
  vm.runInContext(stripEsm(readRel("mods/shared/scheduler.js")), ctx);
  vm.runInContext(stripEsm(readRel("mods/features/onePressMode.js")) + "\n;initOnePressMode();", ctx);

  const fire = (type, code) => {
    const ev = { keyCode: code, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} };
    for (const l of listeners[type] || []) l.fn(ev);
  };
  const advance = (ms) => {
    const end = now + ms;
    for (;;) {
      let next = null;
      for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next.t.at)) next = { id, t };
      if (!next) break;
      now = next.t.at;
      if (next.t.every) next.t.at += next.t.every; else timers.delete(next.id);
      next.t.fn();
    }
    now = end;
  };

  // Tap OK -> Paused pill in-place, zero native toasts
  fire("keydown", 13);
  advance(50);
  fire("keyup", 13);
  assert.equal(video.paused, true);
  assert.equal(doc.getElementById("axo-seek-preview").lastChild.textContent, "Paused");
  assert.equal(toasts.length, 0);

  // Tap OK again -> Playing pill in-place (and unpauses for 2x hold test)
  advance(200);
  fire("keydown", 13);
  advance(50);
  fire("keyup", 13);
  assert.equal(video.paused, false);
  assert.equal(doc.getElementById("axo-seek-preview").lastChild.textContent, "Playing");
  assert.equal(toasts.length, 0);

  // Hold Right past 1s -> 2x persistent pill, hides immediately on release
  advance(300);
  fire("keydown", 39);
  advance(1050);
  assert.equal(video.playbackRate, 2);
  assert.equal(doc.getElementById("axo-seek-preview").lastChild.textContent, "2x");
  assert.equal(toasts.length, 0);

  fire("keyup", 39);
  assert.equal(video.playbackRate, 1);
  assert.equal(doc.getElementById("axo-seek-preview"), null, "2x pill must hide on release");
});

test("Polish 3: CH+/CH- chapter jumps update single in-place #axo-chapter-pill without spamming toasts", () => {
  const elementsById = new Map();
  const toasts = [];
  function makeEl(tag) {
    return {
      tagName: tag.toUpperCase(),
      _id: "",
      style: {},
      children: [],
      parentNode: null,
      textContent: "",
      get id() { return this._id; },
      set id(v) { this._id = v; if (v) elementsById.set(v, this); },
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      removeChild(c) {
        const i = this.children.indexOf(c);
        if (i !== -1) this.children.splice(i, 1);
        if (c._id && elementsById.get(c._id) === c) elementsById.delete(c._id);
        c.parentNode = null;
      },
    };
  }
  const body = makeEl("body");
  const doc = {
    body,
    documentElement: body,
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => elementsById.get(id) || null,
    querySelector: () => null,
  };
  const win = { location: { hash: "#/watch?v=chHudVid" } };
  const video = { currentTime: 5, duration: 400 };
  const ctx = vm.createContext({
    document: doc,
    window: win,
    console,
    configRead: () => true,
    t: (_k, fb) => fb || _k,
    showToast: (a, b) => toasts.push({ a, b }),
    isWatchPageActive: () => true,
    hasOpenOverlayInDom: () => false,
    isTextInputActive: () => false,
    isPlayerControlsVisible: () => true,
    registerKeyHandler: () => () => {},
    KEY_PRIORITIES: { MODAL: 100, OVERLAY: 80, FEATURE: 50 },
    getCurrentPlayer: () => ({ getVideoData: () => ({ video_id: "chHudVid" }) }),
    getCurrentVideo: () => video,
    getStoryboardFrameAtTime: () => null,
    scheduleTimeout: () => () => {},
  });
  loadPlayerController(ctx);
  vm.runInContext(
    stripEsm(readRel("mods/shared/boundedCache.js")) + "\n" +
    stripEsm(readRel("mods/features/chapters/parser.js")) + "\n" +
    stripEsm(readRel("mods/features/chapters/overlay.js")) + "\n" +
    stripEsm(readRel("mods/features/chapterStrip.js")),
    ctx,
  );
  ctx.captureChaptersFromResponse({
    videoDetails: { videoId: "chHudVid" },
    playerOverlays: {
      playerOverlayRenderer: {
        decoratedPlayerBarRenderer: {
          decoratedPlayerBarRenderer: {
            playerBar: {
              multiMarkersPlayerBarRenderer: {
                markersMap: [{
                  key: "DESCRIPTION_CHAPTERS",
                  value: {
                    chapters: [
                      { chapterRenderer: { title: { simpleText: "Intro" }, timeRangeStartMillis: 0 } },
                      { chapterRenderer: { title: { simpleText: "Core" }, timeRangeStartMillis: 60000 } },
                      { chapterRenderer: { title: { simpleText: "Outro" }, timeRangeStartMillis: 180000 } },
                    ],
                  },
                }],
              },
            },
          },
        },
      },
    },
  });

  // Jump Next twice -> single #axo-chapter-pill updated in place, zero native toasts
  assert.equal(ctx.jumpNextChapter({ document: doc, window: win }), true);
  const pill = doc.getElementById("axo-chapter-pill");
  assert.ok(pill, "#axo-chapter-pill must render on CH+ jump");
  assert.equal(pill.textContent, "Chapter 2/3 • Core (1:00)");

  assert.equal(ctx.jumpNextChapter({ document: doc, window: win }), true);
  assert.strictEqual(doc.getElementById("axo-chapter-pill"), pill, "must reuse single #axo-chapter-pill node");
  assert.equal(pill.textContent, "Chapter 3/3 • Outro (3:00)");

  // Past end -> boundary message updates same pill in place, still zero native toasts
  assert.equal(ctx.jumpNextChapter({ document: doc, window: win }), false);
  assert.equal(pill.textContent, "Already on last chapter");
  assert.equal(toasts.length, 0, "CH+ chapter jumps must not spam native top-right toasts");
});

test("Polish 4: ui.css covers focused stroked SVGs and non-focused center transport buttons", () => {
  const css = readRel("mods/ui/ui.css");
  assert.match(css, /\[stroke\]:not\(\[stroke="none"\]\)\{stroke:#0f0f0f!important\}/);
  assert.match(css, /ytlr-transport-controls-renderer ytlr-button-renderer:not\(\.zylon-focus\) yt-button-container:not\(\.zylon-focus\)/);
  assert.match(css, /ytlr-player-controls-container > div > ytlr-button-renderer:not\(\.zylon-focus\) yt-button-container:not\(\.zylon-focus\)/);
});
