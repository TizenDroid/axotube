"use strict";

// Comprehensive verification suite for AxoTube's hardened Samsung Tizen SDB + CDP
// direct userScript.js injection pipeline (Tizen 3-9, Node 4 ES5).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
const acorn = require("acorn");
const sdb = require(path.join(ROOT, "service", "cdp", "sdb.js"));
const ws = require(path.join(ROOT, "service", "cdp", "websocket.js"));
const cdp = require(path.join(ROOT, "service", "cdp", "cdp.js"));
const launcher = require(path.join(ROOT, "service", "cdp", "launcher.js"));

const { A_CNXN, A_AUTH, A_OPEN, A_OKAY, A_WRTE, A_CLSE } = sdb.SDB_COMMANDS;

function trackServer(server) {
  const sockets = new Set();
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  server.killAll = () => new Promise((resolve) => {
    for (const s of sockets) s.destroy();
    server.close(() => resolve());
  });
  return server;
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

function serverWsFrame(opcode, payload, fin) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload || ""), "utf8");
  const len = data.length;
  let head;
  if (len < 126) {
    head = Buffer.alloc(2);
    head[1] = len;
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[1] = 127;
    head.writeUInt32BE(Math.floor(len / 4294967296), 2);
    head.writeUInt32BE(len % 4294967296, 6);
  }
  head[0] = (fin === false ? 0 : 0x80) | opcode;
  return Buffer.concat([head, data]);
}

// ---------------------------------------------------------------------------
// 1. Node 4 ES5 syntax verification
// ---------------------------------------------------------------------------

test("all 4 files in service/cdp/ parse cleanly with acorn ecmaVersion 5", () => {
  const files = [
    "service/cdp/sdb.js",
    "service/cdp/websocket.js",
    "service/cdp/cdp.js",
    "service/cdp/launcher.js",
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.doesNotThrow(() => acorn.parse(src, { ecmaVersion: 5 }), rel + " must be valid ES5");
  }
});

// ---------------------------------------------------------------------------
// 2. SDB Protocol Hardening (binary CNXN, maxdata, A_OKAY pacing, A_AUTH, port parsing, retries)
// ---------------------------------------------------------------------------

test("SDB parseDebugPort handles all Tizen 3-9 output variants, ANSI noise, and never confuses PID with port", () => {
  assert.equal(sdb.parseDebugPort("successfully launched pid = 15900 with debug 1 port: 37846\r\n"), 37846);
  assert.equal(sdb.parseDebugPort("successfully launched pid = 3159 with debug 1 \x1b[38;5;48mport: 35668\x1b[0m\n"), 35668);
  assert.equal(sdb.parseDebugPort("debug mode\npid = 12915\nport = 41234\n"), 41234);
  assert.equal(sdb.parseDebugPort("debug : 9222"), 9222);
  assert.equal(sdb.parseDebugPort("debug  :  26101\n"), 26101);
  assert.equal(sdb.parseDebugPort("successfully launched pid = 5942 with debug 0\n"), null);
  assert.equal(sdb.parseDebugPort("shell output: 1234"), null);
  assert.equal(sdb.parseDebugPort("debug : 99999"), null);
  assert.equal(sdb.parseDebugPort("debug : 80"), null);
});

