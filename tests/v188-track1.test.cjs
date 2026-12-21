"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("./support/chrome47.cjs");
const { blankSyntax } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");

function loadMod(relPaths, extra) {
  const paths = Array.isArray(relPaths) ? relPaths : [relPaths];
  const src = paths
    .map((p) => blankSyntax(fs.readFileSync(path.join(ROOT, p), "utf8")))
    .join("\n;\n");
  const ctx = chrome47.createContext(
    Object.assign(
      {
        console,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        Date,
      },
      extra || {},
    ),
  );
  vm.runInContext(src, ctx, { filename: paths[paths.length - 1] });
  return ctx;
}

function makeEmitter() {
  const listeners = {};
  return {
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners[type]) return;
      listeners[type] = listeners[type].filter((f) => f !== fn);
    },
    emit(type, detail) {
      const list = (listeners[type] || []).slice();
      for (let i = 0; i < list.length; i++) {
        list[i]({ type, detail });
      }
    },
  };
}

function makeFakeTimers() {
  let nextId = 1;
  let now = 1000;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, at: now + Math.max(0, ms || 0), interval: null });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    setInterval: (fn, ms) => {
      const id = nextId++;
      const step = Math.max(16, ms || 16);
      timers.set(id, { fn, at: now + step, interval: step });
      return id;
    },
    clearInterval: (id) => {
      timers.delete(id);
    },
    advance(ms) {
      const target = now + ms;
      while (true) {
        let earliest = null;
        for (const [id, t] of timers.entries()) {
          if (t.at <= target && (!earliest || t.at < earliest.t.at)) {
            earliest = { id, t };
          }
        }
        if (!earliest) break;
        now = earliest.t.at;
        if (earliest.t.interval !== null) {
          earliest.t.at = now + earliest.t.interval;
        } else {
          timers.delete(earliest.id);
        }
        earliest.t.fn();
      }
      now = target;
    },
    count: () => timers.size,
  };
}

function makeFakeClassList(initial) {
  const set = new Set(initial || []);
  return {
    contains: (c) => set.has(c),
    add: (c) => set.add(c),
    remove: (c) => set.delete(c),
    toArray: () => Array.from(set),
  };
}

// --- 1. preferredVideoQuality.js ---

test("preferredVideoQuality: NAMED, capNamed, nearestBelow, and 30-day localStorage seeding", () => {
  const storageMap = {};
  const localStorage = {
    setItem: (k, v) => {
      storageMap[k] = v;
    },
    getItem: (k) => storageMap[k] || null,
  };
  const cfg = { preferredVideoQuality: "1080p" };
  const mod = loadMod(
    [
      "mods/shared/scheduler.js",
      "mods/shared/eventBus.js",
      "mods/core/runtimeState.js",
      "mods/shared/player/controller.js",
      "mods/features/preferredVideoQuality.js",
    ],
    {
      configRead: (k) => cfg[k],
      configChangeEmitter: makeEmitter(),
      getCurrentPlayer: () => null,
      getCurrentVideo: () => null,
      getPlayerVideoId: () => "",
      watchPlayer: () => () => {},
      watchVideoId: () => () => {},
      localStorage,
      location: { hash: "#/watch?v=abc" },
      window: { addEventListener: () => {}, removeEventListener: () => {} },
    },
  );

  assert.equal(mod.NAMED[2160], "hd2160");
  assert.equal(mod.NAMED[1440], "hd1440");
  assert.equal(mod.NAMED[1080], "hd1080");
  assert.equal(mod.NAMED[720], "hd720");
  assert.equal(mod.NAMED[480], "large");
  assert.equal(mod.NAMED[360], "medium");
  assert.equal(mod.NAMED[240], "small");
  assert.equal(mod.NAMED[144], "tiny");

  assert.equal(mod.capNamed("1080p"), "hd1080");
  assert.equal(mod.capNamed(900), "hd720");
  assert.equal(mod.capNamed("auto"), null);
  assert.equal(mod.capNamed(100), "tiny");

  const quals = [
    { quality: "hd2160", qualityLabel: "2160p" },
    { quality: "hd720", qualityLabel: "720p" },
    { quality: "large", qualityLabel: "480p" },
  ];
  assert.equal(mod.nearestBelow(quals, "1080p"), "hd720");
  assert.equal(mod.nearestBelow(quals, "720p"), "hd720");
  assert.equal(mod.nearestBelow(quals, "360p"), null);

  const now = 1700000000000;
  assert.equal(mod.seedYtPlayerQuality("1080p", now, localStorage), true);
  const env = JSON.parse(storageMap["yt-player-quality"]);
  assert.equal(env.creation, now);
  assert.equal(env.expiration, now + 30 * 86400000);
  const inner = JSON.parse(env.data);
  assert.equal(inner.quality, 1080);
  assert.equal(inner.previousQuality, 1080);
});

