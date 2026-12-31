"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blankSyntax } = require("../support/module-source.cjs");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

function loadEarlyFlags() {
  const ctx = chrome47.createContext({
    console,
  });
  vm.runInContext(
    blankSyntax(read("mods/shared/earlyFlags.js")) +
      "\n;globalThis.__m = { ENGINE_PERF_FLAGS, HEAVY_TELEMETRY_FLAGS, computeSafeEarlyFlags, sanitizeSerializedExperimentFlags, installEarlyFlags };",
    ctx,
    { filename: "earlyFlags.js" },
  );
  return ctx.__m;
}

test("earlyFlags: HEAVY_TELEMETRY_FLAGS includes safe boot telemetry flags and respects blockAnalytics: false", () => {
  const mod = loadEarlyFlags();
  const onFlags = mod.computeSafeEarlyFlags({ blockAnalytics: true, blockAdTelemetry: true });
  assert.equal(onFlags.web_log_memory_total_kbytes, false);
  assert.equal(onFlags.enable_memory_total_kbytes_logging, false);
  assert.equal(onFlags.html5_log_trigger_events_with_debug_data, false);
  assert.equal(onFlags.web_enable_wiz_next_hover_logging, false);
  assert.equal(onFlags.log_heartbeat_with_lifecycles, false);
  assert.equal(onFlags.log_window_onerror_fraction, 0);
  assert.equal(onFlags.initial_gel_batch_timeout, 30000);
  assert.equal(onFlags.web_logging_max_batch, 60);

  const offFlags = mod.computeSafeEarlyFlags({ blockAnalytics: false, blockAdTelemetry: true });
  assert.equal(Object.prototype.hasOwnProperty.call(offFlags, "web_log_memory_total_kbytes"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(offFlags, "initial_gel_batch_timeout"), false);
  // Zero-visual engine perf flags remain active regardless of analytics setting
  assert.equal(offFlags.enable_faster_inline_styles, true);
  assert.equal(offFlags.disable_pretty_print_innertube_responses, true);
  assert.equal(offFlags.playback_preview_detach_on_unmount, true);
  assert.equal(offFlags.render_watch_ui_after_playback_start_warm, true);
  assert.equal(offFlags.enable_watch_perf_improvements, true);
  // MDX/Cast flags must never be touched
  assert.equal(Object.prototype.hasOwnProperty.call(offFlags, "addMdxContextToInnertubeRequests"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(offFlags, "skipBroadcastAfterHandoffRequest"), false);
});

test("earlyFlags: sanitizeSerializedExperimentFlags keeps unchanged input and caches multiple entries", () => {
  const mod = loadEarlyFlags();
  const overrides = { html5_onesie: false, foo_flag: false };
  const clean = "a=1&b=2&c=3";
  assert.equal(mod.sanitizeSerializedExperimentFlags(clean, overrides, false), clean);

  const s1 = "html5_onesie=true&x=1";
  const s2 = "foo_flag=true&y=2";
  const s3 = "html5_onesie=true&z=3";
  const s4 = "foo_flag=true&w=4";
  const o1 = mod.sanitizeSerializedExperimentFlags(s1, overrides, true);
  const o2 = mod.sanitizeSerializedExperimentFlags(s2, overrides, false);
  const o3 = mod.sanitizeSerializedExperimentFlags(s3, overrides, true);
  const o4 = mod.sanitizeSerializedExperimentFlags(s4, overrides, false);
  assert.ok(o1.includes("html5_onesie=false"));
  assert.ok(o1.includes("html5_onesie_live=false") === false || o1.includes("html5_onesie=false"));
  assert.equal(o2, "foo_flag=false&y=2");
  assert.equal(mod.sanitizeSerializedExperimentFlags(s1, overrides, true), o1);
  assert.equal(mod.sanitizeSerializedExperimentFlags(s2, overrides, false), o2);
  assert.equal(mod.sanitizeSerializedExperimentFlags(s3, overrides, true), o3);
  assert.equal(mod.sanitizeSerializedExperimentFlags(s4, overrides, false), o4);
});

test("earlyFlags: wrapped ytcfg.set fast-path preserves locks on unrelated keys and avoids getter re-sanitize", () => {
  const mod = loadEarlyFlags();
  const data = {
    EXPERIMENT_FLAGS: {
      html5_onesie: true,
      web_tracing_enabled_spans: ["a"],
    },
    WEB_PLAYER_CONTEXT_CONFIGS: {
      cfg1: {
        serializedExperimentFlags: "html5_onesie=true&alpha=1",
      },
    },
  };
  const win = {
    localStorage: {
      getItem: () => JSON.stringify({ version: 2, data: { blockAnalytics: true, blockAdTelemetry: true } }),
    },
    ytcfg: {
      data_: data,
      d: () => data,
      set(k, v) {
        if (typeof k === "string") data[k] = v;
        else if (k && typeof k === "object") Object.assign(data, k);
      },
    },
  };
  const hook = mod.installEarlyFlags(win);
  assert.ok(hook);
  assert.equal(data.EXPERIMENT_FLAGS.html5_onesie, false);
  data.EXPERIMENT_FLAGS.html5_onesie = true;
  assert.equal(data.EXPERIMENT_FLAGS.html5_onesie, false);
  // Array override returns a fresh copy so external mutations cannot corrupt it
  const spansA = data.EXPERIMENT_FLAGS.web_tracing_enabled_spans;
  spansA.push("mutated");
  assert.deepEqual(Array.from(data.EXPERIMENT_FLAGS.web_tracing_enabled_spans), []);

  let afterCalls = 0;
  let beforeCalls = 0;
  hook.registerConsumer("spy", {
    onBeforeYtcfgSet: () => { beforeCalls += 1; },
    onAfterYtcfgSet: () => { afterCalls += 1; },
  });
  win.ytcfg.set("UNRELATED_KEY", 42);
  assert.equal(data.UNRELATED_KEY, 42);
  assert.equal(beforeCalls, 1);
  assert.equal(afterCalls, 1);
  assert.equal(data.EXPERIMENT_FLAGS.html5_onesie, false);
  assert.ok(data.WEB_PLAYER_CONTEXT_CONFIGS.cfg1.serializedExperimentFlags.includes("html5_onesie=false"));
});

test("youtubeTurbo: does not register earlyFlags consumer when performanceMode is off", () => {
  let registered = 0;
  let mode = "off";
  const listeners = [];
  const win = {
    localStorage: { getItem: () => null },
    __axotubeEarlyFlags: {
      registerConsumer: () => { registered += 1; },
      getOriginalYtcfgSet: (y) => y.set,
    },
    tectonicConfig: { featureSwitches: {} },
  };
  const doc = {
    body: {
      classList: {
        _set: new Set(),
        contains(k) { return this._set.has(k); },
        toggle(k, force) {
          const next = force === undefined ? !this._set.has(k) : !!force;
          if (next) this._set.add(k);
          else this._set.delete(k);
        },
      },
    },
  };
  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    console,
    configChangeEmitter: {
      addEventListener(ev, fn) { listeners.push(fn); },
      removeEventListener() {},
    },
    getPerformanceMode: () => mode,
    subscribeBodyClass: () => () => {},
  });
  vm.runInContext(
    blankSyntax(read("mods/shared/earlyConfig.js")) +
      "\n" +
      blankSyntax(read("mods/features/youtubeTurboEarly.js")) +
      "\n" +
      blankSyntax(read("mods/features/youtubeTurbo.js")) +
      "\n;globalThis.__m = { initYoutubeTurbo, destroyYoutubeTurbo, applyTurboBodyClasses };",
    ctx,
    { filename: "youtubeTurbo.js" },
  );
  ctx.__m.initYoutubeTurbo(win, doc);
  assert.equal(registered, 0, "no consumer registered while mode is off");

  // Switching to medium activates hooks lazily
  mode = "medium";
  listeners[0]({ detail: { key: "performanceMode" } });
  assert.equal(registered, 1, "consumer registered once turbo activates");
  assert.equal(doc.body.classList.contains("axotube-perf-medium"), true);
  assert.equal(doc.body.classList.contains("axotube-perf-balanced"), false);

  mode = "ultra";
  listeners[0]({ detail: { key: "performanceMode" } });
  assert.equal(doc.body.classList.contains("axotube-perf-medium"), false);
  assert.equal(doc.body.classList.contains("axotube-perf-balanced"), true);
  assert.equal(doc.body.classList.contains("axotube-perf-ultra"), true);

  ctx.__m.destroyYoutubeTurbo(win, doc);
  assert.equal(doc.body.classList.contains("axotube-perf-ultra"), false);
});

