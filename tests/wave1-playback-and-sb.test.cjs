"use strict";

const test = require("node:test");
const { injectRuntimeBuses } = require("./support/runtime-buses.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function stripModuleSyntax(src) {
  return src
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+default\s+/gm, "")
    .replace(/^\s*export\s+(?:const|let)\s+/gm, "var ").replace(/^\s*export\s+(?=(?:async\s+)?(?:function|var|class)\b)/gm, "")
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, "");
}

function loadModInVm(relPath, extraGlobals = {}) {
  const paths = Array.isArray(relPath) ? relPath : [relPath];
  const src = paths.map((p) => stripModuleSyntax(read(p))).join("\n");
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    RegExp,
    Error,
    TypeError,
    Promise,
    isFinite,
    parseFloat,
    parseInt,
    configRead: () => undefined,
    configWrite: () => {},
    configChangeEmitter: null,
    showToast: () => {},
    t: (k, fb) => (typeof fb === "string" ? fb : k),
    PlayerController: null,
    getCurrentVideo: () => null,
    getCurrentPlayer: () => null,
    getPlayerVideoId: () => null,
    watchVideo: () => () => {},
    isWatchPageActive: () => false,
    hasOpenOverlayInDom: () => false,
    queryOne: () => null,
    YT_SELECTORS: undefined,
    showVideoDetailsModal: () => {},
    toggleAudioMode: () => false,
    jumpToHighlight: () => false,
    undoLastSkip: () => false,
    jumpToLiveEdge: () => false,
    cycleCinemaZoom: () => false,
    cycleLoopMode: () => false,
    getLoopMode: () => "off",
    ...extraGlobals,
  };
  const ctx = injectRuntimeBuses(vm.createContext(sandbox));
  if (relPath !== "mods/shared/ytSelectors.js") {
    vm.runInContext(stripModuleSyntax(read("mods/shared/ytSelectors.js")), ctx, { filename: "mods/shared/ytSelectors.js" });
    if (extraGlobals.isWatchPageActive) ctx.isWatchPageActive = extraGlobals.isWatchPageActive;
    else ctx.isWatchPageActive = sandbox.isWatchPageActive;
  }
  vm.runInContext(stripModuleSyntax(read("mods/shared/featureDeps.js")), ctx, { filename: "mods/shared/featureDeps.js" });
  vm.runInContext(src, ctx, { filename: paths[paths.length - 1] });
  return sandbox;
}

// ── Feature 1: SponsorBlock End-of-Video Autoplay Fix ────────────────────────
test("Feature 1: SponsorBlock clamps end-of-video outro/sponsor/selfpromo/interaction/preview to duration - 1 without altering mid-video segments", () => {
  const mod = loadModInVm("mods/features/sponsorblock/skipper.js");
  const { computeJumpTarget, END_CLAMP_S, END_AUTOPLAY_MARGIN_S } = mod;

  assert.equal(END_CLAMP_S, 1);
  assert.equal(END_AUTOPLAY_MARGIN_S, 1.5);

  const duration = 300;
  // Exact end-of-video outro -> clamped to duration - 1 (299)
  const outroAtEnd = [{ key: "k1", uuid: "u1", category: "outro", start: 280, end: 300, mode: "skip" }];
  assert.equal(computeJumpTarget(outroAtEnd, 0, 280, duration).to, 299);

  // Within 1.5s of duration for sponsor/selfpromo/interaction/preview -> clamped to 299
  for (const cat of ["outro", "sponsor", "selfpromo", "interaction", "preview"]) {
    const segs = [{ key: "k", uuid: "u", category: cat, start: 285, end: 298.7, mode: "skip" }];
    assert.equal(
      computeJumpTarget(segs, 0, 285, duration).to,
      299,
      `${cat} ending within 1.5s of duration clamps to duration - 1`,
    );
  }

  // Segment exceeding duration -> clamped to duration - 1
  const overflowSeg = [{ key: "k2", uuid: "u2", category: "outro", start: 290, end: 305, mode: "skip" }];
  assert.equal(computeJumpTarget(overflowSeg, 0, 290, duration).to, 299);

  // Very short video (duration = 0.5) -> clamped to Math.max(0, duration - 1) = 0
  const tinySeg = [{ key: "k3", uuid: "u3", category: "outro", start: 0, end: 0.5, mode: "skip" }];
  assert.equal(computeJumpTarget(tinySeg, 0, 0, 0.5).to, 0);

  // Mid-video segments MUST NOT be altered
  const midSponsor = [{ key: "k4", uuid: "u4", category: "sponsor", start: 40, end: 95.4, mode: "skip" }];
  assert.equal(computeJumpTarget(midSponsor, 0, 40, duration).to, 95.4);

  const nearEndButOutsideMargin = [
    { key: "k5", uuid: "u5", category: "sponsor", start: 270, end: 295, mode: "skip" },
  ];
  assert.equal(computeJumpTarget(nearEndButOutsideMargin, 0, 270, duration).to, 295);
});

