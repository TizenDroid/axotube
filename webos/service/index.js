"use strict";

// Thin LG webOS companion JS service entry (org.axotube.tv.service).
// Reuses shared service/ modules (config store, auth/pairing, commands, DIAL/SSDP,
// diagnostics, webConfigPage) and adds optional webos-service Luna bindings.
// Strict ES5 / Node 4-8 compatible.

var http = require("http");
var fs = require("fs");
var path = require("path");
var os = require("os");
var url = require("url");
var zlib = require("zlib");

var authRoutes = require("../../service/routes/auth.js");
var configRoutes = require("../../service/routes/config.js");
var commandRoutes = require("../../service/routes/commands.js");
var qrRoutes = require("../../service/routes/qr.js");
var dialMod = require("../../service/dialServer.js");
var diagnostics = require("../../service/diagnostics.js");
var webConfigMod = require("../../service/webConfigPage.js");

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
var MAX_BODY_BYTES = 64 * 1024;
var DIAL_ST = dialMod.DIAL_ST;
var CHUNK_NAME_RE = /^[a-z0-9-]+\.js$/;
var MAX_GZIP_CACHE_ENTRIES = 32;

function acceptsGzip(req) {
  var ae = req && req.headers && req.headers["accept-encoding"];
  if (!ae) return false;
  var str = String(ae);
  if (/(?:^|,|\s)gzip\s*;\s*q\s*=\s*0(?:\.0+)?(?:\s|,|$)/i.test(str)) return false;
  return /(?:^|,|\s)gzip(?:;|\s|,|$)/i.test(str);
}

function readServiceVersion() {
  try {
    var pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"));
    if (pkg && typeof pkg.version === "string" && pkg.version) return pkg.version;
  } catch (e) {}
  return "1.0.0";
}

function isSafeInt(val) {
  return (
    typeof val === "number" &&
    isFinite(val) &&
    Math.floor(val) === val &&
    Math.abs(val) <= 9007199254740991
  );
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

function setCorsHeaders(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Axotube-Token");
}

function sendJson(req, res, statusCode, payload) {
  setCorsHeaders(req, res);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(payload));
}

function sendXml(req, res, statusCode, xml, extraHeaders) {
  setCorsHeaders(req, res);
  var headers = { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "no-store" };
  if (extraHeaders) {
    var keys = Object.keys(extraHeaders);
    for (var i = 0; i < keys.length; i++) headers[keys[i]] = extraHeaders[keys[i]];
  }
  res.writeHead(statusCode, headers);
  res.end(xml);
}

function readRawBody(req, callback) {
  var chunks = [];
  var total = 0;
  var settled = false;
  function finish(err, body) {
    if (settled) return;
    settled = true;
    callback(err, body);
  }
  req.on("data", function (chunk) {
    if (settled) return;
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      var err = new Error("Payload too large");
      err.status = 413;
      finish(err, null);
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", function () {
    finish(null, Buffer.concat(chunks).toString("utf8"));
  });
  req.on("error", function (err) {
    err.status = 400;
    finish(err, null);
  });
}

function readJsonBody(req, callback) {
  readRawBody(req, function (err, raw) {
    if (err) return callback(err, null);
    var trimmed = String(raw || "").trim();
    if (!trimmed) return callback(null, {});
    try {
      callback(null, JSON.parse(trimmed));
    } catch (parseErr) {
      var bad = new Error("Invalid JSON");
      bad.status = 400;
      callback(bad, null);
    }
  });
}

