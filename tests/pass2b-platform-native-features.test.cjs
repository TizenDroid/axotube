"use strict";
const test = require("node:test");
const { injectRuntimeBuses } = require("./support/runtime-buses.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const vm = require("node:vm");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");
const chrome47 = require("./support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..");
const acorn = require(path.join(ROOT, "mods", "node_modules", "acorn"));
const plain = (v) => (v && typeof v === "object" ? JSON.parse(JSON.stringify(v)) : v);

function loadEsmIntoContext(relPath, context, exportNames) {
  const src = fs
    .readFileSync(path.join(ROOT, relPath), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  const tail = exportNames
    ? "\n;globalThis.__out = { " + exportNames.join(", ") + " };"
    : "";
  vm.runInContext(src + tail, context, { filename: relPath });
  return context.__out;
}

function extractInlineScript(htmlPath) {
  const html = fs.readFileSync(path.join(ROOT, htmlPath), "utf8");
  const m = /<script>([\s\S]*?)<\/script>/i.exec(html);
  assert.ok(m && m[1], "inline <script> found in " + htmlPath);
  return m[1];
}

class FakeElement {
  constructor(tag) {
    this.tagName = String(tag || "DIV").toUpperCase();
    this.id = "";
    this.style = {};
    this.children = [];
    this.parentNode = null;
    this.textContent = "";
  }
  appendChild(child) {
    if (child.parentNode && child.parentNode !== this) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
}

class FakeEventTarget {
  constructor() {
    this.listeners = new Map();
  }
  addEventListener(type, fn, capture) {
    if (!fn) return;
    const key = type + (capture ? ":capture" : "");
    if (!this.listeners.has(key)) this.listeners.set(key, new Set());
    this.listeners.get(key).add(fn);
  }
  removeEventListener(type, fn, capture) {
    const key = type + (capture ? ":capture" : "");
    const set = this.listeners.get(key);
    if (set) set.delete(fn);
  }
  emit(type, evt = {}, capture = false) {
    const key = type + (capture ? ":capture" : "");
    const set = this.listeners.get(key);
    if (!set) return;
    for (const fn of Array.from(set)) fn(evt);
  }
}

function httpPostJson(port, urlPath, bodyObj) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(bodyObj || {});
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: urlPath,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (e) {}
          resolve({ status: res.statusCode, body: text, json });
        });
      },
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

// ============================================================================
// 0. Acorn ES5 & Zero Em-Dash Hygiene
// ============================================================================

test("All Pass 2B ES5 targets parse cleanly with Acorn ecmaVersion 5", () => {
  const inlineScript = extractInlineScript("standalone/index.html");
  assert.doesNotThrow(
    () => acorn.parse(inlineScript, { ecmaVersion: 5 }),
    "standalone/index.html inline script must be strict ES5",
  );

  for (const rel of [
    "webos/index.js",
    "webos/service/index.js",
    "dist/platforms/tizen/userScript.legacy.js",
    "dist/platforms/webos/userScript.legacy.js",
    "dist/platforms/android/userScript.legacy.js",
    "dist/chunks/audio-mode.js",
  ]) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), rel + " must exist after build");
    const src = fs.readFileSync(full, "utf8");
    assert.doesNotThrow(
      () => acorn.parse(src, { ecmaVersion: 5 }),
      rel + " must parse as strict ES5",
    );
  }
});

test("Zero em-dashes in Pass 2B edited/created source files", () => {
  const files = [
    "standalone/index.html",
    "mods/platforms/tizen/smartHubPreview.js",
    "mods/features/audioMode.js",
    "mods/platforms/webos/lunaBridge.js",
    "mods/platforms/webos/index.js",
    "mods/platforms/webos/relaunch.js",
    "mods/shared/webos.js",
    "webos/index.js",
    "webos/service/index.js",
    "mods/platforms/android/bridge.js",
    "mods/platforms/android/mediaSession.js",
    "android/app/src/main/java/org/axotube/tv/BackgroundAudioService.java",
    "android/app/src/main/java/org/axotube/tv/MainActivity.java",
    "android/app/src/main/AndroidManifest.xml",
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.equal(src.indexOf("\u2014"), -1, rel + " must not contain em-dash");
  }
});

// ============================================================================
// 1. Samsung Tizen: Smart Hub Cold-Start & Warm Deep Links + 3-Section Payload
// ============================================================================

