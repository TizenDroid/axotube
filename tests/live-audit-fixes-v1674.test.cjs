"use strict";
// Unit tests for all 6 live AxoTube v1.67.4 audit fixes:
//   1. Hot-Init for Boot-Skipped Modules (mods/core/featureRegistry.js)
//   2. Smart Resolution Clamp Warning (mods/features/preferredVideoQuality.js, mods/ui/settings/sections.js)
//   3. /axotube/config & /config 302 Redirect on Port 8081 (service/proxy.js)
//   4. Timedtext Response Cache + 429 Backoff (service/proxy.js, mods/features/autoSubtitles.js)
//   5. SponsorBlock videoDuration fallback on 0-segment videos (mods/features/sponsorblock/controller.js)
//   6. Live Throughput (getBandwidthEstimate) + Playback Telemetry in Diagnostics
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const vm = require("node:vm");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST, blankSyntax } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function stripModuleSyntax(src) {
  return src
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
}

// ── 1. Hot-Init for Boot-Skipped Modules ─────────────────────────────────────

function loadFeatureRegistry(winOverrides) {
  const src = stripModuleSyntax(
    read("mods/core/runtimeState.js") +
      "\n;exposeDebugHandle(window);\n" +
      read("mods/core/featureRegistry.js"),
  );
  const win = Object.assign({}, winOverrides || {});
  const ctx = vm.createContext({
    window: win,
    performance: { now: () => Date.now() },
    Date,
    Math,
    Array,
    Object,
    String,
    Number,
    Error,
    console,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(
    src +
      "\n;globalThis.__reg = { registerFeature, bootFeatures, destroyFeature, getFeatureMetrics, getFeatureBootSummary, resetFeatureRegistry };",
    ctx,
    { filename: "featureRegistry.js" },
  );
  return { reg: ctx.__reg, window: win };
}

function createEmitter(state) {
  const listeners = [];
  return {
    listeners,
    addEventListener(type, fn) {
      if (type === "configChange") listeners.push(fn);
    },
    removeEventListener(type, fn) {
      if (type !== "configChange") return;
      const idx = listeners.indexOf(fn);
      if (idx !== -1) listeners.splice(idx, 1);
    },
    emit(key, value) {
      state[key] = value;
      listeners.slice().forEach((fn) => fn({ detail: { key, value } }));
    },
  };
}

test("1a. FeatureRegistry hot-inits boot-skipped module on configChange without double-initing and updates bootMetrics", () => {
  const { reg, window: win } = loadFeatureRegistry();
  const state = { enableChapterStrip: false, otherSetting: false };
  const emitter = createEmitter(state);

  let inits = 0;
  let destroys = 0;
  reg.registerFeature({
    id: "chapterStrip",
    stage: "player",
    enabledWhen: "enableChapterStrip",
    init: () => {
      inits += 1;
    },
    destroy: () => {
      destroys += 1;
    },
  });

  reg.bootFeatures({
    configRead: (k) => state[k],
    configChangeEmitter: emitter,
  });

  assert.equal(inits, 0);
  let metric = reg.getFeatureMetrics().find((m) => m.id === "chapterStrip");
  assert.equal(metric.status, "skipped");
  assert.equal(win.__AXOTUBE__.bootMetrics.find((m) => m.id === "chapterStrip").status, "skipped");

  // Enable at runtime -> lazily hot-inits once and updates bootMetrics
  emitter.emit("enableChapterStrip", true);
  assert.equal(inits, 1);
  metric = reg.getFeatureMetrics().find((m) => m.id === "chapterStrip");
  assert.equal(metric.status, "ok");
  assert.equal(metric.error, null);
  assert.equal(typeof metric.durationMs, "number");
  assert.equal(win.__AXOTUBE__.bootMetrics.find((m) => m.id === "chapterStrip").status, "ok");

  // Unrelated config change -> does NOT double-init
  emitter.emit("otherSetting", true);
  assert.equal(inits, 1);

  // Disable -> safely destroys and returns to skipped
  emitter.emit("enableChapterStrip", false);
  assert.equal(destroys, 1);
  assert.equal(reg.getFeatureMetrics().find((m) => m.id === "chapterStrip").status, "skipped");

  // Re-enable -> hot-inits again cleanly
  emitter.emit("enableChapterStrip", true);
  assert.equal(inits, 2);
  assert.equal(reg.getFeatureMetrics().find((m) => m.id === "chapterStrip").status, "ok");

  // Reset cleans up configChange listener
  assert.equal(emitter.listeners.length, 1);
  reg.resetFeatureRegistry();
  assert.equal(emitter.listeners.length, 0);
});

test("1b. FeatureRegistry hot-init still respects safeMode, requiresCapability, and prevents idle double-init", () => {
  const { reg } = loadFeatureRegistry();
  const state = { enableBlocked: false, enableIdleFeat: false, enableCapGated: false };
  const emitter = createEmitter(state);
  const idleCallbacks = [];

  let blockedInits = 0;
  let idleInits = 0;
  let capInits = 0;

  reg.registerFeature({
    id: "nonEssential",
    stage: "player",
    enabledWhen: "enableBlocked",
    init: () => {
      blockedInits += 1;
    },
  });
  reg.registerFeature({
    id: "capGated",
    stage: "boot",
    requiresCapability: "hasNativeUpdater",
    safeModeEssential: true,
    enabledWhen: "enableCapGated",
    init: () => {
      capInits += 1;
    },
  });
  reg.registerFeature({
    id: "idleEssential",
    stage: "idle",
    safeModeEssential: true,
    enabledWhen: "enableIdleFeat",
    init: () => {
      idleInits += 1;
    },
  });

  reg.bootFeatures({
    safeMode: true,
    capabilities: { hasNativeUpdater: false },
    configRead: (k) => state[k],
    configChangeEmitter: emitter,
    requestIdleCallback: (cb) => idleCallbacks.push(cb),
  });

  // Safe mode blocks nonEssential even when config toggles ON
  emitter.emit("enableBlocked", true);
  assert.equal(blockedInits, 0);

  // Missing capability blocks capGated even when config toggles ON
  emitter.emit("enableCapGated", true);
  assert.equal(capInits, 0);

  // Hot-init an idle feature before idle callback fires -> idle callback must NOT double-init it
  emitter.emit("enableIdleFeat", true);
  assert.equal(idleInits, 1);
  assert.equal(idleCallbacks.length, 1);
  idleCallbacks[0]();
  assert.equal(idleInits, 1);
});

// ── 2. Smart Resolution Clamp Warning ────────────────────────────────────────

function loadQualityAndDiagnostics(cfg, player, winOverrides) {
  const src = stripModuleSyntax(
    read("mods/core/runtimeState.js") +
      "\n;exposeDebugHandle(window);\n" +
      read("mods/shared/player/controller.js") +
      "\n" +
      read("mods/features/preferredVideoQuality.js") +
      "\n" +
      read("mods/features/standaloneDiagnostics.js"),
  );
  const win = Object.assign({ innerHeight: 959, location: { hash: "#/watch?v=vid1", port: "8081", protocol: "http:", hostname: "127.0.0.1" } }, winOverrides || {});
  const ctx = vm.createContext({
    window: win,
    location: win.location,
    document: {},
    console,
    Date,
    Math,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Error,
    isFinite,
    parseInt,
    setTimeout,
    clearTimeout,
    configRead: (k) => cfg[k],
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    getCurrentPlayer: () => player,
    getCurrentVideo: () => null,
    getPlayerVideoId: (p) => (p && typeof p.getVideoData === "function" ? p.getVideoData().video_id : null),
    watchPlayer: () => () => {},
    watchVideoId: () => () => {},
    onWatchEnter: () => () => {},
    onWatchLeave: () => () => {},
    subscribeRoute: () => () => {},
    scheduleTimeout: () => () => {},
    checkSelectorHealth: () => ({ healthy: true }),
    hasOpenOverlayInDom: () => false,
    isTextInputActive: () => false,
    isAudioModeActive: () => false,
    registerKeyHandler: () => () => {},
    KEY_PRIORITIES: { SHORTCUTS: 50 },
    getDiagErrors: () => [],
  });
  vm.runInContext(
    src +
      "\n;initStandaloneDiagnostics(); globalThis.__api = { getResolutionClampInfo, getDiagnosticsSummary, getPlaybackQuality, getMaxPlaybackQuality, qualityLevelToLabel };",
    ctx,
    { filename: "qualityAndDiagnostics.js" },
  );
  return { api: ctx.__api, window: win };
}

test("2a. Smart Resolution Clamp Warning detects 1080p/1440p/2160p clamped below preferred without auto-enabling experimentalResolution", () => {
  const cfg = {
    preferredVideoQuality: "1440p",
    enableExperimentalResolution: false,
    videoPreferredCodec: "vp9",
    codecPriority: "vp9",
  };
  const mockPlayer = {
    getVideoData: () => ({ video_id: "abc12345678" }),
    getPlaybackQuality: () => "hd720",
    getMaxPlaybackQuality: () => "hd720",
    getAvailableQualityData: () => [
      { quality: "hd720", qualityLabel: "720p" },
      { quality: "large", qualityLabel: "480p" },
    ],
    getBandwidthEstimate: () => 1234567,
  };

  const { api } = loadQualityAndDiagnostics(cfg, mockPlayer, { innerHeight: 959 });
  const clamp = api.getResolutionClampInfo();
  assert.deepEqual(JSON.parse(JSON.stringify(clamp)), {
    clamped: true,
    preferred: "1440p",
    actualMax: "720p",
    viewportHeight: 959,
    experimentalResolutionEnabled: false,
    hint: "Clamped to 720p - enable Unlock 1440p / 4K in Experimental",
  });
  // Must NEVER auto-enable experimental resolution
  assert.equal(cfg.enableExperimentalResolution, false);

  // Fallback to getAvailableQualityData when getMaxPlaybackQuality is unavailable
  const fallbackClamp = api.getResolutionClampInfo({
    preferred: "2160p",
    experimentalResolutionEnabled: false,
    viewportHeight: 900,
    player: {
      getAvailableQualityData: () => [{ quality: "hd1080", qualityLabel: "1080p" }],
    },
  });
  assert.equal(fallbackClamp.clamped, true);
  assert.equal(fallbackClamp.actualMax, "1080p");
  assert.match(fallbackClamp.hint, /Clamped to 1080p/);

  // Not clamped when enableExperimentalResolution is true
  const unlocked = api.getResolutionClampInfo({
    preferred: "1440p",
    experimentalResolutionEnabled: true,
    player: mockPlayer,
  });
  assert.equal(unlocked.clamped, false);
  assert.equal(unlocked.hint, null);

  // Not clamped when preferred is 720p or auto
  assert.equal(api.getResolutionClampInfo({ preferred: "720p", player: mockPlayer }).clamped, false);
  assert.equal(api.getResolutionClampInfo({ preferred: "auto", player: mockPlayer }).clamped, false);
});

test("2b. Settings UI attaches dynamic resolutionClamp hint on preferredVideoQuality row and Quality & Format submenu when clamped", () => {
  const sectionsSrc = stripModuleSyntax(
    read("mods/ui/settings/manifestSettings.generated.js") +
      "\n" +
      read("mods/ui/settings/metadata.js") +
      "\n" +
      read("mods/ui/settings/sections.js"),
  );
  const cfg = {
    settingsMode: "advanced",
    preferredVideoQuality: "1440p",
    enableExperimentalResolution: false,
    enableSponsorBlock: true,
  };
  let clampedState = {
    clamped: true,
    preferred: "1440p",
    actualMax: "720p",
    viewportHeight: 959,
    experimentalResolutionEnabled: false,
    hint: "Clamped to 720p - enable Unlock 1440p / 4K in Experimental",
  };
  const ctx = vm.createContext({
    window: {},
    console,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Math,
    RegExp,
    Error,
    nativeHost: () => null,
    AXOTUBE_VERSION: "1.67.4",
    isSafeModeActive: () => false,
    t: (k) => k,
    configRead: (k) => cfg[k],
    getPairingInfo: () => null,
    getServiceStatus: () => ({ checked: false }),
    refreshStatus: () => {},
    getSleepTimerLabel: () => "Off",
    getPlatformCapabilities: () => ({ hasControlServer: true, hasLocalProxy: true }),
    getResolutionClampInfo: () => clampedState,
    isWebOS: () => false,
  });
  vm.runInContext(sectionsSrc + "\n;globalThis.__build = buildSettingsTree;", ctx, { filename: "sections.js" });

  const tree = ctx.__build();
  const playback = tree.find((n) => n && n.name === "settings.sections.playback.title");
  assert.ok(playback, "Playback section exists");
  const qualityFormat = playback.options.find((n) => n && n.name === "settings.submenus.qualityFormat.title");
  assert.ok(qualityFormat, "Quality & Format submenu exists");
  assert.equal(qualityFormat.hint, clampedState.hint);
  const prefRow = qualityFormat.options[0];
  assert.ok(prefRow, "preferredVideoQuality row exists");
  assert.equal(prefRow.hint, clampedState.hint);

  // When not clamped, no hint is attached
  clampedState = { clamped: false, preferred: "1440p", actualMax: "1440p", viewportHeight: 1440, experimentalResolutionEnabled: true, hint: null };
  const treeUnclamped = ctx.__build();
  const playback2 = treeUnclamped.find((n) => n && n.name === "settings.sections.playback.title");
  const qualityFormat2 = playback2.options.find((n) => n && n.name === "settings.submenus.qualityFormat.title");
  const prefRow2 = qualityFormat2.options[0];
  assert.equal(qualityFormat2.hint, undefined);
  assert.equal(prefRow2.hint, undefined);
});

// ── 3 & 4a. /axotube/config & /config Redirect + Timedtext Cache & 429 Backoff ──

let proxyMod = null;
function loadProxyModule() {
  if (proxyMod) return proxyMod;
  const proxyPath = path.join(ROOT, "service/proxy.js");
  proxyMod = require(proxyPath);
  return proxyMod;
}

function requestApp(app, reqPath, headers) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: addr.port,
          path: reqPath,
          method: "GET",
          headers: headers || {},
        },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            server.close(() => {
              resolve({
                status: res.statusCode,
                headers: res.headers,
                body: Buffer.concat(chunks).toString("utf8"),
              });
            });
          });
        },
      );
      req.on("error", (err) => {
        server.close(() => reject(err));
      });
      req.end();
    });
  });
}

