"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const acorn = require(path.resolve(__dirname, "..", "mods", "node_modules", "acorn"));

const ROOT = path.resolve(__dirname, "..");

function plain(v) {
  return JSON.parse(JSON.stringify(v));
}

function readFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function stripEsm(src) {
  return src
    .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .replace(/export\s+function\s+([A-Za-z0-9_$]+)/g, "function $1")
    .replace(/export\s+var\s+/g, "var ")
    .replace(/export\s+\{[\s\S]*?\};?/g, "");
}

// -----------------------------------------------------------------------------
// 1. Expandable Legacy Polyfills (mods/shared/legacyPolyfills.js)
// -----------------------------------------------------------------------------

test("legacyPolyfills.js installs missing APIs, records __axotubePolyfills, and keeps prototypes non-enumerable", async () => {
  const src = readFile("mods/shared/legacyPolyfills.js");
  const resizeListeners = [];
  let moCallback = null;
  let moDisconnected = false;

  const ctx = vm.createContext({
    setTimeout,
    clearTimeout,
    console,
  });

  vm.runInContext(
    `
    var window = this;
    var document = { documentElement: {} };
    window.document = document;
    window.addEventListener = function(type, fn) { if (type === "resize") __resizeListeners.push(fn); };
    window.removeEventListener = function(type, fn) {
      if (type === "resize") {
        var idx = __resizeListeners.indexOf(fn);
        if (idx !== -1) __resizeListeners.splice(idx, 1);
      }
    };
    window.MutationObserver = function(cb) {
      __setMoCb(cb);
      this.observe = function() {};
      this.disconnect = function() { __markMoDisconnected(); };
    };
    window.crypto = {
      getRandomValues: function(arr) {
        for (var i = 0; i < arr.length; i++) arr[i] = (i * 17 + 5) & 255;
        return arr;
      }
    };
    delete Object.hasOwn;
    delete Array.prototype.at;
    delete String.prototype.at;
    delete Array.prototype.findLast;
    delete Array.prototype.findLastIndex;
    delete String.prototype.trimStart;
    delete String.prototype.trimLeft;
    delete String.prototype.trimEnd;
    delete String.prototype.trimRight;
    delete Promise.any;
    delete this.AggregateError;
    delete this.structuredClone;
    delete this.queueMicrotask;
    delete this.AbortController;
    delete this.AbortSignal;
    delete this.ResizeObserver;
    var module = { exports: {} };
    var exports = module.exports;
    `,
    Object.assign(ctx, {
      __resizeListeners: resizeListeners,
      __setMoCb: (cb) => { moCallback = cb; },
      __markMoDisconnected: () => { moDisconnected = true; },
    })
  );

  vm.runInContext(src + "\n;module.exports.installLegacyPolyfills(window);", ctx, {
    filename: "mods/shared/legacyPolyfills.js",
  });

  const reg = vm.runInContext("window.__axotubePolyfills", ctx);
  for (const key of [
    "queueMicrotask",
    "AbortController",
    "AbortSignal.prototype.throwIfAborted",
    "AbortSignal.abort",
    "AbortSignal.timeout",
    "Object.hasOwn",
    "Array.prototype.at",
    "String.prototype.at",
    "Array.prototype.findLast",
    "Array.prototype.findLastIndex",
    "String.prototype.trimStart",
    "String.prototype.trimEnd",
    "AggregateError",
    "Promise.any",
    "structuredClone",
    "crypto.randomUUID",
    "ResizeObserver",
  ]) {
    assert.equal(reg[key], "installed", `${key} should be recorded as installed`);
  }

  // Verify non-enumerable Array.prototype / String.prototype additions
  const enumKeys = vm.runInContext("(function(){ var k=[]; for (var x in [10]) k.push(x); return k.join(','); })()", ctx);
  assert.equal(enumKeys, "0");

  // Object.hasOwn
  assert.equal(vm.runInContext("Object.hasOwn({ a: 1 }, 'a')", ctx), true);
  assert.equal(vm.runInContext("Object.hasOwn(Object.create({ a: 1 }), 'a')", ctx), false);

  // Array.prototype.at / String.prototype.at
  assert.equal(vm.runInContext("[10, 20, 30].at(-1)", ctx), 30);
  assert.equal(vm.runInContext("[10, 20, 30].at(5)", ctx), undefined);
  assert.equal(vm.runInContext("'abc'.at(-1)", ctx), "c");
  assert.equal(vm.runInContext("'abc'.at(9)", ctx), undefined);

  // findLast / findLastIndex
  assert.equal(vm.runInContext("[1, 2, 3, 2, 1].findLast(function(v){ return v === 2; })", ctx), 2);
  assert.equal(vm.runInContext("[1, 2, 3, 2, 1].findLastIndex(function(v){ return v === 2; })", ctx), 3);

  // trimStart / trimEnd
  assert.equal(vm.runInContext("'  hi  '.trimStart()", ctx), "hi  ");
  assert.equal(vm.runInContext("'  hi  '.trimEnd()", ctx), "  hi");

  // crypto.randomUUID
  const uuid = vm.runInContext("window.crypto.randomUUID()", ctx);
  assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

  // structuredClone (primitives, nested objects, Date, RegExp, circular refs)
  const cloneResult = vm.runInContext(
    `(function () {
      var orig = { n: 42, d: new Date(1700000000000), r: /abc/gi, arr: [1, { x: 2 }] };
      orig.self = orig;
      var copy = window.structuredClone(orig);
      return {
        notSame: copy !== orig,
        n: copy.n,
        dateMs: copy.d.getTime(),
        dateNotSame: copy.d !== orig.d,
        reSource: copy.r.source,
        reFlags: (copy.r.global ? 'g' : '') + (copy.r.ignoreCase ? 'i' : ''),
        nested: copy.arr[1].x,
        circularOk: copy.self === copy
      };
    })()`,
    ctx
  );
  assert.deepEqual(plain(cloneResult), {
    notSame: true,
    n: 42,
    dateMs: 1700000000000,
    dateNotSame: true,
    reSource: "abc",
    reFlags: "gi",
    nested: 2,
    circularOk: true,
  });

  // Promise.any (success + AggregateError on all rejected)
  const anyOk = await vm.runInContext("Promise.any([Promise.reject('e1'), Promise.resolve('ok')])", ctx);
  assert.equal(anyOk, "ok");

  const anyErr = await vm.runInContext(
    "Promise.any([Promise.reject('e1'), Promise.reject('e2')]).catch(function(e){ return { name: e.name, len: e.errors.length, first: e.errors[0], second: e.errors[1] }; })",
    ctx
  );
  assert.deepEqual(plain(anyErr), { name: "AggregateError", len: 2, first: "e1", second: "e2" });

  // AbortSignal.abort + throwIfAborted
  const abortedThrows = vm.runInContext(
    "(function(){ var s = AbortSignal.abort('stop'); try { s.throwIfAborted(); return false; } catch (e) { return e === 'stop'; } })()",
    ctx
  );
  assert.equal(abortedThrows, true);

  // ResizeObserver fallback
  const roEvents = [];
  ctx.__pushRo = (entries) => roEvents.push(entries);
  vm.runInContext(
    `
    var boxW = 320;
    var el = { getBoundingClientRect: function() { return { left: 0, top: 0, width: boxW, height: 180 }; } };
    var ro = new ResizeObserver(function(entries) {
      __pushRo(entries.map(function(e) { return { w: e.contentRect.width, h: e.contentRect.height }; }));
    });
    ro.observe(el);
    `,
    ctx
  );
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(roEvents.length, 1);
  assert.deepEqual(plain(roEvents[0]), [{ w: 320, h: 180 }]);

  // Trigger resize change via MutationObserver / window resize
  vm.runInContext("boxW = 640;", ctx);
  assert.equal(resizeListeners.length, 1);
  resizeListeners[0]();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(roEvents.length, 2);
  assert.deepEqual(plain(roEvents[1]), [{ w: 640, h: 180 }]);

  vm.runInContext("ro.disconnect();", ctx);
  assert.equal(moDisconnected, true);
  assert.equal(resizeListeners.length, 0);
  assert.equal(typeof moCallback, "function");
});

