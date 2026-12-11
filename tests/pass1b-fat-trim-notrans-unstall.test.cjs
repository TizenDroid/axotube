"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const acorn = require(path.join(ROOT, "mods", "node_modules", "acorn"));
const { loadPlayerController } = require("./support/module-source.cjs");

function stripEsm(src) {
  return src
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+(var|let|const|function)\s+/g, "$1 ")
    .replace(/export\s*\{[\s\S]*?\};?/g, "");
}

// 1. watchLazy.js slimming & exports intact
test("Upgrade 1: watchLazy.js is under 5 KB, ES5-safe, zero em-dashes, and preserves all exports", () => {
  const watchLazyPath = path.join(ROOT, "mods", "chunks", "watchLazy.js");
  const raw = fs.readFileSync(watchLazyPath, "utf8");
  const bytes = Buffer.byteLength(raw, "utf8");
  assert.ok(bytes < 5120, "watchLazy.js should be < 5 KB, got " + bytes + " bytes");
  assert.equal(raw.indexOf("\u2014"), -1, "watchLazy.js must contain zero em-dashes");

  const stripped = stripEsm(raw);
  assert.doesNotThrow(() => acorn.parse(stripped, { ecmaVersion: 5 }));

  let loadedChunk = null;
  let loadCalls = 0;
  let watchEnterCb = null;
  let earlyHookCb = null;
  let earlyHookUnsubbed = false;
  let watchEnterUnsubbed = false;
  const capturedDates = [];
  let sbInited = 0;
  let dateInited = 0;
  let chunkDestroyed = 0;

  const sandbox = {
    module: { exports: {} },
    console,
    Promise,
    t: (k) => k,
    reportNonFatal: () => {},
    getLoadedChunk: (name) => (name === "watch" ? loadedChunk : null),
    loadChunk: (name) => {
      assert.equal(name, "watch");
      loadCalls += 1;
      loadedChunk = {
        syncWatchFeatures(en, init, early) {
          if (en.sponsorblock && !init.sponsorblock) {
            init.sponsorblock = true;
            sbInited += 1;
          }
          for (let i = 0; i < early.length; i++) capturedDates.push(early[i]);
          if (en.exactUploadDate && !init.exactUploadDate) {
            init.exactUploadDate = true;
            dateInited += 1;
          }
        },
        getLoopMode: () => "single",
        getCinemaZoom: () => "fill",
        isSponsorBlockUndoActive: () => true,
        cycleLoopMode: () => "playlist",
        cycleCinemaZoom: () => "zoom",
        jumpToLiveEdge: () => true,
        jumpToHighlight: () => true,
        undoLastSkip: () => true,
        destroyWatchChunk: () => { chunkDestroyed += 1; },
      };
      return Promise.resolve(loadedChunk);
    },
    onWatchEnter: (cb) => {
      watchEnterCb = cb;
      return () => { watchEnterUnsubbed = true; };
    },
    registerResponseHook: (cb) => {
      earlyHookCb = cb;
      return () => { earlyHookUnsubbed = true; };
    },
  };

  vm.runInNewContext(
    stripped +
      "\nmodule.exports = {" +
      "ensureWatchChunkLoaded, initSponsorBlockLazy, destroySponsorBlockLazy," +
      "initReturnDislikeLazy, destroyReturnDislikeLazy, initRemainingTimeLazy, destroyRemainingTimeLazy," +
      "initLiveTweaksLazy, destroyLiveTweaksLazy, initCinemaZoomLazy, destroyCinemaZoomLazy," +
      "initVideoLoopLazy, destroyVideoLoopLazy, initExactUploadDateLazy, destroyExactUploadDateLazy," +
      "destroyWatchChunk, isSponsorBlockUndoActive, getLoopMode, getLoopButtonLabel," +
      "getCinemaZoom, getCinemaZoomLabel, cycleCinemaZoom, cycleLoopMode, cycleLoop," +
      "jumpToLiveEdge, jumpToHighlight, undoLastSkip, voteLastSkippedSegment," +
      "prefetchSponsorBlock, prefetchReturnDislike, formatDislikeCount," +
      "getCachedVoteData, fetchVoteData, getCachedSponsorBlockSegments, fetchSponsorBlockSegments" +
      "};",
    sandbox,
  );
  const api = sandbox.module.exports;

  // All expected exports exist
  const expectedExports = [
    "ensureWatchChunkLoaded",
    "initSponsorBlockLazy", "destroySponsorBlockLazy",
    "initReturnDislikeLazy", "destroyReturnDislikeLazy",
    "initRemainingTimeLazy", "destroyRemainingTimeLazy",
    "initLiveTweaksLazy", "destroyLiveTweaksLazy",
    "initCinemaZoomLazy", "destroyCinemaZoomLazy",
    "initVideoLoopLazy", "destroyVideoLoopLazy",
    "initExactUploadDateLazy", "destroyExactUploadDateLazy",
    "destroyWatchChunk",
    "isSponsorBlockUndoActive", "getLoopMode", "getLoopButtonLabel",
    "getCinemaZoom", "getCinemaZoomLabel",
    "cycleCinemaZoom", "cycleLoopMode", "cycleLoop",
    "jumpToLiveEdge", "jumpToHighlight", "undoLastSkip",
    "voteLastSkippedSegment", "prefetchSponsorBlock", "prefetchReturnDislike",
    "formatDislikeCount", "getCachedVoteData", "fetchVoteData",
    "getCachedSponsorBlockSegments", "fetchSponsorBlockSegments",
  ];
  for (const name of expectedExports) {
    assert.equal(typeof api[name], "function", "missing export: " + name);
  }

  // Safe defaults before watch chunk loads
  assert.equal(api.isSponsorBlockUndoActive(), false);
  assert.equal(api.getLoopMode(), "off");
  assert.equal(api.getLoopButtonLabel(), "Loop: Off");
  assert.equal(api.getCinemaZoom(), "default");
  assert.equal(api.getCinemaZoomLabel(), "Default");
  assert.equal(api.formatDislikeCount(1500), "1.5K");
  assert.equal(api.getCachedVoteData("abc"), undefined);
  assert.equal(api.getCachedSponsorBlockSegments("abc"), null);

  // Register features and buffer an early upload-date response
  api.initSponsorBlockLazy();
  api.initExactUploadDateLazy();
  assert.equal(typeof earlyHookCb, "function");
  earlyHookCb({
    videoDetails: { videoId: "vid12345678", publishDate: "2026-01-15" },
  });

  // Trigger watch enter -> loads watch chunk and flushes buffered response
  assert.equal(typeof watchEnterCb, "function");
  return api.ensureWatchChunkLoaded().then(() => {
    assert.equal(loadCalls, 1);
    assert.equal(sbInited, 1);
    assert.equal(dateInited, 1);
    assert.equal(capturedDates.length, 1);
    assert.equal(earlyHookUnsubbed, true);
    assert.equal(api.getLoopMode(), "single");
    assert.equal(api.getCinemaZoom(), "fill");
    assert.equal(api.isSponsorBlockUndoActive(), true);

    api.destroyWatchChunk();
    assert.equal(watchEnterUnsubbed, true);
    assert.equal(chunkDestroyed, 1);
  });
});