test("3. /axotube/config and /config (with or without trailing slash) return 302 to control port 8090", async () => {
  const proxy = loadProxyModule();

  assert.equal(proxy.resolveConfigRedirectUrl({ headers: { host: "192.168.1.42:8081" } }), "http://192.168.1.42:8090/");
  assert.equal(proxy.resolveConfigRedirectUrl({ headers: { host: "localhost:8081" } }), "http://localhost:8090/");
  assert.equal(proxy.resolveConfigRedirectUrl({ headers: { host: "[::1]:8081" } }), "http://[::1]:8090/");
  assert.equal(proxy.resolveConfigRedirectUrl({ headers: {} }), "http://127.0.0.1:8090/");

  // Respects active global.axotubeControlPort when set
  global.axotubeControlPort = 8095;
  try {
    assert.equal(proxy.resolveConfigRedirectUrl({ headers: { host: "tv.local:8081" } }), "http://tv.local:8095/");
  } finally {
    delete global.axotubeControlPort;
  }

  for (const route of ["/axotube/config", "/axotube/config/", "/config", "/config/"]) {
    const res = await requestApp(proxy.app, route, { host: "192.168.0.15:8081" });
    assert.equal(res.status, 302, `${route} should return 302`);
    assert.equal(res.headers.location, "http://192.168.0.15:8090/", `${route} Location header`);
  }
});

