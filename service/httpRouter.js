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

createApp.createApp = createApp;
createApp.json = jsonBodyParser;
createApp.cors = corsMiddleware;

module.exports = createApp;
