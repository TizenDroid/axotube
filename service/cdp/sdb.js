"use strict";

// SDB client for Samsung Tizen TVs (Tizen 3-9) supporting BOTH:
//   1. Binary sdbd wire protocol (port 26101 on retail TVs): 24-byte ADB-derived
//      framing (A_CNXN, A_AUTH, A_OPEN, A_OKAY, A_WRTE, A_CLSE) with negotiated
//      maxdata chunking, A_OKAY flow-control pacing, RSA A_AUTH detection,
//      strict per-phase 3-5s timeouts, and guaranteed CLSE + socket.destroy() cleanup.
//   2. Legacy ASCII hex4 host-daemon protocol (OKAY / FAIL framing) for host
//      relays and existing test mocks.
//
// Strictly Node 4 ES5 (var, function expressions, Node 4.4-safe Buffer helpers).

var net = require("net");
var fetch = require("../httpClient.js");

var SDB_HOST = "127.0.0.1";
var SDB_PORT = 26101;
// Test-only seam: the real values above are used unless a test overrides them.
var endpoints = { sdbPort: SDB_PORT, apiPort: 8001, sdbHost: SDB_HOST };

var CONNECT_TIMEOUT_MS = 4000;
var CNXN_TIMEOUT_MS = 4000;
var OPEN_TIMEOUT_MS = 4000;
var REPLY_TIMEOUT_MS = 12000;
var POST_CLOSE_DELAY_MS = 1000;
var STREAM_CLOSE_DELAY_MS = 1000;
var PORT_MIN = 1024;
var PORT_MAX = 65535;
var DEFAULT_MAXDATA = 262144; // 256 KiB proposed; remote often clamps to 4096 on Tizen 3/4/5
var MIN_MAXDATA = 256;
var SDB_VERSION = 0x01000000;
var HEADER_SIZE = 24;

// Binary SDB command constants (little-endian ASCII)
var A_CNXN = 0x4e584e43; // "CNXN"
var A_AUTH = 0x48545541; // "AUTH"
var A_OPEN = 0x4e45504f; // "OPEN"
var A_OKAY = 0x59414b4f; // "OKAY"
var A_CLSE = 0x45534c43; // "CLSE"
var A_WRTE = 0x45545257; // "WRTE"

var SDB_COMMANDS = {
  A_CNXN: A_CNXN,
  A_AUTH: A_AUTH,
  A_OPEN: A_OPEN,
  A_OKAY: A_OKAY,
  A_CLSE: A_CLSE,
  A_WRTE: A_WRTE,
};

// Node 4.4-safe Buffer helpers (Buffer.from("x") throws on Node 4.4.4).
var HAS_BUFFER_FROM = (function () {
  try {
    return typeof Buffer.from === "function" && Buffer.from("a", "utf8").length === 1;
  } catch (e) {
    return false;
  }
})();

var HAS_BUFFER_ALLOC = (function () {
  try {
    return typeof Buffer.alloc === "function" && Buffer.alloc(1).length === 1;
  } catch (e) {
    return false;
  }
})();

function allocZero(size) {
  if (HAS_BUFFER_ALLOC) return Buffer.alloc(size);
  var buf = new Buffer(size);
  buf.fill(0);
  return buf;
}

function fromUtf8(text) {
  var str = String(text);
  if (HAS_BUFFER_FROM) return Buffer.from(str, "utf8");
  return new Buffer(str, "utf8");
}

function hex4(n) {
  var s = n.toString(16);
  while (s.length < 4) s = "0" + s;
  return s;
}

// Unsigned 32-bit byte sum checksum used by SDB/ADB packet headers.
function payloadChecksum(buf) {
  var sum = 0;
  for (var i = 0; i < buf.length; i += 1) {
    sum = (sum + buf[i]) >>> 0;
  }
  return sum;
}

function encodePacket(command, arg0, arg1, data) {
  var payload;
  if (!data) {
    payload = allocZero(0);
  } else if (Buffer.isBuffer(data)) {
    payload = data;
  } else {
    payload = fromUtf8(data);
  }
  var header = allocZero(HEADER_SIZE);
  header.writeUInt32LE(command >>> 0, 0);
  header.writeUInt32LE((arg0 || 0) >>> 0, 4);
  header.writeUInt32LE((arg1 || 0) >>> 0, 8);
  header.writeUInt32LE(payload.length >>> 0, 12);
  header.writeUInt32LE(payloadChecksum(payload), 16);
  header.writeUInt32LE((command ^ 0xffffffff) >>> 0, 20);
  return payload.length ? Buffer.concat([header, payload]) : header;
}

