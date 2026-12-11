"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const acorn = require(path.resolve(__dirname, "..", "service", "node_modules", "acorn"));
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");
const chrome47 = require("./support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const MANIFEST = JSON.parse(read("settings-manifest.json"));
const SCHEMA = JSON.parse(read("config-schema.json"));
const CONFIG_UI = JSON.parse(read("service/web/config-ui.json"));
const configPolicy = require(path.join(ROOT, "shared/configPolicy.js"));

// Helper to build a YouTube tileRenderer with optional progress bar %
function makeTile(videoId, percentWatched) {
  const overlays = [];
  if (typeof percentWatched === "number" && percentWatched > 0) {
    overlays.push({
      thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: percentWatched },
    });
  }
  return {
    tileRenderer: {
      contentId: videoId,
      onSelectCommand: { watchEndpoint: { videoId } },
      header: {
        tileHeaderRenderer: {
          thumbnailOverlays: overlays,
        },
      },
    },
  };
}

function makeShelf(title, items) {
  return {
    shelfRenderer: {
      shelfHeaderRenderer: { title: { simpleText: title } },
      content: { horizontalListRenderer: { items } },
    },
  };
}

// Loads mods/features/hideWatchedVideos.js into an isolated VM harness
function loadHideWatchedHarness(initialConfig = {}, hash = "#/", domTiles = []) {
  const config = Object.assign(
    {
      watchedVideosMode: "off",
      enableHideWatchedVideos: false,
      hideWatchedVideosThreshold: 80,
      hideWatchedVideosPages: [],
      separateWatchedShelf: false,
    },
    initialConfig,
  );
  const visitors = [];
  const REMOVE_NODE = { __axotubeRemoveNode: true };
  const bodyClasses = new Set();

  function makeClassList(set) {
    return {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      contains: (c) => set.has(c),
    };
  }

  const fakeTileEls = domTiles.map((pct) => {
    const cls = new Set();
    const progressEl = {
      style: { width: pct > 0 ? `${pct}%` : "" },
      getAttribute: (attr) => (attr === "style" && pct > 0 ? `width: ${pct}%;` : null),
    };
    const overlayEl = pct > 0
      ? {
          style: {},
          getAttribute: () => null,
          querySelector: (sel) =>
            sel.includes("progress") || sel.includes("Progress") || sel.includes("width")
              ? progressEl
              : null,
        }
      : null;
    return {
      _pct: pct,
      classList: makeClassList(cls),
      _classes: cls,
      querySelector: (sel) => (sel.includes("resume-playback") ? overlayEl : null),
    };
  });

  const fakeDocument = {
    body: { classList: makeClassList(bodyClasses) },
    querySelectorAll: (sel) => (sel.includes("ytlr-tile-renderer") ? fakeTileEls : []),
  };

  let observerConnected = false;
  class FakeMutationObserver {
    constructor(cb) {
      this._cb = cb;
    }
    observe() {
      observerConnected = true;
    }
    disconnect() {
      observerConnected = false;
    }
  }

  const listeners = {};
  const ctx = chrome47.createContext({
    configRead: (k) => config[k],
    configChangeEmitter: {
      addEventListener: (ev, fn) => {
        listeners[ev] = fn;
      },
      removeEventListener: (ev) => {
        delete listeners[ev];
      },
    },
    registerNodeVisitor: (type, fn, opts) => {
      visitors.push({ type, fn, opts });
    },
    REMOVE_NODE,
    ShelfRenderer: (simpleText, items, selectedIndex = 0) => ({
      shelfRenderer: {
        shelfHeaderRenderer: { title: { simpleText } },
        tvhtml5ShelfRendererType: "TVHTML5_SHELF_RENDERER_TYPE_GRID",
        content: { horizontalListRenderer: { items, selectedIndex, visibleItemCount: 3 } },
      },
    }),
    isAdItem: () => false,
    location: { hash },
    document: fakeDocument,
    window: { addEventListener: () => {}, removeEventListener: () => {} },
    MutationObserver: FakeMutationObserver,
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    setTimeout,
    clearTimeout,
    console,
  });

  const domBusSrc = read("mods/shared/domBus.js")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  vm.runInContext(domBusSrc, ctx, { filename: "domBus.js" });

  let src = read("mods/features/hideWatchedVideos.js")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  src += `\n;globalThis.__api = {
    getEffectiveWatchedMode,
    shouldHideTileRenderer,
    hideVideo,
    applySeparateWatchedShelf,
    scanWatchedTiles,
    syncWatchedDimMode,
    initWatchedVideosDimmer,
    destroyWatchedVideosDimmer
  };`;
  require("./support/module-source.cjs").loadLockupHelper(ctx);
  vm.runInContext(src + "\n;initHideWatchedVideosVisitor();", ctx, { filename: "hideWatchedVideos.js" });

  return {
    api: ctx.__api,
    config,
    visitors,
    REMOVE_NODE,
    bodyClasses,
    fakeTileEls,
    isObserverConnected: () => observerConnected,
  };
}

