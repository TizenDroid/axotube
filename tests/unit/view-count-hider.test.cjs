// Runs viewCountHider.js through the real response pipeline. The tile and lockup
// shapes are the ones YouTube's TV API sent for several client versions and
// languages (captured 2026-12-24), reduced to the fields that matter.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const FILES = ["mods/shared/responsePipeline.js", "mods/shared/ytResponseHelpers.js", "mods/features/viewCountHider.js"];

function load(settings = { hideViewCounts: true }) {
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
  for (const file of FILES) {
    let src = fs.readFileSync(path.join(ROOT, file), "utf8");
    for (const re of [BLANK_IMPORT, BLANK_EXPORT_LIST, BLANK_EXPORT]) src = src.replace(re, blank);
    vm.runInContext(src, ctx, { filename: file });
  }
  vm.runInContext("installResponsePipeline([]); initViewCountHider();", ctx);
  return {
    settings,
    run: (code) => vm.runInContext(code, ctx),
    parse(value) {
      ctx.input = JSON.stringify(value);
      const out = JSON.parse(vm.runInContext("JSON.stringify(JSON.parse(input))", ctx));
      assert.deepEqual(errors, []);
      return out;
    },
  };
}

const item = (lineItemRenderer) => ({ lineItemRenderer });
const text = (simpleText, label) =>
  item({ text: label ? { accessibility: { accessibilityData: { label } }, simpleText } : { simpleText } });
const icon = item({ icon: { iconType: "PLAY_ARROW_OUTLINED" } });
const gap = text("   ");
const dot = item({ text: { runs: [{ text: "•" }] } });
const badge = item({ badge: { metadataBadgeRenderer: { label: "4K" } } });
const channel = item({ text: { runs: [{ text: "ARD" }] } });

const tile = (lines, { type = "VIDEO", style = "DEFAULT" } = {}) => ({
  tileRenderer: {
    contentType: "TILE_CONTENT_TYPE_" + type,
    header: { tileHeaderRenderer: { thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style } }] } },
    metadata: {
      tileMetadataRenderer: { title: { simpleText: "Title" }, lines: lines.map((items) => ({ lineRenderer: { items } })) },
    },
  },
});
const linesOf = (out) => {
  const lines = out.items[0].tileRenderer.metadata.tileMetadataRenderer.lines;
  return lines && lines.map((line) => line.lineRenderer.items);
};

const lockup = (rows, badgeStyle = "THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT") => ({
  lockupViewModel: {
    contentType: "LOCKUP_CONTENT_TYPE_VIDEO",
    contentImage: {
      thumbnailViewModel: {
        overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { badgeStyle } }] } }],
      },
    },
    metadata: {
      lockupMetadataViewModel: { metadata: { contentMetadataViewModel: { metadataRows: rows, delimiter: " • " } } },
    },
  },
});
const part = (content, accessibilityLabel, withIcon) =>
  Object.assign(
    { text: { content } },
    accessibilityLabel && { accessibilityLabel },
    withIcon && { leadingIcon: { name: "PLAY_ARROW_OUTLINED" } },
  );
const rowsOf = (out) =>
  out.items[0].lockupViewModel.metadata.lockupMetadataViewModel.metadata.contentMetadataViewModel.metadataRows;

const h = load();
// Parses twice: a cached tile that comes back must not lose anything more.
function stripped(entry, read) {
  const once = h.parse({ items: [entry] });
  assert.deepEqual(h.parse(once), once);
  return read(once);
}

test("tile, icon form: icon, count and one separator go", () => {
  const age = text("vor 2 Std.", "vor 2 Stunden");
  assert.deepEqual(stripped(tile([[channel, gap, icon, text("34.189", "34.189 Aufrufe"), gap, age], [badge]]), linesOf), [
    [channel, gap, age],
    [badge],
  ]);
  assert.deepEqual(stripped(tile([[icon, text("16M", "16 million views"), gap, age]]), linesOf), [[age]]);
  assert.deepEqual(stripped(tile([[channel, gap, icon, text("53K", "53 thousand views")]]), linesOf), [[channel]]);
});