function isKnownBinaryCommand(cmd) {
  return cmd === A_CNXN || cmd === A_AUTH || cmd === A_OPEN ||
    cmd === A_OKAY || cmd === A_CLSE || cmd === A_WRTE;
}

// Parses all complete binary SDB packets from buf.
// Returns { packets: [...], rest: Buffer, invalid: boolean }.
function decodePackets(buf) {
  var packets = [];
  var pos = 0;
  while (buf.length - pos >= HEADER_SIZE) {
    var cmd = buf.readUInt32LE(pos);
    var arg0 = buf.readUInt32LE(pos + 4);
    var arg1 = buf.readUInt32LE(pos + 8);
    var dataLen = buf.readUInt32LE(pos + 12);
    var crc = buf.readUInt32LE(pos + 16);
    var magic = buf.readUInt32LE(pos + 20);
    if (((cmd ^ 0xffffffff) >>> 0) !== magic || !isKnownBinaryCommand(cmd) || dataLen > 1048576) {
      return { packets: packets, rest: buf.slice(pos), invalid: true };
    }
    if (buf.length - pos < HEADER_SIZE + dataLen) break;
    var data = buf.slice(pos + HEADER_SIZE, pos + HEADER_SIZE + dataLen);
    packets.push({
      command: cmd,
      arg0: arg0,
      arg1: arg1,
      dataLength: dataLen,
      checksum: crc,
      data: data,
    });
    pos += HEADER_SIZE + dataLen;
  }
  return { packets: packets, rest: buf.slice(pos), invalid: false };
}

// Splits a Buffer or UTF-8 string into chunks of at most maxdata bytes.
function chunkPayload(data, maxdata) {
  var buf = Buffer.isBuffer(data) ? data : fromUtf8(data);
  var limit = typeof maxdata === "number" && maxdata >= MIN_MAXDATA ? maxdata : 4096;
  if (buf.length <= limit) return [buf];
  var chunks = [];
  var offset = 0;
  while (offset < buf.length) {
    chunks.push(buf.slice(offset, Math.min(offset + limit, buf.length)));
    offset += limit;
  }
  return chunks;
}

function stripAnsi(text) {
  return String(text || "").replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
}

function validPort(raw) {
  var port = Number(raw);
  return port >= PORT_MIN && port <= PORT_MAX ? port : null;
}

// Extracts the Chromium remote-debugging port from all Tizen 3-9 SDB outputs:
//   "successfully launched pid = 15900 with debug 1 port: 37846"
//   "debug  :  26101\n"
//   "debug : 9222"
//   "debug mode\npid = 12915\nport: 37846"
//   ANSI-colored / CRLF variants.
function parseDebugPort(text) {
  if (!text) return null;
  var clean = stripAnsi(text).replace(/\r\n?/g, "\n");
  // 1. Prefer explicit "port: <num>" / "port = <num>" so a PID is never mistaken for a port.
  var portMatch = /\bport\s*[:=]\s*(\d{4,5})\b/i.exec(clean);
  if (portMatch) {
    var explicit = validPort(portMatch[1]);
    if (explicit !== null) return explicit;
  }
  // 2. Fallback: number immediately following "debug" (with optional debug flag "1" and separator).
  var at = clean.toLowerCase().indexOf("debug");
  if (at === -1) return null;
  var tail = clean.slice(at + "debug".length);
  // Skip "pid = 12345" lines if present before matching a bare debug port.
  var withoutPid = tail.replace(/\bpid\s*[:=]?\s*\d+\b/gi, "");
  var m = /^\s*(?:\d\s+)?[:=\s]\s*(\d{4,5})\b/.exec(withoutPid);
  if (!m) {
    m = /[:\s]\s*(\d{4,5})\b/.exec(withoutPid);
  }
  if (!m) return null;
  return validPort(m[1]);
}

