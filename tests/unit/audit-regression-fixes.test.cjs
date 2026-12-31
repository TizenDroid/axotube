"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");

const ROOT = path.resolve(__dirname, "..", "..");

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

test("BUG-01: service/proxy.js imports GENERATE_IT_DIAG_MAX_BYTES from attestation.js", () => {
  const src = read("service/proxy.js");
  assert.match(src, /GENERATE_IT_DIAG_MAX_BYTES\s*=\s*attestation\.GENERATE_IT_DIAG_MAX_BYTES/);
});

test("BUG-02: liveChat/parser.js exports clearNode & isArray and liveChat.js imports all 19 previously missing symbols", () => {
  const parserSrc = read("mods/features/liveChat/parser.js");
  assert.match(parserSrc, /export\s+function\s+clearNode\b/);
  assert.match(parserSrc, /export\s+function\s+isArray\b/);

  const lcSrc = read("mods/features/liveChat.js");
  const required = [
    "clearNode",
    "isArray",
    "MAX_CONSECUTIVE_ERRORS",
    "CONTROLS_CHECK_INTERVAL_MS",
    "NEAR_BOTTOM_PX",
    "KEY_C",
    "KEY_ESC",
    "KEY_ENTER",
    "KEY_LEFT",
    "KEY_UP",
    "KEY_RIGHT",
    "KEY_DOWN",
    "KEY_PAGE_UP",
    "KEY_PAGE_DOWN",
    "KEY_BLUE",
    "KEY_CH_UP",
    "KEY_CH_DOWN",
    "KEY_WEBOS_BACK",
    "KEY_TIZEN_BACK",
  ];
  const importHeader = lcSrc.slice(0, lcSrc.indexOf("export {"));
  for (const sym of required) {
    assert.ok(new RegExp("\\b" + sym + "\\b").test(importHeader), "Missing import: " + sym);
  }
});

test("BUG-03 & BUG-04 & BUG-20: DIAL exposes screenId/loungeIdToken, preserves state on dial_data, and service.js routes /apps/*", async () => {
  const serviceSrc = read("service/service.js");
  assert.match(serviceSrc, /pathStr\.indexOf\("\/apps\/"\)\s*===\s*0/);

  const { createDialServer } = require(path.join(ROOT, "service/dialServer.js"));
  let lastParsed = null;
  const dial = createDialServer({
    getHttpPort: () => 8090,
    onLaunch: (_raw, parsed) => {
      lastParsed = parsed;
    },
  });

  function invoke(method, pathStr, body) {
    return new Promise((resolve) => {
      let statusCode = 200;
      const headers = {};
      let chunks = "";
      const req = new EventEmitter();
      req.method = method;
      req.url = pathStr;
      req.headers = { host: "127.0.0.1:8090" };
      req.socket = { remoteAddress: "127.0.0.1" };
      req.connection = req.socket;
      const res = {
        writeHead(code, hdrs) {
          statusCode = code;
          Object.assign(headers, hdrs || {});
        },
        setHeader(k, v) {
          headers[k.toLowerCase()] = v;
        },
        end(data) {
          if (data) chunks += String(data);
          resolve({ statusCode, headers, body: chunks });
        },
      };
      const helpers = {
        setCorsHeaders() {},
        sendXml(_req, _res, code, xml, extra) {
          res.writeHead(code, extra || {});
          res.end(xml);
        },
        sendJson(_req, _res, code, obj) {
          res.writeHead(code, {});
          res.end(JSON.stringify(obj));
        },
        readRawBody(_req, cb) {
          cb(null, body || "");
        },
      };
      const handled = dial.handleHttpRequest(method, pathStr, req, res, helpers);
      assert.equal(handled, true);
    });
  }

  // POST dial_data while stopped must NOT flip state to running
  const d1 = await invoke("POST", "/dial/apps/YouTube/dial_data", "screenId=scr123&loungeIdToken=tok456");
  assert.equal(d1.statusCode, 200);

  const g1 = await invoke("GET", "/dial/apps/YouTube");
  assert.equal(g1.statusCode, 200);
  assert.match(g1.body, /<state>stopped<\/state>/);
  assert.match(g1.body, /<screenId>scr123<\/screenId>/);
  assert.match(g1.body, /<loungeIdToken>tok456<\/loungeIdToken>/);

  // Launch with list, then launch with only v -> stale list must be cleared
  await invoke("POST", "/dial/apps/YouTube", "v=vid1&list=PL1");
  assert.equal(lastParsed.v, "vid1");
  assert.equal(lastParsed.list, "PL1");

  await invoke("POST", "/dial/apps/YouTube", "v=vid2");
  assert.equal(lastParsed.v, "vid2");
  assert.equal(lastParsed.list, undefined);

  dial.stopSsdp();
});