// ── Feature 2: Fix Chapters Missing with SponsorBlock (+ Zero CSS Overlap) ───
test("Feature 2: SponsorBlock overlay preserves native chapter nodes and enforces pointer-events: none and non-overlapping z-index", () => {
  const mod = loadModInVm("mods/features/sponsorBlockBar.js", {
    queryOne: (key, doc) => doc.querySelector('ytlr-multi-markers-player-bar-renderer [idomkey="progress-bar"]'),
  });
  const { renderSponsorBlockOverlay, clearSponsorBlockOverlay, OVERLAY_ID } = mod;

  function makeEl(tag) {
    const attrs = {};
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      id: "",
      className: "",
      style: {},
      parentNode: null,
      children,
      get firstChild() {
        return children[0] || null;
      },
      setAttribute(k, v) {
        attrs[k] = String(v);
      },
      getAttribute(k) {
        return attrs[k] || null;
      },
      removeAttribute(k) {
        delete attrs[k];
      },
      appendChild(child) {
        child.parentNode = el;
        children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx !== -1) children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      querySelector(sel) {
        if (sel === '[idomkey^="chapter-"]') {
          return children.find((c) => (c.getAttribute("idomkey") || "").startsWith("chapter-")) || null;
        }
        return null;
      },
    };
    return el;
  }

  const barContainer = makeEl("div");
  const chapter1 = makeEl("div");
  chapter1.setAttribute("idomkey", "chapter-0");
  const chapter2 = makeEl("div");
  chapter2.setAttribute("idomkey", "chapter-1");
  barContainer.appendChild(chapter1);
  barContainer.appendChild(chapter2);

  const doc = {
    createElement: (tag) => makeEl(tag),
    querySelector: (sel) => (sel.includes("progress-bar") || sel.includes("ytlr-multi-markers-player-bar-renderer") ? barContainer : null),
    getElementById: (id) => barContainer.children.find((c) => c.id === id) || null,
  };

  const overlay = renderSponsorBlockOverlay(
    [{ category: "sponsor", start: 20, end: 50 }],
    200,
    doc,
  );

  assert.ok(overlay, "overlay created");
  assert.equal(overlay.id, OVERLAY_ID);
  assert.equal(overlay.style.pointerEvents, "none");
  assert.equal(overlay.style.zIndex, "1");
  assert.equal(overlay.getAttribute("data-has-chapters"), "true");
  assert.equal(overlay.style.top, "auto");
  assert.equal(overlay.style.height, "40%");

  // Native chapter markers MUST still be present and untouched
  assert.ok(barContainer.children.includes(chapter1), "chapter-0 preserved");
  assert.ok(barContainer.children.includes(chapter2), "chapter-1 preserved");
  assert.notEqual(chapter1.style.display, "none");
  assert.notEqual(chapter2.style.display, "none");

  // Clearing overlay MUST NOT remove native chapters
  clearSponsorBlockOverlay(doc);
  assert.equal(doc.getElementById(OVERLAY_ID), null);
  assert.equal(barContainer.children.length, 2);
  assert.ok(barContainer.children.includes(chapter1));
  assert.ok(barContainer.children.includes(chapter2));

  // Verify ui.css has proper z-index layering & pointer-events: none
  const uiCss = read("mods/ui/ui.css");
  assert.match(uiCss, /#axotube-sponsorblock-bar-overlay[\s\S]*pointer-events:\s*none\s*!important/);
  assert.match(uiCss, /ytlr-multi-markers-player-bar-renderer[\s\S]*z-index:\s*3\s*!important/);
  assert.match(uiCss, /ytlr-playhead[\s\S]*z-index:\s*4\s*!important/);
});

