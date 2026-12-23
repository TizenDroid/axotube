"use strict";

const test = require("node:test");
const { injectRuntimeBuses } = require("../support/runtime-buses.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
const acorn = require("acorn");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const chrome47 = require("../support/chrome47.cjs");
const httpRouter = require(path.join(ROOT, "service", "httpRouter.js"));
const bundleServe = require(path.join(ROOT, "service", "proxy", "bundleServe.js"));
const webosServiceMod = require(path.join(ROOT, "webos", "service", "index.js"));

const CHUNK_NAMES = ["settings", "subtitles", "modals", "audio-mode"];

function loadChunkLoader(extraCtx) {
  const raw = fs.readFileSync(path.join(ROOT, "mods", "core", "chunkLoader.js"), "utf8");
  const stripped = raw
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  const ctx = injectRuntimeBuses(chrome47.createContext(
    Object.assign(
      {
        AXOTUBE_VERSION: "1.9.9-test",
        isWebOS: () => false,
        getProxyUrl: (win) => (win && win.__axotubeProxyUrl) || null,
        setTimeout,
        clearTimeout,
        console,
      },
      extraCtx || {},
    ),
  ));
  vm.runInContext(
    stripped +
      "\n;globalThis.__api = { resolveChunkBaseUrls, resolveChunkBaseUrl, getLoadedChunk, registerChunk, loadChunk, _resetChunkLoaderForTests };",
    ctx,
    { filename: "chunkLoader.js" },
  );
  return ctx.__api;
}

function makeFakeDom() {
  const appended = [];
  const head = {
    children: appended,
    appendChild(el) {
      el.parentNode = head;
      appended.push(el);
      if (typeof head.onAppend === "function") head.onAppend(el);
      return el;
    },
    removeChild(el) {
      const idx = appended.indexOf(el);
      if (idx !== -1) appended.splice(idx, 1);
      el.parentNode = null;
      return el;
    },
  };
  const doc = {
    head,
    currentScript: null,
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        async: false,
        type: "",
        src: "",
        attrs: {},
        setAttribute(k, v) {
          this.attrs[k] = v;
        },
        onload: null,
        onerror: null,
        parentNode: null,
      };
    },
    getElementsByTagName() {
      return [];
    },
  };
  return { doc, head, appended };
}

function httpGet(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path: reqPath, method: "GET" }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

test("chunkLoader: resolves base URL in exact priority order", () => {
  const api = loadChunkLoader();

  // 1. Explicit window.__AXOTUBE_CHUNK_BASE__ override
  assert.equal(
    api.resolveChunkBaseUrl({
      window: { __AXOTUBE_CHUNK_BASE__: "http://10.0.0.5:8081/custom/chunks/" },
      document: { currentScript: { src: "http://localhost:8081/axotube/userScript.legacy.js" } },
      isWebOS: true,
    }),
    "http://10.0.0.5:8081/custom/chunks",
  );

  // 2. Same directory as currentScript loading userScript*.js
  assert.equal(
    api.resolveChunkBaseUrl({
      window: { location: { hostname: "www.youtube.com", origin: "https://www.youtube.com" } },
      document: { currentScript: { src: "http://localhost:8081/axotube/userScript.legacy.js?v=1" } },
    }),
    "http://localhost:8081/axotube/chunks",
  );

  // 3. Localhost / 127.0.0.1 proxy origin
  assert.equal(
    api.resolveChunkBaseUrl({
      window: { location: { hostname: "127.0.0.1", origin: "http://127.0.0.1:8081" } },
      document: { currentScript: null },
    }),
    "http://127.0.0.1:8081/axotube/chunks",
  );

  // 4. webOS primary local service + jsDelivr CDN fallback
  const webosUrls = api.resolveChunkBaseUrls({
    window: { location: { hostname: "www.youtube.com", origin: "https://www.youtube.com" } },
    document: { currentScript: null },
    isWebOS: true,
    version: "2.3.4",
  });
  assert.deepEqual(Array.from(webosUrls), [
    "http://127.0.0.1:8090/chunks",
    "https://cdn.jsdelivr.net/npm/axotube@2.3.4/dist/chunks",
  ]);
});