test("4a. Timedtext guard caches 200 OK by normalized (v, lang, tlang, kind, fmt) with 30-entry bound + 5m TTL and enforces 429 backoff", async () => {
  const proxy = loadProxyModule();
  let fakeNow = 1000000;
  const guard = proxy.createTimedtextGuard({
    now: () => fakeNow,
    maxEntries: 30,
    ttlMs: 5 * 60 * 1000,
  });

  // Normalized key ignores volatile params like expire/signature
  const k1 = guard.buildCacheKey("https://www.youtube.com/api/timedtext?v=abc123&lang=hi&tlang=EN&kind=asr&fmt=json3&expire=111");
  const k2 = guard.buildCacheKey("https://www.youtube.com/api/timedtext?v=abc123&lang=HI&tlang=en&kind=ASR&fmt=JSON3&expire=999&sig=xyz");
  assert.equal(k1, "v=abc123&lang=hi&tlang=en&kind=asr&fmt=json3");
  assert.equal(k1, k2);
  assert.equal(guard.buildCacheKey("https://www.youtube.com/api/timedtext?lang=en"), null);

  // Cache hit + TTL expiration
  assert.equal(guard.getCached(k1), null);
  assert.equal(guard.setCached(k1, { body: Buffer.from('{"events":[]}'), contentType: "application/json" }), true);
  const hit = guard.getCached(k1);
  assert.ok(hit);
  assert.equal(hit.body.toString("utf8"), '{"events":[]}');

  // Still valid at 4m59s, expired at 5m00s
  fakeNow += 5 * 60 * 1000 - 1;
  assert.ok(guard.getCached(k1));
  fakeNow += 1;
  assert.equal(guard.getCached(k1), null);

  // Bounded to max 30 entries
  for (let i = 0; i < 35; i++) {
    const ki = guard.buildCacheKey(`https://www.youtube.com/api/timedtext?v=vid_${i}&lang=en&fmt=json3`);
    guard.setCached(ki, { body: Buffer.from(`data_${i}`), contentType: "application/json" });
  }
  assert.equal(guard.stats().entries, 30);
  assert.equal(guard.getCached(guard.buildCacheKey("https://www.youtube.com/api/timedtext?v=vid_0&lang=en&fmt=json3")), null);
  assert.ok(guard.getCached(guard.buildCacheKey("https://www.youtube.com/api/timedtext?v=vid_34&lang=en&fmt=json3")));

  // 429 backoff: exponential 10s -> 30s -> 60s capped at 60s
  const r1 = guard.recordRateLimit(null);
  assert.equal(r1.delayMs, 10000);
  assert.equal(guard.getBackoffRemainingMs(), 10000);
  fakeNow += 10000;
  assert.equal(guard.getBackoffRemainingMs(), 0);

  const r2 = guard.recordRateLimit(null);
  assert.equal(r2.delayMs, 30000);
  fakeNow += 30000;

  const r3 = guard.recordRateLimit(null);
  assert.equal(r3.delayMs, 60000);
  fakeNow += 60000;

  const r4 = guard.recordRateLimit(null);
  assert.equal(r4.delayMs, 60000);

  // Respects explicit Retry-After header (seconds)
  const r5 = guard.recordRateLimit("45");
  assert.equal(r5.delayMs, 45000);
  assert.equal(guard.getBackoffRemainingMs(), 45000);

  // Success resets backoff
  guard.recordSuccess();
  assert.equal(guard.getBackoffRemainingMs(), 0);
  assert.equal(guard.recordRateLimit(null).delayMs, 10000);

  // End-to-end HTTP check against proxy.app: cache HIT & active 429 backoff short-circuit without upstream
  proxy.timedtextGuard.clear();
  const ttUrl = "https://www.youtube.com/api/timedtext?v=hitVid&lang=en&fmt=json3";
  const ttKey = proxy.timedtextGuard.buildCacheKey(ttUrl);
  proxy.timedtextGuard.setCached(ttKey, { body: Buffer.from('{"ok":true}'), contentType: "application/json; charset=utf-8" });
  const cachedRes = await requestApp(proxy.app, "/cors-bypass/" + encodeURIComponent(ttUrl));
  assert.equal(cachedRes.status, 200);
  assert.equal(cachedRes.headers["x-axotube-timedtext-cache"], "HIT");
  assert.equal(cachedRes.body, '{"ok":true}');

  // Backoff blocks uncached timedtext requests with 429 + Retry-After
  proxy.timedtextGuard.recordRateLimit("25");
  const blockedRes = await requestApp(
    proxy.app,
    "/cors-bypass/" + encodeURIComponent("https://www.youtube.com/api/timedtext?v=missVid&lang=en&fmt=json3"),
  );
  assert.equal(blockedRes.status, 429);
  assert.equal(blockedRes.headers["x-axotube-timedtext-backoff"], "1");
  assert.ok(Number(blockedRes.headers["retry-after"]) >= 1);
  proxy.timedtextGuard.clear();
});

