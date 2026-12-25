"use strict";

// Zero-dependency strict-ES5 HTTP/HTTPS fetch client for Node 4.4.3+.
// Supports redirects, timeouts, AbortSignal, streaming, gzip/deflate/brotli decompression,
// keep-alive connection pooling (separate API vs thumbnail/asset pools), bounded TTL DNS caching,
// non-blocking c-ares/DoH DNS fallback, automatic one-shot retry on premature socket drops
// for idempotent GET/HEAD requests, and .text() / .json() / .buffer() helpers.

var dns = require("dns");
var http = require("http");
var https = require("https");
var net = require("net");
var URL = require("url");
var zlib = require("zlib");

var MAX_REDIRECTS = 10;
var MAX_HEADER_SIZE = 5 * 1024 * 1024;
var DEFAULT_DNS_TTL_MS = 5 * 60 * 1000;
var DEFAULT_DNS_MAX_ENTRIES = 64;

var toBuffer = require("./shared/httpUtils.cjs").toBuffer;
var dohResolver = require("./shared/dohResolver.cjs");
var legacyTlsProxy = require("./shared/legacyTlsProxy.cjs");
var tlsGuard = require("./proxy/tlsGuard.js");
var dnsCache = require("./proxy/dnsCache.js");

function createDnsLookupCache(options) {
  var opts = options || {};
  var ttlMs = typeof opts.ttlMs === "number" && opts.ttlMs > 0 ? opts.ttlMs : DEFAULT_DNS_TTL_MS;
  var maxEntries = typeof opts.maxEntries === "number" && opts.maxEntries > 0 ? opts.maxEntries : DEFAULT_DNS_MAX_ENTRIES;
  var lookupFn = typeof opts.lookup === "function" ? opts.lookup : dns.lookup;
  var nowFn = typeof opts.now === "function" ? opts.now : Date.now;

  var cache = {};
  var order = [];
  var hits = 0;
  var misses = 0;

  function touchOrder(key) {
    var idx = order.indexOf(key);
    if (idx !== -1) order.splice(idx, 1);
    order.push(key);
  }

  function evictIfNeeded() {
    while (order.length >= maxEntries) {
      var oldest = order.shift();
      if (oldest !== undefined) delete cache[oldest];
    }
  }

  function lookup(hostname, lookupOpts, callback) {
    var cb = callback;
    var resolvedOpts = lookupOpts;
    var hasOpts = typeof lookupOpts !== "function";
    if (!hasOpts) {
      cb = lookupOpts;
      resolvedOpts = {};
    }

    var host = String(hostname || "").toLowerCase();
    if (!host || net.isIP(host)) {
      if (hasOpts) {
        lookupFn(hostname, lookupOpts, cb);
      } else {
        lookupFn(hostname, cb);
      }
      return;
    }

    var family = 0;
    var all = false;
    if (typeof resolvedOpts === "number") {
      family = resolvedOpts;
    } else if (resolvedOpts && typeof resolvedOpts === "object") {
      family = resolvedOpts.family || 0;
      all = !!resolvedOpts.all;
    }

    var key = host + "|" + family + "|" + (all ? "1" : "0");
    var now = nowFn();

    if (Object.prototype.hasOwnProperty.call(cache, key)) {
      var entry = cache[key];
      if (now - entry.ts < ttlMs) {
        hits += 1;
        touchOrder(key);
        if (all) {
          var cloned = [];
          for (var i = 0; i < entry.addresses.length; i++) {
            cloned.push({
              address: entry.addresses[i].address,
              family: entry.addresses[i].family
            });
          }
          process.nextTick(function () { cb(null, cloned); });
        } else {
          process.nextTick(function () { cb(null, entry.address, entry.family); });
        }
        return;
      }
      delete cache[key];
      var expiredIdx = order.indexOf(key);
      if (expiredIdx !== -1) order.splice(expiredIdx, 1);
    }

    misses += 1;
    function onResult(err, addressOrList, resolvedFamily) {
      if (err) {
        cb(err);
        return;
      }
      if (!Object.prototype.hasOwnProperty.call(cache, key)) {
        evictIfNeeded();
      }
      if (all) {
        var list = Array.isArray(addressOrList) ? addressOrList : [];
        var stored = [];
        for (var j = 0; j < list.length; j++) {
          stored.push({
            address: list[j].address,
            family: list[j].family
          });
        }
        cache[key] = { ts: nowFn(), all: true, addresses: stored };
        touchOrder(key);
        cb(null, addressOrList);
      } else {
        cache[key] = { ts: nowFn(), all: false, address: addressOrList, family: resolvedFamily };
        touchOrder(key);
        cb(null, addressOrList, resolvedFamily);
      }
    }

    if (hasOpts) {
      lookupFn(hostname, lookupOpts, onResult);
    } else {
      lookupFn(hostname, onResult);
    }
  }

  lookup.clear = function () {
    cache = {};
    order = [];
    hits = 0;
    misses = 0;
  };

  lookup.stats = function () {
    return {
      entries: order.length,
      hits: hits,
      misses: misses,
      maxEntries: maxEntries,
      ttlMs: ttlMs
    };
  };

  return lookup;
}