test("chunkLoader: under the debugger the TV's own chunks come before the CDN", () => {
  const api = loadChunkLoader();
  const urls = api.resolveChunkBaseUrls({
    window: {
      __axotubeProxyUrl: "http://127.0.0.1:8081",
      location: { hostname: "www.youtube.com", origin: "https://www.youtube.com" },
    },
    isWebOS: false,
    version: "2.3.4",
  });
  assert.deepEqual(Array.from(urls), [
    "http://127.0.0.1:8081/axotube/chunks",
    "https://cdn.jsdelivr.net/npm/axotube@2.3.4/dist/chunks",
  ]);
});

test("chunkLoader: caches already-registered chunks and deduplicates concurrent loads", async () => {
  const { doc, head, appended } = makeFakeDom();
  const win = {
    document: doc,
    __AXOTUBE_CHUNK_BASE__: "http://127.0.0.1:8081/axotube/chunks",
    __AXOTUBE_CHUNKS__: {},
  };
  const api = loadChunkLoader({ window: win, document: doc });

  // Cached hit: zero DOM script injections
  const preloaded = { hello: true };
  api.registerChunk("modals", preloaded, win);
  const cachedRes = await api.loadChunk("modals", { window: win, document: doc });
  assert.equal(cachedRes, preloaded);
  assert.equal(appended.length, 0);

  // Concurrent deduplication: two calls -> single <script> tag
  let pendingScript = null;
  head.onAppend = (el) => {
    pendingScript = el;
  };
  const p1 = api.loadChunk("settings", { window: win, document: doc, timeoutMs: 500 });
  const p2 = api.loadChunk("settings", { window: win, document: doc, timeoutMs: 500 });
  assert.equal(appended.length, 1);
  assert.equal(pendingScript.src, "http://127.0.0.1:8081/axotube/chunks/settings.js");
  assert.equal(pendingScript.async, true);

  const settingsExports = { modernUI: () => "opened" };
  win.__AXOTUBE_CHUNKS__["settings"] = settingsExports;
  pendingScript.onload();

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, settingsExports);
  assert.equal(r2, settingsExports);
});

test("chunkLoader: cleans up timed-out or failed script tag so retry succeeds, and rejects invalid names", async () => {
  const { doc, head, appended } = makeFakeDom();
  const win = {
    document: doc,
    __AXOTUBE_CHUNK_BASE__: "http://127.0.0.1:8081/axotube/chunks",
    __AXOTUBE_CHUNKS__: {},
  };
  const api = loadChunkLoader({ window: win, document: doc });

  // Invalid chunk name rejects immediately
  await assert.rejects(() => api.loadChunk("../evil", { window: win, document: doc }), /Invalid chunk name/);
  assert.equal(appended.length, 0);

  // Timeout removes failed <script> tag from DOM
  await assert.rejects(
    () => api.loadChunk("subtitles", { window: win, document: doc, timeoutMs: 30 }),
    /Timed out loading chunk/,
  );
  assert.equal(appended.length, 0, "failed script tag must be removed on timeout");

  // Retry succeeds cleanly
  head.onAppend = (el) => {
    setTimeout(() => {
      win.__AXOTUBE_CHUNKS__["subtitles"] = { ready: true };
      if (el.onload) el.onload();
    }, 5);
  };
  const retryRes = await api.loadChunk("subtitles", { window: win, document: doc, timeoutMs: 500 });
  assert.deepEqual(retryRes, { ready: true });
});

test("chunkLoader: webOS falls back to jsDelivr CDN when local service fails", async () => {
  const { doc, head } = makeFakeDom();
  const win = {
    document: doc,
    location: { hostname: "www.youtube.com", origin: "https://www.youtube.com" },
    __AXOTUBE_CHUNKS__: {},
  };
  const api = loadChunkLoader({ window: win, document: doc, isWebOS: () => true });

  const attemptedUrls = [];
  head.onAppend = (el) => {
    attemptedUrls.push(el.src);
    setTimeout(() => {
      if (attemptedUrls.length === 1) {
        if (el.onerror) el.onerror();
      } else {
        win.__AXOTUBE_CHUNKS__["audio-mode"] = { toggleAudioMode: () => true };
        if (el.onload) el.onload();
      }
    }, 5);
  };

  const res = await api.loadChunk("audio-mode", {
    window: win,
    document: doc,
    isWebOS: true,
    version: "1.9.9-test",
    timeoutMs: 500,
  });
  assert.equal(typeof res.toggleAudioMode, "function");
  assert.deepEqual(attemptedUrls, [
    "http://127.0.0.1:8090/chunks/audio-mode.js",
    "https://cdn.jsdelivr.net/npm/axotube@1.9.9-test/dist/chunks/audio-mode.js",
  ]);
});

