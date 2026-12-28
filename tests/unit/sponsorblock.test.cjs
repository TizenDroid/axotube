"use strict";

// --- Merged from sponsorblock-bar-containment.test.cjs ---
{
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");
const { blankSyntax } = require("../support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..", "..");

function loadModule(relPath, extra) {
  const src = blankSyntax(fs.readFileSync(path.join(ROOT, relPath), "utf8"));
  const ctx = chrome47.createContext({
    console,
    setTimeout,
    clearTimeout,
    ...extra,
  });
  vm.runInContext(src, ctx, { filename: relPath });
  return ctx;
}

test("sponsorBlockBar mounts inside the thin inner visual track of ytlr-progress-bar", () => {
  function makeEl(tag, rect, children) {
    const el = {
      tagName: tag,
      id: "",
      className: "",
      style: {},
      children: children || [],
      childNodes: children || [],
      firstChild: (children && children[0]) || null,
      parentNode: null,
      getBoundingClientRect: () => rect,
      querySelector: () => null,
      setAttribute: (k, v) => {
        el["__" + k] = v;
      },
      removeAttribute: (k) => {
        delete el["__" + k];
      },
      appendChild: (child) => {
        child.parentNode = el;
        el.children.push(child);
        el.firstChild = el.children[0] || null;
        return child;
      },
      removeChild: (child) => {
        const idx = el.children.indexOf(child);
        if (idx !== -1) el.children.splice(idx, 1);
        child.parentNode = null;
        el.firstChild = el.children[0] || null;
        return child;
      },
    };
    return el;
  }

  const timestampsRow = makeEl("DIV", { width: 1109, height: 19 }, []);
  timestampsRow.querySelector = (sel) => (sel === "span" ? makeEl("SPAN", { width: 30, height: 19 }) : null);
  const visualTrack = makeEl("DIV", { width: 1109, height: 6 }, []);
  const pb = makeEl("YTLR-PROGRESS-BAR", { width: 1109, height: 65 }, [visualTrack, timestampsRow]);
  visualTrack.parentNode = pb;
  timestampsRow.parentNode = pb;

  const byId = {};
  const doc = {
    querySelector: (sel) => (sel === "ytlr-progress-bar" ? pb : null),
    querySelectorAll: (sel) => (sel === "ytlr-progress-bar" ? [pb] : []),
    getElementById: (id) => byId[id] || null,
    createElement: (tag) => makeEl(tag.toUpperCase(), { width: 1109, height: 6 }, []),
  };
  const origAppend = visualTrack.appendChild;
  visualTrack.appendChild = (child) => {
    if (child.id) byId[child.id] = child;
    return origAppend(child);
  };

  const mod = loadModule("mods/features/sponsorBlockBar.js", {
    PlayerController: null,
    YT_SELECTORS: { progressBar: ["ytlr-progress-bar"] },
    queryOne: (key, d) => (key === "progressBar" ? d.querySelector("ytlr-progress-bar") : null),
  });

  assert.equal(mod.findProgressBarContainer(doc), visualTrack);

  const overlay = mod.renderSponsorBlockOverlay([{ start: 10, end: 30, category: "sponsor" }], 100, doc);
  assert.ok(overlay);
  assert.equal(overlay.parentNode, visualTrack);
  assert.equal(overlay.style.zIndex, "3");
  assert.equal(overlay.style.borderRadius, "inherit");
  assert.equal(overlay.style.overflow, "hidden");
});

test("remainingTime findLabel falls back to ytlr-progress-bar timestamp span when ytlr-time-counter is empty", () => {
  const emptyCounter = { textContent: "" };
  const elapsedSpan = { textContent: "1:24" };
  const totalSpan = { textContent: "17:51" };
  const doc = {
    querySelector: (sel) => (sel === "ytlr-time-counter" ? emptyCounter : null),
    querySelectorAll: (sel) => (sel === "ytlr-progress-bar span" ? [elapsedSpan, totalSpan] : []),
  };
  const mod = loadModule("mods/features/remainingTime.js", {
    configRead: () => false,
    configChangeEmitter: { on: () => () => {} },
    getCurrentPlayer: () => null,
    PlayerController: null,
    getCurrentTime: () => 0,
    getDuration: () => 0,
    getPlaybackRate: () => 1,
    isAdPlaying: () => false,
    isPlayerLive: () => false,
    isWatchPageActive: () => false,
    subscribeDom: () => () => {},
    subscribeElement: () => () => {},
  });
  assert.equal(mod.findLabel(doc), elapsedSpan);
});
}

