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

function encodeProto3Xtags(entries) {
  const bytes = [];
  function writeVarint(n) {
    let v = n >>> 0;
    while (v >= 0x80) {
      bytes.push((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    bytes.push(v);
  }
  for (const [k, v] of entries) {
    const kb = Buffer.from(k, "utf8");
    const vb = Buffer.from(v, "utf8");
    const inner = [];
    inner.push(0x0a, kb.length, ...kb);
    inner.push(0x12, vb.length, ...vb);
    bytes.push(0x0a);
    writeVarint(inner.length);
    bytes.push(...inner);
  }
  return Buffer.from(bytes).toString("base64");
}

function makeFakeTimers() {
  let nextId = 1;
  let now = 100000;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, at: now + Math.max(0, ms || 0), interval: null });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => {
      const id = nextId++;
      const step = Math.max(16, ms || 16);
      timers.set(id, { fn, at: now + step, interval: step });
      return id;
    },
    clearInterval: (id) => timers.delete(id),
    advance(ms) {
      const target = now + ms;
      while (true) {
        let earliest = null;
        for (const [id, entry] of timers.entries()) {
          if (entry.at <= target && (!earliest || entry.at < earliest.entry.at)) {
            earliest = { id, entry };
          }
        }
        if (!earliest) break;
        now = earliest.entry.at;
        if (earliest.entry.interval !== null) {
          earliest.entry.at = now + earliest.entry.interval;
        } else {
          timers.delete(earliest.id);
        }
        earliest.entry.fn();
      }
      now = target;
    },
  };
}

test("xtagsDecoder: plain k=v, proto3 base64, atob fallback, and helper predicates", () => {
  const ctx = loadMod("mods/shared/xtagsDecoder.js", { atob: undefined });

  const plain = ctx.decodeXtags("acont=dubbed-auto:lang=en:drc=1");
  assert.equal(plain.acont, "dubbed-auto");
  assert.equal(plain.lang, "en");
  assert.equal(plain.drc, "1");

  const sr = ctx.decodeXtags("CgcKAnNyEgEx");
  assert.equal(sr.sr, "1");
  assert.equal(ctx.isAiSuperResolutionFormat({ xtags: "CgcKAnNyEgEx" }), true);
  assert.equal(ctx.isAiSuperResolutionFormat({ xtags: "upscaled=1" }), true);
  assert.equal(ctx.isAiSuperResolutionFormat({ xtags: "sr=1" }), true);
  assert.equal(ctx.isAiSuperResolutionFormat({ xtags: "sr=0" }), false);

  const dubB64 = encodeProto3Xtags([["acont", "dubbed-auto"], ["drc", "1"]]);
  assert.equal(ctx.isAutoDubbedXtags(dubB64), true);
  assert.equal(ctx.isOriginalXtags(dubB64), false);
  assert.equal(ctx.isDrcXtags(dubB64), true);

  const origB64 = encodeProto3Xtags([["acont", "original"]]);
  assert.equal(ctx.isOriginalXtags(origB64), true);
  assert.equal(ctx.isAutoDubbedXtags(origB64), false);
  assert.equal(ctx.isDrcXtags(origB64), false);

  assert.equal(ctx.isAutoDubbedXtags("acont=dubbed"), true);
});

