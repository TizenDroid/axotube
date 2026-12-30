// Runs playlistEndStopper.js through the real response pipeline. The /next shapes
// are the ones YouTube's TV API sent for public playlists of 2 to 182 videos and a
// mix (captured 2026-12-25), reduced to the fields that matter.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const FILES = ["mods/shared/responsePipeline.js", "mods/features/playlistEndStopper.js"];

function load() {
  const errors = [];
  const ctx = chrome47.createContext({
    console: { error: (...args) => errors.push(args), warn() {}, log() {} },
    window: {},
    setTimeout() {},
    scheduleTimeout() {},
    setPipelineMetricsState() {},
    debugLog() {},
    configRead() {},
  });
  for (const file of FILES) {
    let src = fs.readFileSync(path.join(ROOT, file), "utf8");
    for (const re of [BLANK_IMPORT, BLANK_EXPORT_LIST, BLANK_EXPORT]) src = src.replace(re, blank);
    vm.runInContext(src, ctx, { filename: file });
  }
  vm.runInContext("installResponsePipeline([]); initPlaylistEndStopper();", ctx);
  return {
    run: (code) => vm.runInContext(code, ctx),
    parse(value) {
      ctx.input = JSON.stringify(value);
      const out = JSON.parse(vm.runInContext("JSON.stringify(JSON.parse(input))", ctx));
      assert.deepEqual(errors, []);
      return out;
    },
  };
}

const LIST = "PLlist";
const inList = (videoId, index) => ({
  autoplayEndpointRenderer: { endpoint: { watchEndpoint: { videoId, playlistId: LIST, index } } },
});
const recommended = { autonavEndpointRenderer: { endpoint: { watchEndpoint: { videoId: "other" } } } };
const nextButton = { maybeHistoryEndpointRenderer: { endpoint: { watchEndpoint: { videoId: "other" } } } };
const replayEndpoint = { watchEndpoint: { videoId: "last", playlistId: LIST, index: 1 } };

function next({ normal = recommended, playlist = { playlistId: LIST, currentIndex: 1, totalVideos: 2 }, overlay } = {}) {
  return {
    contents: {
      singleColumnWatchNextResults: {
        ...(playlist && { playlist: { playlist } }),
        autoplay: {
          autoplay: {
            sets: [
              { mode: "NORMAL", autoplayVideoRenderer: normal, nextVideoRenderer: nextButton },
              { mode: "LOOP", autoplayVideoRenderer: inList("first", 0) },
              { mode: "SHUFFLE", autoplayVideoRenderer: inList("first", 0) },
            ],
            replayVideoRenderer: {
              pivotVideoRenderer: {
                videoId: "last",
                thumbnail: { thumbnails: [{ url: "last.jpg" }] },
                title: { simpleText: "Last video" },
                shortBylineText: { runs: [{ text: "Channel" }] },
                overlayIcon: { iconType: "REPLAY" },
                overlayLabel: { simpleText: "Replay" },
                navigationEndpoint: replayEndpoint,
              },
            },
          },
        },
      },
    },
    playerOverlays: {
      playerOverlayRenderer: overlay || {
        autoplay: { playerOverlayAutoplayRenderer: { title: { simpleText: "Up next" }, countDownSecs: 5 } },
        replay: {
          playerOverlayReplayRenderer: { navigationEndpoint: { watchEndpoint: { videoId: "last" } } },
        },
        isAutoplayEnabled: true,
      },
    },
  };
}
const autoplayOf = (r) => r.contents.singleColumnWatchNextResults.autoplay.autoplay;
const overlayOf = (r) => r.playerOverlays.playerOverlayRenderer;

test("last video: the recommendation is gone, the Replay card stays in the playlist", () => {
  const out = load().parse(next());
  const [normal, loop, shuffle] = autoplayOf(out).sets;
  assert.equal(normal.autoplayVideoRenderer, undefined);
  // Without it the TV app leaves the player at the end of the video.
  assert.deepEqual(normal.nextVideoRenderer, nextButton);
  assert.deepEqual(loop.autoplayVideoRenderer, inList("first", 0));
  assert.deepEqual(shuffle.autoplayVideoRenderer, inList("first", 0));

  assert.deepEqual(Object.keys(overlayOf(out)).sort(), ["isAutoplayEnabled", "replay"]);
  assert.deepEqual(overlayOf(out).replay.playerOverlayReplayRenderer, {
    background: { thumbnails: [{ url: "last.jpg" }] },
    overlayIcon: { iconType: "REPLAY" },
    overlayLabel: { simpleText: "Replay" },
    title: { simpleText: "Last video" },
    shortBylineText: { runs: [{ text: "Channel" }] },
    navigationEndpoint: replayEndpoint,
  });
});

test("an overlay without a Replay card gets one", () => {
  const out = load().parse(next({ overlay: { isAutoplayEnabled: true } }));
  assert.deepEqual(overlayOf(out).replay.playerOverlayReplayRenderer.navigationEndpoint, replayEndpoint);
});

test("the overlay stays as it is when no Replay card can be made", () => {
  const input = next({ overlay: { autoplay: { a: 1 } } });
  delete autoplayOf(input).replayVideoRenderer;
  const out = load().parse(input);
  assert.equal(autoplayOf(out).sets[0].autoplayVideoRenderer, undefined);
  assert.deepEqual(overlayOf(out), { autoplay: { a: 1 } });
});

test("other videos are left alone", () => {
  const app = load();
  const mix = { playlistId: LIST, currentIndex: 0, isInfinite: true };
  for (const input of [
    next({ normal: inList("second", 1) }), // the playlist goes on
    next({ normal: inList("third", 2), playlist: mix }),
    next({ playlist: null }), // no playlist: Up next is wanted
    next({ normal: null }), // nothing would play anyway
    next({ normal: { mdxAutoplayVideoRenderer: { videoId: "x" } } }), // cast session
    { contents: {} },
  ]) {
    const expected = JSON.parse(JSON.stringify(input));
    assert.deepEqual(app.parse(input), expected);
  }
});

test("turning the setting off removes the hook, turning it on twice adds one", () => {
  const app = load();
  app.run("initPlaylistEndStopper();");
  assert.equal(app.run("registeredHooks.length"), 1);
  app.run("destroyPlaylistEndStopper();");
  assert.equal(app.run("registeredHooks.length"), 0);
  const input = next();
  assert.deepEqual(app.parse(input), JSON.parse(JSON.stringify(input)));
});

test("Go Home on video end stays out of playlists, so the Replay card is not left", () => {
  const ctx = chrome47.createContext({ createDepResolver: (_defaults, active) => (deps) => deps || active() });
  let src = fs.readFileSync(path.join(ROOT, "mods/features/playbackTweaks.js"), "utf8");
  for (const re of [BLANK_IMPORT, BLANK_EXPORT_LIST, BLANK_EXPORT]) src = src.replace(re, blank);
  vm.runInContext(src, ctx, { filename: "playbackTweaks.js" });
  const goesHome = (hash) => {
    const window = { location: { hash, search: "" } };
    return ctx.handleGoHomeOnVideoEnd(null, {
      window,
      configRead: (key) => key === "enableGoHomeOnVideoEnd",
      isWatchPageActive: () => true,
      getLoopMode: () => "off",
    });
  };
  assert.equal(goesHome("#/watch?v=last&list=PLlist&index=1"), false);
  assert.equal(goesHome("#/watch?v=last"), true);
});
