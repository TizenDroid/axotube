const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const EventEmitter = require("node:events");

const ROOT = path.resolve(__dirname, "..");
const acorn = require(path.join(ROOT, "mods", "node_modules", "acorn"));

const dialLib = require(path.join(ROOT, "service", "dialServer.js"));
const dohLib = require(path.join(ROOT, "service", "shared", "dohResolver.cjs"));
const legacyTlsLib = require(path.join(ROOT, "service", "shared", "legacyTlsProxy.cjs"));
const cleanBootLib = require(path.join(ROOT, "service", "shared", "cleanBootRecovery.cjs"));
const fcastLib = require(path.join(ROOT, "service", "fcastReceiver.js"));

// Helper to create mock HTTP req/res/helpers for dialServer.handleHttpRequest
function createMockDialContext(opts = {}) {
  const req = {
    headers: opts.headers || { host: "192.168.1.50:8090" },
    socket: { remoteAddress: opts.remoteAddress || "192.168.1.10" },
  };
  let status = null;
  let resHeaders = {};
  let resBody = "";
  const res = {
    setHeader(k, v) {
      resHeaders[k] = v;
    },
    writeHead(code, hdrs) {
      status = code;
      if (hdrs) Object.assign(resHeaders, hdrs);
    },
    end(body) {
      resBody = body ? String(body) : "";
    },
  };
  const helpers = {
    setCorsHeaders() {},
    sendXml(_req, _res, code, xml, extra) {
      status = code;
      resHeaders["Content-Type"] = "application/xml; charset=utf-8";
      if (extra) Object.assign(resHeaders, extra);
      resBody = xml;
    },
    sendJson(_req, _res, code, obj) {
      status = code;
      resHeaders["Content-Type"] = "application/json";
      resBody = JSON.stringify(obj);
    },
    readRawBody(_req, cb) {
      cb(null, opts.rawBody || "");
    },
  };
  return {
    req,
    res,
    helpers,
    getResult: () => ({ status, headers: resHeaders, body: resBody }),
  };
}

// ============================================================================
// 1. DIAL Server SSRF/LAN Hardening & Warm Reliability
// ============================================================================

test("dialServer: isPrivateLanIp accepts RFC1918/loopback/ULA and rejects metadata & public IPs", () => {
  // Accepted LAN / loopback
  assert.equal(dialLib.isPrivateLanIp("192.168.1.5"), true);
  assert.equal(dialLib.isPrivateLanIp("10.0.0.2"), true);
  assert.equal(dialLib.isPrivateLanIp("172.16.0.1"), true);
  assert.equal(dialLib.isPrivateLanIp("172.31.255.254"), true);
  assert.equal(dialLib.isPrivateLanIp("127.0.0.1"), true);
  assert.equal(dialLib.isPrivateLanIp("::1"), true);
  assert.equal(dialLib.isPrivateLanIp("fc00::1"), true);
  assert.equal(dialLib.isPrivateLanIp("fd12:3456:789a::1"), true);
  assert.equal(dialLib.isPrivateLanIp("::ffff:192.168.1.5"), true);
  assert.equal(dialLib.isPrivateLanIp("::ffff:10.0.0.1"), true);

  // Rejected cloud metadata, link-local, public, and malformed IPs
  assert.equal(dialLib.isPrivateLanIp("169.254.169.254"), false);
  assert.equal(dialLib.isPrivateLanIp("169.254.169.254", { allowLinkLocal: true }), false);
  assert.equal(dialLib.isPrivateLanIp("169.254.10.5"), false);
  assert.equal(dialLib.isPrivateLanIp("169.254.10.5", { allowLinkLocal: true }), true);
  assert.equal(dialLib.isPrivateLanIp("8.8.8.8"), false);
  assert.equal(dialLib.isPrivateLanIp("1.1.1.1"), false);
  assert.equal(dialLib.isPrivateLanIp("172.32.0.1"), false);
  assert.equal(dialLib.isPrivateLanIp("::ffff:8.8.8.8"), false);
  assert.equal(dialLib.isPrivateLanIp("::ffff:169.254.169.254"), false);
  assert.equal(dialLib.isPrivateLanIp("0177.0.0.1"), false);
  assert.equal(dialLib.isPrivateLanIp(""), false);
});

