"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");

test("ui.css gates FixedUI rules behind body.app-quality-root and preserves dim-thumbnails in ultra mode", () => {
  const css = fs.readFileSync(path.join(ROOT, "mods", "ui", "ui.css"), "utf8");
  const lines = css.split(/\r?\n/);

  const actionsLine = lines.find((l) => l.includes("ytlr-player-actions-container > yt-focus-container"));
  assert.ok(actionsLine, "player actions rule exists");
  assert.ok(
    !actionsLine.includes(",ytlr-player-actions-container > yt-focus-container"),
    "FixedUI player actions rule must not be duplicated without body.app-quality-root",
  );

  const metaLine = lines.find((l) => l.includes("ytlr-watch-metadata yt-formatted-string"));
  assert.ok(metaLine, "watch metadata rule exists");
  assert.ok(
    !metaLine.includes(",ytlr-watch-metadata yt-formatted-string"),
    "FixedUI watch metadata rule must not be duplicated without body.app-quality-root",
  );

  assert.ok(
    css.includes("body.axotube-perf-ultra.axo-dim-thumbnails"),
    "ultra perf mode must preserve dim-thumbnails filter",
  );
});

test("numberKeyShortcuts and remoteShortcuts/helpers query includeAsr:true and call toggleSubtitlesOn/Off", () => {
  const numSrc = fs.readFileSync(path.join(ROOT, "mods", "features", "numberKeyShortcuts.js"), "utf8");
  const helperSrc = fs.readFileSync(path.join(ROOT, "mods", "platforms", "shared", "remoteShortcuts", "helpers.js"), "utf8");

  for (const [name, src] of [["numberKeyShortcuts.js", numSrc], ["remoteShortcuts/helpers.js", helperSrc]]) {
    assert.ok(src.includes('getOption("captions", "tracklist", { includeAsr: true })'), `${name} queries includeAsr: true`);
    assert.ok(src.includes("player.toggleSubtitlesOn()"), `${name} calls player.toggleSubtitlesOn()`);
    assert.ok(src.includes("player.toggleSubtitlesOff()"), `${name} calls player.toggleSubtitlesOff()`);
    assert.ok(src.includes("player.isSubtitlesOn"), `${name} checks player.isSubtitlesOn`);
  }
});

test("autoSubtitles.js does not let onApiChange prematurely detach onStateChange(1) refresh", () => {
  const src = fs.readFileSync(path.join(ROOT, "mods", "features", "autoSubtitles.js"), "utf8");
  assert.ok(src.includes("var onApiChange = function () {\n    runRefresh(false);\n  };") || src.includes("runRefresh(false)"), "onApiChange does not finalize");
  assert.ok(src.includes("if (state === 1) runRefresh(true);"), "onStateChange(1) finalizes one-shot refresh");
});

test("hideWatchedVideos.js reads ?c= browse param and subscribes body class persistence", () => {
  const src = fs.readFileSync(path.join(ROOT, "mods", "features", "hideWatchedVideos.js"), "utf8");
  assert.ok(src.includes("params.c || params.browseId"), "getCurrentPageName reads ?c= param");
  assert.ok(src.includes("subscribeBodyClass"), "hideWatchedVideos uses subscribeBodyClass");
});

test("exactUploadDate.js targets metadata line instead of title and avoids idomkey", () => {
  const src = fs.readFileSync(path.join(ROOT, "mods", "features", "exactUploadDate.js"), "utf8");
  assert.ok(src.includes("ytlr-watch-metadata ytlr-video-metadata-line"), "targets metadata line");
  assert.ok(!src.includes("[idomkey="), "never uses [idomkey=...]");
  assert.ok(src.includes("subscribeDom"), "waits via subscribeDom if metadata is not mounted yet");
});
