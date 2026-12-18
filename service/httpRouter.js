"use strict";

// Minimal zero-dependency strict-ES5 HTTP micro-router with Express-compatible API.
// Compatible with Node 4.4.3+ (no const/let, arrows, template literals, or async/await).

var http = require("http");
var querystring = require("querystring");

var MIME_TYPES = {
  html: "text/html; charset=utf-8",
  json: "application/json; charset=utf-8",
  text: "text/plain; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  js: "application/javascript; charset=utf-8",
  css: "text/css; charset=utf-8"
};

var httpUtils = require("./shared/httpUtils.cjs");
var toBuffer = httpUtils.toBuffer;
var applyCorsHeaders = httpUtils.applyCorsHeaders;

function parseSizeLimit(limit) {
  if (typeof limit === "number" && isFinite(limit) && limit > 0) return limit;
  if (typeof limit !== "string") return 100 * 1024;
  var m = /^\s*(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?\s*$/i.exec(limit);
  if (!m) return 100 * 1024;
  var n = parseFloat(m[1]);
  var unit = (m[2] || "b").toLowerCase();
  if (unit === "kb") return Math.floor(n * 1024);
  if (unit === "mb") return Math.floor(n * 1024 * 1024);
  if (unit === "gb") return Math.floor(n * 1024 * 1024 * 1024);
  return Math.floor(n);
}

function compileRoutePattern(pattern) {
  if (!pattern || pattern === "*") {
    return { wildcard: true, exact: null, regex: null, keys: [] };
  }
  if (pattern.indexOf(":") === -1 && pattern.indexOf("*") === -1) {
    return { wildcard: false, exact: pattern, regex: null, keys: [] };
  }
  var keys = [];
  var escaped = pattern.replace(/([.+?^${}()|[\]\\])/g, "\\$1");
  var reStr = escaped.replace(/:([A-Za-z0-9_]+)/g, function (_, key) {
    keys.push(key);
    return "([^/]+)";
  }).replace(/\*/g, ".*");
  return {
    wildcard: false,
    exact: null,
    regex: new RegExp("^" + reStr + "$"),
    keys: keys
  };
}

function matchPath(compiled, pathname) {
  if (compiled.wildcard) return {};
  if (compiled.exact !== null) {
    return pathname === compiled.exact ? {} : null;
  }
  var m = compiled.regex.exec(pathname);
  if (!m) return null;
  var params = {};
  for (var i = 0; i < compiled.keys.length; i++) {
    try {
      params[compiled.keys[i]] = decodeURIComponent(m[i + 1]);
    } catch (e) {
      params[compiled.keys[i]] = m[i + 1];
    }
  }
  return params;
}

function matchPrefix(prefix, pathname) {
  if (!prefix || prefix === "/") return true;
  if (pathname === prefix) return true;
  var withSlash = prefix.charAt(prefix.length - 1) === "/" ? prefix : prefix + "/";
  return pathname.indexOf(withSlash) === 0;
}

function augmentRequest(req) {
  var rawUrl = req.url || "/";
  var qIdx = rawUrl.indexOf("?");
  var pathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
  var hashInPath = pathname.indexOf("#");
  if (hashInPath !== -1) pathname = pathname.slice(0, hashInPath);
  if (!pathname) pathname = "/";

  var rawQuery = qIdx === -1 ? "" : rawUrl.slice(qIdx + 1);
  if (rawQuery) {
    var hashInQuery = rawQuery.indexOf("#");
    if (hashInQuery !== -1) rawQuery = rawQuery.slice(0, hashInQuery);
  }

  req.pathname = pathname;
  req.path = pathname;
  req.params = {};

  var parsedQuery = null;
  Object.defineProperty(req, "query", {
    configurable: true,
    enumerable: true,
    get: function () {
      if (parsedQuery === null) {
        parsedQuery = rawQuery ? querystring.parse(rawQuery) : {};
      }
      return parsedQuery;
    },
    set: function (val) {
      parsedQuery = val;
    }
  });

  var sock = req.socket || req.connection;
  req.ip = (sock && sock.remoteAddress) || "";
  req.get = function (name) {
    var key = String(name || "").toLowerCase();
    if (key === "referrer" || key === "referer") {
      return req.headers.referrer || req.headers.referer;
    }
    return req.headers[key];
  };
  req.header = req.get;
  req.getCookie = function (name) {
    return httpUtils.parseCookieHeader(req.headers && req.headers.cookie, name);
  };
}

function augmentResponse(res) {
  res.status = function (code) {
    res.statusCode = code;
    return res;
  };
  res.set = function (field, value) {
    res.setHeader(field, value);
    return res;
  };
  res.header = res.set;
  res.type = function (type) {
    var key = String(type || "").toLowerCase();
    res.setHeader("Content-Type", MIME_TYPES[key] || String(type));
    return res;
  };
  res.contentType = res.type;
  res.json = function (obj) {
    if (!res.getHeader("Content-Type")) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
    }
    var payload = obj === undefined ? "" : JSON.stringify(obj);
    var buf = toBuffer(payload);
    if (!res.headersSent) res.setHeader("Content-Length", buf.length);
    res.end(buf);
    return res;
  };
  res.send = function (body) {
    if (body === undefined || body === null) {
      if (!res.headersSent) res.setHeader("Content-Length", 0);
      res.end();
      return res;
    }
    if (Buffer.isBuffer(body)) {
      if (!res.getHeader("Content-Type")) {
        res.setHeader("Content-Type", "application/octet-stream");
      }
      if (!res.headersSent) res.setHeader("Content-Length", body.length);
      res.end(body);
      return res;
    }
    if (typeof body === "string") {
      if (!res.getHeader("Content-Type")) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
      }
      var buf = toBuffer(body);
      if (!res.headersSent) res.setHeader("Content-Length", buf.length);
      res.end(buf);
      return res;
    }
    return res.json(body);
  };
}

