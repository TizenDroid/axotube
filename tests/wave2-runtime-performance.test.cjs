"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const acorn = require(path.join(__dirname, "..", "mods", "node_modules", "acorn"));
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");

function stripEsm(src) {
  return src
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
}

function walkJsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJsFiles(full, out);
    else if (entry.isFile() && entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

test("Wave 2: domBus.js and scheduler.js are strictly Acorn ES5-valid", () => {
  for (const rel of ["mods/shared/domBus.js", "mods/shared/scheduler.js"]) {
    const src = stripEsm(fs.readFileSync(path.join(ROOT, rel), "utf8"));
    assert.doesNotThrow(
      () => acorn.parse(src, { ecmaVersion: 5 }),
      `${rel} must parse cleanly as strict ES5`,
    );
  }
});

test("Wave 2: MutationObserver count across mods/ (excluding domBus.js and bootLoader.js) is 0", () => {
  const modsDir = path.join(ROOT, "mods");
  const files = walkJsFiles(modsDir);
  const offenders = [];

  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, "/");
    if (
      rel === "mods/shared/domBus.js" ||
      rel === "mods/ui/bootLoader.js" ||
      // Chrome 47 lacks MutationObserver; this file installs the polyfill itself.
      rel === "mods/shared/legacyPolyfills.js"
    ) continue;
    const src = fs.readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    if (/\bMutationObserver\b/.test(src)) {
      offenders.push(rel);
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `Expected 0 MutationObserver usages outside domBus.js and bootLoader.js, found: ${offenders.join(", ")}`,
  );
});

test("Wave 2: setInterval calls across mods/ are consolidated into scheduler.js", () => {
  const modsDir = path.join(ROOT, "mods");
  const files = walkJsFiles(modsDir);
  const offenders = [];

  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, "/");
    if (rel === "mods/shared/scheduler.js") continue;
    const src = fs.readFileSync(file, "utf8");
    // Match standalone setInterval( or window.setInterval( (excluding test-injection d.setInterval shim)
    if (/(?:^|[^\w.])(?:window\.)?setInterval\s*\(/m.test(src)) {
      offenders.push(rel);
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `Expected 0 direct setInterval() calls outside scheduler.js, found: ${offenders.join(", ")}`,
  );
});

test("Wave 2: language-names.js data is strictly isolated in lazy subtitles chunk and absent from main bundles", () => {
  const markerRe = /Afrikaans|Albanian|Amharic|Azerbaijani/;

  const subtitlesChunk = path.join(ROOT, "dist", "chunks", "subtitles.js");
  assert.ok(fs.existsSync(subtitlesChunk), "dist/chunks/subtitles.js must exist");
  assert.ok(
    markerRe.test(fs.readFileSync(subtitlesChunk, "utf8")),
    "dist/chunks/subtitles.js must contain language-names data",
  );

  const mainBundles = [
    "dist/userScript.js",
    "dist/userScript.legacy.js",
    "dist/userScript.modern.js",
    "dist/platforms/tizen/userScript.legacy.js",
    "dist/platforms/android/userScript.modern.js",
  ];

  for (const rel of mainBundles) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) continue;
    const content = fs.readFileSync(full, "utf8");
    assert.equal(
      markerRe.test(content),
      false,
      `${rel} must NOT contain language-names.js data`,
    );
  }
});

