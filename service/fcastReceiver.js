"use strict";

// Pure Node 4.4.3 ES5 opt-in FCast v3/v4 binary framing TCP receiver and local media URL validator.
// Wire format: [4-byte UInt32LE length (= 1 + body.length)][1-byte opcode][UTF-8 JSON body].
// Default port: 46899. Strictly opt-in (enableFcastReceiver === true) and LAN-only.

var net = require("net");
var url = require("url");
var events = require("events");
var dialServer = require("./dialServer.js");

var DEFAULT_FCAST_PORT = 46899;
var FCAST_VERSION = 4;
var MAX_FRAME_BYTES = 256 * 1024;

var OPCODES = {
  NONE: 0,
  PLAY: 1,
  PAUSE: 2,
  RESUME: 3,
  STOP: 4,
  SEEK: 5,
  PLAYBACK_UPDATE: 6,
  VOLUME_UPDATE: 7,
  SET_VOLUME: 8,
  PLAYBACK_ERROR: 9,
  SET_SPEED: 10,
  VERSION: 11,
  PING: 12,
  PONG: 13,
  INITIAL: 14,
};

var STATE_TO_FCAST_CODE = {
  idle: 0,
  playing: 1,
  paused: 2,
};

function allocBuffer(size) {
  var buf = new Buffer(size);
  buf.fill(0);
  return buf;
}

function utf8Buffer(str) {
  return new Buffer(String(str || ""), "utf8");
}

function encodeFrame(opcode, payload) {
  var bodyBuf = null;
  if (payload !== undefined && payload !== null) {
    var json = typeof payload === "string" ? payload : JSON.stringify(payload);
    bodyBuf = utf8Buffer(json);
  }
  var bodyLen = bodyBuf ? bodyBuf.length : 0;
  var frameLen = 1 + bodyLen;
  if (frameLen > MAX_FRAME_BYTES) {
    throw new Error("FCast frame exceeds max size (" + MAX_FRAME_BYTES + " bytes)");
  }
  var out = allocBuffer(4 + frameLen);
  out.writeUInt32LE(frameLen, 0);
  out.writeUInt8(opcode & 0xff, 4);
  if (bodyBuf && bodyLen > 0) {
    bodyBuf.copy(out, 5);
  }
  return out;
}

function decodeFrames(buffer, maxFrameBytes) {
  var limit = typeof maxFrameBytes === "number" && maxFrameBytes > 0 ? maxFrameBytes : MAX_FRAME_BYTES;
  var frames = [];
  var offset = 0;
  var error = null;

  while (buffer.length - offset >= 4) {
    var frameLen = buffer.readUInt32LE(offset);
    if (frameLen < 1 || frameLen > limit) {
      error = new Error("Invalid FCast frame length: " + frameLen);
      break;
    }
    if (buffer.length - offset < 4 + frameLen) {
      break;
    }
    var opcode = buffer.readUInt8(offset + 4);
    var bodyRaw = frameLen > 1 ? buffer.slice(offset + 5, offset + 4 + frameLen).toString("utf8") : "";
    var parsedBody = null;
    if (bodyRaw) {
      try {
        parsedBody = JSON.parse(bodyRaw);
      } catch (e) {
        error = new Error("Malformed FCast JSON body for opcode " + opcode);
        break;
      }
    }
    frames.push({
      opcode: opcode,
      body: parsedBody,
      rawBody: bodyRaw,
    });
    offset += 4 + frameLen;
  }

  return {
    frames: frames,
    remainder: offset > 0 ? buffer.slice(offset) : buffer,
    error: error,
  };
}

function parseStrictIpv4ForUrl(host) {
  if (typeof host !== "string") return null;
  var parts = host.split(".");
  if (parts.length !== 4) return null;
  var out = [];
  for (var i = 0; i < 4; i++) {
    if (!/^[0-9]{1,3}$/.test(parts[i])) return null;
    var n = parseInt(parts[i], 10);
    if (isNaN(n) || n < 0 || n > 255) return null;
    out.push(n);
  }
  return out;
}