test("preferredVideoQuality: early ('auto', named) pre-stream lock, 250ms polling, manual override, Shorts & hover skip", () => {
  const timers = makeFakeTimers();
  const applied = [];
  const hashListeners = [];
  const playerListeners = {};
  let available = [];
  let stats = { cpn: "cpn-1" };
  let videoData = { video_id: "vid1", cpn: "cpn-1" };
  const location = { hash: "#/watch?v=vid1" };
  const cfg = { preferredVideoQuality: "1080p" };

  const player = {
    streamingData: { formats: [] },
    getPlayerStateObject: () => ({ isPlaying: false, isBuffering: false }),
    getVideoData: () => videoData,
    getVideoStats: () => stats,
    getAvailableQualityData: () => available,
    setPlaybackQualityRange: (minQ, maxQ) => applied.push([minQ, maxQ]),
    addEventListener: (t, fn) => {
      playerListeners[t] = fn;
    },
    removeEventListener: () => {},
  };

  const storageMap = {};
  const mod = loadMod(
    [
      "mods/shared/scheduler.js",
      "mods/shared/eventBus.js",
      "mods/core/runtimeState.js",
      "mods/shared/player/controller.js",
      "mods/features/preferredVideoQuality.js",
    ],
    {
      Date: { now: timers.now },
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
      configRead: (k) => cfg[k],
      configChangeEmitter: makeEmitter(),
      getCurrentPlayer: () => player,
      getCurrentVideo: () => null,
      getPlayerVideoId: () => videoData.video_id,
      watchPlayer: (cb) => {
        cb(player);
        return () => {};
      },
      watchVideoId: () => () => {},
      localStorage: { setItem: (k, v) => (storageMap[k] = v) },
      location,
      window: {
        addEventListener: (t, fn) => {
          if (t === "hashchange") hashListeners.push(fn);
        },
        removeEventListener: () => {},
      },
    },
  );

  const handler = mod.initPreferredVideoQuality();
  assert.deepEqual(applied[0], ["auto", "hd1080"]);
  assert.ok(storageMap["yt-player-quality"], "seeded at boot");

  // Once available qualities appear, the 250ms poll locks to exact quality.
  available = [
    { quality: "hd1080", qualityLabel: "1080p" },
    { quality: "hd720", qualityLabel: "720p" },
  ];
  timers.advance(250);
  assert.deepEqual(applied[applied.length - 1], ["hd1080", "hd1080"]);

  // Manual quality override keyed on cpn stops further automatic overrides.
  const countBeforeOverride = applied.length;
  playerListeners.onPlaybackQualityChange("hd720");
  playerListeners.onStateChange();
  assert.equal(applied.length, countBeforeOverride);

  // Skip Shorts completely.
  applied.length = 0;
  stats = { cpn: "cpn-shorts", el: "shortspage" };
  videoData = { video_id: "short1", cpn: "cpn-shorts" };
  playerListeners.onStateChange();
  assert.equal(applied.length, 0);

  // Skip hover preview (hash not starting with #/watch).
  stats = { cpn: "cpn-hover" };
  videoData = { video_id: "hover1", cpn: "cpn-hover" };
  location.hash = "#/browse";
  hashListeners.forEach((fn) => fn());
  assert.equal(applied.length, 0);

  handler.destroy();
  mod.destroyPreferredVideoQuality();
});