test("4b. autoSubtitles skips redundant setOption when exact same track/translation is already active for same video", () => {
  const src = blankSyntax(read("mods/features/autoSubtitles.js"));
  const fakeWin = { location: { hash: "#/watch?v=vSame" }, addEventListener() {}, removeEventListener() {} };
  const mod = new Function(
    "window",
    "configRead",
    "configChangeEmitter",
    "getCurrentPlayer",
    "watchVideoId",
    "setTimeout",
    "debugLog",
    src + "\nreturn { tryEnable, destroyAutoSubtitles };",
  )(fakeWin, () => true, null, () => null, () => () => {}, () => 0, () => {});

  const HI_ASR = { languageCode: "hi", kind: "asr", vss_id: "a.hi", name: "Hindi (auto)", is_translatable: true };
  let activeTrack = {};
  let setCalls = 0;
  const mockPlayer = {
    getOptions: () => ["captions"],
    loadModule: () => {},
    getVideoData: () => ({ video_id: "vSame" }),
    getOption: (m, o) => (o === "track" ? activeTrack : o === "tracklist" ? [HI_ASR] : null),
    setOption: (m, o, v) => {
      activeTrack = v;
      setCalls += 1;
    },
    isSubtitlesOn: () => true,
    toggleSubtitlesOn: () => {},
  };

  // First call applies translated track (hi -> en)
  assert.equal(mod.tryEnable(mockPlayer, "vSame", "en", true, false, true), "set");
  assert.equal(setCalls, 1);

  // Repeated non-refresh call on the SAME video with the exact translated track active -> skipped!
  assert.equal(mod.tryEnable(mockPlayer, "vSame", "en", true, false, true), "set");
  assert.equal(setCalls, 1);

  // Refresh call with exact translated track active -> skipped!
  assert.equal(mod.tryEnable(mockPlayer, "vSame", "en", true, true, true), "set");
  assert.equal(setCalls, 1);
});

