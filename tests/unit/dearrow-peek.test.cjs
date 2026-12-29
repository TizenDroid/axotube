const { blank, blankSyntax, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
// The long-press peek shows the other version: DeArrow when DeArrow is off for
// that field, the original when it is on. Runs the real deArrowPeek.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const ORIGINAL_THUMBS = [{ url: "original.jpg", width: 480, height: 360 }];
const DEARROW_THUMBS = [{ url: "dearrow.jpg", width: 1280, height: 640 }];
const DATA = { titles: [{ title: "Clear title", votes: 3 }], thumbnails: [] };

function loadPeek({ titles, thumbs, peek = true, focusedVideoId = null }) {
  const source = fs
    .readFileSync(path.join(ROOT, "mods/features/deArrowPeek.js"), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank).replace(BLANK_EXPORT, blank);
  const ctx = chrome47.createContext({
    configRead: (key) =>
      ({
        enableDeArrowPeek: peek,
        enableDeArrowTitles: titles,
        enableDeArrowThumbnails: thumbs,
      })[key],
    deArrowTitleFor: () => "Clear title",
    deArrowThumbnailsFor: () => DEARROW_THUMBS,
    getDeArrowData: () => DATA,
    getOriginalTile: () => ({ title: "Original clickbait", thumbnails: ORIGINAL_THUMBS }),
    document: {},
    getFocusedLeaf: () => null,
    queryOne: () => (focusedVideoId ? { getAttribute: () => focusedVideoId } : null),
  });
  vm.runInContext(source + "\n;globalThis.applyDeArrowPeek = applyDeArrowPeek;", ctx);
  return ctx.applyDeArrowPeek;
}

function run(options) {
  const applyDeArrowPeek = loadPeek(options);
  const cmd = {
    showMenuCommand: {
      contentId: "vid",
      title: { simpleText: "shown now" },
      thumbnail: { thumbnails: [] },
    },
  };
  applyDeArrowPeek(cmd);
  return cmd.showMenuCommand;
}

test("DeArrow on: the peek shows the original title and thumbnail", () => {
  const m = run({ titles: true, thumbs: true });
  assert.equal(m.title.simpleText, "Original clickbait");
  assert.equal(JSON.stringify(m.thumbnail.thumbnails), JSON.stringify(ORIGINAL_THUMBS));
});

test("DeArrow off: the peek shows the DeArrow title and thumbnail", () => {
  const m = run({ titles: false, thumbs: false });
  assert.equal(m.title.simpleText, "Clear title");
  assert.equal(JSON.stringify(m.thumbnail.thumbnails), JSON.stringify(DEARROW_THUMBS));
});

test("each field is swapped on its own", () => {
  const m = run({ titles: true, thumbs: false });
  assert.equal(m.title.simpleText, "Original clickbait");
  assert.equal(JSON.stringify(m.thumbnail.thumbnails), JSON.stringify(DEARROW_THUMBS));
});

test("peek off: the menu is left alone", () => {
  const m = run({ titles: true, thumbs: true, peek: false });
  assert.equal(m.title.simpleText, "shown now");
});

function overlayPanel(items) {
  const header = { overlayPanelHeaderRenderer: { title: { simpleText: "Sidebar" } } };
  const panel = { header, content: { overlayPanelItemListRenderer: { items } } };
  return {
    openPopupAction: {
      popup: {
        overlaySectionRenderer: {
          overlay: { overlayTwoPanelRenderer: { actionPanel: { overlayPanelRenderer: panel } } },
        },
      },
    },
  };
}

test("a settings panel opened over a focused video tile gets no peek items", () => {
  const applyDeArrowPeek = loadPeek({ titles: true, thumbs: true, focusedVideoId: "vid" });
  const items = [{ compactLinkRenderer: { title: { simpleText: "Sort subscriptions" } } }];
  applyDeArrowPeek(overlayPanel(items));
  assert.equal(items.length, 1);
});

test("an overlay panel whose items name a video still gets the peek items", () => {
  const applyDeArrowPeek = loadPeek({ titles: true, thumbs: true });
  const items = [{ compactLinkRenderer: { serviceEndpoint: { watchEndpoint: { videoId: "vid" } } } }];
  applyDeArrowPeek(overlayPanel(items));
  assert.equal(items.length, 3);
});

test("a long-press menu without its own video id still uses the focused tile", () => {
  const applyDeArrowPeek = loadPeek({ titles: true, thumbs: true, focusedVideoId: "vid" });
  const items = [];
  applyDeArrowPeek({ showMenuCommand: { menu: { menuRenderer: { items } } } });
  assert.equal(items.length, 2);
});

test("deArrowNotFoundCache caches 404/null entries beyond the tier-0 40-entry payload cache", async () => {
  const fetched = [];
  const src = blankSyntax(fs.readFileSync(path.join(__dirname, "../../mods/features/deArrow.js"), "utf8"));
  const ctx = chrome47.createContext({
    console,
    Date,
    Math,
    Map,
    Array,
    Object,
    String,
    RegExp,
    Promise,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
    configRead: (k) => (k === "enableDeArrowTitles" ? true : false),
    configChangeEmitter: null,
    getDeviceBudget: () => ({ tier: 0, deArrowCacheMax: 40, deArrowConcurrency: 4 }),
    shouldAllowDeArrow: () => true,
    debugLog: () => {},
    createBoundedCache: (max) => {
      const m = new Map();
      return {
        get: (k) => m.get(k),
        set: (k, v) => {
          m.set(k, v);
          while (m.size > max) m.delete(m.keys().next().value);
          return v;
        },
        delete: (k) => m.delete(k),
      };
    },
    requestJsonWithRetry: (url) => {
      fetched.push(url);
      return { promise: Promise.resolve(null), abort: () => {} };
    },
    unwrapCard: (item) => (item && item.tileRenderer ? { type: "tileRenderer", node: item.tileRenderer } : null),
    getLockupVideoId: () => null,
    getLockupTitle: () => null,
    setLockupTitle: () => {},
    getLockupThumbnails: () => null,
  });
  vm.runInContext(src, ctx, { filename: "deArrow.js" });

  const makeItems = (n) =>
    Array.from({ length: n }, (_, i) => ({
      tileRenderer: { contentId: "vid" + String(i).padStart(8, "0") },
    }));

  // First pass across 60 videos (exceeds tier-0 deArrowCacheMax = 40)
  ctx.deArrowify(makeItems(60));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fetched.length, 60);

  // Second pass across the same 60 videos must hit deArrowNotFoundCache (0 new fetches)
  ctx.deArrowify(makeItems(60));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fetched.length, 60);
});