test("standalone/index.html extracts cold-start & warm appcontrol PAYLOAD deep links into openYouTube() URL hash", async () => {
  const script = extractInlineScript("standalone/index.html");
  let currentPayload = JSON.stringify({ values: JSON.stringify({ videoId: "dQw4w9WgXcQ" }) });
  const winListeners = {};
  const locationObj = { href: "" };
  const statusEl = { textContent: "" };

  const sandbox = injectRuntimeBuses(chrome47.createContext({
    document: {
      readyState: "loading",
      addEventListener() {},
      getElementById(id) {
        return id === "status" ? statusEl : null;
      },
    },
    location: locationObj,
    console: { warn() {}, log() {}, error() {} },
    setTimeout(fn) {
      return 1;
    },
    clearTimeout() {},
    fetch(url) {
      if (url.indexOf("/axotube/health") !== -1) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ ok: true, version: "1.0.0" }),
        });
      }
      if (url.indexOf("/axotube/launch/next") !== -1) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ action: "proxy" }),
        });
      }
      return Promise.reject(new Error("unexpected fetch: " + url));
    },
    tizen: {
      websetting: { setUserAgentString() {} },
      tvinputdevice: { registerKey() {} },
      application: {
        getCurrentApplication() {
          return {
            appInfo: { version: "1.0.0", packageId: "org.axotube.tv" },
            getRequestedAppControl() {
              return {
                appControl: {
                  data: [{ key: "PAYLOAD", value: [currentPayload] }],
                },
              };
            },
            exit() {},
          };
        },
        launchAppControl() {},
      },
      ApplicationControl: function () {},
      ApplicationControlData: function () {},
    },
  }));
  sandbox.window = sandbox;
  sandbox.window.addEventListener = function (type, fn) {
    winListeners[type] = winListeners[type] || [];
    winListeners[type].push(fn);
  };

  vm.runInContext(script, sandbox, { filename: "standalone/index.html" });

  // Verify cold-start PAYLOAD parsing across all supported shapes & regex validation
  assert.deepEqual(
    plain(sandbox.parseSmartHubPayload(JSON.stringify({ values: JSON.stringify({ videoId: "dQw4w9WgXcQ" }) }))),
    { videoId: "dQw4w9WgXcQ" },
  );
  assert.deepEqual(plain(sandbox.parseSmartHubPayload({ videoId: "abc123XYZ_" })), { videoId: "abc123XYZ_" });
  assert.deepEqual(plain(sandbox.parseSmartHubPayload({ v: "abc123XYZ_" })), { videoId: "abc123XYZ_" });
  assert.deepEqual(plain(sandbox.parseSmartHubPayload({ playlistId: "PL1234567890abcdef" })), {
    playlistId: "PL1234567890abcdef",
  });
  assert.deepEqual(plain(sandbox.parseSmartHubPayload({ p: "PL1234567890abcdef" })), {
    playlistId: "PL1234567890abcdef",
  });
  assert.equal(sandbox.parseSmartHubPayload({ videoId: "bad" }), null);
  assert.equal(sandbox.parseSmartHubPayload({ videoId: "bad/id!@#" }), null);
  assert.equal(sandbox.parseSmartHubPayload({ playlistId: "short" }), null);

  assert.equal(sandbox.getSmartHubDeepLinkHash(), "#/watch?v=dQw4w9WgXcQ");

  // Run openYouTube() and verify hash is forwarded to location.href
  sandbox.openYouTube();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(
    locationObj.href.endsWith("#/watch?v=dQw4w9WgXcQ"),
    "expected cold-start video deep link hash in target URL, got: " + locationObj.href,
  );

  // Verify warm appcontrol relaunch with playlistId
  assert.ok(Array.isArray(winListeners.appcontrol) && winListeners.appcontrol.length > 0, "appcontrol listener attached");
  currentPayload = JSON.stringify({ p: "PL9876543210fedcba" });
  winListeners.appcontrol.forEach((fn) => fn());
  locationObj.href = "";
  sandbox.openYouTube();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(
    locationObj.href.endsWith("#/watch?list=PL9876543210fedcba"),
    "expected warm relaunch playlist deep link hash in target URL, got: " + locationObj.href,
  );
});