// ── 5. SponsorBlock videoDuration Fallback on 0-Segment Videos ───────────────

test("5. SponsorBlockHandler falls back to live player duration when segments.videoDuration is 0", () => {
  const src = stripModuleSyntax(read("mods/features/sponsorblock/controller.js"));
  let liveDuration = 312.5;
  let adActive = false;
  const listeners = {};
  const fakeVideo = {
    paused: false,
    seeking: false,
    addEventListener(type, fn) {
      listeners[type] = fn;
    },
    removeEventListener(type) {
      delete listeners[type];
    },
  };
  const ctx = vm.createContext({
    window: { location: { hash: "#/watch?v=zeroSegVid" } },
    document: { querySelectorAll: () => [], getElementById: () => null },
    Date,
    Math,
    Array,
    Object,
    String,
    Number,
    isFinite,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    configRead: () => true,
    getCurrentVideo: () => fakeVideo,
    getCurrentTime: () => 10,
    getDuration: () => liveDuration,
    controllerSeekTo: () => true,
    isAdPlaying: () => adActive,
    isWatchPageActive: () => true,
    setStyle: () => {},
    removeStyle: () => {},
    OVERLAY_ID: "sb-overlay",
    renderSponsorBlockOverlay: () => {},
    clearSponsorBlockOverlay: () => {},
    segmentCache: { get: () => null, set: () => {} },
    colorOf: () => "#0f0",
    modeOf: () => "skip",
    normalize: (x) => x,
    requestSegments: () => ({ promise: Promise.resolve([]), abort() {} }),
    MIN_MOVE_S: 0.5,
    END_CLAMP_S: 0.5,
    REARM_MARGIN_S: 1,
    SEEK_RETRY_MARGINS_S: [0.5],
    KEYFRAME_SLACK_S: 1,
    LANDING_TOLERANCE_S: 1,
    LANDING_MAX_MS: 2000,
    UNDO_WINDOW_S: 5,
    SEEK_STUCK_MS: 2000,
    SETTLE_MS: 1000,
    DURATION_TOLERANCE_S: 5,
    findDueSegmentIndex: () => -1,
    computeJumpTarget: () => ({ to: 0, keys: [], names: [], uuids: [] }),
    rearmSegments: () => {},
    isNearNextSegment: () => false,
    createLastSkippedRecord: () => ({}),
    isWithinUndoWallWindow: () => false,
    showSkipToast: () => {},
    showUndoToast: () => {},
    syncFullSponsorBadge: () => {},
    unmountFullSponsorBadge: () => {},
  });
  vm.runInContext(src + "\n;globalThis.__SB = SponsorBlockHandler;", ctx, { filename: "sb-controller.js" });

  // Case A: 0-segment video (videoDuration: 0) immediately gets live player duration
  const h1 = new ctx.__SB("zeroSegVid");
  const zeroSegs = [];
  zeroSegs.videoDuration = 0;
  h1.apply(zeroSegs);
  assert.equal(h1.videoDuration, 312.5);
  h1.destroy();

  // Case B: apply() runs before metadata loads (duration=0), then durationchange updates it
  liveDuration = 0;
  const h2 = new ctx.__SB("lateMetaVid");
  h2.attach(fakeVideo);
  h2.apply(zeroSegs);
  assert.equal(h2.videoDuration, 0);
  liveDuration = 420;
  listeners.durationchange();
  assert.equal(h2.videoDuration, 420);
  h2.destroy();

  // Case C: Non-zero API videoDuration is preserved verbatim
  liveDuration = 500;
  const h3 = new ctx.__SB("apiDurVid");
  const segsWithDur = [];
  segsWithDur.videoDuration = 499.2;
  h3.apply(segsWithDur);
  assert.equal(h3.videoDuration, 499.2);
  h3.destroy();
});

