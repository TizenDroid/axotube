"use strict";
// Auto subtitles: the track comes from the playing video's own list, set once the video is known,
// refreshed at playback start only when a track is set, and never turned on when captions are off
// (unless forceEnglishAuto is enabled).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { blankSyntax } = require("../support/module-source.cjs");

const ROOT = path.join(__dirname, "..", "..");
const SOURCE = blankSyntax(fs.readFileSync(path.join(ROOT, "mods/features/autoSubtitles.js"), "utf8")) + "\n;initAutoSubtitles();";

function load(config, opts) {
  const watchers = [];
  const queue = [];
  const configListeners = [];
  const sandbox = { player: null };
  const emitter =
    opts && opts.withConfigEmitter
      ? {
          addEventListener: (type, fn) => {
            if (type === "configChange") configListeners.push(fn);
          },
          emit: (key, value) => {
            config[key] = value;
            configListeners.forEach((fn) => fn({ detail: { key, value } }));
          },
        }
      : undefined;
  const fakeWin = {
    location: { hash: "#/watch?v=testvid", href: "https://www.youtube.com/tv#/watch?v=testvid" },
    addEventListener() {},
    removeEventListener() {},
  };
  const mod = new Function(
    "window",
    "configRead",
    "configChangeEmitter",
    "getCurrentPlayer",
    "watchVideoId",
    "setTimeout",
    "debugLog",
    SOURCE + "\nreturn { tryEnable, chooseTrack, isAsrTrack };",
  )(
    fakeWin,
    (k) => config[k],
    emitter,
    () => sandbox.player,
    (fn) => watchers.push(fn),
    (fn) => queue.push(fn),
    () => {},
  );
  return {
    mod,
    sandbox,
    emitter,
    start: (videoId) => watchers.forEach((fn) => fn(videoId)),
    runQueued: () => {
      const next = queue.splice(0);
      next.forEach((fn) => fn());
      return next.length;
    },
  };
}

const EN = { languageCode: "en", kind: "", name: "English" };
const EN_ASR = { languageCode: "en", kind: "asr", name: "English (auto-generated)" };
const EN_VSS_ASR = { languageCode: "en", vss_id: "a.en", name: "English (vss ASR)" };
const FR = { languageCode: "fr", kind: "", name: "French" };
const JP_TRANS = { languageCode: "ja", kind: "asr", name: "Japanese (auto)", is_translatable: true };

// A player that reports which video it is on, and records every track it is given.
function player(videoId, tracklist, track = {}) {
  const state = { track, sets: [], setTracks: [], listeners: {}, toggleOnCalls: 0, loadedModules: [] };
  return {
    state,
    getOptions: () => ["captions"],
    loadModule(m) {
      state.loadedModules.push(m);
    },
    getVideoData: () => ({ video_id: videoId }),
    getOption: (m, o) => (o === "track" ? state.track : o === "tracklist" ? tracklist : null),
    setOption: (m, o, v) => {
      state.track = v;
      state.sets.push(v.name);
      state.setTracks.push(v);
    },
    toggleSubtitlesOn: () => {
      state.toggleOnCalls += 1;
    },
    addEventListener: (type, fn) => (state.listeners[type] = fn),
    removeEventListener: (type) => delete state.listeners[type],
  };
}

test("nothing is set before the player reports this video (its caption list is the previous one's)", () => {
  const t = load({});
  const p = player("old", [EN]);
  assert.equal(t.mod.tryEnable(p, "new", "en", true, false), "retry");
  assert.deepEqual(p.state.sets, []);
});

test("the track is taken from this video's list, even when another video's track has the same language", () => {
  const t = load({});
  const p = player("new", [EN, FR], { languageCode: "en", kind: "", name: "English (old video)" });
  assert.equal(t.mod.tryEnable(p, "new", "en", true, false), "set");
  assert.deepEqual(p.state.sets, ["English"]);
  assert.equal(p.state.toggleOnCalls, 1, "toggleSubtitlesOn called when applying track");
});

test("a video starts with its track set once, and playback start refreshes it once if a track is set", () => {
  const t = load({ enableAutoSubtitles: true, autoSubtitleLanguage: "en", autoSubtitleAllowAuto: false });
  const p = player("v2", [EN]);
  t.sandbox.player = p;
  t.start("v2");
  assert.deepEqual(p.state.sets, ["English"], "set when the video is known");
  // Playback starts: the listener is registered; firing it refreshes the track.
  assert.equal(typeof p.state.listeners.onPlaybackStartExternal, "function");
  p.state.listeners.onPlaybackStartExternal();
  assert.deepEqual(p.state.sets, ["English", "English"], "refreshed at playback start");
  assert.equal(p.state.listeners.onPlaybackStartExternal, undefined, "the refresh is once per video");
});

test("captions the viewer turned off stay off: a refresh with an empty track sets nothing", () => {
  const t = load({ enableAutoSubtitles: true, autoSubtitleLanguage: "en", autoSubtitleAllowAuto: false });
  const p = player("v3", [EN]);
  t.sandbox.player = p;
  t.start("v3");
  assert.equal(p.state.sets.length, 1);
  p.state.track = {};
  p.state.listeners.onPlaybackStartExternal();
  assert.equal(p.state.sets.length, 1, "an empty track is respected");
});