test("legacyPolyfills.js preserves native APIs and records them as native", () => {
  const src = readFile("mods/shared/legacyPolyfills.js");
  const nativeRO = function NativeResizeObserver() {};
  const nativeSC = function nativeStructuredClone(x) { return x; };
  const nativeUUID = function nativeRandomUUID() { return "native-uuid"; };
  const ctx = vm.createContext({
    setTimeout,
    clearTimeout,
    console,
    ResizeObserver: nativeRO,
    structuredClone: nativeSC,
    crypto: { randomUUID: nativeUUID, getRandomValues() {} },
    queueMicrotask,
    AbortController,
    AbortSignal,
  });
  vm.runInContext("var window = this; var module = { exports: {} }; var exports = module.exports;", ctx);
  vm.runInContext(src + "\n;module.exports.installLegacyPolyfills(window);", ctx);

  assert.equal(ctx.ResizeObserver, nativeRO);
  assert.equal(ctx.structuredClone, nativeSC);
  assert.equal(ctx.crypto.randomUUID, nativeUUID);
  assert.equal(ctx.__axotubePolyfills["ResizeObserver"], "native");
  assert.equal(ctx.__axotubePolyfills["Object.hasOwn"], "native");
  assert.equal(ctx.__axotubePolyfills["Array.prototype.at"], "native");
  assert.equal(ctx.__axotubePolyfills["Promise.any"], "native");
  assert.equal(ctx.__axotubePolyfills["structuredClone"], "native");
  assert.equal(ctx.__axotubePolyfills["crypto.randomUUID"], "native");
});