test("all 4 built chunks exist, parse as strict ES5, and register onto window.__AXOTUBE_CHUNKS__ via runtime bridge", () => {
  const expectedExports = {
    settings: ["modernUI", "handleSettingsAction", "buildSettingsTree", "registerSettingsAction"],
    subtitles: ["getComprehensiveLanguageList", "getCountryLanguage"],
    modals: ["showVideoDetailsModal", "dismissVideoDetailsModal", "openShareQrModal", "dismissShareQrModal"],
    "audio-mode": ["initAudioMode", "toggleAudioMode", "isAudioModeActive", "initSleepTimer", "cycleSleepTimer", "getSleepTimerLabel"],
  };

  for (const name of CHUNK_NAMES) {
    const file = path.join(ROOT, "dist", "chunks", `${name}.js`);
    assert.ok(fs.existsSync(file), `dist/chunks/${name}.js must exist`);
    const src = fs.readFileSync(file, "utf8");
    assert.ok(src.length > 500, `dist/chunks/${name}.js should be non-empty`);
    assert.doesNotThrow(
      () => acorn.parse(src, { ecmaVersion: 5 }),
      `dist/chunks/${name}.js must be strict ES5`,
    );

    const mockWin = {
      __AXOTUBE_RUNTIME__: {
        version: "test",
        configRead: () => false,
        configWrite: () => true,
        configChangeEmitter: { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} },
        t: (k) => k,
        showToast() {},
        showModal() {},
        buttonItem: (a) => a,
        overlayPanelItemListRenderer: (a) => a,
        overlayMessageRenderer: (a) => a,
        OverlayPanelHeaderRenderer: (a) => a,
        QrCodeRenderer: (a) => a,
        registerKeyHandler: () => () => {},
        KEY_PRIORITIES: { MODAL: 10, AUDIO_MODE: 20, OVERLAY_UI: 30, SHORTCUTS: 40 },
        isTextInputActive: () => false,
        isWatchPageActive: () => false,
        getPlatformCapabilities: () => ({}),
        isWebOS: () => false,
        PlayerController: { on: () => () => {} },
        getCurrentPlayer: () => null,
        getCurrentVideo: () => null,
        getPlayerVideoId: () => "",
        tryDispatchNativeCommand: () => ({ dispatched: false }),
        nativeHost: () => null,
        writeClientSetting: () => true,
        getPairingInfo: () => null,
        setPairingInfo() {},
        formatClock: () => "12:00",
        reportNonFatal() {},
        isSafeModeActive: () => false,
        deArrowTitleFor: () => null,
        getDeArrowData: () => null,
        getOriginalTile: () => null,
        formatDislikeCount: (n) => String(n),
        getCachedVoteData: () => undefined,
        fetchVoteData: () => Promise.resolve(null),
        getCachedSponsorBlockSegments: () => null,
        fetchSponsorBlockSegments: () => Promise.resolve([]),
      },
      __AXOTUBE_CHUNKS__: {},
    };
    const mockDoc = {
      readyState: "complete",
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {},
    };
    const ctx = injectRuntimeBuses(chrome47.createContext({
      window: mockWin,
      document: mockDoc,
      setTimeout: () => 0,
      clearTimeout() {},
      console: { log() {}, warn() {}, error() {} },
    }));
    mockWin.document = mockDoc;
    vm.runInContext(src, ctx, { filename: `chunks/${name}.js` });

    const reg = mockWin.__AXOTUBE_CHUNKS__[name];
    assert.ok(reg && typeof reg === "object", `chunk "${name}" must register on window.__AXOTUBE_CHUNKS__`);
    for (const sym of expectedExports[name]) {
      assert.equal(typeof reg[sym], "function", `chunk "${name}" missing export ${sym}`);
    }
  }
});