test("featureTweaks: filters unrelated configChange events, skips redundant writes, preserves MDX flags", () => {
  const writes = [];
  const rawFs = {
    addMdxContextToInnertubeRequests: true,
    skipBroadcastAfterHandoffRequest: false,
  };
  const fsProxy = new Proxy(rawFs, {
    set(t, k, v) {
      writes.push([String(k), v]);
      t[k] = v;
      return true;
    },
  });
  const win = { tectonicConfig: { disallowUnifiedFlagAccess: true, featureSwitches: fsProxy } };
  const listeners = [];
  const cfg = { enablePremiumHbrSupport: true, abortPendingPageRequests: true, enableGridWatchNext: false };
  const ctx = chrome47.createContext({
    window: win,
    console,
    configRead: (k) => cfg[k],
    configChangeEmitter: {
      addEventListener(ev, fn) { listeners.push(fn); },
      removeEventListener() {},
    },
    scheduleTimeout: () => () => {},
  });
  vm.runInContext(
    blankSyntax(read("mods/features/featureTweaks.js")) +
      "\n;globalThis.__m = { initFeatureTweaks, destroyFeatureTweaks };",
    ctx,
    { filename: "featureTweaks.js" },
  );
  ctx.__m.initFeatureTweaks();
  assert.equal(win.tectonicConfig.disallowUnifiedFlagAccess, false);
  assert.equal(rawFs.enableGridWatchNext, false);
  assert.equal(rawFs.reloadFlushLogsTimeoutMs, 0);
  assert.equal(rawFs.delayRenderOffscreenThumbnailOverlays, true);
  assert.equal(rawFs.enableConditionalLeftNavDebounceRequests, true);
  assert.equal(rawFs.enableFasterInlineStyles, true);
  assert.equal(rawFs.disablePrettyPrintInnertubeResponses, true);
  assert.equal(rawFs.playbackPreviewDetachOnUnmount, true);
  assert.equal(rawFs.renderWatchUiAfterPlaybackStartWarm, true);
  assert.equal(rawFs.enableWatchPerfImprovements, true);
  // MDX/Cast flags must stay untouched
  assert.equal(rawFs.addMdxContextToInnertubeRequests, true);
  assert.equal(rawFs.skipBroadcastAfterHandoffRequest, false);

  const countAfterInit = writes.length;
  assert.ok(countAfterInit > 0);
  // Unrelated config change must cause 0 writes
  listeners[0]({ detail: { key: "showWelcomeToast" } });
  assert.equal(writes.length, countAfterInit);
  // Relevant config change writes only the changed flag
  cfg.enableGridWatchNext = true;
  listeners[0]({ detail: { key: "enableGridWatchNext" } });
  assert.equal(writes.length, countAfterInit + 1);
  assert.equal(rawFs.enableGridWatchNext, true);
  ctx.__m.destroyFeatureTweaks();
});