// 2. service/web/config/ modular split + Reset Section & Reset All
test("Upgrade 2: service/web/config/ modules parse as strict ES5, concatenate into config.js, and implement Reset section & Reset all to defaults", () => {
  const buildPages = require(path.join(ROOT, "scripts", "build-web-pages.cjs"));
  assert.deepEqual(buildPages.CONFIG_MODULES, ["state.js", "api.js", "actions.js", "render.js"]);

  for (const modName of buildPages.CONFIG_MODULES) {
    const modSrc = fs.readFileSync(path.join(ROOT, "service", "web", "config", modName), "utf8");
    assert.doesNotThrow(() => acorn.parse(modSrc, { ecmaVersion: 5 }), modName + " must parse as ES5");
    assert.equal(modSrc.indexOf("\u2014"), -1, modName + " must contain zero em-dashes");
  }

  const configJs = fs.readFileSync(path.join(ROOT, "service", "web", "config.js"), "utf8");
  assert.doesNotThrow(() => acorn.parse(configJs, { ecmaVersion: 5 }), "config.js must parse as ES5");
  assert.equal(configJs.indexOf("\u2014"), -1, "config.js must contain zero em-dashes");
  assert.ok(configJs.includes("Reset section"), "config.js must render Reset section button");
  assert.ok(configJs.includes("Reset all to defaults"), "config.js must render Reset all to defaults button");

  const webConfigPageJs = fs.readFileSync(path.join(ROOT, "service", "webConfigPage.js"), "utf8");
  assert.doesNotThrow(() => acorn.parse(webConfigPageJs, { ecmaVersion: 5 }), "webConfigPage.js must parse as ES5");

  // Run actions.js + state.js helpers in VM to verify resetSectionDefaults and restoreDefaults with confirm step
  const stateSrc = fs.readFileSync(path.join(ROOT, "service", "web", "config", "state.js"), "utf8");
  const actionsSrc = fs.readFileSync(path.join(ROOT, "service", "web", "config", "actions.js"), "utf8");

  const flashes = [];
  let refreshed = 0;
  let confirmResult = false;
  let confirmPrompt = "";

  const fakeEl = () => ({
    hidden: false,
    textContent: "",
    className: "",
    style: {},
    setAttribute() {},
    addEventListener() {},
  });

  const sandbox = {
    window: {
      AXOTUBE_WEB: {
        schema: {
          defaults: { enableAdBlock: true, enableSponsorBlock: true, defaultQuality: "auto" },
          ranges: {},
          enums: { defaultQuality: ["auto", "1080p"] },
          themePresetColors: {},
        },
      },
      confirm(msg) {
        confirmPrompt = msg;
        return confirmResult;
      },
    },
    document: {
      getElementById: () => fakeEl(),
      createElement: () => fakeEl(),
    },
    localStorage: { getItem: () => "", setItem() {}, removeItem() {} },
    setTimeout,
    clearTimeout,
    sectionDef: (id) => ({ id, label: id === "playback" ? "Playback" : "Adblock" }),
    refreshAll: () => { refreshed += 1; },
    afterChange: () => {},
    save: () => {},
  };

  vm.runInNewContext(
    stateSrc + "\n" + actionsSrc +
      "\nUI = { sections: [{ id: 'adblock', label: 'Adblock' }, { id: 'playback', label: 'Playback' }], settings: {" +
      "enableAdBlock: { label: 'AdBlock', section: 'adblock', order: 1, control: 'switch' }," +
      "enableSponsorBlock: { label: 'SponsorBlock', section: 'adblock', order: 2, control: 'switch' }," +
      "defaultQuality: { label: 'Quality', section: 'playback', order: 1, control: 'select' }" +
      "} };" +
      "\nbase = { enableAdBlock: false, enableSponsorBlock: false, defaultQuality: '1080p' };" +
      "\ndraft = { enableAdBlock: false, enableSponsorBlock: false, defaultQuality: '1080p' };" +
      "\nfunction __getDraft() { return draft; }" +
      "\nfunction __flashLog() { return null; }",
    sandbox,
  );

  // Reset only 'adblock' section -> playback stays '1080p'
  const count = sandbox.resetSectionDefaults("adblock");
  assert.equal(count, 2);
  assert.equal(sandbox.__getDraft().enableAdBlock, true);
  assert.equal(sandbox.__getDraft().enableSponsorBlock, true);
  assert.equal(sandbox.__getDraft().defaultQuality, "1080p");
  assert.ok(refreshed >= 1);

  // Reset all canceled via confirm -> playback stays '1080p'
  confirmResult = false;
  assert.equal(sandbox.restoreDefaults(), false);
  assert.ok(confirmPrompt.toLowerCase().includes("reset all"));
  assert.equal(sandbox.__getDraft().defaultQuality, "1080p");

  // Reset all confirmed -> all keys reset to DEFAULTS
  confirmResult = true;
  assert.equal(sandbox.restoreDefaults(), true);
  assert.equal(sandbox.__getDraft().defaultQuality, "auto");
});

