// Runtime CORS shim for the local proxy.
//
// The proxy serves YouTube from http://localhost:<port> (or a custom proxy origin),
// so every fetch or XHR to another origin is cross-origin, and gstatic.com and
// youtube.com do not allow the proxy origin. The proxy's text rewrite only catches
// literal strings in the HTML and JS it serves. YouTube builds many URLs at runtime
// (for example "https://www.gstatic.com/youtube/img/icons/..."), so those reach the
// network directly and fail with a CORS error. This shim sends allowlisted requests
// through /cors-bypass/ on the same proxy, where the proxy adds the CORS headers.
//
// Host allowlists are sourced from shared/host-protocol.json so the client shim and
// service/proxy/authHeaders.js stay in lockstep. http and https targets are rewritten
// (http is sent as https), and only when the page is served from localhost, 127.0.0.1,
// or a marked non-YouTube proxy origin. Anything else is left alone.

import { exactCorsHosts, cookieCorsHosts } from "../../shared/host-protocol.json";

function buildHostMap(list) {
  var map = {};
  if (list && typeof list.length === "number") {
    for (var i = 0; i < list.length; i++) {
      map[String(list[i]).toLowerCase()] = true;
    }
  }
  return map;
}

var SHIM_HOSTS = buildHostMap(exactCorsHosts);

// Hosts whose requests carry the page's login cookies. The proxy gives them to these
// hosts only (see COOKIE_CORS_HOSTS in service/proxy/authHeaders.js). The cookies are
// the proxy's own origin cookies, so the rebuilt request has to be same-origin to send them.
var COOKIE_SHIM_HOSTS = buildHostMap(cookieCorsHosts);

var cachedAnchorDoc = null;
var cachedAnchorEl = null;

function getUrlParserAnchor(win) {
  var doc = win && win.document;
  if (!doc || typeof doc.createElement !== "function") return null;
  if (doc === cachedAnchorDoc && cachedAnchorEl) {
    return cachedAnchorEl;
  }
  cachedAnchorDoc = doc;
  cachedAnchorEl = doc.createElement("a");
  return cachedAnchorEl;
}

