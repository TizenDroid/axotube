// Runs libraryTabHider.js through the real response pipeline.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blank, blankSyntax, loadLockupHelper, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const FILES = ["mods/shared/responsePipeline.js", "mods/shared/ytResponseHelpers.js", "mods/features/libraryTabHider.js"];
const SETTING = require("../../settings/browse.json").hiddenLibraryTabs;
const ALL = Object.keys(SETTING.options);

function load(hidden, hash = "") {
  const errors = [];
  const settings = { hiddenLibraryTabs: hidden };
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
  vm.runInContext("installResponsePipeline([]); initLibraryTabHider();", ctx);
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

const context = (browseId) => ({
  responseContext: { serviceTrackingParams: [{ service: "GFEEDBACK", params: [{ key: "browse_id", value: browseId }] }] },
});
const tile = (contentId) => ({ tileRenderer: { contentId } });
const shelf = (items, extra) => ({ shelfRenderer: { content: { horizontalListRenderer: { items, ...extra } } } });
const VIDEOS = shelf([tile("dQw4w9WgXcQ"), tile("VLPLabc")]);
const page = (contents, browseId = "FElibrary") => ({
  ...context(browseId),
  contents: {
    tvBrowseRenderer: { content: { tvSurfaceContentRenderer: { content: { sectionListRenderer: { contents } } } } },
  },
});
const tab = (browseId, content) => ({
  tabRenderer: { endpoint: { browseEndpoint: { browseId } }, ...(content && { selected: true, content }) },
});
const nav = (tabs) => ({
  ...context("FElibrary"),
  contents: {
    tvBrowseRenderer: { content: { tvSecondaryNavRenderer: { sections: [{ tvSecondaryNavSectionRenderer: { tabs } }] } } },
  },
});
const CONTENT = { tvSurfaceContentRenderer: { content: { sectionListRenderer: { contents: [VIDEOS] } } } };
const more = (items) => ({ ...context("FElibrary"), continuationContents: { horizontalListContinuation: { items } } });

test("nothing is hidden by default", () => {
  assert.deepEqual(SETTING.default, []);
  assert.equal(ALL.length, 7);
  const input = page([shelf(ALL.map(tile)), VIDEOS]);
  assert.deepEqual(load(SETTING.default).parse(input), input);
});

test("each tab can be hidden on its own, in every shape", () => {
  for (const id of ALL) {
    const rest = ALL.filter((other) => other !== id);
    const h = load([id]);
    assert.deepEqual(h.parse(page([shelf(ALL.map(tile)), VIDEOS])), page([shelf(rest.map(tile)), VIDEOS]), id);
    assert.deepEqual(h.parse(more(ALL.map(tile))), more(rest.map(tile)), id);
    const first = tab("FElibrary", CONTENT);
    assert.deepEqual(
      h.parse(nav([first, ...ALL.map((x) => tab(x))])),
      nav([first, ...rest.map((x) => tab(x))]),
      id
    );
  }
});

test("the id is found in any case and with a suffix", () => {
  const out = load(["FEhistory"]).parse(page([shelf([tile("fehistory"), tile("FEhistory_x"), tile("FEmy_videos")])]));
  assert.deepEqual(out, page([shelf([tile("FEmy_videos")])]));
});

test("a shelf left without tabs is removed, unless more tiles follow", () => {
  const h = load(ALL);
  const tabs = ALL.map(tile);
  assert.deepEqual(h.parse(page([shelf(tabs), VIDEOS])), page([VIDEOS]));
  assert.deepEqual(h.parse(page([{ richSectionRenderer: { content: shelf(tabs) } }, VIDEOS])), page([VIDEOS]));
  const continuations = [{ nextContinuationData: { continuation: "abc" } }];
  assert.deepEqual(h.parse(page([shelf(tabs, { continuations })])), page([shelf([], { continuations })]));
  assert.deepEqual(h.parse(page([shelf([])])), page([shelf([])]), "a shelf that came empty is left alone");
});

test("the open tab of a tab row stays when only it has content", () => {
  const h = load(ALL);
  const open = tab("FEhistory", CONTENT);
  assert.deepEqual(h.parse(nav([tab("FEmy_videos"), open, tab("FEstorefront")])), nav([open]));
  const other = tab("FElibrary", CONTENT);
  assert.deepEqual(h.parse(nav([open, other])), nav([other]));
});

test("only the Library page is filtered: the response decides, then the address", () => {
  const items = [shelf([tile("FEhistory"), tile("FEmy_videos")])];
  const changed = (hash, input) => JSON.stringify(load(["FEhistory"], hash).parse(input)) !== JSON.stringify(input);
  const bare = { contents: page(items).contents };
  assert.equal(changed("#/?c=FElibrary", bare), true);
  assert.equal(changed("#/browse?c=FElibrary&x=1", bare), true);
  assert.equal(changed("#/", bare), false);
  assert.equal(changed("#/", page(items)), true, "Library while the address is still Home");
  assert.equal(changed("#/?c=FElibrary", page(items, "FEtopics")), false, "Home while the address is still Library");
  const target = JSON.parse(JSON.stringify(bare));
  target.contents.tvBrowseRenderer.targetId = "browse-feedFElibrary";
  assert.equal(changed("#/", target), true, "page named by targetId");
});

test("switching applies without a restart, bad values are ignored, destroy stops it", () => {
  const h = load(null);
  const input = page([shelf([tile("FEhistory"), tile("FEmy_videos")])]);
  assert.deepEqual(h.parse(input), input);
  h.settings.hiddenLibraryTabs = ["", 42];
  assert.deepEqual(h.parse(input), input);
  h.settings.hiddenLibraryTabs = ["FEhistory"];
  assert.deepEqual(h.parse(input), page([shelf([tile("FEmy_videos")])]));
  h.run("destroyLibraryTabHider()");
  assert.deepEqual(h.parse(input), input);
});

test("the tab row goes when Library tabs and Playlist tiles together hide all of it", () => {
  const settings = { hiddenLibraryTabs: ALL.filter((id) => id !== "FEmy_youtube"), hiddenSpecialPlaylistTiles: ["WL"] };
  const ctx = chrome47.createContext({
    window: {},
    setTimeout() {},
    scheduleTimeout() {},
    setPipelineMetricsState() {},
    debugLog() {},
    configRead: (key) => settings[key],
    location: { hash: "" },
  });
  loadLockupHelper(ctx);
  // Own scopes: both features have private helpers of the same name.
  const load = (file, tail) => vm.runInContext(`(function () {\n${blankSyntax(fs.readFileSync(path.join(ROOT, file), "utf8"))}\n${tail}\n})();`, ctx);
  load("mods/shared/responsePipeline.js", `Object.assign(globalThis, { registerNodeVisitor, REMOVE_NODE,
    parse: function (value) { return installResponsePipeline([])(JSON.stringify(value)); } });`);
  load("mods/shared/ytResponseHelpers.js", "globalThis.responseBrowseId = responseBrowseId;");
  load("mods/features/libraryTabHider.js", "initLibraryTabHider();");
  load("mods/features/specialPlaylistHider.js", "initSpecialPlaylistHider();");
  const out = JSON.parse(JSON.stringify(ctx.parse(page([shelf(ALL.map(tile)), VIDEOS]))));
  assert.deepEqual(out, page([VIDEOS]));
});
