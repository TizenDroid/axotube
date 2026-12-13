const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");
const chrome47 = require("./support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..");

// ---------------------------------------------------------------------------
// 1. GitHub Workflows: purge-jsdelivr.yml, release.yml, ci.yml
// ---------------------------------------------------------------------------
test("workflows: purge-jsdelivr.yml covers release + workflow_dispatch and all GitHub + npm CDN assets", () => {
  const wfPath = path.join(ROOT, ".github", "workflows", "purge-jsdelivr.yml");
  assert.equal(fs.existsSync(wfPath), true, "purge-jsdelivr.yml must exist");
  const yml = fs.readFileSync(wfPath, "utf8");

  assert.match(yml, /^name:\s*Purge jsDelivr Cache\b/m);
  assert.match(yml, /release:\s*\n\s*types:\s*\[published\]/);
  assert.match(yml, /workflow_dispatch:/);
  assert.match(yml, /\btag:/);
  assert.match(yml, /\bpurge_npm:/);
  assert.match(yml, /\bpurge_gh:/);
  assert.match(yml, /PURGE_GH/);
  assert.match(yml, /permissions:\s*\n\s*contents:\s*read/);
  assert.match(yml, /concurrency:\s*\n\s*group:\s*purge-jsdelivr-\$\{\{\s*inputs\.tag \|\| github\.event\.release\.tag_name \|\| 'latest'\s*\}\}/);
  assert.match(yml, /cancel-in-progress:\s*false/);
  assert.match(yml, /uses:\s*actions\/checkout@v4/);
  assert.match(yml, /https:\/\/purge\.jsdelivr\.net\/\$\{path\}/);
  assert.match(yml, /GITHUB_STEP_SUMMARY/);

  // GitHub web config assets (both @${tag} and @main)
  assert.match(yml, /gh\/\$\{GITHUB_REPOSITORY\}@\$\{ref\}\/\$\{asset\}/);
  assert.match(yml, /for ref in "\$\{tag\}" "main"/);
  for (const asset of [
    "service/web/config.css",
    "service/web/config.js",
    "service/web/config-ui.json",
  ]) {
    assert.ok(yml.includes(asset), `purge-jsdelivr.yml missing GitHub asset: ${asset}`);
  }

  // npm bundle + chunk assets (both @${version} and @latest)
  assert.match(yml, /npm\/\$\{pkg\}@\$\{ver\}\/\$\{asset\}/);
  assert.match(yml, /for ver in "\$\{version\}" "latest"/);
  for (const asset of [
    "package.json",
    "dist/userScript.js",
    "dist/userScript.legacy.js",
    "dist/userScript.modern.js",
    "dist/early.js",
    "dist/service-core.js",
    "dist/service-core.json",
    "dist/chunks/settings.js",
    "dist/chunks/subtitles.js",
    "dist/chunks/modals.js",
    "dist/chunks/audio-mode.js",
    "dist/chunks/watch.js",
    "dist/chunks/no-translation.js",
  ]) {
    assert.ok(yml.includes(asset), `purge-jsdelivr.yml missing npm asset: ${asset}`);
  }
});

