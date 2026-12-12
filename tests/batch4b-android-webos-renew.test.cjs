"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");
const chrome47 = require("./support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..");

function loadEsmIntoChrome47(relPath, sandbox, exportNames) {
  const ctx = chrome47.createContext(sandbox);
  const src = fs
    .readFileSync(path.join(ROOT, relPath), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  const tail = exportNames
    ? "\n;globalThis.__out = { " + exportNames.join(", ") + " };"
    : "";
  vm.runInContext(src + tail, ctx, { filename: relPath });
  return ctx.__out;
}

class FakeEventTarget {
  constructor() {
    this.listeners = new Map();
  }
  addEventListener(type, fn) {
    if (!fn) return;
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    const set = this.listeners.get(type);
    if (set) set.delete(fn);
  }
  emit(type, evt = {}) {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) fn({ type, ...evt });
  }
  count(type) {
    const set = this.listeners.get(type);
    return set ? set.size : 0;
  }
}

function createFakeDom() {
  const byId = new Map();
  const makeEl = (tag) => {
    const el = {
      tagName: String(tag).toUpperCase(),
      id: "",
      textContent: "",
      style: {},
      attributes: {},
      children: [],
      parentNode: null,
      width: 0,
      height: 0,
      firstChild: null,
      setAttribute(k, v) {
        this.attributes[k] = String(v);
      },
      getAttribute(k) {
        return this.attributes[k] || null;
      },
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        if (!this.firstChild) this.firstChild = child;
        if (child.id) byId.set(child.id, child);
        return child;
      },
      insertBefore(child, ref) {
        child.parentNode = this;
        const idx = this.children.indexOf(ref);
        if (idx === -1) this.children.push(child);
        else this.children.splice(idx, 0, child);
        this.firstChild = this.children[0] || null;
        if (child.id) byId.set(child.id, child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) this.children.splice(idx, 1);
        child.parentNode = null;
        this.firstChild = this.children[0] || null;
        if (child.id) byId.delete(child.id);
        return child;
      },
    };
    return el;
  };

  const docTarget = new FakeEventTarget();
  const head = makeEl("head");
  const body = makeEl("body");
  let canvasCtxFactory = null;
  let querySelectorImpl = () => null;

  const document = {
    head,
    body,
    documentElement: body,
    hidden: false,
    title: "Test Video - YouTube",
    createElement(tag) {
      const el = makeEl(tag);
      if (String(tag).toLowerCase() === "canvas") {
        el.getContext = () => (canvasCtxFactory ? canvasCtxFactory() : null);
      }
      return el;
    },
    getElementById(id) {
      return byId.get(id) || null;
    },
    querySelector(sel) {
      return querySelectorImpl(sel);
    },
    addEventListener(type, fn) {
      docTarget.addEventListener(type, fn);
    },
    removeEventListener(type, fn) {
      docTarget.removeEventListener(type, fn);
    },
    emit(type, evt) {
      docTarget.emit(type, evt);
    },
    setCanvasCtxFactory(fn) {
      canvasCtxFactory = fn;
    },
    setQuerySelector(fn) {
      querySelectorImpl = fn;
    },
  };
  return { document, docTarget, head, body, byId };
}

