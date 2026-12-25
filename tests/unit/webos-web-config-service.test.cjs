"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const dgram = require("node:dgram");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { blankSyntax } = require("../support/module-source.cjs");
const zlib = require("node:zlib");

const ROOT = path.resolve(__dirname, "..", "..");
const acorn = require("acorn");
const webosServiceMod = require(path.join(ROOT, "webos", "service", "index.js"));

function httpReq(port, method, reqPath, body, headers) {
  return new Promise((resolve, reject) => {
    const hdrs = Object.assign({}, headers || {});
    let payload = null;
    if (body !== undefined && body !== null) {
      if (typeof body === "string") {
        payload = body;
      } else {
        payload = JSON.stringify(body);
        if (!hdrs["Content-Type"]) hdrs["Content-Type"] = "application/json";
      }
      hdrs["Content-Length"] = Buffer.byteLength(payload);
    }
    const req = http.request(
      { hostname: "127.0.0.1", port, path: reqPath, method, headers: hdrs },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (e) {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function startService(svc) {
  return new Promise((resolve, reject) => {
    svc.start((err, info) => (err ? reject(err) : resolve(info)));
  });
}

function stopService(svc) {
  return new Promise((resolve) => {
    svc.stop(() => resolve());
  });
}

function parseArArchive(buf) {
  assert.equal(buf.subarray(0, 8).toString("ascii"), "!<arch>\n");
  const members = {};
  let offset = 8;
  while (offset < buf.length) {
    const header = buf.subarray(offset, offset + 60).toString("ascii");
    const rawName = header.slice(0, 16).trim();
    const size = parseInt(header.slice(48, 58).trim(), 10);
    const start = offset + 60;
    const end = start + size;
    members[rawName] = buf.subarray(start, end);
    offset = end + (size % 2 === 1 ? 1 : 0);
  }
  return members;
}

function parseTarEntries(tarBuf) {
  const entries = {};
  let offset = 0;
  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const sizeOct = header.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim();
    const size = sizeOct ? parseInt(sizeOct, 8) : 0;
    const dataStart = offset + 512;
    entries[name] = tarBuf.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

test("webos/service/index.js and service/web/config.js parse as strict ES5", () => {
  for (const rel of [
    "webos/service/index.js",
    "service/web/config.js",
    "service/webConfigPage.js",
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.doesNotThrow(() => acorn.parse(src, { ecmaVersion: 5 }), `${rel} must be strict ES5`);
  }
});

test("webOS companion service: health, loopback TV config sync, revision CAS, command queue, now-playing, clean stop", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-webos-svc-"));
  const svc = webosServiceMod.createWebOSService({
    port: 0,
    host: "127.0.0.1",
    storeDir: tmpDir,
    enableSsdp: false,
    installSignalHandlers: false,
  });

  try {
    const info = await startService(svc);
    const port = info.port;
    assert.ok(port > 0);

    // Health & platform
    const health = await httpReq(port, "GET", "/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.platform, "webos");
    assert.equal(health.json.service, "org.axotube.tv.service");
    assert.equal(health.headers["access-control-allow-origin"], "*");

    // Root serves Web Config HTML
    const root = await httpReq(port, "GET", "/");
    assert.equal(root.status, 200);
    assert.ok(root.text.includes("AXOTUBE_WEB"));

    // Loopback pairing code endpoint
    const pairCodeRes = await httpReq(port, "GET", "/api/pairing-code");
    assert.equal(pairCodeRes.status, 200);
    assert.match(pairCodeRes.json.code, /^\d{6}$/);

    // Loopback TV config GET + CAS push
    const cfg0 = await httpReq(port, "GET", "/api/config");
    assert.equal(cfg0.status, 200);
    assert.equal(cfg0.json.platform, "webos");
    assert.equal(cfg0.json.revision, 0);

    const push1 = await httpReq(port, "POST", "/api/config/push", {
      revision: 0,
      config: { enableAdBlock: true, webosWheelAction: "volume" },
    });
    assert.equal(push1.status, 200);
    assert.equal(push1.json.applied, true);
    assert.equal(push1.json.revision, 1);

    // Stale revision rejected with 409
    const stale = await httpReq(port, "POST", "/api/tv/config", {
      revision: 0,
      config: { enableAdBlock: false },
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.revision, 1);

    // Persisted to storeDir
    const persisted = JSON.parse(fs.readFileSync(path.join(tmpDir, "axotube-config-store.json"), "utf8"));
    assert.equal(persisted.revision, 1);
    assert.equal(persisted.config.webosWheelAction, "volume");

    // Command queue + ACK
    const enq = await httpReq(port, "POST", "/api/command", { action: "play", videoId: "dQw4w9WgXcQ" });
    assert.equal(enq.status, 200);
    assert.equal(enq.json.ok, true);
    const cmdId = enq.json.id;

    const polled = await httpReq(port, "GET", "/api/command");
    assert.equal(polled.status, 200);
    assert.equal(polled.json.id, cmdId);
    assert.equal(polled.json.command.videoId, "dQw4w9WgXcQ");

    const ack = await httpReq(port, "POST", "/api/command/ack", { id: cmdId });
    assert.equal(ack.status, 200);
    assert.equal(ack.json.ok, true);

    const emptyCmd = await httpReq(port, "GET", "/api/command");
    assert.equal(emptyCmd.json.command, null);

    // Now-playing
    const npPost = await httpReq(port, "POST", "/api/tv/now-playing", {
      videoId: "abc123",
      title: "Test Video",
      state: "playing",
    });
    assert.equal(npPost.status, 200);
    const npGet = await httpReq(port, "GET", "/api/tv/now-playing");
    assert.equal(npGet.status, 200);
    assert.equal(npGet.json.nowPlaying.videoId, "abc123");
  } finally {
    await stopService(svc);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("webOS companion service enforces LAN pairing token auth when request is non-loopback", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-webos-lan-"));
  const svc = webosServiceMod.createWebOSService({
    port: 0,
    host: "127.0.0.1",
    storeDir: tmpDir,
    enableSsdp: false,
    installSignalHandlers: false,
    pairingCode: "424242",
    isLoopback: () => false,
  });

  try {
    const info = await startService(svc);
    const port = info.port;

    // LAN client cannot read pairing code or config without token
    const pairCodeLan = await httpReq(port, "GET", "/api/pairing-code");
    assert.equal(pairCodeLan.status, 403);

    const unauthCfg = await httpReq(port, "GET", "/api/config");
    assert.equal(unauthCfg.status, 401);

    // Wrong code fails
    const badPair = await httpReq(port, "POST", "/api/pair", { code: "000000" });
    assert.equal(badPair.status, 403);

    // Correct code returns Bearer token
    const goodPair = await httpReq(port, "POST", "/api/pair", { code: "424242" });
    assert.equal(goodPair.status, 200);
    assert.equal(goodPair.json.ok, true);
    assert.ok(typeof goodPair.json.token === "string" && goodPair.json.token.length >= 32);

    // Authorized GET & POST /api/config succeed
    const authHdr = { Authorization: "Bearer " + goodPair.json.token };
    const authCfg = await httpReq(port, "GET", "/api/config", null, authHdr);
    assert.equal(authCfg.status, 200);
    assert.equal(authCfg.json.platform, "webos");

    const authSave = await httpReq(
      port,
      "POST",
      "/api/config",
      { revision: 0, config: { enableWebosNativeToasts: true } },
      authHdr,
    );
    assert.equal(authSave.status, 200);
    assert.equal(authSave.json.revision, 1);
  } finally {
    await stopService(svc);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("webOS companion service DIAL server: SSDP M-SEARCH, device-desc.xml, GET/POST/DELETE /apps/YouTube, Luna launch hook", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-webos-dial-"));
  const launched = [];
  const svc = webosServiceMod.createWebOSService({
    port: 0,
    host: "127.0.0.1",
    storeDir: tmpDir,
    enableSsdp: true,
    ssdpPort: 0,
    installSignalHandlers: false,
    launchApp: (params) => launched.push(params),
  });

  try {
    const info = await startService(svc);
    const port = info.port;
    const ssdpPort = svc.getSsdpPort();
    assert.ok(svc.isSsdpBound(), "SSDP UDP socket should bind on ephemeral port");
    assert.ok(ssdpPort > 0);

    // 1. SSDP M-SEARCH response
    const ssdpReply = await new Promise((resolve, reject) => {
      const client = dgram.createSocket("udp4");
      const timer = setTimeout(() => {
        try { client.close(); } catch (e) {}
        reject(new Error("Timed out waiting for SSDP M-SEARCH response"));
      }, 2000);
      client.on("message", (msg) => {
        clearTimeout(timer);
        try { client.close(); } catch (e) {}
        resolve(msg.toString("utf8"));
      });
      const probe = Buffer.from(
        [
          "M-SEARCH * HTTP/1.1",
          "HOST: 239.255.255.250:1900",
          'MAN: "ssdp:discover"',
          "MX: 1",
          "ST: urn:dial-multiscreen-org:service:dial:1",
          "",
          "",
        ].join("\r\n"),
      );
      client.send(probe, 0, probe.length, ssdpPort, "127.0.0.1");
    });
    assert.ok(ssdpReply.includes("HTTP/1.1 200 OK"));
    assert.ok(ssdpReply.includes("ST: urn:dial-multiscreen-org:service:dial:1"));
    assert.ok(ssdpReply.includes(":" + port + "/ssdp/device-desc.xml"));

    // 2. GET /ssdp/device-desc.xml
    const desc = await httpReq(port, "GET", "/ssdp/device-desc.xml");
    assert.equal(desc.status, 200);
    assert.ok(desc.headers["application-url"].endsWith("/apps/"));
    assert.ok(desc.text.includes("<friendlyName>AxoTube (LG webOS)</friendlyName>"));

    // 3. GET /apps/YouTube (initially stopped)
    const appStopped = await httpReq(port, "GET", "/apps/YouTube");
    assert.equal(appStopped.status, 200);
    assert.ok(appStopped.text.includes("<state>stopped</state>"));

    // 4. POST /apps/YouTube launches app, queues command, triggers Luna launch
    const castLaunch = await httpReq(
      port,
      "POST",
      "/apps/YouTube",
      "v=dQw4w9WgXcQ&pairingCode=pair-999",
      { "Content-Type": "text/plain" },
    );
    assert.equal(castLaunch.status, 201);
    assert.ok(castLaunch.headers.location.endsWith("/apps/YouTube/run"));
    assert.equal(launched.length, 1);
    assert.equal(launched[0].id, "org.axotube.tv");
    assert.equal(launched[0].params.contentTarget, "v=dQw4w9WgXcQ&pairingCode=pair-999");

    const queued = svc.getCommandQueue();
    assert.equal(queued.length, 1);
    assert.equal(queued[0].command.action, "play");
    assert.equal(queued[0].command.videoId, "dQw4w9WgXcQ");

    const appRunning = await httpReq(port, "GET", "/apps/YouTube");
    assert.equal(appRunning.status, 200);
    assert.ok(appRunning.text.includes("<state>running</state>"));
    assert.ok(appRunning.text.includes("<pairingCode>pair-999</pairingCode>"));
    assert.ok(appRunning.text.includes('rel="run"'));

    // 5. DELETE /apps/YouTube/run stops app
    const stopRes = await httpReq(port, "DELETE", "/apps/YouTube/run");
    assert.equal(stopRes.status, 200);
    const appAfterStop = await httpReq(port, "GET", "/apps/YouTube");
    assert.ok(appAfterStop.text.includes("<state>stopped</state>"));
  } finally {
    await stopService(svc);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("config-ui.json platform metadata filters out Tizen-only and Android-only settings on webOS", () => {
  const ui = JSON.parse(fs.readFileSync(path.join(ROOT, "service", "web", "config-ui.json"), "utf8"));
  const supports = (s, plat) => {
    if (!plat || !s || !Array.isArray(s.platforms) || !s.platforms.length) return true;
    return s.platforms.includes(plat);
  };
  const visibleFor = (plat) =>
    Object.keys(ui.settings).filter(
      (k) => ui.settings[k].control !== "hidden" && ui.settings[k].control !== "derived" && supports(ui.settings[k], plat),
    );

  const webosKeys = visibleFor("webos");
  const tizenKeys = visibleFor("tizen");
  const androidKeys = visibleFor("android");

  // Excluded on webOS (Tizen-only & Android-only)
  for (const excluded of [
    "enableTizenScreenWake",
    "enableTizenSmartHubPreview",
    "userAgentProfile",
    "remoteKeyInfo",
    "remoteKeyChannelUp",
    "remoteKeyChannelDown",
    "enableUpdater",
    "autoFrameRate",
    "autoFrameRatePauseVideoFor",
    "enableAndroidSystemPip",
    "enableAndroidHomeChannel",
  ]) {
    assert.equal(webosKeys.includes(excluded), false, `webOS config UI must hide ${excluded}`);
  }

  // Included on webOS (webOS-only & cross-platform)
  for (const included of [
    "webosWheelAction",
    "enableWebosPointerAutoHide",
    "enableWebosNativeToasts",
    "enableAdBlock",
    "enableSponsorBlock",
    "videoSpeed",
    "remoteKeyRed",
    "enableAudioOnlyMode",
  ]) {
    assert.equal(webosKeys.includes(included), true, `webOS config UI must include ${included}`);
  }

  // Tizen keeps Tizen-only and hides webOS-only & Android-only
  assert.equal(tizenKeys.includes("enableTizenScreenWake"), true);
  assert.equal(tizenKeys.includes("enableTizenSmartHubPreview"), true);
  assert.equal(tizenKeys.includes("webosWheelAction"), false);
  assert.equal(tizenKeys.includes("enableAndroidHomeChannel"), false);

  // Android keeps Android-only and hides Tizen-only & webOS-only
  assert.equal(androidKeys.includes("enableAndroidHomeChannel"), true);
  assert.equal(androidKeys.includes("autoFrameRate"), true);
  assert.equal(androidKeys.includes("enableTizenScreenWake"), false);
  assert.equal(androidKeys.includes("webosWheelAction"), false);
});

test("webOS client wakeup fires luna://org.axotube.tv.service/start in webos/index.js and mods/platforms/webos/index.js", async () => {
  // 1. webos/index.js with webOS.service.request
  const indexSrc = fs.readFileSync(path.join(ROOT, "webos", "index.js"), "utf8");
  const lunaCalls = [];
  const win1 = {
    webOS: {
      service: {
        request: (uri, opts) => lunaCalls.push({ uri, opts }),
      },
    },
    location: { href: "" },
  };
  new Function("window", indexSrc)(win1);
  assert.equal(lunaCalls.length, 1);
  assert.equal(lunaCalls[0].uri, "luna://org.axotube.tv.service");
  assert.equal(lunaCalls[0].opts.method, "start");
  assert.ok(win1.location.href.startsWith("https://www.youtube.com/tv"));

  // 2. mods/platforms/webos/index.js capabilities & wakeWebOSService
  const lunaSrc = blankSyntax(fs.readFileSync(path.join(ROOT, "mods", "platforms", "webos", "lunaBridge.js"), "utf8"));
  const callLuna = new Function(
    "configRead",
    "configWrite",
    "getWebOSVersion",
    "registerHostHooks",
    lunaSrc + "\nreturn callLuna;",
  )(() => undefined, () => true, () => 22, () => () => {});

  const platSrc = blankSyntax(fs.readFileSync(path.join(ROOT, "mods", "platforms", "webos", "index.js"), "utf8"));
  const platExports = new Function(
    "isWebOS",
    "getWebOSVersion",
    "extractLaunchParams",
    "hasLaunchTarget",
    "handleWebOSLaunch",
    "initWebOSRelaunch",
    "destroyWebOSRelaunch",
    "initWebOSCastBlock",
    "destroyWebOSCastBlock",
    "isWebOSSimulator",
    "initWebOSScreensaverFix",
    "destroyWebOSScreensaverFix",
    "initWebOSMagicRemote",
    "destroyWebOSMagicRemote",
    "initWebOSLunaBridge",
    "destroyWebOSLunaBridge",
    "getWebOSHardwareProfile",
    "showLunaToast",
    "callLuna",
    platSrc + "\nreturn { capabilities: capabilities, wakeWebOSService: wakeWebOSService };",
  )(
    () => true, () => 22, () => ({}), () => false, () => {},
    () => {}, () => {}, () => {}, () => {}, () => false,
    () => {}, () => {}, () => {}, () => {}, () => {}, () => {},
    () => null, () => false, callLuna,
  );
  assert.equal(platExports.capabilities.hasControlServer, true);
  const bridgeCalls = [];
  const win2 = {
    PalmServiceBridge: function MockBridge() {
      this.call = (url, params) => bridgeCalls.push({ url, params });
    },
  };
  assert.equal(platExports.wakeWebOSService(win2), true);
  assert.equal(bridgeCalls.length, 1);
  assert.equal(bridgeCalls[0].url, "luna://org.axotube.tv.service/start");
});

test("build-webos.js + package-ipk.py bundles org.axotube.tv.service into .ipk and packageinfo.json", () => {
  const hasStagedWebos =
    fs.existsSync(path.join(ROOT, "webos", "dist", "appinfo.json")) &&
    ["package.json", "services.json", "index.js", "webConfigPage.js"].every((rel) =>
      fs.existsSync(path.join(ROOT, "webos", "dist-service", rel)),
    );
  if (!hasStagedWebos) {
    execFileSync(process.execPath, [path.join(ROOT, "scripts", "build-webos.js")], {
      cwd: ROOT,
      stdio: "pipe",
    });
  }

  // Staged service files exist and are strict ES5
  for (const rel of ["package.json", "services.json", "index.js", "webConfigPage.js"]) {
    const p = path.join(ROOT, "webos", "dist-service", rel);
    assert.ok(fs.existsSync(p), `webos/dist-service/${rel} should exist`);
  }
  assert.doesNotThrow(() =>
    acorn.parse(fs.readFileSync(path.join(ROOT, "webos", "dist-service", "index.js"), "utf8"), { ecmaVersion: 5 }),
  );
  assert.doesNotThrow(() =>
    acorn.parse(fs.readFileSync(path.join(ROOT, "webos", "dist-service", "webConfigPage.js"), "utf8"), { ecmaVersion: 5 }),
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-ipk-svc-"));
  const ipkPath = path.join(tmpDir, "axotube-svc-test.ipk");
  try {
    execFileSync(
      "python3",
      [
        path.join(ROOT, "scripts", "package-ipk.py"),
        "--input",
        path.join(ROOT, "webos", "dist"),
        "--service-dir",
        path.join(ROOT, "webos", "dist-service"),
        "--output",
        ipkPath,
      ],
      { cwd: ROOT, stdio: "pipe" },
    );

    const members = parseArArchive(fs.readFileSync(ipkPath));
    const dataEntries = parseTarEntries(zlib.gunzipSync(members["data.tar.gz"]));

    for (const rel of [
      "usr/palm/services/org.axotube.tv.service/package.json",
      "usr/palm/services/org.axotube.tv.service/services.json",
      "usr/palm/services/org.axotube.tv.service/index.js",
      "usr/palm/services/org.axotube.tv.service/webConfigPage.js",
      "usr/palm/packages/org.axotube.tv/packageinfo.json",
    ]) {
      assert.ok(dataEntries[rel] && dataEntries[rel].length > 0, `IPK data.tar.gz contains ${rel}`);
    }

    const pkgInfo = JSON.parse(
      dataEntries["usr/palm/packages/org.axotube.tv/packageinfo.json"].toString("utf8"),
    );
    assert.equal(pkgInfo.id, "org.axotube.tv");
    assert.equal(pkgInfo.app, "org.axotube.tv");
    assert.deepEqual(pkgInfo.services, ["org.axotube.tv.service"]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