test("ui.css: avoids double brightness filter, promotes watch scrim, adds webkit GPU prefixes, isolates watch counter", () => {
  const css = read("mods/ui/ui.css");
  assert.ok(
    /body\.axo-dim-thumbnails ytlr-thumbnail-details img\s*\{[^}]*filter:\s*none!important/.test(css),
    "inner img inside ytlr-thumbnail-details must clear duplicate brightness filter",
  );
  assert.ok(
    /ytlr-watch-default ytlr-pivot\.zylon-focus::before\s*\{[^}]*transform:\s*translateZ\(0\)!important/.test(css),
    "watch scrim gradient promotes to compositor layer",
  );
  assert.ok(
    /ytlr-tile-renderer\.zylon-focus[^{]*\{[^}]*-webkit-transform:\s*translate3d\(0,0,0\)/.test(css),
    "focused tile has -webkit-transform for Chromium 38-47",
  );
  assert.ok(
    /body\.app-quality-root\.WEB_PAGE_TYPE_WATCH ytlr-watch-default ytlr-player-actions-container,\s*body\.WEB_PAGE_TYPE_WATCH ytlr-watch-default ytlr-time-counter\s*\{\s*contain:\s*style/.test(css),
    "watch time counter and actions container isolate style without creating a layout containing block",
  );
  assert.ok(!/\bcontain\s*:\s*[^;}]*\bpaint\b/i.test(css), "never use contain: paint");
});

test("theme.js: syncHtmlStateClasses caches body.className and skips redundant html.classList.add", () => {
  const addCalls = [];
  const htmlSet = new Set();
  const body = {
    className: "app-quality-root axo-dim-thumbnails",
    classList: {
      contains(k) { return this._s ? this._s.has(k) : false; },
      add() {},
      remove() {},
    },
  };
  const doc = {
    body,
    documentElement: {
      classList: {
        contains: (k) => htmlSet.has(k),
        add: (k) => { addCalls.push(k); htmlSet.add(k); },
        remove: (k) => { htmlSet.delete(k); },
      },
    },
    head: { appendChild() {} },
    createElement: () => ({ textContent: "", id: "" }),
    getElementById: () => null,
    querySelector: () => null,
  };
  const ctx = chrome47.createContext({
    document: doc,
    window: { addEventListener() {}, removeEventListener() {} },
    configRead: (k) => (k === "performanceMode" ? "off" : false),
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    setStyle: () => {},
    removeStyle: () => {},
    subscribeRoute: () => () => {},
    scheduleTimeout: () => () => {},
  });
  vm.runInContext(
    blankSyntax(read("mods/ui/theme.js")).replace(/export default updateStyle;?/, "") +
      "\n;globalThis.__m = { syncHtmlStateClasses, destroyTheme };",
    ctx,
    { filename: "theme.js" },
  );
  ctx.__m.syncHtmlStateClasses();
  assert.equal(htmlSet.has("axo-dim-thumbnails"), true);
  const firstCalls = addCalls.length;
  // Repeat with identical className should not re-add mirrored classes
  ctx.__m.syncHtmlStateClasses();
  assert.equal(addCalls.length, firstCalls);
  // Changing className picks up the new class
  body.className = "app-quality-root axo-dim-thumbnails axotube-perf-medium";
  ctx.__m.syncHtmlStateClasses();
  assert.equal(htmlSet.has("axotube-perf-medium"), true);
  ctx.__m.destroyTheme();
});

test("early.js: installMouseShakeTimerGate defers 25ms kabuki/tv-player intervals until mousemove and honors clearInterval", () => {
  const realIntervals = [];
  const clearedIds = [];
  const listeners = {};
  let nextRealId = 1;
  const win = {
    location: { search: "", hash: "" },
    navigator: { userAgent: "SmartTV" },
    setInterval(fn, delay) {
      const id = nextRealId++;
      realIntervals.push({ id, fn, delay });
      return id;
    },
    clearInterval(id) {
      clearedIds.push(id);
    },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners[type]) return;
      listeners[type] = listeners[type].filter((f) => f !== fn);
    },
  };
  const ctx = chrome47.createContext({
    window: win,
    document: { addEventListener() {}, removeEventListener() {} },
    console,
    initExperimentalResolution: () => {},
    initCodecPreference: () => {},
    installCorsShim: () => {},
    installEarlyFlags: () => {},
    installEarlyYoutubeTurbo: () => {},
  });
  vm.runInContext(blankSyntax(read("mods/early.js")), ctx, { filename: "early.js" });
  assert.ok(win.__AXOTUBE_MOUSE_TIMER_GATE__.active);

  // Non-YT 25ms interval passes straight through (real V8 stack)
  const appHandle = vm.runInContext(
    "window.setInterval(function () {}, 25);",
    ctx,
    { filename: "http://127.0.0.1/axotube/app.js" },
  );
  assert.equal(realIntervals.length, 1);
  assert.equal(appHandle, 1);

  // YT 100ms interval passes straight through (e.g., playback tracker X2.update)
  vm.runInContext(
    "window.setInterval(function () {}, 100);",
    ctx,
    { filename: "http://127.0.0.1/s/player/tv-player-ias-tcl.js" },
  );
  assert.equal(realIntervals.length, 2);

  // YT 25ms kabuki mouse-shake interval is deferred (positive handle)
  const h1 = vm.runInContext(
    "window.setInterval(function () {}, 25);",
    ctx,
    { filename: "http://127.0.0.1/s/_/kabuki/_/js/m=base" },
  );
  const h2 = vm.runInContext(
    "window.setInterval(function () {}, 25);",
    ctx,
    { filename: "http://127.0.0.1/s/player/tv-player-ias-tcl.js" },
  );
  assert.ok(h1 >= 900000000 && h2 > h1);
  assert.equal(realIntervals.length, 2);
  assert.equal(win.__AXOTUBE_MOUSE_TIMER_GATE__.getDeferredCount(), 2);

  // Cancelling h1 before mousemove prevents it from ever starting
  win.clearInterval(h1);
  assert.equal(win.__AXOTUBE_MOUSE_TIMER_GATE__.getDeferredCount(), 1);

  // First mousemove promotes only h2
  assert.ok(listeners.mousemove && listeners.mousemove.length === 1);
  listeners.mousemove[0]();
  assert.equal(realIntervals.length, 3);
  assert.equal(realIntervals[2].delay, 25);
  assert.equal(win.__AXOTUBE_MOUSE_TIMER_GATE__.isMouseMoved(), true);

  // Clearing h2 after promotion clears the real underlying interval id
  win.clearInterval(h2);
  assert.ok(clearedIds.includes(realIntervals[2].id));
});

