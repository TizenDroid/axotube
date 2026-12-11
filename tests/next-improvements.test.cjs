"use strict";
const test = require("node:test");
const { injectRuntimeBuses } = require("./support/runtime-buses.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");
const chrome47 = require("./support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function loadEsm(rel, globals, exportsList) {
  const src =
    read(rel)
      .replace(BLANK_IMPORT, blank)
      .replace(BLANK_EXPORT_LIST, blank)
      .replace(BLANK_EXPORT, blank) +
    "\n;globalThis.__out = { " +
    exportsList.join(", ") +
    " };";
  const ctx = injectRuntimeBuses(chrome47.createContext(Object.assign({ console }, globals)));
  vm.runInContext(src, ctx, { filename: rel });
  return ctx.__out;
}

// ---- 1. Sponsored first-tile adblock leaks ----------------------------------

test("rules.js detects all new ad renderers, ad-badged tileRenderers, and text markers", () => {
  const rules = loadEsm("mods/features/ads/rules.js", {}, [
    "isAdItem",
    "isShortsItem",
    "textMayHaveAds",
    "hasOwn",
  ]);

  for (const marker of [
    "inFeedAd",
    "displayAd",
    "adBadge",
    "BADGE_STYLE_TYPE_AD",
    "sparkles",
    "promotedVideo",
    "compactPromoted",
    "adInfo",
  ]) {
    assert.equal(rules.textMayHaveAds('{"x":"' + marker + '"}'), true, "marker " + marker);
  }

  for (const key of [
    "adSlotRenderer",
    "tvMastheadRenderer",
    "inFeedAdLayoutRenderer",
    "displayAdRenderer",
    "promotedVideoRenderer",
    "promotedSparklesWebRenderer",
    "compactPromotedItemRenderer",
    "compactPromotedVideoRenderer",
    "videoDisplayFullButtonedAdRenderer",
  ]) {
    assert.equal(rules.isAdItem({ [key]: {} }), true, "item key " + key);
  }

  assert.equal(
    rules.isAdItem({
      tileRenderer: {
        metadata: {
          tileMetadataRenderer: {
            badges: [{ metadataBadgeRenderer: { style: "BADGE_STYLE_TYPE_AD" } }],
          },
        },
      },
    }),
    true,
    "tileRenderer with BADGE_STYLE_TYPE_AD",
  );
  assert.equal(
    rules.isAdItem({ tileRenderer: { adBadgeRenderer: { label: "Sponsored" } } }),
    true,
    "tileRenderer with adBadgeRenderer",
  );
  assert.equal(
    rules.isAdItem({ tileRenderer: { adInfoRenderer: {} } }),
    true,
    "tileRenderer with adInfoRenderer",
  );
  assert.equal(
    rules.isAdItem({ tileRenderer: { adDetails: { sponsored: true } } }),
    true,
    "tileRenderer with adDetails",
  );
  assert.equal(
    rules.isAdItem({ tileRenderer: { adBadgeViewModel: {} } }),
    true,
    "tileRenderer with adBadgeViewModel",
  );
  assert.equal(
    rules.isAdItem({
      tileRenderer: {
        contentId: "abc123",
        metadata: { tileMetadataRenderer: { title: { simpleText: "Normal video" } } },
      },
    }),
    false,
    "normal tileRenderer is not flagged as an ad",
  );
});

test("fallback.js removes newly added ad renderer keys in boundedAdSearch", () => {
  const rules = loadEsm("mods/features/ads/rules.js", {}, ["hasOwn"]);
  const fallback = loadEsm(
    "mods/features/ads/fallback.js",
    { hasOwn: rules.hasOwn, debugLog() {} },
    ["boundedAdSearch"],
  );
  const tree = {
    items: [
      { inFeedAdLayoutRenderer: {} },
      { displayAdRenderer: {} },
      { promotedVideoRenderer: {} },
      { promotedSparklesWebRenderer: {} },
      { compactPromotedItemRenderer: {} },
      { compactPromotedVideoRenderer: {} },
      { tileRenderer: { contentId: "keep" } },
    ],
  };
  const res = fallback.boundedAdSearch(tree, { player: false });
  assert.equal(res.removed, 6);
  assert.equal(tree.items.length, 1);
  assert.equal(tree.items[0].tileRenderer.contentId, "keep");
});

