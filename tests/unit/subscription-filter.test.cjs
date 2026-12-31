// Runs the real subscription filter, response pipeline and settings channel list together:
// what the list stores must be what the filter matches on.
const { blankSyntax, loadLockupHelper } = require("../support/module-source.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (rel) => blankSyntax(fs.readFileSync(path.join(ROOT, rel), "utf8"));
const settle = () => new Promise((resolve) => setImmediate(resolve));
const SUBS = "#/browse?c=FEsubscriptions";

// Video ids have 11 characters.
const vid = (id) => id.padEnd(11, "_");

function setup(hidden = [], { hash = SUBS, uploaders = {}, feed = null, wrapClient = false, storage = {} } = {}) {
  const config = { subscriptionHiddenChannels: hidden };
  const lookups = [];
  const requests = [];
  const timers = [];
  const ctx = chrome47.createContext({
    configRead: (key) => config[key],
    nativeJSONParse: JSON.parse,
    nativeJSONStringify: JSON.stringify,
    localStorage: { getItem: (k) => (k in storage ? storage[k] : null), setItem: (k, v) => { storage[k] = v; } },
    location: { hash },
    debugLog() {},
    t: (key) => key,
    atob,
    scheduleTimeout: (fn, ms) => {
      const timer = { fn, ms, on: true };
      timers.push(timer);
      return () => { timer.on = false; };
    },
    getJSON: (url) => {
      const id = decodeURIComponent(url).match(/v=([\w-]{11})$/)[1];
      lookups.push(id);
      const answer = uploaders[id];
      return { promise: answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer ? { author_name: answer } : null) };
    },
  });
  loadLockupHelper(ctx);
  const load = (rel, tail) => vm.runInContext(`(function () {\n${read(rel)}\n${tail}\n})();`, ctx, { filename: rel });
  load("mods/shared/ytResponseHelpers.js", "Object.assign(globalThis, { SHELF_TYPES, SHELF_LIST_KEYS, textOf, responseBrowseId, getShelfItems });");
  load("mods/shared/responsePipeline.js", `Object.assign(globalThis, { registerNodeVisitor, registerResponseHook, walkJsonTree, REMOVE_NODE,
    run: runSinglePassVisitors, metrics: getPipelineMetrics,
    parse: function (value) { return installResponsePipeline([])(JSON.stringify(value)); } });`);
  load("mods/features/subscriptionFilter.js", `Object.assign(globalThis, { init: initSubscriptionFilter, destroy: destroySubscriptionFilter,
    cardVideoId, knownUploaders, nameKey, resolveUploaders, uploaderOf });`);
  load("mods/ui/settings/subscriptionChannels.js", "Object.assign(globalThis, { node: subscriptionChannelsNode, list: listSubscriptionChannels });");
  if (feed) {
    const client = {
      fetch: ({ payload }) => ({
        subscribe: (done, fail) => {
          requests.push(payload);
          const page = feed(payload);
          if (page) done(ctx.parse(page));
          else fail(new Error("no"));
        },
      }),
    };
    ctx.window = { _yttv: { a: 1, b: { mappings: new Map([["KabukiInnerTubeClient", wrapClient ? { type: "mapping", value: client } : client]]) } } };
  } else ctx.window = {};
  ctx.init();
  const runTimers = async () => {
    timers.splice(0).forEach((timer) => timer.on && timer.fn());
    for (let i = 0; i < 10; i++) await settle();
  };
  return { ctx, config, lookups, requests, timers, storage, runTimers };
}