test("early.js: adaptive 100ms tv-player throttle cuts idle ticks while keeping end/seek crisp", () => {
  const realIntervals = [];
  let fakeNow = 1000;
  const video = { parentNode: {}, paused: false, seeking: false, duration: 100, currentTime: 20 };
  const doc = {
    hidden: false,
    addEventListener() {},
    removeEventListener() {},
    getElementsByTagName: (tag) => (tag === "video" ? [video] : []),
  };
  const win = {
    document: doc,
    location: { search: "", hash: "" },
    navigator: { userAgent: "SmartTV" },
    setInterval(fn, delay) {
      const id = realIntervals.length + 1;
      realIntervals.push({ id, fn, delay });
      return id;
    },
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {},
  };
  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    console,
    Date: { now: () => fakeNow },
    initExperimentalResolution: () => {},
    initCodecPreference: () => {},
    installCorsShim: () => {},
    installEarlyFlags: () => {},
    installEarlyYoutubeTurbo: () => {},
  });
  vm.runInContext(blankSyntax(read("mods/early.js")), ctx, { filename: "early.js" });

  let ticks = 0;
  vm.runInContext(
    "window.setInterval(function () { __tick(); }, 100);",
    Object.assign(ctx, { __tick: () => { ticks += 1; } }),
    { filename: "http://127.0.0.1/s/player/tv-player-ias-tcl.js" },
  );
  assert.equal(realIntervals.length, 1);
  const cb = realIntervals[0].fn;

  // Playing mid-video: unthrottled (10 Hz) so progress bar/captions/buffering stay crisp
  cb(); // t=1000 -> runs (1)
  fakeNow = 1100; cb(); // runs (2)
  fakeNow = 1200; cb(); // runs (3)
  fakeNow = 1250; cb(); // runs (4)
  assert.equal(ticks, 4);

  // Last 3s of video: runs every tick (100ms) for accurate ended detection
  video.currentTime = 98;
  fakeNow = 1350; cb(); // runs (5)
  fakeNow = 1450; cb(); // runs (6)
  assert.equal(ticks, 6);

  // Seeking: runs every tick (100ms)
  video.currentTime = 20;
  video.seeking = true;
  fakeNow = 1550; cb(); // runs (7)
  assert.equal(ticks, 7);

  // Paused: throttled to 500ms (2 Hz)
  video.seeking = false;
  video.paused = true;
  fakeNow = 1750; cb(); // skipped (<500ms)
  fakeNow = 2050; cb(); // runs (8)
  assert.equal(ticks, 8);

  // Hidden: throttled to 1000ms (1 Hz)
  doc.hidden = true;
  fakeNow = 2550; cb(); // skipped (<1000ms)
  fakeNow = 3050; cb(); // runs (9)
  assert.equal(ticks, 9);
});

