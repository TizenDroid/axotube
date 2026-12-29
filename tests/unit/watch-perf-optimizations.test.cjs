const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const { injectRuntimeBuses } = require("../support/runtime-buses.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");

function loadInto(context, filename, trailing) {
  const code = fs
    .readFileSync(path.join(ROOT, filename), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  vm.runInContext(code + (trailing || ""), context, { filename });
}

test("playerLifecycle ignores pure playback noise mutations and includes player on timeTick", () => {
  let domCb = null;
  let queryPlayerCalls = 0;
  let queryVideoCalls = 0;
  let overlayChecks = 0;
  const videoListeners = {};
  const video = {
    isConnected: true,
    paused: false,
    ended: false,
    currentTime: 12,
    duration: 120,
    playbackRate: 1,
    addEventListener(type, fn) {
      videoListeners[type] = fn;
    },
    removeEventListener(type) {
      delete videoListeners[type];
    },
  };
  const player = {
    isConnected: true,
    seekTo() {},
    getVideoData: () => ({ video_id: "vid12345678" }),
    getCurrentTime: () => video.currentTime,
    getDuration: () => video.duration,
    getPlaybackRate: () => video.playbackRate,
  };
  const doc = {
    body: {},
    documentElement: {},
    readyState: "complete",
    addEventListener() {},
    removeEventListener() {},
    getElementById(id) {
      if (id === "movie_player") {
        queryPlayerCalls++;
        return player;
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "video") {
        queryVideoCalls++;
        return [video];
      }
      return [];
    },
    querySelector() {
      return null;
    },
  };
  const win = {
    location: { hash: "#/watch?v=vid12345678", href: "https://youtube.com/tv#/watch?v=vid12345678" },
    addEventListener() {},
    removeEventListener() {},
  };
  const ctx = injectRuntimeBuses(
    chrome47.createContext({
      document: doc,
      window: win,
      location: win.location,
      console: { warn() {}, error() {}, log() {} },
      setTimeout: () => 1,
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {},
      subscribeDom(cb) {
        domCb = cb;
        return () => {
          domCb = null;
        };
      },
      hasOpenOverlayInDom() {
        overlayChecks++;
        return false;
      },
      isWatchPageActive: () => true,
      isInlinePreviewVideo: () => false,
    }),
  );

  loadInto(ctx, "mods/shared/scheduler.js");
  loadInto(ctx, "mods/shared/player/discovery.js");
  loadInto(ctx, "mods/shared/player/eventBus.js");
  loadInto(ctx, "mods/shared/player/controller.js");
  loadInto(
    ctx,
    "mods/shared/playerLifecycle.js",
    "\nglobalThis.__pc = PlayerController;",
  );

  const ticks = [];
  const unsub = vm.runInContext(
    "globalThis.__pc.on('timeTick', function (e) { globalThis.__ticks.push(e); })",
    Object.assign(ctx, { __ticks: ticks }),
  );

  assert.equal(typeof domCb, "function");
  const basePlayerCalls = queryPlayerCalls;
  const baseVideoCalls = queryVideoCalls;
  const baseOverlayChecks = overlayChecks;

  // Subtitle characterData + progress bar style noise must not re-query DOM or overlays.
  domCb([
    { type: "characterData", target: { tagName: "SPAN" } },
    { type: "attributes", attributeName: "style", target: { tagName: "YTLR-PROGRESS-BAR" } },
    { type: "attributes", attributeName: "aria-valuenow", target: { tagName: "DIV" } },
  ]);
  assert.equal(queryPlayerCalls, basePlayerCalls);
  assert.equal(queryVideoCalls, baseVideoCalls);
  assert.equal(overlayChecks, baseOverlayChecks);

  // Structural childList mutations must still trigger overlay detection.
  domCb([{ type: "childList", target: { tagName: "YTLR-OVERLAY-STAGE" } }]);
  assert.ok(overlayChecks > baseOverlayChecks);

  // timeTick event carries cached player reference.
  assert.equal(typeof videoListeners.timeupdate, "function");
  video.currentTime = 15;
  videoListeners.timeupdate();
  assert.equal(ticks.length, 1);
  assert.equal(ticks[0].player, player);

  unsub();
});

test("preferredVideoQuality seedYtPlayerQuality skips duplicate default localStorage writes", () => {
  let writes = 0;
  const store = {};
  const ctx = chrome47.createContext({
    configRead: (key) => (key === "preferredVideoQuality" ? "1080p" : null),
    localStorage: {
      setItem(k, v) {
        writes++;
        store[k] = v;
      },
      getItem: (k) => store[k] || null,
    },
    console: { warn() {}, error() {}, log() {} },
  });
  loadInto(
    ctx,
    "mods/features/preferredVideoQuality.js",
    "\nglobalThis.__seed = seedYtPlayerQuality;",
  );
  assert.equal(ctx.__seed(), true);
  assert.equal(writes, 1);
  assert.equal(ctx.__seed(), true);
  assert.equal(writes, 1, "duplicate default seed call must skip localStorage.setItem");
});

test("cdnResilience playbackGuard skips querying video on non-watch routes", () => {
  let queries = 0;
  const ctx = chrome47.createContext({
    configRead: () => true,
    debugLog() {},
    location: { hash: "#/browse" },
    document: {
      querySelector() {
        queries++;
        return null;
      },
    },
    console: { warn() {}, error() {}, log() {} },
  });
  loadInto(
    ctx,
    "mods/features/cdnResilience.js",
    "\nglobalThis.__guard = playbackGuard;",
  );
  assert.equal(ctx.__guard(1000), "idle");
  assert.equal(queries, 0);
});

test("chapters overlay skips getElementById when pill/hint are unmounted and no doc override is passed", () => {
  let lookups = 0;
  const ctx = chrome47.createContext({
    configRead: () => true,
    showToast() {},
    t: (_k, f) => f || _k,
    document: {
      getElementById() {
        lookups++;
        return null;
      },
    },
    window: { location: { hash: "#/watch?v=abc" } },
    console: { warn() {}, error() {}, log() {} },
  });
  loadInto(
    ctx,
    "mods/features/chapters/overlay.js",
    "\nglobalThis.__ov = { evaluateChapterPill, syncChapterChannelHint };",
  );
  assert.equal(ctx.__ov.evaluateChapterPill({ currentTime: 5 }), false);
  assert.equal(ctx.__ov.syncChapterChannelHint(), false);
  assert.equal(lookups, 0);
});