function createIpv4FirstLookup(baseLookup) {
  var lookupFn = typeof baseLookup === "function" ? baseLookup : dns.lookup.bind(dns);
  return function ipv4FirstLookup(hostname, lookupOpts, callback) {
    var hasOpts = typeof lookupOpts !== "function";
    var cb = hasOpts ? callback : lookupOpts;
    var opts = {};
    var explicitFamily = 0;
    if (hasOpts) {
      if (typeof lookupOpts === "number") {
        explicitFamily = lookupOpts;
        opts.family = lookupOpts;
      } else if (lookupOpts && typeof lookupOpts === "object") {
        var keys = Object.keys(lookupOpts);
        for (var i = 0; i < keys.length; i++) {
          opts[keys[i]] = lookupOpts[keys[i]];
        }
        explicitFamily = opts.family || 0;
      }
    }
    var host = String(hostname || "").toLowerCase();
    if (explicitFamily === 4 || explicitFamily === 6 || !host || net.isIP(host)) {
      if (hasOpts) lookupFn(hostname, lookupOpts, cb);
      else lookupFn(hostname, cb);
      return;
    }

    var v4Opts = {};
    var v4Keys = Object.keys(opts);
    for (var j = 0; j < v4Keys.length; j++) v4Opts[v4Keys[j]] = opts[v4Keys[j]];
    v4Opts.family = 4;

    lookupFn(hostname, v4Opts, function (err, addressOrList, family) {
      var hasResult = Array.isArray(addressOrList) ? addressOrList.length > 0 : !!addressOrList;
      if (!err && hasResult) {
        if (v4Opts.all) cb(null, addressOrList);
        else cb(null, addressOrList, family || 4);
        return;
      }
      var isNoV4 = !err || err.code === "ENOTFOUND" || err.code === "ENODATA";
      if (!isNoV4) {
        cb(err);
        return;
      }
      var fallbackOpts = {};
      for (var k = 0; k < v4Keys.length; k++) fallbackOpts[v4Keys[k]] = opts[v4Keys[k]];
      fallbackOpts.family = 0;
      lookupFn(hostname, fallbackOpts, cb);
    });
  };
}

function getNodeMajorVersion() {
  var raw = (typeof process !== "undefined" && process.versions && process.versions.node)
    ? String(process.versions.node)
    : "0";
  var m = /^(\d+)/.exec(raw);
  return m ? parseInt(m[1], 10) : 0;
}

var AGENT_MAX_HEADER_SIZE = 1024 * 1024;
function buildAgentOptions(base) {
  if (getNodeMajorVersion() >= 10) {
    base.maxHeaderSize = AGENT_MAX_HEADER_SIZE;
  }
  return base;
}

var boundedDnsLookup = dnsCache.createBoundedLookup({});

var resilientDnsLookup = dohResolver.createResilientDnsLookup({
  systemLookup: boundedDnsLookup,
  systemTimeoutMs: dohResolver.DEFAULT_SYSTEM_DNS_TIMEOUT_MS
});

// Single consolidated DNS cache layer (boundedDnsLookup inside resilientDnsLookup).
var cachedDnsLookup = function (hostname, opts, cb) {
  return resilientDnsLookup(hostname, opts, cb);
};
cachedDnsLookup.clear = function () {
  if (typeof boundedDnsLookup.clear === "function") boundedDnsLookup.clear();
};
cachedDnsLookup.stats = function () {
  return typeof boundedDnsLookup.stats === "function"
    ? boundedDnsLookup.stats()
    : { entries: 0, hits: 0, misses: 0, maxEntries: 0, ttlMs: 0 };
};

var defaultHttpAgent = new http.Agent(buildAgentOptions({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 24,
  lookup: cachedDnsLookup
}));

var defaultHttpsAgent = new https.Agent(buildAgentOptions({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 24,
  lookup: cachedDnsLookup
}));