test("smartHubPreview.js builds 3 sections (Continue Watching, Subscriptions & Playlists, Recommended) and handles videoId + playlistId deep links", () => {
  const win = new FakeEventTarget();
  win.location = { hash: "#/" };
  const dispatched = [];
  const visitors = [];

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    configRead: () => true,
    configChangeEmitter: new FakeEventTarget(),
    registerNodeVisitor: (types, fn, opts) => {
      visitors.push({ types, fn, opts });
      return () => {};
    },
    PlayerController: { on: () => () => {} },
    getCurrentPlayer: () => ({
      getVideoData: () => ({ video_id: "cwVideo1234", title: "Current Video", author: "Creator A" }),
    }),
    getHostBridge: () => ({ getControlBaseUrl: () => "http://127.0.0.1:8090" }),
    dispatchNativeCommand: (cmd) => {
      dispatched.push(cmd);
      return true;
    },
    fetch: () => Promise.resolve({ ok: true }),
    setTimeout: () => 1,
    clearTimeout: () => {},
  }));

  loadEsmIntoContext("mods/shared/featureDeps.js", ctx);
  loadEsmIntoContext("mods/shared/lockupHelper.js", ctx, []);
  loadEsmIntoContext("mods/platforms/tizen/smartHubExtractor.js", ctx, []);
  loadEsmIntoContext("mods/platforms/tizen/smartHubBridge.js", ctx, []);
  const mod = loadEsmIntoContext("mods/platforms/tizen/smartHubPreview.js", ctx, [
    "buildSmartHubPreviewPayload",
    "parseActionData",
    "navigateToVideo",
    "initTizenSmartHubPreview",
    "destroyTizenSmartHubPreview",
    "getCollectedSuggestions",
    "getCollectedSubscriptions",
  ]);

  // Direct 3-section build check
  const payload = mod.buildSmartHubPreviewPayload(
    [{ videoId: "recVid12345", title: "Rec Video", subtitle: "Chan R" }],
    [{ videoId: "cwVid123456", title: "CW Video", subtitle: "Chan C" }],
    [{ playlistId: "PL1234567890abcd", title: "My Mix", subtitle: "Playlist", imageUrl: "https://i.ytimg.com/pl.jpg" }],
  );
  assert.equal(payload.sections.length, 3);
  assert.equal(payload.sections[0].title, "Continue Watching");
  assert.equal(payload.sections[0].position, 0);
  assert.equal(payload.sections[1].title, "Subscriptions & Playlists");
  assert.equal(payload.sections[1].position, 1);
  assert.equal(JSON.parse(payload.sections[1].tiles[0].action_data).playlistId, "PL1234567890abcd");
  assert.equal(payload.sections[2].title, "Recommended");
  assert.equal(payload.sections[2].position, 2);
  assert.equal(JSON.parse(payload.sections[2].tiles[0].action_data).videoId, "recVid12345");

  // Response pipeline collection check
  mod.initTizenSmartHubPreview();
  assert.equal(visitors.length, 1);
  const visit = visitors[0].fn;

  // Home feed video -> Recommended
  visit(
    {
      onSelectCommand: { watchEndpoint: { videoId: "homeVid1234" } },
      metadata: { tileMetadataRenderer: { title: { simpleText: "Home Video" } } },
    },
    { key: "tileRenderer", meta: { endpoint: "browse", browseId: "FEwhat_to_watch" } },
  );
  // Ad tile -> ignored
  visit(
    {
      isAd: true,
      onSelectCommand: { watchEndpoint: { videoId: "adVideo1234" } },
      metadata: { tileMetadataRenderer: { title: { simpleText: "Sponsored" } } },
    },
    { key: "tileRenderer", meta: { endpoint: "browse" } },
  );
  // FEsubscriptions video -> Subscriptions & Playlists
  visit(
    {
      onSelectCommand: { watchEndpoint: { videoId: "subVid12345" } },
      metadata: { tileMetadataRenderer: { title: { simpleText: "Sub Upload" } } },
    },
    { key: "tileRenderer", meta: { endpoint: "browse", browseId: "FEsubscriptions" } },
  );
  // FElibrary playlist tile -> Subscriptions & Playlists
  visit(
    {
      onSelectCommand: { watchPlaylistEndpoint: { playlistId: "PLlibPlaylist12345" } },
      metadata: { tileMetadataRenderer: { title: { simpleText: "Watch Later Mix" } } },
    },
    { key: "tileRenderer", meta: { endpoint: "browse", browseId: "FElibrary" } },
  );

  assert.equal(mod.getCollectedSuggestions().length, 1);
  assert.equal(mod.getCollectedSuggestions()[0].videoId, "homeVid1234");
  assert.equal(mod.getCollectedSubscriptions().length, 2);
  assert.equal(mod.getCollectedSubscriptions()[0].videoId, "subVid12345");
  assert.equal(mod.getCollectedSubscriptions()[1].playlistId, "PLlibPlaylist12345");

  // parseActionData + navigateToVideo for v and p
  assert.deepEqual(plain(mod.parseActionData(JSON.stringify({ v: "vidShortKey" }))), { videoId: "vidShortKey" });
  assert.deepEqual(plain(mod.parseActionData(JSON.stringify({ p: "PLshortKey123456" }))), { playlistId: "PLshortKey123456" });

  assert.equal(mod.navigateToVideo({ playlistId: "PLshortKey123456" }), true);
  assert.equal(win.location.hash, "#/watch?list=PLshortKey123456");
  assert.deepEqual(plain(dispatched[dispatched.length - 1]), {
    watchPlaylistEndpoint: { playlistId: "PLshortKey123456" },
  });

  assert.equal(mod.navigateToVideo({ videoId: "vidShortKey" }), true);
  assert.equal(win.location.hash, "#/watch?v=vidShortKey");
  assert.deepEqual(plain(dispatched[dispatched.length - 1]), {
    watchEndpoint: { videoId: "vidShortKey" },
  });

  mod.destroyTizenSmartHubPreview();
});