test("streamFormats: flag-gated blockAiSuperResolution and canPlayType black-screen guard", () => {
  const cfg = { blockAiSuperResolution: true };
  let canPlayMap = {};
  const ctx = loadMod(["mods/shared/xtagsDecoder.js", "mods/features/streamFormats.js"], {
    configRead: (k) => cfg[k],
    document: {
      querySelector: () => ({
        canPlayType: (mime) => canPlayMap[mime] || "",
      }),
    },
  });

  // 1. Strips AI-upscaled video when non-upscaled video remains.
  const r1 = {
    streamingData: {
      adaptiveFormats: [
        { mimeType: 'video/webm; codecs="vp9"', xtags: "CgcKAnNyEgEx", height: 1080 },
        { mimeType: 'video/mp4; codecs="avc1.640028"', height: 1080 },
        { mimeType: 'audio/mp4; codecs="mp4a.40.2"' },
      ],
    },
  };
  ctx.applyStreamFormatFilter(r1, "any", "resolution");
  assert.equal(r1.streamingData.adaptiveFormats.length, 2);
  assert.equal(r1.streamingData.adaptiveFormats[0].mimeType, 'video/mp4; codecs="avc1.640028"');

  // 2. Keeps AI-upscaled video if it is the ONLY video format left.
  const r2 = {
    streamingData: {
      adaptiveFormats: [
        { mimeType: 'video/webm; codecs="vp9"', xtags: "upscaled=1", height: 1080 },
        { mimeType: 'audio/mp4; codecs="mp4a.40.2"' },
      ],
    },
  };
  ctx.applyStreamFormatFilter(r2, "any", "resolution");
  assert.equal(r2.streamingData.adaptiveFormats.length, 2);

  // 3. Flag OFF keeps AI-upscaled formats.
  cfg.blockAiSuperResolution = false;
  const r3 = {
    streamingData: {
      adaptiveFormats: [
        { mimeType: 'video/webm; codecs="vp9"', xtags: "CgcKAnNyEgEx", height: 1080 },
        { mimeType: 'video/mp4; codecs="avc1.640028"', height: 1080 },
      ],
    },
  };
  ctx.applyStreamFormatFilter(r3, "any", "resolution");
  assert.equal(r3.streamingData.adaptiveFormats.length, 2);

  // 4. Black-screen guard: if zero preferred formats pass canPlayType, leave untouched.
  canPlayMap = { 'video/mp4; codecs="avc1.640028"': "probably" };
  const r4 = {
    streamingData: {
      adaptiveFormats: [
        { mimeType: 'video/mp4; codecs="av01.0.08M.08"', height: 1080 },
        { mimeType: 'video/mp4; codecs="avc1.640028"', height: 1080 },
      ],
    },
  };
  ctx.applyStreamFormatFilter(r4, "av01", "codec");
  assert.equal(r4.streamingData.adaptiveFormats.length, 2);

  // When preferred format IS playable, non-preferred is stripped.
  canPlayMap['video/mp4; codecs="av01.0.08M.08"'] = "probably";
  ctx.applyStreamFormatFilter(r4, "av01", "codec");
  assert.equal(r4.streamingData.adaptiveFormats.length, 1);
  assert.ok(r4.streamingData.adaptiveFormats[0].mimeType.indexOf("av01") !== -1);
});

test("audioTrack: recognizes proto3-encoded xtags for original and auto-dubbed tracks", () => {
  const ctx = loadMod(["mods/shared/xtagsDecoder.js", "mods/features/noTranslation/audioTrack.js"], {
    configRead: () => true,
    getCurrentPlayer: () => null,
    getPlayerVideoId: () => "",
    isWatchPageActive: () => true,
    hasSwitchedAudio: () => false,
    markSwitchedAudio: () => {},
  });

  const dubB64 = encodeProto3Xtags([["acont", "dubbed-auto"]]);
  const origB64 = encodeProto3Xtags([["acont", "original"]]);
  assert.equal(ctx.isAutoDubbedAudioTrack({ xtags: dubB64, id: "es" }), true);
  assert.equal(ctx.isOriginalAudioTrack({ xtags: origB64, id: "en" }), true);
});

