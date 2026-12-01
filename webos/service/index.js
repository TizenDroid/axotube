"use strict";

// AxoTube LG webOS companion JS service (org.axotube.tv.service).
// Strict ES5 / Node 4-8 compatible, zero external npm dependencies.
// Serves the phone Web Config UI on port 8090 (platform: "webos") and provides
// a built-in DIAL / SSDP casting server for YouTube TV casting on LG webOS.

var http = require("http");
var dgram = require("dgram");
var fs = require("fs");
var path = require("path");
var os = require("os");
var crypto = require("crypto");
var url = require("url");

var WebOSService = null;
try {
  WebOSService = require("webos-service");
} catch (e) {
  WebOSService = null;
}

var SERVICE_ID = "org.axotube.tv.service";
var APP_ID = "org.axotube.tv";
var DEFAULT_PORT = 8090;
var DEFAULT_HOST = "0.0.0.0";
var SSDP_MULTICAST_ADDR = "239.255.255.250";
var SSDP_DEFAULT_PORT = 1900;
var DIAL_ST = "urn:dial-multiscreen-org:service:dial:1";
var MAX_BODY_BYTES = 64 * 1024;
var MAX_COMMAND_QUEUE = 50;
var MAX_DIAG_EVENTS = 80;
var PAIR_WINDOW_MS = 60 * 1000;
var PAIR_MAX_ATTEMPTS = 10;
var PAIR_MAP_PRUNE_THRESHOLD = 256;
var SSDP_NOTIFY_INTERVAL_MS = 30 * 1000;

function readServiceVersion() {
  try {
    var pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"));
    if (pkg && typeof pkg.version === "string" && pkg.version) return pkg.version;
  } catch (e) {}
  return "1.0.0";
}

function loadWebConfigPage() {
  try {
    var localMod = require("./webConfigPage.js");
    if (localMod && typeof localMod.webConfigPage === "string") {
      return localMod.webConfigPage;
    }
  } catch (e) {}
  try {
    var fallbackMod = require("../../service/webConfigPage.js");
    if (fallbackMod && typeof fallbackMod.webConfigPage === "string") {
      return fallbackMod.webConfigPage;
    }
  } catch (e) {}
  return "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>AxoTube Config</title></head><body><h1>AxoTube Config</h1></body></html>";
}

function toBuffer(str) {
  if (typeof Buffer.from === "function") {
    return Buffer.from(String(str), "utf8");
  }
  return new Buffer(String(str), "utf8");
}

function isSafeInt(val) {
  return (
    typeof val === "number" &&
    isFinite(val) &&
    Math.floor(val) === val &&
    Math.abs(val) <= 9007199254740991
  );
}

function newToken() {
  return crypto.randomBytes(32).toString("hex");
}

function newPairingCode() {
  var n = crypto.randomBytes(4).readUInt32BE(0) % 1000000;
  return ("000000" + n).slice(-6);
}

function randomUuidV4() {
  var b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  var h = b.toString("hex");
  return (
    h.slice(0, 8) +
    "-" +
    h.slice(8, 12) +
    "-" +
    h.slice(12, 16) +
    "-" +
    h.slice(16, 20) +
    "-" +
    h.slice(20)
  );
}

function safeTokenEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function remoteAddress(req) {
  var sock = req && req.socket;
  var conn = req && req.connection;
  return String((sock && sock.remoteAddress) || (conn && conn.remoteAddress) || "");
}

function defaultIsLoopback(req) {
  var addr = remoteAddress(req).toLowerCase();
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function getHeader(req, name) {
  if (!req || !req.headers) return "";
  var key = String(name || "").toLowerCase();
  var val = req.headers[key];
  if (Array.isArray(val)) return String(val[0] || "");
  return val !== undefined && val !== null ? String(val) : "";
}

function suppliedToken(req) {
  var auth = getHeader(req, "authorization");
  if (auth.indexOf("Bearer ") === 0) return auth.slice(7).trim();
  return getHeader(req, "x-axotube-token").trim();
}

function getLanAddresses() {
  var addrs = [];
  try {
    var interfaces = os.networkInterfaces();
    var names = Object.keys(interfaces);
    for (var i = 0; i < names.length; i++) {
      var entries = interfaces[names[i]] || [];
      for (var j = 0; j < entries.length; j++) {
        var entry = entries[j];
        var family = entry && entry.family;
        if (!entry || entry.internal || (family !== "IPv4" && family !== 4)) continue;
        if (!entry.address) continue;
        if (addrs.indexOf(entry.address) === -1) addrs.push(entry.address);
      }
    }
  } catch (e) {}
  return addrs;
}

function getLanWebConfigUrls(port) {
  var targetPort = port || DEFAULT_PORT;
  var addrs = getLanAddresses();
  var urls = [];
  for (var i = 0; i < addrs.length; i++) {
    urls.push("http://" + addrs[i] + ":" + targetPort);
  }
  return urls;
}

function resolveStoreDir(preferredDir) {
  if (preferredDir) {
    try {
      fs.accessSync(preferredDir, fs.W_OK);
      return preferredDir;
    } catch (e) {}
  }
  try {
    fs.accessSync(__dirname, fs.W_OK);
    return __dirname;
  } catch (e) {
    return os.tmpdir();
  }
}

function sanitizeConfig(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  var out = {};
  var keys = Object.keys(value);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var v = value[key];
    if (typeof v === "function" || typeof v === "undefined") return null;
    if (typeof v === "number" && !isFinite(v)) return null;
    out[key] = v;
  }
  return out;
}