// What SDB sent, shortened for a diagnostics line: control characters escaped,
// at most REPLY_EXCERPT_CHARS characters. An empty reply reads as "(no reply)".
var REPLY_EXCERPT_CHARS = 200;
function excerpt(text) {
  if (!text) return "(no reply)";
  var shown = String(text).replace(/[\x00-\x1f\x7f]/g, function (c) {
    return c === "\n" ? "\\n" : c === "\r" ? "\\r" : "\\x" + ("0" + c.charCodeAt(0).toString(16)).slice(-2);
  });
  return shown.length > REPLY_EXCERPT_CHARS ? shown.slice(0, REPLY_EXCERPT_CHARS) + "..." : shown;
}

// An error that names the stage it failed at and what SDB sent, so the diagnostics
// page says what happened rather than only that it did.
function sdbError(message, stage, startedAt, reply, code) {
  var err = new Error(message + " (stage " + stage + ", " + (Date.now() - startedAt) + " ms; reply: " + excerpt(reply) + ")");
  err.stage = stage;
  err.reply = excerpt(reply);
  if (code) err.code = code;
  return err;
}

function isAlreadyRunningReply(text) {
  var lower = String(text || "").toLowerCase();
  return lower.indexOf("already running") !== -1 || lower.indexOf("already launched") !== -1;
}

function isAppLockPinReply(text) {
  var lower = String(text || "").toLowerCase();
  return lower.indexOf("app lock") !== -1 ||
    lower.indexOf("applock") !== -1 ||
    lower.indexOf("pin code") !== -1 ||
    lower.indexOf("enter pin") !== -1 ||
    lower.indexOf("locked app") !== -1 ||
    lower.indexOf("parental lock") !== -1 ||
    lower.indexOf("password required") !== -1;
}