test("tile, text form: works in every language and keeps badges and age", () => {
  for (const [count, label, age] of [
    ["5.2M views", "5.2 million views", "7 years ago"],
    ["19.718 Aufrufe", "19.718 Aufrufe", "vor 8 Monaten"],
    ["11万回視聴", "11万 回視聴", "1 か月前"],
    ["115 ألف مشاهدة", "115 ألف مشاهدة", "قبل شهر واحد"],
    ["No views", "No views", "1 minute ago"],
  ]) {
    assert.deepEqual(stripped(tile([[channel], [badge, text(count, label), dot, text(age)]]), linesOf), [
      [channel],
      [badge, text(age)],
    ]);
  }
});

test("a line that held only the count goes, and an empty list of lines with it", () => {
  const count = text("30K views", "30 thousand views");
  assert.deepEqual(stripped(tile([[channel], [count]]), linesOf), [[channel]]);
  assert.deepEqual(stripped(tile([[channel], [count]], { type: "PLAYLIST" }), linesOf), [[channel]]);
  assert.equal(stripped(tile([[count]], { type: "PLAYLIST" }), linesOf), undefined);
});

test("live, upcoming and channel tiles stay as they are", () => {
  const watching = text("6.3K watching", "6.3 thousand watching");
  const schedule = item({ icon: { iconType: "SCHEDULE" } });
  for (const entry of [
    tile([[channel, gap, icon, watching]], { style: "LIVE" }),
    tile([[channel], [watching]], { style: "LIVE" }),
    tile([[channel, gap, schedule, text("12/28/26, 3:00 AM")]], { style: "UPCOMING" }),
    tile([[text("@ard")], [text("2M subscribers", "2 million subscribers")]], { type: "CHANNEL" }),
    lockup([{ metadataParts: [part("ARD"), part("569 watching", "569 watching", true)] }], "THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE"),
    lockup([{ metadataParts: [part("ARD")] }, { metadataParts: [part("60 watching")] }]),
  ]) {
    assert.deepEqual(h.parse({ items: [entry] }), { items: [entry] });
  }
});

test("lockup: both forms lose the count and keep channel, age and badges", () => {
  const age = part("vor 5 Monaten", "vor 5 Monaten");
  const badges = [{ badgeViewModel: { badgeText: "4K" } }];
  assert.deepEqual(stripped(lockup([{ metadataParts: [part("ARD"), part("12M", "12 million views", true), age] }]), rowsOf), [
    { metadataParts: [part("ARD"), age] },
  ]);
  assert.deepEqual(
    stripped(lockup([{ metadataParts: [part("ARD")] }, { metadataParts: [part("2,8 Mio. Aufrufe"), age], badges }]), rowsOf),
    [{ metadataParts: [part("ARD")] }, { metadataParts: [age], badges }],
  );
});

test("next-video cards lose the named fields, the video's own page keeps its count", () => {
  const count = { simpleText: "1,8 Mrd." };
  const page = { videoMetadataRenderer: { viewCount: { videoViewCountRenderer: { viewCount: count } } } };
  const out = h.parse({
    items: [
      { pivotVideoRenderer: { videoId: "a", viewCountText: count } },
      { playerOverlayAutoplayRenderer: { videoId: "b", shortViewCountText: count } },
      page,
    ],
  });
  assert.deepEqual(out.items, [
    { pivotVideoRenderer: { videoId: "a" } },
    { playerOverlayAutoplayRenderer: { videoId: "b" } },
    page,
  ]);
});

test("off: nothing changes; the switch works without a restart; destroy stops it", () => {
  const entry = tile([[icon, text("16M", "16 million views")]]);
  const local = load({ hideViewCounts: false });
  assert.deepEqual(local.parse({ items: [entry] }), { items: [entry] });
  local.settings.hideViewCounts = true;
  assert.notDeepEqual(local.parse({ items: [entry] }), { items: [entry] });
  local.run("destroyViewCountHider();");
  assert.deepEqual(local.parse({ items: [entry] }), { items: [entry] });
});