test("SDB binary CNXN handshake negotiates remote maxdata (4096) and paces A_WRTE chunks on A_OKAY", async () => {
  const receivedWrites = [];
  let inFlightWithoutOkay = 0;
  let openCommand = null;

  const server = trackServer(net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const parsed = sdb.decodePackets(buf);
      buf = parsed.rest;
      for (const pkt of parsed.packets) {
        if (pkt.command === A_CNXN) {
          // Simulate Tizen 3/4/5 clamping maxdata to 4096 bytes.
          socket.write(sdb.encodePacket(A_CNXN, 0x01000000, 4096, "device::UN55MU6300::0\0"));
        } else if (pkt.command === A_OPEN) {
          openCommand = pkt.data.toString("utf8").replace(/\0+$/, "");
          socket.write(sdb.encodePacket(A_OKAY, 77, pkt.arg0, null));
        } else if (pkt.command === A_WRTE) {
          assert.ok(pkt.data.length <= 4096, "WRTE chunk must respect negotiated 4096 maxdata, got " + pkt.data.length);
          inFlightWithoutOkay += 1;
          assert.equal(inFlightWithoutOkay, 1, "client must wait for A_OKAY before sending next A_WRTE chunk");
          receivedWrites.push(pkt.data);
          setTimeout(() => {
            inFlightWithoutOkay -= 1;
            if (!socket.destroyed) {
              socket.write(sdb.encodePacket(A_OKAY, 77, pkt.arg0, null));
              if (receivedWrites.length === 3) {
                socket.write(sdb.encodePacket(A_WRTE, 77, pkt.arg0, "successfully launched pid = 4421 with debug 1 port: 44123\r\n"));
                socket.write(sdb.encodePacket(A_CLSE, 77, pkt.arg0, null));
              }
            }
          }, 10);
        }
      }
    });
  }));

  const port = await listen(server);
  const bigPayload = Buffer.alloc(10000, 0x42); // 10000 bytes -> 4096 + 4096 + 1808 = 3 chunks
  const result = await new Promise((resolve, reject) => {
    sdb.runBinaryCommand("shell:0 debug axotubeapp.AxoTubeStandalone", {
      host: "127.0.0.1",
      port: port,
      maxdata: 262144,
      stdin: bigPayload,
      timeoutMs: 5000,
    }, (err, res) => (err ? reject(err) : resolve(res)));
  });

  await server.killAll();
  assert.equal(openCommand, "shell:0 debug axotubeapp.AxoTubeStandalone");
  assert.equal(result.maxdata, 4096);
  assert.equal(result.banner, "device::UN55MU6300::0");
  assert.equal(receivedWrites.length, 3);
  assert.deepEqual(receivedWrites.map((b) => b.length), [4096, 4096, 1808]);
  assert.equal(sdb.parseDebugPort(result.output), 44123);
});

test("SDB binary debugLaunch detects A_AUTH RSA challenge immediately with clear Tizen 7+ diagnostic", async () => {
  const server = trackServer(net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const parsed = sdb.decodePackets(buf);
      buf = parsed.rest;
      for (const pkt of parsed.packets) {
        if (pkt.command === A_CNXN) {
          socket.write(sdb.encodePacket(A_AUTH, 1, 0, Buffer.alloc(20, 0xaa)));
        }
      }
    });
  }));

  const port = await listen(server);
  const started = Date.now();
  const { err, debugPort } = await new Promise((resolve) => {
    sdb.debugLaunch("axotubeapp.AxoTubeStandalone", {
      port: port,
      protocol: "binary",
      timeoutMs: 5000,
    }, (e, p) => resolve({ err: e, debugPort: p }));
  });
  const elapsed = Date.now() - started;
  await server.killAll();

  assert.equal(debugPort, null);
  assert.ok(err, "expected A_AUTH error");
  assert.equal(err.code, "SDB_AUTH_REQUIRED");
  assert.equal(err.stage, "auth");
  assert.match(err.message, /RSA authentication/i);
  assert.ok(elapsed < 2000, "must fail immediately instead of hanging until timeout");
});

test("SDB binary debugLaunch handles timeout + automatic retry on transient connection reset", async () => {
  let attempts = 0;
  const server = trackServer(net.createServer((socket) => {
    attempts += 1;
    let buf = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const parsed = sdb.decodePackets(buf);
      buf = parsed.rest;
      for (const pkt of parsed.packets) {
        if (attempts === 1) {
          // First attempt stalls / drops abruptly (half-open/reset).
          socket.destroy();
          return;
        }
        if (pkt.command === A_CNXN) {
          socket.write(sdb.encodePacket(A_CNXN, 0x01000000, 262144, "device::QN55Q60D::0\0"));
        } else if (pkt.command === A_OPEN) {
          socket.write(sdb.encodePacket(A_OKAY, 5, pkt.arg0, null));
          socket.write(sdb.encodePacket(A_WRTE, 5, pkt.arg0, "successfully launched pid = 9001 with debug 1 port: 39111\n"));
        }
      }
    });
  }));

  const port = await listen(server);
  const { err, debugPort, meta } = await new Promise((resolve) => {
    sdb.debugLaunch("axotubeapp.AxoTubeStandalone", {
      port: port,
      protocol: "binary",
      retries: 1,
      retryDelayMs: 20,
      keepOpenMs: 0,
      timeoutMs: 2000,
    }, (e, p, m) => resolve({ err: e, debugPort: p, meta: m }));
  });
  await server.killAll();

  assert.equal(err, null);
  assert.equal(attempts, 2);
  assert.equal(debugPort, 39111);
  assert.equal(meta.protocol, "binary");
});