// Executes a single shell command over the binary sdbd wire protocol (A_CNXN -> A_OPEN -> A_WRTE/A_OKAY -> A_CLSE).
// Enforces strict per-phase timeouts and sends A_CLSE + socket.destroy() in cleanup on BOTH success and error.
// callback(err, result) where result = { output, banner, maxdata, protocol: "binary", latencyMs }.
function runBinaryCommand(command, options, callback) {
  var opts = options || {};
  var host = opts.host || endpoints.sdbHost || SDB_HOST;
  var port = opts.port || endpoints.sdbPort;
  var timeoutMs = typeof opts.timeoutMs === "number" ? opts.timeoutMs : REPLY_TIMEOUT_MS;
  var connectTimeoutMs = typeof opts.connectTimeoutMs === "number" ? opts.connectTimeoutMs : Math.min(timeoutMs, CONNECT_TIMEOUT_MS);
  var cnxnTimeoutMs = typeof opts.cnxnTimeoutMs === "number" ? opts.cnxnTimeoutMs : Math.min(timeoutMs, CNXN_TIMEOUT_MS);
  var openTimeoutMs = typeof opts.openTimeoutMs === "number" ? opts.openTimeoutMs : Math.min(timeoutMs, OPEN_TIMEOUT_MS);
  var proposedMaxData = typeof opts.maxdata === "number" && opts.maxdata >= MIN_MAXDATA ? opts.maxdata : DEFAULT_MAXDATA;
  var stopWhen = typeof opts.stopWhen === "function" ? opts.stopWhen : null;
  var keepOpenMs = typeof opts.keepOpenMs === "number" ? opts.keepOpenMs : 0;

  var socket = net.connect(port, host);
  var buf = allocZero(0);
  var output = "";
  var banner = "";
  var stage = "connect";
  var finished = false;
  var startedAt = Date.now();
  var localId = 1;
  var remoteId = 0;
  var clseSent = false;
  var negotiatedMaxData = 4096;
  var writeQueue = [];
  var awaitingOkay = false;
  var phaseTimer = null;

  var timer = setTimeout(function () {
    var timeoutErr = sdbError("SDB binary session timed out after " + (timeoutMs / 1000) + " s", stage, startedAt, output, "SDB_TIMEOUT");
    if (!output) timeoutErr.silent = true;
    finish(timeoutErr);
  }, timeoutMs);

  function armPhaseTimer(nextStage, ms) {
    if (phaseTimer) {
      clearTimeout(phaseTimer);
      phaseTimer = null;
    }
    if (finished || !(ms > 0)) return;
    phaseTimer = setTimeout(function () {
      var phaseErr = sdbError(
        "SDB " + nextStage + " phase timed out after " + (ms / 1000) + " s",
        nextStage,
        startedAt,
        output,
        "SDB_TIMEOUT"
      );
      if (!output) phaseErr.silent = true;
      finish(phaseErr);
    }, ms);
  }

  function sendCloseAndDestroy() {
    if (!socket || socket.destroyed) return;
    if (remoteId !== 0 && !clseSent) {
      clseSent = true;
      var killer = setTimeout(function () {
        try { socket.destroy(); } catch (e) {}
      }, 50);
      if (killer && typeof killer.unref === "function") killer.unref();
      try {
        socket.end(encodePacket(A_CLSE, localId, remoteId, null), function () {
          clearTimeout(killer);
          try { socket.destroy(); } catch (e) {}
        });
        return;
      } catch (e) {
        clearTimeout(killer);
      }
    }
    try {
      socket.destroy();
    } catch (e) {}
  }

  function finish(err, result) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (phaseTimer) {
      clearTimeout(phaseTimer);
      phaseTimer = null;
    }
    if (err || !keepOpenMs || (result && isAppLockPinReply(result.output))) {
      sendCloseAndDestroy();
    } else {
      var closeTimer = setTimeout(function () {
        sendCloseAndDestroy();
      }, keepOpenMs);
      if (closeTimer && typeof closeTimer.unref === "function") closeTimer.unref();
    }
    callback(err || null, result || null);
  }

  function safeWrite(packet) {
    if (finished || socket.destroyed) return false;
    try {
      socket.write(packet);
      return true;
    } catch (err) {
      finish(sdbError("SDB write failed: " + err.message, stage, startedAt, output, "SDB_WRITE_ERROR"));
      return false;
    }
  }

  function pumpWriteQueue() {
    if (awaitingOkay || writeQueue.length === 0 || !remoteId) return;
    var nextChunk = writeQueue.shift();
    awaitingOkay = true;
    safeWrite(encodePacket(A_WRTE, localId, remoteId, nextChunk));
  }

  function enqueueWrites(data) {
    if (!data) return;
    var pieces = chunkPayload(data, negotiatedMaxData);
    for (var i = 0; i < pieces.length; i += 1) {
      writeQueue.push(pieces[i]);
    }
    pumpWriteQueue();
  }

  armPhaseTimer("connect", connectTimeoutMs);

  socket.on("connect", function () {
    stage = "cnxn";
    armPhaseTimer("cnxn", cnxnTimeoutMs);
    safeWrite(encodePacket(A_CNXN, SDB_VERSION, proposedMaxData, "host::\0"));
  });

  socket.on("data", function (chunk) {
    if (finished) return;
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;

    // Detect if peer spoke ASCII host-daemon protocol instead of binary SDB.
    if (stage === "cnxn" && buf.length >= 4) {
      var head4 = buf.slice(0, 4).toString("ascii");
      if (head4 === "OKAY" || head4 === "FAIL") {
        return finish(sdbError("peer spoke ASCII SDB instead of binary", "cnxn", startedAt, head4, "SDB_ASCII_PEER"));
      }
    }

    var parsed = decodePackets(buf);
    buf = parsed.rest;

    for (var i = 0; i < parsed.packets.length; i += 1) {
      if (finished) return;
      var pkt = parsed.packets[i];

      if (pkt.command === A_AUTH) {
        return finish(sdbError(
          "SDB requires RSA authentication (Tizen 7+ secure_protocol); enable Developer Mode with matching Host PC IP or use proxy mode",
          "auth",
          startedAt,
          "AUTH token (" + pkt.dataLength + " bytes)",
          "SDB_AUTH_REQUIRED"
        ));
      }

      if (pkt.command === A_CNXN) {
        banner = pkt.data.toString("utf8").replace(/\0+$/, "");
        if (pkt.arg1 >= MIN_MAXDATA) {
          negotiatedMaxData = Math.min(proposedMaxData, pkt.arg1);
        } else {
          negotiatedMaxData = Math.min(proposedMaxData, 4096);
        }
        stage = "open";
        armPhaseTimer("open", openTimeoutMs);
        safeWrite(encodePacket(A_OPEN, localId, 0, command + "\0"));
        continue;
      }

      if (pkt.command === A_OKAY) {
        if (stage === "open") {
          remoteId = pkt.arg0;
          stage = "data";
          armPhaseTimer("data", timeoutMs);
          if (opts.stdin) enqueueWrites(opts.stdin);
        } else if (awaitingOkay && pkt.arg1 === localId) {
          awaitingOkay = false;
          pumpWriteQueue();
        }
        continue;
      }

      if (pkt.command === A_WRTE) {
        remoteId = pkt.arg0 || remoteId;
        // Acknowledge every WRTE with OKAY so sdbd never stalls on flow control.
        safeWrite(encodePacket(A_OKAY, localId, remoteId, null));
        output += pkt.data.toString("utf8");
        if (stopWhen && stopWhen(output)) {
          return finish(null, {
            output: output,
            banner: banner,
            maxdata: negotiatedMaxData,
            protocol: "binary",
            latencyMs: Date.now() - startedAt,
          });
        }
        continue;
      }

      if (pkt.command === A_CLSE) {
        if (stage === "open" && !output) {
          return finish(sdbError("SDB closed stream before opening command", "open", startedAt, output, "SDB_REFUSED"));
        }
        return finish(null, {
          output: output,
          banner: banner,
          maxdata: negotiatedMaxData,
          protocol: "binary",
          latencyMs: Date.now() - startedAt,
        });
      }
    }

    if (parsed.invalid) {
      return finish(sdbError("SDB sent invalid binary frame", stage, startedAt, buf.slice(0, 32).toString("utf8"), "SDB_PROTOCOL_ERROR"));
    }
  });

  socket.on("error", function (err) {
    var code = err && err.code ? err.code : "error";
    var hint = code === "ECONNREFUSED"
      ? "nothing is listening on " + host + ":" + port + ", so the TV's shell is down or developer mode is off"
      : String(err && err.message ? err.message : err);
    finish(sdbError("cannot use SDB (" + code + "): " + hint, stage, startedAt, output, code));
  });

  socket.on("close", function () {
    if (finished) return;
    if (stage === "data" && output) {
      return finish(null, {
        output: output,
        banner: banner,
        maxdata: negotiatedMaxData,
        protocol: "binary",
        latencyMs: Date.now() - startedAt,
      });
    }
    var closedErr = sdbError("SDB closed without a debug port", stage, startedAt, output, "SDB_CLOSED");
    if (!output) closedErr.silent = true;
    finish(closedErr);
  });
}

