"use strict";
// AxoTube v1.66.0 Resilience, Tizen 4 (Chromium 47 / Node 4.4.3), Proxy, PlayerController,
// EarlyFlags, Attestation Preservation, and 2026 Resilient Selector/CSS Verification Suite.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const http = require("node:http");
const zlib = require("node:zlib");
const chrome47 = require("./support/chrome47.cjs");
const { blankSyntax } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

// ---------------------------------------------------------------------------
// 1. Chromium 47 Polyfills (mods/polyfills.js)
// ---------------------------------------------------------------------------
test("1. Chromium 47 polyfills: AbortSignal, performance.timeOrigin, ClientRect.x/y, Node.isConnected, PointerEvent, EventTarget, Promise.allSettled(Set), flat holes, fromEntries __proto__, native DOMRect", async () => {
  const polySrc = blankSyntax(read("mods/polyfills.js"));

  function FakeClientRect() {
    this.left = 12;
    this.top = 34;
    this.width = 100;
    this.height = 50;
  }
  function FakeNode(root) {
    this.parentNode = root || null;
  }
  function FakeMouseEvent(type, init) {
    this.type = type;
    this.bubbles = !!(init && init.bubbles);
    this.clientX = (init && init.clientX) || 0;
  }
  function NativeDOMRect(x, y, w, h) {
    this.__native = true;
    this.x = x || 0;
    this.y = y || 0;
    this.width = w || 0;
    this.height = h || 0;
  }

  const fakeDoc = new FakeNode(null);
  const win = {
    document: fakeDoc,
    performance: { now: () => 50 },
    ClientRect: FakeClientRect,
    Node: FakeNode,
    MouseEvent: FakeMouseEvent,
    DOMRect: NativeDOMRect,
    Event: function FakeEvent(type) { this.type = type; },
    setTimeout,
    clearTimeout,
  };
  win.window = win;
  win.self = win;
  win.globalThis = win;

  const ctx = chrome47.createContext({
    window: win,
    self: win,
    document: fakeDoc,
    performance: win.performance,
    ClientRect: FakeClientRect,
    Node: FakeNode,
    MouseEvent: FakeMouseEvent,
    DOMRect: NativeDOMRect,
    Event: win.Event,
    setTimeout,
    clearTimeout,
    console,
  });
  // Strip native AbortController/AbortSignal/EventTarget/PointerEvent so polyfills install
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  vm.runInContext(
    "delete this.AbortController; delete this.AbortSignal; delete this.EventTarget; delete this.PointerEvent;" +
      "Promise.allSettled = undefined; Array.prototype.flat = undefined; Object.fromEntries = undefined;",
    ctx,
  );
  vm.runInContext(polySrc, ctx, { filename: "mods/polyfills.js" });

  // AbortSignal.abort / reason / throwIfAborted / any / timeout
  const res = vm.runInContext(
    `(function() {
      var s1 = AbortSignal.abort("custom-reason");
      var threw = null;
      try { s1.throwIfAborted(); } catch (e) { threw = e; }

      var c1 = new AbortController();
      var c2 = new AbortController();
      var combined = AbortSignal.any([c1.signal, c2.signal]);
      var anyFired = false;
      combined.addEventListener("abort", function() { anyFired = true; });
      c2.abort("second-aborted");

      var rect = new ClientRect();
      var detached = new Node(null);
      var attached = new Node(document);
      var pe = new PointerEvent("pointerdown", { pointerId: 7, pointerType: "touch", isPrimary: true, clientX: 42 });
      var et = new EventTarget();
      var etEvent = null;
      et.addEventListener("ping", function(e) { etEvent = e.type; });
      et.dispatchEvent({ type: "ping" });

      var holes = [1, , [2, , 3]].flat();
      var protoObj = Object.fromEntries([["__proto__", { polluted: true }], ["ok", 1]]);
      var dr = new DOMRect(1, 2, 3, 4);

      return {
        aborted: s1.aborted,
        reason: s1.reason,
        threw: threw,
        anyAborted: combined.aborted,
        anyReason: combined.reason,
        anyFired: anyFired,
        timeOrigin: typeof performance.timeOrigin === "number" && performance.timeOrigin > 0,
        rectX: rect.x,
        rectY: rect.y,
        detachedConnected: detached.isConnected,
        attachedConnected: attached.isConnected,
        peType: pe.type,
        peId: pe.pointerId,
        pePointerType: pe.pointerType,
        etInstanceof: et instanceof EventTarget,
        etEvent: etEvent,
        holesLen: holes.length,
        holesVals: holes.join(","),
        protoOwn: Object.prototype.hasOwnProperty.call(protoObj, "__proto__"),
        protoPolluted: ({}).polluted === true,
        protoOk: protoObj.ok,
        nativeDomRectKept: dr.__native === true,
      };
    })()`,
    ctx,
  );

  assert.equal(res.aborted, true);
  assert.equal(res.reason, "custom-reason");
  assert.equal(res.threw, "custom-reason");
  assert.equal(res.anyAborted, true);
  assert.equal(res.anyReason, "second-aborted");
  assert.equal(res.anyFired, true);
  assert.equal(res.timeOrigin, true);
  assert.equal(res.rectX, 12);
  assert.equal(res.rectY, 34);
  assert.equal(res.detachedConnected, false);
  assert.equal(res.attachedConnected, true);
  assert.equal(res.peType, "pointerdown");
  assert.equal(res.peId, 7);
  assert.equal(res.pePointerType, "touch");
  assert.equal(res.etInstanceof, true);
  assert.equal(res.etEvent, "ping");
  assert.equal(res.holesLen, 3);
  assert.equal(res.holesVals, "1,2,3");
  assert.equal(res.protoOwn, true);
  assert.equal(res.protoPolluted, false);
  assert.equal(res.protoOk, 1);
  assert.equal(res.nativeDomRectKept, true);

  // AbortSignal.timeout fires after delay
  const timeoutSignal = vm.runInContext("AbortSignal.timeout(15)", ctx);
  assert.equal(timeoutSignal.aborted, false);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(timeoutSignal.aborted, true);

  // Promise.allSettled on a Set iterable
  const settled = await vm.runInContext(
    "Promise.allSettled(new Set([Promise.resolve(10), Promise.reject('err')]))",
    ctx,
  );
  assert.equal(settled.length, 2);
  assert.equal(settled[0].status, "fulfilled");
  assert.equal(settled[0].value, 10);
  assert.equal(settled[1].status, "rejected");
  assert.equal(settled[1].reason, "err");
});