test("experimentalResolution: framerate cap <= 120 and speed-multiplied normalization", () => {
  const video = { playbackRate: 1.5 };
  const calls = [];
  const win = {
    MediaSource: {
      isTypeSupported(type) {
        calls.push(type);
        return true;
      },
    },
    matchMedia: () => ({ matches: false }),
    location: { reload: () => {} },
  };
  const ctx = loadMod("mods/features/experimentalResolution.js", {
    window: win,
    MediaSource: win.MediaSource,
    document: { querySelector: () => video },
    configRead: (k) => (k === "enableExperimentalResolution" ? true : "1440p"),
    configChangeEmitter: { addEventListener: () => {}, removeEventListener: () => {} },
    scheduleTimeout: () => () => {},
  });

  ctx.initExperimentalResolution();
  assert.equal(win.MediaSource.isTypeSupported('video/webm; codecs="vp9"; height=1080; framerate=90'), true);
  assert.equal(win.MediaSource.isTypeSupported('video/webm; codecs="vp9"; height=1080; framerate=120'), true);
  // 180 / 1.5 = 120 <= 120 (passes for <= 1080p vp9 at 1.5x)
  assert.equal(win.MediaSource.isTypeSupported('video/webm; codecs="vp9"; height=1080; framerate=180'), true);
  // 180 at 2160p is NOT normalized, so > 120 returns false
  assert.equal(win.MediaSource.isTypeSupported('video/webm; codecs="vp9"; height=2160; framerate=180'), false);
  // At 1x speed, 180 > 120 returns false
  video.playbackRate = 1;
  assert.equal(win.MediaSource.isTypeSupported('video/webm; codecs="vp9"; height=1080; framerate=180'), false);
  assert.ok(calls.length > 0);
});

test("codecPreference: wraps and restores HTMLVideoElement.prototype.canPlayType", () => {
  function nativeCanPlay(type) {
    return type ? "probably" : "";
  }
  const win = {
    MediaSource: { isTypeSupported: () => true },
    HTMLVideoElement: { prototype: { canPlayType: nativeCanPlay } },
    navigator: {},
  };
  const ctx = loadMod("mods/features/codecPreference.js", {
    window: win,
    configRead: () => "codec",
    configChangeEmitter: { addEventListener: () => {}, removeEventListener: () => {} },
    getHostBridge: () => null,
    registerResponseHook: () => () => {},
    scheduleTimeout: () => () => {},
  });

  ctx.installCodecPreference("avc1", null, "codec");
  assert.equal(win.HTMLVideoElement.prototype.canPlayType('video/webm; codecs="vp9"'), "");
  assert.equal(win.HTMLVideoElement.prototype.canPlayType('video/mp4; codecs="avc1.640028"'), "probably");

  ctx.installCodecPreference("any", null, "codec");
  assert.equal(win.HTMLVideoElement.prototype.canPlayType, nativeCanPlay);
});