// Legacy ASCII hex4 host-daemon protocol (OKAY / FAIL framing).
function runAsciiDebugLaunch(command, options, callback) {
  var opts = options || {};
  var host = opts.host || endpoints.sdbHost || SDB_HOST;
  var port = opts.port || endpoints.sdbPort;
  var timeoutMs = typeof opts.timeoutMs === "number" ? opts.timeoutMs : REPLY_TIMEOUT_MS;
  var connectTimeoutMs = typeof opts.connectTimeoutMs === "number" ? opts.connectTimeoutMs : Math.min(timeoutMs, CONNECT_TIMEOUT_MS);
  var keepOpenMs = typeof opts.keepOpenMs === "number" ? opts.keepOpenMs : STREAM_CLOSE_DELAY_MS;

  var socket = net.connect(port, host);
  var raw = "";
  var stage = "connect";
  var finished = false;
  var startedAt = Date.now();
  var connectTimer = null;

  var timer = setTimeout(function () {
    var timeoutErr = sdbError("SDB sent no debug port within " + (timeoutMs / 1000) + " s", stage, startedAt, raw, "SDB_TIMEOUT");
    if (!raw) timeoutErr.silent = true;
    finish(timeoutErr);
  }, timeoutMs);

  connectTimer = setTimeout(function () {
    if (stage !== "connect" || finished) return;
    var connErr = sdbError("SDB connect timed out after " + (connectTimeoutMs / 1000) + " s", "connect", startedAt, raw, "SDB_TIMEOUT");
    connErr.silent = true;
    finish(connErr);
  }, connectTimeoutMs);

  function finish(err, debugPort, meta) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
    if (err || !(keepOpenMs > 0)) {
      try { socket.destroy(); } catch (e) {}
    } else {
      var closeTimer = setTimeout(function () {
        if (!socket.destroyed) socket.destroy();
      }, keepOpenMs);
      if (closeTimer && typeof closeTimer.unref === "function") closeTimer.unref();
    }
    callback(err || null, debugPort || null, meta || null);
  }

  socket.on("connect", function () {
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
    stage = "status";
    socket.write(hex4(command.length) + command);
  });

  socket.on("data", function (chunk) {
    if (finished) return;
    // Detect if peer responded with a 24-byte binary SDB header ("CNXN" / "AUTH" / "CLSE") with valid magic.
    // Never match 4-byte ASCII "OKAY" as binary A_OKAY.
    if (stage === "status" && raw.length === 0 && chunk.length >= HEADER_SIZE) {
      var cmd = chunk.readUInt32LE(0);
      var magic = chunk.readUInt32LE(20);
      if ((cmd === A_CNXN || cmd === A_AUTH || cmd === A_CLSE) && (((cmd ^ 0xffffffff) >>> 0) === magic)) {
        return finish(sdbError("peer spoke binary SDB instead of ASCII", "status", startedAt, chunk.slice(0, 4).toString("ascii"), "SDB_BINARY_PEER"));
      }
    }
    raw += chunk.toString("utf8");
    if (stage === "status") {
      if (raw.length < 4) return;
      var status = raw.slice(0, 4);
      if (status === "FAIL") {
        if (raw.length < 8) return;
        var len = parseInt(raw.slice(4, 8), 16);
        if (isNaN(len)) return finish(sdbError("SDB sent a malformed failure", "status", startedAt, raw, "SDB_PROTOCOL_ERROR"));
        if (raw.length < 8 + len) return;
        var failReason = raw.slice(8, 8 + len);
        if (isAppLockPinReply(failReason)) {
          var lockFailErr = sdbError("Samsung App Lock PIN prompt detected: " + failReason, "status", startedAt, raw, "SDB_APP_LOCK");
          lockFailErr.appLock = true;
          return finish(lockFailErr);
        }
        return finish(sdbError("SDB refused the command: " + failReason, "status", startedAt, raw, "SDB_REFUSED"));
      }
      if (status !== "OKAY") {
        return finish(sdbError("SDB sent an unexpected status " + excerpt(status), "status", startedAt, raw, "SDB_PROTOCOL_ERROR"));
      }
      raw = raw.slice(4);
      stage = "data";
    }
    var debugPort = parseDebugPort(raw);
    if (debugPort) {
      return finish(null, debugPort, {
        protocol: "ascii",
        latencyMs: Date.now() - startedAt,
        raw: raw,
      });
    }
    if (isAppLockPinReply(raw)) {
      var lockErr = sdbError("Samsung App Lock PIN prompt detected; falling back to proxy mode", "data", startedAt, raw, "SDB_APP_LOCK");
      lockErr.appLock = true;
      return finish(lockErr);
    }
  });

  socket.on("error", function (err) {
    var code = err && err.code ? err.code : "error";
    var hint = code === "ECONNREFUSED"
      ? "nothing is listening on " + host + ":" + port + ", so the TV's shell is down or developer mode is off"
      : String(err && err.message ? err.message : err);
    finish(sdbError("cannot use SDB (" + code + "): " + hint, stage, startedAt, raw, code));
  });

  socket.on("close", function () {
    if (isAppLockPinReply(raw)) {
      var lockErr = sdbError("Samsung App Lock PIN prompt detected; falling back to proxy mode", stage, startedAt, raw, "SDB_APP_LOCK");
      lockErr.appLock = true;
      return finish(lockErr);
    }
    var closedErr = sdbError("SDB closed without a debug port", stage, startedAt, raw, "SDB_CLOSED");
    if (!raw) closedErr.silent = true;
    finish(closedErr);
  });
}