function assertBalancedBraces(source, label) {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (c === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (c === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inSingle) {
      if (c === "\\") i++;
      else if (c === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (c === "\\") i++;
      else if (c === '"') inDouble = false;
      continue;
    }
    if (c === "/" && next === "/") {
      inLineComment = true;
      i++;
    } else if (c === "/" && next === "*") {
      inBlockComment = true;
      i++;
    } else if (c === "'") {
      inSingle = true;
    } else if (c === '"') {
      inDouble = true;
    } else if (c === "{") {
      depth++;
    } else if (c === "}") {
      depth--;
      assert.ok(depth >= 0, `${label}: unmatched closing brace at index ${i}`);
    }
  }
  assert.equal(depth, 0, `${label}: unbalanced braces (final depth=${depth})`);
}

// ============================================================================
// 1. LG webOS Re:New Support & Engine Detection
// ============================================================================
test("webosRenewDetection: full webOS 3 -> 26+ Chromium matrix", () => {
  const mod = loadEsmIntoChrome47(
    "mods/shared/webosRenewDetection.js",
    {},
    ["detectWebosPlatform", "mapChromeMajorToWebosVersion", "computeEngineCapabilities"]
  );

  const matrix = [
    { chrome: 38, webos: 3, tier: "legacy", poly: true, es: false, speed: false, worklet: false },
    { chrome: 53, webos: 4, tier: "legacy", poly: true, es: false, speed: false, worklet: false },
    { chrome: 68, webos: 5, tier: "legacy", poly: true, es: false, speed: false, worklet: true },
    { chrome: 79, webos: 6, tier: "legacy", poly: true, es: false, speed: true, worklet: true },
    { chrome: 87, webos: 22, tier: "legacy", poly: true, es: false, speed: true, worklet: true },
    { chrome: 94, webos: 23, tier: "modern", poly: false, es: true, speed: true, worklet: true },
    { chrome: 108, webos: 24, tier: "modern", poly: false, es: true, speed: true, worklet: true },
    { chrome: 120, webos: 25, tier: "modern", poly: false, es: true, speed: true, worklet: true },
    { chrome: 128, webos: 26, tier: "modern", poly: false, es: true, speed: true, worklet: true },
    { chrome: 134, webos: 26, tier: "modern", poly: false, es: true, speed: true, worklet: true },
  ];

  for (const row of matrix) {
    assert.equal(mod.mapChromeMajorToWebosVersion(row.chrome), row.webos, `Chrome ${row.chrome}`);
    const info = mod.detectWebosPlatform({
      userAgent: `Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/${row.chrome}.0.0.0 Safari/537.36`,
    });
    assert.equal(info.isWebOS, true);
    assert.equal(info.chromeMajor, row.chrome);
    assert.equal(info.webosVersion, row.webos);
    assert.equal(info.recommendedBundleTier, row.tier);
    assert.equal(info.needsLegacyPolyfills, row.poly);
    assert.equal(info.supportsModernEs, row.es);
    assert.equal(info.supportsNoReloadSpeed, row.speed);
    assert.equal(info.supportsWebAudioWorklet, row.worklet);
  }
});

test("webosRenewDetection: detects webOS Re:New upgraded TVs and bases capabilities on Chromium engine", () => {
  const mod = loadEsmIntoChrome47(
    "mods/shared/webosRenewDetection.js",
    {},
    ["detectWebosPlatform", "inferHardwareModelYear"]
  );

  // 2022 OLED55C2 originally shipped with webOS 22 (Chrome 87), upgraded via Re:New to webOS 24 (Chrome 108)
  const c2Renew = mod.detectWebosPlatform({
    userAgent:
      "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.5359.211 Safari/537.36 WebAppManager webOS.TV-2022",
    PalmSystem: {
      deviceInfo: JSON.stringify({ modelName: "OLED55C2PSA", sdkVersion: "9.1.0" }),
    },
  });
  assert.equal(c2Renew.isWebOS, true);
  assert.equal(c2Renew.hardwareModelName, "OLED55C2PSA");
  assert.equal(c2Renew.hardwareModelYear, 2022);
  assert.equal(c2Renew.shippedWebosVersion, 22);
  assert.equal(c2Renew.webosVersion, 24);
  assert.equal(c2Renew.chromeMajor, 108);
  assert.equal(c2Renew.isWebosReNew, true);
  assert.equal(c2Renew.recommendedBundleTier, "modern");
  assert.equal(c2Renew.needsLegacyPolyfills, false);
  assert.equal(c2Renew.supportsModernEs, true);

  // Non-upgraded 2022 OLED55C2 still on stock webOS 22 (Chrome 87) -> NOT Re:New, legacy bundle
  const c2Stock = mod.detectWebosPlatform({
    userAgent:
      "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/87.0.4280.88 Safari/537.36 webOS.TV-2022",
    webOS: { deviceInfo: { modelName: "OLED55C2PUA", sdkVersion: "7.3.1" } },
  });
  assert.equal(c2Stock.isWebosReNew, false);
  assert.equal(c2Stock.webosVersion, 22);
  assert.equal(c2Stock.recommendedBundleTier, "legacy");
  assert.equal(c2Stock.needsLegacyPolyfills, true);

  // 2023 OLED65C3 upgraded to webOS 25 (Chrome 120) -> Re:New
  const c3Renew = mod.detectWebosPlatform({
    userAgent: "Mozilla/5.0 (Web0S; Linux/SmartTV) Chrome/120.0.6099.270 Safari/537.36",
    webOS: { deviceInfo: { modelName: "OLED65C3AUA", platformVersion: "25.0.0" } },
  });
  assert.equal(c3Renew.hardwareModelYear, 2023);
  assert.equal(c3Renew.shippedWebosVersion, 23);
  assert.equal(c3Renew.webosVersion, 25);
  assert.equal(c3Renew.isWebosReNew, true);
  assert.equal(c3Renew.recommendedBundleTier, "modern");

  // Non-webOS Tizen TV -> isWebOS: false, isWebosReNew: false
  const tizen = mod.detectWebosPlatform({
    userAgent: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 5.0) AppleWebKit/537.36 Chrome/63.0.3239.84 TV Safari/537.36",
  });
  assert.equal(tizen.isWebOS, false);
  assert.equal(tizen.isWebosReNew, false);
  assert.equal(tizen.webosVersion, 0);
});