// 3. Focus-triggered Home/Browse original titles in noTranslation.js + noTranslationLazy.js
test("Upgrade 3: noTranslationLazy loads on boot idle when enableNoTranslationTitles is on", async () => {
  const raw = fs.readFileSync(path.join(ROOT, "mods", "chunks", "noTranslationLazy.js"), "utf8");
  assert.equal(raw.indexOf("\u2014"), -1);
  const stripped = stripEsm(raw);
  assert.doesNotThrow(() => acorn.parse(stripped, { ecmaVersion: 5 }));

  let loadCount = 0;
  let initCount = 0;
  let idleCb = null;
  const sandbox = {
    module: { exports: {} },
    console,
    Promise,
    setTimeout,
    clearTimeout,
    requestIdleCallback: (cb) => {
      idleCb = cb;
      return 42;
    },
    cancelIdleCallback: () => { idleCb = null; },
    configRead: (k) => (k === "enableNoTranslationTitles" ? true : false),
    configChangeEmitter: null,
    getLoadedChunk: () => null,
    loadChunk: () => {
      loadCount += 1;
      return Promise.resolve({ initNoTranslation: () => { initCount += 1; }, destroyNoTranslation: () => {} });
    },
    onWatchEnter: () => () => {},
    reportNonFatal: () => {},
  };

  vm.runInNewContext(
    stripped + "\nmodule.exports = { initNoTranslationLazy, destroyNoTranslationLazy, loadNoTranslationIfEnabled };",
    sandbox,
  );
  sandbox.module.exports.initNoTranslationLazy();
  assert.equal(typeof idleCb, "function", "should schedule boot idle load");
  assert.equal(loadCount, 0);
  idleCb();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(loadCount, 1);
  assert.equal(initCount, 1);
  sandbox.module.exports.destroyNoTranslationLazy();
});

