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

test("ui.css disables grayscale filter for watched tiles in Ultra Performance Mode", () => {
  const css = fs.readFileSync(path.join(ROOT, "mods", "ui", "ui.css"), "utf8");
  assert.ok(
    css.includes("body.axo-dim-watched.axo-dim-watched-ultra"),
    "ui.css must define axo-dim-watched-ultra override to drop grayscale filter in ultra mode",
  );
});

test("ui.css and theme.js preserve watch layout, gate FixedUI action rules, and enforce focus icon contrast", () => {
  const css = fs.readFileSync(path.join(ROOT, "mods", "ui", "ui.css"), "utf8");
  const lines = css.split(/\r?\n/);
  const themeSrc = fs.readFileSync(path.join(ROOT, "mods", "ui", "theme.js"), "utf8");

  assert.doesNotMatch(
    css,
    /ytlr-watch-default\s*>\s*div\s*>\s*yt-focus-container\s*\{[^}]*position\s*:/,
    "ui.css must not override position on ytlr-watch-default > div > yt-focus-container",
  );
  assert.ok(
    !css.includes("ytlr-watch-default > div > yt-focus-container::before"),
    "ui.css must not inject a ::before scrim on ytlr-watch-default > div > yt-focus-container",
  );
  assert.doesNotMatch(
    css,
    /body\.WEB_PAGE_TYPE_WATCH\s+ytlr-player-actions-container/,
    "ui.css must not apply un-gated body.WEB_PAGE_TYPE_WATCH ytlr-player-actions-container rules outside body.app-quality-root",
  );
  assert.ok(
    css.includes("body.WEB_PAGE_TYPE_WATCH ytlr-watch-default ytlr-progress-bar > div"),
    "ui.css boosts progress bar timestamp contrast",
  );

  const focusIconLine = lines.find(
    (l) => l.includes("body.app-quality-root ytlr-player-actions-container .zylon-focus yt-icon"),
  );
  assert.ok(focusIconLine, "FixedUI .zylon-focus icon contrast rule exists");
  for (const sel of ["yt-icon", "yt-icon-shape", "c3-icon", "svg", "path"]) {
    assert.ok(
      focusIconLine.includes(`.zylon-focus ${sel}`),
      `FixedUI .zylon-focus icon rule must cover ${sel}`,
    );
  }
  assert.ok(focusIconLine.includes("color:#0f0f0f!important"), "focus icon rule sets dark color");
  assert.ok(focusIconLine.includes("fill:#0f0f0f!important"), "focus icon rule sets dark fill");

  assert.ok(
    themeSrc.includes("ytlr-watch-default ytlr-animated-overlay{background-color:transparent!important}"),
    "theme.js keeps watch animated-overlay background-color transparent without stripping background-image scrims",
  );
});

test("customUI.js clones raw.slice() in settingActionGroup and engagementActionButton instead of mutating in place", () => {
  const src = fs.readFileSync(path.join(ROOT, "mods", "ui", "customUI.js"), "utf8");
  assert.match(
    src,
    /inst\[settingActionGroup\]\s*=\s*function\s*\(\)\s*\{\s*const raw = origSettingActionGroup\.apply\(this, arguments\);\s*if \(!configRead\("enablePatchingVideoPlayer"\) \|\| !Array\.isArray\(raw\)\) return raw;\s*const res = raw\.slice\(\);/,
    "settingActionGroup must clone raw.slice() before splicing",
  );
  assert.match(
    src,
    /inst\[engagementActionButton\]\s*=\s*function\s*\(\)\s*\{\s*const raw = origEngagementActionButton\.apply\(this, arguments\);\s*if \(!configRead\("enablePatchingVideoPlayer"\) \|\| !Array\.isArray\(raw\)\) return raw;\s*let res = raw\.slice\(\);/,
    "engagementActionButton must clone raw.slice() before pushing",
  );
});