test("workflows: release.yml dispatches purge-jsdelivr.yml and ci.yml purges npm jsDelivr cache after publish", () => {
  const releaseYml = fs.readFileSync(path.join(ROOT, ".github", "workflows", "release.yml"), "utf8");
  const webosIdx = releaseYml.indexOf("Publish the webOS Homebrew feed");
  const purgeIdx = releaseYml.indexOf("Purge jsDelivr cache");
  assert.ok(webosIdx !== -1, "release.yml should have Publish the webOS Homebrew feed step");
  assert.ok(purgeIdx > webosIdx, "Purge jsDelivr cache must come after Publish the webOS Homebrew feed");
  assert.ok(
    releaseYml.includes('gh workflow run purge-jsdelivr.yml --ref main -f tag="$GITHUB_REF_NAME" -f purge_npm=true'),
    "release.yml must dispatch purge-jsdelivr.yml with tag and purge_npm=true"
  );

  const ciYml = fs.readFileSync(path.join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
  const publishIdx = ciYml.indexOf("npm publish --access public");
  const ciPurgeIdx = ciYml.indexOf("https://purge.jsdelivr.net/npm/${name}@${ver}/${asset}");
  assert.ok(publishIdx !== -1, "ci.yml should publish npm bundle");
  assert.ok(ciPurgeIdx > publishIdx, "ci.yml should purge npm jsDelivr URLs right after npm publish");
  assert.ok(ciYml.includes('for ver in "${version}" "latest"'), "ci.yml should purge both @version and @latest");
});

// ---------------------------------------------------------------------------
// 2. service/service.js FCast v4 wiring & command normalization
// ---------------------------------------------------------------------------
test("service/service.js: passes enableFcastReceiver: true, appVersion, and wires .on('command', ...)", () => {
  const svcSrc = fs.readFileSync(path.join(ROOT, "service", "service.js"), "utf8");
  assert.match(svcSrc, /enableFcastReceiver:\s*true/);
  assert.match(svcSrc, /appVersion:\s*SERVICE_VERSION/);
  assert.match(svcSrc, /fcastReceiverInstance\.on\("command",\s*handleFcastCommand\)/);
  assert.ok(!/\bonCommand\s*:/.test(svcSrc), "service.js must not rely on opts.onCommand");
  assert.ok(!svcSrc.includes("\u2014"), "service.js must not contain em-dashes");
});

test("service/service.js: extractYouTubeTarget and normalizeFcastCommand handle all FCast v4 commands", (t) => {
  const svcPath = path.join(ROOT, "service", "service.js");
  delete require.cache[require.resolve(svcPath)];
  const svc = require(svcPath);
  t.after(async () => {
    await new Promise((resolve) => svc.stop(resolve));
    delete require.cache[require.resolve(svcPath)];
  });

  // extractYouTubeTarget
  assert.deepEqual(
    svc.extractYouTubeTarget("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL12345"),
    { videoId: "dQw4w9WgXcQ", playlistId: "PL12345" }
  );
  assert.deepEqual(
    svc.extractYouTubeTarget("https://youtu.be/abcDEF12345?list=PL999"),
    { videoId: "abcDEF12345", playlistId: "PL999" }
  );
  assert.deepEqual(
    svc.extractYouTubeTarget("https://youtube.com/shorts/shortId_123"),
    { videoId: "shortId_123", playlistId: undefined }
  );
  assert.deepEqual(
    svc.extractYouTubeTarget("https://m.youtube.com/live/liveId-456"),
    { videoId: "liveId-456", playlistId: undefined }
  );
  assert.equal(svc.extractYouTubeTarget("http://192.168.1.50:8096/Items/1/Download.mp4"), null);
  assert.equal(svc.extractYouTubeTarget("javascript:alert(1)"), null);

  // normalizeFcastCommand: YouTube play
  assert.deepEqual(
    svc.normalizeFcastCommand({
      type: "play",
      payload: {
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL42",
        time: 45,
        speed: 1.25,
      },
    }),
    {
      action: "play",
      videoId: "dQw4w9WgXcQ",
      playlistId: "PL42",
      time: 45,
      speed: 1.25,
      source: "fcast",
    }
  );

  // normalizeFcastCommand: local LAN media play
  assert.deepEqual(
    svc.normalizeFcastCommand({
      type: "play",
      payload: {
        url: "http://192.168.1.25:8096/movie.mp4",
        container: "video/mp4",
        time: 120,
        speed: 1.5,
        metadata: { title: "Local Movie" },
      },
    }),
    {
      action: "fcastPlayMedia",
      url: "http://192.168.1.25:8096/movie.mp4",
      container: "video/mp4",
      time: 120,
      speed: 1.5,
      metadata: { title: "Local Movie" },
      source: "fcast",
    }
  );

  // normalizeFcastCommand: playback controls
  assert.deepEqual(svc.normalizeFcastCommand({ type: "pause", payload: {} }), {
    action: "fcastPause",
    source: "fcast",
  });
  assert.deepEqual(svc.normalizeFcastCommand({ type: "resume", payload: {} }), {
    action: "fcastResume",
    source: "fcast",
  });
  assert.deepEqual(svc.normalizeFcastCommand({ type: "stop", payload: {} }), {
    action: "fcastStop",
    source: "fcast",
  });
  assert.deepEqual(svc.normalizeFcastCommand({ type: "seek", payload: { time: 72.5 } }), {
    action: "fcastSeek",
    time: 72.5,
    source: "fcast",
  });
  assert.deepEqual(svc.normalizeFcastCommand({ type: "setVolume", payload: { volume: 0.6 } }), {
    action: "fcastSetVolume",
    volume: 0.6,
    source: "fcast",
  });
  assert.deepEqual(svc.normalizeFcastCommand({ type: "setSpeed", payload: { speed: 1.75 } }), {
    action: "fcastSetSpeed",
    speed: 1.75,
    source: "fcast",
  });

  // Ignored protocol events
  assert.equal(svc.normalizeFcastCommand({ type: "version", payload: { version: 4 } }), null);
  assert.equal(svc.normalizeFcastCommand({ type: "initial", payload: {} }), null);
  assert.equal(svc.normalizeFcastCommand({ type: "playbackError", payload: { message: "err" } }), null);
});

// ---------------------------------------------------------------------------
// 3. mods/features/localMediaOverlay.js (DOM mock)
// ---------------------------------------------------------------------------
function createFakeDom() {
  const keyListeners = [];
  const createdElements = [];

  function makeElement(tagName) {
    const listeners = {};
    const el = {
      tagName: String(tagName).toUpperCase(),
      id: "",
      style: {},
      textContent: "",
      children: [],
      parentNode: null,
      attributes: {},
      paused: false,
      ended: false,
      currentTime: 0,
      duration: 300,
      volume: 1,
      playbackRate: 1,
      autoplay: false,
      controls: false,
      src: "",
      pauseCalls: 0,
      playCalls: 0,
      loadCalls: 0,
      removedAttrs: [],
      appendChild(child) {
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = el.children.indexOf(child);
        if (idx !== -1) el.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      removeAttribute(name) {
        el.removedAttrs.push(name);
        delete el.attributes[name];
      },
      addEventListener(type, fn) {
        if (!listeners[type]) listeners[type] = [];
        listeners[type].push(fn);
      },
      emit(type, evt) {
        const arr = listeners[type] || [];
        for (const fn of arr) fn(evt || {});
      },
      pause() {
        el.pauseCalls += 1;
        el.paused = true;
      },
      play() {
        el.playCalls += 1;
        el.paused = false;
        return Promise.resolve();
      },
      load() {
        el.loadCalls += 1;
      },
    };
    createdElements.push(el);
    return el;
  }

  const body = makeElement("body");
  const ytVideo = makeElement("video");
  ytVideo.paused = false;

  const document = {
    body,
    documentElement: body,
    createElement: makeElement,
    querySelectorAll(sel) {
      if (sel === "video") return [ytVideo];
      return [];
    },
  };

  const window = {
    addEventListener(type, fn, capture) {
      if (type === "keydown") keyListeners.push({ fn, capture: !!capture });
    },
    removeEventListener(type, fn, capture) {
      if (type !== "keydown") return;
      for (let i = keyListeners.length - 1; i >= 0; i--) {
        if (keyListeners[i].fn === fn && keyListeners[i].capture === !!capture) {
          keyListeners.splice(i, 1);
        }
      }
    },
    dispatchKey(keyCode) {
      let prevented = false;
      let stopped = false;
      const evt = {
        keyCode,
        preventDefault() { prevented = true; },
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { stopped = true; },
      };
      for (const item of keyListeners.slice()) {
        item.fn(evt);
      }
      return { prevented, stopped };
    },
  };

  return { document, window, body, ytVideo, keyListeners, createdElements };
}

test("localMediaOverlay.js: zero DOM before open, validates URL, controls playback, handles keys, and cleans up", async (t) => {
  const dom = createFakeDom();
  const prevDoc = global.document;
  const prevWin = global.window;
  global.document = dom.document;
  global.window = dom.window;
  t.after(() => {
    global.document = prevDoc;
    global.window = prevWin;
  });

  const modUrl = pathToFileURL(path.join(ROOT, "mods", "features", "localMediaOverlay.js")).href;
  const overlay = await import(modUrl);

  // Zero DOM / zero listeners before playLocalMediaOverlay is called
  assert.equal(overlay.isLocalMediaOverlayActive(), false);
  assert.equal(dom.body.children.length, 0);
  assert.equal(dom.keyListeners.length, 0);

  // Rejects invalid schemes
  assert.equal(overlay.playLocalMediaOverlay({ url: "javascript:alert(1)" }), false);
  assert.equal(overlay.playLocalMediaOverlay({ url: "file:///etc/passwd" }), false);
  assert.equal(overlay.playLocalMediaOverlay({ url: "data:text/html,hi" }), false);
  assert.equal(overlay.playLocalMediaOverlay({ url: "" }), false);
  assert.equal(dom.body.children.length, 0);
  assert.equal(overlay.isLocalMediaOverlayActive(), false);

  // Opens on valid http/https URL
  const opened = overlay.playLocalMediaOverlay({
    url: "http://192.168.1.40:8096/media/sample.mp4",
    time: 35,
    speed: 1.5,
    metadata: { title: "Sample LAN Stream" },
  });
  assert.equal(opened, true);
  assert.equal(overlay.isLocalMediaOverlayActive(), true);
  assert.equal(dom.ytVideo.pauseCalls, 1, "underlying YouTube video must be paused");
  assert.equal(dom.body.children.length, 1);
  assert.equal(dom.keyListeners.length, 1);
  assert.equal(dom.keyListeners[0].capture, true, "keydown listener must be capture-phase");

  const root = dom.body.children[0];
  assert.equal(root.id, "axo-local-media-overlay");
  assert.equal(root.style.position, "fixed");
  assert.equal(root.style.zIndex, "2147483000");

  const video = root.children[0];
  assert.equal(video.tagName, "VIDEO");
  assert.equal(video.src, "http://192.168.1.40:8096/media/sample.mp4");
  assert.equal(video.playbackRate, 1.5);

  // Initial time applies on loadedmetadata
  video.emit("loadedmetadata");
  assert.equal(video.currentTime, 35);

  // Control actions via controlLocalMediaOverlay
  assert.equal(overlay.controlLocalMediaOverlay("fcastPause", {}), true);
  assert.equal(video.paused, true);
  assert.equal(overlay.controlLocalMediaOverlay("fcastResume", {}), true);
  assert.equal(video.paused, false);
  assert.equal(overlay.controlLocalMediaOverlay("fcastSeek", { time: 100 }), true);
  assert.equal(video.currentTime, 100);
  assert.equal(overlay.controlLocalMediaOverlay("fcastSetVolume", { volume: 0.4 }), true);
  assert.equal(video.volume, 0.4);
  assert.equal(overlay.controlLocalMediaOverlay("fcastSetSpeed", { speed: 5.0 }), true);
  assert.equal(video.playbackRate, 4.0, "speed must clamp to 4.0");
  assert.equal(overlay.controlLocalMediaOverlay("fcastSetSpeed", { speed: 0.1 }), true);
  assert.equal(video.playbackRate, 0.25, "speed must clamp to 0.25");

  // Remote key handling: OK toggles pause, Right seeks +10s, Left seeks -10s, Back closes
  const okEvt = dom.window.dispatchKey(13);
  assert.equal(okEvt.prevented, true);
  assert.equal(video.paused, true);

  dom.window.dispatchKey(32);
  assert.equal(video.paused, false);

  dom.window.dispatchKey(39);
  assert.equal(video.currentTime, 110);

  dom.window.dispatchKey(37);
  assert.equal(video.currentTime, 100);

  // Back key (webOS 461) closes and cleans up <video> + listeners
  const backEvt = dom.window.dispatchKey(461);
  assert.equal(backEvt.prevented, true);
  assert.equal(overlay.isLocalMediaOverlayActive(), false);
  assert.equal(dom.body.children.length, 0);
  assert.equal(dom.keyListeners.length, 0);
  assert.equal(video.src, "");
  assert.ok(video.removedAttrs.includes("src"));
  assert.equal(video.loadCalls, 1);
});

// ---------------------------------------------------------------------------
// 4. mods/features/webConfig.js FCast command handling
// ---------------------------------------------------------------------------
function loadWebConfigHarness({ overlayActive = false, commands = [], watchHash = "#/watch?v=abc123" } = {}) {
  const source = fs
    .readFileSync(path.join(ROOT, "mods", "features", "webConfig.js"), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);

  const calls = {
    playOverlay: [],
    controlOverlay: [],
    seekTo: [],
    acks: [],
    historyBack: 0,
  };

  let isOverlay = overlayActive;
  const ytVideo = {
    paused: false,
    currentTime: 10,
    duration: 200,
    volume: 1,
    playbackRate: 1,
    pauseCalls: 0,
    playCalls: 0,
    pause() {
      this.pauseCalls += 1;
      this.paused = true;
    },
    play() {
      this.playCalls += 1;
      this.paused = false;
      return Promise.resolve();
    },
  };

  let cmdIndex = 0;
  const locationObj = { hash: watchHash };
  const windowObj = {
    location: locationObj,
    history: {
      length: 2,
      back() {
        calls.historyBack += 1;
      },
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const context = chrome47.createContext({
    window: windowObj,
    location: locationObj,
    document: {
      querySelector(sel) {
        if (sel === ".html5-video-player") {
          return {
            querySelector(inner) {
              return inner === "video" ? ytVideo : null;
            },
          };
        }
        if (sel === "video") return ytVideo;
        return null;
      },
    },
    getServiceUrl: () => "http://127.0.0.1:8090",
    nativeHost: () => null,
    isWebOS: () => false,
    t: (k) => k,
    configRead: () => undefined,
    configWrite: () => true,
    configSnapshot: () => ({}),
    nativeJSONStringify: (v) => JSON.stringify(v),
    configChangeEmitter: null,
    hasNativeResolver: () => true,
    dispatchNativeCommandWhenReady: () => Promise.resolve(true),
    showToast: () => {},
    setPairingInfo: () => {},
    pairingInfoAge: () => 0,
    getCurrentTime: () => ytVideo.currentTime,
    getDuration: () => ytVideo.duration,
    seekTo: (target, opts) => {
      calls.seekTo.push({ target, hasVideo: !!(opts && opts.video) });
      if (opts && opts.video) opts.video.currentTime = target;
      return true;
    },
    scheduleTimeout: () => () => {},
    playLocalMediaOverlay: (cmd) => {
      calls.playOverlay.push(cmd);
      isOverlay = true;
      return true;
    },
    controlLocalMediaOverlay: (action, cmd) => {
      calls.controlOverlay.push({ action, cmd });
      if (action === "fcastStop") isOverlay = false;
      return true;
    },
    isLocalMediaOverlayActive: () => isOverlay,
    fetchWithTimeout: (url, opts) => {
      if (url.endsWith("/api/command")) {
        const next = commands[cmdIndex++] || { id: null, command: null };
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(next) });
      }
      if (url.endsWith("/api/command/ack")) {
        const parsed = JSON.parse(opts.body);
        calls.acks.push(parsed.id);
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
    },
  });

  vm.runInContext(source, context, { filename: "webConfig.js" });
  return { context, calls, ytVideo, locationObj };
}

test("webConfig.js: handles fcastPlayMedia and delegates fcast controls to localMediaOverlay when active", async () => {
  const commands = [
    { id: 1, command: { action: "fcastPlayMedia", url: "http://192.168.1.5/v.mp4", time: 5, speed: 1 } },
    { id: 2, command: { action: "fcastPause" } },
    { id: 3, command: { action: "fcastResume" } },
    { id: 4, command: { action: "fcastSeek", time: 42 } },
    { id: 5, command: { action: "fcastSetVolume", volume: 0.7 } },
    { id: 6, command: { action: "fcastSetSpeed", speed: 1.5 } },
    { id: 7, command: { action: "fcastStop" } },
  ];
  const { context, calls } = loadWebConfigHarness({ overlayActive: false, commands });

  for (let i = 0; i < commands.length; i++) {
    context.consumeCommand();
    await new Promise((r) => setTimeout(r, 5));
  }

  assert.equal(calls.playOverlay.length, 1);
  assert.equal(calls.playOverlay[0].url, "http://192.168.1.5/v.mp4");
  assert.deepEqual(
    calls.controlOverlay.map((c) => c.action),
    ["fcastPause", "fcastResume", "fcastSeek", "fcastSetVolume", "fcastSetSpeed", "fcastStop"]
  );
  assert.deepEqual(calls.acks, [1, 2, 3, 4, 5, 6, 7]);
});

test("webConfig.js: applies fcast controls directly to active YouTube video when overlay is inactive", async () => {
  const commands = [
    { id: 10, command: { action: "fcastPause" } },
    { id: 11, command: { action: "fcastResume" } },
    { id: 12, command: { action: "fcastSeek", time: 88 } },
    { id: 13, command: { action: "fcastSetVolume", volume: 0.35 } },
    { id: 14, command: { action: "fcastSetSpeed", speed: 2.0 } },
    { id: 15, command: { action: "fcastStop" } },
  ];
  const { context, calls, ytVideo } = loadWebConfigHarness({ overlayActive: false, commands });

  for (let i = 0; i < commands.length; i++) {
    context.consumeCommand();
    await new Promise((r) => setTimeout(r, 5));
  }

  assert.equal(calls.controlOverlay.length, 0);
  assert.equal(ytVideo.pauseCalls, 2, "pause + stop should both pause video");
  assert.equal(ytVideo.playCalls, 1, "resume should play video");
  assert.deepEqual(calls.seekTo, [{ target: 88, hasVideo: true }]);
  assert.equal(ytVideo.volume, 0.35);
  assert.equal(ytVideo.playbackRate, 2.0);
  assert.equal(calls.historyBack, 1, "stop on watch page should navigate back");
  assert.deepEqual(calls.acks, [10, 11, 12, 13, 14, 15]);
});
