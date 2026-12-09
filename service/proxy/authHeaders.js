"use strict";

var URL = require("url");
var net = require("net");
var hostProtocol = require("../../shared/host-protocol.json");

var httpUtils = require("../shared/httpUtils.cjs");
var applyCorsHeaders = httpUtils.applyCorsHeaders;
var CORS_HEADERS = httpUtils.CORS_HEADERS;

var EXACT_CORS_HOSTS = {
  "www.gstatic.com": true,
  "yt3.ggpht.com": true,
  "clients1.google.com": true,
  "s.youtube.com": true,
  "jnn-pa.googleapis.com": true,
  "yt3.googleusercontent.com": true,
  "redirector.googlevideo.com": true,
  "www.youtube.com": true,
  "youtube.com": true
};

var BASE_BLOCKED_HEADERS = {
  host: true,
  connection: true,
  "proxy-connection": true,
  "content-length": true,
  "transfer-encoding": true,
  "accept-encoding": true
};

var CORS_COOKIE_BLOCKED_HEADERS = {
  host: true,
  connection: true,
  "proxy-connection": true,
  "content-length": true,
  "transfer-encoding": true,
  "accept-encoding": true,
  authorization: true,
  "proxy-authorization": true,
  "x-axotube-token": true
};

var CORS_NO_COOKIE_BLOCKED_HEADERS = {
  host: true,
  connection: true,
  "proxy-connection": true,
  "content-length": true,
  "transfer-encoding": true,
  "accept-encoding": true,
  cookie: true,
  authorization: true,
  "proxy-authorization": true,
  "x-axotube-token": true
};

function buildHostMap(list, fallback) {
  var map = {};
  var items = Array.isArray(list) && list.length > 0 ? list : fallback;
  for (var i = 0; i < items.length; i++) {
    map[String(items[i]).toLowerCase()] = true;
  }
  return map;
}

var DEFAULT_COOKIE_HOSTS = ["www.youtube.com", "youtube.com", "s.youtube.com"];
// Hosts that get the page's login cookies and account Authorization/x-goog-authuser
// headers on cors-bypass and watch-history requests (sourced from shared/host-protocol.json).
var COOKIE_CORS_HOSTS = buildHostMap(hostProtocol && hostProtocol.cookieCorsHosts, DEFAULT_COOKIE_HOSTS);
var ACCOUNT_CORS_HOSTS = buildHostMap(hostProtocol && hostProtocol.cookieCorsHosts, DEFAULT_COOKIE_HOSTS);
var FORWARDED_HEADERS = Array.isArray(hostProtocol && hostProtocol.forwardedHeaders)
  ? hostProtocol.forwardedHeaders.slice()
  : ["x-goog-authuser", "cookie", "authorization"];

function isPrivateHostname(hostname) {
  var host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "localhost" || host === "localhost.localdomain") return true;
  if (net.isIP(host)) {
    if (host === "::1" || host === "0.0.0.0" || host === "::") return true;
    if (/^127\./.test(host) || /^10\./.test(host) || /^169\.254\./.test(host) || /^192\.168\./.test(host)) return true;
    var m = /^172\.(\d+)\./.exec(host);
    if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
    if (/^fc/i.test(host) || /^fd/i.test(host) || /^fe[89ab]/i.test(host)) return true;
  }
  return false;
}

function isAllowedCorsTarget(parsed) {
  if (!parsed || parsed.protocol !== "https:") return false;
  if (parsed.auth || parsed.username || parsed.password) return false;
  var hostname = String(parsed.hostname || "").toLowerCase();
  if (!hostname || isPrivateHostname(hostname)) return false;
  if (EXACT_CORS_HOSTS[hostname]) return true;
  return hostname === "googlevideo.com" || hostname.slice(-16) === ".googlevideo.com";
}