function createApp() {
  var layers = [];

  function app(req, res) {
    augmentRequest(req);
    augmentResponse(res);

    var idx = 0;
    var method = String(req.method || "GET").toUpperCase();

    function next(err) {
      if (res.finished) return;

      while (idx < layers.length) {
        var layer = layers[idx++];
        var isErrorHandler = layer.fn.length === 4;

        if (err) {
          if (!isErrorHandler) continue;
          if (layer.prefix && !matchPrefix(layer.prefix, req.path)) continue;
          try {
            layer.fn(err, req, res, next);
          } catch (e) {
            next(e);
          }
          return;
        }

        if (isErrorHandler) continue;

        if (layer.type === "middleware") {
          if (layer.prefix && !matchPrefix(layer.prefix, req.path)) continue;
          try {
            layer.fn(req, res, next);
          } catch (e) {
            next(e);
          }
          return;
        }

        var methodOk =
          layer.method === "ALL" ||
          layer.method === method ||
          (layer.method === "GET" && method === "HEAD");
        if (!methodOk) continue;

        var params = matchPath(layer.compiled, req.path);
        if (!params) continue;
        req.params = params;
        try {
          layer.fn(req, res, next);
        } catch (e) {
          next(e);
        }
        return;
      }

      if (!res.headersSent && !res.finished) {
        if (err) {
          res.status(err.status || 500).json({
            ok: false,
            error: err.message || "Internal Server Error"
          });
        } else {
          res.status(404).type("text/plain").send("Cannot " + method + " " + req.path);
        }
      }
    }

    next();
  }

  app.use = function () {
    var args = Array.prototype.slice.call(arguments);
    var prefix = "";
    if (typeof args[0] === "string") {
      prefix = args.shift();
    }
    for (var i = 0; i < args.length; i++) {
      if (typeof args[i] === "function") {
        layers.push({ type: "middleware", prefix: prefix, fn: args[i] });
      }
    }
    return app;
  };

  function addRoute(method, path) {
    var handlers = Array.prototype.slice.call(arguments, 2);
    var compiled = compileRoutePattern(path);
    for (var i = 0; i < handlers.length; i++) {
      if (typeof handlers[i] === "function") {
        layers.push({
          type: "route",
          method: method,
          compiled: compiled,
          fn: handlers[i]
        });
      }
    }
    return app;
  }

  var methods = ["get", "post", "put", "patch", "delete", "options", "all"];
  for (var m = 0; m < methods.length; m++) {
    (function (name) {
      var upper = name.toUpperCase();
      app[name] = function (path) {
        var args = [upper, path].concat(Array.prototype.slice.call(arguments, 1));
        return addRoute.apply(null, args);
      };
    })(methods[m]);
  }

  app.listen = function () {
    var server = http.createServer(app);
    return server.listen.apply(server, arguments);
  };

  return app;
}

function jsonBodyParser(options) {
  var opts = options || {};
  var limit = parseSizeLimit(opts.limit || "100kb");

  return function parseJsonBody(req, res, next) {
    var contentType = String((req.headers && req.headers["content-type"]) || "");
    if (!/\bjson\b|\+json/i.test(contentType)) {
      if (req.body === undefined) req.body = {};
      return next();
    }

    var chunks = [];
    var size = 0;
    var done = false;

    function fail(status, message) {
      if (done) return;
      done = true;
      var err = new Error(message);
      err.status = status;
      next(err);
    }

    req.on("data", function (chunk) {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        req.resume();
        fail(413, "Payload too large");
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", function () {
      if (done) return;
      done = true;
      var raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        req.body = {};
        return next();
      }
      try {
        req.body = JSON.parse(raw);
      } catch (e) {
        var err = new Error("Invalid JSON");
        err.status = 400;
        return next(err);
      }
      next();
    });

    req.on("error", function () {
      fail(400, "Bad request");
    });
  };
}