test("SDB binary debugLaunch kills and relaunches app when reply reports already running", async () => {
  const openedCommands = [];
  const server = trackServer(net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const parsed = sdb.decodePackets(buf);
      buf = parsed.rest;
      for (const pkt of parsed.packets) {
        if (pkt.command === A_CNXN) {
          socket.write(sdb.encodePacket(A_CNXN, 0x01000000, 65536, "device::TV::0\0"));
        } else if (pkt.command === A_OPEN) {
          const cmd = pkt.data.toString("utf8").replace(/\0+$/, "");
          openedCommands.push(cmd);
          socket.write(sdb.encodePacket(A_OKAY, 9, pkt.arg0, null));
          if (openedCommands.length === 1) {
            socket.write(sdb.encodePacket(A_WRTE, 9, pkt.arg0, "app is already running\n"));
            socket.write(sdb.encodePacket(A_CLSE, 9, pkt.arg0, null));
          } else if (cmd.indexOf("was_kill") !== -1) {
            socket.write(sdb.encodePacket(A_WRTE, 9, pkt.arg0, "killed\n"));
            socket.write(sdb.encodePacket(A_CLSE, 9, pkt.arg0, null));
          } else {
            socket.write(sdb.encodePacket(A_WRTE, 9, pkt.arg0, "successfully launched pid = 1234 with debug 1 port: 45678\n"));
          }
        }
      }
    });
  }));

  const port = await listen(server);
  const { err, debugPort } = await new Promise((resolve) => {
    sdb.debugLaunch("axotubeapp.AxoTubeStandalone", {
      port: port,
      protocol: "binary",
      killIfRunning: true,
      keepOpenMs: 0,
      timeoutMs: 3000,
    }, (e, p) => resolve({ err: e, debugPort: p }));
  });
  await server.killAll();

  assert.equal(err, null);
  assert.equal(debugPort, 45678);
  assert.deepEqual(openedCommands, [
    "shell:0 debug axotubeapp.AxoTubeStandalone",
    "shell:0 was_kill axotubeapp.AxoTubeStandalone",
    "shell:0 debug axotubeapp.AxoTubeStandalone",
  ]);
});

// ---------------------------------------------------------------------------
// 3. WebSocket RFC 6455 Framing Hardening (>64KB / 600KB payloads, fragmentation, TCP splits, PING/PONG)
// ---------------------------------------------------------------------------

test("WebSocket encodes and decodes 600 KB (>65535) masked frame over real TCP socket without corruption", async () => {
  const payloadSize = 600 * 1024; // 600 KB (exceeds AxoTube's ~520 KB userScript.legacy.js)
  const hugeMessage = "A".repeat(payloadSize - 10) + "END_MARKER";
  let serverReceived = null;

  const server = trackServer(http.createServer((req, res) => { res.writeHead(404); res.end(); }));
  server.on("upgrade", (req, socket) => {
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      "Sec-WebSocket-Accept: " + ws.acceptKey(req.headers["sec-websocket-key"]) + "\r\n\r\n"
    );
    let buf = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const parsed = ws.readFrames(buf);
      buf = parsed.rest;
      for (const f of parsed.frames) {
        if (f.opcode === 1) {
          serverReceived = f.payload.toString("utf8");
          socket.write(serverWsFrame(1, JSON.stringify({ ok: true, len: serverReceived.length }), true));
        }
      }
    });
  });

  const port = await listen(server);
  const ack = await new Promise((resolve, reject) => {
    const client = ws.connect({ host: "127.0.0.1", port: port, path: "/devtools/page/1" }, {
      onOpen() {
        const sent = client.send(hugeMessage);
        assert.equal(sent, true);
      },
      onMessage(text) {
        client.close();
        resolve(JSON.parse(text));
      },
      onClose() {},
      onError: reject,
    });
  });

  await server.killAll();
  assert.equal(ack.ok, true);
  assert.equal(ack.len, payloadSize);
  assert.equal(serverReceived.length, payloadSize);
  assert.equal(serverReceived.slice(-10), "END_MARKER");
});