// ============================================================================
// 2. LG webOS: Hardware OLED Off + Audio Output Switcher + Quick-Access Links
// ============================================================================

test("webOS lunaBridge turnOffWebOSScreen, turnOnWebOSScreen, and cycleWebosAudioOutput work cleanly", () => {
  const lunaCalls = [];
  let currentAudioOut = "tv_speaker";
  let getStatusFails = false;
  const toasts = [];

  const win = {
    webOS: {
      service: {
        request(uri, opts) {
          lunaCalls.push({ uri, method: opts.method, parameters: opts.parameters });
          if (uri === "luna://com.webos.service.tvpower") {
            opts.onSuccess({ returnValue: true });
            return;
          }
          if (uri === "luna://com.webos.audio" && opts.method === "getStatus") {
            if (getStatusFails) {
              opts.onFailure({ returnValue: false, errorText: "unsupported" });
            } else {
              opts.onSuccess({ returnValue: true, soundOutput: currentAudioOut });
            }
            return;
          }
          if (uri === "luna://com.webos.service.audiooutput" && opts.method === "audio/getSoundOutput") {
            opts.onSuccess({ returnValue: true, soundOutput: currentAudioOut });
            return;
          }
          if (uri === "luna://com.webos.audio" && opts.method === "changeSoundOutput") {
            currentAudioOut = opts.parameters.output;
            opts.onSuccess({ returnValue: true });
            return;
          }
          opts.onSuccess({ returnValue: true });
        },
      },
    },
    localStorage: {},
  };

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    configRead: () => true,
    configWrite: () => {},
    getWebOSVersion: () => 22,
    registerHostHooks: () => {},
    showToast: (title, msg) => toasts.push({ title, msg }),
  }));

  loadEsmIntoContext("mods/core/runtimeState.js", ctx, []);
  vm.runInContext("exposeDebugHandle(window);", ctx);
  const mod = loadEsmIntoContext("mods/platforms/webos/lunaBridge.js", ctx, [
    "turnOffWebOSScreen",
    "turnOnWebOSScreen",
    "cycleWebosAudioOutput",
    "initWebOSLunaBridge",
    "destroyWebOSLunaBridge",
  ]);

  let offRes = null;
  mod.turnOffWebOSScreen((r) => (offRes = r), win);
  assert.equal(offRes.ok, true);
  assert.equal(lunaCalls[0].uri, "luna://com.webos.service.tvpower");
  assert.equal(lunaCalls[0].method, "power/turnOffScreen");
  assert.deepEqual(plain(lunaCalls[0].parameters), { standbyMode: "active" });

  let onRes = null;
  mod.turnOnWebOSScreen((r) => (onRes = r), win);
  assert.equal(onRes.ok, true);
  assert.equal(lunaCalls[1].method, "power/turnOnScreen");

  // Init exposes window.__axotubeCycleWebosAudioOutput
  mod.initWebOSLunaBridge({ window: win });
  assert.equal(typeof ctx.getCycleWebosAudioOutput(), "function");

  // Cycle tv_speaker -> external_arc -> external_optical -> bt_soundbar -> tv_speaker
  const expectedSequence = [
    ["external_arc", "Audio output: HDMI ARC"],
    ["external_optical", "Audio output: Optical"],
    ["bt_soundbar", "Audio output: Bluetooth Soundbar"],
    ["tv_speaker", "Audio output: TV Speaker"],
  ];
  for (const [expectedOut, expectedToast] of expectedSequence) {
    let res = null;
    win.__AXOTUBE__.cycleWebosAudioOutput((r) => (res = r));
    assert.equal(res.ok, true);
    assert.equal(res.output, expectedOut);
    assert.equal(res.message, expectedToast);
  }
  assert.equal(toasts[0].msg, "Audio output: HDMI ARC");

  // Fallback to audiooutput/audio/getSoundOutput when audio/getStatus fails
  getStatusFails = true;
  let fbRes = null;
  mod.cycleWebosAudioOutput((r) => (fbRes = r), { window: win });
  assert.equal(fbRes.ok, true);
  assert.equal(fbRes.output, "external_arc");

  mod.destroyWebOSLunaBridge();
  assert.equal(ctx.getCycleWebosAudioOutput(), null);
});