// Dedicated separate socket pool for thumbnail/image/static asset hosts so slow
// thumbnail fetches can never starve YouTube API or videoplayback sockets.
var assetPools = legacyTlsProxy.createAssetSocketPools(buildAgentOptions({
  maxSockets: legacyTlsProxy.DEFAULT_ASSET_MAX_SOCKETS,
  keepAlive: true,
  keepAliveMsecs: 15000,
  lookup: cachedDnsLookup
}));
var assetHttpAgent = assetPools.assetHttpAgent;
var assetHttpsAgent = assetPools.assetHttpsAgent;

function selectAgentForUrl(targetUrl) {
  return assetPools.selectAgent(targetUrl, defaultHttpAgent, defaultHttpsAgent);
}

function isIdempotentMethod(method) {
  var m = String(method || "GET").toUpperCase();
  return m === "GET" || m === "HEAD";
}

function isRetryableSocketDropError(err) {
  if (!err) return false;
  if (err.code === "ECONNRESET" || err.code === "EPIPE" || err.code === "ECONNABORTED") {
    return true;
  }
  return /socket hang up/i.test(String(err.message || ""));
}

function createAbortError() {
  var err = new Error("The operation was aborted.");
  err.name = "AbortError";
  err.code = "ABORT_ERR";
  return err;
}

function createAbortController() {
  var listeners = [];
  var signal = {
    aborted: false,
    addEventListener: function (type, fn) {
      if (type === "abort" && typeof fn === "function") listeners.push(fn);
    },
    removeEventListener: function (type, fn) {
      var idx = listeners.indexOf(fn);
      if (idx !== -1) listeners.splice(idx, 1);
    }
  };
  return {
    signal: signal,
    abort: function () {
      if (signal.aborted) return;
      signal.aborted = true;
      var copy = listeners.slice();
      for (var i = 0; i < copy.length; i++) {
        try {
          copy[i]();
        } catch (e) {}
      }
    }
  };
}

function buildHeadersApi(incomingHeaders) {
  var rawMap = {};
  var keys = Object.keys(incomingHeaders || {});
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var lower = k.toLowerCase();
    var val = incomingHeaders[k];
    if (Array.isArray(val)) {
      rawMap[lower] = val.map(String);
    } else if (val !== undefined && val !== null) {
      rawMap[lower] = [String(val)];
    }
  }
  return {
    get: function (name) {
      var arr = rawMap[String(name || "").toLowerCase()];
      if (!arr || !arr.length) return null;
      return arr.join(", ");
    },
    raw: function () {
      return rawMap;
    }
  };
}

