"use strict";

// Hardened RFC 6455 WebSocket client for Chromium's remote-debugging socket.
// Node built-ins only, strictly ES5 for Tizen's Node 4.4 runtime (safe Buffer
// helpers that never rely on Node 4.5+ Buffer.alloc / Buffer.from).
//
// Handles:
//   - Large masked outgoing frames (>65535 bytes, e.g. 520KB+ userScript.legacy.js)
//     using single-allocation 64-bit extended payload length framing
//   - Fragmented incoming messages (FIN=0 + OP_CONTINUATION=0)
//   - Interleaved control frames (PING -> PONG, PONG, CLOSE)
//   - Arbitrary TCP packet splitting across frame headers, mask keys, and payloads
//   - Strict handshake timeout (default 4000ms), keep-alive ping(), and safe cleanup

var http = require("http");
var crypto = require("crypto");

var GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
var OP_CONTINUATION = 0;
var OP_TEXT = 1;
var OP_BINARY = 2;
var OP_CLOSE = 8;
var OP_PING = 9;
var OP_PONG = 10;
var TWO_POW_32 = 4294967296;
var DEFAULT_HANDSHAKE_TIMEOUT_MS = 4000;
var MAX_CONTROL_PAYLOAD = 125;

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

var HAS_BUFFER_ALLOC_UNSAFE = (function () {
  try {
    return typeof Buffer.allocUnsafe === "function" && Buffer.allocUnsafe(1).length === 1;
  } catch (e) {
    return false;
  }
})();

function zeroBuffer(size) {
  if (HAS_BUFFER_ALLOC) return Buffer.alloc(size);
  var buf = new Buffer(size);
  buf.fill(0);
  return buf;
}

function allocUnsafe(size) {
  if (HAS_BUFFER_ALLOC_UNSAFE) return Buffer.allocUnsafe(size);
  return new Buffer(size);
}

function utf8(text) {
  var str = String(text);
  if (HAS_BUFFER_FROM) return Buffer.from(str, "utf8");
  return new Buffer(str, "utf8");
}

function xorMask(payload, key) {
  var out = allocUnsafe(payload.length);
  var k0 = key[0];
  var k1 = key[1];
  var k2 = key[2];
  var k3 = key[3];
  var i = 0;
  var len = payload.length;
  var limit = len - 3;
  for (; i < limit; i += 4) {
    out[i] = payload[i] ^ k0;
    out[i + 1] = payload[i + 1] ^ k1;
    out[i + 2] = payload[i + 2] ^ k2;
    out[i + 3] = payload[i + 3] ^ k3;
  }
  for (; i < len; i += 1) {
    out[i] = payload[i] ^ key[i & 3];
  }
  return out;
}

function acceptKey(key) {
  return crypto.createHash("sha1").update(key + GUID).digest("base64");
}

// Client frames must be masked (RFC 6455, section 5.3).
// Single-allocation encoder for low-memory Tizen TVs (avoids double-copying 520KB+ bundles).
function encodeFrame(opcode, payload, fin) {
  var data = Buffer.isBuffer(payload) ? payload : utf8(payload || "");
  var len = data.length;
  var finBit = fin === false ? 0x00 : 0x80;
  var headLen;
  if (len < 126) {
    headLen = 2;
  } else if (len < 65536) {
    headLen = 4;
  } else {
    headLen = 10;
  }

  var out = allocUnsafe(headLen + 4 + len);
  out[0] = finBit | (opcode & 0x0f);
  if (len < 126) {
    out[1] = 0x80 | len;
  } else if (len < 65536) {
    out[1] = 0x80 | 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 0x80 | 127;
    var high = Math.floor(len / TWO_POW_32);
    var low = len - high * TWO_POW_32;
    out.writeUInt32BE(high >>> 0, 2);
    out.writeUInt32BE(low >>> 0, 6);
  }

  var key = crypto.randomBytes(4);
  out[headLen] = key[0];
  out[headLen + 1] = key[1];
  out[headLen + 2] = key[2];
  out[headLen + 3] = key[3];

  var k0 = key[0];
  var k1 = key[1];
  var k2 = key[2];
  var k3 = key[3];
  var offset = headLen + 4;
  var i = 0;
  var limit = len - 3;
  for (; i < limit; i += 4) {
    out[offset + i] = data[i] ^ k0;
    out[offset + i + 1] = data[i + 1] ^ k1;
    out[offset + i + 2] = data[i + 2] ^ k2;
    out[offset + i + 3] = data[i + 3] ^ k3;
  }
  for (; i < len; i += 1) {
    out[offset + i] = data[i] ^ key[i & 3];
  }
  return out;
}