test("yttvScanner scans window._yttv once per cache window and skips throwing getters", () => {
  let getterHits = 0;
  const fakeJson = { parse: () => ({}) };
  const fakeResolver = { resolveCommand: () => {} };
  const fakeMappings = new Map();
  const registry = {};
  Object.defineProperty(registry, "bad", {
    enumerable: true,
    get() {
      getterHits += 1;
      throw new Error("boom");
    },
  });
  Object.defineProperty(registry, "good", {
    enumerable: true,
    get() {
      getterHits += 1;
      return { JSON: fakeJson, mappings: fakeMappings, instance: fakeResolver };
    },
  });

  const src = blankSyntax(fs.readFileSync(path.join(__dirname, "../../mods/shared/yttvScanner.js"), "utf8"));
  const ctx = chrome47.createContext({
    window: { _yttv: registry },
    Object,
    Map,
    Date,
  });
  vm.runInContext(src, ctx, { filename: "yttvScanner.js" });

  const s1 = ctx.scanYttv(false);
  const hitsAfterFirst = getterHits;
  assert.equal(s1.jsonModules[0], fakeJson);
  assert.equal(s1.mappings, fakeMappings);
  assert.equal(s1.resolverEntry.instance, fakeResolver);

  const s2 = ctx.scanYttv(false);
  assert.equal(s2, s1);
  assert.equal(getterHits, hitsAfterFirst);
});

test("SponsorBlock requestSegments queries primary only when primary returns 404 (null)", async () => {
  const calls = [];
  const src = blankSyntax(fs.readFileSync(path.join(__dirname, "../../mods/features/sponsorblock/fetcher.js"), "utf8"));
  const ctx = chrome47.createContext({
    console,
    Promise,
    JSON,
    Array,
    Object,
    String,
    Math,
    Date,
    encodeURIComponent,
    requestJsonWithRetry: (url) => {
      calls.push(url);
      return { promise: Promise.resolve(null), abort: () => {} };
    },
    getJSON: () => ({ promise: Promise.resolve(null), abort: () => {} }),
    createBoundedCache: () => ({ get: () => null, set: (_k, v) => v, delete: () => {} }),
    configRead: () => false,
    debugLog: () => {},
  });
  vm.runInContext(src, ctx, { filename: "fetcher.js" });

  const res = await ctx.requestSegments("dQw4w9WgXcQ").promise;
  assert.deepEqual(Array.from(res), []);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /sponsor\.ajay\.app/);
});
