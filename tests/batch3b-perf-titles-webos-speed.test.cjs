const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("./support/chrome47.cjs");
const { blankSyntax } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function loadBoundedLru() {
  const src = blankSyntax(read("mods/shared/boundedLru.js"));
  const ctx = chrome47.createContext({});
  vm.runInContext(src + "\n;globalThis.__exports = { createBoundedLru: createBoundedLru };", ctx, {
    filename: path.join(ROOT, "mods/shared/boundedLru.js"),
  });
  return ctx.__exports;
}

function loadSessionStability(overrides = {}) {
  const lruSrc = blankSyntax(read("mods/shared/boundedLru.js"));
  const src = blankSyntax(read("mods/features/sessionStability.js"));
  const unsubCalls = [];
  let intervalCb = null;
  let routeCb = null;
  let videoChangeCb = null;
  let watchLeaveCb = null;
  let visibilityCb = null;
  const cfgValues = overrides.config || {};

  const ctx = chrome47.createContext({
    configRead: (key) => (Object.prototype.hasOwnProperty.call(cfgValues, key) ? cfgValues[key] : undefined),
    configChangeEmitter: {
      listeners: [],
      addEventListener(type, fn) { this.listeners.push(fn); },
      removeEventListener(type, fn) {
        const i = this.listeners.indexOf(fn);
        if (i !== -1) this.listeners.splice(i, 1);
      },
    },
    scheduleInterval: (_ms, cb) => {
      intervalCb = cb;
      return () => { unsubCalls.push("interval"); intervalCb = null; };
    },
    subscribeRoute: (cb) => {
      routeCb = cb;
      return () => { unsubCalls.push("route"); routeCb = null; };
    },
    subscribeVisibility: (cb) => {
      visibilityCb = cb;
      return () => { unsubCalls.push("visibility"); visibilityCb = null; };
    },
    onVideoChange: (cb) => {
      videoChangeCb = cb;
      return () => { unsubCalls.push("videoChange"); videoChangeCb = null; };
    },
    onWatchLeave: (cb) => {
      watchLeaveCb = cb;
      return () => { unsubCalls.push("watchLeave"); watchLeaveCb = null; };
    },
    isWatchPageActive: overrides.isWatchPageActive || (() => false),
    document: overrides.document || null,
    performance: overrides.performance || undefined,
  });

  vm.runInContext(lruSrc, ctx, { filename: path.join(ROOT, "mods/shared/boundedLru.js") });
  vm.runInContext(
    src +
      "\n;globalThis.__exports = {" +
      "createBoundedLru: createBoundedLru," +
      "createZeroGcThrottle: createZeroGcThrottle," +
      "createZeroGcDebounce: createZeroGcDebounce," +
      "createRafCoalescer: createRafCoalescer," +
      "registerManagedCache: registerManagedCache," +
      "unregisterManagedCache: unregisterManagedCache," +
      "registerCleanupHook: registerCleanupHook," +
      "unregisterCleanupHook: unregisterCleanupHook," +
      "checkMemoryPressure: checkMemoryPressure," +
      "flushManagedCaches: flushManagedCaches," +
      "pruneStaleOverlays: pruneStaleOverlays," +
      "trimOffscreenShelves: trimOffscreenShelves," +
      "runMaintenancePass: runMaintenancePass," +
      "getSessionStabilityStats: getSessionStabilityStats," +
      "resetSessionStabilityRegistry: resetSessionStabilityRegistry," +
      "initSessionStability: initSessionStability," +
      "destroySessionStability: destroySessionStability" +
      "};",
    ctx,
    { filename: path.join(ROOT, "mods/features/sessionStability.js") },
  );

  return {
    exports: ctx.__exports,
    unsubCalls,
    triggerInterval: () => intervalCb && intervalCb(),
    triggerRoute: () => routeCb && routeCb(),
    triggerVideoChange: () => videoChangeCb && videoChangeCb(),
    triggerWatchLeave: () => watchLeaveCb && watchLeaveCb(),
    triggerVisibility: () => visibilityCb && visibilityCb(),
    configEmitter: ctx.configChangeEmitter,
  };
}

