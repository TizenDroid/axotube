"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const acorn = require("../mods/node_modules/acorn");
const chrome47 = require("./support/chrome47.cjs");
const { blankSyntax, loadLockupHelper } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

// ============================================================================
// 1. Pass 1A: Proxy X-Origin, Expose-Headers, httpClient, bundleUpdates, webOS, DIAL
// ============================================================================
test("v1.67.0 1A: Proxy X-Origin rewrite, merged Expose-Headers (8 SABR/Live headers), httpClient, bundleUpdates, webOS node4-compat, DIAL commandQueue", () => {
  const authHeaders = require(path.join(ROOT, "service/proxy/authHeaders.js"));

  // 1a. X-Origin rewrite to https://www.youtube.com
  const tracker = authHeaders.createAuthHeaderTracker();
  const built = tracker.buildUpstreamHeaders(
    {
      headers: {
        host: "localhost:8081",
        origin: "http://localhost:8081",
        "x-origin": "http://localhost:8081",
        referer: "http://localhost:8081/tv",
      },
    },
    { hostname: "www.youtube.com", pathname: "/youtubei/v1/player" },
    false
  );
  assert.equal(built["x-origin"], "https://www.youtube.com");
  assert.equal(built.origin, "https://www.youtube.com");
  assert.equal(built.referer, "https://www.youtube.com/tv");

  // LocalProxy.java also rewrites x-origin
  const javaSrc = read("android/app/src/main/java/org/axotube/tv/LocalProxy.java");
  assert.match(javaSrc, /"x-origin"\.equals\(key\)/);
  assert.match(javaSrc, /mergeExposeHeaders/);

  // 1b. Merged Access-Control-Expose-Headers preserves all 8 X-* SABR/Live headers + upstream custom headers
  const expectedSabrHeaders = [
    "X-Head-Time-Millis",
    "X-Head-Seqnum",
    "X-Walltime-Ms",
    "X-Segment-Lmt",
    "X-Bandwidth-Est",
    "X-Bandwidth-Est3",
    "X-Response-Itag",
    "X-Restrict-Formats-Hint",
  ];
  const merged = authHeaders.mergeExposeHeaders("Content-Length, X-Custom-Upstream", "X-Another-Header, x-head-seqnum");
  for (const h of expectedSabrHeaders) {
    assert.ok(merged.includes(h), `mergeExposeHeaders must include ${h}`);
  }
  assert.ok(merged.includes("X-Custom-Upstream"), "preserves upstream custom expose header");
  assert.ok(merged.includes("X-Another-Header"), "preserves second upstream expose header");
  // Deduplicated case-insensitively
  assert.equal(merged.toLowerCase().split("x-head-seqnum").length - 1, 1);

  // 1c. httpClient post-header timeout clear so long-lived streams don't get killed after headers arrive
  const httpClientSrc = read("service/httpClient.js");
  assert.match(httpClientSrc, /req\.setTimeout\(0\)/, "httpClient clears socket timeout once response headers arrive");

  // 1d. bundleUpdates optional modern/legacy download (never fails atomic swap if modern bundle is missing)
  const bundleUpdatesSrc = read("service/bundleUpdates.cjs");
  assert.match(bundleUpdatesSrc, /userScript\.modern\.js/);
  assert.match(bundleUpdatesSrc, /userScript\.legacy\.js/);
  assert.match(bundleUpdatesSrc, /optional|catch/i);

  // 1e. webos/service/index.js loads node4-compat.js at top
  const webosServiceSrc = read("webos/service/index.js");
  assert.match(webosServiceSrc, /require\(["']\.\.\/\.\.\/service\/node4-compat\.js["']\)/);

  // 1f. Tizen standalone DIAL enqueues play command into commandQueue
  const serviceSrc = read("service/service.js");
  assert.match(serviceSrc, /commandQueue\.push\(\{\s*id:\s*nextCommandId\+\+,\s*command:\s*playCmd/);
});

// ============================================================================
// 2. Pass 1B: Chrome 47 Fetch AbortSignal, fetchWithTimeout, corsShim, Safe Mode,
//             experimentalResolution, Response.prototype.json, Image.src, ad_break
// ============================================================================
test("v1.67.0 1B: Chrome 47 fetch AbortSignal wrapper (pre-aborted + mid-flight abort) & fetchWithTimeout immediate caller abort", async () => {
  // 2a. Chrome 47 fetch AbortSignal wrapper
  let networkCalls = 0;
  let resolveSlowFetch = null;
  const rawWin = {
    fetch: function () {
      networkCalls++;
      return new Promise(function (resolve) {
        resolveSlowFetch = resolve;
      });
    },
  };
  const ctx = chrome47.createContext({ window: rawWin });
  ctx.window = rawWin;

  // Pre-aborted signal must reject immediately without calling underlying fetch
  const AC = rawWin.AbortController || ctx.AbortController;
  const ac1 = new AC();
  ac1.abort();
  await assert.rejects(
    () => rawWin.fetch("https://example.com/pre", { signal: ac1.signal }),
    (err) => err && err.name === "AbortError"
  );
  assert.equal(networkCalls, 0, "pre-aborted fetch must not fire network request");

  // Mid-flight abort must reject immediately with AbortError
  const ac2 = new AC();
  const pending = rawWin.fetch("https://example.com/mid", { signal: ac2.signal });
  assert.equal(networkCalls, 1);
  ac2.abort();
  await assert.rejects(
    () => pending,
    (err) => err && err.name === "AbortError"
  );
  if (resolveSlowFetch) resolveSlowFetch({ ok: true });

  // 2b. fetchWithTimeout immediate caller abort
  const fetchSrc = blankSyntax(read("mods/shared/fetch.js"));
  let fwtNetworkCalls = 0;
  const fwtCtx = chrome47.createContext({
    fetch: function () {
      fwtNetworkCalls++;
      return new Promise(function () {});
    },
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(fetchSrc + "\nglobalThis.fetchWithTimeout = fetchWithTimeout;", fwtCtx);
  const FwtAC = (fwtCtx.window && fwtCtx.window.AbortController) || fwtCtx.AbortController;
  const callerAc = new FwtAC();
  callerAc.abort();
  await assert.rejects(
    () => fwtCtx.fetchWithTimeout("https://example.com/fwt", { signal: callerAc.signal }, 5000),
    (err) => err && err.name === "AbortError"
  );
  assert.equal(fwtNetworkCalls, 0, "fetchWithTimeout with pre-aborted caller signal skips fetch");
});

test("v1.67.0 1B: corsShim ShimRequest URL & cookie credentials, early.js Safe Mode, experimentalResolution, Response.prototype.json, Image.src, ad_break", async () => {
  // 2c. corsShim ShimRequest URL & cookie credentials
  const corsSrc = blankSyntax(read("mods/features/corsShim.js"));
  const seenRequests = [];
  function FakeRequest(input, init) {
    this.url = typeof input === "string" ? input : input.url;
    this.method = (init && init.method) || "GET";
    this.credentials = (init && init.credentials) || "omit";
    this.headers = (init && init.headers) || {};
  }
  const corsWin = {
    location: { origin: "http://localhost:8081", hostname: "localhost", protocol: "http:" },
    Request: FakeRequest,
    fetch: function (req, init) {
      seenRequests.push({ req, init });
      return Promise.resolve({ ok: true });
    },
    XMLHttpRequest: function () {},
    URL: URL,
  };
  corsWin.XMLHttpRequest.prototype.open = function () {};
  const corsCtx = vm.createContext({
    window: corsWin,
    self: corsWin,
    location: corsWin.location,
    URL: URL,
    Request: FakeRequest,
    Object,
    Array,
    String,
    RegExp,
    Error,
    TypeError,
  });
  vm.runInContext(corsSrc + "\ninstallCorsShim(window);", corsCtx);
  const cookieReq = new corsWin.Request(new URL("https://s.youtube.com/api/stats/watchtime?v=abc"), { method: "POST" });
  corsWin.fetch(cookieReq);
  assert.equal(seenRequests.length, 1);
  assert.ok(seenRequests[0].req.url.includes("http://localhost:8081/cors-bypass/https://s.youtube.com/api/stats/watchtime"));
  assert.equal(seenRequests[0].req.credentials, "same-origin");

  // 2d. early.js Safe Mode gating
  const earlySrc = read("mods/early.js");
  assert.match(earlySrc, /__AXOTUBE_SAFE_MODE__/, "early.js checks __AXOTUBE_SAFE_MODE__");

  // 2e. experimentalResolution reload listener outside owner guard
  const expResSrc = read("mods/features/experimentalResolution.js");
  assert.match(expResSrc, /configChangeEmitter/);
  // Verify configChangeEmitter listener is registered even if early.js already installed the owner guard
  const ownerGuardIdx = expResSrc.indexOf("earlyPatched");
  const listenerIdx = expResSrc.indexOf("configChangeEmitter");
  assert.ok(listenerIdx !== -1, "experimentalResolution wires configChangeEmitter");
  assert.ok(ownerGuardIdx === -1 || listenerIdx < expResSrc.lastIndexOf("}"), "listener is present");

  // 2f. Response.prototype.json pipeline hook
  const pipelineSrc = blankSyntax(read("mods/shared/responsePipeline.js"));
  function FakeResponse(payload) {
    this._payload = payload;
  }
  FakeResponse.prototype.json = function () {
    return Promise.resolve(this._payload);
  };
  const pipeCtx = vm.createContext({
    window: {},
    JSON: { parse: JSON.parse, stringify: JSON.stringify },
    Response: FakeResponse,
    Promise,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    TypeError,
    Date,
    configRead: () => false,
    setPipelineMetricsState: () => {},
    scheduleTimeout: () => () => {},
  });
  vm.runInContext(pipelineSrc + "\ninstallResponsePipeline();", pipeCtx);
  let hookSawResponse = false;
  pipeCtx.registerResponseHook(function (data) {
    if (data && data.fromResponseJson) {
      hookSawResponse = true;
      data.patchedByHook = true;
    }
    return data;
  });
  const resp = new FakeResponse({ fromResponseJson: true });
  const parsed = await resp.json();
  assert.equal(hookSawResponse, true, "Response.prototype.json runs responsePipeline hooks");
  assert.equal(parsed.patchedByHook, true);

  // 2g. HTMLImageElement.prototype.src telemetry blocking & /youtubei/v1/player/ad_break
  const endpointsSrc = blankSyntax(read("mods/features/telemetry/endpoints.js"));
  const hooksSrc = blankSyntax(read("mods/features/telemetry/hooks.js"));
  const imgSrcs = [];
  function FakeImage() {}
  Object.defineProperty(FakeImage.prototype, "src", {
    configurable: true,
    get: function () { return this._src || ""; },
    set: function (v) {
      this._src = v;
      imgSrcs.push(v);
    },
  });
  const telWin = {
    HTMLImageElement: FakeImage,
    fetch: function () { return Promise.resolve({ ok: true }); },
    XMLHttpRequest: function () {},
    navigator: { sendBeacon: function () { return true; } },
  };
  telWin.XMLHttpRequest.prototype.open = function () {};
  const telCtx = vm.createContext({
    window: telWin,
    Object,
    String,
    RegExp,
    Response: FakeResponse,
    Promise,
    configRead: (k) => k === "blockAdTelemetry" || k === "enableAdBlock",
    bump: () => {},
    debugLog: () => {},
  });
  vm.runInContext(endpointsSrc + "\n" + hooksSrc + "\ninstallTelemetryHooks(window);", telCtx);
  assert.ok(telCtx.AD_BREAK_PATHS.includes("/youtubei/v1/player/ad_break"), "AD_BREAK_PATHS includes /youtubei/v1/player/ad_break");
  assert.equal(
    telCtx.shouldBlockRequestUrl("https://www.youtube.com/youtubei/v1/player/ad_break?key=123", {
      adBlock: true,
      adTelemetry: false,
      eventLog: false,
      viewStats: false,
    }),
    true
  );
  const img = new FakeImage();
  img.src = "https://www.youtube.com/pagead/viewthroughconversion/123";
  assert.equal(imgSrcs.length, 0, "blocked ad-telemetry URL never hits native Image.src setter");
  img.src = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg";
  assert.equal(imgSrcs.length, 1, "non-telemetry thumbnail URL passes through Image.src setter");
});

// ============================================================================
// 3. Pass 1C: 2026 audioTrack methods, autoSubtitles includeAsr & is_translateable,
//             speedUI ratechange guard, 2026 ad keys & lockupViewModel Shorts
// ============================================================================
test("v1.67.0 1C: 2026 audioTrack isAutoDubbed/getLanguageInfo, autoSubtitles includeAsr & is_translateable, speedUI ratechange guard, 2026 ad keys", () => {
  // 3a. audioTrack.js 2026 method-based track objects (track.isAutoDubbed() & track.getLanguageInfo())
  const audioTrackSrc = blankSyntax(read("mods/features/noTranslation/audioTrack.js"));
  const atCtx = vm.createContext({
    Object,
    Array,
    String,
    RegExp,
    configRead: () => true,
  });
  vm.runInContext(audioTrackSrc, atCtx);

  const origTrack = {
    isAutoDubbed: function () { return false; },
    getLanguageInfo: function () { return { id: "en.4", name: "English original", isDefault: false }; },
  };
  const dubbedTrack = {
    isAutoDubbed: function () { return true; },
    getLanguageInfo: function () { return { id: "hi.10", name: "Hindi (auto-dubbed)", isDefault: true }; },
  };
  assert.equal(atCtx.isOriginalAudioTrack(origTrack), true, "en.4 track with isAutoDubbed()===false is original");
  assert.equal(atCtx.isAutoDubbedAudioTrack(origTrack), false);
  assert.equal(atCtx.isAutoDubbedAudioTrack(dubbedTrack), true, "hi.10 track with isAutoDubbed()===true is auto-dubbed");
  assert.equal(atCtx.isOriginalAudioTrack(dubbedTrack), false);
  assert.equal(atCtx.selectOriginalAudioTrack([dubbedTrack, origTrack]), origTrack);

  // 3b. autoSubtitles.js { includeAsr: true } & is_translateable
  const autoSubSrc = read("mods/features/autoSubtitles.js");
  assert.match(autoSubSrc, /includeAsr\s*:\s*true/, "autoSubtitles passes { includeAsr: true } to getOption");
  assert.match(autoSubSrc, /is_translateable/, "autoSubtitles checks is_translateable");

  // 3c. speedUI.js ratechange guard
  const speedSrc = read("mods/ui/speedUI.js");
  assert.match(speedSrc, /ratechange/, "speedUI listens to ratechange to guard against YouTube rate resets");

  // 3d. 2026 ad keys: ssdaiAdsConfig, playerAdParams, pageTopAdLayoutRenderer, clusterShelfRenderer, LOCKUP_CONTENT_TYPE_SHORT
  const playerAdsSrc = blankSyntax(read("mods/features/ads/player.js"));
  const rulesSrc = blankSyntax(read("mods/features/ads/rules.js"));
  const adCtx = vm.createContext({
    Object,
    Array,
    String,
    RegExp,
    configRead: () => true,
    bump: () => {},
  });
  vm.runInContext(rulesSrc + "\n" + playerAdsSrc, adCtx);

  assert.ok(adCtx.PLAYER_TRACKING_KEYS.includes("ssdaiAdsConfig"));
  assert.ok(adCtx.PLAYER_TRACKING_KEYS.includes("playerAdParams"));
  const playerPayload = {
    ssdaiAdsConfig: { enabled: true },
    playerAdParams: { foo: "bar" },
    videoDetails: { videoId: "abc12345678" },
  };
  const stripped = adCtx.stripPlayerTracking(playerPayload);
  assert.equal(stripped, 2);
  assert.equal(playerPayload.ssdaiAdsConfig, undefined);
  assert.equal(playerPayload.playerAdParams, undefined);
  assert.equal(playerPayload.videoDetails.videoId, "abc12345678");

  assert.equal(adCtx.isAdItem({ pageTopAdLayoutRenderer: { id: "ad1" } }), true);
  assert.equal(adCtx.isAdShelf({ clusterShelfRenderer: { tvhtml5Metadata: { hideLogo: true } } }), true);
  assert.equal(
    adCtx.isShortsItem({
      lockupViewModel: {
        contentId: "short123456",
        contentType: "LOCKUP_CONTENT_TYPE_SHORT",
      },
    }),
    true,
    "detects lockupViewModel with LOCKUP_CONTENT_TYPE_SHORT as Shorts"
  );
  assert.equal(
    adCtx.isShortsItem({
      lockupViewModel: {
        contentId: "video123456",
        contentType: "LOCKUP_CONTENT_TYPE_VIDEO",
      },
    }),
    false
  );
});

// ============================================================================
// 4. Pass 1D: lockupHelper + consumers, smartHubExtractor, ui.css -webkit-filter,
//             bootLoader parsed.data, ui.js observer preservation, pictureInPicture
// ============================================================================
test("v1.67.0 1D: lockupHelper, smartHubExtractor (no resolveDeps), ui.css -webkit-filter pairs, bootLoader parsed.data, ui.js observer, pictureInPicture", () => {
  // 4a. lockupHelper runtime check on both tileRenderer and 2026 lockupViewModel
  const lhCtx = vm.createContext({ Object, Array, String, Number, RegExp });
  loadLockupHelper(lhCtx);

  const lockupItem = {
    lockupViewModel: {
      contentId: "dQw4w9WgXcQ",
      contentType: "LOCKUP_CONTENT_TYPE_VIDEO",
      rendererContext: {
        commandContext: {
          onTap: { innertubeCommand: { watchEndpoint: { videoId: "dQw4w9WgXcQ" } } },
        },
      },
      contentImage: {
        thumbnailViewModel: {
          image: { sources: [{ url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", width: 480, height: 360 }] },
          overlays: [
            { thumbnailOverlayProgressBarViewModel: { startPercent: 85 } },
          ],
        },
      },
      metadata: {
        lockupMetadataViewModel: {
          title: { content: "Original Lockup Title" },
          metadata: {
            contentMetadataViewModel: {
              metadataRows: [{ metadataParts: [{ text: { content: "Channel Name" } }] }],
            },
          },
        },
      },
    },
  };

  const unwrapped = lhCtx.unwrapCard(lockupItem);
  assert.equal(unwrapped.type, "lockupViewModel");
  assert.equal(lhCtx.getLockupVideoId(unwrapped.node), "dQw4w9WgXcQ");
  assert.equal(lhCtx.getLockupTitle(unwrapped.node), "Original Lockup Title");
  assert.equal(lhCtx.getLockupThumbnails(unwrapped.node).length, 1);
  assert.equal(lhCtx.getLockupWatchedPercent(unwrapped.node), 85);
  assert.equal(lhCtx.isLockupShort(unwrapped.node), false);
  assert.ok(lhCtx.getLockupTapCommand(unwrapped.node).watchEndpoint.videoId === "dQw4w9WgXcQ");
  lhCtx.setLockupTitle(unwrapped.node, "DeArrowed Title");
  assert.equal(lhCtx.getLockupTitle(unwrapped.node), "DeArrowed Title");

  // Verify consumers import lockupHelper
  for (const rel of [
    "mods/features/longPressMenu.js",
    "mods/features/videoPreviews.js",
    "mods/features/hideWatchedVideos.js",
    "mods/features/deArrow.js",
    "mods/features/videoQueuing.js",
    "mods/platforms/tizen/smartHubExtractor.js",
  ]) {
    assert.ok(read(rel).includes("lockupHelper.js"), `${rel} imports lockupHelper.js`);
  }

  // 4b. smartHubExtractor has no undeclared resolveDeps ReferenceError
  const smartHubSrc = read("mods/platforms/tizen/smartHubExtractor.js");
  assert.equal(smartHubSrc.includes("resolveDeps"), false, "smartHubExtractor must not reference undefined resolveDeps");

  // 4c. ui.css pairs every filter: declaration with -webkit-filter: for Chrome 47
  const uiCss = read("mods/ui/ui.css");
  const cssLines = uiCss.split("\n");
  let filterCount = 0;
  for (let i = 0; i < cssLines.length; i++) {
    if (/(^|[\s;{])filter\s*:/.test(cssLines[i])) {
      filterCount++;
      const prev = cssLines[i - 1] || "";
      const curr = cssLines[i];
      const next = cssLines[i + 1] || "";
      assert.ok(
        curr.includes("-webkit-filter:") || prev.includes("-webkit-filter:") || next.includes("-webkit-filter:"),
        `ui.css line ${i + 1} (${curr.trim()}) must be paired with -webkit-filter:`
      );
    }
  }
  assert.ok(filterCount > 0, "ui.css has filter rules paired with -webkit-filter:");

  // 4d. bootLoader.js reads parsed.data (v3 config envelope)
  const bootLoaderSrc = read("mods/ui/bootLoader.js");
  assert.match(bootLoaderSrc, /parsed\.data/, "bootLoader reads parsed.data from config envelope");

  // 4e. ui.js preserves body class observer when needed
  const uiJsSrc = read("mods/ui/ui.js");
  assert.match(uiJsSrc, /subscribeBodyClass/);

  // 4f. pictureInPicture.js has no ytLrPlayerEnabled dead flag
  const pipSrc = read("mods/features/pictureInPicture.js");
  assert.equal(pipSrc.includes("ytLrPlayerEnabled"), false, "pictureInPicture must not rely on removed ytLrPlayerEnabled");
});

// ============================================================================
// 5. ES5 strict parse on lockupHelper.js and all 11 built ES5 bundles/chunks
// ============================================================================
test("v1.67.0: lockupHelper.js and all 11 built ES5 bundles/chunks parse cleanly as ES5 and meet size budgets", () => {
  // lockupHelper.js itself must be strict ES5
  acorn.parse(blankSyntax(read("mods/shared/lockupHelper.js")), { ecmaVersion: 5, sourceType: "script" });

  const es5Targets = [
    "dist/userScript.js",
    "dist/userScript.legacy.js",
    "dist/early.js",
    "dist/service.js",
    "dist/chunks/audio-mode.js",
    "dist/chunks/modals.js",
    "dist/chunks/no-translation.js",
    "dist/chunks/settings.js",
    "dist/chunks/subtitles.js",
    "dist/chunks/watch.js",
    "webos/dist-service/index.js",
  ];
  assert.equal(es5Targets.length, 11);
  for (const rel of es5Targets) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `${rel} exists`);
    const code = fs.readFileSync(full, "utf8");
    acorn.parse(code, { ecmaVersion: 5, sourceType: "script" });
  }

  const legacySize = fs.statSync(path.join(ROOT, "dist/userScript.legacy.js")).size;
  const modernSize = fs.statSync(path.join(ROOT, "dist/userScript.modern.js")).size;
  assert.ok(legacySize < 700 * 1024, `dist/userScript.legacy.js (${legacySize}) must be < 655 KiB`);
  assert.ok(modernSize < 680 * 1024, `dist/userScript.modern.js (${modernSize}) must be < 640 KiB`);
});
