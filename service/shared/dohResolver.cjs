"use strict";

// Pure Node 4.4.3 ES5 DNS-over-HTTPS (DoH) fallback resolver.
// Supports Cloudflare (1.1.1.1/dns-query) and Google (8.8.8.8/resolve) JSON endpoints
// with bounded TTL cache (max 128 hosts, TTL clamped to [30s, 3600s]), request timeout,
// in-flight deduplication, and graceful fallback to dns.lookup.

var https = require("https");
var dns = require("dns");

var DEFAULT_MAX_ENTRIES = 128;
var DEFAULT_MIN_TTL_SEC = 30;
var DEFAULT_MAX_TTL_SEC = 3600;
var DEFAULT_TIMEOUT_MS = 3000;

var DEFAULT_PROVIDERS = [
  {
    name: "cloudflare",
    host: "1.1.1.1",
    port: 443,
    servername: "cloudflare-dns.com",
    buildPath: function (hostname) {
      return "/dns-query?name=" + encodeURIComponent(hostname) + "&type=A";
    },
  },
  {
    name: "google",
    host: "8.8.8.8",
    port: 443,
    servername: "dns.google",
    buildPath: function (hostname) {
      return "/resolve?name=" + encodeURIComponent(hostname) + "&type=A";
    },
  },
];

function isIpv4Literal(str) {
  if (typeof str !== "string") return false;
  var parts = str.split(".");
  if (parts.length !== 4) return false;
  for (var i = 0; i < 4; i++) {
    var seg = parts[i];
    if (!/^[0-9]{1,3}$/.test(seg)) return false;
    if (seg.length > 1 && seg.charAt(0) === "0") return false;
    var n = parseInt(seg, 10);
    if (isNaN(n) || n < 0 || n > 255) return false;
  }
  return true;
}

function clampTtl(ttlSec, minTtlSec, maxTtlSec) {
  var val = typeof ttlSec === "number" && isFinite(ttlSec) ? Math.floor(ttlSec) : minTtlSec;
  if (val < minTtlSec) return minTtlSec;
  if (val > maxTtlSec) return maxTtlSec;
  return val;
}

