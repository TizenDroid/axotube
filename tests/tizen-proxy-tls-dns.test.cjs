"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");

const ROOT = path.resolve(__dirname, "..");

const httpUtils = require(path.join(ROOT, "service/shared/httpUtils.cjs"));
const httpRouter = require(path.join(ROOT, "service/httpRouter.js"));
const authHeaders = require(path.join(ROOT, "service/proxy/authHeaders.js"));
const certGuard = require(path.join(ROOT, "service/shared/certGuard.cjs"));
const dohResolver = require(path.join(ROOT, "service/shared/dohResolver.cjs"));
const legacyTlsProxy = require(path.join(ROOT, "service/shared/legacyTlsProxy.cjs"));
const httpClient = require(path.join(ROOT, "service/httpClient.js"));
const diagnosticsRoutes = require(path.join(ROOT, "service/routes/diagnostics.js"));

function createMockReq(opts) {
  const o = opts || {};
  const headers = {};
  const rawHeaders = o.headers || {};
  for (const k of Object.keys(rawHeaders)) {
    headers[k.toLowerCase()] = rawHeaders[k];
  }
  const req = new EventEmitter();
  req.method = o.method || "GET";
  req.url = o.url || "/";
  req.headers = headers;
  req.socket = { remoteAddress: o.remoteAddress || "192.168.1.50" };
  req.connection = req.socket;
  req.resume = function () {};
  return req;
}

function createMockRes() {
  const headers = {};
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headersSent = false;
  res.finished = false;
  res.body = Buffer.alloc(0);
  res.setHeader = function (name, val) {
    headers[String(name).toLowerCase()] = val;
  };
  res.getHeader = function (name) {
    return headers[String(name).toLowerCase()];
  };
  res.end = function (chunk) {
    if (chunk !== undefined && chunk !== null) {
      res.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
    }
    res.headersSent = true;
    res.finished = true;
    res.emit("finish");
  };
  res._headers = headers;
  return res;
}

function dispatch(app, reqOpts, bodyPayload) {
  return new Promise((resolve) => {
    const req = createMockReq(reqOpts);
    const res = createMockRes();
    res.on("finish", () => {
      let json = null;
      try {
        json = JSON.parse(res.body.toString("utf8"));
      } catch (e) {}
      resolve({ status: res.statusCode, headers: res._headers, text: res.body.toString("utf8"), json });
    });
    app(req, res);
    if (bodyPayload !== undefined) {
      process.nextTick(() => {
        req.emit("data", Buffer.from(typeof bodyPayload === "string" ? bodyPayload : JSON.stringify(bodyPayload), "utf8"));
        req.emit("end");
      });
    }
  });
}

// ============================================================================
// 1. Authenticated Dual-Origin Proxy & Per-Session Token Enforcement
// ============================================================================

test("session auth blocks unauthenticated LAN open-proxy abuse with 403", async () => {
  const TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
  const app = httpRouter();
  app.use(httpRouter.createSessionAuthMiddleware({
    getToken: () => TOKEN,
    networkInterfaces: () => ({
      eth0: [{ family: "IPv4", internal: false, address: "192.168.1.20" }]
    })
  }));
  app.all("*", (req, res) => {
    res.status(200).json({ ok: true, path: req.path, auth: req.axotubeProxyAuth });
  });

  // Another LAN device (192.168.1.99) without token -> 403
  const blockedTv = await dispatch(app, { url: "/tv", remoteAddress: "192.168.1.99" });
  assert.equal(blockedTv.status, 403);
  assert.equal(blockedTv.json.ok, false);

  const blockedCors = await dispatch(app, {
    url: "/cors-bypass/https://www.youtube.com/youtubei/v1/browse",
    remoteAddress: "192.168.1.99"
  });
  assert.equal(blockedCors.status, 403);

  // Another LAN device spoofing Origin: https://www.youtube.com -> still 403!
  const spoofedOrigin = await dispatch(app, {
    url: "/cors-bypass/https://www.youtube.com/youtubei/v1/browse",
    remoteAddress: "192.168.1.99",
    headers: { origin: "https://www.youtube.com" }
  });
  assert.equal(spoofedOrigin.status, 403);
});