function loadOriginalTitles(overrides = {}) {
  const lruSrc = blankSyntax(read("mods/shared/boundedLru.js"));
  const src = blankSyntax(read("mods/features/originalTitles.js"));
  const cfgValues = overrides.config || {};
  const registeredCaches = [];

  const ctx = chrome47.createContext({
    configRead: (key) => (Object.prototype.hasOwnProperty.call(cfgValues, key) ? cfgValues[key] : undefined),
    configChangeEmitter: {
      addEventListener() {},
      removeEventListener() {},
    },
    fetchWithTimeout: overrides.fetchWithTimeout || (() => Promise.resolve(null)),
    registerManagedCache: (name, cache) => {
      registeredCaches.push({ name, cache });
      return () => {};
    },
    getCurrentPlayer: overrides.getCurrentPlayer || (() => null),
    getPlayerVideoId: overrides.getPlayerVideoId || (() => ""),
    onWatchEnter: () => () => {},
    onVideoChange: () => () => {},
    isWatchPageActive: overrides.isWatchPageActive || (() => false),
    document: overrides.document || null,
  });

  vm.runInContext(lruSrc, ctx, { filename: path.join(ROOT, "mods/shared/boundedLru.js") });
  vm.runInContext(
    src +
      "\n;globalThis.__exports = {" +
      "ORIGINAL_TITLES_CACHE_SIZE: ORIGINAL_TITLES_CACHE_SIZE," +
      "ORIGINAL_TITLES_TTL_MS: ORIGINAL_TITLES_TTL_MS," +
      "MAX_CONCURRENT_REQUESTS: MAX_CONCURRENT_REQUESTS," +
      "fetchOriginalTitle: fetchOriginalTitle," +
      "fetchOriginalMetadata: fetchOriginalMetadata," +
      "applyOriginalTitleToElement: applyOriginalTitleToElement," +
      "restoreOriginalTitleOnElement: restoreOriginalTitleOnElement," +
      "getOriginalTitlesCache: getOriginalTitlesCache," +
      "clearOriginalTitlesCache: clearOriginalTitlesCache," +
      "initOriginalTitles: initOriginalTitles," +
      "destroyOriginalTitles: destroyOriginalTitles" +
      "};",
    ctx,
    { filename: path.join(ROOT, "mods/features/originalTitles.js") },
  );

  return { exports: ctx.__exports, registeredCaches };
}

function loadWebosNoReloadSpeed(overrides = {}) {
  const src = blankSyntax(read("mods/features/webosNoReloadSpeed.js"));
  const cfgValues = overrides.config || {};
  const intervalCbs = [];
  const timeoutCbs = [];

  const ctx = chrome47.createContext({
    configRead: (key) => (Object.prototype.hasOwnProperty.call(cfgValues, key) ? cfgValues[key] : undefined),
    configChangeEmitter: {
      addEventListener() {},
      removeEventListener() {},
    },
    isWebOS: overrides.isWebOS || (() => true),
    getCurrentVideo: overrides.getCurrentVideo || (() => null),
    onVideoChange: () => () => {},
    scheduleTimeout: (fn, ms) => {
      const entry = { fn, ms, cancelled: false };
      timeoutCbs.push(entry);
      return () => { entry.cancelled = true; };
    },
    scheduleInterval: (ms, fn) => {
      const entry = { fn, ms, cancelled: false };
      intervalCbs.push(entry);
      return () => { entry.cancelled = true; };
    },
    document: overrides.document || null,
  });

  vm.runInContext(
    src +
      "\n;globalThis.__exports = {" +
      "createRetimerState: createRetimerState," +
      "retimeIsoBmffSegment: retimeIsoBmffSegment," +
      "wsolaTimeStretch: wsolaTimeStretch," +
      "setNoReloadSpeed: setNoReloadSpeed," +
      "getNoReloadSpeed: getNoReloadSpeed," +
      "formatSpeedHudText: formatSpeedHudText," +
      "updateSpeedCountdownHud: updateSpeedCountdownHud," +
      "hideSpeedCountdownHud: hideSpeedCountdownHud," +
      "attachWsolaAudioPipeline: attachWsolaAudioPipeline," +
      "detachWsolaAudioPipeline: detachWsolaAudioPipeline," +
      "initWebosNoReloadSpeed: initWebosNoReloadSpeed," +
      "destroyWebosNoReloadSpeed: destroyWebosNoReloadSpeed" +
      "};",
    ctx,
    { filename: path.join(ROOT, "mods/features/webosNoReloadSpeed.js") },
  );

  return { exports: ctx.__exports, intervalCbs, timeoutCbs };
}

// ---------------------------------------------------------------------------
// ISO-BMFF Binary Helpers for Testing
// ---------------------------------------------------------------------------

function makeBox(type, payloadBytes) {
  const size = 8 + payloadBytes.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, size, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payloadBytes, 8);
  return out;
}