// ============================================================================
// 2. Ambient Bias-Lighting
// ============================================================================
test("ambientBiasLighting: edge color math, tainted canvas fallback, DOM lifecycle, and CSS invariants", () => {
  const emitter = new FakeEventTarget();
  const cfg = {}; // undefined keys must fall back safely!
  const mod = loadEsmIntoChrome47(
    "mods/features/ambientBiasLighting.js",
    {
      configRead: (k) => cfg[k],
      configChangeEmitter: emitter,
    },
    [
      "computeEdgeColors",
      "buildAmbientGlowBackground",
      "buildAmbientStylesheet",
      "sampleAmbientFrame",
      "init",
      "destroy",
      "AMBIENT_ELEMENT_ID",
      "AMBIENT_STYLE_ID",
      "WARM_NEUTRAL_EDGE",
      "SAMPLE_WIDTH",
      "SAMPLE_HEIGHT",
    ]
  );

  // CSS invariants: zero inset, zero backdrop-filter, zero clamp(), zero flex gap
  const css = mod.buildAmbientStylesheet();
  const bg = mod.buildAmbientGlowBackground(
    {
      top: { r: 255, g: 0, b: 0 },
      bottom: { r: 0, g: 255, b: 0 },
      left: { r: 0, g: 0, b: 255 },
      right: { r: 255, g: 255, b: 0 },
    },
    0.5
  );
  for (const text of [css, bg]) {
    assert.ok(!/\binset\s*:/.test(text), "CSS must not use inset");
    assert.ok(!/backdrop-filter/i.test(text), "CSS must not use backdrop-filter");
    assert.ok(!/clamp\s*\(/i.test(text), "CSS must not use clamp()");
    assert.ok(!/\bgap\s*:/.test(text), "CSS must not use flex gap");
  }
  assert.match(bg, /radial-gradient/);

  // Edge color math on a 4x4 image where top=red, bottom=blue
  const w = 4, h = 4;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      if (y < 2) {
        rgba[idx] = 200; rgba[idx + 1] = 20; rgba[idx + 2] = 10; rgba[idx + 3] = 255;
      } else {
        rgba[idx] = 10; rgba[idx + 1] = 40; rgba[idx + 2] = 220; rgba[idx + 3] = 255;
      }
    }
  }
  const edges = mod.computeEdgeColors(rgba, w, h);
  assert.deepEqual({ ...edges.top }, { r: 200, g: 20, b: 10 });
  assert.deepEqual({ ...edges.bottom }, { r: 10, g: 40, b: 220 });
  assert.equal(edges.left.r, 105);
  assert.equal(edges.right.b, 115);

  // Full DOM lifecycle + tainted canvas SecurityError fallback
  const dom = createFakeDom();
  let intervalFn = null;
  let clearedId = null;
  const fakeVideo = { paused: false, ended: false, readyState: 4, currentSrc: "https://video/drm.mp4" };

  // Start disabled (undefined configRead -> default false)
  assert.equal(
    mod.init({
      document: dom.document,
      configRead: (k) => cfg[k],
      configChangeEmitter: emitter,
      setInterval: (fn) => { intervalFn = fn; return 42; },
      clearInterval: (id) => { clearedId = id; },
      getVideo: () => fakeVideo,
    }),
    true
  );
  assert.equal(dom.document.getElementById(mod.AMBIENT_ELEMENT_ID), null);

  // Enable via configChange + normal canvas sampling
  const sampleData = new Uint8ClampedArray(mod.SAMPLE_WIDTH * mod.SAMPLE_HEIGHT * 4);
  for (let i = 0; i < sampleData.length; i += 4) {
    sampleData[i] = 120; sampleData[i + 1] = 80; sampleData[i + 2] = 200; sampleData[i + 3] = 255;
  }
  let throwTaint = false;
  dom.document.setCanvasCtxFactory(() => ({
    drawImage() {},
    getImageData() {
      if (throwTaint) {
        const err = new Error("Tainted canvas");
        err.name = "SecurityError";
        throw err;
      }
      return { data: sampleData };
    },
  }));

  cfg.enableAmbientBiasLighting = true;
  emitter.emit("configChange", { detail: { key: "enableAmbientBiasLighting", value: true } });

  const glowEl = dom.document.getElementById(mod.AMBIENT_ELEMENT_ID);
  assert.ok(glowEl, "glow element mounted");
  assert.equal(glowEl.style.opacity, "0.45");
  assert.match(glowEl.style.backgroundImage, /rgba\(120,80,200,/);

  // Tainted canvas SecurityError -> warm neutral fallback without throwing
  throwTaint = true;
  const taintedRes = mod.sampleAmbientFrame();
  assert.equal(taintedRes.sampled, false);
  assert.equal(taintedRes.fallback, true);
  assert.deepEqual({ ...taintedRes.edges.top }, { ...mod.WARM_NEUTRAL_EDGE });
  assert.match(
    glowEl.style.backgroundImage,
    new RegExp(`rgba\\(${mod.WARM_NEUTRAL_EDGE.r},${mod.WARM_NEUTRAL_EDGE.g},${mod.WARM_NEUTRAL_EDGE.b},`)
  );

  // Paused video hides glow
  fakeVideo.paused = true;
  const pausedRes = mod.sampleAmbientFrame();
  assert.equal(pausedRes.paused, true);
  assert.equal(glowEl.style.opacity, "0");

  // Destroy cleans up DOM and timer
  assert.equal(mod.destroy(), true);
  assert.equal(clearedId, 42);
  assert.equal(dom.document.getElementById(mod.AMBIENT_ELEMENT_ID), null);
  assert.equal(dom.document.getElementById(mod.AMBIENT_STYLE_ID), null);
});