test("session auth allows X-AxoTube-Token header, _axo_token query, axo_session cookie, loopback, and same-TV YouTube", async () => {
  const TOKEN = "deadbeefcafebabe0123456789abcdef";
  const fakeIfaces = () => ({
    wlan0: [{ family: "IPv4", internal: false, address: "192.168.1.20" }]
  });
  const app = httpRouter();
  app.use(httpRouter.createSessionAuthMiddleware({
    getToken: () => TOKEN,
    networkInterfaces: fakeIfaces
  }));
  app.get("/api/session-info", (req, res) => {
    const auth = req.axotubeProxyAuth || {};
    const payload = { ok: true, authenticated: !!auth.authenticated, loopback: !!auth.loopback };
    if (auth.loopback || auth.authenticated) payload.token = TOKEN;
    res.status(200).json(payload);
  });
  app.all("*", (req, res) => {
    res.status(200).json({ ok: true, path: req.path, source: req.axotubeProxyAuth && req.axotubeProxyAuth.source });
  });

  // 1. Valid X-AxoTube-Token header -> 200 + sets axo_session HttpOnly cookie
  const byHeader = await dispatch(app, {
    url: "/tv",
    remoteAddress: "192.168.1.55",
    headers: { "x-axotube-token": TOKEN }
  });
  assert.equal(byHeader.status, 200);
  assert.equal(byHeader.json.source, "header");
  assert.match(String(byHeader.headers["set-cookie"]), new RegExp("axo_session=" + TOKEN + "; Path=/; HttpOnly"));

  // 2. Valid _axo_token query param -> 200 + sets axo_session HttpOnly cookie
  const byQuery = await dispatch(app, {
    url: "/tv?_axo_token=" + TOKEN,
    remoteAddress: "192.168.1.55"
  });
  assert.equal(byQuery.status, 200);
  assert.equal(byQuery.json.source, "query");
  assert.match(String(byQuery.headers["set-cookie"]), new RegExp("axo_session=" + TOKEN + "; Path=/; HttpOnly"));

  // 3. Valid axo_session cookie -> 200 (no redundant Set-Cookie)
  const byCookie = await dispatch(app, {
    url: "/youtubei/v1/browse",
    remoteAddress: "192.168.1.55",
    headers: { cookie: "foo=1; axo_session=" + TOKEN }
  });
  assert.equal(byCookie.status, 200);
  assert.equal(byCookie.json.source, "cookie");
  assert.equal(byCookie.headers["set-cookie"], undefined);

  // 4. Loopback IPv4 & IPv6 -> 200 without token
  const byLoopback4 = await dispatch(app, { url: "/tv", remoteAddress: "127.0.0.1" });
  assert.equal(byLoopback4.status, 200);
  assert.equal(byLoopback4.json.source, "loopback");

  const byLoopback6 = await dispatch(app, { url: "/tv", remoteAddress: "::1" });
  assert.equal(byLoopback6.status, 200);
  assert.equal(byLoopback6.json.source, "loopback");

  // 5. Same-TV YouTube page request (remoteAddress === TV's own LAN IP + Origin: https://www.youtube.com)
  const bySameTv = await dispatch(app, {
    url: "/cors-bypass/https://i.ytimg.com/vi/abc/hqdefault.jpg",
    remoteAddress: "192.168.1.20",
    headers: { origin: "https://www.youtube.com" }
  });
  assert.equal(bySameTv.status, 200);
  assert.equal(bySameTv.json.source, "same-tv-youtube");

  // 6. Public /api/session-info never leaks token to unauthenticated LAN callers
  const unauthInfo = await dispatch(app, { url: "/api/session-info", remoteAddress: "192.168.1.99" });
  assert.equal(unauthInfo.status, 200);
  assert.equal(unauthInfo.json.authenticated, false);
  assert.equal(unauthInfo.json.token, undefined);

  // Loopback /api/session-info includes token
  const loopbackInfo = await dispatch(app, { url: "/api/session-info", remoteAddress: "127.0.0.1" });
  assert.equal(loopbackInfo.status, 200);
  assert.equal(loopbackInfo.json.token, TOKEN);
});

test("authHeaders strips X-AxoTube-Token and axo_session before forwarding upstream", () => {
  const tracker = authHeaders.createAuthHeaderTracker();
  const fakeReq = {
    headers: {
      "x-axotube-token": "secret123",
      "x-axotube-proxy-token": "secret456",
      cookie: "PREF=tz=UTC; axo_session=secret123; axotube_proxy_token=secret456; SID=abc"
    }
  };
  const parsed = { hostname: "www.youtube.com", host: "www.youtube.com", pathname: "/tv" };
  const upstream = tracker.buildUpstreamHeaders(fakeReq, parsed, false);
  assert.equal(upstream["x-axotube-token"], undefined);
  assert.equal(upstream["x-axotube-proxy-token"], undefined);
  assert.equal(upstream.cookie.indexOf("axo_session"), -1);
  assert.equal(upstream.cookie.indexOf("axotube_proxy_token"), -1);
  assert.ok(upstream.cookie.includes("PREF=tz=UTC"));
  assert.ok(upstream.cookie.includes("SID=abc"));
});