function configEquals(a, b) {
  var keysA = Object.keys(a).sort();
  var keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) return false;
  for (var i = 0; i < keysA.length; i++) {
    var key = keysA[i];
    if (key !== keysB[i]) return false;
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) return false;
  }
  return true;
}

function xmlEscape(str) {
  return String(str === undefined || str === null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function parseFormBody(raw) {
  var out = {};
  var parts = String(raw || "").split("&");
  for (var i = 0; i < parts.length; i++) {
    var part = parts[i];
    if (!part) continue;
    var eq = part.indexOf("=");
    var rawKey = eq === -1 ? part : part.slice(0, eq);
    var rawVal = eq === -1 ? "" : part.slice(eq + 1);
    try {
      out[decodeURIComponent(rawKey.replace(/\+/g, " "))] = decodeURIComponent(rawVal.replace(/\+/g, " "));
    } catch (e) {
      out[rawKey] = rawVal;
    }
  }
  return out;
}

function normalizeCommand(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  var action = body.action;
  var videoId = body.videoId;
  var playlistId = body.playlistId;
  var query = body.query;
  var browseId = body.browseId;
  if ((action === "play" || action === "cast") && typeof videoId === "string" && videoId.trim()) {
    var cmd = {
      action: "play",
      videoId: videoId.trim()
    };
    if (typeof playlistId === "string" && playlistId.trim()) {
      cmd.playlistId = playlistId.trim();
    }
    return cmd;
  }
  if (action === "search" && typeof query === "string" && query.trim()) {
    return {
      action: "search",
      query: query.trim()
    };
  }
  if (action === "browse" && typeof browseId === "string" && browseId.trim()) {
    return {
      action: "browse",
      browseId: browseId.trim()
    };
  }
  if (action === "reload") {
    return { action: "reload" };
  }
  return null;
}

function createPairRateLimiter() {
  var attemptsByAddress = {};
  var entryCount = 0;

  function keyFor(req) {
    return remoteAddress(req).toLowerCase() || "unknown";
  }

  function allow(req) {
    var now = Date.now();
    var key = keyFor(req);
    var state = Object.prototype.hasOwnProperty.call(attemptsByAddress, key)
      ? attemptsByAddress[key]
      : null;
    if (!state || now - state.startedAt > PAIR_WINDOW_MS) {
      if (!state) entryCount += 1;
      state = { startedAt: now, attempts: 0 };
    }
    state.attempts += 1;
    attemptsByAddress[key] = state;
    if (entryCount > PAIR_MAP_PRUNE_THRESHOLD) {
      var keys = Object.keys(attemptsByAddress);
      for (var i = 0; i < keys.length; i++) {
        var addr = keys[i];
        if (now - attemptsByAddress[addr].startedAt > PAIR_WINDOW_MS) {
          delete attemptsByAddress[addr];
          entryCount -= 1;
        }
      }
    }
    return state.attempts <= PAIR_MAX_ATTEMPTS;
  }

  function reset(req) {
    var key = keyFor(req);
    if (Object.prototype.hasOwnProperty.call(attemptsByAddress, key)) {
      delete attemptsByAddress[key];
      entryCount -= 1;
    }
  }

  return { allow: allow, reset: reset };
}

function createConfigStore(storeDir) {
  var storePath = path.join(storeDir, "axotube-config-store.json");
  var storeTmpPath = storePath + ".tmp";

  function loadStore() {
    try {
      var parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        var clean = sanitizeConfig(parsed.config) || {};
        return {
          config: clean,
          revision: isSafeInt(parsed.revision) && parsed.revision >= 0 ? parsed.revision : 0,
          authToken:
            typeof parsed.authToken === "string" && parsed.authToken.length >= 32
              ? parsed.authToken
              : newToken()
        };
      }
    } catch (e) {}
    return {
      config: {},
      revision: 0,
      authToken: newToken()
    };
  }

  var initial = loadStore();
  var storedConfig = initial.config;
  var configRevision = initial.revision;
  var authToken = initial.authToken;

  function saveStore(config, revision) {
    var targetConfig = config !== undefined ? config : storedConfig;
    var targetRevision = revision !== undefined ? revision : configRevision;
    try {
      var body = JSON.stringify({
        config: targetConfig,
        revision: targetRevision,
        authToken: authToken
      });
      fs.writeFileSync(storeTmpPath, body, { encoding: "utf8", mode: 384 });
      fs.renameSync(storeTmpPath, storePath);
      return true;
    } catch (e) {
      try {
        if (fs.existsSync(storeTmpPath)) fs.unlinkSync(storeTmpPath);
      } catch (err) {}
      return false;
    }
  }

  var persisted = saveStore();

  function commitConfig(clean) {
    var changed = !configEquals(storedConfig, clean);
    if (!changed && persisted) {
      return { ok: true, changed: false };
    }
    var nextRev = changed ? configRevision + 1 : configRevision;
    if (!isSafeInt(nextRev) || !saveStore(clean, nextRev)) {
      return { ok: false };
    }
    storedConfig = clean;
    configRevision = nextRev;
    persisted = true;
    return { ok: true, changed: changed };
  }

  return {
    storePath: storePath,
    getConfig: function () { return storedConfig; },
    getRevision: function () { return configRevision; },
    getAuthToken: function () { return authToken; },
    commitConfig: commitConfig,
    saveStore: saveStore
  };
}

function readRawBody(req, callback) {
  var chunks = [];
  var total = 0;
  var overflow = false;
  var done = false;

  function finish(err, text) {
    if (done) return;
    done = true;
    callback(err, text);
  }

  req.on("data", function (chunk) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      overflow = true;
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", function () {
    if (overflow) {
      var err = new Error("Payload too large");
      err.status = 413;
      finish(err);
      return;
    }
    var raw = chunks.length ? Buffer.concat(chunks).toString("utf8") : "";
    finish(null, raw);
  });
  req.on("error", function () {
    var err = new Error("Read error");
    err.status = 400;
    finish(err);
  });
}