// -----------------------------------------------------------------------------
// 2. Live-Verified Player APIs in mods/shared/player/controller.js
// -----------------------------------------------------------------------------

test("controller.js storyboard, audio tracks, geometry, state, and LIFA ad APIs", () => {
  const src = stripEsm(readFile("mods/shared/player/controller.js"));
  const sandbox = {
    location: { protocol: "https:" },
    getCurrentPlayer: () => null,
    getCurrentVideo: () => null,
    getPlayerVideoId: () => "vid123",
    module: { exports: {} },
  };
  vm.runInNewContext(
    src +
      `\nmodule.exports = {
        getNumberOfStoryboardLevels,
        getStoryboardLevel,
        getBestStoryboardLevel,
        getStoryboardFrameAtTime,
        getAvailableAudioTracks,
        getAudioTrack,
        setAudioTrack,
        getVideoContentRect,
        getBandwidthEstimate,
        getAccumulatedWatchTime,
        getSubtitlesUserSettings,
        updateSubtitlesUserSettings,
        isLifaAdPlaying,
        isAdPlaying
      };`,
    sandbox
  );
  const ctrl = sandbox.module.exports;

  const setTrackCalls = [];
  const subSettingsCalls = [];
  const trackA = { id: "hi.4" };
  const trackB = { id: "en.10" };
  let lifaPlaying = false;

  const fakePlayer = {
    getNumberOfStoryboardLevels: () => 2,
    getStoryboardLevel: (idx) => {
      if (idx === 0) return { width: 80, height: 45, intervalMs: 2000, columns: 10, rows: 10, count: 100 };
      if (idx === 1) return { width: 160, height: 90, intervalMs: 5000, columns: 5, rows: 5, count: 40 };
      return null;
    },
    getStoryboardFrame: (frameIndex, levelIndex) => ({
      url: "http://i.ytimg.com/sb/vid123/storyboard3_L" + levelIndex + "/M0.jpg",
      column: frameIndex % 5,
      row: Math.floor(frameIndex / 5),
      columns: 5,
      rows: 5,
      width: 160,
      height: 90,
    }),
    getAvailableAudioTracks: () => [trackA, trackB],
    getAudioTrack: () => trackB,
    setAudioTrack: (tr) => setTrackCalls.push(tr),
    getVideoContentRect: () => ({ left: 10, top: 20, width: 1920, height: 1080 }),
    getBandwidthEstimate: () => 45000000,
    getAccumulatedWatchTime: () => 123.5,
    getSubtitlesUserSettings: () => ({ fontSize: 1, color: "#ffffff" }),
    updateSubtitlesUserSettings: (s) => subSettingsCalls.push(s),
    isLifaAdPlaying: () => lifaPlaying,
    getAdState: () => -1,
    getVideoData: () => ({ isAd: false }),
  };

  assert.equal(ctrl.getNumberOfStoryboardLevels({ player: fakePlayer }), 2);
  const best = ctrl.getBestStoryboardLevel({ player: fakePlayer });
  assert.equal(best.index, 1);
  assert.equal(best.width, 160);
  assert.equal(best.height, 90);

  // 37s / 5s = frameIndex 7 => row 1, col 2, https upgraded
  const frame = ctrl.getStoryboardFrameAtTime(37, { player: fakePlayer });
  assert.deepEqual(plain(frame), {
    url: "https://i.ytimg.com/sb/vid123/storyboard3_L1/M0.jpg",
    column: 2,
    columns: 5,
    row: 1,
    rows: 5,
    width: 160,
    height: 90,
    tileWidth: 160,
    tileHeight: 90,
    bgPositionX: -320,
    bgPositionY: -90,
    levelIndex: 1,
    frameIndex: 7,
  });

  // Clamped past end (count=40 => max frameIndex 39)
  const clamped = ctrl.getStoryboardFrameAtTime(9999, { player: fakePlayer });
  assert.equal(clamped.frameIndex, 39);

  // Audio tracks
  assert.deepEqual(plain(ctrl.getAvailableAudioTracks({ player: fakePlayer })), [trackA, trackB]);
  assert.equal(ctrl.getAudioTrack({ player: fakePlayer }), trackB);
  assert.equal(ctrl.setAudioTrack(trackA, { player: fakePlayer }), true);
  assert.deepEqual(setTrackCalls, [trackA]);

  // Geometry & state
  assert.deepEqual(plain(ctrl.getVideoContentRect({ player: fakePlayer })), { left: 10, top: 20, width: 1920, height: 1080 });
  const fallbackVideo = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }) };
  assert.deepEqual(plain(ctrl.getVideoContentRect({ player: {}, video: fallbackVideo })), { left: 0, top: 0, width: 1280, height: 720 });
  assert.equal(ctrl.getBandwidthEstimate({ player: fakePlayer }), 45000000);
  assert.equal(ctrl.getAccumulatedWatchTime({ player: fakePlayer }), 123.5);
  assert.deepEqual(plain(ctrl.getSubtitlesUserSettings({ player: fakePlayer })), { fontSize: 1, color: "#ffffff" });
  assert.equal(ctrl.updateSubtitlesUserSettings({ fontSize: 2 }, { player: fakePlayer }), true);
  assert.deepEqual(subSettingsCalls, [{ fontSize: 2 }]);

  // LIFA ad detection integrated inside isAdPlaying
  assert.equal(ctrl.isLifaAdPlaying({ player: fakePlayer }), false);
  assert.equal(ctrl.isAdPlaying({ player: fakePlayer }), false);
  lifaPlaying = true;
  assert.equal(ctrl.isLifaAdPlaying({ player: fakePlayer }), true);
  assert.equal(ctrl.isAdPlaying({ player: fakePlayer }), true);
});