// --- 2. scrollBoost.js ---

test("scrollBoost: applies Kabuki presets, restores 300/200, and queues rapid fresh D-pad taps", () => {
  const timers = makeFakeTimers();
  const cfg = { scrollSpeed: "2", enableRapidDpadQueue: true };
  const emitter = makeEmitter();
  const sw = {
    verticalListDurationMs: 300,
    horizontalListDurationMs: 200,
    enableVirtualListItemTransition: true,
    enableCancellableJobDeferral: false,
    enableDeferredThumbnailOnScroll: false,
  };
  const win = { tectonicConfig: { featureSwitches: sw } };

  const dispatched = [];
  function VirtualList() {
    this.moving = false;
    this.j = {
      isActive: () => this.moving,
    };
  }
  VirtualList.prototype.onKeyDown = function (ev) {
    dispatched.push(ev.keyCode);
  };
  const vlInstance = new VirtualList();
  const doc = {
    querySelector: (sel) => (sel === "yt-virtual-list" ? { __instance: vlInstance } : null),
  };

  const mod = loadMod(["mods/shared/scheduler.js", "mods/features/scrollBoost.js"], {
    Date: { now: timers.now },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    configRead: (k) => cfg[k],
    configChangeEmitter: emitter,
    window: win,
    document: doc,
  });

  mod.initScrollBoost();
  assert.equal(sw.verticalListDurationMs, 110);
  assert.equal(sw.horizontalListDurationMs, 60);
  assert.equal(sw.enableCancellableJobDeferral, true);
  assert.equal(sw.enableDeferredThumbnailOnScroll, true);
  assert.equal(sw.enableVirtualListItemTransition, false);

  // Verify idempotent wrap.
  assert.equal(mod.wrapVirtualListPrototype(doc), true);
  assert.equal(VirtualList.prototype.onKeyDown.__axoScrollBoostWrapped, true);

  // While moving, fresh taps (>90ms apart) get queued up to max 10.
  vlInstance.moving = true;
  for (let i = 0; i < 12; i++) {
    timers.advance(100);
    vlInstance.onKeyDown({ keyCode: 40 + i, repeat: false });
  }
  assert.equal(dispatched.length, 0);
  assert.equal(mod.getQueueForComponent(vlInstance).length, 10);

  // Once idle, drains 1 per 16ms tick.
  vlInstance.moving = false;
  timers.advance(16);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0], 40);

  // Held repeat clears remaining queue and passes through directly.
  vlInstance.onKeyDown({ keyCode: 99, repeat: true });
  assert.equal(mod.getQueueForComponent(vlInstance).length, 0);
  assert.equal(dispatched[dispatched.length - 1], 99);

  // Restoring scrollSpeed = '1' restores 300/200 and original flags.
  cfg.scrollSpeed = "1";
  emitter.emit("configChange", { key: "scrollSpeed" });
  assert.equal(sw.verticalListDurationMs, 300);
  assert.equal(sw.horizontalListDurationMs, 200);
  assert.equal(sw.enableVirtualListItemTransition, true);

  mod.destroyScrollBoost();
});

test("scrollBoost: WeakMap fallback array works when WeakMap is undefined", () => {
  const timers = makeFakeTimers();
  const cfg = { scrollSpeed: "1.5", enableRapidDpadQueue: true };
  function VL() {
    this.j = { isActive: () => true };
  }
  VL.prototype.onKeyDown = () => {};
  const inst = new VL();
  const doc = { querySelector: () => ({ __instance: inst }) };
  const sw = { verticalListDurationMs: 300, horizontalListDurationMs: 200 };
  const mod = loadMod(["mods/shared/scheduler.js", "mods/features/scrollBoost.js"], {
    WeakMap: undefined,
    Date: { now: timers.now },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    configRead: (k) => cfg[k],
    configChangeEmitter: makeEmitter(),
    window: { tectonicConfig: { featureSwitches: sw } },
    document: doc,
  });
  mod.initScrollBoost();
  assert.equal(sw.verticalListDurationMs, 173);
  assert.equal(sw.horizontalListDurationMs, 106);
  inst.onKeyDown({ keyCode: 38, repeat: false });
  assert.equal(mod.getQueueForComponent(inst).length, 1);
  mod.destroyScrollBoost();
});