// ---------------------------------------------------------------------------
// 2. Node 4.4.3 Shims (service/node4-compat.js)
// ---------------------------------------------------------------------------
test("2. Node 4.4.3 shims: Array.prototype.includes negative fromIndex, Buffer.alloc, Array.from, url.URL.origin, Object.entries", () => {
  const shimSrc = read("service/node4-compat.js");
  const fakeUrlMod = require("url");
  const mockUrl = Object.assign({}, fakeUrlMod);
  delete mockUrl.URL;
  delete mockUrl.URLSearchParams;

  const sandbox = {
    require: (id) => (id === "url" ? mockUrl : require(id)),
    module: { exports: {} },
    exports: {},
    Buffer: function FakeBuf(arg) {
      return typeof arg === "number" ? Buffer.allocUnsafe(arg) : Buffer.from(arg);
    },
    console,
  };
  sandbox.Buffer.isBuffer = Buffer.isBuffer;
  sandbox.global = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(
    "Array.prototype.includes = undefined; Array.from = undefined; Object.entries = undefined; delete global.URL;",
    ctx,
  );
  vm.runInContext(shimSrc, ctx, { filename: "service/node4-compat.js" });

  const out = vm.runInContext(
    `(function() {
      var arr = ["a", "b", "c", NaN];
      var bZero = Buffer.alloc(4);
      var bFill = Buffer.alloc(3, 0x41);
      var fromSet = Array.from(new Set([1, 2, 3]), function(x) { return x * 2; });
      var u = new (require("url").URL)("https://www.youtube.com:8443/tv?v=1");
      var entries = Object.entries({ k1: 10, k2: 20 });
      return {
        incNegHit: arr.includes("c", -2),
        incNegMiss: arr.includes("a", -2),
        incNegClamp: arr.includes("a", -99),
        incNaN: arr.includes(NaN),
        bZeroLen: bZero.length,
        bZero0: bZero[0],
        bFillStr: bFill.toString("ascii"),
        fromSet: fromSet.join(","),
        urlOrigin: u.origin,
        urlHost: u.host,
        entriesLen: entries.length,
        entries0: entries[0].join("="),
      };
    })()`,
    ctx,
  );

  assert.equal(out.incNegHit, true);
  assert.equal(out.incNegMiss, false);
  assert.equal(out.incNegClamp, true);
  assert.equal(out.incNaN, true);
  assert.equal(out.bZeroLen, 4);
  assert.equal(out.bZero0, 0);
  assert.equal(out.bFillStr, "AAA");
  assert.equal(out.fromSet, "2,4,6");
  assert.equal(out.urlOrigin, "https://www.youtube.com:8443");
  assert.equal(out.entriesLen, 2);
  assert.equal(out.entries0, "k1=10");
});