function runBinaryDebugLaunch(command, options, callback) {
  var opts = options || {};
  var keepOpenMs = typeof opts.keepOpenMs === "number" ? opts.keepOpenMs : STREAM_CLOSE_DELAY_MS;
  var startedAt = Date.now();
  runBinaryCommand(command, {
    host: opts.host,
    port: opts.port,
    timeoutMs: opts.timeoutMs,
    connectTimeoutMs: opts.connectTimeoutMs,
    cnxnTimeoutMs: opts.cnxnTimeoutMs,
    openTimeoutMs: opts.openTimeoutMs,
    maxdata: opts.maxdata,
    keepOpenMs: keepOpenMs,
    stopWhen: function (out) { return parseDebugPort(out) !== null || isAppLockPinReply(out); },
  }, function (err, res) {
    if (err) return callback(err, null, null);
    var debugPort = parseDebugPort(res.output);
    if (!debugPort) {
      if (isAppLockPinReply(res.output)) {
        var lockErr = sdbError("Samsung App Lock PIN prompt detected; falling back to proxy mode", "data", startedAt, res.output, "SDB_APP_LOCK");
        lockErr.appLock = true;
        return callback(lockErr, null, res);
      }
      var noPortErr = sdbError("SDB closed without a debug port", "data", startedAt, res.output, "SDB_NO_PORT");
      noPortErr.alreadyRunning = isAlreadyRunningReply(res.output);
      if (!res.output) noPortErr.silent = true;
      return callback(noPortErr, null, res);
    }
    callback(null, debugPort, {
      protocol: "binary",
      banner: res.banner,
      maxdata: res.maxdata,
      latencyMs: res.latencyMs,
      raw: res.output,
    });
  });
}