test("a refresh for a video the player no longer reports does nothing", () => {
  const t = load({ enableAutoSubtitles: true, autoSubtitleLanguage: "en", autoSubtitleAllowAuto: false });
  const p = player("v4", [EN]);
  t.sandbox.player = p;
  t.start("v4");
  p.getVideoData = () => ({ video_id: "v5" });
  p.state.listeners.onPlaybackStartExternal();
  assert.equal(p.state.sets.length, 1, "the next video's track is not written for this one");
});

test("loadModule('captions') is called BEFORE checking getOptions()", () => {
  const t = load({});
  let loaded = false;
  const p = player("v6", [EN]);
  p.loadModule = (m) => {
    if (m === "captions") loaded = true;
    p.state.loadedModules.push(m);
  };
  p.getOptions = () => (loaded ? ["captions"] : []);
  assert.equal(t.mod.tryEnable(p, "v6", "en", true, false), "set");
  assert.deepEqual(p.state.loadedModules, ["captions"]);
  assert.deepEqual(p.state.sets, ["English"]);
});

test("isAsrTrack detects both kind === 'asr' and vss_id / vssId starting with 'a.'", () => {
  const t = load({});
  assert.equal(t.mod.isAsrTrack(EN_ASR), true);
  assert.equal(t.mod.isAsrTrack(EN_VSS_ASR), true);
  assert.equal(t.mod.isAsrTrack({ languageCode: "en", vssId: "a.en" }), true);
  assert.equal(t.mod.isAsrTrack(EN), false);
  assert.equal(t.mod.isAsrTrack({ languageCode: "en", vss_id: ".en" }), false);
  // Normal mode (allowAuto=false) skips vss_id ASR track
  assert.equal(t.mod.chooseTrack([EN_VSS_ASR], "en", false, false), null);
  assert.equal(t.mod.chooseTrack([EN_VSS_ASR], "en", true, false), EN_VSS_ASR);
});

test("forceEnglishAuto prefers English ASR, falls back to English manual, then auto-translate to English", () => {
  const t = load({});
  // 1. Prefers English ASR over English manual
  assert.equal(t.mod.chooseTrack([EN, EN_ASR], "fr", false, true), EN_ASR);
  assert.equal(t.mod.chooseTrack([EN, EN_VSS_ASR], "fr", false, true), EN_VSS_ASR);
  // 2. Falls back to English manual when no English ASR exists
  assert.equal(t.mod.chooseTrack([FR, EN], "fr", false, true), EN);
  // 3. Falls back to auto-translated English when only a translatable non-English track exists
  const translated = t.mod.chooseTrack([FR, JP_TRANS], "fr", false, true);
  assert.ok(translated, "returns cloned translatable track");
  assert.equal(translated.languageCode, "ja");
  assert.deepEqual(translated.translationLanguage, { languageCode: "en", languageName: "English" });
  assert.equal(JP_TRANS.translationLanguage, undefined, "does not mutate original track");
  // 4. Returns null when no English or translatable track exists
  assert.equal(t.mod.chooseTrack([FR], "fr", false, true), null);
});

test("onStateChange(1) refreshes captions and forceEnglishAuto re-applies even if YouTube cleared track", () => {
  const t = load({
    enableAutoSubtitles: true,
    autoSubtitleLanguage: "fr",
    autoSubtitleAllowAuto: false,
    autoSubtitleForceEnglishAuto: true,
  });
  const p = player("v7", [EN, EN_ASR]);
  t.sandbox.player = p;
  t.start("v7");
  assert.deepEqual(p.state.sets, ["English (auto-generated)"]);
  assert.equal(typeof p.state.listeners.onStateChange, "function");
  // Buffering (state 3) does not trigger refresh
  p.state.track = {};
  p.state.listeners.onStateChange(3);
  assert.equal(p.state.sets.length, 1);
  // Playing (state 1) triggers refresh and forces English ASR even though track was cleared to {}
  p.state.listeners.onStateChange(1);
  assert.deepEqual(p.state.sets, ["English (auto-generated)", "English (auto-generated)"]);
  assert.equal(p.state.listeners.onStateChange, undefined, "cleans up onStateChange after refresh");
  assert.equal(p.state.listeners.onPlaybackStartExternal, undefined, "cleans up onPlaybackStartExternal too");
});

test("configChangeEmitter applies updated subtitle settings immediately mid-video", () => {
  const t = load(
    {
      enableAutoSubtitles: true,
      autoSubtitleLanguage: "en",
      autoSubtitleAllowAuto: true,
      autoSubtitleForceEnglishAuto: false,
    },
    { withConfigEmitter: true },
  );
  const p = player("v8", [EN, EN_ASR]);
  t.sandbox.player = p;
  t.start("v8");
  assert.deepEqual(p.state.sets, ["English"]);
  // Toggle forceEnglishAuto on mid-video -> immediately switches to English ASR
  t.emitter.emit("autoSubtitleForceEnglishAuto", true);
  assert.deepEqual(p.state.sets, ["English", "English (auto-generated)"]);
});

