// Runs badgedVideoHider.js and videoBadges.js through the real response pipeline.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const FILES = [
  "mods/shared/responsePipeline.js",
  "mods/shared/ytResponseHelpers.js",
  "mods/shared/videoBadges.js",
  "mods/features/badgedVideoHider.js",
];

function load(settings = { hideMembersOnlyVideos: true }) {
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
  vm.runInContext("installResponsePipeline([]); initBadgedVideoHider();", ctx);
  const call = (expr, value) => {
    ctx.input = JSON.stringify(value);
    const out = JSON.parse(vm.runInContext(`JSON.stringify(${expr})`, ctx));
    assert.deepEqual(errors, []);
    return out;
  };
  return {
    settings,
    parse: (value) => call("JSON.parse(input)", value),
    badges: (value) => call("readBadges(JSON.parse(input))", value),
    categories: (value) => call("badgeCategories(JSON.parse(input))", value),
  };
}

const styled = { metadataBadgeRenderer: { style: "BADGE_STYLE_TYPE_MEMBERS_ONLY", label: "Xyz" } };
const labelled = (label) => ({ metadataBadgeRenderer: { style: "BADGE_STYLE_TYPE_SIMPLE", label } });
const lineTile = (badge, title = "t") => ({
  metadata: {
    tileMetadataRenderer: {
      title: { simpleText: title },
      lines: [{ lineRenderer: { items: [{ lineItemRenderer: { badge } }] } }],
    },
  },
});
const thumbnailLockup = (text) => ({
  contentImage: {
    thumbnailViewModel: {
      overlays: [{ thumbnailOverlayBadgeViewModel: { thumbnailBadges: [{ thumbnailBadgeViewModel: { text } }] } }],
    },
  },
});
const metadataLockup = (badgeViewModel) => ({
  metadata: {
    lockupMetadataViewModel: {
      metadata: { contentMetadataViewModel: { metadataRows: [{ badges: [{ badgeViewModel }] }] } },
    },
  },
});

const HIDDEN = {
  "tile, metadata line": { tileRenderer: lineTile(styled) },
  "tile, badges list": { tileRenderer: { badges: [styled] } },
  "tile, header badges": { tileRenderer: { header: { tileHeaderRenderer: { badges: [styled] } } } },
  "tile, old sponsors style": {
    tileRenderer: { badges: [{ metadataBadgeRenderer: { style: "BADGE_STYLE_TYPE_SPONSORS_ONLY" } }] },
  },
  "tile, German label": { tileRenderer: lineTile(labelled("Nur für Kanalmitglieder")) },
  "tile, label in runs": {
    tileRenderer: { badges: [{ textBadge: { label: { runs: [{ text: "Members " }, { text: "only" }] } } }] },
  },
  "lockup, thumbnail badge": { lockupViewModel: thumbnailLockup("Members only") },
  "lockup, metadata row label": { lockupViewModel: metadataLockup({ badgeText: "Members only" }) },
  "lockup, metadata row style": { lockupViewModel: metadataLockup({ badgeStyle: "BADGE_MEMBERS_ONLY" }) },
  "compact renderer": { compactVideoRenderer: { badges: [styled] } },
};
const KEPT = {
  "no badge": { tileRenderer: { contentId: "a" } },
  "other badge": { tileRenderer: lineTile(labelled("4K")) },
  "words only in the title": { tileRenderer: lineTile(labelled("New"), "Members only: my story") },
  "badge of a card copied into the menu": {
    tileRenderer: {
      onLongPressCommand: { showMenuCommand: { menu: { items: [lineTile(styled)] } } },
      onSelectCommand: { parameters: { item: { badges: [styled] } } },
    },
  },
};
const grid = (items) => ({ continuationContents: { gridContinuation: { items } } });
const row = (items) => ({ shelfRenderer: { title: "Row", content: { horizontalListRenderer: { items } } } });
const page = (contents) => ({ contents: { sectionListRenderer: { contents } } });

test("members-only videos are removed wherever the badge sits", () => {
  const h = load();
  const keep = { tileRenderer: { contentId: "keep" } };
  for (const [name, item] of Object.entries(HIDDEN)) {
    assert.deepEqual(h.parse(grid([keep, item, item, keep])), grid([keep, keep]), name);
  }
});

test("other videos stay", () => {
  const h = load();
  for (const [name, item] of Object.entries(KEPT)) {
    assert.deepEqual(h.parse(grid([item])), grid([item]), name);
  }
});