// ---------------------------------------------------------------------------
// 3. Proxy CSP Script Nonce, Strict /tv Shell Gating, Auth Hosts, Redirects, Brotli
// ---------------------------------------------------------------------------
test("3. Proxy: CSP script nonce extraction (ignores style nonce), injectPageBundles </body> placement, BEARER_AUTH_CORS_HOSTS, rewriteNonCorsRedirect, reqOrigin unwrap, Brotli stream", async () => {
  const rewrite = require(path.join(ROOT, "service", "proxy", "rewrite.js"));
  const authHeaders = require(path.join(ROOT, "service", "proxy", "authHeaders.js"));
  const httpFetch = require(path.join(ROOT, "service", "httpClient.js"));

  // Nonce extraction ignores <style nonce> and picks <script nonce>
  const html =
    '<!doctype html><html><head><style nonce="STYLE_NONCE_123">body{}</style>' +
    '<script nonce="SCRIPT_NONCE_XYZ">window.ytcfg={};</script></head>' +
    '<body><div id="app"></div></body></html>';
  assert.equal(rewrite.extractScriptNonce(html), "SCRIPT_NONCE_XYZ");

  const injected = rewrite.injectPageBundles(html, {
    port: 8081,
    selectedBundle: "userScript.legacy.js",
    safeMode: false,
  });
  assert.ok(injected.includes('<script nonce="SCRIPT_NONCE_XYZ" src="/axotube/early.js"></script>'));
  assert.ok(injected.includes('<script nonce="SCRIPT_NONCE_XYZ" src="/axotube/userScript.legacy.js"></script></body>'));
  assert.equal(injected.includes("STYLE_NONCE_123\" src="), false);

  // Strict /tv shell gating in service/proxy.js (never injects /tv/sw.js)
  const proxySrc = read("service/proxy.js");
  assert.ok(proxySrc.includes("isHtmlShellPath("), "proxy.js uses strict /tv shell HTML gate");
  assert.ok(proxySrc.includes('isHtmlShellPath(req.url)') && proxySrc.includes('lowerCt.indexOf("text/html") !== -1'), "gating matches only /tv or /tv/");

  // BEARER_AUTH_CORS_HOSTS contains attestation & token endpoints
  assert.ok(authHeaders.BEARER_AUTH_CORS_HOSTS["youtubetoken-pa.googleapis.com"]);
  assert.ok(authHeaders.BEARER_AUTH_CORS_HOSTS["oauthdelegation-pa.googleapis.com"]);
  assert.ok(authHeaders.BEARER_AUTH_CORS_HOSTS["youtubei.googleapis.com"]);
  assert.ok(authHeaders.BEARER_AUTH_CORS_HOSTS["youtubei-att.googleapis.com"]);

  // rewriteNonCorsRedirect keeps youtube.com on local proxy and wraps allowed external hosts
  assert.equal(
    authHeaders.rewriteNonCorsRedirect("https://www.youtube.com/tv#/watch?v=abc", "https://www.youtube.com/", "http://192.168.1.50:8081"),
    "http://192.168.1.50:8081/tv#/watch?v=abc",
  );
  assert.equal(
    authHeaders.rewriteNonCorsRedirect("https://redirector.googlevideo.com/videoplayback?id=1", "https://www.youtube.com/", "http://192.168.1.50:8081"),
    "http://192.168.1.50:8081/cors-bypass/https://redirector.googlevideo.com/videoplayback?id=1",
  );

  // Custom LAN reqOrigin unwrapping in rewriteTrustedText
  const unwrapped = rewrite.rewriteTrustedText(
    'fetch("http://192.168.1.50:8081/cors/https://www.youtube.com/api/stats")',
    { port: 8081, reqOrigin: "http://192.168.1.50:8081" },
  );
  assert.ok(unwrapped.includes("http://192.168.1.50:8081/cors/https://www.youtube.com/api/stats"));

  // httpClient Brotli decompression
  const brBody = zlib.brotliCompressSync(Buffer.from('{"ok":true,"codec":"br"}', "utf8"));
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "br" });
    res.end(brBody);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const port = server.address().port;
    const resp = await httpFetch(`http://127.0.0.1:${port}/br-test`, { timeoutMs: 3000 });
    assert.equal(resp.status, 200);
    const parsed = JSON.parse(await resp.text());
    assert.deepEqual(parsed, { ok: true, codec: "br" });
  } finally {
    server.close();
  }
});