test("autoSubtitleForceEnglishAuto works independently even when enableAutoSubtitles is false", () => {
  const t = load(
    {
      enableAutoSubtitles: false,
      autoSubtitleLanguage: "fr",
      autoSubtitleAllowAuto: false,
      autoSubtitleForceEnglishAuto: true,
    },
    { withConfigEmitter: true },
  );
  const p = player("v9", [EN, EN_ASR, FR]);
  t.sandbox.player = p;
  t.start("v9");
  assert.deepEqual(p.state.sets, ["English (auto-generated)"], "applies English ASR when enableAutoSubtitles is off");

  // Refresh on playback start also works when enableAutoSubtitles is off
  p.state.track = {};
  p.state.listeners.onStateChange(1);
  assert.deepEqual(p.state.sets, ["English (auto-generated)", "English (auto-generated)"]);

  // Toggling autoSubtitleForceEnglishAuto on mid-video when enableAutoSubtitles is off applies immediately
  const t2 = load(
    {
      enableAutoSubtitles: false,
      autoSubtitleLanguage: "en",
      autoSubtitleAllowAuto: false,
      autoSubtitleForceEnglishAuto: false,
    },
    { withConfigEmitter: true },
  );
  const p2 = player("v10", [EN, EN_ASR]);
  t2.sandbox.player = p2;
  t2.start("v10");
  assert.deepEqual(p2.state.sets, [], "nothing set while both toggles are off");
  t2.emitter.emit("autoSubtitleForceEnglishAuto", true);
  assert.deepEqual(p2.state.sets, ["English (auto-generated)"], "enabling forceEnglishAuto alone applies immediately");
});

test("refreshOnPlaybackStart cleans up previous listeners across video switches and config toggles (no leaks)", () => {
  const t = load(
    {
      enableAutoSubtitles: true,
      autoSubtitleLanguage: "en",
      autoSubtitleAllowAuto: true,
      autoSubtitleForceEnglishAuto: false,
    },
    { withConfigEmitter: true },
  );
  const listenerLists = { onPlaybackStartExternal: [], onStateChange: [] };
  let currentVideoId = "vA";
  let currentTrack = {};
  const sets = [];
  const multiPlayer = {
    getOptions: () => ["captions"],
    loadModule: () => {},
    getVideoData: () => ({ video_id: currentVideoId }),
    getOption: (m, o) => (o === "track" ? currentTrack : o === "tracklist" ? [EN, EN_ASR] : null),
    setOption: (m, o, v) => {
      currentTrack = v;
      sets.push(v.name);
    },
    toggleSubtitlesOn: () => {},
    addEventListener: (type, fn) => {
      listenerLists[type] = listenerLists[type] || [];
      listenerLists[type].push(fn);
    },
    removeEventListener: (type, fn) => {
      listenerLists[type] = (listenerLists[type] || []).filter((f) => f !== fn);
    },
  };
  t.sandbox.player = multiPlayer;

  // Start video A -> registers 1 pair
  t.start("vA");
  assert.equal(listenerLists.onStateChange.length, 1);
  assert.equal(listenerLists.onPlaybackStartExternal.length, 1);

  // Switch to video B before A plays -> cleans up A's listeners, still only 1 pair
  currentVideoId = "vB";
  t.start("vB");
  assert.equal(listenerLists.onStateChange.length, 1, "no leaked onStateChange after video switch");
  assert.equal(listenerLists.onPlaybackStartExternal.length, 1, "no leaked onPlaybackStartExternal after video switch");

  // Toggle forceEnglishAuto mid-playback -> cleans up previous listeners, still only 1 pair
  t.emitter.emit("autoSubtitleForceEnglishAuto", true);
  assert.equal(listenerLists.onStateChange.length, 1, "no leaked onStateChange after config toggle");
  assert.equal(listenerLists.onPlaybackStartExternal.length, 1);

  // Disable both toggles -> detaches all listeners
  t.emitter.emit("enableAutoSubtitles", false);
  t.emitter.emit("autoSubtitleForceEnglishAuto", false);
  assert.equal(listenerLists.onStateChange.length, 0, "all onStateChange listeners cleaned up when disabled");
  assert.equal(listenerLists.onPlaybackStartExternal.length, 0, "all onPlaybackStartExternal listeners cleaned up when disabled");
});

test("post-apply verification restores captions if YouTube TV wipes track shortly after startup", () => {
  const t = load({ enableAutoSubtitles: true, autoSubtitleLanguage: "en", autoSubtitleAllowAuto: true });
  const p = player("v11", [EN]);
  t.sandbox.player = p;
  t.start("v11");
  assert.deepEqual(p.state.sets, ["English"]);

  // Simulate YouTube TV wiping captions back to {} ~400ms after playback started
  p.state.track = {};
  const ran = t.runQueued();
  assert.equal(ran, 1, "post-apply verify timer was scheduled");
  assert.deepEqual(p.state.sets, ["English", "English"], "restores wiped track once");
});