function collectStream(stream) {
  return new Promise(function (resolve, reject) {
    if (!stream) {
      resolve(new Buffer(0));
      return;
    }
    var chunks = [];
    var settled = false;
    stream.on("data", function (chunk) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : toBuffer(chunk));
    });
    stream.on("end", function () {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    stream.on("error", function (err) {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function decompressStream(incoming, contentEncoding) {
  var enc = String(contentEncoding || "").toLowerCase().trim();
  if (enc === "gzip" || enc === "x-gzip") {
    var gunzip = zlib.createGunzip();
    incoming.on("error", function (err) { gunzip.emit("error", err); });
    return incoming.pipe(gunzip);
  }
  if (enc === "deflate") {
    var inflate = zlib.createInflate();
    incoming.on("error", function (err) { inflate.emit("error", err); });
    return incoming.pipe(inflate);
  }
  if (enc === "br" && typeof zlib.createBrotliDecompress === "function") {
    var brotli = zlib.createBrotliDecompress();
    incoming.on("error", function (err) { brotli.emit("error", err); });
    return incoming.pipe(brotli);
  }
  return incoming;
}

function isRedirectStatus(status) {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function httpFetch(targetUrl, options) {
  var opts = options || {};
  var redirectMode = opts.redirect || "follow";
  var decompress = opts.decompress !== false;
  var signal = opts.signal || null;
  var retryOnSocketDrop = opts.retryOnSocketDrop !== false;

  function doRequest(currentUrl, method, headers, body, redirectsLeft, socketRetriesLeft) {
    return new Promise(function (resolve, reject) {
      if (signal && signal.aborted) {
        reject(createAbortError());
        return;
      }

      var parsed = URL.parse(currentUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        reject(new Error("Unsupported protocol: " + parsed.protocol));
        return;
      }

      var isHttps = parsed.protocol === "https:";
      var transport = isHttps ? https : http;
      var reqHeaders = {};
      var hKeys = Object.keys(headers || {});
      for (var i = 0; i < hKeys.length; i++) {
        reqHeaders[hKeys[i]] = headers[hKeys[i]];
      }

      var bodyBuf = body !== undefined && body !== null ? toBuffer(body) : null;
      if (bodyBuf !== null) {
        var hasContentLength = false;
        for (var j = 0; j < hKeys.length; j++) {
          if (hKeys[j].toLowerCase() === "content-length") {
            hasContentLength = true;
            break;
          }
        }
        if (!hasContentLength) reqHeaders["content-length"] = String(bodyBuf.length);
      }

      var reqOpts = {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.path || "/",
        method: method,
        headers: reqHeaders,
        maxHeaderSize: MAX_HEADER_SIZE
      };

      var isClockSkewRetry = !!(isHttps && tlsGuard.isClockSkewed() && opts._axotubeClockSkewRetry);
      if (isClockSkewRetry) {
        var skewErrCode = opts._axotubeClockSkewCode || "CERT_NOT_YET_VALID";
        reqOpts.rejectUnauthorized = false;
        reqOpts.checkServerIdentity = function (host, cert) {
          var ok = tlsGuard.acceptUpstreamTls({ code: skewErrCode }, host, cert);
          if (!ok) {
            return new Error("TLS hostname verification failed under skewed clock for " + host);
          }
          return undefined;
        };
      }

      if (opts.agent !== undefined) {
        if (opts.agent) {
          var agentProto = opts.agent.protocol;
          if (!agentProto || agentProto === parsed.protocol) {
            reqOpts.agent = opts.agent;
          } else {
            reqOpts.agent = selectAgentForUrl(parsed);
          }
        } else {
          reqOpts.agent = opts.agent;
        }
      } else {
        reqOpts.agent = selectAgentForUrl(parsed);
      }

      var settled = false;
      var headersReceived = false;
      var req = null;
      var incomingRef = null;

      function cleanupAbort() {
        if (signal && typeof signal.removeEventListener === "function") {
          signal.removeEventListener("abort", onAbort);
        }
      }

      function onAbort() {
        if (req) {
          try { req.abort(); } catch (e) {}
        }
        if (incomingRef && typeof incomingRef.destroy === "function") {
          try { incomingRef.destroy(); } catch (e) {}
        }
        if (!settled) {
          settled = true;
          cleanupAbort();
          reject(createAbortError());
        }
      }

      if (signal && typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", onAbort);
      }

      req = transport.request(reqOpts, function (res) {
        headersReceived = true;
        if (typeof opts.timeout === "number" && opts.timeout > 0) {
          try { req.setTimeout(0); } catch (e) {}
        }
        incomingRef = res;
        var status = res.statusCode || 0;
        var location = res.headers && res.headers.location;

        if (redirectMode === "follow" && isRedirectStatus(status) && location && redirectsLeft > 0) {
          res.resume();
          cleanupAbort();
          settled = true;
          var nextUrl = URL.resolve(currentUrl, location);
          var nextParsed = URL.parse(nextUrl);
          var nextHeaders = {};
          var sameHost =
            String(nextParsed.host || "").toLowerCase() === String(parsed.host || "").toLowerCase();
          for (var k = 0; k < hKeys.length; k++) {
            var lowerKey = hKeys[k].toLowerCase();
            if (!sameHost && (lowerKey === "authorization" || lowerKey === "cookie")) continue;
            if (lowerKey === "host" || lowerKey === "content-length") continue;
            nextHeaders[hKeys[k]] = headers[hKeys[k]];
          }
          var nextMethod = method;
          var nextBody = bodyBuf;
          if (status === 303 || ((status === 301 || status === 302) && method === "POST")) {
            nextMethod = "GET";
            nextBody = null;
          }
          var nextRetries = retryOnSocketDrop && isIdempotentMethod(nextMethod) ? 1 : 0;
          doRequest(nextUrl, nextMethod, nextHeaders, nextBody, redirectsLeft - 1, nextRetries).then(resolve, reject);
          return;
        }

        if (settled) return;
        settled = true;

        var headersApi = buildHeadersApi(res.headers);
        var noBody = method === "HEAD" || status === 204 || status === 304;
        var contentEncoding = res.headers && res.headers["content-encoding"];
        var bodyStream = noBody
          ? res
          : (decompress ? decompressStream(res, contentEncoding) : res);

        res.on("end", cleanupAbort);
        res.on("close", cleanupAbort);

        var responseObj = {
          status: status,
          statusText: res.statusMessage || "",
          ok: status >= 200 && status < 300,
          url: currentUrl,
          headers: headersApi,
          body: bodyStream,
          rawIncoming: res,
          abort: function () {
            try { req.abort(); } catch (e) {}
            try { res.destroy(); } catch (e) {}
          },
          buffer: function () {
            return collectStream(bodyStream);
          },
          text: function () {
            return collectStream(bodyStream).then(function (buf) {
              return buf.toString("utf8");
            });
          },
          json: function () {
            return responseObj.text().then(function (text) {
              return JSON.parse(text);
            });
          }
        };

        resolve(responseObj);
      });

      if (typeof opts.timeout === "number" && opts.timeout > 0) {
        req.setTimeout(opts.timeout, function () {
          try { req.abort(); } catch (e) {}
          if (!settled) {
            settled = true;
            cleanupAbort();
            var err = new Error("network timeout at: " + currentUrl);
            err.code = "ETIMEDOUT";
            reject(err);
          }
        });
      }

      if (isClockSkewRetry && req && typeof req.on === "function") {
        req.on("socket", function (sock) {
          if (!sock || typeof sock.once !== "function") return;
          sock.once("secureConnect", function () {
            if (!sock.authorized) {
              var authErr = String(sock.authorizationError || "");
              var allowedClockErr = authErr === "CERT_NOT_YET_VALID" || authErr === "CERT_HAS_EXPIRED";
              if (!allowedClockErr || !tlsGuard.isClockSkewed()) {
                var tlsErr = new Error("TLS certificate verification failed: " + (authErr || "UNAUTHORIZED"));
                tlsErr.code = authErr || "ERR_TLS_CERT_ALTNAME_INVALID";
                try { sock.destroy(tlsErr); } catch (e) {}
              }
            }
          });
        });
      }

      req.on("error", function (err) {
        if (settled) return;
        settled = true;
        cleanupAbort();
        if (
          isHttps &&
          !headersReceived &&
          !opts._axotubeClockSkewRetry &&
          tlsGuard.isClockSkewed() &&
          err &&
          (err.code === "CERT_NOT_YET_VALID" || err.code === "CERT_HAS_EXPIRED") &&
          !(signal && signal.aborted)
        ) {
          var retryOpts = {};
          var optKeys = Object.keys(opts);
          for (var ok = 0; ok < optKeys.length; ok++) {
            retryOpts[optKeys[ok]] = opts[optKeys[ok]];
          }
          retryOpts._axotubeClockSkewRetry = true;
          retryOpts._axotubeClockSkewCode = err.code;
          httpFetch(currentUrl, retryOpts).then(resolve, reject);
          return;
        }
        if (
          !headersReceived &&
          socketRetriesLeft > 0 &&
          isIdempotentMethod(method) &&
          isRetryableSocketDropError(err) &&
          !(signal && signal.aborted)
        ) {
          doRequest(currentUrl, method, headers, body, redirectsLeft, socketRetriesLeft - 1).then(resolve, reject);
          return;
        }
        reject(err);
      });

      if (bodyBuf !== null && bodyBuf.length > 0) {
        req.write(bodyBuf);
      }
      req.end();
    });
  }

  var initialMethod = String(opts.method || "GET").toUpperCase();
  var initialRetries = retryOnSocketDrop && isIdempotentMethod(initialMethod) ? 1 : 0;
  return doRequest(String(targetUrl), initialMethod, opts.headers || {}, opts.body, MAX_REDIRECTS, initialRetries);
}

httpFetch.fetch = httpFetch;
httpFetch.createAbortController = createAbortController;
httpFetch.decompressStream = decompressStream;
httpFetch.createDnsLookupCache = createDnsLookupCache;
httpFetch.createIpv4FirstLookup = createIpv4FirstLookup;
httpFetch.cachedDnsLookup = cachedDnsLookup;
httpFetch.boundedDnsLookup = boundedDnsLookup;
httpFetch.resilientDnsLookup = resilientDnsLookup;
httpFetch.tlsGuard = tlsGuard;
httpFetch.dnsCache = dnsCache;
httpFetch.setDohFallbackEnabled = function (enabled) {
  if (typeof resilientDnsLookup.setDohFallbackEnabled === "function") {
    resilientDnsLookup.setDohFallbackEnabled(enabled);
  }
};
httpFetch.getDnsStatus = function () { return resilientDnsLookup.getDnsStatus(); };
httpFetch.resetDnsStatus = function () { return resilientDnsLookup.resetDnsStatus(); };
httpFetch.httpAgent = defaultHttpAgent;
httpFetch.httpsAgent = defaultHttpsAgent;
httpFetch.assetHttpAgent = assetHttpAgent;
httpFetch.assetHttpsAgent = assetHttpsAgent;
httpFetch.assetAgent = assetHttpsAgent;
httpFetch.selectAgentForUrl = selectAgentForUrl;
httpFetch.isRetryableSocketDropError = isRetryableSocketDropError;
httpFetch.isIdempotentMethod = isIdempotentMethod;

module.exports = httpFetch;