test("webos/service/index.js exposes POST /api/webos/screen for hardware off/on", async () => {
  const { createWebOSService } = require("../webos/service/index.js");
  const lunaRequests = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axo-webos-screen-"));
  const svc = createWebOSService({
    port: 0,
    host: "127.0.0.1",
    storeDir: tmpDir,
    enableSsdp: false,
    installSignalHandlers: false,
  });

  svc.registerLunaMethods({
    register() {},
    call(uri, payload, cb) {
      lunaRequests.push({ uri, payload });
      cb({ payload: { returnValue: true } });
    },
  });

  await new Promise((resolve, reject) => svc.start((err) => (err ? reject(err) : resolve())));
  try {
    const offResp = await httpPostJson(svc.getPort(), "/api/webos/screen", { action: "off" });
    assert.equal(offResp.status, 200);
    assert.equal(offResp.json.ok, true);
    assert.equal(lunaRequests[0].uri, "luna://com.webos.service.tvpower/power/turnOffScreen");
    assert.deepEqual(lunaRequests[0].payload, { standbyMode: "active" });

    const onResp = await httpPostJson(svc.getPort(), "/api/webos/screen", { action: "on" });
    assert.equal(onResp.status, 200);
    assert.equal(onResp.json.ok, true);
    assert.equal(lunaRequests[1].uri, "luna://com.webos.service.tvpower/power/turnOnScreen");
  } finally {
    await new Promise((resolve) => svc.stop(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("audioMode.js calls webOS hardware screen off/on and keeps #000000 CSS overlay fallback", () => {
  const screenCalls = [];
  const cfg = {
    enableAudioOnlyMode: true,
    enableWebosHardwareScreenOff: true,
    audioModeShowClock: false,
    audioModeDropVideoQuality: false,
  };
  const win = new FakeEventTarget();
  win.webOSSystem = {};
  win.location = { hash: "#/watch?v=vid12345678" };
  win.__axotubeWebosScreen = {
    turnOff(cb) {
      screenCalls.push("off");
      if (cb) cb({ ok: false, error: new Error("firmware denied") });
    },
    turnOn(cb) {
      screenCalls.push("on");
      if (cb) cb({ ok: true });
    },
  };
  const doc = new FakeEventTarget();
  doc.body = new FakeElement("body");
  doc.createElement = (tag) => new FakeElement(tag);
  doc.getElementById = (id) => doc.body.children.find((c) => c.id === id) || null;

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    configRead: (k) => cfg[k],
    configChangeEmitter: new FakeEventTarget(),
    PlayerController: { on: () => () => {} },
    getCurrentPlayer: () => null,
    setInterval: () => 1,
    clearInterval: () => {},
  }));

  loadEsmIntoContext("mods/shared/featureDeps.js", ctx);
  loadEsmIntoContext("mods/features/audioMode/platform.js", ctx, []);
  loadEsmIntoContext("mods/features/audioMode/overlay.js", ctx, []);
  const mod = loadEsmIntoContext("mods/features/audioMode.js", ctx, [
    "AUDIO_MODE_OVERLAY_ID",
    "enterAudioMode",
    "exitAudioMode",
  ]);

  assert.equal(mod.enterAudioMode(), true);
  assert.deepEqual(screenCalls, ["off"]);
  const overlay = doc.getElementById(mod.AUDIO_MODE_OVERLAY_ID);
  assert.ok(overlay, "#000000 CSS overlay must remain mounted even if Luna denies screen off");
  assert.equal(overlay.style.background, "#000000");

  assert.equal(mod.exitAudioMode(), true);
  assert.deepEqual(screenCalls, ["off", "on"]);

  // When disabled in config, hardware screen off is skipped while CSS overlay still works
  cfg.enableWebosHardwareScreenOff = false;
  assert.equal(mod.enterAudioMode(), true);
  assert.deepEqual(screenCalls, ["off", "on"]);
  assert.equal(mod.exitAudioMode(), true);
});

test("webOS Quick-Access deep-link destinations work on cold launch (webos/index.js) and webOSRelaunch", () => {
  const cases = [
    [{ destination: "subscriptions" }, "#/subscriptions"],
    [{ destination: "music" }, "#/music"],
    [{ destination: "watchLater" }, "#/watch_later"],
    [{ destination: "search" }, "#/search"],
    [{ destination: "home" }, "#/"],
    [{ quickAccess: "subscriptions" }, "#/subscriptions"],
    [{ quickAccess: "music" }, "#/music"],
    [{ quickAccess: "watchLater" }, "#/watch_later"],
    [{ quickAccess: "search" }, "#/search"],
    [{ quickAccess: "home" }, "#/"],
  ];

  // Cold launch via webos/index.js
  const indexSrc = fs.readFileSync(path.join(ROOT, "webos/index.js"), "utf8");
  for (const [params, expectedHash] of cases) {
    const win = {
      launchParams: JSON.stringify(params),
      location: { href: "" },
      navigator: { userAgent: "Mozilla/5.0 (Web0S; Linux/SmartTV) Chrome/108.0.0.0" },
    };
    const ctx = injectRuntimeBuses(chrome47.createContext({ window: win }));
    vm.runInContext(indexSrc, ctx, { filename: "webos/index.js" });
    assert.ok(
      win.location.href.endsWith(expectedHash),
      "webos/index.js expected " + expectedHash + " for " + JSON.stringify(params) + ", got " + win.location.href,
    );
  }

  // Warm relaunch via mods/shared/webos.js + mods/platforms/webos/relaunch.js
  const win = { webOSSystem: {}, location: { href: "" } };
  const doc = new FakeEventTarget();
  const sharedCtx = injectRuntimeBuses(chrome47.createContext({ window: win, document: doc }));
  const sharedMod = loadEsmIntoContext("mods/shared/webos.js", sharedCtx, [
    "isWebOS",
    "hasLaunchTarget",
    "buildYouTubeLaunchUrl",
    "handleWebOSLaunch",
  ]);
  const relaunchCtx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    document: doc,
    debugLogsOn: () => false,
    isWebOS: sharedMod.isWebOS,
    hasLaunchTarget: sharedMod.hasLaunchTarget,
    handleWebOSLaunch: sharedMod.handleWebOSLaunch,
  }));
  const relaunchMod = loadEsmIntoContext("mods/platforms/webos/relaunch.js", relaunchCtx, [
    "initWebOSRelaunch",
    "destroyWebOSRelaunch",
  ]);

  assert.equal(relaunchMod.initWebOSRelaunch(), true);
  for (const [params, expectedHash] of cases) {
    assert.equal(sharedMod.hasLaunchTarget(params), true);
    win.location.href = "";
    doc.emit("webOSRelaunch", { detail: params }, true);
    assert.ok(
      win.location.href.endsWith(expectedHash),
      "webOSRelaunch expected " + expectedHash + " for " + JSON.stringify(params) + ", got " + win.location.href,
    );
  }
  relaunchMod.destroyWebOSRelaunch();
});

