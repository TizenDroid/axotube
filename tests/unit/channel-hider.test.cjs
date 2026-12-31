// Runs the real channel hider, response pipeline and long-press menu together:
// what the menu entry stores must be what the filter matches on.
const { blankSyntax, loadLockupHelper } = require("../support/module-source.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (rel) => blankSyntax(fs.readFileSync(path.join(ROOT, rel), "utf8"));

function setup(hidden = [], { writeOk = true, uploaders = {}, hash = "#/" } = {}) {
  const config = { hiddenChannels: hidden, enableLongPress: true };
  const toasts = [];
  const listeners = [];
  const routes = [];
  const timers = [];
  const commands = [];
  const service = (action, parameters) => ({
    menuServiceItemRenderer: { serviceEndpoint: { signalAction: { customAction: { action, parameters } } } },
  });
  const ctx = chrome47.createContext({
    configRead: (key) => config[key],
    configWrite: (key, value) => {
      if (writeOk) {
        config[key] = value;
        listeners.forEach((fn) => fn({ detail: { key } }));
      }
      return writeOk;
    },
    debugLog() {},
    location: { hash },
    configChangeEmitter: {
      addEventListener: (_type, fn) => listeners.push(fn),
      removeEventListener: (_type, fn) => listeners.splice(listeners.indexOf(fn), 1),
    },
    subscribeRoute: (fn) => {
      routes.push(fn);
      return () => routes.splice(routes.indexOf(fn), 1);
    },
    scheduleTimeout: (fn) => {
      const timer = { fn, on: true };
      timers.push(timer);
      return () => { timer.on = false; };
    },
    tryDispatchNativeCommand: (command) => commands.push(JSON.stringify(command)),
    nativeJSONParse: JSON.parse,
    nativeJSONStringify: JSON.stringify,
    localStorage: { getItem: () => JSON.stringify(uploaders), setItem() {} },
    getJSON: () => assert.fail("no uploader is looked up from here"),
    showToast: (_title, text) => toasts.push(text),
    t: (key, vars) => (vars ? `${key}:${vars.name}` : key),
    queueMenuItem: (item) => service("ADD_TO_QUEUE", item),
    hideChannelMenuItem: (name) => service("AXO_HIDE_CHANNEL", name),
    longPressData: () => ({ showMenuCommand: { menu: { menuRenderer: { items: [] } } } }),
  });
  loadLockupHelper(ctx);
  for (const rel of ["mods/shared/responsePipeline.js", "mods/shared/ytResponseHelpers.js", "mods/features/subscriptionFilter.js", "mods/features/homeReload.js", "mods/features/channelHider.js", "mods/features/longPressMenu.js"]) {
    vm.runInContext(`(function () {\n${read(rel)}\n` + {
      "mods/shared/ytResponseHelpers.js":
        "Object.assign(globalThis, { SHELF_TYPES, SHELF_LIST_KEYS, textOf, responseBrowseId, getShelfItems });",
      "mods/shared/responsePipeline.js":
        "globalThis.registerNodeVisitor = registerNodeVisitor; globalThis.REMOVE_NODE = REMOVE_NODE; globalThis.run = runSinglePassVisitors; globalThis.metrics = getPipelineMetrics;",
      "mods/features/subscriptionFilter.js":
        "Object.assign(globalThis, { buildLookup, firstChannelName, isCardOfChannels, nameKey });",
      "mods/features/homeReload.js": "Object.assign(globalThis, { initHomeReload, destroyHomeReload, reloadBrowsePage });",
      "mods/features/channelHider.js":
        "globalThis.init = initChannelHider; globalThis.destroy = () => { destroyChannelHider(); destroyHomeReload(); }; globalThis.hideChannel = hideChannel;",
      "mods/features/longPressMenu.js": "globalThis.addLongPress = addLongPress;",
    }[rel] + "\n})();", ctx, { filename: rel });
  }
  ctx.init();
  ctx.initHomeReload();
  // Opens a page and lets the delayed reload run. Returns how often the page was reloaded.
  const settle = (nextHash) => {
    if (nextHash !== undefined) {
      ctx.location.hash = nextHash;
      routes.forEach((fn) => fn());
    }
    timers.splice(0).forEach((timer) => timer.on && timer.fn());
    const reloads = commands.splice(0);
    reloads.forEach((command) => assert.equal(command, '{"signalAction":{"signal":"SOFT_RELOAD_PAGE"}}'));
    return reloads.length;
  };
  return { ctx, config, toasts, listeners, routes, settle };
}

const tile = (id, channel) => ({
  tileRenderer: {
    contentId: id,
    onSelectCommand: { watchEndpoint: { videoId: id } },
    header: { tileHeaderRenderer: { thumbnail: { thumbnails: [{ url: "a" }] } } },
    metadata: {
      tileMetadataRenderer: {
        title: { simpleText: "Title " + id },
        lines: [{ lineRenderer: { items: [{ lineItemRenderer: { text: channel } }, { lineItemRenderer: { text: { simpleText: "1M views" } } }] } }],
      },
    },
  },
});
const named = (id, name) => tile(id, { runs: [{ text: name }] });
const lockup = (id, name) => ({
  lockupViewModel: {
    contentId: id,
    rendererContext: { commandContext: { onTap: { innertubeCommand: { watchEndpoint: { videoId: id } } } } },
    contentImage: { thumbnailViewModel: { image: { sources: [{ url: "a" }] } } },
    metadata: {
      lockupMetadataViewModel: {
        title: { content: "Title " + id },
        metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: name } }, { text: { content: "1M views" } }] }] } },
      },
    },
  },
});
const shelf = (...items) => ({ shelfRenderer: { content: { horizontalListRenderer: { items } } } });
const browse = (...contents) => ({
  contents: { tvBrowseRenderer: { content: { tvSurfaceContentRenderer: { content: { sectionListRenderer: { contents } } } } } },
});
const ids = (root) => (JSON.stringify(root).match(/"contentId":"[^"]+"/g) || []).map((s) => s.slice(13, -1));

test("videos of a hidden channel go, on tiles and lockups, ignoring case and spaces", () => {
  const { ctx } = setup([" some channel "]);
  const root = browse(shelf(named("a", "Some Channel"), named("b", "Other"), lockup("c", "SOME CHANNEL"), lockup("d", "Other")));
  ctx.run(root);
  assert.deepEqual(ids(root), ["b", "d"]);
  assert.equal(root.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents[0].shelfRenderer.content.horizontalListRenderer.items.length, 2);
});

test("only the whole channel name matches, never the title or a part of the name", () => {
  const { ctx } = setup(["Some", "Title a", "1M views"]);
  const root = browse(shelf(named("a", "Some Channel"), tile("b", undefined), lockup("c", "Something")));
  ctx.run(root);
  assert.deepEqual(ids(root), ["a", "b", "c"]);
});

test("a shelf left empty is removed, a shelf that came empty stays", () => {
  const { ctx } = setup(["X"]);
  const root = browse(shelf(named("a", "X")), shelf(), shelf(named("b", "Y")));
  ctx.run(root);
  const left = root.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents;
  assert.deepEqual(left.map((s) => s.shelfRenderer.content.horizontalListRenderer.items.length), [0, 1]);
});

test("continuations, grids and the watch page are filtered without leaving empty wrappers", () => {
  const { ctx } = setup(["X"]);
  const items = () => [named("a", "X"), named("b", "Y"), named("c", "X"), lockup("d", "X")];
  const roots = [
    { continuationContents: { horizontalListContinuation: { items: items() } } },
    { continuationContents: { gridContinuation: { items: items() } } },
    { continuationContents: { sectionListContinuation: { contents: [shelf(...items())] } } },
    { contents: { sectionListRenderer: { contents: [{ gridRenderer: { items: items() } }] } } },
    { contents: { singleColumnWatchNextResults: { pivot: { sectionListRenderer: { contents: [shelf(...items())] } } } } },
  ];
  for (const root of roots) {
    ctx.run(root);
    assert.deepEqual(ids(root), ["b"]);
    assert.equal(JSON.stringify(root).includes("{}"), false);
  }
});

test("a shelf that shares its array with the video queue does not empty the queue", () => {
  const { ctx } = setup(["X"]);
  const queue = [named("a", "X"), named("b", "Y")];
  const root = browse({ shelfRenderer: { content: { horizontalListRenderer: { items: queue } } } });
  ctx.run(root);
  assert.deepEqual(ids(root), ["b"]);
  assert.deepEqual(ids(queue), ["a", "b"]);
});

test("no response is walked while the list is empty or after destroy", () => {
  const { ctx, config } = setup([]);
  ctx.run(browse(shelf(named("a", "X"))));
  assert.equal(ctx.metrics().passCount, 0);
  config.hiddenChannels = ["X"];
  ctx.run({ streamingData: {} });
  assert.equal(ctx.metrics().passCount, 0, "player responses hold no tiles");
  ctx.destroy();
  const root = browse(shelf(named("a", "X")));
  ctx.run(root);
  assert.deepEqual(ids(root), ["a"]);
});

test("the long-press entry carries the name the filter matches, once per menu", () => {
  const native = named("c", "Native");
  native.tileRenderer.onLongPressCommand = { showMenuCommand: { menu: { menuRenderer: { items: [] } } } };
  const cards = [tile("a", { runs: [{ text: "Two " }, { text: "Runs" }] }), lockup("b", "Lock"), native];
  const { ctx, config } = setup();
  ctx.addLongPress(cards);
  ctx.addLongPress(cards);
  const commands = [
    cards[0].tileRenderer.onLongPressCommand,
    cards[1].lockupViewModel.rendererContext.commandContext.onLongPress.innertubeCommand,
    native.tileRenderer.onLongPressCommand,
  ];
  const names = commands.map((command) =>
    command.showMenuCommand.menu.menuRenderer.items
      .map((i) => i.menuServiceItemRenderer.serviceEndpoint.signalAction.customAction)
      .filter((a) => a.action === "AXO_HIDE_CHANNEL")
      .map((a) => a.parameters));
  assert.deepEqual(names, [["Two Runs"], ["Lock"], ["Native"]]);
  names.forEach((n) => ctx.hideChannel(n[0]));
  assert.equal(config.hiddenChannels.length, 3);
  const root = browse(shelf(...cards, named("z", "Kept")));
  ctx.run(root);
  assert.deepEqual([...new Set(ids(root))], ["z"]);
});

test("a tile without a channel name gets no hide entry", () => {
  const card = tile("a", undefined);
  card.tileRenderer.onLongPressCommand = { showMenuCommand: { menu: { menuRenderer: { items: [] } } } };
  setup().ctx.addLongPress([card]);
  assert.equal(JSON.stringify(card).includes("AXO_HIDE_CHANNEL"), false);
});

test("a shared video counts for its first channel, and known uploaders are used", () => {
  const { ctx, config } = setup([], { uploaders: { abcdefghijk: "Label" } });
  ctx.hideChannel("One and 2 more");
  assert.deepEqual([...config.hiddenChannels], ["One"]);
  ctx.hideChannel("Label");
  const root = browse(shelf(named("a", "One"), named("b", "One und 3 weitere"), named("abcdefghijk", "Artist"), named("c", "Artist"), named("d", "Two and 2 more")));
  ctx.run(root);
  assert.deepEqual(ids(root), ["c", "d"]);
});

test("hiding a channel reloads the open page once, because YouTube keeps Home", () => {
  const home = setup();
  home.ctx.hideChannel("X");
  assert.equal(home.settle(), 1);
  assert.equal(home.settle("#/browse?c=FElibrary"), 0);
  assert.equal(home.settle("#/"), 0, "Home is up to date");

  const library = setup([], { hash: "#/browse?c=FElibrary" });
  library.ctx.hideChannel("X");
  assert.equal(library.settle(), 1);
  assert.equal(library.settle("#/browse?c=FEsubscriptions"), 0);
  assert.equal(library.settle("#/"), 1, "Home was loaded before");
  assert.equal(library.settle("#/"), 0);
});

test("a changed Hide Elements setting reloads Home once, when it opens", () => {
  const browse = JSON.parse(fs.readFileSync(path.join(ROOT, "settings/browse.json"), "utf8"));
  const keys = Object.keys(browse).filter((key) => /^Hide Elements/.test(browse[key].group));
  // These two only change the Library and the Subscriptions page, which load anew each time.
  for (const key of keys.filter((k) => k !== "hiddenLibraryTabs" && k !== "subscriptionHiddenChannels")) {
    const h = setup([], { hash: "#/browse?c=FElibrary" });
    h.ctx.configWrite(key, true);
    assert.equal(h.settle(), 0, key);
    assert.equal(h.settle("#/"), 1, key);
    assert.equal(h.settle("#/browse?c=FElibrary"), 0, key);
    assert.equal(h.settle("#/"), 0, key);
  }
  const other = setup([], { hash: "#/browse?c=FElibrary" });
  other.ctx.configWrite("videoSpeed", 2);
  assert.equal(other.settle("#/"), 0);
});

test("a video is not restarted, and showing a channel again reloads Home when it opens", () => {
  const watch = setup([], { hash: "#/watch?v=abcdefghijk" });
  watch.ctx.hideChannel("X");
  assert.equal(watch.settle(), 0);
  assert.equal(watch.settle("#/"), 1);

  watch.ctx.configWrite("hiddenChannels", []);
  assert.equal(watch.settle(), 0, "not while the settings are open");
  assert.equal(watch.settle("#/browse?c=FEwhat_to_watch"), 1);

  watch.ctx.configWrite("hiddenChannels", ["Y"]);
  watch.ctx.destroy();
  assert.equal(watch.settle("#/"), 0);
  assert.equal(watch.listeners.length + watch.routes.length, 0);
});

test("hiding twice stores one name, and a failed save says so", () => {
  const { ctx, config, toasts } = setup();
  assert.equal(ctx.hideChannel(" X "), true);
  assert.equal(ctx.hideChannel("x"), true);
  assert.equal(ctx.hideChannel(undefined), false);
  assert.equal(JSON.stringify(config.hiddenChannels), '["X"]');
  assert.deepEqual(toasts, ["toasts.channelHidden:X", "toasts.channelHidden:x"]);

  const failing = setup([], { writeOk: false });
  assert.equal(failing.ctx.hideChannel("X"), false);
  assert.deepEqual(failing.toasts, ["toasts.channelHideFailed"]);
});

test("the runtime bridge hands every menu builder to the long-press chunk", () => {
  const source = fs.readFileSync(path.join(ROOT, "mods/features/longPressMenu.js"), "utf8");
  const bridge = fs.readFileSync(path.join(ROOT, "mods/core/runtimeBridge.js"), "utf8");
  const names = source.match(/import \{([^}]*)\} from "\.\.\/ui\/ytUI\.js"/)[1].match(/\w+/g);
  assert.ok(names.includes("hideChannelMenuItem"));
  for (const name of names) assert.ok(bridge.includes(`${name}: ytUI.${name},`), `${name} is on the bridge`);
});