test("early.js: installEarlyTimerAndSizeOpts batches tv-player 0ms setTimeout FIFO and honors clearTimeout", () => {
  const realTo = [];
  let nextId = 1;
  const win = {
    location: { search: "", hash: "" },
    navigator: { userAgent: "SmartTV" },
    setTimeout(fn, delay) {
      const id = nextId++;
      realTo.push({ id, fn, delay });
      return id;
    },
    clearTimeout() {},
    addEventListener() {},
    removeEventListener() {},
  };
  const ctx = chrome47.createContext({
    window: win,
    document: { addEventListener() {}, removeEventListener() {} },
    console,
    initExperimentalResolution: () => {},
    initCodecPreference: () => {},
    installCorsShim: () => {},
    installEarlyFlags: () => {},
    installEarlyYoutubeTurbo: () => {},
  });
  vm.runInContext(blankSyntax(read("mods/early.js")), ctx, { filename: "early.js" });
  assert.equal(win.__AXOTUBE_EARLY_OPTS__, true);

  const order = [];
  ctx.__push = (v) => order.push(v);

  // All same-tick 0ms timeouts coalesce into 1 real setTimeout(0) without Error().stack overhead; delay > 0 passes through
  vm.runInContext("window.setTimeout(function(){__push('app')}, 0);", ctx, { filename: "http://127.0.0.1/axotube/app.js" });
  vm.runInContext("window.setTimeout(function(){__push('later')}, 50);", ctx, { filename: "http://127.0.0.1/s/player/tv-player-ias-tcl.js" });
  assert.equal(realTo.length, 2);

  // 3 more same-tick 0ms timeouts join the same queued real setTimeout(0)
  const id1 = vm.runInContext("window.setTimeout(function(x){__push('t1:'+x)}, 0, 'a');", ctx, { filename: "http://127.0.0.1/s/player/tv-player-ias-tcl.js" });
  const id2 = vm.runInContext("window.setTimeout(function(){__push('t2')}, 0);", ctx, { filename: "http://127.0.0.1/s/player/tv-player-ias-tcl.js" });
  const id3 = vm.runInContext("window.setTimeout(function(){__push('t3')}, undefined);", ctx, { filename: "http://127.0.0.1/s/player/tv-player-ias-tcl.js" });
  assert.ok(id1 >= 800000000 && id2 > id1 && id3 > id2);
  assert.equal(realTo.length, 2, "all same-tick 0ms calls share 1 real timer");

  // Cancel middle item before flush
  win.clearTimeout(id2);
  realTo[0].fn();
  assert.deepEqual(order, ["app", "t1:a", "t3"]);
});