// Kills a running app via SDB ("shell:0 was_kill <appId>"). Best-effort helper for
// relaunching an app that is stuck in "already running" state.
function killApp(appId, options, callback) {
  var opts = options || {};
  var command = "shell:0 was_kill " + appId;
  runBinaryCommand(command, {
    host: opts.host,
    port: opts.port,
    timeoutMs: typeof opts.timeoutMs === "number" ? opts.timeoutMs : REPLY_TIMEOUT_MS,
    connectTimeoutMs: opts.connectTimeoutMs,
    cnxnTimeoutMs: opts.cnxnTimeoutMs,
    openTimeoutMs: opts.openTimeoutMs,
    maxdata: opts.maxdata,
  }, function (err, res) {
    if (callback) callback(err || null, res || null);
  });
}

function isRetryableError(err) {
  if (!err) return false;
  var code = err.code;
  if (
    code === "ECONNREFUSED" ||
    code === "SDB_AUTH_REQUIRED" ||
    code === "SDB_REFUSED" ||
    code === "SDB_APP_LOCK" ||
    err.appLock
  ) {
    return false;
  }
  return code === "ECONNRESET" || code === "ETIMEDOUT" || code === "EPIPE" ||
    code === "SDB_TIMEOUT" || code === "SDB_CLOSED";
}