test("WebSocket handles split TCP chunks across 64-bit header, interleaved PING->PONG, and fragmented continuation frames", async () => {
  let pongReceived = null;
  let clientPingReceived = null;

  const server = trackServer(http.createServer((req, res) => { res.writeHead(404); res.end(); }));
  server.on("upgrade", (req, socket) => {
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      "Sec-WebSocket-Accept: " + ws.acceptKey(req.headers["sec-websocket-key"]) + "\r\n\r\n"
    );
    let buf = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const parsed = ws.readFrames(buf);
      buf = parsed.rest;
      for (const f of parsed.frames) {
        if (f.opcode === 10) pongReceived = f.payload.toString("utf8");
        if (f.opcode === 9) {
          clientPingReceived = f.payload.toString("utf8");
          socket.write(serverWsFrame(10, f.payload, true));
        }
      }
    });

    // Send a 3-fragment message with an interleaved PING in the middle,
    // and split the raw bytes into tiny 3-byte TCP chunks!
    const stream = Buffer.concat([
      serverWsFrame(1, Buffer.from("part1-"), false),
      serverWsFrame(9, Buffer.from("hb"), true), // interleaved PING
      serverWsFrame(0, Buffer.from("part2-"), false),
      serverWsFrame(0, Buffer.from("part3"), true),
    ]);
    let offset = 0;
    const iv = setInterval(() => {
      if (socket.destroyed || offset >= stream.length) {
        clearInterval(iv);
        return;
      }
      socket.write(stream.slice(offset, offset + 3));
      offset += 3;
    }, 2);
  });

  const port = await listen(server);
  let clientPongSeen = null;
  const msg = await new Promise((resolve, reject) => {
    const client = ws.connect({ host: "127.0.0.1", port: port, path: "/" }, {
      onOpen() {
        client.ping("keepalive");
      },
      onPong(buf) {
        clientPongSeen = buf.toString("utf8");
      },
      onMessage(text) {
        setTimeout(() => {
          client.close();
          resolve(text);
        }, 40);
      },
      onClose() {},
      onError: reject,
    });
  });

  await server.killAll();
  assert.equal(msg, "part1-part2-part3");
  assert.equal(pongReceived, "hb");
  assert.equal(clientPingReceived, "keepalive");
  assert.equal(clientPongSeen, "keepalive");
});

// ---------------------------------------------------------------------------
// 4. CDP Discovery (/json/list + /json), Target Filtering, Chromium 47 vs 108,
//    Late-Attach Immediate Runtime.evaluate, Idempotency & frameNavigated Re-Injection
// ---------------------------------------------------------------------------

