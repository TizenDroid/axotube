"use strict";

const test = require("node:test");
const { injectRuntimeBuses } = require("./support/runtime-buses.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const http = require("node:http");
const chrome47 = require("./support/chrome47.cjs");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");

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

// ============================================================================
// 1. apiClient.js: async retries, NO circuit breaker, 404/4xx no-retry,
//    single-flight dedup, and live latency telemetry
// ============================================================================
function loadApiClient(extraCtx = {}) {
  const win = { __axotubeDisableDiagnosticsPost: true };
  const ctx = injectRuntimeBuses(chrome47.createContext(
    Object.assign(
      {
        window: win,
        location: { protocol: "http:" },
        console,
        Date,
        Map,
        Promise,
        setTimeout,
        clearTimeout,
        getJSON: () => ({ promise: Promise.resolve(null), abort() {} }),
      },
      extraCtx,
    ),
  ));
  ctx.window = win;
  const src =
    stripModuleSyntax(read("mods/shared/apiClient.js")) +
    "\n;globalThis.__exports = { requestJsonWithRetry, getApiStats, resetApiClientState, DEFAULT_MAX_RETRIES, DEFAULT_BACKOFF_MS };";
  vm.runInContext(stripModuleSyntax(read("mods/core/runtimeState.js")) + "\n;exposeDebugHandle(window);\n" + src, ctx, { filename: "mods/shared/apiClient.js" });
  return { exports: ctx.__exports, win };
}

test("apiClient: retries transient errors up to maxRetries then stops, with NO host lockout", async () => {
  const { exports: api, win } = loadApiClient();
  let attempts = 0;

  // Video 1: fails all 3 attempts (initial + 2 retries) with 503
  const req1 = api.requestJsonWithRetry("https://sponsor.ajay.app/api/skipSegments?videoID=vidFail1111", {
    service: "sponsorblock",
    maxRetries: 2,
    backoffMs: [5, 10],
    fetcher() {
      attempts += 1;
      return {
        promise: Promise.reject(new Error("HTTP 503 for sponsorblock")),
        abort() {},
      };
    },
  });

  await assert.rejects(() => req1.promise, /HTTP 503/);
  assert.equal(attempts, 3, "should try initial + 2 retries");
  assert.equal(win.__AXOTUBE__.apiStats.sponsorblock.fail, 1);
  assert.equal(win.__AXOTUBE__.apiStats.sponsorblock.lastStatus, 503);

  // Video 2 to the SAME host immediately succeeds (proves NO circuit breaker / host lockout!)
  let attempts2 = 0;
  const req2 = api.requestJsonWithRetry("https://sponsor.ajay.app/api/skipSegments?videoID=vidPass2222", {
    service: "sponsorblock",
    maxRetries: 2,
    backoffMs: [5, 10],
    fetcher() {
      attempts2 += 1;
      if (attempts2 === 1) {
        return { promise: Promise.reject(new Error("network error")), abort() {} };
      }
      return { promise: Promise.resolve([{ category: "sponsor", segment: [10, 20] }]), abort() {} };
    },
  });

  const data = await req2.promise;
  assert.equal(attempts2, 2, "retried once on transient network error then succeeded");
  assert.equal(data.length, 1);
  assert.equal(win.__AXOTUBE__.apiStats.sponsorblock.ok, 1);
  assert.equal(win.__AXOTUBE__.apiStats.sponsorblock.lastStatus, 200);
  assert.equal(typeof win.__AXOTUBE__.apiStats.sponsorblock.lastLatencyMs, "number");
  assert.equal(typeof win.__AXOTUBE__.apiStats.sponsorblock.lastCheckedAt, "number");
});

test("apiClient: does NOT retry 404 (resolves null) or 4xx errors", async () => {
  const { exports: api, win } = loadApiClient();

  // 404 via getJSON resolves null immediately
  let calls404 = 0;
  const r404 = api.requestJsonWithRetry("https://returnyoutubedislikeapi.com/votes?videoId=notfound404", {
    service: "ryd",
    maxRetries: 2,
    backoffMs: [5, 10],
    fetcher() {
      calls404 += 1;
      return { promise: Promise.resolve(null), abort() {} };
    },
  });
  const res404 = await r404.promise;
  assert.equal(res404, null);
  assert.equal(calls404, 1);
  assert.equal(win.__AXOTUBE__.apiStats.ryd.ok, 1);
  assert.equal(win.__AXOTUBE__.apiStats.ryd.lastStatus, 404);

  // 400 rejects immediately without retrying
  let calls400 = 0;
  const r400 = api.requestJsonWithRetry("https://returnyoutubedislikeapi.com/votes?videoId=badreq40000", {
    service: "ryd",
    maxRetries: 2,
    backoffMs: [5, 10],
    fetcher() {
      calls400 += 1;
      return { promise: Promise.reject(new Error("HTTP 400 for ryd")), abort() {} };
    },
  });
  await assert.rejects(() => r400.promise, /HTTP 400/);
  assert.equal(calls400, 1, "4xx must never be retried");
  assert.equal(win.__AXOTUBE__.apiStats.ryd.fail, 1);
  assert.equal(win.__AXOTUBE__.apiStats.ryd.lastStatus, 400);
});

test("apiClient: single-flight in-flight deduplication shares one request and ref-counts abort", async () => {
  const { exports: api } = loadApiClient();
  let fetchCount = 0;
  let abortedUnderlying = 0;
  let resolveFetch = null;

  const url = "https://sponsor.ajay.app/api/branding?videoID=dedupVid123";
  const fetcher = () => {
    fetchCount += 1;
    return {
      promise: new Promise((resolve) => {
        resolveFetch = resolve;
      }),
      abort() {
        abortedUnderlying += 1;
      },
    };
  };

  const caller1 = api.requestJsonWithRetry(url, { service: "dearrow", fetcher });
  const caller2 = api.requestJsonWithRetry(url, { service: "dearrow", fetcher });

  assert.equal(fetchCount, 1, "concurrent callers for same key must share a single HTTP request");

  // Aborting caller1 must NOT abort underlying request because caller2 is still active
  caller1.abort();
  await assert.rejects(() => caller1.promise, /aborted/);
  assert.equal(abortedUnderlying, 0, "underlying request stays alive for remaining caller");

  resolveFetch({ titles: [{ title: "Clean Title", votes: 5 }] });
  const data2 = await caller2.promise;
  assert.equal(data2.titles[0].title, "Clean Title");
});

// ============================================================================
// 2. focusPrefetch.js: 400ms dwell debounce, rapid focus cancel, Perf Mode skip
// ============================================================================
function loadFocusPrefetch({ perfMode = false } = {}) {
  let now = 10000;
  const timers = new Map();
  let nextId = 1;
  let perf = perfMode;
  const sbCalls = [];
  const rydCalls = [];
  const docListeners = {};
  let focusedEl = null;

  const doc = {
    readyState: "complete",
    body: {},
    getElementById: () => null,
    querySelector: (sel) => (sel === ".zylon-focus" ? focusedEl : null),
    addEventListener(type, fn) {
      (docListeners[type] = docListeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      if (!docListeners[type]) return;
      docListeners[type] = docListeners[type].filter((f) => f !== fn);
    },
  };

  const configListeners = [];
  const ctx = injectRuntimeBuses(chrome47.createContext({
    document: doc,
    console,
    Date: { now: () => now },
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    isPerformanceMode: () => perf,
    extractVideoIdFromThumbnailUrl: (url) => {
      const m = /\/vi\/([a-zA-Z0-9_-]{11})\//.exec(url || "");
      return m ? m[1] : null;
    },
    prefetchSponsorBlock: (id) => sbCalls.push(id),
    prefetchReturnDislike: (id) => rydCalls.push(id),
    configChangeEmitter: {
      addEventListener(type, fn) {
        configListeners.push(fn);
      },
    },
  }));

  const src =
    stripModuleSyntax(read("mods/features/focusPrefetch.js")) +
    "\n;globalThis.__exports = { FOCUS_DWELL_MS, extractVideoIdFromTile, createFocusPrefetcher };";
  vm.runInContext(src + "\n;initFocusPrefetch();", ctx, { filename: "mods/features/focusPrefetch.js" });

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

  // Run initial 1000ms boot timer
  advance(1000);

  return {
    exports: ctx.__exports,
    sbCalls,
    rydCalls,
    advance,
    setPerfMode(v) {
      perf = v;
      for (const fn of configListeners) fn({ detail: { key: "enablePerformanceMode" } });
    },
    focusTile(videoId) {
      const tile = {
        isConnected: true,
        getAttribute: () => null,
        querySelector: (sel) =>
          sel === "img" ? { src: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` } : null,
        querySelectorAll: () => [],
        contains: () => false,
        closest: () => null,
      };
      focusedEl = tile;
      for (const fn of docListeners.focusin || []) fn({ target: tile });
      return tile;
    },
  };
}

test("focusPrefetch: 400ms dwell triggers SponsorBlock + RYD prefetch; rapid scroll cancels cleanly", () => {
  const env = loadFocusPrefetch({ perfMode: false });
  assert.equal(env.exports.FOCUS_DWELL_MS, 400);

  // Rapid scroll across 3 tiles (< 400ms each) -> 0 prefetches
  env.focusTile("aaaaaaaaaaa");
  env.advance(150);
  env.focusTile("bbbbbbbbbbb");
  env.advance(200);
  env.focusTile("ccccccccccc");
  env.advance(399);
  assert.deepEqual(env.sbCalls, [], "must not prefetch before 400ms dwell");
  assert.deepEqual(env.rydCalls, [], "must not prefetch before 400ms dwell");

  // 1ms more completes the 400ms dwell on tile C
  env.advance(1);
  assert.deepEqual(env.sbCalls, ["ccccccccccc"]);
  assert.deepEqual(env.rydCalls, ["ccccccccccc"]);
});

test("focusPrefetch: automatically pauses when enablePerformanceMode is enabled", () => {
  const env = loadFocusPrefetch({ perfMode: true });
  env.focusTile("ddddddddddd");
  env.advance(1000);
  assert.deepEqual(env.sbCalls, [], "Performance Mode must skip SponsorBlock prefetch");
  assert.deepEqual(env.rydCalls, [], "Performance Mode must skip RYD prefetch");

  // Disable Performance Mode -> prefetch resumes
  env.setPerfMode(false);
  env.focusTile("eeeeeeeeeee");
  env.advance(400);
  assert.deepEqual(env.sbCalls, ["eeeeeeeeeee"]);
  assert.deepEqual(env.rydCalls, ["eeeeeeeeeee"]);

  // Re-enable Performance Mode mid-dwell -> cancels pending timer
  env.focusTile("fffffffffff");
  env.advance(200);
  env.setPerfMode(true);
  env.advance(500);
  assert.deepEqual(env.sbCalls, ["eeeeeeeeeee"], "re-enabling Performance Mode cancels pending dwell");
});

// ============================================================================
// 3. Long-Press "Video Details" Modal + resolveCommand.js wiring
// ============================================================================
test("longPressMenu + ytUI + videoDetailsModal + resolveCommand: Video Details menu & modal formatting", async () => {
  // Verify resolveCommand handles AXO_VIDEO_DETAILS
  const resolveSrc = read("mods/resolveCommand.js");
  assert.ok(resolveSrc.includes('case "AXO_VIDEO_DETAILS":'), "resolveCommand must handle AXO_VIDEO_DETAILS");
  assert.ok(resolveSrc.includes("showVideoDetailsModal(parameters)"), "resolveCommand must invoke showVideoDetailsModal");

  // Verify en.json translation keys exist
  const en = JSON.parse(read("mods/translations/resources/en.json"));
  assert.equal(en.menu.videoDetails, "Video Details");
  assert.equal(en.videoDetails.close, "Close");

  // Run longPressMenu with real ytUI helpers
  const enLookup = (key) => key.split(".").reduce((o, k) => (o && o[k] !== undefined ? o[k] : undefined), en);
  const modalCalls = [];
  const ctx = injectRuntimeBuses(chrome47.createContext({
    console,
    Promise,
    configRead: (k) => k === "enableLongPress",
    cloneJSON: (v) => JSON.parse(JSON.stringify(v)),
    t: enLookup,
    dispatchNativeCommand: () => {},
    hasNativeResolver: () => true,
    formatDislikeCount: (n) => (n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "K" : String(n)),
    deArrowTitleFor: (d) => (d && d.titles && d.titles[0] ? d.titles[0].title : null),
    getDeArrowData: () => ({ titles: [{ title: "Clean DeArrow Title", votes: 10 }] }),
    getOriginalTile: () => ({ title: "CLICKBAIT ORIGINAL TITLE!!!" }),
    getCachedVoteData: () => undefined,
    fetchVoteData: () => Promise.resolve({ likes: 9750, dislikes: 250, rating: 4.9 }),
    getCachedSponsorBlockSegments: () => null,
    fetchSponsorBlockSegments: () =>
      Promise.resolve([
        { category: "sponsor", start: 10, end: 40 },
        { category: "intro", start: 0, end: 5 },
      ]),
  }));

  vm.runInContext(stripModuleSyntax(read("mods/ui/ytUI.js")), ctx, { filename: "mods/ui/ytUI.js" });
  vm.runInContext(
    stripModuleSyntax(read("mods/shared/lockupHelper.js")) +
    "\n" +
    stripModuleSyntax(read("mods/features/longPressMenu.js")) +
      "\n;globalThis.addLongPress = addLongPress; globalThis.makeVideoDetailsPayload = makeVideoDetailsPayload;",
    ctx,
    { filename: "mods/features/longPressMenu.js" },
  );
  vm.runInContext(
    stripModuleSyntax(read("mods/features/videoDetailsModal.js")) +
      "\n;globalThis.showVideoDetailsModal = showVideoDetailsModal; globalThis.buildVideoDetailsPayload = buildVideoDetailsPayload;",
    ctx,
    { filename: "mods/features/videoDetailsModal.js" },
  );

  // Test native menu gets Video Details appended (and deduped on second pass)
  const tile = {
    tileRenderer: {
      style: "TILE_STYLE_YTLR_DEFAULT",
      contentId: "detVid12345",
      onSelectCommand: { watchEndpoint: { videoId: "detVid12345" } },
      header: {
        tileHeaderRenderer: {
          thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/vi/detVid12345/hqdefault.jpg", width: 480 }] },
          thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { text: { simpleText: "12:34" } } }],
        },
      },
      metadata: {
        tileMetadataRenderer: {
          title: { simpleText: "Clean DeArrow Title" },
          lines: [
            { lineRenderer: { items: [{ lineItemRenderer: { text: { simpleText: "Tech Channel" } } }] } },
            { lineRenderer: { items: [{ lineItemRenderer: { text: { simpleText: "120K views · 2 days ago" } } }] } },
          ],
        },
      },
      onLongPressCommand: {
        showMenuCommand: {
          menu: {
            menuRenderer: {
              items: [{ menuServiceItemRenderer: { text: { runs: [{ text: "Not interested" }] } } }],
            },
          },
        },
      },
    },
  };

  ctx.addLongPress([tile]);
  ctx.addLongPress([tile]); // idempotency check
  const menuItems = tile.tileRenderer.onLongPressCommand.showMenuCommand.menu.menuRenderer.items;
  const labels = menuItems.map((m) => m.menuServiceItemRenderer.text.runs[0].text);
  assert.deepEqual(labels, ["Not interested", "Add to Queue", "Video Details"]);

  const detailsAction = menuItems[2].menuServiceItemRenderer.serviceEndpoint.signalAction.customAction;
  assert.equal(detailsAction.action, "AXO_VIDEO_DETAILS");
  assert.equal(detailsAction.parameters.duration, "12:34");
  assert.equal(detailsAction.parameters.channel, "Tech Channel");

  // Open modal -> renders initial loading state, then updates with RYD + SponsorBlock data
  ctx.showVideoDetailsModal(detailsAction.parameters, {
    showModal: (header, content, id, update) => modalCalls.push({ header, content, id, update }),
  });

  // Let async RYD + SponsorBlock promises settle
  await new Promise((r) => setTimeout(r, 15));

  assert.ok(modalCalls.length >= 2, "modal should open immediately and update asynchronously");
  const finalCall = modalCalls[modalCalls.length - 1];
  assert.equal(finalCall.update, true);
  const renderedItems = finalCall.content.overlayPanelItemListRenderer.items.map((it) => ({
    title: it.compactLinkRenderer.title && it.compactLinkRenderer.title.simpleText,
    subtitle: it.compactLinkRenderer.subtitle && it.compactLinkRenderer.subtitle.simpleText,
  }));

  assert.ok(renderedItems.some((r) => r.title === "DeArrow title" && r.subtitle === "Clean DeArrow Title"));
  assert.ok(renderedItems.some((r) => r.title === "Original title" && r.subtitle === "CLICKBAIT ORIGINAL TITLE!!!"));
  assert.ok(renderedItems.some((r) => r.title === "Channel" && r.subtitle.includes("Tech Channel") && r.subtitle.includes("12:34")));
  assert.ok(renderedItems.some((r) => r.title === "Ratings (RYD)" && r.subtitle.includes("9.8K likes") && r.subtitle.includes("250 dislikes") && r.subtitle.includes("97.5% approval")));
  assert.ok(renderedItems.some((r) => r.title === "SponsorBlock" && r.subtitle.includes("2 segments") && r.subtitle.includes("sponsored segment") && r.subtitle.includes("intro")));
  assert.ok(renderedItems.some((r) => r.title === "Close"));
});

// ============================================================================
// 4. onePressMode.js: Progressive Seek (5->15->30->60) & Hold-OK 2x + blur
// ============================================================================
function loadOnePress({ playing = true, start = 200, duration = 600, rate = 1.25 } = {}) {
  let now = 1000000;
  const timers = new Map();
  let nextId = 1;
  const listeners = {};
  const toasts = [];
  const video = { currentTime: start, duration, paused: !playing, playbackRate: rate };
  video.pause = () => (video.paused = true);
  video.play = () => (video.paused = false);

  const hidden = { display: "block", visibility: "hidden", opacity: "0" };
  const bar = { getAttribute: () => null, classList: { contains: () => false }, parentNode: null, getClientRects: () => [{}] };
  const win = {
    location: { hash: "#/watch?v=abc12345678" },
    addEventListener(type, fn, capture) {
      (listeners[type] = listeners[type] || []).push({ fn, capture });
    },
    getComputedStyle: () => hidden,
  };
  const doc = {
    querySelector: (sel) => (sel === "ytlr-progress-bar" ? bar : null),
    querySelectorAll: () => [],
    getElementById: () => null,
  };
  const player = {
    setPlaybackRate(r) {
      video.playbackRate = r;
    },
  };
  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    console,
    configRead: (k) => k === "enableOnePressMode",
    getCurrentVideo: () => video,
    getCurrentPlayer: () => player,
    showToast: (title, sub) => toasts.push({ title, sub }),
    Date: { now: () => now },
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn, every: ms });
      return id;
    },
    clearInterval: (id) => timers.delete(id),
  }));
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/scheduler.js")), ctx, { filename: "mods/shared/scheduler.js" });
  const src =
    stripModuleSyntax(read("mods/features/onePressMode.js")) +
    "\n;globalThis.__exports = { PROGRESSIVE_SEEK_STEPS_S, OK_HOLD_MS, nextProgressiveSeekStep, resetProgressiveSeek };";
  vm.runInContext(src + "\n;initOnePressMode();", ctx, { filename: "mods/features/onePressMode.js" });

  const fire = (type, code) => {
    const ev = {
      keyCode: code,
      stopped: false,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {
        this.stopped = true;
      },
    };
    for (const l of listeners[type] || []) l.fn(ev);
    return ev;
  };
  const advance = (ms) => {
    const end = now + ms;
    for (;;) {
      let next = null;
      for (const [id, t] of timers) {
        if (t.at <= end && (!next || t.at < next.t.at)) next = { id, t };
      }
      if (!next) break;
      now = next.t.at;
      if (next.t.every) next.t.at += next.t.every;
      else timers.delete(next.id);
      next.t.fn();
    }
    now = end;
  };
  return { video, toasts, fire, advance, exports: ctx.__exports };
}

test("onePressMode: progressive seek acceleration escalates 5 -> 15 -> 30 -> 60 and resets on keyup/direction/blur", () => {
  const r = loadOnePress({ start: 300, duration: 600, playing: true });
  assert.deepEqual(Array.from(r.exports.PROGRESSIVE_SEEK_STEPS_S), [5, 15, 30, 60]);

  // Hold Left: initial tap -10 -> 290, then after 1000ms ticks every 300ms: -5 (285), -15 (270), -30 (240), -60 (180)
  r.fire("keydown", 37);
  assert.equal(r.video.currentTime, 290);
  r.advance(1000 + 300);
  assert.equal(r.video.currentTime, 285, "tick 1: -5s");
  r.advance(300);
  assert.equal(r.video.currentTime, 270, "tick 2: -15s");
  r.advance(300);
  assert.equal(r.video.currentTime, 240, "tick 3: -30s");
  r.advance(300);
  assert.equal(r.video.currentTime, 180, "tick 4: -60s");

  // keyup resets back to 5s
  r.fire("keyup", 37);
  assert.equal(r.exports.nextProgressiveSeekStep(-1), 5, "resets to 5s after keyup");
  assert.equal(r.exports.nextProgressiveSeekStep(-1), 15);
  // direction change resets to 5s
  assert.equal(r.exports.nextProgressiveSeekStep(1), 5, "resets to 5s on direction change");
  assert.equal(r.exports.nextProgressiveSeekStep(1), 15);
  // window blur resets to 5s
  r.fire("blur");
  assert.equal(r.exports.nextProgressiveSeekStep(1), 5, "resets to 5s on window blur");
});

test("onePressMode: Hold-OK (>= 350ms) sets 2x speed with indicator and restores prior rate on keyup & blur", () => {
  const r = loadOnePress({ playing: true, rate: 1.25 });
  assert.equal(r.exports.OK_HOLD_MS, 650);

  // Hold OK for 700ms while playing -> 2x speed, does NOT pause
  r.fire("keydown", 13);
  r.advance(700);
  assert.equal(r.video.playbackRate, 2);
  assert.equal(r.video.paused, false);
  assert.ok(r.toasts.some((t) => t.title === "2x"), "should show 2x indicator");

  // keyup restores prior 1.25x rate without toggling pause
  r.fire("keyup", 13);
  assert.equal(r.video.playbackRate, 1.25);
  assert.equal(r.video.paused, false);

  // Hold OK again, then window blur -> immediately restores 1.25x rate
  r.advance(200);
  r.fire("keydown", 13);
  r.advance(700);
  assert.equal(r.video.playbackRate, 2);
  r.fire("blur");
  assert.equal(r.video.playbackRate, 1.25, "blur must immediately restore saved playbackRate");

  // Short OK tap (< 350ms) cleanly toggles play/pause
  r.advance(200);
  r.fire("keydown", 13);
  r.advance(100);
  r.fire("keyup", 13);
  assert.equal(r.video.paused, true, "short OK tap toggles pause");
});

// ============================================================================
// 5. Watch-page suggestion title readability CSS in mods/ui/ui.css
// ============================================================================
test("ui.css: watch-page suggestion tile readability rules are high-contrast and Chrome 47 safe", () => {
  const css = read("mods/ui/ui.css");
  assert.ok(css.includes("ytlr-watch-next-shelf"), "targets ytlr-watch-next-shelf");
  assert.ok(css.includes("ytlr-pivot-shelf-renderer"), "targets ytlr-pivot-shelf-renderer");
  assert.ok(css.includes("ytlr-watch-metadata"), "targets ytlr-watch-metadata");
  assert.ok(css.includes("ytlr-tile-renderer"), "targets ytlr-tile-renderer");
  assert.ok(css.includes("#ffffff"), "uses high-contrast #ffffff title color");
  assert.ok(/font-weight:\s*600/.test(css), "uses font-weight: 600");
  assert.ok(/text-shadow:\s*0 1px 3px rgba\(0,\s*0,\s*0,\s*0\.85\)/.test(css), "uses legibility text-shadow");
  assert.ok(/line-height:\s*1\.25/.test(css), "uses clean line-height: 1.25");
  assert.ok(css.includes("background:transparent!important") || css.includes("linear-gradient("), "keeps suggestion shelf transparent or uses gradient");
  // Chrome 38-47 CSS safety check
  assert.ok(!/\binset\s*:/.test(css), "must not use post-Chrome-47 inset shorthand");
  assert.ok(!/\bclamp\s*\(/.test(css), "must not use post-Chrome-47 clamp()");
  assert.ok(!/:has\s*\(/.test(css), "must not use post-Chrome-47 :has()");
});

// ============================================================================
// 6. Diagnostics API latency endpoint (POST /axotube/diagnostics/apis)
//    & service/diagnostics.js summary/export + diagnostics.html
// ============================================================================
test("diagnostics.js & proxy.js: stores, summarizes, and exports third-party API latency", () => {
  const diagnostics = require(path.join(ROOT, "service/diagnostics.js"));
  diagnostics.setApiStats({
    sponsorblock: { ok: 4, fail: 1, lastLatencyMs: 142, lastStatus: 200, lastCheckedAt: 1700000000000 },
    dearrow: { ok: 2, fail: 0, lastLatencyMs: 88, lastStatus: 200, lastCheckedAt: 1700000001000 },
    ryd: { ok: 3, fail: 0, lastLatencyMs: 215, lastStatus: 200, lastCheckedAt: 1700000002000 },
  });

  const sum = diagnostics.summary();
  assert.equal(sum.apis.sponsorblock.lastLatencyMs, 142);
  assert.equal(sum.apis.sponsorblock.ok, 4);
  assert.equal(sum.apis.dearrow.lastLatencyMs, 88);
  assert.equal(sum.apis.ryd.lastLatencyMs, 215);

  const txt = diagnostics.exportText("192.168.1.50");
  assert.ok(txt.includes("apis:"), "exportText must include apis section");
  assert.ok(txt.includes("sponsorblock: 142 ms"), "exportText must include sponsorblock latency");
  assert.ok(txt.includes("dearrow: 88 ms"), "exportText must include dearrow latency");
  assert.ok(txt.includes("ryd: 215 ms"), "exportText must include ryd latency");

  // Verify proxy.js exposes POST /axotube/diagnostics/apis and diagnostics.html renders Third-party APIs
  const proxySrc = read("service/routes/diagnostics.js");
  assert.ok(proxySrc.includes('app.post("/axotube/diagnostics/apis"'), "diagnostics routes must expose POST /axotube/diagnostics/apis");
  const diagHtml = read("service/web/diagnostics.html");
  assert.ok(diagHtml.includes("Third-party APIs"), "diagnostics.html must show Third-party APIs panel");
  assert.ok(diagHtml.includes('id="apis"'), "diagnostics.html must render #apis definition list");
});

// ============================================================================
// 7. Pass 2 audit regression tests
// ============================================================================
test("apiClient (Pass 2): synchronous fetcher throw cleans up inFlight; diagnostics POST skips webOS & non-loopback", async () => {
  // 1) Synchronous throw must NOT leave a stuck entry in inFlight
  const { exports: api } = loadApiClient();
  let calls = 0;
  const url = "https://sponsor.ajay.app/api/skipSegments?videoID=syncThrow11";
  const r1 = api.requestJsonWithRetry(url, {
    service: "sponsorblock",
    maxRetries: 0,
    fetcher() {
      calls += 1;
      if (calls === 1) throw new Error("HTTP 400 sync throw");
      return { promise: Promise.resolve([{ category: "sponsor", segment: [1, 2] }]), abort() {} };
    },
  });
  await assert.rejects(() => r1.promise, /HTTP 400/);

  const r2 = api.requestJsonWithRetry(url, {
    service: "sponsorblock",
    maxRetries: 0,
    fetcher() {
      calls += 1;
      return { promise: Promise.resolve([{ category: "sponsor", segment: [1, 2] }]), abort() {} };
    },
  });
  const data = await r2.promise;
  assert.equal(calls, 2, "second call must not reuse stuck synchronous-throw entry");
  assert.equal(data.length, 1);

  // 2) Diagnostics POST is skipped on https://www.youtube.com and on webOS, and fires on http://localhost
  function runPostCheck({ hostname, webOS = false }) {
    const sent = [];
    function FakeXHR() {
      this.open = (method, targetUrl) => {
        this._method = method;
        this._url = targetUrl;
      };
      this.setRequestHeader = () => {};
      this.send = (body) => {
        sent.push({ method: this._method, url: this._url, body });
      };
    }
    const win = webOS ? { webOSSystem: {} } : {};
    const ctx = injectRuntimeBuses(chrome47.createContext({
      window: win,
      location: { protocol: "https:", hostname },
      XMLHttpRequest: FakeXHR,
      console,
      Date,
      Map,
      Promise,
      setTimeout,
      clearTimeout,
      getJSON: () => ({ promise: Promise.resolve({ ok: true }), abort() {} }),
    }));
    ctx.window = win;
    const code =
      stripModuleSyntax(read("mods/shared/apiClient.js")) +
      "\n;globalThis.__exports = { requestJsonWithRetry };";
    vm.runInContext(code, ctx, { filename: "mods/shared/apiClient.js" });
    return ctx.__exports
      .requestJsonWithRetry("https://returnyoutubedislikeapi.com/votes?videoId=postCheck11", {
        service: "ryd",
        fetcher: () => ({ promise: Promise.resolve({ dislikes: 10 }), abort() {} }),
      })
      .promise.then(() => sent);
  }

  assert.equal((await runPostCheck({ hostname: "www.youtube.com" })).length, 0, "must skip POST on www.youtube.com");
  assert.equal((await runPostCheck({ hostname: "localhost", webOS: true })).length, 0, "must skip POST on webOS");
  const localSent = await runPostCheck({ hostname: "localhost", webOS: false });
  assert.equal(localSent.length, 1, "must POST on localhost proxy");
  assert.equal(localSent[0].url, "/axotube/diagnostics/apis");
});

test("focusPrefetch (Pass 2): Chrome 38 fallback walks parentNode when Element.closest is unavailable", () => {
  const env = loadFocusPrefetch({ perfMode: false });
  const tile = {
    tagName: "YTLR-TILE-RENDERER",
    isConnected: true,
    getAttribute: () => null,
    querySelector: (sel) =>
      sel === "img" ? { src: "https://i.ytimg.com/vi/chrome38vid/hqdefault.jpg" } : null,
    querySelectorAll: () => [],
    contains: () => true,
  };
  const childWithoutClosest = {
    tagName: "SPAN",
    parentNode: tile,
    // No .closest method (Chrome 38-40)
  };
  const prefetcher = env.exports.createFocusPrefetcher({
    document: {
      querySelector: () => tile,
      addEventListener(type, fn) {
        this._fn = fn;
      },
      removeEventListener() {},
    },
    isPerformanceMode: () => false,
    prefetchSponsorBlock: (id) => env.sbCalls.push(id),
    prefetchReturnDislike: (id) => env.rydCalls.push(id),
    dwellMs: 400,
  });
  prefetcher.start();
  // Trigger focusin on child node without .closest
  const docRef = prefetcher;
  assert.ok(docRef.isActive());
  // Use scheduleForTarget via focusin listener captured on custom doc
  let capturedFocusIn = null;
  const customDoc = {
    querySelector: () => tile,
    addEventListener(type, fn) {
      if (type === "focusin") capturedFocusIn = fn;
    },
    removeEventListener() {},
  };
  const sb = [];
  const ryd = [];
  const p2 = env.exports.createFocusPrefetcher({
    document: customDoc,
    isPerformanceMode: () => false,
    prefetchSponsorBlock: (id) => sb.push(id),
    prefetchReturnDislike: (id) => ryd.push(id),
    dwellMs: 400,
  });
  p2.start();
  capturedFocusIn({ target: childWithoutClosest });
  env.advance(400);
  assert.deepEqual(sb, ["chrome38vid"]);
  assert.deepEqual(ryd, ["chrome38vid"]);
  p2.stop();
  prefetcher.stop();
});

test("videoDetailsModal (Pass 2): closing modal via Back while RYD/SB fetches are in flight keeps modal closed", async () => {
  const en = JSON.parse(read("mods/translations/resources/en.json"));
  const enLookup = (key) => key.split(".").reduce((o, k) => (o && o[k] !== undefined ? o[k] : undefined), en);
  let resolveRyd = null;
  let resolveSb = null;
  const modalCalls = [];
  const winListeners = {};
  const fakeWin = {
    addEventListener(type, fn) {
      (winListeners[type] = winListeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      if (!winListeners[type]) return;
      winListeners[type] = winListeners[type].filter((f) => f !== fn);
    },
  };

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: fakeWin,
    console,
    Promise,
    t: enLookup,
    dispatchNativeCommand: () => {},
    hasNativeResolver: () => true,
    formatDislikeCount: (n) => String(n),
    deArrowTitleFor: () => null,
    getDeArrowData: () => null,
    getOriginalTile: () => null,
    getCachedVoteData: () => undefined,
    fetchVoteData: () => new Promise((r) => { resolveRyd = r; }),
    getCachedSponsorBlockSegments: () => null,
    fetchSponsorBlockSegments: () => new Promise((r) => { resolveSb = r; }),
  }));
  ctx.window = fakeWin;
  vm.runInContext(stripModuleSyntax(read("mods/ui/ytUI.js")), ctx, { filename: "mods/ui/ytUI.js" });
  vm.runInContext(
    stripModuleSyntax(read("mods/features/videoDetailsModal.js")) +
      "\n;globalThis.showVideoDetailsModal = showVideoDetailsModal; globalThis.dismissVideoDetailsModal = dismissVideoDetailsModal;",
    ctx,
    { filename: "mods/features/videoDetailsModal.js" },
  );

  ctx.showVideoDetailsModal(
    { videoId: "closeTest11", title: "Test Video", channel: "Chan" },
    { showModal: (header, content, id, update) => modalCalls.push({ id, update }) },
  );
  assert.equal(modalCalls.length, 1, "initial modal opens");
  assert.equal(modalCalls[0].update, false);

  // User presses Back (Escape / keyCode 27) while async fetches are still pending
  for (const fn of (winListeners.keydown || []).slice()) fn({ keyCode: 27, key: "Escape" });

  // Now both async fetches resolve late
  resolveRyd({ likes: 100, dislikes: 5, rating: 4.8 });
  resolveSb([{ category: "sponsor", start: 5, end: 15 }]);
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(modalCalls.length, 1, "closed modal MUST NOT pop back open when async fetches finish");
  assert.equal((winListeners.keydown || []).length, 0, "dismiss listener cleaned up after Back");

  // Also verify resolveCommand.js wires dismissVideoDetailsModal on POPUP_BACK
  const resolveSrc = read("mods/resolveCommand.js");
  assert.ok(resolveSrc.includes("dismissVideoDetailsModal"), "resolveCommand must dismiss Video Details modal on POPUP_BACK");
});

test("onePressMode (Pass 2): visibilitychange (document.hidden = true) immediately restores 2x rate & resets progressive seek", () => {
  let now = 1000000;
  const timers = new Map();
  let nextId = 1;
  const winListeners = {};
  const docListeners = {};
  const video = { currentTime: 200, duration: 600, paused: false, playbackRate: 1.5 };
  video.pause = () => (video.paused = true);
  video.play = () => (video.paused = false);

  const hidden = { display: "block", visibility: "hidden", opacity: "0" };
  const bar = { getAttribute: () => null, classList: { contains: () => false }, parentNode: null, getClientRects: () => [{}] };
  const win = {
    location: { hash: "#/watch?v=visTest1234" },
    addEventListener(type, fn, capture) {
      (winListeners[type] = winListeners[type] || []).push({ fn, capture });
    },
    getComputedStyle: () => hidden,
  };
  const doc = {
    hidden: false,
    querySelector: (sel) => (sel === "ytlr-progress-bar" ? bar : null),
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener(type, fn) {
      (docListeners[type] = docListeners[type] || []).push(fn);
    },
  };
  const player = { setPlaybackRate(r) { video.playbackRate = r; } };
  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    console,
    configRead: (k) => k === "enableOnePressMode",
    getCurrentVideo: () => video,
    getCurrentPlayer: () => player,
    showToast: () => {},
    Date: { now: () => now },
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn, every: ms }); return id; },
    clearInterval: (id) => timers.delete(id),
  }));
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/scheduler.js")), ctx, { filename: "mods/shared/scheduler.js" });
  vm.runInContext(
    stripModuleSyntax(read("mods/features/onePressMode.js")) +
      "\n;initOnePressMode();globalThis.__exports = { nextProgressiveSeekStep };",
    ctx,
    { filename: "mods/features/onePressMode.js" },
  );

  // Hold OK >= 650ms -> 2x
  const downEv = { keyCode: 13, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} };
  for (const l of winListeners.keydown || []) l.fn(downEv);
  const end = now + 700;
  for (;;) {
    let next = null;
    for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next.t.at)) next = { id, t };
    if (!next) break;
    now = next.t.at;
    timers.delete(next.id);
    next.t.fn();
  }
  assert.equal(video.playbackRate, 2);

  // Escalate progressive seek once, then trigger visibilitychange (hidden = true)
  assert.equal(ctx.__exports.nextProgressiveSeekStep(1), 5);
  assert.equal(ctx.__exports.nextProgressiveSeekStep(1), 15);

  doc.hidden = true;
  for (const fn of docListeners.visibilitychange || []) fn();

  assert.equal(video.playbackRate, 1.5, "visibilitychange must immediately restore prior playbackRate");
  assert.equal(ctx.__exports.nextProgressiveSeekStep(1), 5, "visibilitychange must reset progressive seek");
});

test("proxy.js (Pass 2): POST /axotube/diagnostics/apis parses raw JSON chunks, rejects bad JSON (400) & >8KB (413)", async () => {
  const express = require(path.join(ROOT, "service", "node_modules", "express"));
  const diagnostics = require(path.join(ROOT, "service", "diagnostics.js"));
  const diagRoutes = require(path.join(ROOT, "service", "routes", "diagnostics.js"));
  const app = express();
  diagRoutes.mountProxyDiagnosticsRoutes(app, { diagnostics, bundleUpdater: { status: () => ({}) } });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const port = server.address().port;

  function postRaw(body) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port,
          path: "/axotube/diagnostics/apis",
          method: "POST",
          headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
        },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            resolve({ status: res.statusCode, json: JSON.parse(text) });
          });
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  }

  try {
    const okRes = await postRaw(JSON.stringify({
      sponsorblock: { ok: 7, fail: 0, lastLatencyMs: 99, lastStatus: 200, lastCheckedAt: 1700000005000 },
    }));
    assert.equal(okRes.status, 200);
    assert.equal(okRes.json.ok, true);
    assert.equal(okRes.json.apis.sponsorblock.lastLatencyMs, 99);
    assert.equal(diagnostics.summary().apis.sponsorblock.ok, 7);

    const badJsonRes = await postRaw("{not-valid-json");
    assert.equal(badJsonRes.status, 400);

    const emptyRes = await postRaw("");
    assert.equal(emptyRes.status, 400);

    const bigRes = await postRaw("x".repeat(9000));
    assert.equal(bigRes.status, 413);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