// --- 3. exitLifecycle.js ---

test("exitLifecycle: cancels closeTimer on hide, dismisses zombie modal on resume, closes after 150+250ms", () => {
  const timers = makeFakeTimers();
  const cfg = { enableExitLifecycleFix: true };
  const docListeners = {};
  const dispatchedKeys = [];
  let modalOpen = true;
  let closeCalls = 0;

  const doc = {
    hidden: false,
    body: {
      dispatchEvent: (evt) => dispatchedKeys.push(evt.keyCode),
    },
    activeElement: null,
    querySelector: (sel) =>
      sel.indexOf("ytlr-popup-container") !== -1 && modalOpen
        ? { children: [{}], textContent: "Exit?" }
        : null,
    addEventListener: (t, fn) => {
      docListeners[t] = fn;
    },
    removeEventListener: (t) => {
      delete docListeners[t];
    },
  };
  const win = {
    close: () => {
      closeCalls++;
    },
  };

  const mod = loadMod(["mods/shared/scheduler.js", "mods/shared/eventBus.js", "mods/features/exitLifecycle.js"], {
    Date: { now: timers.now },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    configRead: (k) => cfg[k],
    configChangeEmitter: makeEmitter(),
    document: doc,
    window: win,
  });

  mod.initExitLifecycle();
  assert.equal(mod.DISMISS_WAIT_MS, 150);
  assert.equal(mod.CLOSE_DELAY_MS, 250);

  // Start clean exit while modal is open -> dispatches POPUP_BACK keys immediately.
  mod.requestCleanExit({ document: doc, window: win });
  assert.deepEqual(dispatchedKeys, [27, 8, 10009]);
  assert.equal(mod.getExitModalState().exiting, true);

  // App is backgrounded before timers finish -> pending close is cancelled.
  doc.hidden = true;
  docListeners.visibilitychange();
  timers.advance(1000);
  assert.equal(closeCalls, 0);

  // Resume with zombie modal still open -> dispatches synthetic POPUP_BACK again.
  dispatchedKeys.length = 0;
  doc.hidden = false;
  docListeners.visibilitychange();
  assert.deepEqual(dispatchedKeys, [27, 8, 10009]);
  assert.equal(mod.getExitModalState().exiting, false);

  // Clean exit without interruption closes after DISMISS_WAIT_MS + CLOSE_DELAY_MS.
  modalOpen = true;
  mod.requestCleanExit({ document: doc, window: win });
  timers.advance(149);
  assert.equal(closeCalls, 0);
  timers.advance(250);
  assert.equal(closeCalls, 0);
  timers.advance(1);
  assert.equal(closeCalls, 1);

  mod.destroyExitLifecycle();
});

// --- 4. cleanWatchOverlay.js ---

test("cleanWatchOverlay: strips app-quality-root immediately, on mutation, and disconnects cleanly", () => {
  const cfg = { enableCleanWatchOverlay: false };
  const emitter = makeEmitter();
  const classList = makeFakeClassList(["app-quality-root", "WEB_PAGE_TYPE_WATCH"]);
  let observerCb = null;
  let disconnected = false;
  function subscribeBodyClass(cb) {
    observerCb = cb;
    return () => {
      disconnected = true;
      observerCb = null;
    };
  }
  const doc = { body: { classList } };
  const mod = loadMod("mods/features/cleanWatchOverlay.js", {
    configRead: (k) => cfg[k],
    configChangeEmitter: emitter,
    document: doc,
    subscribeBodyClass,
  });

  mod.initCleanWatchOverlay(doc);
  assert.equal(classList.contains("app-quality-root"), true, "off by default");

  cfg.enableCleanWatchOverlay = true;
  emitter.emit("configChange", { key: "enableCleanWatchOverlay" });
  assert.equal(classList.contains("app-quality-root"), false);
  assert.ok(observerCb, "observer active");

  // Re-add class and trigger observer.
  classList.add("app-quality-root");
  observerCb();
  assert.equal(classList.contains("app-quality-root"), false);

  // Config toggle OFF disconnects observer.
  cfg.enableCleanWatchOverlay = false;
  emitter.emit("configChange", { key: "enableCleanWatchOverlay" });
  assert.equal(disconnected, true);

  mod.destroyCleanWatchOverlay();
});

