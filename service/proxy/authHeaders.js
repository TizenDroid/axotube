"use strict";

var URL = require("url");
var net = require("net");
var hostProtocol = require("../../shared/host-protocol.json");

var httpUtils = require("../shared/httpUtils.cjs");
var applyCorsHeaders = httpUtils.applyCorsHeaders;
var CORS_HEADERS = httpUtils.CORS_HEADERS;

var DEFAULT_EXACT_CORS_HOSTS = [
  "www.gstatic.com",
  "fonts.gstatic.com",
  "i.ytimg.com",
  "yt3.ggpht.com",
  "clients1.google.com",
  "s.youtube.com",
  "suggestqueries-clients6.youtube.com",
  "jnn-pa.googleapis.com",
  "youtubetoken-pa.googleapis.com",
  "oauthdelegation-pa.googleapis.com",
  "youtubei-att.googleapis.com",
  "youtubei.googleapis.com",
  "yt3.googleusercontent.com",
  "lh3.googleusercontent.com",
  "redirector.googlevideo.com",
  "www.youtube.com",
  "youtube.com"
];

var BASE_BLOCKED_HEADERS = {
  host: true,
  connection: true,
  "proxy-connection": true,
  "content-length": true,
  "transfer-encoding": true,
  "accept-encoding": true,
  "x-axotube-token": true,
  "x-axotube-proxy-token": true,
  "x-axotube-handshake": true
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
  "x-axotube-token": true,
  "x-axotube-proxy-token": true,
  "x-axotube-handshake": true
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
  "x-axotube-token": true,
  "x-axotube-proxy-token": true,
  "x-axotube-handshake": true
};

function buildHostMap(list, fallback) {
  var map = {};
  var items = Array.isArray(list) && list.length > 0 ? list : fallback;
  for (var i = 0; i < items.length; i++) {
    map[String(items[i]).toLowerCase()] = true;
  }
  return map;
}