function corsMiddleware(options) {
  var opts = options || {};
  var origin = opts.origin !== undefined ? opts.origin : "*";
  var methods = opts.methods || "GET,HEAD,PUT,PATCH,POST,DELETE";
  var credentials = !!opts.credentials;
  var optionsStatus = typeof opts.optionsSuccessStatus === "number" ? opts.optionsSuccessStatus : 204;

  return function handleCors(req, res, next) {
    applyCorsHeaders(res, { origin: origin, methods: methods, credentials: credentials });
    if (req.method === "OPTIONS") {
      var reqHeaders = req.headers && req.headers["access-control-request-headers"];
      if (reqHeaders) {
        res.setHeader("Access-Control-Allow-Headers", String(reqHeaders));
      }
      res.status(optionsStatus).end();
      return;
    }
    next();
  };
}

function readReqHeader(req, name) {
  if (!req) return "";
  if (typeof req.get === "function") return String(req.get(name) || "");
  if (req.headers) {
    var val = req.headers[String(name || "").toLowerCase()];
    if (Array.isArray(val)) return String(val[0] || "");
    if (val !== undefined && val !== null) return String(val);
  }
  return "";
}

function getRemoteAddress(req) {
  if (!req) return "";
  if (req.socket && req.socket.remoteAddress) return String(req.socket.remoteAddress);
  if (req.connection && req.connection.remoteAddress) return String(req.connection.remoteAddress);
  if (req.ip) return String(req.ip);
  return "";
}

function isSameTvYoutubeRequest(req, networkInterfacesFn) {
  var remoteIp = getRemoteAddress(req);
  if (!httpUtils.isLocalInterfaceIp(remoteIp, networkInterfacesFn)) return false;
  var origin = readReqHeader(req, "origin").trim().toLowerCase();
  if (origin === "https://www.youtube.com" || origin === "https://youtube.com") {
    return true;
  }
  var referer = readReqHeader(req, "referer").trim().toLowerCase();
  if (referer.indexOf("https://www.youtube.com/") === 0 || referer.indexOf("https://youtube.com/") === 0) {
    return true;
  }
  return false;
}

function stripSessionPathPrefix(req, expectedToken) {
  var rawUrl = String((req && req.url) || "/");
  var m = /^\/s\/([A-Za-z0-9_-]{8,128})(\/.*|\?.*|$)/.exec(rawUrl);
  if (!m) return { matched: false, valid: false, token: "" };
  var tok = m[1];
  if (!expectedToken || !httpUtils.constantTimeEqual(tok, expectedToken)) {
    return { matched: true, valid: false, token: tok };
  }
  var rest = m[2] || "/";
  if (rest.charAt(0) === "?") rest = "/" + rest;
  if (!rest) rest = "/";
  req.url = rest;
  var qIdx = rest.indexOf("?");
  req.path = qIdx !== -1 ? rest.slice(0, qIdx) : rest;
  req.pathname = req.path;
  return { matched: true, valid: true, token: tok };
}