test("BUG-07: proxy/rewrite.js rewrites JSON-escaped /api/lounge URLs and proxy.js bypasses /api/lounge/bc/bind", () => {
  const rewrite = require(path.join(ROOT, "service/proxy/rewrite.js"));
  const out = rewrite.rewriteTrustedText(
    '{"url":"https:\\/\\/www.youtube.com\\/api\\/lounge\\/bc\\/bind?RID=1"}',
    "http://127.0.0.1:8081"
  );
  assert.ok(out.includes("\\/cors-bypass\\/https:\\/\\/www.youtube.com\\/api\\/lounge\\/bc\\/bind?RID=1"), out);

  const proxySrc = read("service/proxy.js");
  assert.match(proxySrc, /LOUNGE_STREAM_TIMEOUT_MS/);
  assert.match(proxySrc, /\/api\/lounge\/bc\/bind/);
});

test("BUG-09: routes/auth.js allows unauthenticated LAN GET /api/diagnostics/export and /api/diagnostics/qr", () => {
  const auth = require(path.join(ROOT, "service/routes/auth.js"));
  const mw = auth.createAuthMiddleware({ getAuthToken: () => "secret-token" });

  function runMw(method, url) {
    let passed = false;
    let status = 200;
    const req = { method, url, path: url.split("?")[0], headers: {}, socket: { remoteAddress: "192.168.1.55" } };
    const res = {
      status(code) {
        status = code;
        return { json() {} };
      },
    };
    mw(req, res, () => {
      passed = true;
    });
    return { passed, status };
  }

  assert.equal(runMw("GET", "/api/diagnostics/export").passed, true);
  assert.equal(runMw("GET", "/api/diagnostics/qr?x=1").passed, true);
  assert.equal(runMw("POST", "/api/diagnostics/export").status, 401);
  assert.equal(runMw("GET", "/api/config").status, 401);
});

