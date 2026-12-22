"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
const acorn = require("acorn");

function readRel(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function stripEsm(src) {
  return src
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+default\s+/g, "var __default_export = ")
    .replace(/export\s+(var|let|const|function)\s+/g, "$1 ")
    .replace(/export\s*\{[\s\S]*?\};?/g, "");
}

// =============================================================================
// 0. Strict ES5 and Chromium 47+ built-in guard on all Track C files
// =============================================================================

test("0. All Track C modified mods/ files parse as strict ES5 and avoid Chromium 47+ forbidden APIs", () => {
  const files = [
    "mods/early.js",
    "mods/userScript.js",
    "mods/features/pauseOnBlur.js",
    "mods/features/sessionStability.js",
    "mods/features/playbackRecovery.js",
    "mods/features/videoPreviews.js",
    "mods/features/standaloneDiagnostics.js",
  ];
  const forbidden = [
    ".includes(",
    ".padStart(",
    ".padEnd(",
    "Object.entries(",
    "Object.values(",
    "Number.isFinite(",
    "Number.isInteger(",
    "Number.isNaN(",
    "Array.from(",
    "new URLSearchParams(",
    "new MutationObserver",
  ];

  for (const rel of files) {
    const raw = readRel(rel);
    for (const token of forbidden) {
      assert.equal(raw.indexOf(token), -1, rel + " must not use forbidden token: " + token);
    }
    const stripped = stripEsm(raw);
    assert.doesNotThrow(
      () => acorn.parse(stripped, { ecmaVersion: 5, sourceType: "script" }),
      rel + " must parse cleanly as strict ES5"
    );
  }
});

// =============================================================================
// 1. Tizen 4/5 Home-Button Freeze Shield (early.js + pauseOnBlur.js)
// =============================================================================