// ── Feature 3: Cinema Zoom (Ultrawide Crop Mode) ─────────────────────────────
test("Feature 3: Cinema Zoom cycles default -> zoom -> stretch -> default, skips inline previews, and resets on watch exit / destroy", () => {
  const mod = loadModInVm("mods/features/cinemaZoom.js");
  const {
    initCinemaZoom,
    destroyCinemaZoom,
    cycleCinemaZoom,
    setCinemaZoom,
    getCinemaZoom,
  } = mod;

  const cfg = { cinemaZoomMode: "default" };
  const toasts = [];
  const hashListeners = [];
  let onWatch = true;

  const container = { tagName: "DIV", style: { overflow: "visible" } };
  const watchVideo = {
    tagName: "VIDEO",
    parentNode: container,
    style: { transform: "", transformOrigin: "", objectFit: "" },
    closest: () => null,
  };
  const previewVideo = {
    tagName: "VIDEO",
    parentNode: { tagName: "YTLR-INLINE-PREVIEW-PLAYER", style: {} },
    style: { transform: "", transformOrigin: "", objectFit: "" },
    closest: (sel) => (sel.includes("inline-preview") ? {} : null),
  };

  let activeVideo = watchVideo;
  const mockWin = {
    location: { hash: "#/watch?v=abc123" },
    addEventListener: (ev, fn) => {
      if (ev === "hashchange") hashListeners.push(fn);
    },
    removeEventListener: (ev, fn) => {
      const i = hashListeners.indexOf(fn);
      if (i !== -1) hashListeners.splice(i, 1);
    },
  };
  const mockPc = { on: () => () => {} };
  const deps = {
    window: mockWin,
    document: { querySelectorAll: () => [activeVideo] },
    configRead: (k) => cfg[k],
    configWrite: (k, v) => {
      cfg[k] = v;
    },
    configChangeEmitter: null,
    playerController: mockPc,
    getCurrentVideo: () => activeVideo,
    isWatchPageActive: () => onWatch,
    showToast: (title, msg) => toasts.push({ title, msg }),
    t: (k, fb) => (typeof fb === "string" ? fb : k),
  };

  initCinemaZoom(deps);
  assert.equal(getCinemaZoom(), "default");
  assert.equal(watchVideo.style.transform, "");

  // Cycle 1: default -> zoom
  assert.equal(cycleCinemaZoom(deps), "zoom");
  assert.equal(cfg.cinemaZoomMode, "zoom");
  assert.equal(watchVideo.style.transform, "scale(1.2)");
  assert.equal(container.style.overflow, "hidden");

  // Cycle 2: zoom -> stretch
  assert.equal(cycleCinemaZoom(deps), "stretch");
  assert.equal(cfg.cinemaZoomMode, "stretch");
  assert.equal(watchVideo.style.objectFit, "fill");
  assert.equal(watchVideo.style.transform, "scaleX(1.333)");
  assert.equal(container.style.overflow, "hidden");

  // Leaving watch page resets transform & container overflow cleanly
  onWatch = false;
  hashListeners.forEach((fn) => fn());
  assert.equal(watchVideo.style.transform, "");
  assert.equal(watchVideo.style.objectFit, "");
  assert.equal(container.style.overflow, "visible");

  // Inline preview video is NEVER transformed even if mode is zoom
  onWatch = true;
  activeVideo = previewVideo;
  setCinemaZoom("zoom", deps);
  assert.equal(previewVideo.style.transform, "");

  // Restore watch video, apply zoom, then destroyCinemaZoom resets cleanly
  activeVideo = watchVideo;
  setCinemaZoom("zoom", deps);
  assert.equal(watchVideo.style.transform, "scale(1.2)");
  destroyCinemaZoom();
  assert.equal(watchVideo.style.transform, "");
  assert.equal(container.style.overflow, "visible");
  assert.equal(hashListeners.length, 0);
});