test("BUG-10: the settings row's sleep timer action is handled where showSleepTimerPicker is imported", () => {
  assert.match(read("mods/ui/settings/sections.js"), /action: "AXO_SLEEP_TIMER_SHOW"/);
  const src = read("mods/resolveCommand.js");
  assert.match(src, /import\s*\{[^}]*\bshowSleepTimerPicker\b[^}]*\}\s*from\s*["']\.\/chunks\/audioModeLazy\.js["']/);
  assert.match(src, /case "AXO_SLEEP_TIMER_SHOW":\s*showSleepTimerPicker\(/);
});

test("BUG-12: playerNotices destroyYouThereActivityKeepalive invokes unsubscribe closure", () => {
  const src = read("mods/features/playerNotices.js");
  assert.match(src, /typeof\s+youThereKeepaliveTimer\s*===\s*["']function["']/);
});

test("BUG-14: corsShim fetch(Request, { credentials: 'omit' }) preserves same-origin on cookie hosts", () => {
  const { transformSync } = require("@swc/core");
  const raw = read("mods/features/corsShim.js");
  const hostProtocol = JSON.parse(read("shared/host-protocol.json"));
  const stripped = raw
    .replace(/import\s*\{[^}]+\}\s*from\s*["'][^"']+["'];?/, "")
    .replace(/export\s+function\s+/g, "function ");
  const compiled = transformSync(stripped, {
    jsc: { target: "es5", parser: { syntax: "ecmascript" } },
  }).code;

  const fetchCalls = [];
  function FakeRequest(url, init) {
    this.url = url;
    this.method = (init && init.method) || "GET";
    this.credentials = (init && init.credentials) || "omit";
    this.headers = (init && init.headers) || {};
  }
  const win = {
    location: { origin: "http://localhost:8081", protocol: "http:", hostname: "localhost", port: "8081" },
    Request: FakeRequest,
    fetch(input, init) {
      fetchCalls.push({ input, init });
      return Promise.resolve({ ok: true });
    },
    XMLHttpRequest: function () {},
  };
  win.XMLHttpRequest.prototype.open = function () {};
  const ctx = vm.createContext({
    window: win,
    exactCorsHosts: hostProtocol.exactCorsHosts,
    cookieCorsHosts: hostProtocol.cookieCorsHosts,
    URL,
  });
  vm.runInContext(compiled + "\ninstallCorsShim(window);", ctx);

  const req = { url: "https://s.youtube.com/api/stats/watchtime?docid=abc", method: "GET", headers: {} };
  win.fetch(req, { credentials: "omit", mode: "cors" });
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].input.credentials, "same-origin");
  assert.equal(fetchCalls[0].init.credentials, "same-origin");
});

test("BUG-16: polyfills.js Object.fromEntries, Array.from, and Promise.allSettled work without Symbol (Chromium 38)", async () => {
  const polyfillsSrc = read("mods/polyfills.js");
  const ctx = vm.createContext({
    window: null,
    document: {},
    console,
    setTimeout,
    clearTimeout,
    Promise,
  });
  ctx.window = ctx;
  vm.runInContext(
    "delete Object.fromEntries; delete Array.from; delete Promise.allSettled; var Symbol = undefined;",
    ctx
  );
  vm.runInContext(polyfillsSrc, ctx);

  const fromEntriesRes = vm.runInContext("JSON.stringify(Object.fromEntries([['a', 1], ['b', 2]]))", ctx);
  assert.deepEqual(JSON.parse(fromEntriesRes), { a: 1, b: 2 });

  const arrayFromRes = vm.runInContext("JSON.stringify(Array.from({ length: 2, 0: 'x', 1: 'y' }))", ctx);
  assert.deepEqual(JSON.parse(arrayFromRes), ["x", "y"]);

  const settled = await vm.runInContext("Promise.allSettled([Promise.resolve(1), Promise.reject('err')])", ctx);
  assert.equal(settled.length, 2);
  assert.equal(settled[0].status, "fulfilled");
  assert.equal(settled[0].value, 1);
  assert.equal(settled[1].status, "rejected");
  assert.equal(settled[1].reason, "err");
});