// ── 1. Watched Videos 3-Way Mode & Legacy Compatibility ─────────────────────

test("watchedVideosMode supports off, dim, hide and falls back to legacy enableHideWatchedVideos", () => {
  const h = loadHideWatchedHarness({ watchedVideosMode: "off", enableHideWatchedVideos: false });
  assert.equal(h.api.getEffectiveWatchedMode(), "off");

  // Legacy enableHideWatchedVideos=true activates hide mode when watchedVideosMode is off
  h.config.enableHideWatchedVideos = true;
  assert.equal(h.api.getEffectiveWatchedMode(), "hide");

  // Explicit dim overrides legacy boolean
  h.config.watchedVideosMode = "dim";
  assert.equal(h.api.getEffectiveWatchedMode(), "dim");

  // Explicit hide
  h.config.watchedVideosMode = "hide";
  assert.equal(h.api.getEffectiveWatchedMode(), "hide");

  // configPolicy migrates legacy enableHideWatchedVideos=true -> watchedVideosMode="hide"
  const migrated = configPolicy.migrateConfigData({ enableHideWatchedVideos: true });
  assert.equal(migrated.data.watchedVideosMode, "hide");
});

test("hide mode removes watched tiles meeting threshold; dim and off keep tiles in response", () => {
  const items = [makeTile("vid-unwatched", 0), makeTile("vid-half", 50), makeTile("vid-80", 80), makeTile("vid-95", 95)];

  const hOff = loadHideWatchedHarness({ watchedVideosMode: "off", hideWatchedVideosThreshold: 80 });
  assert.equal(hOff.api.hideVideo(items).length, 4);

  const hDim = loadHideWatchedHarness({ watchedVideosMode: "dim", hideWatchedVideosThreshold: 80 });
  assert.equal(hDim.api.hideVideo(items).length, 4, "dim mode keeps tiles in feed");

  const hHide = loadHideWatchedHarness({ watchedVideosMode: "hide", hideWatchedVideosThreshold: 80 });
  const remaining = hHide.api.hideVideo(items);
  assert.deepEqual(
    remaining.map((it) => it.tileRenderer.contentId),
    ["vid-unwatched", "vid-half"],
  );

  // Visitor returns REMOVE_NODE only in hide mode
  const visitor = hHide.visitors.find((v) => v.opts && v.opts.name === "hideWatchedVideos");
  assert.ok(visitor);
  assert.equal(visitor.opts.priority, 15);
  assert.equal(visitor.fn(items[2].tileRenderer), hHide.REMOVE_NODE);
  assert.equal(visitor.fn(items[1].tileRenderer), undefined);
});

test("dim mode adds body.axo-dim-watched and .axo-watched-tile on DOM tiles >= threshold", () => {
  const h = loadHideWatchedHarness(
    { watchedVideosMode: "dim", hideWatchedVideosThreshold: 80 },
    "#/",
    [0, 40, 80, 95],
  );
  h.api.initWatchedVideosDimmer();
  assert.equal(h.bodyClasses.has("axo-dim-watched"), true);
  assert.equal(h.isObserverConnected(), true);
  assert.equal(h.fakeTileEls[0]._classes.has("axo-watched-tile"), false);
  assert.equal(h.fakeTileEls[1]._classes.has("axo-watched-tile"), false);
  assert.equal(h.fakeTileEls[2]._classes.has("axo-watched-tile"), true);
  assert.equal(h.fakeTileEls[3]._classes.has("axo-watched-tile"), true);

  // Switching to off removes body class, disconnects observer, and strips tile classes
  h.config.watchedVideosMode = "off";
  h.api.syncWatchedDimMode();
  assert.equal(h.bodyClasses.has("axo-dim-watched"), false);
  assert.equal(h.isObserverConnected(), false);
  assert.equal(h.fakeTileEls[2]._classes.has("axo-watched-tile"), false);
  h.api.destroyWatchedVideosDimmer();

  // Verify CSS rules exist in mods/ui/ui.css
  const css = read("mods/ui/ui.css");
  assert.ok(css.includes("body.axo-dim-watched"));
  assert.ok(css.includes(".axo-watched-tile"));
  assert.ok(css.includes("grayscale(0.85)"));
  assert.ok(css.includes(".zylon-focus"));
});