test("shelves.js filters ads and Shorts in gridRenderer shelves and cleans empty shelves", () => {
  const rules = loadEsm("mods/features/ads/rules.js", {}, [
    "SHORTS_SHELF_TYPE",
    "isAdItem",
    "isShortsItem",
    "isAdShelf",
    "isBannerShelf",
    "shelfTitle",
    "optionalShelfKind",
  ]);
  const bumps = [];
  const shelvesMod = loadEsm(
    "mods/features/ads/shelves.js",
    {
      ...rules,
      hqify() {},
      deArrowify() {},
      addLongPress() {},
      addPreviews() {},
      hideVideo: (items) => items,
      bump: (name, n) => bumps.push([name, n || 1]),
    },
    ["processShelves", "decorateItems"],
  );

  const shelves = [
    {
      shelfRenderer: {
        content: {
          gridRenderer: {
            items: [
              { inFeedAdLayoutRenderer: {} },
              { tileRenderer: { contentId: "real1" } },
              { tileRenderer: { tvhtml5ShelfRendererType: "TVHTML5_TILE_RENDERER_TYPE_SHORTS" } },
            ],
          },
        },
      },
    },
    {
      shelfRenderer: {
        content: {
          gridRenderer: {
            items: [{ promotedVideoRenderer: {} }],
          },
        },
      },
    },
  ];

  shelvesMod.processShelves(shelves, { removeAds: true, removeShorts: true, addPreviews: false });
  assert.equal(shelves.length, 1, "ad-only gridRenderer shelf was removed");
  assert.equal(shelves[0].shelfRenderer.content.gridRenderer.items.length, 1);
  assert.equal(shelves[0].shelfRenderer.content.gridRenderer.items[0].tileRenderer.contentId, "real1");
  assert.ok(bumps.some((b) => b[0] === "emptyShelfRemoved"));
});

test("adblock.js filters ads and Shorts in horizontalListContinuation before decorateItems", () => {
  const src = read("mods/features/adblock.js");
  assert.ok(src.includes('import { installDomAdFallback } from "./ads/domFallback.js";'));
  assert.ok(src.includes("installDomAdFallback();"));
  const blockIdx = src.indexOf("r.continuationContents.horizontalListContinuation.items");
  assert.ok(blockIdx !== -1);
  const snippet = src.slice(blockIdx, blockIdx + 700);
  const filterIdx = snippet.indexOf("isAdItem(item)");
  const decorateIdx = snippet.indexOf("decorateItems(items, false)");
  assert.ok(filterIdx !== -1 && decorateIdx !== -1 && filterIdx < decorateIdx);
});

test("domFallback.js injects CSS, hides ad-badged tiles, and cleans up when disabled", () => {
  let adBlockOn = true;
  const styles = new Map();
  const attrs = new WeakMap();

  function makeTile(hasBadge) {
    const map = new Map();
    const el = {
      querySelector: () => (hasBadge ? { tagName: "YTLR-AD-BADGE-RENDERER" } : null),
      getAttribute: (k) => (map.has(k) ? map.get(k) : null),
      setAttribute: (k, v) => map.set(k, String(v)),
      removeAttribute: (k) => map.delete(k),
    };
    attrs.set(el, map);
    return el;
  }

  const adTile = makeTile(true);
  const realTile = makeTile(false);
  const head = {
    appendChild(node) {
      node.parentNode = head;
      styles.set(node.id, node);
    },
    removeChild(node) {
      styles.delete(node.id);
      node.parentNode = null;
    },
  };
  const doc = {
    readyState: "complete",
    head,
    getElementById: (id) => styles.get(id) || null,
    createElement: () => ({ id: "", textContent: "", parentNode: null }),
    querySelectorAll: (sel) => {
      if (sel.includes("ytlr-tile-renderer")) return [adTile, realTile];
      if (sel.includes("data-axotube-ad-hidden")) {
        return [adTile, realTile].filter((t) => t.getAttribute("data-axotube-ad-hidden") === "1");
      }
      return [];
    },
  };

  const styleMgr = loadEsm("mods/shared/styleManager.js", { document: doc }, ["setStyle", "removeStyle", "hasStyle", "clearAllStyles"]);
  const domFallback = loadEsm(
    "mods/features/ads/domFallback.js",
    {
      setStyle: styleMgr.setStyle,
      removeStyle: styleMgr.removeStyle,
      configRead: (k) => (k === "enableAdBlock" ? adBlockOn : undefined),
      configChangeEmitter: { addEventListener() {} },
      document: doc,
      window: { addEventListener() {} },
      setTimeout: () => 1,
      clearTimeout: () => {},
    },
    ["syncDomAdFallback", "sweepAdTiles", "DOM_FALLBACK_STYLE_ID", "HIDDEN_TILE_ATTR"],
  );

  domFallback.syncDomAdFallback(doc);
  const style = doc.getElementById(domFallback.DOM_FALLBACK_STYLE_ID);
  assert.ok(style, "fallback style injected");
  assert.ok(style.textContent.includes("ytlr-ad-slot-renderer"));
  assert.ok(style.textContent.includes("ytlr-promoted-sparkles-web-renderer"));
  assert.ok(style.textContent.includes("ytlr-in-feed-ad-layout-renderer"));
  assert.equal(adTile.getAttribute(domFallback.HIDDEN_TILE_ATTR), "1");
  assert.equal(realTile.getAttribute(domFallback.HIDDEN_TILE_ATTR), null);

  adBlockOn = false;
  domFallback.syncDomAdFallback(doc);
  assert.equal(doc.getElementById(domFallback.DOM_FALLBACK_STYLE_ID), null, "style removed when disabled");
  assert.equal(adTile.getAttribute(domFallback.HIDDEN_TILE_ATTR), null, "hidden tile restored when disabled");
});