function concatBytes(arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

function buildMoofSegment({
  trackId = 1,
  tfdtVersion = 0,
  tfdt = 0,
  defaultSampleDuration = null,
  sampleDurations = [3000, 3000, 3000],
  sampleCtos = null,
  trunVersion = 0,
}) {
  // tfhd
  const tfFlags = defaultSampleDuration !== null ? 0x000008 : 0x000000;
  const tfhdLen = defaultSampleDuration !== null ? 12 : 8;
  const tfhdPayload = new Uint8Array(tfhdLen);
  const tfhdView = new DataView(tfhdPayload.buffer);
  tfhdPayload[0] = 0;
  tfhdPayload[1] = (tfFlags >> 16) & 0xff;
  tfhdPayload[2] = (tfFlags >> 8) & 0xff;
  tfhdPayload[3] = tfFlags & 0xff;
  tfhdView.setUint32(4, trackId, false);
  if (defaultSampleDuration !== null) {
    tfhdView.setUint32(8, defaultSampleDuration, false);
  }
  const tfhdBox = makeBox("tfhd", tfhdPayload);

  // tfdt (v0: 4B, v1: 8B)
  const tfdtPayload = new Uint8Array(tfdtVersion === 1 ? 12 : 8);
  const tfdtView = new DataView(tfdtPayload.buffer);
  tfdtPayload[0] = tfdtVersion;
  if (tfdtVersion === 1) {
    const hi = Math.floor(tfdt / 4294967296);
    const lo = tfdt - hi * 4294967296;
    tfdtView.setUint32(4, hi >>> 0, false);
    tfdtView.setUint32(8, lo >>> 0, false);
  } else {
    tfdtView.setUint32(4, tfdt >>> 0, false);
  }
  const tfdtBox = makeBox("tfdt", tfdtPayload);

  // trun
  const hasDur = Array.isArray(sampleDurations) && sampleDurations.length > 0;
  const hasCto = Array.isArray(sampleCtos) && sampleCtos.length > 0;
  const sampleCount = hasDur ? sampleDurations.length : hasCto ? sampleCtos.length : 0;
  const trFlags = (hasDur ? 0x000100 : 0) | (hasCto ? 0x000800 : 0);
  const stride = (hasDur ? 4 : 0) + (hasCto ? 4 : 0);
  const trunPayload = new Uint8Array(8 + sampleCount * stride);
  const trunView = new DataView(trunPayload.buffer);
  trunPayload[0] = trunVersion;
  trunPayload[1] = (trFlags >> 16) & 0xff;
  trunPayload[2] = (trFlags >> 8) & 0xff;
  trunPayload[3] = trFlags & 0xff;
  trunView.setUint32(4, sampleCount, false);
  let cur = 8;
  for (let i = 0; i < sampleCount; i++) {
    if (hasDur) {
      trunView.setUint32(cur, sampleDurations[i], false);
      cur += 4;
    }
    if (hasCto) {
      if (trunVersion === 0) trunView.setUint32(cur, sampleCtos[i], false);
      else trunView.setInt32(cur, sampleCtos[i], false);
      cur += 4;
    }
  }
  const trunBox = makeBox("trun", trunPayload);

  const trafBox = makeBox("traf", concatBytes([tfhdBox, tfdtBox, trunBox]));
  const moofBox = makeBox("moof", trafBox);
  const mdatBox = makeBox("mdat", new Uint8Array([1, 2, 3, 4]));
  return concatBytes([moofBox, mdatBox]);
}

function parseMoofSegment(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let pos = 0;
  const out = { tfdt: null, tfdtVersion: null, defaultSampleDuration: null, sampleDurations: [], sampleCtos: [] };
  while (pos + 8 <= u8.byteLength) {
    const size = view.getUint32(pos, false);
    const type = String.fromCharCode(u8[pos + 4], u8[pos + 5], u8[pos + 6], u8[pos + 7]);
    if (type === "moof") {
      let cpos = pos + 8;
      const moofEnd = pos + size;
      while (cpos + 8 <= moofEnd) {
        const csize = view.getUint32(cpos, false);
        const ctype = String.fromCharCode(u8[cpos + 4], u8[cpos + 5], u8[cpos + 6], u8[cpos + 7]);
        if (ctype === "traf") {
          let tpos = cpos + 8;
          const trafEnd = cpos + csize;
          while (tpos + 8 <= trafEnd) {
            const tsize = view.getUint32(tpos, false);
            const ttype = String.fromCharCode(u8[tpos + 4], u8[tpos + 5], u8[tpos + 6], u8[tpos + 7]);
            const p = tpos + 8;
            if (ttype === "tfhd") {
              const flags = (u8[p + 1] << 16) | (u8[p + 2] << 8) | u8[p + 3];
              if (flags & 0x000008) out.defaultSampleDuration = view.getUint32(p + 8, false);
            } else if (ttype === "tfdt") {
              out.tfdtVersion = u8[p];
              if (out.tfdtVersion === 1) {
                out.tfdt = view.getUint32(p + 4, false) * 4294967296 + view.getUint32(p + 8, false);
              } else {
                out.tfdt = view.getUint32(p + 4, false);
              }
            } else if (ttype === "trun") {
              const ver = u8[p];
              const flags = (u8[p + 1] << 16) | (u8[p + 2] << 8) | u8[p + 3];
              const count = view.getUint32(p + 4, false);
              let cur = p + 8;
              if (flags & 0x000001) cur += 4;
              if (flags & 0x000004) cur += 4;
              for (let i = 0; i < count; i++) {
                if (flags & 0x000100) {
                  out.sampleDurations.push(view.getUint32(cur, false));
                  cur += 4;
                }
                if (flags & 0x000200) cur += 4;
                if (flags & 0x000400) cur += 4;
                if (flags & 0x000800) {
                  out.sampleCtos.push(ver === 0 ? view.getUint32(cur, false) : view.getInt32(cur, false));
                  cur += 4;
                }
              }
            }
            tpos += tsize;
          }
        }
        cpos += csize;
      }
    }
    pos += size;
  }
  return out;
}

// ===========================================================================
// 1. boundedLru Tests
// ===========================================================================

test("boundedLru: LRU eviction order, promotion on get/set, and stats", () => {
  const { createBoundedLru } = loadBoundedLru();
  const lru = createBoundedLru(3, 0);

  lru.set("a", 1);
  lru.set("b", 2);
  lru.set("c", 3);
  assert.equal(lru.size(), 3);

  // Touch "a" so "b" becomes LRU
  assert.equal(lru.get("a"), 1);
  lru.set("d", 4);

  assert.equal(lru.has("b"), false, "LRU key 'b' should be evicted");
  assert.equal(lru.get("a"), 1);
  assert.equal(lru.get("c"), 3);
  assert.equal(lru.get("d"), 4);
  assert.equal(lru.get("missing"), undefined);

  const st = lru.stats();
  assert.equal(st.hits, 4);
  assert.equal(st.misses, 1);
  assert.equal(st.evictions, 1);
  assert.equal(st.size, 3);
});

test("boundedLru: TTL expiry on get/has and active pruneExpired()", () => {
  const { createBoundedLru } = loadBoundedLru();
  let clock = 1000;
  const lru = createBoundedLru(10, 500, { now: () => clock });

  lru.set("k1", "v1");
  clock = 1200;
  lru.set("k2", "v2", 1000); // expires at 2200
  assert.equal(lru.get("k1"), "v1");

  clock = 1600; // k1 expired at 1500, k2 still alive
  assert.equal(lru.has("k1"), false);
  assert.equal(lru.get("k1"), undefined);
  assert.equal(lru.get("k2"), "v2");

  clock = 2500; // k2 expired at 2200
  const pruned = lru.pruneExpired();
  assert.equal(pruned, 1);
  assert.equal(lru.size(), 0);
  assert.equal(lru.stats().expirations, 2);
});

test("boundedLru: edge cases (maxSize=0, maxSize=1, prototype keys, delete/clear)", () => {
  const { createBoundedLru } = loadBoundedLru();

  const zero = createBoundedLru(0, 1000);
  assert.equal(zero.set("a", 1), 1);
  assert.equal(zero.get("a"), undefined);
  assert.equal(zero.has("a"), false);
  assert.equal(zero.size(), 0);
  assert.equal(zero.delete("a"), false);
  assert.equal(zero.pruneExpired(), 0);

  const one = createBoundedLru(1, 0);
  one.set("constructor", "safe");
  assert.equal(one.get("constructor"), "safe");
  one.set("__proto__", "safe2");
  assert.equal(one.has("constructor"), false);
  assert.equal(one.get("__proto__"), "safe2");
  assert.equal(one.size(), 1);
  assert.equal(one.delete("__proto__"), true);
  assert.equal(one.size(), 0);
  one.set("x", 99);
  one.clear();
  assert.equal(one.size(), 0);
});

// ===========================================================================
// 2. sessionStability Tests
// ===========================================================================

test("sessionStability: offscreen shelf trimming preserves focused shelf and watch player", () => {
  const { exports } = loadSessionStability();

  const shelves = [];
  for (let i = 0; i < 16; i++) {
    const shelf = {
      id: "shelf-" + i,
      tagName: "YTLR-SHELF-RENDERER",
      className: i === 2 ? "zylon-focus" : "",
      removed: false,
      getAttribute: () => null,
      querySelector: () => null,
      remove() { this.removed = true; },
    };
    shelves.push(shelf);
  }
  const staleOverlay = {
    id: "stale-1",
    tagName: "DIV",
    className: "axo-stale-overlay",
    removed: false,
    getAttribute: (attr) => (attr === "data-axo-stale" ? "1" : null),
    querySelector: () => null,
    remove() { this.removed = true; },
  };

  const mockDoc = {
    activeElement: shelves[2],
    querySelectorAll(sel) {
      if (sel.indexOf("shelf") !== -1) return shelves;
      if (sel.indexOf("axo-stale") !== -1 || sel.indexOf("stale") !== -1) return [staleOverlay];
      return [];
    },
  };

  const res = exports.trimOffscreenShelves({
    document: mockDoc,
    maxRetainedShelves: 12,
    isWatchPageActive: () => false,
  });

  assert.equal(res.shelvesTrimmed, 4, "should trim 16 - 12 = 4 farthest shelves");
  assert.equal(res.overlaysPruned, 1, "should prune stale overlay");
  assert.equal(shelves[2].removed, false, "focused shelf must never be removed");
  assert.equal(shelves[15].removed, true, "farthest shelf should be removed");
  assert.equal(shelves[14].removed, true);
  assert.equal(staleOverlay.removed, true);

  // When watch page is active, zero shelves should be trimmed
  const watchRes = exports.trimOffscreenShelves({
    document: mockDoc,
    maxRetainedShelves: 1,
    isWatchPageActive: () => true,
  });
  assert.equal(watchRes.shelvesTrimmed, 0, "must never trim shelves while watch player is active");
});

test("sessionStability: managed cache pruning on pressure/route change and clean destroy()", () => {
  const env = loadSessionStability({
    performance: { memory: { usedJSHeapSize: 900, jsHeapSizeLimit: 1000 } },
  });
  const { exports } = env;
  exports.resetSessionStabilityRegistry();

  let clock = 1000;
  const cache = exports.createBoundedLru(10, 100, { now: () => clock });
  cache.set("a", 1);
  cache.set("b", 2);

  const hookEvents = [];
  exports.registerManagedCache("testCache", cache);
  exports.registerCleanupHook("testHook", (ctx) => hookEvents.push(ctx));

  // Non-aggressive flush only prunes expired
  clock = 1050;
  const r1 = exports.flushManagedCaches({ reason: "videoChange", aggressive: false, now: clock });
  assert.equal(r1.prunedEntries, 0);
  assert.equal(r1.clearedCaches, 0);
  assert.equal(cache.size(), 2);

  // Expired entry pruned
  clock = 1200;
  const r2 = exports.flushManagedCaches({ reason: "idle", aggressive: false, now: clock });
  assert.equal(r2.prunedEntries, 2);
  assert.equal(cache.size(), 0);

  // Memory pressure triggers aggressive clear
  cache.set("c", 3);
  const pass = exports.runMaintenancePass({
    performance: { memory: { usedJSHeapSize: 850, jsHeapSizeLimit: 1000 } },
    document: null,
  });
  assert.equal(pass.pressure.pressured, true);
  assert.equal(pass.flush.aggressive, true);
  assert.equal(cache.size(), 0);
  assert.equal(hookEvents.length, 3);

  // Lifecycle init/destroy cleans up all subscriptions
  exports.initSessionStability({ intervalMs: 60000 });
  assert.equal(exports.getSessionStabilityStats().initialized, true);
  exports.destroySessionStability();
  assert.equal(exports.getSessionStabilityStats().initialized, false);
  assert.ok(env.unsubCalls.includes("interval"));
  assert.ok(env.unsubCalls.includes("route"));
  assert.ok(env.unsubCalls.includes("visibility"));
  assert.ok(env.unsubCalls.includes("videoChange"));
  assert.ok(env.unsubCalls.includes("watchLeave"));
});

test("sessionStability: zero-GC throttle, debounce, and rAF coalescer", () => {
  const { exports } = loadSessionStability();

  let t = 0;
  const throttleCalls = [];
  const throttled = exports.createZeroGcThrottle((a, b) => throttleCalls.push([a, b]), 100, () => t);
  throttled(1, 2);
  t = 50;
  throttled(3, 4);
  t = 120;
  throttled(5, 6);
  assert.deepEqual(throttleCalls, [[1, 2], [5, 6]]);

  const rafQueue = [];
  const rafCalls = [];
  const coalesced = exports.createRafCoalescer(
    (x) => rafCalls.push(x),
    (cb) => { rafQueue.push(cb); return rafQueue.length; },
    () => {},
  );
  coalesced("first");
  coalesced("second");
  coalesced("latest");
  assert.equal(rafQueue.length, 1);
  rafQueue[0]();
  assert.deepEqual(rafCalls, ["latest"]);
});

// ===========================================================================
// 3. originalTitles Tests
// ===========================================================================

test("originalTitles: keyless oEmbed fetch, concurrent deduplication, and LRU cache hit", async () => {
  const calls = [];
  const { exports } = loadOriginalTitles({
    fetchWithTimeout: (url) => {
      calls.push(url);
      return new Promise((resolve) => {
        setTimeout(() => {
          resolve({
            ok: true,
            json: () => Promise.resolve({ title: "Original Video Title", author_name: "Creator" }),
          });
        }, 10);
      });
    },
  });

  // Two concurrent requests for the same videoId must deduplicate into 1 network call
  const [t1, t2] = await Promise.all([
    exports.fetchOriginalTitle("dQw4w9WgXcQ"),
    exports.fetchOriginalTitle("dQw4w9WgXcQ"),
  ]);
  assert.equal(t1, "Original Video Title");
  assert.equal(t2, "Original Video Title");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes("youtube.com/oembed"));
  assert.ok(!calls[0].includes("googleapis.com"), "keyless title must never call Data API");

  // Third call hits LRU cache with zero additional network calls
  const t3 = await exports.fetchOriginalTitle("dQw4w9WgXcQ");
  assert.equal(t3, "Original Video Title");
  assert.equal(calls.length, 1);
});

