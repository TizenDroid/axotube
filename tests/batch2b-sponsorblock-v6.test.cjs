const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("./support/chrome47.cjs");
const { blankSyntax } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");

function loadModules(relPaths, extra) {
  const combined = relPaths
    .map((p) => blankSyntax(fs.readFileSync(path.join(ROOT, p), "utf8")))
    .join("\n;\n");
  const ctx = chrome47.createContext({
    console,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init && init.detail !== undefined ? init.detail : null;
      }
    },
    ...extra,
  });
  vm.runInContext(combined + "\nif (typeof SponsorBlockHandler !== 'undefined') globalThis.SponsorBlockHandler = SponsorBlockHandler;", ctx, { filename: relPaths.join("+") });
  return ctx;
}

function makeFakeDom() {
  const byId = Object.create(null);
  const docListeners = [];

  function makeEl(tag, rect, children) {
    const attrs = Object.create(null);
    const list = children ? children.slice() : [];
    const el = {
      tagName: String(tag).toUpperCase(),
      id: "",
      className: "",
      textContent: "",
      style: {},
      children: list,
      childNodes: list,
      parentNode: null,
      get firstChild() {
        return el.children[0] || null;
      },
      getBoundingClientRect: () => rect || { left: 0, right: 1000, top: 0, bottom: 6, width: 1000, height: 6 },
      setAttribute(k, v) {
        attrs[k] = String(v);
      },
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
      },
      removeAttribute(k) {
        delete attrs[k];
      },
      appendChild(child) {
        child.parentNode = el;
        el.children.push(child);
        if (child.id) byId[child.id] = child;
        return child;
      },
      removeChild(child) {
        const idx = el.children.indexOf(child);
        if (idx !== -1) el.children.splice(idx, 1);
        if (child.id && byId[child.id] === child) delete byId[child.id];
        child.parentNode = null;
        return child;
      },
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    return el;
  }

  const body = makeEl("BODY", { left: 0, right: 1920, top: 0, bottom: 1080, width: 1920, height: 1080 }, []);

  const doc = {
    body,
    byId,
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => byId[id] || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn, capture) {
      docListeners.push({ type, fn, capture: !!capture });
    },
    removeEventListener(type, fn, capture) {
      for (let i = docListeners.length - 1; i >= 0; i--) {
        if (docListeners[i].type === type && docListeners[i].fn === fn && docListeners[i].capture === !!capture) {
          docListeners.splice(i, 1);
        }
      }
    },
    dispatchEvent(evt) {
      const copy = docListeners.slice();
      for (const l of copy) {
        if (l.type === evt.type) l.fn(evt);
      }
    },
    listenerCount(type, capture) {
      return docListeners.filter(
        (l) => l.type === type && (capture === undefined || l.capture === !!capture),
      ).length;
    },
  };

  return { doc, makeEl, body };
}

function makeFakeVideo(duration = 300) {
  const listeners = Object.create(null);
  const seeks = [];
  const video = {
    tagName: "VIDEO",
    currentTime: 0,
    duration,
    paused: false,
    seeking: false,
    muted: false,
    autoplay: true,
    pauseCount: 0,
    seeks,
    pause() {
      this.paused = true;
      this.pauseCount += 1;
    },
    removeAttribute(attr) {
      if (attr === "autoplay") this.autoplay = false;
    },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners[type]) return;
      listeners[type] = listeners[type].filter((f) => f !== fn);
    },
    emit(type) {
      const list = (listeners[type] || []).slice();
      for (const fn of list) fn({ type, target: video });
    },
  };
  return video;
}

// ── 1. Per-Category Modes + Backward Compatibility ──────────────────────────

