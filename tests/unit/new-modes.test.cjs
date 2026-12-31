const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
// Runs the real experimentalResolution.js and onePressMode.js in a vm context
// with stubbed globals, and checks what they actually do.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");

function load(file, ctx) {
  const strip = (rel) =>
    fs
      .readFileSync(path.join(ROOT, rel), "utf8")
      .replace(BLANK_IMPORT, blank)
      .replace(BLANK_EXPORT_LIST, blank)
      .replace(BLANK_EXPORT, blank);
  let extra = "";
  if (file.includes("experimentalResolution")) {
    extra = strip("mods/shared/earlyConfig.js") + "\n" + strip("mods/features/experimentalResolutionEarly.js") + "\n";
  } else if (file.includes("codecPreference")) {
    extra = strip("mods/shared/earlyConfig.js") + "\n" + strip("mods/features/codecPreferenceEarly.js") + "\n";
  }
  const src = strip(file);
  const rs = fs.readFileSync(path.join(ROOT, "mods/core/runtimeState.js"), "utf8").replace(/^export\s+\{[\s\S]*?\};?\s*$/gm, "").replace(/^export\s+(?=(?:var|function)\b)/gm, "");
  const initCall = file.includes("experimentalResolution") ? "\n;initExperimentalResolution();" : file.includes("codecPreference") ? "\n;initCodecPreference();" : file.includes("userAgentSpoofing") ? "\n;initUserAgentSpoofing();" : "";
  vm.runInContext(rs + "\n;exposeDebugHandle(window);\n" + extra + src + initCall, ctx, { filename: file });
}

function makeWindow(extra = {}) {
  const listeners = {};
  return Object.assign(
    {
      addEventListener(type, fn, capture) {
        (listeners[type] = listeners[type] || []).push({ fn, capture });
      },
      location: { hash: "#/watch?v=abc123", reload() {} },
      matchMedia: () => ({ matches: false }),
      listeners,
    },
    extra,
  );
}

function keyEvent(keyCode) {
  const ev = {
    keyCode,
    prevented: false,
    stoppedImmediate: false,
    preventDefault() {
      this.prevented = true;
    },
    stopPropagation() {},
    stopImmediatePropagation() {
      this.stoppedImmediate = true;
    },
  };
  return ev;
}

test("experimental: 2160p/1440p report a larger container and sane codec params pass", () => {
  const nativeCalls = [];
  const win = makeWindow();
  const MediaSource = {
    isTypeSupported(type) {
      nativeCalls.push(type);
      return true;
    },
  };
  const cfg = { enableExperimentalResolution: true, experimentalMaxResolution: "2160p" };
  win.MediaSource = MediaSource; // in a browser window.MediaSource is MediaSource
  const ctx = chrome47.createContext({
    nativeHost: () => null,
    window: win,
    MediaSource,
    console,
    location: win.location,
    configRead: (k) => cfg[k],
    configChangeEmitter: { addEventListener() {} },
  });
  ctx.window = win;
  load("mods/features/experimentalResolution.js", ctx);

  assert.equal(win.h5vcc.system.getVideoContainerSizeOverride(), "3840x2160");
  cfg.experimentalMaxResolution = "1440p";
  assert.equal(win.h5vcc.system.getVideoContainerSizeOverride(), "2560x1440");

  const ok = MediaSource.isTypeSupported(
    'video/webm; codecs="vp09.00.40.08"; width=2560; height=1440; framerate=60',
  );
  assert.equal(ok, true);
  // Sane params are stripped before the native check, which sees only codecs.
  assert.equal(nativeCalls.at(-1), 'video/webm; codecs="vp09.00.40.08"');
});

test("experimental: absurd params and HDR codecs on an SDR display are rejected", () => {
  const win = makeWindow();
  const MediaSource = { isTypeSupported: () => true };
  win.MediaSource = MediaSource;
  const cfg = { enableExperimentalResolution: true, experimentalMaxResolution: "1440p" };
  const ctx = chrome47.createContext({
    window: win,
    MediaSource,
    console,
    location: win.location,
    configRead: (k) => cfg[k],
    configChangeEmitter: { addEventListener() {} },
  });
  ctx.window = win;
  load("mods/features/experimentalResolution.js", ctx);

  assert.equal(MediaSource.isTypeSupported('video/webm; codecs="vp9"; framerate=9999'), false);
  assert.equal(
    MediaSource.isTypeSupported('video/webm; codecs="vp09.02.10.10.01.09.16.09.00"'),
    false,
  );
});