test("early.js: getComputedStyle cache hits within TTL/gen, skips pseudo, invalidates on resize/hashchange", () => {
  let gcsCalls = 0;
  let fakeNow = 1000;
  const listeners = {};
  const rootEl = { nodeType: 1 };
  const playerEl = { nodeType: 1 };
  const doc = { documentElement: rootEl, body: { nodeType: 1 }, addEventListener() {}, removeEventListener() {} };
  const win = {
    document: doc,
    location: { search: "", hash: "" },
    navigator: { userAgent: "SmartTV" },
    getComputedStyle(el, pseudo) {
      gcsCalls += 1;
      return { tag: el === rootEl ? "root" : "player", pseudo: pseudo || null, call: gcsCalls };
    },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    removeEventListener() {},
  };
  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    console,
    Date: { now: () => fakeNow },
    initExperimentalResolution: () => {},
    initCodecPreference: () => {},
    installCorsShim: () => {},
    installEarlyFlags: () => {},
    installEarlyYoutubeTurbo: () => {},
  });
  vm.runInContext(blankSyntax(read("mods/early.js")), ctx, { filename: "early.js" });

  // Non-root cached within 100ms
  const p1 = win.getComputedStyle(playerEl);
  const p2 = win.getComputedStyle(playerEl);
  assert.equal(p1, p2);
  assert.equal(gcsCalls, 1);

  // Pseudo bypasses cache
  win.getComputedStyle(playerEl, "::before");
  assert.equal(gcsCalls, 2);

  // TTL expiration re-reads non-root
  fakeNow = 1200;
  win.getComputedStyle(playerEl);
  assert.equal(gcsCalls, 3);

  // Root stays cached across time until resize/hashchange
  const r1 = win.getComputedStyle(rootEl);
  fakeNow = 9000;
  assert.equal(win.getComputedStyle(rootEl), r1);
  assert.equal(gcsCalls, 4);

  // resize invalidates cache
  listeners.resize[0]();
  win.getComputedStyle(rootEl);
  assert.equal(gcsCalls, 5);
});