test("1. Per-category modes (skip, manual, mute, overlay, off) + backward compatibility across all 11 v6 categories", () => {
  const cfg = {
    enableSponsorBlock: true,
    enableSponsorBlockSponsor: true,
    enableSponsorBlockIntro: true,
    enableSponsorBlockOutro: true,
    enableSponsorBlockInteraction: true,
    enableSponsorBlockSelfPromo: false,
    enableSponsorBlockPreview: true,
    enableSponsorBlockFiller: true,
    enableSponsorBlockMusicOfftopic: true,
    enableSponsorBlockHighlight: true,
    sponsorBlockManualSkips: ["intro"],
    sponsorBlockMuteCategories: ["interaction"],
    sponsorBlockCategoryModes: undefined,
  };

  const mod = loadModules(["mods/shared/boundedCache.js", "mods/features/sponsorblock/fetcher.js"], {
    configRead: (k) => cfg[k],
    getJSON: () => ({ promise: Promise.resolve([]), abort: () => {} }),
    requestJsonWithRetry: null,
  });

  // All 11 SponsorBlock v6 categories & 5 action types are supported
  for (const cat of [
    "sponsor",
    "intro",
    "outro",
    "interaction",
    "selfpromo",
    "preview",
    "filler",
    "music_offtopic",
    "poi_highlight",
    "exclusive_access",
    "chapter",
  ]) {
    assert.ok(mod.CATEGORIES.includes(cat), `CATEGORIES includes ${cat}`);
    assert.ok(mod.COLORS[cat], `COLORS defines ${cat}`);
  }
  assert.ok(mod.ACTION_TYPES.includes("mute"));
  assert.ok(mod.ACTION_TYPES.includes("chapter"));

  // Legacy boolean + manual list + mute list resolution
  assert.equal(mod.modeOf("sponsor", cfg.sponsorBlockManualSkips), "skip");
  assert.equal(mod.modeOf("intro", cfg.sponsorBlockManualSkips), "manual");
  assert.equal(mod.modeOf("interaction", cfg.sponsorBlockManualSkips), "mute");
  assert.equal(mod.modeOf("selfpromo", cfg.sponsorBlockManualSkips), "off");
  assert.equal(mod.modeOf("poi_highlight", cfg.sponsorBlockManualSkips), "highlight");
  assert.equal(mod.modeOf("exclusive_access", cfg.sponsorBlockManualSkips), "off");
  assert.equal(mod.modeOf("chapter", cfg.sponsorBlockManualSkips), "off");

  // Explicit per-category mode map (object) overrides legacy flags cleanly
  cfg.sponsorBlockCategoryModes = {
    sponsor: "mute",
    intro: "overlay",
    outro: "bar_only",
    selfpromo: "manual",
    preview: "disabled",
    filler: "off",
    exclusive_access: "overlay",
    chapter: "overlay",
  };
  assert.equal(mod.modeOf("sponsor", cfg.sponsorBlockManualSkips), "mute");
  assert.equal(mod.modeOf("intro", cfg.sponsorBlockManualSkips), "overlay");
  assert.equal(mod.modeOf("outro", cfg.sponsorBlockManualSkips), "overlay");
  assert.equal(mod.modeOf("selfpromo", cfg.sponsorBlockManualSkips), "manual");
  assert.equal(mod.modeOf("preview", cfg.sponsorBlockManualSkips), "off");
  assert.equal(mod.modeOf("filler", cfg.sponsorBlockManualSkips), "off");
  assert.equal(mod.modeOf("exclusive_access", cfg.sponsorBlockManualSkips), "overlay");
  assert.equal(mod.modeOf("chapter", cfg.sponsorBlockManualSkips), "overlay");

  // JSON-encoded string in sponsorBlockCategoryModes also works
  cfg.sponsorBlockCategoryModes = JSON.stringify({ sponsor: "skip", music_offtopic: "mute" });
  assert.equal(mod.modeOf("sponsor", []), "skip");
  assert.equal(mod.modeOf("music_offtopic", []), "mute");

  // normalize() accepts skip, mute, poi, full (exclusive_access), and chapter entries
  const normalized = mod.normalize([
    { UUID: "u1", category: "sponsor", actionType: "skip", segment: [10, 52], videoDuration: 300 },
    { UUID: "u2", category: "music_offtopic", actionType: "mute", segment: [60, 80], videoDuration: 300 },
    { UUID: "u3", category: "poi_highlight", actionType: "poi", segment: [120, 120], videoDuration: 300 },
    { UUID: "u4", category: "chapter", actionType: "chapter", segment: [0, 100], description: "Part 1", videoDuration: 300 },
    { UUID: "u5", category: "exclusive_access", actionType: "full", segment: [0, 0], videoDuration: 300 },
  ]);
  assert.equal(normalized.length, 4);
  assert.equal(normalized.hasExclusiveAccess, true);
  assert.equal(normalized.highlight.start, 120);
  assert.equal(normalized.find((s) => s.uuid === "u2").actionType, "mute");
  assert.equal(normalized.find((s) => s.uuid === "u4").description, "Part 1");
});