const tile = (id, name) => ({
  tileRenderer: {
    contentId: vid(id),
    metadata: { tileMetadataRenderer: { title: { simpleText: "Title" }, lines: [{ lineRenderer: { items: [{ lineItemRenderer: { text: { runs: [{ text: name }] } } }] } }] } },
  },
});
const lockup = (id, name) => ({
  lockupViewModel: {
    contentId: vid(id),
    metadata: { lockupMetadataViewModel: { metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: name } }] }] } } } },
  },
});
const shelf = (...items) => ({ shelfRenderer: { content: { horizontalListRenderer: { items } } } });
const page = (browseId, ...contents) => ({
  responseContext: browseId ? { serviceTrackingParams: [{ params: [{ key: "logged_in", value: "1" }, { key: "browse_id", value: browseId }] }] } : {},
  contents: { tvBrowseRenderer: { content: { sectionListRenderer: { contents } } } },
});
const ids = (root) => (JSON.stringify(root).match(/"contentId":"[^"]+"/g) || []).map((s) => s.slice(13, -1).replace(/_+$/, ""));
const run = (h, root) => { h.ctx.run(root); return ids(root); };

test("videos of a chosen channel go from Subscriptions, on tiles and lockups, ignoring case", () => {
  const h = setup([" some channel "]);
  const root = page("FEsubscriptions", shelf(tile("a", "Some Channel"), tile("b", "Other"), lockup("c", "SOME CHANNEL"), lockup("d", "Some")));
  assert.deepEqual(run(h, root), ["b", "d"]);
  assert.equal(JSON.stringify(root).includes("{}"), false);
});

// With a German UI the channel tab says "Cloud Kid", its tiles and oEmbed say "CloudKid".
test("a translated channel name with other spaces still matches, on tiles and by uploader", async () => {
  const h = setup(["Cloud Kid"], { uploaders: { [vid("c")]: "CloudKid" } });
  const root = () => page("FEsubscriptions", shelf(tile("a", "CloudKid"), tile("b", "Cloud Kids"), tile("c", "Some Artist")));
  assert.deepEqual(run(h, root()), ["b", "c"]);
  await h.runTimers();
  assert.deepEqual(run(h, root()), ["b"]);
});

test("every other page keeps them, even when Subscriptions is the open page", () => {
  const h = setup(["X"]);
  for (const id of ["FEwhat_to_watch", "UCabcdefghijklmnop", "FEhistory"]) {
    assert.deepEqual(run(h, page(id, shelf(tile("a", "X")))), ["a"], id);
  }
  const watch = { contents: { singleColumnWatchNextResults: { pivot: shelf(tile("a", "X")) } } };
  assert.deepEqual(run(h, watch), ["a"]);
  assert.equal(h.ctx.metrics().passCount, 0, "other pages are not even walked");
});

test("a load-more response without a page name follows the open page", () => {
  const more = () => ({ continuationContents: { gridContinuation: { items: [tile("a", "X"), tile("b", "Y")] } } });
  assert.deepEqual(run(setup(["X"]), more()), ["b"]);
  for (const hash of ["", "#/", "#/browse?c=FEwhat_to_watch", "#/browse?c=FEsubscriptions_other", "#/watch?v=abc"]) {
    assert.deepEqual(run(setup(["X"], { hash }), more()), ["a", "b"], hash);
  }
});

test("a row with only left-out channels goes, one that came empty stays", () => {
  const root = page("FEsubscriptions", shelf(tile("a", "X")), shelf(), shelf(tile("b", "Y")));
  setup(["X"]).ctx.run(root);
  assert.equal(root.contents.tvBrowseRenderer.content.sectionListRenderer.contents.length, 2);
});

test("an empty list costs nothing: no walk, no lookup, no timer, no storage", () => {
  const h = setup([]);
  assert.deepEqual(run(h, page("FEsubscriptions", shelf(tile("a", "X")))), ["a"]);
  assert.equal(h.ctx.metrics().passCount, 0);
  assert.deepEqual([h.lookups.length, h.timers.length, Object.keys(h.storage).length], [0, 0, 0]);
});

test("a video showing an artist is matched by its uploader from the next load on", async () => {
  const h = setup(["CloudKid"], { uploaders: { [vid("a")]: "CloudKid", [vid("b")]: "Other" } });
  const root = () => page("FEsubscriptions", shelf(tile("a", "eaJ"), tile("b", "Other"), tile("c", "CloudKid and 2 more")));
  assert.deepEqual(run(h, root()), ["a", "b"]);
  assert.equal(h.lookups.length, 0, "not while the page loads");
  await h.runTimers();
  assert.deepEqual(h.lookups, [vid("a"), vid("b")]);
  assert.deepEqual(run(h, root()), ["b"]);
  await h.runTimers();
  assert.equal(h.lookups.length, 2, "each video is looked up once");
  assert.deepEqual(run(setup(["CloudKid"], { storage: h.storage }), root()), ["b"], "kept for the next start");
});

test("a private video is not looked up again, one after a network error is", async () => {
  const h = setup(["X"], { uploaders: { [vid("a")]: new Error("HTTP 401 for x"), [vid("b")]: new Error("network error for x") } });
  for (let i = 0; i < 2; i++) {
    run(h, page("FEsubscriptions", shelf(tile("a", "A"), tile("b", "B"))));
    await h.runTimers();
  }
  assert.deepEqual(h.lookups, [vid("a"), vid("b"), vid("b")]);
});

test("a long feed is looked up in part, and the store stays bounded", async () => {
  const old = {};
  for (let i = 0; i < 800; i++) old[vid("o" + i)] = "Old";
  const many = Array.from({ length: 60 }, (_, i) => tile("n" + i, "N" + i));
  const uploaders = {};
  many.forEach((m) => { uploaders[m.tileRenderer.contentId] = "New"; });
  const h = setup(["X"], { uploaders, storage: { "axotube:video-uploaders:v1": JSON.stringify(old) } });
  run(h, page("FEsubscriptions", shelf(...many)));
  await h.runTimers();
  for (let i = 0; i < 100; i++) await settle();
  assert.equal(h.lookups.length, 40);
  const stored = Object.keys(JSON.parse(h.storage["axotube:video-uploaders:v1"]));
  assert.equal(stored.length, 800);
  assert.ok(stored.includes(vid("n39")) && !stored.includes(vid("o0")), "the oldest go first");
});

test("destroy stops the filter and the waiting lookups", async () => {
  const h = setup(["X"]);
  run(h, page("FEsubscriptions", shelf(tile("a", "Y"))));
  h.ctx.destroy();
  await h.runTimers();
  assert.equal(h.lookups.length, 0);
  assert.deepEqual(run(h, page("FEsubscriptions", shelf(tile("a", "X")))), ["a"]);
});

const names = (node) => Array.from(node.options, (row) => row.name || row.text);
const openList = async (h) => {
  const node = h.ctx.node();
  let shown = 0;
  node.refresh(() => { shown++; });
  for (let i = 0; i < 60; i++) await settle();
  return { node, shown };
};

// As on a real TV: a channel tab opens the Subscriptions page, with the channel in its params.
const tab = (title, params) => ({ tabRenderer: { title, endpoint: { browseEndpoint: { browseId: "FEsubscriptions", params } } } });
const GNU = "igMaChhVQ01BbWhPdmJjSmFNOXdXSTZNWmJjdUE%3D";
const COLIN = "igMaChhVQ2RtY0F3YmRpWFFXczlkNFFkNEt6RHc%3D";

test("the channel list is the channel tabs, without the channels that only share a video", async () => {
  const h = setup(["Gone"], {
    storage: { "axotube:video-uploaders:v1": JSON.stringify({ [vid("old")]: "Not subscribed" }) },
    uploaders: { [vid("a")]: "Guest" },
    feed: () => page("FEsubscriptions",
      tab("All"), tab("Sorted", "not base64"), tab("Verspieltes Gnu", GNU), { tabRenderer: { title: "A–Z", unselectable: true } },
      tab("colinfurze", COLIN), tab("Verspieltes Gnu", GNU),
      shelf(tile("a", "Verspieltes Gnu and 2 more")), { x: { nextContinuationData: { continuation: "T1" } } }),
  });
  assert.deepEqual(names((await openList(h)).node), ["Gone", "colinfurze", "Verspieltes Gnu"]);
  assert.equal(h.requests.length, 1, "no further pages");
  assert.equal(h.lookups.length, 0, "no uploader lookups");
});

test("a channel stored under its original name is not listed again under the translated one", async () => {
  const h = setup(["CloudKid"], { feed: () => page("FEsubscriptions", tab("Cloud Kid", GNU), tab("colinfurze", COLIN)) });
  assert.deepEqual(names((await openList(h)).node), ["CloudKid", "colinfurze"]);
});

test("without channel tabs the list reads the unfiltered feed, page by page", async () => {
  const h = setup(["Zed", "gone"], {
    uploaders: { [vid("a")]: "Zed", [vid("b")]: "beta", [vid("c")]: "Alpha" },
    feed: (payload) => payload.browseId
      ? page("FEsubscriptions", tab("All"), shelf(tile("a", "Zed"), tile("b", "Artist")), { x: { nextContinuationData: { continuation: "T1" } } })
      : { continuationContents: { gridContinuation: { items: [lockup("c", "Alpha")], continuations: [{ nextContinuationData: { continuation: "T1" } }] } } },
  });
  // Another filter that empties the page, like hiding watched videos.
  h.ctx.registerNodeVisitor("tileRenderer", () => h.ctx.REMOVE_NODE, { priority: 1 });
  assert.deepEqual(names(h.ctx.node()), ["Zed", "gone", "settings.browsing.subscriptionChannels.loading"]);
  const { node, shown } = await openList(h);
  assert.equal(shown, 1);
  assert.equal(JSON.stringify(h.requests), '[{"browseId":"FEsubscriptions"},{"continuation":"T1"}]');
  assert.deepEqual(names(node), ["gone", "Zed", "Alpha", "beta"], "left-out channels first, no artists");

  h.config.subscriptionHiddenChannels = ["gone"];
  assert.deepEqual(names(h.ctx.node()), ["gone", "Zed", "Alpha", "beta"], "unchecking moves no row");
  await openList(h);
  assert.equal(h.requests.length, 2, "opening it again soon does not fetch again");
});

test("the channel list loads when YouTube wraps its request client", async () => {
  const tab = { tabRenderer: { title: "Tabbed", endpoint: { browseEndpoint: { browseId: "UCabcdefghijklmnop" } } } };
  const h = setup([], { wrapClient: true, feed: () => page("FEsubscriptions", tab) });
  assert.deepEqual(names((await openList(h)).node), ["Tabbed"]);
});

test("without the feed the list still offers what is known, and tries again next time", async () => {
  const h = setup([], { feed: () => null });
  assert.deepEqual(names((await openList(h)).node), ["settings.browsing.subscriptionChannels.empty"]);
  h.config.subscriptionHiddenChannels = ["X"];
  assert.deepEqual(names((await openList(h)).node), ["X"]);
  assert.equal(h.requests.length, 2);
  assert.deepEqual(names((await openList(setup(["X"]))).node), ["X"], "no client yet");
});

test("the phone page gets the same list, or null when the page could not be read", async () => {
  const h = setup(["Gone"], { feed: () => page("FEsubscriptions", tab("colinfurze", COLIN)) });
  assert.deepEqual(Array.from(await h.ctx.list()), ["Gone", "colinfurze"]);
  assert.deepEqual(names(h.ctx.node()), ["Gone", "colinfurze"], "the TV screen has it too");
  await h.ctx.list();
  assert.equal(h.requests.length, 1);
  assert.equal(await setup(["Gone"], { feed: () => null }).ctx.list(), null);
});

test("the runtime bridge hands the settings chunk every filter function it uses", () => {
  const source = fs.readFileSync(path.join(ROOT, "mods/ui/settings/subscriptionChannels.js"), "utf8");
  const bridge = fs.readFileSync(path.join(ROOT, "mods/core/runtimeBridge.js"), "utf8");
  const used = source.match(/import \{([^}]*)\} from "\.\.\/\.\.\/features\/subscriptionFilter\.js"/)[1].match(/\w+/g);
  for (const name of used) assert.ok(bridge.includes(`${name}: ${name},`), `${name} is on the bridge`);
});

