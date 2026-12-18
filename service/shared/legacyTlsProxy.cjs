"use strict";

// Pure Node 4.4.3 ES5 Legacy TLS Proxy Mode helper for older Tizen 3/4/5 and webOS 3/4 TVs
// whose bundled root CAs expired or whose TLS stacks only support TLS 1.0-1.2 ciphers.
// Strictly allowlists YouTube, Google, and SponsorBlock hosts (never an open arbitrary proxy).
// Includes dedicated separate HTTP/HTTPS Agent socket pools for thumbnail/image/static assets
// so slow thumbnail fetches can never starve YouTube API or videoplayback sockets.

var http = require("http");
var https = require("https");
var url = require("url");

var DEFAULT_ASSET_MAX_SOCKETS = 6;

var ASSET_PROXY_HOSTS = [
  "i.ytimg.com",
  "yt3.ggpht.com",
  "yt3.googleusercontent.com",
  "lh3.googleusercontent.com"
];

var LEGACY_TV_CIPHERS = [
  "ECDHE-RSA-AES128-GCM-SHA256",
  "ECDHE-RSA-AES256-GCM-SHA384",
  "ECDHE-RSA-AES128-SHA256",
  "ECDHE-RSA-AES256-SHA384",
  "ECDHE-RSA-AES128-SHA",
  "ECDHE-RSA-AES256-SHA",
  "AES128-GCM-SHA256",
  "AES256-GCM-SHA384",
  "AES128-SHA256",
  "AES128-SHA",
  "AES256-SHA",
  "!aNULL",
  "!eNULL",
  "!EXPORT",
  "!DES",
  "!3DES",
  "!RC4",
  "!MD5",
  "!PSK",
  "!SRP"
].join(":");

var UPSTREAM_MODERN_CIPHERS = [
  "TLS_AES_256_GCM_SHA384",
  "TLS_CHACHA20_POLY1305_SHA256",
  "TLS_AES_128_GCM_SHA256",
  "ECDHE-ECDSA-AES128-GCM-SHA256",
  "ECDHE-RSA-AES128-GCM-SHA256",
  "ECDHE-ECDSA-AES256-GCM-SHA384",
  "ECDHE-RSA-AES256-GCM-SHA384",
  "!aNULL",
  "!eNULL",
  "!EXPORT",
  "!DES",
  "!RC4",
  "!MD5"
].join(":");

var ALLOWED_EXACT_HOSTS = [
  "youtube.com",
  "youtu.be",
  "ytimg.com",
  "googlevideo.com",
  "ggpht.com",
  "gstatic.com",
  "yt3.googleusercontent.com",
  "lh3.googleusercontent.com",
  "youtubei.googleapis.com",
  "www.googleapis.com",
  "oauth2.googleapis.com",
  "fonts.googleapis.com",
  "accounts.google.com",
  "sponsor.ajay.app",
  "dearrow-thumb.ajay.app",
  "returnyoutubedislikeapi.com"
];

var ALLOWED_SUFFIX_DOMAINS = [
  "youtube.com",
  "ytimg.com",
  "googlevideo.com",
  "ggpht.com",
  "gstatic.com"
];

function extractNormalizedHost(hostOrUrl) {
  if (typeof hostOrUrl !== "string") return "";
  var raw = hostOrUrl.trim();
  if (!raw) return "";

  var host = raw;
  if (raw.indexOf("://") !== -1) {
    var parsed = url.parse(raw);
    host = parsed && parsed.hostname ? parsed.hostname : "";
  } else {
    // Strip path if any
    var slashIdx = host.indexOf("/");
    if (slashIdx !== -1) host = host.slice(0, slashIdx);
    // Strip port for IPv4/hostname
    if (host.charAt(0) === "[") {
      var closeIdx = host.indexOf("]");
      host = closeIdx !== -1 ? host.slice(1, closeIdx) : "";
    } else {
      var colonIdx = host.indexOf(":");
      if (colonIdx !== -1) host = host.slice(0, colonIdx);
    }
  }

  host = String(host || "").trim().toLowerCase();
  // Strip single trailing FQDN dot
  if (host.length > 1 && host.charAt(host.length - 1) === ".") {
    host = host.slice(0, -1);
  }
  return host;
}

function isValidDomainSyntax(host) {
  if (!host || host.length > 253) return false;
  if (/^[0-9.]+$/.test(host) || host.indexOf(":") !== -1) return false;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host);
}

function isAssetProxyHost(hostOrUrl) {
  var host = extractNormalizedHost(hostOrUrl);
  if (!host) return false;
  for (var i = 0; i < ASSET_PROXY_HOSTS.length; i++) {
    if (host === ASSET_PROXY_HOSTS[i]) return true;
  }
  if (host.slice(-10) === ".ytimg.com" || host === "ytimg.com") return true;
  if (host.slice(-10) === ".ggpht.com" || host === "ggpht.com") return true;
  return false;
}