function isBlockedSsrfHost(rawHost) {
  if (typeof rawHost !== "string") return true;
  var host = rawHost.trim().toLowerCase();
  if (!host) return true;
  if (host.charAt(0) === "[" && host.charAt(host.length - 1) === "]") {
    host = host.slice(1, -1);
  }
  if (host.indexOf("::ffff:") === 0) {
    host = host.slice(7);
    // Block hex-encoded IPv6-mapped link-local (::ffff:a9fe:xxxx -> 169.254.x.x) or 0.0.0.0/8 (::ffff:00xx:xxxx)
    if (/^a9fe:/i.test(host) || /^0{1,2}[0-9a-f]{0,2}:/i.test(host)) {
      return true;
    }
  }
  // Block single-integer / hex / octal IPv4 SSRF bypasses (e.g. 2852039166, 0xa9fea9fe, 0251.0376.0251.0376)
  if (/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(host)) {
    return true;
  }
  if (/^0[0-7]+\.[0-7.]+$/.test(host)) {
    return true;
  }

  // Block cloud metadata hostnames
  if (
    host === "metadata.google.internal" ||
    host === "metadata.goog" ||
    host === "instance-data"
  ) {
    return true;
  }

  var octets = parseStrictIpv4ForUrl(host);
  if (octets) {
    var a = octets[0];
    var b = octets[1];
    // 0.0.0.0/8 unspecified
    if (a === 0) return true;
    // 169.254.0.0/16 link-local & cloud metadata (169.254.169.254)
    if (a === 169 && b === 254) return true;
    // 224.0.0.0/4 multicast and 240.0.0.0/4 reserved
    if (a >= 224) return true;
    return false;
  }

  // IPv6 link-local (fe80::/10), unspecified (::), multicast (ff00::/8)
  if (host.indexOf(":") !== -1) {
    if (host === "::" || host === "0:0:0:0:0:0:0:0") return true;
    var first = host.split(":")[0];
    if (first && first.length === 4) {
      var val = parseInt(first, 16);
      if (!isNaN(val)) {
        if ((val & 0xffc0) === 0xfe80) return true;
        if ((val & 0xff00) === 0xff00) return true;
      }
    }
  }

  return false;
}

function isAllowedLocalMediaUrl(rawUrl, options) {
  var opts = options || {};
  if (typeof rawUrl !== "string") return false;
  var trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 4096) return false;
  if (/[\r\n\x00-\x1f]/.test(trimmed)) return false;

  var parsed = url.parse(trimmed);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return false;
  }
  var hostname = parsed.hostname;
  if (!hostname) return false;

  if (isBlockedSsrfHost(hostname)) {
    return false;
  }

  if (opts.lanOnly === true) {
    var lower = hostname.toLowerCase();
    if (lower === "localhost" || /^[a-z0-9-]+\.local$/.test(lower)) {
      return true;
    }
    return dialServer.isPrivateLanIp(lower);
  }

  return true;
}

function clampNumber(val, min, max, fallback) {
  if (typeof val !== "number" || !isFinite(val)) return fallback;
  if (val < min) return min;
  if (val > max) return max;
  return val;
}

function cloneShallow(obj) {
  if (!obj || typeof obj !== "object") return obj;
  var out = {};
  var keys = Object.keys(obj);
  for (var i = 0; i < keys.length; i++) {
    out[keys[i]] = obj[keys[i]];
  }
  return out;
}