// ── 2. Separate "Watched / Rewatch" Home Shelf ──────────────────────────────

test("separateWatchedShelf collects unique watched tiles into a Watched / Rewatch shelf on Home (capped at 20)", () => {
  const h = loadHideWatchedHarness(
    {
      watchedVideosMode: "hide",
      separateWatchedShelf: true,
      hideWatchedVideosThreshold: 80,
    },
    "#/",
  );

  // Build 25 watched items (including duplicate IDs) + 2 unwatched items across 2 shelves
  const shelf1Items = [makeTile("fresh-1", 10), makeTile("watched-1", 90), makeTile("watched-2", 85)];
  const shelf2Items = [makeTile("fresh-2", 0), makeTile("watched-1", 92)]; // duplicate watched-1
  for (let i = 3; i <= 25; i++) {
    shelf2Items.push(makeTile(`watched-${i}`, 88));
  }

  const shelves = [makeShelf("Recommended", shelf1Items), makeShelf("More Videos", shelf2Items)];
  const injected = h.api.applySeparateWatchedShelf(shelves, { contents: { tvBrowseRenderer: {} } });
  assert.equal(injected, true);
  assert.equal(shelves.length, 3, "Watched / Rewatch shelf inserted right after top recommendations");
  assert.equal(shelves[1].shelfRenderer.shelfHeaderRenderer.title.simpleText, "Watched / Rewatch");

  const rewatchItems = shelves[1].shelfRenderer.content.horizontalListRenderer.items;
  assert.equal(rewatchItems.length, 20, "capped at 20 items");

  const ids = rewatchItems.map((it) => it.tileRenderer.contentId);
  assert.equal(new Set(ids).size, 20, "deduplicated by videoId");

  // Original shelves in hide mode no longer contain the watched items
  assert.deepEqual(
    Array.from(shelves[0].shelfRenderer.content.horizontalListRenderer.items, (it) => it.tileRenderer.contentId),
    ["fresh-1"],
  );
  assert.deepEqual(
    Array.from(shelves[2].shelfRenderer.content.horizontalListRenderer.items, (it) => it.tileRenderer.contentId),
    ["fresh-2"],
  );

  // Rewatch shelf tiles must NOT be pruned by hideWatchedVideosVisitor
  const visitor = h.visitors.find((v) => v.opts && v.opts.name === "hideWatchedVideos");
  assert.equal(visitor.fn(rewatchItems[0].tileRenderer), undefined, "rewatch tile protected from visitor pruning");
});

test("separateWatchedShelf merges into an existing Continue watching shelf without duplicating", () => {
  const h = loadHideWatchedHarness(
    {
      watchedVideosMode: "dim",
      separateWatchedShelf: true,
      hideWatchedVideosThreshold: 80,
    },
    "#/?browseId=FEtopics",
  );
  const shelves = [
    makeShelf("Top picks", [makeTile("vid-a", 95), makeTile("vid-b", 90)]),
    makeShelf("Continue watching", [makeTile("vid-a", 95)]),
  ];
  const merged = h.api.applySeparateWatchedShelf(shelves, { contents: { tvBrowseRenderer: {} } });
  assert.equal(merged, true);
  assert.equal(shelves.length, 2, "merged into existing Continue watching shelf instead of adding a third");
  const mergedIds = shelves[1].shelfRenderer.content.horizontalListRenderer.items.map(
    (it) => it.tileRenderer.contentId,
  );
  assert.deepEqual(mergedIds, ["vid-a", "vid-b"]);
});

// ── 3. Simple vs Advanced Settings Mode (TV & Phone Web Config) ─────────────