function createWebOSService(options) {
  var opts = options || {};
  var requestedPort = typeof opts.port === "number" ? opts.port : DEFAULT_PORT;
  var host = opts.host || DEFAULT_HOST;
  var storeDir = resolveStoreDir(opts.storeDir);
  var chunksDir = opts.chunksDir || path.join(__dirname, "chunks");
  var checkLoopback = typeof opts.isLoopback === "function" ? opts.isLoopback : authRoutes.isLoopback;
  var version = opts.version || readServiceVersion();
  var webConfigHtml = opts.webConfigPage || webConfigMod.webConfigPage;
  var pairingCode = opts.pairingCode || authRoutes.newPairingCode();
  var startedAt = Date.now();

  var store = configRoutes.createConfigStore({ storeDir: storeDir, newToken: authRoutes.newToken, fs: fs });
  var commands = commandRoutes.createCommandStore({ maxQueue: 50 });
  var limiter = authRoutes.createPairRateLimiter();

  // Bounded in-memory gzip cache for /chunks/<name>.js keyed by filepath, validated by (mtimeMs, size).
  var chunkGzipCache = {};
  var chunkGzipOrder = [];

  function getCachedChunkGzip(file, mtimeMs, size, callback) {
    var existing = Object.prototype.hasOwnProperty.call(chunkGzipCache, file) ? chunkGzipCache[file] : null;
    if (existing && existing.mtimeMs === mtimeMs && existing.size === size) {
      return callback(null, existing.gzip);
    }
    fs.readFile(file, function (readErr, raw) {
      if (readErr) return callback(readErr);
      var gz;
      try {
        gz = zlib.gzipSync(raw);
      } catch (gzErr) {
        return callback(gzErr);
      }
      if (!Object.prototype.hasOwnProperty.call(chunkGzipCache, file)) {
        if (chunkGzipOrder.length >= MAX_GZIP_CACHE_ENTRIES) {
          var oldest = chunkGzipOrder.shift();
          if (oldest) delete chunkGzipCache[oldest];
        }
        chunkGzipOrder.push(file);
      }
      chunkGzipCache[file] = {
        mtimeMs: mtimeMs,
        size: size,
        gzip: gz
      };
      return callback(null, gz);
    });
  }

  var server = null;
  var running = false;
  var activePort = requestedPort;
  var lunaInstance = null;

  function launchWebOSApp(contentTarget) {
    var params = { id: APP_ID };
    if (contentTarget) params.params = { contentTarget: String(contentTarget) };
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
        diagnostics.record("warn", "Luna launch failed: " + e.message);
      }
    }
    return false;
  }

  function controlWebOSScreen(action, callback) {
    var done = typeof callback === "function" ? callback : function () {};
    var normalized = String(action || "").trim().toLowerCase();
    if (normalized !== "off" && normalized !== "on") {
      return done({ ok: false, status: 400, error: "Invalid screen action; expected 'off' or 'on'" });
    }
    if (typeof opts.controlScreen === "function") {
      try {
        opts.controlScreen(normalized, function (res) {
          if (res && res.ok) {
            done({ ok: true, action: normalized, response: res.response || {} });
          } else {
            done({
              ok: false,
              status: (res && res.status) || 503,
              error: (res && res.error) || "Screen control failed"
            });
          }
        });
        return;
      } catch (e) {
        return done({ ok: false, status: 500, error: e.message || "Screen control error" });
      }
    }
    if (!lunaInstance || typeof lunaInstance.call !== "function") {
      return done({ ok: false, status: 503, error: "Luna service unavailable" });
    }
    var uri =
      normalized === "off"
        ? "luna://com.webos.service.tvpower/power/turnOffScreen"
        : "luna://com.webos.service.tvpower/power/turnOnScreen";
    var payload = normalized === "off" ? { standbyMode: "active" } : {};
    try {
      lunaInstance.call(uri, payload, function (msg) {
        var data = msg && msg.payload ? msg.payload : msg || {};
        if (data && data.returnValue === false) {
          return done({
            ok: false,
            status: 503,
            error: data.errorText || "TV firmware denied screen control"
          });
        }
        return done({ ok: true, action: normalized, response: data });
      });
    } catch (e) {
      diagnostics.record("warn", "Luna screen control failed: " + e.message);
      done({ ok: false, status: 500, error: e.message || "Luna screen control failed" });
    }
  }

  var dial = dialMod.createDialServer({
    friendlyName: opts.friendlyName || "AxoTube (LG webOS)",
    serverToken: "webOS/1.0 UPnP/1.1 AxoTube/" + version,
    uuid: opts.uuid,
    enableSsdp: opts.enableSsdp !== false,
    ssdpPort: opts.ssdpPort,
    ssdpMulticastAddr: opts.ssdpMulticastAddr,
    getHttpPort: function () { return activePort; },
    onEvent: diagnostics.record,
    onLaunch: function (rawBody, parsedData) {
      var videoId = parsedData.v || parsedData.videoId || "";
      var playlistId = parsedData.list || parsedData.playlistId || "";
      if (videoId) {
        var playCmd = { action: "play", videoId: String(videoId).trim() };
        if (playlistId) playCmd.playlistId = String(playlistId).trim();
        commands.enqueue(playCmd);
      }
      launchWebOSApp(rawBody);
      diagnostics.record("info", "DIAL launch YouTube" + (videoId ? " (v=" + videoId + ")" : ""));
    }
  });

  var httpHelpers = {
    setCorsHeaders: setCorsHeaders,
    sendJson: sendJson,
    sendXml: sendXml,
    readRawBody: readRawBody
  };

  function handleConfigSave(req, res, strictCas) {
    readJsonBody(req, function (err, body) {
      if (err) return sendJson(req, res, err.status || 400, { ok: false, error: err.message });
      var hasEnv = body && typeof body === "object" && !Array.isArray(body) && Object.prototype.hasOwnProperty.call(body, "config");
      if (strictCas && !hasEnv) return sendJson(req, res, 400, { ok: false, error: "Invalid config push" });
      var clean = configRoutes.sanitizeConfig(hasEnv ? body.config : body);
      if (!clean) return sendJson(req, res, 400, { ok: false, error: strictCas ? "Invalid config push" : "Invalid config payload" });
      if (hasEnv) {
        if (!isSafeInt(body.revision) || body.revision < 0) return sendJson(req, res, 400, { ok: false, error: "Invalid config revision" });
        if (body.revision !== store.getRevision()) {
          return sendJson(req, res, 409, {
            ok: false,
            applied: false,
            error: strictCas ? "Stale config revision" : "Settings changed on TV; reload before saving",
            revision: store.getRevision()
          });
        }
      }
      var result = store.commitConfig(clean);
      if (!result.ok) return sendJson(req, res, 503, { ok: false, applied: false, error: "Unable to save settings" });
      sendJson(req, res, 200, { ok: true, applied: true, changed: result.changed, revision: store.getRevision(), platform: "webos" });
    });
  }

  function handleRequest(req, res) {
    var method = String(req.method || "GET").toUpperCase();
    var pathname = (url.parse(req.url || "/", true).pathname) || "/";

    if (method === "OPTIONS" || (method === "GET" && pathname === "/favicon.ico")) {
      setCorsHeaders(req, res);
      res.writeHead(204);
      res.end();
      return;
    }
    if (method === "GET" && pathname === "/") {
      setCorsHeaders(req, res);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(webConfigHtml);
      return;
    }
    if (method === "GET" && pathname === "/api/health") {
      return sendJson(req, res, 200, {
        ok: true,
        platform: "webos",
        service: SERVICE_ID,
        version: version,
        port: activePort,
        revision: store.getRevision(),
        dial: {
          running: running,
          ssdpBound: dial.isSsdpBound(),
          ssdpPort: dial.getSsdpPort(),
          state: dial.getYouTubeApp().state,
          uuid: dial.deviceUuid
        }
      });
    }
    if ((method === "GET" || method === "HEAD") && pathname.indexOf("/chunks/") === 0) {
      var rawPath = String(req.url || "/").split("?")[0].split("#")[0];
      var rawName = rawPath.indexOf("/chunks/") === 0 ? rawPath.slice("/chunks/".length) : "";
      var parsedName = pathname.slice("/chunks/".length);
      if (!CHUNK_NAME_RE.test(rawName) || !CHUNK_NAME_RE.test(parsedName) || rawName !== parsedName) {
        return sendJson(req, res, 400, { ok: false, error: "Invalid chunk name" });
      }
      var resolvedBase = path.resolve(chunksDir);
      var chunkFile = path.resolve(resolvedBase, rawName);
      if (chunkFile.indexOf(resolvedBase + path.sep) !== 0) {
        return sendJson(req, res, 400, { ok: false, error: "Invalid chunk path" });
      }
      return fs.stat(chunkFile, function (statErr, stat) {
        if (statErr || !stat || !stat.isFile()) {
          return sendJson(req, res, 404, { ok: false, error: "Chunk not found" });
        }
        var mtimeMs = typeof stat.mtimeMs === "number" ? stat.mtimeMs : stat.mtime.getTime();
        var useGzip = acceptsGzip(req);
        var etag = '"' + stat.size.toString(16) + "-" + Math.floor(mtimeMs).toString(16) + (useGzip ? "-gzip" : "") + '"';
        if (req.headers && req.headers["if-none-match"] === etag) {
          setCorsHeaders(req, res);
          res.writeHead(304, {
            "ETag": etag,
            "Cache-Control": "no-cache",
            "Vary": "Accept-Encoding"
          });
          res.end();
          return;
        }
        if (useGzip) {
          return getCachedChunkGzip(chunkFile, mtimeMs, stat.size, function (gzErr, gzBuf) {
            if (gzErr) {
              if (!res.headersSent) sendJson(req, res, 404, { ok: false, error: "Chunk not found" });
              return;
            }
            setCorsHeaders(req, res);
            res.writeHead(200, {
              "Content-Type": "application/javascript; charset=utf-8",
              "Cache-Control": "no-cache",
              "ETag": etag,
              "Content-Encoding": "gzip",
              "Vary": "Accept-Encoding",
              "Content-Length": gzBuf.length
            });
            if (method === "HEAD") {
              res.end();
              return;
            }
            res.end(gzBuf);
          });
        }
        setCorsHeaders(req, res);
        res.writeHead(200, {
          "Content-Type": "application/javascript; charset=utf-8",
          "Cache-Control": "no-cache",
          "ETag": etag,
          "Vary": "Accept-Encoding",
          "Content-Length": stat.size
        });
        if (method === "HEAD") {
          res.end();
          return;
        }
        fs.createReadStream(chunkFile)
          .on("error", function () {
            if (!res.headersSent) sendJson(req, res, 404, { ok: false, error: "Chunk not found" });
          })
          .pipe(res);
      });
    }
    if (method === "GET" && pathname === "/api/platform") {
      return sendJson(req, res, 200, { ok: true, platform: "webos", service: SERVICE_ID });
    }
    if (dial.handleHttpRequest(method, pathname, req, res, httpHelpers)) return;

    if (method === "GET" && (pathname === "/api/pairing-code" || pathname === "/api/pairing")) {
      if (!checkLoopback(req)) return sendJson(req, res, 403, { ok: false, error: "Loopback only" });
      return sendJson(req, res, 200, { ok: true, code: pairingCode, urls: authRoutes.getLanWebConfigUrls(activePort) });
    }
    if (method === "POST" && pathname === "/api/pair") {
      if (!limiter.allow(req)) return sendJson(req, res, 429, { ok: false, error: "Too many pairing attempts" });
      return readJsonBody(req, function (err, body) {
        if (err) return sendJson(req, res, err.status || 400, { ok: false, error: err.message });
        var code = body && String(body.code || "").trim();
        if (!code || code !== pairingCode) return sendJson(req, res, 403, { ok: false, error: "Invalid pairing code" });
        limiter.reset(req);
        sendJson(req, res, 200, { ok: true, token: store.getAuthToken() });
      });
    }

    if (pathname.indexOf("/api/") === 0 || pathname === "/axotube/config") {
      if (!checkLoopback(req) && !authRoutes.safeTokenEqual(authRoutes.suppliedToken(req), store.getAuthToken())) {
        return sendJson(req, res, 401, { ok: false, error: "Pairing required" });
      }
    }

    if (method === "GET" && (pathname === "/api/config" || pathname === "/axotube/config" || pathname === "/api/tv/config")) {
      return sendJson(req, res, 200, { ok: true, platform: "webos", revision: store.getRevision(), config: store.getConfig() });
    }
    if (method === "POST" && (pathname === "/api/config" || pathname === "/axotube/config")) return handleConfigSave(req, res, false);
    if (method === "POST" && (pathname === "/api/config/push" || pathname === "/api/tv/config")) return handleConfigSave(req, res, true);

    if (method === "POST" && pathname === "/api/webos/screen") {
      return readJsonBody(req, function (err, body) {
        if (err) return sendJson(req, res, err.status || 400, { ok: false, error: err.message });
        var action = "";
        if (body && typeof body.action === "string") action = body.action;
        else if (body && typeof body.power === "string") action = body.power;
        else if (body && typeof body.on === "boolean") action = body.on ? "on" : "off";
        controlWebOSScreen(action, function (result) {
          if (result && result.ok) {
            return sendJson(req, res, 200, {
              ok: true,
              action: result.action,
              response: result.response || {}
            });
          }
          sendJson(req, res, (result && result.status) || 503, {
            ok: false,
            error: (result && result.error) || "Screen control failed"
          });
        });
      });
    }

    if (method === "GET" && (pathname === "/api/command" || pathname === "/api/tv/commands")) {
      var head = commands.peek();
      var payload = head ? { id: head.id, command: head.command } : { id: null, command: null };
      if (pathname === "/api/tv/commands") payload.commands = commands.getQueue();
      return sendJson(req, res, 200, payload);
    }
    if (method === "POST" && (pathname === "/api/command" || pathname === "/api/tv/commands")) {
      return readJsonBody(req, function (err, body) {
        if (err) return sendJson(req, res, err.status || 400, { ok: false, error: err.message });
        var cmd = commandRoutes.normalizeCommand(body);
        if (!cmd) return sendJson(req, res, 400, { ok: false, error: "Unsupported command" });
        var queued = commands.enqueue(cmd);
        if (!queued) return sendJson(req, res, 429, { ok: false, error: "Command queue full" });
        sendJson(req, res, 200, { ok: true, id: queued.id, command: queued.command });
      });
    }
    if (method === "POST" && pathname === "/api/command/ack") {
      return readJsonBody(req, function (err, body) {
        if (err) return sendJson(req, res, err.status || 400, { ok: false, error: err.message });
        var r = commands.ack(body && body.id);
        sendJson(req, res, r.status, r.ok ? { ok: true } : { ok: false, error: r.error });
      });
    }
    if (method === "POST" && (pathname === "/api/nowplaying" || pathname === "/api/now-playing" || pathname === "/api/tv/now-playing")) {
      return readJsonBody(req, function (err, body) {
        if (err) return sendJson(req, res, err.status || 400, { ok: false, error: err.message });
        commands.setNowPlaying(body);
        sendJson(req, res, 200, { ok: true });
      });
    }
    if (method === "GET" && (pathname === "/api/nowplaying" || pathname === "/api/now-playing" || pathname === "/api/tv/now-playing")) {
      return sendJson(req, res, 200, { ok: true, nowPlaying: commands.getNowPlaying() });
    }
    if (method === "POST" && pathname === "/api/cast/restart") {
      if (!checkLoopback(req)) return sendJson(req, res, 403, { ok: false, error: "Loopback only" });
      dial.stopSsdp();
      dial.startSsdp();
      return sendJson(req, res, 200, { ok: true, restarted: true, reason: "restarting" });
    }
    if (method === "GET" && pathname === "/api/launch") {
      return sendJson(req, res, 200, { ok: true, debugger: false, supported: false, platform: "webos" });
    }
    if (method === "GET" && pathname === "/api/qr") {
      setCorsHeaders(req, res);
      return qrRoutes.handleQrRequest(req, res);
    }
    if (method === "GET" && pathname === "/api/diagnostics") {
      return sendJson(req, res, 200, {
        ok: true,
        platform: "webos",
        service: { id: SERVICE_ID, version: version, uptimeMs: Date.now() - startedAt },
        bundle: { current: version, available: false },
        launch: { debugger: false, reason: "webos-native" },
        dial: { ssdpBound: dial.isSsdpBound(), state: dial.getYouTubeApp().state },
        events: diagnostics.snapshot()
      });
    }
    sendJson(req, res, 404, { ok: false, error: "Not found" });
  }

  function start(callback) {
    if (running && server) {
      if (typeof callback === "function") callback(null, { port: activePort, ssdpPort: dial.getSsdpPort(), ssdpBound: dial.isSsdpBound() });
      return;
    }
    server = http.createServer(handleRequest);
    var settled = false;
    function finish(err) {
      if (settled) return;
      settled = true;
      if (typeof callback === "function") {
        callback(err, err ? null : { port: activePort, ssdpPort: dial.getSsdpPort(), ssdpBound: dial.isSsdpBound() });
      }
    }
    server.on("error", function (err) {
      running = false;
      diagnostics.record("error", "HTTP server error on port " + requestedPort + ": " + (err && err.code ? err.code : err.message));
      finish(err);
    });
    server.listen(requestedPort, host, function () {
      running = true;
      try {
        var addr = server.address();
        if (addr && typeof addr.port === "number") activePort = addr.port;
      } catch (e) {}
      diagnostics.record("info", "webOS companion service listening on port " + activePort);
      dial.startSsdp(function () { finish(null); });
    });
  }

  function onExit() {
    running = false;
    dial.stopSsdp();
  }

  function stop(callback) {
    running = false;
    dial.stopSsdp();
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
        srv.close(function () { if (typeof callback === "function") callback(); });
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
        if (err) return message.respond({ returnValue: false, errorText: err.message });
        message.respond({
          returnValue: true,
          running: true,
          platform: "webos",
          port: activePort,
          urls: authRoutes.getLanWebConfigUrls(activePort)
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
        dial: { ssdpBound: dial.isSsdpBound(), state: dial.getYouTubeApp().state }
      });
    });
    luna.register("stop", function (message) {
      stop(function () { message.respond({ returnValue: true, stopped: true }); });
    });
  }

  return {
    SERVICE_ID: SERVICE_ID,
    start: start,
    stop: stop,
    close: stop,
    registerLunaMethods: registerLunaMethods,
    getPort: function () { return activePort; },
    getSsdpPort: dial.getSsdpPort,
    isSsdpBound: dial.isSsdpBound,
    getPairingCode: function () { return pairingCode; },
    getAuthToken: store.getAuthToken,
    getConfig: store.getConfig,
    getRevision: store.getRevision,
    getCommandQueue: commands.getQueue,
    getYouTubeApp: dial.getYouTubeApp
  };
}

var defaultInstance = null;
if (WebOSService || require.main === module) {
  defaultInstance = createWebOSService({
    port: process.env.AXOTUBE_WEBOS_PORT ? Number(process.env.AXOTUBE_WEBOS_PORT) : DEFAULT_PORT
  });
  if (WebOSService) {
    try {
      defaultInstance.registerLunaMethods(new WebOSService(SERVICE_ID));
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
  normalizeCommand: commandRoutes.normalizeCommand,
  parseFormBody: dialMod.parseFormBody,
  safeTokenEqual: authRoutes.safeTokenEqual,
  isLoopback: authRoutes.isLoopback,
  instance: defaultInstance
};
