"use strict";

var dns = require("dns");
var net = require("net");

var TIMEOUT_MS = 2500;
var TTL_MS = 60000;
var MAX_ENTRIES = 256;

var defaultCache = {};
var defaultOrder = [];
var defaultStats = {
  hits: 0,
  misses: 0,
  fallbacks: 0,
  timeouts: 0,
  evictions: 0
};

function clearDnsCache() {
  defaultCache = {};
  defaultOrder = [];
  defaultStats.hits = 0;
  defaultStats.misses = 0;
  defaultStats.fallbacks = 0;
  defaultStats.timeouts = 0;
  defaultStats.evictions = 0;
}

function getDnsCacheStats() {
  return {
    entries: defaultOrder.length,
    hits: defaultStats.hits,
    misses: defaultStats.misses,
    fallbacks: defaultStats.fallbacks,
    timeouts: defaultStats.timeouts,
    evictions: defaultStats.evictions,
    maxEntries: MAX_ENTRIES,
    ttlMs: TTL_MS,
    timeoutMs: TIMEOUT_MS
  };
}

function createBoundedLookup(opts) {
  var o = opts || {};
  var timeoutMs = typeof o.timeoutMs === "number" && o.timeoutMs > 0 ? o.timeoutMs : TIMEOUT_MS;
  var ttlMs = typeof o.ttlMs === "number" && o.ttlMs > 0 ? o.ttlMs : TTL_MS;
  var maxEntries = typeof o.maxEntries === "number" && o.maxEntries > 0 ? Math.floor(o.maxEntries) : MAX_ENTRIES;
  var lookupFn = typeof o.lookup === "function" ? o.lookup : dns.lookup;
  var resolve4Fn = typeof o.resolve4 === "function" ? o.resolve4 : dns.resolve4;
  var nowFn = typeof o.now === "function" ? o.now : Date.now;

  var useDefault = !o.isolated && !o.lookup && !o.resolve4 && !o.now &&
    ttlMs === TTL_MS && maxEntries === MAX_ENTRIES && timeoutMs === TIMEOUT_MS;
  var cache = useDefault ? defaultCache : {};
  var order = useDefault ? defaultOrder : [];
  var stats = useDefault ? defaultStats : {
    hits: 0,
    misses: 0,
    fallbacks: 0,
    timeouts: 0,
    evictions: 0
  };
  var inFlight = {};

  function getStore() {
    if (useDefault) {
      cache = defaultCache;
      order = defaultOrder;
    }
  }

  function removeOrderKey(key) {
    var idx = order.indexOf(key);
    if (idx !== -1) order.splice(idx, 1);
  }

  function storeEntry(host, address, family) {
    getStore();
    if (!Object.prototype.hasOwnProperty.call(cache, host)) {
      while (order.length >= maxEntries && order.length > 0) {
        var oldest = order.shift();
        if (oldest !== undefined && Object.prototype.hasOwnProperty.call(cache, oldest)) {
          delete cache[oldest];
          stats.evictions += 1;
        }
      }
      order.push(host);
    } else {
      removeOrderKey(host);
      order.push(host);
    }
    cache[host] = {
      address: address,
      family: family || 4,
      expiresAt: nowFn() + ttlMs
    };
  }

  function deliverAddress(cb, all, address, family) {
    var fam = family || 4;
    if (all) {
      cb(null, [{ address: address, family: fam }]);
    } else {
      cb(null, address, fam);
    }
  }

  function boundedLookup(hostname, options, callback) {
    getStore();
    var hasOpts = typeof options !== "function";
    var cb = hasOpts ? callback : options;
    var lookupOpts = hasOpts ? options : {};
    var all = !!(lookupOpts && typeof lookupOpts === "object" && lookupOpts.all);

    var host = String(hostname || "").trim().toLowerCase();
    if (!host) {
      cb(new Error("Empty hostname"));
      return;
    }

    var ipFam = net.isIP(host);
    if (ipFam) {
      process.nextTick(function () {
        deliverAddress(cb, all, host, ipFam);
      });
      return;
    }

    var requestedFamily = (lookupOpts && typeof lookupOpts === "object" && typeof lookupOpts.family === "number")
      ? lookupOpts.family
      : (typeof lookupOpts === "number" ? lookupOpts : 0);
    var cacheKey = requestedFamily === 6 ? (host + "|6") : host;

    var now = nowFn();
    if (Object.prototype.hasOwnProperty.call(cache, cacheKey)) {
      var entry = cache[cacheKey];
      if (entry && now < entry.expiresAt) {
        stats.hits += 1;
        removeOrderKey(cacheKey);
        order.push(cacheKey);
        var cachedAddr = entry.address;
        var cachedFam = entry.family || 4;
        process.nextTick(function () {
          deliverAddress(cb, all, cachedAddr, cachedFam);
        });
        return;
      }
      delete cache[cacheKey];
      removeOrderKey(cacheKey);
    }

    var queryFamily = requestedFamily === 6 ? 6 : 4;
    if (Object.prototype.hasOwnProperty.call(inFlight, cacheKey)) {
      inFlight[cacheKey].push({ cb: cb, all: all });
      return;
    }
    inFlight[cacheKey] = [{ cb: cb, all: all }];

    stats.misses += 1;
    var settled = false;
    var fallbackStarted = false;
    var timer = null;

    function clearTimer() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    }

    var primaryTimeoutMs = Math.max(50, Math.floor(timeoutMs * 0.6));
    var fallbackTimeoutMs = Math.max(50, timeoutMs - primaryTimeoutMs);

    function flushWaiters(err, address, family) {
      var waiters = inFlight[cacheKey] || [];
      delete inFlight[cacheKey];
      for (var w = 0; w < waiters.length; w++) {
        try {
          if (!err && address) {
            deliverAddress(waiters[w].cb, waiters[w].all, address, family);
          } else {
            waiters[w].cb(err || new Error("DNS resolution failed for " + host));
          }
        } catch (eWait) {}
      }
    }

    function finish(err, address, family) {
      if (settled) return;
      settled = true;
      clearTimer();
      if (!err && address) {
        var resolvedFam = family || net.isIP(address) || 4;
        var storeKey = resolvedFam === 6 ? (host + "|6") : host;
        storeEntry(storeKey, address, resolvedFam);
        flushWaiters(null, address, resolvedFam);
      } else {
        flushWaiters(err || new Error("DNS resolution failed for " + host), null, 0);
      }
    }

    function tryResolve4Fallback(primaryErr) {
      if (settled || fallbackStarted) return;
      fallbackStarted = true;
      clearTimer();
      stats.fallbacks += 1;

      var fbTimer = setTimeout(function () {
        if (!settled) {
          stats.timeouts += 1;
          var tErr = new Error("DNS resolve4 timeout for " + host);
          tErr.code = "ETIMEDOUT";
          finish(primaryErr || tErr);
        }
      }, fallbackTimeoutMs);
      if (fbTimer && typeof fbTimer.unref === "function") fbTimer.unref();

      try {
        resolve4Fn(host, function (rErr, addresses) {
          clearTimeout(fbTimer);
          if (!rErr && Array.isArray(addresses) && addresses.length > 0 && addresses[0]) {
            finish(null, addresses[0], 4);
          } else {
            finish(primaryErr || rErr);
          }
        });
      } catch (e) {
        clearTimeout(fbTimer);
        finish(primaryErr || e);
      }
    }

    timer = setTimeout(function () {
      timer = null;
      if (settled) return;
      stats.timeouts += 1;
      var err = new Error("DNS lookup timeout for " + host);
      err.code = "ETIMEDOUT";
      tryResolve4Fallback(err);
    }, primaryTimeoutMs);
    if (timer && typeof timer.unref === "function") timer.unref();

    try {
      lookupFn(host, { family: queryFamily }, function (err, address, family) {
        if (settled || fallbackStarted) return;
        if (!err && address) {
          finish(null, address, family || queryFamily);
          return;
        }
        if (requestedFamily === 0 && err && (err.code === "ENOTFOUND" || err.code === "ENODATA")) {
          try {
            lookupFn(host, { family: 0 }, function (err6, addr6, fam6) {
              if (settled || fallbackStarted) return;
              if (!err6 && addr6) {
                finish(null, addr6, fam6 || net.isIP(addr6) || 6);
                return;
              }
              tryResolve4Fallback(err);
            });
            return;
          } catch (e6) {}
        }
        tryResolve4Fallback(err);
      });
    } catch (e) {
      tryResolve4Fallback(e);
    }
  }

  boundedLookup.clear = function () {
    if (useDefault) {
      clearDnsCache();
    } else {
      cache = {};
      order = [];
      stats.hits = 0;
      stats.misses = 0;
      stats.fallbacks = 0;
      stats.timeouts = 0;
      stats.evictions = 0;
    }
  };

  boundedLookup.stats = function () {
    if (useDefault) {
      return getDnsCacheStats();
    }
    return {
      entries: order.length,
      hits: stats.hits,
      misses: stats.misses,
      fallbacks: stats.fallbacks,
      timeouts: stats.timeouts,
      evictions: stats.evictions,
      maxEntries: maxEntries,
      ttlMs: ttlMs,
      timeoutMs: timeoutMs
    };
  };

  return boundedLookup;
}

var defaultLookup = createBoundedLookup({});

function resolveHost(hostname, cb) {
  defaultLookup(hostname, { family: 4 }, cb);
}

module.exports = {
  TIMEOUT_MS: TIMEOUT_MS,
  TTL_MS: TTL_MS,
  MAX_ENTRIES: MAX_ENTRIES,
  resolveHost: resolveHost,
  createBoundedLookup: createBoundedLookup,
  clearDnsCache: clearDnsCache,
  getDnsCacheStats: getDnsCacheStats
};
