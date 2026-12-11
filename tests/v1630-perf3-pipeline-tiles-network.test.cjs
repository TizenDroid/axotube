"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("./support/chrome47.cjs");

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

function makeTileNode(videoId, origTitle, origThumbUrl) {
  const attrs = { "content-id": videoId };
  const titleEl = {
    nodeType: 1,
    tagName: "YT-FORMATTED-STRING",
    textContent: origTitle,
    dataset: {},
    attrs: { idomkey: "title" },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    removeAttribute(k) {
      delete this.attrs[k];
    },
  };
  const imgEl = {
    nodeType: 1,
    tagName: "IMG",
    src: origThumbUrl,
    dataset: {},
    attrs: { src: origThumbUrl },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    removeAttribute(k) {
      delete this.attrs[k];
    },
  };
  const thumbDetails = {
    nodeType: 1,
    tagName: "YTLR-THUMBNAIL-DETAILS",
    style: { backgroundImage: 'url("' + origThumbUrl + '")' },
    dataset: {},
    attrs: {},
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    removeAttribute(k) {
      delete this.attrs[k];
    },
    querySelector(sel) {
      return sel === "img" ? imgEl : null;
    },
  };
  const tile = {
    nodeType: 1,
    tagName: "YTLR-TILE-RENDERER",
    dataset: {},
    titleEl,
    imgEl,
    thumbDetails,
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
    },
    querySelector(sel) {
      if (sel === "ytlr-thumbnail-details") return thumbDetails;
      if (sel === "img") return imgEl;
      if (sel.indexOf("title") !== -1) return titleEl;
      return null;
    },
  };
  return tile;
}

// 1. longPressMenu.js: identical queue/details payloads with ZERO JSON.stringify/JSON.parse calls
test("1. longPressMenu: builds identical queue and video details payloads without JSON.stringify or JSON.parse", () => {
  let stringifyCalls = 0;
  let parseCalls = 0;
  const trackedJSON = {
    stringify() {
      stringifyCalls += 1;
      throw new Error("JSON.stringify must not be called per tile");
    },
    parse() {
      parseCalls += 1;
      throw new Error("JSON.parse must not be called per tile");
    },
  };

  const ctx = chrome47.createContext({
    JSON: trackedJSON,
    configRead: (k) => k === "enableLongPress",
    isWatchPageActive: () => false,
    reportNonFatal: (tag, err) => {
      throw err;
    },
    longPressData: (data) => ({ longPress: data }),
    queueMenuItem: (payload) => ({
      menuServiceItemRenderer: {
        serviceEndpoint: {
          playlistEditEndpoint: { customAction: { action: "ADD_TO_QUEUE", parameters: payload } },
        },
      },
    }),
    videoDetailsMenuItem: (payload) => ({
      menuServiceItemRenderer: {
        serviceEndpoint: {
          signalAction: { customAction: { action: "AXO_VIDEO_DETAILS", parameters: payload } },
        },
      },
    }),
  });

  vm.runInContext(stripModuleSyntax(read("mods/shared/lockupHelper.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/longPressMenu.js")), ctx);

  const sampleTile = {
    tileRenderer: {
      style: "TILE_STYLE_YTLR_DEFAULT",
      contentId: "abc12345678",
      contentType: "VIDEO",
      trackingParams: "tp123",
      onSelectCommand: {
        clickTrackingParams: "ctp456",
        watchEndpoint: { videoId: "abc12345678", playlistId: "PL123", startTimeSeconds: 42 },
      },
      header: {
        tileHeaderRenderer: {
          style: "TILE_HEADER_STYLE_DEFAULT",
          thumbnail: {
            thumbnails: [
              { url: "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg", width: 480, height: 360 },
              { url: "https://i.ytimg.com/vi/abc12345678/sddefault.jpg", width: 640, height: 480 },
            ],
          },
          thumbnailOverlays: [
            { thumbnailOverlayTimeStatusRenderer: { text: { simpleText: "12:34" }, style: "DEFAULT" } },
          ],
        },
      },
      metadata: {
        tileMetadataRenderer: {
          title: { simpleText: "Fast Tile Title" },
          lines: [
            { lineRenderer: { items: [{ lineItemRenderer: { text: { runs: [{ text: "Test Channel" }] } } }] } },
            { lineRenderer: { items: [{ lineItemRenderer: { text: { simpleText: "10K views" } } }] } },
          ],
        },
      },
    },
  };

  const queuePayload = ctx.makeQueuePayload(sampleTile);
  const detailsPayload = ctx.makeVideoDetailsPayload(sampleTile);
  ctx.addLongPress([sampleTile]);

  assert.equal(stringifyCalls, 0, "JSON.stringify must never be called");
  assert.equal(parseCalls, 0, "JSON.parse must never be called");

  // Exact payload shapes preserved and copied (not shared references)
  assert.notEqual(queuePayload.tileRenderer.metadata, sampleTile.tileRenderer.metadata);
  assert.notEqual(queuePayload.tileRenderer.header, sampleTile.tileRenderer.header);
  assert.notEqual(queuePayload.tileRenderer.onSelectCommand, sampleTile.tileRenderer.onSelectCommand);
  assert.deepEqual(JSON.parse(JSON.stringify(queuePayload.tileRenderer.onSelectCommand)), {
    clickTrackingParams: "ctp456",
    watchEndpoint: { videoId: "abc12345678", playlistId: "PL123", startTimeSeconds: 42 },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(detailsPayload)), {
    videoId: "abc12345678",
    title: "Fast Tile Title",
    channel: "Test Channel",
    metadata: "10K views",
    duration: "12:34",
    thumbnails: [
      { url: "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg", width: 480, height: 360 },
      { url: "https://i.ytimg.com/vi/abc12345678/sddefault.jpg", width: 640, height: 480 },
    ],
  });
  assert.equal(sampleTile.tileRenderer.onLongPressCommand.longPress.videoId, "abc12345678");
  assert.equal(sampleTile.tileRenderer.onLongPressCommand.longPress.title, "Fast Tile Title");
  assert.equal(sampleTile.tileRenderer.onLongPressCommand.longPress.subtitle, "Test Channel");
});

