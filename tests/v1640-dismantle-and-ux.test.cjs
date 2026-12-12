"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const http = require("node:http");
const { Readable } = require("node:stream");

const ROOT = path.resolve(__dirname, "..");

function readRel(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function stripEsm(src) {
  return src
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+default\s+/gm, "")
    .replace(/^\s*export\s+(?=(?:const|let|var|function|class)\b)/gm, "")
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, "");
}

test("v1.64.0: customUI safeRead skips own and prototype getters without invoking them", () => {
  const src = stripEsm(readRel("mods/ui/customUI.js"));
  let ownGetterCalls = 0;
  let protoGetterCalls = 0;

  function BaseProto() {}
  Object.defineProperty(BaseProto.prototype, "Ub_delayRenderOffscreenThumbnailOverlays", {
    enumerable: true,
    configurable: true,
    get() {
      protoGetterCalls += 1;
      throw new Error("Ub`delayRenderOffscreenThumbnailOverlays");
    },
  });
  Object.defineProperty(BaseProto.prototype, "$d_45833403", {
    enumerable: true,
    configurable: true,
    get() {
      protoGetterCalls += 1;
      throw new Error("$d`45833403");
    },
  });

  const child = Object.create(BaseProto.prototype);
  child.safeData = "ok-value";
  Object.defineProperty(child, "ownBomb", {
    enumerable: true,
    configurable: true,
    get() {
      ownGetterCalls += 1;
      throw new Error("ownBomb");
    },
  });
  Object.defineProperty(child, "setterOnly", {
    enumerable: true,
    configurable: true,
    set() {},
  });

  function FakeContainer() {}
  FakeContainer.toString = () =>
    'function FakeContainer(){ this.a = "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS"; this.b = "skipNextButton"; }';

  const fakeYttv = {
    dangerousNode: child,
    protoHost: BaseProto,
    containerFn: FakeContainer,
  };

  const sandbox = {
    window: { _yttv: fakeYttv },
    document: { readyState: "complete" },
    console,
    t: (k) => k,
    extractAssignedFunctions: () => [],
    configRead: () => true,
    configChangeEmitter: { addEventListener() {}, removeEventListener() {} },
    ButtonRenderer: () => ({}),
    isSpeedControlAllowed: () => true,
    getLoopButtonLabel: () => "Loop",
    scheduleTimeout: () => () => {},
    onWatchEnter: () => () => {},
    subscribeRoute: () => () => {},
    WeakMap,
    WeakSet,
    Map,
    Set,
    module: { exports: {} },
  };

  vm.runInNewContext(
    src + "\nmodule.exports = { safeRead, deepFindContainer };",
    sandbox,
    { filename: "mods/ui/customUI.js" },
  );

  const { safeRead, deepFindContainer } = sandbox.module.exports;

  const rOwn = safeRead(child, "ownBomb");
  assert.equal(rOwn.ok, false);
  assert.equal(rOwn.value, undefined);
  const rProto1 = safeRead(child, "Ub_delayRenderOffscreenThumbnailOverlays");
  assert.equal(rProto1.ok, false);
  assert.equal(rProto1.value, undefined);
  const rProto2 = safeRead(child, "$d_45833403");
  assert.equal(rProto2.ok, false);
  assert.equal(rProto2.value, undefined);
  const rSet = safeRead(child, "setterOnly");
  assert.equal(rSet.ok, false);
  assert.equal(rSet.value, undefined);
  const rSafe = safeRead(child, "safeData");
  assert.equal(rSafe.ok, true);
  assert.equal(rSafe.value, "ok-value");
  assert.equal(ownGetterCalls, 0, "own getter must never be invoked");
  assert.equal(protoGetterCalls, 0, "prototype getter must never be invoked");

  const found = deepFindContainer(500);
  assert.ok(found, "deepFindContainer still finds player actions container");
  assert.equal(found.fn, FakeContainer);
  assert.equal(ownGetterCalls, 0, "BFS must never invoke own getters");
  assert.equal(protoGetterCalls, 0, "BFS must never invoke prototype getters");
});