test("1. Tizen 4/5 early.js visibility shield blocks YouTube listeners, spoofs hidden/visibilityState, and pauseOnBlur pauses & resumes cleanly", () => {
  const earlySrc = stripEsm(readRel("mods/early.js"));
  const pauseSrc = stripEsm(readRel("mods/features/pauseOnBlur.js"));

  let realHidden = false;
  const docCaptureListeners = {};
  const docBubbleListeners = {};
  const winCaptureListeners = {};

  function addListener(map, ev, fn) {
    map[ev] = map[ev] || [];
    map[ev].push(fn);
  }
  function removeListener(map, ev, fn) {
    if (!map[ev]) return;
    map[ev] = map[ev].filter((f) => f !== fn);
  }

  const fakeDocProto = {};
  Object.defineProperty(fakeDocProto, "hidden", {
    configurable: true,
    get() { return realHidden; },
  });
  Object.defineProperty(fakeDocProto, "visibilityState", {
    configurable: true,
    get() { return realHidden ? "hidden" : "visible"; },
  });
  Object.defineProperty(fakeDocProto, "webkitHidden", {
    configurable: true,
    get() { return realHidden; },
  });
  Object.defineProperty(fakeDocProto, "webkitVisibilityState", {
    configurable: true,
    get() { return realHidden ? "hidden" : "visible"; },
  });

  const fakeDoc = Object.create(fakeDocProto);
  fakeDoc.addEventListener = (ev, fn, capture) => {
    addListener(capture ? docCaptureListeners : docBubbleListeners, ev, fn);
  };
  fakeDoc.removeEventListener = (ev, fn, capture) => {
    removeListener(capture ? docCaptureListeners : docBubbleListeners, ev, fn);
  };
  fakeDoc.dispatchEvent = (ev) => {
    const type = ev.type;
    let immediateStopped = false;
    let stopped = false;
    ev.stopImmediatePropagation = () => { immediateStopped = true; stopped = true; };
    ev.stopPropagation = () => { stopped = true; };
    const capList = (docCaptureListeners[type] || []).slice();
    for (const fn of capList) {
      fn(ev);
      if (immediateStopped) return false;
    }
    if (stopped) return false;
    const bubList = (docBubbleListeners[type] || []).slice();
    for (const fn of bubList) {
      fn(ev);
      if (immediateStopped) return false;
    }
    return true;
  };

  const fakeWin = {
    navigator: {
      userAgent: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Version/5.0 TV Safari/537.36",
    },
    location: { search: "", hash: "#/watch?v=tizenVid123" },
    document: fakeDoc,
    addEventListener(ev, fn, capture) {
      if (capture) addListener(winCaptureListeners, ev, fn);
    },
    removeEventListener(ev, fn, capture) {
      if (capture) removeListener(winCaptureListeners, ev, fn);
    },
  };

  // Run early.js before tv.js attaches its listener
  const earlySandbox = {
    module: { exports: {} },
    console,
    window: fakeWin,
    document: fakeDoc,
    location: fakeWin.location,
    installCorsShim: () => {},
    initExperimentalResolution: () => {},
    initCodecPreference: () => {},
    installEarlyFlags: () => {},
    installEarlyYoutubeTurbo: () => {},
  };
  vm.runInNewContext(
    earlySrc + "\nmodule.exports = { isTizenHomeShieldTarget, installTizenVisibilityShield };",
    earlySandbox
  );

  // Verify Tizen 4/5 targeting vs non-Tizen
  assert.equal(earlySandbox.module.exports.isTizenHomeShieldTarget(fakeWin), true);
  assert.equal(
    earlySandbox.module.exports.isTizenHomeShieldTarget({
      navigator: { userAgent: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0)" },
    }),
    true
  );
  assert.equal(
    earlySandbox.module.exports.isTizenHomeShieldTarget({
      navigator: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0" },
    }),
    false
  );

  // Spoofed properties always appear visible to YouTube tv.js
  assert.equal(fakeDoc.hidden, false);
  assert.equal(fakeDoc.visibilityState, "visible");
  assert.equal(fakeDoc.webkitHidden, false);
  assert.equal(fakeDoc.webkitVisibilityState, "visible");
  assert.equal(fakeWin.__AXOTUBE_REAL_HIDDEN__, false);

  // Simulate YouTube tv.js attaching its own visibilitychange listener AFTER early.js
  let ytSawVisibilityChange = 0;
  fakeDoc.addEventListener("visibilitychange", () => { ytSawVisibilityChange++; }, true);
  fakeDoc.addEventListener("visibilitychange", () => { ytSawVisibilityChange++; }, false);

  // Boot pauseOnBlur.js with mocked player/video
  let pauseCalls = 0;
  let playCalls = 0;
  const scheduledTimeouts = [];
  const fakeVideo = {
    paused: false,
    ended: false,
    currentTime: 55,
    readyState: 4,
    pause() { this.paused = true; pauseCalls++; },
    play() { this.paused = false; playCalls++; return Promise.resolve(); },
  };
  const fakePlayer = {
    getPlayerState: () => (fakeVideo.paused ? 2 : 1),
    getVideoData: () => ({ video_id: "tizenVid123" }),
    pauseVideo: () => fakeVideo.pause(),
    playVideo: () => fakeVideo.play(),
  };

  const pauseSandbox = {
    module: { exports: {} },
    console,
    Date,
    window: fakeWin,
    document: fakeDoc,
    configRead: (k) => (k === "enablePauseOnBlur" || k === "enableAutoResumeOnMenuClose" ? true : false),
    configChangeEmitter: null,
    getCurrentPlayer: () => fakePlayer,
    getCurrentVideo: () => fakeVideo,
    getPlayerVideoId: () => "tizenVid123",
    watchVideoId: () => () => {},
    PlayerController: null,
    hasOpenOverlayInDom: () => false,
    invalidateOverlayCache: () => {},
    isWatchPageActive: () => true,
    isOverlayOpenCommand: () => false,
    isOverlayCloseCommand: () => false,
    isAudioModeActive: () => false,
    registerKeyHandler: () => () => {},
    KEY_PRIORITIES: { OVERLAY_UI: 30 },
    subscribeVisibility: (fn, opts) => {
      fakeDoc.addEventListener("visibilitychange", fn, !!(opts && opts.capture));
      return () => fakeDoc.removeEventListener("visibilitychange", fn, !!(opts && opts.capture));
    },
    scheduleTimeout: (fn, ms) => {
      const entry = { fn, ms, cancelled: false };
      scheduledTimeouts.push(entry);
      return () => { entry.cancelled = true; };
    },
  };
  vm.runInNewContext(
    pauseSrc + "\nmodule.exports = { initPauseOnBlur, destroyPauseOnBlur, getPauseOnBlurState, isRealDocumentHidden };",
    pauseSandbox
  );
  const pob = pauseSandbox.module.exports;
  pob.initPauseOnBlur();

  // User presses Home button on Tizen 5.0 -> underlying realHidden flips to true
  realHidden = true;
  assert.equal(fakeDoc.hidden, false, "YouTube must still see document.hidden === false");
  assert.equal(fakeDoc.visibilityState, "visible", "YouTube must still see visibilityState === visible");
  assert.equal(fakeWin.__AXOTUBE_REAL_HIDDEN__, true, "internal getter must expose true real hidden state");

  fakeDoc.dispatchEvent({ type: "visibilitychange" });
  assert.equal(ytSawVisibilityChange, 0, "YouTube tv.js visibilitychange listener must be blocked");
  assert.equal(pauseCalls, 1, "AxoTube pauseOnBlur must manually pause <video> on real hide");
  assert.equal(fakeVideo.paused, true);
  assert.equal(pob.getPauseOnBlurState().pausedForVisibility, true);

  // User returns to AxoTube -> realHidden flips back to false
  realHidden = false;
  fakeDoc.dispatchEvent({ type: "visibilitychange" });
  assert.equal(ytSawVisibilityChange, 0, "YouTube tv.js still shielded on return");

  // Run scheduled resume timer
  const activeTimers = scheduledTimeouts.filter((t) => !t.cancelled);
  assert.ok(activeTimers.length >= 1, "resume timer should be scheduled on return");
  activeTimers[activeTimers.length - 1].fn();
  assert.equal(playCalls, 1, "AxoTube must cleanly resume <video> when returning from Home");
  assert.equal(fakeVideo.paused, false);

  pob.destroyPauseOnBlur();
});