// ── 2. Skip Notice + Undo / Reskip Lifecycle ────────────────────────────────

test("2. Skip Notice + Undo + Reskip state machine prevents re-skip loop, supports Reskip, and resets on video change", () => {
  const { doc } = makeFakeDom();
  const win = { location: { hash: "#/watch?v=vidA" } };
  const video = makeFakeVideo(300);
  const toasts = [];
  let activeHandler = null;
  const cfg = {
    enableSponsorBlock: true,
    enableSponsorBlockSponsor: true,
    enableSponsorBlockToasts: true,
    enableSponsorBlockUndoSkip: true,
    enableSponsorBlockBar: false,
    sponsorBlockManualSkips: [],
    sponsorBlockUndoWindowMs: 5000,
  };

  const mod = loadModules(
    [
      "mods/shared/boundedCache.js",
      "mods/features/sponsorblock/fetcher.js",
      "mods/features/sponsorblock/skipper.js",
      "mods/features/sponsorblock/hud.js",
      "mods/features/sponsorblock/controller.js",
      "mods/features/sponsorBlockActions.js",
    ],
    {
      window: win,
      document: doc,
      configRead: (k) => cfg[k],
      getSponsorBlock: () => activeHandler,
      getCurrentVideo: () => video,
      getCurrentPlayer: () => null,
      getVideo: () => video,
      getCurrentTime: ({ video: v }) => (v ? v.currentTime : 0),
      getDuration: ({ video: v }) => (v ? v.duration : 0),
      controllerSeekTo: (target, { video: v }) => {
        v.seeks.push(target);
        v.currentTime = target;
        v.emit("seeked");
      },
      seekTo: (target, { video: v }) => {
        v.seeks.push(target);
        v.currentTime = target;
        return true;
      },
      isAdPlaying: () => false,
      isWatchPageActive: () => true,
      hasOpenOverlayInDom: () => false,
      isTextInputActive: () => false,
      setStyle: () => {},
      removeStyle: () => {},
      OVERLAY_ID: "axotube-sponsorblock-bar-overlay",
      renderSponsorBlockOverlay: () => null,
      clearSponsorBlockOverlay: () => {},
      showToast: (title, msg) => toasts.push(msg),
      t: (key) => key,
      timelyAction: (...args) => ({ args }),
      ButtonRenderer: (...args) => ({ args }),
      getJSON: () => ({ promise: Promise.resolve([]), abort: () => {} }),
      requestJsonWithRetry: null,
    },
  );

  const handler = new mod.SponsorBlockHandler("vidA");
  activeHandler = handler;
  handler.attach(video);
  handler.apply(
    mod.normalize([
      { UUID: "sp-1", category: "sponsor", actionType: "skip", segment: [20, 62], videoDuration: 300 },
    ]),
  );

  // Playback enters sponsor at 20s -> auto-skips to 62s
  video.currentTime = 20.1;
  handler.tick();
  assert.equal(video.currentTime, 62);
  assert.ok(handler.lastSkippedSegment);
  assert.equal(handler.lastSkippedSegment.uuid, "sp-1");
  assert.equal(handler.lastSkippedSegment.durationSec, 42);
  assert.equal(handler.lastUndoneSegment, null);

  // Single native toast displays category, duration (0:42), and Undo hint without duplicate bottom-right HUD
  assert.equal(doc.getElementById(mod.SKIP_NOTICE_HUD_ID), null, "must not mount duplicate bottom-right HUD when showToast is available");
  const skipMsg = toasts[toasts.length - 1] || "";
  assert.ok(skipMsg.includes("Sponsor"), `toast mentions Sponsor: ${skipMsg}`);
  assert.ok(skipMsg.includes("0:42"), `toast includes formatted duration 0:42: ${skipMsg}`);
  assert.ok(skipMsg.includes("Undo"), `toast includes Undo hint: ${skipMsg}`);

  // Press Left (37) within undo window -> seeks back to 20s, sets lastUndoneSegment
  const consumedUndo = mod.handleUndoKeyPress({ keyCode: mod.KEY_LEFT }, handler, {
    window: win,
    document: doc,
    configRead: (k) => cfg[k],
  });
  assert.equal(consumedUndo, true);
  assert.equal(video.currentTime, 20);
  assert.equal(handler.lastSkippedSegment, null);
  assert.ok(handler.lastUndoneSegment);
  assert.equal(handler.lastUndoneSegment.uuid, "sp-1");

  // Native toast updates to Reskip prompt without duplicate bottom-right HUD
  assert.equal(doc.getElementById(mod.SKIP_NOTICE_HUD_ID), null);
  const undoMsg = toasts[toasts.length - 1] || "";
  assert.ok(undoMsg.includes("Reskip"), `toast offers Reskip: ${undoMsg}`);

  // Playing through [20, 62] after Undo MUST NOT re-skip!
  const seeksBefore = video.seeks.length;
  video.currentTime = 25;
  handler.tick();
  video.currentTime = 40;
  handler.tick();
  assert.equal(video.seeks.length, seeksBefore, "segment must not re-skip after Undo");
  assert.equal(video.currentTime, 40);

  // One-press Reskip via sponsorBlockActions.reskipLastSegment() jumps back to 62s
  const reskipped = mod.reskipLastSegment(handler);
  assert.equal(reskipped, true);
  assert.equal(video.currentTime, 62);
  assert.equal(handler.lastUndoneSegment, null);
  assert.ok(handler.lastSkippedSegment);

  // Undo again and trigger Reskip via Right key (KEY_RIGHT = 39)
  assert.equal(handler.tryUndoLastSkip({ fromLeftKey: true }), true);
  assert.equal(video.currentTime, 20);
  assert.ok(handler.lastUndoneSegment);
  const consumedReskipKey = mod.handleUndoKeyPress({ keyCode: mod.KEY_RIGHT }, handler, {
    window: win,
    document: doc,
    configRead: (k) => cfg[k],
  });
  assert.equal(consumedReskipKey, true);
  assert.equal(video.currentTime, 62);

  // Video change / destroy clears state and unmounts HUD
  handler.destroy();
  assert.equal(handler.lastSkippedSegment, null);
  assert.equal(handler.lastUndoneSegment, null);
  assert.equal(doc.getElementById(mod.SKIP_NOTICE_HUD_ID), null);
});