test("playbackRecovery: RESTRICTION_TEXT guard, live-edge omit t=, and 45s live stall threshold", () => {
  const loadCalls = [];
  const doc = {
    querySelector: () => null,
  };
  const video = {
    paused: false,
    ended: false,
    seeking: false,
    readyState: 2,
    duration: Infinity,
    currentTime: 500,
    seekable: { length: 1, start: () => 0, end: () => 510 },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const player = {
    getPlayerResponse: () => ({ playabilityStatus: { reason: "This video is age-restricted" } }),
    getVideoData: () => ({ isLive: true }),
    loadVideoById: (arg1, arg2) => loadCalls.push({ arg1, arg2 }),
    getStatsForNerds: () => ({ debug_info: "" }),
  };

  const ctx = loadMod("mods/features/playbackRecovery.js", {
    window: { location: { hash: "#/watch?v=LIVE1", reload: () => {} } },
    document: doc,
    location: { hash: "#/watch?v=LIVE1" },
    configRead: (k) => (k === "enableAutoUnstall" ? true : k === "enableSsaiRecovery" ? false : undefined),
    configChangeEmitter: { addEventListener: () => {}, removeEventListener: () => {} },
    t: (k) => k,
    showToast: () => {},
    PlayerController: { on: () => () => {} },
    onWatchEnter: () => () => {},
    onWatchLeave: () => () => {},
    getPlayer: () => player,
    getVideo: () => video,
    getCurrentTime: () => video.currentTime,
    seekTo: () => true,
    isAdPlaying: () => false,
    isErrorState: () => false,
    setQualityRange: () => true,
    getAccumulatedWatchTime: () => 0,
    isWatchPageActive: () => true,
    hasOpenOverlayInDom: () => false,
    isTextInputActive: () => false,
    registerKeyHandler: () => () => {},
    KEY_PRIORITIES: { RECOVERY: 40 },
    subscribeDom: () => () => {},
    scheduleInterval: () => () => {},
    scheduleTimeout: () => () => {},
    subscribeRoute: () => () => {},
    detectSsaiAdState: () => null,
    attemptSsaiAdRecovery: () => "none",
    resetSsaiRecoveryStateForTests: () => {},
  });

  // Restricted error must NEVER retry
  assert.equal(ctx.isRestrictedError(player, doc), true);
  assert.equal(ctx.checkAutoUnstallTick(1000), "restricted");

  // Clear restriction, verify live-edge detection and 45s threshold
  player.getPlayerResponse = () => ({ playabilityStatus: { status: "OK" } });
  assert.equal(ctx.isAtLiveEdge(video, player), true);
  assert.equal(ctx.checkAutoUnstallTick(1000), "stalling");
  // At 20s (< 45s live threshold), still stalling (not nudged/reloaded)
  assert.equal(ctx.checkAutoUnstallTick(21000), "stalling");
  // At 46s (>= 45s live threshold), nudges
  assert.equal(ctx.checkAutoUnstallTick(46000), "nudged");
  assert.equal(loadCalls.length, 0);
});

test("preferredVideoQuality: strict ceiling, restorePositionAfterReload, and one-step fallback", () => {
  const timers = makeFakeTimers();
  const seeks = [];
  const ranges = [];
  const player = {
    getCurrentTime: () => 10,
    seekTo: (pos, allow) => seeks.push({ pos, allow }),
    setPlaybackQualityRange: (min, max) => ranges.push([min, max]),
    getAvailableQualityData: () => [
      { quality: "hd2160", qualityLabel: "2160p" },
      { quality: "hd1440", qualityLabel: "1440p" },
    ],
    getVideoData: () => ({ video_id: "VID1" }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const ctx = loadMod("mods/features/preferredVideoQuality.js", {
    window: { location: { hash: "#/watch?v=VID1" }, innerHeight: 1080 },
    location: { hash: "#/watch?v=VID1" },
    configRead: (k) => (k === "preferredVideoQuality" ? "1080p" : null),
    configChangeEmitter: { addEventListener: () => {}, removeEventListener: () => {} },
    setPreferredVideoQualityHandler: () => {},
    getCurrentPlayer: () => player,
    watchPlayer: (fn) => { fn(player); return () => {}; },
    watchVideoId: () => () => {},
    onWatchEnter: () => () => {},
    onWatchLeave: () => () => {},
    subscribeRoute: () => () => {},
    getAvailableQualityData: () => player.getAvailableQualityData(),
    getMaxPlaybackQuality: () => "hd2160",
    qualityLevelToLabel: (l) => l,
    setQualityRange: (min, max) => {
      ranges.push([min, max]);
      return true;
    },
    getPlayerStateObject: () => ({ isPlaying: true }),
    getVideoId: () => "VID1",
    scheduleInterval: (ms, fn) => {
      const id = timers.setInterval(fn, ms);
      return () => timers.clearInterval(id);
    },
    scheduleTimeout: (fn, ms) => {
      const id = timers.setTimeout(fn, ms);
      return () => timers.clearTimeout(id);
    },
    Date: Object.assign(function (...a) { return new Date(...a); }, { now: timers.now }),
  });

  const handler = ctx.initPreferredVideoQuality();
  // Strict ceiling: only 2160p and 1440p exist, target 1080p -> returns null (never picks higher rung)
  assert.equal(handler._determineQuality("1080p"), null);

  // One-step quality fallback on error
  player.getAvailableQualityData = () => [
    { quality: "hd1080", qualityLabel: "1080p" },
    { quality: "hd720", qualityLabel: "720p" },
    { quality: "large", qualityLabel: "480p" },
  ];
  handler._appliedRange = "VID1|hd1080|hd1080";
  assert.equal(handler._stepDownQualityOnError(), true);
  assert.deepEqual(ranges[ranges.length - 1], ["hd720", "hd720"]);
  // Second attempt blocked by fallbackAttempted guard
  assert.equal(handler._stepDownQualityOnError(), false);

  // restorePositionAfterReload retries at 500ms
  seeks.length = 0;
  handler.restorePositionAfterReload(120);
  timers.advance(1100);
  assert.ok(seeks.length >= 2);
  assert.equal(seeks[0].pos, 120);
  handler.destroy();
});

test("cdnResilience: forgetFailuresIfAllFailed, redirect pinning, and 4-entry refusal ring buffer", async () => {
  const store = {};
  let nextFetchRes = null;
  const win = {
    fetch: () => Promise.resolve(nextFetchRes),
  };
  const ctx = loadMod("mods/features/cdnResilience.js", {
    window: win,
    localStorage: {
      getItem: (k) => store[k] || null,
      setItem: (k, v) => { store[k] = v; },
    },
    configRead: () => true,
    scheduleInterval: () => () => {},
  });

  ctx.initCdnResilience();

  // Blacklist all rr1..rr8 candidates for sn-test
  for (let i = 1; i <= 8; i++) {
    const h = "rr" + i + "---sn-test.googlevideo.com";
    ctx.recordCdnFailure(h, { now: 1000 + i, requestId: "a" + i });
    ctx.recordCdnFailure(h, { now: 1100 + i, requestId: "b" + i });
  }
  assert.equal(ctx.getCdnResilienceStats(2000).blacklistedCount, 8);
  const rewritten = ctx.rewriteFallbackUrl("https://rr1---sn-test.googlevideo.com/videoplayback?id=1", { now: 2000 });
  assert.ok(rewritten.indexOf("rr2---sn-test.googlevideo.com") !== -1);
  assert.equal(ctx.getCdnResilienceStats(2000).blacklistedCount, 0);

  // Redirect pinning on 200 OK
  nextFetchRes = { status: 200, url: "https://rr5---sn-redir.googlevideo.com/videoplayback?id=1" };
  await win.fetch("https://rr1---sn-orig.googlevideo.com/videoplayback?id=1");
  assert.equal(ctx.getCdnResilienceStats(3000).lastFallbackHost, "rr5---sn-redir.googlevideo.com");

  // 4-entry ring buffer for 401/403/503
  for (const [host, status] of [
    ["rr1---sn-a.googlevideo.com", 401],
    ["rr2---sn-b.googlevideo.com", 403],
    ["rr3---sn-c.googlevideo.com", 503],
    ["rr4---sn-d.googlevideo.com", 403],
    ["rr5---sn-e.googlevideo.com", 401],
  ]) {
    nextFetchRes = { status, url: "https://" + host + "/videoplayback?id=2" };
    await win.fetch("https://" + host + "/videoplayback?id=2");
  }
  const refusals = ctx.getRecentRefusals();
  assert.equal(refusals.length, 4);
  assert.equal(refusals[0].host, "rr2---sn-b.googlevideo.com");
  assert.equal(refusals[3].host, "rr5---sn-e.googlevideo.com");
  assert.equal(typeof refusals[3].sessionAgeMs, "number");
  ctx.destroyCdnResilience();
});

test("speedUI: flag-gated per-channel speed LRU and toggleLastSpeed", () => {
  const cfg = { enableSpeedPerChannel: false, videoSpeed: 1 };
  const video = { playbackRate: 1, defaultPlaybackRate: 1 };
  const ctx = loadMod("mods/ui/speedUI.js", {
    window: {},
    document: { querySelectorAll: () => [video], getElementById: () => null, querySelector: () => null },
    configRead: (k) => cfg[k],
    configChangeEmitter: { addEventListener: () => {}, removeEventListener: () => {} },
    showModal: () => {},
    buttonItem: () => ({}),
    overlayPanelItemListRenderer: () => ({}),
    dispatchNativeCommand: () => {},
    getCurrentVideo: () => video,
    watchVideo: () => () => {},
    hasOpenOverlayInDom: () => false,
    isWatchPageActive: () => true,
    isTextInputActive: () => false,
    isInlinePreviewVideo: () => false,
    markOverlayTransition: () => {},
    registerKeyHandler: () => () => {},
    KEY_PRIORITIES: { SHORTCUTS: 50 },
    isWebOS: () => false,
    scheduleTimeout: () => () => {},
  });

  // Flag OFF -> ignored
  assert.equal(ctx.setChannelSpeed("UC1", 1.75), false);
  assert.equal(ctx.getChannelSpeed("UC1"), null);

  // Flag ON -> stores, evicts at 64, deletes on 1.0
  cfg.enableSpeedPerChannel = true;
  assert.equal(ctx.setChannelSpeed("UC1", 1.75), true);
  assert.equal(ctx.getChannelSpeed("UC1"), 1.75);
  assert.equal(ctx.setChannelSpeed("UC1", 1), true);
  assert.equal(ctx.getChannelSpeed("UC1"), null);
  for (let i = 0; i < 70; i++) {
    ctx.setChannelSpeed("UC" + i, 1.25);
  }
  assert.equal(ctx.getChannelSpeedMapSize(), 64);

  // toggleLastSpeed toggles between 1.0 and last non-1.0 speed
  video.playbackRate = 1.5;
  assert.equal(ctx.toggleLastSpeed(video), 1);
  assert.equal(video.playbackRate, 1);
  assert.equal(ctx.toggleLastSpeed(video), 1.5);
  assert.equal(video.playbackRate, 1.5);
});

test("remainingTime: formatEndingTime and flag-gated showEndingTime", () => {
  const cfg = { enableRemainingTime: true, showEndingTime: true };
  const textNode = { nodeType: 3, data: "0:30" };
  const label = { parentNode: {}, childNodes: [textNode], textContent: "0:30" };
  const ctx = loadMod("mods/features/remainingTime.js", {
    window: { location: { hash: "#/watch?v=ABC" } },
    document: { querySelector: () => label, querySelectorAll: () => [] },
    configRead: (k) => cfg[k],
    configChangeEmitter: { addEventListener: () => {}, removeEventListener: () => {} },
    getCurrentPlayer: () => ({}),
    PlayerController: { on: () => () => {} },
    getCurrentTime: () => 0,
    getDuration: () => 600,
    getPlaybackRate: () => 1,
    isAdPlaying: () => false,
    isPlayerLive: () => false,
    isWatchPageActive: () => true,
    subscribeDom: () => () => {},
    subscribeElement: () => () => {},
  });

  const fixed = new Date(2026, 11, 22, 22, 32, 0).getTime();
  assert.equal(ctx.formatEndingTime(600, fixed), "10:42 PM");

  ctx.initRemainingTime();
  assert.ok(textNode.data.indexOf("-10:00 \u00b7 ends ") === 0);
  ctx.destroyRemainingTime();
});

test("liveTweaks: flag-gated enableLiveEdgeAutoSnap", () => {
  let seekTarget = null;
  const video = {
    paused: false,
    ended: false,
    duration: Infinity,
    currentTime: 100,
    seekable: { length: 1, start: () => 0, end: () => 140 },
  };
  const cfg = { enableLiveEdgeAutoSnap: false };
  const ctx = loadMod("mods/features/liveTweaks.js", {
    window: { location: { hash: "#/watch?v=LIVE" } },
    document: { body: { classList: { add: () => {}, remove: () => {} } }, querySelector: () => video },
    configRead: (k) => cfg[k],
    configChangeEmitter: { addEventListener: () => {}, removeEventListener: () => {} },
    getCurrentVideo: () => video,
    getCurrentTime: () => video.currentTime,
    seekTo: (t) => {
      seekTarget = t;
      return true;
    },
    queryOne: () => null,
    isElementClosingOrHidden: () => false,
    isWatchPageActive: () => true,
    showToast: () => {},
    t: (k) => k,
    createDepResolver: (defaults, active) => (override) => Object.assign(defaults(), active() || {}, override || {}),
  });

  // Flag OFF -> does not snap
  assert.equal(ctx.maybeAutoSnapToLiveEdge(), false);
  assert.equal(seekTarget, null);

  // Flag ON + drift 40s > 15s -> snaps to seekableEnd - 1
  cfg.enableLiveEdgeAutoSnap = true;
  assert.equal(ctx.maybeAutoSnapToLiveEdge(), true);
  assert.equal(seekTarget, 139);
});
