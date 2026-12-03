"use strict";

// Real-TV (YouTube Leanback) adversarial edge-case regression suite.
// Simulates real TV states that slip past bare mocked unit tests:
//   1. Home/Browse/Search with an active inline <video> preview AND ?v=abc12345678 in #/ hash
//   2. Watch page with visible focused ytlr-browse-page.zylon-focus / ytlr-search-page.zylon-focus / ytlr-shorts-page.zylon-focus
//   3. Watch page with an open Long-Press menu / Settings overlay / Search text input
// Verifies every watch-only feature & capture-phase keydown/wheel/mouse listener stays silent.

const test = require("node:test");
const { injectRuntimeBuses } = require("./support/runtime-buses.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const acorn = require(path.join(__dirname, "..", "mods", "node_modules", "acorn"));
const chrome47 = require("./fixtures/chrome47-dom.json");

const ROOT = path.resolve(__dirname, "..");

function readMod(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function stripEsm(rel) {
  return readMod(rel)
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+\{[\s\S]*?\};?\s*$/gm, "")
    .replace(/^\s*export\s+default\s+/gm, "")
    .replace(/^\s*export\s+(?=(?:var|let|const|function|class)\b)/gm, "");
}

class FakeClassList {
  constructor(initial) {
    this._set = new Set(initial || []);
  }
  add(...names) {
    for (const n of names) if (n) this._set.add(n);
  }
  remove(...names) {
    for (const n of names) this._set.delete(n);
  }
  contains(n) {
    return this._set.has(n);
  }
  toggle(n, force) {
    if (force === undefined) {
      if (this._set.has(n)) {
        this._set.delete(n);
        return false;
      }
      this._set.add(n);
      return true;
    }
    if (force) this._set.add(n);
    else this._set.delete(n);
    return !!force;
  }
  toArray() {
    return Array.from(this._set);
  }
}

class FakeElement {
  constructor(tag, classes) {
    this.nodeType = 1;
    this.tagName = String(tag || "div").toUpperCase();
    this.id = "";
    this.classList = new FakeClassList(classes);
    this.style = {};
    this.attributes = {};
    this.children = [];
    this.parentNode = null;
    this.textContent = "";
    this._listeners = {};
  }
  get className() {
    return this.classList.toArray().join(" ");
  }
  set className(v) {
    this.classList = new FakeClassList(String(v || "").split(/\s+/).filter(Boolean));
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
  }
  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
  }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) this.children.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  addEventListener(type, fn) {
    this._listeners[type] = this._listeners[type] || [];
    this._listeners[type].push(fn);
  }
  removeEventListener(type, fn) {
    const list = this._listeners[type];
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx !== -1) list.splice(idx, 1);
  }
  closest(sel) {
    const parts = sel.split(",").map((s) => s.trim().toUpperCase());
    let cur = this;
    while (cur) {
      if (parts.includes(cur.tagName)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  getClientRects() {
    return [];
  }
  querySelector() {
    return null;
  }
}

function makeFakeTvEnv(initialHash) {
  const winListeners = {};
  const docListeners = {};
  const body = new FakeElement("body");
  const head = new FakeElement("head");
  const extraMatches = new Map(); // selector -> Element[]

  const doc = {
    body,
    head,
    documentElement: body,
    hidden: false,
    readyState: "complete",
    activeElement: null,
    createElement: (tag) => new FakeElement(tag),
    getElementById(id) {
      function walk(node) {
        if (node.id === id) return node;
        for (const ch of node.children || []) {
          const hit = walk(ch);
          if (hit) return hit;
        }
        return null;
      }
      return walk(body) || walk(head);
    },
    querySelectorAll(sel) {
      if (extraMatches.has(sel)) return extraMatches.get(sel);
      const out = [];
      for (const part of sel.split(",").map((s) => s.trim())) {
        if (extraMatches.has(part)) {
          for (const el of extraMatches.get(part)) {
            if (!out.includes(el)) out.push(el);
          }
        }
      }
      return out;
    },
    querySelector(sel) {
      const list = doc.querySelectorAll(sel);
      return list.length ? list[0] : null;
    },
    addEventListener(type, fn) {
      docListeners[type] = docListeners[type] || [];
      docListeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners[type];
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
  };

  const win = {
    document: doc,
    location: {
      hash: initialHash || "#/",
      href: "https://www.youtube.com/tv" + (initialHash || "#/"),
      reloadCalls: 0,
      reload() {
        this.reloadCalls += 1;
      },
    },
    getComputedStyle(el) {
      return {
        display: (el && el.style && el.style.display) || "block",
        visibility: (el && el.style && el.style.visibility) || "visible",
        opacity: (el && el.style && el.style.opacity) || "1",
      };
    },
    addEventListener(type, fn) {
      winListeners[type] = winListeners[type] || [];
      winListeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners[type];
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
  };

  function setHash(hash) {
    win.location.hash = hash;
    win.location.href = "https://www.youtube.com/tv" + hash;
    for (const fn of (winListeners.hashchange || []).slice()) fn();
  }

  function dispatchKey(target, type, keyCode, extra) {
    let prevented = false;
    let stopped = false;
    let immediateStopped = false;
    const evt = Object.assign(
      {
        type,
        keyCode,
        which: keyCode,
        key: "",
        target: body,
        preventDefault() {
          prevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
        stopImmediatePropagation() {
          immediateStopped = true;
        },
      },
      extra || {},
    );
    const map = target === "doc" ? docListeners : winListeners;
    for (const fn of (map[type] || []).slice()) fn(evt);
    return { evt, prevented, stopped, immediateStopped };
  }

  return {
    win,
    doc,
    body,
    extraMatches,
    winListeners,
    docListeners,
    setHash,
    dispatchKey,
    setSelector(sel, els) {
      if (!els || els.length === 0) extraMatches.delete(sel);
      else extraMatches.set(sel, els);
    },
    setOpenOverlay(open) {
      if (open) {
        const panel = new FakeElement("ytlr-overlay-panel-renderer");
        extraMatches.set("ytlr-popup-container ytlr-overlay-panel-renderer", [panel]);
      } else {
        extraMatches.delete("ytlr-popup-container ytlr-overlay-panel-renderer");
      }
    },
  };
}

// ============================================================================
// 1. Canonical isWatchPageActive() & isTextInputActive() in ytSelectors.js
// ============================================================================

test("ytSelectors.isWatchPageActive strictly rejects Home ?v= preview, Shorts, and visible Browse/Search", () => {
  const src = stripEsm("mods/shared/ytSelectors.js");
  assert.doesNotThrow(() => acorn.parse(src, { ecmaVersion: 5 }), "ytSelectors.js must stay ES5-safe");

  const env = makeFakeTvEnv("#/?v=abc12345678");
  const ctx = injectRuntimeBuses(vm.createContext({ window: env.win, document: env.doc }));
  vm.runInContext(src, ctx, { filename: "mods/shared/ytSelectors.js" });

  // Home page with ?v=abc12345678 in #/ hash -> MUST be false
  assert.equal(ctx.isWatchPageActive(env.win, env.doc), false);

  // #/watch without v= -> false
  env.setHash("#/watch");
  assert.equal(ctx.isWatchPageActive(env.win, env.doc), false);

  // Valid #/watch?v=abc12345678 -> true
  env.setHash("#/watch?v=abc12345678");
  assert.equal(ctx.isWatchPageActive(env.win, env.doc), true);

  // Visible focused Shorts page -> false
  const shortsEl = new FakeElement("ytlr-shorts-page", ["zylon-focus"]);
  env.setSelector("ytlr-shorts-page.zylon-focus", [shortsEl]);
  assert.equal(ctx.isWatchPageActive(env.win, env.doc), false);
  env.setSelector("ytlr-shorts-page.zylon-focus", []);

  // Visible focused Browse page -> false
  const browseEl = new FakeElement("ytlr-browse-page", ["zylon-focus"]);
  env.setSelector("ytlr-browse-page.zylon-focus", [browseEl]);
  assert.equal(ctx.isWatchPageActive(env.win, env.doc), false);

  // Hidden Browse page (display:none or zylon-hidden) -> true
  browseEl.style.display = "none";
  assert.equal(ctx.isWatchPageActive(env.win, env.doc), true);
  browseEl.style.display = "block";
  browseEl.classList.add("zylon-hidden");
  assert.equal(ctx.isWatchPageActive(env.win, env.doc), true);
  env.setSelector("ytlr-browse-page.zylon-focus", []);

  // Visible focused Search page -> false
  const searchEl = new FakeElement("ytlr-search-page", ["zylon-focus"]);
  env.setSelector("ytlr-search-page.zylon-focus", [searchEl]);
  assert.equal(ctx.isWatchPageActive(env.win, env.doc), false);
  env.setSelector("ytlr-search-page.zylon-focus", []);

  // Text input detection
  const inputEl = new FakeElement("input");
  assert.equal(ctx.isTextInputActive({ target: inputEl }, env.doc), true);
  env.doc.activeElement = inputEl;
  assert.equal(ctx.isTextInputActive({ target: env.body }, env.doc), true);
  env.doc.activeElement = null;
  assert.equal(ctx.isTextInputActive({ target: env.body }, env.doc), false);
});

// ============================================================================
// 2. onePressMode.js: OK hold, Left/Right hold, tap, overlay mid-hold
// ============================================================================

test("onePressMode stays completely silent on Home inline preview (?v= in #/) and when overlay opens mid-hold", () => {
  const env = makeFakeTvEnv("#/?v=abc12345678");
  const previewVideo = { paused: false, currentTime: 15, duration: 120, playbackRate: 1, pause() { this.paused = true; }, play() { this.paused = false; } };
  const timers = [];
  const intervals = [];
  let nextId = 1;

  const ctx = injectRuntimeBuses(vm.createContext({
    window: env.win,
    document: env.doc,
    configRead: (k) => (k === "enableOnePressMode" ? true : false),
    getCurrentPlayer: () => null,
    getCurrentVideo: () => previewVideo,
    showToast: () => {},
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    setInterval: (fn, ms) => {
      const id = nextId++;
      intervals.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearInterval: (id) => {
      const t = intervals.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
  }));

  vm.runInContext(
    stripEsm("mods/shared/ytSelectors.js") + "\n" + stripEsm("mods/features/onePressMode.js") + "\n;initOnePressMode();",
    ctx,
    { filename: "mods/features/onePressMode.js" },
  );

  // On Home with ?v=abc12345678 and playing preview <video>: OK, Left, Right MUST NOT be stolen
  for (const code of [13, 37, 39]) {
    const res = env.dispatchKey("win", "keydown", code);
    assert.equal(res.prevented, false, `keyCode ${code} must not be prevented on Home preview`);
    assert.equal(res.stopped, false, `keyCode ${code} must not be stopped on Home preview`);
  }
  assert.equal(previewVideo.currentTime, 15);
  assert.equal(previewVideo.playbackRate, 1);
  assert.equal(previewVideo.paused, false);

  // Switch to real Watch page, but open Long-Press / Settings overlay -> still silent
  env.setHash("#/watch?v=abc12345678");
  env.setOpenOverlay(true);
  for (const code of [13, 37, 39]) {
    const res = env.dispatchKey("win", "keydown", code);
    assert.equal(res.prevented, false, `keyCode ${code} must pass through while overlay is open`);
  }

  // Close overlay, start Right hold on Watch page, THEN open overlay BEFORE 1000ms hold timer fires
  env.setOpenOverlay(false);
  const downRight = env.dispatchKey("win", "keydown", 39);
  assert.equal(downRight.prevented, true, "Right tap handled on clean Watch page");
  env.setOpenOverlay(true);
  for (const t of timers) {
    if (!t.cleared) t.fn();
  }
  assert.equal(previewVideo.playbackRate, 1, "onHoldStart must NOT activate 2x after overlay opened");

  // Release Right, start OK hold, open overlay before OK hold fires
  env.dispatchKey("win", "keyup", 39);
  env.setOpenOverlay(false);
  timers.length = 0;
  env.dispatchKey("win", "keydown", 13);
  env.setOpenOverlay(true);
  for (const t of timers) {
    if (!t.cleared) t.fn();
  }
  assert.equal(previewVideo.playbackRate, 1, "onOkHoldStart must NOT activate 2x after overlay opened");
  env.dispatchKey("win", "keyup", 13);
  assert.equal(previewVideo.paused, false, "short OK release must NOT toggle pause after overlay opened");
});

// ============================================================================
// 3. sponsorblock/hud.js & controller.js: Undo Left/Back, full badge, preview skip
// ============================================================================

test("sponsorblock hud & controller never steal Left/Back on Home or overlays, and never skip/badge Home previews", () => {
  const env = makeFakeTvEnv("#/?v=abc12345678");
  const previewVideo = {
    paused: false,
    seeking: false,
    currentTime: 25,
    duration: 120,
    addEventListener() {},
    removeEventListener() {},
  };

  const ctx = injectRuntimeBuses(vm.createContext({
    window: env.win,
    document: env.doc,
    location: env.win.location,
    configRead: () => true,
    showToast: () => {},
    t: (k) => k,
    getCurrentVideo: () => previewVideo,
    OVERLAY_ID: "axo-sb-bar",
    renderSponsorBlockOverlay: () => {},
    clearSponsorBlockOverlay: () => {},
    segmentCache: new Map(),
    colorOf: () => "#00d400",
    modeOf: () => "skip",
    normalize: (x) => x,
    requestSegments: () => ({ promise: Promise.resolve([]), abort() {} }),
    voteOnSegment: () => Promise.resolve({ ok: true }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  }));

  vm.runInContext(
    stripEsm("mods/shared/ytSelectors.js") +
      "\n" +
      stripEsm("mods/features/sponsorblock/skipper.js") +
      "\n" +
      stripEsm("mods/features/sponsorblock/hud.js") +
      "\n" +
      stripEsm("mods/shared/styleManager.js") + "\n" + stripEsm("mods/features/sponsorblock/controller.js") + "\nthis.SponsorBlockHandler = SponsorBlockHandler;",
    ctx,
    { filename: "mods/features/sponsorblock/bundle.js" },
  );

  // Full sponsor badge MUST NOT mount on Home preview (#/?v=abc12345678)
  const badgeOnHome = ctx.syncFullSponsorBadge(true, env.doc, { window: env.win });
  assert.equal(badgeOnHome, null);
  assert.equal(env.doc.getElementById("axo-sb-full-badge"), null);

  // Handler tick() MUST NOT skip Home inline preview <video>
  const handler = new ctx.SponsorBlockHandler("abc12345678");
  handler.segments = [{ key: "k1", uuid: "u1", start: 20, end: 40, category: "sponsor", mode: "skip" }];
  handler.segments.hasFullSponsor = true;
  handler.apply(handler.segments);
  handler.attach(previewVideo);
  handler.tick();
  assert.equal(previewVideo.currentTime, 25, "SponsorBlock must NOT auto-skip Home preview video");
  assert.equal(env.doc.getElementById("axo-sb-full-badge"), null, "Full sponsor badge must NOT mount on Home");

  // Fake a recent skipped segment record
  let undoCalls = 0;
  const fakeHandler = {
    lastSkippedSegment: { uuid: "u1", startTime: 20, endTime: 40, skippedAt: Date.now() },
    tryUndoLastSkip() {
      undoCalls += 1;
      return true;
    },
  };

  // On Home (#/?v=abc12345678): NEITHER Left (37) NOR Back (10009) may be stolen
  assert.equal(ctx.handleUndoKeyPress({ keyCode: 37 }, fakeHandler, { window: env.win, document: env.doc }), false);
  assert.equal(ctx.handleUndoKeyPress({ keyCode: 10009 }, fakeHandler, { window: env.win, document: env.doc }), false);
  assert.equal(undoCalls, 0);

  // On Watch page WITH open Long-Press/Settings overlay: NEITHER Left NOR Back may be stolen
  env.setHash("#/watch?v=abc12345678");
  env.setOpenOverlay(true);
  assert.equal(ctx.handleUndoKeyPress({ keyCode: 37 }, fakeHandler, { window: env.win, document: env.doc }), false);
  assert.equal(ctx.handleUndoKeyPress({ keyCode: 10009 }, fakeHandler, { window: env.win, document: env.doc }), false);
  assert.equal(undoCalls, 0);

  // On clean Watch page (no overlay): Left undo works cleanly
  env.setOpenOverlay(false);
  assert.equal(ctx.handleUndoKeyPress({ keyCode: 37 }, fakeHandler, { window: env.win, document: env.doc }), true);
  assert.equal(undoCalls, 1);

  handler.destroy();
});

// ============================================================================
// 4. liveTweaks.js: Drift pill silent on Home preview & hides on leaving watch
// ============================================================================

test("liveTweaks never mounts drift pill on Home live preview and removes it immediately on leaving #/watch", () => {
  const env = makeFakeTvEnv("#/?v=livepreview");
  const liveVideo = {
    duration: Infinity,
    currentTime: 100,
    seekable: { length: 1, start: () => 0, end: () => 130 },
  };
  const pcListeners = {};
  const playerController = {
    on(ev, fn) {
      pcListeners[ev] = pcListeners[ev] || [];
      pcListeners[ev].push(fn);
      return () => {};
    },
  };

  const ctx = injectRuntimeBuses(vm.createContext({
    window: env.win,
    document: env.doc,
    configRead: () => true,
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    PlayerController: playerController,
    getCurrentVideo: () => liveVideo,
    showToast: () => {},
    t: (k) => k,
  }));

  vm.runInContext(
    stripEsm("mods/shared/ytSelectors.js") + "\n" + stripEsm("mods/shared/featureDeps.js") + "\n" + stripEsm("mods/features/liveTweaks.js"),
    ctx,
    { filename: "mods/features/liveTweaks.js" },
  );

  ctx.initLiveTweaks();
  assert.equal(env.doc.getElementById("axo-live-drift-pill"), null, "no drift pill on Home live preview");

  // Enter Watch page -> no top-left/corner drift pill overlay is mounted
  env.setHash("#/watch?v=live1234567");
  assert.equal(env.doc.getElementById("axo-live-drift-pill"), null, "no drift pill overlay on Watch page");

  // Leave Watch page -> still no drift pill
  env.setHash("#/");
  assert.equal(env.doc.getElementById("axo-live-drift-pill"), null, "no drift pill on leaving #/watch");

  ctx.destroyLiveTweaks();
});

// ============================================================================
// 5. pauseOnBlur.js: Never pauses or auto-resumes Home inline preview
// ============================================================================

test("pauseOnBlur ignores Long-Press menus on Home while a tile preview plays", () => {
  const env = makeFakeTvEnv("#/?v=abc12345678");
  let pauseCalls = 0;
  let playCalls = 0;
  const previewVideo = {
    paused: false,
    ended: false,
    pause() {
      pauseCalls += 1;
      this.paused = true;
    },
    play() {
      playCalls += 1;
      this.paused = false;
    },
  };
  const timers = [];

  const ctx = injectRuntimeBuses(vm.createContext({
    window: env.win,
    document: env.doc,
    configRead: () => true,
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    getCurrentPlayer: () => null,
    getCurrentVideo: () => previewVideo,
    getPlayerVideoId: () => "abc12345678",
    watchVideoId: () => () => {},
    PlayerController: undefined,
    isOverlayOpenCommand: (c) => !!(c && c.openPopupAction),
    isOverlayCloseCommand: (c) => !!(c && c.signalAction),
    setTimeout: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimeout: () => {},
  }));

  vm.runInContext(
    stripEsm("mods/shared/ytSelectors.js") + "\n" + stripEsm("mods/features/pauseOnBlur.js"),
    ctx,
    { filename: "mods/features/pauseOnBlur.js" },
  );

  // Open Long-Press menu on Home while preview is playing
  ctx.handleOverlayCommand({ openPopupAction: { popupType: "MODAL" } });
  assert.equal(pauseCalls, 0, "must NOT pause Home preview");
  assert.equal(ctx.getPauseOnBlurState().pausedByAxoTube, false, "must NOT set pausedByAxoTube on Home");

  // Close Long-Press menu on Home -> must NOT auto-resume
  ctx.handleOverlayCommand({ signalAction: { signal: "POPUP_BACK" } });
  for (const fn of timers) fn();
  assert.equal(playCalls, 0, "must NOT auto-resume Home preview on menu close");
});

// ============================================================================
// 6. autoSubtitles.js: Never forces captions on Home inline previews
// ============================================================================

test("autoSubtitles never enables captions on Home inline previews", () => {
  const env = makeFakeTvEnv("#/?v=abc12345678");
  let setOptionCalls = 0;
  const player = {
    getVideoData: () => ({ video_id: "abc12345678" }),
    loadModule: () => {},
    getOptions: () => ["captions"],
    getOption: (m, k) => (k === "tracklist" ? [{ languageCode: "en", kind: "asr" }] : null),
    setOption: () => {
      setOptionCalls += 1;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  let videoWatcher = null;

  const ctx = injectRuntimeBuses(vm.createContext({
    window: env.win,
    document: env.doc,
    configRead: (k) => k === "enableAutoSubtitles" || k === "autoSubtitleForceEnglishAuto" || (k === "autoSubtitleLanguage" ? "en" : true),
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    getCurrentPlayer: () => player,
    watchVideoId: (fn) => {
      videoWatcher = fn;
      return () => {};
    },
    PlayerController: undefined,
    debugLog: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
  }));

  vm.runInContext(
    stripEsm("mods/shared/ytSelectors.js") + "\n" + stripEsm("mods/features/autoSubtitles.js") + "\n;initAutoSubtitles();",
    ctx,
    { filename: "mods/features/autoSubtitles.js" },
  );

  if (videoWatcher) videoWatcher("abc12345678");
  assert.equal(setOptionCalls, 0, "autoSubtitles must NOT force captions on Home preview");

  // Navigating to Watch page applies captions
  env.setHash("#/watch?v=abc12345678");
  assert.equal(setOptionCalls, 1, "autoSubtitles applies captions once on Watch page");
});

// ============================================================================
// 7. autoFrameRate.js: Never triggers HDMI refresh-rate switch on Home preview
// ============================================================================

test("autoFrameRate never calls SetFrameRate on Home preview (?v= in #/ or visible browse page)", () => {
  const env = makeFakeTvEnv("#/?v=abc12345678");
  const rateCalls = [];
  let playbackStartCb = null;
  const player = {
    addEventListener(ev, fn) {
      if (ev === "onPlaybackStartExternal") playbackStartCb = fn;
    },
    removeEventListener() {},
    getStatsForNerds: () => ({ resolution: "1920x1080@23.976" }),
  };
  const previewVideo = { paused: false, ended: false, seeking: false, pause() {}, play() {} };

  const ctx = injectRuntimeBuses(vm.createContext({
    window: env.win,
    document: env.doc,
    nativeHost: () => ({ SetFrameRate: (r) => rateCalls.push(r) }),
    getHostBridge: () => null,
    configRead: (k) => (k === "autoFrameRate" ? true : 0),
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    getCurrentPlayer: () => player,
    getCurrentVideo: () => previewVideo,
    getPlayerVideoId: () => "abc12345678",
    watchPlayer: () => () => {},
    watchVideo: () => () => {},
    watchVideoId: () => () => {},
    PlayerController: undefined,
    setTimeout: (fn) => {
      fn();
      return 1;
    },
    clearTimeout: () => {},
    console: { warn() {}, error() {}, log() {} },
  }));

  vm.runInContext(
    stripEsm("mods/shared/ytSelectors.js") + "\n" + stripEsm("mods/features/autoFrameRate.js") + "\n;initAutoFrameRate();",
    ctx,
    { filename: "mods/features/autoFrameRate.js" },
  );

  assert.ok(playbackStartCb, "attached to player");
  playbackStartCb();
  assert.deepEqual(rateCalls, [], "must NOT switch HDMI refresh rate on Home preview");

  // Even on #/watch?v=... if ytlr-browse-page.zylon-focus is visible -> still blocked
  env.setSelector("ytlr-browse-page.zylon-focus", [new FakeElement("ytlr-browse-page", ["zylon-focus"])]);
  env.setHash("#/watch?v=abc12345678");
  playbackStartCb();
  assert.deepEqual(rateCalls, [], "must NOT switch HDMI refresh rate while browse page is focused");

  // Clean watch page -> switches once
  env.setSelector("ytlr-browse-page.zylon-focus", []);
  playbackStartCb();
  assert.deepEqual(rateCalls, [23.976]);
});

// ============================================================================
// 8. audioMode.js: Refuses Home, exits cleanly on leaving #/watch
// ============================================================================

test("audioMode refuses activation on Home preview (shows toast) and exits cleanly on leaving #/watch", () => {
  const env = makeFakeTvEnv("#/?v=abc12345678");
  const toasts = [];
  const ctx = injectRuntimeBuses(vm.createContext({
    window: env.win,
    document: env.doc,
    configRead: () => true,
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    PlayerController: { on: () => () => {} },
    getCurrentPlayer: () => null,
    formatClock: () => "12:00",
    showToast: (t, m) => toasts.push([t, m]),
    setInterval: () => 1,
    clearInterval: () => {},
  }));

  vm.runInContext(
    stripEsm("mods/shared/ytSelectors.js") + "\n" + stripEsm("mods/shared/featureDeps.js") + "\n" + stripEsm("mods/features/audioMode/platform.js") + "\n" + stripEsm("mods/features/audioMode/overlay.js") + "\n" + stripEsm("mods/features/audioMode.js"),
    ctx,
    { filename: "mods/features/audioMode.js" },
  );

  ctx.initAudioMode();
  assert.equal(ctx.enterAudioMode(), false, "refuses to enter Audio Mode on Home preview");
  assert.equal(toasts.length, 1, "shows brief toast when invoked on Home");

  // Enters on Watch page, then exits cleanly on hashchange back to Home
  env.setHash("#/watch?v=abc12345678");
  assert.equal(ctx.enterAudioMode(), true);
  assert.equal(ctx.isAudioModeActive(), true);
  env.setHash("#/");
  assert.equal(ctx.isAudioModeActive(), false, "exits Audio Mode cleanly when leaving #/watch");
  ctx.destroyAudioMode();
});

// ============================================================================
// 9. webOS magicRemote.js: Wheel, middle-click, cursor auto-hide on Home & overlays
// ============================================================================

test("webOS magicRemote wheel, middle-click, and pointer auto-hide stay silent on Home preview and open overlays", () => {
  const env = makeFakeTvEnv("#/?v=abc12345678");
  const previewVideo = { paused: false, ended: false, currentTime: 50, duration: 300, volume: 0.5 };
  const dispatched = [];
  const timers = [];
  let now = 1000;

  const ctx = injectRuntimeBuses(vm.createContext({
    window: env.win,
    document: env.doc,
    configRead: (k) => {
      if (k === "enableWebosPointerAutoHide") return true;
      if (k === "webosWheelAction") return "seek";
      return "none";
    },
    showToast: () => {},
    getCurrentVideo: () => previewVideo,
    PlayerController: { on: () => () => {}, getState: () => ({ overlayOpen: false }) },
    dispatchShortcutAction: (a) => dispatched.push(a),
    isTextInputFocused: () => false,
    setTimeout: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimeout: () => {},
  }));

  vm.runInContext(
    stripEsm("mods/shared/ytSelectors.js") + "\n" + stripEsm("mods/platforms/webos/magicRemote.js"),
    ctx,
    { filename: "mods/platforms/webos/magicRemote.js" },
  );

  ctx.initWebOSMagicRemote({ window: env.win, document: env.doc, now: () => (now += 500) });

  // Wheel & middle-click & pointer hide on Home preview -> all silent
  for (const fn of env.docListeners.wheel || []) fn({ deltaY: -100, preventDefault() {} });
  for (const fn of env.docListeners.mousedown || []) fn({ button: 1, preventDefault() {}, stopPropagation() {} });
  for (const fn of env.docListeners.mousemove || []) fn({});
  for (const fn of timers) fn();

  assert.equal(previewVideo.currentTime, 50, "wheel must NOT seek Home preview");
  assert.deepEqual(dispatched, [], "middle-click must NOT fire on Home preview");
  assert.equal(env.body.classList.contains("axo-webos-cursor-hidden"), false, "cursor must NOT auto-hide on Home preview");

  // Watch page WITH open overlay -> still silent
  env.setHash("#/watch?v=abc12345678");
  env.setOpenOverlay(true);
  timers.length = 0;
  for (const fn of env.docListeners.wheel || []) fn({ deltaY: -100, preventDefault() {} });
  for (const fn of env.docListeners.mousedown || []) fn({ button: 1, preventDefault() {}, stopPropagation() {} });
  for (const fn of env.docListeners.mousemove || []) fn({});
  for (const fn of timers) fn();

  assert.equal(previewVideo.currentTime, 50, "wheel must NOT seek when overlay is open");
  assert.deepEqual(dispatched, [], "middle-click must NOT fire when overlay is open");
  assert.equal(env.body.classList.contains("axo-webos-cursor-hidden"), false, "cursor must NOT auto-hide when overlay is open");

  ctx.destroyWebOSMagicRemote();
});

// ============================================================================
// 10. shared/remoteShortcuts.js: Watch-only shortcuts on Home vs openVideoDetails
// ============================================================================

test("remoteShortcuts guards watch-only shortcuts on Home preview while allowing openVideoDetails on focused tile", () => {
  const env = makeFakeTvEnv("#/?v=abc12345678");
  const previewVideo = { playbackRate: 1 };
  let captionMutated = false;
  let undoCalled = false;
  let highlightCalled = false;
  let liveCalled = false;
  const openedDetails = [];

  const ctx = injectRuntimeBuses(vm.createContext({
    window: env.win,
    document: env.doc,
    configRead: () => 1,
    configWrite: () => {},
    showToast: () => {},
    showVideoDetailsModal: (d) => openedDetails.push(d),
    toggleAudioMode: () => false,
    jumpToHighlight: () => {
      highlightCalled = true;
      return true;
    },
    undoLastSkip: () => {
      undoCalled = true;
      return true;
    },
    jumpToLiveEdge: () => {
      liveCalled = true;
      return true;
    },
    getCurrentPlayer: () => ({
      setOption: () => {
        captionMutated = true;
      },
      getOption: () => [{ languageCode: "en" }],
    }),
    getCurrentVideo: () => previewVideo,
    getPlayerVideoId: () => "abc12345678",
    t: (k) => k,
  }));

  vm.runInContext(
    stripEsm("mods/shared/ytSelectors.js") + "\n" + stripEsm("mods/platforms/shared/remoteShortcuts/helpers.js") + "\n" + stripEsm("mods/platforms/shared/remoteShortcuts/handlers.js") + "\n" + stripEsm("mods/platforms/shared/remoteShortcuts.js"),
    ctx,
    { filename: "mods/platforms/shared/remoteShortcuts.js" },
  );

  // All 5 watch-only shortcuts MUST refuse on Home preview without mutating video/player
  assert.equal(ctx.dispatchShortcutAction("toggle2xSpeed", { window: env.win, document: env.doc }), false);
  assert.equal(ctx.dispatchShortcutAction("toggleSubtitles", { window: env.win, document: env.doc }), false);
  assert.equal(ctx.dispatchShortcutAction("undoSponsorSkip", { window: env.win, document: env.doc }), false);
  assert.equal(ctx.dispatchShortcutAction("jumpToHighlight", { window: env.win, document: env.doc }), false);
  assert.equal(ctx.dispatchShortcutAction("jumpToLiveEdge", { window: env.win, document: env.doc }), false);
  assert.equal(previewVideo.playbackRate, 1);
  assert.equal(captionMutated, false);
  assert.equal(undoCalled, false);
  assert.equal(highlightCalled, false);
  assert.equal(liveCalled, false);

  // openVideoDetails works on a focused Home tile when no overlay is open
  const tile = new FakeElement("ytlr-tile-renderer", ["zylon-focus"]);
  tile.setAttribute("data-video-id", "tileVid999");
  tile.setAttribute("aria-label", "Tile Title");
  env.setSelector("ytlr-tile-renderer.zylon-focus", [tile]);
  assert.equal(ctx.dispatchShortcutAction("openVideoDetails", { window: env.win, document: env.doc }), true);
  assert.equal(openedDetails.length, 1);
  assert.equal(openedDetails[0].videoId, "tileVid999");

  // openVideoDetails refuses when an overlay is already open
  env.setOpenOverlay(true);
  assert.equal(ctx.dispatchShortcutAction("openVideoDetails", { window: env.win, document: env.doc }), false);
  assert.equal(openedDetails.length, 1);
});

// ============================================================================
// 11. speedUI.js & playbackRecovery.js: Never steal `/` in text input or Blue on Home
// ============================================================================

test("speedUI ignores '/' key (191) inside Search inputs and open overlays; playbackRecovery ignores Home preview errors", () => {
  const env = makeFakeTvEnv("#/?v=abc12345678");
  let speedModalOpened = 0;

  const speedCtx = injectRuntimeBuses(vm.createContext({
    window: env.win,
    document: env.doc,
    configRead: (k) => (k === "videoSpeed" ? 1 : 0.25),
    configChangeEmitter: { addEventListener() {} },
    showModal: () => {
      speedModalOpened += 1;
    },
    buttonItem: (x) => x,
    overlayPanelItemListRenderer: (x) => x,
    getCurrentVideo: () => null,
    watchVideo: () => () => {},
    console: { warn() {}, error() {} },
  }));

  vm.runInContext(
    stripEsm("mods/shared/ytSelectors.js") + "\n" + stripEsm("mods/ui/speedUI.js"),
    speedCtx,
    { filename: "mods/ui/speedUI.js" },
  );

  // Typing '/' (191) inside Search input -> MUST NOT be stolen
  const searchInput = new FakeElement("input");
  const inInput = env.dispatchKey("doc", "keydown", 191, { target: searchInput });
  assert.equal(inInput.prevented, false);
  assert.equal(speedModalOpened, 0);

  // Pressing '/' (191) while overlay is open -> MUST NOT be stolen
  env.setOpenOverlay(true);
  const inOverlay = env.dispatchKey("doc", "keydown", 191, { target: env.body });
  assert.equal(inOverlay.prevented, false);
  assert.equal(speedModalOpened, 0);

  // playbackRecovery on Home preview video error -> MUST NOT arm Blue (406) reload
  const recCtx = injectRuntimeBuses(vm.createContext({
    window: env.win,
    document: env.doc,
    location: env.win.location,
    t: (k) => k,
    showToast: () => {},
    PlayerController: { on: () => () => {} },
    setTimeout: () => 1,
    clearTimeout: () => {},
  }));

  vm.runInContext(
    stripEsm("mods/shared/ytSelectors.js") + "\n" + stripEsm("mods/features/playbackRecovery.js"),
    recCtx,
    { filename: "mods/features/playbackRecovery.js" },
  );

  for (const fn of env.docListeners.error || []) fn({ target: { tagName: "VIDEO" } });
  const blueRes = env.dispatchKey("win", "keydown", 406);
  assert.equal(blueRes.stopped, false, "Blue key must NOT be stolen on Home after preview video error");
  assert.equal(env.win.location.reloadCalls, 0);
  recCtx.destroyPlaybackRecovery();
});