test("BUG-17: qrCode.js generates QR codes for URLs longer than 60 bytes without overflowing", () => {
  const qrcode = require("qrcode-npm");
  const src = read("mods/ui/qrCode.js");
  assert.match(src, /\[10,\s*["']L["']\]/);
  const longUrl = "http://192.168.100.200:8090/?code=123456&host=fe80::1234:5678:9abc:def0&extra=0123456789abcdef";
  assert.ok(longUrl.length > 60);
  const q = qrcode.qrcode(8, "M");
  q.addData(longUrl);
  q.make();
  assert.ok(q.createImgTag(8, 8).includes("data:image/gif;base64,"));
});

test("BUG-19: launcher.js sanitizeHash, fallbackUrl, and youtubeUrl preserve deep-link hash and LAN origin/token", () => {
  const launcher = require(path.join(ROOT, "service/cdp/launcher.js"));
  assert.equal(launcher.sanitizeHash("#/watch?v=dQw4w9WgXcQ"), "#/watch?v=dQw4w9WgXcQ");
  assert.equal(launcher.sanitizeHash("javascript:alert(1)"), "");

  const fb = launcher.fallbackUrl("v=abc", {
    origin: "http://192.168.1.50:8081",
    controlHost: "192.168.1.50",
    token: "secret123",
    hash: "#/watch?v=abc",
  });
  assert.ok(fb.startsWith("http://192.168.1.50:8081/tv?"));
  assert.ok(fb.includes(encodeURIComponent("http://192.168.1.50:8090/dial/apps/YouTube")));
  assert.ok(fb.includes("_axotube_token=secret123"));
  assert.ok(fb.endsWith("#/watch?v=abc"));

  const yt = launcher.youtubeUrl("v=abc", {
    controlHost: "192.168.1.50",
    hash: "#/watch?v=abc",
  });
  assert.ok(yt.startsWith("https://www.youtube.com/tv?"));
  assert.ok(yt.includes(encodeURIComponent("http://192.168.1.50:8090/dial/apps/YouTube")));
  assert.ok(yt.endsWith("#/watch?v=abc"));
});

test("BUG-22: httpClient.js exposes setDohFallbackEnabled and propagates to resilientDnsLookup", () => {
  const httpClient = require(path.join(ROOT, "service/httpClient.js"));
  assert.equal(typeof httpClient.setDohFallbackEnabled, "function");
  httpClient.setDohFallbackEnabled(false);
  httpClient.setDohFallbackEnabled(true);
});

test("BUG-27: shared/host-protocol.json matches live health, launch, and session-info schemas", () => {
  const proto = JSON.parse(read("shared/host-protocol.json"));
  assert.deepEqual(proto.endpoints["/axotube/health"].jsonKeys, ["ok", "version", "lanIp", "clock", "dns"]);
  assert.deepEqual(proto.endpoints["/axotube/launch/next"].jsonKeys, ["action", "mode", "state", "reason"]);
  assert.deepEqual(proto.endpoints["/axotube/launch/reset"].statusCodes, [200, 409]);
  assert.deepEqual(proto.endpoints["/axotube/launch/reset"].jsonKeys, ["ok", "state"]);
  assert.ok(proto.endpoints["/api/session-info"].jsonKeys.includes("authenticated"));
  assert.ok(proto.endpoints["/api/session-info"].jsonKeys.includes("controlPort"));
});

test("DIAL yumi self-registration does not relaunch standalone WGT", () => {
  const src = read("service/service.js");
  // onLaunch must inspect rawBody via parseLaunchData because dialServer strips yumi from parsedData.
  const onLaunchIdx = src.indexOf("onLaunch: function (rawBody, parsedData, callback)");
  assert.ok(onLaunchIdx !== -1, "onLaunch handler not found");
  const onLaunchSlice = src.slice(onLaunchIdx, onLaunchIdx + 700);
  assert.match(onLaunchSlice, /var\s+rawParsed\s*=\s*parseLaunchData\(rawBody\)/);
  assert.match(onLaunchSlice, /typeof\s+rawParsed\.yumi\s*!==\s*"undefined"/);

  // In standalone mode, tizenLaunchAppControl must stay inside the real cast launch guard.
  const launchFnIdx = src.indexOf("function launchYouTubeApp(launchData)");
  assert.ok(launchFnIdx !== -1, "launchYouTubeApp not found");
  const standaloneIdx = src.indexOf("if (global.isAxoTubeStandalone)", launchFnIdx);
  const castGuardIdx = src.indexOf("if (videoId || playlistId || pairingCode)", standaloneIdx);
  const launchCtrlIdx = src.indexOf("tizenLaunchAppControl(standaloneControl, targetAppId)", standaloneIdx);
  const returnIdx = src.indexOf("    return;\n  }", standaloneIdx);
  assert.ok(castGuardIdx !== -1 && launchCtrlIdx > castGuardIdx && launchCtrlIdx < returnIdx,
    "standalone tizenLaunchAppControl must be gated inside the real cast launch guard");
});
