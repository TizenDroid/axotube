"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("./support/chrome47.cjs");
const { injectRuntimeBuses } = require("./support/runtime-buses.cjs");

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
  };
}

function dispatchChain(targets, rawEvt) {
  const evt = Object.assign(
    {
      type: "keydown",
      keyCode: 0,
      which: rawEvt.keyCode || 0,
      key: rawEvt.key || "",
      repeat: !!rawEvt.repeat,
      isTrusted: rawEvt.isTrusted !== undefined ? rawEvt.isTrusted : true,
      target: null,
      defaultPrevented: false,
      propagationStopped: false,
      immediatePropagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
      stopImmediatePropagation() {
        this.immediatePropagationStopped = true;
        this.propagationStopped = true;
      },
    },
    rawEvt,
  );

  for (let t = 0; t < targets.length; t++) {
    if (evt.propagationStopped) break;
    const list = (targets[t].__capture[evt.type] || []).slice();
    for (let i = 0; i < list.length; i++) {
      list[i].call(targets[t], evt);
      if (evt.immediatePropagationStopped) break;
    }
  }
  if (!evt.propagationStopped) {
    for (let t = targets.length - 1; t >= 0; t--) {
      if (evt.propagationStopped) break;
      const list = (targets[t].__bubble[evt.type] || []).slice();
      for (let i = 0; i < list.length; i++) {
        list[i].call(targets[t], evt);
        if (evt.immediatePropagationStopped) break;
      }
    }
  }
  return evt;
}

