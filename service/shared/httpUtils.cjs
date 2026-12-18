// Shared Node 4-safe HTTP buffer, CORS, auth, and dual-origin helpers for AxoTube service.
"use strict";

var http = require("http");
var os = require("os");

var CORS_HEADERS = {
  ORIGIN: "Access-Control-Allow-Origin",
  METHODS: "Access-Control-Allow-Methods",
  HEADERS: "Access-Control-Allow-Headers",
  CREDENTIALS: "Access-Control-Allow-Credentials",
  EXPOSE_HEADERS: "Access-Control-Expose-Headers",
  VARY: "Vary"
};

function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  var s = String(value);
  if (typeof Buffer.from === "function") {
    try {
      return Buffer.from(s, "utf8");
    } catch (e) {}
  }
  return new Buffer(s, "utf8");
}

function applyCorsHeaders(res, options) {
  if (!res || typeof res.setHeader !== "function") return;
  var opts = options || {};
  var origin = opts.origin !== undefined && opts.origin !== null ? opts.origin : "*";
  res.setHeader(CORS_HEADERS.ORIGIN, origin);
  if (opts.methods) {
    res.setHeader(CORS_HEADERS.METHODS, opts.methods);
  }
  if (opts.headers) {
    res.setHeader(CORS_HEADERS.HEADERS, opts.headers);
  }
  if (opts.exposeHeaders) {
    res.setHeader(CORS_HEADERS.EXPOSE_HEADERS, opts.exposeHeaders);
  }
  if (opts.credentials) {
    res.setHeader(CORS_HEADERS.CREDENTIALS, "true");
  }
  if (opts.varyOrigin) {
    res.setHeader(CORS_HEADERS.VARY, "Origin");
  }
}

function normalizeIpAddress(addr) {
  var raw = String(addr || "").toLowerCase().trim();
  if (raw.indexOf("::ffff:") === 0) return raw.slice(7);
  return raw;
}

function isLoopbackAddress(addr) {
  var ip = normalizeIpAddress(addr);
  if (!ip) return false;
  if (ip === "127.0.0.1" || ip === "::1") return true;
  if (ip.indexOf("127.") === 0) return true;
  return false;
}

function getLanIpv4Addresses(networkInterfacesFn) {
  var addrs = [];
  var fn = typeof networkInterfacesFn === "function" ? networkInterfacesFn : os.networkInterfaces;
  try {
    var interfaces = fn();
    if (!interfaces || typeof interfaces !== "object") return addrs;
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
  } catch (e) {
    // Ignore network interface inspection failures.
  }
  return addrs;
}

function getPrimaryLanIpv4(networkInterfacesFn) {
  var addrs = getLanIpv4Addresses(networkInterfacesFn);
  return addrs.length > 0 ? addrs[0] : null;
}

function isLocalInterfaceIp(addr, networkInterfacesFn) {
  var ip = normalizeIpAddress(addr);
  if (!ip) return false;
  var addrs = getLanIpv4Addresses(networkInterfacesFn);
  for (var i = 0; i < addrs.length; i++) {
    if (String(addrs[i]).toLowerCase() === ip) return true;
  }
  return false;
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function parseCookieHeader(cookieHeader, name) {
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
      try {
        return decodeURIComponent(val);
      } catch (e) {
        return val;
      }
    }
  }
  return "";
}

function appendSetCookieHeader(res, cookieVal) {
  if (!res || typeof res.setHeader !== "function" || !cookieVal) return;
  var existing = typeof res.getHeader === "function" ? res.getHeader("Set-Cookie") : null;
  if (Array.isArray(existing)) {
    if (existing.indexOf(cookieVal) === -1) {
      res.setHeader("Set-Cookie", existing.concat([cookieVal]));
    }
  } else if (existing) {
    var existingStr = String(existing);
    if (existingStr !== cookieVal) {
      res.setHeader("Set-Cookie", [existingStr, cookieVal]);
    }
  } else {
    res.setHeader("Set-Cookie", cookieVal);
  }
}