function isLegacyTizenUserAgent(ua) {
  var s = String(ua || "");
  if (!s) return false;
  return /Tizen\s+[345](?:\.\d+)?\b/i.test(s);
}

function createAssetSocketPools(options) {
  var opts = options || {};
  var maxSockets = typeof opts.maxSockets === "number" && opts.maxSockets > 0
    ? Math.floor(opts.maxSockets)
    : DEFAULT_ASSET_MAX_SOCKETS;
  var keepAliveMsecs = typeof opts.keepAliveMsecs === "number" && opts.keepAliveMsecs > 0
    ? opts.keepAliveMsecs
    : 15000;

  var baseOpts = {
    keepAlive: opts.keepAlive !== false,
    keepAliveMsecs: keepAliveMsecs,
    maxSockets: maxSockets
  };
  if (typeof opts.lookup === "function") {
    baseOpts.lookup = opts.lookup;
  }

  var assetHttpAgent = new http.Agent(baseOpts);
  var assetHttpsAgent = new https.Agent(baseOpts);

  function selectAgent(targetUrlOrHost, apiHttpAgent, apiHttpsAgent) {
    var raw = typeof targetUrlOrHost === "string"
      ? targetUrlOrHost
      : (targetUrlOrHost && (targetUrlOrHost.href || targetUrlOrHost.hostname)) || "";
    var isHttp = typeof targetUrlOrHost === "object" && targetUrlOrHost && targetUrlOrHost.protocol
      ? targetUrlOrHost.protocol === "http:"
      : String(raw).toLowerCase().indexOf("http://") === 0;
    var host = typeof targetUrlOrHost === "object" && targetUrlOrHost && targetUrlOrHost.hostname
      ? targetUrlOrHost.hostname
      : raw;
    if (isAssetProxyHost(host)) {
      return isHttp ? assetHttpAgent : assetHttpsAgent;
    }
    return isHttp ? apiHttpAgent : apiHttpsAgent;
  }

  function destroy() {
    if (assetHttpAgent && typeof assetHttpAgent.destroy === "function") {
      try { assetHttpAgent.destroy(); } catch (e) {}
    }
    if (assetHttpsAgent && typeof assetHttpsAgent.destroy === "function") {
      try { assetHttpsAgent.destroy(); } catch (e) {}
    }
  }

  return {
    assetHttpAgent: assetHttpAgent,
    assetHttpsAgent: assetHttpsAgent,
    assetAgent: assetHttpsAgent,
    maxSockets: maxSockets,
    selectAgent: selectAgent,
    destroy: destroy
  };
}

function isAllowedLegacyProxyHost(hostOrUrl, extraAllowlist) {
  var host = extractNormalizedHost(hostOrUrl);
  if (!isValidDomainSyntax(host)) return false;

  var i;
  for (i = 0; i < ALLOWED_EXACT_HOSTS.length; i++) {
    if (host === ALLOWED_EXACT_HOSTS[i]) return true;
  }
  for (i = 0; i < ALLOWED_SUFFIX_DOMAINS.length; i++) {
    var suffix = "." + ALLOWED_SUFFIX_DOMAINS[i];
    if (host.length > suffix.length && host.slice(host.length - suffix.length) === suffix) {
      return true;
    }
  }
  if (extraAllowlist && extraAllowlist.length) {
    for (i = 0; i < extraAllowlist.length; i++) {
      var extra = extractNormalizedHost(extraAllowlist[i]);
      if (extra && host === extra) return true;
    }
  }
  return false;
}

function getLegacyTlsServerOptions(options) {
  var opts = options || {};
  var serverOpts = {
    ciphers: opts.ciphers || LEGACY_TV_CIPHERS,
    honorCipherOrder: true,
    requestCert: false,
    rejectUnauthorized: false
  };
  if (opts.key) serverOpts.key = opts.key;
  if (opts.cert) serverOpts.cert = opts.cert;
  if (opts.ca) serverOpts.ca = opts.ca;
  if (opts.secureProtocol) {
    serverOpts.secureProtocol = opts.secureProtocol;
  } else {
    // Allow TLS 1.0 - 1.2 negotiation for legacy Tizen 3/4/5 and webOS 3/4 clients
    serverOpts.secureProtocol = "SSLv23_server_method";
  }
  return serverOpts;
}

