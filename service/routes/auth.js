"use strict";

var os = require("os");
var crypto = require("crypto");

var PAIR_WINDOW_MS = 60 * 1000;
var PAIR_MAX_ATTEMPTS = 10;
var PAIR_MAP_PRUNE_THRESHOLD = 256;

function newToken() {
  return crypto.randomBytes(32).toString("hex");
}

function newPairingCode() {
  var n = crypto.randomBytes(4).readUInt32BE(0) % 1000000;
  // Node 4 (the TV service runtime) has no String.padStart.
  return ("000000" + n).slice(-6);
}

function remoteAddress(req) {
  var sock = req && req.socket;
  var conn = req && req.connection;
  return String((sock && sock.remoteAddress) || (conn && conn.remoteAddress) || "");
}

function isLoopback(req) {
  var addr = remoteAddress(req).toLowerCase();
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function safeTokenEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  // Constant-time compare without crypto.timingSafeEqual (Node 6.6+).
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function readHeader(req, name) {
  if (!req) return "";
  if (typeof req.get === "function") return String(req.get(name) || "");
  if (req.headers) {
    var val = req.headers[String(name || "").toLowerCase()];
    if (Array.isArray(val)) return String(val[0] || "");
    if (val !== undefined && val !== null) return String(val);
  }
  return "";
}

function suppliedToken(req) {
  var auth = readHeader(req, "authorization");
  if (auth.indexOf("Bearer ") === 0) return auth.slice(7).trim();
  return readHeader(req, "x-axotube-token").trim();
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
  } catch (err) {
    // Ignore network interface inspection failures.
  }
  return addrs;
}

function getLanWebConfigUrls(port) {
  var targetPort = port || 8090;
  var addrs = getLanAddresses();
  var urls = [];
  for (var i = 0; i < addrs.length; i++) {
    urls.push("http://" + addrs[i] + ":" + targetPort);
  }
  return urls;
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
      state = {
        startedAt: now,
        attempts: 0
      };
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

  return {
    allow: allow,
    reset: reset
  };
}

function createAuthMiddleware(getAuthToken) {
  return function requireApiAuth(req, res, next) {
    var expected = typeof getAuthToken === "function" ? getAuthToken() : String(getAuthToken || "");
    if (isLoopback(req) || safeTokenEqual(suppliedToken(req), expected)) {
      return next();
    }
    res.status(401).json({
      ok: false,
      error: "Pairing required"
    });
  };
}

function mountAuthRoutes(app, options) {
  var opts = options || {};
  var port = opts.port || 8090;
  var pairingCode = opts.pairingCode || newPairingCode();
  var getAuthToken = typeof opts.getAuthToken === "function"
    ? opts.getAuthToken
    : function () { return opts.authToken || ""; };
  var limiter = createPairRateLimiter();
  var requireApiAuth = createAuthMiddleware(getAuthToken);

  app.get("/api/pairing-code", function (req, res) {
    if (!isLoopback(req)) {
      res.status(403).json({
        ok: false,
        error: "Loopback only"
      });
      return;
    }
    res.json({
      ok: true,
      code: pairingCode,
      urls: getLanWebConfigUrls(port)
    });
  });

  app.post("/api/pair", function (req, res) {
    if (!limiter.allow(req)) {
      res.status(429).json({
        ok: false,
        error: "Too many pairing attempts"
      });
      return;
    }
    var code = req.body && String(req.body.code || "").trim();
    if (!code || code !== pairingCode) {
      res.status(403).json({
        ok: false,
        error: "Invalid pairing code"
      });
      return;
    }
    limiter.reset(req);
    res.json({
      ok: true,
      token: getAuthToken()
    });
  });

  app.use("/api", requireApiAuth);
  app.use("/axotube/config", requireApiAuth);

  return {
    pairingCode: pairingCode,
    requireApiAuth: requireApiAuth
  };
}

module.exports = {
  newToken: newToken,
  newPairingCode: newPairingCode,
  remoteAddress: remoteAddress,
  isLoopback: isLoopback,
  safeTokenEqual: safeTokenEqual,
  suppliedToken: suppliedToken,
  getLanAddresses: getLanAddresses,
  getLanWebConfigUrls: getLanWebConfigUrls,
  createPairRateLimiter: createPairRateLimiter,
  createAuthMiddleware: createAuthMiddleware,
  mountAuthRoutes: mountAuthRoutes
};
