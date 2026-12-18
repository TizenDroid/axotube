"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const acorn = require(path.join(ROOT, "mods", "node_modules", "acorn"));
const { blankSyntax } = require("./support/module-source.cjs");
const chrome47 = require("./support/chrome47.cjs");

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function loadPipelineContext(extra) {
  const ctx = chrome47.createContext(
    Object.assign(
      {
        configRead: () => true,
        setPipelineMetricsState: () => {},
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        performance: { now: () => Date.now() },
      },
      extra || {},
    ),
  );
  vm.runInContext(blankSyntax(read("mods/shared/scheduler.js")), ctx, { filename: "scheduler.js" });
  vm.runInContext(blankSyntax(read("mods/shared/responsePipeline.js")), ctx, {
    filename: "responsePipeline.js",
  });
  return ctx;
}

test("Wave 5: single-pass walkJsonTree and registerResponseVisitor visit each node once, handle deep/cyclic trees, and preserve transforms", () => {
  const ctx = loadPipelineContext();
  ctx.bump = () => {};
  ctx.hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  ctx.textMayHaveAds = () => true;

  vm.runInContext(blankSyntax(read("mods/features/ads/player.js")), ctx, { filename: "player.js" });
  vm.runInContext(blankSyntax(read("mods/features/avatarQuality.js")), ctx, {
    filename: "avatarQuality.js",
  });
  vm.runInContext(blankSyntax(read("mods/features/continuationPrefetch.js")), ctx, {
    filename: "continuationPrefetch.js",
  });

  // 1. Multiple visitors visit every node ONCE in a single pass
  let v1Visits = 0;
  let v2Visits = 0;
  const payload = {
    attestation: { challenge: "abc" },
    playerResponse: { adBreakHeartbeatParams: "hb1" },
    contents: {
      tvBrowseRenderer: {
        items: [
          {
            tileRenderer: {
              avatar: { url: "https://yt3.ggpht.com/chan=s48-c-k", width: 48, height: 48 },
            },
          },
          { adSlotRenderer: { id: "ad1" } },
          { continuationCommand: { token: "CONT_TOKEN_42" } },
        ],
      },
    },
  };

  ctx.registerResponseVisitor(
    ["adSlotRenderer"],
    () => {
      v1Visits++;
      return ctx.REMOVE_NODE;
    },
    { name: "testAdStrip", priority: 10 },
  );
  ctx.registerResponseVisitor(
    () => {
      v2Visits++;
    },
    { name: "testWildcard", priority: 20 },
  );
  ctx.initPlayerTrackingVisitor();
  ctx.initAvatarQuality();

  ctx.runSinglePassVisitors(payload, { endpoint: "browse", text: JSON.stringify(payload) });

  const metrics = ctx.getPipelineMetrics();
  assert.equal(metrics.passCount, 1, "tree walked in a single pass");
  assert.equal(v1Visits, 1, "adSlotRenderer visitor fired once");
  assert.ok(v2Visits > 0 && v2Visits <= metrics.lastNodesVisited, "wildcard visited each object node once");
  assert.deepEqual(payload.attestation, { challenge: "abc" }, "top-level attestation preserved for PO-token/bot checks");
  assert.equal(payload.playerResponse.adBreakHeartbeatParams, undefined, "nested adBreakHeartbeatParams stripped");
  assert.equal(
    payload.contents.tvBrowseRenderer.items.length,
    2,
    "adSlotRenderer wrapper pruned from items array",
  );
  assert.equal(
    payload.contents.tvBrowseRenderer.items[0].tileRenderer.avatar.url,
    "https://yt3.ggpht.com/chan=s176-c-k",
    "avatar URL upgraded to 176px in the same pass",
  );

  // 2. Direct-call walkJsonTree works on cyclic and deeply nested trees without stack overflow
  const deep = { leaf: true };
  let cur = deep;
  for (let i = 0; i < 120; i++) {
    cur.next = { level: i };
    cur = cur.next;
  }
  cur.cycle = deep;
  let deepStats = null;
  ctx.walkJsonTree(deep, [() => {}], {
    onStats: (s) => {
      deepStats = s;
    },
  });
  assert.ok(deepStats && deepStats.nodesVisited > 0 && deepStats.nodesVisited <= 65, "depth and cycle guarded");

  // 3. Continuation token extraction via walkJsonTree
  const extracted = ctx.extractContinuationTokenFromTree(payload);
  assert.equal(extracted, "CONT_TOKEN_42");
});