// ── Feature 4: Start-From-Zero Playback ──────────────────────────────────────
test("Feature 4: Start-From-Zero resets resumed watch video once per videoId without undoing manual seeks", () => {
  const mod = loadModInVm("mods/features/playbackTweaks.js");
  const { initPlaybackTweaks, destroyPlaybackTweaks, getLastResetVideoId } = mod;

  const listeners = {};
  const mockPc = {
    on: (ev, fn) => {
      listeners[ev] = listeners[ev] || [];
      listeners[ev].push(fn);
      return () => {
        listeners[ev] = listeners[ev].filter((f) => f !== fn);
      };
    },
  };
  const emit = (ev, payload) => {
    (listeners[ev] || []).forEach((fn) => fn(payload));
  };

  let enabled = true;
  let onWatch = true;
  const video = { currentTime: 42, duration: 300, closest: () => null };
  const mockWin = { location: { hash: "#/watch?v=vidA", search: "" } };

  initPlaybackTweaks({
    window: mockWin,
    document: {},
    configRead: (k) => (k === "enableStartFromZero" ? enabled : false),
    playerController: mockPc,
    getCurrentVideo: () => video,
    getCurrentPlayer: () => null,
    getPlayerVideoId: () => null,
    isWatchPageActive: () => onWatch,
    getLoopMode: () => "off",
  });

  // Resumed at 42s (> 5s) -> resets to 0 once
  emit("play", { videoId: "vidA", video });
  assert.equal(video.currentTime, 0);
  assert.equal(getLastResetVideoId(), "vidA");

  // Manual seek later in the SAME video MUST NOT be undone
  video.currentTime = 120;
  emit("timeTick", { videoId: "vidA", video });
  assert.equal(video.currentTime, 120);

  // New video resumed at 85s -> resets to 0
  mockWin.location.hash = "#/watch?v=vidB";
  video.currentTime = 85;
  emit("play", { videoId: "vidB", video });
  assert.equal(video.currentTime, 0);
  assert.equal(getLastResetVideoId(), "vidB");

  // Fresh video starting naturally at 2s -> does not reset, and playing past 5s does not snap back
  mockWin.location.hash = "#/watch?v=vidC";
  video.currentTime = 2;
  emit("timeTick", { videoId: "vidC", video });
  assert.equal(video.currentTime, 2);
  video.currentTime = 6.5;
  emit("timeTick", { videoId: "vidC", video });
  assert.equal(video.currentTime, 6.5);

  // Disabled setting -> does not reset
  enabled = false;
  mockWin.location.hash = "#/watch?v=vidD";
  video.currentTime = 50;
  emit("play", { videoId: "vidD", video });
  assert.equal(video.currentTime, 50);

  destroyPlaybackTweaks();
});