function getUpstreamTlsOptions(targetHostOrUrl, options) {
  var opts = options || {};
  var host = extractNormalizedHost(targetHostOrUrl);
  if (!isAllowedLegacyProxyHost(host, opts.extraAllowlist)) {
    var err = new Error("Legacy TLS proxy blocked non-allowlisted host: " + (host || "<empty>"));
    err.code = "EHOSTNOTALLOWED";
    throw err;
  }

  var port = typeof opts.port === "number" && opts.port > 0 ? opts.port : 443;
  var upstreamOpts = {
    host: host,
    port: port,
    servername: host,
    ALPNProtocols: opts.alpnProtocols || ["http/1.1"],
    rejectUnauthorized: opts.rejectUnauthorized !== false,
    ciphers: opts.ciphers || UPSTREAM_MODERN_CIPHERS
  };
  if (opts.ca) upstreamOpts.ca = opts.ca;
  if (typeof opts.timeout === "number" && opts.timeout > 0) {
    upstreamOpts.timeout = opts.timeout;
  }
  return upstreamOpts;
}

function createLegacyTlsProxyHelper(options) {
  var opts = options || {};
  var enabled = opts.enabled === true;
  var extraAllowlist = opts.extraAllowlist || [];
  var assetPools = createAssetSocketPools({
    maxSockets: opts.assetMaxSockets || DEFAULT_ASSET_MAX_SOCKETS,
    keepAlive: opts.assetKeepAlive !== false,
    lookup: opts.lookup
  });

  var probeState = {
    probed: false,
    needed: enabled,
    legacyTizen: false,
    reason: enabled ? "config_enabled" : "not_probed",
    probedAt: null
  };

  var stats = {
    totalConnections: 0,
    allowedConnections: 0,
    blockedConnections: 0,
    assetConnections: 0,
    lastAllowedHost: null,
    lastBlockedHost: null,
    lastError: null
  };

  function isAllowedHost(hostOrUrl) {
    return isAllowedLegacyProxyHost(hostOrUrl, extraAllowlist);
  }

  function getServerOptions(overrides) {
    var merged = {};
    var k;
    var baseKeys = Object.keys(opts);
    for (k = 0; k < baseKeys.length; k++) merged[baseKeys[k]] = opts[baseKeys[k]];
    if (overrides) {
      var ovKeys = Object.keys(overrides);
      for (k = 0; k < ovKeys.length; k++) merged[ovKeys[k]] = overrides[ovKeys[k]];
    }
    return getLegacyTlsServerOptions(merged);
  }

  function getUpstreamOptions(targetHostOrUrl, overrides) {
    stats.totalConnections += 1;
    var host = extractNormalizedHost(targetHostOrUrl);
    var merged = { extraAllowlist: extraAllowlist };
    if (overrides) {
      var keys = Object.keys(overrides);
      for (var i = 0; i < keys.length; i++) merged[keys[i]] = overrides[keys[i]];
      if (!overrides.extraAllowlist) merged.extraAllowlist = extraAllowlist;
    }
    try {
      var res = getUpstreamTlsOptions(host, merged);
      stats.allowedConnections += 1;
      if (isAssetProxyHost(host)) {
        stats.assetConnections += 1;
      }
      stats.lastAllowedHost = host;
      return res;
    } catch (err) {
      stats.blockedConnections += 1;
      stats.lastBlockedHost = host || "<empty>";
      stats.lastError = err.message;
      throw err;
    }
  }

  // Auto-probes whether a legacy Tizen 3-5 client needs asset TLS proxying.
  function probeAssetProxy(probeOpts, callback) {
    var pOpts = typeof probeOpts === "function" ? {} : (probeOpts || {});
    var cb = typeof probeOpts === "function" ? probeOpts : callback;
    var ua = pOpts.userAgent || "";
    var legacyTizen = isLegacyTizenUserAgent(ua);
    var probeHost = pOpts.host || ASSET_PROXY_HOSTS[0];
    var timeoutMs = typeof pOpts.timeoutMs === "number" && pOpts.timeoutMs > 0 ? pOpts.timeoutMs : 2500;

    function complete(needed, reason) {
      probeState.probed = true;
      probeState.legacyTizen = legacyTizen;
      probeState.needed = !!needed;
      probeState.reason = reason;
      probeState.probedAt = Date.now();
      var snapshot = {
        probed: probeState.probed,
        needed: probeState.needed,
        legacyTizen: probeState.legacyTizen,
        reason: probeState.reason,
        probedAt: probeState.probedAt
      };
      if (typeof cb === "function") cb(null, snapshot);
      return snapshot;
    }

    if (enabled || legacyTizen) {
      var res = complete(true, enabled ? "config_enabled" : "legacy_tizen_ua");
      return typeof cb === "function" ? undefined : Promise.resolve(res);
    }

    if (typeof pOpts.probeFn === "function") {
      return new Promise(function (resolve) {
        try {
          pOpts.probeFn(probeHost, function (err, ok) {
            var snap = complete(!!err || !ok, err ? ("probe_error:" + (err.code || err.message)) : (ok ? "direct_tls_ok" : "direct_tls_failed"));
            resolve(snap);
          });
        } catch (e) {
          resolve(complete(true, "probe_exception"));
        }
      });
    }

    return new Promise(function (resolve) {
      var settled = false;
      var timer = null;
      var req = null;
      function finish(needed, reason) {
        if (settled) return;
        settled = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        resolve(complete(needed, reason));
      }
      try {
        req = https.request({
          hostname: probeHost,
          port: 443,
          path: "/",
          method: "HEAD",
          agent: assetPools.assetHttpsAgent
        }, function (res) {
          if (res && typeof res.resume === "function") res.resume();
          finish(false, "direct_tls_ok");
        });
      } catch (e) {
        finish(true, "probe_request_error");
        return;
      }
      timer = setTimeout(function () {
        if (req && typeof req.abort === "function") {
          try { req.abort(); } catch (e) {}
        }
        finish(true, "probe_timeout");
      }, timeoutMs);
      if (timer && typeof timer.unref === "function") timer.unref();
      req.on("error", function (err) {
        finish(true, "probe_error:" + ((err && err.code) || "unknown"));
      });
      req.end();
    });
  }

  function shouldAutoProxyAsset(req, targetUrl) {
    if (!isAssetProxyHost(targetUrl)) return false;
    if (enabled || probeState.needed) return true;
    var ua = req && req.headers ? req.headers["user-agent"] : "";
    if (isLegacyTizenUserAgent(ua)) {
      probeState.probed = true;
      probeState.legacyTizen = true;
      probeState.needed = true;
      probeState.reason = "legacy_tizen_ua";
      probeState.probedAt = Date.now();
      return true;
    }
    return false;
  }

  function getAssetAgent(protocol) {
    return protocol === "http:" ? assetPools.assetHttpAgent : assetPools.assetHttpsAgent;
  }

  function selectAgent(targetUrlOrHost, apiHttpAgent, apiHttpsAgent) {
    return assetPools.selectAgent(targetUrlOrHost, apiHttpAgent, apiHttpsAgent);
  }

  function destroy() {
    assetPools.destroy();
  }

  function getDiagnostics() {
    return {
      enabled: enabled,
      nodeVersion: process.version,
      allowlistExactCount: ALLOWED_EXACT_HOSTS.length + extraAllowlist.length,
      allowlistSuffixCount: ALLOWED_SUFFIX_DOMAINS.length,
      assetHostCount: ASSET_PROXY_HOSTS.length,
      assetMaxSockets: assetPools.maxSockets,
      probe: {
        probed: probeState.probed,
        needed: probeState.needed,
        legacyTizen: probeState.legacyTizen,
        reason: probeState.reason,
        probedAt: probeState.probedAt
      },
      totalConnections: stats.totalConnections,
      allowedConnections: stats.allowedConnections,
      blockedConnections: stats.blockedConnections,
      assetConnections: stats.assetConnections,
      lastAllowedHost: stats.lastAllowedHost,
      lastBlockedHost: stats.lastBlockedHost,
      lastError: stats.lastError
    };
  }

  return {
    isEnabled: function () { return enabled; },
    isAllowedHost: isAllowedHost,
    isAssetHost: isAssetProxyHost,
    getServerOptions: getServerOptions,
    getUpstreamOptions: getUpstreamOptions,
    probeAssetProxy: probeAssetProxy,
    shouldAutoProxyAsset: shouldAutoProxyAsset,
    getAssetAgent: getAssetAgent,
    assetHttpAgent: assetPools.assetHttpAgent,
    assetHttpsAgent: assetPools.assetHttpsAgent,
    assetAgent: assetPools.assetHttpsAgent,
    selectAgent: selectAgent,
    destroy: destroy,
    getDiagnostics: getDiagnostics
  };
}

module.exports = {
  DEFAULT_ASSET_MAX_SOCKETS: DEFAULT_ASSET_MAX_SOCKETS,
  ASSET_PROXY_HOSTS: ASSET_PROXY_HOSTS,
  LEGACY_TV_CIPHERS: LEGACY_TV_CIPHERS,
  UPSTREAM_MODERN_CIPHERS: UPSTREAM_MODERN_CIPHERS,
  ALLOWED_EXACT_HOSTS: ALLOWED_EXACT_HOSTS,
  ALLOWED_SUFFIX_DOMAINS: ALLOWED_SUFFIX_DOMAINS,
  extractNormalizedHost: extractNormalizedHost,
  isAssetProxyHost: isAssetProxyHost,
  isLegacyTizenUserAgent: isLegacyTizenUserAgent,
  createAssetSocketPools: createAssetSocketPools,
  isAllowedLegacyProxyHost: isAllowedLegacyProxyHost,
  getLegacyTlsServerOptions: getLegacyTlsServerOptions,
  getUpstreamTlsOptions: getUpstreamTlsOptions,
  createLegacyTlsProxyHelper: createLegacyTlsProxyHelper
};