// 2. responsePipeline.js: lazy path construction + skip wildcard dispatch when no wildcard visitors
test("2. responsePipeline: skips path concatenation unless needsPath is true and skips wildcard dispatch when unused", () => {
  const ctx = chrome47.createContext({
    configRead: () => true,
    setPipelineMetricsState: () => {},
    scheduleTimeout: () => () => {},
    console,
  });
  vm.runInContext(stripModuleSyntax(read("mods/shared/responsePipeline.js")), ctx);

  const tree = { contents: { list: [{ tileRenderer: { id: "v1" } }, { otherNode: { a: 1 } }] } };

  const seenDefaultPaths = [];
  ctx.walkJsonTree(tree, [
    {
      types: ["tileRenderer"],
      fn: (_node, c) => {
        seenDefaultPaths.push(c.path);
      },
    },
  ]);
  assert.deepEqual(seenDefaultPaths, [""], "path should be empty string when no visitor sets needsPath");

  const seenFullPaths = [];
  ctx.walkJsonTree(tree, [
    {
      types: ["tileRenderer"],
      needsPath: true,
      fn: (_node, c) => {
        seenFullPaths.push(c.path);
      },
    },
  ]);
  assert.deepEqual(seenFullPaths, ["contents.list[0].tileRenderer"], "path built when needsPath is true");

  // Wildcard visitor gated off via shouldRun should not run
  let wildcardHits = 0;
  let typedHits = 0;
  ctx.walkJsonTree(tree, [
    {
      types: ["*"],
      shouldRun: () => false,
      fn: () => {
        wildcardHits += 1;
      },
    },
    {
      types: ["tileRenderer"],
      fn: () => {
        typedHits += 1;
      },
    },
  ]);
  assert.equal(wildcardHits, 0);
  assert.equal(typedHits, 1);
});