// ── 3. Mute-Only Mode ───────────────────────────────────────────────────────

test("3. Mute-Only Mode mutes inside segment, preserves pre-existing video.muted=true, and restores on exit/seek/destroy", () => {
  const { doc } = makeFakeDom();
  const win = { location: { hash: "#/watch?v=vidMute" } };
  const video = makeFakeVideo(200);
  const cfg = {
    enableSponsorBlock: true,
    enableSponsorBlockSponsor: true,
    enableSponsorBlockInteraction: true,
    enableSponsorBlockBar: false,
    sponsorBlockManualSkips: [],
    sponsorBlockCategoryModes: { sponsor: "mute" },
  };

  const mod = loadModules(
    [
      "mods/shared/boundedCache.js",
      "mods/features/sponsorblock/fetcher.js",
      "mods/features/sponsorblock/skipper.js",
      "mods/features/sponsorblock/hud.js",
      "mods/features/sponsorblock/controller.js",
    ],
    {
      window: win,
      document: doc,
      configRead: (k) => cfg[k],
      getCurrentVideo: () => video,
      getCurrentPlayer: () => null,
      getVideo: () => video,
      getCurrentTime: ({ video: v }) => (v ? v.currentTime : 0),
      getDuration: ({ video: v }) => (v ? v.duration : 0),
      controllerSeekTo: (target, { video: v }) => {
        v.seeks.push(target);
        v.currentTime = target;
      },
      seekTo: () => true,
      isAdPlaying: () => false,
      isWatchPageActive: () => true,
      hasOpenOverlayInDom: () => false,
      isTextInputActive: () => false,
      setStyle: () => {},
      removeStyle: () => {},
      OVERLAY_ID: "axotube-sponsorblock-bar-overlay",
      renderSponsorBlockOverlay: () => null,
      clearSponsorBlockOverlay: () => {},
      showToast: () => {},
      t: (key) => key,
      getJSON: () => ({ promise: Promise.resolve([]), abort: () => {} }),
      requestJsonWithRetry: null,
    },
  );

  const handler = new mod.SponsorBlockHandler("vidMute");
  handler.attach(video);
  handler.apply(
    mod.normalize([
      { UUID: "m-1", category: "sponsor", actionType: "skip", segment: [10, 30], videoDuration: 200 },
      { UUID: "m-2", category: "interaction", actionType: "mute", segment: [50, 70], videoDuration: 200 },
    ]),
  );

  // Case A: User unmuted (video.muted = false) -> enters mute segment [10, 30]
  video.muted = false;
  video.currentTime = 15;
  handler.tick();
  assert.equal(video.seeks.length, 0, "Mute-Only Mode must NOT skip the video");
  assert.equal(video.muted, true, "video muted while inside mute segment");
  const pill = doc.getElementById(mod.MUTE_HUD_ID);
  assert.ok(pill, "mute HUD pill shown");
  assert.ok(pill.textContent.includes("Muted Sponsor"), `pill text: ${pill.textContent}`);
  assert.ok(pill.textContent.includes("15s"), `pill shows remaining seconds: ${pill.textContent}`);

  // Natural exit at 30.2s -> immediately restores muted = false & hides pill
  video.currentTime = 30.2;
  handler.tick();
  assert.equal(video.muted, false, "video unmuted on natural exit");
  assert.equal(doc.getElementById(mod.MUTE_HUD_ID), null, "mute pill removed on exit");

  // Case B: API actionType === "mute" on interaction [50, 70] while TV is ALREADY muted
  video.muted = true;
  video.currentTime = 55;
  handler.tick();
  assert.equal(video.muted, true);
  assert.ok(doc.getElementById(mod.MUTE_HUD_ID));

  // Seeking out of [50, 70] MUST preserve pre-existing video.muted = true!
  video.currentTime = 80;
  video.emit("seeked");
  assert.equal(video.muted, true, "must NOT unmute if user already had TV muted");
  assert.equal(doc.getElementById(mod.MUTE_HUD_ID), null);

  // Case C: destroy() while inside mute segment ALWAYS restores prior mute state
  video.muted = false;
  video.currentTime = 12;
  handler.tick();
  assert.equal(video.muted, true);
  handler.destroy();
  assert.equal(video.muted, false, "destroy() restores mute state");
  assert.equal(doc.getElementById(mod.MUTE_HUD_ID), null);
});