// --- 5. detachedMediaGuard.js ---

test("detachedMediaGuard: 20-element ring buffer and 1200ms post-watch pause sweep", () => {
  const timers = makeFakeTimers();
  const cfg = { enableDetachedMediaGuard: true };
  const classList = makeFakeClassList(["WEB_PAGE_TYPE_WATCH"]);
  let observerCb = null;
  function subscribeBodyClass(cb) {
    observerCb = cb;
    return () => {
      observerCb = null;
    };
  }

  function makeMedia(tag, connected, paused) {
    let pauseCalls = 0;
    return {
      tagName: tag,
      isConnected: connected,
      paused,
      pause() {
        pauseCalls++;
        this.paused = true;
      },
      getPauseCalls: () => pauseCalls,
    };
  }

  const attachedPlaying = makeMedia("VIDEO", true, false);
  const detachedPlaying = makeMedia("VIDEO", false, false);
  const docListeners = {};
  const doc = {
    body: {
      classList,
      contains: (el) => el.isConnected === true,
    },
    querySelectorAll: () => [attachedPlaying],
    addEventListener: (t, fn) => {
      docListeners[t] = fn;
    },
    removeEventListener: (t) => {
      delete docListeners[t];
    },
  };

  const mod = loadMod(["mods/shared/scheduler.js", "mods/features/detachedMediaGuard.js"], {
    Date: { now: timers.now },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    configRead: (k) => cfg[k],
    configChangeEmitter: makeEmitter(),
    document: doc,
    subscribeBodyClass,
  });

  mod.initDetachedMediaGuard(doc);
  docListeners.play({ target: detachedPlaying });
  assert.equal(mod.getMediaSeen().length, 2);

  // Leaving watch triggers sweep after 1200ms.
  classList.remove("WEB_PAGE_TYPE_WATCH");
  observerCb();
  timers.advance(1199);
  assert.equal(detachedPlaying.getPauseCalls(), 0);
  assert.equal(attachedPlaying.getPauseCalls(), 0);
  timers.advance(1);
  assert.equal(detachedPlaying.getPauseCalls(), 1);
  assert.equal(attachedPlaying.getPauseCalls(), 1);

  // Verify 20-element ring buffer cap.
  mod.clearMediaSeen();
  for (let i = 0; i < 25; i++) {
    mod.recordMediaElement(makeMedia("AUDIO", true, true));
  }
  assert.equal(mod.getMediaSeen().length, 20);

  mod.destroyDetachedMediaGuard(doc);
});

// --- 6. voiceCapability.js ---

test("voiceCapability: sets flags when tectonicConfig arrives late and restores on toggle OFF", () => {
  const timers = makeFakeTimers();
  const cfg = { enableVoiceCapabilityFix: true };
  const emitter = makeEmitter();
  const win = {};

  const mod = loadMod(["mods/shared/scheduler.js", "mods/features/voiceCapability.js"], {
    Date: { now: timers.now },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    configRead: (k) => cfg[k],
    configChangeEmitter: emitter,
    window: win,
  });

  mod.initVoiceCapability();
  // tectonicConfig not ready yet; attach after 400ms.
  const sw = { forceVoiceIncapable: true, disableForceVoiceIncapable: false };
  win.tectonicConfig = { featureSwitches: sw };
  timers.advance(400);

  assert.equal(sw.forceVoiceEnabled, true);
  assert.equal(sw.forceVoiceIncapable, false);
  assert.equal(sw.disableForceVoiceIncapable, true);

  cfg.enableVoiceCapabilityFix = false;
  emitter.emit("configChange", { key: "enableVoiceCapabilityFix" });
  assert.equal(sw.forceVoiceIncapable, true);
  assert.equal(sw.disableForceVoiceIncapable, false);
  assert.equal(sw.forceVoiceEnabled, undefined);

  mod.destroyVoiceCapability();
});

