// Runs musicShelfHider.js through the real response pipeline.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const FILES = ["mods/shared/responsePipeline.js", "mods/shared/ytResponseHelpers.js", "mods/features/musicShelfHider.js"];

function load({ settings = { hideMusicShelf: true }, hash = "" } = {}) {
  const errors = [];
  const ctx = chrome47.createContext({
    console: { error: (...args) => errors.push(args), warn() {}, log() {} },
    window: {},
    setTimeout() {},
    scheduleTimeout() {},
    setPipelineMetricsState() {},
    debugLog() {},
    configRead: (key) => settings[key],
  });
  ctx.location = { hash };
  for (const file of FILES) {
    let src = fs.readFileSync(path.join(ROOT, file), "utf8");
    for (const re of [BLANK_IMPORT, BLANK_EXPORT_LIST, BLANK_EXPORT]) src = src.replace(re, blank);
    vm.runInContext(src, ctx, { filename: file });
  }
  vm.runInContext("installResponsePipeline([]); initMusicShelfHider();", ctx);
  return {
    settings,
    run: (expr) => vm.runInContext(expr, ctx),
    parse(value) {
      ctx.input = JSON.stringify(value);
      const out = JSON.parse(vm.runInContext("JSON.stringify(JSON.parse(input))", ctx));
      assert.deepEqual(errors, []);
      return out;
    },
  };
}

const link = (browseId) => ({ browseEndpoint: { browseId } });
const tile = (id, onSelectCommand = { watchEndpoint: { videoId: id } }) => ({
  tileRenderer: { contentId: id, onSelectCommand },
});
const row = (title, items, extra) => ({
  shelfRenderer: { title: { simpleText: title }, content: { horizontalListRenderer: { items } }, ...extra },
});
const page = (contents, browseId) => ({
  ...(browseId && {
    responseContext: { serviceTrackingParams: [{ service: "GFEEDBACK", params: [{ key: "browse_id", value: browseId }] }] },
  }),
  contents: {
    tvBrowseRenderer: { content: { tvSurfaceContentRenderer: { content: { sectionListRenderer: { contents } } } } },
  },
});

const MUSIC = {
  "last tile, TV music section": row("Noch mal anhören", [tile("a"), tile("more", link("FEtopics_music"))]),
  "last tile, FEmusic id": row("Listen again", [tile("a"), tile("more", link("FEmusic_home"))]),
  "link behind a command list": row("Listen again", [
    tile("more", { commandExecutorCommand: { commands: [link("FEtopics_music")] } }),
  ]),
  "link on the row": row("Listen again", [tile("a")], { endpoint: link("FEtopics_music") }),
  "row in a section": { richSectionRenderer: { content: row("Listen again", [tile("m", link("FEtopics_music"))]) } },
  "cluster row": { clusterShelfViewModel: { items: [tile("m", link("FEtopics_music"))] } },
};
const KEPT = {
  "normal row": row("Recommended", [tile("b")]),
  "music only in the title": row("Listen again: FEtopics_music", [tile("c")]),
  "other section": row("Gaming", [tile("d", link("FEtopics_gaming"))]),
  "music link in a long-press menu": row("Recommended", [
    { tileRenderer: { contentId: "e", onLongPressCommand: { items: [link("FEtopics_music")] } } },
  ]),
  "music link in action parameters": row("Recommended", [tile("f", { parameters: link("FEtopics_music") })]),
};

test("the music row is removed from Home wherever its link sits, other rows stay", () => {
  const h = load();
  const keep = Object.values(KEPT);
  for (const [name, music] of Object.entries(MUSIC)) {
    assert.deepEqual(h.parse(page([music, ...keep, music])), page(keep), name);
  }
});

test("rows loaded while scrolling Home are filtered too", () => {
  const more = (contents) => ({ continuationContents: { sectionListContinuation: { contents } } });
  const h = load();
  const music = MUSIC["last tile, TV music section"];
  assert.deepEqual(h.parse(more([music, KEPT["normal row"]])), more([KEPT["normal row"]]));
});

test("only Home is filtered: the response decides, then the address", () => {
  const music = [MUSIC["last tile, TV music section"]];
  const removed = (hash, browseId) => {
    const out = load({ hash }).parse(page(music, browseId));
    return out.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents.length === 0;
  };
  for (const hash of ["", "#/", "#/?c=FEtopics", "#/browse?c=FEwhat_to_watch&x=1"]) assert.equal(removed(hash), true, hash);
  for (const hash of ["#/?c=FEtopics_music", "#/search?q=x", "#/watch?v=abc"]) assert.equal(removed(hash), false, hash);
  assert.equal(removed("#/", "FEtopics_music"), false, "the Music page while the address is still Home");
  assert.equal(removed("#/?c=FEtopics_music", "FEtopics"), true, "Home while the address is still Music");
});

test("off changes nothing, switching applies without a restart, destroy stops it", () => {
  const h = load({ settings: { hideMusicShelf: false } });
  const input = page(Object.values(MUSIC));
  assert.deepEqual(h.parse(input), input);
  h.settings.hideMusicShelf = true;
  assert.deepEqual(h.parse(input), page([]));
  h.run("destroyMusicShelfHider()");
  assert.deepEqual(h.parse(input), input);
});