test("R3 early.js: getComputedStyle tracks __AXOTUBE_GCS_GEN__, skips/evicts detached nodes (WeakMap & fallback)", () => {
  for (const useWeakMap of [true, false]) {
    let gcsCalls = 0;
    let fakeNow = 1000;
    const listeners = {};
    const rootEl = { nodeType: 1, isConnected: true };
    const detachedEl = { nodeType: 1, isConnected: false };
    const nodeEl = { nodeType: 1, isConnected: true };
    const doc = { documentElement: rootEl, body: { nodeType: 1, isConnected: true }, addEventListener() {}, removeEventListener() {} };
    const win = {
      document: doc,
      location: { search: "", hash: "" },
      navigator: { userAgent: "SmartTV" },
      getComputedStyle(el) {
        gcsCalls += 1;
        return { el, call: gcsCalls };
      },
      addEventListener(type, fn) {
        if (!listeners[type]) listeners[type] = [];
        listeners[type].push(fn);
      },
      removeEventListener() {},
    };
    const ctx = chrome47.createContext({
      window: win,
      document: doc,
      console,
      Date: { now: () => fakeNow },
      WeakMap: useWeakMap ? WeakMap : undefined,
      initExperimentalResolution: () => {},
      initCodecPreference: () => {},
      installCorsShim: () => {},
      installEarlyFlags: () => {},
      installEarlyYoutubeTurbo: () => {},
    });
    vm.runInContext(blankSyntax(read("mods/early.js")), ctx, { filename: "early.js" });

    assert.equal(win.__AXOTUBE_GCS_GEN__, 0);

    // Detached nodes must never be cached
    win.getComputedStyle(detachedEl);
    win.getComputedStyle(detachedEl);
    assert.equal(gcsCalls, 2, "isConnected === false must bypass cache (useWeakMap=" + useWeakMap + ")");

    // Connected node caches, then stops hitting once detached
    win.getComputedStyle(nodeEl);
    win.getComputedStyle(nodeEl);
    assert.equal(gcsCalls, 3);
    nodeEl.isConnected = false;
    win.getComputedStyle(nodeEl);
    assert.equal(gcsCalls, 4, "newly detached node must be evicted/bypassed");

    // __AXOTUBE_GCS_GEN__ increments on resize / hashchange / __AXOTUBE_INVALIDATE_GCS_CACHE__
    listeners.resize[0]();
    assert.equal(win.__AXOTUBE_GCS_GEN__, 1);
    win.__AXOTUBE_INVALIDATE_GCS_CACHE__();
    assert.equal(win.__AXOTUBE_GCS_GEN__, 2);
  }
});

test("R3 early.js: installLoungeGate XHR sets statusText/response and dispatches events without double-firing onload", () => {
  // Mode A: native-like XHR whose dispatchEvent invokes xhr["on" + ev.type]
  // Mode B: minimal mock XHR whose dispatchEvent only notifies addEventListener listeners
  for (const dispatchInvokesProp of [true, false]) {
    function FakeXHR() {
      this._listeners = {};
    }
    FakeXHR.prototype.open = function (m, url) { this._opened = url; };
    FakeXHR.prototype.send = function () { this._sentReal = true; };
    FakeXHR.prototype.addEventListener = function (type, fn) {
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push(fn);
    };
    FakeXHR.prototype.dispatchEvent = function (ev) {
      if (dispatchInvokesProp && typeof this["on" + ev.type] === "function") {
        this["on" + ev.type](ev);
      }
      const list = this._listeners[ev.type] || [];
      for (let i = 0; i < list.length; i++) list[i].call(this, ev);
    };

    const win = {
      location: { search: "", hash: "" },
      navigator: { userAgent: "SmartTV" },
      localStorage: { getItem: () => JSON.stringify({ data: { enableLoungeRemoteControl: false } }) },
      fetch: () => Promise.resolve({ ok: true, status: 200 }),
      XMLHttpRequest: FakeXHR,
      Event: class Event { constructor(type) { this.type = type; } },
      Promise,
      setTimeout: (fn) => { fn(); return 1; },
    };
    const ctx = chrome47.createContext({
      window: win,
      document: { addEventListener() {}, removeEventListener() {} },
      console,
      initExperimentalResolution: () => {},
      initCodecPreference: () => {},
      installCorsShim: () => {},
      installEarlyFlags: () => {},
      installEarlyYoutubeTurbo: () => {},
    });
    vm.runInContext(blankSyntax(read("mods/early.js")), ctx, { filename: "early.js" });

    const xhr = new win.XMLHttpRequest();
    const events = [];
    let onLoadCount = 0;
    let onReadyCount = 0;
    let onLoadEndCount = 0;
    xhr.addEventListener("readystatechange", () => events.push("listener:readystatechange"));
    xhr.addEventListener("load", () => events.push("listener:load"));
    xhr.addEventListener("loadend", () => events.push("listener:loadend"));
    xhr.onreadystatechange = () => { onReadyCount += 1; };
    xhr.onload = () => { onLoadCount += 1; };
    xhr.onloadend = () => { onLoadEndCount += 1; };

    xhr.open("POST", "https://www.youtube.com/api/lounge/bc/bind?VER=8");
    xhr.send("foo=bar");

    assert.equal(xhr._sentReal, undefined);
    assert.equal(xhr.readyState, 4);
    assert.equal(xhr.status, 200);
    assert.equal(xhr.statusText, "OK");
    assert.equal(xhr.response, "");
    assert.equal(xhr.responseText, "");
    assert.deepEqual(events, ["listener:readystatechange", "listener:load", "listener:loadend"]);
    assert.equal(onReadyCount, 1, "onreadystatechange fired once (dispatchInvokesProp=" + dispatchInvokesProp + ")");
    assert.equal(onLoadCount, 1, "onload fired once (dispatchInvokesProp=" + dispatchInvokesProp + ")");
    assert.equal(onLoadEndCount, 1, "onloadend fired once (dispatchInvokesProp=" + dispatchInvokesProp + ")");
  }
});

