// The navigation and playback logs (mods/features/youtubeLog.js) with a fake player and page.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (rel) =>
  fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/^import .*$/gm, "").replace(/^export (function|var) /gm, "$1 ");

function load() {
  const lines = [];
  const listeners = {};
  const video = { tagName: "VIDEO", currentTime: 10, duration: 100, readyState: 4, networkState: 2, paused: false, error: null, buffered: { length: 1, start: () => 0, end: () => 25 } };
  const h = { lines, listeners, video, state: { isError: false }, overlay: null, nodes: [], tick: null, route: null };
  const player = {
    getStatsForNerds: () => ({ debug_info: "SABR, s:4 t:10" }),
    getPlayerResponse: () => ({ playabilityStatus: { status: "ERROR", reason: "Scan the code" } }),
  };
  const sandbox = {
    console: { log: (m) => lines.push("log " + m), warn: (m) => lines.push("warn " + m) },
    window: { location: { hostname: "127.0.0.1", hash: "#/watch?v=abcdefghijk&secret=1" } },
    navigator: { userAgent: "UA" },
    document: {
      addEventListener: (n, fn) => (listeners[n] = fn),
      removeEventListener: (n) => delete listeners[n],
      querySelector: () => h.overlay,
      querySelectorAll: () => h.nodes,
    },
    debugLog: (category, text) => lines.push("log [" + category + "] " + text),
    getPlayer: () => player,
    getVideo: () => video,
    getPlayerState: () => 1,
    getPlayerStateObject: () => h.state,
    getPlaybackQuality: () => "hd1080",
    getCurrentTime: () => video.currentTime,
    isAdPlaying: () => false,
    isWatchPageActive: () => true,
    extractVideoId: () => "abcdefghijk",
    subscribeRoute: (fn) => ((h.route = fn), () => (h.route = null)),
    scheduleInterval: (ms, fn) => ((h.tick = fn), () => (h.tick = null)),
  };
  vm.runInNewContext(
    read("mods/features/playbackRecovery/detectors.js") + read("mods/features/youtubeLog.js") + "\nthis.api = { initNavigationLog, destroyNavigationLog, initPlaybackLog, destroyPlaybackLog };",
    sandbox
  );
  h.sandbox = sandbox;
  h.api = sandbox.api;
  h.ticks = (n) => { for (let i = 0; i < n; i++) h.tick(); };
  return h;
}

test("playback log: launch path, stalls and beats, without the page query", () => {
  const h = load();
  h.api.initPlaybackLog();
  assert.match(h.lines[0], /path=proxy page #\/watch v=abcdefghijk/);
  h.listeners.waiting({ type: "waiting", target: h.video });
  h.listeners.playing({ type: "playing", target: h.video });
  assert.match(h.lines[2], /playing after \d+ ms t=10\.0\/100\.0 ahead=15\.0/);
  h.ticks(5);
  assert.match(h.lines[3], /beat .*quality=hd1080 stats=SABR, s:4 t:10/);
  assert.ok(!h.lines.join("\n").includes("secret"));
});

test("playback log: an error screen is reported once, in full", () => {
  const h = load();
  h.api.initPlaybackLog();
  h.state = { isError: true, errorCode: 457, errorMessage: "ATTESTATION_REQUIRED" };
  h.nodes = [{ tagName: "DIV" }, { tagName: "YTLR-ERROR-SCREEN-RENDERER", textContent: " Scan \n this " }];
  h.ticks(4);
  const text = h.lines.filter((l) => l.startsWith("warn")).join("\n");
  assert.equal(text.match(/REPORT/g).length, 1);
  assert.match(text, /code=457 message="ATTESTATION_REQUIRED" playability=ERROR reason="Scan the code"/);
  assert.match(text, /screens: ytlr-error-screen-renderer "Scan this"/);
});

test("playback log: a frozen video is reported, a playing one is not, and off removes everything", () => {
  const h = load();
  h.api.initPlaybackLog();
  for (let i = 0; i < 4; i++) { h.video.currentTime += 10; h.ticks(5); }
  assert.ok(!h.lines.some((l) => l.includes("REPORT")));
  h.nodes = [{ tagName: "YTLR-NEW-THING" }];
  h.ticks(10);
  assert.equal(h.lines.filter((l) => l.includes("REPORT (no progress)")).length, 1);
  assert.ok(h.lines.some((l) => l.includes("none known; elements: ytlr-new-thing")));
  h.api.destroyPlaybackLog();
  assert.deepEqual(Object.keys(h.listeners), []);
  assert.equal(h.tick, null);
  assert.equal(h.route, null);
});

test("navigation log: page and channel or feed id, without the rest of the query", () => {
  const h = load();
  h.api.initNavigationLog();
  assert.equal(h.lines[0], "log [navigation] page #/watch v=abcdefghijk");
  h.sandbox.window.location.hash = "#/browse?c=FEsubscriptions&secret=1";
  h.sandbox.extractVideoId = () => null;
  h.route();
  assert.equal(h.lines[1], "log [navigation] page #/browse c=FEsubscriptions");
  h.api.destroyNavigationLog();
  assert.equal(h.route, null);
});
