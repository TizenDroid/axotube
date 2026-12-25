"use strict";

// Pure Node 4.4.3 ES5 non-blocking DNS fallback resolver (c-ares 1.1.1.1/8.8.8.8 + DoH).
// Supports Cloudflare (1.1.1.1/dns-query) and Google (8.8.8.8/resolve) JSON endpoints
// with bounded TTL cache (max 128 hosts, TTL clamped to [30s, 3600s]), request timeout,
// in-flight deduplication, stalled system-DNS detection, c-ares fallback, and live DNS health tracking.

var https = require("https");
var dns = require("dns");
var net = require("net");

var DEFAULT_MAX_ENTRIES = 128;
var DEFAULT_MIN_TTL_SEC = 30;
var DEFAULT_MAX_TTL_SEC = 3600;
var DEFAULT_TIMEOUT_MS = 3000;
var DEFAULT_SYSTEM_DNS_TIMEOUT_MS = 2500;
var DEFAULT_CARES_SERVERS = ["1.1.1.1", "8.8.8.8"];

var DEFAULT_PROVIDERS = [
  {
    name: "cloudflare",
    host: "1.1.1.1",
    port: 443,
    servername: "cloudflare-dns.com",
    buildPath: function (hostname) {
      return "/dns-query?name=" + encodeURIComponent(hostname) + "&type=A";
    }
  },
  {
    name: "google",
    host: "8.8.8.8",
    port: 443,
    servername: "dns.google",
    buildPath: function (hostname) {
      return "/resolve?name=" + encodeURIComponent(hostname) + "&type=A";
    }
  }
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
      ttlSec: clampTtl(rec.TTL, minTtlSec, maxTtlSec)
    };
  }
  return null;
}

function resolveWithCAres(hostname, options, callback) {
  var opts = typeof options === "function" ? {} : (options || {});
  var cb = typeof options === "function" ? options : callback;
  var dnsMod = opts.dnsModule || dns;
  var servers = Array.isArray(opts.servers) && opts.servers.length > 0
    ? opts.servers.slice()
    : DEFAULT_CARES_SERVERS.slice();
  var timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs > 0
    ? opts.timeoutMs
    : DEFAULT_SYSTEM_DNS_TIMEOUT_MS;

  var settled = false;
  var timer = null;

  function finish(err, address, family, serverUsed) {
    if (settled) return;
    settled = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    cb(err, address, family, serverUsed);
  }

  timer = setTimeout(function () {
    var timeoutErr = new Error("c-ares DNS timeout for " + hostname);
    timeoutErr.code = "ETIMEDOUT";
    finish(timeoutErr, null, 4, null);
  }, timeoutMs);

  function onResolved(err, addresses) {
    if (err || !Array.isArray(addresses) || addresses.length === 0) {
      finish(err || new Error("c-ares returned no A records"), null, 4, null);
      return;
    }
    var picked = null;
    for (var i = 0; i < addresses.length; i++) {
      var candidate = typeof addresses[i] === "string"
        ? addresses[i]
        : (addresses[i] && addresses[i].address ? addresses[i].address : "");
      if (isIpv4Literal(candidate)) {
        picked = candidate;
        break;
      }
    }
    if (!picked) {
      finish(new Error("c-ares returned no valid IPv4 address"), null, 4, null);
      return;
    }
    finish(null, picked, 4, servers[0] || "1.1.1.1");
  }

  try {
    if (typeof dnsMod.Resolver === "function") {
      var resolver = new dnsMod.Resolver();
      if (typeof resolver.setServers === "function") {
        resolver.setServers(servers);
      }
      resolver.resolve4(hostname, onResolved);
      return;
    }
    // Node 4.4.3 fallback: configure c-ares servers globally and call dns.resolve4.
    if (typeof dnsMod.setServers === "function") {
      try {
        dnsMod.setServers(servers);
      } catch (e) {}
    }
    if (typeof dnsMod.resolve4 === "function") {
      dnsMod.resolve4(hostname, onResolved);
      return;
    }
    finish(new Error("c-ares resolve4 unavailable"), null, 4, null);
  } catch (err) {
    finish(err, null, 4, null);
  }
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
    deduped: 0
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
      expiresAt: nowFn() + clamped * 1000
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
        "User-Agent": "AxoTube-DoH/1.0"
      }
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

  // Node dns.lookup-compatible wrapper (supports options.all === true).
  function lookup(hostname, lookupOpts, callback) {
    var opts = typeof lookupOpts === "function" ? {} : (lookupOpts || {});
    var cb = typeof lookupOpts === "function" ? lookupOpts : callback;
    resolve4(hostname, function (err, address, family) {
      if (err || !address) {
        cb(err || new Error("DoH lookup failed"));
        return;
      }
      if (opts && opts.all) {
        cb(null, [{ address: address, family: family || 4 }]);
        return;
      }
      cb(null, address, family || 4);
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
      maxEntries: maxEntries
    };
  }

  return {
    resolve4: resolve4,
    lookup: lookup,
    clearCache: clearCache,
    getStats: getStats
  };
}