// ---- 2. Return YouTube Dislike ----------------------------------------------

test("returnDislike.js formats counts, caches results, gates on config, and updates/restores Dislike button", async () => {
  const { createBoundedCache } = loadEsm("mods/shared/boundedCache.js", {}, ["createBoundedCache"]);
  let enabled = true;
  let fetchCalls = 0;

  const labelAttrs = new Map();
  const labelEl = {
    textContent: "Dislike",
    getAttribute: (k) => (labelAttrs.has(k) ? labelAttrs.get(k) : null),
    setAttribute: (k, v) => labelAttrs.set(k, String(v)),
    removeAttribute: (k) => labelAttrs.delete(k),
  };
  const buttonEl = {
    querySelector: (sel) => (sel.includes("label") || sel.includes("yt-formatted-string") ? labelEl : null),
  };
  const doc = {
    querySelector: (sel) => (sel.includes("dislike") ? buttonEl : null),
    querySelectorAll: () => (labelAttrs.has("data-axotube-ryd-orig") ? [labelEl] : []),
  };

  const ryd = loadEsm(
    "mods/features/returnDislike.js",
    {
      configRead: (k) => (k === "enableReturnDislike" ? enabled : undefined),
      configChangeEmitter: { addEventListener() {} },
      createBoundedCache,
      watchVideoId: () => () => {},
      document: doc,
      setTimeout: () => 1,
      clearTimeout: () => {},
      getJSON: (url) => {
        fetchCalls++;
        assert.ok(url.startsWith("https://returnyoutubedislikeapi.com/votes?videoId="));
        return {
          promise: Promise.resolve({ dislikes: 1234 }),
          abort() {},
        };
      },
    },
    [
      "formatDislikeCount",
      "fetchDislikes",
      "applyDislikeCountToDom",
      "clearDislikeDisplay",
      "clearDislikeCache",
    ],
  );

  assert.equal(ryd.formatDislikeCount(0), "0");
  assert.equal(ryd.formatDislikeCount(950), "950");
  assert.equal(ryd.formatDislikeCount(1000), "1K");
  assert.equal(ryd.formatDislikeCount(1240), "1.2K");
  assert.equal(ryd.formatDislikeCount(3400000), "3.4M");
  assert.equal(ryd.formatDislikeCount(1200000000), "1.2B");
  assert.equal(ryd.formatDislikeCount(-5), "");

  const first = await ryd.fetchDislikes("vidA");
  assert.equal(first, 1234);
  assert.equal(fetchCalls, 1);

  const second = await ryd.fetchDislikes("vidA");
  assert.equal(second, 1234);
  assert.equal(fetchCalls, 1, "second fetch served from bounded cache");

  assert.equal(ryd.applyDislikeCountToDom(first, "vidA", doc), true);
  assert.equal(labelEl.textContent, "1.2K");

  ryd.clearDislikeDisplay(doc);
  assert.equal(labelEl.textContent, "Dislike", "original label restored");

  enabled = false;
  assert.equal(await ryd.fetchDislikes("vidB"), null, "disabled config skips fetch");
  assert.equal(fetchCalls, 1);

  assert.ok(read("mods/userScript.js").includes("./chunks/watchLazy.js") && read("mods/chunks/watch.entry.js").includes("../features/returnDislike.js"));
});