var DEFAULT_COOKIE_HOSTS = [
  "www.youtube.com",
  "youtube.com",
  "s.youtube.com",
  "suggestqueries-clients6.youtube.com",
  "youtubei-att.googleapis.com"
];
var DEFAULT_BEARER_AUTH_HOSTS = [
  "youtubetoken-pa.googleapis.com",
  "oauthdelegation-pa.googleapis.com",
  "youtubei.googleapis.com",
  "youtubei-att.googleapis.com"
];
// Hosts allowed through /cors-bypass/ and hosts that receive login cookies / account
// Authorization/x-goog-authuser headers (sourced from shared/host-protocol.json).
var EXACT_CORS_HOSTS = buildHostMap(hostProtocol && hostProtocol.exactCorsHosts, DEFAULT_EXACT_CORS_HOSTS);
var COOKIE_CORS_HOSTS = buildHostMap(hostProtocol && hostProtocol.cookieCorsHosts, DEFAULT_COOKIE_HOSTS);
var ACCOUNT_CORS_HOSTS = buildHostMap(hostProtocol && hostProtocol.cookieCorsHosts, DEFAULT_COOKIE_HOSTS);
var BEARER_AUTH_CORS_HOSTS = buildHostMap(hostProtocol && hostProtocol.bearerAuthCorsHosts, DEFAULT_BEARER_AUTH_HOSTS);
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

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// A target that already went through this proxy comes back as a prefix in front of
// the real URL: "http://localhost:8081/cors-bypass/...", or the malformed
// "http//localhost:8081/cors-bypass/..." that a page can build, or a custom LAN /
// reverse-proxy reqOrigin. Keep only what follows the last such prefix, so the
// request goes to the real host.
function parseCorsTarget(rawTarget, reqOrigin) {
  var decoded = String(rawTarget || "");
  // Only percent-decode when the target URL itself was passed through encodeURIComponent
  // (e.g. "https%3A%2F%2F..."). Decoding an already-raw URL turns %23 inside query params
  // like euri=https%3A%2F%2Fwww.youtube.com%2Ftv%23%2Fwatch into a literal # fragment,
  // which strips docid/st/et/vm from /api/stats/playback and /api/stats/watchtime.
  if (/^https?%3A/i.test(decoded)) {
    try {
      decoded = decodeURIComponent(decoded);
    } catch (e) {}
  }
  var hostPattern = "localhost|127\\.0\\.0\\.1";
  if (typeof reqOrigin === "string" && reqOrigin) {
    var mOrigin = /^https?:\/\/(\[[^\]]+\]|[^\/?#:]+)(?::\d+)?/i.exec(reqOrigin.trim());
    if (mOrigin && mOrigin[1]) {
      var customHost = mOrigin[1].toLowerCase();
      if (customHost !== "localhost" && customHost !== "127.0.0.1") {
        hostPattern += "|" + escapeRegExp(customHost);
      }
    }
  }
  var SELF_CORS_PREFIX = new RegExp(
    "^(?:https?:\\/\\/)?(?:https?:?\\/\\/)?(?:" + hostPattern + ")(?::\\d+)?\\/cors-bypass\\/",
    "i"
  );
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
  if (/^https?%3A/i.test(decoded)) {
    try {
      decoded = decodeURIComponent(decoded);
      decoded = unwrapSelfCorsPrefix(decoded);
    } catch (e) {}
  }
  if (decoded.indexOf("://") === -1) decoded = "https://" + decoded;
  // Plain http to an allowed host is upgraded here, not refused.
  if (/^http:\/\//i.test(decoded)) {
    decoded = "https://" + decoded.slice("http://".length).replace(/^([^\/?#]*?):80(?=[\/?#]|$)/, "$1");
  }
  var parsed = URL.parse(decoded);
  return isAllowedCorsTarget(parsed) ? parsed : null;
}

function normalizeOriginPrefix(portOrOrigin) {
  if (typeof portOrOrigin === "string" && /^https?:\/\//i.test(portOrOrigin)) {
    return portOrOrigin.replace(/\/+$/, "");
  }
  var targetPort = portOrOrigin || 8081;
  return "http://localhost:" + targetPort;
}

// Keeps a cors-bypass redirect on the proxy when its target is an allowed host.
function rewriteCorsRedirect(location, fromUrl, portOrOrigin) {
  var originPrefix = normalizeOriginPrefix(portOrOrigin);
  var absolute;
  try {
    absolute = URL.resolve(fromUrl, location);
  } catch (e) {
    return location;
  }
  return parseCorsTarget(absolute, originPrefix) ? originPrefix + "/cors-bypass/" + absolute : location;
}

// Normalizes non-CORS Location redirects by resolving relative/absolute URLs against
// targetUrl: www.youtube.com/youtube.com rewrites origin to reqOrigin; allowed CORS
// hosts wrap in reqOrigin + "/cors-bypass/" + resolved; all others pass through.
function rewriteNonCorsRedirect(location, fromUrl, portOrOrigin) {
  var originPrefix = normalizeOriginPrefix(portOrOrigin);
  var absolute;
  try {
    absolute = URL.resolve(fromUrl, location);
  } catch (e) {
    return location;
  }
  var parsed = URL.parse(absolute);
  var host = String((parsed && parsed.hostname) || "").toLowerCase();
  if (
    host === "www.youtube.com" ||
    host === "youtube.com" ||
    host === "m.youtube.com" ||
    host === "music.youtube.com" ||
    host === "tv.youtube.com"
  ) {
    return originPrefix + (parsed.path || "/") + (parsed.hash || "");
  }
  if (parseCorsTarget(absolute, originPrefix)) {
    return originPrefix + "/cors-bypass/" + absolute;
  }
  return location;
}

function corsOriginFor(origin) {
  var o = String(origin || "");
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(o)) return o;
  if (o === "https://www.youtube.com") return o;
  var lanMatch = /^http:\/\/([0-9.]+)(?::\d+)?$/i.exec(o);
  if (lanMatch && lanMatch[1] && isPrivateHostname(lanMatch[1])) return o;
  return null;
}

var DEFAULT_EXPOSE_HEADERS = [
  "Content-Length",
  "Content-Range",
  "Accept-Ranges",
  "Content-Type",
  "X-Head-Time-Millis",
  "X-Head-Seqnum",
  "X-Walltime-Ms",
  "X-Segment-Lmt",
  "X-Bandwidth-Est",
  "X-Bandwidth-Est3",
  "X-Response-Itag",
  "X-Restrict-Formats-Hint",
  "X-AxoTube-Dns-Fallback"
];

function mergeExposeHeaders(existingHeader, extraHeader) {
  var merged = [];
  var seen = {};
  function addItems(items) {
    for (var i = 0; i < items.length; i++) {
      var name = String(items[i] || "").trim();
      if (!name) continue;
      var lower = name.toLowerCase();
      if (!seen[lower]) {
        seen[lower] = true;
        merged.push(name);
      }
    }
  }
  function addHeaderValue(val) {
    if (Array.isArray(val)) {
      for (var j = 0; j < val.length; j++) {
        addItems(String(val[j] || "").split(","));
      }
    } else if (typeof val === "string" && val) {
      addItems(val.split(","));
    }
  }
  addItems(DEFAULT_EXPOSE_HEADERS);
  addHeaderValue(existingHeader);
  addHeaderValue(extraHeader);
  return merged.join(", ");
}

function applyCors(req, res, upstreamExposeHeaders) {
  var origin = corsOriginFor(req && typeof req.get === "function" ? req.get("Origin") : "");
  var existingExpose = res && typeof res.getHeader === "function"
    ? res.getHeader("Access-Control-Expose-Headers")
    : "";
  applyCorsHeaders(res, {
    origin: origin || "*",
    exposeHeaders: mergeExposeHeaders(existingExpose, upstreamExposeHeaders),
    credentials: !!origin,
    varyOrigin: !!origin
  });
}

function createCorsMiddleware() {
  return function corsMiddleware(req, res, next) {
    applyCors(req, res);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS, PUT, PATCH, DELETE");
    var allowHeaders = "Content-Type, Range, Accept, Origin, Referer, X-AxoTube-Token, X-AxoTube-Proxy-Token";
    var requested = req && typeof req.get === "function" ? req.get("Access-Control-Request-Headers") : "";
    if (requested && /^[A-Za-z0-9,\- ]{1,512}$/.test(requested)) {
      allowHeaders += ", " + requested;
    }
    res.setHeader("Access-Control-Allow-Headers", allowHeaders);
    var pna = req && typeof req.get === "function" ? req.get("Access-Control-Request-Private-Network") : "";
    if (pna && String(pna).toLowerCase() === "true") {
      res.setHeader("Access-Control-Allow-Private-Network", "true");
    }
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

var CLIENT_HINT_HEADERS = {
  "sec-ch-ua": true,
  "sec-ch-ua-mobile": true,
  "sec-ch-ua-platform": true,
  "sec-ch-ua-full-version": true,
  "sec-ch-ua-full-version-list": true,
  "sec-ch-ua-arch": true,
  "sec-ch-ua-bitness": true,
  "sec-ch-ua-model": true,
  "sec-ch-ua-platform-version": true
};

function stripClientHintHeaders(headers) {
  if (!headers) return headers;
  var keys = Object.keys(headers);
  for (var i = 0; i < keys.length; i++) {
    if (CLIENT_HINT_HEADERS[keys[i].toLowerCase()]) {
      delete headers[keys[i]];
    }
  }
  return headers;
}

function isTvOrNonDesktopUserAgent(ua) {
  var s = String(ua || "");
  if (!s) return false;
  return /SMART-TV|Tizen|Web0S|webOS\.TV|PlayStation|CrKey|HbbTV|NetCast|Android.*Mobile/i.test(s);
}

function computeSecFetchSite(hostname) {
  var h = String(hostname || "").toLowerCase();
  if (h === "www.youtube.com") return "same-origin";
  if (h === "youtube.com" || h.slice(-12) === ".youtube.com") return "same-site";
  return "cross-site";
}

function createAuthHeaderTracker() {
  var lastYoutubeAuthorization = null;
  var lastYoutubeAuthUser = null;

  function rememberYoutubeAuthorization(req, parsedTarget) {
    if (!req || !req.headers || !parsedTarget || !parsedTarget.pathname) return;
    var host = String(parsedTarget.hostname || "").toLowerCase();
    if ((!ACCOUNT_CORS_HOSTS[host] && !BEARER_AUTH_CORS_HOSTS[host]) || parsedTarget.pathname.indexOf("/youtubei/") !== 0) return;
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
    var isAccountStats = isAccountStatsPath(parsedTarget.pathname) && !!ACCOUNT_CORS_HOSTS[host];
    var sendBearerAuth = !isCorsBypass || !!BEARER_AUTH_CORS_HOSTS[host] || isAccountStats;
    var blocked = isCorsBypass
      ? (sendCookies ? CORS_COOKIE_BLOCKED_HEADERS : CORS_NO_COOKIE_BLOCKED_HEADERS)
      : BASE_BLOCKED_HEADERS;

    var reqHeaders = (req && req.headers) || {};
    var keys = Object.keys(reqHeaders);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      var lower = key.toLowerCase();
      if (blocked[lower]) {
        if (!(lower === "authorization" && sendBearerAuth)) continue;
      }
      // A cors-bypass stats report may carry the page's own SIP hash (desktop) or OAuth2
      // Bearer token (TVHTML5), which is the freshest credential the player has. Drop a
      // mismatched scheme (e.g. Bearer when the session is SAPISIDHASH) or unknown scheme
      // so the remembered header below is used instead.
      if (lower === "authorization" && isCorsBypass && isAccountStats) {
        var authVal = String(reqHeaders[key]);
        var isSipHash = /^SAPISIDHASH\s/.test(authVal);
        var isTvBearer =
          /^Bearer\s/i.test(authVal) &&
          (!lastYoutubeAuthorization || /^Bearer\s/i.test(lastYoutubeAuthorization));
        if (!isSipHash && !isTvBearer) {
          continue;
        }
      }
      headers[lower] = reqHeaders[key];
    }

    if (sendCookies && reqHeaders.cookie) {
      var cleanedCookie = reqHeaders.cookie
        .replace(/(?:^|;\s*)(?:axo_session|axotube_proxy_token)=[^;]*/g, "")
        .replace(/^;\s*/, "")
        .replace(/__LocalSecure-/g, "__Secure-")
        .replace(/__LocalHost-/g, "__Host-");
      if (cleanedCookie) headers.cookie = cleanedCookie;
      else delete headers.cookie;
    }

    headers.host = parsedTarget.host;
    // A watch-history report names the account through authorization & x-goog-authuser.
    if (isAccountStats) {
      if (!headers.authorization && lastYoutubeAuthorization) {
        headers.authorization = lastYoutubeAuthorization;
      }
      if (!headers["x-goog-authuser"] && lastYoutubeAuthUser !== null) {
        headers["x-goog-authuser"] = lastYoutubeAuthUser;
      }
    }

    var method = String((req && req.method) || "GET").toUpperCase();
    var isOriginMethod =
      method === "POST" ||
      method === "PUT" ||
      method === "PATCH" ||
      method === "DELETE" ||
      method === "OPTIONS";
    if (headers.origin || isOriginMethod) {
      headers.origin = "https://www.youtube.com";
    } else {
      delete headers.origin;
    }
    if (headers["x-origin"]) headers["x-origin"] = "https://www.youtube.com";
    if (headers.referer) headers.referer = "https://www.youtube.com/tv";

    if (headers["sec-fetch-site"]) {
      var fetchSite = computeSecFetchSite(host);
      headers["sec-fetch-site"] = fetchSite;
      if (fetchSite === "cross-site" && String(headers["sec-fetch-mode"] || "").toLowerCase() === "same-origin") {
        headers["sec-fetch-mode"] = headers.origin ? "cors" : "no-cors";
      }
    }

    if (isTvOrNonDesktopUserAgent(headers["user-agent"])) {
      stripClientHintHeaders(headers);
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


var TV_UA_PROFILES = {
  samsung: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.3 (KHTML, like Gecko) SamsungBrowser/2.1 TV Safari/537.3",
  auto: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 TV Safari/537.36",
  android: "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
  ps4: "Mozilla/5.0 (PlayStation; PlayStation 4/12.00) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"
};

var TV_UA_ROTATION_POOL = [
  { id: "samsung", ua: TV_UA_PROFILES.samsung },
  { id: "auto", ua: TV_UA_PROFILES.auto },
  { id: "ps4", ua: TV_UA_PROFILES.ps4 }
];

function isUnsupportedDeviceResponse(status, bodyText) {
  var text = String(bodyText || "");
  if (status === 400 || status === 403 || status === 410 || status === 426) {
    if (/UNSUPPORTED_BROWSER|unsupported[ _-]?device|browser is no longer supported/i.test(text)) {
      return true;
    }
  }
  if (!text) return false;
  return (
    /your browser is no longer supported/i.test(text) ||
    /this version of youtube is no longer supported/i.test(text) ||
    /youtube is no longer available on this device/i.test(text) ||
    /please update your browser/i.test(text) ||
    /"reason"\s*:\s*"UNSUPPORTED_BROWSER"/i.test(text)
  );
}

function createUaRotator(initialPool) {
  var pool = Array.isArray(initialPool) && initialPool.length > 0 ? initialPool.slice() : TV_UA_ROTATION_POOL.slice();
  var index = 0;
  var rotations = 0;

  function currentEntry() {
    return pool[index % pool.length];
  }

  function getUserAgent(profile) {
    var p = String(profile || "auto").toLowerCase();
    if (p === "rotate") {
      return currentEntry().ua;
    }
    if (Object.prototype.hasOwnProperty.call(TV_UA_PROFILES, p)) {
      return TV_UA_PROFILES[p];
    }
    return TV_UA_PROFILES.auto;
  }

  function rotateNext() {
    index = (index + 1) % pool.length;
    rotations += 1;
    return currentEntry();
  }

  function status() {
    var cur = currentEntry();
    return {
      index: index,
      id: cur.id,
      ua: cur.ua,
      rotations: rotations,
      poolSize: pool.length
    };
  }

  return {
    getUserAgent: getUserAgent,
    rotateNext: rotateNext,
    currentEntry: currentEntry,
    status: status
  };
}

module.exports = {
  TV_UA_PROFILES: TV_UA_PROFILES,
  TV_UA_ROTATION_POOL: TV_UA_ROTATION_POOL,
  isUnsupportedDeviceResponse: isUnsupportedDeviceResponse,
  createUaRotator: createUaRotator,

  EXACT_CORS_HOSTS: EXACT_CORS_HOSTS,
  COOKIE_CORS_HOSTS: COOKIE_CORS_HOSTS,
  ACCOUNT_CORS_HOSTS: ACCOUNT_CORS_HOSTS,
  BEARER_AUTH_CORS_HOSTS: BEARER_AUTH_CORS_HOSTS,
  FORWARDED_HEADERS: FORWARDED_HEADERS,
  CLIENT_HINT_HEADERS: CLIENT_HINT_HEADERS,
  stripClientHintHeaders: stripClientHintHeaders,
  isTvOrNonDesktopUserAgent: isTvOrNonDesktopUserAgent,
  computeSecFetchSite: computeSecFetchSite,
  BASE_BLOCKED_HEADERS: BASE_BLOCKED_HEADERS,
  CORS_COOKIE_BLOCKED_HEADERS: CORS_COOKIE_BLOCKED_HEADERS,
  CORS_NO_COOKIE_BLOCKED_HEADERS: CORS_NO_COOKIE_BLOCKED_HEADERS,
  isPrivateHostname: isPrivateHostname,
  isAllowedCorsTarget: isAllowedCorsTarget,
  parseCorsTarget: parseCorsTarget,
  rewriteCorsRedirect: rewriteCorsRedirect,
  rewriteNonCorsRedirect: rewriteNonCorsRedirect,
  DEFAULT_EXPOSE_HEADERS: DEFAULT_EXPOSE_HEADERS,
  mergeExposeHeaders: mergeExposeHeaders,
  corsOriginFor: corsOriginFor,
  applyCors: applyCors,
  createCorsMiddleware: createCorsMiddleware,
  isAccountStatsPath: isAccountStatsPath,
  createAuthHeaderTracker: createAuthHeaderTracker,
  rewriteSetCookieHeader: rewriteSetCookieHeader
};