test("v1.64.0: manifest, schema, and configPolicy default fragile buttons and slop toasts/badges to false", () => {
  const manifest = JSON.parse(readRel("settings-manifest.json"));
  const schema = JSON.parse(readRel("config-schema.json"));
  const policy = require(path.join(ROOT, "shared/configPolicy.js"));
  const defaults = policy.getManifestDefaults();

  const expectedFalseKeys = [
    "enableLoopButton",
    "enableChaptersButton",
    "enableCinemaZoomButton",
    "enableSponsorBlockFullBadge",
    "showWelcomeToast",
  ];

  for (const key of expectedFalseKeys) {
    assert.equal(manifest.settings[key].default, false, `manifest ${key} default must be false`);
    assert.equal(schema.defaults[key], false, `schema ${key} default must be false`);
    assert.equal(defaults[key], false, `configPolicy ${key} default must be false`);
  }
  assert.equal(defaults.performanceMode, "off");

  const cuiSrc = readRel("mods/ui/customUI.js");
  assert.ok(cuiSrc.includes('configRead("enableLoopButton") === true'));
  assert.ok(cuiSrc.includes('configRead("enableChaptersButton") === true'));
  assert.ok(cuiSrc.includes('configRead("enableCinemaZoomButton") === true'));
});

test("v1.64.0: ytUI ButtonRenderer includes accessibilityData label for Leanback focus engine", () => {
  const src = stripEsm(readRel("mods/ui/ytUI.js"));
  const sandbox = {
    t: (k) => k,
    dispatchNativeCommand: () => {},
    hasNativeResolver: () => false,
    getHostBridge: () => null,
    configRead: () => false,
    module: { exports: {} },
  };
  vm.runInNewContext(src + "\nmodule.exports = { ButtonRenderer };", sandbox, {
    filename: "mods/ui/ytUI.js",
  });

  const btn = sandbox.module.exports.ButtonRenderer(false, "Playback speed", "SLOW_MOTION_VIDEO", {
    customAction: { action: "AXO_SPEED_SETTINGS_SHOW" },
  });
  assert.equal(btn.accessibilityData.accessibilityData.label, "Playback speed");
  assert.equal(btn.text.runs[0].text, "Playback speed");
  assert.equal(btn.icon.iconType, "SLOW_MOTION_VIDEO");
});

test("v1.64.0: youtubeTurbo omits idom pruning flags and ui.css performance rules never target player controls", () => {
  const turboSrc = readRel("mods/features/youtubeTurbo.js");
  assert.equal(turboSrc.includes("web_component_pruning"), false);
  assert.equal(turboSrc.includes("cow_optimize_idom_compat"), false);
  assert.ok(turboSrc.includes("enable_high_performance_list: true"));
  assert.ok(turboSrc.includes("enable_code_yellow_memory_fixes: true"));

  const css = readRel("mods/ui/ui.css");
  const perfSectionIdx = css.indexOf("/* Performance Mode: Medium");
  assert.ok(perfSectionIdx !== -1);
  const perfCss = css.slice(perfSectionIdx);
  assert.equal(perfCss.includes("ytlr-player-actions-container"), false);
  assert.equal(perfCss.includes("ytlr-transport-controls-renderer"), false);
  assert.equal(perfCss.includes("ytlr-watch-default"), false);
  assert.equal(perfCss.includes("ytlr-button-renderer"), false);
  assert.equal(/body\.axotube-perf-ultra\s*\*/.test(perfCss), false, "no global wildcard under axotube-perf-ultra");
});

test("v1.64.0: returnDislike never injects DOM children into idom-managed player bar buttons", () => {
  const src = readRel("mods/features/returnDislike.js");
  assert.equal(src.includes("ensureInjectedBadge"), false);
  assert.equal(src.includes("appendChild"), false);
});

test("v1.64.0: zero floating slop badges and no redundant Service connected toast", () => {
  const onePressSrc = readRel("mods/features/onePressMode.js");
  assert.equal(onePressSrc.includes("axotube-hold-2x-indicator"), false);
  assert.equal(onePressSrc.includes("axo-onepress-speed-badge"), false);
  // v1.68 adds a single storyboard seek-preview overlay; element creation is
  // allowed only inside showSeekPreview, never while building badges.
  const previewStart = onePressSrc.indexOf("function showSeekPreview");
  assert.ok(previewStart > -1, "showSeekPreview must exist");
  let createAt = onePressSrc.indexOf("document.createElement");
  while (createAt !== -1) {
    assert.ok(createAt > previewStart, "onePressMode creates elements only inside showSeekPreview");
    createAt = onePressSrc.indexOf("document.createElement", createAt + 1);
  }

  const chapterOverlaySrc = readRel("mods/features/chapters/overlay.js");
  assert.equal(chapterOverlaySrc.includes("axo-chapter-pill-title"), false);
  assert.equal(chapterOverlaySrc.includes("Press OK for Chapters"), false);

  const sbHudSrc = readRel("mods/features/sponsorblock/hud.js");
  // Batch 2B adds transient auto-hiding Undo/Reskip notice and Mute-Only pill;
  // permanent full-sponsor floating slop badge must remain dismantled (return null).
  const fullBadgeMatch = sbHudSrc.match(/export\s+function\s+mountFullSponsorBadge\s*\([^)]*\)\s*\{([\s\S]*?)\}/);
  assert.ok(fullBadgeMatch, "mountFullSponsorBadge must exist");
  assert.equal(fullBadgeMatch[1].includes("createElement"), false, "mountFullSponsorBadge must never create DOM elements");

  const webConfigSrc = readRel("mods/features/webConfig.js");
  assert.equal(webConfigSrc.includes("toasts.serviceConnected"), false);
});