// ---- 3. SponsorBlock Progress-Bar Segment Markers ---------------------------

test("sponsorBlockBar.js renders color-coded segment overlays for all 9 categories and cleans up", () => {
  const barMod = loadEsm("mods/features/sponsorBlockBar.js", {}, [
    "OVERLAY_ID",
    "SEGMENT_COLORS",
    "renderSponsorBlockOverlay",
    "clearSponsorBlockOverlay",
  ]);

  function makeEl(tag) {
    const el = {
      tagName: tag.toUpperCase(),
      id: "",
      className: "",
      style: {},
      attrs: {},
      children: [],
      parentNode: null,
      get firstChild() {
        return this.children[0] || null;
      },
      setAttribute(k, v) {
        this.attrs[k] = String(v);
      },
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) this.children.splice(idx, 1);
        child.parentNode = null;
      },
    };
    return el;
  }

  const container = makeEl("div");
  const doc = {
    createElement: (tag) => makeEl(tag),
    querySelector: (sel) => (sel.includes("progress-bar") ? container : null),
    getElementById: (id) => container.children.find((c) => c.id === id) || null,
  };

  const categories = [
    "sponsor",
    "intro",
    "outro",
    "interaction",
    "selfpromo",
    "preview",
    "music_offtopic",
    "filler",
    "poi_highlight",
  ];
  const segments = categories.map((cat, idx) => ({
    category: cat,
    start: idx * 10,
    end: cat === "poi_highlight" ? idx * 10 : idx * 10 + 5,
  }));

  const overlay = barMod.renderSponsorBlockOverlay(segments, 100, doc);
  assert.ok(overlay, "overlay created");
  assert.equal(overlay.id, barMod.OVERLAY_ID);
  assert.equal(overlay.children.length, 9);
  for (const cat of categories) {
    const mark = overlay.children.find((c) => c.attrs["data-category"] === cat);
    assert.ok(mark, "marker rendered for " + cat);
    assert.equal(mark.style.backgroundColor, barMod.SEGMENT_COLORS[cat]);
  }

  barMod.clearSponsorBlockOverlay(doc);
  assert.equal(doc.getElementById(barMod.OVERLAY_ID), null, "overlay removed on cleanup");
});

// ---- 4. Phone Config Export / Import JSON -----------------------------------

test("phone config page wires Export JSON, Import JSON, and schema validation", () => {
  const html = read("service/web/config.html");
  const js = read("service/web/config.js");
  assert.ok(html.includes('id="importConfigFile"'));
  assert.ok(html.includes('accept="application/json,.json"'));
  assert.ok(js.includes("axotube-settings.json"));
  assert.ok(js.includes("Export JSON"));
  assert.ok(js.includes("Import JSON"));
  assert.ok(js.includes("validateImportedConfig"));

  // Exercise validateImportedConfig directly in a minimal VM context.
  const schema = JSON.parse(read("config-schema.json"));
  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: { AXOTUBE_WEB: { schema }, axotubeAssetError() {}, addEventListener() {} },
    document: {
      getElementById: () => ({
        addEventListener() {},
        setAttribute() {},
        hidden: true,
        parentNode: { querySelectorAll: () => [], className: "" },
      }),
      addEventListener() {},
    },
    localStorage: { getItem: () => "", setItem() {}, removeItem() {} },
    fetch: () => new Promise(() => {}),
    location: { search: "", pathname: "/" },
    console,
  }));
  vm.runInContext(js, ctx, { filename: "service/web/config.js" });
  const { validateImportedConfig } = ctx.window.axotubeConfigInternals;

  const valid = validateImportedConfig({ enableAdBlock: false, videoSpeed: 1.5, enableReturnDislike: false });
  assert.equal(valid.ok, true);
  assert.equal(valid.config.enableAdBlock, false);
  assert.equal(valid.config.videoSpeed, 1.5);
  assert.equal(valid.config.enableReturnDislike, false);

  const wrapped = validateImportedConfig({ config: { enableSponsorBlockBar: false } });
  assert.equal(wrapped.ok, true);
  assert.equal(wrapped.config.enableSponsorBlockBar, false);

  assert.equal(validateImportedConfig("nope").ok, false);
  assert.equal(validateImportedConfig({ unknownKeyOnly: 123 }).ok, false);
  assert.equal(validateImportedConfig({ enableAdBlock: "yes" }).ok, false);
  assert.equal(validateImportedConfig({ videoSpeed: 999 }).ok, false);
  assert.equal(validateImportedConfig({ videoPreferredCodec: "invalid_codec" }).ok, false);
});

