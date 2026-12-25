"use strict";

// --- Merged from preview-boot.test.cjs ---
{
// Autoplay on the first screen: only the tile that holds the initial focus waits while the
// splash is up. Its preview timer would otherwise run during the splash. Every other tile keeps
// its preview, and after the splash clears every tile does.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { blankSyntax } = require("../support/module-source.cjs");

const ROOT = path.join(__dirname, "..", "..");
const SOURCE = blankSyntax(fs.readFileSync(path.join(ROOT, "mods/features/videoPreviews.js"), "utf8"));

// A fresh module per scenario, so the initial-focus state starts clean.
function scenario(held) {
  const env = { held };
  const { addPreviews } = new Function(
    "configRead",
    "cloneJSON",
    "previewsEnabled",
    "isBootHeld",
    "location",
    SOURCE + "\nreturn { addPreviews };",
  )(
    (k) => ({ previewLengthSeconds: 5, previewSound: false })[k],
    (v) => JSON.parse(JSON.stringify(v)),
    () => true,
    () => env.held,
    { hash: "#/browse" },
  );
  return {
    env,
    batch: (n) => {
      const items = [];
      for (let i = 0; i < n; i++) items.push({ tileRenderer: { onSelectCommand: { watchEndpoint: { videoId: "v" + i } } } });
      addPreviews(items);
      return items.map((it) => !!it.tileRenderer.onFocusCommand);
    },
  };
}

test("during the splash, the initial-focus tile (the first) gets no preview; the others do", () => {
  const s = scenario(true);
  assert.deepEqual(s.batch(4), [false, true, true, true]);
});

test("after the splash clears, every tile gets its preview", () => {
  const s = scenario(true);
  s.batch(2);
  s.env.held = false;
  assert.deepEqual(s.batch(3), [true, true, true]);
});

test("with no splash at all, every tile gets its preview", () => {
  assert.deepEqual(scenario(false).batch(3), [true, true, true]);
});
}

// --- Merged from preview-quality.test.cjs ---
{
// The quality handler sets the player's quality. On a browse page the playing video is a
// preview, so it is capped. On the watch page the preferred quality applies, and a route change
// applies it again, so a preview cap never stays on a watch video.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { blankSyntax } = require("../support/module-source.cjs");

const ROOT = path.join(__dirname, "..", "..");
const SOURCE = "function debugLog() {}\n" + blankSyntax(fs.readFileSync(path.join(ROOT, "mods/shared/scheduler.js"), "utf8")) + "\n" + blankSyntax(fs.readFileSync(path.join(ROOT, "mods/shared/eventBus.js"), "utf8")) + "\n" + blankSyntax(fs.readFileSync(path.join(ROOT, "mods/core/runtimeState.js"), "utf8")) + "\n" + blankSyntax(fs.readFileSync(path.join(ROOT, "mods/shared/player/controller.js"), "utf8")) + "\n" + blankSyntax(fs.readFileSync(path.join(ROOT, "mods/features/preferredVideoQuality.js"), "utf8")) + "\n;initPreferredVideoQuality();";

const QUALITIES = [
  { quality: "hd1080", qualityLabel: "1080p" },
  { quality: "hd720", qualityLabel: "720p" },
  { quality: "large", qualityLabel: "480p" },
  { quality: "medium", qualityLabel: "360p" },
];

function run({ hash, preferred, cap }) {
  const applied = [];
  const hashListeners = [];
  let stateListener = null;
  const location = { hash };
  const player = {
    getPlayerStateObject: () => ({ isPlaying: true }),
    getVideoData: () => ({ video_id: "vid" }),
    getVideoStats: () => ({}),
    getAvailableQualityData: () => QUALITIES,
    setPlaybackQualityRange: (a, b) => applied.push([a, b]),
    addEventListener: (type, fn) => {
      if (type === "onStateChange") stateListener = fn;
    },
    removeEventListener: () => {},
  };
  const cfg = { preferredVideoQuality: preferred, previewMaxQuality: cap };
  new Function(
    "configRead",
    "configChangeEmitter",
    "getCurrentPlayer",
    "getCurrentVideo",
    "getPlayerVideoId",
    "watchPlayer",
    "watchVideoId",
    "location",
    "window",
    "setTimeout",
    "clearTimeout",
    "console",
    SOURCE,
  )(
    (k) => cfg[k],
    { addEventListener() {} },
    () => player,
    () => null,
    (p) => (p && p.getVideoData ? (p.getVideoData() || {}).video_id || "" : ""),
    (cb) => cb(player),
    () => {},
    location,
    {
      addEventListener: (type, fn) => {
        if (type === "hashchange") hashListeners.push(fn);
      },
    },
    () => 0,
    () => {},
    console,
  );
  if (stateListener && applied.length === 0) stateListener();
  return {
    applied,
    changeRoute(next) {
      location.hash = next;
      hashListeners.forEach((fn) => fn());
    },
  };
}

test("a preview on a browse page is capped at the preview quality, not the global 1080p", () => {
  assert.deepEqual(run({ hash: "#/browse", preferred: "1080p", cap: "480p" }).applied, [["large", "large"]]);
});

test("a preview with the default auto quality is still capped (auto would remove the cap)", () => {
  assert.deepEqual(run({ hash: "#/browse", preferred: "auto", cap: "720p" }).applied, [["hd720", "hd720"]]);
});

test("a preference already below the cap is kept on a browse page", () => {
  assert.deepEqual(run({ hash: "#/browse", preferred: "360p", cap: "720p" }).applied, [["medium", "medium"]]);
});

test("the watch page is not capped: auto stays auto, a fixed preference applies as chosen", () => {
  assert.deepEqual(run({ hash: "#/watch?v=abc", preferred: "auto", cap: "480p" }).applied, [["auto", "auto"]]);
  assert.deepEqual(run({ hash: "#/watch?v=abc", preferred: "1080p", cap: "480p" }).applied, [["hd1080", "hd1080"]]);
});

test("the preview cap set to No limit leaves previews to the preference", () => {
  assert.deepEqual(run({ hash: "#/browse", preferred: "auto", cap: "off" }).applied, [["auto", "auto"]]);
});

test("a route change re-applies the quality: a preview cap does not stay on the watch video", () => {
  const r = run({ hash: "#/browse", preferred: "auto", cap: "480p" });
  assert.deepEqual(r.applied, [["large", "large"]], "the preview is capped");
  r.changeRoute("#/watch?v=abc");
  assert.deepEqual(r.applied[r.applied.length - 1], ["auto", "auto"], "the watch video gets the preferred quality");
});

test("repeated route changes within the same kind of route, and repeated state changes, apply the range once", () => {
  const r = run({ hash: "#/watch?v=abc", preferred: "auto", cap: "480p" });
  const before = r.applied.length;
  r.changeRoute("#/watch?v=abc&t=10");
  r.changeRoute("#/watch?v=abc&t=11");
  assert.equal(r.applied.length, before, "watch to watch changes nothing");
});
}