// ============================================================================
// 3. Android TV Upgrades (VP9 Red-Tint, Watch Next, Voice Search)
// ============================================================================
test("androidTvUpgrades: VP9 red-tint filter blocks VP9 only when H.264/AV1 fallback exists", () => {
  const mod = loadEsmIntoChrome47(
    "mods/features/androidTvUpgrades.js",
    { configRead: () => undefined, configChangeEmitter: new FakeEventTarget() },
    ["installVp9RedTintFix", "uninstallVp9RedTintFix", "isVp9MimeType"]
  );

  assert.equal(mod.isVp9MimeType('video/webm; codecs="vp09.02.10.10.01.09.16.09.01"'), true);
  assert.equal(mod.isVp9MimeType('video/webm; codecs="vp9"'), true);
  assert.equal(mod.isVp9MimeType('video/mp4; codecs="avc1.640028"'), false);

  // Case A: H.264 is supported -> VP9 should be blocked
  const nativeWithAvc = (type) => /avc1|vp0?9/i.test(type);
  const winWithAvc = {
    MediaSource: { isTypeSupported: nativeWithAvc },
    HTMLMediaElement: {
      prototype: {
        canPlayType(type) {
          return /avc1|vp0?9/i.test(type) ? "probably" : "";
        },
      },
    },
  };
  assert.equal(mod.installVp9RedTintFix(winWithAvc), true);
  assert.equal(winWithAvc.MediaSource.isTypeSupported('video/webm; codecs="vp09.02.10.10"'), false);
  assert.equal(winWithAvc.MediaSource.isTypeSupported('video/webm; codecs="vp9"'), false);
  assert.equal(winWithAvc.MediaSource.isTypeSupported('video/mp4; codecs="avc1.640028"'), true);
  assert.equal(winWithAvc.HTMLMediaElement.prototype.canPlayType('video/webm; codecs="vp9"'), "");
  assert.equal(winWithAvc.HTMLMediaElement.prototype.canPlayType('video/mp4; codecs="avc1.640028"'), "probably");

  // Uninstall restores native functions
  assert.equal(mod.uninstallVp9RedTintFix(winWithAvc), true);
  assert.equal(winWithAvc.MediaSource.isTypeSupported('video/webm; codecs="vp9"'), true);

  // Case B: NO alternative codec (VP9 only) -> must NOT block VP9!
  const winVp9Only = {
    MediaSource: { isTypeSupported: (type) => /vp0?9/i.test(type) },
    HTMLMediaElement: {
      prototype: {
        canPlayType(type) {
          return /vp0?9/i.test(type) ? "probably" : "";
        },
      },
    },
  };
  assert.equal(mod.installVp9RedTintFix(winVp9Only), true);
  assert.equal(winVp9Only.MediaSource.isTypeSupported('video/webm; codecs="vp09.02.10.10"'), true);
  assert.equal(winVp9Only.HTMLMediaElement.prototype.canPlayType('video/webm; codecs="vp9"'), "probably");
});