function createFcastReceiver(options) {
  var opts = options || {};
  var enabled = opts.enableFcastReceiver === true;
  var listenPort = typeof opts.port === "number" ? opts.port : DEFAULT_FCAST_PORT;
  var listenHost = opts.host || "0.0.0.0";
  var displayName = opts.displayName || "AxoTube";
  var appVersion = opts.appVersion || "1.0.0";
  var maxFrameBytes =
    typeof opts.maxFrameBytes === "number" && opts.maxFrameBytes > 0
      ? opts.maxFrameBytes
      : MAX_FRAME_BYTES;
  var allowLinkLocal = opts.allowLinkLocal === true;
  var lanOnlyMedia = opts.lanOnlyMedia === true;
  var onEvent = typeof opts.onEvent === "function" ? opts.onEvent : function () {};
  var onCommand = typeof opts.onCommand === "function" ? opts.onCommand : null;

  var emitter = new events.EventEmitter();
  function emitCommand(cmd) {
    emitter.emit("command", cmd);
    if (onCommand) {
      try {
        onCommand(cmd);
      } catch (e) {}
    }
  }
  var server = null;
  var activePort = listenPort;
  var running = false;
  var clients = [];

  var playbackState = {
    state: "idle",
    url: null,
    content: null,
    container: null,
    time: 0,
    duration: 0,
    speed: 1,
    volume: 1,
    headers: null,
    metadata: null,
    updatedAt: Date.now(),
  };

  function getPlaybackState() {
    return {
      state: playbackState.state,
      url: playbackState.url,
      content: playbackState.content,
      container: playbackState.container,
      time: playbackState.time,
      duration: playbackState.duration,
      speed: playbackState.speed,
      volume: playbackState.volume,
      headers: playbackState.headers ? cloneShallow(playbackState.headers) : null,
      metadata: playbackState.metadata ? cloneShallow(playbackState.metadata) : null,
      updatedAt: playbackState.updatedAt,
    };
  }

  function writeFrame(socket, opcode, payload) {
    if (!socket || socket.destroyed) return;
    try {
      socket.write(encodeFrame(opcode, payload));
    } catch (e) {}
  }

  function broadcastFrame(opcode, payload) {
    var frame;
    try {
      frame = encodeFrame(opcode, payload);
    } catch (e) {
      return;
    }
    for (var i = 0; i < clients.length; i++) {
      var sock = clients[i];
      if (sock && !sock.destroyed) {
        try {
          sock.write(frame);
        } catch (err) {}
      }
    }
  }

  function buildPlaybackUpdatePayload() {
    return {
      generationTime: Date.now(),
      time: playbackState.time,
      duration: playbackState.duration,
      state: STATE_TO_FCAST_CODE[playbackState.state] || 0,
      speed: playbackState.speed,
    };
  }

  function buildVolumeUpdatePayload() {
    return {
      generationTime: Date.now(),
      volume: playbackState.volume,
    };
  }

  function buildInitialPayload() {
    return {
      version: FCAST_VERSION,
      displayName: displayName,
      appName: "AxoTube",
      appVersion: appVersion,
      playData: playbackState.url ? {
        container: playbackState.container,
        url: playbackState.url,
        time: playbackState.time,
        speed: playbackState.speed,
        metadata: playbackState.metadata,
      } : null,
      capabilities: {
        play: true,
        pause: true,
        resume: true,
        stop: true,
        seek: true,
        setVolume: true,
        setSpeed: true,
        localMedia: true,
      },
    };
  }

  function updatePlaybackState(patch) {
    if (!patch || typeof patch !== "object") return getPlaybackState();
    var playbackChanged = false;
    var volumeChanged = false;

    if (typeof patch.state === "string" && STATE_TO_FCAST_CODE.hasOwnProperty(patch.state)) {
      playbackState.state = patch.state;
      playbackChanged = true;
    }
    if (patch.url !== undefined) {
      playbackState.url = patch.url;
      playbackChanged = true;
    }
    if (patch.content !== undefined) {
      playbackState.content = patch.content;
      playbackChanged = true;
    }
    if (patch.container !== undefined) {
      playbackState.container = patch.container;
      playbackChanged = true;
    }
    if (typeof patch.time === "number" && isFinite(patch.time) && patch.time >= 0) {
      playbackState.time = patch.time;
      playbackChanged = true;
    }
    if (typeof patch.duration === "number" && isFinite(patch.duration) && patch.duration >= 0) {
      playbackState.duration = patch.duration;
      playbackChanged = true;
    }
    if (typeof patch.speed === "number" && isFinite(patch.speed)) {
      playbackState.speed = clampNumber(patch.speed, 0.25, 4.0, 1);
      playbackChanged = true;
    }
    if (typeof patch.volume === "number" && isFinite(patch.volume)) {
      playbackState.volume = clampNumber(patch.volume, 0, 1, 1);
      volumeChanged = true;
    }
    if (patch.headers !== undefined) {
      playbackState.headers = patch.headers && typeof patch.headers === "object" ? cloneShallow(patch.headers) : null;
    }
    if (patch.metadata !== undefined) {
      playbackState.metadata = patch.metadata && typeof patch.metadata === "object" ? cloneShallow(patch.metadata) : null;
    }

    playbackState.updatedAt = Date.now();
    if (playbackChanged) {
      broadcastFrame(OPCODES.PLAYBACK_UPDATE, buildPlaybackUpdatePayload());
    }
    if (volumeChanged) {
      broadcastFrame(OPCODES.VOLUME_UPDATE, buildVolumeUpdatePayload());
    }
    return getPlaybackState();
  }

  function sendPlaybackError(message, targetSocket) {
    var payload = { message: String(message || "Playback error") };
    if (targetSocket) {
      writeFrame(targetSocket, OPCODES.PLAYBACK_ERROR, payload);
    } else {
      broadcastFrame(OPCODES.PLAYBACK_ERROR, payload);
    }
  }

  function handleFrame(socket, frame) {
    var op = frame.opcode;
    var body = frame.body || {};

    if (op === OPCODES.PING) {
      writeFrame(socket, OPCODES.PONG);
      return;
    }

    if (op === OPCODES.PONG) {
      emitter.emit("pong", { remoteAddress: socket.remoteAddress, timestamp: Date.now() });
      return;
    }

    if (op === OPCODES.VERSION) {
      writeFrame(socket, OPCODES.VERSION, { version: FCAST_VERSION });
      emitCommand({ type: "version", opcode: op, payload: body });
      return;
    }

    if (op === OPCODES.INITIAL) {
      writeFrame(socket, OPCODES.INITIAL, buildInitialPayload());
      emitCommand({ type: "initial", opcode: op, payload: body });
      return;
    }

    if (op === OPCODES.PLAY) {
      var targetUrl = typeof body.url === "string" ? body.url.trim() : "";
      var hasContent = typeof body.content === "string" && body.content.length > 0;
      if (targetUrl) {
        if (!isAllowedLocalMediaUrl(targetUrl, { lanOnly: lanOnlyMedia })) {
          onEvent("warn", "FCast Play rejected blocked URL: " + targetUrl);
          sendPlaybackError("Blocked or invalid media URL", socket);
          emitter.emit("rejected", { reason: "blocked-url", url: targetUrl });
          return;
        }
      } else if (hasContent) {
        onEvent("warn", "FCast Play rejected unsupported inline content without url");
        sendPlaybackError("Inline content playback without URL is not supported", socket);
        emitter.emit("rejected", { reason: "unsupported-inline-content" });
        return;
      } else {
        sendPlaybackError("Play command requires url", socket);
        return;
      }

      playbackState.state = "playing";
      playbackState.url = targetUrl || null;
      playbackState.content = hasContent ? body.content : null;
      playbackState.container = typeof body.container === "string" ? body.container : null;
      playbackState.time = clampNumber(body.time, 0, 86400 * 7, 0);
      playbackState.speed = clampNumber(body.speed, 0.25, 4.0, 1);
      playbackState.headers = body.headers && typeof body.headers === "object" ? cloneShallow(body.headers) : null;
      playbackState.metadata = body.metadata && typeof body.metadata === "object" ? cloneShallow(body.metadata) : null;
      playbackState.updatedAt = Date.now();

      broadcastFrame(OPCODES.PLAYBACK_UPDATE, buildPlaybackUpdatePayload());
      emitCommand({ type: "play", opcode: op, payload: getPlaybackState() });
      return;
    }

    if (op === OPCODES.PAUSE) {
      playbackState.state = "paused";
      playbackState.updatedAt = Date.now();
      broadcastFrame(OPCODES.PLAYBACK_UPDATE, buildPlaybackUpdatePayload());
      emitCommand({ type: "pause", opcode: op, payload: getPlaybackState() });
      return;
    }

    if (op === OPCODES.RESUME) {
      playbackState.state = "playing";
      playbackState.updatedAt = Date.now();
      broadcastFrame(OPCODES.PLAYBACK_UPDATE, buildPlaybackUpdatePayload());
      emitCommand({ type: "resume", opcode: op, payload: getPlaybackState() });
      return;
    }

    if (op === OPCODES.STOP) {
      playbackState.state = "idle";
      playbackState.url = null;
      playbackState.content = null;
      playbackState.container = null;
      playbackState.time = 0;
      playbackState.duration = 0;
      playbackState.headers = null;
      playbackState.metadata = null;
      playbackState.updatedAt = Date.now();
      broadcastFrame(OPCODES.PLAYBACK_UPDATE, buildPlaybackUpdatePayload());
      emitCommand({ type: "stop", opcode: op, payload: getPlaybackState() });
      return;
    }

    if (op === OPCODES.SEEK) {
      if (typeof body.time !== "number" || !isFinite(body.time) || body.time < 0) {
        sendPlaybackError("Invalid seek time", socket);
        return;
      }
      playbackState.time = body.time;
      playbackState.updatedAt = Date.now();
      broadcastFrame(OPCODES.PLAYBACK_UPDATE, buildPlaybackUpdatePayload());
      emitCommand({ type: "seek", opcode: op, payload: { time: playbackState.time } });
      return;
    }

    if (op === OPCODES.SET_VOLUME) {
      if (typeof body.volume !== "number" || !isFinite(body.volume)) {
        sendPlaybackError("Invalid volume", socket);
        return;
      }
      playbackState.volume = clampNumber(body.volume, 0, 1, playbackState.volume);
      playbackState.updatedAt = Date.now();
      broadcastFrame(OPCODES.VOLUME_UPDATE, buildVolumeUpdatePayload());
      emitCommand({ type: "setVolume", opcode: op, payload: { volume: playbackState.volume } });
      return;
    }

    if (op === OPCODES.SET_SPEED) {
      if (typeof body.speed !== "number" || !isFinite(body.speed) || body.speed <= 0) {
        sendPlaybackError("Invalid speed", socket);
        return;
      }
      playbackState.speed = clampNumber(body.speed, 0.25, 4.0, playbackState.speed);
      playbackState.updatedAt = Date.now();
      broadcastFrame(OPCODES.PLAYBACK_UPDATE, buildPlaybackUpdatePayload());
      emitCommand({ type: "setSpeed", opcode: op, payload: { speed: playbackState.speed } });
      return;
    }

    if (op === OPCODES.PLAYBACK_ERROR) {
      emitCommand({ type: "playbackError", opcode: op, payload: body });
      return;
    }
  }

  function removeClient(socket) {
    var idx = clients.indexOf(socket);
    if (idx !== -1) clients.splice(idx, 1);
  }

  function handleConnection(socket) {
    var remoteIp = socket && socket.remoteAddress ? String(socket.remoteAddress) : "";
    if (!dialServer.isPrivateLanIp(remoteIp, { allowLinkLocal: allowLinkLocal })) {
      onEvent("warn", "FCast rejected non-LAN client: " + remoteIp);
      emitter.emit("rejected", { reason: "non-lan-client", remoteAddress: remoteIp });
      try {
        socket.destroy();
      } catch (e) {}
      return;
    }

    clients.push(socket);
    var recvBuf = allocBuffer(0);

    var maxAggregateBytes = Math.max(maxFrameBytes * 2 + 64, maxFrameBytes + 64);
    socket.on("data", function (chunk) {
      var bufChunk = Buffer.isBuffer(chunk) ? chunk : utf8Buffer(chunk);
      if (recvBuf.length + bufChunk.length > maxAggregateBytes) {
        onEvent("warn", "FCast client exceeded max buffer size; closing connection");
        sendPlaybackError("Frame exceeds maximum allowed size", socket);
        try {
          socket.destroy();
        } catch (e) {}
        return;
      }
      recvBuf = Buffer.concat([recvBuf, bufChunk]);
      var decoded = decodeFrames(recvBuf, maxFrameBytes);
      recvBuf = decoded.remainder;

      for (var i = 0; i < decoded.frames.length; i++) {
        handleFrame(socket, decoded.frames[i]);
      }

      if (decoded.error) {
        onEvent("warn", "FCast framing error: " + decoded.error.message);
        sendPlaybackError(decoded.error.message, socket);
        try {
          socket.destroy();
        } catch (e) {}
      }
    });

    socket.on("close", function () {
      removeClient(socket);
    });

    socket.on("error", function () {
      removeClient(socket);
    });
  }

  function start(callback) {
    var cb = typeof callback === "function" ? callback : function () {};
    if (!enabled) {
      onEvent("info", "FCast receiver disabled (opt-in enableFcastReceiver is false)");
      cb(null, false);
      return false;
    }
    if (running && server) {
      cb(null, true);
      return true;
    }

    var settled = false;
    function finish(err, ok) {
      if (settled) return;
      settled = true;
      cb(err, ok);
    }

    server = net.createServer(handleConnection);
    server.on("error", function (err) {
      onEvent("warn", "FCast TCP server error: " + (err ? err.message : "unknown"));
      running = false;
      finish(err, false);
    });

    server.listen(listenPort, listenHost, function () {
      running = true;
      try {
        var addr = server.address();
        if (addr && typeof addr.port === "number") activePort = addr.port;
      } catch (e) {}
      onEvent("info", "FCast v4 receiver listening on TCP port " + activePort);
      finish(null, true);
    });
    return true;
  }

  function stop(callback) {
    var cb = typeof callback === "function" ? callback : function () {};
    running = false;
    for (var i = 0; i < clients.length; i++) {
      try {
        clients[i].destroy();
      } catch (e) {}
    }
    clients = [];
    if (!server) {
      cb(null);
      return;
    }
    var srv = server;
    server = null;
    try {
      srv.close(function () {
        cb(null);
      });
    } catch (e) {
      cb(null);
    }
  }

  return {
    OPCODES: OPCODES,
    FCAST_VERSION: FCAST_VERSION,
    isEnabled: function () { return enabled; },
    isRunning: function () { return running; },
    getPort: function () { return activePort; },
    getClientCount: function () { return clients.length; },
    start: start,
    stop: stop,
    getPlaybackState: getPlaybackState,
    updatePlaybackState: updatePlaybackState,
    sendPlaybackError: sendPlaybackError,
    on: emitter.on.bind(emitter),
    once: emitter.once.bind(emitter),
    removeListener: emitter.removeListener.bind(emitter),
  };
}

module.exports = {
  DEFAULT_FCAST_PORT: DEFAULT_FCAST_PORT,
  FCAST_VERSION: FCAST_VERSION,
  MAX_FRAME_BYTES: MAX_FRAME_BYTES,
  OPCODES: OPCODES,
  encodeFrame: encodeFrame,
  decodeFrames: decodeFrames,
  isAllowedLocalMediaUrl: isAllowedLocalMediaUrl,
  createFcastReceiver: createFcastReceiver,
};
