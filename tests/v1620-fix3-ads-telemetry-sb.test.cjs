const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("./support/chrome47.cjs");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");
const { injectRuntimeBuses } = require("./support/runtime-buses.cjs");
const { loadBundle } = require("./helpers/adblockBundle.cjs");

const ROOT = path.resolve(__dirname, "..");
const stripMod = (rel) =>
  fs
    .readFileSync(path.join(ROOT, rel), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);

function makeMiniDom() {
  const byId = new Map();
  const children = [];
  const body = {
    children,
    appendChild(el) {
      el.parentNode = body;
      children.push(el);
      if (el.id) byId.set(el.id, el);
      return el;
    },
    removeChild(el) {
      const idx = children.indexOf(el);
      if (idx !== -1) children.splice(idx, 1);
      if (el.id && byId.get(el.id) === el) byId.delete(el.id);
      el.parentNode = null;
      return el;
    },
  };
  const doc = {
    readyState: "complete",
    body,
    documentElement: body,
    head: {
      appendChild(el) {
        el.parentNode = doc.head;
        if (el.id) byId.set(el.id, el);
        return el;
      },
      removeChild(el) {
        if (el.id && byId.get(el.id) === el) byId.delete(el.id);
        el.parentNode = null;
        return el;
      },
    },
    createElement(tag) {
      const attrs = {};
      let idVal = "";
      const el = {
        tagName: String(tag || "div").toUpperCase(),
        style: {},
        textContent: "",
        parentNode: null,
        attrs,
        get id() {
          return idVal;
        },
        set id(v) {
          if (idVal && byId.get(idVal) === el) byId.delete(idVal);
          idVal = String(v || "");
          if (idVal && el.parentNode) byId.set(idVal, el);
        },
        setAttribute(k, v) {
          attrs[k] = String(v);
        },
        getAttribute(k) {
          return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
        },
      };
      return el;
    },
    getElementById(id) {
      return byId.get(id) || null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return doc;
}

class SimpleEvents {
  constructor() {
    this.handlers = new Map();
  }
  addEventListener(type, fn) {
    if (!fn) return;
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    const set = this.handlers.get(type);
    if (set) set.delete(fn);
  }
  emit(type, payload = {}) {
    for (const fn of Array.from(this.handlers.get(type) || [])) {
      fn(Object.assign({ type }, payload));
    }
  }
}

function loadSponsorBlockEnv(opts = {}) {
  const doc = makeMiniDom();
  const win = new SimpleEvents();
  win.location = { hash: opts.hash || "#/watch?v=fullvid1" };
  const video = new SimpleEvents();
  video.currentTime = 5;
  video.duration = 600;
  video.paused = false;
  video.seeking = false;

  const config = Object.assign(
    {
      enableSponsorBlock: true,
      enableSponsorBlockFullBadge: true,
      enableSponsorBlockBar: true,
      enableSponsorBlockToasts: true,
      enableSponsorBlockUndoSkip: true,
      enableSponsorBlockSponsor: true,
      sponsorBlockManualSkips: [],
    },
    opts.config || {},
  );
  const configEmitter = new SimpleEvents();
  const entries = opts.entries || [];

  const source = [
    stripMod("mods/shared/ytSelectors.js"),
    stripMod("mods/features/sponsorblock/fetcher.js"),
    stripMod("mods/features/sponsorblock/skipper.js"),
    stripMod("mods/features/sponsorblock/hud.js"),
    stripMod("mods/shared/styleManager.js"),
    stripMod("mods/features/sponsorblock/controller.js"),
    stripMod("mods/core/runtimeState.js"),
    stripMod("mods/features/sponsorblock.js"),
  ].join("\n");

  const ctx = injectRuntimeBuses(
    chrome47.createContext({
      document: doc,
      window: win,
      location: win.location,
      configChangeEmitter: configEmitter,
      configRead: (key) => config[key],
      showToast: () => {},
      t: (key) => key,
      getCurrentVideo: () => video,
      watchVideo: () => () => {},
      getJSON: () => ({
        promise: Promise.resolve(entries),
        abort() {},
      }),
      createBoundedCache: () => {
        const map = new Map();
        return {
          get: (k) => map.get(k),
          has: (k) => map.has(k),
          set: (k, v) => {
            map.set(k, v);
            return v;
          },
          delete: (k) => map.delete(k),
          clear: () => map.clear(),
        };
      },
      setTimeout: () => 1,
      clearTimeout: () => {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
      Date,
      console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    }),
  );

  vm.runInContext(
    source +
      "\n;this.SponsorBlockHandler = SponsorBlockHandler;" +
      "\n;this.syncFullSponsorBadge = syncFullSponsorBadge;" +
      "\n;this.mountFullSponsorBadge = mountFullSponsorBadge;" +
      "\n;this.unmountFullSponsorBadge = unmountFullSponsorBadge;" +
      "\n;initSponsorBlock();",
    ctx,
    { filename: "mods/features/sponsorblock.js" },
  );

  return {
    ctx,
    doc,
    win,
    video,
    config,
    setConfig(key, value) {
      config[key] = value;
      configEmitter.emit("configChange", { detail: { key, value } });
    },
    navigate(hash) {
      win.location.hash = hash;
      win.emit("hashchange");
    },
  };
}

// 1. enableYouThereRenderer polarity
test("enableYouThereRenderer ON strips youThereRenderer and OFF preserves it", () => {
  const makeResp = () => ({
    messages: [{ youThereRenderer: { configData: {} } }, { otherMessage: { id: 2 } }],
  });

  const onBundle = loadBundle({ enableAdBlock: true, enableYouThereRenderer: true });
  const rOn = makeResp();
  onBundle.filters[0](rOn);
  assert.equal(rOn.messages.length, 1);
  assert.equal(Boolean(rOn.messages[0].otherMessage), true);

  const offBundle = loadBundle({ enableAdBlock: true, enableYouThereRenderer: false });
  const rOff = makeResp();
  offBundle.filters[0](rOff);
  assert.equal(rOff.messages.length, 2);
  assert.equal(Boolean(rOff.messages[0].youThereRenderer), true);
});

// 2. enableSponsorBlockFullBadge HUD & controller lifecycle
test("enableSponsorBlockFullBadge mounts on full-sponsor watch video and unmounts on toggle OFF or leave", async () => {
  const entries = [
    {
      UUID: "full-sponsor-uuid",
      category: "sponsor",
      segment: [0, 0],
      actionType: "full",
      votes: 10,
      videoDuration: 600,
    },
  ];
  const env = loadSponsorBlockEnv({ entries });
  await new Promise((r) => setImmediate(r));

  const badge = env.doc.getElementById("axo-sb-full-badge");
  assert.ok(badge, "#axo-sb-full-badge must mount when hasFullSponsor is true and setting is ON");
  assert.equal(badge.textContent, "Sponsored Video");
  assert.equal(badge.style.position, "fixed");
  assert.equal(badge.style.pointerEvents, "none");

  // Toggle enableSponsorBlockFullBadge OFF dynamically
  env.setConfig("enableSponsorBlockFullBadge", false);
  assert.equal(env.doc.getElementById("axo-sb-full-badge"), null, "badge unmounts when toggled OFF");

  // Toggle enableSponsorBlockFullBadge back ON dynamically
  env.setConfig("enableSponsorBlockFullBadge", true);
  assert.ok(env.doc.getElementById("axo-sb-full-badge"), "badge remounts when toggled back ON");

  // Toggle enableSponsorBlock OFF dynamically
  env.setConfig("enableSponsorBlock", false);
  assert.equal(env.doc.getElementById("axo-sb-full-badge"), null, "badge unmounts when SponsorBlock toggled OFF");

  // Re-enable SponsorBlock, then navigate away from watch page
  env.setConfig("enableSponsorBlock", true);
  await new Promise((r) => setImmediate(r));
  assert.ok(env.doc.getElementById("axo-sb-full-badge"), "badge mounts again when SponsorBlock re-enabled");

  env.navigate("#/browse");
  assert.equal(env.doc.getElementById("axo-sb-full-badge"), null, "badge unmounts on video leave");
});

test("syncFullSponsorBadge never mounts on Home page or when hasFullSponsor is false", () => {
  const env = loadSponsorBlockEnv({ hash: "#/?v=preview12345", entries: [] });
  assert.equal(
    env.ctx.syncFullSponsorBadge(true, env.doc, { window: env.win }),
    null,
    "must not mount on Home preview",
  );
  assert.equal(env.doc.getElementById("axo-sb-full-badge"), null);

  env.navigate("#/watch?v=normalvid");
  assert.equal(
    env.ctx.syncFullSponsorBadge(false, env.doc, { window: env.win }),
    null,
    "must not mount when hasFullSponsor is false",
  );
  assert.equal(env.doc.getElementById("axo-sb-full-badge"), null);
});

// 3. blockAdTelemetry decoupling & /api/stats/ads
test("AD_TELEMETRY_PATHS includes /api/stats/ads and blockAdTelemetry works when enableAdBlock is false", () => {
  const calls = [];
  function FakeXHR() {}
  FakeXHR.prototype.open = function (method, url) {
    calls.push(["xhr", method, url]);
  };
  const win = {
    XMLHttpRequest: FakeXHR,
    fetch: (input) => {
      calls.push(["fetch", input]);
      return Promise.resolve("ok");
    },
    navigator: {
      sendBeacon: (url) => {
        calls.push(["beacon", url]);
        return true;
      },
    },
  };

  const { ctx } = loadBundle({ enableAdBlock: false, blockAdTelemetry: true });
  assert.ok(ctx.AD_TELEMETRY_PATHS.indexOf("/api/stats/ads") !== -1);
  assert.equal(ctx.shouldBlockRequestUrl("https://www.youtube.com/api/stats/ads?audit=1", { ads: true }), true);
  assert.equal(ctx.shouldBlockRequestUrl("https://www.youtube.com/api/stats/watchtime?audit=1", { ads: true }), false);

  ctx.installTelemetryHooks(win);
  new win.XMLHttpRequest().open("POST", "https://www.youtube.com/api/stats/ads?audit=1", true);
  win.fetch("https://www.youtube.com/api/stats/ads?audit=2");
  win.fetch("https://www.youtube.com/pagead/interaction/?audit=3");
  assert.equal(win.navigator.sendBeacon("https://www.youtube.com/pagead/beacon?audit=4"), true);

  assert.deepEqual(calls[0], ["xhr", "GET", "data:application/json,{}"]);
  assert.deepEqual(calls[1], ["fetch", "data:application/json,{}"]);
  assert.deepEqual(calls[2], ["fetch", "data:application/json,{}"]);
  assert.equal(calls.length, 3, "beacon was blocked and did not reach underlying sendBeacon");

  // When blockAdTelemetry is false, ad telemetry passes even if enableAdBlock is true
  const passCalls = [];
  function FakeXHR2() {}
  FakeXHR2.prototype.open = function (method, url) {
    passCalls.push(url);
  };
  const win2 = { XMLHttpRequest: FakeXHR2, fetch: (u) => passCalls.push(u) };
  const offBundle = loadBundle({ enableAdBlock: true, blockAdTelemetry: false });
  offBundle.ctx.installTelemetryHooks(win2);
  new win2.XMLHttpRequest().open("GET", "https://www.youtube.com/api/stats/ads?a=1", true);
  win2.fetch("https://www.youtube.com/pagead/x");
  assert.deepEqual(passCalls, [
    "https://www.youtube.com/api/stats/ads?a=1",
    "https://www.youtube.com/pagead/x",
  ]);
});

// 4. blockPlayerAdTracking decoupling (both adblock.js filter and ads/player.js response visitor)
test("blockPlayerAdTracking strips attestation and adBreakHeartbeatParams even when enableAdBlock is false", () => {
  const makePayload = () => ({
    attestation: { challenge: "abc" },
    adBreakHeartbeatParams: "hb123",
    streamingData: { formats: [] },
    playerResponse: {
      attestation: { challenge: "nested" },
      adBreakHeartbeatParams: "hb456",
      videoDetails: { videoId: "dQw4w9WgXcQ" },
    },
  });

  // Path A: adblock.js filterYoutubeResponse
  const bundle = loadBundle({ enableAdBlock: false, blockPlayerAdTracking: true });
  const r = makePayload();
  bundle.filters[0](r, JSON.stringify(r));
  assert.equal("attestation" in r, false);
  assert.equal("adBreakHeartbeatParams" in r, false);
  assert.equal("attestation" in r.playerResponse, false);
  assert.equal("adBreakHeartbeatParams" in r.playerResponse, false);
  assert.equal(r.playerResponse.videoDetails.videoId, "dQw4w9WgXcQ");

  // Path B: ads/player.js registered response visitor inside responsePipeline.js
  const settings = { enableAdBlock: false, blockPlayerAdTracking: true };
  const ctx = chrome47.createContext({
    console: { log() {}, warn() {}, error() {} },
    window: {},
    setTimeout: () => 1,
    configRead: (key) => settings[key],
  });
  const json = vm.runInContext("JSON", ctx);
  ctx.window.JSON = json;
  const nativeStringify = json.stringify;
  for (const rel of [
    "mods/shared/responsePipeline.js",
    "mods/features/ads/rules.js",
    "mods/features/ads/stats.js",
    "mods/features/ads/player.js",
  ]) {
    vm.runInContext(stripMod(rel), ctx, { filename: rel });
  }
  vm.runInContext("initPlayerTrackingVisitor(); installResponsePipeline([]);", ctx);

  const parsedOn = json.parse(nativeStringify(makePayload()));
  assert.equal("attestation" in parsedOn, false);
  assert.equal("adBreakHeartbeatParams" in parsedOn, false);
  assert.equal("attestation" in parsedOn.playerResponse, false);
  assert.equal("adBreakHeartbeatParams" in parsedOn.playerResponse, false);

  // Toggling blockPlayerAdTracking OFF preserves both even when enableAdBlock is true
  settings.enableAdBlock = true;
  settings.blockPlayerAdTracking = false;
  const parsedOff = json.parse(nativeStringify(makePayload()));
  assert.equal("attestation" in parsedOff, true);
  assert.equal("adBreakHeartbeatParams" in parsedOff, true);
  assert.equal("attestation" in parsedOff.playerResponse, true);
  assert.equal("adBreakHeartbeatParams" in parsedOff.playerResponse, true);
});

// 5. Hygiene: zero em-dashes in all edited files
test("edited files contain zero em-dashes", () => {
  const files = [
    "mods/features/playerNotices.js",
    "mods/features/sponsorblock/hud.js",
    "mods/features/sponsorblock/controller.js",
    "mods/features/telemetry/endpoints.js",
    "mods/features/telemetry/hooks.js",
    "mods/features/adblock.js",
    "mods/features/ads/player.js",
  ];
  for (const rel of files) {
    const content = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.equal(content.indexOf("\u2014"), -1, `${rel} must not contain em-dash`);
  }
});