test("Wave 5: eventBus consolidates hashchange, visibilitychange, and keydown listeners and unsubscribes cleanly", () => {
  const winListeners = {};
  const docListeners = {};
  const makeTarget = (map) => ({
    addEventListener(type, fn) {
      if (!map[type]) map[type] = [];
      map[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!map[type]) return;
      const idx = map[type].indexOf(fn);
      if (idx !== -1) map[type].splice(idx, 1);
    },
    dispatch(type, ev) {
      for (const fn of (map[type] || []).slice()) fn(ev || {});
    },
    count(type) {
      return (map[type] || []).length;
    },
  });

  const win = makeTarget(winListeners);
  const doc = makeTarget(docListeners);
  win.document = doc;

  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    isTextInputActive: () => false,
    reportNonFatal: () => {},
  });
  vm.runInContext(blankSyntax(read("mods/shared/keyDispatcher.js")), ctx, { filename: "keyDispatcher.js" });
  vm.runInContext(blankSyntax(read("mods/shared/eventBus.js")), ctx, { filename: "eventBus.js" });

  let r1 = 0;
  let r2 = 0;
  let v1 = 0;
  let v2 = 0;
  let k1 = 0;
  let k2 = 0;

  const ur1 = ctx.subscribeRoute(() => r1++);
  const ur2 = ctx.subscribeRoute(() => r2++);
  const uv1 = ctx.subscribeVisibility(() => v1++);
  const uv2 = ctx.subscribeVisibility(() => v2++);
  const uk1 = ctx.subscribeKey(() => { k1++; return false; }, { id: "k1", priority: 20 });
  const uk2 = ctx.subscribeKey(() => { k2++; return false; }, { id: "k2", priority: 30 });

  assert.equal(win.count("hashchange"), 1, "multiple route subscribers share 1 hashchange listener");
  assert.equal(doc.count("visibilitychange"), 1, "multiple visibility subscribers share 1 visibilitychange listener");
  assert.equal(win.count("keydown"), 1, "multiple key subscribers share 1 keydown listener");

  win.dispatch("hashchange");
  doc.dispatch("visibilitychange");
  win.dispatch("keydown", { keyCode: 13, isTrusted: true });

  assert.equal(r1, 1);
  assert.equal(r2, 1);
  assert.equal(v1, 1);
  assert.equal(v2, 1);
  assert.equal(k1, 1);
  assert.equal(k2, 1);

  ur1();
  ur2();
  ur2(); // idempotent
  uv1();
  uv2();
  uk1();
  uk2();

  assert.equal(win.count("hashchange"), 0, "hashchange listener detached at 0 subscribers");
  assert.equal(doc.count("visibilitychange"), 0, "visibilitychange listener detached at 0 subscribers");
  assert.equal(win.count("keydown"), 0, "keydown listener detached at 0 subscribers");

  // Source-level audit: zero raw hashchange/visibilitychange addEventListener outside eventBus.js
  function walkFiles(dir, out) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === "node_modules") continue;
        walkFiles(full, out);
      } else if (ent.name.endsWith(".js")) {
        out.push(path.relative(ROOT, full).replace(/\\/g, "/"));
      }
    }
  }
  const modFiles = [];
  walkFiles(path.join(ROOT, "mods"), modFiles);
  const hashOffenders = [];
  const visOffenders = [];
  for (const rel of modFiles) {
    if (rel === "mods/shared/eventBus.js") continue;
    const src = read(rel);
    if (/addEventListener\([^)]*["']hashchange["']/.test(src)) hashOffenders.push(rel);
    if (rel !== "mods/early.js" && /addEventListener\([^)]*["']visibilitychange["']/.test(src)) visOffenders.push(rel);
  }
  assert.deepEqual(hashOffenders, [], "No raw hashchange listeners outside eventBus.js");
  assert.deepEqual(visOffenders, [], "No raw visibilitychange listeners outside eventBus.js");
});

test("Wave 5: scheduleTimeout fires, auto-cleans, cancels idempotently, and clears on resetScheduler()", () => {
  let nextId = 1;
  const timers = new Map();
  let cleared = 0;

  const ctx = chrome47.createContext({
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      if (timers.delete(id)) cleared++;
    },
    setInterval: () => 1,
    clearInterval: () => {},
  });
  vm.runInContext(blankSyntax(read("mods/shared/scheduler.js")), ctx, { filename: "scheduler.js" });

  let firedA = 0;
  let firedB = 0;
  let firedC = 0;

  const cancelA = ctx.scheduleTimeout(() => firedA++, 100);
  const cancelB = ctx.scheduleTimeout(() => firedB++, 200);
  ctx.scheduleTimeout(() => firedC++, 300);

  assert.equal(ctx.getActiveTimeoutCount(), 3, "tracks 3 pending timeouts");

  // Cancel B idempotently
  cancelB();
  cancelB();
  assert.equal(ctx.getActiveTimeoutCount(), 2);
  assert.equal(cleared, 1);

  // Fire A -> auto-removes from active list
  const firstEntry = timers.values().next().value;
  firstEntry.fn();
  assert.equal(firedA, 1);
  assert.equal(ctx.getActiveTimeoutCount(), 1, "completed timeout auto-removed");
  cancelA(); // idempotent after fire

  // resetScheduler() cancels all remaining pending timeouts
  ctx.resetScheduler();
  assert.equal(ctx.getActiveTimeoutCount(), 0, "resetScheduler clears remaining pending timeouts");
  assert.equal(firedB, 0);
  assert.equal(firedC, 0);
});

test("Wave 5: eventBus.js, scheduler.js, and responsePipeline.js are strict ES5 with zero em-dashes and version is >= 1.60.0", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  const parts = pkg.version.split(".").map(Number);
  assert.ok(parts[0] > 1 || (parts[0] === 1 && parts[1] >= 60), "version must be >= 1.60.0");

  for (const rel of [
    "mods/shared/eventBus.js",
    "mods/shared/scheduler.js",
    "mods/shared/responsePipeline.js",
    "mods/features/ads/player.js",
    "mods/features/avatarQuality.js",
    "mods/features/continuationPrefetch.js",
  ]) {
    const src = read(rel);
    assert.equal(src.includes("\u2014"), false, rel + " must not contain em-dashes");
    acorn.parse(blankSyntax(src), { ecmaVersion: 5, sourceType: "script" });
  }
});