// ---------------------------------------------------------------------------
// 4. Centralized player/controller.js
// ---------------------------------------------------------------------------
test("4. Centralized player/controller.js: seekTo, getCurrentTime, getDuration, isAdPlaying, isErrorState, getAvailableQualityData fallback", () => {
  const ctrlSrc = blankSyntax(read("mods/shared/player/controller.js"));
  const seekCalls = [];
  const fakeVideo = { currentTime: 12, duration: 200, playbackRate: 1.25 };
  const fakePlayer = {
    getCurrentTime: () => 45.5,
    getDuration: () => 300,
    getPlaybackRate: () => 1.5,
    getAdState: () => 1,
    getPlayerStateObject: () => ({ isError: true }),
    getAvailableQualityLevels: () => ["hd1080", "hd720", "large"],
    seekTo: (t, allow) => seekCalls.push([t, allow]),
  };

  const ctx = chrome47.createContext({
    getCurrentPlayer: () => fakePlayer,
    getCurrentVideo: () => fakeVideo,
    getPlayerVideoId: () => "dQw4w9WgXcQ",
    console,
  });
  vm.runInContext(
    ctrlSrc +
      "\nthis.__api = { getCurrentTime, getDuration, isAdPlaying, isErrorState, seekTo, getAvailableQualityData };",
    ctx,
  );
  const api = ctx.__api;

  assert.equal(api.getCurrentTime(), 45.5);
  assert.equal(api.getDuration(), 300);
  assert.equal(api.isAdPlaying(), true);
  assert.equal(api.isErrorState(), true);
  assert.equal(api.seekTo(90), true);
  assert.deepEqual(seekCalls, [[90, true]]);

  // getAvailableQualityData falls back to getAvailableQualityLevels when getAvailableQualityData is absent
  const qualities = api.getAvailableQualityData();
  assert.equal(qualities.length, 3);
  assert.equal(qualities[0].quality, "hd1080");
  assert.equal(qualities[0].qualityLabel, "1080p");
  assert.equal(qualities[2].qualityLabel, "480p");

  // Video fallback when player is null
  assert.equal(api.getCurrentTime({ player: null }), 12);
  assert.equal(api.getDuration({ player: null }), 200);
  assert.equal(api.seekTo(55, { player: null }), true);
  assert.equal(fakeVideo.currentTime, 55);
});