test("originalTitles: concurrency cap (max 4), InnerTube fallback, and optional Data API descriptions", async () => {
  let inFlightNow = 0;
  let maxConcurrent = 0;
  const seenUrls = [];

  const { exports } = loadOriginalTitles({
    config: { youtubeDataApiKey: "TEST_API_KEY_123" },
    fetchWithTimeout: (url) => {
      seenUrls.push(url);
      inFlightNow++;
      if (inFlightNow > maxConcurrent) maxConcurrent = inFlightNow;
      return new Promise((resolve) => {
        setTimeout(() => {
          inFlightNow--;
          if (url.includes("/oembed")) {
            // Simulate oEmbed failure for "fallbackVid" to test InnerTube microformat fallback
            if (url.includes("fallbackVid")) {
              resolve({ ok: false, json: () => Promise.resolve(null) });
              return;
            }
            resolve({
              ok: true,
              json: () => Promise.resolve({ title: "OEmbed Title " + url.slice(-15) }),
            });
            return;
          }
          if (url.includes("/youtubei/v1/player")) {
            resolve({
              ok: true,
              json: () =>
                Promise.resolve({
                  microformat: {
                    playerMicroformatRenderer: {
                      title: { simpleText: "InnerTube Original Title" },
                      ownerChannelName: "InnerTube Channel",
                    },
                  },
                }),
            });
            return;
          }
          if (url.includes("googleapis.com/youtube/v3/videos")) {
            resolve({
              ok: true,
              json: () =>
                Promise.resolve({
                  items: [
                    {
                      snippet: {
                        title: "API Title",
                        description: "Full original description from Data API",
                        channelTitle: "API Channel",
                      },
                    },
                  ],
                }),
            });
            return;
          }
          resolve({ ok: false });
        }, 15);
      });
    },
  });

  // 1. Concurrency cap test: launch 8 distinct title lookups simultaneously
  const ids = ["vid1", "vid2", "vid3", "vid4", "vid5", "vid6", "vid7", "vid8"];
  await Promise.all(ids.map((id) => exports.fetchOriginalTitle(id)));
  assert.ok(maxConcurrent <= 4, "max concurrent requests must be <= 4, got " + maxConcurrent);
  assert.ok(
    seenUrls.every((u) => !u.includes("googleapis.com")),
    "fetchOriginalTitle must NEVER call YouTube Data API even when apiKey is configured",
  );

  // 2. InnerTube fallback when oEmbed fails
  const fallbackTitle = await exports.fetchOriginalTitle("fallbackVid");
  assert.equal(fallbackTitle, "InnerTube Original Title");

  // 3. Optional Data API key used ONLY for full descriptions in fetchOriginalMetadata
  const meta = await exports.fetchOriginalMetadata("fallbackVid");
  assert.equal(meta.title, "InnerTube Original Title", "title remains keyless primary");
  assert.equal(meta.description, "Full original description from Data API");
  assert.equal(meta.descriptionSource, "youtubeDataApi");

  // 4. DOM apply + restore
  const attrs = {};
  const fakeEl = {
    textContent: "Translated Title",
    getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
    setAttribute: (k, v) => { attrs[k] = String(v); },
    removeAttribute: (k) => { delete attrs[k]; },
  };
  assert.equal(exports.applyOriginalTitleToElement(fakeEl, "InnerTube Original Title", { videoId: "fallbackVid" }), true);
  assert.equal(fakeEl.textContent, "InnerTube Original Title");
  assert.equal(exports.restoreOriginalTitleOnElement(fakeEl), true);
  assert.equal(fakeEl.textContent, "Translated Title");
});

