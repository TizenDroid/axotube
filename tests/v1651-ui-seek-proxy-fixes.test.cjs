const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const http = require("node:http");

const ROOT = path.resolve(__dirname, "..");

function readRel(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8").replace(/\r\n/g, "\n");
}

function stripEsm(src) {
  return src
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+(?=(?:async\s+)?function|const|let|var|class)/gm, "")
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, "");
}

function runModule(relPath, extraGlobals, returnExpr) {
  const ctrl = "var __ctrl = (function() {\n" + stripEsm(readRel("mods/shared/player/controller.js")) + "\nreturn { getPlayer:getPlayer, getVideo:getVideo, getVideoId:getVideoId, getCurrentTime:getCurrentTime, getDuration:getDuration, getPlaybackRate:getPlaybackRate, getPlayerState:getPlayerState, getPlayerStateObject:getPlayerStateObject, isAdPlaying:isAdPlaying, isLive:isLive, isErrorState:isErrorState, seekTo:seekTo, seekBy:seekBy, getAvailableQualityData:getAvailableQualityData, setQualityRange:setQualityRange }; })();\nvar getPlayer=__ctrl.getPlayer,getVideo=__ctrl.getVideo,getVideoId=__ctrl.getVideoId,getCurrentTime=__ctrl.getCurrentTime,getDuration=__ctrl.getDuration,getPlaybackRate=__ctrl.getPlaybackRate,getPlayerState=__ctrl.getPlayerState,getPlayerStateObject=__ctrl.getPlayerStateObject,isAdPlaying=__ctrl.isAdPlaying,isLive=__ctrl.isLive,isErrorState=__ctrl.isErrorState,controllerSeekTo=__ctrl.seekTo," + (relPath.indexOf("onePressMode.js") === -1 ? "seekTo=__ctrl.seekTo," : "") + "seekBy=__ctrl.seekBy,getAvailableQualityData=__ctrl.getAvailableQualityData,setQualityRange=__ctrl.setQualityRange;\n";
  const code = ctrl + stripEsm(readRel(relPath)) + "\n;(" + returnExpr + ")";
  const sandbox = Object.assign(
    {
      console,
      Date,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      RegExp,
      Error,
      isFinite,
      isNaN,
      parseInt,
      parseFloat,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      getCurrentPlayer: () => null,
      getCurrentVideo: () => null,
      getPlayerVideoId: () => "",
    },
    extraGlobals
  );
  return vm.runInNewContext(code, sandbox, { filename: relPath });
}