// Resilient DNS lookup with strict timeout guard on TV system DNS, automatic fallback
// to non-blocking c-ares (1.1.1.1 / 8.8.8.8), and secondary DoH fallback if UDP 53 is blocked.
function createResilientDnsLookup(options) {
  var opts = options || {};
  var systemLookup = typeof opts.systemLookup === "function" ? opts.systemLookup : dns.lookup.bind(dns);
  var systemTimeoutMs = typeof opts.systemTimeoutMs === "number" && opts.systemTimeoutMs > 0
    ? opts.systemTimeoutMs
    : DEFAULT_SYSTEM_DNS_TIMEOUT_MS;
  var caresTimeoutMs = typeof opts.caresTimeoutMs === "number" && opts.caresTimeoutMs > 0
    ? opts.caresTimeoutMs
    : systemTimeoutMs;
  var caresServers = Array.isArray(opts.caresServers) && opts.caresServers.length > 0
    ? opts.caresServers.slice()
    : DEFAULT_CARES_SERVERS.slice();
  var dnsMod = opts.dnsModule || dns;
  var nowFn = typeof opts.now === "function" ? opts.now : function () { return Date.now(); };
  var dohResolver = opts.dohResolver || null;
  var enableDohFallback = opts.enableDohFallback !== false;

  var health = {
    degraded: false,
    reason: null,
    fallbackActive: false,
    fallbackServer: null,
    lastFailureAt: null,
    failureCount: 0
  };

  var stats = {
    systemSuccess: 0,
    systemTimeouts: 0,
    systemErrors: 0,
    caresSuccess: 0,
    caresErrors: 0,
    dohSuccess: 0,
    dohErrors: 0
  };

  function ensureDohResolver() {
    if (!dohResolver) {
      dohResolver = createDohResolver({
        timeoutMs: caresTimeoutMs,
        httpsRequest: opts.httpsRequest,
        dnsLookup: function (_h, _o, cb) {
          cb(new Error("system dns unavailable"));
        },
        now: nowFn
      });
    }
    return dohResolver;
  }

  function deliverAddress(cb, all, address, family) {
    if (all) {
      cb(null, [{ address: address, family: family || 4 }]);
      return;
    }
    cb(null, address, family || 4);
  }

  function runSystemWithTimeout(hostname, lookupOpts, hasOpts, done) {
    var settled = false;
    var timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      var timeoutErr = new Error("System DNS lookup timed out after " + systemTimeoutMs + "ms");
      timeoutErr.code = "EDNSTIMEOUT";
      done(timeoutErr, null, 0, true);
    }, systemTimeoutMs);
  
    function onSystemDone(err, addressOrList, family) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done(err, addressOrList, family, false);
    }

    try {
      if (hasOpts) {
        systemLookup(hostname, lookupOpts, onSystemDone);
      } else {
        systemLookup(hostname, onSystemDone);
      }
    } catch (e) {
      onSystemDone(e);
    }
  }

  function lookup(hostname, lookupOpts, callback) {
    var hasOpts = typeof lookupOpts !== "function";
    var optsArg = hasOpts ? lookupOpts : {};
    var cb = hasOpts ? callback : lookupOpts;
    var all = !!(optsArg && typeof optsArg === "object" && optsArg.all);

    var host = String(hostname || "").trim().toLowerCase();
    var ipFamily = net.isIP(host);
    if (!host || ipFamily) {
      if (ipFamily) {
        deliverAddress(cb, all, host, ipFamily);
        return;
      }
      cb(new Error("Hostname is required"));
      return;
    }

    runSystemWithTimeout(hostname, lookupOpts, hasOpts, function (sysErr, addressOrList, family, timedOut) {
      if (!sysErr && addressOrList) {
        stats.systemSuccess += 1;
        health.degraded = false;
        health.reason = null;
        health.fallbackActive = false;
        health.fallbackServer = null;
        if (all) {
          cb(null, addressOrList);
        } else {
          cb(null, addressOrList, family || 4);
        }
        return;
      }

      if (timedOut) {
        stats.systemTimeouts += 1;
      } else {
        stats.systemErrors += 1;
      }
      health.degraded = true;
      health.reason = timedOut
        ? "system_dns_timeout"
        : String((sysErr && (sysErr.code || sysErr.message)) || "system_dns_error");
      health.lastFailureAt = nowFn();
      health.failureCount += 1;

      resolveWithCAres(host, {
        dnsModule: dnsMod,
        servers: caresServers,
        timeoutMs: caresTimeoutMs
      }, function (caresErr, caresAddr, caresFamily, serverUsed) {
        if (!caresErr && caresAddr) {
          stats.caresSuccess += 1;
          health.degraded = true;
          health.fallbackActive = true;
          health.fallbackServer = serverUsed || caresServers[0] || "1.1.1.1";
          deliverAddress(cb, all, caresAddr, caresFamily || 4);
          return;
        }

        stats.caresErrors += 1;
        if (!enableDohFallback) {
          cb(sysErr || caresErr);
          return;
        }

        var doh = ensureDohResolver();
        doh.resolve4(host, function (dohErr, dohAddr, dohFamily) {
          if (!dohErr && dohAddr) {
            stats.dohSuccess += 1;
            health.degraded = true;
            health.fallbackActive = true;
            health.fallbackServer = "doh:1.1.1.1/8.8.8.8";
            deliverAddress(cb, all, dohAddr, dohFamily || 4);
            return;
          }
          stats.dohErrors += 1;
          cb(sysErr || caresErr || dohErr);
        });
      });
    });
  }

  function getDnsStatus() {
    return {
      degraded: health.degraded,
      reason: health.reason,
      fallbackActive: health.fallbackActive,
      fallbackServer: health.fallbackServer,
      lastFailureAt: health.lastFailureAt,
      failureCount: health.failureCount
    };
  }

  function resetDnsStatus() {
    health.degraded = false;
    health.reason = null;
    health.fallbackActive = false;
    health.fallbackServer = null;
    health.lastFailureAt = null;
    health.failureCount = 0;
  }

  function getStats() {
    return {
      systemSuccess: stats.systemSuccess,
      systemTimeouts: stats.systemTimeouts,
      systemErrors: stats.systemErrors,
      caresSuccess: stats.caresSuccess,
      caresErrors: stats.caresErrors,
      dohSuccess: stats.dohSuccess,
      dohErrors: stats.dohErrors
    };
  }

  lookup.setDohFallbackEnabled = function (enabled) {
    enableDohFallback = enabled !== false;
  };
  lookup.getDnsStatus = getDnsStatus;
  lookup.resetDnsStatus = resetDnsStatus;
  lookup.getStats = getStats;

  return lookup;
}

module.exports = {
  DEFAULT_PROVIDERS: DEFAULT_PROVIDERS,
  DEFAULT_MAX_ENTRIES: DEFAULT_MAX_ENTRIES,
  DEFAULT_MIN_TTL_SEC: DEFAULT_MIN_TTL_SEC,
  DEFAULT_MAX_TTL_SEC: DEFAULT_MAX_TTL_SEC,
  DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
  DEFAULT_SYSTEM_DNS_TIMEOUT_MS: DEFAULT_SYSTEM_DNS_TIMEOUT_MS,
  DEFAULT_CARES_SERVERS: DEFAULT_CARES_SERVERS,
  isIpv4Literal: isIpv4Literal,
  parseDohJsonResponse: parseDohJsonResponse,
  resolveWithCAres: resolveWithCAres,
  createDohResolver: createDohResolver,
  createResilientDnsLookup: createResilientDnsLookup
};