// ── 6. Live Throughput + Playback Telemetry in Diagnostics ───────────────────

test("6. Diagnostics summary exposes playback telemetry with bandwidthMbps and resolutionClamp via __AXOTUBE__.getDiagnosticsSummary()", () => {
  const cfg = {
    preferredVideoQuality: "2160p",
    enableExperimentalResolution: false,
    videoPreferredCodec: "av1",
    codecPriority: "av1",
  };
  const mockPlayer = {
    getVideoData: () => ({ video_id: "dQw4w9WgXcQ" }),
    getBandwidthEstimate: () => 1234567, // 1,234,567 bytes/sec -> 9.88 Mbps
    getPlaybackQuality: () => "hd720",
    getMaxPlaybackQuality: () => "hd720",
    getAvailableQualityData: () => [{ quality: "hd720", qualityLabel: "720p" }],
  };

  const { api, window: win } = loadQualityAndDiagnostics(cfg, mockPlayer, { innerHeight: 959 });
  const summary = win.__AXOTUBE__.getDiagnosticsSummary();
  assert.ok(summary && typeof summary === "object");
  assert.ok(summary.playback && typeof summary.playback === "object");
  assert.equal(summary.playback.videoId, "dQw4w9WgXcQ");
  assert.equal(summary.playback.bandwidthBytesPerSec, 1234567);
  assert.equal(summary.playback.bandwidthMbps, 9.88);
  assert.equal(summary.playback.preferredVideoQuality, "2160p");
  assert.equal(summary.playback.videoPreferredCodec, "av1");
  assert.equal(summary.playback.codecPriority, "av1");
  assert.equal(summary.playback.currentQuality, "hd720");
  assert.equal(summary.playback.maxPlaybackQuality, "hd720");
  assert.equal(summary.playback.resolutionClamp.clamped, true);
  assert.equal(summary.playback.resolutionClamp.actualMax, "720p");

  // Direct export matches __AXOTUBE__.getDiagnosticsSummary()
  assert.deepEqual(api.getDiagnosticsSummary().playback, summary.playback);

  // Verify diagnostics.html and generated diagnosticsPage.js include Playback panel & bandwidthMbps
  const diagHtml = read("service/web/diagnostics.html");
  const diagJs = read("service/diagnosticsPage.js");
  assert.match(diagHtml, /id="playback"/);
  assert.match(diagHtml, /bandwidthMbps/);
  assert.match(diagHtml, /resolutionClamp/);
  assert.match(diagJs, /id=\\"playback\\"/);
  assert.match(diagJs, /bandwidthMbps/);
});