function parseDohJsonResponse(rawBody, minTtlSec, maxTtlSec) {
  var data;
  try {
    data = typeof rawBody === "string" ? JSON.parse(rawBody) : rawBody;
  } catch (e) {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  if (typeof data.Status === "number" && data.Status !== 0) return null;
  var answers = data.Answer;
  if (!answers || !answers.length) return null;

  for (var i = 0; i < answers.length; i++) {
    var rec = answers[i];
    if (!rec || rec.type !== 1) continue;
    var ip = String(rec.data || "").trim();
    if (!isIpv4Literal(ip)) continue;
    return {
      address: ip,
      ttlSec: clampTtl(rec.TTL, minTtlSec, maxTtlSec),
    };
  }
  return null;
}

function createDohResolver(options) {
  var opts = options || {};
  var providers = opts.providers && opts.providers.length ? opts.providers : DEFAULT_PROVIDERS;
  var timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  var maxEntries = typeof opts.maxEntries === "number" && opts.maxEntries > 0 ? opts.maxEntries : DEFAULT_MAX_ENTRIES;
  var minTtlSec = typeof opts.minTtlSec === "number" && opts.minTtlSec > 0 ? opts.minTtlSec : DEFAULT_MIN_TTL_SEC;
  var maxTtlSec = typeof opts.maxTtlSec === "number" && opts.maxTtlSec >= minTtlSec ? opts.maxTtlSec : DEFAULT_MAX_TTL_SEC;
  var httpsRequest = typeof opts.httpsRequest === "function" ? opts.httpsRequest : https.request.bind(https);
  var dnsLookup = typeof opts.dnsLookup === "function" ? opts.dnsLookup : dns.lookup.bind(dns);
  var nowFn = typeof opts.now === "function" ? opts.now : function () { return Date.now(); };

  var cache = {};
  var cacheOrder = [];
  var inFlight = {};

  var stats = {
    hits: 0,
    misses: 0,
    dohSuccess: 0,
    dohFailures: 0,
    dnsFallbacks: 0,
    deduped: 0,
  };

  function evictIfNeeded() {
    while (cacheOrder.length >= maxEntries) {
      var oldest = cacheOrder.shift();
      if (oldest && cache[oldest]) {
        delete cache[oldest];
      }
    }
  }

  function removeFromOrder(key) {
    var idx = cacheOrder.indexOf(key);
    if (idx !== -1) cacheOrder.splice(idx, 1);
  }

  function getCached(hostname) {
    var entry = cache[hostname];
    if (!entry) return null;
    if (nowFn() >= entry.expiresAt) {
      delete cache[hostname];
      removeFromOrder(hostname);
      return null;
    }
    return entry;
  }

  function putCached(hostname, address, ttlSec, source) {
    if (cache[hostname]) {
      removeFromOrder(hostname);
    } else {
      evictIfNeeded();
    }
    var clamped = clampTtl(ttlSec, minTtlSec, maxTtlSec);
    cache[hostname] = {
      address: address,
      ttlSec: clamped,
      source: source || "doh",
      expiresAt: nowFn() + clamped * 1000,
    };
    cacheOrder.push(hostname);
  }

  function queryProvider(provider, hostname, done) {
    var settled = false;
    var timer = null;
    var req = null;

    function finish(err, result) {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      done(err, result);
    }

    var reqOpts = {
      hostname: provider.host,
      port: provider.port || 443,
      path: provider.buildPath(hostname),
      method: "GET",
      servername: provider.servername || provider.host,
      headers: {
        Accept: "application/dns-json",
        "User-Agent": "AxoTube-DoH/1.0",
      },
    };

    try {
      req = httpsRequest(reqOpts, function (res) {
        var chunks = [];
        var total = 0;
        if (!res || (res.statusCode && res.statusCode >= 400)) {
          if (res && typeof res.resume === "function") res.resume();
          finish(new Error("DoH HTTP status " + (res ? res.statusCode : "unknown")));
          return;
        }
        res.on("data", function (chunk) {
          if (settled) return;
          var buf = Buffer.isBuffer(chunk) ? chunk : new Buffer(String(chunk), "utf8");
          total += buf.length;
          if (total > 64 * 1024) {
            try {
              if (req && typeof req.abort === "function") req.abort();
            } catch (e) {}
            finish(new Error("DoH response too large"));
            return;
          }
          chunks.push(buf);
        });
        res.on("end", function () {
          if (settled) return;
          var raw = Buffer.concat(chunks).toString("utf8");
          var parsed = parseDohJsonResponse(raw, minTtlSec, maxTtlSec);
          if (!parsed) {
            finish(new Error("DoH returned no valid A record"));
            return;
          }
          finish(null, parsed);
        });
        res.on("error", function (err) {
          finish(err || new Error("DoH response error"));
        });
      });
    } catch (err) {
      finish(err);
      return;
    }

    timer = setTimeout(function () {
      if (settled) return;
      try {
        if (req && typeof req.abort === "function") req.abort();
      } catch (e) {}
      finish(new Error("DoH request timeout"));
    }, timeoutMs);

    if (req && typeof req.on === "function") {
      req.on("error", function (err) {
        finish(err || new Error("DoH request error"));
      });
    }
    if (req && typeof req.end === "function") {
      req.end();
    }
  }

  function queryProvidersSequential(hostname, idx, done) {
    if (idx >= providers.length) {
      done(new Error("All DoH providers failed"), null);
      return;
    }
    queryProvider(providers[idx], hostname, function (err, result) {
      if (!err && result && result.address) {
        done(null, { address: result.address, ttlSec: result.ttlSec, provider: providers[idx].name });
        return;
      }
      queryProvidersSequential(hostname, idx + 1, done);
    });
  }

  function fallbackToDnsLookup(hostname, done) {
    stats.dnsFallbacks += 1;
    try {
      dnsLookup(hostname, { family: 4 }, function (err, address, family) {
        if (err || !address) {
          done(err || new Error("dns.lookup failed"), null, 4);
          return;
        }
        putCached(hostname, address, minTtlSec, "dns");
        done(null, address, family || 4);
      });
    } catch (e) {
      done(e, null, 4);
    }
  }

  function resolve4(rawHostname, callback) {
    var cb = typeof callback === "function" ? callback : function () {};
    var hostname = String(rawHostname || "").trim().toLowerCase();
    if (!hostname) {
      cb(new Error("Hostname is required"), null, 4);
      return;
    }

    if (isIpv4Literal(hostname)) {
      cb(null, hostname, 4);
      return;
    }

    var cached = getCached(hostname);
    if (cached) {
      stats.hits += 1;
      cb(null, cached.address, 4);
      return;
    }

    if (inFlight[hostname]) {
      stats.deduped += 1;
      inFlight[hostname].push(cb);
      return;
    }

    stats.misses += 1;
    inFlight[hostname] = [cb];

    function flushInFlight(err, address, family) {
      var waiters = inFlight[hostname] || [];
      delete inFlight[hostname];
      for (var i = 0; i < waiters.length; i++) {
        try {
          waiters[i](err, address, family);
        } catch (e) {}
      }
    }

    queryProvidersSequential(hostname, 0, function (err, result) {
      if (!err && result && result.address) {
        stats.dohSuccess += 1;
        putCached(hostname, result.address, result.ttlSec, result.provider || "doh");
        flushInFlight(null, result.address, 4);
        return;
      }
      stats.dohFailures += 1;
      fallbackToDnsLookup(hostname, function (dnsErr, addr, fam) {
        flushInFlight(dnsErr, addr, fam || 4);
      });
    });
  }

  function clearCache() {
    cache = {};
    cacheOrder = [];
  }

  function getStats() {
    return {
      hits: stats.hits,
      misses: stats.misses,
      dohSuccess: stats.dohSuccess,
      dohFailures: stats.dohFailures,
      dnsFallbacks: stats.dnsFallbacks,
      deduped: stats.deduped,
      cacheSize: cacheOrder.length,
      maxEntries: maxEntries,
    };
  }

  return {
    resolve4: resolve4,
    clearCache: clearCache,
    getStats: getStats,
  };
}

module.exports = {
  DEFAULT_PROVIDERS: DEFAULT_PROVIDERS,
  DEFAULT_MAX_ENTRIES: DEFAULT_MAX_ENTRIES,
  DEFAULT_MIN_TTL_SEC: DEFAULT_MIN_TTL_SEC,
  DEFAULT_MAX_TTL_SEC: DEFAULT_MAX_TTL_SEC,
  DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
  isIpv4Literal: isIpv4Literal,
  parseDohJsonResponse: parseDohJsonResponse,
  createDohResolver: createDohResolver,
};