// ---- 5. Auto-Select Profile on Cast / Deep-Link Launch ----------------------

test("disableWhosWatching.js auto-selects first profile on cast/deep-link launch with bounded retry", () => {
  let enabled = true;
  let clicks = 0;
  let selectorVisible = true;
  const scheduled = [];

  const doc = {
    body: { classList: { contains: (c) => selectorVisible && c === "ytlr-account-selector" } },
    querySelector: (sel) => {
      if (!selectorVisible) return null;
      if (sel.includes('[role="button"]')) return { click: () => { clicks++; } };
      return { tagName: "YTLR-ACCOUNT-SELECTOR" };
    },
    addEventListener() {},
  };

  const webosMod = loadEsm("mods/shared/webos.js", { window: {}, navigator: { userAgent: "" } }, [
    "extractLaunchParams",
    "hasLaunchTarget",
  ]);
  const mod = loadEsm(
    "mods/ui/disableWhosWatching.js",
    {
      configRead: (k) => (k === "enableAutoSelectProfileOnLaunch" ? enabled : false),
      configChangeEmitter: { addEventListener() {} },
      extractLaunchParams: webosMod.extractLaunchParams,
      hasLaunchTarget: webosMod.hasLaunchTarget,
      localStorage: {},
      document: doc,
      window: {},
      location: { search: "", hash: "#/" },
      setTimeout: (fn, ms) => {
        scheduled.push({ fn, ms });
        return scheduled.length;
      },
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {},
    },
    ["hasDeepLinkOrCastTarget", "armAutoSelectOnLaunch", "AUTO_SELECT_MAX_ATTEMPTS"],
  );

  assert.equal(mod.hasDeepLinkOrCastTarget({ search: "?v=dQw4w9WgXcQ", hash: "" }, {}), true);
  assert.equal(mod.hasDeepLinkOrCastTarget({ search: "", hash: "#/watch?list=PL123" }, {}), true);
  assert.equal(mod.hasDeepLinkOrCastTarget({ search: "?pairingCode=123", hash: "" }, {}), true);
  assert.equal(mod.hasDeepLinkOrCastTarget({ search: "?launch=dial", hash: "" }, {}), true);
  assert.equal(mod.hasDeepLinkOrCastTarget({ search: "", hash: "#/" }, {}, { target: "v=abc" }), true);
  assert.equal(mod.hasDeepLinkOrCastTarget({ search: "", hash: "#/browse" }, {}), false);

  // Triggered once on deep-link launch when selector is visible.
  assert.equal(
    mod.armAutoSelectOnLaunch({ reset: true, doc, win: {}, loc: { search: "?v=abc", hash: "" } }),
    true,
  );
  assert.equal(clicks, 1);

  // Guard prevents re-triggering without a new relaunch reset.
  assert.equal(
    mod.armAutoSelectOnLaunch({ doc, win: {}, loc: { search: "?v=abc", hash: "" } }),
    false,
  );
  assert.equal(clicks, 1);

  // Bounded retries when selector is not yet visible.
  selectorVisible = false;
  scheduled.length = 0;
  assert.equal(
    mod.armAutoSelectOnLaunch({ reset: true, doc, win: {}, loc: { search: "?v=abc", hash: "" } }),
    true,
  );
  let steps = 1;
  while (scheduled.length > 0 && steps < 20) {
    const next = scheduled.shift();
    next.fn();
    steps++;
  }
  assert.equal(steps, mod.AUTO_SELECT_MAX_ATTEMPTS, "retries stop at AUTO_SELECT_MAX_ATTEMPTS");
  assert.equal(clicks, 1);

  // Disabled config does nothing.
  enabled = false;
  selectorVisible = true;
  assert.equal(
    mod.armAutoSelectOnLaunch({ reset: true, doc, win: {}, loc: { search: "?v=abc", hash: "" } }),
    false,
  );
  assert.equal(clicks, 1);
});

