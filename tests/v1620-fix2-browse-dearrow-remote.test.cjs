"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("./support/chrome47.cjs");
const { injectRuntimeBuses } = require("./support/runtime-buses.cjs");
const { blank, blankSyntax, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function stripModuleSyntax(src) {
  return src
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+default\s+/gm, "")
    .replace(/^\s*export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, "")
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, "");
}

function createTrackedTarget(name) {
  const cap = {};
  const bub = {};
  return {
    __name: name,
    __capture: cap,
    __bubble: bub,
    listenerCount(type, captureOnly) {
      if (captureOnly === true) return cap[type] ? cap[type].length : 0;
      if (captureOnly === false) return bub[type] ? bub[type].length : 0;
      return (cap[type] ? cap[type].length : 0) + (bub[type] ? bub[type].length : 0);
    },
    addEventListener(type, fn, capture) {
      const useCap = typeof capture === "object" ? !!capture.capture : !!capture;
      const map = useCap ? cap : bub;
      if (!map[type]) map[type] = [];
      if (map[type].indexOf(fn) === -1) map[type].push(fn);
    },
    removeEventListener(type, fn, capture) {
      const useCap = typeof capture === "object" ? !!capture.capture : !!capture;
      const map = useCap ? cap : bub;
      if (!map[type]) return;
      const idx = map[type].indexOf(fn);
      if (idx !== -1) map[type].splice(idx, 1);
    },
    dispatchEvent(evt) {
      const e = Object.assign({ type: "" }, evt);
      const capList = (cap[e.type] || []).slice();
      for (const fn of capList) fn.call(this, e);
      const bubList = (bub[e.type] || []).slice();
      for (const fn of bubList) fn.call(this, e);
      return true;
    },
  };
}