// Reads every complete frame at the start of buf. Returns the frames and the
// unread remainder, which the caller keeps until more bytes arrive.
function readFrames(buf) {
  var frames = [];
  var pos = 0;
  var total = buf.length;
  while (total - pos >= 2) {
    var fin = (buf[pos] & 0x80) !== 0;
    var opcode = buf[pos] & 0x0f;
    var masked = (buf[pos + 1] & 0x80) !== 0;
    var len = buf[pos + 1] & 0x7f;
    var p = pos + 2;
    if (len === 126) {
      if (total - pos < 4) break;
      len = buf.readUInt16BE(pos + 2);
      p = pos + 4;
    } else if (len === 127) {
      if (total - pos < 10) break;
      var high = buf.readUInt32BE(pos + 2);
      var low = buf.readUInt32BE(pos + 6);
      len = high * TWO_POW_32 + low;
      p = pos + 10;
    }
    var key = null;
    if (masked) {
      if (total - p < 4) break;
      key = buf.slice(p, p + 4);
      p += 4;
    }
    if (total - p < len) break;
    var payload = buf.slice(p, p + len);
    if (key) payload = xorMask(payload, key);
    frames.push({ fin: fin, opcode: opcode, payload: payload });
    pos = p + len;
  }
  return { frames: frames, rest: pos === 0 ? buf : buf.slice(pos) };
}