// ── Feature 5: Loop Button Near Player (Off / 1× / ∞) ────────────────────────
test("Feature 5: Video Loop cycles off -> single (1×) -> infinite (∞), loops before end, resets single on loop & video change", () => {
  const mod = loadModInVm("mods/features/videoLoop.js");
  const {
    initVideoLoop,
    destroyVideoLoop,
    cycleLoopMode,
    getLoopMode,
    setLoopMode,
    getLoopButtonLabel,
  } = mod;

  let fakeNow = 1000;
  const videoListeners = {};
  let playCalls = 0;
  const video = {
    currentTime: 0,
    duration: 100,
    closest: () => null,
    play: () => {
      playCalls += 1;
      return Promise.resolve();
    },
    addEventListener: (ev, fn) => {
      videoListeners[ev] = videoListeners[ev] || [];
      videoListeners[ev].push(fn);
    },
    removeEventListener: (ev, fn) => {
      videoListeners[ev] = (videoListeners[ev] || []).filter((f) => f !== fn);
    },
  };

  const hashListeners = [];
  const mockWin = {
    location: { hash: "#/watch?v=loopVid1" },
    addEventListener: (ev, fn) => {
      if (ev === "hashchange") hashListeners.push(fn);
    },
    removeEventListener: (ev, fn) => {
      const i = hashListeners.indexOf(fn);
      if (i !== -1) hashListeners.splice(i, 1);
    },
  };

  const toasts = [];
  const deps = {
    window: mockWin,
    document: {},
    playerController: { on: () => () => {} },
    watchVideo: (cb) => {
      cb(video);
      return () => {};
    },
    getCurrentVideo: () => video,
    isWatchPageActive: () => true,
    showToast: (title, msg) => toasts.push({ title, msg }),
    t: (k, fb) => (typeof fb === "string" ? fb : k),
    now: () => fakeNow,
  };

  initVideoLoop(deps);
  assert.equal(getLoopMode(), "off");
  assert.equal(getLoopButtonLabel(() => ""), "Loop: Off");

  // Cycle off -> single (1×)
  assert.equal(cycleLoopMode(deps), "single");
  assert.equal(getLoopButtonLabel(() => ""), "Loop: 1×");

  // Near end-of-video (duration - currentTime = 0.3 <= 0.5) -> seeks to 0, calls play, resets single -> off
  video.currentTime = 99.7;
  videoListeners.timeupdate.forEach((fn) => fn());
  assert.equal(video.currentTime, 0);
  assert.equal(playCalls, 1);
  assert.equal(getLoopMode(), "off", "single mode resets to off after 1 loop");

  // Second time near end with mode now off -> does NOT loop
  fakeNow += 2000;
  video.currentTime = 99.8;
  videoListeners.timeupdate.forEach((fn) => fn());
  assert.equal(video.currentTime, 99.8);
  assert.equal(playCalls, 1);

  // Cycle off -> single -> infinite (∞)
  cycleLoopMode(deps);
  assert.equal(cycleLoopMode(deps), "infinite");
  assert.equal(getLoopButtonLabel(() => ""), "Loop: ∞");

  // Infinite loops repeatedly (via timeupdate AND ended fallback)
  fakeNow += 2000;
  video.currentTime = 99.6;
  videoListeners.timeupdate.forEach((fn) => fn());
  assert.equal(video.currentTime, 0);
  assert.equal(playCalls, 2);
  assert.equal(getLoopMode(), "infinite");

  fakeNow += 2000;
  video.currentTime = 100;
  videoListeners.ended.forEach((fn) => fn());
  assert.equal(video.currentTime, 0);
  assert.equal(playCalls, 3);
  assert.equal(getLoopMode(), "infinite");

  // Changing video resets "single" mode to "off"
  setLoopMode("single");
  mockWin.location.hash = "#/watch?v=loopVid2";
  hashListeners.forEach((fn) => fn());
  assert.equal(getLoopMode(), "off");

  destroyVideoLoop();
});