// ---------------------------------------------------------------------------
// 5. earlyFlags.js Three-Surface Patching & Safety Preservation
// ---------------------------------------------------------------------------
test("5. earlyFlags.js patches EXPERIMENT_FLAGS, WEB_PLAYER_CONTEXT_CONFIGS, window.environment.flags while preserving PO-token/attestation/VSS/DRM/SABR flags", () => {
  const earlyFlagsSrc = blankSyntax(read("mods/shared/earlyFlags.js"));
  const data = {
    EXPERIMENT_FLAGS: {
      html5_onesie: true,
      enable_pause_ads_on_ytv_html5: true,
      enable_server_stitched_dai: true,
      ab_det_apm: true,
      // Protected flags that MUST remain untouched:
      html5_use_po_token: true,
      web_player_attestation_enabled: true,
      vss_watchtime_enabled: true,
      drm_widevine_l1_enabled: true,
      html5_sabr_fetch_enabled: true,
    },
    WEB_PLAYER_CONTEXT_CONFIGS: {
      WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH: {
        onesieHotConfig: { key: "strip-me" },
        serializedExperimentFlags:
          "html5_onesie=true&enable_pause_ads_on_ytv_html5=true&html5_use_po_token=true&vss_watchtime_enabled=true&html5_sabr_fetch_enabled=true",
      },
    },
  };
  const win = {
    localStorage: { getItem: () => null },
    ytcfg: {
      d: () => data,
      get: (k) => data[k],
      set: (k, v) => {
        if (typeof k === "string") data[k] = v;
        else Object.assign(data, k);
      },
    },
    environment: {
      flags: {
        html5_onesie: true,
        enable_pause_ads_on_ytv_html5: true,
        web_player_attestation_enabled: true,
        drm_widevine_l1_enabled: true,
      },
    },
  };
  const ctx = chrome47.createContext({ window: win, console });
  vm.runInContext(earlyFlagsSrc + "\ninstallEarlyFlags(window);", ctx, { filename: "mods/shared/earlyFlags.js" });

  // Surface 1: EXPERIMENT_FLAGS
  assert.equal(data.EXPERIMENT_FLAGS.html5_onesie, false);
  assert.equal(data.EXPERIMENT_FLAGS.enable_pause_ads_on_ytv_html5, false);
  assert.equal(data.EXPERIMENT_FLAGS.enable_server_stitched_dai, false);
  assert.equal(data.EXPERIMENT_FLAGS.ab_det_apm, false);
  assert.equal(data.EXPERIMENT_FLAGS.html5_use_po_token, true, "PO-token flag untouched");
  assert.equal(data.EXPERIMENT_FLAGS.web_player_attestation_enabled, true, "attestation flag untouched");
  assert.equal(data.EXPERIMENT_FLAGS.vss_watchtime_enabled, true, "VSS flag untouched");
  assert.equal(data.EXPERIMENT_FLAGS.drm_widevine_l1_enabled, true, "DRM flag untouched");
  assert.equal(data.EXPERIMENT_FLAGS.html5_sabr_fetch_enabled, true, "SABR flag untouched");

  // Surface 2: WEB_PLAYER_CONTEXT_CONFIGS
  const wpcc = data.WEB_PLAYER_CONTEXT_CONFIGS.WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH;
  assert.equal("onesieHotConfig" in wpcc, false);
  assert.ok(wpcc.serializedExperimentFlags.includes("html5_onesie=false"));
  assert.ok(wpcc.serializedExperimentFlags.includes("enable_pause_ads_on_ytv_html5=false"));
  assert.ok(wpcc.serializedExperimentFlags.includes("html5_use_po_token=true"));
  assert.ok(wpcc.serializedExperimentFlags.includes("vss_watchtime_enabled=true"));
  assert.ok(wpcc.serializedExperimentFlags.includes("html5_sabr_fetch_enabled=true"));

  // Surface 3: window.environment.flags
  assert.equal(win.environment.flags.html5_onesie, false);
  assert.equal(win.environment.flags.enable_pause_ads_on_ytv_html5, false);
  assert.equal(win.environment.flags.web_player_attestation_enabled, true);
  assert.equal(win.environment.flags.drm_widevine_l1_enabled, true);
});

