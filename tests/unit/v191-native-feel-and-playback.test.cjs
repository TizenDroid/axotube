"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const esbuild = require("esbuild");

const ROOT = path.resolve(__dirname, "..", "..");

function loadMod(relPath) {
  const result = esbuild.buildSync({
    entryPoints: [path.join(ROOT, relPath)],
    bundle: true,
    format: "cjs",
    target: "es2020",
    write: false,
  });
  const mod = { exports: {} };
  const fn = vm.runInThisContext("(function(module, exports){\n" + result.outputFiles[0].text + "\n})", {
    filename: relPath,
  });
  fn(mod, mod.exports);
  return mod.exports;
}

test("standalone/index.html uses #0f0f0f YouTube-dark splash without cyan progress bar and delays diagnostics 4s", () => {
  const html = fs.readFileSync(path.join(ROOT, "standalone", "index.html"), "utf8");
  assert.match(html, /background-color:\s*#0f0f0f/i, "splash background must be #0f0f0f");
  assert.doesNotMatch(html, /#0DC1E9/i, "cyan progress bar accent must be removed");
  assert.doesNotMatch(html, /class="progress-bar"/, "progress bar element must be removed");
  assert.match(html, /DIAGNOSTIC_REVEAL_MS\s*=\s*4000/, "diagnostics must wait 4000ms before revealing");
  assert.match(html, /id="status"/, "status element must remain for slow/error diagnostics");

  const configXml = fs.readFileSync(path.join(ROOT, "standalone", "config.xml"), "utf8");
  assert.match(configXml, /prelaunch\.support" value="true"/);
  assert.match(configXml, /reload="disable"/);
  assert.match(configXml, /eden_resume/);
});

test("warm appcontrol and castReceiver route directly into live SPA with startTimeSeconds and no redundant hash reload", () => {
  const { navigateToVideo } = loadMod("mods/platforms/tizen/smartHubBridge.js");
  const { buildCommand, parseStartTimeSeconds, handleWarmCastAppControl } = loadMod("mods/features/castReceiver.js");

  const dispatched = [];
  const fakeWin = { location: { hash: "#/browse" } };
  const ok = navigateToVideo(
    { videoId: "dQw4w9WgXcQ", playlistId: "PL1234567890", startTimeSeconds: 95 },
    {
      window: fakeWin,
      dispatchCommand: (cmd) => {
        dispatched.push(cmd);
        return true;
      },
    }
  );
  assert.equal(ok, true);
  assert.equal(dispatched.length, 1);
  assert.deepEqual(dispatched[0], {
    watchEndpoint: { videoId: "dQw4w9WgXcQ", playlistId: "PL1234567890", startTimeSeconds: 95 },
  });
  assert.equal(fakeWin.location.hash, "#/browse", "must not overwrite location.hash when live SPA dispatched");

  assert.equal(parseStartTimeSeconds("1m30s"), 90);
  assert.equal(parseStartTimeSeconds("42"), 42);
  assert.deepEqual(buildCommand({ v: "dQw4w9WgXcQ", list: "PL1234567890", t: "1m15s" }), {
    watchEndpoint: { videoId: "dQw4w9WgXcQ", playlistId: "PL1234567890", startTimeSeconds: 75 },
  });

  const warmDispatched = [];
  const warmWin = {
    tizen: {
      application: {
        getCurrentApplication: () => ({
          getRequestedAppControl: () => ({
            appControl: {
              data: [
                {
                  key: "CAST_ARGS",
                  value: [JSON.stringify({ args: "v=abc123DEF45&t=120" })],
                },
              ],
            },
          }),
        }),
      },
    },
  };
  const cmd = handleWarmCastAppControl({
    window: warmWin,
    dispatchWhenReady: (c) => warmDispatched.push(c),
    now: () => 10000,
  });
  assert.deepEqual(cmd, {
    watchEndpoint: { videoId: "abc123DEF45", startTimeSeconds: 120 },
  });
  assert.equal(warmDispatched.length, 1);
});

test("GPU translate3d D-pad transitions in ui.css and default-on Thumbnail-Over-Spinner in fidelityMode.js", () => {
  const css = fs.readFileSync(path.join(ROOT, "mods", "ui", "ui.css"), "utf8");
  assert.match(css, /translate3d\(0,0,0\)/, "focused tiles should promote via translate3d");
  assert.match(css, /ytlr-tile-renderer\.zylon-focus[\s\S]*box-shadow:\s*none!important/);
  assert.match(css, /ytlr-tile-renderer\.zylon-focus[\s\S]*backdrop-filter:\s*none!important/);

  const { isThumbnailOverSpinnerAllowed, isDwellPrefetchAllowed } = loadMod("mods/features/fidelityMode.js");
  // Thumbnail-Over-Spinner works even when enableFidelityMode is false
  assert.equal(
    isThumbnailOverSpinnerAllowed((k) => (k === "enableFidelityMode" ? false : undefined)),
    true
  );
  // Respects explicit opt-out
  assert.equal(
    isThumbnailOverSpinnerAllowed((k) => (k === "enableThumbnailOverSpinner" ? false : true)),
    false
  );
  // Dwell prefetch stays gated behind enableFidelityMode
  assert.equal(
    isDwellPrefetchAllowed((k) => (k === "enableFidelityMode" ? false : true)),
    false
  );
});

test("streamFormats pre-stream quality lock and opt-in 30fps cap preserve audio and hover previews", () => {
  const { applyStreamFormatFilter } = loadMod("mods/features/streamFormats.js");

  const makePayload = () => ({
    playabilityStatus: { status: "OK" },
    streamingData: {
      adaptiveFormats: [
        { itag: 313, mimeType: 'video/webm; codecs="vp9"', height: 2160, fps: 30 },
        { itag: 303, mimeType: 'video/webm; codecs="vp9"', height: 1080, fps: 60 },
        { itag: 248, mimeType: 'video/webm; codecs="vp9"', height: 1080, fps: 30 },
        { itag: 247, mimeType: 'video/webm; codecs="vp9"', height: 720, fps: 30 },
        { itag: 244, mimeType: 'video/webm; codecs="vp9"', height: 480, fps: 30 },
        { itag: 251, mimeType: 'audio/webm; codecs="opus"', audioChannels: 2 },
      ],
    },
  });

  // 1. Pre-stream quality lock to 1080p with default cap30fps=false keeps both 1080p60 and 1080p30 + audio
  const p1 = makePayload();
  applyStreamFormatFilter(p1, "any", "resolution", {
    preferredVideoQuality: "1080p",
    cap30fps: false,
    preferDolby51Passthrough: false,
    blockVoiceBoostAudio: false,
  });
  const itags1 = p1.streamingData.adaptiveFormats.map((f) => f.itag);
  assert.deepEqual(itags1, [303, 248, 251]);

  // 2. Opt-in cap30fps=true drops 1080p60 and keeps 1080p30 + audio
  const p2 = makePayload();
  applyStreamFormatFilter(p2, "any", "resolution", {
    preferredVideoQuality: "1080p",
    cap30fps: true,
    preferDolby51Passthrough: false,
    blockVoiceBoostAudio: false,
  });
  const itags2 = p2.streamingData.adaptiveFormats.map((f) => f.itag);
  assert.deepEqual(itags2, [248, 251]);

  // 3. Nearest <= target height (1440p falls back cleanly to 1080p when 1440p is unavailable)
  const p3 = makePayload();
  applyStreamFormatFilter(p3, "any", "resolution", {
    preferredVideoQuality: "1440p",
    cap30fps: false,
    preferDolby51Passthrough: false,
    blockVoiceBoostAudio: false,
  });
  const heights3 = p3.streamingData.adaptiveFormats.filter((f) => f.height).map((f) => f.height);
  assert.deepEqual(heights3, [1080, 1080]);

  // 4. Hover previews are NOT locked to 4K/1080p
  const preview = makePayload();
  delete preview.playabilityStatus;
  preview.previewPlayabilityStatus = { status: "OK" };
  applyStreamFormatFilter(preview, "any", "resolution", {
    preferredVideoQuality: "2160p",
    cap30fps: false,
    preferDolby51Passthrough: false,
    blockVoiceBoostAudio: false,
  });
  assert.equal(preview.streamingData.adaptiveFormats.length, 6);
});

test("streamFormats Dolby 5.1 passthrough (itag 328/380) and Voice Boost (vb=1) audio blocking", () => {
  const { applyStreamFormatFilter } = loadMod("mods/features/streamFormats.js");
  const { isVoiceBoostFormat } = loadMod("mods/shared/xtagsDecoder.js");

  assert.equal(isVoiceBoostFormat({ xtags: "acont=original:vb=1" }), true);
  assert.equal(isVoiceBoostFormat({ isVb: true }), true);
  assert.equal(isVoiceBoostFormat({ xtags: "acont=original" }), false);

  const payload = {
    playabilityStatus: { status: "OK" },
    streamingData: {
      adaptiveFormats: [
        { itag: 248, mimeType: 'video/webm; codecs="vp9"', height: 1080, fps: 30 },
        { itag: 256, mimeType: 'audio/mp4; codecs="mp4a.40.5"', audioChannels: 6 },
        { itag: 338, mimeType: 'audio/webm; codecs="opus"', audioChannels: 6 },
        { itag: 380, mimeType: 'audio/mp4; codecs="ac-3"', audioChannels: 6 },
        { itag: 328, mimeType: 'audio/mp4; codecs="ec-3"', audioChannels: 6 },
        { itag: 140, mimeType: 'audio/mp4; codecs="mp4a.40.2"', audioChannels: 2, xtags: "acont=original:vb=1" },
        { itag: 251, mimeType: 'audio/webm; codecs="opus"', audioChannels: 2 },
      ],
    },
  };

  applyStreamFormatFilter(payload, "any", "resolution", {
    preferredVideoQuality: "auto",
    cap30fps: false,
    preferDolby51Passthrough: true,
    blockVoiceBoostAudio: true,
  });

  const itags = payload.streamingData.adaptiveFormats.map((f) => f.itag);
  // Non-Dolby 5.1 (256, 338) and Voice Boost (140) are removed; ec-3 (328) and ac-3 (380) come before stereo (251)
  assert.deepEqual(itags, [248, 328, 380, 251]);

  // Silence guard: if only Voice Boost audio exists, do not remove it
  const vbOnly = {
    playabilityStatus: { status: "OK" },
    streamingData: {
      adaptiveFormats: [
        { itag: 248, mimeType: 'video/webm; codecs="vp9"', height: 1080, fps: 30 },
        { itag: 140, mimeType: 'audio/mp4; codecs="mp4a.40.2"', audioChannels: 2, xtags: "vb=1" },
      ],
    },
  };
  applyStreamFormatFilter(vbOnly, "any", "resolution", {
    preferredVideoQuality: "auto",
    preferDolby51Passthrough: true,
    blockVoiceBoostAudio: true,
  });
  assert.deepEqual(
    vbOnly.streamingData.adaptiveFormats.map((f) => f.itag),
    [248, 140]
  );
});

test("streamFormats preserves full SABR adaptiveFormats ABR ladder when preferredVideoQuality is locked", () => {
  const { applyStreamFormatFilter } = loadMod("mods/features/streamFormats.js");

  const makeSabrPayload = () => ({
    playabilityStatus: { status: "OK" },
    streamingData: {
      serverAbrStreamingUrl: "https://rr1---sn-example.googlevideo.com/videoplayback?sabr=1&c=TVHTML5",
      formats: [
        { itag: 18, mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"', height: 360, fps: 30 },
      ],
      adaptiveFormats: [
        { itag: 313, mimeType: 'video/webm; codecs="vp9"', height: 2160, fps: 30 },
        { itag: 308, mimeType: 'video/webm; codecs="vp9"', height: 1440, fps: 60 },
        { itag: 248, mimeType: 'video/webm; codecs="vp9"', height: 1080, fps: 30 },
        { itag: 247, mimeType: 'video/webm; codecs="vp9"', height: 720, fps: 30 },
        { itag: 244, mimeType: 'video/webm; codecs="vp9"', height: 480, fps: 30 },
        { itag: 134, mimeType: 'video/mp4; codecs="avc1.4d401e"', height: 360, fps: 30 },
        { itag: 251, mimeType: 'audio/webm; codecs="opus"', audioChannels: 2 },
      ],
    },
  });

  // 1440p lock on SABR must NOT strip lower ABR rungs (prevents SABR rejection -> itag=18 403 / 60s stall)
  const sabr1440 = makeSabrPayload();
  applyStreamFormatFilter(sabr1440, "any", "resolution", {
    preferredVideoQuality: "1440p",
    cap30fps: false,
    preferDolby51Passthrough: false,
    blockVoiceBoostAudio: false,
  });
  assert.deepEqual(
    sabr1440.streamingData.adaptiveFormats.map((f) => f.itag),
    [313, 308, 248, 247, 244, 134, 251]
  );

  // 1080p lock on SABR (including nested playerResponse.streamingData) must also keep all ABR rungs
  const sabrNested = { playerResponse: makeSabrPayload() };
  applyStreamFormatFilter(sabrNested, "any", "resolution", {
    preferredVideoQuality: "1080p",
    cap30fps: false,
    preferDolby51Passthrough: false,
    blockVoiceBoostAudio: false,
  });
  assert.deepEqual(
    sabrNested.playerResponse.streamingData.adaptiveFormats.map((f) => f.itag),
    [313, 308, 248, 247, 244, 134, 251]
  );
});