test("androidTvUpgrades: Watch Next throttling (5%-92% update, >=92% remove) and Voice Search bridge", () => {
  const emitter = new FakeEventTarget();
  const cfg = { enableAndroidVp9RedTintFix: true }; // watchNext & voiceSearch left undefined -> default true!
  const mod = loadEsmIntoChrome47(
    "mods/features/androidTvUpgrades.js",
    { configRead: (k) => cfg[k], configChangeEmitter: emitter },
    [
      "init",
      "destroy",
      "evaluateWatchNextAction",
      "reportWatchNextProgress",
      "handleVoiceSearchQuery",
      "VOICE_TOAST_ID",
    ]
  );

  // Pure threshold checks
  assert.equal(mod.evaluateWatchNextAction({ videoId: "dQw4w9WgXcQ", currentTime: 4, duration: 100 }), "skip");
  assert.equal(mod.evaluateWatchNextAction({ videoId: "dQw4w9WgXcQ", currentTime: 5, duration: 100 }), "update");
  assert.equal(mod.evaluateWatchNextAction({ videoId: "dQw4w9WgXcQ", currentTime: 91, duration: 100 }), "update");
  assert.equal(mod.evaluateWatchNextAction({ videoId: "dQw4w9WgXcQ", currentTime: 92, duration: 100 }), "remove");
  assert.equal(mod.evaluateWatchNextAction({ videoId: "dQw4w9WgXcQ", currentTime: 10, duration: 100, ended: true }), "remove");

  // Full integration with mocked AxoTubeAndroid bridge
  const calls = { updates: [], removes: [], toasts: [] };
  const dom = createFakeDom();
  const winTarget = new FakeEventTarget();
  let nowMs = 100000;
  const fakeWin = {
    location: { hash: "#/watch?v=dQw4w9WgXcQ", search: "" },
    MediaSource: { isTypeSupported: (t) => /avc1|vp9/i.test(t) },
    AxoTubeAndroid: {
      updateWatchNext(id, title, ch, poster, pos, dur) {
        calls.updates.push({ id, title, ch, poster, pos, dur });
      },
      removeWatchNext(id) {
        calls.removes.push(id);
      },
      setVp9RedTintFixEnabled() {},
      setWatchNextEnabled() {},
      setVoiceSearchEnabled() {},
      consumePendingVoiceQuery() {
        return "";
      },
    },
    addEventListener: (t, fn) => winTarget.addEventListener(t, fn),
    removeEventListener: (t, fn) => winTarget.removeEventListener(t, fn),
  };

  assert.equal(
    mod.init({
      window: fakeWin,
      document: dom.document,
      navigator: { userAgent: "Android TV" },
      configRead: (k) => cfg[k],
      configChangeEmitter: emitter,
      setInterval: () => 99,
      clearInterval: () => {},
      setTimeout: () => 100,
      clearTimeout: () => {},
      now: () => nowMs,
      showToast: (title, msg) => calls.toasts.push({ title, msg }),
    }),
    true
  );

  // First update at 20% -> dispatched
  const r1 = mod.reportWatchNextProgress({
    videoId: "dQw4w9WgXcQ",
    title: "Never Gonna Give You Up",
    channel: "Rick Astley",
    currentTime: 40,
    duration: 200,
  });
  assert.equal(r1.dispatched, true);
  assert.equal(calls.updates.length, 1);
  assert.equal(calls.updates[0].pos, 40000);
  assert.equal(calls.updates[0].dur, 200000);

  // Second update 5s later -> throttled
  nowMs += 5000;
  const r2 = mod.reportWatchNextProgress({
    videoId: "dQw4w9WgXcQ",
    title: "Never Gonna Give You Up",
    currentTime: 45,
    duration: 200,
  });
  assert.equal(r2.dispatched, false);
  assert.equal(r2.throttled, true);
  assert.equal(calls.updates.length, 1);

  // Forced update on pause -> dispatched immediately
  const r3 = mod.reportWatchNextProgress({
    videoId: "dQw4w9WgXcQ",
    title: "Never Gonna Give You Up",
    currentTime: 50,
    duration: 200,
    force: true,
  });
  assert.equal(r3.dispatched, true);
  assert.equal(calls.updates.length, 2);

  // >= 92% completion -> removeWatchNext
  nowMs += 20000;
  const r4 = mod.reportWatchNextProgress({
    videoId: "dQw4w9WgXcQ",
    title: "Never Gonna Give You Up",
    currentTime: 185,
    duration: 200,
  });
  assert.equal(r4.action, "remove");
  assert.equal(r4.dispatched, true);
  assert.deepEqual(calls.removes, ["dQw4w9WgXcQ"]);

  // Voice Search Bridge: window.__axotubeVoiceSearch
  assert.equal(typeof fakeWin.__axotubeVoiceSearch, "function");
  const vRes = fakeWin.__axotubeVoiceSearch("lo-fi beats & chill\n2026");
  assert.equal(vRes.query, "lo-fi beats & chill 2026");
  assert.equal(fakeWin.location.hash, "#/search?q=" + encodeURIComponent("lo-fi beats & chill 2026"));
  assert.equal(calls.toasts.length, 1);
  assert.equal(calls.toasts[0].msg, "Voice search: lo-fi beats & chill 2026");

  // Empty query is ignored safely
  assert.equal(fakeWin.__axotubeVoiceSearch("   \n\t "), false);

  // Destroy cleans up __axotubeVoiceSearch and restores MediaSource
  assert.equal(mod.destroy(), true);
  assert.equal(fakeWin.__axotubeVoiceSearch, undefined);
});