// ============================================================================
// 3. Android TV: Background Audio Playback
// ============================================================================

test("Android BackgroundAudioService.java, AndroidManifest.xml, and MainActivity.java implement minSdk 23 safe background audio", () => {
  const svcSrc = fs.readFileSync(
    path.join(ROOT, "android/app/src/main/java/org/axotube/tv/BackgroundAudioService.java"),
    "utf8",
  );
  assert.equal(svcSrc.indexOf("java.nio.file"), -1, "must not use java.nio.file (minSdk 23)");
  assert.match(svcSrc, /axotube_bg_audio/);
  assert.match(svcSrc, /AxoTube playing in background/);
  assert.match(svcSrc, /AUDIOFOCUS_GAIN/);
  assert.match(svcSrc, /ACTION_AUDIO_BECOMING_NOISY/);
  assert.match(svcSrc, /IMPORTANCE_LOW/);

  const manifestSrc = fs.readFileSync(
    path.join(ROOT, "android/app/src/main/AndroidManifest.xml"),
    "utf8",
  );
  assert.match(manifestSrc, /android\.permission\.FOREGROUND_SERVICE/);
  assert.match(manifestSrc, /android\.permission\.FOREGROUND_SERVICE_MEDIA_PLAYBACK/);
  assert.match(manifestSrc, /android:name="\.BackgroundAudioService"/);
  assert.match(manifestSrc, /android:exported="false"/);
  assert.match(manifestSrc, /android:foregroundServiceType="mediaPlayback"/);

  const mainSrc = fs.readFileSync(
    path.join(ROOT, "android/app/src/main/java/org/axotube/tv/MainActivity.java"),
    "utf8",
  );
  assert.match(mainSrc, /setBackgroundAudioEnabled\s*\(\s*boolean/);
  assert.match(mainSrc, /notifyPlaybackState\s*\(\s*boolean/);
  assert.match(mainSrc, /BackgroundAudioService\.setNoisyListener/);
  assert.match(mainSrc, /onPause\(\)/);
  assert.match(mainSrc, /onStop\(\)/);
  assert.match(mainSrc, /onResume\(\)/);
  assert.match(mainSrc, /startBackgroundAudioService\(\)/);
  assert.match(mainSrc, /stopBackgroundAudioService\(\)/);
});

test("mods/platforms/android/bridge.js wires setBackgroundAudioEnabled and notifyPlaybackState", () => {
  const calls = [];
  const win = {
    AndroidBridge: {
      setAutoPipOnLeave(v) {
        calls.push(["setAutoPipOnLeave", v]);
      },
      setBackgroundAudioEnabled(v) {
        calls.push(["setBackgroundAudioEnabled", v]);
      },
      notifyPlaybackState(playing, title) {
        calls.push(["notifyPlaybackState", playing, title]);
      },
      getHardwareCodecsJson() {
        return JSON.stringify({ av1: true, vp9: true, hevc: true, avc: true, hdr: {} });
      },
    },
  };
  const cfg = { enableAndroidSystemPip: true, enableAndroidBackgroundAudio: true };
  const emitter = new FakeEventTarget();
  let registeredHooks = null;

  const ctx = injectRuntimeBuses(chrome47.createContext({
    window: win,
    configRead: (k) => cfg[k],
    configChangeEmitter: emitter,
    registerHostHooks: (h) => {
      registeredHooks = Object.assign(registeredHooks || {}, h);
    },
  }));

  const mod = loadEsmIntoContext("mods/platforms/android/bridge.js", ctx, [
    "setBackgroundAudioEnabled",
    "notifyPlaybackState",
    "initAndroidBridge",
    "destroyAndroidBridge",
  ]);

  assert.equal(mod.initAndroidBridge(), true);
  assert.deepEqual(calls, [
    ["setAutoPipOnLeave", true],
    ["setBackgroundAudioEnabled", true],
  ]);

  assert.equal(mod.notifyPlaybackState(true, "Ambient Mix", win), true);
  assert.deepEqual(calls[calls.length - 1], ["notifyPlaybackState", true, "Ambient Mix"]);

  emitter.emit("configChange", { detail: { key: "enableAndroidBackgroundAudio", value: false } });
  assert.deepEqual(calls[calls.length - 1], ["setBackgroundAudioEnabled", false]);

  mod.destroyAndroidBridge();
});