test("dialServer: rejects external Origin, DNS-rebinding Host, and non-LAN client with 403", () => {
  const srv = dialLib.createDialServer({ friendlyName: "AxoTube TV", enableSsdp: false });

  // External Origin -> 403
  const ctxOrigin = createMockDialContext({
    headers: { host: "192.168.1.50:8090", origin: "https://evil.example.com" },
    remoteAddress: "192.168.1.10",
  });
  assert.equal(srv.handleHttpRequest("GET", "/apps/YouTube", ctxOrigin.req, ctxOrigin.res, ctxOrigin.helpers), true);
  assert.equal(ctxOrigin.getResult().status, 403);

  // DNS-rebinding Host -> 403
  const ctxHost = createMockDialContext({
    headers: { host: "rebind.attacker.com:8090" },
    remoteAddress: "192.168.1.10",
  });
  assert.equal(srv.handleHttpRequest("GET", "/ssdp/device-desc.xml", ctxHost.req, ctxHost.res, ctxHost.helpers), true);
  assert.equal(ctxHost.getResult().status, 403);

  // External Referer -> 403
  const ctxRef = createMockDialContext({
    headers: { host: "192.168.1.50:8090", referer: "https://phishing.test/cast" },
    remoteAddress: "192.168.1.10",
  });
  assert.equal(srv.handleHttpRequest("POST", "/apps/YouTube", ctxRef.req, ctxRef.res, ctxRef.helpers), true);
  assert.equal(ctxRef.getResult().status, 403);

  // Non-LAN remote IP -> 403
  const ctxRemote = createMockDialContext({
    headers: { host: "192.168.1.50:8090" },
    remoteAddress: "8.8.8.8",
  });
  assert.equal(srv.handleHttpRequest("GET", "/apps/YouTube", ctxRemote.req, ctxRemote.res, ctxRemote.helpers), true);
  assert.equal(ctxRemote.getResult().status, 403);

  // Valid LAN request -> 200
  const ctxOk = createMockDialContext({
    headers: { host: "192.168.1.50:8090", origin: "http://192.168.1.10:3000" },
    remoteAddress: "192.168.1.10",
  });
  assert.equal(srv.handleHttpRequest("GET", "/apps/YouTube", ctxOk.req, ctxOk.res, ctxOk.helpers), true);
  assert.equal(ctxOk.getResult().status, 200);
});