// callback(err, port, meta). Cleanly releases the SDB socket on both success and
// error. When killIfRunning triggers a kill, waits postCloseDelayMs (default 1000ms)
// before requesting a fresh debug port.
// options:
//   tizen3: boolean            append " 0" for Tizen 3.0
//   protocol: "auto" | "binary" | "ascii"
//   host: string               override SDB host (e.g. TV LAN IP)
//   port: number               override SDB port
//   timeoutMs: number          per-attempt timeout (default 5000ms)
//   postCloseDelayMs: number   delay after killApp before relaunch (default 1000ms)
//   retries: number            transient retry count (default 0 for ASCII, 1 for binary)
//   maxdata: number            proposed binary maxdata
//   killIfRunning: boolean     run 0 was_kill <appId> and retry once if reply says already running
function debugLaunch(appId, options, callback) {
  var opts = options || {};
  var command = "shell:0 debug " + appId + (opts.tizen3 ? " 0" : "");
  var targetPort = opts.port || endpoints.sdbPort;
  var mode = opts.protocol || "auto";
  // Real Samsung TVs listen on port 26101 with the binary sdbd wire protocol.
  // Non-26101 test endpoints default to ASCII first with automatic binary fallback.
  var preferBinary = mode === "binary" || (mode === "auto" && targetPort === SDB_PORT);
  var maxRetries = typeof opts.retries === "number" ? opts.retries : (mode === "binary" ? 1 : 0);
  var postCloseDelayMs = typeof opts.postCloseDelayMs === "number" ? opts.postCloseDelayMs : POST_CLOSE_DELAY_MS;

  function executeOnce(useBinary, cb) {
    if (useBinary) {
      runBinaryDebugLaunch(command, opts, cb);
    } else {
      runAsciiDebugLaunch(command, opts, cb);
    }
  }

  function attempt(useBinary, retriesLeft, triedAlternate, triedKill) {
    executeOnce(useBinary, function (err, port, meta) {
      if (!err) return callback(null, port, meta);

      // Auto-protocol switch if peer clearly spoke the other protocol or dropped empty on handshake.
      if (mode === "auto" && !triedAlternate) {
        if (useBinary && err.code === "SDB_ASCII_PEER") {
          return attempt(false, retriesLeft, true, triedKill);
        }
        if (!useBinary && (err.code === "SDB_BINARY_PEER" || (err.code === "SDB_CLOSED" && err.stage === "status" && err.reply === "(no reply)"))) {
          return attempt(true, retriesLeft, true, triedKill);
        }
      }

      // Optional kill + post-close delay + relaunch when app is reported already running.
      if (opts.killIfRunning && !triedKill && err.alreadyRunning) {
        return killApp(appId, opts, function () {
          if (postCloseDelayMs > 0) {
            setTimeout(function () {
              attempt(useBinary, retriesLeft, triedAlternate, true);
            }, postCloseDelayMs);
          } else {
            attempt(useBinary, retriesLeft, triedAlternate, true);
          }
        });
      }

      // Transient socket error retry with clean teardown.
      if (retriesLeft > 0 && isRetryableError(err)) {
        return setTimeout(function () {
          attempt(useBinary, retriesLeft - 1, triedAlternate, triedKill);
        }, typeof opts.retryDelayMs === "number" ? opts.retryDelayMs : 250);
      }

      callback(err, null, meta || null);
    });
  }

  attempt(preferBinary, maxRetries, false, false);
}

// Reads the device API (the same source as the standalone's getState). The
// debugger path needs developer mode on and the developer IP set to 127.0.0.1
// (or 1.0.0.127, or the TV's own LAN IP on Tizen 9/10).
// callback(err, info) with info = { ok, ip, developerIP, developerMode }.
function checkDeveloperMode(callback) {
  fetch("http://127.0.0.1:" + endpoints.apiPort + "/api/v2/", { timeout: 3000 })
    .then(function (res) { return res.json(); })
    .then(function (json) {
      var device = (json && json.device) || {};
      var devIp = device.developerIP || null;
      var tvIp = device.ip || null;
      var local = devIp === "127.0.0.1" || devIp === "1.0.0.127" || (!!tvIp && devIp === tvIp);
      callback(null, {
        ok: local && String(device.developerMode) === "1",
        ip: tvIp,
        developerIP: devIp,
        developerMode: String(device.developerMode),
      });
    })
    .catch(function (err) { callback(err, null); });
}

function setEndpoints(overrides) {
  endpoints = {
    sdbPort: (overrides && overrides.sdbPort) || SDB_PORT,
    apiPort: (overrides && overrides.apiPort) || 8001,
    sdbHost: (overrides && overrides.sdbHost) || SDB_HOST,
  };
}

module.exports = {
  setEndpoints: setEndpoints,
  debugLaunch: debugLaunch,
  runBinaryCommand: runBinaryCommand,
  killApp: killApp,
  checkDeveloperMode: checkDeveloperMode,
  parseDebugPort: parseDebugPort,
  encodePacket: encodePacket,
  decodePackets: decodePackets,
  chunkPayload: chunkPayload,
  payloadChecksum: payloadChecksum,
  isAppLockPinReply: isAppLockPinReply,
  isRetryableError: isRetryableError,
  SDB_COMMANDS: SDB_COMMANDS,
  SDB_PORT: SDB_PORT,
  CONNECT_TIMEOUT_MS: CONNECT_TIMEOUT_MS,
  CNXN_TIMEOUT_MS: CNXN_TIMEOUT_MS,
  OPEN_TIMEOUT_MS: OPEN_TIMEOUT_MS,
  REPLY_TIMEOUT_MS: REPLY_TIMEOUT_MS,
  POST_CLOSE_DELAY_MS: POST_CLOSE_DELAY_MS,
};
