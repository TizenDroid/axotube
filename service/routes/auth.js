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

// The YouTube page on this TV. Every website open in the TV's browser also arrives over
// loopback, but a website cannot fake its Origin.
function isTvPage(req) {
  if (!isLoopback(req)) return false;
  var origin = readHeader(req, "origin");
  if (origin === "https://www.youtube.com") return true;
  var match = /^http:\/\/([^/:]+):8081$/.exec(origin);
  return !!match && (match[1] === "127.0.0.1" || match[1] === "localhost" || getLanAddresses().indexOf(match[1]) !== -1);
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

function isLocalTvHealthPath(req) {
  var raw = String((req && (req.originalUrl || req.url || req.path)) || "");
  var q = raw.indexOf("?");
  var pathname = q !== -1 ? raw.slice(0, q) : raw;
  return (
    pathname === "/api/dns-status" ||
    pathname === "/dns-status" ||
    pathname === "/api/mods-ping" ||
    pathname === "/mods-ping"
  );
}

function isPublicDiagnosticsReadPath(req) {
  var method = String((req && req.method) || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return false;
  var raw = String((req && (req.originalUrl || req.url || req.path)) || "");
  var q = raw.indexOf("?");
  var pathname = q !== -1 ? raw.slice(0, q) : raw;
  return (
    pathname === "/api/diagnostics/export" ||
    pathname === "/diagnostics/export" ||
    pathname === "/api/diagnostics/qr" ||
    pathname === "/diagnostics/qr"
  );
}

function createAuthMiddleware(getAuthToken) {
  return function requireApiAuth(req, res, next) {
    var expected = typeof getAuthToken === "function" ? getAuthToken() : String(getAuthToken || "");
    if (
      isLoopback(req) ||
      isPublicDiagnosticsReadPath(req) ||
      (isLocalTvHealthPath(req) && isLocalInterfaceAddress(req)) ||
      safeTokenEqual(suppliedToken(req), expected)
    ) {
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
    // The code leads to the token, so another website open on the TV must not read it.
    // Local tools send no Origin.
    if (readHeader(req, "origin") && !isTvPage(req)) {
      res.status(403).json({
        ok: false,
        error: "TV page only"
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


function newProxySessionToken() {
  return crypto.randomBytes(16).toString("hex");
}

function getPrimaryLanIp() {
  var addrs = getLanAddresses();
  return addrs.length > 0 ? addrs[0] : null;
}

function normalizeRemoteIp(addr) {
  var raw = String(addr || "").toLowerCase().trim();
  if (raw.indexOf("::ffff:") === 0) return raw.slice(7);
  return raw;
}

function isLocalInterfaceAddress(req) {
  var ip = normalizeRemoteIp(remoteAddress(req));
  if (!ip) return false;
  var addrs = getLanAddresses();
  for (var i = 0; i < addrs.length; i++) {
    if (String(addrs[i]).toLowerCase() === ip) return true;
  }
  return false;
}

function parseCookieValue(cookieHeader, name) {
  if (!cookieHeader || !name) return "";
  var parts = String(cookieHeader).split(";");
  var target = String(name) + "=";
  for (var i = 0; i < parts.length; i++) {
    var trimmed = parts[i].trim();
    if (trimmed.indexOf(target) === 0) {
      return trimmed.slice(target.length).trim();
    }
  }
  return "";
}

function parseQueryParam(rawUrl, key) {
  var s = String(rawUrl || "");
  var qIdx = s.indexOf("?");
  if (qIdx === -1) return "";
  var query = s.slice(qIdx + 1);
  var hashIdx = query.indexOf("#");
  if (hashIdx !== -1) query = query.slice(0, hashIdx);
  var pairs = query.split("&");
  var prefix = String(key) + "=";
  for (var i = 0; i < pairs.length; i++) {
    if (pairs[i].indexOf(prefix) === 0) {
      var val = pairs[i].slice(prefix.length);
      try { return decodeURIComponent(val); } catch (e) { return val; }
    }
  }
  return "";
}

function stripProxyTokenPrefix(req, expectedToken) {
  var rawUrl = String((req && req.url) || "/");
  var m = /^\/s\/([A-Za-z0-9_-]{8,128})(\/.*|\?.*|$)/.exec(rawUrl);
  if (!m) return { matched: false, token: "" };
  var tok = m[1];
  if (expectedToken && !safeTokenEqual(tok, expectedToken)) {
    return { matched: true, valid: false, token: tok };
  }
  var rest = m[2] || "/";
  if (rest.charAt(0) === "?") rest = "/" + rest;
  if (!rest) rest = "/";
  req.url = rest;
  var qIdx = rest.indexOf("?");
  req.path = qIdx !== -1 ? rest.slice(0, qIdx) : rest;
  return { matched: true, valid: true, token: tok };
}

function createProxyTokenMiddleware(options) {
  var opts = options || {};
  var getToken = typeof opts.getToken === "function"
    ? opts.getToken
    : function () { return String(opts.token || ""); };
  var cookieName = opts.cookieName || "axotube_proxy_token";

  return function proxyTokenMiddleware(req, res, next) {
    var expected = String(getToken() || "");
    var prefixInfo = stripProxyTokenPrefix(req, expected);

    // Loopback (127.0.0.1, ::1, ::ffff:127.0.0.1) is always allowed with zero friction.
    if (isLoopback(req)) {
      req.axotubeProxyAuth = { loopback: true, authenticated: true };
      return next();
    }

    if (req.method === "OPTIONS") {
      return next();
    }

    var authenticated = false;
    var shouldSetCookie = false;

    if (prefixInfo.matched && prefixInfo.valid) {
      authenticated = true;
      shouldSetCookie = true;
    }

    if (!authenticated) {
      var queryTok = parseQueryParam(req.url, "axotube_token");
      if (queryTok && safeTokenEqual(queryTok, expected)) {
        authenticated = true;
        shouldSetCookie = true;
      }
    }

    if (!authenticated) {
      var headerTok = readHeader(req, "x-axotube-proxy-token").trim();
      if (headerTok && safeTokenEqual(headerTok, expected)) {
        authenticated = true;
      }
    }

    if (!authenticated) {
      var cookieTok = parseCookieValue(readHeader(req, "cookie"), cookieName);
      if (cookieTok && safeTokenEqual(cookieTok, expected)) {
        authenticated = true;
      }
    }

    if (authenticated) {
      if (shouldSetCookie && expected) {
        var cookieVal = cookieName + "=" + expected + "; Path=/; HttpOnly; SameSite=Lax";
        var existing = res.getHeader ? res.getHeader("Set-Cookie") : null;
        if (Array.isArray(existing)) {
          res.setHeader("Set-Cookie", existing.concat([cookieVal]));
        } else if (existing) {
          res.setHeader("Set-Cookie", [String(existing), cookieVal]);
        } else {
          res.setHeader("Set-Cookie", cookieVal);
        }
      }
      req.axotubeProxyAuth = { loopback: false, authenticated: true };
      // For browser HTML navigations via /s/<token>/tv or /s/<token>/axotube/diagnostics,
      // redirect to the clean path after setting the HttpOnly cookie so window.location.pathname
      // stays "/tv" and relative URLs / SPA routing work identically to loopback.
      var acceptHeader = readHeader(req, "accept").toLowerCase();
      var strippedPath = String(req.path || "/");
      if (
        prefixInfo.matched &&
        prefixInfo.valid &&
        String(req.method || "GET").toUpperCase() === "GET" &&
        acceptHeader.indexOf("text/html") !== -1 &&
        (strippedPath === "/tv" || strippedPath === "/axotube/diagnostics")
      ) {
        res.setHeader("Location", req.url || strippedPath);
        res.status(302).end();
        return;
      }
      return next();
    }

    // Minimal health handshake for Tizen 9/10 same-device LAN fallback.
    var rawPath = String(req.path || "");
    if (!rawPath) {
      var qPos = String(req.url || "").indexOf("?");
      rawPath = qPos !== -1 ? String(req.url || "").slice(0, qPos) : String(req.url || "");
    }
    if (rawPath === "/axotube/health" && readHeader(req, "x-axotube-handshake").trim() === "1" && isLocalInterfaceAddress(req)) {
      req.axotubeProxyAuth = { loopback: false, authenticated: false, handshake: true };
      return next();
    }

    res.status(403).json({
      ok: false,
      error: "Proxy session token required"
    });
  };
}

module.exports = {
  newProxySessionToken: newProxySessionToken,
  getPrimaryLanIp: getPrimaryLanIp,
  isLocalInterfaceAddress: isLocalInterfaceAddress,
  parseCookieValue: parseCookieValue,
  createProxyTokenMiddleware: createProxyTokenMiddleware,

  newToken: newToken,
  newPairingCode: newPairingCode,
  remoteAddress: remoteAddress,
  isLoopback: isLoopback,
  safeTokenEqual: safeTokenEqual,
  suppliedToken: suppliedToken,
  isTvPage: isTvPage,
  getLanAddresses: getLanAddresses,
  getLanWebConfigUrls: getLanWebConfigUrls,
  createPairRateLimiter: createPairRateLimiter,
  createAuthMiddleware: createAuthMiddleware,
  mountAuthRoutes: mountAuthRoutes
};