// ── 4. End-of-Video Sleep Timer Mode ────────────────────────────────────────

test("4. End-of-Video Sleep Timer accepts end_of_video, blocks autoplay-next on ended, triggers on SponsorBlock outro end, and cleans up", () => {
  const { doc } = makeFakeDom();
  const win = { location: { hash: "#/watch?v=vidSleep" } };
  const video = makeFakeVideo(120);
  const toasts = [];
  let wakeKeyHandler = null;
  let wakeUnregistered = 0;

  const mod = loadModules(["mods/shared/featureDeps.js", "mods/features/sleepTimer.js"], {
    window: win,
    document: doc,
    configRead: () => false,
    getCurrentVideo: () => video,
    isWatchPageActive: () => true,
    tryDispatchNativeCommand: () => ({ dispatched: false }),
    KEY_PRIORITIES: { MODAL: 10 },
    registerKeyHandler: (opts) => {
      wakeKeyHandler = opts.handler;
      return () => {
        wakeUnregistered++;
        wakeKeyHandler = null;
      };
    },
    showToast: (title, msg) => toasts.push(msg),
    t: (key, fallback) => fallback || key,
  });

  const deps = {
    window: win,
    document: doc,
    configRead: () => false,
    getCurrentVideo: () => video,
    isWatchPageActive: () => true,
    tryDispatchNativeCommand: () => ({ dispatched: false }),
    registerKeyHandler: (opts) => {
      wakeKeyHandler = opts.handler;
      return () => {
        wakeUnregistered++;
        wakeKeyHandler = null;
      };
    },
    showToast: (title, msg) => toasts.push(msg),
    t: (key, fallback) => fallback || key,
  };

  // Supports "end_of_video" alias and HUD readout
  assert.equal(mod.setSleepTimer("end_of_video", deps), true);
  assert.equal(mod.getSleepTimerState().mode, "endOfVideo");
  assert.equal(mod.getSleepTimerHudText(), "Sleep: End of video");
  assert.equal(doc.listenerCount("ended", true), 1);
  assert.equal(doc.listenerCount("axotube:sb:outroEnd", false), 1);

  // Fires on `ended` and blocks YouTube autoplay-next propagation + subsequent play attempts
  let prevented = false;
  let stopped = false;
  let stoppedImm = false;
  doc.dispatchEvent({
    type: "ended",
    target: video,
    preventDefault: () => { prevented = true; },
    stopPropagation: () => { stopped = true; },
    stopImmediatePropagation: () => { stoppedImm = true; },
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(stoppedImm, true);
  assert.equal(video.paused, true);
  assert.equal(video.autoplay, false);
  assert.equal(mod.getSleepTimerState().sleeping, true);
  assert.ok(doc.getElementById(mod.SLEEP_TIMER_OVERLAY_ID));

  // If YouTube autoplay tries to start the next video while sleeping, guard pauses it immediately
  video.paused = false;
  let playBlocked = false;
  doc.dispatchEvent({
    type: "play",
    target: video,
    preventDefault: () => { playBlocked = true; },
    stopPropagation: () => {},
    stopImmediatePropagation: () => {},
  });
  assert.equal(playBlocked, true);
  assert.equal(video.paused, true);

  // Dismiss overlay via wake key
  assert.ok(wakeKeyHandler);
  wakeKeyHandler({ keyCode: 13, isTrusted: true });
  assert.equal(mod.getSleepTimerState().sleeping, false);
  assert.equal(doc.listenerCount("play", true), 0);

  // Fires on SponsorBlock outro auto-skip reaching the end of the video
  video.paused = false;
  assert.equal(mod.setSleepTimer("end_of_video", deps), true);
  doc.dispatchEvent({ type: "axotube:sb:outroEnd", detail: { category: "outro" } });
  assert.equal(video.paused, true);
  assert.equal(mod.getSleepTimerState().sleeping, true);
  mod.dismissSleepOverlay();

  // Cycles cleanly through all presets including endOfVideo and back to off
  assert.equal(mod.getSleepTimerState().mode, "off");
  const seen = [];
  for (let i = 0; i < mod.SLEEP_TIMER_MODES.length; i++) {
    seen.push(mod.cycleSleepTimer(deps));
  }
  assert.ok(seen.includes("endOfVideo"));
  assert.equal(seen[seen.length - 1], "off");

  // Cancel cleans up listeners cleanly
  mod.setSleepTimer("end_of_video", deps);
  assert.equal(doc.listenerCount("ended", true), 1);
  assert.equal(mod.cancelSleepTimer(deps), true);
  assert.equal(doc.listenerCount("ended", true), 0);
  assert.equal(doc.listenerCount("axotube:sb:outroEnd", false), 0);
  assert.equal(mod.getSleepTimerState().active, false);
});

// ── 5. Chapter-Bar Color Rendering + CSS Safety ─────────────────────────────

test("5. Chapter-bar rendering aligns to chapter track bounds, uses v6 colors, mute stripes, highlight pin, and zero unsupported CSS", () => {
  const { doc, makeEl } = makeFakeDom();

  const ch1 = makeEl("DIV", { left: 10, right: 500, top: 0, bottom: 8, width: 490, height: 8 }, []);
  ch1.setAttribute("idomkey", "chapter-0");
  const ch2 = makeEl("DIV", { left: 504, right: 990, top: 0, bottom: 8, width: 486, height: 8 }, []);
  ch2.setAttribute("idomkey", "chapter-1");
  const chaptersBar = makeEl("YTLR-MULTI-MARKERS-PLAYER-BAR-RENDERER", { left: 0, right: 1000, top: 0, bottom: 8, width: 1000, height: 8 }, [ch1, ch2]);
  chaptersBar.querySelectorAll = (sel) => (sel.includes("chapter-") ? [ch1, ch2] : []);
  const pb = makeEl("YTLR-PROGRESS-BAR", { left: 0, right: 1000, top: 0, bottom: 65, width: 1000, height: 65 }, [chaptersBar]);
  pb.querySelector = (sel) => (sel === "ytlr-multi-markers-player-bar-renderer" ? chaptersBar : null);

  doc.querySelector = (sel) => {
    if (sel === "ytlr-progress-bar") return pb;
    if (sel === "ytlr-multi-markers-player-bar-renderer") return chaptersBar;
    return null;
  };
  doc.querySelectorAll = (sel) => (sel.includes("ytlr-multi-markers-player-bar-renderer") ? [ch1, ch2] : []);

  const mod = loadModules(["mods/features/sponsorBlockBar.js"], {
    document: doc,
    PlayerController: null,
    YT_SELECTORS: { progressBar: ["ytlr-progress-bar"] },
    queryOne: (key, d) => (key === "progressBar" ? d.querySelector("ytlr-progress-bar") : null),
  });

  // Verify exact v6 color table
  assert.equal(mod.SEGMENT_COLORS.sponsor, "#00d400");
  assert.equal(mod.SEGMENT_COLORS.intro, "#00ffff");
  assert.equal(mod.SEGMENT_COLORS.outro, "#0202ed");
  assert.equal(mod.SEGMENT_COLORS.interaction, "#cc00ff");
  assert.equal(mod.SEGMENT_COLORS.selfpromo, "#ffff00");
  assert.equal(mod.SEGMENT_COLORS.preview, "#008fd6");
  assert.equal(mod.SEGMENT_COLORS.filler, "#7300ff");
  assert.equal(mod.SEGMENT_COLORS.music_offtopic, "#ff9900");
  assert.equal(mod.SEGMENT_COLORS.poi_highlight, "#ff1684");
  assert.equal(mod.SEGMENT_COLORS.exclusive_access, "#008a5c");
  assert.equal(mod.SEGMENT_COLORS.chapter, "#ffd700");

  const overlay = mod.renderSponsorBlockOverlay(
    [
      { category: "sponsor", start: 10, end: 30, mode: "skip" },
      { category: "music_offtopic", start: 40, end: 60, mode: "mute" },
      { category: "poi_highlight", start: 75, end: 75, mode: "highlight" },
    ],
    100,
    doc,
  );

  assert.ok(overlay);
  assert.equal(overlay.parentNode, chaptersBar);
  assert.equal(overlay.getAttribute("data-has-chapters"), "true");
  assert.equal(overlay.style.left, "10px");
  assert.equal(overlay.style.right, "10px");
  assert.equal(overlay.style.top, "auto");
  assert.equal(overlay.style.height, "40%");
  assert.equal(overlay.style.pointerEvents, "none");
  assert.equal(overlay.style.zIndex, "3");

  // Native chapters preserved
  assert.ok(chaptersBar.children.includes(ch1));
  assert.ok(chaptersBar.children.includes(ch2));

  // Verify segment positioning, colors, mute stripes, and highlight pin
  const marks = overlay.children;
  assert.equal(marks.length, 3);
  const sponsorMark = marks.find((m) => m.getAttribute("data-category") === "sponsor");
  const muteMark = marks.find((m) => m.getAttribute("data-category") === "music_offtopic");
  const hlMark = marks.find((m) => m.getAttribute("data-category") === "poi_highlight");

  assert.equal(sponsorMark.style.left, "10%");
  assert.equal(sponsorMark.style.width, "20%");
  assert.equal(sponsorMark.style.backgroundColor, "#00d400");

  assert.equal(muteMark.style.left, "40%");
  assert.equal(muteMark.style.width, "20%");
  assert.equal(muteMark.style.backgroundColor, "#ff9900");
  assert.equal(muteMark.getAttribute("data-mode"), "mute");
  assert.ok(muteMark.className.includes("axotube-sb-mute"));
  assert.ok(muteMark.style.backgroundImage.includes("repeating-linear-gradient"));
  assert.ok(muteMark.style.borderTop);

  assert.equal(hlMark.style.left, "75%");
  assert.equal(hlMark.style.width, "3px");
  assert.equal(hlMark.style.backgroundColor, "#ff1684");
  assert.equal(hlMark.getAttribute("data-marker"), "pin");
  assert.ok(hlMark.style.boxShadow);

  // Verify zero unsupported CSS and zero em-dashes across all owned source files
  const ownedFiles = [
    "mods/features/sponsorblock.js",
    "mods/features/sponsorblock/fetcher.js",
    "mods/features/sponsorblock/skipper.js",
    "mods/features/sponsorblock/hud.js",
    "mods/features/sponsorblock/controller.js",
    "mods/features/sponsorBlockBar.js",
    "mods/features/sponsorBlockActions.js",
    "mods/features/sleepTimer.js",
  ];
  for (const rel of ownedFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    assert.equal(src.includes("\u2014"), false, `${rel} must contain zero em-dashes`);
    assert.equal(/\binset\s*:/.test(codeOnly), false, `${rel} must not use CSS inset`);
    assert.equal(/\bbackdrop-filter\b|backdropFilter/.test(codeOnly), false, `${rel} must not use backdrop-filter`);
    assert.equal(/\bclamp\s*\(/.test(codeOnly), false, `${rel} must not use CSS clamp()`);
  }
});