// ── Pass 2 Adversarial Edge-Case Coverage ────────────────────────────────────

test("7a. FeatureRegistry supports function enabledWhen hot-init and OFF->ON->OFF->ON toggling", () => {
  const { reg } = loadFeatureRegistry();
  const state = { a: false, b: false };
  const emitter = createEmitter(state);
  let inits = 0;
  let destroys = 0;

  reg.registerFeature({
    id: "fnGated",
    stage: "player",
    enabledWhen: (ctx) => Boolean(ctx.configRead("a") || ctx.configRead("b")),
    init: () => { inits += 1; },
    destroy: () => { destroys += 1; },
  });

  reg.bootFeatures({
    configRead: (k) => state[k],
    configChangeEmitter: emitter,
  });
  assert.equal(inits, 0);

  // OFF -> ON via b
  emitter.emit("b", true);
  assert.equal(inits, 1);
  assert.equal(destroys, 0);

  // Still ON when a also turns true (no double-init)
  emitter.emit("a", true);
  assert.equal(inits, 1);

  // Still ON when b turns false
  emitter.emit("b", false);
  assert.equal(destroys, 0);

  // ON -> OFF when a also turns false
  emitter.emit("a", false);
  assert.equal(destroys, 1);

  // OFF -> ON again
  emitter.emit("a", true);
  assert.equal(inits, 2);
});