// ===========================================================================
// 4. webosNoReloadSpeed Tests
// ===========================================================================

test("webosNoReloadSpeed: ISO-BMFF tfdt(v0 & v1) + trun + first_cts continuity across 1.0x -> 1.5x -> 2.0x -> 1.0x", () => {
  const { exports } = loadWebosNoReloadSpeed();

  // --- Version 0 (32-bit tfdt) ---
  const stateV0 = exports.createRetimerState(90000);
  const seg0 = buildMoofSegment({ tfdtVersion: 0, tfdt: 0, sampleDurations: [30000, 30000, 30000], sampleCtos: [3000, 0, 0] });
  const seg1 = buildMoofSegment({ tfdtVersion: 0, tfdt: 90000, sampleDurations: [30000, 30000, 30000], sampleCtos: [3000, 0, 0] });
  const seg2 = buildMoofSegment({ tfdtVersion: 0, tfdt: 180000, sampleDurations: [30000, 30000, 30000], sampleCtos: [3000, 0, 0] });
  const seg3 = buildMoofSegment({ tfdtVersion: 0, tfdt: 270000, sampleDurations: [30000, 30000, 30000], sampleCtos: [3000, 0, 0] });

  const out0 = parseMoofSegment(exports.retimeIsoBmffSegment(seg0, 1.0, stateV0));
  assert.equal(out0.tfdt, 0);
  assert.deepEqual(out0.sampleDurations, [30000, 30000, 30000]);
  assert.equal(out0.sampleCtos[0], 3000);
  assert.equal(stateV0.firstCts, 3000);

  const out1 = parseMoofSegment(exports.retimeIsoBmffSegment(seg1, 1.5, stateV0));
  assert.equal(out1.tfdt, 90000, "seg1 tfdt must join seamlessly with seg0 end (90000)");
  assert.deepEqual(out1.sampleDurations, [20000, 20000, 20000]);
  assert.equal(out1.sampleCtos[0], 2000);
  assert.equal(stateV0.firstCts, 92000);

  const out2 = parseMoofSegment(exports.retimeIsoBmffSegment(seg2, 2.0, stateV0));
  assert.equal(out2.tfdt, 150000, "seg2 tfdt must join seamlessly with seg1 end (90000 + 60000)");
  assert.deepEqual(out2.sampleDurations, [15000, 15000, 15000]);
  assert.equal(out2.sampleCtos[0], 1500);
  assert.equal(stateV0.firstCts, 151500);

  const out3 = parseMoofSegment(exports.retimeIsoBmffSegment(seg3, 1.0, stateV0));
  assert.equal(out3.tfdt, 195000, "seg3 tfdt must join seamlessly with seg2 end (150000 + 45000)");
  assert.deepEqual(out3.sampleDurations, [30000, 30000, 30000]);
  assert.equal(out3.sampleCtos[0], 3000);
  assert.equal(stateV0.firstCts, 198000);

  // --- Version 1 (64-bit tfdt > 2^32) ---
  const stateV1 = exports.createRetimerState(90000);
  const bigBase = 5000000000; // > 4.29 billion (requires 64-bit)
  const v1Seg0 = buildMoofSegment({ tfdtVersion: 1, tfdt: bigBase, sampleDurations: [45000, 45000] });
  const v1Seg1 = buildMoofSegment({ tfdtVersion: 1, tfdt: bigBase + 90000, sampleDurations: [45000, 45000] });

  const v1Out0 = parseMoofSegment(exports.retimeIsoBmffSegment(v1Seg0, 1.5, stateV1));
  assert.equal(v1Out0.tfdtVersion, 1);
  assert.equal(v1Out0.tfdt, bigBase);
  assert.deepEqual(v1Out0.sampleDurations, [30000, 30000]);

  const v1Out1 = parseMoofSegment(exports.retimeIsoBmffSegment(v1Seg1, 2.0, stateV1));
  assert.equal(v1Out1.tfdt, bigBase + 60000, "64-bit tfdt continuity across rate change");
  assert.deepEqual(v1Out1.sampleDurations, [22500, 22500]);
});