test("walkJsonTree: visits shared non-cyclic references (DAGs) while guarding true cycles", () => {
  const ctx = loadPipelineContext();
  const shared = { leaf: { tag: "shared-node" } };
  const dag = { branchA: shared, branchB: shared };
  const visitedPaths = [];
  ctx.walkJsonTree(dag, [
    {
      types: ["leaf"],
      needsPath: true,
      fn: function (_node, c) {
        visitedPaths.push(c.path);
      },
    },
  ]);
  assert.deepEqual(visitedPaths, ["branchA.leaf", "branchB.leaf"]);

  // True cycle must terminate cleanly without infinite recursion
  const cyclic = { name: "root", child: { name: "inner" } };
  cyclic.child.back = cyclic;
  let hits = 0;
  ctx.walkJsonTree(cyclic, [
    {
      types: ["*"],
      fn: function () {
        hits++;
      },
    },
  ]);
  assert.equal(hits, 2);
});

test("walkJsonTree: handles in-place array splice, key delete, and property replace safely", () => {
  const ctx = loadPipelineContext();

  // 1. In-place array splice must not skip the shifted-in next sibling
  const arrTree = {
    items: [
      { id: 1, drop: true },
      { id: 2, drop: false },
      { id: 3, drop: true },
      { id: 4, drop: false },
    ],
  };
  const seenIds = [];
  ctx.walkJsonTree(arrTree, [
    {
      types: ["*"],
      fn: function (node, c) {
        if (typeof node.id === "number") {
          seenIds.push(node.id);
          if (node.drop && Array.isArray(c.parent)) {
            c.parent.splice(c.key, 1);
          }
        }
      },
    },
  ]);
  assert.deepEqual(seenIds, [1, 2, 3, 4]);
  assert.deepEqual(arrTree.items.map((x) => x.id), [2, 4]);

  // 2. In-place key delete skips descending into deleted child; in-place replace traverses new child
  const objTree = {
    deleteMe: { nested: { marker: "stale" } },
    replaceMe: { nested: { marker: "old" } },
  };
  const markers = [];
  ctx.walkJsonTree(objTree, [
    {
      types: ["deleteMe"],
      fn: function (_node, c) {
        delete c.parent[c.key];
      },
    },
    {
      types: ["replaceMe"],
      fn: function (_node, c) {
        c.parent[c.key] = { nested: { marker: "fresh" } };
      },
    },
    {
      types: ["nested"],
      fn: function (node) {
        markers.push(node.marker);
      },
    },
  ]);
  assert.equal("deleteMe" in objTree, false);
  assert.deepEqual(markers, ["fresh"]);
});