function loadTvSettingsHarness(initial = {}) {
  const config = Object.assign({ settingsMode: "advanced", watchedVideosMode: "off" }, initial);
  const shown = [];
  const writes = [];
  const hostWindow = { h5vcc: { tizentube: { GetVersion: () => "1.0", SetFrameRate() {} } } };
  const SOURCE = [
    "mods/ui/settings/manifestSettings.generated.js",
  "mods/ui/settings/metadata.js",
  "mods/ui/settings/sections.js",
  "mods/ui/settings/treeBuilder.js",
    "mods/ui/settings/renderers.js",
    "mods/ui/settings/actions.js",
    "mods/ui/settings.js",
  ]
    .map((rel) => read(rel))
    .join("\n");

  const ctx = chrome47.createContext({
    t: (k) => k,
    AXOTUBE_VERSION: "test",
    configSchema: SCHEMA,
    configRead: (k) => config[k],
    writeClientSetting: (k, valName, value) => {
      writes.push({ k, valName, value });
      config[k] = value;
      return true;
    },
    getSleepTimerLabel: () => "Off",
    generateQRCode: (link) => ({ link }),
    getPairingInfo: () => null,
    getServiceStatus: () => ({ checked: true, service: null, proxy: null }),
    refreshStatus: () => {},
    setLaunchMode: () => {},
    showToast: () => {},
    location: { href: "" },
    showModal: (header, content, id, update) =>
      shown.push({ header, rows: content.overlayPanelItemListRenderer.items, id, update }),
    buttonItem: (title, icon, commands) => ({
      title: title.title,
      subtitle: title.subtitle,
      secondaryIcon: icon && icon.secondaryIcon,
      commands,
    }),
    overlayPanelItemListRenderer: (items, selectedIndex) => ({
      overlayPanelItemListRenderer: { items, selectedIndex },
    }),
    overlayMessageRenderer: (text) => ({ text }),
    QrCodeRenderer: (qr) => ({ qr: qr.link }),
    window: hostWindow,
    nativeHost: () => hostWindow.h5vcc.tizentube,
    isWebOS: () => false,
    isSafeModeActive: () => false,
    console,
  });

  let src = SOURCE.replace(BLANK_IMPORT, blank)
    .replace(/^export default /m, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  src += "\n;globalThis.__api = { modernUI, handleSettingsAction, buildSettingsTree };";
  vm.runInContext(src, ctx, { filename: "settings.js" });
  return { api: ctx.__api, config, shown, writes };
}

test("TV settings renders streamlined Simple menu vs full Advanced tree and toggles in 1 click", () => {
  const h = loadTvSettingsHarness({ settingsMode: "advanced", watchedVideosMode: "dim" });
  h.api.modernUI();
  const advTitles = Array.from(h.shown[0].rows, (r) => r.title).filter(Boolean);
  assert.equal(advTitles[0], "settings.mode.title", "Settings mode switcher is right at the top");
  assert.equal(advTitles[1], "settings.webConfig.title", "Phone Sync & QR is pinned at row 2 in Advanced mode");
  assert.ok(advTitles.includes("settings.sections.browse.title"));
  assert.ok(advTitles.includes("settings.sections.system.title"));

  // Check redesigned Watched Videos submenu under Home & Browsing (children visible when mode !== off)
  const tree = h.api.buildSettingsTree();
  const browsing = tree.find((n) => n && n.name === "settings.sections.browse.title");
  const watchedSub = browsing.options.find((n) => n && n.name === "settings.browsing.hideWatched.title");
  assert.ok(watchedSub, "Watched Videos submenu exists");
  const watchedChildTitles = Array.from(watchedSub.options).filter(Boolean).map((n) => n.name);
  assert.deepEqual(watchedChildTitles, [
    "Watched videos",
    "Watched threshold",
    "Separate Rewatch row",
    "settings.browsing.hideWatched.pages.title",
  ]);

  // When watchedVideosMode is off, dependent rows are hidden
  h.config.watchedVideosMode = "off";
  const treeOff = h.api.buildSettingsTree();
  const browsingOff = treeOff.find((n) => n && n.name === "settings.sections.browse.title");
  const watchedSubOff = browsingOff.options.find((n) => n && n.name === "settings.browsing.hideWatched.title");
  assert.deepEqual(Array.from(watchedSubOff.options).filter(Boolean).map((n) => n.name), ["Watched videos"]);

  // 1-click toggle to Simple mode via SETTINGS_TOGGLE_MODE
  const modeCmd = h.shown[0].rows[0].commands[0].customAction;
  assert.equal(modeCmd.action, "SETTINGS_TOGGLE_MODE");
  h.api.handleSettingsAction(modeCmd.action, modeCmd.parameters);
  assert.equal(h.config.settingsMode, "simple");

  const simplePanel = h.shown[h.shown.length - 1];
  assert.equal(simplePanel.update, true, "root modal refreshed in place");
  const simpleTitles = Array.from(simplePanel.rows, (r) => r.title).filter(Boolean);
  assert.equal(simpleTitles[0], "settings.mode.title");
  assert.equal(simpleTitles[1], "settings.webConfig.title", "Phone Sync & QR is pinned at row 2 in Simple mode");
  assert.ok(simpleTitles.includes("Block Ads"));
  assert.ok(simpleTitles.includes("Watched Videos"));
  assert.ok(simpleTitles.includes("Audio-only screen off"), "OLED Screen-Off clarified in Simple mode");
  assert.ok(simpleTitles.includes("settings.playback.sleepTimer.cycle (Off)"), "Sleep Timer shown in Simple mode");
  assert.ok(!simpleTitles.includes("settings.sections.system.title"), "TV & System category hidden in Simple mode");
  assert.ok(!simpleTitles.includes("settings.about.title"), "About hidden in Simple mode");
});

test("Phone Web Config config-ui.json carries tier:'simple' and config.js filters Simple vs Advanced", () => {
  const simpleEntries = Object.entries(CONFIG_UI.settings).filter(([, s]) => s.tier === "simple");
  assert.ok(simpleEntries.length >= 12 && simpleEntries.length <= 16, `expected 12-16 simple settings, got ${simpleEntries.length}`);
  assert.equal(CONFIG_UI.settings.settingsMode.tier, "simple");
  assert.equal(CONFIG_UI.settings.watchedVideosMode.tier, "simple");
  assert.equal(MANIFEST.settings.settingsMode.default, "advanced");

  // Load service/web/config.js in a minimal DOM sandbox to test axotubeConfigInternals
  const stubEl = () => ({
    hidden: false,
    textContent: "",
    className: "",
    value: "",
    style: {},
    addEventListener: () => {},
    setAttribute: () => {},
    appendChild: () => {},
    querySelectorAll: () => [],
    focus: () => {},
    parentNode: { className: "", querySelectorAll: () => [] },
  });
  const ctx = chrome47.createContext({
    window: {
      AXOTUBE_WEB: { schema: SCHEMA, uiUrl: "/config-ui.json" },
      axotubeAssetError: () => {},
      addEventListener: () => {},
      scrollTo: () => {},
    },
    document: {
      getElementById: stubEl,
      createElement: stubEl,
      addEventListener: () => {},
      activeElement: {},
    },
    location: { search: "", pathname: "/" },
    localStorage: { getItem: () => "", setItem: () => {}, removeItem: () => {} },
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(CONFIG_UI), text: () => Promise.resolve("{}") }),
    setTimeout,
    clearTimeout,
    console,
  });
  vm.runInContext(read("service/web/config.js"), ctx, { filename: "service/web/config.js" });

  const internals = ctx.window.axotubeConfigInternals;
  assert.ok(internals && typeof internals.filterSettingsForMode === "function");

  const simpleMap = internals.filterSettingsForMode(CONFIG_UI, "simple", "");
  const advMap = internals.filterSettingsForMode(CONFIG_UI, "advanced", "");
  assert.ok(Object.keys(simpleMap).length < Object.keys(advMap).length);
  assert.equal(Object.keys(simpleMap).length, simpleEntries.length);
  assert.ok(simpleMap.enableAdBlock);
  assert.ok(simpleMap.watchedVideosMode);
  assert.equal(simpleMap.enableDebugLogs, undefined, "advanced-only setting excluded in simple mode");
  assert.ok(advMap.enableDebugLogs, "advanced-only setting included in advanced mode");
});

// ── 4. Acorn ES5 / ES2020 Syntax Verification ───────────────────────────────

test("Acorn verifies ES5 on legacy bundle + web config files, and ES2020 on modern bundle", () => {
  for (const rel of ["dist/userScript.legacy.js", "service/web/config.js", "service/webConfigPage.js"]) {
    const code = read(rel);
    assert.doesNotThrow(
      () => acorn.parse(code, { ecmaVersion: 5, sourceType: "script" }),
      `${rel} must parse as strict ES5`,
    );
  }
  assert.doesNotThrow(
    () => acorn.parse(read("dist/userScript.modern.js"), { ecmaVersion: 2020, sourceType: "script" }),
    "dist/userScript.modern.js must parse as ES2020",
  );
});