// 3. avatarQuality.js: skips wildcard walk in ultra mode and caps to 88px in balanced mode
test("3. avatarQuality: skips wildcard AST walk in ultra mode and caps balanced mode to 88px", () => {
  let perfMode = "ultra";
  let allowAvatar = false;

  const ctx = chrome47.createContext({
    configRead: () => true,
    setPipelineMetricsState: () => {},
    scheduleTimeout: () => () => {},
    getPerformanceMode: () => perfMode,
    shouldAllowAvatarUpgrade: () => allowAvatar,
    console,
  });
  vm.runInContext(stripModuleSyntax(read("mods/shared/responsePipeline.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/avatarQuality.js")), ctx);

  ctx.initAvatarQuality();

  // Ultra mode: shouldAllowAvatarUpgrade() === false -> wildcard walk completely skipped
  const ultraPayload = {
    avatar: { url: "https://yt3.ggpht.com/abc=s48-c-k-c0x00ffffff-no-rj", width: 48, height: 48 },
  };
  ctx.runSinglePassVisitors(ultraPayload, { text: JSON.stringify(ultraPayload) });
  assert.equal(ultraPayload.avatar.url, "https://yt3.ggpht.com/abc=s48-c-k-c0x00ffffff-no-rj");
  assert.equal(ctx.getPipelineMetrics().passCount, 0, "ultra mode skips avatar wildcard walk completely");

  // Balanced mode: caps upgrade to 88px instead of 176px
  perfMode = "balanced";
  allowAvatar = true;
  const balancedPayload = {
    small: { url: "https://yt3.ggpht.com/abc=s48-c-k-c0x00ffffff-no-rj", width: 48, height: 48 },
    medium: { url: "https://yt3.ggpht.com/def=s88-c-k-c0x00ffffff-no-rj", width: 88, height: 88 },
  };
  ctx.runSinglePassVisitors(balancedPayload, { text: JSON.stringify(balancedPayload) });
  assert.equal(balancedPayload.small.url, "https://yt3.ggpht.com/abc=s88-c-k-c0x00ffffff-no-rj");
  assert.equal(balancedPayload.small.width, 88);
  assert.equal(balancedPayload.medium.url, "https://yt3.ggpht.com/def=s88-c-k-c0x00ffffff-no-rj", "88px not upgraded to 176px in balanced mode");

  // Off mode: upgrades to full 176px
  perfMode = "off";
  const offPayload = {
    medium: { url: "https://yt3.ggpht.com/def=s88-c-k-c0x00ffffff-no-rj", width: 88, height: 88 },
  };
  ctx.runSinglePassVisitors(offPayload, { text: JSON.stringify(offPayload) });
  assert.equal(offPayload.medium.url, "https://yt3.ggpht.com/def=s176-c-k-c0x00ffffff-no-rj");
  assert.equal(offPayload.medium.width, 176);
});