test("experimental: disabled leaves the platform untouched", () => {
  const win = makeWindow();
  const native = () => true;
  const MediaSource = { isTypeSupported: native };
  win.MediaSource = MediaSource;
  const cfg = { enableExperimentalResolution: false };
  const ctx = chrome47.createContext({
    window: win,
    MediaSource,
    console,
    location: win.location,
    configRead: (k) => cfg[k],
    configChangeEmitter: { addEventListener() {} },
  });
  ctx.window = win;
  load("mods/features/experimentalResolution.js", ctx);

  assert.equal(MediaSource.isTypeSupported, native);
  assert.equal(win.h5vcc, undefined);
});

function loadCodecPreference(preference) {
  const win = makeWindow();
  const calls = [];
  const MediaSource = {
    isTypeSupported(type) {
      calls.push(type);
      return true;
    },
  };
  win.MediaSource = MediaSource;
  const ctx = chrome47.createContext({
    window: win,
    MediaSource,
    console,
    location: win.location,
    configRead: (k) => (k === "videoPreferredCodec" ? preference : undefined),
    configChangeEmitter: { addEventListener() {} },
  });
  ctx.window = win;
  load("mods/features/codecPreference.js", ctx);
  return { check: (t) => MediaSource.isTypeSupported(t), calls };
}

test("codec preference: the chosen family passes and the others are refused", () => {
  const avc = loadCodecPreference("avc1");
  assert.equal(avc.check('video/mp4; codecs="avc1.640028"'), true);
  assert.equal(avc.check('video/webm; codecs="vp09.00.40.08"'), false);
  assert.equal(avc.check('video/mp4; codecs="av01.0.08M.08"'), false);
  // Audio-only types are not codecs of the video family and pass through.
  assert.equal(avc.check('audio/mp4; codecs="mp4a.40.2"'), true);

  const vp9 = loadCodecPreference("vp9");
  assert.equal(vp9.check('video/webm; codecs="vp09.00.40.08"'), true);
  assert.equal(vp9.check('video/mp4; codecs="avc1.640028"'), false);
});

test("codec preference: any changes nothing", () => {
  const any = loadCodecPreference("any");
  assert.equal(any.check('video/mp4; codecs="avc1.640028"'), true);
  assert.equal(any.check('video/webm; codecs="vp09.00.40.08"'), true);
});

test("user agent: the webview gets the Samsung TV string once", () => {
  const win = makeWindow({ navigator: { userAgent: "Mozilla/5.0 (Linux) Chrome/56" } });
  const applied = [];
  let reloads = 0;
  const session = new Map();
  win.tizen = { websetting: { setUserAgentString: (ua) => applied.push(ua) } };
  win.location.reload = () => reloads++;
  const ctx = chrome47.createContext({
    window: win,
    navigator: win.navigator,
    // The module imports the verbose-log gate; the test has no log window, so logs stay off.
    debugLogsOn: () => false,
    sessionStorage: {
      getItem: (k) => (session.has(k) ? session.get(k) : null),
      setItem: (k, v) => session.set(k, String(v)),
    },
    location: win.location,
    console,
  });
  ctx.window = win;
  ctx.configRead = () => "auto";
  load("mods/features/userAgentSpoofing.js", ctx);
  assert.deepEqual(applied, [
    "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.3 (KHTML, like Gecko) SamsungBrowser/2.1 TV Safari/537.3",
  ]);
  assert.equal(reloads, 1, "one reload so the page picks the agent up");
});

const TV_AGENT = "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.3 (KHTML, like Gecko) SamsungBrowser/2.1 TV Safari/537.3";