test("walkJsonTree: visitor registering both named type and wildcard runs once per node", () => {
  const ctx = loadPipelineContext();
  const calls = [];
  ctx.walkJsonTree(
    { playerResponse: { attestation: { token: "x" } } },
    [
      {
        types: ["playerResponse", "*"],
        fn: function (_node, c) {
          calls.push(c.key);
        },
      },
    ]
  );
  assert.deepEqual(calls, ["", "playerResponse", "attestation"]);
});

test("adblock: filterYoutubeResponse skips stripPlayerTracking when playerTrackingVisitor is registered", () => {
  const src = read("mods/features/adblock.js");
  assert.equal(
    src.includes("if (!playerTrackingHandledByVisitor && scanAds && flags.blockPlayerTracking)"),
    true,
    "filterYoutubeResponse must guard stripPlayerTracking with !playerTrackingHandledByVisitor"
  );
  assert.equal(
    src.includes("playerTrackingHandledByVisitor = !!initPlayerTrackingVisitor();"),
    true,
    "initAdblock must track playerTrackingVisitor registration"
  );
  assert.equal(
    src.includes("boundedAdSearch(r, { player: !playerTrackingHandledByVisitor && flags.blockPlayerTracking })"),
    true,
    "boundedAdSearch must not preempt playerTrackingVisitor"
  );
});

test("runtimeBridge exposes every window.__AXOTUBE_RUNTIME__ property referenced by rollup.config.js", () => {
  const rollupSrc = read("mods/rollup.config.js");
  const bridgeSrc = read("mods/core/runtimeBridge.js");
  const startIdx = rollupSrc.indexOf("function runtimeBridgePlugin(");
  const endIdx = rollupSrc.indexOf("return {", startIdx);
  const bridgeBlock = rollupSrc.slice(startIdx, endIdx);
  const refs = new Set();
  const reDot = /__AXOTUBE_RUNTIME__\.([A-Za-z0-9_$]+)/g;
  const reR = /\br\.([A-Za-z0-9_$]+)/g;
  let m;
  while ((m = reDot.exec(bridgeBlock)) !== null) refs.add(m[1]);
  while ((m = reR.exec(bridgeBlock)) !== null) refs.add(m[1]);
  assert.ok(refs.size >= 70, "expected >= 70 bridged runtime references, got " + refs.size);
  for (const prop of refs) {
    const propRe = new RegExp("\\b" + prop + "\\s*:");
    assert.ok(propRe.test(bridgeSrc), "runtimeBridge.js is missing bridged property: " + prop);
  }
  assert.equal(
    rollupSrc.includes("{MODAL:10,AUDIO_MODE:20,OVERLAY_UI:30,SHORTCUTS:40}"),
    false,
    "rollup.config.js KEY_PRIORITIES fallback must stay synced with keyDispatcher.js"
  );
});

test("bootLoader, moreSubtitles, and webConfig cancel pending scheduleTimeout handles on teardown", () => {
  const bootSrc = read("mods/ui/bootLoader.js");
  assert.equal(bootSrc.includes("hardCapTimer.unref"), false, "bootLoader must not call .unref() on scheduleTimeout cancel fn");
  assert.equal(bootSrc.includes('if (typeof hardCapTimer === "function")'), true, "bootLoader release() must cancel hardCapTimer");
  assert.equal(bootSrc.includes("clearGrabTimers()"), true, "bootLoader must cancel grabTimers on grab/release");

  const subSrc = read("mods/features/moreSubtitles.js");
  assert.equal(subSrc.includes("subtitlePollCancel = scheduleTimeout("), true, "moreSubtitles must store retry cancel handle");
  assert.equal(subSrc.includes("subtitlePollCancel();"), true, "destroyMoreSubtitles must cancel pending retry timer");

  const wcSrc = read("mods/features/webConfig.js");
  assert.equal(wcSrc.includes("pairingCodeTimer = scheduleTimeout("), true, "webConfig must store pairing code cancel handle");
  assert.equal(wcSrc.includes("pairingCodeTimer();"), true, "destroyWebConfig must cancel pending pairing code timer");
});