// ---- 6. CI YAML validity & fast Android Java compile check ------------------

test("CI workflow build-and-test job includes fast Android Java compile check", () => {
  const yml = read(".github/workflows/ci.yml");
  const buildJobStart = yml.indexOf("  build-and-test:");
  const installersJobStart = yml.indexOf("  installers:");
  assert.ok(buildJobStart !== -1 && installersJobStart > buildJobStart);
  const buildJob = yml.slice(buildJobStart, installersJobStart);

  assert.ok(buildJob.includes("android-actions/setup-android@v3"));
  assert.ok(buildJob.includes("platforms;android-36 build-tools;36.0.0"));
  assert.ok(buildJob.includes("node android/copy-bundles.cjs"));
  assert.ok(buildJob.includes("./gradlew --no-daemon :app:compileDebugJavaWithJavac"));
});

// ---- Pass 2 audit regression tests ------------------------------------------

test("Pass 2: adblock textMayHaveAds, fallback.js, and domFallback.js avoid false positives", () => {
  const rules = loadEsm("mods/features/ads/rules.js", {}, ["textMayHaveAds", "hasOwn"]);
  assert.equal(rules.textMayHaveAds('{"videoDisplayFullButtonedAdRenderer":{}}'), true);
  assert.equal(rules.textMayHaveAds('{"adDetails":{"sponsored":true}}'), true);

  const fallback = loadEsm(
    "mods/features/ads/fallback.js",
    { hasOwn: rules.hasOwn, debugLog() {} },
    ["boundedAdSearch"],
  );
  const tree = { items: [{ videoDisplayFullButtonedAdRenderer: {} }, { tileRenderer: { contentId: "ok" } }] };
  const res = fallback.boundedAdSearch(tree, { player: false });
  assert.equal(res.removed, 1);
  assert.equal(tree.items.length, 1);

  const domSrc = read("mods/features/ads/domFallback.js");
  assert.ok(!domSrc.includes('[class*="ad-badge"]'), "no broad ad-badge substring selector");
  assert.ok(!domSrc.includes('[class*="adBadge"]'), "no broad adBadge substring selector");
  assert.ok(domSrc.includes("MAX_TILES_PER_SWEEP"), "DOM sweep is bounded by tile cap");
});

test("Pass 2: returnDislike.js guards stale async responses and clears old video count on switch", async () => {
  const { createBoundedCache } = loadEsm("mods/shared/boundedCache.js", {}, ["createBoundedCache"]);
  let enabled = true;
  let configListener = null;
  const resolvers = new Map();

  const labelAttrs = new Map();
  const labelEl = {
    textContent: "Dislike",
    getAttribute: (k) => (labelAttrs.has(k) ? labelAttrs.get(k) : null),
    setAttribute: (k, v) => labelAttrs.set(k, String(v)),
    removeAttribute: (k) => labelAttrs.delete(k),
  };
  const buttonEl = {
    querySelector: (sel) => (sel.includes("label") || sel.includes("yt-formatted-string") ? labelEl : null),
  };
  const doc = {
    querySelector: (sel) => (sel.includes("dislike") ? buttonEl : null),
    querySelectorAll: () => (labelAttrs.has("data-axotube-ryd-orig") ? [labelEl] : []),
  };

  const ryd = loadEsm(
    "mods/features/returnDislike.js",
    {
      configRead: (k) => (k === "enableReturnDislike" ? enabled : undefined),
      configChangeEmitter: { addEventListener: (_e, fn) => { configListener = fn; } },
      createBoundedCache,
      watchVideoId: () => () => {},
      document: doc,
      setTimeout: () => 1,
      clearTimeout: () => {},
      getJSON: (url) => {
        const vid = decodeURIComponent(url.split("videoId=")[1]);
        let resolveFn;
        const promise = new Promise((r) => { resolveFn = r; });
        resolvers.set(vid, resolveFn);
        return { promise, abort() {} };
      },
    },
    ["initReturnDislike", "syncReturnDislike"],
  );
  ryd.initReturnDislike();

  // Start vidA, then switch to vidB before vidA resolves.
  ryd.syncReturnDislike("vidA");
  ryd.syncReturnDislike("vidB");

  // Resolve vidA late: must NOT paint vidA's dislikes onto vidB!
  resolvers.get("vidA")({ dislikes: 9999 });
  await new Promise((r) => setImmediate(r));
  assert.equal(labelEl.textContent, "Dislike", "stale vidA response did not paint over vidB");

  // Resolve vidB: paints vidB's dislikes.
  resolvers.get("vidB")({ dislikes: 4200 });
  await new Promise((r) => setImmediate(r));
  assert.equal(labelEl.textContent, "4.2K");

  // Switching to vidC immediately restores original label before vidC resolves.
  ryd.syncReturnDislike("vidC");
  assert.equal(labelEl.textContent, "Dislike", "old video count cleared on switch");

  // Toggling OFF then ON while on vidC re-fetches vidC.
  enabled = false;
  configListener({ detail: { key: "enableReturnDislike", value: false } });
  enabled = true;
  configListener({ detail: { key: "enableReturnDislike", value: true } });
  resolvers.get("vidC")({ dislikes: 500 });
  await new Promise((r) => setImmediate(r));
  assert.equal(labelEl.textContent, "500");
});