function probeOriginReachable(origin, options, callback) {
  var opts = typeof options === "function" ? {} : (options || {});
  var cb = typeof options === "function" ? options : callback;
  var healthPath = typeof opts.healthPath === "string" && opts.healthPath ? opts.healthPath : "/axotube/health";
  var timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? opts.timeoutMs : 800;
  var httpGet = typeof opts.httpGet === "function" ? opts.httpGet : http.get.bind(http);

  var settled = false;
  var timer = null;
  var req = null;

  function finish(ok) {
    if (settled) return;
    settled = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    cb(null, !!ok);
  }

  var target = String(origin || "").replace(/\/+$/, "") + healthPath;
  try {
    req = httpGet(target, function (res) {
      var code = res && res.statusCode ? res.statusCode : 0;
      if (res && typeof res.resume === "function") res.resume();
      finish(code >= 200 && code < 500);
    });
  } catch (e) {
    finish(false);
    return;
  }

  timer = setTimeout(function () {
    if (req && typeof req.abort === "function") {
      try { req.abort(); } catch (e) {}
    }
    finish(false);
  }, timeoutMs);
  if (timer && typeof timer.unref === "function") timer.unref();

  if (req && typeof req.on === "function") {
    req.on("error", function () {
      finish(false);
    });
  }
}

// Probes http://127.0.0.1:<port> first, then automatically falls back to the TV's
// LAN IPv4 address from os.networkInterfaces() (required for Tizen 9/10 loopback isolation).
function resolveProxyOrigin(options, callback) {
  var opts = typeof options === "function" ? {} : (options || {});
  var cb = typeof options === "function" ? options : callback;
  var port = typeof opts.port === "number" && isFinite(opts.port) && opts.port > 0 ? Math.floor(opts.port) : 8081;
  var loopbackOrigin = "http://127.0.0.1:" + port;

  function runProbe(origin, done) {
    if (typeof opts.probeFn === "function") {
      try {
        var res = opts.probeFn(origin, function (err, ok) {
          done(!err && !!ok);
        });
        if (res && typeof res.then === "function") {
          res.then(function (ok) { done(!!ok); }, function () { done(false); });
        }
      } catch (e) {
        done(false);
      }
      return;
    }
    probeOriginReachable(origin, opts, function (_err, ok) {
      done(!!ok);
    });
  }

  function execute(resolve) {
    runProbe(loopbackOrigin, function (loopbackOk) {
      if (loopbackOk) {
        resolve({
          origin: loopbackOrigin,
          host: "127.0.0.1",
          port: port,
          mode: "loopback",
          fallback: false
        });
        return;
      }

      var lanIps = getLanIpv4Addresses(opts.networkInterfaces);
      if (!lanIps.length) {
        resolve({
          origin: loopbackOrigin,
          host: "127.0.0.1",
          port: port,
          mode: "loopback-default",
          fallback: false
        });
        return;
      }

      function tryLanAt(idx) {
        if (idx >= lanIps.length) {
          resolve({
            origin: "http://" + lanIps[0] + ":" + port,
            host: lanIps[0],
            port: port,
            mode: "lan-unverified",
            fallback: true
          });
          return;
        }
        var ip = lanIps[idx];
        var lanOrigin = "http://" + ip + ":" + port;
        runProbe(lanOrigin, function (lanOk) {
          if (lanOk) {
            resolve({
              origin: lanOrigin,
              host: ip,
              port: port,
              mode: "lan",
              fallback: true
            });
            return;
          }
          tryLanAt(idx + 1);
        });
      }

      tryLanAt(0);
    });
  }

  if (typeof cb === "function") {
    execute(function (result) { cb(null, result); });
    return;
  }
  return new Promise(function (resolve) {
    execute(resolve);
  });
}

module.exports = {
  CORS_HEADERS: CORS_HEADERS,
  toBuffer: toBuffer,
  applyCorsHeaders: applyCorsHeaders,
  normalizeIpAddress: normalizeIpAddress,
  isLoopbackAddress: isLoopbackAddress,
  getLanIpv4Addresses: getLanIpv4Addresses,
  getPrimaryLanIpv4: getPrimaryLanIpv4,
  isLocalInterfaceIp: isLocalInterfaceIp,
  constantTimeEqual: constantTimeEqual,
  parseCookieHeader: parseCookieHeader,
  parseQueryParam: parseQueryParam,
  appendSetCookieHeader: appendSetCookieHeader,
  probeOriginReachable: probeOriginReachable,
  resolveProxyOrigin: resolveProxyOrigin
};