// ── Feature 6: Go Home / Minimize When Video Ends ────────────────────────────
test("Feature 6: Go Home on Video End navigates to #/ only when watch active, loop off, no pending queue, and not in playlist", () => {
  const mod = loadModInVm("mods/features/playbackTweaks.js");
  const { handleGoHomeOnVideoEnd } = mod;

  function makeEnv(overrides = {}) {
    const endScreen = { style: { display: "block" } };
    const win = {
      location: {
        hash: overrides.hash !== undefined ? overrides.hash : "#/watch?v=vid1",
        search: overrides.search !== undefined ? overrides.search : "",
      },
      queuedVideos:
        overrides.queuedVideos !== undefined
          ? overrides.queuedVideos
          : { videos: [], currentIndex: -1, lastVideoId: null },
    };
    const doc = {
      querySelectorAll: () => [endScreen],
    };
    const deps = {
      window: win,
      document: doc,
      configRead: (k) =>
        k === "enableGoHomeOnVideoEnd"
          ? overrides.enabled !== undefined
            ? overrides.enabled
            : true
          : false,
      isWatchPageActive: () => (overrides.onWatch !== undefined ? overrides.onWatch : true),
      getLoopMode: () => (overrides.loopMode !== undefined ? overrides.loopMode : "off"),
      getCurrentVideo: () => ({ closest: () => null }),
    };
    return { win, endScreen, deps };
  }

  // Happy path: all conditions met -> navigates to #/ and hides endscreen
  const okEnv = makeEnv();
  assert.equal(handleGoHomeOnVideoEnd({}, okEnv.deps), true);
  assert.equal(okEnv.win.location.hash, "#/");
  assert.equal(okEnv.endScreen.style.display, "none");

  // Blocked when loop is active ("single" or "infinite")
  const loopEnv = makeEnv({ loopMode: "infinite" });
  assert.equal(handleGoHomeOnVideoEnd({}, loopEnv.deps), false);
  assert.equal(loopEnv.win.location.hash, "#/watch?v=vid1");

  // Blocked when AxoTube queue has a pending video
  const queueEnv = makeEnv({
    queuedVideos: { videos: [{ tileRenderer: { contentId: "next1" } }], currentIndex: -1 },
  });
  assert.equal(handleGoHomeOnVideoEnd({}, queueEnv.deps), false);
  assert.equal(queueEnv.win.location.hash, "#/watch?v=vid1");

  // Allowed when queue is already at its last item (no pending next video)
  const queueDoneEnv = makeEnv({
    queuedVideos: { videos: [{ tileRenderer: { contentId: "vid1" } }], currentIndex: 0 },
  });
  assert.equal(handleGoHomeOnVideoEnd({}, queueDoneEnv.deps), true);
  assert.equal(queueDoneEnv.win.location.hash, "#/");

  // Blocked when in a playlist (list= in hash or search)
  const playlistHashEnv = makeEnv({ hash: "#/watch?v=vid1&list=PL12345" });
  assert.equal(handleGoHomeOnVideoEnd({}, playlistHashEnv.deps), false);
  assert.equal(playlistHashEnv.win.location.hash, "#/watch?v=vid1&list=PL12345");

  const playlistSearchEnv = makeEnv({ search: "?list=PL999" });
  assert.equal(handleGoHomeOnVideoEnd({}, playlistSearchEnv.deps), false);

  // Blocked when not on watch page or disabled
  const notWatchEnv = makeEnv({ onWatch: false });
  assert.equal(handleGoHomeOnVideoEnd({}, notWatchEnv.deps), false);

  const disabledEnv = makeEnv({ enabled: false });
  assert.equal(handleGoHomeOnVideoEnd({}, disabledEnv.deps), false);
});