// ============================================================================
// 4. Static Verification of Android Java Files, Manifest & JS ES5 Invariants
// ============================================================================
test("Android Java files: valid package, imports, balanced braces, API 26+ guards, and bridge hooks", () => {
  const javaDir = path.join(ROOT, "android/app/src/main/java/org/axotube/tv");
  const files = ["WatchNextPublisher.java", "VoiceSearchBridge.java", "MainActivity.java"];

  for (const name of files) {
    const src = fs.readFileSync(path.join(javaDir, name), "utf8");
    assert.match(src, /^package org\.axotube\.tv;/m, `${name}: valid package declaration`);
    assert.ok(!/import androidx\./.test(src), `${name}: must not depend on AndroidX`);
    assertBalancedBraces(src, name);
  }

  const watchNextSrc = fs.readFileSync(path.join(javaDir, "WatchNextPublisher.java"), "utf8");
  assert.match(watchNextSrc, /Build\.VERSION\.SDK_INT < Build\.VERSION_CODES\.O/);
  assert.match(watchNextSrc, /content:\/\/android\.media\.tv\/watch_next_program/);
  assert.match(watchNextSrc, /WATCH_NEXT_TYPE_CONTINUE/);
  assert.match(watchNextSrc, /https:\/\/www\.youtube\.com\/tv#\/watch\?v=/);
  assert.match(watchNextSrc, /last_playback_position_millis/);
  assert.match(watchNextSrc, /duration_millis/);

  const voiceSrc = fs.readFileSync(path.join(javaDir, "VoiceSearchBridge.java"), "utf8");
  assert.match(voiceSrc, /RecognizerIntent\.EXTRA_RESULTS/);
  assert.match(voiceSrc, /SearchManager\.QUERY/);
  assert.match(voiceSrc, /Intent\.ACTION_SEARCH/);
  assert.match(voiceSrc, /window\.__axotubeVoiceSearch/);
  assert.match(voiceSrc, /escapeJsonString/);

  const mainSrc = fs.readFileSync(path.join(javaDir, "MainActivity.java"), "utf8");
  assert.match(mainSrc, /addJavascriptInterface\(bridge,\s*"AndroidBridge"\)/);
  assert.match(mainSrc, /addJavascriptInterface\(bridge,\s*"AxoTubeAndroid"\)/);
  assert.match(mainSrc, /enableAndroidVp9RedTintFix/);
  assert.match(mainSrc, /enableAndroidWatchNext/);
  assert.match(mainSrc, /enableAndroidVoiceSearch/);
  assert.match(mainSrc, /public boolean updateWatchNext\(/);
  assert.match(mainSrc, /public boolean removeWatchNext\(/);
  assert.match(mainSrc, /VoiceSearchBridge\.extractVoiceQuery/);

  const manifestSrc = fs.readFileSync(path.join(ROOT, "android/app/src/main/AndroidManifest.xml"), "utf8");
  assert.match(manifestSrc, /android\.intent\.action\.SEARCH/);
});

test("Batch 4B JS modules enforce ES5 & Chromium 47+ invariants", () => {
  const jsFiles = [
    "mods/features/ambientBiasLighting.js",
    "mods/features/androidTvUpgrades.js",
    "mods/shared/webosRenewDetection.js",
  ];
  for (const rel of jsFiles) {
    const raw = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const src = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.ok(!/\bconst\s+/.test(src), `${rel}: no const`);
    assert.ok(!/\blet\s+/.test(src), `${rel}: no let`);
    assert.ok(!/=>/.test(src), `${rel}: no arrow functions`);
    assert.ok(!/`/.test(src), `${rel}: no template literals`);
    assert.ok(!/\binset\s*:/.test(src), `${rel}: no CSS inset`);
    assert.ok(!/backdrop-filter/i.test(src), `${rel}: no backdrop-filter`);
    assert.ok(!/clamp\s*\(/i.test(src), `${rel}: no CSS clamp()`);
  }
});
