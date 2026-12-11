const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blankSyntax, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST, loadLockupHelper } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");

function createEarlySandbox(opts = {}) {
  const sessionStore = Object.assign({}, opts.sessionStorage || {});
  const localStore = Object.assign({}, opts.localStorage || {});

  function makeStorage(backing) {
    return {
      getItem(k) { return Object.prototype.hasOwnProperty.call(backing, k) ? backing[k] : null; },
      setItem(k, v) { backing[k] = String(v); },
      removeItem(k) { delete backing[k]; },
      clear() { Object.keys(backing).forEach((k) => delete backing[k]); },
    };
  }

  function FakeNodeList(items) {
    this.length = items.length;
    for (let i = 0; i < items.length; i++) this[i] = items[i];
  }

  class FakeRequest {
    constructor(input, init) {
      this.url = String(input);
      this.method = (init && init.method) || "GET";
      this.credentials = (init && init.credentials) || "omit";
    }
  }

  const origIsTypeSupported = () => true;
  const loc = {
    href: "http://127.0.0.1:8081/tv" + (opts.search || ""),
    hostname: "127.0.0.1",
    host: "127.0.0.1:8081",
    protocol: "http:",
    origin: "http://127.0.0.1:8081",
    pathname: "/tv",
    search: opts.search || "",
    hash: "#/",
  };

  const sandbox = {
    console,
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return t; },
    clearTimeout,
    Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error, TypeError, Function, Promise, Symbol,
    URL: global.URL,
    location: loc,
    document: {
      location: loc,
      createElement: () => ({ href: "" }),
      addEventListener() {},
      removeEventListener() {},
    },
    navigator: { userAgent: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) Chrome/47.0.2526.69" },
    sessionStorage: makeStorage(sessionStore),
    localStorage: makeStorage(localStore),
    NodeList: FakeNodeList,
    Request: FakeRequest,
    fetch: () => Promise.resolve({}),
    MediaSource: { isTypeSupported: origIsTypeSupported },
    addEventListener() {},
    removeEventListener() {},
    _origIsTypeSupported: origIsTypeSupported,
    _OrigRequest: FakeRequest,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  return vm.createContext(sandbox);
}

test("early.js honors persisted Crash-Loop Watchdog Safe Mode in sessionStorage without URL param", () => {
  const earlyCode = fs.readFileSync(path.join(ROOT, "dist/early.js"), "utf8");
  const ctx = createEarlySandbox({
    sessionStorage: {
      "axotube:boot:watchdog": JSON.stringify({ attempts: [1, 2, 3], safeMode: true }),
    },
  });

  vm.runInContext(earlyCode, ctx, { filename: "dist/early.js" });

  // Polyfills and corsShim must still be active
  assert.equal(typeof ctx.AbortController, "function");
  assert.equal(typeof ctx.NodeList.prototype[ctx.Symbol.iterator], "function");
  assert.notEqual(ctx.Request, ctx._OrigRequest, "corsShim Request wrapper stays active");

  // Early feature hooks must be skipped in Watchdog Safe Mode
  assert.equal(ctx.MediaSource.isTypeSupported, ctx._origIsTypeSupported, "codecPreference skipped");
  assert.equal(Object.getOwnPropertyDescriptor(ctx, "ytcfg"), undefined, "earlyFlags skipped");
  assert.equal(ctx.__axotubeEarlyFlags, undefined, "earlyFlags registry not installed");
});

test("early.js honors ?axotube_safe_mode=true (case-insensitive) and installs hooks when Safe Mode is off", () => {
  const earlyCode = fs.readFileSync(path.join(ROOT, "dist/early.js"), "utf8");

  const safeCtx = createEarlySandbox({ search: "?axotube_safe_mode=TRUE" });
  vm.runInContext(earlyCode, safeCtx, { filename: "dist/early.js" });
  assert.equal(safeCtx.__axotubeEarlyFlags, undefined, "earlyFlags skipped for ?axotube_safe_mode=TRUE");

  const normalCtx = createEarlySandbox({
    sessionStorage: {
      "axotube:boot:watchdog": JSON.stringify({ attempts: [], safeMode: false }),
    },
  });
  vm.runInContext(earlyCode, normalCtx, { filename: "dist/early.js" });
  assert.ok(normalCtx.__axotubeEarlyFlags, "earlyFlags installed when Safe Mode is off");
});