test("CDP discoverTargets falls back from /json/list (404) to /json and pickPage prefers youtube.com/tv over about:blank/workers", async () => {
  const server = trackServer(http.createServer((req, res) => {
    if (req.url === "/json/list") {
      res.writeHead(404);
      return res.end();
    }
    if (req.url === "/json") {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify([
        { type: "service_worker", url: "https://www.youtube.com/sw.js", webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/sw" },
        { type: "background_page", url: "chrome-extension://abc/bg.html", webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/bg" },
        { type: "page", url: "about:blank", webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/blank" },
        { type: "page", url: "https://www.youtube.com/tv#/", webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/yt" },
      ]));
    }
    res.writeHead(404);
    res.end();
  }));

  const port = await listen(server);
  const { list, discoveryPath } = await new Promise((resolve, reject) => {
    cdp.discoverTargets("127.0.0.1", port, (err, l, p) => (err ? reject(err) : resolve({ list: l, discoveryPath: p })));
  });
  await server.killAll();

  assert.equal(discoveryPath, "/json");
  const picked = cdp.pickPage(list);
  assert.equal(picked.webSocketDebuggerUrl, "ws://127.0.0.1:9222/devtools/page/yt");
  assert.equal(cdp.pickPage([{ type: "page", url: "about:blank", webSocketDebuggerUrl: "ws://x/1" }], { requireYouTube: true }), null);
});

test("CDP injectIntoSession falls back to Page.addScriptToEvaluateOnLoad on Chromium 47, immediately injects late-loaded page, prevents double-injection, and re-injects on frameNavigated", async () => {
  // Simulate a Chromium 47 browser page with a real JS sandbox.
  let sandbox = null;
  function resetPageDom() {
    sandbox = {
      console: console,
      document: { readyState: "complete", addEventListener() {} },
      __bootCount: 0,
    };
    sandbox.window = sandbox;
    sandbox.window.top = sandbox;
    vm.createContext(sandbox);
  }
  resetPageDom();

  const methodsCalled = [];
  let wsSocket = null;

  const server = trackServer(http.createServer((req, res) => {
    const port = server.address().port;
    if (req.url === "/json/list") {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify([
        { type: "page", url: "https://www.youtube.com/tv", webSocketDebuggerUrl: "ws://127.0.0.1:" + port + "/devtools/page/yt1" },
      ]));
    }
    if (req.url === "/json/version") {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ Browser: "Chrome/47.0.2526.69", "User-Agent": "Mozilla/5.0 Chrome/47.0.2526.69" }));
    }
    res.writeHead(404);
    res.end();
  }));

  server.on("upgrade", (req, socket) => {
    wsSocket = socket;
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      "Sec-WebSocket-Accept: " + ws.acceptKey(req.headers["sec-websocket-key"]) + "\r\n\r\n"
    );
    let buf = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const parsed = ws.readFrames(buf);
      buf = parsed.rest;
      for (const f of parsed.frames) {
        if (f.opcode !== 1) continue;
        const msg = JSON.parse(f.payload.toString("utf8"));
        methodsCalled.push(msg.method);
        let reply;
        if (msg.method === "Page.addScriptToEvaluateOnNewDocument") {
          // Chromium 47 does not support addScriptToEvaluateOnNewDocument!
          reply = { id: msg.id, error: { code: -32601, message: "'Page.addScriptToEvaluateOnNewDocument' wasn't found" } };
        } else if (msg.method === "Page.addScriptToEvaluateOnLoad") {
          assert.ok(typeof msg.params.scriptSource === "string" && msg.params.scriptSource.length > 0, "must pass scriptSource");
          reply = { id: msg.id, result: { identifier: "legacy-1" } };
        } else if (msg.method === "Runtime.evaluate") {
          const val = vm.runInContext(msg.params.expression, sandbox);
          reply = { id: msg.id, result: { result: { value: val } } };
        } else {
          reply = { id: msg.id, result: {} };
        }
        socket.write(serverWsFrame(1, JSON.stringify(reply), true));
      }
    });
  });

  const port = await listen(server);
  const session = await new Promise((resolve, reject) => {
    cdp.attach({ host: "127.0.0.1", port: port, keepAliveMs: 0 }, (err, s) => (err ? reject(err) : resolve(s)));
  });

  assert.equal(session.browserVersion.chromiumMajor, 47);

  const source = launcher.buildInjectedSource(
    "window.__bootCount = (window.__bootCount || 0) + 1; window.__AXOTUBE_BOOT_METRICS__ = [{ id: 'early', status: 'ok' }];",
    "window.__mainRan = true;"
  );

  const injectResult = await new Promise((resolve, reject) => {
    cdp.injectIntoSession(session, source, {}, (err, res) => (err ? reject(err) : resolve(res)));
  });

  assert.equal(injectResult.method, "Page.addScriptToEvaluateOnLoad");
  assert.equal(injectResult.immediateInjected, true);
  assert.equal(injectResult.verified, true);
  assert.equal(sandbox.__bootCount, 1);
  assert.equal(sandbox.__mainRan, true);
  assert.equal(sandbox.__AXOTUBE_INJECTED__, true);
  assert.ok(Array.isArray(injectResult.bootMetrics) && injectResult.bootMetrics[0].id === "early");

  // Emit a frameNavigated WITHOUT resetting the DOM (SPA hash change): must NOT double-inject!
  wsSocket.write(serverWsFrame(1, JSON.stringify({
    method: "Page.frameNavigated",
    params: { frame: { id: "main", url: "https://www.youtube.com/tv#/watch" } },
  }), true));
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(sandbox.__bootCount, 1, "idempotent guard must prevent double-injection");

  // Now simulate a full YouTube TV reload (fresh JS window) followed by Page.frameNavigated:
  // watcher MUST automatically re-inject!
  resetPageDom();
  wsSocket.write(serverWsFrame(1, JSON.stringify({
    method: "Page.frameNavigated",
    params: { frame: { id: "main", url: "https://www.youtube.com/tv" } },
  }), true));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(sandbox.__bootCount, 1, "re-injected automatically after reload");
  assert.equal(sandbox.__AXOTUBE_INJECTED__, true);
  assert.equal(injectResult.reinjectionCount, 1);

  session.close();
  await server.killAll();
});