function readJsonBody(req, callback) {
  readRawBody(req, function (err, raw) {
    if (err) {
      callback(err);
      return;
    }
    var trimmed = String(raw || "").trim();
    if (!trimmed) {
      callback(null, {});
      return;
    }
    try {
      callback(null, JSON.parse(trimmed));
    } catch (e) {
      var parseErr = new Error("Invalid JSON");
      parseErr.status = 400;
      callback(parseErr);
    }
  });
}

function setCorsHeaders(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, PUT, PATCH, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-AxoTube-Token");
}

function sendJson(req, res, statusCode, payload) {
  setCorsHeaders(req, res);
  var body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function sendXml(req, res, statusCode, xml, extraHeaders) {
  setCorsHeaders(req, res);
  var headers = {
    "Content-Type": "application/xml; charset=utf-8",
    "Cache-Control": "no-store"
  };
  if (extraHeaders) {
    var keys = Object.keys(extraHeaders);
    for (var i = 0; i < keys.length; i++) {
      headers[keys[i]] = extraHeaders[keys[i]];
    }
  }
  res.writeHead(statusCode, headers);
  res.end(xml);
}

function createWebOSService(options) {
  var opts = options || {};
  var version = opts.version || readServiceVersion();
  var host = opts.host || DEFAULT_HOST;
  var requestedPort = typeof opts.port === "number" ? opts.port : DEFAULT_PORT;
  var storeDir = resolveStoreDir(opts.storeDir);
  var store = createConfigStore(storeDir);
  var webConfigHtml = typeof opts.webConfigPage === "string" ? opts.webConfigPage : loadWebConfigPage();
  var pairingCode = opts.pairingCode || newPairingCode();
  var checkLoopback = typeof opts.isLoopback === "function" ? opts.isLoopback : defaultIsLoopback;
  var limiter = createPairRateLimiter();

  var enableSsdp = opts.enableSsdp !== false;
  var ssdpPort = typeof opts.ssdpPort === "number" ? opts.ssdpPort : SSDP_DEFAULT_PORT;
  var ssdpMulticastAddr = opts.ssdpMulticastAddr || SSDP_MULTICAST_ADDR;
  var deviceUuid = opts.uuid || randomUuidV4();
  var friendlyName = opts.friendlyName || "AxoTube (LG webOS)";
  var lunaInstance = opts.lunaService || null;

  var startedAt = Date.now();
  var activePort = requestedPort;
  var server = null;
  var running = false;
  var stopped = false;

  var commandQueue = [];
  var nextCommandId = 1;
  var nowPlaying = null;
  var diagEvents = [];

  var youtubeApp = {
    name: "YouTube",
    state: "stopped",
    allowStop: true,
    pid: null,
    additionalData: {}
  };

  var ssdpSocket = null;
  var ssdpBound = false;
  var ssdpActivePort = ssdpPort;
  var ssdpNotifyTimer = null;
  var ssdpRestartTimer = null;

  function recordEvent(level, message) {
    diagEvents.push({
      t: Date.now(),
      level: String(level || "info"),
      message: String(message || "")
    });
    if (diagEvents.length > MAX_DIAG_EVENTS) {
      diagEvents.shift();
    }
  }

  function isAuthorized(req) {
    return checkLoopback(req) || safeTokenEqual(suppliedToken(req), store.getAuthToken());
  }

  function enqueueCommand(command) {
    if (!command || commandQueue.length >= MAX_COMMAND_QUEUE) return null;
    var queued = {
      id: nextCommandId++,
      command: command
    };
    commandQueue.push(queued);
    return queued;
  }

  function launchWebOSApp(contentTarget) {
    var params = { id: APP_ID };
    if (contentTarget) {
      params.params = { contentTarget: String(contentTarget) };
    }
    if (typeof opts.launchApp === "function") {
      try {
        opts.launchApp(params);
        return true;
      } catch (e) {
        return false;
      }
    }
    if (lunaInstance && typeof lunaInstance.call === "function") {
      try {
        lunaInstance.call("luna://com.webos.applicationManager/launch", params, function () {});
        return true;
      } catch (e) {
        recordEvent("warn", "Luna launch failed: " + e.message);
        return false;
      }
    }
    return false;
  }

  function primaryLocationHost(req) {
    var hdr = req ? getHeader(req, "host") : "";
    if (hdr) return hdr;
    var lan = getLanAddresses();
    var ip = lan.length ? lan[0] : "127.0.0.1";
    return ip + ":" + activePort;
  }

  function buildDeviceDescXml() {
    return [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<root xmlns="urn:schemas-upnp-org:device-1-0">',
      "  <specVersion>",
      "    <major>1</major>",
      "    <minor>0</minor>",
      "  </specVersion>",
      "  <device>",
      "    <deviceType>urn:dial-multiscreen-org:device:dial:1</deviceType>",
      "    <friendlyName>" + xmlEscape(friendlyName) + "</friendlyName>",
      "    <manufacturer>AxoTube</manufacturer>",
      "    <modelName>AxoTube</modelName>",
      "    <UDN>uuid:" + xmlEscape(deviceUuid) + "</UDN>",
      "  </device>",
      "</root>"
    ].join("\n");
  }

  function buildYouTubeAppXml() {
    var lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<service xmlns="urn:dial-multiscreen-org:schemas:dial" dialVer="2.1">',
      "  <name>YouTube</name>",
      '  <options allowStop="true"/>',
      "  <state>" + xmlEscape(youtubeApp.state) + "</state>"
    ];
    if (youtubeApp.state === "running") {
      lines.push('  <link rel="run" href="run"/>');
    }
    var adKeys = Object.keys(youtubeApp.additionalData || {});
    if (adKeys.length) {
      lines.push("  <additionalData>");
      for (var i = 0; i < adKeys.length; i++) {
        var k = adKeys[i].replace(/[^A-Za-z0-9_.-]/g, "");
        if (!k) continue;
        lines.push("    <" + k + ">" + xmlEscape(youtubeApp.additionalData[adKeys[i]]) + "</" + k + ">");
      }
      lines.push("  </additionalData>");
    }
    lines.push("</service>");
    return lines.join("\n");
  }

  function buildSsdpResponse() {
    var lan = getLanAddresses();
    var ip = lan.length ? lan[0] : "127.0.0.1";
    var locationUrl = "http://" + ip + ":" + activePort + "/ssdp/device-desc.xml";
    return [
      "HTTP/1.1 200 OK",
      "CACHE-CONTROL: max-age=1800",
      "DATE: " + new Date().toUTCString(),
      "EXT:",
      "LOCATION: " + locationUrl,
      "SERVER: webOS/1.0 UPnP/1.1 AxoTube/" + version,
      "ST: " + DIAL_ST,
      "USN: uuid:" + deviceUuid + "::" + DIAL_ST,
      "BOOTID.UPNP.ORG: 1",
      "",
      ""
    ].join("\r\n");
  }

  function buildSsdpNotify(nts) {
    var lan = getLanAddresses();
    var ip = lan.length ? lan[0] : "127.0.0.1";
    var locationUrl = "http://" + ip + ":" + activePort + "/ssdp/device-desc.xml";
    return [
      "NOTIFY * HTTP/1.1",
      "HOST: " + ssdpMulticastAddr + ":" + SSDP_DEFAULT_PORT,
      "CACHE-CONTROL: max-age=1800",
      "LOCATION: " + locationUrl,
      "NT: " + DIAL_ST,
      "NTS: " + nts,
      "SERVER: webOS/1.0 UPnP/1.1 AxoTube/" + version,
      "USN: uuid:" + deviceUuid + "::" + DIAL_ST,
      "",
      ""
    ].join("\r\n");
  }

  function sendSsdpNotify(nts) {
    if (!ssdpSocket || !ssdpBound) return;
    try {
      var msg = toBuffer(buildSsdpNotify(nts));
      ssdpSocket.send(msg, 0, msg.length, ssdpActivePort || SSDP_DEFAULT_PORT, ssdpMulticastAddr, function () {});
    } catch (e) {}
  }

  function stopSsdp() {
    if (ssdpNotifyTimer !== null) {
      clearInterval(ssdpNotifyTimer);
      ssdpNotifyTimer = null;
    }
    if (ssdpRestartTimer !== null) {
      clearTimeout(ssdpRestartTimer);
      ssdpRestartTimer = null;
    }
    if (ssdpSocket) {
      if (ssdpBound) {
        sendSsdpNotify("ssdp:byebye");
      }
      var sock = ssdpSocket;
      ssdpSocket = null;
      ssdpBound = false;
      try {
        sock.close();
      } catch (e) {}
    }
  }

  function startSsdp(callback) {
    if (!enableSsdp || stopped) {
      if (typeof callback === "function") callback(null, false);
      return;
    }
    stopSsdp();
    var done = false;
    function finish(err, ok) {
      if (done) return;
      done = true;
      if (typeof callback === "function") callback(err, ok);
    }

    var sock;
    try {
      sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    } catch (e) {
      try {
        sock = dgram.createSocket("udp4");
      } catch (err) {
        recordEvent("warn", "DIAL SSDP socket creation failed: " + err.message);
        finish(err, false);
        return;
      }
    }
    ssdpSocket = sock;

    sock.on("error", function (err) {
      recordEvent("warn", "DIAL SSDP socket error (" + (err && err.code ? err.code : "unknown") + ")");
      if (ssdpSocket === sock) {
        ssdpBound = false;
        ssdpSocket = null;
      }
      try {
        sock.close();
      } catch (e) {}
      finish(err, false);
    });

    sock.on("message", function (msg, rinfo) {
      var text = String(msg || "");
      if (text.indexOf("M-SEARCH") !== 0) return;
      var lower = text.toLowerCase();
      var matchesDial =
        lower.indexOf(DIAL_ST.toLowerCase()) !== -1 ||
        lower.indexOf("st: ssdp:all") !== -1 ||
        lower.indexOf("st: upnp:rootdevice") !== -1;
      if (!matchesDial) return;
      var reply = toBuffer(buildSsdpResponse());
      try {
        sock.send(reply, 0, reply.length, rinfo.port, rinfo.address, function () {});
      } catch (e) {}
    });

    sock.on("listening", function () {
      ssdpBound = true;
      try {
        var addr = sock.address();
        if (addr && typeof addr.port === "number") ssdpActivePort = addr.port;
      } catch (e) {}
      try {
        sock.setMulticastTTL(4);
      } catch (e) {}
      try {
        sock.addMembership(ssdpMulticastAddr);
      } catch (e) {
        // Multicast membership may be restricted in some sandboxes/TVs; unicast M-SEARCH still works.
        recordEvent("warn", "DIAL SSDP multicast join skipped: " + e.message);
      }
      sendSsdpNotify("ssdp:alive");
      ssdpNotifyTimer = setInterval(function () {
        if (!stopped && ssdpBound) sendSsdpNotify("ssdp:alive");
      }, SSDP_NOTIFY_INTERVAL_MS);
      if (ssdpNotifyTimer && typeof ssdpNotifyTimer.unref === "function") {
        ssdpNotifyTimer.unref();
      }
      recordEvent("info", "DIAL SSDP listening on UDP port " + ssdpActivePort);
      finish(null, true);
    });

    try {
      sock.bind(ssdpPort);
    } catch (err) {
      recordEvent("warn", "DIAL SSDP bind failed: " + err.message);
      ssdpBound = false;
      ssdpSocket = null;
      try {
        sock.close();
      } catch (e) {}
      finish(err, false);
    }
  }

  function handleConfigSave(req, res, strictCas) {
    readJsonBody(req, function (err, body) {
      if (err) {
        sendJson(req, res, err.status || 400, { ok: false, error: err.message });
        return;
      }
      var hasEnvelope =
        body &&
        typeof body === "object" &&
        !Array.isArray(body) &&
        Object.prototype.hasOwnProperty.call(body, "config");

      if (strictCas && !hasEnvelope) {
        sendJson(req, res, 400, { ok: false, error: "Invalid config push" });
        return;
      }
      var clean = sanitizeConfig(hasEnvelope ? body.config : body);
      if (!clean) {
        sendJson(req, res, 400, {
          ok: false,
          error: strictCas ? "Invalid config push" : "Invalid config payload"
        });
        return;
      }
      if (hasEnvelope) {
        if (!isSafeInt(body.revision) || body.revision < 0) {
          sendJson(req, res, 400, { ok: false, error: "Invalid config revision" });
          return;
        }
        if (body.revision !== store.getRevision()) {
          sendJson(req, res, 409, {
            ok: false,
            applied: false,
            error: strictCas
              ? "Stale config revision"
              : "Settings changed on TV; reload before saving",
            revision: store.getRevision()
          });
          return;
        }
      }
      var result = store.commitConfig(clean);
      if (!result.ok) {
        sendJson(req, res, 503, {
          ok: false,
          applied: false,
          error: "Unable to save settings"
        });
        return;
      }
      sendJson(req, res, 200, {
        ok: true,
        applied: true,
        changed: result.changed,
        revision: store.getRevision(),
        platform: "webos"
      });
    });
  }

  function handleRequest(req, res) {
    var method = String(req.method || "GET").toUpperCase();
    var parsedUrl = url.parse(req.url || "/", true);
    var pathname = parsedUrl.pathname || "/";

    if (method === "OPTIONS") {
      setCorsHeaders(req, res);
      res.writeHead(204);
      res.end();
      return;
    }

    // ---- Static / Public routes -------------------------------------------
    if (method === "GET" && pathname === "/favicon.ico") {
      setCorsHeaders(req, res);
      res.writeHead(204);
      res.end();
      return;
    }

    if (method === "GET" && pathname === "/") {
      setCorsHeaders(req, res);
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store"
      });
      res.end(webConfigHtml);
      return;
    }

    if (method === "GET" && pathname === "/api/health") {
      sendJson(req, res, 200, {
        ok: true,
        platform: "webos",
        service: SERVICE_ID,
        version: version,
        port: activePort,
        revision: store.getRevision(),
        dial: {
          running: running,
          ssdpBound: ssdpBound,
          ssdpPort: ssdpActivePort,
          state: youtubeApp.state,
          uuid: deviceUuid
        }
      });
      return;
    }

    if (method === "GET" && pathname === "/api/platform") {
      sendJson(req, res, 200, {
        ok: true,
        platform: "webos",
        service: SERVICE_ID
      });
      return;
    }

    // ---- DIAL HTTP endpoints (public for LAN casting) ---------------------
    if (method === "GET" && (pathname === "/ssdp/device-desc.xml" || pathname === "/dial/ssdp/device-desc.xml")) {
      var appUrlPrefix = pathname.indexOf("/dial/") === 0 ? "/dial/apps/" : "/apps/";
      sendXml(req, res, 200, buildDeviceDescXml(), {
        "Application-URL": "http://" + primaryLocationHost(req) + appUrlPrefix
      });
      return;
    }

    if (method === "GET" && (pathname === "/apps/YouTube" || pathname === "/dial/apps/YouTube")) {
      sendXml(req, res, 200, buildYouTubeAppXml());
      return;
    }

    if (method === "POST" && (pathname === "/apps/YouTube" || pathname === "/dial/apps/YouTube")) {
      readRawBody(req, function (err, rawBody) {
        if (err) {
          sendJson(req, res, err.status || 400, { ok: false, error: err.message });
          return;
        }
        var parsedData = parseFormBody(rawBody);
        var keys = Object.keys(parsedData);
        for (var i = 0; i < keys.length; i++) {
          youtubeApp.additionalData[keys[i]] = parsedData[keys[i]];
        }
        youtubeApp.state = "running";
        youtubeApp.pid = "run";

        var videoId = parsedData.v || parsedData.videoId || "";
        var playlistId = parsedData.list || parsedData.playlistId || "";
        if (videoId) {
          var playCmd = { action: "play", videoId: String(videoId).trim() };
          if (playlistId) playCmd.playlistId = String(playlistId).trim();
          enqueueCommand(playCmd);
        }
        launchWebOSApp(rawBody);
        recordEvent("info", "DIAL launch YouTube" + (videoId ? " (v=" + videoId + ")" : ""));

        var runPath = (pathname.indexOf("/dial/") === 0 ? "/dial/apps/YouTube/run" : "/apps/YouTube/run");
        setCorsHeaders(req, res);
        res.writeHead(201, {
          "Location": "http://" + primaryLocationHost(req) + runPath,
          "Content-Type": "text/plain; charset=utf-8"
        });
        res.end("");
      });
      return;
    }

    if (method === "POST" && (pathname === "/apps/YouTube/dial_data" || pathname === "/dial/apps/YouTube/dial_data")) {
      readRawBody(req, function (err, rawBody) {
        if (err) {
          sendJson(req, res, err.status || 400, { ok: false, error: err.message });
          return;
        }
        var parsedData = parseFormBody(rawBody);
        var keys = Object.keys(parsedData);
        for (var i = 0; i < keys.length; i++) {
          youtubeApp.additionalData[keys[i]] = parsedData[keys[i]];
        }
        youtubeApp.state = "running";
        youtubeApp.pid = "run";
        setCorsHeaders(req, res);
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("OK");
      });
      return;
    }

    if (method === "DELETE" && (pathname === "/apps/YouTube/run" || pathname === "/dial/apps/YouTube/run")) {
      if (youtubeApp.state !== "running") {
        setCorsHeaders(req, res);
        res.writeHead(404);
        res.end();
        return;
      }
      youtubeApp.state = "stopped";
      youtubeApp.pid = null;
      youtubeApp.additionalData = {};
      recordEvent("info", "DIAL stopped YouTube");
      setCorsHeaders(req, res);
      res.writeHead(200);
      res.end();
      return;
    }

    // ---- Pairing routes ---------------------------------------------------
    if (method === "GET" && (pathname === "/api/pairing-code" || pathname === "/api/pairing")) {
      if (!checkLoopback(req)) {
        sendJson(req, res, 403, { ok: false, error: "Loopback only" });
        return;
      }
      sendJson(req, res, 200, {
        ok: true,
        code: pairingCode,
        urls: getLanWebConfigUrls(activePort)
      });
      return;
    }

    if (method === "POST" && pathname === "/api/pair") {
      if (!limiter.allow(req)) {
        sendJson(req, res, 429, { ok: false, error: "Too many pairing attempts" });
        return;
      }
      readJsonBody(req, function (err, body) {
        if (err) {
          sendJson(req, res, err.status || 400, { ok: false, error: err.message });
          return;
        }
        var code = body && String(body.code || "").trim();
        if (!code || code !== pairingCode) {
          sendJson(req, res, 403, { ok: false, error: "Invalid pairing code" });
          return;
        }
        limiter.reset(req);
        sendJson(req, res, 200, {
          ok: true,
          token: store.getAuthToken()
        });
      });
      return;
    }

    // ---- Authenticated API gate -------------------------------------------
    if (pathname.indexOf("/api/") === 0 || pathname === "/axotube/config") {
      if (!isAuthorized(req)) {
        sendJson(req, res, 401, { ok: false, error: "Pairing required" });
        return;
      }
    }

    // ---- Config routes ----------------------------------------------------
    if (method === "GET" && (pathname === "/api/config" || pathname === "/axotube/config" || pathname === "/api/tv/config")) {
      sendJson(req, res, 200, {
        ok: true,
        platform: "webos",
        revision: store.getRevision(),
        config: store.getConfig()
      });
      return;
    }

    if (method === "POST" && (pathname === "/api/config" || pathname === "/axotube/config")) {
      handleConfigSave(req, res, false);
      return;
    }

    if (method === "POST" && (pathname === "/api/config/push" || pathname === "/api/tv/config")) {
      handleConfigSave(req, res, true);
      return;
    }

    // ---- Command queue routes ---------------------------------------------
    if (method === "GET" && (pathname === "/api/command" || pathname === "/api/tv/commands")) {
      var head = commandQueue[0] || null;
      var payload = head ? { id: head.id, command: head.command } : { id: null, command: null };
      if (pathname === "/api/tv/commands") {
        payload.commands = commandQueue.slice();
      }
      sendJson(req, res, 200, payload);
      return;
    }

    if (method === "POST" && (pathname === "/api/command" || pathname === "/api/tv/commands")) {
      readJsonBody(req, function (err, body) {
        if (err) {
          sendJson(req, res, err.status || 400, { ok: false, error: err.message });
          return;
        }
        var command = normalizeCommand(body);
        if (!command) {
          sendJson(req, res, 400, { ok: false, error: "Unsupported command" });
          return;
        }
        if (commandQueue.length >= MAX_COMMAND_QUEUE) {
          sendJson(req, res, 429, { ok: false, error: "Command queue full" });
          return;
        }
        var queued = enqueueCommand(command);
        sendJson(req, res, 200, {
          ok: true,
          id: queued.id,
          command: queued.command
        });
      });
      return;
    }

    if (method === "POST" && pathname === "/api/command/ack") {
      readJsonBody(req, function (err, body) {
        if (err) {
          sendJson(req, res, err.status || 400, { ok: false, error: err.message });
          return;
        }
        var id = body && Number(body.id);
        if (typeof id !== "number" || !isFinite(id)) {
          sendJson(req, res, 400, { ok: false, error: "Invalid command id" });
          return;
        }
        if (commandQueue.length && commandQueue[0].id === id) {
          commandQueue.shift();
          sendJson(req, res, 200, { ok: true });
          return;
        }
        sendJson(req, res, 409, { ok: false, error: "Command is no longer pending" });
      });
      return;
    }

    // ---- Now-playing routes -----------------------------------------------
    if (method === "POST" && (pathname === "/api/nowplaying" || pathname === "/api/tv/now-playing")) {
      readJsonBody(req, function (err, body) {
        if (err) {
          sendJson(req, res, err.status || 400, { ok: false, error: err.message });
          return;
        }
        var hasFields =
          body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length > 0;
        nowPlaying = hasFields ? body : null;
        sendJson(req, res, 200, { ok: true });
      });
      return;
    }

    if (method === "GET" && (pathname === "/api/nowplaying" || pathname === "/api/tv/now-playing")) {
      sendJson(req, res, 200, { ok: true, nowPlaying: nowPlaying });
      return;
    }

    // ---- Cast restart, launch stub & diagnostics --------------------------
    if (method === "POST" && pathname === "/api/cast/restart") {
      if (!checkLoopback(req)) {
        sendJson(req, res, 403, { ok: false, error: "Loopback only" });
        return;
      }
      stopSsdp();
      startSsdp();
      sendJson(req, res, 200, { ok: true, restarted: true, reason: "restarting" });
      return;
    }

    if (method === "GET" && pathname === "/api/launch") {
      sendJson(req, res, 200, {
        ok: true,
        debugger: false,
        supported: false,
        platform: "webos"
      });
      return;
    }

    if (method === "GET" && pathname === "/api/diagnostics") {
      sendJson(req, res, 200, {
        ok: true,
        platform: "webos",
        service: {
          id: SERVICE_ID,
          version: version,
          uptimeMs: Date.now() - startedAt
        },
        bundle: {
          current: version,
          available: false
        },
        launch: {
          debugger: false,
          reason: "webos-native"
        },
        dial: {
          ssdpBound: ssdpBound,
          state: youtubeApp.state
        },
        events: diagEvents.slice()
      });
      return;
    }

    sendJson(req, res, 404, { ok: false, error: "Not found" });
  }

  function start(callback) {
    if (running && server) {
      if (typeof callback === "function") {
        callback(null, { port: activePort, ssdpPort: ssdpActivePort, ssdpBound: ssdpBound });
      }
      return;
    }
    stopped = false;
    server = http.createServer(handleRequest);
    var settled = false;
    function finish(err) {
      if (settled) return;
      settled = true;
      if (typeof callback === "function") {
        callback(err, err ? null : { port: activePort, ssdpPort: ssdpActivePort, ssdpBound: ssdpBound });
      }
    }

    server.on("error", function (err) {
      running = false;
      recordEvent("error", "HTTP server error on port " + requestedPort + ": " + (err && err.code ? err.code : err.message));
      finish(err);
    });

    server.listen(requestedPort, host, function () {
      running = true;
      try {
        var addr = server.address();
        if (addr && typeof addr.port === "number") activePort = addr.port;
      } catch (e) {}
      recordEvent("info", "webOS companion service listening on port " + activePort);
      startSsdp(function () {
        finish(null);
      });
    });
  }

  function onExit() {
    stopped = true;
    running = false;
    stopSsdp();
  }

  function stop(callback) {
    stopped = true;
    running = false;
    stopSsdp();
    if (typeof process !== "undefined" && process && typeof process.removeListener === "function") {
      try {
        process.removeListener("SIGTERM", onSignal);
        process.removeListener("SIGINT", onSignal);
        process.removeListener("exit", onExit);
      } catch (e) {}
    }
    if (server && typeof server.close === "function") {
      var srv = server;
      server = null;
      try {
        srv.close(function () {
          if (typeof callback === "function") callback();
        });
        return;
      } catch (e) {}
    }
    server = null;
    if (typeof callback === "function") callback();
  }

  function onSignal() {
    var exitTimer = setTimeout(function () { process.exit(0); }, 250);
    if (exitTimer && typeof exitTimer.unref === "function") exitTimer.unref();
    stop(function () {
      clearTimeout(exitTimer);
      process.exit(0);
    });
  }

  if (opts.installSignalHandlers !== false && typeof process !== "undefined" && process && typeof process.once === "function") {
    process.once("SIGTERM", onSignal);
    process.once("SIGINT", onSignal);
    process.once("exit", onExit);
  }

  function registerLunaMethods(luna) {
    if (!luna || typeof luna.register !== "function") return;
    lunaInstance = luna;
    luna.register("start", function (message) {
      start(function (err) {
        if (err) {
          message.respond({ returnValue: false, errorText: err.message });
          return;
        }
        message.respond({
          returnValue: true,
          running: true,
          platform: "webos",
          port: activePort,
          urls: getLanWebConfigUrls(activePort)
        });
      });
    });
    luna.register("status", function (message) {
      message.respond({
        returnValue: true,
        running: running,
        platform: "webos",
        port: activePort,
        revision: store.getRevision(),
        dial: {
          ssdpBound: ssdpBound,
          state: youtubeApp.state
        }
      });
    });
    luna.register("stop", function (message) {
      stop(function () {
        message.respond({ returnValue: true, stopped: true });
      });
    });
  }

  return {
    SERVICE_ID: SERVICE_ID,
    start: start,
    stop: stop,
    close: stop,
    registerLunaMethods: registerLunaMethods,
    getPort: function () { return activePort; },
    getSsdpPort: function () { return ssdpActivePort; },
    isSsdpBound: function () { return ssdpBound; },
    getPairingCode: function () { return pairingCode; },
    getAuthToken: function () { return store.getAuthToken(); },
    getConfig: function () { return store.getConfig(); },
    getRevision: function () { return store.getRevision(); },
    getCommandQueue: function () { return commandQueue.slice(); },
    getYouTubeApp: function () { return youtubeApp; }
  };
}

var defaultInstance = null;

if (WebOSService || require.main === module) {
  defaultInstance = createWebOSService({
    port: process.env.AXOTUBE_WEBOS_PORT ? Number(process.env.AXOTUBE_WEBOS_PORT) : DEFAULT_PORT
  });
  if (WebOSService) {
    try {
      var luna = new WebOSService(SERVICE_ID);
      defaultInstance.registerLunaMethods(luna);
    } catch (e) {}
  }
  defaultInstance.start();
}

module.exports = {
  SERVICE_ID: SERVICE_ID,
  APP_ID: APP_ID,
  DEFAULT_PORT: DEFAULT_PORT,
  DIAL_ST: DIAL_ST,
  createWebOSService: createWebOSService,
  normalizeCommand: normalizeCommand,
  parseFormBody: parseFormBody,
  safeTokenEqual: safeTokenEqual,
  isLoopback: defaultIsLoopback,
  instance: defaultInstance
};