test("R3 subscriptionChannels: concurrent unrelated /browse or watch responses do not hijack fetchFeed and exact object matches", async () => {
  const h = setup([], {
    feed: (payload) => {
      // Unrelated concurrent responses pass through the response pipeline BEFORE & AFTER the target response
      h.ctx.parse(page("FEwhat_to_watch", tab("HomeTab", GNU)));
      h.ctx.parse({ contents: { singleColumnWatchNextResults: { pivot: shelf(tile("w", "WatchChan")) } } });
      if (payload.browseId) {
        h.ctx.parse({ continuationContents: { gridContinuation: { items: [tile("c1", "WrongCont")] } } });
        const realObj = h.ctx.parse(page("FEsubscriptions", tab("RealSubChan", COLIN)));
        // Another FEsubscriptions response also enters pipeline -> WeakMap exact-object match must still pick realObj
        h.ctx.parse(page("FEsubscriptions", tab("OtherSubChan", GNU)));
        return realObj;
      }
      return null;
    },
  });
  // Override client.fetch so it returns the exact parsed object instead of re-parsing
  const client = {
    fetch: ({ payload }) => ({
      subscribe: (done) => {
        h.requests.push(payload);
        h.ctx.parse(page("FEwhat_to_watch", tab("HomeTab", GNU)));
        h.ctx.parse({ contents: { singleColumnWatchNextResults: { pivot: shelf(tile("w", "WatchChan")) } } });
        const realObj = h.ctx.parse(page("FEsubscriptions", tab("RealSubChan", COLIN)));
        h.ctx.parse(page("FEsubscriptions", tab("OtherSubChan", GNU)));
        done(realObj);
      },
    }),
  };
  h.ctx.window = { _yttv: { a: 1, b: { mappings: new Map([["KabukiInnerTubeClient", client]]) } } };
  const list = await h.ctx.list();
  assert.deepEqual(Array.from(list), ["RealSubChan"]);
});