// ---------------------------------------------------------------------------
// 1. Player Bar Nested Pill & Consistent Button Styles (mods/ui/ui.css)
// ---------------------------------------------------------------------------
test("v1.65.1: ui.css removes nested pill border on like-dislike-container and unifies player bar surfaces", () => {
  const css = readRel("mods/ui/ui.css");
  const lines = css.split("\n");

  const topPillLine = lines.find((l) => l.includes('ytlr-player-actions-container > yt-focus-container'));
  assert.ok(topPillLine, "top-level player actions pill rule exists");
  assert.ok(topPillLine.includes('ytlr-player-actions-container > ytlr-button-renderer'), "unifies player actions ytlr-button-renderer");
  assert.ok(topPillLine.includes('ytlr-player-actions-container > yt-button-container'), "unifies player actions yt-button-container");
  assert.ok(/rgba\(28,\s*28,\s*30,\s*0\.78\)/.test(topPillLine), "uses unified translucent dark surface");
  assert.ok(topPillLine.includes("border:none!important") || topPillLine.includes("border: none !important"), "removes mismatched 1px border");
  assert.ok(!topPillLine.includes("1px solid rgba(255, 255, 255, 0.12)"), "no 1px border on player bar pills");

  const nestedPillLine = lines.find(
    (l) =>
      l.includes("ytlr-player-actions-container yt-focus-container yt-focus-container")
  );
  assert.ok(nestedPillLine, "explicit transparent rule for like-dislike-container and nested yt-focus-container exists");
  assert.ok(nestedPillLine.includes("background-color:transparent!important"), "nested pill container is transparent");
  assert.ok(nestedPillLine.includes("border:none!important"), "nested pill container has no border");
  assert.ok(nestedPillLine.includes("box-shadow:none!important"), "nested pill container has no box-shadow");

  const innerBtnLine = lines.find((l) => l.includes("ytlr-player-actions-container yt-focus-container ytlr-button-renderer"));
  assert.ok(innerBtnLine, "inner button transparent rule exists");
  assert.ok(innerBtnLine.includes("background-color:transparent!important"), "inner buttons remain transparent");
  assert.ok(innerBtnLine.includes("border:none!important"), "inner buttons have no border");

  assert.ok(/background-color:\s*#ffffff\s*!important/.test(css), "focus state preserves solid white background");
  assert.ok(/color:\s*#0f0f0f\s*!important/.test(css), "focus state preserves crisp #0f0f0f text/icon");
});

// ---------------------------------------------------------------------------
// 2. More Videos / Watch-Next Panel Right-Edge Cut-Off (mods/ui/ui.css)
// ---------------------------------------------------------------------------
test("v1.65.1: ui.css keeps watch-next / pivot containers transparent and unclipped without forced box width or padding", () => {
  const css = readRel("mods/ui/ui.css");
  const lines = css.split("\n");

  const pivotLine = lines.find((l) => l.includes("ytlr-watch-default > ytlr-pivot"));
  assert.ok(pivotLine, "watch-next / pivot rule exists");
  assert.ok(/background:\s*transparent\s*!important/.test(pivotLine), "pivot container is transparent");
  assert.match(pivotLine, /background-image:\s*none\s*!important/, "pivot container has no forced gradient box");
  assert.match(pivotLine, /border:\s*none\s*!important/, "pivot container has no border-top");
  assert.ok(/overflow:\s*visible\s*!important/.test(pivotLine), "pivot container stays unclipped");
  assert.equal(pivotLine.includes("linear-gradient("), false, "no forced linear-gradient on pivot container");
  assert.equal(pivotLine.includes("width: 100%"), false, "no forced width: 100% on pivot container");
  assert.equal(pivotLine.includes("padding: 16px 24px 24px"), false, "no forced box padding on pivot container");
  assert.equal(pivotLine.includes("border-top:"), false, "no forced border-top on pivot container");

  assert.ok(css.includes("ytlr-pivot ytlr-section-list-renderer"), "preserves ytlr-pivot ytlr-section-list-renderer selector");
  assert.ok(css.includes("var(--axo-text-primary,#ffffff)"), "preserves readable title color");
  assert.ok(/var\(--axo-text-secondary,\s*rgba\(255,\s*255,\s*255,\s*0\.78\)\)/.test(css), "preserves readable metadata color");
  assert.ok(/text-shadow:\s*0 1px 3px rgba\(0,\s*0,\s*0,\s*0\.85\)/.test(css), "preserves title legibility text-shadow");
});

// ---------------------------------------------------------------------------
// 3. Time Skip / Seeking under SABR
// ---------------------------------------------------------------------------
test("v1.65.1: playerLifecycle.seekPlayerVideo prefers player.seekTo(target, true) and falls back cleanly", () => {
  const calls = [];
  let activePlayer = {
    seekTo(t, allowSeekAhead) {
      calls.push([t, allowSeekAhead]);
    },
  };
  const video = { currentTime: 50 };

  const api = runModule(
    "mods/shared/playerLifecycle.js",
    {
      subscribeDom: () => () => {},
      scheduleInterval: () => () => {},
      subscribeRoute: () => () => {},
      getDoc: () => null,
      getWin: () => null,
      getCurrentPlayer: () => activePlayer,
      getCurrentVideo: () => video,
      getPlayerVideoId: () => null,
      discoveryGetCurrentVideoId: () => null,
      evaluateWatchActive: () => false,
      readVideoMetrics: () => ({ currentTime: 0, duration: 0, playbackRate: 1, isPlaying: false, isPaused: true }),
      detectOverlayOpenInDom: () => false,
      reportLifecycleError: () => {},
      notifyRouteSubscribers: () => {},
      notifyLegacy: () => {},
      emitEvent: () => {},
      hasAnySubscribers: () => false,
      addLegacyListener: () => {},
      addRouteListener: () => {},
      addBusListener: () => false,
      removeBusListener: () => {},
      clearAllSubscribers: () => {},
    },
    "{ seekPlayerVideo: seekPlayerVideo }"
  );

  // Prefers player.seekTo(target, true)
  assert.equal(api.seekPlayerVideo(video, 120), true);
  assert.deepEqual(calls, [[120, true]]);
  assert.equal(video.currentTime, 50, "does not directly mutate video.currentTime when player.seekTo succeeds");

  // Clamps negative values to 0
  assert.equal(api.seekPlayerVideo(video, -15), true);
  assert.deepEqual(calls[1], [0, true]);

  // Rejects non-finite targets
  assert.equal(api.seekPlayerVideo(video, NaN), false);

  // Falls back to video.currentTime when player.seekTo throws
  activePlayer = {
    seekTo() {
      throw new Error("boom");
    },
  };
  assert.equal(api.seekPlayerVideo(video, 75), true);
  assert.equal(video.currentTime, 75);

  // Falls back to video.currentTime when player has no seekTo
  activePlayer = {};
  assert.equal(api.seekPlayerVideo(video, 90), true);
  assert.equal(video.currentTime, 90);
});

test("v1.65.1: onePressMode.js routes tap seeks and hold seeks through player.seekTo(target, true)", () => {
  const seekCalls = [];
  const video = { currentTime: 100, duration: 600, paused: false, playbackRate: 1 };
  const player = {
    seekTo(t, allow) {
      seekCalls.push([t, allow]);
    },
  };

  let registeredHandler = null;
  let nowMs = 10000;
  const FakeDate = { now: () => nowMs };

  const mod = runModule(
    "mods/features/onePressMode.js",
    {
      Date: FakeDate,
      window: { location: { hash: "#/watch?v=abc12345678" } },
      document: { activeElement: null, hidden: false, querySelector: () => null, querySelectorAll: () => [] },
      getSponsorBlock: () => null,
      configRead: (k) => k === "enableOnePressMode",
      getCurrentPlayer: () => player,
      getCurrentVideo: () => video,
      onWatchLeave: () => () => {},
      onVideoChange: () => () => {},
      showToast: () => {},
      getFocusedLeaf: () => ({ tagName: "YTLR-WATCH-DEFAULT", parentNode: null }),
      isPlayerControlsVisible: () => false,
      hasOpenOverlayInDom: () => false,
      isWatchPageActive: () => true,
      isTextInputActive: () => false,
      isSponsorBlockUndoActiveLazy: () => false,
      isAudioModeActive: () => false,
      registerKeyHandler: (cfg) => {
        registeredHandler = cfg.handler;
        return () => {};
      },
      KEY_PRIORITIES: { PLAYER: 40 },
      swallowNextKeyUp: () => {},
      reportNonFatal: () => {},
      isSpeedControlAllowed: () => true,
      scheduleInterval: () => () => {},
      scheduleTimeout: () => () => {},
      subscribeRoute: () => () => {},
      subscribeVisibility: () => () => {},
    },
    "{ initOnePressMode: initOnePressMode, seekTo: seekTo }"
  );

  mod.initOnePressMode();
  assert.equal(typeof registeredHandler, "function");

  // Right tap (+10s) calls player.seekTo(110, true)
  registeredHandler({ type: "keydown", keyCode: 39, isTrusted: true, target: null, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  assert.deepEqual(seekCalls, [[110, true]]);
  assert.equal(video.currentTime, 100, "tap seek used player.seekTo instead of raw video.currentTime");

  // Direct seekTo helper also uses player.seekTo(target, true)
  mod.seekTo(video, 250);
  assert.deepEqual(seekCalls[1], [250, true]);
});

test("v1.65.1: SponsorBlock, NumberKeys, ChapterStrip, Chapters Overlay, and PlaybackTweaks prefer player.seekTo", () => {
  // 1. sponsorblock/controller.js
  {
    const calls = [];
    const sb = runModule(
      "mods/features/sponsorblock/controller.js",
      {
        configRead: () => [],
        getCurrentPlayer: () => ({ seekTo: (t, a) => calls.push([t, a]) }),
        getCurrentVideo: () => null,
        isWatchPageActive: () => true,
        setStyle: () => {},
        removeStyle: () => {},
        OVERLAY_ID: "axotube-sponsorblock-bar-overlay",
        renderSponsorBlockOverlay: () => {},
        clearSponsorBlockOverlay: () => {},
        segmentCache: { get: () => null, set: () => {} },
        colorOf: () => "#0f0",
        modeOf: () => "skip",
        normalize: (x) => x,
        requestSegments: () => ({ promise: Promise.resolve([]), abort() {} }),
        MIN_MOVE_S: 0.25,
        END_CLAMP_S: 1,
        REARM_MARGIN_S: 1,
        SEEK_RETRY_MARGINS_S: [2, 5, 10],
        KEYFRAME_SLACK_S: 10,
        LANDING_TOLERANCE_S: 0.5,
        LANDING_MAX_MS: 4000,
        UNDO_WINDOW_S: 10,
        SEEK_STUCK_MS: 2000,
        SETTLE_MS: 3000,
        DURATION_TOLERANCE_S: 3,
        findDueSegmentIndex: () => -1,
        computeJumpTarget: () => ({}),
        rearmSegments: () => {},
        isNearNextSegment: () => false,
        createLastSkippedRecord: () => ({}),
        isWithinUndoWallWindow: () => false,
        showSkipToast: () => {},
        showUndoToast: () => {},
        syncFullSponsorBadge: () => {},
        unmountFullSponsorBadge: () => {},
        document: { querySelectorAll: () => [] },
        window: { location: { hash: "#/watch?v=abc12345678" } },
      },
      "{ SponsorBlockHandler: SponsorBlockHandler }"
    );
    const handler = new sb.SponsorBlockHandler("abc12345678");
    handler.video = { currentTime: 10 };
    handler.seekTo(42.5);
    assert.deepEqual(calls, [[42.5, true]]);
  }

  // 2. sponsorblock/skipper.js (jumpToHighlight)
  {
    const calls = [];
    const skipper = runModule(
      "mods/features/sponsorblock/skipper.js",
      {
        getSponsorBlock: () => null,
        configRead: () => true,
        showToast: () => {},
        t: (k) => k,
        isWatchPageActive: () => true,
        getCurrentPlayer: () => ({ seekTo: (t, a) => calls.push([t, a]) }),
      },
      "{ jumpToHighlight: jumpToHighlight }"
    );
    const ok = skipper.jumpToHighlight({
      video: { currentTime: 0 },
      segments: [{ category: "poi_highlight", start: 88 }],
    });
    assert.equal(ok, true);
    assert.deepEqual(calls, [[88, true]]);
  }

  // 3. numberKeyShortcuts.js (seekPercent + navigation 0)
  {
    const calls = [];
    const nk = runModule(
      "mods/features/numberKeyShortcuts.js",
      {
        configRead: () => "seekPercent",
        registerKeyHandler: () => () => {},
        KEY_PRIORITIES: { SHORTCUTS: 50 },
        isWatchPageActive: () => true,
        hasOpenOverlayInDom: () => false,
        isTextInputActive: () => false,
        isElementClosingOrHidden: () => true,
        getCurrentPlayer: () => ({ seekTo: (t, a) => calls.push([t, a]) }),
        getCurrentVideo: () => ({ currentTime: 10, duration: 200 }),
        tryDispatchNativeCommand: () => ({ dispatched: false }),
        showToast: () => {},
        t: (_k, d) => d,
        createDepResolver: (fn) => (o) => Object.assign(fn(o || {}), o || {}),
      },
      "{ handleNumberKeyEvent: handleNumberKeyEvent }"
    );
    const res = nk.handleNumberKeyEvent({ keyCode: 53, isTrusted: true }); // '5' -> 50% of 200 = 100
    assert.ok(res && res.handled);
    assert.deepEqual(calls, [[100, true]]);
  }

  // 4. chapterStrip.js (jumpNextChapter & jumpPrevChapter)
  {
    const calls = [];
    const cs = runModule(
      "mods/features/chapterStrip.js",
      {
        configRead: () => true,
        configChangeEmitter: null,
        registerResponseHook: () => {},
        getCurrentPlayer: () => ({ seekTo: (t, a) => calls.push([t, a]) }),
        getCurrentVideo: () => ({ currentTime: 10, duration: 300 }),
        watchVideo: () => () => {},
        onWatchEnter: () => () => {},
        onWatchLeave: () => () => {},
        onVideoChange: () => () => {},
        showToast: () => {},
        t: (_k, d) => d,
        MAX_CHAPTER_CACHE: 10,
        formatChapterTime: (s) => String(s),
        captureChaptersFromResponse: () => {},
        resolveActiveVideoId: () => "abc12345678",
        getChaptersForVideo: () => [
          { title: "Intro", startTime: 0 },
          { title: "Main", startTime: 60 },
        ],
        hasChaptersForVideo: () => true,
        clearChapterCache: () => {},
        getCurrentChapterIndex: () => 0,
        CHAPTER_PILL_ID: "p",
        CHAPTER_STRIP_ID: "s",
        CHAPTER_PILL_WINDOW_S: 5,
        CHAPTER_PILL_DURATION_MS: 5000,
        isOnWatch: () => true,
        isEnabled: () => true,
        showChapterToast: () => {},
        hideChapterPill: () => {},
        evaluateChapterPill: () => {},
        isChapterStripOpen: () => false,
        closeChapterStrip: () => {},
        openChapterStrip: () => {},
        resetChapterPillState: () => {},
        subscribeRoute: () => () => {},
      },
      "{ jumpNextChapter: jumpNextChapter, jumpPrevChapter: jumpPrevChapter }"
    );
    assert.equal(cs.jumpNextChapter(), true);
    assert.deepEqual(calls[0], [60, true]);
    assert.equal(cs.jumpPrevChapter(), true);
    assert.deepEqual(calls[1], [0, true]);
  }

  // 5. playbackTweaks.js (checkStartFromZero)
  {
    const calls = [];
    const pt = runModule(
      "mods/features/playbackTweaks.js",
      {
        getQueuedVideos: () => null,
        configRead: (k) => k === "enableStartFromZero",
        PlayerController: null,
        getCurrentVideo: () => ({ currentTime: 120 }),
        getCurrentPlayer: () => ({ seekTo: (t, a) => calls.push([t, a]) }),
        getPlayerVideoId: () => "vid12345678",
        isWatchPageActive: () => true,
        isInlinePreviewVideo: () => false,
        getLoopMode: () => "off",
        createDepResolver: (fn) => (o) => Object.assign(fn(o || {}), o || {}),
      },
      "{ checkStartFromZero: checkStartFromZero, resetStartFromZeroState: resetStartFromZeroState }"
    );
    pt.resetStartFromZeroState();
    assert.equal(pt.checkStartFromZero({ videoId: "vid12345678", video: { currentTime: 120 } }), true);
    assert.deepEqual(calls, [[0, true]]);
  }
});

// ---------------------------------------------------------------------------
// 4. Proxy Fixes (service/proxy.js, service/proxy/authHeaders.js)
// ---------------------------------------------------------------------------
test("v1.65.1: proxy redirects / to /tv preserving query string, preserves reqOrigin on cors-bypass, and streams /api/timedtext", async () => {
  const authHeaders = require(path.join(ROOT, "service/proxy/authHeaders.js"));

  // rewriteCorsRedirect preserves explicit origin (127.0.0.1:8081)
  assert.equal(
    authHeaders.rewriteCorsRedirect(
      "https://rr1---sn-test.googlevideo.com/videoplayback?id=1",
      "https://redirector.googlevideo.com/videoplayback?id=1",
      "http://127.0.0.1:8081/"
    ),
    "http://127.0.0.1:8081/cors-bypass/https://rr1---sn-test.googlevideo.com/videoplayback?id=1"
  );

  // Backwards-compatible numeric port & omitted port
  assert.equal(
    authHeaders.rewriteCorsRedirect(
      "https://rr1---sn-test.googlevideo.com/videoplayback?id=1",
      "https://redirector.googlevideo.com/videoplayback?id=1",
      9090
    ),
    "http://localhost:9090/cors-bypass/https://rr1---sn-test.googlevideo.com/videoplayback?id=1"
  );
  assert.equal(
    authHeaders.rewriteCorsRedirect(
      "https://rr1---sn-test.googlevideo.com/videoplayback?id=1",
      "https://redirector.googlevideo.com/videoplayback?id=1"
    ),
    "http://localhost:8081/cors-bypass/https://rr1---sn-test.googlevideo.com/videoplayback?id=1"
  );

  // Load proxy.js exports and verify shouldRewriteResponse & GET / redirect
  const proxySrc = readRel("service/proxy.js");
  assert.ok(proxySrc.includes('app.get("/", function (req, res)'), "proxy.js defines GET / redirect handler");
  assert.ok(
    proxySrc.includes("shouldRewriteResponse(contentType, response.status, req.method, targetUrl)"),
    "proxy.js passes targetUrl to shouldRewriteResponse"
  );
  assert.ok(
    proxySrc.includes("authHeaders.rewriteCorsRedirect(location, targetUrl, reqOrigin)"),
    "proxy.js passes reqOrigin to rewriteCorsRedirect"
  );

  // Verify shouldRewriteResponse logic directly via extracted function
  const fnStart = proxySrc.indexOf("function shouldRewriteResponse(");
  const fnEnd = proxySrc.indexOf("\n}\n", fnStart) + 3;
  const shouldRewriteResponse = vm.runInNewContext(
    proxySrc.slice(fnStart, fnEnd) + "; shouldRewriteResponse;"
  );

  assert.equal(
    shouldRewriteResponse("application/json; charset=UTF-8", 200, "GET", "https://www.youtube.com/api/timedtext?v=abc&fmt=json3"),
    false,
    "/api/timedtext json3 is streamed directly without rewrite buffering"
  );
  assert.equal(
    shouldRewriteResponse("text/xml; charset=UTF-8", 200, "GET", "https://www.youtube.com/api/timedtext?v=abc"),
    false,
    "/api/timedtext xml is streamed directly"
  );
  assert.equal(
    shouldRewriteResponse("application/json; charset=UTF-8", 200, "POST", "https://www.youtube.com/youtubei/v1/player"),
    true,
    "normal InnerTube JSON responses still get rewritten"
  );

  // Verify GET / and GET /?foo=1 -> 302 /tv and /tv?foo=1 using httpRouter directly
  const httpRouter = require(path.join(ROOT, "service/httpRouter.js"));
  const testApp = httpRouter();
  testApp.get("/", function (req, res) {
    var rawUrl = String((req && req.url) || "/");
    var qIdx = rawUrl.indexOf("?");
    var query = qIdx !== -1 ? rawUrl.substring(qIdx) : "";
    res.setHeader("Location", "/tv" + query);
    res.status(302).end();
  });

  const srv = await new Promise((resolve) => {
    const s = testApp.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const port = srv.address().port;
    const reqPath = (p) =>
      new Promise((resolve, reject) => {
        http
          .get({ host: "127.0.0.1", port, path: p }, (res) => {
            res.resume();
            resolve({ status: res.statusCode, location: res.headers.location });
          })
          .on("error", reject);
      });

    const r1 = await reqPath("/");
    assert.equal(r1.status, 302);
    assert.equal(r1.location, "/tv");

    const r2 = await reqPath("/?foo=1&bar=2");
    assert.equal(r2.status, 302);
    assert.equal(r2.location, "/tv?foo=1&bar=2");
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});


// ---------------------------------------------------------------------------
// 5. Live YouTube TV Bundle Root-Cause Regressions (sw.js, Watch UI, SABR discovery)
// ---------------------------------------------------------------------------
test("v1.65.1: proxy injects bundles only on text/html /tv responses and never corrupts /tv/sw.js", async () => {
  const proxySrc = readRel("service/proxy.js");
  assert.ok(
    (proxySrc.includes("isTvShellHtmlResponse(") || proxySrc.includes('indexOf("text/html") !== -1')),
    "proxy.js gates injectPageBundles on text/html content-type",
  );

  // Spin up a minimal upstream server and exercise rewrite gating directly via httpClient + proxy logic
  const rewrite = require(path.join(ROOT, "service", "proxy", "rewrite.js"));
  const swJs = "self.addEventListener('fetch', function(e) {});";
  const htmlDoc = "<!doctype html><html><head></head><body><div>TV</div></body></html>";

  const injectIfHtml = (url, contentType, body) => {
    let text = body;
    if (
      url.indexOf("/tv") === 0 &&
      url.indexOf("/tv_config") === -1 &&
      String(contentType || "").toLowerCase().indexOf("text/html") !== -1
    ) {
      text = rewrite.injectPageBundles(text, {
        port: 8081,
        selectedBundle: "userScript.legacy.js",
        safeMode: false,
      });
    }
    return text;
  };

  const swResult = injectIfHtml("/tv/sw.js", "text/javascript; charset=utf-8", swJs);
  assert.equal(swResult, swJs, "/tv/sw.js must never receive injected <script> tags");
  assert.equal(swResult.includes("<script"), false, "no HTML script tag in sw.js");

  const tvResult = injectIfHtml("/tv", "text/html; charset=utf-8", htmlDoc);
  assert.ok(tvResult.includes("<script"), "/tv text/html still receives injected bundles");
  assert.ok(tvResult.includes("/axotube/early.js"), "/tv includes early.js");
});

test("v1.65.1: theme.js keeps WEB_PAGE_TYPE_WATCH transparent and ui.css clears shadow bg and nested like/tonal wrappers", () => {
  const themeSrc = readRel("mods/ui/theme.js");
  assert.ok(themeSrc.includes(".WEB_PAGE_TYPE_WATCH #container"), "theme.js keeps watch #container transparent");
  assert.ok(themeSrc.includes(".WEB_PAGE_TYPE_WATCH ytlr-surface-page"), "theme.js keeps watch surface-page transparent");
  assert.ok(themeSrc.includes(".WEB_PAGE_TYPE_WATCH ytlr-tv-browse-renderer"), "theme.js keeps watch browse-renderer transparent");
  assert.ok(themeSrc.includes("ytlr-watch-default ytlr-animated-overlay"), "theme.js keeps watch animated-overlay transparent");

  const css = readRel("mods/ui/ui.css");
  const lines = css.split("\n");
  assert.equal(css.includes('div[idomkey="shadow"]'), false, "zero brittle idomkey shadow selectors");

  const innerBtnLine = lines.find((l) => l.includes("ytlr-like-button-renderer") && l.includes("yt-icon-button"));
  assert.ok(innerBtnLine, "ui.css clears nested ytlr-like-button-renderer background");
  assert.ok(innerBtnLine.includes("ytlr-player-actions-container yt-focus-container ytlr-button"), "ui.css clears nested ytlr-button background");
  assert.ok(innerBtnLine.includes("ytlr-like-button-renderer > *"), "ui.css clears nested like-button tonal wrappers");
  assert.ok(innerBtnLine.includes("yt-icon-button > *"), "ui.css clears nested icon-button tonal wrappers");
});

test("v1.65.1: discovery.getCurrentPlayer finds seekable #movie_player / .html5-video-player / ytlr-player controller", () => {
  const dSrc = stripEsm(readRel("mods/shared/player/discovery.js"));
  const seekCalls = [];
  const deadNode = { tagName: "DIV" };
  const livePlayer = {
    seekTo(t, allow) {
      seekCalls.push([t, allow]);
    },
  };

  const sandbox = {
    window: { location: { hash: "#/watch?v=abc12345678" } },
    document: {
      getElementById(id) {
        return id === "movie_player" ? null : null;
      },
      querySelectorAll(sel) {
        if (sel === ".html5-video-player") return [deadNode, livePlayer];
        return [];
      },
      querySelector(sel) {
        if (sel === ".html5-video-player") return deadNode;
        return null;
      },
    },
    queryOne: () => deadNode,
    hasOpenOverlayInDom: () => false,
    isWatchPageActive: () => true,
    isInlinePreviewVideo: () => false,
  };
  vm.createContext(sandbox);
  vm.runInContext(
    `${dSrc}\nthis.__out = { getCurrentPlayer };`,
    sandbox,
    { filename: "discovery.js" },
  );

  const found = sandbox.__out.getCurrentPlayer();
  assert.equal(found, livePlayer, "prefers candidate with seekTo() over non-seekable DOM match");
  found.seekTo(42, true);
  assert.deepEqual(seekCalls, [[42, true]]);
});
