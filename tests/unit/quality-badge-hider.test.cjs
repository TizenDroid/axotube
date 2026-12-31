// Runs qualityBadgeHider.js, together with badgedVideoHider.js, through the real response pipeline.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const SHARED = ["mods/shared/responsePipeline.js", "mods/shared/ytResponseHelpers.js", "mods/shared/videoBadges.js"];
const FEATURES = ["mods/features/qualityBadgeHider.js", "mods/features/badgedVideoHider.js"];

function load(settings = { hideQualityBadges: true }, logsOn = true) {
  const errors = [];
  const logs = [];
  const state = { logsOn };
  const ctx = chrome47.createContext({
    console: { error: (...args) => errors.push(args), warn() {}, log() {} },
    window: {},
    setTimeout() {},
    scheduleTimeout() {},
    setPipelineMetricsState() {},
    debugLogsOn: () => state.logsOn,
    debugLog: (...args) => logs.push(args.join(" ")),
    configRead: (key) => settings[key],
  });
  const read = (file) => {
    let src = fs.readFileSync(path.join(ROOT, file), "utf8");
    for (const re of [BLANK_IMPORT, BLANK_EXPORT_LIST, BLANK_EXPORT]) src = src.replace(re, blank);
    return src;
  };
  for (const file of SHARED) vm.runInContext(read(file), ctx, { filename: file });
  // Both features have their own `unregister` and VIDEO_KEYS, so each gets a scope.
  for (const file of FEATURES) {
    const init = file.includes("quality") ? "initQualityBadgeHider" : "initBadgedVideoHider";
    vm.runInContext(`var ${init} = (function () {${read(file)}\nreturn ${init}; })();`, ctx, { filename: file });
  }
  // Quality first: only the priority may decide the order.
  vm.runInContext("installResponsePipeline([]); initQualityBadgeHider(); initBadgedVideoHider();", ctx);
  return {
    settings,
    logs,
    state,
    parse(value) {
      ctx.input = JSON.stringify(value);
      const out = JSON.parse(vm.runInContext("JSON.stringify(JSON.parse(input))", ctx));
      assert.deepEqual(errors, []);
      return out;
    },
  };
}

const badge = (label, style = "BADGE_STYLE_TYPE_SIMPLE") => ({ metadataBadgeRenderer: { style, label } });
const badgeItem = (label) => ({ lineItemRenderer: { badge: badge(label) } });
const textItem = (text) => ({ lineItemRenderer: { text: { simpleText: text } } });
const line = (...items) => ({ lineRenderer: { items } });
const tile = (...lines) => ({
  tileRenderer: { contentId: "a", metadata: { tileMetadataRenderer: { title: { simpleText: "4K" }, lines } } },
});
const overlay = (...texts) => ({
  thumbnailOverlayBadgeViewModel: {
    position: "BOTTOM_END",
    thumbnailBadges: texts.map((text) => ({ thumbnailBadgeViewModel: { text } })),
  },
});
const lockup = (...overlays) => ({
  lockupViewModel: { contentId: "b", contentImage: { thumbnailViewModel: { image: { sources: [] }, overlays } } },
});
const grid = (...items) => ({ continuationContents: { gridContinuation: { items } } });

test("resolution and dubbed badges go, with their divider and empty wrappers", () => {
  const h = load();
  const channel = line(textItem("Channel"));
  const cases = {
    "own line": [tile(channel, line(badgeItem("4K"))), tile(channel)],
    "first in the line": [
      tile(line(badgeItem("4K"), textItem("•"), textItem("1 day ago"))),
      tile(line(textItem("1 day ago"))),
    ],
    "last in the line": [
      tile(line(textItem("1 day ago"), textItem("•"), badgeItem("8K"))),
      tile(line(textItem("1 day ago"))),
    ],
    "between two parts": [
      tile(line(textItem("1 view"), textItem("•"), badgeItem("4K"), textItem("•"), textItem("1 day ago"))),
      tile(line(textItem("1 view"), textItem("•"), textItem("1 day ago"))),
    ],
    "beside another badge": [tile(line(badgeItem("New"), badgeItem("4K"))), tile(line(badgeItem("New")))],
    "badges list": [
      { tileRenderer: { contentId: "a", badges: [badge("4K"), badge("Auto-dubbed")] } },
      { tileRenderer: { contentId: "a" } },
    ],
    "lockup, next to the length": [lockup(overlay("4K", "12:34")), lockup(overlay("12:34"))],
    "lockup, own overlay": [lockup(overlay("4K"), overlay("12:34")), lockup(overlay("12:34"))],
  };
  for (const [name, [input, expected]] of Object.entries(cases)) {
    assert.deepEqual(h.parse(grid(input)), grid(expected), name);
  }
});

test("known wordings are matched, others stay", () => {
  const h = load();
  const input = (label) => grid({ compactVideoRenderer: { videoId: "c", badges: [badge(label)] } });
  const gone = grid({ compactVideoRenderer: { videoId: "c" } });
  for (const label of ["4K", "8k", " UHD ", "4K HDR", "Auto-dubbed", "Automatisch synchronisiert", "Doublé", "Doblado"]) {
    assert.deepEqual(h.parse(input(label)), gone, label);
  }
  for (const label of ["New", "LIVE", "4K tour", "Members only", "CC"]) {
    assert.deepEqual(h.parse(input(label)), input(label), label);
  }
});

test("titles, plain text and cards copied into menus are left alone", () => {
  const h = load();
  const input = grid({
    tileRenderer: {
      ...tile(line(textItem("4K"), textItem("•"))).tileRenderer,
      onLongPressCommand: { showMenuCommand: { menu: { items: [{ badges: [badge("4K")] }] } } },
      badges: [badge("New")],
    },
  });
  assert.deepEqual(h.parse(input), input);
});

test("unknown badges are logged once, without video lengths, and only with logs on", () => {
  const h = load(undefined, false);
  const input = grid(tile(line(badgeItem("New"))), tile(line(badgeItem("New"))), lockup(overlay("1:02:03", "4K")));
  h.parse(input);
  assert.deepEqual(h.logs, []);
  h.state.logsOn = true;
  h.parse(input);
  h.parse(input);
  assert.deepEqual(h.logs, ["filters badge kept, text: New style: BADGE_STYLE_TYPE_SIMPLE"]);
});

test("the members-only filter still sees its badge", () => {
  const h = load({ hideQualityBadges: true, hideMembersOnlyVideos: true });
  const members = tile(line(badgeItem("4K"), badgeItem("Members only")));
  assert.deepEqual(h.parse(grid(members, tile(line(badgeItem("4K"))))), grid(
    { tileRenderer: { contentId: "a", metadata: { tileMetadataRenderer: { title: { simpleText: "4K" } } } } },
  ));
});

test("nothing changes while the setting is off, and it applies without a restart", () => {
  const h = load({ hideQualityBadges: false });
  const input = grid(tile(line(textItem("x")), line(badgeItem("4K"))));
  assert.deepEqual(h.parse(input), input);
  assert.deepEqual(h.logs, []);
  h.settings.hideQualityBadges = true;
  assert.deepEqual(h.parse(input), grid(tile(line(textItem("x")))));
});