test("dialServer: escapeXml, sanitizeDialLaunchParams, 8KB body limit, and warm state transitions", () => {
  assert.equal(
    dialLib.escapeXml('<script attr="x">&\'test\x00</script>'),
    "&lt;script attr=&quot;x&quot;&gt;&amp;&apos;test&lt;/script&gt;"
  );

  const sanitized = dialLib.sanitizeDialLaunchParams({
    v: "dQw4w9WgXcQ",
    t: "1m30s",
    list: "PL_123-abc",
    pairingCode: "PAIR_9876",
    theme: "cl",
    evilParam: "<injected/>",
    vBad: "<script>alert(1)</script>",
  });
  assert.deepEqual(sanitized, {
    v: "dQw4w9WgXcQ",
    t: "1m30s",
    list: "PL_123-abc",
    pairingCode: "PAIR_9876",
    theme: "cl",
  });

  // Malicious value in whitelisted key is rejected
  const rejectedBad = dialLib.sanitizeDialLaunchParams({ v: "abc<script>", t: "12;rm" });
  assert.deepEqual(rejectedBad, {});

  let launchedPayload = null;
  const srv = dialLib.createDialServer({
    friendlyName: "AxoTube <Living & Room>",
    enableSsdp: false,
    onLaunch: function (raw, parsed) {
      launchedPayload = { raw, parsed };
    },
  });

  // Device XML properly escapes friendlyName
  const ctxDesc = createMockDialContext();
  srv.handleHttpRequest("GET", "/ssdp/device-desc.xml", ctxDesc.req, ctxDesc.res, ctxDesc.helpers);
  assert.equal(ctxDesc.getResult().status, 200);
  assert.match(ctxDesc.getResult().body, /AxoTube &lt;Living &amp; Room&gt;/);

  // Oversized POST body (> 8KB) -> 413
  const ctxBig = createMockDialContext({ rawBody: "v=" + "a".repeat(9000) });
  srv.handleHttpRequest("POST", "/apps/YouTube", ctxBig.req, ctxBig.res, ctxBig.helpers);
  assert.equal(ctxBig.getResult().status, 413);

  // Valid POST -> stopped -> running
  const ctxPost = createMockDialContext({ rawBody: "v=dQw4w9WgXcQ&t=42&evil=<tag>" });
  srv.handleHttpRequest("POST", "/apps/YouTube", ctxPost.req, ctxPost.res, ctxPost.helpers);
  assert.equal(ctxPost.getResult().status, 201);
  assert.equal(srv.getYouTubeApp().state, "running");
  assert.deepEqual(launchedPayload.parsed, { v: "dQw4w9WgXcQ", t: "42" });
  assert.deepEqual(srv.getLastLaunchPayload().params, { v: "dQw4w9WgXcQ", t: "42" });

  // Warm hide -> hidden (keeps run link & lastLaunchPayload)
  const ctxHide = createMockDialContext();
  srv.handleHttpRequest("POST", "/apps/YouTube/run/hide", ctxHide.req, ctxHide.res, ctxHide.helpers);
  assert.equal(ctxHide.getResult().status, 200);
  assert.equal(srv.getWarmState().state, "hidden");

  const ctxAppHidden = createMockDialContext();
  srv.handleHttpRequest("GET", "/apps/YouTube", ctxAppHidden.req, ctxAppHidden.res, ctxAppHidden.helpers);
  assert.match(ctxAppHidden.getResult().body, /<state>hidden<\/state>/);
  assert.match(ctxAppHidden.getResult().body, /<link rel="run" href="run"\/>/);

  // DELETE -> stopped
  const ctxDel = createMockDialContext();
  srv.handleHttpRequest("DELETE", "/apps/YouTube/run", ctxDel.req, ctxDel.res, ctxDel.helpers);
  assert.equal(ctxDel.getResult().status, 200);
  assert.equal(srv.getWarmState().state, "stopped");
  assert.equal(srv.getLastLaunchPayload().params.v, "dQw4w9WgXcQ");
});

// ============================================================================
// 2. DoH Resolver (Cloudflare/Google JSON, TTL Cache, Dedup, Fallback)
// ============================================================================

test("dohResolver: mocked HTTPS JSON lookup, TTL cache, in-flight dedup, and dns.lookup fallback", async () => {
  let nowMs = 1000000;
  let httpsCalls = 0;

  function mockHttpsRequest(reqOpts, onRes) {
    httpsCalls += 1;
    const req = new EventEmitter();
    req.abort = () => {};
    req.end = () => {
      setTimeout(() => {
        const res = new EventEmitter();
        res.statusCode = 200;
        res.resume = () => {};
        onRes(res);
        const payload = JSON.stringify({
          Status: 0,
          Answer: [
            { name: "www.youtube.com.", type: 5, TTL: 60, data: "youtube-ui.l.google.com." },
            { name: "youtube-ui.l.google.com.", type: 1, TTL: 120, data: "142.250.190.46" },
          ],
        });
        res.emit("data", Buffer.from(payload, "utf8"));
        res.emit("end");
      }, 15);
    };
    return req;
  }

  let dnsCalls = 0;
  function mockDnsLookup(host, _opts, cb) {
    dnsCalls += 1;
    cb(null, "216.58.214.14", 4);
  }

  const resolver = dohLib.createDohResolver({
    httpsRequest: mockHttpsRequest,
    dnsLookup: mockDnsLookup,
    now: () => nowMs,
    timeoutMs: 100,
  });

  // In-flight dedup: 3 concurrent lookups trigger only 1 HTTPS call
  const results = await Promise.all([
    new Promise((resolve, reject) => resolver.resolve4("www.youtube.com", (e, ip) => (e ? reject(e) : resolve(ip)))),
    new Promise((resolve, reject) => resolver.resolve4("www.youtube.com", (e, ip) => (e ? reject(e) : resolve(ip)))),
    new Promise((resolve, reject) => resolver.resolve4("www.youtube.com", (e, ip) => (e ? reject(e) : resolve(ip)))),
  ]);
  assert.deepEqual(results, ["142.250.190.46", "142.250.190.46", "142.250.190.46"]);
  assert.equal(httpsCalls, 1);
  assert.equal(resolver.getStats().deduped, 2);

  // Cached hit within TTL (120s)
  nowMs += 60 * 1000;
  const cachedIp = await new Promise((resolve, reject) =>
    resolver.resolve4("www.youtube.com", (e, ip) => (e ? reject(e) : resolve(ip)))
  );
  assert.equal(cachedIp, "142.250.190.46");
  assert.equal(httpsCalls, 1);
  assert.equal(resolver.getStats().hits, 1);

  // After TTL expires, triggers fresh lookup
  nowMs += 70 * 1000;
  await new Promise((resolve, reject) =>
    resolver.resolve4("www.youtube.com", (e, ip) => (e ? reject(e) : resolve(ip)))
  );
  assert.equal(httpsCalls, 2);

  // Fallback to dns.lookup when all DoH providers time out / fail
  const failingResolver = dohLib.createDohResolver({
    httpsRequest: () => {
      const req = new EventEmitter();
      req.abort = () => {};
      req.end = () => {
        // Never responds -> triggers timeoutMs
      };
      return req;
    },
    dnsLookup: mockDnsLookup,
    timeoutMs: 25,
  });

  const fallbackIp = await new Promise((resolve, reject) =>
    failingResolver.resolve4("fallback.youtube.com", (e, ip) => (e ? reject(e) : resolve(ip)))
  );
  assert.equal(fallbackIp, "216.58.214.14");
  assert.equal(dnsCalls, 1);
  assert.equal(failingResolver.getStats().dnsFallbacks, 1);
  assert.equal(failingResolver.getStats().dohFailures, 1);

  failingResolver.clearCache();
  assert.equal(failingResolver.getStats().cacheSize, 0);
});