test("webosNoReloadSpeed: non-MP4 (WebM EBML) and invalid buffers pass through untouched", () => {
  const { exports } = loadWebosNoReloadSpeed();
  const state = exports.createRetimerState(90000);

  // WebM EBML header: 0x1A 0x45 0xDF 0xA3 ...
  const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81]);
  const res = exports.retimeIsoBmffSegment(webm, 1.5, state);
  assert.strictEqual(res, webm, "WebM buffer must pass through untouched");
  assert.equal(state.segmentCount, 0);

  // Tiny buffer
  const tiny = new Uint8Array([0, 1, 2]);
  assert.strictEqual(exports.retimeIsoBmffSegment(tiny, 2.0, state), tiny);
});

test("webosNoReloadSpeed: WSOLA time-stretching on 440Hz sine wave scales length by ~1/rate with bounded finite samples", () => {
  const { exports } = loadWebosNoReloadSpeed();
  const sampleRate = 48000;
  const durationSec = 0.25; // 12000 samples
  const len = Math.floor(sampleRate * durationSec);
  const sine = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    sine[i] = 0.7 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  }

  for (const rate of [1.5, 2.0, 0.75, 1.0]) {
    const out = exports.wsolaTimeStretch(sine, rate, { frameSize: 1024, searchRadius: 128 });
    const expectedLen = Math.round(len / rate);
    assert.ok(
      Math.abs(out.length - expectedLen) <= 2,
      `rate=${rate}: expected length ~${expectedLen}, got ${out.length}`,
    );

    let maxAbs = 0;
    let energy = 0;
    for (let i = 0; i < out.length; i++) {
      assert.equal(Number.isFinite(out[i]), true, `rate=${rate}: sample ${i} must be finite`);
      assert.ok(out[i] >= -1.0 && out[i] <= 1.0, `rate=${rate}: sample ${i} out of [-1, 1] bounds`);
      const a = Math.abs(out[i]);
      if (a > maxAbs) maxAbs = a;
      energy += out[i] * out[i];
    }
    assert.ok(energy > 10, `rate=${rate}: output audio must retain non-trivial signal energy`);
    assert.ok(maxAbs <= 1.0 && maxAbs >= 0.3, `rate=${rate}: peak amplitude should stay healthy (${maxAbs})`);
  }
});