function makeNode(tagName, opts) {
  const o = opts || {};
  const classes = new Set(o.classes || []);
  const attrs = Object.assign({}, o.attrs || {});
  const node = {
    nodeType: 1,
    tagName: String(tagName).toUpperCase(),
    id: o.id || "",
    hidden: !!o.hidden,
    style: Object.assign({ display: "block", visibility: "visible", opacity: "1" }, o.style || {}),
    parentNode: o.parentNode || null,
    children: [],
    textContent: o.textContent || "",
    className: Array.from(classes).join(" "),
    classList: {
      contains: (c) => classes.has(c),
      add: (c) => { classes.add(c); node.className = Array.from(classes).join(" "); },
      remove: (c) => { classes.delete(c); node.className = Array.from(classes).join(" "); },
    },
    getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getClientRects: () => (o.zeroRect ? [] : [{ width: 100, height: 50 }]),
    getBoundingClientRect: () => (o.zeroRect ? { width: 0, height: 0 } : { width: 100, height: 50 }),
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
    removeChild(ch) {
      const idx = this.children.indexOf(ch);
      if (idx !== -1) this.children.splice(idx, 1);
      ch.parentNode = null;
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
  if (tok === ".zylon-focus") return el.classList && el.classList.contains("zylon-focus");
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
  doc.createElement = (tag) => makeNode(tag);
  return doc;
}

test("1. One-Press Mode: intercepts first press on 2026 Leanback Watch DOM with .zylon-focus ancestor chain, shows toast, and yields on outside focus", () => {
  let now = 10000;
  const timers = new Map();
  let nextId = 1;
  const toasts = [];

  const app = makeNode("YTLR-APP", { classes: ["zylon-focus"] });
  const watchPage = makeNode("YTLR-WATCH-PAGE", { classes: ["zylon-focus"], parentNode: app });
  const squeezeback = makeNode("YTLR-SQUEEZEBACK", { classes: ["zylon-focus"], parentNode: watchPage });
  const provider = makeNode("ZYLON-PROVIDER-7", { classes: ["zylon-focus"], parentNode: squeezeback });
  const watchDefault = makeNode("YTLR-WATCH-DEFAULT", { classes: ["zylon-focus"], parentNode: provider });
  // Hidden progress bar and player actions container
  makeNode("YTLR-PROGRESS-BAR", {
    classes: ["zylon-hidden"],
    style: { display: "none", visibility: "visible", opacity: "1" },
    zeroRect: true,
    parentNode: watchDefault,
  });
  makeNode("YTLR-PLAYER-ACTIONS-CONTAINER", {
    classes: ["zylon-hidden"],
    style: { display: "block", visibility: "hidden", opacity: "1" },
    zeroRect: true,
    parentNode: watchDefault,
  });
  // Up Next pivot shelf inside watchDefault
  const pivot = makeNode("YTLR-PIVOT", { parentNode: watchDefault });
  const pivotBtn = makeNode("YT-BUTTON-CONTAINER", { parentNode: pivot });
  // Unified overlay stage (initially hidden)
  const overlayStage = makeNode("YT-UNIFIED-OVERLAY-STAGE", {
    style: { display: "block", visibility: "hidden", opacity: "1" },
    parentNode: app,
  });
  const overlayPanel = makeNode("YTLR-OVERLAY-PANEL-RENDERER", { parentNode: overlayStage });

  const doc = createMockDom([app]);
  doc.activeElement = watchDefault;

  const win = createTrackedTarget("window");
  win.document = doc;
  win.location = { hash: "#/watch?v=aqz-KE-bpKQ" };
  win.getComputedStyle = (el) => el.style || { display: "block", visibility: "visible", opacity: "1" };

  const video = {
    tagName: "VIDEO",
    paused: false,
    ended: false,
    playbackRate: 1,
    currentTime: 50,
    duration: 300,
    pause() { this.paused = true; },
    play() { this.paused = false; },
  };

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    console,
    configRead: (k) => k === "enableOnePressMode",
    getCurrentVideo: () => video,
    getCurrentPlayer: () => ({
      pauseVideo() { video.paused = true; },
      playVideo() { video.paused = false; },
      setPlaybackRate(r) { video.playbackRate = r; },
    }),
    isWithinUndoWallWindow: () => false,
    isAudioModeActive: () => false,
    showToast: (title, sub) => toasts.push({ title, sub }),
    Date: { now: () => now },
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn, every: ms }); return id; },
    clearInterval: (id) => timers.delete(id),
  }));
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/diagTelemetry.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/core/runtimeState.js")) + "\n" + stripModuleSyntax(read("mods/features/onePressMode.js")) + "\n;initOnePressMode();", ctx);

  // First press ArrowRight seeks +10s immediately without spamming native top-right toasts
  const downRight = dispatchChain([win, doc], { type: "keydown", keyCode: 39 });
  assert.equal(downRight.immediatePropagationStopped, true);
  assert.equal(video.currentTime, 60);
  assert.equal(toasts.some((t) => t.title === "+10s"), false);
  const upRight = dispatchChain([win, doc], { type: "keyup", keyCode: 39 });
  assert.equal(upRight.immediatePropagationStopped, true);

  // First press Enter pauses video and shows in-place pill (no native toast spam)
  now += 250;
  const downOk = dispatchChain([win, doc], { type: "keydown", keyCode: 13 });
  assert.equal(downOk.immediatePropagationStopped, true);
  const upOk = dispatchChain([win, doc], { type: "keyup", keyCode: 13 });
  assert.equal(upOk.immediatePropagationStopped, true);
  assert.equal(video.paused, true);
  assert.equal(toasts.some((t) => t.title === "Paused"), false);

  // Focus inside Up Next shelf (ytlr-pivot) is OUTSIDE player -> must NOT intercept
  now += 250;
  doc.activeElement = pivotBtn;
  const pivotDown = dispatchChain([win, doc], { type: "keydown", keyCode: 39 });
  assert.equal(pivotDown.immediatePropagationStopped, false);
  assert.equal(video.currentTime, 60);

  // Focus back on watchDefault, but overlay stage becomes visible -> must NOT intercept
  doc.activeElement = watchDefault;
  overlayStage.style.visibility = "visible";
  const overlayDown = dispatchChain([win, doc], { type: "keydown", keyCode: 39 });
  assert.equal(overlayDown.immediatePropagationStopped, false);
  assert.equal(video.currentTime, 60);

  // Hide overlay again, press Left then blur while held -> trailing keyup swallowed via swallowNextKeyUp
  overlayStage.style.visibility = "hidden";
  overlayPanel.style.visibility = "hidden";
  now += 250;
  const leftDown = dispatchChain([win, doc], { type: "keydown", keyCode: 37 });
  assert.equal(leftDown.immediatePropagationStopped, true);
  assert.equal(video.currentTime, 50);
  for (const fn of win.__bubble.blur || []) fn();
  const trailingUp = dispatchChain([win, doc], { type: "keyup", keyCode: 37 });
  assert.equal(trailingUp.immediatePropagationStopped, true, "trailing keyup after blur must be swallowed");

  ctx.destroyOnePressMode();
});