function makeNode(tagName, opts) {
  const o = opts || {};
  const classes = new Set(o.classes || []);
  const attrs = Object.assign({}, o.attrs || {});
  const dataset = {};
  const node = {
    nodeType: 1,
    tagName: String(tagName).toUpperCase(),
    id: o.id || "",
    hidden: !!o.hidden,
    dataset,
    style: Object.assign({ display: "block", visibility: "visible", opacity: "1" }, o.style || {}),
    parentNode: o.parentNode || null,
    children: [],
    textContent: o.textContent || "",
    className: Array.from(classes).join(" "),
    classList: {
      contains: (c) => classes.has(c),
      add: (c) => {
        classes.add(c);
        node.className = Array.from(classes).join(" ");
      },
      remove: (c) => {
        classes.delete(c);
        node.className = Array.from(classes).join(" ");
      },
    },
    getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
    setAttribute: (k, v) => {
      attrs[k] = String(v);
    },
    removeAttribute: (k) => {
      delete attrs[k];
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const ch of n.children) {
          if (matchesSimple(ch, sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    appendChild(ch) {
      ch.parentNode = this;
      this.children.push(ch);
      return ch;
    },
  };
  if (o.parentNode && Array.isArray(o.parentNode.children)) {
    o.parentNode.children.push(node);
  }
  return node;
}

function matchesSimple(el, selector) {
  if (!el || !selector) return false;
  const parts = selector.split(",").map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    const tokens = part.split(/\s+/);
    if (matchesToken(el, tokens[tokens.length - 1])) {
      if (tokens.length === 1) return true;
      let cur = el.parentNode;
      let idx = tokens.length - 2;
      while (cur && idx >= 0) {
        if (matchesToken(cur, tokens[idx])) idx -= 1;
        cur = cur.parentNode;
      }
      if (idx < 0) return true;
    }
  }
  return false;
}

function matchesToken(el, tok) {
  if (!el || !tok) return false;
  const attrMatch = tok.match(/^\[([^=\]]+)(?:=["']?([^"'\]]+)["']?)?\]$/);
  if (attrMatch) {
    const val = el.getAttribute ? el.getAttribute(attrMatch[1]) : null;
    return attrMatch[2] !== undefined ? val === attrMatch[2] : val !== null;
  }
  if (tok.startsWith(".")) return el.classList && el.classList.contains(tok.slice(1));
  if (tok.startsWith("#")) return el.id === tok.slice(1);
  if (tok.includes(".")) {
    const [tag, cls] = tok.split(".");
    return el.tagName === tag.toUpperCase() && el.classList && el.classList.contains(cls);
  }
  return el.tagName === tok.toUpperCase();
}

function createMockDom(rootNodes) {
  const doc = createTrackedTarget("document");
  doc.hidden = false;
  doc.body = makeNode("BODY");
  for (const n of rootNodes || []) doc.body.appendChild(n);
  doc.activeElement = doc.body;
  doc.querySelectorAll = (sel) => doc.body.querySelectorAll(sel);
  doc.querySelector = (sel) => doc.body.querySelector(sel);
  doc.getElementById = (id) => doc.body.querySelector("#" + id);
  return doc;
}

function createConfigBus(initial) {
  const state = Object.assign({}, initial);
  const listeners = [];
  const writes = [];
  const emitter = {
    addEventListener(type, fn) {
      if (type === "configChange" && listeners.indexOf(fn) === -1) listeners.push(fn);
    },
    removeEventListener(type, fn) {
      if (type !== "configChange") return;
      const idx = listeners.indexOf(fn);
      if (idx !== -1) listeners.splice(idx, 1);
    },
    emit(key, value) {
      for (const fn of listeners.slice()) {
        fn({ detail: { key, value } });
      }
    },
  };
  return {
    state,
    writes,
    emitter,
    configRead: (k) => state[k],
    configWrite: (k, v) => {
      writes.push({ key: k, value: v });
      state[k] = v;
      emitter.emit(k, v);
    },
  };
}

// 1. videoPreviews.js: strip native previews when enablePreviews is OFF
test("1. videoPreviews: strips native startInlinePlaybackCommand and inlinePlaybackEndpoint when enablePreviews is OFF", () => {
  const source = blankSyntax(read("mods/features/videoPreviews.js"));
  let enabled = false;
  const { addPreviews } = new Function(
    "configRead",
    "cloneJSON",
    "previewsEnabled",
    "isBootHeld",
    "location",
    source + "\nreturn { addPreviews };",
  )(
    (k) => ({ previewLengthSeconds: 15, previewSound: true })[k],
    (v) => JSON.parse(JSON.stringify(v)),
    () => enabled,
    () => false,
    { hash: "#/" },
  );

  const items = [
    {
      tileRenderer: {
        onSelectCommand: { watchEndpoint: { videoId: "vid1" } },
        onFocusCommand: {
          startInlinePlaybackCommand: {
            durationMs: 30000,
            delayMs: 1500,
            muted: true,
            playbackEndpoint: { watchEndpoint: { videoId: "vid1" } },
          },
        },
        inlinePlaybackEndpoint: { watchEndpoint: { videoId: "vid1" } },
      },
    },
    {
      tileRenderer: {
        onSelectCommand: { watchEndpoint: { videoId: "vid2" } },
        onFocusCommand: {
          startInlinePlaybackCommand: {
            durationMs: 20000,
            playbackEndpoint: { watchEndpoint: { videoId: "vid2" } },
          },
          loggingDirectives: { trackingParams: "abc" },
        },
      },
    },
  ];

  addPreviews(items);
  assert.equal(items[0].tileRenderer.onFocusCommand, undefined, "empty onFocusCommand removed");
  assert.equal(items[0].tileRenderer.inlinePlaybackEndpoint, undefined, "inlinePlaybackEndpoint removed");
  assert.equal(items[1].tileRenderer.onFocusCommand.startInlinePlaybackCommand, undefined, "startInlinePlaybackCommand removed");
  assert.deepEqual(items[1].tileRenderer.onFocusCommand.loggingDirectives, { trackingParams: "abc" }, "sibling property preserved");

  // When ON, native preview is preserved and synced
  enabled = true;
  const onItems = [
    {
      tileRenderer: {
        onSelectCommand: { watchEndpoint: { videoId: "vid3" } },
        onFocusCommand: {
          startInlinePlaybackCommand: {
            durationMs: 30000,
            delayMs: 1500,
            muted: true,
            playbackEndpoint: { watchEndpoint: { videoId: "vid3" } },
          },
        },
      },
    },
  ];
  addPreviews(onItems);
  assert.equal(onItems[0].tileRenderer.onFocusCommand.startInlinePlaybackCommand.durationMs, 15000);
  assert.equal(onItems[0].tileRenderer.onFocusCommand.startInlinePlaybackCommand.muted, false);
});

// 2. deArrow.js: title.runs replacement + dynamic OFF DOM restore
test("2. deArrow: replaces title.runs alongside simpleText and restores patched DOM tiles on dynamic OFF toggle", async () => {
  const tile = makeNode("YTLR-TILE-RENDERER", { attrs: { "content-id": "dQw4w9WgXcQ" } });
  const titleEl = makeNode("YT-FORMATTED-STRING", {
    classes: ["title"],
    attrs: { idomkey: "title" },
    textContent: "Original Clickbait Title",
    parentNode: tile,
  });
  const thumbDetails = makeNode("YTLR-THUMBNAIL-DETAILS", {
    style: { backgroundImage: 'url("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg")' },
    parentNode: tile,
  });
  const imgEl = makeNode("IMG", { parentNode: thumbDetails });
  imgEl.src = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg";

  const doc = createMockDom([tile]);
  const cfg = createConfigBus({
    enableDeArrowTitles: true,
    enableDeArrowThumbnails: true,
    enableDeArrowPeek: false,
  });

  let resolveFetch;
  const pendingPromise = new Promise((r) => {
    resolveFetch = r;
  });

  const ctx = chrome47.createContext({
    document: doc,
    console,
    configRead: cfg.configRead,
    configChangeEmitter: cfg.emitter,
    requestJsonWithRetry: () => ({ promise: pendingPromise }),
    registerNodeVisitor: (_key, fn) => {
      ctx.__visitor = fn;
    },
    subscribeDom: () => () => {},
  });
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/boundedCache.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/lockupHelper.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/deArrow.js")), ctx);

  ctx.initDeArrow();
  const tileObj = {
    contentId: "dQw4w9WgXcQ",
    metadata: {
      tileMetadataRenderer: {
        title: {
          runs: [{ text: "Original " }, { text: "Runs Title" }],
        },
      },
    },
    header: {
      tileHeaderRenderer: {
        thumbnail: {
          thumbnails: [{ url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" }],
        },
      },
    },
  };
  ctx.__visitor(tileObj, { parent: { tileRenderer: tileObj } });

  resolveFetch({
    titles: [{ title: "Clean DeArrow Title", votes: 12 }],
    thumbnails: [{ timestamp: 42.5, votes: 7 }],
  });
  await new Promise((r) => setImmediate(r));

  // Verify title.runs and title.simpleText both updated
  assert.equal(tileObj.metadata.tileMetadataRenderer.title.simpleText, "Clean DeArrow Title");
  assert.deepEqual(
    Array.from(tileObj.metadata.tileMetadataRenderer.title.runs, (r) => ({ text: r.text })),
    [{ text: "Clean DeArrow Title" }],
  );

  // Verify live DOM patched and originals recorded in dataset
  assert.equal(titleEl.textContent, "Clean DeArrow Title");
  assert.equal(titleEl.dataset.axoOrigTitle, "Original Clickbait Title");
  assert.ok(imgEl.src.includes("dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=dQw4w9WgXcQ&time=42.5"));
  assert.equal(imgEl.dataset.axoOrigThumbSrc, "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
  assert.ok(thumbDetails.style.backgroundImage.includes("dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=dQw4w9WgXcQ&time=42.5"));
  assert.equal(thumbDetails.dataset.axoOrigThumbBg, 'url("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg")');

  // Toggle ONLY enableDeArrowTitles OFF -> restores title immediately, leaves thumbnail patched
  cfg.configWrite("enableDeArrowTitles", false);
  assert.equal(titleEl.textContent, "Original Clickbait Title");
  assert.equal(titleEl.dataset.axoOrigTitle, undefined);
  assert.ok(thumbDetails.style.backgroundImage.includes("dearrow-thumb.ajay.app"));

  // Toggle enableDeArrowThumbnails OFF -> restores img.src and backgroundImage immediately
  cfg.configWrite("enableDeArrowThumbnails", false);
  assert.equal(imgEl.src, "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
  assert.equal(imgEl.dataset.axoOrigThumbSrc, undefined);
  assert.equal(thumbDetails.style.backgroundImage, 'url("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg")');
  assert.equal(thumbDetails.dataset.axoOrigThumbBg, undefined);
});

// 3. hideWatchedVideos.js: bidirectional configChange sync with re-entrancy guard
test("3. hideWatchedVideos: direct configWrite syncs watchedVideosMode and enableHideWatchedVideos without looping", () => {
  const cfg = createConfigBus({
    watchedVideosMode: "hide",
    enableHideWatchedVideos: true,
    hideWatchedVideosThreshold: 80,
    hideWatchedVideosPages: [],
    separateWatchedShelf: false,
  });

  const bodyClasses = new Set();
  const fakeDoc = {
    body: {
      classList: {
        add: (c) => bodyClasses.add(c),
        remove: (c) => bodyClasses.delete(c),
        contains: (c) => bodyClasses.has(c),
      },
    },
    querySelectorAll: () => [],
  };

  const ctx = chrome47.createContext({
    configRead: cfg.configRead,
    configWrite: cfg.configWrite,
    configChangeEmitter: cfg.emitter,
    subscribeDom: () => () => {},
    subscribeRoute: () => () => {},
    scheduleTimeout: () => () => {},
    registerNodeVisitor: () => {},
    REMOVE_NODE: { __remove: true },
    ShelfRenderer: () => ({}),
    isAdItem: () => false,
    location: { hash: "#/" },
    document: fakeDoc,
    console,
  });

  vm.runInContext(stripModuleSyntax(read("mods/shared/lockupHelper.js")), ctx);
  const src = read("mods/features/hideWatchedVideos.js")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  vm.runInContext(
    src +
      "\n;globalThis.__api = { initWatchedVideosDimmer, destroyWatchedVideosDimmer, getEffectiveWatchedMode, hideVideo };",
    ctx,
  );
  ctx.__api.initWatchedVideosDimmer();

  const watchedTile = {
    tileRenderer: {
      contentId: "watched1",
      header: {
        tileHeaderRenderer: {
          thumbnailOverlays: [{ thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: 95 } }],
        },
      },
    },
  };

  assert.equal(ctx.__api.getEffectiveWatchedMode(), "hide");
  assert.equal(ctx.__api.hideVideo([watchedTile]).length, 0);

  // Direct configWrite("watchedVideosMode", "off") must also set enableHideWatchedVideos = false
  cfg.writes.length = 0;
  cfg.configWrite("watchedVideosMode", "off");
  assert.equal(cfg.state.watchedVideosMode, "off");
  assert.equal(cfg.state.enableHideWatchedVideos, false);
  assert.equal(ctx.__api.getEffectiveWatchedMode(), "off");
  assert.equal(ctx.__api.hideVideo([watchedTile]).length, 1);
  assert.equal(cfg.writes.length, 2, "must not loop beyond 1 synced write");

  // Direct configWrite("watchedVideosMode", "dim") must set enableHideWatchedVideos = true
  cfg.writes.length = 0;
  cfg.configWrite("watchedVideosMode", "dim");
  assert.equal(cfg.state.enableHideWatchedVideos, true);
  assert.equal(ctx.__api.getEffectiveWatchedMode(), "dim");
  assert.equal(cfg.writes.length, 2);

  // Direct configWrite("enableHideWatchedVideos", false) must set watchedVideosMode = "off"
  cfg.writes.length = 0;
  cfg.configWrite("enableHideWatchedVideos", false);
  assert.equal(cfg.state.watchedVideosMode, "off");
  assert.equal(ctx.__api.getEffectiveWatchedMode(), "off");
  assert.equal(cfg.writes.length, 2);

  // Direct configWrite("enableHideWatchedVideos", true) from off must set watchedVideosMode = "hide"
  cfg.writes.length = 0;
  cfg.configWrite("enableHideWatchedVideos", true);
  assert.equal(cfg.state.watchedVideosMode, "hide");
  assert.equal(ctx.__api.getEffectiveWatchedMode(), "hide");
  assert.equal(cfg.writes.length, 2);

  ctx.__api.destroyWatchedVideosDimmer();
});

// 4. numberKeyShortcuts.js: digit 2 dispatches searchEndpoint
test("4. numberKeyShortcuts: navigation digit 2 dispatches searchEndpoint { query: '' } instead of FEsearch browseEndpoint", () => {
  const doc = createMockDom([]);
  const win = createTrackedTarget("window");
  win.document = doc;
  win.location = { hash: "#/watch?v=dQw4w9WgXcQ" };
  win.getComputedStyle = (el) => el.style || { display: "block", visibility: "visible", opacity: "1" };

  const dispatched = [];
  const toasts = [];
  let dispatchResult = { dispatched: true };

  const ctx = injectRuntimeBuses(
    chrome47.createContext({
      window: win,
      document: doc,
      console,
      configRead: (k) => (k === "numberKeyMode" ? "navigation" : false),
      getCurrentPlayer: () => null,
      getCurrentVideo: () => null,
      tryDispatchNativeCommand: (cmd) => {
        dispatched.push(cmd);
        return dispatchResult;
      },
      showToast: (title, sub) => toasts.push({ title, sub }),
      t: (_k, d) => d,
    }),
  );
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/diagTelemetry.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/featureDeps.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/numberKeyShortcuts.js")), ctx);

  ctx.initNumberKeyShortcuts({ window: win, document: doc });

  const res = ctx.handleNumberKeyEvent({ keyCode: 50, key: "2", isTrusted: true, repeat: false });
  assert.equal(res && res.handled, true);
  assert.equal(dispatched.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(dispatched[0])), { searchEndpoint: { query: "" } });
  assert.equal(dispatched[0].browseEndpoint, undefined);
  assert.equal(toasts[0].sub, "Search");

  // When native command dispatch returns false, falls back to #/search
  dispatchResult = { dispatched: false };
  ctx.handleNumberKeyEvent({ keyCode: 50, key: "2", isTrusted: true, repeat: false });
  assert.equal(win.location.hash, "#/search");

  ctx.destroyNumberKeyShortcuts();
  ctx.clearAllKeyHandlers();
});

// 5. pauseOnBlur.js: window.blur pauses playback and dynamic OFF tears down cleanly
test("5. pauseOnBlur: window.blur pauses playback on Watch, and dynamic OFF / destroy tear down cleanly", () => {
  const doc = createMockDom([]);
  const win = createTrackedTarget("window");
  win.document = doc;
  win.location = { hash: "#/watch?v=vidBlur123" };
  win.getComputedStyle = (el) => el.style || { display: "block", visibility: "visible", opacity: "1" };

  const cfg = createConfigBus({
    enablePauseOnBlur: true,
    enableAutoResumeOnMenuClose: false,
  });

  let pauseCalls = 0;
  const video = {
    paused: false,
    ended: false,
    pause() {
      pauseCalls += 1;
      this.paused = true;
    },
    play() {
      this.paused = false;
    },
  };

  const ctx = injectRuntimeBuses(
    chrome47.createContext({
      window: win,
      document: doc,
      console,
      configRead: cfg.configRead,
      configChangeEmitter: cfg.emitter,
      getCurrentPlayer: () => null,
      getCurrentVideo: () => video,
      getPlayerVideoId: () => "vidBlur123",
      watchVideoId: () => () => {},
      PlayerController: null,
      isAudioModeActive: () => false,
      isOverlayOpenCommand: () => false,
      isOverlayCloseCommand: () => false,
      scheduleTimeout: () => () => {},
    }),
  );
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/eventBus.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/pauseOnBlur.js")), ctx);

  ctx.initPauseOnBlur();
  assert.equal(win.listenerCount("blur"), 1, "window.blur listener attached when enabled");

  // Window blur pauses playback
  win.dispatchEvent({ type: "blur" });
  assert.equal(video.paused, true);
  assert.equal(pauseCalls, 1);
  assert.equal(ctx.getPauseOnBlurState().pausedByAxoTube, true);

  // Resume manually, then toggle enablePauseOnBlur OFF dynamically
  video.paused = false;
  cfg.configWrite("enablePauseOnBlur", false);
  assert.equal(win.listenerCount("blur"), 0, "window.blur listener detached on dynamic OFF");
  assert.equal(ctx.getPauseOnBlurState().pausedByAxoTube, false);

  // Subsequent blur must NOT pause
  win.dispatchEvent({ type: "blur" });
  assert.equal(video.paused, false);
  assert.equal(pauseCalls, 1);

  // Toggling back ON re-attaches listener and pauses on blur
  cfg.configWrite("enablePauseOnBlur", true);
  assert.equal(win.listenerCount("blur"), 1, "window.blur listener re-attached on dynamic ON");
  win.dispatchEvent({ type: "blur" });
  assert.equal(video.paused, true);
  assert.equal(pauseCalls, 2);

  // destroyPauseOnBlur removes window.blur cleanly
  ctx.destroyPauseOnBlur();
  assert.equal(win.listenerCount("blur"), 0);
});
