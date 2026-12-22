// Unit tests for Pass 1 Track 2 (TV Performance, Memory-Aware Preloading,
// DOM/Decoder Leak Fixes, CSS & Idle Companion Polling).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("./support/chrome47.cjs");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");

function loadEs5Module(relPath, globals, exportNames) {
  const source = fs
    .readFileSync(path.join(ROOT, relPath), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  const ctx = chrome47.createContext(globals || {});
  const exportsTrailer =
    "\n;" +
    (exportNames || [])
      .map((name) => `globalThis.${name} = typeof ${name} !== "undefined" ? ${name} : undefined;`)
      .join("\n");
  vm.runInContext(source + exportsTrailer, ctx, { filename: relPath });
  return ctx;
}

function readSource(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

// ============================================================
// 1. Memory-Aware Device Budget (mods/core/deviceBudget.js)
// ============================================================

test("deviceBudget: older webOS UA fallback classification (Chrome < 68 lean, < 87 balanced)", () => {
  const m = loadEs5Module(
    "mods/core/deviceBudget.js",
    { configRead: () => true },
    ["classifyDeviceBudget"]
  );

  const webos53 = m.classifyDeviceBudget({
    userAgent: "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/53.0.2785.34 Safari/537.36",
  });
  assert.equal(webos53.tier, 0);
  assert.equal(webos53.name, "lean");

  const webos79 = m.classifyDeviceBudget({
    userAgent: "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/79.0.3945.79 Safari/537.36",
  });
  assert.equal(webos79.tier, 1);
  assert.equal(webos79.name, "balanced");

  const webos94 = m.classifyDeviceBudget({
    userAgent: "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/94.0.4606.81 Safari/537.36",
  });
  assert.equal(webos94.tier, 2);
  assert.equal(webos94.name, "full");
});

test("deviceBudget: getMemoryHeadroom & canPreloadExtraRows enforce memory, mode, and tier gates", () => {
  const cfg = {
    enableDeviceBudget: true,
    enableLowMemoryMode: false,
    performanceMode: "normal",
    enablePerformanceMode: false,
  };
  const m = loadEs5Module(
    "mods/core/deviceBudget.js",
    { configRead: (k) => cfg[k] },
    ["getMemoryHeadroom", "canPreloadExtraRows", "resetDeviceBudgetCache"]
  );

  // Full device with healthy heap headroom -> allowed
  const ok = m.getMemoryHeadroom({
    deviceMemory: 4,
    usedJSHeapSize: 100 * 1048576,
    jsHeapSizeLimit: 512 * 1048576,
    userAgent: "Mozilla/5.0 Chrome/110.0.0.0",
  });
  assert.equal(ok.ok, true);
  assert.equal(m.canPreloadExtraRows({
    deviceMemory: 4,
    usedJSHeapSize: 100 * 1048576,
    jsHeapSizeLimit: 512 * 1048576,
    userAgent: "Mozilla/5.0 Chrome/110.0.0.0",
  }), true);

  // Heap pressure >= 0.72 -> blocked
  assert.equal(m.canPreloadExtraRows({
    deviceMemory: 4,
    usedJSHeapSize: 400 * 1048576,
    jsHeapSizeLimit: 512 * 1048576,
    userAgent: "Mozilla/5.0 Chrome/110.0.0.0",
  }), false);

  // Low deviceMemory (<= 2) -> blocked
  assert.equal(m.canPreloadExtraRows({
    deviceMemory: 2,
    usedJSHeapSize: 50 * 1048576,
    jsHeapSizeLimit: 512 * 1048576,
    userAgent: "Mozilla/5.0 Chrome/110.0.0.0",
  }), false);

  // enableLowMemoryMode = true -> blocked
  cfg.enableLowMemoryMode = true;
  assert.equal(m.canPreloadExtraRows({
    deviceMemory: 8,
    usedJSHeapSize: 10 * 1048576,
    jsHeapSizeLimit: 1024 * 1048576,
    userAgent: "Mozilla/5.0 Chrome/110.0.0.0",
  }), false);
  cfg.enableLowMemoryMode = false;

  // performanceMode = "ultra" / "balanced" -> blocked
  cfg.performanceMode = "ultra";
  assert.equal(m.canPreloadExtraRows({
    deviceMemory: 8,
    userAgent: "Mozilla/5.0 Chrome/110.0.0.0",
  }), false);
  cfg.performanceMode = "balanced";
  assert.equal(m.canPreloadExtraRows({
    deviceMemory: 8,
    userAgent: "Mozilla/5.0 Chrome/110.0.0.0",
  }), false);
});

// ============================================================
// 2. Continuation Prefetch & 15-Min Bot-Check Circuit Breaker
// ============================================================

test("continuationPrefetch: computeAutoloadThreshold scales 1 -> 4 with headroom", () => {
  const cfg = { prefetchContinuations: true };
  let headroom = true;
  const m = loadEs5Module(
    "mods/features/continuationPrefetch.js",
    {
      configRead: (k) => cfg[k],
      canPreloadExtraRows: () => headroom,
      isWatchPage: () => false,
      scheduleTimeout: () => () => {},
      configChangeEmitter: null,
    },
    [
      "computeAutoloadThreshold",
      "DEFAULT_AUTOLOAD_THRESHOLD",
      "PRELOAD_AUTOLOAD_THRESHOLD",
      "BOT_CHECK_COOLDOWN_MS",
      "isBotCheckResponse",
      "tripBotCheckCircuitBreaker",
      "isBotCheckCircuitOpen",
      "resetBotCheckCircuitBreaker",
    ]
  );

  assert.equal(m.DEFAULT_AUTOLOAD_THRESHOLD, 1);
  assert.equal(m.PRELOAD_AUTOLOAD_THRESHOLD, 4);
  assert.equal(m.BOT_CHECK_COOLDOWN_MS, 900000);
  assert.equal(m.computeAutoloadThreshold(), 4);

  headroom = false;
  assert.equal(m.computeAutoloadThreshold(), 1);

  headroom = true;
  cfg.prefetchContinuations = false;
  assert.equal(m.computeAutoloadThreshold(), 1);
});

test("continuationPrefetch & focusPrefetch: shared 900s bot-check circuit breaker", () => {
  let now = 1000;
  const cp = loadEs5Module(
    "mods/features/continuationPrefetch.js",
    {
      configRead: () => true,
      canPreloadExtraRows: () => true,
      performance: { now: () => now },
      scheduleTimeout: () => () => {},
      configChangeEmitter: null,
    },
    [
      "isBotCheckResponse",
      "tripBotCheckCircuitBreaker",
      "isBotCheckCircuitOpen",
      "resetBotCheckCircuitBreaker",
    ]
  );

  assert.equal(cp.isBotCheckResponse('{"playabilityStatus":{"status":"LOGIN_REQUIRED"}}'), true);
  assert.equal(cp.isBotCheckResponse('{"reason":"Sign in to confirm you’re not a bot"}'), true);
  assert.equal(cp.isBotCheckResponse('{"contents":[]}'), false);

  assert.equal(cp.isBotCheckCircuitOpen(), false);
  cp.tripBotCheckCircuitBreaker("LOGIN_REQUIRED");
  assert.equal(cp.isBotCheckCircuitOpen(), true);

  // Just before 900s -> still open
  now += 899999;
  assert.equal(cp.isBotCheckCircuitOpen(), true);

  // At 900s -> closed
  now += 1;
  assert.equal(cp.isBotCheckCircuitOpen(), false);

  cp.tripBotCheckCircuitBreaker("bot-check");
  assert.equal(cp.isBotCheckCircuitOpen(), true);
  cp.resetBotCheckCircuitBreaker();
  assert.equal(cp.isBotCheckCircuitOpen(), false);

  // focusPrefetch honors shared circuit breaker
  const focusSrc = readSource("mods/features/focusPrefetch.js");
  assert.ok(focusSrc.includes("isBotCheckCircuitOpen"), "focusPrefetch must consult shared bot-check circuit breaker");
});

// ============================================================
// 3. DOM & Hardware Decoder Leak Fixes
// ============================================================

test("detachedMediaGuard: releases detached media decoders and nulls ring-buffer slot", () => {
  const m = loadEs5Module(
    "mods/features/detachedMediaGuard.js",
    {
      configRead: () => true,
      scheduleTimeout: () => () => {},
      configChangeEmitter: null,
    },
    ["recordMediaElement", "sweepDetachedMedia"]
  );

  let paused = false;
  let loaded = false;
  let removedSrc = false;
  let removedChildren = 0;
  const sourceChild = {
    parentNode: null,
    removeChild() {},
  };
  const el = {
    tagName: "VIDEO",
    isConnected: false,
    src: "blob:https://www.youtube.com/123",
    srcObject: { tracks: [] },
    pause() { paused = true; },
    removeAttribute(attr) { if (attr === "src") removedSrc = true; },
    load() { loaded = true; },
    querySelectorAll(sel) {
      return sel === "source" ? [sourceChild] : [];
    },
    removeChild(child) {
      if (child === sourceChild) removedChildren += 1;
    },
  };
  sourceChild.parentNode = el;

  m.recordMediaElement(el);
  m.sweepDetachedMedia();

  assert.equal(paused, true);
  assert.equal(removedSrc, true);
  assert.equal(el.src, "");
  assert.equal(el.srcObject, null);
  assert.equal(removedChildren, 1);
  assert.equal(loaded, true);

  const src = readSource("mods/features/detachedMediaGuard.js");
  assert.ok(src.includes("mediaSeen[i] = null"), "detachedMediaGuard must null out ring-buffer slot on sweep");
});

test("domBus: removes attributeOldValue and caches isPureFocusClassBatch per batch", () => {
  const src = readSource("mods/shared/domBus.js");
  assert.equal(src.includes("attributeOldValue: true"), false, "ROOT_CFG must not capture attributeOldValue");
  assert.ok(src.includes("b.pf"), "domBus must cache pure-focus result per batch");
});

test("sessionStability: releases image textures before detach, allows Watch trim, dedupes isProtectedNode", () => {
  const src = readSource("mods/features/sessionStability.js");
  assert.ok(src.includes("releaseShelfMediaTextures"), "sessionStability must clear shelf img.src/backgroundImage before detach");
  assert.ok(src.includes("protectedFlags"), "sessionStability must cache isProtectedNode per shelf");
  assert.equal(
    /if\s*\(\s*watchActive\s*\)\s*return\b/.test(src),
    false,
    "sessionStability must allow safe off-screen shelf trimming during Watch"
  );
});

test("hideWatchedVideos: scopes dimmer observer to mutated subtrees and removes dead duplicate block", () => {
  const src = readSource("mods/features/hideWatchedVideos.js");
  const unsubMatches = src.match(/if\s*\(\s*typeof dimmerBodyClassUnsub === "function"\s*\)/g) || [];
  assert.equal(unsubMatches.length, 2, "only the disable and destroy dimmerBodyClassUnsub guards should remain");
  assert.ok(src.includes("addedNodes"), "dimmerObserver should scope scans to mutated subtrees");
});

test("scrollBoost: caches hasBlockingUi with 250ms TTL and guards idle drain loop", () => {
  let now = 0;
  let queryCount = 0;
  const fakeDoc = {
    querySelector() {
      queryCount += 1;
      return null;
    },
  };
  const m = loadEs5Module(
    "mods/features/scrollBoost.js",
    {
      configRead: () => "1",
      scheduleTimeout: () => () => {},
      scheduleInterval: () => () => {},
      configChangeEmitter: null,
      document: fakeDoc,
    },
    ["hasBlockingUi", "invalidateBlockingUiCache"]
  );

  assert.equal(m.hasBlockingUi(fakeDoc, () => now), false);
  const firstQueries = queryCount;
  assert.ok(firstQueries > 0);

  // Within 250ms TTL -> cached (no extra querySelector calls)
  now = 100;
  assert.equal(m.hasBlockingUi(fakeDoc, () => now), false);
  assert.equal(queryCount, firstQueries);

  // After TTL expires -> re-queries
  now = 260;
  assert.equal(m.hasBlockingUi(fakeDoc, () => now), false);
  assert.ok(queryCount > firstQueries);

  const afterTtl = queryCount;
  m.invalidateBlockingUiCache();
  assert.equal(m.hasBlockingUi(fakeDoc, () => now), false);
  assert.ok(queryCount > afterTtl);

  const src = readSource("mods/features/scrollBoost.js");
  assert.ok(src.includes("state.queue.length > 0"), "scrollBoost must not spin drain loop when queue is empty");
});

test("styleManager: caches getPageNonce per document", () => {
  let queryCount = 0;
  const doc = {
    querySelector() {
      queryCount += 1;
      return { nonce: "abc123", getAttribute: () => "abc123" };
    },
  };
  const m = loadEs5Module(
    "mods/shared/styleManager.js",
    { document: doc },
    ["getPageNonce", "resetNonceCache"]
  );

  assert.equal(m.getPageNonce(doc), "abc123");
  assert.equal(m.getPageNonce(doc), "abc123");
  assert.equal(queryCount, 1);

  m.resetNonceCache();
  assert.equal(m.getPageNonce(doc), "abc123");
  assert.equal(queryCount, 2);
});

test("liveChat: computes isNearBottom once per batch instead of per message", () => {
  const src = fs.readFileSync(path.join(ROOT, "mods/features/liveChat.js"), "utf8");
  assert.ok(src.includes("var stick = batched ? false : isNearBottom(messagesEl);"), "appendMessage must skip isNearBottom during batched inserts");
  assert.ok(src.includes("var stick = isNearBottom(messagesEl);"), "batched flush must compute isNearBottom once per batch");
});

test("ui.css & theme.js: no filter re-enable in ultra, shadow suppression, html state mirroring, no forbidden CSS", () => {
  const css = readSource("mods/ui/ui.css");
  assert.ok(css.includes("html.axotube-perf-ultra"), "ui.css must target html.axotube-perf-ultra");
  assert.equal(/\.axotube-perf-ultra[^{]*\{[^}]*brightness\(/.test(css), false, "ultra must not re-enable filter: brightness()");
  assert.equal(/backdrop-filter\s*:\s*(?!none\b)/i.test(css), false, "ui.css must not contain active backdrop-filter");
  assert.equal(/\binset\s*:/.test(css), false, "ui.css must not contain unsupported inset");
  assert.equal(/\bclamp\s*\(/.test(css), false, "ui.css must not contain unsupported clamp()");

  const themeSrc = readSource("mods/ui/theme.js");
  assert.ok(themeSrc.includes("syncHtmlStateClasses"), "theme.js must mirror state classes onto documentElement");
});

// ============================================================
// 4. Smart HQ Thumbnails
// ============================================================

test("hqThumbnails & focusObserver: preserve _live, skip A/B hosts, cap tier on low/ultra, guard mutation type", () => {
  const hqSrc = readSource("mods/features/hqThumbnails.js");
  assert.ok(hqSrc.includes("RE_AB_YTIMG_HOST"), "hqThumbnails must skip A/B test hosts");
  assert.ok(hqSrc.includes("RE_LIVE_THUMB"), "hqThumbnails must preserve _live suffixes");

  const obsSrc = readSource("mods/features/hqThumbnailsFocusObserver.js");
  assert.ok(obsSrc.includes("AB_YTIMG_HOST_RE"), "hqThumbnailsFocusObserver must skip A/B test hosts");
  assert.ok(obsSrc.includes("applyLiveSuffix"), "hqThumbnailsFocusObserver must preserve _live suffixes");

  const m = loadEs5Module(
    "mods/features/hqThumbnailsFocusObserver.js",
    {
      configRead: () => "max",
      resolveThumbnailQuality: (v) => v || "default",
      getDeviceBudget: () => ({ tier: 0, name: "lean" }),
      getPerformanceMode: () => "normal",
    },
    ["isYtimgThumbnailUrl", "hasLiveSuffix", "applyLiveSuffix", "currentPreference"]
  );

  assert.equal(m.isYtimgThumbnailUrl("https://i.ytimg.com/vi/abc12345678/hqdefault.jpg"), true);
  assert.equal(m.isYtimgThumbnailUrl("https://i1.ytimg.com/vi/abc12345678/hqdefault.jpg"), false);
  assert.equal(m.isYtimgThumbnailUrl("https://i2.ytimg.com/vi/abc12345678/hqdefault.jpg"), false);
  assert.equal(m.hasLiveSuffix("https://i.ytimg.com/vi/abc12345678/hqdefault_live.jpg"), true);
  assert.equal(
    m.applyLiveSuffix("https://i.ytimg.com/vi/abc12345678/sddefault.jpg", true),
    "https://i.ytimg.com/vi/abc12345678/sddefault_live.jpg"
  );
  // Device budget tier 0 caps max -> hq
  assert.equal(m.currentPreference(), "hq");
});

// ============================================================
// 5. Calm Idle Port 8090 Companion Polling
// ============================================================

test("standaloneDiagnostics: 60s healthy DNS polling and 10s fast retry when degraded", async () => {
  const scheduled = [];
  let payload = { degraded: false, status: "ok" };
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => payload,
  });

  const m = loadEs5Module(
    "mods/features/standaloneDiagnostics.js",
    {
      configRead: () => "none",
      scheduleInterval: (fn, ms) => {
        const entry = { fn, ms, cancelled: false };
        scheduled.push(entry);
        return () => { entry.cancelled = true; };
      },
      scheduleTimeout: (fn, ms) => {
        const entry = { fn, ms, cancelled: false };
        scheduled.push(entry);
        return () => { entry.cancelled = true; };
      },
      fetch: fakeFetch,
      window: { addEventListener() {}, removeEventListener() {} },
    },
    [
      "DNS_STATUS_POLL_MS",
      "DNS_STATUS_DEGRADED_POLL_MS",
      "initStandaloneDiagnostics",
      "destroyStandaloneDiagnostics",
      "getDnsPollState",
    ]
  );

  assert.equal(m.DNS_STATUS_POLL_MS, 60000);
  assert.equal(m.DNS_STATUS_DEGRADED_POLL_MS, 10000);

  m.initStandaloneDiagnostics({ fetch: fakeFetch, window: { addEventListener() {}, removeEventListener() {} } });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(scheduled.length, 1);
  assert.equal(m.getDnsPollState().lastDelayMs, 60000);

  // Switch to degraded -> online/wake re-check backs down to 10s fast retry
  payload = { degraded: true, fallbackActive: true };
  m.destroyStandaloneDiagnostics();
  m.initStandaloneDiagnostics({ fetch: fakeFetch, window: { addEventListener() {}, removeEventListener() {} } });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(m.getDnsPollState().lastDelayMs, 10000);

  m.destroyStandaloneDiagnostics();
});

test("webConfig: adaptive idle backoff ramps gently up to 15s and snaps back on activity", () => {
  const scheduled = [];
  const m = loadEs5Module(
    "mods/features/webConfig.js",
    {
      getServiceUrl: () => "http://127.0.0.1:8090",
      nativeHost: () => null,
      isWebOS: () => false,
      hasNativeResolver: () => false,
      dispatchNativeCommandWhenReady: () => Promise.resolve(false),
      configRead: () => undefined,
      configWrite: () => true,
      configSnapshot: () => ({}),
      nativeJSONStringify: JSON.stringify,
      configChangeEmitter: null,
      fetchWithTimeout: () => Promise.resolve({ ok: true, json: () => Promise.resolve(null) }),
      setPairingInfo: () => {},
      pairingInfoAge: () => 0,
      getCurrentTime: () => 0,
      getDuration: () => 0,
      seekTo: () => true,
      isLocalMediaOverlayActive: () => false,
      scheduleTimeout: (fn, ms) => {
        const entry = { fn, ms, cancelled: false };
        scheduled.push(entry);
        return () => { entry.cancelled = true; };
      },
      window: { addEventListener() {}, removeEventListener() {} },
      location: { hash: "#/" },
      document: { querySelector: () => null, title: "" },
    },
    ["initWebConfig", "destroyWebConfig", "getWebConfigPollState", "noteCompanionActivity"]
  );

  m.initWebConfig();
  assert.equal(m.getWebConfigPollState().nextDelayMs, 5000);

  // Simulate consecutive idle polls
  const delays = [];
  for (let i = 0; i < 6; i++) {
    const last = scheduled[scheduled.length - 1];
    last.fn();
    delays.push(m.getWebConfigPollState().nextDelayMs);
  }
  assert.deepEqual(delays, [7500, 10000, 12500, 15000, 15000, 15000]);

  // Activity snaps backoff back to 5000ms immediately
  m.noteCompanionActivity();
  assert.equal(m.getWebConfigPollState().idlePolls, 0);
  assert.equal(m.getWebConfigPollState().nextDelayMs, 5000);

  m.destroyWebConfig();
});
