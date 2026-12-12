"use strict";

// Pure Node 4.4.3 ES5 Legacy TLS Proxy Mode helper for older Tizen 3/4 and webOS 3/4 TVs
// whose bundled root CAs expired or whose TLS stacks only support TLS 1.0-1.2 ciphers.
// Strictly allowlists YouTube, Google, and SponsorBlock hosts (never an open arbitrary proxy).

var url = require("url");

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
  "!SRP",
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
  "!MD5",
].join(":");

var ALLOWED_EXACT_HOSTS = [
  "youtube.com",
  "youtu.be",
  "ytimg.com",
  "googlevideo.com",
  "ggpht.com",
  "gstatic.com",
  "youtubei.googleapis.com",
  "www.googleapis.com",
  "oauth2.googleapis.com",
  "fonts.googleapis.com",
  "accounts.google.com",
  "sponsor.ajay.app",
  "dearrow-thumb.ajay.app",
  "returnyoutubedislikeapi.com",
];

var ALLOWED_SUFFIX_DOMAINS = [
  "youtube.com",
  "ytimg.com",
  "googlevideo.com",
  "ggpht.com",
  "gstatic.com",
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
    rejectUnauthorized: false,
  };
  if (opts.key) serverOpts.key = opts.key;
  if (opts.cert) serverOpts.cert = opts.cert;
  if (opts.ca) serverOpts.ca = opts.ca;
  if (opts.secureProtocol) {
    serverOpts.secureProtocol = opts.secureProtocol;
  } else {
    // Allow TLS 1.0 - 1.2 negotiation for legacy Tizen 3/4 and webOS 3/4 clients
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
    ciphers: opts.ciphers || UPSTREAM_MODERN_CIPHERS,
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

  var stats = {
    totalConnections: 0,
    allowedConnections: 0,
    blockedConnections: 0,
    lastAllowedHost: null,
    lastBlockedHost: null,
    lastError: null,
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
      stats.lastAllowedHost = host;
      return res;
    } catch (err) {
      stats.blockedConnections += 1;
      stats.lastBlockedHost = host || "<empty>";
      stats.lastError = err.message;
      throw err;
    }
  }

  function getDiagnostics() {
    return {
      enabled: enabled,
      nodeVersion: process.version,
      allowlistExactCount: ALLOWED_EXACT_HOSTS.length + extraAllowlist.length,
      allowlistSuffixCount: ALLOWED_SUFFIX_DOMAINS.length,
      totalConnections: stats.totalConnections,
      allowedConnections: stats.allowedConnections,
      blockedConnections: stats.blockedConnections,
      lastAllowedHost: stats.lastAllowedHost,
      lastBlockedHost: stats.lastBlockedHost,
      lastError: stats.lastError,
    };
  }

  return {
    isEnabled: function () { return enabled; },
    isAllowedHost: isAllowedHost,
    getServerOptions: getServerOptions,
    getUpstreamOptions: getUpstreamOptions,
    getDiagnostics: getDiagnostics,
  };
}

module.exports = {
  LEGACY_TV_CIPHERS: LEGACY_TV_CIPHERS,
  UPSTREAM_MODERN_CIPHERS: UPSTREAM_MODERN_CIPHERS,
  ALLOWED_EXACT_HOSTS: ALLOWED_EXACT_HOSTS,
  ALLOWED_SUFFIX_DOMAINS: ALLOWED_SUFFIX_DOMAINS,
  extractNormalizedHost: extractNormalizedHost,
  isAllowedLegacyProxyHost: isAllowedLegacyProxyHost,
  getLegacyTlsServerOptions: getLegacyTlsServerOptions,
  getUpstreamTlsOptions: getUpstreamTlsOptions,
  createLegacyTlsProxyHelper: createLegacyTlsProxyHelper,
};