function isCookieShimUrl(url) {
  var m = /^https?:\/\/([^\/?#:]+)/i.exec(String(url || ""));
  if (!m) return false;
  return !!COOKIE_SHIM_HOSTS[String(m[1] || "").toLowerCase()];
}

function extractBypassTarget(rewrittenUrl, fallback) {
  var idx = String(rewrittenUrl || "").indexOf("/cors-bypass/");
  if (idx !== -1) {
    return String(rewrittenUrl).slice(idx + "/cors-bypass/".length);
  }
  return fallback;
}

function isShimHost(host) {
  var h = String(host || "").toLowerCase();
  if (SHIM_HOSTS[h]) return true;
  return h === "googlevideo.com" || h.slice(-16) === ".googlevideo.com";
}

function isYouTubeHost(hostname) {
  var h = String(hostname || "").toLowerCase();
  return h === "youtube.com" || h.slice(-12) === ".youtube.com";
}

function isProxyPage(win, loc) {
  if (!loc || !loc.hostname) return false;
  var host = String(loc.hostname).toLowerCase();
  if (host === "localhost" || host === "127.0.0.1") return true;
  if (isYouTubeHost(host)) return false;
  return !!(win && (win.__axotubeProxyOrigin || win.__axotubeServiceUrl));
}

function withSameOriginCredentials(init) {
  if (!init || typeof init !== "object") {
    return { credentials: "same-origin" };
  }
  if (init.credentials && init.credentials !== "omit") {
    return init;
  }
  var copy = {};
  for (var key in init) {
    if (Object.prototype.hasOwnProperty.call(init, key)) {
      copy[key] = init[key];
    }
  }
  copy.credentials = "same-origin";
  return copy;
}

// Returns the proxied URL for a request that needs it, or null to leave it as is.

function extractQueryParam(urlStr, paramName) {
  var s = String(urlStr || "");
  var qIdx = s.indexOf("?");
  if (qIdx === -1) return "";
  var query = s.slice(qIdx + 1);
  var hashIdx = query.indexOf("#");
  if (hashIdx !== -1) query = query.slice(0, hashIdx);
  var parts = query.split("&");
  var prefix = paramName + "=";
  for (var i = 0; i < parts.length; i++) {
    if (parts[i].indexOf(prefix) === 0) {
      return parts[i].slice(prefix.length);
    }
  }
  return "";
}

export function capturePoTokenFromUrl(win, rawUrl) {
  if (!win || !rawUrl) return "";
  var s = String(rawUrl);
  if (s.indexOf("pot=") === -1) return "";
  var pot = extractQueryParam(s, "pot");
  if (pot && pot.length >= 16) {
    try {
      win.__axotubeLastPoToken = pot;
    } catch (e) {}
    return pot;
  }
  return "";
}

export function attachPoTokenIfMissing(win, rawUrl) {
  if (!win || !rawUrl) return rawUrl;
  var s = String(rawUrl);
  capturePoTokenFromUrl(win, s);
  if (s.indexOf("/api/timedtext") === -1) return rawUrl;
  if (extractQueryParam(s, "pot")) return rawUrl;
  var savedPot = "";
  try {
    savedPot = typeof win.__axotubeLastPoToken === "string" ? win.__axotubeLastPoToken : "";
  } catch (e) {}
  if (!savedPot) return rawUrl;
  var hashIdx = s.indexOf("#");
  var base = hashIdx !== -1 ? s.slice(0, hashIdx) : s;
  var hash = hashIdx !== -1 ? s.slice(hashIdx) : "";
  var sep = base.indexOf("?") !== -1 ? "&" : "?";
  return base + sep + "pot=" + savedPot + hash;
}

export function rewriteForProxy(win, raw) {
  var loc = win && win.location;
  if (!isProxyPage(win, loc)) return null;
  var rawStr = String(raw);
  var abs;
  if (/^https?:\/\//i.test(rawStr)) {
    abs = rawStr;
  } else {
    var a = getUrlParserAnchor(win);
    if (!a) return null;
    a.href = rawStr;
    abs = String(a.href || "");
  }
  // http:// is upgraded here. Chrome does the same upgrade on its own (HSTS), so the
  // request would otherwise go straight to YouTube without the proxy.
  var m = /^https?:\/\/([^\/?#:]+)/i.exec(abs);
  if (!m || !isShimHost(m[1])) return null;
  if (/^http:\/\//i.test(abs)) abs = "https://" + abs.slice("http://".length).replace(/^([^\/?#]*?):80(?=[\/?#]|$)/, "$1");
  var origin = loc.origin || (loc.protocol + "//" + loc.host);
  return origin + "/cors-bypass/" + abs;
}

// Translates __LocalSecure-/__LocalHost- <-> __Secure-/__Host- on document.cookie
// when running on an HTTP proxy origin so JS-set Secure-prefixed cookies are stored
// by Chromium and read back under their original names. Complete no-op on HTTPS.
export function installCookiePrefixShim(win) {
  if (!win || win.__axotubeCookiePrefixShim) return false;
  var loc = win.location;
  if (!loc || loc.protocol !== "http:" || !isProxyPage(win, loc)) return false;

  var doc = win.document;
  if (!doc) return false;

  var target = null;
  var desc = null;
  var candidates = [];
  if (win.Document && win.Document.prototype) candidates.push(win.Document.prototype);
  if (win.HTMLDocument && win.HTMLDocument.prototype) candidates.push(win.HTMLDocument.prototype);
  candidates.push(doc);

  for (var ci = 0; ci < candidates.length; ci++) {
    try {
      var candDesc = Object.getOwnPropertyDescriptor(candidates[ci], "cookie");
      if (
        candDesc &&
        typeof candDesc.get === "function" &&
        typeof candDesc.set === "function" &&
        candDesc.configurable !== false
      ) {
        target = candidates[ci];
        desc = candDesc;
        break;
      }
    } catch (e) {}
  }

  if (!target || !desc) return false;

  var origGet = desc.get;
  var origSet = desc.set;

  try {
    Object.defineProperty(target, "cookie", {
      configurable: true,
      enumerable: desc.enumerable !== false,
      get: function () {
        var raw = "";
        try {
          raw = String(origGet.call(this) || "");
        } catch (e) {
          return "";
        }
        if (!raw) return raw;
        return raw
          .replace(/(^|;\s*)__LocalSecure-/g, "$1__Secure-")
          .replace(/(^|;\s*)__LocalHost-/g, "$1__Host-");
      },
      set: function (val) {
        var out = String(val || "");
        if (out) {
          out = out
            .replace(/^\s*__Secure-/i, "__LocalSecure-")
            .replace(/^\s*__Host-/i, "__LocalHost-")
            .replace(/;\s*Secure(?=\s*(?:;|$))/gi, "");
        }
        return origSet.call(this, out);
      },
    });
    win.__axotubeCookiePrefixShim = true;
    return true;
  } catch (e3) {
    return false;
  }
}

export function installCorsShim(win) {
  if (!win || win.__axotubeCorsShim) return;
  win.__axotubeCorsShim = true;
  installCookiePrefixShim(win);

  // A Request is rewritten when it is constructed, before any body is attached. A
  // body cannot be copied onto a new Request after the fact, so the fetch wrapper
  // below cannot safely rewrite a POST. Playback seeks are POSTs to googlevideo; a
  // POST left on its original URL goes straight out and fails CORS.
  var OrigRequest = win.Request;
  if (typeof OrigRequest === "function") {
    var ShimRequest = function (input, init) {
      var target = input;
      var nextInit = init;
      var isUrlLike =
        typeof input === "string" ||
        (!!input && typeof input === "object" && typeof input.href === "string");
      if (isUrlLike) {
        try {
          var origRawUrl = typeof input === "string" ? input : input.href;
          var rawUrl = attachPoTokenIfMissing(win, origRawUrl);
          if (rawUrl !== origRawUrl) target = rawUrl;
          var rewrittenUrl = rewriteForProxy(win, rawUrl);
          if (rewrittenUrl) {
            target = rewrittenUrl;
            // Chromium 47 defaults Request credentials to "omit". Ensure proxied
            // cookie-host requests carry the proxy session cookies.
            if (isCookieShimUrl(extractBypassTarget(rewrittenUrl, rawUrl))) {
              nextInit = withSameOriginCredentials(init);
            }
          }
        } catch (e) {
          // Fall back to the URL the page made.
        }
      }
      return arguments.length > 1 || nextInit !== init
        ? new OrigRequest(target, nextInit)
        : new OrigRequest(target);
    };
    // Shares the prototype so instanceof and the Request methods keep working.
    ShimRequest.prototype = OrigRequest.prototype;
    win.Request = ShimRequest;
  }

  if (typeof win.fetch === "function") {
    var origFetch = win.fetch;
    win.fetch = function (input, init) {
      if (
        typeof input === "string" &&
        input.indexOf("videoplayback") === -1 &&
        input.indexOf("/api/stats/") === -1 &&
        (input.indexOf("http://127.0.0.1:") === 0 ||
          input.indexOf("/cors-bypass/") === 0 ||
          input.indexOf("http://localhost:") === 0)
      ) {
        return origFetch.call(win, input, init);
      }
      try {
        var isRequest = !!input && typeof input === "object" && typeof input.url === "string";
        var isUrlObj =
          !isRequest && !!input && typeof input === "object" && typeof input.href === "string";
        var origUrl = isRequest ? input.url : isUrlObj ? input.href : input;
        var potUrl = attachPoTokenIfMissing(win, origUrl);
        if (!isRequest && potUrl !== origUrl) { origUrl = potUrl; input = potUrl; }
        var rewritten = rewriteForProxy(win, origUrl);
        if (rewritten) {
          var innerUrl = extractBypassTarget(rewritten, origUrl);
          if (!isRequest) {
            input = rewritten;
            // Chromium 47 fetch() defaults to credentials: "omit". Ensure proxied
            // YouTube cookie-host requests carry the proxy session cookies.
            if (isCookieShimUrl(innerUrl)) {
              init = withSameOriginCredentials(init);
            }
          } else if (input.method === "GET" || input.method === "HEAD") {
            // Rebuilds a GET or HEAD made outside the wrapped constructor. A
            // Request the page built through win.Request already has the proxied URL.
            // Dropping the credentials here dropped the watch-history reports' session.
            var rebuiltInit = {
              method: input.method,
              headers: input.headers,
              credentials: isCookieShimUrl(innerUrl) ? "same-origin" : "omit",
              mode: "cors",
            };
            if (input.signal !== undefined) rebuiltInit.signal = input.signal;
            if (input.keepalive !== undefined) rebuiltInit.keepalive = input.keepalive;
            if (input.cache !== undefined) rebuiltInit.cache = input.cache;
            if (input.redirect !== undefined) rebuiltInit.redirect = input.redirect;
            if (input.referrer !== undefined) rebuiltInit.referrer = input.referrer;
            if (input.integrity !== undefined) rebuiltInit.integrity = input.integrity;
            input = new win.Request(rewritten, rebuiltInit);
            if (init && typeof init === "object") {
              var wantCreds = isCookieShimUrl(innerUrl) ? "same-origin" : "omit";
              var needsInitCopy =
                (isCookieShimUrl(innerUrl) && init.credentials === "omit") ||
                (!isCookieShimUrl(innerUrl) && init.credentials !== undefined && init.credentials !== "omit");
              if (needsInitCopy) {
                var cleanInit = {};
                for (var ik in init) {
                  if (Object.prototype.hasOwnProperty.call(init, ik)) cleanInit[ik] = init[ik];
                }
                cleanInit.credentials = wantCreds;
                init = cleanInit;
              }
            }
          }
        }
      } catch (e) {
        // Fall back to the request as the page made it.
      }
      return origFetch.call(win, input, init);
    };
  }

  var XHR = win.XMLHttpRequest;
  if (XHR && XHR.prototype && typeof XHR.prototype.open === "function") {
    var origOpen = XHR.prototype.open;
    XHR.prototype.open = function (method, url) {
      var args = Array.prototype.slice.call(arguments);
      try {
        var potUrl = attachPoTokenIfMissing(win, url);
        if (potUrl && potUrl !== url) { url = potUrl; args[1] = potUrl; }
        var rewritten = rewriteForProxy(win, url);
        if (rewritten) args[1] = rewritten;
      } catch (e) {
        // Fall back to the original URL.
      }
      return origOpen.apply(this, args);
    };
  }

  var nav = win.navigator;
  if (nav && typeof nav.sendBeacon === "function") {
    var origBeacon = nav.sendBeacon;
    nav.sendBeacon = function (url) {
      var args = Array.prototype.slice.call(arguments);
      try {
        var rewritten = rewriteForProxy(win, url);
        if (rewritten) args[0] = rewritten;
      } catch (e) {
        // Fall back to the original URL.
      }
      return origBeacon.apply(this, args);
    };
  }

  try {
    var Img = win.HTMLImageElement;
    var imgProto = Img && Img.prototype;
    var srcDesc = imgProto && Object.getOwnPropertyDescriptor(imgProto, "src");
    if (srcDesc && typeof srcDesc.set === "function" && srcDesc.configurable !== false) {
      var origSrcSet = srcDesc.set;
      Object.defineProperty(imgProto, "src", {
        configurable: true,
        enumerable: srcDesc.enumerable !== false,
        get: srcDesc.get,
        set: function (val) {
          if (typeof val === "string" && val.indexOf("/api/") === -1 && val.indexOf("/ptracking") === -1) {
            return origSrcSet.call(this, val);
          }
          var target = val;
          try {
            var raw = String(val || "");
            if (raw.indexOf("/api/stats/") !== -1 || raw.indexOf("/ptracking") !== -1) {
              var rewritten = rewriteForProxy(win, raw);
              if (rewritten) {
                var idx = rewritten.indexOf("/cors-bypass/");
                var inner = idx !== -1 ? rewritten.slice(idx + "/cors-bypass/".length) : "";
                if (isCookieShimUrl(inner)) target = rewritten;
              }
            }
          } catch (e) {
            // Fall back to the original src.
          }
          return origSrcSet.call(this, target);
        },
      });
    }
  } catch (e) {
    // Ignore environments where HTMLImageElement.prototype.src cannot be redefined.
  }
}