// -----------------------------------------------------------------------------
// 3. HD Storyboard Thumbnails in chapters/overlay.js
// -----------------------------------------------------------------------------

test("chapters/overlay.js renders cropped HD storyboard sprite tile when chapter thumbnail is missing", () => {
  const src = stripEsm(readFile("mods/features/chapters/overlay.js"));

  function makeEl(tag) {
    return {
      tagName: tag.toUpperCase(),
      style: {},
      attributes: {},
      children: [],
      parentNode: null,
      setAttribute(k, v) { this.attributes[k] = v; },
      getAttribute(k) { return this.attributes[k]; },
      appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
      removeChild(child) {
        const i = this.children.indexOf(child);
        if (i !== -1) this.children.splice(i, 1);
      },
      addEventListener() {},
    };
  }

  const body = makeEl("body");
  const fakeDoc = {
    body,
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => body.children.find((c) => c.id === id) || null,
  };

  const sandbox = {
    window: { location: { hash: "#/watch?v=abc" }, document: fakeDoc },
    document: fakeDoc,
    configRead: () => true,
    registerKeyHandler: () => () => {},
    KEY_PRIORITIES: { MODAL: 10 },
    getCurrentPlayer: () => ({}),
    getCurrentVideo: () => ({ currentTime: 10 }),
    getCurrentTime: () => 10,
    seekTo: () => true,
    getStoryboardFrameAtTime: (sec) => ({
      url: "https://i.ytimg.com/sb/abc/storyboard3_L1/M0.jpg",
      column: sec >= 60 ? 2 : 0,
      columns: 5,
      row: sec >= 60 ? 1 : 0,
      rows: 5,
      width: 160,
      height: 90,
      tileWidth: 160,
      tileHeight: 90,
      bgPositionX: sec >= 60 ? -320 : 0,
      bgPositionY: sec >= 60 ? -90 : 0,
      levelIndex: 1,
      frameIndex: sec >= 60 ? 7 : 0,
    }),
    isWatchPageActive: () => true,
    hasOpenOverlayInDom: () => false,
    isTextInputActive: () => false,
    showToast: () => {},
    t: (_k, d) => d || _k,
    formatChapterTime: (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`,
    resolveActiveVideoId: () => "abc",
    getChaptersForVideo: () => [
      { title: "Intro", startTime: 0, thumbnailUrl: "https://i.ytimg.com/vi/abc/hqdefault.jpg" },
      { title: "Deep Dive", startTime: 65, thumbnailUrl: "" },
    ],
    getCurrentChapterIndex: () => 0,
    scheduleTimeout: () => () => {},
    module: { exports: {} },
  };

  vm.runInNewContext(src + "\nmodule.exports = { openChapterStrip, closeChapterStrip };", sandbox);
  const opened = sandbox.module.exports.openChapterStrip({ document: fakeDoc, window: sandbox.window });
  assert.equal(opened, true);

  const overlay = fakeDoc.getElementById("axo-chapter-strip");
  assert.ok(overlay, "chapter strip overlay rendered");
  const track = overlay.children[1];
  const card0 = track.children[0];
  const card1 = track.children[1];

  assert.equal(card0.children[0].tagName, "IMG", "existing thumbnailUrl renders <img>");
  const sbThumb = card1.children[0];
  assert.equal(sbThumb.tagName, "DIV", "missing thumbnail falls back to storyboard <div>");
  assert.equal(sbThumb.className, "axo-chapter-thumb axo-chapter-storyboard-thumb");
  assert.equal(sbThumb.style.backgroundImage, 'url("https://i.ytimg.com/sb/abc/storyboard3_L1/M0.jpg")');
  assert.equal(sbThumb.style.backgroundSize, "500% 500%");
  assert.equal(sbThumb.style.backgroundPosition, "50% 25%");
  assert.equal(sbThumb.attributes["data-storyboard-level"], "1");
  assert.equal(sbThumb.attributes["data-storyboard-frame"], "7");

  sandbox.module.exports.closeChapterStrip(fakeDoc);
});

// -----------------------------------------------------------------------------
// 4. Live 2026 Leanback Auto-Dub Detection (mods/features/noTranslation/audioTrack.js)
// -----------------------------------------------------------------------------

test("noTranslation/audioTrack.js detects live 2026 Leanback minified Fb auto-dubbed tracks", () => {
  const src = stripEsm(readFile("mods/features/noTranslation/audioTrack.js"));
  const switched = new Set();
  const sandbox = {
    configRead: (k) => k === "enableNoTranslationAudio",
    getCurrentPlayer: () => null,
    getPlayerVideoId: () => "live2026vid",
    isWatchPageActive: () => true,
    hasSwitchedAudio: (vid) => switched.has(vid),
    markSwitchedAudio: (vid) => switched.add(vid),
    module: { exports: {} },
  };
  vm.runInNewContext(
    src +
      `\nmodule.exports = {
        getLanguageInfo,
        hasAutoDubbedFlag,
        isOriginalAudioTrack,
        isAutoDubbedAudioTrack,
        selectOriginalAudioTrack,
        applyOriginalAudioTrack
      };`,
    sandbox
  );
  const mod = sandbox.module.exports;

  const dubbedTrack = {
    captionTracks: [{ id: "en", name: "English" }],
    ignoredArr: [1, 2, 3],
    Fb: { name: "English (US)", id: "en-US.10", isDefault: false, isAutoDubbed: true },
  };
  const originalTrack = {
    captionTracks: [{ id: "hi", name: "Hindi" }],
    Fb: { name: "Hindi (India)", id: "hi-IN.4", isDefault: true, isAutoDubbed: false },
  };

  assert.equal(mod.getLanguageInfo(dubbedTrack), dubbedTrack.Fb);
  assert.equal(mod.hasAutoDubbedFlag(dubbedTrack), true);
  assert.equal(mod.isAutoDubbedAudioTrack(dubbedTrack), true);
  assert.equal(mod.isOriginalAudioTrack(dubbedTrack), false);

  assert.equal(mod.getLanguageInfo(originalTrack), originalTrack.Fb);
  assert.equal(mod.hasAutoDubbedFlag(originalTrack), false);
  assert.equal(mod.isAutoDubbedAudioTrack(originalTrack), false);
  assert.equal(mod.isOriginalAudioTrack(originalTrack), true);

  assert.equal(mod.selectOriginalAudioTrack([dubbedTrack, originalTrack]), originalTrack);

  // Even without ".4" suffix, default non-dubbed track is chosen when an auto-dubbed track exists
  const plainOriginal = {
    Fb: { name: "Japanese", id: "ja", isDefault: true, isAutoDubbed: false },
  };
  assert.equal(mod.selectOriginalAudioTrack([dubbedTrack, plainOriginal]), plainOriginal);

  const selected = [];
  const fakePlayer = {
    getAvailableAudioTracks: () => [dubbedTrack, originalTrack],
    getAudioTrack: () => dubbedTrack,
    setAudioTrack: (tr) => selected.push(tr),
  };
  const didSwitch = mod.applyOriginalAudioTrack(fakePlayer, "live2026vid", { skipWatchCheck: true });
  assert.equal(didSwitch, true);
  assert.deepEqual(selected, [originalTrack]);
});

// -----------------------------------------------------------------------------
// 5. Resolution vs. Codec Priority (codecPreference.js + configPolicy.js)
// -----------------------------------------------------------------------------

test("codecPreference.js resolution vs codec priority preserves 1080p VP9/AV1 while keeping 720p avc1", async () => {
  const src = stripEsm(readFile("mods/features/codecPreference.js"));

  function runCodecHarness(preference, priority, hwCodecs) {
    const hooks = [];
    const win = {
      MediaSource: { isTypeSupported: () => true },
      navigator: {
        mediaCapabilities: {
          decodingInfo: () => Promise.resolve({ supported: true, smooth: true, powerEfficient: true }),
        },
      },
    };
    const sandbox = {
      window: win,
      configRead: (k) => {
        if (k === "videoPreferredCodec") return preference;
        if (k === "codecPriority") return priority;
        return undefined;
      },
      configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
      getHostBridge: () => (hwCodecs ? { getHardwareCodecs: () => hwCodecs } : null),
      registerResponseHook: (fn, opts) => {
        hooks.push({ fn, opts });
        return () => {};
      },
      scheduleTimeout: () => () => {},
      console,
      module: { exports: {} },
    };
    vm.runInNewContext(
      src +
        `\nmodule.exports = {
          resolveBlockedPrefixes,
          filterAdaptiveFormatsByResolutionPriority,
          applyCodecPriorityResponseFilter,
          installCodecPreference,
          initCodecPreference
        };`,
      sandbox
    );
    sandbox.module.exports.initCodecPreference();
    return { mod: sandbox.module.exports, win, hooks };
  }

  // Resolution priority: avc1 preferred, does NOT hard-block VP9/AV1 in isTypeSupported
  const resMode = runCodecHarness("avc1", "resolution", null);
  assert.equal(resMode.win.MediaSource.isTypeSupported('video/webm; codecs="vp09.00.40.08"'), true);
  assert.equal(resMode.win.MediaSource.isTypeSupported('video/mp4; codecs="av01.0.08M.08"'), true);
  assert.equal(resMode.hooks.length, 1, "responsePipeline hook registered in resolution priority mode");

  // Simulate A5ms1byKLbU-like streamingData: 1080p only in VP9/AV1, 720p in avc1 + vp9 + av01
  const payload = {
    streamingData: {
      adaptiveFormats: [
        { itag: 248, height: 1080, mimeType: 'video/webm; codecs="vp9"' },
        { itag: 399, height: 1080, mimeType: 'video/mp4; codecs="av01.0.08M.08"' },
        { itag: 136, height: 720, mimeType: 'video/mp4; codecs="avc1.4d401f"' },
        { itag: 247, height: 720, mimeType: 'video/webm; codecs="vp9"' },
        { itag: 398, height: 720, mimeType: 'video/mp4; codecs="av01.0.05M.08"' },
        { itag: 251, mimeType: 'audio/webm; codecs="opus"' },
      ],
    },
  };
  resMode.hooks[0].fn(payload);
  assert.deepEqual(
    plain(payload.streamingData.adaptiveFormats.map((f) => f.itag)),
    [248, 399, 136, 251],
    "1080p VP9/AV1 preserved where avc1 is absent; 720p filtered to avc1 only; audio preserved"
  );

  // Android TV hardware-only AV1 blocking stays intact in resolution priority mode
  const hwNoAv1 = runCodecHarness("avc1", "resolution", { avc: true, vp9: true, av1: false });
  assert.equal(hwNoAv1.win.MediaSource.isTypeSupported('video/webm; codecs="vp09.00.40.08"'), true);
  assert.equal(hwNoAv1.win.MediaSource.isTypeSupported('video/mp4; codecs="av01.0.08M.08"'), false);

  // Strict Codec Lock ("codec") mode hard-blocks VP9 and AV1
  const strictMode = runCodecHarness("avc1", "codec", null);
  assert.equal(strictMode.win.MediaSource.isTypeSupported('video/mp4; codecs="avc1.640028"'), true);
  assert.equal(strictMode.win.MediaSource.isTypeSupported('video/webm; codecs="vp09.00.40.08"'), false);
  assert.equal(strictMode.win.MediaSource.isTypeSupported('video/mp4; codecs="av01.0.08M.08"'), false);
  const decInfo = await strictMode.win.navigator.mediaCapabilities.decodingInfo({
    video: { contentType: 'video/webm; codecs="vp09.00.40.08"' },
  });
  assert.equal(decInfo.supported, false);

  // Config policy validation for codecPriority
  const configPolicy = require(path.join(ROOT, "shared", "configPolicy.js"));
  const defaults = configPolicy.getManifestDefaults();
  assert.equal(defaults.codecPriority, "resolution");
  assert.equal(configPolicy.validateConfigValue("codecPriority", "resolution"), true);
  assert.equal(configPolicy.validateConfigValue("codecPriority", "codec"), true);
  assert.equal(configPolicy.validateConfigValue("codecPriority", "invalid"), false);
});

// -----------------------------------------------------------------------------
// 6. Acorn Strict ES5 Parse Verification
// -----------------------------------------------------------------------------

test("all modified/created ES5 files parse cleanly under Acorn ecmaVersion 5", () => {
  const es5Scripts = [
    "mods/shared/legacyPolyfills.js",
    "mods/polyfills.js",
  ];
  for (const rel of es5Scripts) {
    const src = readFile(rel);
    assert.doesNotThrow(
      () => acorn.parse(src, { ecmaVersion: 5, sourceType: "script" }),
      `${rel} must parse as strict ES5 script`
    );
  }

  const es5Modules = [
    "mods/shared/player/controller.js",
    "mods/features/chapters/overlay.js",
    "mods/features/onePressMode.js",
    "mods/features/noTranslation/audioTrack.js",
    "mods/features/codecPreference.js",
    "mods/features/streamFormats.js",
    "mods/shared/earlyFlags.js",
  ];
  for (const rel of es5Modules) {
    const src = stripEsm(readFile(rel));
    assert.doesNotThrow(
      () => acorn.parse(src, { ecmaVersion: 5, sourceType: "script" }),
      `${rel} body must parse as strict ES5`
    );
  }
});

// -----------------------------------------------------------------------------
// 7. Pass 2 Adversarial Edge-Case Regressions
// -----------------------------------------------------------------------------

test("legacyPolyfills.js binds window.setTimeout safely and handles missing crypto / broken MutationObserver", async () => {
  const src = readFile("mods/shared/legacyPolyfills.js");
  const ctx = vm.createContext({
    setTimeout,
    clearTimeout,
    console,
  });

  vm.runInContext(
    `
    var window = this;
    var document = { documentElement: {} };
    window.document = document;
    var realSetTimeout = setTimeout;
    window.setTimeout = function(fn, ms) {
      if (this !== window) {
        throw new TypeError("Illegal invocation");
      }
      return realSetTimeout(fn, ms);
    };
    window.MutationObserver = function() {
      throw new Error("broken MutationObserver");
    };
    window.crypto = {};
    delete this.queueMicrotask;
    delete this.AbortController;
    delete this.AbortSignal;
    delete this.ResizeObserver;
    var module = { exports: {} };
    var exports = module.exports;
    `,
    ctx
  );

  vm.runInContext(src + "\n;module.exports.installLegacyPolyfills(window);", ctx, {
    filename: "mods/shared/legacyPolyfills.js",
  });

  const reg = vm.runInContext("window.__axotubePolyfills", ctx);
  assert.equal(reg["crypto.randomUUID"], "skipped");
  assert.equal(reg["ResizeObserver"], "installed");
  assert.equal(reg["AbortSignal.timeout"], "installed");
  assert.equal(reg["queueMicrotask"], "installed");

  // AbortSignal.timeout must not throw Illegal invocation on window.setTimeout
  const timedOut = await new Promise((resolve) => {
    ctx.__resolveTimeout = resolve;
    vm.runInContext(
      `
      var sig = AbortSignal.timeout(10);
      sig.addEventListener("abort", function() {
        __resolveTimeout({ aborted: sig.aborted, reasonName: sig.reason && sig.reason.name });
      });
      `,
      ctx
    );
  });
  assert.deepEqual(plain(timedOut), { aborted: true, reasonName: "TimeoutError" });

  // ResizeObserver must survive broken MutationObserver and still fire without Illegal invocation
  const roFired = await new Promise((resolve) => {
    ctx.__resolveRo = resolve;
    vm.runInContext(
      `
      var el = { getBoundingClientRect: function() { return { left: 0, top: 0, width: 200, height: 100 }; } };
      var ro = new ResizeObserver(function(entries) {
        __resolveRo(entries[0].contentRect.width);
      });
      ro.observe(el);
      `,
      ctx
    );
  });
  assert.equal(roFired, 200);
});

test("audioTrack.js getLanguageInfo skips DOM nodes, circular refs, captionTrack, and throwing getters", () => {
  const src = stripEsm(readFile("mods/features/noTranslation/audioTrack.js"));
  const sandbox = {
    configRead: () => true,
    getCurrentPlayer: () => null,
    getPlayerVideoId: () => "vid",
    isWatchPageActive: () => true,
    hasSwitchedAudio: () => false,
    markSwitchedAudio: () => {},
    module: { exports: {} },
  };
  vm.runInNewContext(src + "\nmodule.exports = { getLanguageInfo, isAutoDubbedAudioTrack };", sandbox);
  const mod = sandbox.module.exports;

  const track = {
    captionTracks: [{ id: "en", name: "English" }],
    captionTrack: { id: "en-cap", name: "English CC" },
    domNode: { nodeType: 1, id: "movie_player", name: "player" },
    arr: [1, 2],
    Fb: { name: "English (US)", id: "en-US.10", isDefault: false, isAutoDubbed: true },
  };
  track.self = track;
  Object.defineProperty(track, "throwingProp", {
    enumerable: true,
    get() {
      throw new Error("host getter failed");
    },
  });

  assert.equal(mod.getLanguageInfo(track), track.Fb);
  assert.equal(mod.isAutoDubbedAudioTrack(track), true);
});

test("dist/early.js and dist/userScript.legacy.js contain no unresolved require(legacyPolyfills)", () => {
  for (const rel of ["dist/early.js", "dist/userScript.legacy.js"]) {
    const built = readFile(rel);
    assert.ok(built.includes("__axotubePolyfills"), `${rel} must bundle legacyPolyfills`);
    assert.equal(/require\(["'][^"']*legacyPolyfills/.test(built), false, `${rel} must not contain unresolved require()`);
  }
});