test("Upgrade 3: noTranslation.js focus-triggered Home tile oEmbed restoration (250ms debounce, LRU reuse, ad/Shorts skip, clean restore)", async () => {
  const cacheSrc = stripEsm(fs.readFileSync(path.join(ROOT, "mods", "shared", "boundedCache.js"), "utf8"));
  const ntSrc = stripEsm(fs.readFileSync(path.join(ROOT, "mods", "features", "noTranslation", "cache.js"), "utf8")) + "\n" + stripEsm(fs.readFileSync(path.join(ROOT, "mods", "features", "noTranslation", "audioTrack.js"), "utf8")) + "\n" + stripEsm(fs.readFileSync(path.join(ROOT, "mods", "features", "noTranslation", "domTitles.js"), "utf8")) + "\n" + stripEsm(fs.readFileSync(path.join(ROOT, "mods", "features", "noTranslation.js"), "utf8"));
  assert.equal(ntSrc.indexOf("\u2014"), -1);
  assert.doesNotThrow(() => acorn.parse(ntSrc, { ecmaVersion: 5 }));

  const cfg = { enableNoTranslationAudio: false, enableNoTranslationTitles: true, youtubeDataApiKey: "", enableDeArrowTitles: false };
  const fetchedUrls = [];
  let onWatch = false;
  let focusHandler = null;

  function makeTitleEl(text) {
    const attrs = {};
    return {
      textContent: text,
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
      setAttribute: (k, v) => { attrs[k] = String(v); },
      removeAttribute: (k) => { delete attrs[k]; },
      _attrs: attrs,
    };
  }

  function makeTile(videoId, titleText, extraAttrs) {
    const titleEl = makeTitleEl(titleText);
    const attrs = Object.assign({ "data-video-id": videoId }, extraAttrs || {});
    const tile = {
      tagName: "YTLR-TILE-RENDERER",
      className: "zylon-focus",
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
      querySelector: (sel) => (sel.includes("title") ? titleEl : null),
      querySelectorAll: () => [],
      closest: (sel) => (sel === "ytlr-tile-renderer" ? tile : null),
      _titleEl: titleEl,
    };
    return tile;
  }

  const tile1 = makeTile("dQw4w9WgXcQ", "Translated Title 1");
  const tile2 = makeTile("abcDEF12345", "Translated Title 2");
  const adTile = makeTile("adVid123456", "Sponsored Ad", { "data-ad": "true" });
  const shortsTile = makeTile("shVid123456", "Short Clip", { "data-is-shorts": "true" });

  const allTitleNodes = [tile1._titleEl, tile2._titleEl];
  const fakeDoc = {
    activeElement: null,
    addEventListener(ev, fn) { if (ev === "focusin") focusHandler = fn; },
    removeEventListener(ev, fn) { if (ev === "focusin" && focusHandler === fn) focusHandler = null; },
    querySelector: () => null,
    querySelectorAll(sel) {
      if (sel.includes("data-axo-orig-title")) {
        return allTitleNodes.filter((n) => n.getAttribute("data-axo-orig-title") !== null);
      }
      return [];
    },
  };

  const sandbox = {
    module: { exports: {} },
    console,
    Promise,
    setTimeout,
    clearTimeout,
    encodeURIComponent,
    document: fakeDoc,
    window: { addEventListener() {}, removeEventListener() {} },
    configRead: (k) => cfg[k],
    configChangeEmitter: null,
    fetchWithTimeout: (url) => {
      fetchedUrls.push(url);
      const title = url.includes("dQw4w9WgXcQ") ? "Original Title 1" : "Original Title 2";
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ title }) });
    },
    PlayerController: null,
    getCurrentPlayer: () => null,
    getPlayerVideoId: () => null,
    onWatchEnter: () => () => {},
    onWatchLeave: () => () => {},
    onVideoChange: () => () => {},
    isWatchPageActive: () => onWatch,
    getDeArrowData: () => null,
    deArrowTitleFor: () => null,
    findTileTitleElement: (tile) => (tile && tile.querySelector ? tile.querySelector("title") : null),
  };

  vm.runInNewContext(
    stripEsm(fs.readFileSync(path.join(ROOT, "mods", "shared", "scheduler.js"), "utf8")) + "\n" + stripEsm(fs.readFileSync(path.join(ROOT, "mods", "shared", "eventBus.js"), "utf8")) + "\n" + cacheSrc + "\n" + ntSrc +
      "\nmodule.exports = { FOCUS_TITLE_DEBOUNCE_MS, TILE_ORIG_TITLE_ATTR, extractTileVideoId, isAdOrShortsTile, initNoTranslation, destroyNoTranslation, restoreOriginalTitleInDom };",
    sandbox,
  );
  const nt = sandbox.module.exports;

  assert.equal(nt.FOCUS_TITLE_DEBOUNCE_MS, 250);
  assert.equal(nt.TILE_ORIG_TITLE_ATTR, "data-axo-orig-title");
  assert.equal(nt.isAdOrShortsTile(adTile), true);
  assert.equal(nt.isAdOrShortsTile(shortsTile), true);
  assert.equal(nt.extractTileVideoId(adTile), null);
  assert.equal(nt.extractTileVideoId(shortsTile), null);
  assert.equal(nt.extractTileVideoId(tile1), "dQw4w9WgXcQ");

  nt.initNoTranslation();
  assert.equal(typeof focusHandler, "function");

  // Rapid focus moves: tile1 -> tile2 within 250ms debounce -> ONLY tile2 should fetch!
  focusHandler({ target: tile1 });
  focusHandler({ target: tile2 });
  assert.equal(fetchedUrls.length, 0, "must wait 250ms debounce before fetching");

  await new Promise((r) => setTimeout(r, 310));
  assert.equal(fetchedUrls.length, 1, "must fire max 1 request for debounced focused tile");
  assert.ok(fetchedUrls[0].includes("abcDEF12345"));
  assert.equal(tile2._titleEl.textContent, "Original Title 2");
  assert.equal(tile2._titleEl.getAttribute("data-axo-orig-title"), "Translated Title 2");

  // Focusing tile2 again reuses LRU cache (zero additional fetch!)
  focusHandler({ target: tile2 });
  await new Promise((r) => setTimeout(r, 310));
  assert.equal(fetchedUrls.length, 1, "LRU cache must prevent duplicate oEmbed fetch");

  // Destroy restores original text and removes listener & attributes
  nt.destroyNoTranslation();
  assert.equal(focusHandler, null);
  assert.equal(tile2._titleEl.textContent, "Translated Title 2");
  assert.equal(tile2._titleEl.getAttribute("data-axo-orig-title"), null);
});