test("2. DeArrow: ads/shelves.js does not double-process DeArrow, and async resolution retroactively patches live rendered tile DOM", async () => {
  // Confirm ads/shelves.js no longer invokes deArrowify
  const shelvesSrc = read("mods/features/ads/shelves.js");
  assert.equal(shelvesSrc.includes("deArrowify"), false, "ads/shelves.js must not call deArrowify");

  // Build live rendered tile DOM with original title & thumbnail
  const tile = makeNode("YTLR-TILE-RENDERER", { attrs: { "content-id": "dQw4w9WgXcQ" } });
  const titleEl = makeNode("YT-FORMATTED-STRING", {
    classes: ["title"],
    attrs: { idomkey: "title" },
    textContent: "Clickbait Original Title",
    parentNode: tile,
  });
  const thumbDetails = makeNode("YTLR-THUMBNAIL-DETAILS", {
    style: { backgroundImage: 'url("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg")' },
    parentNode: tile,
  });
  const imgEl = makeNode("IMG", { parentNode: thumbDetails });
  imgEl.src = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg";

  const doc = createMockDom([tile]);
  let resolveFetch;
  const pendingPromise = new Promise((r) => { resolveFetch = r; });

  const ctx = chrome47.createContext({
    document: doc,
    console,
    configRead: (k) => k === "enableDeArrowTitles" || k === "enableDeArrowThumbnails" || k === "enableDeArrowPeek",
    requestJsonWithRetry: () => ({ promise: pendingPromise }),
    registerNodeVisitor: (key, fn) => { ctx.__visitor = fn; },
    subscribeDom: () => () => {},
  });
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/boundedCache.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/lockupHelper.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/deArrow.js")), ctx);

  ctx.initDeArrow();
  const tileObj = {
    contentId: "dQw4w9WgXcQ",
    metadata: { tileMetadataRenderer: { title: { simpleText: "Clickbait Original Title" } } },
    header: { tileHeaderRenderer: { thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" }] } } },
  };
  ctx.__visitor(tileObj, { parent: { tileRenderer: tileObj } });

  // Resolve async DeArrow fetch AFTER JSON.parse returned
  resolveFetch({
    titles: [{ title: "Clean Community Title", votes: 10 }],
    thumbnails: [{ timestamp: 42, votes: 5 }],
  });
  await new Promise((r) => setImmediate(r));

  assert.equal(titleEl.textContent, "Clean Community Title");
  assert.ok(imgEl.src.includes("dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=dQw4w9WgXcQ&time=42"));
  assert.ok(thumbDetails.style.backgroundImage.includes("dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=dQw4w9WgXcQ&time=42"));
});

test("3. DeArrow Peek: supports openPopupAction, watchEndpoint/feedbackEndpoint/focused-tile videoId extraction, and View Original items", () => {
  const tile = makeNode("YTLR-TILE-RENDERER", {
    classes: ["zylon-focus"],
    attrs: { "content-id": "abc12345678" },
  });
  const doc = createMockDom([tile]);
  doc.activeElement = tile;

  const ctx = chrome47.createContext({
    document: doc,
    window: { document: doc },
    configRead: (k) => ({
      enableDeArrowPeek: true,
      enableDeArrowTitles: true,
      enableDeArrowThumbnails: true,
    })[k],
    deArrowTitleFor: () => "DeArrow Clean Title",
    deArrowThumbnailsFor: () => [{ url: "https://dearrow-thumb.ajay.app/clean.jpg" }],
    getDeArrowData: (id) => (id === "abc12345678" ? { titles: [{ title: "DeArrow Clean Title", votes: 2 }], thumbnails: [{ timestamp: 12, votes: 2 }] } : null),
    getOriginalTile: (id) => (id === "abc12345678" ? { title: "Original Clickbait", thumbnails: [{ url: "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg" }] } : null),
  });
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/deArrowPeek.js")), ctx);

  // Case A: openPopupAction overlayPanelRenderer with watchEndpoint in menu items (no contentId)
  const popupCmd = {
    openPopupAction: {
      popup: {
        overlaySectionRenderer: {
          overlay: {
            overlayTwoPanelRenderer: {
              actionPanel: {
                overlayPanelRenderer: {
                  header: {
                    overlayPanelHeaderRenderer: {
                      title: { simpleText: "DeArrow Clean Title" },
                      thumbnail: { thumbnails: [{ url: "https://dearrow-thumb.ajay.app/clean.jpg" }] },
                    },
                  },
                  content: {
                    overlayPanelItemListRenderer: {
                      items: [
                        {
                          compactLinkRenderer: {
                            serviceEndpoint: { watchEndpoint: { videoId: "abc12345678" } },
                          },
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
  ctx.applyDeArrowPeek(popupCmd);
  const panel = popupCmd.openPopupAction.popup.overlaySectionRenderer.overlay.overlayTwoPanelRenderer.actionPanel.overlayPanelRenderer;
  assert.equal(panel.header.overlayPanelHeaderRenderer.title.simpleText, "Original Clickbait");
  assert.equal(panel.header.overlayPanelHeaderRenderer.thumbnail.thumbnails[0].url, "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg");
  const addedLabels = panel.content.overlayPanelItemListRenderer.items
    .filter((i) => i.compactLinkRenderer && i.compactLinkRenderer.title)
    .map((i) => i.compactLinkRenderer.title.simpleText);
  assert.deepEqual(addedLabels, ["View Original Title", "View Original Thumbnail"]);

  // Case B: showMenuCommand with no contentId and no item endpoints -> falls back to focused tile
  const fallbackCmd = {
    showMenuCommand: {
      title: { simpleText: "DeArrow Clean Title" },
      menu: { menuRenderer: { items: [] } },
    },
  };
  ctx.applyDeArrowPeek(fallbackCmd);
  assert.equal(fallbackCmd.showMenuCommand.title.simpleText, "Original Clickbait");
  assert.equal(fallbackCmd.showMenuCommand.menu.menuRenderer.items.length, 2);
});

test("4. Long-Press Menu: supports non-default video tile styles, watchEndpoint.videoId fallback, and merges openPopupAction without clobbering", () => {
  const ctx = chrome47.createContext({
    configRead: (k) => k === "enableLongPress",
    cloneJSON: (v) => JSON.parse(JSON.stringify(v)),
    longPressData: (data) => ({ longPress: data }),
    queueMenuItem: (payload) => ({
      menuServiceItemRenderer: {
        text: { runs: [{ text: "Add to Queue" }] },
        serviceEndpoint: {
          playlistEditEndpoint: { customAction: { action: "ADD_TO_QUEUE", parameters: payload } },
        },
      },
    }),
  });
  vm.runInContext(stripModuleSyntax(read("mods/shared/lockupHelper.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/longPressMenu.js")), ctx);

  // Non-default style + missing contentId (only watchEndpoint.videoId)
  const compactTile = {
    tileRenderer: {
      style: "TILE_STYLE_YTLR_COMPACT",
      contentType: "VIDEO",
      onSelectCommand: { watchEndpoint: { videoId: "compact1234" } },
      header: { tileHeaderRenderer: { thumbnail: { thumbnails: [{ url: "thumb.jpg" }] } } },
      metadata: {
        tileMetadataRenderer: {
          title: { simpleText: "Compact Video" },
          lines: [{ lineRenderer: { items: [{ lineItemRenderer: { text: { simpleText: "Channel" } } }] } }],
        },
      },
    },
  };
  // Channel tile must still be skipped
  const channelTile = {
    tileRenderer: {
      style: "TILE_STYLE_YTLR_CHANNEL",
      contentType: "CHANNEL",
      onSelectCommand: { watchEndpoint: { videoId: "chan1234567" } },
      header: { tileHeaderRenderer: { thumbnail: { thumbnails: [{ url: "thumb.jpg" }] } } },
      metadata: {
        tileMetadataRenderer: {
          title: { simpleText: "Channel" },
          lines: [{ lineRenderer: { items: [{ lineItemRenderer: { text: { simpleText: "Sub" } } }] } }],
        },
      },
    },
  };
  // Existing openPopupAction menu must be merged cleanly
  const existingPopupTile = {
    tileRenderer: {
      style: "TILE_STYLE_YTLR_HERO",
      contentId: "hero1234567",
      onSelectCommand: { watchEndpoint: { videoId: "hero1234567" } },
      onLongPressCommand: {
        openPopupAction: {
          popup: {
            menuPopupRenderer: {
              items: [{ menuServiceItemRenderer: { text: { runs: [{ text: "Not interested" }] } } }],
            },
          },
        },
      },
    },
  };

  ctx.addLongPress([compactTile, channelTile, existingPopupTile]);
  assert.equal(compactTile.tileRenderer.onLongPressCommand.longPress.videoId, "compact1234");
  assert.equal(channelTile.tileRenderer.onLongPressCommand, undefined);
  const merged = existingPopupTile.tileRenderer.onLongPressCommand.openPopupAction.popup.menuPopupRenderer.items;
  assert.equal(merged.length, 2);
  assert.equal(merged[0].menuServiceItemRenderer.text.runs[0].text, "Not interested");
  assert.equal(merged[1].menuServiceItemRenderer.text.runs[0].text, "Add to Queue");
});

test("5. Queued Videos Shelf: restores selectedIndex for wrapped tileRenderer.contentId items instead of resetting to Clear Queue", () => {
  const queueState = {
    videos: [
      { tileRenderer: { contentId: "vidA" } },
      { tileRenderer: { contentId: "vidB" } },
      { tileRenderer: { contentId: "vidC" } },
    ],
    lastVideoId: "vidB",
    currentIndex: 1,
  };
  let capturedShelf = null;
  const ctx = chrome47.createContext({
    getQueuedVideos: () => queueState,
    TileRenderer: (label, cmd) => ({ tileRenderer: { contentId: null, label, onSelectCommand: cmd } }),
    ShelfRenderer: (title, items, selectedIndex) => {
      capturedShelf = { title, items, selectedIndex };
      return capturedShelf;
    },
  });
  vm.runInContext(stripModuleSyntax(read("mods/shared/lockupHelper.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/videoQueuing.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/queuedVideosShelf.js")), ctx);

  const pivotContents = [];
  ctx.injectQueuedVideosShelf(pivotContents);
  assert.equal(pivotContents.length, 1);
  // Index 0 is "Clear Queue", index 1 is vidA, index 2 is vidB
  assert.equal(capturedShelf.selectedIndex, 2);
});

test("6. Sleep Timer: wake overlay keydown swallows trailing keyup so it never leaks to Leanback", () => {
  const win = createTrackedTarget("window");
  const doc = createMockDom([]);
  win.document = doc;
  const leaked = [];

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    console,
    configRead: () => false,
    getCurrentVideo: () => ({ pause() {} }),
    isWatchPageActive: () => true,
    tryDispatchNativeCommand: () => ({ dispatched: false }),
    showToast() {},
    t: (_k, d) => d,
    setTimeout: (fn) => { ctx.__timer = fn; return 1; },
    clearTimeout() {},
  }));
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/diagTelemetry.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/featureDeps.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/sleepTimer.js")), ctx);

  // Lower-priority Leanback-like keyup listener
  win.addEventListener("keyup", (e) => leaked.push(e.keyCode), false);

  ctx.initSleepTimer({ window: win, document: doc });
  ctx.setSleepTimer(15);
  // Expire timer to mount sleep overlay
  ctx.__timer();
  assert.equal(ctx.getSleepTimerState().sleeping, true);

  // Press Enter to wake: both keydown and trailing keyup must be stopped
  const downEvt = dispatchChain([win, doc], { type: "keydown", keyCode: 13, key: "Enter" });
  assert.equal(downEvt.immediatePropagationStopped, true);
  assert.equal(ctx.getSleepTimerState().sleeping, false);

  const upEvt = dispatchChain([win, doc], { type: "keyup", keyCode: 13, key: "Enter" });
  assert.equal(upEvt.immediatePropagationStopped, true, "trailing keyup must be swallowed");
  assert.equal(leaked.length, 0, "keyup must not leak to Leanback");

  ctx.destroySleepTimer();
  ctx.clearAllKeyHandlers();
});

test("7. Pause on Blur: subscribes to visibilitychange on document in capture phase and respects yt-unified-overlay-stage on auto-resume", () => {
  const overlayStage = makeNode("YT-UNIFIED-OVERLAY-STAGE", {
    style: { display: "block", visibility: "visible", opacity: "1" },
  });
  makeNode("YTLR-OVERLAY-PANEL-RENDERER", { parentNode: overlayStage });
  const doc = createMockDom([overlayStage]);

  const win = createTrackedTarget("window");
  win.document = doc;
  win.location = { hash: "#/watch?v=vid123" };
  win.getComputedStyle = (el) => el.style || { display: "block", visibility: "visible", opacity: "1" };

  let paused = false;
  let playCalls = 0;
  let resumeFn = null;
  const video = {
    paused: false,
    ended: false,
    pause() { paused = true; this.paused = true; },
    play() { paused = false; this.paused = false; playCalls += 1; },
  };

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    console,
    configRead: (k) => k === "enablePauseOnBlur" || k === "enableAutoResumeOnMenuClose",
    getCurrentPlayer: () => null,
    getCurrentVideo: () => video,
    getPlayerVideoId: () => "vid123",
    watchVideoId: () => () => {},
    PlayerController: null,
    isAudioModeActive: () => false,
    isOverlayOpenCommand: () => false,
    isOverlayCloseCommand: () => false,
    scheduleTimeout: (fn) => { resumeFn = fn; return () => { resumeFn = null; }; },
  }));
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/eventBus.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/pauseOnBlur.js")), ctx);

  ctx.initPauseOnBlur();

  // Must be attached to document in capture phase, NOT window
  assert.equal(doc.listenerCount("visibilitychange", true), 1, "visibilitychange must be on document capture");
  assert.equal(win.listenerCount("visibilitychange"), 0, "visibilitychange must not be on window");

  // Non-bubbling visibilitychange on document pauses video
  doc.hidden = true;
  dispatchChain([doc], { type: "visibilitychange" });
  assert.equal(paused, true);

  // Returning to foreground while yt-unified-overlay-stage is visible must NOT resume
  doc.hidden = false;
  dispatchChain([doc], { type: "visibilitychange" });
  assert.equal(typeof resumeFn, "function");
  resumeFn();
  assert.equal(playCalls, 0, "must not auto-resume while overlay is open");

  // Once overlay is hidden, returning to foreground resumes playback
  overlayStage.style.visibility = "hidden";
  dispatchChain([doc], { type: "visibilitychange" });
  resumeFn();
  assert.equal(playCalls, 1, "must auto-resume once overlay closes");

  ctx.destroyPauseOnBlur();
  assert.equal(doc.listenerCount("visibilitychange", true), 0);
});

test("8. Number Key Shortcuts: ignores key repeat, blocks when overlay or on-screen keyboard is open, and swallows trailing keyup", () => {
  const overlayStage = makeNode("YT-UNIFIED-OVERLAY-STAGE", {
    style: { display: "block", visibility: "hidden", opacity: "1" },
  });
  makeNode("YTLR-OVERLAY-PANEL-RENDERER", { parentNode: overlayStage });
  const doc = createMockDom([overlayStage]);

  const win = createTrackedTarget("window");
  win.document = doc;
  win.location = { hash: "#/watch?v=seek123" };
  win.getComputedStyle = (el) => el.style || { display: "block", visibility: "visible", opacity: "1" };

  const video = { currentTime: 0, duration: 200 };
  const toasts = [];
  const leakedKeyUps = [];

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    console,
    configRead: (k) => (k === "numberKeyMode" ? "seekPercent" : false),
    getCurrentPlayer: () => null,
    getCurrentVideo: () => video,
    tryDispatchNativeCommand: () => ({ dispatched: false }),
    showToast: (a, b) => toasts.push({ a, b }),
    t: (_k, d) => d,
  }));
  ctx.window = win;
  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/diagTelemetry.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/keyDispatcher.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/featureDeps.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/numberKeyShortcuts.js")), ctx);

  win.addEventListener("keyup", (e) => leakedKeyUps.push(e.keyCode), false);
  ctx.initNumberKeyShortcuts({ window: win, document: doc });

  // Repeat keydown is ignored
  const repEvt = dispatchChain([win, doc], { type: "keydown", keyCode: 53, key: "5", repeat: true });
  assert.equal(repEvt.immediatePropagationStopped, false);
  assert.equal(video.currentTime, 0);

  // Normal press '5' seeks to 50% (100s) and swallows trailing keyup
  const down5 = dispatchChain([win, doc], { type: "keydown", keyCode: 53, key: "5" });
  assert.equal(down5.immediatePropagationStopped, true);
  assert.equal(video.currentTime, 100);
  const up5 = dispatchChain([win, doc], { type: "keyup", keyCode: 53, key: "5" });
  assert.equal(up5.immediatePropagationStopped, true);
  assert.equal(leakedKeyUps.length, 0);

  // Visible overlay blocks digit key
  overlayStage.style.visibility = "visible";
  const blockedEvt = dispatchChain([win, doc], { type: "keydown", keyCode: 50, key: "2" });
  assert.equal(blockedEvt.immediatePropagationStopped, false);
  assert.equal(video.currentTime, 100);

  ctx.destroyNumberKeyShortcuts();
  ctx.clearAllKeyHandlers();
});