// ============================================================================
// 3. Legacy TLS Proxy Helper
// ============================================================================

test("legacyTlsProxy: allowlists YouTube/Google/SponsorBlock hosts, rejects others, builds TLS options", () => {
  // Allowed hosts
  assert.equal(legacyTlsLib.isAllowedLegacyProxyHost("www.youtube.com"), true);
  assert.equal(legacyTlsLib.isAllowedLegacyProxyHost("https://youtubei.googleapis.com/youtubei/v1/player"), true);
  assert.equal(legacyTlsLib.isAllowedLegacyProxyHost("rr3---sn-ab5l6nzy.googlevideo.com:443"), true);
  assert.equal(legacyTlsLib.isAllowedLegacyProxyHost("i.ytimg.com"), true);
  assert.equal(legacyTlsLib.isAllowedLegacyProxyHost("sponsor.ajay.app"), true);
  assert.equal(legacyTlsLib.isAllowedLegacyProxyHost("returnyoutubedislikeapi.com"), true);

  // Blocked hosts
  assert.equal(legacyTlsLib.isAllowedLegacyProxyHost("evil.com"), false);
  assert.equal(legacyTlsLib.isAllowedLegacyProxyHost("youtube.com.evil.com"), false);
  assert.equal(legacyTlsLib.isAllowedLegacyProxyHost("169.254.169.254"), false);
  assert.equal(legacyTlsLib.isAllowedLegacyProxyHost("127.0.0.1"), false);
  assert.equal(legacyTlsLib.isAllowedLegacyProxyHost(""), false);

  const helper = legacyTlsLib.createLegacyTlsProxyHelper({ enabled: true });
  const srvOpts = helper.getServerOptions({ key: "KEY", cert: "CERT" });
  assert.equal(srvOpts.key, "KEY");
  assert.equal(srvOpts.cert, "CERT");
  assert.equal(srvOpts.honorCipherOrder, true);
  assert.match(srvOpts.ciphers, /ECDHE-RSA-AES128-GCM-SHA256/);

  const upOpts = helper.getUpstreamOptions("www.youtube.com");
  assert.equal(upOpts.host, "www.youtube.com");
  assert.equal(upOpts.servername, "www.youtube.com");
  assert.equal(upOpts.port, 443);
  assert.equal(upOpts.rejectUnauthorized, true);

  assert.throws(
    () => helper.getUpstreamOptions("evil.example.com"),
    (err) => err && err.code === "EHOSTNOTALLOWED"
  );

  const diag = helper.getDiagnostics();
  assert.equal(diag.enabled, true);
  assert.equal(diag.allowedConnections, 1);
  assert.equal(diag.blockedConnections, 1);
  assert.equal(diag.lastBlockedHost, "evil.example.com");
});