function runSpoofer({ navigatorUA, session = new Map(), profile = "auto" }) {
  const win = makeWindow({ navigator: { userAgent: navigatorUA } });
  const applied = [];
  let reloads = 0;
  win.tizen = { websetting: { setUserAgentString: (ua) => applied.push(ua) } };
  win.location.reload = () => reloads++;
  const ctx = chrome47.createContext({
    window: win,
    navigator: win.navigator,
    // The module imports the verbose-log gate; the test has no log window, so logs stay off.
    debugLogsOn: () => false,
    sessionStorage: {
      getItem: (k) => (session.has(k) ? session.get(k) : null),
      setItem: (k, v) => session.set(k, String(v)),
    },
    location: win.location,
    console: { log() {}, warn() {} },
  });
  ctx.window = win;
  ctx.configRead = () => profile;
  load("mods/features/userAgentSpoofing.js", ctx);
  return { applied, reloads, status: win.__AXOTUBE__ && win.__AXOTUBE__.userAgent && win.__AXOTUBE__.userAgent.status };
}

test("user agent: the exact agreed string is verified with no set and no reload", () => {
  const r = runSpoofer({ navigatorUA: TV_AGENT });
  assert.equal(r.applied.length, 0);
  assert.equal(r.reloads, 0);
  assert.equal(r.status, "applied");
});

test("user agent: a native string that only shares the marker is not trusted; the agreed string is set", () => {
  // A native Tizen agent can contain "SamsungBrowser/2.1" without being the agreed string.
  const r = runSpoofer({
    navigatorUA: "Mozilla/5.0 (SMART-TV; Linux; Tizen 4.0.0.2) SamsungBrowser/2.1 Chrome/56.0.2924.0 TV Safari/537.36",
  });
  assert.deepEqual(r.applied, [TV_AGENT]);
  assert.equal(r.reloads, 1);
});

test("user agent: if the platform still reports another string after the reload, no second reload", () => {
  const session = new Map();
  const native = "Mozilla/5.0 (SMART-TV; Linux; Tizen 4.0.0.2) SamsungBrowser/2.1 Chrome/56.0.2924.0 TV Safari/537.36";
  // First page: the agent is set and the page reloads once.
  const first = runSpoofer({ navigatorUA: native, session });
  assert.equal(first.reloads, 1);
  // The reloaded page still reports the native string: reported as not applied, no further reload.
  const second = runSpoofer({ navigatorUA: native, session });
  assert.equal(second.reloads, 0);
  assert.equal(second.status, "not-applied");
});

test("user agent: an unavailable setter is reported, not silently ignored", () => {
  // A Tizen device (window.tizen exists) whose websetting API is missing.
  const win = makeWindow({ navigator: { userAgent: "Mozilla/5.0 (Linux) Chrome/56" }, tizen: {} });
  const ctx = chrome47.createContext({
    window: win,
    navigator: win.navigator,
    // The module imports the verbose-log gate; the test has no log window, so logs stay off.
    debugLogsOn: () => false,
    sessionStorage: { getItem: () => null, setItem() {} },
    location: win.location,
    console: { log() {}, warn() {} },
  });
  ctx.window = win;
  ctx.configRead = () => "auto";
  load("mods/features/userAgentSpoofing.js", ctx);
  assert.equal(win.__AXOTUBE__.userAgent.status, "unavailable");
});


test("user agent: the android profile sends the phone agent, reloading once", () => {
  const win = makeWindow({ navigator: { userAgent: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) SamsungBrowser/2.1 TV Safari/537.3" } });
  const applied = [];
  let reloads = 0;
  const session = new Map();
  win.tizen = { websetting: { setUserAgentString: (ua) => applied.push(ua) } };
  win.location.reload = () => reloads++;
  const ctx = chrome47.createContext({
    window: win,
    navigator: win.navigator,
    // The module imports the verbose-log gate; the test has no log window, so logs stay off.
    debugLogsOn: () => false,
    sessionStorage: {
      getItem: (k) => (session.has(k) ? session.get(k) : null),
      setItem: (k, v) => session.set(k, String(v)),
    },
    location: win.location,
    console,
    configRead: () => "android",
  });
  ctx.window = win;
  load("mods/features/userAgentSpoofing.js", ctx);
  assert.equal(applied.length, 1);
  assert.ok(applied[0].includes("Android 13"), "the phone agent is sent");
  assert.ok(!applied[0].includes("SamsungBrowser"), "not the TV agent");
  assert.equal(reloads, 1);
});