function loadHideWatched(configOverrides) {
  const src = fs.readFileSync(path.join(ROOT, "mods/features/hideWatchedVideos.js"), "utf8");
  const cfg = Object.assign(
    {
      watchedVideosMode: "hide",
      separateWatchedShelf: true,
      hideWatchedVideosThreshold: 80,
      hideWatchedVideosPages: "home",
    },
    configOverrides || {}
  );
  const stripped = blankSyntax(src, [BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST]);
  const wrapper = `${stripped}\nmodule.exports = { applySeparateWatchedShelf, shouldHideTileRenderer };`;
  const mod = { exports: {} };
  const ctx = vm.createContext({
    module: mod,
    exports: mod.exports,
    console,
    Object,
    Array,
    Number,
    String,
    RegExp,
    isFinite,
    window: { location: { hash: "#/" } },
    document: { body: { className: "" } },
    configRead: (k) => cfg[k],
    configWrite: (k, v) => { cfg[k] = v; },
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    subscribeDom: () => () => {},
    registerNodeVisitor: () => () => {},
    REMOVE_NODE: { __axotubeRemoveNode: true },
    isUltraPerformance: () => false,
    ShelfRenderer: (title, items) => ({
      shelfRenderer: {
        headerRenderer: { shelfHeaderRenderer: { title: { simpleText: title } } },
        content: { horizontalListRenderer: { items } },
      },
    }),
    isAdItem: () => false,
    subscribeRoute: () => () => {},
    scheduleTimeout: () => () => {},
  });
  loadLockupHelper(ctx);
  vm.runInContext(wrapper, ctx, { filename: "mods/features/hideWatchedVideos.js" });
  return mod.exports;
}

function makeLockupCard(id, pct) {
  return {
    lockupViewModel: {
      contentId: id,
      contentImage: {
        thumbnailViewModel: {
          overlays: pct > 0
            ? [{ thumbnailBottomOverlayViewModel: { progressBar: { thumbnailOverlayProgressBarViewModel: { startPercent: pct } } } }]
            : [],
        },
      },
      metadata: { lockupMetadataViewModel: { title: { content: "Video " + id } } },
    },
  };
}

test("applySeparateWatchedShelf moves watched lockupViewModel cards from clusterShelfRenderer and clusterShelfViewModel", () => {
  const { applySeparateWatchedShelf, shouldHideTileRenderer } = loadHideWatched();

  const watched1 = makeLockupCard("WatchedVid01", 95);
  const fresh1 = makeLockupCard("FreshVid0001", 15);
  const watched2 = makeLockupCard("WatchedVid02", 88);

  const shelves = [
    {
      clusterShelfRenderer: {
        header: { shelfHeaderViewModel: { title: { content: "Recommended" } } },
        content: {
          shelfListViewModel: {
            items: [watched1, fresh1],
          },
        },
      },
    },
    {
      clusterShelfViewModel: {
        header: { title: { content: "Recent" } },
        items: [watched2],
      },
    },
  ];

  const moved = applySeparateWatchedShelf(shelves, { contents: { tvBrowseRenderer: {} } }, { isHome: true });
  assert.equal(moved, true, "watched lockups were separated");

  // Second shelf had only watched2, so it should be removed; a Rewatch shelf should be inserted at index 1.
  assert.equal(shelves.length, 2);
  assert.equal(shelves[0].clusterShelfRenderer.content.shelfListViewModel.items.length, 1);
  assert.equal(shelves[0].clusterShelfRenderer.content.shelfListViewModel.items[0].lockupViewModel.contentId, "FreshVid0001");

  const rewatchItems = shelves[1].shelfRenderer.content.horizontalListRenderer.items;
  assert.equal(rewatchItems.length, 2);
  const ids = Array.from(rewatchItems, (it) => it.lockupViewModel.contentId).sort();
  assert.deepEqual(ids, ["WatchedVid01", "WatchedVid02"]);
  // Rewatch copies must be protected from hideVideo / hideWatchedVideosVisitor
  assert.equal(shouldHideTileRenderer(rewatchItems[0].lockupViewModel, 80), false);
});

test("applySeparateWatchedShelf appends into an existing clusterShelfRenderer Rewatch shelf", () => {
  const { applySeparateWatchedShelf } = loadHideWatched();

  const existing = makeLockupCard("OldWatched01", 90);
  const newlyWatched = makeLockupCard("NewWatched02", 92);
  const fresh = makeLockupCard("FreshVideo03", 0);

  const shelves = [
    {
      clusterShelfRenderer: {
        header: { shelfHeaderViewModel: { title: { content: "Continue watching" } } },
        content: { shelfListViewModel: { items: [existing] } },
      },
    },
    {
      clusterShelfRenderer: {
        header: { shelfHeaderViewModel: { title: { content: "For you" } } },
        content: { shelfListViewModel: { items: [newlyWatched, fresh] } },
      },
    },
  ];

  const moved = applySeparateWatchedShelf(shelves, { contents: { tvBrowseRenderer: {} } }, { isHome: true });
  assert.equal(moved, true);
  assert.equal(shelves.length, 2, "did not create a duplicate Rewatch shelf");
  const rewatchItems = shelves[0].clusterShelfRenderer.content.shelfListViewModel.items;
  assert.deepEqual(
    Array.from(rewatchItems, (it) => it.lockupViewModel.contentId),
    ["OldWatched01", "NewWatched02"]
  );
  assert.deepEqual(
    Array.from(shelves[1].clusterShelfRenderer.content.shelfListViewModel.items, (it) => it.lockupViewModel.contentId),
    ["FreshVideo03"]
  );
});
