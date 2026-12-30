// Runs specialPlaylistHider.js through the real response pipeline.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const FILES = ["mods/shared/responsePipeline.js", "mods/shared/lockupHelper.js", "mods/features/specialPlaylistHider.js"];

function load(rows, tiles) {
  const errors = [];
  const settings = { hiddenSpecialPlaylistShelves: rows, hiddenSpecialPlaylistTiles: tiles };
  const ctx = chrome47.createContext({
    console: { error: (...args) => errors.push(args), warn() {}, log() {} },
    window: {},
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
  vm.runInContext("installResponsePipeline([]); initSpecialPlaylistHider();", ctx);
  return {
    settings,
    destroy: () => vm.runInContext("destroySpecialPlaylistHider()", ctx),
    parse(value) {
      ctx.input = JSON.stringify(value);
      const out = JSON.parse(vm.runInContext("JSON.stringify(JSON.parse(input))", ctx));
      assert.deepEqual(errors, []);
      return out;
    },
  };
}

const browse = (browseId) => ({ browseEndpoint: { browseId } });
const playlist = (contentId, browseId = "VL" + contentId) => ({
  tileRenderer: { contentId, onSelectCommand: browse(browseId) },
});
const lockup = (contentId) => ({
  lockupViewModel: {
    contentId,
    rendererContext: { commandContext: { onTap: { innertubeCommand: browse("VL" + contentId) } } },
  },
});
const video = (videoId, playlistId) => ({
  tileRenderer: { contentId: videoId, onSelectCommand: { watchEndpoint: playlistId ? { videoId, playlistId } : { videoId } } },
});
const row = (items, extra) => ({
  shelfRenderer: { ...extra, content: { horizontalListRenderer: { items } } },
});
const page = (contents) => ({ contents: { tvBrowseRenderer: { content: { sectionListRenderer: { contents } } } } });
const rowsOf = (r) => r.contents.tvBrowseRenderer.content.sectionListRenderer.contents;

const OWN = playlist("PLown");
const plainRow = row([video("a"), video("b")]);
const wlRows = {
  "row endpoint": row([video("a")], { endpoint: browse("VLWL") }),
  "title link": row([video("a")], { title: { runs: [{ text: "x", navigationEndpoint: browse("VLWL") }] } }),
  "the page of Watch Later": row([video("a")], { endpoint: browse("FEmy_youtube") }),
  "its videos": row([video("a", "WL"), video("b", "WL"), playlist("more", "FEother")]),
};

test("nothing is hidden by default", () => {
  const { settings } = JSON.parse(fs.readFileSync(path.join(ROOT, "settings-manifest.json"), "utf8"));
  assert.deepEqual(settings.hiddenSpecialPlaylistShelves.default, []);
  assert.deepEqual(settings.hiddenSpecialPlaylistTiles.default, []);
  const input = page([...Object.values(wlRows), row([playlist("WL"), playlist("LL"), OWN])]);
  assert.deepEqual(load([], []).parse(input), input);
  assert.deepEqual(load(undefined, undefined).parse(input), input);
});

for (const [name, wlRow] of Object.entries(wlRows)) {
  test(`a Watch Later row is recognised by ${name}`, () => {
    assert.deepEqual(rowsOf(load(["WL"], []).parse(page([wlRow, plainRow]))), [plainRow]);
    assert.deepEqual(rowsOf(load(["LL"], ["WL", "LL"]).parse(page([wlRow, plainRow]))), [wlRow, plainRow]);
  });
}

test("the Liked Videos row is hidden on its own", () => {
  const liked = row([video("a", "LL")], { endpoint: browse("VLLL") });
  assert.deepEqual(rowsOf(load(["LL"], []).parse(page([liked, wlRows["its videos"]]))), [wlRows["its videos"]]);
});

test("a mixed row with a video from Watch Later stays", () => {
  const mixed = row([video("a", "WL"), video("b")]);
  assert.deepEqual(rowsOf(load(["WL"], ["WL"]).parse(page([mixed]))), [mixed]);
});

test("tiles go, and other playlists and the videos inside a playlist stay", () => {
  const app = load([], ["WL", "LL"]);
  const videos = row([video("a", "WL")]);
  const out = app.parse(page([row([playlist("WL"), OWN, playlist("LL"), lockup("LL"), playlist("x", "VLWL")]), videos]));
  assert.deepEqual(rowsOf(out), [row([OWN]), videos]);
});

test("only the chosen tile goes", () => {
  const out = load([], ["LL"]).parse(page([row([playlist("WL"), playlist("LL")])]));
  assert.deepEqual(rowsOf(out), [row([playlist("WL")])]);
});

test("tiles are hidden in grids and in later batches too", () => {
  const app = load([], ["WL"]);
  const grid = (items) => ({ contents: { tvBrowseRenderer: { content: { gridRenderer: { items } } } } });
  assert.deepEqual(app.parse(grid([playlist("WL"), OWN])), grid([OWN]));
  const more = (items) => ({ continuationContents: { gridContinuation: { items } } });
  assert.deepEqual(app.parse(more([OWN, playlist("WL")])), more([OWN]));
});

test("a row left without tiles goes as well, an originally empty one stays", () => {
  const empty = row([]);
  assert.deepEqual(rowsOf(load([], ["WL", "LL"]).parse(page([row([playlist("WL"), playlist("LL")]), empty]))), [empty]);
});

test("a changed setting applies to the next response, and destroy stops the hiding", () => {
  const app = load([], []);
  const input = page([row([playlist("WL"), OWN])]);
  app.settings.hiddenSpecialPlaylistTiles = ["WL"];
  assert.deepEqual(rowsOf(app.parse(input)), [row([OWN])]);
  app.destroy();
  assert.deepEqual(app.parse(input), input);
});