test("Wave 2: domBus.js batches bursts per frame, upgrades to body, filters bodyClass, and auto-disconnects at 0 subscribers", () => {
  const createdObservers = [];
  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.disconnected = false;
      this.target = null;
      this.opts = null;
      createdObservers.push(this);
    }
    observe(target, opts) {
      this.target = target;
      this.opts = opts;
      this.disconnected = false;
    }
    disconnect() {
      this.disconnected = true;
    }
    emit(records) {
      if (!this.disconnected) this.cb(records);
    }
  }

  const rafQueue = [];
  let nextRaf = 1;
  const docEl = { tagName: "HTML" };
  const bodyEl = { tagName: "BODY", className: "initial" };
  const doc = {
    documentElement: docEl,
    body: null,
    hidden: false,
  };

  const sandbox = {
    document: doc,
    MutationObserver: FakeMutationObserver,
    requestAnimationFrame: (fn) => {
      const id = nextRaf++;
      rafQueue.push({ id, fn });
      return id;
    },
    cancelAnimationFrame: (id) => {
      const idx = rafQueue.findIndex((x) => x.id === id);
      if (idx !== -1) rafQueue.splice(idx, 1);
    },
    setTimeout,
    clearTimeout,
    module: { exports: {} },
  };

  const src = stripEsm(fs.readFileSync(path.join(ROOT, "mods/shared/domBus.js"), "utf8"));
  vm.runInNewContext(
    src +
      "\nmodule.exports = { subscribeDom, subscribeBodyClass, subscribeElement, getDomBusStats, resetDomBus };",
    sandbox,
  );
  const bus = sandbox.module.exports;

  const domCalls = [];
  const classCalls = [];
  const u1 = bus.subscribeDom((muts) => domCalls.push(muts.length));
  const u2 = bus.subscribeBodyClass((next, prev) => classCalls.push([prev, next]));

  // Starts on documentElement while body is null, using ONE shared observer.
  assert.equal(createdObservers.length, 1);
  assert.equal(createdObservers[0].target, docEl);
  assert.equal(bus.getDomBusStats().rootObservers, 1);
  assert.equal(bus.getDomBusStats().rootSubscribers, 2);

  // Mount body and emit a burst of 3 mutation batches in one frame.
  doc.body = bodyEl;
  createdObservers[0].emit([{ type: "childList" }]);
  createdObservers[0].emit([{ type: "childList" }, { type: "childList" }]);
  createdObservers[0].emit([{ type: "attributes", attributeName: "class" }]);
  assert.equal(domCalls.length, 0, "mutations must be batched until rAF flushes");
  assert.equal(rafQueue.length, 1, "only one rAF scheduled for burst");

  // Flush frame: dom subscriber fires once with all 4 records; observer upgrades to body;
  // bodyClass fires because className went from "" (when body was null) to "initial".
  rafQueue.shift().fn();
  assert.deepEqual(domCalls, [4]);
  assert.deepEqual(classCalls, [["", "initial"]]);
  assert.equal(createdObservers[createdObservers.length - 1].target, bodyEl);
  assert.equal(createdObservers[0].disconnected, true);

  // Emit mutation without body.className change -> bodyClass must NOT fire again.
  const activeRootObs = createdObservers[createdObservers.length - 1];
  activeRootObs.emit([{ type: "childList" }]);
  rafQueue.shift().fn();
  assert.deepEqual(domCalls, [4, 1]);
  assert.equal(classCalls.length, 1, "subscribeBodyClass must ignore unchanged className");

  // Element-scoped subscription (e.g. remainingTime label)
  const labelEl = { tagName: "SPAN", ownerDocument: doc };
  let labelFires = 0;
  const uEl = bus.subscribeElement(
    labelEl,
    () => {
      labelFires++;
    },
    { characterData: true, childList: true, subtree: true },
  );
  assert.equal(bus.getDomBusStats().elementObservers, 1);
  const elObs = createdObservers[createdObservers.length - 1];
  assert.equal(elObs.target, labelEl);
  elObs.emit([{ type: "characterData" }]);
  elObs.emit([{ type: "characterData" }]);
  rafQueue.shift().fn();
  assert.equal(labelFires, 1, "element bursts batched to 1 per frame");

  // Unsubscribing element observer auto-disconnects it.
  uEl();
  assert.equal(elObs.disconnected, true);
  assert.equal(bus.getDomBusStats().elementObservers, 0);

  // Unsubscribing all root subscribers auto-disconnects root observer.
  u1();
  assert.equal(activeRootObs.disconnected, false, "still 1 root subscriber active");
  u2();
  assert.equal(activeRootObs.disconnected, true, "root observer auto-disconnected at 0 subscribers");
  assert.equal(bus.getDomBusStats().rootObservers, 0);
  bus.resetDomBus();
});