test("7b. dist/chunks/settings.js reads getResolutionClampInfo via __AXOTUBE_RUNTIME__ without duplicating preferredVideoQuality.js", () => {
  const settingsChunk = read("dist/chunks/settings.js");
  assert.equal(settingsChunk.includes("Clamped to "), false, "settings chunk must not inline preferredVideoQuality clamp logic");
  assert.equal(settingsChunk.includes("getResolutionClampInfo"), true, "settings chunk must call __AXOTUBE_RUNTIME__.getResolutionClampInfo");
});

test("7c. resolveConfigRedirectUrl rejects empty IPv6 brackets, leading colon, and supports custom webConfigPort", () => {
  const proxy = loadProxyModule();
  const origWeb = global.axotubeWebConfigPort;
  const origCtrl = global.axotubeControlPort;
  try {
    delete global.axotubeControlPort;
    delete global.axotubeWebConfigPort;
    assert.equal(proxy.resolveConfigRedirectUrl({ headers: { host: "[]" } }), "http://127.0.0.1:8090/");
    assert.equal(proxy.resolveConfigRedirectUrl({ headers: { host: ":8081" } }), "http://127.0.0.1:8090/");
    assert.equal(proxy.resolveConfigRedirectUrl({ headers: { host: "[::1]" } }), "http://[::1]:8090/");
    global.axotubeWebConfigPort = 9091;
    assert.equal(proxy.resolveConfigRedirectUrl({ headers: { host: "192.168.1.50:8081" } }), "http://192.168.1.50:9091/");
    assert.equal(proxy.resolveConfigRedirectUrl({ headers: { host: "192.168.1.50:8081" } }, 9092), "http://192.168.1.50:9092/");
  } finally {
    if (origCtrl === undefined) delete global.axotubeControlPort;
    else global.axotubeControlPort = origCtrl;
    if (origWeb === undefined) delete global.axotubeWebConfigPort;
    else global.axotubeWebConfigPort = origWeb;
  }
});

test("7d. service/proxy.js intercepts both direct /api/timedtext and /cors-bypass/ timedtext requests", () => {
  const proxySrc = read("service/proxy.js");
  assert.match(proxySrc, /var isTimedtextReq = req\.method === "GET" && isTimedtextTarget\(parsedTarget\);/);
});

test.after(() => {
  if (proxyMod && typeof proxyMod.stop === "function") {
    proxyMod.stop();
  }
});