test("Launcher selects userScript.modern.js for Chromium 108, userScript.legacy.js for Chromium 56, and records structured telemetry", () => {
  const bundles = {
    "early.js": "EARLY",
    "userScript.modern.js": "MODERN_BUNDLE",
    "userScript.legacy.js": "LEGACY_BUNDLE",
    "userScript.js": "DEFAULT_BUNDLE",
  };
  const readBundle = (name) => {
    if (!bundles[name]) throw new Error("missing " + name);
    return bundles[name];
  };

  assert.equal(launcher.readUserScriptBundle(readBundle, 108).name, "userScript.modern.js");
  assert.equal(launcher.readUserScriptBundle(readBundle, 88).name, "userScript.modern.js");
  assert.equal(launcher.readUserScriptBundle(readBundle, 85).name, "userScript.legacy.js");
  assert.equal(launcher.readUserScriptBundle(readBundle, 47).name, "userScript.legacy.js");
  assert.equal(launcher.readUserScriptBundle(readBundle, 0).name, "userScript.js");

  // Test Chromium 108 modern attach telemetry & failure classification
  const sent = [];
  const session108 = {
    closed: false,
    browserVersion: { browser: "Chrome/108.0.5359.125", chromiumMajor: 108 },
    send(method, params, cb) {
      sent.push([method, params]);
      cb(null, { identifier: "mod-1" });
    },
    setOnClose() {},
    close() { this.closed = true; },
  };
  const l = launcher.createLauncher({
    supported: () => true,
    appId: () => "axotubeapp.AxoTubeStandalone",
    appRunning: (id, cb) => cb(null, false),
    debugLaunch: (id, cb) => cb(null, 39222, { protocol: "binary", latencyMs: 42 }),
    checkDeveloperMode: (cb) => cb(null, { ok: true, ip: "192.168.1.50", developerIP: "127.0.0.1", developerMode: "1" }),
    attach: (opts, cb) => cb(null, session108),
    launchNormal: () => {},
    readBundle: readBundle,
    readSettings: () => ({ debugger: true, revision: 1 }),
    schedule: (fn) => fn(),
    now: () => 1000,
  });

  l.next("", () => {});
  const st = l.status();
  assert.equal(st.state, "attached");
  assert.equal(st.telemetry.sdbProtocol, "binary");
  assert.equal(st.telemetry.sdbLatencyMs, 42);
  assert.equal(st.telemetry.debugPort, 39222);
  assert.equal(st.telemetry.chromiumMajor, 108);
  assert.equal(st.telemetry.bundle, "userScript.modern.js");
  assert.equal(st.telemetry.method, "Page.addScriptToEvaluateOnNewDocument");
  assert.ok(sent[2][1].source.indexOf('"MODERN_BUNDLE"') !== -1);

  assert.equal(launcher.classifyFailure({ code: "SDB_AUTH_REQUIRED", message: "RSA auth" }), "SDB_AUTH_REQUIRED");
  assert.equal(launcher.classifyFailure(null, { ok: false, developerMode: "0", developerIP: "127.0.0.1" }), "DEV_MODE_OFF");
  assert.equal(launcher.classifyFailure(null, { ok: false, developerMode: "1", developerIP: "10.0.0.9", ip: "10.0.0.2" }), "DEV_IP_MISMATCH");
});

test("CDP keep-alive holds the connection on a DevTools server that closes on ping frames", async () => {
  // Chromium 47 to 85: net/server/web_socket_encoder.cc treats a ping as FRAME_ERROR and closes.
  let evaluated = 0;
  const server = trackServer(http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/json/version") return res.end(JSON.stringify({ Browser: "Chrome/63.0.3239.84" }));
    res.end(JSON.stringify([
      { type: "page", url: "https://www.youtube.com/tv", webSocketDebuggerUrl: "ws://127.0.0.1:" + server.address().port + "/devtools/page/yt1" },
    ]));
  }));
  server.on("upgrade", (req, socket) => {
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      "Sec-WebSocket-Accept: " + ws.acceptKey(req.headers["sec-websocket-key"]) + "\r\n\r\n"
    );
    let buf = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      const parsed = ws.readFrames(Buffer.concat([buf, chunk]));
      buf = parsed.rest;
      for (const f of parsed.frames) {
        if (f.opcode !== 1) return socket.destroy();
        const msg = JSON.parse(f.payload.toString("utf8"));
        if (msg.method === "Runtime.evaluate") evaluated += 1;
        socket.write(serverWsFrame(1, JSON.stringify({ id: msg.id, result: {} }), true));
      }
    });
  });

  const port = await listen(server);
  const session = await new Promise((resolve, reject) => {
    cdp.attach({ host: "127.0.0.1", port: port, keepAliveMs: 20 }, (err, s) => (err ? reject(err) : resolve(s)));
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(session.closed, false);
    assert.ok(evaluated > 0, "the keep-alive call reaches the page");
  } finally {
    session.close();
    await server.killAll();
  }
});