// A target that already went through this proxy comes back as a prefix in front of
// the real URL: "http://localhost:8081/cors-bypass/...", or the malformed
// "http//localhost:8081/cors-bypass/..." that a page can build. Keep only what
// follows the last such prefix, so the request goes to the real host.
function parseCorsTarget(rawTarget) {
  var decoded = String(rawTarget || "");
  try {
    decoded = decodeURIComponent(decoded);
  } catch (e) {}
  var SELF_CORS_PREFIX = /^(?:https?:\/\/)?(?:https?:?\/\/)?(?:localhost|127\.0\.0\.1)(?::\d+)?\/cors-bypass\//i;
  function unwrapSelfCorsPrefix(target) {
    var s = String(target || "");
    var m = SELF_CORS_PREFIX.exec(s);
    while (m) {
      s = s.substring(m[0].length);
      m = SELF_CORS_PREFIX.exec(s);
    }
    return s;
  }
  decoded = unwrapSelfCorsPrefix(decoded);
  if (decoded.indexOf("://") === -1) decoded = "https://" + decoded;
  // Plain http to an allowed host is upgraded here, not refused.
  if (/^http:\/\//i.test(decoded)) {
    decoded = "https://" + decoded.slice("http://".length).replace(/^([^\/?#]*?):80(?=[\/?#]|$)/, "$1");
  }
  var parsed = URL.parse(decoded);
  return isAllowedCorsTarget(parsed) ? parsed : null;
}

// Keeps a cors-bypass redirect on the proxy when its target is an allowed host.
function rewriteCorsRedirect(location, fromUrl, port) {
  var targetPort = port || 8081;
  var absolute;
  try {
    absolute = URL.resolve(fromUrl, location);
  } catch (e) {
    return location;
  }
  return parseCorsTarget(absolute) ? "http://localhost:" + targetPort + "/cors-bypass/" + absolute : location;
}

function corsOriginFor(origin) {
  var o = String(origin || "");
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(o)) return o;
  if (o === "https://www.youtube.com") return o;
  return null;
}

function applyCors(req, res) {
  var origin = corsOriginFor(req && typeof req.get === "function" ? req.get("Origin") : "");
  applyCorsHeaders(res, {
    origin: origin || "*",
    exposeHeaders: "Content-Length, Content-Range, Accept-Ranges, Content-Type",
    credentials: !!origin,
    varyOrigin: !!origin
  });
}

function createCorsMiddleware() {
  return function corsMiddleware(req, res, next) {
    applyCors(req, res);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS, PUT, PATCH, DELETE");
    var allowHeaders = "Content-Type, Range, Accept, Origin, Referer";
    var requested = req && typeof req.get === "function" ? req.get("Access-Control-Request-Headers") : "";
    if (requested && /^[A-Za-z0-9,\- ]{1,512}$/.test(requested)) {
      allowHeaders += ", " + requested;
    }
    res.setHeader("Access-Control-Allow-Headers", allowHeaders);
    if (req.method === "OPTIONS") return res.status(200).end();
    next();
  };
}

function isAccountStatsPath(pathname) {
  var statsPath = String(pathname || "");
  return (
    statsPath.indexOf("/api/stats/") === 0 ||
    statsPath === "/ptracking" ||
    statsPath.indexOf("/ptracking/") === 0 ||
    statsPath.indexOf("/ptracking?") === 0
  );
}

function createAuthHeaderTracker() {
  var lastYoutubeAuthorization = null;
  var lastYoutubeAuthUser = null;

  function rememberYoutubeAuthorization(req, parsedTarget) {
    if (!req || !req.headers || !parsedTarget || !parsedTarget.pathname) return;
    var host = String(parsedTarget.hostname || "").toLowerCase();
    if (!ACCOUNT_CORS_HOSTS[host] || parsedTarget.pathname.indexOf("/youtubei/") !== 0) return;
    var auth = req.headers.authorization;
    if (auth) lastYoutubeAuthorization = String(auth);
    var authUser = req.headers["x-goog-authuser"];
    if (authUser !== undefined && authUser !== null && String(authUser) !== "") {
      lastYoutubeAuthUser = String(authUser);
    }
  }

  function buildUpstreamHeaders(req, parsedTarget, isCorsBypass) {
    var headers = {};
    var host = String((parsedTarget && parsedTarget.hostname) || "").toLowerCase();
    var sendCookies = !isCorsBypass || !!COOKIE_CORS_HOSTS[host];
    var blocked = isCorsBypass
      ? (sendCookies ? CORS_COOKIE_BLOCKED_HEADERS : CORS_NO_COOKIE_BLOCKED_HEADERS)
      : BASE_BLOCKED_HEADERS;

    var reqHeaders = (req && req.headers) || {};
    var keys = Object.keys(reqHeaders);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      var lower = key.toLowerCase();
      if (blocked[lower]) continue;
      headers[lower] = reqHeaders[key];
    }

    if (sendCookies && reqHeaders.cookie) {
      headers.cookie = reqHeaders.cookie
        .replace(/__LocalSecure-/g, "__Secure-")
        .replace(/__LocalHost-/g, "__Host-");
    }

    headers.host = parsedTarget.host;
    // A watch-history report names the account through authorization & x-goog-authuser.
    var isAccountStats = isAccountStatsPath(parsedTarget.pathname) && !!ACCOUNT_CORS_HOSTS[host];
    if (isAccountStats) {
      if (!headers.authorization && lastYoutubeAuthorization) {
        headers.authorization = lastYoutubeAuthorization;
      }
      if (!headers["x-goog-authuser"] && lastYoutubeAuthUser !== null) {
        headers["x-goog-authuser"] = lastYoutubeAuthUser;
      }
    }
    headers.origin = "https://www.youtube.com";
    if (headers.referer) headers.referer = "https://www.youtube.com/tv";
    if (
      parsedTarget.pathname &&
      (parsedTarget.pathname.indexOf("/youtubei/v1/player") === 0 ||
        parsedTarget.pathname.indexOf("/initplayback") === 0)
    ) {
      headers["user-agent"] = "Mozilla/5.0 (compatible; Cobalt/24.lts.2.1030519-gold) AppleWebKit/537.36";
    }
    headers["accept-encoding"] = "gzip, deflate";
    return headers;
  }

  function getState() {
    return {
      authorization: lastYoutubeAuthorization,
      authUser: lastYoutubeAuthUser
    };
  }

  return {
    rememberYoutubeAuthorization: rememberYoutubeAuthorization,
    buildUpstreamHeaders: buildUpstreamHeaders,
    getState: getState
  };
}

function rewriteSetCookieHeader(cookies) {
  if (!Array.isArray(cookies)) return [];
  return cookies.map(function (cookieStr) {
    return String(cookieStr)
      .replace(/^__Secure-/i, "__LocalSecure-")
      .replace(/^__Host-/i, "__LocalHost-")
      .replace(/;\s*Domain=[^;]+/gi, "")
      .replace(/^\s*Domain=[^;]+;\s*/i, "")
      .replace(/;\s*Secure/gi, "")
      .replace(/;\s*SameSite=None/gi, "")
      .replace(/;\s*;/g, ";")
      .replace(/;\s*$/, "");
  });
}

module.exports = {
  EXACT_CORS_HOSTS: EXACT_CORS_HOSTS,
  COOKIE_CORS_HOSTS: COOKIE_CORS_HOSTS,
  ACCOUNT_CORS_HOSTS: ACCOUNT_CORS_HOSTS,
  FORWARDED_HEADERS: FORWARDED_HEADERS,
  BASE_BLOCKED_HEADERS: BASE_BLOCKED_HEADERS,
  CORS_COOKIE_BLOCKED_HEADERS: CORS_COOKIE_BLOCKED_HEADERS,
  CORS_NO_COOKIE_BLOCKED_HEADERS: CORS_NO_COOKIE_BLOCKED_HEADERS,
  isPrivateHostname: isPrivateHostname,
  isAllowedCorsTarget: isAllowedCorsTarget,
  parseCorsTarget: parseCorsTarget,
  rewriteCorsRedirect: rewriteCorsRedirect,
  corsOriginFor: corsOriginFor,
  applyCors: applyCors,
  createCorsMiddleware: createCorsMiddleware,
  isAccountStatsPath: isAccountStatsPath,
  createAuthHeaderTracker: createAuthHeaderTracker,
  rewriteSetCookieHeader: rewriteSetCookieHeader
};
