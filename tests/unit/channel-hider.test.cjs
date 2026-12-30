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

function setup(hidden = [], { writeOk = true, uploaders = {} } = {}) {
  const config = { hiddenChannels: hidden, enableLongPress: true };
  const toasts = [];
  const service = (action, parameters) => ({
    menuServiceItemRenderer: { serviceEndpoint: { signalAction: { customAction: { action, parameters } } } },
  });
  const ctx = chrome47.createContext({
    configRead: (key) => config[key],
    configWrite: (key, value) => {
      if (writeOk) config[key] = value;
      return writeOk;
    },
    debugLog() {},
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
  for (const rel of ["mods/shared/responsePipeline.js", "mods/features/subscriptionFilter.js", "mods/features/channelHider.js", "mods/features/longPressMenu.js"]) {
    vm.runInContext(`(function () {\n${read(rel)}\n` + {
      "mods/shared/responsePipeline.js":
        "globalThis.registerNodeVisitor = registerNodeVisitor; globalThis.REMOVE_NODE = REMOVE_NODE; globalThis.run = runSinglePassVisitors; globalThis.metrics = getPipelineMetrics;",
      "mods/features/subscriptionFilter.js":
        "Object.assign(globalThis, { buildLookup, firstChannelName, isCardOfChannels, nameKey });",
      "mods/features/channelHider.js":
        "globalThis.init = initChannelHider; globalThis.destroy = destroyChannelHider; globalThis.hideChannel = hideChannel;",
      "mods/features/longPressMenu.js": "globalThis.addLongPress = addLongPress;",
    }[rel] + "\n})();", ctx, { filename: rel });
  }
  ctx.init();
  return { ctx, config, toasts };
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