// 4. deArrow.js: skips browse fetches when titles & thumbnails are off (even if peek is on),
//    skips in ultra mode, and flushPendingDomPatches queries ytlr-tile-renderer only ONCE
test("4. deArrow: skips browse fetches when titles/thumbs off or ultra mode, and flushes pending DOM patches in a single query", async () => {
  let fetchCalls = 0;
  let queryCalls = 0;
  let allowDeArrow = true;
  const cfgState = {
    enableDeArrowTitles: false,
    enableDeArrowThumbnails: false,
    enableDeArrowPeek: true,
  };

  const pendingResolvers = {};
  let domCallback = null;
  let liveTiles = [];

  const mockDoc = {
    querySelectorAll(sel) {
      if (sel === "ytlr-tile-renderer") queryCalls += 1;
      return liveTiles;
    },
  };

  const ctx = chrome47.createContext({
    document: mockDoc,
    console,
    configRead: (k) => cfgState[k],
    configChangeEmitter: { addEventListener() {} },
    shouldAllowDeArrow: () => allowDeArrow,
    requestJsonWithRetry: (url) => {
      fetchCalls += 1;
      const vid = /[?&]videoID=([^&]+)/.exec(url)[1];
      return {
        promise: new Promise((resolve) => {
          pendingResolvers[vid] = resolve;
        }),
      };
    },
    registerNodeVisitor: (_key, fn, opts) => {
      ctx.__visitor = fn;
      ctx.__visitorOpts = opts;
    },
    subscribeDom: (fn) => {
      domCallback = fn;
      return () => {
        domCallback = null;
      };
    },
  });

  vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/boundedCache.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/lockupHelper.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/deArrow.js")), ctx);
  ctx.initDeArrow();

  const makeItem = (vid) => ({
    tileRenderer: {
      contentId: vid,
      metadata: { tileMetadataRenderer: { title: { simpleText: "Orig " + vid } } },
      header: { tileHeaderRenderer: { thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg" }] } } },
    },
  });

  // Case A: titles=false, thumbnails=false, peek=true -> ZERO browse fetches
  assert.equal(ctx.__visitorOpts.shouldRun(), false);
  ctx.deArrowify([makeItem("vidAAAAAAAA")]);
  ctx.__visitor(makeItem("vidAAAAAAAA").tileRenderer, {});
  assert.equal(fetchCalls, 0, "must not fire browse fetches when only peek is enabled");

  // Case B: titles=true, but ultra mode (shouldAllowDeArrow === false) -> ZERO browse fetches
  cfgState.enableDeArrowTitles = true;
  allowDeArrow = false;
  assert.equal(ctx.__visitorOpts.shouldRun(), false);
  ctx.deArrowify([makeItem("vidBBBBBBBB")]);
  ctx.__visitor(makeItem("vidBBBBBBBB").tileRenderer, {});
  assert.equal(fetchCalls, 0, "must not fire browse fetches in ultra mode");

  // Case C: titles=true, shouldAllowDeArrow=true -> fetches 3 videos, DOM not rendered yet -> queues pending patches
  allowDeArrow = true;
  assert.equal(ctx.__visitorOpts.shouldRun(), true);
  ctx.deArrowify([makeItem("vid11111111"), makeItem("vid22222222"), makeItem("vid33333333")]);
  assert.equal(fetchCalls, 3);

  pendingResolvers["vid11111111"]({ titles: [{ title: "Clean 1", votes: 5 }] });
  pendingResolvers["vid22222222"]({ titles: [{ title: "Clean 2", votes: 5 }] });
  pendingResolvers["vid33333333"]({ titles: [{ title: "Clean 3", votes: 5 }] });
  await new Promise((r) => setImmediate(r));

  assert.equal(typeof domCallback, "function", "pending DOM observer subscribed");

  // Now render all 3 tiles into the DOM and flush once
  const t1 = makeTileNode("vid11111111", "Orig 1", "https://i.ytimg.com/vi/vid11111111/hqdefault.jpg");
  const t2 = makeTileNode("vid22222222", "Orig 2", "https://i.ytimg.com/vi/vid22222222/hqdefault.jpg");
  const t3 = makeTileNode("vid33333333", "Orig 3", "https://i.ytimg.com/vi/vid33333333/hqdefault.jpg");
  liveTiles = [t1, t2, t3];
  queryCalls = 0;

  domCallback([]);
  assert.equal(queryCalls, 1, "flushPendingDomPatches must query ytlr-tile-renderer only ONCE for 3 pending videos");
  assert.equal(t1.titleEl.textContent, "Clean 1");
  assert.equal(t2.titleEl.textContent, "Clean 2");
  assert.equal(t3.titleEl.textContent, "Clean 3");
  assert.equal(domCallback, null, "observer detaches after all pending videos are patched");
});

// 5. thumbnailFallback.js: skips new Image() probing when disabled / in performance mode
test("5. thumbnailFallback: skips new Image() probing when shouldAllowThumbnailFallbackProbe is false", () => {
  let allowProbe = false;
  let imageCreated = 0;
  function FakeImage() {
    imageCreated += 1;
  }

  let capturedDomHandler = null;
  const ctx = chrome47.createContext({
    Image: FakeImage,
    shouldAllowThumbnailFallbackProbe: () => allowProbe,
    configRead: () => true,
    subscribeDom: (fn) => {
      capturedDomHandler = fn;
      return () => {};
    },
  });

  vm.runInContext(stripModuleSyntax(read("mods/shared/boundedCache.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/hqThumbnails.js")), ctx);
  vm.runInContext(stripModuleSyntax(read("mods/features/thumbnailFallback.js")), ctx);

  const mockDoc = {
    body: {},
    addEventListener() {},
  };
  ctx.installThumbnailFallback(mockDoc);

  const el = {
    nodeType: 1,
    tagName: "YTLR-THUMBNAIL-DETAILS",
    isConnected: true,
    style: { backgroundImage: 'url("https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg")' },
  };

  assert.equal(ctx.probeBackgroundThumbnail(el, FakeImage), false);
  capturedDomHandler([{ type: "attributes", attributeName: "style", target: el }]);
  assert.equal(imageCreated, 0, "must not spawn Image probes when shouldAllowThumbnailFallbackProbe is false");

  // When allowed, spawns probe normally
  allowProbe = true;
  assert.equal(ctx.probeBackgroundThumbnail(el, FakeImage), true);
  assert.equal(imageCreated, 1);
});

// 6. hqThumbnails.js + hqThumbnailsFocusObserver.js: off mode skips rewrites/warming, balanced caps to sddefault, observer debounces 100ms
test("6. hqThumbnails & focusObserver: off skips rewrites/warming, balanced caps to sddefault, observer uses 100ms debounce", () => {
  let mode = "off";
  let imageConstructed = 0;
  function FakeImage() {
    imageConstructed += 1;
  }

  const hqCtx = chrome47.createContext({
    Image: FakeImage,
    hqThumbnailMode: () => mode,
    configRead: (k) => (k === "hqThumbnailQuality" ? "max" : true),
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    registerNodeVisitor: () => {},
    installThumbnailFallback: () => {},
    uninstallThumbnailFallback: () => {},
    console,
  });
  vm.runInContext(stripModuleSyntax(read("mods/shared/boundedCache.js")), hqCtx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/hqThumbnails.js")), hqCtx);
  vm.runInContext(stripModuleSyntax(read("mods/features/hqThumbnails.js")), hqCtx);

  const origThumbs = [{ url: "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg", width: 480, height: 360 }];
  const tileOff = {
    onSelectCommand: { watchEndpoint: { videoId: "abc12345678" } },
    header: { tileHeaderRenderer: { thumbnail: { thumbnails: origThumbs } } },
  };

  // Off mode: no rewrite, no warmThumbnails
  hqCtx.hqifyTileRenderer(tileOff);
  assert.equal(tileOff.header.tileHeaderRenderer.thumbnail.thumbnails, origThumbs);
  assert.equal(imageConstructed, 0);

  // Balanced (hover) mode: caps "max" to "sd" (sddefault, 640x480)
  mode = "hover";
  hqCtx.hqifyTileRenderer(tileOff);
  assert.equal(tileOff.header.tileHeaderRenderer.thumbnail.thumbnails[0].url, "https://i.ytimg.com/vi/abc12345678/sddefault.jpg");
  assert.equal(tileOff.header.tileHeaderRenderer.thumbnail.thumbnails[0].width, 640);

  // Focus observer: subscribes with debounceMs: 100
  let subscribeOpts = null;
  let bootFn = null;
  const foCtx = chrome47.createContext({
    document: {
      readyState: "complete",
      body: {},
      getElementById: () => ({}),
      querySelector: () => null,
    },
    Image: FakeImage,
    hqThumbnailMode: () => "hover",
    configRead: (k) => (k === "hqThumbnailQuality" ? "max" : true),
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    subscribeDom: (_fn, opts) => {
      subscribeOpts = opts;
      return () => {};
    },
    scheduleTimeout: (fn) => {
      bootFn = fn;
      return () => {};
    },
    console,
  });
  vm.runInContext(stripModuleSyntax(read("mods/shared/boundedCache.js")), foCtx);
  vm.runInContext(stripModuleSyntax(read("mods/shared/hqThumbnails.js")), foCtx);
  vm.runInContext(stripModuleSyntax(read("mods/features/hqThumbnailsFocusObserver.js")), foCtx);

  foCtx.initHqThumbnailsFocusObserver();
  assert.equal(typeof bootFn, "function");
  bootFn();
  assert.equal(subscribeOpts && subscribeOpts.debounceMs, 100);
});

// 7. corsShim.js: reuses cached URL parser without creating a new <a> element per call
test("7. corsShim: reuses URL parser without calling createElement('a') on every request", () => {
  const ctx = chrome47.createContext({});
  vm.runInContext(stripModuleSyntax(read("mods/features/corsShim.js")), ctx);

  let createCount = 0;
  const win = {
    location: {
      hostname: "localhost",
      origin: "http://localhost:8080",
      protocol: "http:",
      host: "localhost:8080",
    },
    document: {
      createElement(tag) {
        if (tag === "a") createCount += 1;
        let current = "";
        return {
          set href(v) {
            if (v.startsWith("//")) current = "https:" + v;
            else current = v;
          },
          get href() {
            return current;
          },
        };
      },
    },
  };

  // Absolute URLs: 0 createElement calls
  for (let i = 0; i < 10; i++) {
    const out = ctx.rewriteForProxy(win, "https://www.gstatic.com/youtube/img/icon_" + i + ".png");
    assert.equal(out, "http://localhost:8080/cors-bypass/https://www.gstatic.com/youtube/img/icon_" + i + ".png");
  }
  assert.equal(createCount, 0, "absolute URLs must not create anchor elements");

  // Protocol-relative URLs: creates at most 1 cached anchor element across repeated calls
  for (let i = 0; i < 10; i++) {
    const out = ctx.rewriteForProxy(win, "//www.gstatic.com/rel_" + i + ".png");
    assert.equal(out, "http://localhost:8080/cors-bypass/https://www.gstatic.com/rel_" + i + ".png");
  }
  assert.equal(createCount, 1, "relative URLs must reuse a single cached anchor element");
});

// 8. hideWatchedVideos.js, focusPrefetch.js, noTranslation.js: debounce & performance mode gating
test("8. hideWatchedVideos, focusPrefetch, noTranslation: debounce options and performance mode gating", () => {
  // hideWatchedVideos: dimmerObserver uses debounceMs: 150 and ultra clears inline filter
  let dimmerOpts = null;
  const bodyClasses = new Set();
  const tileClasses = new Set();
  const watchedTile = {
    classList: {
      contains: (c) => tileClasses.has(c),
      add: (c) => tileClasses.add(c),
      remove: (c) => tileClasses.delete(c),
    },
    style: { filter: "grayscale(0.8)" },
    querySelector: (sel) =>
      sel.indexOf("resume-playback") !== -1
        ? { getAttribute: (k) => (k === "data-percent-watched" ? "95" : null) }
        : null,
  };
  const hwCtx = chrome47.createContext({
    document: {
      body: {
        classList: {
          add: (c) => bodyClasses.add(c),
          remove: (c) => bodyClasses.delete(c),
          contains: (c) => bodyClasses.has(c),
        },
      },
      querySelectorAll: () => [watchedTile],
    },
    location: { hash: "#/" },
    configRead: (k) => ({ watchedVideosMode: "dim", hideWatchedVideosThreshold: 80, hideWatchedVideosPages: [] })[k],
    configWrite: () => {},
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    subscribeDom: (_fn, opts) => {
      dimmerOpts = opts;
      return () => {};
    },
    subscribeRoute: () => () => {},
    scheduleTimeout: () => () => {},
    registerNodeVisitor: () => {},
    REMOVE_NODE: {},
    isUltraPerformance: () => true,
    ShelfRenderer: () => ({}),
    isAdItem: () => false,
  });
  vm.runInContext(stripModuleSyntax(read("mods/shared/lockupHelper.js")), hwCtx);
  vm.runInContext(stripModuleSyntax(read("mods/features/hideWatchedVideos.js")), hwCtx);
  hwCtx.initWatchedVideosDimmer();
  assert.equal(dimmerOpts && dimmerOpts.debounceMs, 150, "dimmerObserver must use debounceMs: 150");
  assert.equal(bodyClasses.has("axo-dim-watched-ultra"), true);
  assert.equal(watchedTile.style.filter, "", "ultra mode clears inline grayscale filter");
  hwCtx.destroyWatchedVideosDimmer();

  // focusPrefetch: gated on shouldAllowFocusPrefetch()
  let allowPrefetch = false;
  const fpCtx = chrome47.createContext({
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    subscribeDom: () => () => {},
    shouldAllowFocusPrefetch: () => allowPrefetch,
    isPerformanceMode: () => false,
    extractVideoIdFromThumbnailUrl: () => null,
    prefetchSponsorBlock: () => {},
    prefetchReturnDislike: () => {},
    scheduleTimeout: () => () => {},
    document: { body: {}, addEventListener() {}, removeEventListener() {} },
  });
  vm.runInContext(stripModuleSyntax(read("mods/features/focusPrefetch.js")), fpCtx);
  const prefetcher = fpCtx.createFocusPrefetcher();
  prefetcher.syncWithConfig();
  assert.equal(prefetcher.isActive(), false, "focusPrefetch must stay inactive when shouldAllowFocusPrefetch is false");
  allowPrefetch = true;
  prefetcher.syncWithConfig();
  assert.equal(prefetcher.isActive(), true, "focusPrefetch activates when shouldAllowFocusPrefetch is true");
  prefetcher.stop();

  // noTranslation: skips scheduleHomeFocusCheck & subscribeDom in ultra mode, uses 250ms debounce otherwise
  let ultra = true;
  let ntDomOpts = null;
  let ntTimeoutScheduled = 0;
  const ntCtx = chrome47.createContext({
    document: { addEventListener() {}, removeEventListener() {} },
    window: { location: { hash: "#/" }, removeEventListener() {} },
    configRead: (k) => k === "enableNoTranslationTitles",
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    isUltraPerformance: () => ultra,
    isWatchPageActive: () => false,
    subscribeDom: (_fn, opts) => {
      ntDomOpts = opts;
      return () => {};
    },
    subscribeRoute: () => () => {},
    scheduleTimeout: () => {
      ntTimeoutScheduled += 1;
      return () => {};
    },
    PlayerController: null,
    getCurrentPlayer: () => null,
    getPlayerVideoId: () => null,
    onWatchEnter: null,
    onWatchLeave: null,
    onVideoChange: null,
    MAX_NO_TRANSLATION_CACHE_ENTRIES: 64,
    TILE_ORIG_TITLE_ATTR: "data-orig",
    hasSwitchedAudio: () => false,
    getCachedOriginalMetadata: () => null,
    clearNoTranslationCache: () => {},
    fetchOriginalMetadata: () => Promise.resolve(null),
    isOriginalAudioTrack: () => false,
    isAutoDubbedAudioTrack: () => false,
    selectOriginalAudioTrack: () => null,
    applyOriginalAudioTrack: () => false,
    hasActiveDeArrowTitle: () => false,
    applyOriginalTitleToDom: () => false,
    isAdOrShortsTile: () => false,
    extractTileVideoId: () => null,
    applyOriginalTitleToTile: () => false,
    findFocusedTile: () => null,
    restoreOriginalTitleInDom: () => {},
  });
  vm.runInContext(stripModuleSyntax(read("mods/features/noTranslation.js")), ntCtx);
  ntCtx.initNoTranslation();
  assert.equal(ntDomOpts, null, "ultra mode skips subscribeDom for noTranslation");
  assert.equal(ntTimeoutScheduled, 0, "ultra mode skips scheduleHomeFocusCheck");
  ntCtx.destroyNoTranslation();

  ultra = false;
  ntCtx.initNoTranslation();
  assert.equal(ntDomOpts && ntDomOpts.debounceMs, 250, "noTranslation subscribeDom debounces at 250ms");
  assert.equal(ntTimeoutScheduled, 1);
  ntCtx.destroyNoTranslation();
});