test("R3 subscriptionFilter: slow continuation from previous non-Subscriptions page is rejected after hash changes to FEsubscriptions", () => {
  const h = setup(["X"], { hash: "#/browse?c=FEwhat_to_watch" });
  const more = () => ({ continuationContents: { gridContinuation: { items: [tile("a", "X"), tile("b", "Y")] } } });

  // User was on Home (FEwhat_to_watch)
  assert.deepEqual(run(h, page("FEwhat_to_watch", shelf(tile("h1", "X")))), ["h1"]);

  // User navigates to Subscriptions, but a slow continuation from Home arrives BEFORE FEsubscriptions loads
  h.ctx.location.hash = SUBS;
  assert.deepEqual(run(h, more()), ["a", "b"], "slow continuation before FEsubscriptions response must NOT be filtered");

  // Now the real FEsubscriptions page arrives -> subsequent continuations ARE filtered
  assert.deepEqual(run(h, page("FEsubscriptions", shelf(tile("s1", "X"), tile("s2", "Y")))), ["s2"]);
  assert.deepEqual(run(h, more()), ["b"]);

  // User leaves to FEhistory and returns to FEsubscriptions -> slow FEhistory continuation is rejected again
  h.ctx.location.hash = "#/browse?c=FEhistory";
  assert.deepEqual(run(h, page("FEhistory", shelf(tile("hi1", "X")))), ["hi1"]);
  h.ctx.location.hash = SUBS;
  assert.deepEqual(run(h, more()), ["a", "b"], "slow continuation after leaving and returning must wait for FEsubscriptions");
});