// Opens ws://host:port/path. handlers: onOpen(), onMessage(text),
// onClose(err), onError(err), optional onPong(buf). onError is for failures
// before the socket opens; onClose is for everything after.
// Returns { send(text), ping(payload), close() }.
function connect(options, handlers) {
  var key = crypto.randomBytes(16).toString("base64");
  var handshakeTimeoutMs = typeof options.handshakeTimeoutMs === "number"
    ? options.handshakeTimeoutMs
    : DEFAULT_HANDSHAKE_TIMEOUT_MS;
  var state = {
    open: false,
    closed: false,
    socket: null,
    buf: zeroBuffer(0),
    frags: null,
    handshakeTimer: null,
  };
  var req = null;

  function clearHandshakeTimer() {
    if (state.handshakeTimer) {
      clearTimeout(state.handshakeTimer);
      state.handshakeTimer = null;
    }
  }

  function terminate(err) {
    if (state.closed) return;
    state.closed = true;
    clearHandshakeTimer();
    if (!state.open && req) {
      try { req.abort(); } catch (e) {}
    }
    if (state.socket) {
      try { state.socket.destroy(); } catch (e) {}
    }
    if (state.open) handlers.onClose(err || null);
    else handlers.onError(err || new Error("WebSocket closed before it opened"));
  }

  function write(opcode, payload) {
    if (!state.open || state.closed || !state.socket || state.socket.destroyed) return false;
    try {
      state.socket.write(encodeFrame(opcode, payload, true));
      return true;
    } catch (err) {
      terminate(err);
      return false;
    }
  }

  function handleFrame(frame) {
    // Control frames (0x8..0xF) may be interleaved between fragmented data frames.
    if (frame.opcode === OP_PING) {
      var pongPayload = frame.payload.length > MAX_CONTROL_PAYLOAD
        ? frame.payload.slice(0, MAX_CONTROL_PAYLOAD)
        : frame.payload;
      return void write(OP_PONG, pongPayload);
    }
    if (frame.opcode === OP_PONG) {
      if (handlers && typeof handlers.onPong === "function") {
        handlers.onPong(frame.payload);
      }
      return;
    }
    if (frame.opcode === OP_CLOSE) {
      write(OP_CLOSE, zeroBuffer(0));
      return void terminate(null);
    }
    if (frame.opcode === OP_TEXT || frame.opcode === OP_BINARY) {
      state.frags = [frame.payload];
    } else if (frame.opcode === OP_CONTINUATION) {
      if (!state.frags) return; // stray continuation: ignore
      state.frags.push(frame.payload);
    } else {
      return; // reserved opcode
    }
    if (frame.fin) {
      var message = state.frags.length === 1 ? state.frags[0] : Buffer.concat(state.frags);
      state.frags = null;
      handlers.onMessage(message.toString("utf8"));
    }
  }

  function pump() {
    var parsed = readFrames(state.buf);
    state.buf = parsed.rest;
    for (var i = 0; i < parsed.frames.length; i += 1) {
      if (state.closed) return;
      handleFrame(parsed.frames[i]);
    }
  }

  req = http.request({
    host: options.host,
    port: options.port,
    path: options.path || "/",
    headers: {
      Connection: "Upgrade",
      Upgrade: "websocket",
      "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": key,
    },
  });

  if (handshakeTimeoutMs > 0) {
    state.handshakeTimer = setTimeout(function () {
      if (state.open || state.closed) return;
      var timeoutErr = new Error("WebSocket handshake timed out after " + handshakeTimeoutMs + " ms");
      timeoutErr.code = "WS_HANDSHAKE_TIMEOUT";
      terminate(timeoutErr);
    }, handshakeTimeoutMs);
  }

  req.on("upgrade", function (res, socket, head) {
    clearHandshakeTimer();
    if (state.closed) {
      socket.destroy();
      return;
    }
    if (res.headers["sec-websocket-accept"] !== acceptKey(key)) {
      socket.destroy();
      terminate(new Error("WebSocket handshake rejected"));
      return;
    }
    state.socket = socket;
    state.open = true;
    state.buf = head && head.length ? head : zeroBuffer(0);
    if (typeof socket.setNoDelay === "function") socket.setNoDelay(true);
    socket.on("data", function (chunk) {
      if (state.closed) return;
      state.buf = state.buf.length ? Buffer.concat([state.buf, chunk]) : chunk;
      pump();
    });
    socket.on("error", function (err) { terminate(err); });
    socket.on("close", function () { terminate(null); });
    handlers.onOpen();
    if (!state.closed && state.buf.length) pump();
  });

  req.on("response", function (res) {
    clearHandshakeTimer();
    res.resume();
    terminate(new Error("WebSocket upgrade refused: HTTP " + res.statusCode));
  });
  req.on("error", function (err) { terminate(err); });
  req.end();

  return {
    send: function (text) {
      return write(OP_TEXT, utf8(text));
    },
    ping: function (payload) {
      var data = payload ? (Buffer.isBuffer(payload) ? payload : utf8(payload)) : zeroBuffer(0);
      if (data.length > MAX_CONTROL_PAYLOAD) data = data.slice(0, MAX_CONTROL_PAYLOAD);
      return write(OP_PING, data);
    },
    close: function () {
      if (state.closed) return;
      write(OP_CLOSE, zeroBuffer(0));
      terminate(null);
    },
  };
}

module.exports = {
  connect: connect,
  encodeFrame: encodeFrame,
  readFrames: readFrames,
  acceptKey: acceptKey,
  DEFAULT_HANDSHAKE_TIMEOUT_MS: DEFAULT_HANDSHAKE_TIMEOUT_MS,
};
