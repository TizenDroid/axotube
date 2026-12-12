"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const http = require("node:http");

const ROOT = path.resolve(__dirname, "..");

function readRel(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function stripModuleSyntax(src) {
  return src
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/\bexport\s+default\s+/g, "")
    .replace(/\bexport\s+(?=(?:async\s+)?(?:function|var|let|const|class)\b)/g, "")
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, "");
}

// ---------------------------------------------------------------------------
// Item 1: Proxy LAN token auth & standalone/index.html fallback
// ---------------------------------------------------------------------------
test("Item 1: proxy LAN token auth allows loopback freely, blocks unauthenticated LAN with 403, and accepts prefix/query/header/cookie", () => {
  const authRoutes = require(path.join(ROOT, "service", "routes", "auth.js"));
  assert.equal(authRoutes.isLoopback({ socket: { remoteAddress: "127.0.0.1" } }), true);
  assert.equal(authRoutes.isLoopback({ socket: { remoteAddress: "::1" } }), true);
  assert.equal(authRoutes.isLoopback({ socket: { remoteAddress: "::ffff:127.0.0.1" } }), true);
  assert.equal(authRoutes.isLoopback({ socket: { remoteAddress: "192.168.1.50" } }), false);

  const token = authRoutes.newProxySessionToken();
  assert.match(token, /^[0-9a-f]{32}$/);

  const mw = authRoutes.createProxyTokenMiddleware({ token });

  function runMw(reqOpts) {
    let status = 200;
    let body = null;
    const headers = {};
    let nextCalled = false;
    const req = Object.assign(
      {
        url: "/tv",
        path: "/tv",
        headers: {},
        socket: { remoteAddress: "127.0.0.1" },
      },
      reqOpts
    );
    const res = {
      setHeader(k, v) {
        headers[String(k).toLowerCase()] = v;
      },
      status(code) {
        status = code;
        return this;
      },
      send(b) {
        body = b;
        return this;
      },
      json(b) {
        body = b;
        return this;
      },
    };
    mw(req, res, () => {
      nextCalled = true;
    });
    return { status, body, headers, nextCalled, req };
  }

  // Loopback allowed with zero friction
  const rLoop = runMw({ socket: { remoteAddress: "127.0.0.1" }, url: "/tv" });
  assert.equal(rLoop.nextCalled, true);
  assert.equal(rLoop.req.axotubeProxyAuth.loopback, true);

  // LAN without token -> 403
  const rLanBlock = runMw({ socket: { remoteAddress: "192.168.1.50" }, url: "/tv" });
  assert.equal(rLanBlock.nextCalled, false);
  assert.equal(rLanBlock.status, 403);

  // LAN via /s/<token>/... prefix -> allowed, strips prefix, sets HttpOnly SameSite=Lax cookie
  const rPrefix = runMw({
    socket: { remoteAddress: "192.168.1.50" },
    url: "/s/" + token + "/tv?foo=1",
    path: "/s/" + token + "/tv",
  });
  assert.equal(rPrefix.nextCalled, true);
  assert.equal(rPrefix.req.url, "/tv?foo=1");
  assert.match(String(rPrefix.headers["set-cookie"]), /axotube_proxy_token=.*HttpOnly;.*SameSite=Lax/);

  // LAN via ?axotube_token=<token> -> allowed
  const rQuery = runMw({
    socket: { remoteAddress: "192.168.1.50" },
    url: "/tv?axotube_token=" + token,
  });
  assert.equal(rQuery.nextCalled, true);

  // LAN via X-AxoTube-Proxy-Token header -> allowed
  const rHeader = runMw({
    socket: { remoteAddress: "192.168.1.50" },
    url: "/tv",
    headers: { "x-axotube-proxy-token": token },
  });
  assert.equal(rHeader.nextCalled, true);

  // LAN via axotube_proxy_token cookie -> allowed
  const rCookie = runMw({
    socket: { remoteAddress: "192.168.1.50" },
    url: "/tv",
    headers: { cookie: "other=1; axotube_proxy_token=" + token },
  });
  assert.equal(rCookie.nextCalled, true);
});