test("v1.64.0: service/proxy.js computes reqOrigin, isolates 127.0.0.1 vs localhost in rewriteCache, and rewrites trusted hosts", async () => {
  const proxyPath = path.resolve(ROOT, "service/proxy.js");
  const clientPath = path.resolve(ROOT, "service/httpClient.js");
  const realClient = require(clientPath);

  const jsFixture =
    'var h=new Set(["www.youtube.com","accounts.google.com"]);var u="https://rr1.googlevideo.com/videoplayback";' +
    "/* pad */ var a=1;\n".repeat(40);

  const makeStream = (str) =>
    new Readable({
      read() {
        this.push(Buffer.from(str, "utf8"));
        this.push(null);
      },
    });
  const makeHeaders = (obj) => {
    const raw = {};
    for (const k of Object.keys(obj)) raw[k.toLowerCase()] = [obj[k]];
    return {
      get: (k) => (raw[k.toLowerCase()] ? raw[k.toLowerCase()].join(", ") : null),
      raw: () => raw,
    };
  };

  const mockClient = function (url) {
    const u = String(url);
    if (u.indexOf("jsdelivr.net") !== -1 || u.indexOf("npmjs") !== -1) {
      return new Promise(() => {});
    }
    return Promise.resolve({
      status: 200,
      ok: true,
      headers: makeHeaders({
        "content-type": "application/javascript; charset=utf-8",
        etag: '"origin-test-v1"',
        "cache-control": "public, max-age=86400",
      }),
      body: makeStream(jsFixture),
      rawIncoming: true,
    });
  };
  mockClient.createAbortController = realClient.createAbortController;
  mockClient.decompressStream = realClient.decompressStream;
  mockClient.cachedDnsLookup = realClient.cachedDnsLookup;

  const prevClient = require.cache[clientPath];
  const prevProxy = require.cache[proxyPath];
  delete require.cache[proxyPath];
  require.cache[clientPath] = { id: clientPath, filename: clientPath, loaded: true, exports: mockClient };

  let proxyMod = null;
  let server = null;
  try {
    proxyMod = require(proxyPath);
    proxyMod.rewriteCache.clear();

    assert.equal(
      proxyMod.resolveRequestOrigin({ headers: { host: "127.0.0.1:8081" } }),
      "http://127.0.0.1:8081",
    );
    assert.equal(
      proxyMod.resolveRequestOrigin({ headers: { host: "localhost:8081" } }),
      "http://localhost:8081",
    );
    assert.equal(
      proxyMod.resolveRequestOrigin({ headers: { host: "bad host/evil" } }),
      "http://localhost:8081",
    );

    server = http.createServer(proxyMod.app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    const reqWithHost = (hostHeader) =>
      new Promise((resolve, reject) => {
        const req = http.request(
          { hostname: "127.0.0.1", port, path: "/s/tv/base.js", method: "GET", headers: { Host: hostHeader } },
          (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
          },
        );
        req.on("error", reject);
        req.end();
      });

    const ipText = await reqWithHost("127.0.0.1:8081");
    assert.ok(ipText.includes('Set(["www.youtube.com", "accounts.google.com", "localhost", "127.0.0.1"]);'));
    assert.ok(ipText.includes("http://127.0.0.1:8081/cors-bypass/https://rr1.googlevideo.com/videoplayback"));

    const localhostText = await reqWithHost("localhost:8081");
    assert.ok(localhostText.includes('Set(["www.youtube.com", "accounts.google.com", "localhost"]);'));
    assert.ok(localhostText.includes("http://localhost:8081/cors-bypass/https://rr1.googlevideo.com/videoplayback"));
    assert.equal(localhostText.includes("127.0.0.1"), false, "localhost response must not receive cached 127.0.0.1 rewrite");
  } finally {
    if (server) await new Promise((r) => server.close(r));
    if (proxyMod && typeof proxyMod.stop === "function") await new Promise((r) => proxyMod.stop(r));
    delete require.cache[proxyPath];
    if (prevProxy) require.cache[proxyPath] = prevProxy;
    if (prevClient) require.cache[clientPath] = prevClient;
    else delete require.cache[clientPath];
  }
});