// --- Merged from sponsorblock-engine.test.cjs ---
{
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const { injectRuntimeBuses } = require("../support/runtime-buses.cjs");
// Drives the real mods/features/sponsorblock.js against a virtual clock and a
// simulated <video> that seeks asynchronously, the way a browser does.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const stripMod = (rel) =>
  fs
    .readFileSync(path.join(ROOT, rel), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
const SOURCE = [
  stripMod("mods/shared/ytSelectors.js"),
  stripMod("mods/features/sponsorblock/fetcher.js"),
  stripMod("mods/features/sponsorblock/skipper.js"),
  stripMod("mods/features/sponsorblock/hud.js"),
  stripMod("mods/shared/styleManager.js"),
  stripMod("mods/features/sponsorblock/controller.js"),
  stripMod("mods/core/runtimeState.js"),
  stripMod("mods/features/sponsorblock.js"),
].join("\n");

class Events {
  constructor() {
    this.handlers = new Map();
  }
  addEventListener(type, fn) {
    if (!fn) return;
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    const set = this.handlers.get(type);
    if (set) set.delete(fn);
  }
  emit(type, payload = {}) {
    for (const fn of Array.from(this.handlers.get(type) || [])) fn({ type, ...payload });
  }
}

const DEFAULT_CONFIG = {
  enableSponsorBlock: true,
  enableSponsorBlockSponsor: true,
  enableSponsorBlockIntro: true,
  enableSponsorBlockOutro: true,
  enableSponsorBlockInteraction: true,
  enableSponsorBlockSelfPromo: true,
  enableSponsorBlockPreview: true,
  enableSponsorBlockFiller: true,
  enableSponsorBlockMusicOfftopic: true,
  enableSponsorBlockHighlight: true,
  enableSponsorBlockToasts: true,
  sponsorBlockManualSkips: [],
};

const seg = (category, start, end, extra = {}) => ({
  UUID: `${category}-${start}-${end}`,
  category,
  segment: [start, end],
  actionType: "skip",
  votes: 5,
  videoDuration: 600,
  ...extra,
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

function makeWorld(opts = {}) {
  let clock = 0;
  let nextId = 1;
  const timers = new Map();
  const addTimer = (fn, delay, interval) => {
    const id = nextId++;
    timers.set(id, {
      fn,
      at: clock + Math.max(1, Number(delay) || 0),
      interval: interval || 0,
    });
    return id;
  };
  const runDue = () => {
    for (;;) {
      let best = null;
      for (const [id, timer] of timers) {
        if (timer.at <= clock && (!best || timer.at < best[1].at)) best = [id, timer];
      }
      if (!best) break;
      const [id, timer] = best;
      if (timer.interval) timer.at += timer.interval;
      else timers.delete(id);
      timer.fn();
    }
  };

  // The simulated <video>. A seek lands at once and reports `seeked` on the next
  // step, as a browser does. `snaps` makes the next seeks land elsewhere (keyframes).
  const video = new Events();
  let ct = opts.startAt || 0;
  let seeking = false;
  let seekDone = false;
  const seeks = [];
  const snaps = (opts.snaps || []).slice();
  Object.defineProperty(video, "currentTime", {
    get: () => ct,
    set: (target) => {
      seeks.push({ at: clock, to: target, from: ct });
      const grid = opts.keyframeEvery;
      const keyframe = grid ? Math.floor(target / grid) * grid : target;
      ct = snaps.length ? snaps.shift() : keyframe;
      seeking = true;
      seekDone = true;
    },
  });
  Object.defineProperty(video, "seeking", { get: () => seeking });
  video.duration = opts.duration === undefined ? 600 : opts.duration;
  video.paused = false;
  video.playbackRate = opts.rate || 1;
  video.readyState = 4;
  let lastTimeupdate = 0;

  const win = new Events();
  win.location = { hash: opts.hash || "#/watch?v=vid1" };
  const doc = new Events();
  doc.readyState = "complete";
  // Counts the writes to the bar's rules, so a test can see when the bar is rebuilt.
  let cssText = "";
  const styleEl = {
    id: "",
    writes: 0,
    get textContent() {
      return cssText;
    },
    set textContent(value) {
      styleEl.writes += 1;
      cssText = value;
    },
  };
  doc.getElementById = (id) => (id === styleEl.id ? styleEl : null);
  doc.createElement = () => styleEl;
  doc.head = { appendChild() {} };
  doc.querySelector = (selector) => (selector === "video" ? video : null);
  // Chapter pieces of the bar, when a test gives some (the bar is drawn in each piece).
  doc.querySelectorAll = (selector) =>
    opts.chapterPieces && (selector.indexOf("chapter-") !== -1 || selector.indexOf("ytlr-multi-markers-player-bar-renderer") !== -1) ? opts.chapterPieces : [];

  const config = { ...DEFAULT_CONFIG, ...(opts.config || {}) };
  const configEmitter = new Events();
  const toasts = [];
  const getJsonCalls = [];
  const aborted = [];
  const watchers = [];
  const defaultApi = () => Promise.resolve(opts.entries === undefined ? [] : opts.entries);
  const api = opts.api || defaultApi;

  const ctx = injectRuntimeBuses(chrome47.createContext({
    document: doc,
    window: win,
    location: win.location,
    configChangeEmitter: configEmitter,
    configRead: (key) => config[key],
    debugLog: () => {},
    showToast: (title, message) => toasts.push(message),
    t: (key, values) => (values ? `${key}:${values.segment || ""}` : key),
    getCurrentVideo: () => video,
    watchVideo: (fn) => watchers.push(fn),
    getJSON: (url) => {
      getJsonCalls.push(url);
      return {
        promise: api(url),
        abort() {
          aborted.push(url);
        },
      };
    },
    createBoundedCache: () => {
      const map = new Map();
      return {
        get: (k) => map.get(k),
        has: (k) => map.has(k),
        set: (k, v) => {
          map.set(k, v);
          return v;
        },
        delete: (k) => map.delete(k),
        clear: () => map.clear(),
      };
    },
    setTimeout: (fn, ms) => addTimer(fn, ms, 0),
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => addTimer(fn, ms, Number(ms)),
    clearInterval: (id) => timers.delete(id),
    requestAnimationFrame: (fn) => addTimer(fn, 16, 0),
    cancelAnimationFrame: (id) => timers.delete(id),
    Date: { now: () => clock + 1700000000000 },
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
  }));
  vm.runInContext(SOURCE + "\n;exposeDebugHandle(window);initSponsorBlock();", ctx, { filename: "mods/features/sponsorblock.js" });

  const step = () => {
    clock += 16;
    if (!video.paused && !seeking) ct += video.playbackRate * 0.016;
    if (seekDone) {
      seekDone = false;
      seeking = false;
      video.emit("seeked");
    }
    if (!video.paused && ct >= video.duration) {
      ct = video.duration;
      video.paused = true;
      video.emit("pause");
    }
    runDue();
    if (clock - lastTimeupdate >= 250) {
      lastTimeupdate = clock;
      if (!video.paused) video.emit("timeupdate");
    }
  };

  return {
    video,
    seeks,
    toasts,
    getJsonCalls,
    aborted,
    styleEl,
    win,
    config,
    get clock() {
      return clock;
    },
    get sponsorblock() {
      return win.sponsorblock;
    },
    step,
    setConfig(key, value) {
      config[key] = value;
      configEmitter.emit("configChange", { detail: { key, value } });
    },
    navigate(hash) {
      win.location.hash = hash;
      win.emit("hashchange");
    },
    backKey() {
      // Events.emit copies its payload, so the flag is kept in a closure.
      let prevented = false;
      const event = {
        keyCode: 10009,
        preventDefault() {
          prevented = true;
        },
        stopPropagation() {},
        stopImmediatePropagation() {},
      };
      win.emit("keydown", event);
      return prevented;
    },
    get watchersCount() {
      return watchers.length;
    },
    // The decoder moves the playhead by itself (a keyframe settle) and reports `seeked`.
    // The page did not seek, so `seeks` does not record it.
    decoderSeek(target) {
      ct = target;
      seeking = true;
      seekDone = true;
    },
  };
}

// Plays for `wallMs` of virtual time, running `actions` ({ at, run }) on the way.
async function play(world, wallMs, actions = []) {
  const start = world.clock;
  const pending = actions.map((a) => ({ ...a, done: false }));
  await flush();
  while (world.clock - start < wallMs) {
    for (const action of pending) {
      if (!action.done && world.clock - start >= action.at) {
        action.done = true;
        action.run(world);
      }
    }
    world.step();
    await flush();
  }
}

const skipToasts = (world) => world.toasts.filter((m) => m.startsWith("sponsorblock.toasts.skipping"));

test("a sponsor is skipped with one seek to its end and one toast", async () => {
  const world = makeWorld({ entries: [seg("sponsor", 30, 60)] });
  await play(world, 40000);
  assert.deepEqual(
    world.seeks.map((s) => s.to),
    [60],
  );
  assert.equal(skipToasts(world).length, 1);
});

test("adjacent segments are one jump, one seek, one toast", async () => {
  const world = makeWorld({
    entries: [seg("sponsor", 30, 40), seg("selfpromo", 40.1, 50)],
  });
  await play(world, 40000);
  assert.deepEqual(
    world.seeks.map((s) => s.to),
    [50],
  );
  assert.equal(skipToasts(world).length, 1);
});

test("overlapping segments are one jump to the end of the longest", async () => {
  const world = makeWorld({
    entries: [seg("sponsor", 30, 60), seg("selfpromo", 35, 40)],
  });
  await play(world, 40000);
  assert.deepEqual(
    world.seeks.map((s) => s.to),
    [60],
  );
});

test("an intro that starts with the video is skipped at once", async () => {
  const world = makeWorld({ entries: [seg("intro", 0, 5)] });
  await play(world, 10000);
  assert.deepEqual(
    world.seeks.map((s) => s.to),
    [5],
  );
});

test("a segment at the very end lands before the end and is not skipped again", async () => {
  const world = makeWorld({ duration: 600, startAt: 580, entries: [seg("outro", 590, 600)] });
  await play(world, 30000);
  assert.deepEqual(
    world.seeks.map((s) => s.to),
    [599],
  );
});

test("a keyframe snap-back is re-sought further on, then accepted, with no loop", async () => {
  const world = makeWorld({ entries: [seg("sponsor", 30, 60)], snaps: [55] });
  await play(world, 40000);
  assert.deepEqual(
    world.seeks.map((s) => s.to),
    [60, 62],
  );
  assert.equal(skipToasts(world).length, 1);
});

test("a TV that snaps every request to the same keyframe is outrun by later targets, never repeated", async () => {
  // Keyframes every 10 s. Each request for 36 lands on 30, before the segment starts at 33.
  // The old loop asked for 36 again and again. Each retry here aims later, and the first
  // target that lands past the segment is accepted.
  const world = makeWorld({ entries: [seg("sponsor", 33, 36)], keyframeEvery: 10 });
  await play(world, 40000);
  assert.deepEqual(
    world.seeks.map((s) => s.to),
    [36, 38, 41],
  );
  assert.equal(skipToasts(world).length, 1);
  assert.ok(world.video.currentTime > 36, String(world.video.currentTime));
});

test("when no later target holds, the segment plays through once: bounded seeks, no toast, no loop", async () => {
  // Keyframes every 100 s: every request lands at 0, far before the segment.
  const world = makeWorld({ entries: [seg("sponsor", 33, 36)], keyframeEvery: 100 });
  await play(world, 90000);
  const targets = world.seeks.map((s) => s.to);
  assert.deepEqual(targets, [36, 38, 41, 46]);
  assert.equal(new Set(targets).size, targets.length);
  assert.equal(skipToasts(world).length, 0);
  // Playback went on past the segment and was not held or re-sought after giving up.
  assert.ok(world.video.currentTime > 40, String(world.video.currentTime));
});

test("the bar segments use only edge offsets that Chromium 56 supports (no inset shorthand)", async () => {
  const world = makeWorld({ entries: [seg("sponsor", 30, 60)] });
  await play(world, 2000);
  const css = world.styleEl.textContent;
  assert.ok(css.indexOf("background:") !== -1, css);
  assert.equal(css.indexOf("inset"), -1, css);
  assert.match(css, /position: absolute; top: 0; right: 0; bottom: 0; left: 0;/);
  assert.match(css, /ytlr-progress-bar > div:first-child::after/);
});

test("a decoder settle back before a skipped segment does not skip it again", async () => {
  const world = makeWorld({ entries: [seg("sponsor", 30, 60)] });
  // Skip lands at 60. Right after, the decoder settles on a keyframe at 20, before the segment.
  // Long enough for playback to reach the segment again if it were re-armed.
  await play(world, 90000, [{ at: 30300, run: (w) => w.decoderSeek(20) }]);
  assert.equal(skipToasts(world).length, 1);
  // The settle is put back once, at the landing; nothing re-skips the segment.
  assert.deepEqual(world.seeks.map((s) => s.to), [60, 60]);
});

test("a manual (show) category is not skipped", async () => {
  const world = makeWorld({
    entries: [seg("sponsor", 30, 60)],
    config: { sponsorBlockManualSkips: ["sponsor"] },
  });
  await play(world, 40000);
  assert.deepEqual(world.seeks, []);
  assert.equal(skipToasts(world).length, 0);
});

test("an off category is neither skipped nor drawn on the bar", async () => {
  const off = makeWorld({
    entries: [seg("sponsor", 30, 60)],
    config: { enableSponsorBlockSponsor: false },
  });
  await play(off, 2000);
  await play(off, 40000);
  assert.deepEqual(off.seeks, []);
  assert.ok(!off.styleEl.textContent.includes("#00d400"));

  const on = makeWorld({ entries: [seg("sponsor", 30, 60)] });
  await play(on, 1500);
  assert.ok(on.styleEl.textContent.includes("#00d400"));
});

test("a viewer seek back before a skipped segment skips it again", async () => {
  const world = makeWorld({ entries: [seg("sponsor", 30, 60)] });
  await play(world, 70000, [{ at: 41000, run: (w) => (w.video.currentTime = 10) }]);
  assert.deepEqual(
    world.seeks.map((s) => s.to),
    [60, 10, 60],
  );
});

test("a viewer seek into a segment that was not skipped skips it", async () => {
  const world = makeWorld({ entries: [seg("sponsor", 30, 60)] });
  await play(world, 5000, [{ at: 1000, run: (w) => (w.video.currentTime = 40) }]);
  assert.deepEqual(
    world.seeks.map((s) => s.to),
    [40, 60],
  );
});

test("Back undoes the last skip: it returns to the segment, which plays through", async () => {
  const world = makeWorld({ entries: [seg("sponsor", 30, 60)] });
  let prevented = null;
  await play(world, 50000, [
    { at: 35000, run: (w) => (prevented = w.backKey()) },
  ]);
  assert.equal(prevented, true);
  assert.deepEqual(
    world.seeks.map((s) => s.to),
    [60, 30],
  );
  assert.ok(world.toasts.some((m) => m.startsWith("sponsorblock.toasts.undone")));
});

test("a second Back after an undo passes through to leanback", async () => {
  const world = makeWorld({ entries: [seg("sponsor", 30, 60)] });
  const presses = [];
  await play(world, 40000, [
    { at: 35000, run: (w) => presses.push(w.backKey()) },
    { at: 36000, run: (w) => presses.push(w.backKey()) },
  ]);
  assert.deepEqual(presses, [true, false]);
});

test("turning a category off mid-video stops its skips", async () => {
  const world = makeWorld({ entries: [seg("sponsor", 30, 60)] });
  await play(world, 40000, [
    { at: 5000, run: (w) => w.setConfig("enableSponsorBlockSponsor", false) },
  ]);
  assert.deepEqual(world.seeks, []);
});

test("a manual segment inside a skippable one stops the jump, and the rest is skipped after it", async () => {
  const world = makeWorld({
    entries: [seg("sponsor", 30, 60), seg("selfpromo", 45, 50)],
    config: { sponsorBlockManualSkips: ["selfpromo"] },
  });
  await play(world, 60000);
  assert.deepEqual(
    world.seeks.map((s) => s.to),
    [45, 60],
  );
});

test("a manual segment right after a skip ends the jump at its start", async () => {
  const world = makeWorld({
    entries: [seg("sponsor", 30, 40), seg("selfpromo", 40.1, 50)],
    config: { sponsorBlockManualSkips: ["selfpromo"] },
  });
  await play(world, 30000);
  assert.deepEqual(
    world.seeks.map((s) => s.to),
    [40],
  );
});

test("a segment is fetched once per video, by its full ID, and reopening it reuses the answer", async () => {
  const world = makeWorld({ entries: [seg("sponsor", 30, 60)] });
  await play(world, 2000);
  const first = world.getJsonCalls.filter((u) => u.includes("videoID=vid1"));
  assert.equal(first.length, 1, "one request to primary server when it responds");
  assert.ok(first.every((u) => !u.includes("skipSegments/")), "no hash-prefix lookup");

  world.navigate("#/watch?v=vid2");
  await play(world, 500);
  world.navigate("#/watch?v=vid1");
  await play(world, 500);
  const again = world.getJsonCalls.filter((u) => u.includes("videoID=vid1"));
  assert.equal(again.length, 1, "reopening vid1 made no new request");
});

test("leaving a video while its request is in flight aborts it", async () => {
  const world = makeWorld({ api: () => new Promise(() => {}) });
  await play(world, 500);
  world.navigate("#/watch?v=vid2");
  await play(world, 500);
  const vid1 = world.getJsonCalls.filter((u) => u.includes("videoID=vid1"));
  assert.equal(world.aborted.filter((u) => u.includes("videoID=vid1")).length, vid1.length);
});

test("a segment at a different media length (an ad) is not skipped", async () => {
  const world = makeWorld({ duration: 15, entries: [seg("sponsor", 3, 12)] });
  await play(world, 8000);
  assert.deepEqual(world.seeks, []);
});

test("the bar is drawn again when the page removes its segment rules", async () => {
  const world = makeWorld({ entries: [seg("sponsor", 30, 60)] });
  await play(world, 1500);
  assert.ok(world.styleEl.textContent.includes("#00d400"));
  world.styleEl.textContent = "";
  await play(world, 1500);
  assert.ok(world.styleEl.textContent.includes("#00d400"));
});

test("at 2x playback a sponsor is still skipped once, and not before its start", async () => {
  const world = makeWorld({ rate: 2, entries: [seg("sponsor", 30, 60)] });
  await play(world, 25000);
  assert.deepEqual(world.seeks.map((s) => s.to), [60]);
  assert.ok(world.seeks[0].from >= 29.8, `skipped from ${world.seeks[0].from}`);
});

test("at 0.75x playback the skip does not fire before the segment", async () => {
  const world = makeWorld({ rate: 0.75, entries: [seg("sponsor", 30, 60)] });
  await play(world, 60000);
  assert.deepEqual(world.seeks.map((s) => s.to), [60]);
  assert.ok(world.seeks[0].from >= 29.8, `skipped from ${world.seeks[0].from}`);
});

test("a stalled player does not skip early when playback resumes", async () => {
  const world = makeWorld({ entries: [seg("sponsor", 30, 60)] });
  await play(world, 25000);
  world.video.paused = true;
  world.video.emit("pause");
  await play(world, 5000);
  world.video.paused = false;
  world.video.emit("play");
  await play(world, 15000);
  assert.deepEqual(world.seeks.map((s) => s.to), [60]);
  assert.ok(world.seeks[0].from >= 29.8);
});

test("leaving the watch page removes every media listener and never seeks again", async () => {
  const world = makeWorld({ entries: [seg("sponsor", 30, 60)] });
  await play(world, 5000);
  const before = Array.from(world.video.handlers.values()).reduce((n, set) => n + set.size, 0);
  assert.ok(before > 0, "listeners attached while on the video");
  world.navigate("#/browse");
  const after = Array.from(world.video.handlers.values()).reduce((n, set) => n + set.size, 0);
  assert.equal(after, 0, "all media listeners removed");
  await play(world, 40000);
  assert.deepEqual(world.seeks, []);
});

test("a skip and its toast are off when notices are disabled", async () => {
  const world = makeWorld({
    entries: [seg("sponsor", 30, 60)],
    config: { enableSponsorBlockToasts: false },
  });
  await play(world, 40000);
  assert.deepEqual(world.seeks.map((s) => s.to), [60]);
  assert.equal(world.toasts.length, 0);
});

const piece = (key, width) => ({ getAttribute: (n) => (n === "idomkey" ? key : null), style: { width } });

test("the bar's rules are written only when its layout changes, not on every redraw", async () => {
  const pieces = [piece("chapter-a", "50%"), piece("chapter-b", "50%")];
  const world = makeWorld({ entries: [seg("sponsor", 30, 60)], duration: 600, chapterPieces: pieces });
  await play(world, 5000);
  const settled = world.styleEl.writes;
  await play(world, 15000);
  assert.equal(world.styleEl.writes, settled, "steady playback rewrites nothing");
  pieces[1].style.width = "20%";
  await play(world, 2000);
  assert.equal(world.styleEl.writes, settled + 1, "one rewrite when the chapter pieces change");
  assert.match(world.styleEl.textContent, /nth-child\(2\)|chapter-b/);
});
}