test("main boot bundles are measurably smaller after code-splitting", () => {
  const legacyBytes = fs.statSync(path.join(ROOT, "dist", "userScript.legacy.js")).size;
  const modernBytes = fs.statSync(path.join(ROOT, "dist", "userScript.modern.js")).size;
  // Pre-Pass 1B baselines: legacy = 706,781 B (690 KB), modern = 681,266 B (665 KB)
  assert.ok(
    legacyBytes < 740 * 1024,
    `userScript.legacy.js should be <740 KB after splitting (got ${Math.round(legacyBytes / 1024)} KB)`,
  );
  assert.ok(
    modernBytes < 720 * 1024,
    `userScript.modern.js should be <720 KB after splitting (got ${Math.round(modernBytes / 1024)} KB)`,
  );
});

test("service/proxy bundleServe serves /axotube/chunks/<name>.js and rejects path traversal", async () => {
  const app = httpRouter();
  const fakeUpdater = {
    filePath(rel) {
      return path.join(ROOT, "dist", rel);
    },
  };
  bundleServe.mountBundleRoutes(app, fakeUpdater);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    const ok = await httpGet(port, "/axotube/chunks/settings.js");
    assert.equal(ok.status, 200);
    assert.match(String(ok.headers["content-type"]), /application\/javascript/i);
    assert.ok(ok.body.includes("__AXOTUBE_CHUNKS__"));

    const missing = await httpGet(port, "/axotube/chunks/does-not-exist.js");
    assert.equal(missing.status, 404);

    const traversalEncoded = await httpGet(port, "/axotube/chunks/..%2FuserScript.js");
    assert.ok(traversalEncoded.status === 400 || traversalEncoded.status === 404);

    const traversalNested = await httpGet(port, "/axotube/chunks/sub/settings.js");
    assert.equal(traversalNested.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("webos/service serves /chunks/<name>.js with CORS and rejects path traversal", async () => {
  const tmpStore = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-webos-chunks-"));
  const svc = webosServiceMod.createWebOSService({
    port: 0,
    host: "127.0.0.1",
    storeDir: tmpStore,
    chunksDir: path.join(ROOT, "dist", "chunks"),
    enableSsdp: false,
    installSignalHandlers: false,
  });
  await new Promise((resolve, reject) => svc.start((err) => (err ? reject(err) : resolve())));
  const port = svc.getPort();

  try {
    const ok = await httpGet(port, "/chunks/modals.js");
    assert.equal(ok.status, 200);
    assert.equal(ok.headers["access-control-allow-origin"], "*");
    assert.match(String(ok.headers["content-type"]), /application\/javascript/i);
    assert.ok(ok.body.includes("__AXOTUBE_CHUNKS__"));

    const missing = await httpGet(port, "/chunks/does-not-exist.js");
    assert.equal(missing.status, 404);

    const traversalEncoded = await httpGet(port, "/chunks/..%2Fpackage.json");
    assert.equal(traversalEncoded.status, 400);

    const traversalNested = await httpGet(port, "/chunks/nested/modals.js");
    assert.equal(traversalNested.status, 400);
  } finally {
    await new Promise((resolve) => svc.stop(resolve));
    fs.rmSync(tmpStore, { recursive: true, force: true });
  }
});

test("built and staged chunk directories contain all strict-ES5 chunks", () => {
  const requiredDirs = [
    path.join(ROOT, "dist", "chunks"),
    path.join(ROOT, "standalone", "userscript", "chunks"),
  ];
  const optionalDirs = [
    path.join(ROOT, "webos", "dist-service", "chunks"),
    path.join(ROOT, "android", "app", "src", "main", "assets", "chunks"),
    path.join(ROOT, "bundle-pkg", "dist", "chunks"),
  ].filter((d) => fs.existsSync(d));
  for (const dir of requiredDirs.concat(optionalDirs)) {
    for (const name of CHUNK_NAMES) {
      const f = path.join(dir, `${name}.js`);
      assert.ok(fs.existsSync(f), `Expected staged chunk: ${path.relative(ROOT, f)}`);
      const src = fs.readFileSync(f, "utf8");
      assert.doesNotThrow(
        () => acorn.parse(src, { ecmaVersion: 5 }),
        `Staged chunk must be strict ES5: ${path.relative(ROOT, f)}`,
      );
    }
  }
});