// ---------------------------------------------------------------------------
// 6. Attestation Preservation (adblock & telemetry)
// ---------------------------------------------------------------------------
test("6. Attestation preservation: 'attestation' is NOT stripped by adblock and '/api/stats/atr' is NOT blocked by telemetry", () => {
  const rulesSrc = blankSyntax(read("mods/features/ads/rules.js"));
  const playerSrc = blankSyntax(read("mods/features/ads/player.js"));
  const endpointsSrc = blankSyntax(read("mods/features/telemetry/endpoints.js"));

  const ctx = chrome47.createContext({
    configRead: () => true,
    bump: () => {},
    registerNodeVisitor: () => {},
    console,
  });
  vm.runInContext(
    rulesSrc +
      "\n" +
      playerSrc +
      "\n" +
      endpointsSrc +
      "\nthis.__api = { stripPlayerTracking, shouldBlockRequestUrl };",
    ctx,
  );

  const payload = {
    attestation: { botguardData: { program: "bg" } },
    adBreakHeartbeatParams: "strip-this",
    playerResponse: {
      attestation: { challenge: "keep-me" },
      adBreakHeartbeatParams: "strip-nested",
    },
  };
  ctx.__api.stripPlayerTracking(payload);
  assert.ok("attestation" in payload, "top-level attestation preserved");
  assert.ok("attestation" in payload.playerResponse, "nested attestation preserved");
  assert.equal("adBreakHeartbeatParams" in payload, false, "adBreakHeartbeatParams still stripped");
  assert.equal("adBreakHeartbeatParams" in payload.playerResponse, false, "nested adBreakHeartbeatParams still stripped");

  const allOn = { ads: true, viewStats: true, eventLogging: true };
  assert.equal(
    ctx.__api.shouldBlockRequestUrl("https://www.youtube.com/api/stats/atr?ns=yt", allOn),
    false,
    "/api/stats/atr must NEVER be blocked",
  );
  assert.equal(
    ctx.__api.shouldBlockRequestUrl("https://www.youtube.com/api/stats/qoe?ns=yt", allOn),
    true,
    "/api/stats/qoe still blocked when viewStats is on",
  );
});

// ---------------------------------------------------------------------------
// 7. Resilient 2026 Selectors & Chromium 47 CSS Safety Check
// ---------------------------------------------------------------------------
test("7. Resilient 2026 selectors & Chromium 47 CSS safety: zero [idomkey, frHKed, NUDen, flex gap:; every var(--...) in ui.css has a literal fallback", () => {
  const checkedFiles = [
    "mods/ui/ui.css",
    "mods/ui/theme.js",
    "mods/features/panelShrink.js",
    "mods/ui/bootLoader.js",
    "mods/features/sponsorblock/submitterModal.js",
    "mods/shared/ytSelectors.js",
  ];

  for (const rel of checkedFiles) {
    const src = read(rel);
    assert.equal(src.includes("[idomkey"), false, `${rel} must contain zero [idomkey selectors`);
    assert.equal(src.includes("frHKed"), false, `${rel} must contain zero frHKed references`);
    assert.equal(src.includes("NUDen"), false, `${rel} must contain zero NUDen references`);
    assert.equal(/(?:^|[;{]\s*)gap\s*:/.test(src), false, `${rel} must contain zero flex gap: declarations`);
  }

  // Every var(--...) declaration in mods/ui/ui.css must be preceded by a literal fallback for the same property
  const uiCss = read("mods/ui/ui.css");
  const ruleBlocks = uiCss.match(/\{[^}]+\}/g) || [];
  for (const block of ruleBlocks) {
    const decls = block
      .slice(1, -1)
      .split(";")
      .map((d) => d.trim())
      .filter(Boolean);
    for (let i = 0; i < decls.length; i++) {
      const m = /^([a-zA-Z-]+)\s*:\s*(.+)$/.exec(decls[i]);
      if (!m) continue;
      const prop = m[1].toLowerCase();
      const val = m[2];
      if (val.includes("var(--")) {
        assert.ok(
          i > 0 && decls[i - 1].toLowerCase().startsWith(prop + ":") && !decls[i - 1].includes("var(--"),
          `Expected literal fallback for '${prop}' immediately before '${decls[i]}' in block: ${block}`,
        );
      }
    }
  }
});