// =============================================================================
// 2. Smart Wake-Up & Standby Recovery (sessionStability.js)
// =============================================================================

test("2. sessionStability 3s heartbeat waits for online + /api/health, soft-rebuilds for <5m sleep, reloads with loop guard for >=5m sleep", async () => {
  const ssSrc = [
    stripEsm(readRel("mods/features/sessionStability/timers.js")),
    stripEsm(readRel("mods/features/sessionStability/memory.js")),
    stripEsm(readRel("mods/features/sessionStability.js")),
  ].join("\n");
  const store = {};
  const storage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };

  let online = false;
  let healthOk = false;
  let healthCalls = 0;
  let reloadCalls = 0;
  const loadVideoCalls = [];
  const winListeners = {};
  const timers = [];

  const fakeWin = {
    navigator: { get onLine() { return online; } },
    location: { hash: "#/watch?v=wakeVid42", reload() { reloadCalls++; } },
    sessionStorage: storage,
    addEventListener(ev, fn) {
      winListeners[ev] = winListeners[ev] || [];
      winListeners[ev].push(fn);
    },
    removeEventListener(ev, fn) {
      if (!winListeners[ev]) return;
      winListeners[ev] = winListeners[ev].filter((f) => f !== fn);
    },
    dispatchEvent(ev) {
      const list = (winListeners[ev.type] || []).slice();
      for (const fn of list) fn(ev);
    },
  };

  const fakeVideo = { paused: false, ended: false, currentTime: 185.7, readyState: 2, play() { return Promise.resolve(); } };
  const fakePlayer = {
    getCurrentTime: () => fakeVideo.currentTime,
    getVideoData: () => ({ video_id: "wakeVid42" }),
    loadVideoById: (id, sec) => loadVideoCalls.push([id, sec]),
  };

  const sandbox = {
    module: { exports: {} },
    console,
    Date,
    Math,
    Number,
    isFinite,
    window: fakeWin,
    navigator: fakeWin.navigator,
    location: fakeWin.location,
    sessionStorage: storage,
    setTimeout: (fn, ms) => {
      const id = timers.length + 1;
      timers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    configRead: () => true,
    configChangeEmitter: null,
    scheduleInterval: () => () => {},
    subscribeRoute: () => () => {},
    subscribeVisibility: () => () => {},
    onVideoChange: () => () => {},
    onWatchLeave: () => () => {},
    getCurrentPlayer: () => fakePlayer,
    getCurrentVideo: () => fakeVideo,
    getPlayerVideoId: () => "wakeVid42",
    isWatchPageActive: () => true,
    getServiceUrl: () => "http://127.0.0.1:8090",
    getProxyUrl: () => "http://127.0.0.1:8081",
  };

  vm.runInNewContext(
    ssSrc +
      "\nmodule.exports = { HEARTBEAT_INTERVAL_MS, STANDBY_GAP_THRESHOLD_MS, LONG_SLEEP_THRESHOLD_MS, WAKE_RELOAD_COOLDOWN_MS, checkStandbyHeartbeatTick, resetStandbyWakeStateForTests, getSessionStabilityStats };",
    sandbox
  );
  const ss = sandbox.module.exports;
  ss.resetStandbyWakeStateForTests({ sessionStorage: storage });

  assert.equal(ss.HEARTBEAT_INTERVAL_MS, 3000);
  assert.equal(ss.STANDBY_GAP_THRESHOLD_MS, 15000);
  assert.equal(ss.LONG_SLEEP_THRESHOLD_MS, 300000);

  let fakeNow = 100000;
  const wakeOpts = {
    window: fakeWin,
    navigator: fakeWin.navigator,
    location: fakeWin.location,
    sessionStorage: storage,
    now: () => fakeNow,
    setTimeout: sandbox.setTimeout,
    clearTimeout: sandbox.clearTimeout,
    fetch: (url) => {
      healthCalls++;
      assert.ok(url.includes("/api/health") || url.includes("/health"));
      return Promise.resolve({ ok: healthOk, status: healthOk ? 200 : 503 });
    },
  };

  // Normal 3s ticks: no wake detected
  assert.equal(ss.checkStandbyHeartbeatTick(100000, wakeOpts).wakeDetected, false);
  assert.equal(ss.checkStandbyHeartbeatTick(103000, wakeOpts).wakeDetected, false);

  // Short standby wake: 45s gap (< 5 minutes) while offline -> must WAIT before recovering
  let shortResult = null;
  fakeNow = 148000;
  const wake1 = ss.checkStandbyHeartbeatTick(148000, wakeOpts, (res) => { shortResult = res; });
  assert.equal(wake1.wakeDetected, true);
  assert.equal(wake1.gapMs, 45000);
  assert.equal(shortResult, null, "must NOT recover while navigator.onLine is false");
  assert.equal(healthCalls, 0, "must not probe /api/health while offline");

  // Network comes online, but local service /api/health still returns 503 -> must keep waiting
  online = true;
  fakeWin.dispatchEvent({ type: "online" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(shortResult, null, "must NOT recover while local service is unreachable");
  assert.ok(healthCalls >= 1);

  // Local service comes back online -> retry fires -> soft player rebuild preserving currentTime!
  healthOk = true;
  const pendingTimer = timers.find((t) => !t.cleared);
  assert.ok(pendingTimer, "backoff retry timer should be scheduled");
  pendingTimer.cleared = true;
  pendingTimer.fn();
  await new Promise((r) => setTimeout(r, 10));

  assert.ok(shortResult && shortResult.ready === true);
  assert.equal(shortResult.action, "soft-rebuild-loadVideoById");
  assert.equal(reloadCalls, 0, "short sleep (< 5m) must NOT full-reload page");
  assert.deepEqual(loadVideoCalls[0], ["wakeVid42", 185]);

  // Long standby wake: 6 minutes (>= 300000ms) -> performs one clean page reload
  let longResult = null;
  fakeNow = 508000; // +360s = 6 min
  const wake2 = ss.checkStandbyHeartbeatTick(508000, wakeOpts, (res) => { longResult = res; });
  assert.equal(wake2.wakeDetected, true);
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(longResult && longResult.action === "reload" && longResult.reloaded === true);
  assert.equal(reloadCalls, 1);

  // Reload-loop guard: another >= 5m wake within 60s of reload must NOT reload again
  let guardedResult = null;
  // Simulate second wake at same cooldown window (e.g. reload timestamp was just recorded at 508000, now=520000)
  ss.resetStandbyWakeStateForTests({ sessionStorage: { removeItem() {} } }); // simulates fresh reload keeping sessionStorage timestamp 508000
  fakeNow = 520000;
  ss.checkStandbyHeartbeatTick(200000, wakeOpts);
  ss.checkStandbyHeartbeatTick(520000, wakeOpts, (res) => { guardedResult = res; });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(guardedResult && guardedResult.action === "reload-guarded" && guardedResult.reloaded === false);
  assert.equal(reloadCalls, 1, "reload-loop guard must prevent consecutive reloads");
});

// =============================================================================
// 3. Step-by-Step HTTP-200 / SABR Unstuck Ladder (playbackRecovery.js)
// =============================================================================

test("3. playbackRecovery 3-step unstuck ladder escalates (Step 1 nudge -> Step 2 soft re-init -> Step 3 fallback) and resets on progress", () => {
  const ctrlSrc = stripEsm(readRel("mods/shared/player/controller.js"));
  const prSrc = [
    stripEsm(readRel("mods/features/playbackRecovery/detectors.js")),
    stripEsm(readRel("mods/features/playbackRecovery.js")),
  ].join("\n");

  const loadVideoCalls = [];
  const logs = [];
  let reloadCalls = 0;
  const store = {};
  const perfEntries = [
    {
      name: "https://rr2---sn.googlevideo.com/videoplayback?sabr=1&rn=5&expire=9999999999",
      responseStatus: 200,
      responseEnd: 9800,
      transferSize: 512,
    },
  ];

  const video = {
    paused: false,
    ended: false,
    seeking: false,
    currentTime: 90,
    duration: 300,
    readyState: 2, // Silent freeze even at readyState === 2 while HTTP 200 SABR succeeds!
    buffered: { length: 1, start: () => 80, end: () => 120 },
    addEventListener() {},
    removeEventListener() {},
  };

  const player = {
    getStatsForNerds: () => ({ debug_info: "SABR, vd:gp, s:2 t:90.00 b:80.000-120.000 P" }),
    getCurrentTime: () => video.currentTime,
    getDuration: () => video.duration,
    seekTo: (t) => { video.currentTime = t; },
    loadVideoById: (id, sec) => { loadVideoCalls.push([id, sec]); },
  };

  const loc = {
    hash: "#/watch?v=ladderVid1",
    reload() { reloadCalls++; },
  };

  const sandbox = {
    module: { exports: {} },
    console,
    Date,
    window: {
      location: loc,
      performance: { now: () => 10000, getEntriesByType: () => perfEntries },
      addEventListener() {},
      removeEventListener() {},
    },
    performance: { now: () => 10000, getEntriesByType: () => perfEntries },
    location: loc,
    sessionStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    document: { body: {}, querySelector: () => null, addEventListener() {}, removeEventListener() {} },
    configRead: (k) => (k === "enableAutoUnstall" ? true : k === "sabrFallbackMode" ? "off" : false),
    t: () => "AxoTube",
    debugLog: (...line) => logs.push(line.join(" ")),
    showToast: () => {},
    PlayerController: null,
    getCurrentPlayer: () => player,
    getCurrentVideo: () => video,
    getPlayerVideoId: () => "ladderVid1",
    onWatchEnter: () => () => {},
    onWatchLeave: () => () => {},
    isWatchPageActive: () => true,
    hasOpenOverlayInDom: () => false,
    isTextInputActive: () => false,
    registerKeyHandler: () => () => {},
    KEY_PRIORITIES: { RECOVERY: 40 },
    subscribeDom: () => () => {},
    subscribeRoute: () => () => {},
    scheduleInterval: () => () => {},
    scheduleTimeout: () => () => {},
  };

  vm.runInNewContext(
    ctrlSrc +
      "\n" +
      prSrc +
      "\nmodule.exports = { checkAutoUnstallTick, logOutcome, getUnstuckLadderState, resetAutoUnstallStateForTests, SABR_SILENT_NUDGE_MS, SABR_SILENT_RELOAD_MS, SABR_SILENT_FALLBACK_MS };",
    sandbox
  );
  const pr = sandbox.module.exports;
  pr.resetAutoUnstallStateForTests();

  // The log names what happened once per change and leaves the normal states out.
  ["playing", "ad", "ad", "playing", "nudged", "ssai-seeked"].forEach(pr.logOutcome);
  assert.deepEqual(logs, ["ads an ad is playing", "playback recovery: nudged", "ads ad inside the stream: seeked"]);

  // Baseline at t=1000
  assert.equal(pr.checkAutoUnstallTick(1000), "stalling");
  assert.equal(pr.getUnstuckLadderState().step, 0);

  // Step 1 at t=7500 (>= 6s SABR nudge): micro-seek nudge +0.25s
  assert.equal(pr.checkAutoUnstallTick(7500), "nudged");
  assert.equal(video.currentTime, 90.25);
  assert.equal(pr.getUnstuckLadderState().step, 1);
  assert.equal(pr.getUnstuckLadderState().lastAction, "micro-seek-nudge");

  // Step 2 at t=13500 (>= 12s SABR soft re-init): loadVideoById at saved currentTime (90)
  assert.equal(pr.checkAutoUnstallTick(13500), "reloaded");
  assert.deepEqual(loadVideoCalls[0], ["ladderVid1", 90]);
  assert.equal(reloadCalls, 0, "Step 2 soft re-init must not full-reload page yet");
  assert.equal(pr.getUnstuckLadderState().step, 2);
  assert.equal(pr.getUnstuckLadderState().lastAction, "soft-reinit");

  // Step 3 at t=22000 (>= 20s SABR fallback): still frozen -> clean fallback reload with timestamp hash
  assert.equal(pr.checkAutoUnstallTick(22000), "fallback-reloaded");
  assert.equal(reloadCalls, 1);
  assert.equal(loc.hash, "#/watch?v=ladderVid1&t=90s");
  assert.equal(pr.getUnstuckLadderState().step, 3);
  assert.equal(pr.getUnstuckLadderState().lastAction, "fallback-reload");

  // Progress resets the ladder cleanly back to step 0
  video.readyState = 4;
  video.currentTime = 95;
  assert.equal(pr.checkAutoUnstallTick(25000), "playing");
  assert.equal(pr.getUnstuckLadderState().step, 0);

  // Bounded micro-seek near end of duration nudges backward (-0.1s) instead of past duration
  pr.resetAutoUnstallStateForTests();
  video.readyState = 4;
  video.duration = 100;
  video.currentTime = 99.9;
  assert.equal(pr.checkAutoUnstallTick(1000), "playing");
  assert.equal(pr.checkAutoUnstallTick(3000), "stalling");
  assert.equal(pr.checkAutoUnstallTick(9500), "nudged");
  assert.equal(video.currentTime, 99.8, "micro-seek near end of duration must nudge -0.1s");
});

// =============================================================================
// 4. Tizen 5.0 Hover-Preview <video> Teardown (videoPreviews.js)
// =============================================================================

test("4. videoPreviews Tizen 5.0 teardown calls pause(), removeAttribute('src'), clears <source>, load(), and detaches on blur/leave/nav", () => {
  const vpSrc = stripEsm(readRel("mods/features/videoPreviews.js"));
  const docListeners = {};
  const winListeners = {};

  function makePreviewVideo(parentTile) {
    const log = [];
    const srcChild = {
      tagName: "SOURCE",
      attrs: { src: "https://rr1.googlevideo.com/preview.mp4" },
      parentNode: null,
      removeAttribute(k) {
        log.push("source.removeAttribute:" + k);
        delete this.attrs[k];
      },
    };
    const v = {
      tagName: "VIDEO",
      attrs: { src: "https://rr1.googlevideo.com/preview.mp4" },
      srcObject: { fakeStream: true },
      parentNode: parentTile,
      childNodes: [srcChild],
      log,
      pause() { log.push("pause"); },
      removeAttribute(k) { log.push("removeAttribute:" + k); delete this.attrs[k]; },
      querySelectorAll(sel) { return sel === "source" ? this.childNodes.slice() : []; },
      removeChild(ch) {
        log.push("removeChild:source");
        this.childNodes = this.childNodes.filter((c) => c !== ch);
        ch.parentNode = null;
      },
      load() { log.push("load"); },
    };
    srcChild.parentNode = v;
    return v;
  }

  function makeTile(id) {
    const tile = {
      tagName: "YTLR-TILE-RENDERER",
      id,
      children: [],
      getAttribute: (k) => (k === "data-video-id" ? id : null),
      querySelectorAll(sel) {
        return sel === "video" ? this.children.filter((c) => c.tagName === "VIDEO") : [];
      },
      removeChild(ch) {
        this.children = this.children.filter((c) => c !== ch);
        ch.parentNode = null;
      },
      contains(node) {
        return node === this || this.children.indexOf(node) !== -1;
      },
    };
    const v = makePreviewVideo(tile);
    tile.children.push(v);
    tile._video = v;
    return tile;
  }

  const tileA = makeTile("vidA");
  const tileB = makeTile("vidB");

  const fakeDoc = {
    addEventListener(ev, fn) {
      docListeners[ev] = docListeners[ev] || [];
      docListeners[ev].push(fn);
    },
    removeEventListener(ev, fn) {
      if (!docListeners[ev]) return;
      docListeners[ev] = docListeners[ev].filter((f) => f !== fn);
    },
    querySelectorAll(sel) {
      if (sel === "video") {
        return [...tileA.querySelectorAll("video"), ...tileB.querySelectorAll("video")];
      }
      return [];
    },
  };

  const fakeWin = {
    navigator: { userAgent: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 5.0) AppleWebKit/537.36" },
    location: { hash: "#/" },
    document: fakeDoc,
    addEventListener(ev, fn) {
      winListeners[ev] = winListeners[ev] || [];
      winListeners[ev].push(fn);
    },
    removeEventListener(ev, fn) {
      if (!winListeners[ev]) return;
      winListeners[ev] = winListeners[ev].filter((f) => f !== fn);
    },
  };

  const sandbox = {
    module: { exports: {} },
    console,
    window: fakeWin,
    document: fakeDoc,
    location: fakeWin.location,
    configRead: () => 10,
    cloneJSON: (o) => JSON.parse(JSON.stringify(o)),
    previewsEnabled: () => true,
    isBootHeld: () => false,
    getLockupInlinePlayback: () => null,
    subscribeRoute: (fn) => { (winListeners.hashchange = winListeners.hashchange || []).push(fn); return () => {}; },
  };

  vm.runInNewContext(
    vpSrc +
      "\nmodule.exports = { initPreviewTeardown, destroyPreviewTeardown, teardownPreviewVideo, getPreviewTeardownStats, resetPreviewTeardownForTests };",
    sandbox
  );
  const vp = sandbox.module.exports;
  vp.resetPreviewTeardownForTests();

  assert.equal(vp.initPreviewTeardown({ window: fakeWin, document: fakeDoc }), true);

  // Focus tileA, then move focus to tileB (focusout from tileA)
  docListeners.focusin[0]({ target: tileA });
  docListeners.focusout[0]({ target: tileA, relatedTarget: tileB });

  // tileA preview video must be completely torn down and detached
  assert.ok(tileA._video.log.includes("pause"));
  assert.ok(tileA._video.log.includes("removeAttribute:src"));
  assert.ok(tileA._video.log.includes("source.removeAttribute:src"));
  assert.ok(tileA._video.log.includes("removeChild:source"));
  assert.ok(tileA._video.log.includes("load"));
  assert.equal(tileA._video.srcObject, null);
  assert.equal(tileA._video.parentNode, null, "preview video should be detached from tileA");
  assert.equal(tileB._video.parentNode, tileB, "newly focused tileB preview must stay intact");

  // Navigating to watch page tears down tileB preview too
  fakeWin.location.hash = "#/watch?v=vidB";
  winListeners.hashchange[0]();
  assert.equal(tileB._video.parentNode, null, "navigation must reclaim remaining hover previews");
  assert.ok(vp.getPreviewTeardownStats().totalTornDown >= 2);

  // Regression guard (v1.86.2): leaving #/watch -> #/ MUST NEVER detach YouTube TV's
  // persistent #movie_player <video> element (which caused black video + audio only).
  const moviePlayer = {
    tagName: "DIV",
    id: "movie_player",
    className: "html5-video-player",
    children: [],
    removeChild(ch) {
      this.children = this.children.filter((c) => c !== ch);
      ch.parentNode = null;
    },
  };
  const mainVideo = makePreviewVideo(moviePlayer);
  mainVideo.className = "video-stream html5-main-video";
  moviePlayer.children.push(mainVideo);
  const origQuerySelectorAll = fakeDoc.querySelectorAll;
  fakeDoc.querySelectorAll = (sel) => {
    const base = origQuerySelectorAll(sel);
    return sel === "video" ? [mainVideo, ...base] : base;
  };

  fakeWin.location.hash = "#/";
  winListeners.hashchange[0]();
  assert.equal(mainVideo.parentNode, moviePlayer, "leaving #/watch must never detach #movie_player <video>");
  assert.equal(mainVideo.log.length, 0, "leaving #/watch must not pause or clear #movie_player <video>");

  vp.destroyPreviewTeardown();
});

// =============================================================================
// 5. Mods-Loaded Flag & Ping (userScript.js) + DNS Warning Banner (standaloneDiagnostics.js)
// =============================================================================

test("5a. userScript.js sets window.__AXOTUBE_MODS_LOADED__ and fires best-effort POST /api/mods-ping", () => {
  const usSrc = readRel("mods/userScript.js");
  assert.ok(usSrc.indexOf("__AXOTUBE_MODS_LOADED__") !== -1, "userScript.js must set __AXOTUBE_MODS_LOADED__");
  assert.ok(usSrc.indexOf("/api/mods-ping") !== -1, "userScript.js must POST /api/mods-ping");

  // Extract and execute resolveModsPingUrl + markModsLoadedAndPing in VM
  const startIdx = usSrc.indexOf("function resolveModsPingUrl(");
  const endIdx = usSrc.indexOf("// Boot all stages");
  assert.ok(startIdx !== -1 && endIdx > startIdx);
  const snippet = usSrc.slice(startIdx, endIdx);

  const fetchCalls = [];
  const fakeWin = {
    fetch(url, opts) {
      fetchCalls.push({ url, opts });
      return Promise.reject(new Error("offline")); // must swallow silently
    },
  };

  const sandbox = {
    module: { exports: {} },
    Date,
    JSON,
    AXOTUBE_VERSION: "1.86.0",
    getServiceUrl: () => "http://127.0.0.1:8090",
    getProxyUrl: () => "http://127.0.0.1:8081",
  };
  vm.runInNewContext(snippet + "\nmodule.exports = { markModsLoadedAndPing };", sandbox);
  sandbox.module.exports.markModsLoadedAndPing(fakeWin);

  assert.ok(fakeWin.__AXOTUBE_MODS_LOADED__);
  assert.equal(fakeWin.__AXOTUBE_MODS_LOADED__.ready, true);
  assert.equal(fakeWin.__AXOTUBE_MODS_LOADED__.version, "1.86.0");
  assert.equal(typeof fakeWin.__AXOTUBE_MODS_LOADED__.ts, "number");
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, "http://127.0.0.1:8090/api/mods-ping");
  assert.equal(fetchCalls[0].opts.method, "POST");
});

test("5b. standaloneDiagnostics checks /api/dns-status and shows debounced ES5-safe on-screen DNS warning banner when degraded", async () => {
  const sdSrc = stripEsm(readRel("mods/features/standaloneDiagnostics.js"));
  const appended = [];

  const body = {
    appendChild(el) {
      el.parentNode = body;
      appended.push(el);
    },
    removeChild(el) {
      const idx = appended.indexOf(el);
      if (idx !== -1) appended.splice(idx, 1);
      el.parentNode = null;
    },
  };

  const fakeDoc = {
    body,
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        id: "",
        style: {},
        attrs: {},
        textContent: "",
        parentNode: null,
        setAttribute(k, v) { this.attrs[k] = String(v); },
      };
    },
    getElementById(id) {
      return appended.find((el) => el.id === id) || null;
    },
  };

  const sandbox = {
    module: { exports: {} },
    console,
    Date,
    Number,
    isFinite,
    window: { document: fakeDoc, addEventListener() {}, removeEventListener() {} },
    document: fakeDoc,
    location: { protocol: "http:", hostname: "127.0.0.1", port: "8081", href: "" },
    configRead: () => "none",
    checkSelectorHealth: () => null,
    hasOpenOverlayInDom: () => false,
    isTextInputActive: () => false,
    isAudioModeActive: () => false,
    registerKeyHandler: () => () => {},
    KEY_PRIORITIES: { SHORTCUTS: 50 },
    getDiagErrors: () => [],
    getProxyUrl: () => "http://127.0.0.1:8081",
    getServiceUrl: () => "http://127.0.0.1:8090",
    getBootMetrics: () => [],
    getRuntimeDiagErrors: () => [],
    getSafeMode: () => false,
    setDiagnosticsSummaryFn: () => {},
    getSelectorHealthState: () => null,
    getBootWatchdog: () => null,
    getVideoId: () => null,
    getBandwidthEstimate: () => null,
    getPlaybackQuality: () => null,
    getMaxPlaybackQuality: () => null,
    getResolutionClampInfo: () => null,
  };

  vm.runInNewContext(
    sdSrc +
      "\nmodule.exports = { checkDnsStatus, showDnsWarningBanner, dismissDnsWarningBanner, resetDnsWarningStateForTests, DNS_BANNER_ID };",
    sandbox
  );
  const sd = sandbox.module.exports;
  sd.resetDnsWarningStateForTests(fakeDoc);

  // Healthy DNS -> no banner
  let resHealthy = null;
  await sd.checkDnsStatus(
    {
      document: fakeDoc,
      now: 10000,
      autoHideMs: 0,
      fetch: (url) => {
        assert.equal(url, "http://127.0.0.1:8090/api/dns-status");
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ degraded: false, fallbackActive: false }) });
      },
    },
    (r) => { resHealthy = r; }
  );
  assert.equal(resHealthy.degraded, false);
  assert.equal(appended.length, 0);

  // Degraded DNS -> shows clear ES5-safe on-screen warning banner
  let resDegraded = null;
  await sd.checkDnsStatus(
    {
      document: fakeDoc,
      now: 20000,
      autoHideMs: 0,
      fetch: () =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ degraded: true, fallbackActive: true, fallbackServers: ["1.1.1.1", "8.8.8.8"] }),
        }),
    },
    (r) => { resDegraded = r; }
  );
  assert.equal(resDegraded.degraded, true);
  assert.equal(resDegraded.banner.shown, true);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].id, sd.DNS_BANNER_ID);
  assert.ok(appended[0].textContent.includes("1.1.1.1"));
  assert.ok(appended[0].textContent.includes("8.8.8.8"));

  // Immediate repeat check within cooldown -> debounced so it does not spam
  let resDebounced = null;
  await sd.checkDnsStatus(
    {
      document: fakeDoc,
      now: 25000,
      autoHideMs: 0,
      fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ degraded: true, fallbackActive: true }) }),
    },
    (r) => { resDebounced = r; }
  );
  assert.equal(resDebounced.banner.shown, false);
  assert.equal(resDebounced.banner.reason, "debounced");

  // Dismiss removes banner cleanly
  assert.equal(sd.dismissDnsWarningBanner(fakeDoc), true);
  assert.equal(appended.length, 0);
});