// 4. Auto-Unstall Watchdog in playbackRecovery.js
test("Upgrade 4: playbackRecovery Auto-Unstall Watchdog (8s nudge, 15s reload with 60s anti-loop, paused/off-watch guards, clean teardown)", () => {
  const raw = fs.readFileSync(path.join(ROOT, "mods", "features", "playbackRecovery.js"), "utf8");
  assert.equal(raw.indexOf("\u2014"), -1);
  const stripped = stripEsm(fs.readFileSync(path.join(ROOT, "mods", "shared", "player", "controller.js"), "utf8")) + "\n" + stripEsm(raw);

  const cfg = { enableAutoUnstall: true };
  let onWatch = true;
  let overlayOpen = false;
  let reloadCalls = 0;
  const toasts = [];
  const intervals = new Map();
  let nextIntervalId = 1;
  const store = {};

  const videoListeners = {};
  const video = {
    paused: false,
    ended: false,
    currentTime: 120,
    readyState: 2,
    addEventListener(ev, fn) {
      videoListeners[ev] = videoListeners[ev] || [];
      videoListeners[ev].push(fn);
    },
    removeEventListener(ev, fn) {
      if (!videoListeners[ev]) return;
      videoListeners[ev] = videoListeners[ev].filter((f) => f !== fn);
    },
  };

  const loc = {
    hash: "#/watch?v=stallVid123",
    reload() { reloadCalls += 1; },
  };

  const sandbox = {
    module: { exports: {} },
    console,
    Date,
    setTimeout,
    clearTimeout,
    setInterval(fn, ms) {
      const id = nextIntervalId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) { intervals.delete(id); },
    MutationObserver: class { observe() {} disconnect() {} },
    sessionStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    location: loc,
    window: {
      location: loc,
      addEventListener() {},
      removeEventListener() {},
    },
    document: {
      body: {},
      querySelector: (sel) => (sel === "video" ? video : null),
      addEventListener() {},
      removeEventListener() {},
    },
    configRead: (k) => (k in cfg ? cfg[k] : undefined),
    t: (k) => (k === "app.name" ? "AxoTube" : k),
    showToast: (title, msg) => toasts.push({ title, msg }),
    PlayerController: null,
    getCurrentPlayer: () => null,
    getCurrentVideo: () => video,
    getPlayerVideoId: () => "",
    onWatchEnter: () => () => {},
    onWatchLeave: () => () => {},
    isWatchPageActive: () => onWatch,
    hasOpenOverlayInDom: () => overlayOpen,
    isTextInputActive: () => false,
    registerKeyHandler: () => () => {},
    KEY_PRIORITIES: { RECOVERY: 40 },
  };

  const domBusStripped = stripEsm(fs.readFileSync(path.join(ROOT, "mods", "shared", "domBus.js"), "utf8"));
  const schedStripped = stripEsm(fs.readFileSync(path.join(ROOT, "mods", "shared", "scheduler.js"), "utf8")) + "\n" + stripEsm(fs.readFileSync(path.join(ROOT, "mods", "shared", "eventBus.js"), "utf8"));
  vm.runInNewContext(
    domBusStripped +
      "\n" +
      schedStripped +
      "\n" +
      stripped +
      "\nmodule.exports = { AUTO_UNSTALL_POLL_MS, AUTO_UNSTALL_NUDGE_MS, AUTO_UNSTALL_RELOAD_MS, AUTO_UNSTALL_COOLDOWN_MS, checkAutoUnstallTick, destroyPlaybackRecovery, initPlaybackRecovery, resetAutoUnstallStateForTests };",
    sandbox,
  );
  const pr = sandbox.module.exports;
  pr.initPlaybackRecovery();

  assert.equal(pr.AUTO_UNSTALL_POLL_MS, 2000);
  assert.equal(pr.AUTO_UNSTALL_NUDGE_MS, 8000);
  assert.equal(pr.AUTO_UNSTALL_RELOAD_MS, 15000);
  assert.equal(pr.AUTO_UNSTALL_COOLDOWN_MS, 60000);
  assert.equal(intervals.size, 1, "poll interval should start while playing on watch page");

  // t=1000: readyState=2, currentTime=120 -> stall starts
  assert.equal(pr.checkAutoUnstallTick(1000), "stalling");
  // t=7000 (6s elapsed): still stalling, no nudge yet
  assert.equal(pr.checkAutoUnstallTick(7000), "stalling");
  assert.equal(video.currentTime, 120);
  // t=9000 (8s elapsed): soft nudge +0.25s + toast
  assert.equal(pr.checkAutoUnstallTick(9000), "nudged");
  assert.equal(video.currentTime, 120.25);
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].msg, "Unstalling playback...");
  // t=11000 (10s elapsed): does NOT nudge a second time
  assert.equal(pr.checkAutoUnstallTick(11000), "stalling");
  assert.equal(video.currentTime, 120.25);
  // t=16000 (15s elapsed): reloads at exact timestamp #/watch?v=stallVid123&t=120s
  assert.equal(pr.checkAutoUnstallTick(16000), "reloaded");
  assert.equal(reloadCalls, 1);
  assert.equal(loc.hash, "#/watch?v=stallVid123&t=120s");
  assert.equal(intervals.size, 0, "poll stopped after reload");

  // Anti-loop guard: another 15s stall within 60s for same video must NOT reload
  assert.equal(pr.checkAutoUnstallTick(20000), "stalling");
  assert.equal(pr.checkAutoUnstallTick(28000), "nudged");
  assert.equal(pr.checkAutoUnstallTick(35000), "cooldown");
  assert.equal(reloadCalls, 1);

  // Ignored when paused
  video.paused = true;
  assert.equal(pr.checkAutoUnstallTick(100000), "not-playing");
  video.paused = false;

  // Ignored when overlay is open
  overlayOpen = true;
  assert.equal(pr.checkAutoUnstallTick(100000), "overlay");
  overlayOpen = false;

  // Ignored when off watch page
  onWatch = false;
  assert.equal(pr.checkAutoUnstallTick(100000), "inactive");
  onWatch = true;

  // Ignored when config disabled
  cfg.enableAutoUnstall = false;
  assert.equal(pr.checkAutoUnstallTick(100000), "inactive");
  cfg.enableAutoUnstall = true;

  // Clean teardown clears intervals and listeners
  pr.destroyPlaybackRecovery();
  assert.equal(intervals.size, 0);
  assert.equal((videoListeners.pause || []).length, 0);
});