test("Item 1 & 3: standalone/index.html supports loopback-first + LAN IP fallback, launchAppControl, and watchdog", () => {
  const html = readRel("standalone/index.html");
  assert.match(html, /127\.0\.0\.1:8081/);
  assert.match(html, /tizen\.systeminfo/);
  assert.match(html, /launchAppControl/);
  assert.match(html, /tizen\.application\.launch/);
  assert.match(html, /X-AxoTube-Proxy-Token/);
  assert.match(html, /\/s\//);
});

// ---------------------------------------------------------------------------
// Item 2: certGuard.cjs broken-clock rejection & leaf cert persistence
// ---------------------------------------------------------------------------
test("Item 2: certGuard rejects 1970/pre-2024 clocks and refuses to persist or serve certs with broken clock", () => {
  const certGuard = require(path.join(ROOT, "service", "shared", "certGuard.cjs"));
  const epoch1970 = Date.UTC(1970, 0, 1, 0, 0, 0);
  const pre2024 = Date.UTC(2023, 11, 31, 23, 59, 59);
  const valid2026 = Date.UTC(2026, 5, 15, 12, 0, 0);

  assert.equal(certGuard.isClockValid(epoch1970), false);
  assert.equal(certGuard.isClockValid(pre2024), false);
  assert.equal(certGuard.isClockValid(valid2026), true);

  const validMeta = {
    notBefore: Date.UTC(2026, 0, 1),
    notAfter: Date.UTC(2027, 0, 1),
    cert: "-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----",
    key: "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----",
  };
  const pre2024Meta = {
    notBefore: Date.UTC(1970, 0, 1),
    notAfter: Date.UTC(2027, 0, 1),
    cert: "-----BEGIN CERTIFICATE-----\nOLD\n-----END CERTIFICATE-----",
    key: "-----BEGIN PRIVATE KEY-----\nOLD\n-----END PRIVATE KEY-----",
  };

  assert.equal(certGuard.isCertValidForTime(validMeta.notBefore, validMeta.notAfter, valid2026), true);
  assert.equal(certGuard.isCertValidForTime(validMeta.notBefore, validMeta.notAfter, epoch1970), false);
  assert.equal(certGuard.isCertValidForTime(pre2024Meta.notBefore, pre2024Meta.notAfter, valid2026), false);

  assert.equal(certGuard.shouldPersistCert(validMeta, epoch1970), false);
  assert.equal(certGuard.shouldPersistCert(pre2024Meta, valid2026), false);
  assert.equal(certGuard.shouldPersistCert(validMeta, valid2026), true);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-certguard-"));
  try {
    assert.equal(certGuard.savePersistedLeafCert(tmpDir, validMeta, { nowMs: epoch1970 }), false);
    assert.equal(certGuard.loadPersistedLeafCert(tmpDir, { nowMs: valid2026 }), null);

    assert.equal(certGuard.savePersistedLeafCert(tmpDir, validMeta, { nowMs: valid2026 }), true);
    // Refuses to serve when clock is broken (1970)
    assert.equal(certGuard.loadPersistedLeafCert(tmpDir, { nowMs: epoch1970 }), null);
    // Serves cleanly when clock is valid
    const loaded = certGuard.loadPersistedLeafCert(tmpDir, { nowMs: valid2026 });
    assert.ok(loaded);
    assert.equal(loaded.cert, validMeta.cert);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Item 4: Pre-boot Home ad filter (HTML ytInitialData + /youtubei/v1/browse JSON)
// ---------------------------------------------------------------------------
test("Item 4: rewrite.filterPreBootHomeAds strips ad renderers from /tv HTML and /youtubei/v1/browse JSON", () => {
  const rewrite = require(path.join(ROOT, "service", "proxy", "rewrite.js"));

  const browsePayload = {
    contents: {
      tvBrowseRenderer: {
        content: {
          tvSurfaceContentRenderer: {
            content: {
              sectionListRenderer: {
                contents: [
                  { adSlotRenderer: { adSlotMetadata: { slotId: "ad1" } } },
                  {
                    shelfRenderer: {
                      content: {
                        horizontalListRenderer: {
                          items: [
                            { promotedSparklesWebRenderer: { title: "Promo" } },
                            { displayAdRenderer: { title: "Banner" } },
                            { compactPromotedVideoRenderer: { videoId: "adVid" } },
                            { brandVideoSingletonRenderer: { videoId: "brandVid" } },
                            { tileRenderer: { contentId: "organic123" } },
                          ],
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      },
    },
    masthead: { adSlotRenderer: { slotId: "mastheadAd" } },
  };

  // JSON filtering
  const filteredJsonText = rewrite.filterPreBootHomeAds(JSON.stringify(browsePayload), "application/json");
  const filteredJson = JSON.parse(filteredJsonText);
  assert.equal(filteredJson.masthead, undefined);
  const sections = filteredJson.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents;
  assert.equal(sections.length, 1);
  const items = sections[0].shelfRenderer.content.horizontalListRenderer.items;
  assert.equal(items.length, 1);
  assert.equal(items[0].tileRenderer.contentId, "organic123");

  // HTML ytInitialData filtering
  const html = "<html><head></head><body><script>var ytInitialData = " + JSON.stringify(browsePayload) + ";</script></body></html>";
  const filteredHtml = rewrite.filterPreBootHomeAds(html, "text/html; charset=utf-8");
  assert.equal(filteredHtml.includes("adSlotRenderer"), false);
  assert.equal(filteredHtml.includes("promotedSparklesWebRenderer"), false);
  assert.equal(filteredHtml.includes("organic123"), true);
});

// ---------------------------------------------------------------------------
// Item 5: Tizen 5 Home-button freeze fix (pauseOnBlur.js)
// ---------------------------------------------------------------------------
test("Item 5: pauseOnBlur visibilitychange pauses on hidden and resumes with stalled-play recovery check", () => {
  let paused = false;
  let playCalls = 0;
  const timers = [];
  const docListeners = [];

  const video = {
    get paused() {
      return paused;
    },
    ended: false,
    readyState: 4,
    currentTime: 10,
    pause() {
      paused = true;
    },
    play() {
      playCalls += 1;
      // Simulate Tizen 5 first play() call stalling (paused stays true until unstick check)
      if (playCalls >= 2) paused = false;
      return Promise.resolve();
    },
  };

  const doc = {
    hidden: false,
    addEventListener(type, fn, cap) {
      docListeners.push({ type, fn, cap });
    },
    removeEventListener() {},
    querySelector() {
      return null;
    },
    getElementById() {
      return null;
    },
  };

  const ctx = vm.createContext({
    console,
    Date,
    Math,
    Promise,
    document: doc,
    window: {
      location: { hash: "#/watch?v=abc12345678" },
      addEventListener() {},
      removeEventListener() {},
    },
    configRead(key) {
      if (key === "enablePauseOnBlur") return false; // Even with pauseOnBlur off, Tizen 5 visibility guard protects decoder
      return false;
    },
    configChangeEmitter: null,
    getCurrentPlayer: () => null,
    getCurrentVideo: () => video,
    getPlayerVideoId: () => "abc12345678",
    isWatchPageActive: () => true,
    hasOpenOverlayInDom: () => false,
    invalidateOverlayCache: () => {},
    isOverlayOpenCommand: () => false,
    isOverlayCloseCommand: () => false,
    subscribeVisibility(fn) {
      docListeners.push({ type: "visibilitychange", fn });
      return () => {};
    },
    scheduleTimeout(fn) {
      timers.push(fn);
      return () => {};
    },
  });

  vm.runInContext(stripModuleSyntax(readRel("mods/features/pauseOnBlur.js")), ctx);
  ctx.initPauseOnBlur();

  // Hide (Home button pressed) -> cleanly paused & flagged
  doc.hidden = true;
  docListeners.forEach((l) => l.fn({ type: "visibilitychange" }));
  assert.equal(paused, true);
  assert.equal(ctx.getPauseOnBlurState().pausedForVisibility, true);

  // Return to foreground -> schedules resume + stalled-play unstick check
  doc.hidden = false;
  docListeners.forEach((l) => l.fn({ type: "visibilitychange" }));
  assert.ok(timers.length >= 1);
  // Fire resume timer (first play() stalls)
  timers.shift()();
  assert.equal(playCalls, 1);
  assert.equal(paused, true);
  // Fire unstick recovery timer (nudges video.play() again and recovers)
  assert.ok(timers.length >= 1);
  while (timers.length) timers.shift()();
  assert.equal(playCalls, 2);
  assert.equal(paused, false);
});

// ---------------------------------------------------------------------------
// Item 6: autoSubtitles Force English initial-load fix + timedtext 429 fallback
// ---------------------------------------------------------------------------
test("Item 6a: autoSubtitles Force English applies English on initial load and re-applies if YouTube resets to non-English", () => {
  let currentTrack = { languageCode: "ja", vssId: ".ja" };
  let captionsOn = false;
  let setOptionCalls = [];
  let toggleCalls = 0;
  const timers = [];
  let vidCb = null;

  const tracks = [
    { languageCode: "ja", vssId: ".ja", is_default: true },
    { languageCode: "en", vssId: "a.en", kind: "asr" },
  ];

  const player = {
    getOption(mod, key) {
      if (mod === "captions" && key === "tracklist") return tracks;
      if (mod === "captions" && key === "track") return currentTrack;
      return null;
    },
    setOption(mod, key, val) {
      if (mod === "captions" && key === "track") {
        setOptionCalls.push(val);
        currentTrack = val;
      }
    },
    loadModule() {},
    getOptions() { return ["captions"]; },
    getVideoData() { return { video_id: "vid12345678" }; },
    toggleSubtitlesOn() {
      toggleCalls += 1;
      captionsOn = true;
    },
    isSubtitlesOn() {
      return captionsOn;
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const ctx = vm.createContext({
    console,
    Date,
    Math,
    setTimeout(fn) {
      timers.push(fn);
      return timers.length;
    },
    clearTimeout() {},
    document: { querySelector: () => null },
    location: { hash: "#/watch?v=vid12345678" },
    window: { location: { hash: "#/watch?v=vid12345678" } },
    getPlayerVideoId: () => "vid12345678",
    configRead(key) {
      if (key === "enableAutoSubtitles") return false;
      if (key === "autoSubtitleForceEnglishAuto") return true;
      if (key === "autoSubtitleLanguage") return "en";
      if (key === "autoSubtitleAllowAuto") return true;
      return false;
    },
    configChangeEmitter: null,
    debugLog: () => {},
    getCurrentPlayer: () => player,
    getCurrentVideo: () => null,
    isWatchPageActive: () => true,
    getCurrentVideoId: () => "vid12345678",
    watchVideoId(cb) {
      vidCb = cb;
      return () => {};
    },
  });

  vm.runInContext(stripModuleSyntax(readRel("mods/features/autoSubtitles.js")), ctx);
  ctx.initAutoSubtitles();

  assert.equal(setOptionCalls.length, 1);
  assert.equal(setOptionCalls[0].languageCode, "en");
  assert.ok(toggleCalls >= 1);

  // Simulate YouTube TV resetting caption track back to Japanese after initial load
  currentTrack = { languageCode: "ja", vssId: ".ja" };
  // Run post-apply verification timer -> must detect mismatch and re-apply English!
  assert.ok(timers.length >= 1);
  while (timers.length) timers.shift()();
  assert.equal(currentTrack.languageCode, "en");
  assert.equal(setOptionCalls.length, 2);
});

test("Item 6b: timedtextFallback translates json3 and XML captions on 429 and caches results", async () => {
  const ttFallback = require(path.join(ROOT, "service", "proxy", "timedtextFallback.js"));

  assert.equal(ttFallback.getTlangFromUrl("https://www.youtube.com/api/timedtext?v=abc&lang=en&tlang=es"), "es");
  const stripped = ttFallback.stripTlangFromUrl("https://www.youtube.com/api/timedtext?v=abc&lang=en&tlang=es&fmt=json3");
  assert.equal(stripped.includes("tlang="), false);
  assert.equal(stripped.includes("lang=en"), true);

  let translateHits = 0;
  const mockFetch = (url) => {
    translateHits += 1;
    const mTl = /[?&]tl=([^&]+)/.exec(url);
    const tl = mTl ? decodeURIComponent(mTl[1]) : "en";
    const mQ = /[?&]q=([^&]+)/.exec(url);
    const q = mQ ? decodeURIComponent(mQ[1]) : "";
    const parts = q.split("\n");
    const translated = parts.map((p) => (/Hello|Testing/.test(p) ? "[" + tl + "] " + p : p)).join("\n");
    return Promise.resolve({
      ok: true,
      status: 200,
      text: () => Promise.resolve(JSON.stringify([[[translated, q]]])),
    });
  };
  const translator = ttFallback.createTimedtextTranslator({ fetch: mockFetch });

  // json3 translation
  const sampleJson3 = JSON.stringify({
    events: [
      { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: "Hello world" }] },
      { tStartMs: 2000, dDurationMs: 2000, segs: [{ utf8: "Testing captions" }] },
    ],
  });
  const outJson3 = await translator.translateJson3Payload(sampleJson3, "es", "k-json3");
  const parsed = JSON.parse(outJson3);
  assert.equal(parsed.events[0].segs[0].utf8, "[es] Hello world");
  assert.equal(parsed.events[1].segs[0].utf8, "[es] Testing captions");

  // XML translation
  const sampleXml = '<?xml version="1.0" encoding="utf-8" ?><transcript><text start="0" dur="2">Hello &amp; welcome</text></transcript>';
  const outXml = await translator.translateXmlPayload(sampleXml, "fr", "k-xml");
  assert.match(outXml, /\[fr\] Hello &amp; welcome/);
  assert.equal(translateHits, 2);

  // Cache hit on repeated json3 translation
  const outJson3Cached = await translator.translateJson3Payload(sampleJson3, "es", "k-json3");
  assert.equal(outJson3Cached, outJson3);
  assert.equal(translateHits, 2);
});

// ---------------------------------------------------------------------------
// Item 8: 2026 YouTube TV Redesign fixes
// ---------------------------------------------------------------------------
test("Item 8a: customGuideAction searchEndpoint never collides with Shorts or other hidden sidebar items", () => {
  const ctx = vm.createContext({
    console,
    configRead(key) {
      if (key === "disabledSidebarContents") return ["SHORTS", "GAMING", ""];
      if (key === "disableChannelsOnSidebar") return true;
      return null;
    },
    configChangeEmitter: null,
    getCommandExecutor: () => null,
  });
  vm.runInContext(stripModuleSyntax(readRel("mods/ui/customGuideAction.js")), ctx);

  const searchEntryNoIcon = {
    guideEntryRenderer: {
      navigationEndpoint: { searchEndpoint: { query: "" } },
      thumbnail: { thumbnails: [] },
    },
  };
  const shortsEntry = {
    guideEntryRenderer: {
      navigationEndpoint: { browseEndpoint: { browseId: "FEshorts" } },
    },
  };
  const homeEntry = {
    guideEntryRenderer: {
      icon: { iconType: "WHAT_TO_WATCH" },
      navigationEndpoint: { browseEndpoint: { browseId: "FEwhat_to_watch" } },
    },
  };
  const channelEntry = {
    guideEntryRenderer: {
      thumbnail: { thumbnails: [{ url: "https://example.com/a.jpg" }] },
      navigationEndpoint: { browseEndpoint: { browseId: "UC123" } },
    },
  };

  assert.equal(ctx.resolveGuideItemKey(searchEntryNoIcon.guideEntryRenderer), "SEARCH");
  assert.equal(ctx.resolveGuideItemKey(shortsEntry.guideEntryRenderer), "SHORTS");

  const payload = {
    items: [
      {
        guideSectionRenderer: {
          items: [searchEntryNoIcon, shortsEntry, homeEntry, channelEntry],
        },
      },
    ],
  };
  ctx.filterGuideItems(payload);
  const remaining = payload.items[0].guideSectionRenderer.items;
  assert.equal(remaining.length, 2);
  assert.equal(remaining[0], searchEntryNoIcon, "Search must never be hidden when hiding Shorts or channels");
  assert.equal(remaining[1], homeEntry);
});

test("Item 8b: panelShrink cleanupStrayClosingClass strips stuck closing class from visibly active panels", () => {
  const ctx = vm.createContext({
    console,
    Date,
    WeakMap,
    window: { getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }) },
    configRead: () => true,
    configChangeEmitter: null,
    queryOne: null,
    isElementClosingOrHidden: null,
    subscribeDom: null,
    subscribeElement: null,
    setStyle: () => {},
    removeStyle: () => {},
    subscribeRoute: null,
    scheduleTimeout: () => () => {},
  });
  vm.runInContext(stripModuleSyntax(readRel("mods/features/panelShrink.js")), ctx);

  function makeNode(classes, attrs, style) {
    const cls = new Set(classes);
    return {
      hidden: false,
      style: style || { display: "block", visibility: "visible", opacity: "1" },
      classList: {
        contains: (c) => cls.has(c),
        remove: (c) => cls.delete(c),
        add: (c) => cls.add(c),
      },
      getAttribute: (k) => (attrs && k in attrs ? attrs[k] : null),
      querySelector: () => null,
      querySelectorAll: () => [],
    };
  }

  const activeStuck = makeNode(["closing", "zylon-focus"], { "aria-hidden": "false" });
  const hiddenClosing = makeNode(["closing", "zylon-hidden"], { "aria-hidden": "true" });

  assert.equal(ctx.cleanupStrayClosingClass(activeStuck), 1);
  assert.equal(activeStuck.classList.contains("closing"), false);

  assert.equal(ctx.cleanupStrayClosingClass(hiddenClosing), 0);
  assert.equal(hiddenClosing.classList.contains("closing"), true);
});

test("Item 8c: ui.css isolates Multiview 2x2 / 4-stream grid containers", () => {
  const css = readRel("mods/ui/ui.css");
  assert.match(css, /ytlr-multiview-player-renderer/);
  assert.match(css, /ytlr-multiview-container/);
  assert.match(css, /\.ytlr-multiview-grid/);
});

// ---------------------------------------------------------------------------
// Item 9: Rotatable TV Identity (User-Agent Pool) preserving auto/samsung/android
// ---------------------------------------------------------------------------
test("Item 9: authHeaders & userAgentSpoofing preserve auto/samsung/android and support ps4 + rotate pool", () => {
  const authHeaders = require(path.join(ROOT, "service", "proxy", "authHeaders.js"));
  assert.ok(authHeaders.TV_UA_PROFILES.auto);
  assert.ok(authHeaders.TV_UA_PROFILES.samsung);
  assert.ok(authHeaders.TV_UA_PROFILES.android);
  assert.ok(authHeaders.TV_UA_PROFILES.ps4);
  assert.match(authHeaders.TV_UA_PROFILES.ps4, /PlayStation 4\/12\.00/);

  const rotator = authHeaders.createUaRotator();
  const first = rotator.currentEntry();
  const second = rotator.rotateNext();
  assert.notEqual(second.id, first.id);

  assert.equal(authHeaders.isUnsupportedDeviceResponse(200, "<html>Your browser is no longer supported</html>"), true);
  assert.equal(authHeaders.isUnsupportedDeviceResponse(200, "<html>Normal YouTube TV page</html>"), false);

  // Client-side userAgentSpoofing.js check
  const store = {};
  const ctx = vm.createContext({
    console,
    window: { tizen: { websetting: { setUserAgentString() {} } } },
    navigator: { userAgent: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0)" },
    sessionStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
    },
    location: { reload() {} },
    configRead: () => "rotate",
    setUserAgentState: () => {},
    debugLogsOn: () => false,
  });
  vm.runInContext(stripModuleSyntax(readRel("mods/features/userAgentSpoofing.js")), ctx);
  assert.match(ctx.agentFor("samsung"), /Tizen 4\.0/);
  assert.match(ctx.agentFor("android"), /Android 13/);
  assert.match(ctx.agentFor("ps4"), /PlayStation 4\/12\.00/);
  const ua0 = ctx.agentFor("rotate");
  const ua1 = ctx.rotateToNextTvUserAgent();
  assert.notEqual(ua1, ua0);
  assert.equal(ctx.agentFor("rotate"), ua1);
});

// ---------------------------------------------------------------------------
// Pass 2 Adversarial Audit Regression Tests
// ---------------------------------------------------------------------------
test("Pass 2: /s/<token>/tv HTML navigation sets HttpOnly cookie and 302 redirects to clean /tv, and injectPageBundles sets LAN serviceUrl", () => {
  const authRoutes = require(path.join(ROOT, "service", "routes", "auth.js"));
  const rewrite = require(path.join(ROOT, "service", "proxy", "rewrite.js"));

  const token = authRoutes.newProxySessionToken();
  const mw = authRoutes.createProxyTokenMiddleware({ token });

  let status = 200;
  let ended = false;
  let nextCalled = false;
  const headers = {};
  const req = {
    method: "GET",
    url: "/s/" + token + "/tv?additionalDataUrl=http%3A%2F%2F192.168.1.25%3A8090%2Fdial%2Fapps%2FYouTube",
    path: "/s/" + token + "/tv",
    headers: { accept: "text/html,application/xhtml+xml" },
    socket: { remoteAddress: "192.168.1.25" },
  };
  const res = {
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
    getHeader(k) { return headers[String(k).toLowerCase()]; },
    status(code) { status = code; return this; },
    end() { ended = true; return this; },
    json() { return this; },
  };
  mw(req, res, () => { nextCalled = true; });
  assert.equal(status, 302);
  assert.equal(ended, true);
  assert.equal(nextCalled, false);
  assert.equal(headers.location, "/tv?additionalDataUrl=http%3A%2F%2F192.168.1.25%3A8090%2Fdial%2Fapps%2FYouTube");
  assert.match(String(headers["set-cookie"]), /axotube_proxy_token=.*HttpOnly;.*SameSite=Lax/);

  // Verify injectPageBundles sets window.__axotubeServiceUrl on private LAN IPv4 hosts
  const injected = rewrite.injectPageBundles("<html><head></head><body></body></html>", { selectedBundle: "userScript.js" });
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(injected);
  assert.ok(scriptMatch);
  const lanWin = {};
  vm.runInNewContext(scriptMatch[1], {
    window: lanWin,
    location: { hostname: "192.168.1.25", origin: "http://192.168.1.25:8081" },
  });
  assert.equal(lanWin.__axotubeProxyOrigin, "http://192.168.1.25:8081");
  assert.equal(lanWin.__axotubeServiceUrl, "http://192.168.1.25:8090");

  // Standalone loader uses dynamic LAN DIAL URL when on LAN fallback
  const loaderHtml = readRel("standalone/index.html");
  assert.match(loaderHtml, /function getActiveDialUrl\(\)/);
  assert.doesNotMatch(loaderHtml, /var lanProbeDone\b/);
});

test("Pass 2: mods/userScript.js registers pauseOnBlur unconditionally so Tizen 5 visibility freeze guard runs even when enablePauseOnBlur is false", () => {
  const userScriptSrc = readRel("mods/userScript.js");
  const pauseBlockMatch = /registerFeature\(\{\s*id:\s*"pauseOnBlur"[\s\S]*?\}\);/.exec(userScriptSrc);
  assert.ok(pauseBlockMatch, "pauseOnBlur registerFeature block must exist");
  assert.doesNotMatch(pauseBlockMatch[0], /enabledWhen\s*:/, "pauseOnBlur must not be gated by enabledWhen");
});

test("Pass 2: filterPreBootHomeAdsHtml escapes </script> & U+2028/U+2029 and handles JSON.parse('...') payloads", () => {
  const rewrite = require(path.join(ROOT, "service", "proxy", "rewrite.js"));

  // 1. Escapes </script> and U+2028/U+2029 safely on object literal
  const objHtml =
    '<html><script>var ytInitialData = {"contents":[{"adSlotRenderer":{"id":"1"}},{"title":"a\\u003c/script\\u003eb\\u2028c"}]};</script></html>';
  const cleanedObj = rewrite.filterPreBootHomeAdsHtml(objHtml);
  assert.equal(cleanedObj.includes("adSlotRenderer"), false);
  assert.equal(cleanedObj.includes("</script>b"), false);
  assert.equal(cleanedObj.includes("\\u003c/script\\u003e"), true);
  assert.equal(cleanedObj.includes("\\u2028"), true);

  // 2. Handles JS-string JSON.parse('...') payload with hex escapes
  const strHtml =
    '<html><script>var ytInitialData = JSON.parse(\'\\x7b"contents":[\\x7b"adSlotRenderer":\\x7b"id":"1"\\x7d\\x7d,\\x7b"videoRenderer":\\x7b"id":"ok"\\x7d\\x7d]\\x7d\');</script></html>';
  const cleanedStr = rewrite.filterPreBootHomeAdsHtml(strHtml);
  assert.equal(cleanedStr.includes("adSlotRenderer"), false);
  assert.equal(cleanedStr.includes("videoRenderer"), true);
  // Ensure resulting JS string parses cleanly via VM
  const sandbox = {};
  const innerScript = /<script>([\s\S]*?)<\/script>/.exec(cleanedStr)[1];
  vm.runInNewContext(innerScript, sandbox);
  assert.equal(JSON.stringify(sandbox.ytInitialData), JSON.stringify({ contents: [{ videoRenderer: { id: "ok" } }] }));
});

test("Pass 2: autoSubtitles destroyAutoSubtitles resets activeVideoId so re-init on same video applies Force English", () => {
  let setCount = 0;
  let forceEn = true;
  let currentTrack = null;
  const fakePlayer = {
    getVideoData: () => ({ video_id: "vidSame1" }),
    loadModule() {},
    getOptions: () => ["captions"],
    getOption(mod, key) {
      if (key === "track") return currentTrack;
      if (key === "tracklist") return [{ languageCode: "en", kind: "asr" }];
      return null;
    },
    setOption(mod, key, val) {
      setCount += 1;
      if (key === "track") currentTrack = val;
    },
    isSubtitlesOn: () => false,
    toggleSubtitlesOn() {},
    addEventListener() {},
    removeEventListener() {},
  };
  const ctx = vm.createContext({
    console,
    window: { location: { hash: "#/watch?v=vidSame1" }, addEventListener() {}, removeEventListener() {} },
    document: {},
    setTimeout: (fn) => { return 1; },
    clearTimeout() {},
    scheduleTimeout: () => () => {},
    configRead: (k) => (k === "autoSubtitleForceEnglishAuto" ? forceEn : false),
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    getCurrentPlayer: () => fakePlayer,
    getCurrentVideo: () => null,
    watchVideoId: () => () => {},
    PlayerController: null,
    onWatchEnter: () => () => {},
    onWatchLeave: () => () => {},
    subscribeRoute: () => () => {},
    debugLog() {},
    isWatchPageActive: () => true,
    reportNonFatal() {},
  });
  vm.runInContext(stripModuleSyntax(readRel("mods/features/autoSubtitles.js")), ctx);
  ctx.initAutoSubtitles();
  assert.equal(setCount, 1);
  ctx.destroyAutoSubtitles();
  ctx.initAutoSubtitles();
  assert.equal(setCount, 2, "re-init on same video after destroy must call startForVideo");
});

test("Pass 2: corsShim pot param check ignores spot=, preserves #hash, and timedtextFallback decodes &amp; last", () => {
  const ctx = vm.createContext({ console });
  vm.runInContext(stripModuleSyntax(readRel("mods/features/corsShim.js")), ctx);
  const win = { __axotubeLastPoToken: "ABCDEFGHIJKLMNOP123456" };
  const withSpot = ctx.attachPoTokenIfMissing(win, "https://www.youtube.com/api/timedtext?v=abc&spot=1#frag");
  assert.equal(withSpot, "https://www.youtube.com/api/timedtext?v=abc&spot=1&pot=ABCDEFGHIJKLMNOP123456#frag");

  const tt = require(path.join(ROOT, "service", "proxy", "timedtextFallback.js"));
  assert.equal(tt.decodeXmlEntities("&amp;lt;b&amp;gt; &#x41;"), "&lt;b&gt; A");
});

test("Pass 2: userAgentSpoofing rotate reload checks triedBefore BEFORE markTried so reload actually fires once", () => {
  const store = {};
  let reloads = 0;
  let scheduledFn = null;
  const ctx = vm.createContext({
    console,
    window: { tizen: { websetting: { setUserAgentString() {} } } },
    document: { body: { innerText: "Your browser is no longer supported" } },
    navigator: { userAgent: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.3 (KHTML, like Gecko) SamsungBrowser/2.1 TV Safari/537.3" },
    sessionStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
    },
    location: { reload() { reloads += 1; } },
    setTimeout: (fn) => { scheduledFn = fn; return 1; },
    configRead: () => "rotate",
    setUserAgentState: () => {},
    debugLogsOn: () => false,
  });
  vm.runInContext(stripModuleSyntax(readRel("mods/features/userAgentSpoofing.js")), ctx);
  ctx.initUserAgentSpoofing();
  assert.equal(typeof scheduledFn, "function");
  scheduledFn();
  assert.equal(reloads, 1, "unsupported device page must trigger location.reload() on first rotation");
});
