// Runs channelShelfHider.js through the real response pipeline.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const FILES = ["mods/shared/responsePipeline.js", "mods/features/channelShelfHider.js"];

function load({ settings = { hideChannelShelves: true }, hash = "#/" } = {}) {
  const errors = [];
  const ctx = chrome47.createContext({
    console: { error: (...args) => errors.push(args), warn() {}, log() {} },
    window: {},
    location: { hash },
    setTimeout() {},
    scheduleTimeout() {},
    setPipelineMetricsState() {},
    debugLog() {},
    configRead: (key) => settings[key],
  });
  for (const file of FILES) {
    let src = fs.readFileSync(path.join(ROOT, file), "utf8");
    for (const re of [BLANK_IMPORT, BLANK_EXPORT_LIST, BLANK_EXPORT]) src = src.replace(re, blank);
    vm.runInContext(src, ctx, { filename: file });
  }
  vm.runInContext("installResponsePipeline([]); initChannelShelfHider();", ctx);
  return {
    settings,
    destroy: () => vm.runInContext("destroyChannelShelfHider()", ctx),
    parse(value) {
      ctx.input = JSON.stringify(value);
      const out = JSON.parse(vm.runInContext("JSON.stringify(JSON.parse(input))", ctx));
      assert.deepEqual(errors, []);
      return out;
    },
  };
}

const CHANNEL_ID = "UC" + "a1_-".repeat(5) + "bc";
const toChannel = { browseEndpoint: { browseId: CHANNEL_ID } };
const tile = (onSelectCommand = {}, style = "TILE_STYLE_YTLR_DEFAULT") => ({
  tileRenderer: { style, onSelectCommand },
});
const channel = tile(toChannel);
const video = tile({ watchEndpoint: { videoId: "abc" } });
const more = tile({ browseEndpoint: { browseId: "FEchannels" } });
const row = (items, title = "Row") => ({
  shelfRenderer: { title: { simpleText: title }, content: { horizontalListRenderer: { items } } },
});
const home = (contents) => ({
  contents: {
    tvBrowseRenderer: {
      content: { tvSurfaceContentRenderer: { content: { sectionListRenderer: { contents } } } },
    },
  },
});
const homeRows = (r) =>
  r.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents;
const continuation = (contents) => ({ continuationContents: { sectionListContinuation: { contents } } });

const REMOVED = {
  "channel links": [channel, channel],
  "channel links inside a command list": [
    tile({ commandExecutorCommand: { commands: [{ signalAction: {} }, toChannel] } }),
  ],
  "round tiles without a known link": [tile(undefined, "TILE_STYLE_YTLR_ROUND")],
  "channels with a More tile at the end": [channel, channel, more],
};
const KEPT = {
  "videos only": [video, video],
  "one channel among videos": [channel, video, video],
  "half channels": [channel, video],
  "round video tiles": [tile({ watchEndpoint: { videoId: "abc" } }, "TILE_STYLE_YTLR_ROUND")],
  "links to other pages": [more, tile({ browseEndpoint: { browseId: "UCshort" } })],
  "no tiles": [],
};

for (const [name, items] of Object.entries(REMOVED)) {
  test(`removes a row: ${name}`, () => {
    const rows = homeRows(load().parse(home([row([video], "first"), row(items), row([video], "last")])));
    assert.deepEqual(rows, [row([video], "first"), row([video], "last")]);
  });
}

for (const [name, items] of Object.entries(KEPT)) {
  test(`keeps a row: ${name}`, () => {
    const page = home([row(items)]);
    assert.deepEqual(load().parse(page), page);
  });
}

test("removes rows that load while scrolling or are pushed by an action", () => {
  const h = load();
  const scrolled = h.parse(continuation([row([channel]), row([video])]));
  assert.deepEqual(scrolled, continuation([row([video])]));
  const pushed = (items) => ({
    onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: items } }],
  });
  assert.deepEqual(h.parse(pushed([row([channel]), row([video])])), pushed([row([video])]));
});

test("keeps a grid of channels", () => {
  const page = home([{ shelfRenderer: { content: { gridRenderer: { items: [channel, channel] } } } }]);
  assert.deepEqual(load().parse(page), page);
});

test("keeps channels in search results", () => {
  const results = { contents: { sectionListRenderer: { contents: [row([channel])] } } };
  assert.deepEqual(load().parse(results), results);
  const next = continuation([row([channel])]);
  assert.deepEqual(load({ hash: "#/search?q=x" }).parse(next), next);
});

test("filters a feed that arrives while the address still says search", () => {
  assert.deepEqual(homeRows(load({ hash: "#/search?q=x" }).parse(home([row([channel])]))), []);
});

test("does nothing while off, and follows the setting without a restart", () => {
  const h = load({ settings: { hideChannelShelves: false } });
  const page = home([row([channel])]);
  assert.deepEqual(h.parse(page), page);
  h.settings.hideChannelShelves = true;
  assert.deepEqual(homeRows(h.parse(page)), []);
  h.destroy();
  assert.deepEqual(h.parse(page), page);
});

test("the setting is off by default", () => {
  assert.equal(require("../../settings/browse.json").hideChannelShelves.default, false);
});