function validateSessionToken(req, expectedToken, options) {
  var opts = options || {};
  var expected = String(expectedToken || "");
  var cookieName = opts.cookieName || "axo_session";
  var legacyCookieName = opts.legacyCookieName || "axotube_proxy_token";
  var remoteIp = getRemoteAddress(req);

  if (httpUtils.isLoopbackAddress(remoteIp)) {
    return {
      valid: true,
      loopback: true,
      sameTvOrigin: false,
      source: "loopback",
      shouldSetCookie: false,
      prefixMatched: false
    };
  }

  var prefixInfo = stripSessionPathPrefix(req, expected);
  if (prefixInfo.matched && prefixInfo.valid) {
    return {
      valid: true,
      loopback: false,
      sameTvOrigin: false,
      source: "path",
      shouldSetCookie: true,
      prefixMatched: true
    };
  }

  if (expected) {
    var headerTok = readReqHeader(req, "x-axotube-token").trim() ||
      readReqHeader(req, "x-axotube-proxy-token").trim();
    if (headerTok && httpUtils.constantTimeEqual(headerTok, expected)) {
      return {
        valid: true,
        loopback: false,
        sameTvOrigin: false,
        source: "header",
        shouldSetCookie: true,
        prefixMatched: false
      };
    }

    var rawUrl = String((req && req.url) || "/");
    var queryTok = httpUtils.parseQueryParam(rawUrl, "_axo_token") ||
      httpUtils.parseQueryParam(rawUrl, "axotube_token");
    if (queryTok && httpUtils.constantTimeEqual(queryTok, expected)) {
      return {
        valid: true,
        loopback: false,
        sameTvOrigin: false,
        source: "query",
        shouldSetCookie: true,
        prefixMatched: false
      };
    }

    var cookieHeader = readReqHeader(req, "cookie");
    var sessionCookie = httpUtils.parseCookieHeader(cookieHeader, cookieName) ||
      httpUtils.parseCookieHeader(cookieHeader, legacyCookieName);
    if (sessionCookie && httpUtils.constantTimeEqual(sessionCookie, expected)) {
      return {
        valid: true,
        loopback: false,
        sameTvOrigin: false,
        source: "cookie",
        shouldSetCookie: false,
        prefixMatched: false
      };
    }
  }

  if (opts.allowSameTvYoutube !== false && isSameTvYoutubeRequest(req, opts.networkInterfaces)) {
    return {
      valid: true,
      loopback: false,
      sameTvOrigin: true,
      source: "same-tv-youtube",
      shouldSetCookie: false,
      prefixMatched: false
    };
  }

  return {
    valid: false,
    loopback: false,
    sameTvOrigin: false,
    source: null,
    shouldSetCookie: false,
    prefixMatched: prefixInfo.matched
  };
}

function createSessionAuthMiddleware(options) {
  var opts = options || {};
  var getToken = typeof opts.getToken === "function"
    ? opts.getToken
    : function () { return String(opts.token || ""); };
  var cookieName = opts.cookieName || "axo_session";
  var publicPaths = Array.isArray(opts.publicPaths) ? opts.publicPaths : [
    "/health",
    "/api/health",
    "/axotube/health",
    "/config",
    "/config/",
    "/axotube/config",
    "/axotube/config/",
    "/api/session-info",
    "/api/dns-status",
    "/api/mods-ping"
  ];

  function isPublicPath(pathname) {
    for (var i = 0; i < publicPaths.length; i++) {
      if (pathname === publicPaths[i]) return true;
    }
    return false;
  }

  return function sessionAuthMiddleware(req, res, next) {
    var expected = String(getToken() || "");
    if (req.method === "OPTIONS") {
      return next();
    }

    var result = validateSessionToken(req, expected, {
      cookieName: cookieName,
      legacyCookieName: "axotube_proxy_token",
      allowSameTvYoutube: opts.allowSameTvYoutube !== false,
      networkInterfaces: opts.networkInterfaces
    });

    if (result.valid) {
      if (result.shouldSetCookie && expected) {
        var cookieVal = cookieName + "=" + expected + "; Path=/; HttpOnly; SameSite=Lax";
        httpUtils.appendSetCookieHeader(res, cookieVal);
      }
      req.axotubeProxyAuth = {
        loopback: result.loopback,
        authenticated: true,
        sameTvOrigin: result.sameTvOrigin,
        source: result.source
      };
      var acceptHeader = readReqHeader(req, "accept").toLowerCase();
      var strippedPath = String(req.path || "/");
      if (
        result.prefixMatched &&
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

    var rawPath = String(req.path || "");
    if (!rawPath) {
      var qPos = String(req.url || "").indexOf("?");
      rawPath = qPos !== -1 ? String(req.url || "").slice(0, qPos) : String(req.url || "");
    }

    // Minimal health handshake for Tizen 9/10 same-device LAN fallback.
    var isHandshake =
      (rawPath === "/axotube/health" || rawPath === "/health" || rawPath === "/api/health") &&
      readReqHeader(req, "x-axotube-handshake").trim() === "1" &&
      httpUtils.isLocalInterfaceIp(getRemoteAddress(req), opts.networkInterfaces);

    if (isHandshake) {
      req.axotubeProxyAuth = { loopback: false, authenticated: false, handshake: true, source: "handshake" };
      return next();
    }

    if (isPublicPath(rawPath)) {
      req.axotubeProxyAuth = { loopback: false, authenticated: false, handshake: false, source: "public" };
      return next();
    }

    res.status(403).json({
      ok: false,
      error: "Proxy session token required"
    });
  };
}

createApp.createApp = createApp;
createApp.json = jsonBodyParser;
createApp.cors = corsMiddleware;
createApp.validateSessionToken = validateSessionToken;
createApp.createSessionAuthMiddleware = createSessionAuthMiddleware;

module.exports = createApp;
