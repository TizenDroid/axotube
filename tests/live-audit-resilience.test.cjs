"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function readMod(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function stripEsmToCjs(src) {
  return src
    .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .replace(/export\s+function\s+([A-Za-z0-9_$]+)/g, "function $1")
    .replace(/export\s+var\s+/g, "var ")
    .replace(/export\s+let\s+/g, "let ")
    .replace(/export\s+const\s+/g, "const ");
}

test("Fix 1: ui.js isDeepLinkLaunch detects watch, playlist, search, and non-Home browse deep-links while allowing Home", () => {
  const src = readMod("mods/ui/ui.js");
  assert.match(src, /if\s*\(!isDeepLinkLaunch\(\)\)/, "startup launchTo/reloadHome guarded by isDeepLinkLaunch()");
  const match = src.match(/export function isDeepLinkLaunch[\s\S]*?\n\}/);
  assert.ok(match, "isDeepLinkLaunch exported");
  const fn = vm.runInNewContext("(" + match[0].replace(/^export\s+/, "") + ")");

  assert.equal(fn({ hash: "", search: "" }), false);
  assert.equal(fn({ hash: "#/", search: "" }), false);
  assert.equal(fn({ hash: "#/browse?c=FEwhat_to_watch", search: "" }), false);
  assert.equal(fn({ hash: "#/watch?v=aircAruvnKk", search: "" }), true);
  assert.equal(fn({ hash: "#/browse?c=FEsubscriptions", search: "" }), true);
  assert.equal(fn({ hash: "#/search?q=jee", search: "" }), true);
  assert.equal(fn({ hash: "#/", search: "?v=aircAruvnKk" }), true);
  assert.equal(fn({ hash: "#/", search: "?list=PL12345" }), true);
});

test("Fix 2: autoSubtitles dedupes translated track refresh and toggleForceEnglishSubtitles OFF disables captions cleanly", () => {
  const subSrc = readMod("mods/features/autoSubtitles.js");
  assert.match(subSrc, /export function tracksMatch\(/, "tracksMatch helper present");
  assert.match(subSrc, /if \(refresh && pick\.translationLanguage && tracksMatch\(current, pick\)\)/, "skips redundant translated track setOption on refresh");
  assert.match(subSrc, /if \(key === "autoSubtitleForceEnglishAuto" && !configRead\("autoSubtitleForceEnglishAuto"\)\)/, "respects user OFF toggle when enableAutoSubtitles is true");

  const handlersSrc = readMod("mods/platforms/shared/remoteShortcuts/handlers.js");
  assert.match(handlersSrc, /__axotubeUserCaptionOffVideoId = forceVid \|\| "__force_en_off__"/, "marks user caption off when Force English toggled OFF");
  assert.match(handlersSrc, /playerForForce\.setOption\("captions", "track", \{\}\)/, "clears active caption track when Force English toggled OFF");
  assert.match(handlersSrc, /playerForForce\.toggleSubtitlesOff\(\)/, "calls toggleSubtitlesOff when Force English toggled OFF");
});

test("Fix 3: remoteShortcuts/helpers.js falls back to Leanback watch DOM metadata and parses ?c= browseId", () => {
  const src = readMod("mods/platforms/shared/remoteShortcuts/helpers.js");
  assert.match(src, /ytlr-watch-metadata > yt-formatted-string/, "reads title from 2026 Leanback watch metadata");
  assert.match(src, /ytlr-watch-metadata ytlr-video-metadata-line yt-formatted-string/, "reads channel from 2026 Leanback watch metadata line");
  assert.equal(src.includes("/^#\\/browse\\?(?:[^#]*&)?c=([^&#]+)/i"), true, "refreshFeedAction parses ?c=<browseId> hash format");
});

test("Fix 4: audioMode/overlay.js imports formatClock and falls back to watch DOM metadata for title/channel", () => {
  const src = readMod("mods/features/audioMode/overlay.js");
  assert.match(src, /import\s*\{\s*formatClock\s*\}\s*from\s*"\.\.\/\.\.\/shared\/clockFormat\.js"/, "imports formatClock");
  assert.match(src, /ytlr-watch-metadata > yt-formatted-string/, "reads title fallback from watch DOM");
  assert.match(src, /ytlr-watch-metadata ytlr-video-metadata-line yt-formatted-string/, "reads channel fallback from watch DOM");
});

test("Fix 5: exactUploadDate.js extracts publishedTimeText from 2026 WatchNext responses and falls back to getWatchNextResponse()", () => {
  const src = readMod("mods/features/exactUploadDate.js");
  assert.match(src, /cur\.publishedTimeText/, "extracts publishedTimeText from /next responses");
  assert.match(src, /player\.getWatchNextResponse/, "falls back to player.getWatchNextResponse() when playerResponse lacks microformat");

  const code = stripEsmToCjs(src) + "\nmodule.exports = { captureUploadDateFromResponse, formatExactUploadDate, getExactUploadDate, clearExactUploadDateCache };";
  const sandbox = {
    module: { exports: {} },
    exports: {},
    createBoundedCache: () => {
      const m = new Map();
      return {
        get: (k) => m.get(k),
        set: (k, v) => m.set(k, v),
        clear: () => m.clear(),
      };
    },
  };
  vm.runInNewContext(code, sandbox);
  const mod = sandbox.module.exports;

  const wnPayload = {
    currentVideoEndpoint: { watchEndpoint: { videoId: "R5-yRhw7BxM" } },
    engagementPanels: [
      {
        engagementPanelSectionListRenderer: {
          content: {
            structuredDescriptionContentRenderer: {
              items: [
                {
                  videoDescriptionHeaderRenderer: {
                    publishedTimeText: { simpleText: "Published on Dec 11, 2026" },
                  },
                },
              ],
            },
          },
        },
      },
    ],
  };
  const formatted = mod.captureUploadDateFromResponse(wnPayload);
  assert.equal(formatted, "Dec 11, 2026");
  assert.equal(mod.getExactUploadDate("R5-yRhw7BxM"), "Dec 11, 2026");
});

test("Zero em-dashes in all live-audit resilience edited files", () => {
  const files = [
    "mods/ui/ui.js",
    "mods/features/autoSubtitles.js",
    "mods/platforms/shared/remoteShortcuts/handlers.js",
    "mods/platforms/shared/remoteShortcuts/helpers.js",
    "mods/features/audioMode/overlay.js",
    "mods/features/exactUploadDate.js",
  ];
  for (const rel of files) {
    const content = readMod(rel);
    assert.equal(content.includes("\u2014"), false, `${rel} must contain zero em-dashes`);
  }
});