// ============================================================================
// 4. Clean-Boot Recovery Helper
// ============================================================================

test("cleanBootRecovery: removes corrupted certs/caches, backs up corrupted config, preserves auth", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-cleanboot-"));
  try {
    // Seed certs, cache, corrupted config, and auth files
    fs.writeFileSync(path.join(tmpDir, "ca.pem"), "CORRUPT_CA");
    fs.writeFileSync(path.join(tmpDir, "leaf.pem"), "CORRUPT_LEAF");
    fs.mkdirSync(path.join(tmpDir, "bundle-cache"));
    fs.writeFileSync(path.join(tmpDir, "bundle-cache", "stale.js"), "old");
    fs.mkdirSync(path.join(tmpDir, "proxy-cache"));
    fs.writeFileSync(path.join(tmpDir, "proxy-cache", "item.bin"), "old");
    fs.writeFileSync(path.join(tmpDir, "config.json"), "{ corrupted json !!!");
    fs.writeFileSync(path.join(tmpDir, "auth.json"), JSON.stringify({ token: "secret-keep-me" }));
    fs.writeFileSync(path.join(tmpDir, "cookies.json"), JSON.stringify({ sid: "cookie-keep-me" }));

    const report = cleanBootLib.runCleanBootRecovery({
      dataDir: tmpDir,
      defaultConfig: { sponsorBlock: true, deArrow: false },
      now: () => 1700000000000,
    });

    assert.equal(report.ok, true);
    assert.equal(report.configReset, true);
    assert.equal(report.authCleared, false);
    assert.ok(report.backupPath && fs.existsSync(report.backupPath));
    assert.equal(fs.readFileSync(report.backupPath, "utf8"), "{ corrupted json !!!");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmpDir, "config.json"), "utf8")), {
      sponsorBlock: true,
      deArrow: false,
    });

    // Certs & caches removed
    assert.equal(fs.existsSync(path.join(tmpDir, "ca.pem")), false);
    assert.equal(fs.existsSync(path.join(tmpDir, "leaf.pem")), false);
    assert.equal(fs.existsSync(path.join(tmpDir, "bundle-cache", "stale.js")), false);
    assert.equal(fs.existsSync(path.join(tmpDir, "proxy-cache", "item.bin")), false);

    // Auth files preserved
    assert.equal(fs.existsSync(path.join(tmpDir, "auth.json")), true);
    assert.equal(fs.existsSync(path.join(tmpDir, "cookies.json")), true);
    assert.ok(report.preservedFiles.some((p) => p.endsWith("auth.json")));
    assert.ok(report.preservedFiles.some((p) => p.endsWith("cookies.json")));

    // Explicit includeAuth: true clears auth files while preserving valid config
    const report2 = cleanBootLib.runCleanBootRecovery({
      dataDir: tmpDir,
      includeAuth: true,
    });
    assert.equal(report2.ok, true);
    assert.equal(report2.authCleared, true);
    assert.equal(report2.configReset, false);
    assert.equal(fs.existsSync(path.join(tmpDir, "auth.json")), false);
    assert.equal(fs.existsSync(path.join(tmpDir, "cookies.json")), false);
    assert.ok(report2.preservedFiles.some((p) => p.endsWith("config.json")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 5. Opt-in FCast v4 Receiver (TCP Binary Framing & Local Media URL Validator)
// ============================================================================

test("fcastReceiver: stays disabled unless enableFcastReceiver is true, and validates media URLs", async () => {
  const disabled = fcastLib.createFcastReceiver({ port: 0 });
  const started = await new Promise((resolve, reject) =>
    disabled.start((err, ok) => (err ? reject(err) : resolve(ok)))
  );
  assert.equal(started, false);
  assert.equal(disabled.isRunning(), false);

  assert.equal(fcastLib.isAllowedLocalMediaUrl("http://192.168.1.25:8096/Items/1/Download"), true);
  assert.equal(fcastLib.isAllowedLocalMediaUrl("https://cdn.example.com/video.mp4"), true);
  assert.equal(fcastLib.isAllowedLocalMediaUrl("http://169.254.169.254/latest/meta-data"), false);
  assert.equal(fcastLib.isAllowedLocalMediaUrl("http://metadata.google.internal/computeMetadata/v1/"), false);
  assert.equal(fcastLib.isAllowedLocalMediaUrl("file:///etc/passwd"), false);
  assert.equal(fcastLib.isAllowedLocalMediaUrl("javascript:alert(1)"), false);
  assert.equal(fcastLib.isAllowedLocalMediaUrl("https://cdn.example.com/video.mp4", { lanOnly: true }), false);
  assert.equal(fcastLib.isAllowedLocalMediaUrl("http://192.168.1.25:8096/stream.mp4", { lanOnly: true }), true);
});

test("fcastReceiver: real TCP binary framing for Ping, Version, Initial, Play (valid + SSRF), Pause, Resume, Seek, SetSpeed, SetVolume, Stop", async () => {
  const receiver = fcastLib.createFcastReceiver({
    enableFcastReceiver: true,
    port: 0,
    host: "127.0.0.1",
    displayName: "AxoTube Living Room",
  });

  const events = [];
  const rejected = [];
  receiver.on("command", (cmd) => events.push(cmd));
  receiver.on("rejected", (info) => rejected.push(info));

  const started = await new Promise((resolve, reject) =>
    receiver.start((err, ok) => (err ? reject(err) : resolve(ok)))
  );
  assert.equal(started, true);
  const port = receiver.getPort();
  assert.ok(port > 0);

  const client = net.createConnection({ host: "127.0.0.1", port });
  let recvBuf = Buffer.alloc(0);
  const receivedFrames = [];
  let frameWaiters = [];

  client.on("data", (chunk) => {
    recvBuf = Buffer.concat([recvBuf, chunk]);
    const decoded = fcastLib.decodeFrames(recvBuf);
    recvBuf = decoded.remainder;
    for (const f of decoded.frames) {
      receivedFrames.push(f);
    }
    while (frameWaiters.length && receivedFrames.length) {
      const waiter = frameWaiters.shift();
      waiter(receivedFrames.shift());
    }
  });

  function nextFrame() {
    if (receivedFrames.length) return Promise.resolve(receivedFrames.shift());
    return new Promise((resolve) => frameWaiters.push(resolve));
  }

  try {
    await new Promise((resolve) => client.once("connect", resolve));

    // Ping (12) -> Pong (13)
    client.write(fcastLib.encodeFrame(fcastLib.OPCODES.PING));
    const pong = await nextFrame();
    assert.equal(pong.opcode, fcastLib.OPCODES.PONG);

    // Version (11) -> Version { version: 4 }
    client.write(fcastLib.encodeFrame(fcastLib.OPCODES.VERSION, { version: 4 }));
    const ver = await nextFrame();
    assert.equal(ver.opcode, fcastLib.OPCODES.VERSION);
    assert.equal(ver.body.version, 4);

    // Initial (14) -> v4 capabilities
    client.write(fcastLib.encodeFrame(fcastLib.OPCODES.INITIAL, { displayName: "Phone" }));
    const initFrame = await nextFrame();
    assert.equal(initFrame.opcode, fcastLib.OPCODES.INITIAL);
    assert.equal(initFrame.body.version, 4);
    assert.equal(initFrame.body.capabilities.localMedia, true);

    // Play (1) with SSRF metadata URL -> PlaybackError (9), state remains idle
    client.write(
      fcastLib.encodeFrame(fcastLib.OPCODES.PLAY, {
        container: "video/mp4",
        url: "http://169.254.169.254/latest/meta-data",
      })
    );
    const errFrame = await nextFrame();
    assert.equal(errFrame.opcode, fcastLib.OPCODES.PLAYBACK_ERROR);
    assert.equal(receiver.getPlaybackState().state, "idle");
    assert.equal(rejected.length, 1);

    // Play (1) with valid LAN media URL -> PlaybackUpdate (6)
    client.write(
      fcastLib.encodeFrame(fcastLib.OPCODES.PLAY, {
        container: "video/mp4",
        url: "http://192.168.1.25:8096/movie.mp4",
        time: 12.5,
        speed: 1.25,
        metadata: { title: "Local Movie" },
      })
    );
    const playUpd = await nextFrame();
    assert.equal(playUpd.opcode, fcastLib.OPCODES.PLAYBACK_UPDATE);
    assert.equal(playUpd.body.state, 1);
    assert.equal(receiver.getPlaybackState().state, "playing");
    assert.equal(receiver.getPlaybackState().url, "http://192.168.1.25:8096/movie.mp4");
    assert.equal(receiver.getPlaybackState().time, 12.5);
    assert.equal(receiver.getPlaybackState().speed, 1.25);

    // Pause (2)
    client.write(fcastLib.encodeFrame(fcastLib.OPCODES.PAUSE));
    const pauseUpd = await nextFrame();
    assert.equal(pauseUpd.body.state, 2);
    assert.equal(receiver.getPlaybackState().state, "paused");

    // Resume (3)
    client.write(fcastLib.encodeFrame(fcastLib.OPCODES.RESUME));
    const resumeUpd = await nextFrame();
    assert.equal(resumeUpd.body.state, 1);
    assert.equal(receiver.getPlaybackState().state, "playing");

    // Seek (5)
    client.write(fcastLib.encodeFrame(fcastLib.OPCODES.SEEK, { time: 95 }));
    const seekUpd = await nextFrame();
    assert.equal(seekUpd.body.time, 95);
    assert.equal(receiver.getPlaybackState().time, 95);

    // SetSpeed (10)
    client.write(fcastLib.encodeFrame(fcastLib.OPCODES.SET_SPEED, { speed: 1.5 }));
    const speedUpd = await nextFrame();
    assert.equal(speedUpd.body.speed, 1.5);
    assert.equal(receiver.getPlaybackState().speed, 1.5);

    // SetVolume (8)
    client.write(fcastLib.encodeFrame(fcastLib.OPCODES.SET_VOLUME, { volume: 0.65 }));
    const volUpd = await nextFrame();
    assert.equal(volUpd.opcode, fcastLib.OPCODES.VOLUME_UPDATE);
    assert.equal(volUpd.body.volume, 0.65);
    assert.equal(receiver.getPlaybackState().volume, 0.65);

    // Stop (4)
    client.write(fcastLib.encodeFrame(fcastLib.OPCODES.STOP));
    const stopUpd = await nextFrame();
    assert.equal(stopUpd.body.state, 0);
    assert.equal(receiver.getPlaybackState().state, "idle");
    assert.equal(receiver.getPlaybackState().url, null);

    const cmdTypes = events.map((e) => e.type);
    assert.deepEqual(cmdTypes, ["version", "initial", "play", "pause", "resume", "seek", "setSpeed", "setVolume", "stop"]);
  } finally {
    client.destroy();
    await new Promise((resolve) => receiver.stop(resolve));
  }
});

// ============================================================================
// 6. Strict ES5 / Node 4.4.3 Syntax Check on All Batch 4A Service Files
// ============================================================================

const SERVICE_FILES = [
  "service/dialServer.js",
  "service/shared/dohResolver.cjs",
  "service/shared/legacyTlsProxy.cjs",
  "service/shared/cleanBootRecovery.cjs",
  "service/fcastReceiver.js",
];

for (const rel of SERVICE_FILES) {
  test(`ES5 / Node 4.4.3 strict compliance: ${rel}`, () => {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.doesNotThrow(() => acorn.parse(src, { ecmaVersion: 5 }), `${rel} must parse cleanly as ES5`);
    assert.doesNotMatch(src, /\bconst\s+/, `${rel} must not use const`);
    assert.doesNotMatch(src, /\blet\s+/, `${rel} must not use let`);
    assert.doesNotMatch(src, /=>/, `${rel} must not use arrow functions`);
    assert.doesNotMatch(src, /`/, `${rel} must not use template literals`);
    assert.doesNotMatch(src, /\basync\s+/, `${rel} must not use async`);
    assert.doesNotMatch(src, /\bBuffer\.from\b/, `${rel} must not use Buffer.from`);
    assert.doesNotMatch(src, /\bObject\.(values|entries)\b/, `${rel} must not use Object.values/entries`);
    assert.equal(src.indexOf("\u2014"), -1, `${rel} must not contain em-dashes`);
  });
}