test("Wave 2: scheduler.js consolidates tasks onto one heartbeat, respects document.hidden, and auto-stops at 0 tasks", () => {
  const intervals = new Map();
  let nextId = 1;
  let now = 1000;
  const doc = { hidden: false };

  const sandbox = {
    document: doc,
    Date: { now: () => now },
    setInterval: (fn, ms) => {
      const id = nextId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval: (id) => {
      intervals.delete(id);
    },
    module: { exports: {} },
  };

  const src = stripEsm(fs.readFileSync(path.join(ROOT, "mods/shared/scheduler.js"), "utf8"));
  vm.runInNewContext(
    src + "\nmodule.exports = { scheduleInterval, getActiveTaskCount, resetScheduler };",
    sandbox,
  );
  const sched = sandbox.module.exports;

  let fastHits = 0;
  let slowHits = 0;
  let hiddenHits = 0;

  const uFast = sched.scheduleInterval(1000, () => fastHits++);
  const uSlow = sched.scheduleInterval(3000, () => slowHits++);
  const uHidden = sched.scheduleInterval(1000, () => hiddenHits++, { runWhenHidden: true });

  assert.equal(intervals.size, 1, "only ONE setInterval heartbeat should be active");
  assert.equal(Array.from(intervals.values())[0].ms, 1000);
  assert.equal(sched.getActiveTaskCount(), 3);

  const tick = () => {
    const entry = Array.from(intervals.values())[0];
    now += entry.ms;
    entry.fn();
  };

  tick(); // t+1000
  assert.equal(fastHits, 1);
  assert.equal(slowHits, 0);
  assert.equal(hiddenHits, 1);

  // When hidden, default tasks skip while runWhenHidden: true still executes.
  doc.hidden = true;
  tick(); // t+2000
  assert.equal(fastHits, 1, "default task skips while document.hidden is true");
  assert.equal(hiddenHits, 2, "runWhenHidden task still fires when hidden");

  doc.hidden = false;
  tick(); // t+3000
  assert.equal(fastHits, 2);
  assert.equal(slowHits, 1);
  assert.equal(hiddenHits, 3);

  // Removing 1000ms tasks relaxes heartbeat to 3000ms.
  uFast();
  uHidden();
  assert.equal(intervals.size, 1);
  assert.equal(Array.from(intervals.values())[0].ms, 3000);

  // Removing final task auto-stops underlying setInterval.
  uSlow();
  assert.equal(intervals.size, 0, "heartbeat must auto-stop when 0 tasks remain");
  assert.equal(sched.getActiveTaskCount(), 0);
  sched.resetScheduler();
});

test("Wave 2 (Pass 2): every domBus/scheduler consumer in mods/ imports its helpers, and domBus/scheduler isolate throwing callbacks", () => {
  const syms = ["subscribeDom", "subscribeBodyClass", "subscribeElement", "scheduleInterval"];
  const files = walkJsFiles(path.join(ROOT, "mods"));
  const missing = [];
  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, "/");
    if (
      rel === "mods/shared/domBus.js" ||
      rel === "mods/shared/scheduler.js" ||
      rel === "mods/rollup.config.js"
    ) {
      continue;
    }
    const src = fs.readFileSync(file, "utf8");
    for (const s of syms) {
      if (new RegExp("\\b" + s + "\\b").test(src)) {
        if (!new RegExp("import\\s*\\{[^}]*\\b" + s + "\\b[^}]*\\}").test(src)) {
          missing.push(rel + ":" + s);
        }
      }
    }
  }
  assert.deepEqual(missing, [], "Missing domBus/scheduler imports: " + missing.join(", "));

  // Verify domBus isolates throwing callbacks
  const obsList = [];
  class FakeMO {
    constructor(cb) { this.cb = cb; obsList.push(this); }
    observe() {}
    disconnect() {}
    emit(m) { this.cb(m); }
  }
  const busBox = {
    document: { body: { className: "a" }, documentElement: {}, hidden: false },
    MutationObserver: FakeMO,
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame: () => {},
    setTimeout,
    clearTimeout,
    module: { exports: {} },
  };
  vm.runInNewContext(
    stripEsm(fs.readFileSync(path.join(ROOT, "mods/shared/domBus.js"), "utf8")) +
      "\nmodule.exports = { subscribeDom, subscribeBodyClass, resetDomBus };",
    busBox,
  );
  const bus = busBox.module.exports;
  let survivedDom = 0;
  let survivedCls = 0;
  bus.subscribeDom(() => { throw new Error("boom dom"); });
  bus.subscribeDom(() => { survivedDom++; });
  bus.subscribeBodyClass(() => { throw new Error("boom cls"); });
  bus.subscribeBodyClass(() => { survivedCls++; });
  busBox.document.body.className = "b";
  obsList[0].emit([{ type: "attributes", attributeName: "class" }]);
  assert.equal(survivedDom, 1, "domBus must isolate throwing subscribeDom callback");
  assert.equal(survivedCls, 1, "domBus must isolate throwing subscribeBodyClass callback");
  bus.resetDomBus();

  // Verify scheduler isolates throwing callbacks and does not burst stale ticks after hidden pause
  const ivs = new Map();
  let idSeq = 1;
  let now = 1000;
  const sDoc = { hidden: false };
  const sBox = {
    document: sDoc,
    Date: { now: () => now },
    setInterval: (fn, ms) => { const id = idSeq++; ivs.set(id, { fn, ms }); return id; },
    clearInterval: (id) => { ivs.delete(id); },
    module: { exports: {} },
  };
  vm.runInNewContext(
    stripEsm(fs.readFileSync(path.join(ROOT, "mods/shared/scheduler.js"), "utf8")) +
      "\nmodule.exports = { scheduleInterval, resetScheduler };",
    sBox,
  );
  const sched = sBox.module.exports;
  let goodTicks = 0;
  sched.scheduleInterval(1000, () => { throw new Error("boom sched"); });
  sched.scheduleInterval(1000, () => { goodTicks++; });
  const runTick = (advanceMs) => {
    now += advanceMs;
    Array.from(ivs.values())[0].fn();
  };
  runTick(1000);
  assert.equal(goodTicks, 1, "scheduler must isolate throwing callback");
  sDoc.hidden = true;
  runTick(60000);
  assert.equal(goodTicks, 1, "default task must not run while hidden");
  sDoc.hidden = false;
  runTick(1000);
  assert.equal(goodTicks, 2, "resuming after long hidden interval must fire once, not burst");
  sched.resetScheduler();
});