test("a row left without videos goes, mixed and already empty rows stay", () => {
  const h = load();
  const members = HIDDEN["tile, metadata line"];
  const keep = KEPT["other badge"];
  assert.deepEqual(
    h.parse(page([row([members, members]), row([members, keep]), row([])])),
    page([row([keep]), row([])]),
  );
});

test("nothing changes while the setting is off, and it applies without a restart", () => {
  const h = load({ hideMembersOnlyVideos: false });
  const input = grid(Object.values(HIDDEN));
  assert.deepEqual(h.parse(input), input);
  h.settings.hideMembersOnlyVideos = true;
  assert.deepEqual(h.parse(input), grid([]));
});

test("the reader returns every badge once, also those without a category", () => {
  const h = load({});
  const card = { badges: [labelled("4K"), labelled("4K"), styled] };
  assert.deepEqual(h.badges(card), [
    { style: "BADGE_STYLE_TYPE_SIMPLE", label: "4K" },
    { style: "BADGE_STYLE_TYPE_MEMBERS_ONLY", label: "Xyz" },
  ]);
  assert.deepEqual(h.categories(card), ["members"]);
  assert.deepEqual(h.categories({ badges: [labelled("Includes paid promotion")] }), []);
});

const PAID = ["Kostenpflichtig", "Paid", "Buy or rent", "Leihen oder kaufen"];
const FREE = ["Kostenlos mit Werbung", "Free with ads", "Gratis con anuncios", "Free"];
const shapes = (label) => [
  { tileRenderer: lineTile(labelled(label)) },
  { lockupViewModel: thumbnailLockup(label) },
  { compactVideoRenderer: { badges: [labelled(label)] } },
];

test("paid videos and free films each follow their own setting only", () => {
  const paid = PAID.flatMap(shapes);
  const free = FREE.flatMap(shapes);
  const members = [HIDDEN["tile, metadata line"]];
  const all = grid([...paid, ...free, ...members]);
  assert.deepEqual(load({ hidePaidVideos: true }).parse(all), grid([...free, ...members]));
  assert.deepEqual(load({ hideFreeWithAdsVideos: true }).parse(all), grid([...paid, ...members]));
  assert.deepEqual(load({ hideMembersOnlyVideos: true }).parse(all), grid([...paid, ...free]));
  assert.deepEqual(load({}).parse(all), all);
});

test("the paid badge YouTube really sends is recognised", () => {
  // From a TV log: next to an age rating, once with the YPC style and once without any.
  const badge = (style, label) => ({ metadataBadgeRenderer: { style, label } });
  const film = {
    tileRenderer: {
      badges: [badge("BADGE_STYLE_TYPE_MEDIA", "FSK 12"), badge("BADGE_STYLE_TYPE_YPC", "Kostenpflichtig")],
    },
  };
  const bare = { tileRenderer: { badges: [badge("BADGE_STYLE_TYPE_MEDIA", "FSK 16"), { textBadge: { label: "Kostenpflichtig" } }] } };
  assert.deepEqual(load({ hidePaidVideos: true }).parse(grid([film, bare])), grid([]));
  assert.deepEqual(load({ hideFreeWithAdsVideos: true }).parse(grid([film, bare])), grid([film, bare]));
});

test("similar words do not make a video paid or free", () => {
  const h = load({ hidePaidVideos: true, hideFreeWithAdsVideos: true });
  const labels = ["Includes paid promotion", "Enthält bezahlte Werbung", "Purchased", "Gekauft", "Free trial", "Royalty free"];
  const keep = grid([
    ...labels.flatMap(shapes),
    { tileRenderer: lineTile(labelled("New"), "Kostenlos mit Werbung") },
    { tileRenderer: { badges: [{ metadataBadgeRenderer: { style: "BADGE_STYLE_TYPE_PAID_PROMOTION" } }] } },
  ]);
  assert.deepEqual(h.parse(keep), keep);
});

test("the list beside the player loses paid videos and free films", () => {
  const h = load({ hidePaidVideos: true, hideFreeWithAdsVideos: true });
  const next = (contents) => ({
    contents: { singleColumnWatchNextResults: { pivot: { sectionListRenderer: { contents } } } },
  });
  const keep = KEPT["other badge"];
  const [paid] = shapes("Kostenpflichtig");
  const [free] = shapes("Free with ads");
  assert.deepEqual(h.parse(next([row([paid, keep, free]), row([paid, free])])), next([row([keep])]));
});