test("webosNoReloadSpeed: MSE SourceBuffer hook, countdown HUD, and clean destroy()", () => {
  const createdNodes = {};
  const mockDoc = {
    head: { appendChild(el) { createdNodes[el.id] = el; } },
    body: { appendChild(el) { createdNodes[el.id] = el; el.parentNode = this; }, removeChild(el) { delete createdNodes[el.id]; } },
    getElementById(id) { return createdNodes[id] || null; },
    createElement(tag) { return { tagName: tag.toUpperCase(), id: "", textContent: "", parentNode: null }; },
  };

  const appendedBuffers = [];
  function MockSourceBuffer() {}
  MockSourceBuffer.prototype.appendBuffer = function (buf) {
    appendedBuffers.push(buf);
  };
  const origProtoFn = MockSourceBuffer.prototype.appendBuffer;

  const env = loadWebosNoReloadSpeed({ document: mockDoc });
  const { exports } = env;

  exports.initWebosNoReloadSpeed({
    SourceBuffer: MockSourceBuffer,
    document: mockDoc,
    forceEnable: true,
  });
  assert.notStrictEqual(MockSourceBuffer.prototype.appendBuffer, origProtoFn, "appendBuffer should be hooked");

  // Set speed to 1.5x with 3s buffered ahead -> countdown HUD shows "1.5x in 3s..."
  const hudEl = exports.updateSpeedCountdownHud(1.5, 3, { document: mockDoc });
  assert.equal(hudEl.textContent, "1.5x in 3s...");
  assert.equal(exports.formatSpeedHudText(1.5, 0), "1.5x");

  // Tick countdown down 3 -> 2 -> 1 -> "1.5x"
  assert.equal(env.intervalCbs.length, 1);
  env.intervalCbs[0].fn();
  assert.equal(hudEl.textContent, "1.5x in 2s...");
  env.intervalCbs[0].fn();
  assert.equal(hudEl.textContent, "1.5x in 1s...");
  env.intervalCbs[0].fn();
  assert.equal(hudEl.textContent, "1.5x");

  // Append an ISO-BMFF moof segment at 1.5x and verify retiming ran through the hook
  exports.setNoReloadSpeed(1.5, { document: mockDoc, showHud: false });
  const sb = new MockSourceBuffer();
  const seg = buildMoofSegment({ tfdtVersion: 0, tfdt: 0, sampleDurations: [30000, 30000] });
  sb.appendBuffer(seg);
  assert.equal(appendedBuffers.length, 1);
  const parsed = parseMoofSegment(appendedBuffers[0]);
  assert.deepEqual(parsed.sampleDurations, [20000, 20000]);

  // Destroy restores SourceBuffer.prototype.appendBuffer cleanly
  exports.destroyWebosNoReloadSpeed({ document: mockDoc });
  assert.strictEqual(MockSourceBuffer.prototype.appendBuffer, origProtoFn, "destroy must restore original appendBuffer");
  assert.equal(exports.getNoReloadSpeed(), 1.0);
});

// ===========================================================================
// 5. ES5 & Chromium 47 CSS Invariant Audit
// ===========================================================================

test("Batch 3B source files adhere to ES5-safe syntax and Chromium 47 CSS invariants", () => {
  const files = [
    "mods/shared/boundedLru.js",
    "mods/features/sessionStability.js",
    "mods/features/originalTitles.js",
    "mods/features/webosNoReloadSpeed.js",
  ];
  for (const rel of files) {
    const src = read(rel).replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(!/\bconst\s+/.test(src), `${rel} must not use const`);
    assert.ok(!/\blet\s+/.test(src), `${rel} must not use let`);
    assert.ok(!/=>/.test(src), `${rel} must not use arrow functions`);
    assert.ok(!/\bclass\s+[A-Za-z]/.test(src), `${rel} must not use ES6 class syntax`);
    assert.ok(!/backdrop-filter\s*:/i.test(src), `${rel} must not use backdrop-filter`);
    assert.ok(!/\bclamp\s*\(/i.test(src), `${rel} must not use CSS clamp()`);
    assert.ok(!/\binset\s*:/i.test(src), `${rel} must not use CSS inset:`);
  }
});