test("Pass 2: sponsorBlockBar.js guards Infinity/NaN durations and clamps segment bounds", () => {
  const barMod = loadEsm("mods/features/sponsorBlockBar.js", {}, [
    "OVERLAY_ID",
    "renderSponsorBlockOverlay",
  ]);
  function makeEl(tag) {
    return {
      tagName: tag.toUpperCase(),
      id: "",
      className: "",
      style: {},
      attrs: {},
      children: [],
      parentNode: null,
      get firstChild() { return this.children[0] || null; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) this.children.splice(idx, 1);
        child.parentNode = null;
      },
    };
  }
  const container = makeEl("div");
  const doc = {
    createElement: (tag) => makeEl(tag),
    querySelector: (sel) => (sel.includes("progress-bar") ? container : null),
    getElementById: (id) => container.children.find((c) => c.id === id) || null,
  };

  assert.equal(barMod.renderSponsorBlockOverlay([{ category: "poi_highlight", start: 10, end: 10 }], Infinity, doc), null);
  assert.equal(barMod.renderSponsorBlockOverlay([{ category: "sponsor", start: 10, end: 20 }], NaN, doc), null);
  assert.equal(barMod.renderSponsorBlockOverlay([{ category: "sponsor", start: 10, end: 20 }], 0, doc), null);

  const overlay = barMod.renderSponsorBlockOverlay(
    [
      { category: "sponsor", start: NaN, end: 20 },
      { category: "intro", start: 80, end: 150 },
      { category: "poi_highlight", start: 50, end: 50 },
    ],
    100,
    doc,
  );
  assert.ok(overlay);
  assert.equal(overlay.children.length, 2, "NaN segment skipped");
  const intro = overlay.children.find((c) => c.attrs["data-category"] === "intro");
  assert.equal(intro.style.left, "80%");
  assert.equal(intro.style.width, "20%");
  const poi = overlay.children.find((c) => c.attrs["data-category"] === "poi_highlight");
  assert.equal(poi.style.width, "3px");
  assert.equal(poi.style.minWidth, "3px");
});

test("Pass 2: phone config validation rejects non-string array entries and empty objects", () => {
  const js = read("service/web/config.js");
  const schema = JSON.parse(read("config-schema.json"));
  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: { AXOTUBE_WEB: { schema }, axotubeAssetError() {}, addEventListener() {} },
    document: {
      getElementById: () => ({
        addEventListener() {},
        setAttribute() {},
        hidden: true,
        parentNode: { querySelectorAll: () => [], className: "" },
      }),
      addEventListener() {},
    },
    localStorage: { getItem: () => "", setItem() {}, removeItem() {} },
    fetch: () => new Promise(() => {}),
    location: { search: "", pathname: "/" },
    console,
  }));
  vm.runInContext(js, ctx, { filename: "service/web/config.js" });
  const { validateImportedConfig } = ctx.window.axotubeConfigInternals;

  assert.equal(validateImportedConfig({}).ok, false);
  assert.equal(validateImportedConfig({ sponsorBlockManualSkips: [123] }).ok, false);
  assert.equal(validateImportedConfig({ sponsorBlockManualSkips: ["intro"] }).ok, true);
});