// --- 7. sponsorBlockBar.js chapter-aligned rendering ---

test("sponsorBlockBar: clips segments into chapter pieces and copies 4 computed border-radius values", () => {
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
      querySelectorAll: () => [],
      setAttribute: (k, v) => {
        el["__" + k] = v;
      },
      getAttribute: (k) => el["__" + k] || null,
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

  const ch1 = makeEl("DIV", { left: 0, right: 480, width: 480, height: 6 }, []);
  ch1.__instance = { props: { chapter: { start: 0, end: 50 } } };
  ch1.__radii = {
    borderTopLeftRadius: "4px",
    borderTopRightRadius: "0px",
    borderBottomRightRadius: "0px",
    borderBottomLeftRadius: "4px",
  };

  const ch2 = makeEl("DIV", { left: 520, right: 1000, width: 480, height: 6 }, []);
  ch2.__instance = { props: { chapter: { start: 50, end: 100 } } };
  ch2.__radii = {
    borderTopLeftRadius: "0px",
    borderTopRightRadius: "4px",
    borderBottomRightRadius: "4px",
    borderBottomLeftRadius: "0px",
  };

  const markers = makeEl("YTLR-MULTI-MARKERS-PLAYER-BAR-RENDERER", { left: 0, right: 1000, width: 1000, height: 6 }, [ch1, ch2]);
  markers.querySelector = (sel) => (sel.indexOf("progress-bar") !== -1 ? markers : null);
  markers.querySelectorAll = (sel) => (sel.indexOf("chapter-") !== -1 ? [ch1, ch2] : []);

  const byId = {};
  const win = {
    getComputedStyle: (el) => el.__radii || { position: "relative" },
  };
  const doc = {
    defaultView: win,
    querySelector: (sel) => (sel.indexOf("ytlr-multi-markers-player-bar-renderer") !== -1 ? markers : null),
    querySelectorAll: (sel) => (sel.indexOf("chapter-") !== -1 ? [ch1, ch2] : []),
    getElementById: (id) => byId[id] || null,
    createElement: (tag) => makeEl(tag.toUpperCase(), { left: 0, right: 1000, width: 1000, height: 6 }, []),
  };
  const origAppend = markers.appendChild;
  markers.appendChild = (child) => {
    if (child.id) byId[child.id] = child;
    return origAppend(child);
  };

  const mod = loadMod("mods/features/sponsorBlockBar.js", {
    PlayerController: null,
    YT_SELECTORS: { progressBar: ["ytlr-multi-markers-player-bar-renderer"] },
    queryOne: (key, d) => (key === "progressBar" ? d.querySelector("ytlr-multi-markers-player-bar-renderer") : null),
    window: win,
  });

  // Segment spanning 25..75 must split into 2 clipped pieces (ch1: 25..50, ch2: 50..75).
  const overlay = mod.renderSponsorBlockOverlay([{ start: 25, end: 75, category: "sponsor" }], 100, doc);
  assert.ok(overlay);
  assert.equal(overlay.children.length, 2);

  const piece1 = overlay.children[0];
  assert.equal(piece1.style.left, "24%");
  assert.equal(piece1.style.width, "24%");
  assert.equal(piece1.style.borderTopLeftRadius, "4px");
  assert.equal(piece1.style.borderBottomLeftRadius, "4px");

  const piece2 = overlay.children[1];
  assert.equal(piece2.style.left, "52%");
  assert.equal(piece2.style.width, "24%");
  assert.equal(piece2.style.borderTopRightRadius, "4px");
  assert.equal(piece2.style.borderBottomRightRadius, "4px");

  mod.clearSponsorBlockOverlay(doc);
});