test("early.js: installLoungeGate is zero-overhead when default/true and blocks bind/test when false", async () => {
  // Default ON -> does NOT install Lounge gate or intercept /api/lounge/bc/bind
  let onFetchCalled = false;
  const origFetch = () => { onFetchCalled = true; return Promise.resolve({ ok: true, status: 200, fromReal: true }); };
  function FakeXHR() {}
  FakeXHR.prototype.open = function (m, url) { this._opened = url; };
  FakeXHR.prototype.send = function () { this._sentReal = true; };

  const winOn = {
    location: { search: "", hash: "" },
    navigator: { userAgent: "SmartTV" },
    localStorage: { getItem: () => JSON.stringify({ data: { enableLoungeRemoteControl: true } }) },
    fetch: origFetch,
    XMLHttpRequest: FakeXHR,
    Promise,
  };
  const ctxOn = chrome47.createContext({
    window: winOn,
    document: { addEventListener() {}, removeEventListener() {} },
    console,
    initExperimentalResolution: () => {},
    initCodecPreference: () => {},
    installCorsShim: () => {},
    installEarlyFlags: () => {},
    installEarlyYoutubeTurbo: () => {},
  });
  vm.runInContext(blankSyntax(read("mods/early.js")), ctxOn, { filename: "early.js" });
  assert.equal(winOn.__AXOTUBE_LOUNGE_GATE__, undefined);
  await winOn.fetch("https://www.youtube.com/api/lounge/bc/bind?VER=8");
  assert.equal(onFetchCalled, true);

  // Explicitly false -> blocks /api/lounge/bc/bind & /test, leaves /youtubei/v1/player untouched
  const realFetchCalls = [];
  function FakeXHR2() {}
  FakeXHR2.prototype.open = function (m, url) { this._opened = url; };
  FakeXHR2.prototype.send = function () { this._sentReal = true; };
  const winOff = {
    location: { search: "", hash: "" },
    navigator: { userAgent: "SmartTV" },
    localStorage: { getItem: () => JSON.stringify({ data: { enableLoungeRemoteControl: false } }) },
    fetch: (url) => { realFetchCalls.push(url); return Promise.resolve({ ok: true, status: 200, fromReal: true }); },
    XMLHttpRequest: FakeXHR2,
    Promise,
    setTimeout: (fn) => { fn(); return 1; },
  };
  const ctxOff = chrome47.createContext({
    window: winOff,
    document: { addEventListener() {}, removeEventListener() {} },
    console,
    initExperimentalResolution: () => {},
    initCodecPreference: () => {},
    installCorsShim: () => {},
    installEarlyFlags: () => {},
    installEarlyYoutubeTurbo: () => {},
  });
  vm.runInContext(blankSyntax(read("mods/early.js")), ctxOff, { filename: "early.js" });
  assert.equal(winOff.__AXOTUBE_LOUNGE_GATE__, true);

  const rBind = await winOff.fetch("https://www.youtube.com/api/lounge/bc/bind?VER=8");
  assert.equal(rBind.status, 200);
  assert.equal(realFetchCalls.length, 0);

  await winOff.fetch("https://www.youtube.com/youtubei/v1/player");
  assert.equal(realFetchCalls.length, 1);

  const xBind = new winOff.XMLHttpRequest();
  let loaded = false;
  xBind.onload = () => { loaded = true; };
  xBind.open("POST", "https://www.youtube.com/api/lounge/bc/test?VER=8");
  xBind.send();
  assert.equal(xBind._sentReal, undefined);
  assert.equal(xBind.readyState, 4);
  assert.equal(xBind.status, 200);
  assert.equal(loaded, true);

  const xPlayer = new winOff.XMLHttpRequest();
  xPlayer.open("POST", "https://www.youtube.com/youtubei/v1/next");
  xPlayer.send();
  assert.equal(xPlayer._sentReal, true);
});