test("resolveProxyOrigin probes 127.0.0.1 first and falls back to LAN IPv4 on isolation", async () => {
  const fakeIfaces = () => ({
    lo: [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
    wlan0: [{ family: "IPv4", internal: false, address: "192.168.50.42" }]
  });

  // Case A: loopback reachable
  const probedA = [];
  const resA = await httpUtils.resolveProxyOrigin({
    port: 8081,
    networkInterfaces: fakeIfaces,
    probeFn: (origin, cb) => {
      probedA.push(origin);
      cb(null, origin === "http://127.0.0.1:8081");
    }
  });
  assert.deepEqual(probedA, ["http://127.0.0.1:8081"]);
  assert.equal(resA.origin, "http://127.0.0.1:8081");
  assert.equal(resA.mode, "loopback");
  assert.equal(resA.fallback, false);

  // Case B: loopback isolated (Tizen 9/10), LAN IPv4 reachable
  const probedB = [];
  const resB = await httpUtils.resolveProxyOrigin({
    port: 8081,
    networkInterfaces: fakeIfaces,
    probeFn: (origin, cb) => {
      probedB.push(origin);
      cb(null, origin === "http://192.168.50.42:8081");
    }
  });
  assert.deepEqual(probedB, ["http://127.0.0.1:8081", "http://192.168.50.42:8081"]);
  assert.equal(resB.origin, "http://192.168.50.42:8081");
  assert.equal(resB.host, "192.168.50.42");
  assert.equal(resB.mode, "lan");
  assert.equal(resB.fallback, true);
});

// ============================================================================
// 2. Cold-Boot 1970 Clock Guard & Lazy Host TLS Cert Generation
// ============================================================================

test("certGuard refuses disk persistence when clock < 2024 and rejects pre-2024 mtime/notBefore certs", () => {
  assert.equal(certGuard.MIN_VALID_EPOCH_MS, Date.UTC(2024, 0, 1));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-certguard-"));
  try {
    const epoch1970 = Date.UTC(1970, 0, 1, 0, 5, 0);
    const valid2026 = Date.UTC(2026, 5, 1);

    // 1. Refuses to persist leaf or CA cert when clock is 1970
    const leafSaved1970 = certGuard.savePersistedLeafCert(tmpDir, {
      hostname: "www.youtube.com",
      cert: "CERT-1970",
      key: "KEY-1970",
      notBeforeMs: epoch1970 - 1000,
      notAfterMs: epoch1970 + 86400000
    }, { nowMs: epoch1970 });
    assert.equal(leafSaved1970, false);

    const caSaved1970 = certGuard.savePersistedCaCert(tmpDir, {
      hostname: "axotube-ca",
      cert: "CA-1970",
      key: "CAKEY-1970",
      notBeforeMs: valid2026 - 1000,
      notAfterMs: valid2026 + 86400000
    }, { nowMs: epoch1970 });
    assert.equal(caSaved1970, false);

    // 2. Save a valid 2026 cert, then backdate file mtime to 1970 -> must be rejected!
    const savedValid = certGuard.savePersistedLeafCert(tmpDir, {
      hostname: "www.youtube.com",
      cert: "CERT-2026",
      key: "KEY-2026",
      notBeforeMs: valid2026 - 60000,
      notAfterMs: valid2026 + 86400000
    }, { nowMs: valid2026 });
    assert.equal(savedValid, true);

    const loadedValid = certGuard.loadPersistedLeafCert(tmpDir, {
      hostname: "www.youtube.com",
      nowMs: valid2026
    });
    assert.ok(loadedValid);
    assert.equal(loadedValid.cert, "CERT-2026");

    const filePath = path.join(tmpDir, certGuard.DEFAULT_LEAF_CERT_FILENAME);
    const oldDate = new Date(Date.UTC(2020, 0, 1));
    fs.utimesSync(filePath, oldDate, oldDate);

    const loadedBadMtime = certGuard.loadPersistedLeafCert(tmpDir, {
      hostname: "www.youtube.com",
      nowMs: valid2026
    });
    assert.equal(loadedBadMtime, null, "cert with pre-2024 file mtime must be rejected");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("createLazyHostCertManager generates lazily on demand, keeps ephemeral in-memory during 1970 cold boot, and persists after NTP sync", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-lazycert-"));
  try {
    let currentNow = Date.UTC(1970, 0, 1, 0, 1, 0);
    let genCalls = 0;

    const mgr = certGuard.createLazyHostCertManager({
      caDir: tmpDir,
      now: () => currentNow,
      generateHostCert: (host, ctx) => {
        genCalls += 1;
        return {
          cert: "CERT-" + host + "-" + genCalls,
          key: "KEY-" + host + "-" + genCalls,
          notBeforeMs: ctx.nowMs - 1000,
          notAfterMs: ctx.nowMs + 86400000
        };
      }
    });

    // Zero generation at startup
    assert.equal(genCalls, 0);
    assert.equal(mgr.getStats().generatedCount, 0);

    // Cold-boot 1970 request -> ephemeral in-memory cert, zero disk writes
    const c1 = mgr.getCertForHost("i.ytimg.com");
    assert.equal(genCalls, 1);
    assert.equal(c1.ephemeral, true);
    assert.equal(c1.persisted, false);
    assert.equal(fs.readdirSync(tmpDir).length, 0);

    // Second request while still 1970 -> served from memory cache
    const c2 = mgr.getCertForHost("i.ytimg.com");
    assert.equal(genCalls, 1);
    assert.equal(c2.cert, c1.cert);
    assert.equal(mgr.getStats().memoryHits, 1);

    // NTP syncs to 2026 -> ephemeral cert discarded, fresh cert generated & persisted!
    currentNow = Date.UTC(2026, 6, 15);
    const c3 = mgr.getCertForHost("i.ytimg.com");
    assert.equal(genCalls, 2);
    assert.equal(c3.ephemeral, false);
    assert.equal(c3.persisted, true);
    assert.equal(c3.source, "generated");
    assert.ok(fs.readdirSync(tmpDir).length >= 1);

    // Clear memory cache -> reloads valid cert from disk without regenerating
    mgr.clearMemoryCache();
    const c4 = mgr.getCertForHost("i.ytimg.com");
    assert.equal(genCalls, 2);
    assert.equal(c4.source, "disk");
    assert.equal(c4.cert, c3.cert);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 3. Non-Blocking c-ares DNS Fallback + /api/dns-status & /api/mods-ping
// ============================================================================

test("resilientDnsLookup detects stalled system DNS and falls back to c-ares 1.1.1.1/8.8.8.8 (Resolver & Node 4 resolve4)", async () => {
  // Case A: Modern dns.Resolver available
  let serversSet = null;
  const fakeDnsModern = {
    Resolver: function () {
      this.setServers = (s) => { serversSet = s.slice(); };
      this.resolve4 = (_host, cb) => {
        process.nextTick(() => cb(null, ["142.250.190.46"]));
      };
    }
  };

  const lookupModern = dohResolver.createResilientDnsLookup({
    systemLookup: (_host, _opts, _cb) => {
      // Intentionally stall forever to simulate hung TV system DNS
    },
    systemTimeoutMs: 40,
    caresTimeoutMs: 200,
    dnsModule: fakeDnsModern
  });

  const addrA = await new Promise((resolve, reject) => {
    lookupModern("www.youtube.com", { family: 4 }, (err, address, family) => {
      if (err) reject(err);
      else resolve({ address, family });
    });
  });

  assert.equal(addrA.address, "142.250.190.46");
  assert.equal(addrA.family, 4);
  assert.deepEqual(serversSet, ["1.1.1.1", "8.8.8.8"]);

  const statusA = lookupModern.getDnsStatus();
  assert.equal(statusA.degraded, true);
  assert.equal(statusA.reason, "system_dns_timeout");
  assert.equal(statusA.fallbackActive, true);
  assert.equal(statusA.fallbackServer, "1.1.1.1");
  assert.equal(statusA.failureCount, 1);
  assert.ok(typeof statusA.lastFailureAt === "number" && statusA.lastFailureAt > 0);

  // Case B: Node 4.4.3 fallback (no dns.Resolver, uses dns.setServers + dns.resolve4)
  let node4Servers = null;
  const fakeDnsNode4 = {
    setServers: (s) => { node4Servers = s.slice(); },
    resolve4: (_host, cb) => {
      process.nextTick(() => cb(null, ["142.250.190.78"]));
    }
  };

  const lookupNode4 = dohResolver.createResilientDnsLookup({
    systemLookup: (_host, optsOrCb, maybeCb) => {
      const cb = typeof optsOrCb === "function" ? optsOrCb : maybeCb;
      process.nextTick(() => cb(Object.assign(new Error("EAI_AGAIN"), { code: "EAI_AGAIN" })));
    },
    systemTimeoutMs: 100,
    dnsModule: fakeDnsNode4
  });

  const addrB = await new Promise((resolve, reject) => {
    lookupNode4("i.ytimg.com", (err, address, family) => {
      if (err) reject(err);
      else resolve({ address, family });
    });
  });
  assert.equal(addrB.address, "142.250.190.78");
  assert.equal(addrB.family, 4);
  assert.deepEqual(node4Servers, ["1.1.1.1", "8.8.8.8"]);
});

test("diagnostics routes expose GET /api/dns-status (with X-AxoTube-Dns-Fallback header) and POST/GET /api/mods-ping", async () => {
  const app = httpRouter();
  let degradedState = {
    degraded: true,
    reason: "system_dns_timeout",
    fallbackActive: true,
    fallbackServer: "1.1.1.1",
    lastFailureAt: 1735000000000,
    failureCount: 3
  };
  const modsStore = diagnosticsRoutes.createModsPingStore();
  const fakeDiag = {
    summary: () => ({ ok: true }),
    exportUrl: () => null,
    exportText: () => "",
    lanAddress: () => null,
    qrGif: () => null,
    record: () => {},
    setBundle: () => {},
    setServiceUpdate: () => {},
    setApiStats: () => {},
    getApiStats: () => ({})
  };

  diagnosticsRoutes.mountProxyDiagnosticsRoutes(app, {
    diagnostics: fakeDiag,
    getDnsStatus: () => degradedState,
    modsPingStore: modsStore
  });

  // GET /api/dns-status when degraded
  const dnsRes = await dispatch(app, { url: "/api/dns-status", remoteAddress: "127.0.0.1" });
  assert.equal(dnsRes.status, 200);
  assert.equal(dnsRes.headers["x-axotube-dns-fallback"], "1");
  assert.equal(dnsRes.json.degraded, true);
  assert.equal(dnsRes.json.reason, "system_dns_timeout");
  assert.equal(dnsRes.json.fallbackServer, "1.1.1.1");
  assert.equal(dnsRes.json.failureCount, 3);

  // GET /api/mods-ping before any ping
  const beforePing = await dispatch(app, { url: "/api/mods-ping", remoteAddress: "127.0.0.1" });
  assert.equal(beforePing.status, 200);
  assert.equal(beforePing.json.loaded, false);
  assert.equal(beforePing.json.count, 0);

  // POST /api/mods-ping
  const postPing = await dispatch(app, {
    method: "POST",
    url: "/api/mods-ping",
    remoteAddress: "127.0.0.1",
    headers: { "content-type": "application/json" }
  }, { version: "1.86.0", ts: 1735000001234, ua: "Tizen 4.0" });
  assert.equal(postPing.status, 200);
  assert.equal(postPing.json.ok, true);
  assert.equal(postPing.json.loaded, true);
  assert.equal(postPing.json.version, "1.86.0");
  assert.equal(postPing.json.ts, 1735000001234);
  assert.equal(postPing.json.ua, "Tizen 4.0");
  assert.equal(postPing.json.count, 1);

  // GET /api/mods-ping after ping
  const afterPing = await dispatch(app, { url: "/api/mods-ping", remoteAddress: "127.0.0.1" });
  assert.equal(afterPing.status, 200);
  assert.equal(afterPing.json.loaded, true);
  assert.equal(afterPing.json.version, "1.86.0");
  assert.equal(afterPing.json.count, 1);
});

// ============================================================================
// 4. Separate Thumbnail Asset Socket Pool + One-Shot Retry on Premature Drop
// ============================================================================

test("separate thumbnail asset socket pool isolates asset hosts from YouTube API/video pool", () => {
  assert.notEqual(httpClient.assetHttpsAgent, httpClient.httpsAgent);
  assert.notEqual(httpClient.assetHttpAgent, httpClient.httpAgent);
  assert.equal(httpClient.assetHttpsAgent.maxSockets, 6);
  assert.equal(httpClient.httpsAgent.maxSockets, 24);

  const assetUrls = [
    "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
    "https://yt3.ggpht.com/ytc/avatar.jpg",
    "https://yt3.googleusercontent.com/abc/photo.jpg",
    "https://lh3.googleusercontent.com/xyz/icon.png"
  ];
  for (const u of assetUrls) {
    assert.equal(httpClient.selectAgentForUrl(u), httpClient.assetHttpsAgent, "asset host uses assetHttpsAgent: " + u);
  }

  const apiUrls = [
    "https://www.youtube.com/youtubei/v1/browse",
    "https://youtubei.googleapis.com/youtubei/v1/player",
    "https://rr1---sn-test.googlevideo.com/videoplayback"
  ];
  for (const u of apiUrls) {
    assert.equal(httpClient.selectAgentForUrl(u), httpClient.httpsAgent, "API/video host uses primary httpsAgent: " + u);
  }

  // Legacy Tizen 3-5 UA detection and auto-probing helper
  assert.equal(legacyTlsProxy.isLegacyTizenUserAgent("Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0)"), true);
  assert.equal(legacyTlsProxy.isLegacyTizenUserAgent("Mozilla/5.0 (SMART-TV; LINUX; Tizen 3.0)"), true);
  assert.equal(legacyTlsProxy.isLegacyTizenUserAgent("Mozilla/5.0 (SMART-TV; LINUX; Tizen 5.5)"), true);
  assert.equal(legacyTlsProxy.isLegacyTizenUserAgent("Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0)"), false);

  const helper = legacyTlsProxy.createLegacyTlsProxyHelper({ enabled: false });
  assert.equal(
    helper.shouldAutoProxyAsset({ headers: { "user-agent": "SMART-TV; Tizen 4.0" } }, "https://i.ytimg.com/vi/1/hq.jpg"),
    true
  );
  helper.destroy();
});

test("httpClient performs automatic one-shot retry on premature socket drop before headers for GET/HEAD, but not POST", async () => {
  let getAttempts = 0;
  let postAttempts = 0;

  const rawServer = net.createServer((socket) => {
    socket.once("data", (chunk) => {
      const reqLine = chunk.toString("utf8").split("\r\n")[0] || "";
      if (reqLine.startsWith("GET ")) {
        getAttempts += 1;
        if (getAttempts === 1) {
          // Abruptly reset socket before sending any response headers
          socket.destroy();
          return;
        }
        socket.end("HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 9\r\nConnection: close\r\n\r\nrecovered");
        return;
      }
      if (reqLine.startsWith("POST ")) {
        postAttempts += 1;
        socket.destroy();
      }
    });
  });

  await new Promise((resolve) => rawServer.listen(0, "127.0.0.1", resolve));
  const port = rawServer.address().port;

  try {
    const res = await httpClient("http://127.0.0.1:" + port + "/thumb.jpg", {
      method: "GET",
      agent: false
    });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "recovered");
    assert.equal(getAttempts, 2, "GET should retry exactly once on premature socket drop");

    await assert.rejects(
      httpClient("http://127.0.0.1:" + port + "/mutate", {
        method: "POST",
        body: "{}",
        agent: false
      })
    );
    assert.equal(postAttempts, 1, "POST must not auto-retry on socket drop in httpClient");
  } finally {
    await new Promise((resolve) => rawServer.close(resolve));
  }
});

// ============================================================================
// 5. Strict Node 4.4.3 ES5 Compliance & Zero Em-Dashes Across Assigned Files
// ============================================================================

test("all Track B service/ files are strict Node 4.4.3 ES5 and contain zero em-dashes", () => {
  const files = [
    "service/proxy.js",
    "service/proxy/authHeaders.js",
    "service/httpRouter.js",
    "service/httpClient.js",
    "service/shared/certGuard.cjs",
    "service/shared/dohResolver.cjs",
    "service/shared/legacyTlsProxy.cjs",
    "service/shared/httpUtils.cjs",
    "service/routes/diagnostics.js"
  ];

  const acorn = require("acorn");
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.equal(src.indexOf("\u2014"), -1, rel + " must not contain em-dash");
    assert.equal(/fs\.promises/.test(src), false, rel + " must not use fs.promises");
    assert.doesNotThrow(
      () => acorn.parse(src, { ecmaVersion: 5, sourceType: "script" }),
      rel + " must parse cleanly as strict ES5"
    );
  }
});