// ── Wiring & Shortcuts Verification ──────────────────────────────────────────
test("Wave 1 wiring: remoteShortcuts, resolveCommand, customUI, settings-manifest, en.json, and userScript", () => {
  const rsMod = loadModInVm(["mods/platforms/shared/remoteShortcuts/helpers.js", "mods/platforms/shared/remoteShortcuts/handlers.js", "mods/platforms/shared/remoteShortcuts.js"], {
    isWatchPageActive: (w) => !!(w && w.location && /^#\/watch/i.test(w.location.hash)),
  });
  const { REMOTE_SHORTCUT_ACTIONS, dispatchShortcutAction } = rsMod;

  assert.ok(REMOTE_SHORTCUT_ACTIONS.includes("cycleCinemaZoom"));
  assert.ok(REMOTE_SHORTCUT_ACTIONS.includes("cycleLoop"));

  let zoomCalled = 0;
  let loopCalled = 0;
  const mockWin = { location: { hash: "#/watch?v=test1" } };
  assert.equal(
    dispatchShortcutAction("cycleCinemaZoom", {
      window: mockWin,
      document: null,
      cycleCinemaZoom: () => {
        zoomCalled += 1;
      },
      showToast: () => {},
    }),
    true,
  );
  assert.equal(zoomCalled, 1);

  assert.equal(
    dispatchShortcutAction("cycleLoop", {
      window: mockWin,
      document: null,
      cycleLoopMode: () => {
        loopCalled += 1;
      },
      showToast: () => {},
    }),
    true,
  );
  assert.equal(loopCalled, 1);

  const manifest = JSON.parse(read("settings-manifest.json"));
  assert.equal(manifest.settings.cinemaZoomMode.default, "default");
  assert.deepEqual(manifest.settings.cinemaZoomMode.enum, ["default", "zoom", "stretch"]);
  assert.equal(manifest.settings.enableStartFromZero.default, false);
  assert.equal(manifest.settings.enableGoHomeOnVideoEnd.default, false);

  const rcSrc = read("mods/resolveCommand.js");
  assert.ok(rcSrc.includes("AXO_CYCLE_CINEMA_ZOOM"));
  assert.ok(rcSrc.includes("AXO_CYCLE_LOOP"));

  const cuiSrc = read("mods/ui/customUI.js");
  assert.ok(cuiSrc.includes("TRANSPORT_CONTROLS_BUTTON_TYPE_LOOP"));
  assert.ok(cuiSrc.includes("AXO_CYCLE_LOOP"));

  const usSrc = read("mods/userScript.js");
  assert.ok(usSrc.includes("initCinemaZoom"));
  assert.ok(usSrc.includes("initVideoLoop"));
  assert.ok(usSrc.includes("initPlaybackTweaks"));
});

test("Player bar buttons (Chapters, Cinema Zoom, Loop) auto-hide from Three-Dots, Audio-Only is in Three-Dots, and live badge is removed", () => {
  const cuiSrc = fs.readFileSync(path.join(ROOT, "mods/ui/customUI.js"), "utf8");
  const rcSrc = fs.readFileSync(path.join(ROOT, "mods/resolveCommand.js"), "utf8");
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "settings-manifest.json"), "utf8"));

  assert.ok(cuiSrc.includes("TRANSPORT_CONTROLS_BUTTON_TYPE_CHAPTERS"), "Chapters button wired in customUI");
  assert.ok(cuiSrc.includes("TRANSPORT_CONTROLS_BUTTON_TYPE_CINEMA_ZOOM"), "Cinema Zoom button wired in customUI");
  assert.ok(cuiSrc.includes('configRead("enableLoopButton") === true'), "Loop button opt-in gated by enableLoopButton");
  assert.ok(rcSrc.includes("if (!loopOnBar)"), "Loop hidden from Three-Dots when on player bar");
  assert.ok(rcSrc.includes("if (!cinemaZoomOnBar)"), "Cinema Zoom hidden from Three-Dots when on player bar");
  assert.ok(rcSrc.includes("!chaptersOnBar"), "Chapters hidden from Three-Dots when on player bar");
  assert.ok(rcSrc.includes("AXO_TOGGLE_AUDIO_MODE"), "Audio-Only Mode available in Three-Dots");
  assert.equal(manifest.settings.enableLiveEdgeSync, undefined, "Behind-live badge removed from settings manifest");
  assert.ok(manifest.settings.enableChaptersButton, "enableChaptersButton in manifest");
  assert.ok(manifest.settings.enableCinemaZoomButton, "enableCinemaZoomButton in manifest");
  assert.ok(manifest.settings.enableLoopButton, "enableLoopButton in manifest");
});
