"use strict";
require("./node4-compat.js");

// axotube standalone content proxy (127.0.0.1:8081). Built into the standalone
// bundle together with service.js by service/rollup.config.mjs.
var httpRouter = require("./httpRouter.js");
var app = httpRouter();
var PORT = 8081;
var CONTROL_PORT = 8090;
var UPSTREAM_TIMEOUT_MS = 10000;
var LOUNGE_STREAM_TIMEOUT_MS = 65000;
var attestation = require("./proxy/attestation.js");
var BOTGUARD_HARD_TIMEOUT_MS = attestation.BOTGUARD_HARD_TIMEOUT_MS;
var GENERATE_IT_DIAG_MAX_BYTES = attestation.GENERATE_IT_DIAG_MAX_BYTES;
var isBotGuardOrAttestationRequest = attestation.isBotGuardOrAttestationRequest;
var isGenerateItPath = attestation.isGenerateItPath;
var getAttestationEndpointLabel = attestation.getAttestationEndpointLabel;
var formatGenerateItDiagnostic = attestation.formatGenerateItDiagnostic;
var rewriteCacheMod = require("./proxy/rewriteCache.js");
var createRewriteCache = rewriteCacheMod.createRewriteCache;
var bundleCacheMod = require("./proxy/bundleCache.js");
var createBundleDiskCache = bundleCacheMod.createBundleDiskCache;
var timedtextGuardMod = require("./proxy/timedtextGuard.js");
var isTimedtextTarget = timedtextGuardMod.isTimedtextTarget;
var createTimedtextGuard = timedtextGuardMod.createTimedtextGuard;

var fetch = require("./httpClient.js");
var crypto = require("crypto");
var http = require("http");
var https = require("https");
var zlib = require("zlib");
var URL = require("url");
var path = require("path");
var fs = require("fs");
var os = require("os");

var httpUtils = require("./shared/httpUtils.cjs");
var toBuffer = httpUtils.toBuffer;
var legacyTlsProxyLib = require("./shared/legacyTlsProxy.cjs");



var legacyTlsProxyHelper = null;
function getLegacyTlsProxyHelper(forceCreate) {
  var cfg = readProxyConfigSnapshot();
  if (!forceCreate && (!cfg || cfg.enableLegacyTlsProxy !== true)) return null;
  if (!legacyTlsProxyHelper) {
    legacyTlsProxyHelper = legacyTlsProxyLib.createLegacyTlsProxyHelper({
      enabled: !!(cfg && cfg.enableLegacyTlsProxy === true),
      lookup: proxyDnsLookup
    });
  }
  return legacyTlsProxyHelper;
}

function getDnsStatus() {
  if (fetch && typeof fetch.getDnsStatus === "function") {
    return fetch.getDnsStatus();
  }
  return {
    degraded: false,
    reason: null,
    fallbackActive: false,
    fallbackServer: null,
    lastFailureAt: null,
    failureCount: 0
  };
}

function proxyDnsLookup(hostname, options, callback) {
  var opts = typeof options === "function" ? {} : (options || {});
  var cb = typeof options === "function" ? options : callback;
  var cfg = readProxyConfigSnapshot();
  if (fetch && typeof fetch.setDohFallbackEnabled === "function") {
    fetch.setDohFallbackEnabled(!(cfg && cfg.enableDohFallback === false));
  }
  fetch.cachedDnsLookup(hostname, opts, cb);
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

var upstreamHttpsAgent = new https.Agent(buildAgentOptions({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 24,
  lookup: proxyDnsLookup
}));
var upstreamHttpAgent = new http.Agent(buildAgentOptions({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 24,
  lookup: proxyDnsLookup
}));

// Dedicated separate socket pool for thumbnail/image/static asset hosts so slow
// thumbnail fetches can never starve YouTube API or videoplayback sockets.
var assetSocketPools = legacyTlsProxyLib.createAssetSocketPools(buildAgentOptions({
  maxSockets: legacyTlsProxyLib.DEFAULT_ASSET_MAX_SOCKETS,
  keepAlive: true,
  keepAliveMsecs: 15000,
  lookup: proxyDnsLookup
}));
var assetHttpsAgent = assetSocketPools.assetHttpsAgent;
var assetHttpAgent = assetSocketPools.assetHttpAgent;

function selectUpstreamAgent(parsedTarget, req) {
  var helper = getLegacyTlsProxyHelper(false);
  if (helper) {
    if (req) helper.shouldAutoProxyAsset(req, parsedTarget);
    return helper.selectAgent(parsedTarget, upstreamHttpAgent, upstreamHttpsAgent);
  }
  if (req && legacyTlsProxyLib.isLegacyTizenUserAgent(req.headers && req.headers["user-agent"])) {
    var legacyHelper = getLegacyTlsProxyHelper(true);
    if (legacyHelper) {
      legacyHelper.shouldAutoProxyAsset(req, parsedTarget);
      return legacyHelper.selectAgent(parsedTarget, upstreamHttpAgent, upstreamHttpsAgent);
    }
  }
  return assetSocketPools.selectAgent(parsedTarget, upstreamHttpAgent, upstreamHttpsAgent);
}

var bundleUpdates = require("./bundleUpdates.cjs");
var diagnostics = require("./diagnostics.js");
var certGuard = require("./shared/certGuard.cjs");
var authRoutes = require("./routes/auth.js");
var heatmapRoutes = require("./routes/heatmap.js");
var timedtextFallback = require("./proxy/timedtextFallback.js");
var cachedDiagnosticsPage = null;
function getDiagnosticsPage() {
  if (cachedDiagnosticsPage === null) {
    cachedDiagnosticsPage = require("./diagnosticsPage.js").diagnosticsPage;
  }
  return cachedDiagnosticsPage;
}
var authHeaders = require("./proxy/authHeaders.js");
var rewrite = require("./proxy/rewrite.js");
var bundleServe = require("./proxy/bundleServe.js");
var adStrip = require("./proxy/adStrip.js");
var umpProtection = require("./proxy/umpProtection.js");
var updateRoutes = require("./routes/updates.js");
var diagnosticsRoutes = require("./routes/diagnostics.js");

var GZIP_MIN_BYTES = 1024;
var REWRITE_CACHE_MAX_ENTRIES = 24;
var REWRITE_CACHE_MAX_BYTES = 12 * 1024 * 1024;
var NOOP_SW_JS =
  "self.addEventListener('install',function(){self.skipWaiting();});" +
  "self.addEventListener('activate',function(e){e.waitUntil(self.registration.unregister());});";

var PASSTHROUGH_SKIP_HEADERS = {
  "transfer-encoding": true,
  "content-security-policy": true,
  "alt-svc": true,
  "access-control-allow-origin": true,
  connection: true,
  "keep-alive": true,
  "cross-origin-opener-policy": true,
  "cross-origin-embedder-policy": true,
  "cross-origin-resource-policy": true,
  "report-to": true,
  nel: true
};

var REWRITE_SKIP_HEADERS = {
  "transfer-encoding": true,
  "content-security-policy": true,
  "alt-svc": true,
  "access-control-allow-origin": true,
  connection: true,
  "keep-alive": true,
  "cross-origin-opener-policy": true,
  "cross-origin-embedder-policy": true,
  "cross-origin-resource-policy": true,
  "report-to": true,
  nel: true,
  "content-encoding": true,
  "content-length": true
};

function isLoopbackClient(req) {
  var addr = "";
  if (req && req.socket && req.socket.remoteAddress) {
    addr = String(req.socket.remoteAddress);
  } else if (req && req.connection && req.connection.remoteAddress) {
    addr = String(req.connection.remoteAddress);
  } else if (req && typeof req.ip === "string") {
    addr = req.ip;
  }
  addr = addr.trim().toLowerCase();
  if (!addr) return false;
  if (addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1") return true;
  if (addr.indexOf("127.") === 0) return true;
  return false;
}

function isImmutableBundleUrl(urlStr) {
  var raw = String(urlStr || "");
  var pathname = stripQueryString(raw).toLowerCase();
  if (/\/s\/_\/kabuki\/_\/(?:js|ss)\//i.test(pathname)) {
    return true;
  }
  if (!/\/s\/(?:tv|player)\/(?:html5\/)?[0-9a-f]{6,}\//i.test(pathname)) {
    return false;
  }
  return /\.(?:js|mjs|css)$/.test(pathname);
}

function ensurePrettyPrintFalse(parsedTarget, method) {
  if (!parsedTarget || String(method || "").toUpperCase() !== "POST") return parsedTarget;
  var pathname = String(parsedTarget.pathname || "");
  if (pathname.indexOf("/youtubei/v1/") !== 0) return parsedTarget;
  var search = String(parsedTarget.search || "");
  if (/[?&]prettyPrint=/i.test(search)) return parsedTarget;
  var sep = search ? "&" : "?";
  var nextSearch = search + sep + "prettyPrint=false";
  var updated = {};
  var keys = Object.keys(parsedTarget);
  for (var i = 0; i < keys.length; i++) updated[keys[i]] = parsedTarget[keys[i]];
  updated.search = nextSearch;
  updated.path = pathname + nextSearch;
  return updated;
}

function isAdTrackingEndpoint(parsedTarget) {
  if (!parsedTarget) return false;
  var p = stripQueryString(parsedTarget.pathname || "").toLowerCase();
  // Never block watch-history, playback progress, or attestation reporting (/api/stats/atr).
  if (
    p.indexOf("/api/stats/playback") === 0 ||
    p.indexOf("/api/stats/watchtime") === 0 ||
    p === "/api/stats/atr" ||
    p.indexOf("/api/stats/atr/") === 0 ||
    p === "/ptracking" ||
    p.indexOf("/ptracking/") === 0
  ) {
    return false;
  }
  return (
    p.indexOf("/pagead/") === 0 ||
    p === "/pcs/activeview" ||
    p.indexOf("/pcs/activeview/") === 0 ||
    p === "/api/stats/qoe" ||
    p.indexOf("/api/stats/qoe/") === 0
  );
}

function stripQueryString(reqUrl) {
  var raw = String(reqUrl || "");
  var qIdx = raw.indexOf("?");
  return qIdx !== -1 ? raw.substring(0, qIdx) : raw;
}

function isHtmlShellPath(reqUrl) {
  var pathname = stripQueryString(reqUrl);
  return (
    pathname === "/tv" ||
    pathname === "/tv/" ||
    pathname === "/tv/splash" ||
    pathname === "/tv/splash/"
  );
}

function isServiceWorkerPath(reqUrl) {
  var pathname = stripQueryString(reqUrl);
  return pathname === "/tv/sw.js" || pathname === "/sw.js";
}

var rewriteCache = createRewriteCache(REWRITE_CACHE_MAX_ENTRIES, REWRITE_CACHE_MAX_BYTES);
var timedtextGuard = createTimedtextGuard();

function readRawBuffer(stream) {
  return new Promise(function (resolve, reject) {
    if (!stream) {
      resolve(Buffer.alloc ? Buffer.alloc(0) : new Buffer(0));
      return;
    }
    var chunks = [];
    stream.on("data", function (c) {
      chunks.push(Buffer.isBuffer(c) ? c : toBuffer(c));
    });
    stream.on("end", function () {
      resolve(Buffer.concat(chunks));
    });
    stream.on("error", reject);
  });
}

function isCacheableStaticAsset(targetUrl, contentType, response) {
  if (!response || response.status !== 200) return false;
  var ct = String(contentType || "").toLowerCase();
  if (ct.indexOf("javascript") === -1 && ct.indexOf("text/css") === -1) return false;
  var urlStr = String(targetUrl || "");
  if (urlStr.indexOf("/s/tv/") !== -1 || urlStr.indexOf("/s/player/") !== -1) return true;
  var etag = response.headers.get("etag");
  var lastMod = response.headers.get("last-modified");
  if (etag || lastMod) return true;
  var cc = String(response.headers.get("cache-control") || "").toLowerCase();
  if (cc && cc.indexOf("no-store") === -1 && cc.indexOf("private") === -1) return true;
  return false;
}

function appendVaryAcceptEncoding(res) {
  var existing = res.getHeader ? res.getHeader("Vary") : null;
  if (!existing) {
    res.setHeader("Vary", "Accept-Encoding");
    return;
  }
  var val = Array.isArray(existing) ? existing.join(", ") : String(existing);
  if (val.toLowerCase().indexOf("accept-encoding") === -1) {
    res.setHeader("Vary", val + ", Accept-Encoding");
  }
}

function sendBufferResponse(res, buf, isGzipped) {
  if (res.finished) return;
  if (isGzipped) {
    res.setHeader("Content-Encoding", "gzip");
    appendVaryAcceptEncoding(res);
  }
  res.setHeader("Content-Length", buf.length);
  res.end(buf);
}

var DATA_DIR = global.axotubeDataDir || __dirname;
var SHIPPED_DIR = global.axotubeShippedDir || __dirname;
var BUNDLED_DIR = (function () {
  var candidates = [
    path.join(SHIPPED_DIR, "..", "..", "userscript"),
    path.join(SHIPPED_DIR, "..", "standalone", "userscript"),
    path.join(DATA_DIR, "..", "..", "userscript"),
    path.join(DATA_DIR, "..", "standalone", "userscript"),
    path.join(__dirname, "..", "..", "userscript"),
    path.join(__dirname, "..", "standalone", "userscript")
  ];
  for (var i = 0; i < candidates.length; i++) {
    if (fs.existsSync(path.join(candidates[i], "userScript.js"))) return candidates[i];
  }
  return candidates[0];
})();

var mkdirp = require("./shared/fsUtils.cjs").mkdirp;

var BUNDLE_CACHE_DIR = (function () {
  var preferred = path.join(DATA_DIR, "bundle-cache");
  try {
    mkdirp(preferred);
    fs.accessSync(preferred, ((fs["constants"] && typeof fs["constants"].W_OK === "number") ? fs["constants"].W_OK : fs.W_OK)); // fs.constants is missing on Node 4
    return preferred;
  } catch (e) {
    return path.join(os.tmpdir(), "axotube-bundle-cache");
  }
})();

var BUNDLE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
var FIRST_CHECK_WAIT_MS = 4000;
var bundleUpdater = bundleUpdates.createBundleUpdater({
  bundledDir: BUNDLED_DIR,
  cacheDir: BUNDLE_CACHE_DIR,
  packageName: bundleUpdates.DEFAULT_PACKAGE,
  fetchText: function (url) {
    var agent = String(url || "").indexOf("http://") === 0 ? upstreamHttpAgent : upstreamHttpsAgent;
    return fetch(url, { timeout: 8000, agent: agent }).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
      return res.text();
    });
  },
  log: function (msg) { console.log("[AxoTube:bundles] " + msg); }
});

var ytBundleDiskCache = createBundleDiskCache({
  cacheDir: path.join(DATA_DIR, "yt-bundle-cache"),
  maxEntries: 24,
  maxBytes: 16 * 1024 * 1024,
  maxEntryBytes: 6 * 1024 * 1024
});

var authTracker = authHeaders.createAuthHeaderTracker();
var PROXY_SESSION_TOKEN = crypto.randomBytes(16).toString("hex");
function getSessionToken() {
  return PROXY_SESSION_TOKEN;
}
function validateSessionToken(req, options) {
  return httpRouter.validateSessionToken(req, PROXY_SESSION_TOKEN, options);
}
function resolveProxyOrigin(options, callback) {
  var opts = typeof options === "function" ? {} : (options || {});
  var cb = typeof options === "function" ? options : callback;
  var merged = {};
  var keys = Object.keys(opts);
  for (var i = 0; i < keys.length; i++) merged[keys[i]] = opts[keys[i]];
  if (merged.port === undefined) merged.port = PORT;
  return httpUtils.resolveProxyOrigin(merged, cb);
}
// Lazy on-demand host TLS certificate manager: zero blocking RSA work before .listen().
var hostCertManager = certGuard.createLazyHostCertManager({
  caDir: path.join(DATA_DIR, "certs")
});
var uaRotator = authHeaders.createUaRotator();
var timedtextTranslator = timedtextFallback.createTimedtextTranslator({
  fetch: fetch,
  agent: upstreamHttpsAgent
});

var cachedProxyConfig = {
  ts: 0,
  enableAdBlock: true,
  userAgentProfile: "auto",
  enableDohFallback: true,
  dohTimeoutMs: 3000,
  enableLegacyTlsProxy: false,
  enableDebugLogs: false,
  logCategories: null
};
var proxyConfigPath = null;
var proxyConfigRefreshInFlight = false;
function applyParsedProxyConfig(parsed) {
  var cfg = (parsed && parsed.config) || parsed || {};
  cachedProxyConfig.enableAdBlock = cfg.enableAdBlock !== false;
  cachedProxyConfig.userAgentProfile = typeof cfg.userAgentProfile === "string" ? cfg.userAgentProfile : "auto";
  cachedProxyConfig.enableDohFallback = cfg.enableDohFallback !== false;
  var rawDohMs = Number(cfg.dohTimeoutMs);
  cachedProxyConfig.dohTimeoutMs = isFinite(rawDohMs) && rawDohMs >= 500 && rawDohMs <= 10000 ? rawDohMs : 3000;
  cachedProxyConfig.enableLegacyTlsProxy = cfg.enableLegacyTlsProxy === true;
  cachedProxyConfig.enableDebugLogs = cfg.enableDebugLogs === true;
  cachedProxyConfig.logCategories = Array.isArray(cfg.logCategories) ? cfg.logCategories : null;
}
function findProxyConfigPath() {
  var candidates = [
    path.join(DATA_DIR, "axotube-config-store.json"),
    path.join(__dirname, "axotube-config-store.json"),
    path.join(os.tmpdir(), "axotube-config-store.json")
  ];
  for (var i = 0; i < candidates.length; i++) {
    try {
      if (fs.existsSync(candidates[i])) return candidates[i];
    } catch (e) {}
  }
  return null;
}
function readProxyConfigSnapshot() {
  var now = Date.now();
  var isCold = cachedProxyConfig.ts === 0;
  if (!isCold && now - cachedProxyConfig.ts < 2000) return cachedProxyConfig;
  cachedProxyConfig.ts = now;
  if (isCold) {
    proxyConfigPath = findProxyConfigPath();
    if (proxyConfigPath) {
      try {
        applyParsedProxyConfig(JSON.parse(fs.readFileSync(proxyConfigPath, "utf8")));
      } catch (e) {}
    }
    return cachedProxyConfig;
  }
  if (proxyConfigRefreshInFlight) return cachedProxyConfig;
  if (!proxyConfigPath) {
    proxyConfigPath = findProxyConfigPath();
    if (!proxyConfigPath) return cachedProxyConfig;
  }
  proxyConfigRefreshInFlight = true;
  fs.readFile(proxyConfigPath, "utf8", function (err, raw) {
    proxyConfigRefreshInFlight = false;
    if (err) {
      proxyConfigPath = null;
      return;
    }
    try {
      applyParsedProxyConfig(JSON.parse(raw));
    } catch (e) {}
  });
  return cachedProxyConfig;
}

// The categories are those of "What to log" (logCategories in settings/system.json).
// All count as on until the page has stored its settings.
function isProxyDebugEnabled(category) {
  if (global.axotubeDebugLogs === true || process.env.AXOTUBE_DEBUG === "1") return true;
  var cfg = readProxyConfigSnapshot();
  return cfg.enableDebugLogs === true && (!cfg.logCategories || cfg.logCategories.indexOf(category) !== -1);
}

function isAdBlockEnabled() {
  return readProxyConfigSnapshot().enableAdBlock !== false;
}

function isBrowseJsonPath(reqUrl) {
  var p = stripQueryString(reqUrl);
  return p.indexOf("/youtubei/v1/browse") === 0;
}

function tryTimedtextTranslateFallback(req, res, targetUrl, timedtextKey, fetchOptions) {
  var tlang = timedtextFallback.getTlangFromUrl(targetUrl);
  if (!tlang) return Promise.resolve(false);
  var baseUrl = timedtextFallback.stripTlangFromUrl(targetUrl);
  if (!baseUrl || baseUrl === targetUrl) return Promise.resolve(false);
  var baseKey = timedtextGuard.buildCacheKey(baseUrl);
  var cachedBase = baseKey ? timedtextGuard.getCached(baseKey) : null;

  function decodeCachedBody(buf, encoding) {
    var enc = String(encoding || "").toLowerCase().trim();
    if (!enc || enc === "identity") {
      return Promise.resolve(buf.toString("utf8"));
    }
    return new Promise(function (resolve, reject) {
      if (enc === "gzip" || enc === "x-gzip") {
        zlib.gunzip(buf, function (err, out) {
          if (err) reject(err);
          else resolve(out.toString("utf8"));
        });
        return;
      }
      if (enc === "deflate") {
        zlib.inflate(buf, function (err, out) {
          if (!err) {
            resolve(out.toString("utf8"));
            return;
          }
          zlib.inflateRaw(buf, function (rawErr, rawOut) {
            if (rawErr) reject(rawErr);
            else resolve(rawOut.toString("utf8"));
          });
        });
        return;
      }
      resolve(buf.toString("utf8"));
    });
  }

  var basePromise;
  if (cachedBase && cachedBase.body) {
    basePromise = decodeCachedBody(cachedBase.body, cachedBase.contentEncoding).then(function (decodedText) {
      return {
        text: decodedText,
        contentType: cachedBase.contentType || "text/xml; charset=utf-8"
      };
    });
  } else {
    basePromise = fetchUpstream(baseUrl, fetchOptions, 0).then(function (baseRes) {
      if (!baseRes || baseRes.status !== 200) {
        throw new Error("Base timedtext HTTP " + (baseRes ? baseRes.status : "error"));
      }
      var baseCt = baseRes.headers.get("content-type") || "text/xml; charset=utf-8";
      return readDecompressedText(baseRes).then(function (baseText) {
        if (baseKey && baseText) {
          timedtextGuard.setCached(baseKey, {
            body: toBuffer(baseText),
            contentType: baseCt,
            contentEncoding: ""
          });
        }
        return { text: baseText, contentType: baseCt };
      });
    });
  }

  return basePromise
    .then(function (baseData) {
      return timedtextTranslator.translateTimedtextPayload(baseData.text, baseData.contentType, tlang).then(function (translatedText) {
        var outBuf = toBuffer(translatedText);
        if (timedtextKey && outBuf.length > 0) {
          timedtextGuard.setCached(timedtextKey, {
            body: outBuf,
            contentType: baseData.contentType,
            contentEncoding: ""
          });
        }
        if (!res.finished) {
          res.status(200);
          res.setHeader("Content-Type", baseData.contentType);
          res.setHeader("X-AxoTube-Timedtext-Fallback", "translate");
          authHeaders.applyCors(req, res);
          sendBufferResponse(res, outBuf, false);
        }
        return true;
      });
    })
    .catch(function () {
      return false;
    });
}

// One retry for a request that died on a reused keep-alive socket.
function fetchUpstream(url, options, retriesLeft) {
  return fetch(url, options).catch(function (err) {
    var stale = err && (
      err.code === "ECONNRESET" ||
      err.code === "EPIPE" ||
      err.code === "ECONNABORTED" ||
      /socket hang up/i.test(String(err.message || ""))
    );
    var replayable = !options.body || Buffer.isBuffer(options.body);
    if (stale && retriesLeft > 0 && replayable) return fetchUpstream(url, options, retriesLeft - 1);
    throw err;
  });
}

// Determines whether an upstream response requires buffering and text rewriting.
// Images, video/audio chunks, fonts, binary blobs, redirects, and empty responses
// are streamed directly (proxyRes.pipe(res)) with zero in-memory buffering.
function isLoungeBindRequest(targetUrl) {
  return !!(targetUrl && String(targetUrl).indexOf("/api/lounge/bc/bind") !== -1);
}

function shouldRewriteResponse(contentType, statusCode, method, targetUrl) {
  var m = String(method || "GET").toUpperCase();
  if (m === "HEAD" || statusCode === 204 || statusCode === 304) return false;
  if (typeof statusCode === "number" && statusCode >= 300 && statusCode < 400) return false;
  if (targetUrl && String(targetUrl).indexOf("/api/timedtext") !== -1) return false;
  if (isLoungeBindRequest(targetUrl)) return false;
  var ct = String(contentType || "").toLowerCase();
  if (!ct) return false;
  return (
    ct.indexOf("text/html") !== -1 ||
    ct.indexOf("application/json") !== -1 ||
    ct.indexOf("javascript") !== -1 ||
    ct.indexOf("text/css") !== -1
  );
}

function readDecompressedText(response, onStream) {
  var encoding = response.headers && typeof response.headers.get === "function"
    ? response.headers.get("content-encoding")
    : "";
  if (response.body && response.rawIncoming && typeof fetch.decompressStream === "function") {
    var stream = fetch.decompressStream(response.body, encoding);
    if (typeof onStream === "function") onStream(stream);
    return new Promise(function (resolve, reject) {
      var chunks = [];
      stream.on("data", function (c) { chunks.push(c); });
      stream.on("end", function () { resolve(Buffer.concat(chunks).toString("utf8")); });
      stream.on("error", reject);
    });
  }
  if (typeof response.text === "function") {
    return response.text();
  }
  return new Promise(function (resolve, reject) {
    if (!response.body) {
      resolve("");
      return;
    }
    var chunks = [];
    response.body.on("data", function (c) { chunks.push(c); });
    response.body.on("end", function () { resolve(Buffer.concat(chunks).toString("utf8")); });
    response.body.on("error", reject);
  });
}

function logSuspiciousMedia(req, targetUrl, response) {
  var status = response.status;
  var rawLength = response.headers.get("content-length");
  var length = rawLength === null ? NaN : Number(rawLength);
  var isMedia = /\/videoplayback/.test(targetUrl);
  if (status >= 400 || (isMedia && req.headers.range && length > 0 && length < 4096)) {
    var parsed = URL.parse(targetUrl);
    var line = status + " " + parsed.pathname + " range=" + (req.headers.range || "-") +
      " length=" + (isNaN(length) ? "?" : length);
    console.warn("[AxoTube:proxy] " + line);
    diagnostics.record("warn", "media " + line);
  }
}

app.use(authHeaders.createCorsMiddleware());
app.use(function dnsFallbackHeaderMiddleware(_req, res, next) {
  var dnsStatus = getDnsStatus();
  if (dnsStatus && dnsStatus.degraded && !res.headersSent) {
    res.setHeader("X-AxoTube-Dns-Fallback", "1");
  }
  next();
});
app.use(httpRouter.createSessionAuthMiddleware({ getToken: getSessionToken }));

var SERVICE_VERSION = (function () {
  if (typeof global.axotubeServiceVersion === "string" && global.axotubeServiceVersion) {
    return global.axotubeServiceVersion;
  }
  var files = [
    path.join(SHIPPED_DIR, "version.json"),
    path.join(DATA_DIR, "version.json"),
    path.join(__dirname, "version.json")
  ];
  for (var i = 0; i < files.length; i++) {
    try {
      var v = JSON.parse(fs.readFileSync(files[i], "utf8")).version;
      if (v) return v;
    } catch (e) {
      // Try the next location.
    }
  }
  return "unknown";
})();
diagnostics.setServiceVersion(SERVICE_VERSION);
diagnostics.setBundle(bundleUpdater.status());

function handleHealthRequest(req, res) {
  var payload = {
    ok: true,
    version: SERVICE_VERSION,
    lanIp: httpUtils.getPrimaryLanIpv4(),
    clock: certGuard.getClockDiagnostics(),
    dns: getDnsStatus()
  };
  if (req.axotubeProxyAuth && (req.axotubeProxyAuth.loopback || req.axotubeProxyAuth.handshake)) {
    payload.token = PROXY_SESSION_TOKEN;
  }
  res.status(200).json(payload);
}

app.get("/axotube/health", handleHealthRequest);
app.get("/health", handleHealthRequest);
app.get("/api/health", handleHealthRequest);

app.get("/api/session-info", function (req, res) {
  var auth = req.axotubeProxyAuth || {};
  var payload = {
    ok: true,
    authenticated: !!auth.authenticated,
    loopback: !!auth.loopback,
    lanIp: httpUtils.getPrimaryLanIpv4(),
    port: PORT,
    controlPort: resolveControlPort()
  };
  if (auth.loopback || auth.authenticated) {
    payload.token = PROXY_SESSION_TOKEN;
  }
  res.status(200).json(payload);
});

function bundleText(name) {
  return fs.readFileSync(bundleUpdater.filePath(name), "utf8");
}

// Starts YouTube under the debugger when the TV allows it (service/cdp/launcher.js).
var launcher = require("./cdp/launcher.js").mountRoutes(app, bundleText);
function bundlesChanged() {
  if (typeof bundleServe.clearGzipCache === "function") {
    bundleServe.clearGzipCache();
  }
  if (typeof bundleServe.clearExistsCache === "function") {
    bundleServe.clearExistsCache();
  }
  try {
    launcher.refreshScripts();
  } catch (err) {
    console.error("[AxoTube:launch] refresh failed: " + err.message);
  }
}

bundleServe.mountBundleRoutes(app, bundleUpdater, {
  chunkDirs: [
    path.join(BUNDLED_DIR, "chunks"),
    path.join(SHIPPED_DIR, "..", "..", "userscript", "chunks"),
    path.join(__dirname, "..", "dist", "chunks")
  ]
});
updateRoutes.mountUpdateRoutes(app, {
  bundleUpdater: bundleUpdater,
  diagnostics: diagnostics,
  onBundlesChanged: bundlesChanged
});
diagnosticsRoutes.mountProxyDiagnosticsRoutes(app, {
  diagnostics: diagnostics,
  bundleUpdater: bundleUpdater,
  getDiagnosticsPage: getDiagnosticsPage,
  getServiceUpdateStatus: updateRoutes.getServiceUpdateStatus,
  getDnsStatus: getDnsStatus,
  storeDir: DATA_DIR
});
heatmapRoutes.mountHeatmapRoutes(app, {
  fetch: fetch,
  httpsAgent: upstreamHttpsAgent
});

function notify(text) {
  if (typeof global.axotubeNotify === "function") global.axotubeNotify(text);
}

var CHECK_RETRY_DELAYS_MS = [30 * 1000, 2 * 60 * 1000, 10 * 60 * 1000];
var proxyStopped = false;
var bundleRetryTimer = null;
var bundleCheckTimer = null;

function clearProxyTimers() {
  if (bundleRetryTimer !== null) {
    clearTimeout(bundleRetryTimer);
    bundleRetryTimer = null;
  }
  if (bundleCheckTimer !== null) {
    clearInterval(bundleCheckTimer);
    bundleCheckTimer = null;
  }
}

function checkWithRetry(attempt) {
  if (proxyStopped) return Promise.resolve();
  return bundleUpdater.check().then(function () {
    if (proxyStopped) return;
    bundlesChanged();
    if (!bundleUpdater.status().error) return;
    if (attempt < CHECK_RETRY_DELAYS_MS.length) {
      if (bundleRetryTimer !== null) {
        clearTimeout(bundleRetryTimer);
        bundleRetryTimer = null;
      }
      bundleRetryTimer = setTimeout(function () {
        bundleRetryTimer = null;
        if (!proxyStopped) checkWithRetry(attempt + 1);
      }, CHECK_RETRY_DELAYS_MS[attempt]);
      if (bundleRetryTimer && typeof bundleRetryTimer.unref === "function") {
        bundleRetryTimer.unref();
      }
    } else {
      notify("Could not check for AxoTube updates. Restart the app to try again.");
    }
  });
}

function hasLocalBundlesOnDisk() {
  try {
    var mainPath = bundleUpdater.filePath("userScript.js");
    var earlyPath = bundleUpdater.filePath("early.js");
    return !!(mainPath && fs.existsSync(mainPath) && earlyPath && fs.existsSync(earlyPath));
  } catch (e) {
    return false;
  }
}

var localBundlesReady = hasLocalBundlesOnDisk();
var firstBundleCheck = Promise.resolve();
var firstBundleCheckDone = localBundlesReady;
function startDeferredBundleChecks() {
  if (proxyStopped) return;
  firstBundleCheck = checkWithRetry(0);
  firstBundleCheck.then(function () { firstBundleCheckDone = true; });
  bundleCheckTimer = setInterval(function () {
    if (proxyStopped) return;
    bundleUpdater.check().then(bundlesChanged);
  }, BUNDLE_CHECK_INTERVAL_MS);
  if (bundleCheckTimer && typeof bundleCheckTimer.unref === "function") {
    bundleCheckTimer.unref();
  }
}

// Never stall /tv cold boot on remote npm checks when local bundles are already on disk.
app.use(function (req, res, next) {
  if (
    firstBundleCheckDone ||
    localBundlesReady ||
    !isHtmlShellPath(req.url)
  ) {
    return next();
  }
  if (hasLocalBundlesOnDisk()) {
    localBundlesReady = true;
    return next();
  }
  var capTimer = null;
  var cap = new Promise(function (resolve) {
    capTimer = setTimeout(resolve, FIRST_CHECK_WAIT_MS);
    if (capTimer && typeof capTimer.unref === "function") capTimer.unref();
  });
  Promise.race([firstBundleCheck, cap]).then(function () {
    if (capTimer !== null) clearTimeout(capTimer);
    next();
  });
});

var MAX_REQUEST_BODY_BYTES = 16 * 1024 * 1024;
app.use(function (req, res, next) {
  if (["POST", "PUT", "PATCH"].indexOf(req.method) === -1) return next();
  var chunks = [];
  var size = 0;
  var failed = false;
  req.on("data", function (chunk) {
    if (failed) return;
    size += chunk.length;
    if (size > MAX_REQUEST_BODY_BYTES) {
      failed = true;
      chunks = [];
      if (!res.headersSent) res.status(413).send("Request body too large");
      req.resume();
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", function () {
    if (failed) return;
    req.rawBody = Buffer.concat(chunks);
    next();
  });
  req.on("error", function () {
    if (!res.headersSent) res.status(400).send("Bad request body");
  });
});

function isSafeModeRequested(reqUrl) {
  if (global.axotubeSafeMode) return true;
  if (typeof global.axotubeHasSafeModeQuery === "function") {
    return global.axotubeHasSafeModeQuery(reqUrl);
  }
  return /[?&]axotube_safe_mode=(?:1|true)(?:&|$)/i.test(String(reqUrl || ""));
}

function resolveRequestOrigin(req) {
  var host = req && req.headers && typeof req.headers.host === "string" ? req.headers.host.trim() : "";
  if (host && /^[a-zA-Z0-9.\-:\[\]]+$/.test(host)) {
    return "http://" + host;
  }
  return "http://localhost:" + PORT;
}

app.get("/.well-known/appspecific/*", function (_req, res) {
  res.status(204).end();
});

function resolveControlPort(portOverride) {
  var candidates = [
    portOverride,
    global.axotubeControlPort,
    global.axotubeWebConfigPort,
    process.env.AXOTUBE_CONTROL_PORT,
    process.env.AXOTUBE_WEB_CONFIG_PORT
  ];
  for (var i = 0; i < candidates.length; i++) {
    var p = Number(candidates[i]);
    if (isFinite(p) && p > 0 && p <= 65535) return Math.floor(p);
  }
  return CONTROL_PORT;
}

function resolveConfigRedirectUrl(req, portOverride) {
  var rawHost = req && req.headers && typeof req.headers.host === "string" ? req.headers.host.trim() : "";
  var hostname = "";
  if (rawHost && /^[a-zA-Z0-9.\-:\[\]]+$/.test(rawHost)) {
    if (rawHost.charAt(0) === "[") {
      var closeBracket = rawHost.indexOf("]");
      if (closeBracket > 1) {
        hostname = rawHost.substring(0, closeBracket + 1);
      }
    } else {
      var colonIdx = rawHost.indexOf(":");
      hostname = colonIdx !== -1 ? rawHost.substring(0, colonIdx) : rawHost;
    }
  }
  if (!hostname) hostname = "127.0.0.1";
  return "http://" + hostname + ":" + resolveControlPort(portOverride) + "/";
}

function handleConfigRedirect(req, res) {
  res.setHeader("Location", resolveConfigRedirectUrl(req));
  res.status(302).end();
}

app.get("/axotube/config", handleConfigRedirect);
app.get("/axotube/config/", handleConfigRedirect);
app.get("/config", handleConfigRedirect);
app.get("/config/", handleConfigRedirect);

app.get("/", function (req, res) {
  var rawUrl = String((req && req.url) || "/");
  var qIdx = rawUrl.indexOf("?");
  var query = qIdx !== -1 ? rawUrl.substring(qIdx) : "";
  res.setHeader("Location", "/tv" + query);
  res.status(302).end();
});

app.all("*", function (req, res) {
  var reqOrigin = resolveRequestOrigin(req);
  var isCorsBypass = req.path.indexOf("/cors-bypass/") === 0;
  var parsedTarget;

  if (isCorsBypass) {
    parsedTarget = authHeaders.parseCorsTarget(req.url.substring("/cors-bypass/".length), reqOrigin);
    if (!parsedTarget) return res.status(403).send("Blocked CORS proxy target");
  } else {
    parsedTarget = URL.parse("https://www.youtube.com" + req.url);
  }

  if (isAdBlockEnabled() && isAdTrackingEndpoint(parsedTarget)) {
    res.status(204);
    authHeaders.applyCors(req, res);
    res.end();
    return;
  }

  parsedTarget = ensurePrettyPrintFalse(parsedTarget, req.method);

  var targetUrl = URL.format(parsedTarget);
  var isImmutableReq = req.method === "GET" && isImmutableBundleUrl(targetUrl);
  var immutableCacheKey = isImmutableReq ? (reqOrigin + "|" + targetUrl) : "";
  function sendImmutableCachedEntry(immCached, cacheStatus) {
    var ifNoneMatch = req.headers && req.headers["if-none-match"];
    if (immCached.etag) {
      res.setHeader("ETag", immCached.etag);
    }
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("X-AxoTube-Rewrite-Cache", cacheStatus);
    authHeaders.applyCors(req, res);
    if (ifNoneMatch && immCached.etag && String(ifNoneMatch).indexOf(immCached.etag) !== -1) {
      res.status(304).end();
      return;
    }
    res.status(200);
    if (immCached.contentType) {
      res.setHeader("Content-Type", immCached.contentType);
    }
    var immWantsGzip = bundleServe.acceptsGzip(req);
    if (immWantsGzip && immCached.gzip) {
      sendBufferResponse(res, immCached.gzip, true);
      return;
    }
    if (!immWantsGzip && immCached.raw) {
      sendBufferResponse(res, immCached.raw, false);
      return;
    }
    if (immCached.gzip && !immWantsGzip) {
      zlib.gunzip(immCached.gzip, function (err, rawOut) {
        if (res.finished) return;
        if (err) {
          sendBufferResponse(res, immCached.gzip, true);
          return;
        }
        sendBufferResponse(res, rawOut, false);
      });
      return;
    }
    sendBufferResponse(res, immCached.raw, false);
  }
  function continueProxyRequest() {
  var isTimedtextReq = req.method === "GET" && isTimedtextTarget(parsedTarget);
  var timedtextKey = isTimedtextReq ? timedtextGuard.buildCacheKey(targetUrl) : null;
  if (isTimedtextReq) {
    var cachedTimedtext = timedtextKey ? timedtextGuard.getCached(timedtextKey) : null;
    if (cachedTimedtext) {
      res.status(200);
      res.setHeader("Content-Type", cachedTimedtext.contentType);
      if (cachedTimedtext.contentEncoding) {
        res.setHeader("Content-Encoding", cachedTimedtext.contentEncoding);
      }
      res.setHeader("X-AxoTube-Timedtext-Cache", "HIT");
      authHeaders.applyCors(req, res);
      sendBufferResponse(res, cachedTimedtext.body, false);
      return;
    }
    var backoffRemainingMs = timedtextGuard.getBackoffRemainingMs();
    if (backoffRemainingMs > 0) {
      var cooldownTlang = timedtextFallback.getTlangFromUrl(targetUrl);
      if (cooldownTlang) {
        var fbOpts = {
          method: "GET",
          headers: authTracker.buildUpstreamHeaders(req, parsedTarget, isCorsBypass),
          redirect: "manual",
          timeout: UPSTREAM_TIMEOUT_MS,
          agent: parsedTarget.protocol === "http:" ? upstreamHttpAgent : upstreamHttpsAgent,
          decompress: false
        };
        tryTimedtextTranslateFallback(req, res, targetUrl, timedtextKey, fbOpts).then(function (ok) {
          if (ok || res.finished) return;
          timedtextGuard.noteBackoffBlock();
          res.status(429);
          res.setHeader("Retry-After", String(Math.ceil(backoffRemainingMs / 1000)));
          res.setHeader("X-AxoTube-Timedtext-Backoff", "1");
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          authHeaders.applyCors(req, res);
          res.send("Timedtext rate-limited (cooldown active)");
        });
        return;
      }
      timedtextGuard.noteBackoffBlock();
      res.status(429);
      res.setHeader("Retry-After", String(Math.ceil(backoffRemainingMs / 1000)));
      res.setHeader("X-AxoTube-Timedtext-Backoff", "1");
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      authHeaders.applyCors(req, res);
      res.send("Timedtext rate-limited (cooldown active)");
      return;
    }
  }
  authTracker.rememberYoutubeAuthorization(req, parsedTarget);
  var hasBody = ["POST", "PUT", "PATCH"].indexOf(req.method) !== -1;
  var upstreamAbort = fetch.createAbortController();
  var activeUpstreamBody = null;
  var activeDecompressStream = null;
  var clientAborted = false;
  var isBotGuardReq = isBotGuardOrAttestationRequest(parsedTarget);
  var isLoungeBindReq = isLoungeBindRequest(targetUrl);
  var effectiveTimeoutMs = isBotGuardReq
    ? BOTGUARD_HARD_TIMEOUT_MS
    : (isLoungeBindReq ? LOUNGE_STREAM_TIMEOUT_MS : UPSTREAM_TIMEOUT_MS);
  var botGuardTimer = null;
  var botGuardTimedOut = false;

  function destroyActiveStreams() {
    if (activeDecompressStream) {
      try {
        if (typeof activeDecompressStream.destroy === "function") activeDecompressStream.destroy();
      } catch (e) {}
      activeDecompressStream = null;
    }
    if (activeUpstreamBody) {
      try {
        if (typeof activeUpstreamBody.unpipe === "function") activeUpstreamBody.unpipe(res);
      } catch (e) {}
      try {
        if (typeof activeUpstreamBody.destroy === "function") activeUpstreamBody.destroy();
      } catch (e) {}
      activeUpstreamBody = null;
    }
  }

  function clearBotGuardTimer() {
    if (botGuardTimer !== null) {
      clearTimeout(botGuardTimer);
      botGuardTimer = null;
    }
  }

  function onClientAbort() {
    if (res.finished || res.writableEnded || clientAborted) return;
    clientAborted = true;
    clearBotGuardTimer();
    upstreamAbort.abort();
    destroyActiveStreams();
  }

  req.on("aborted", onClientAbort);
  res.on("close", onClientAbort);
  res.on("error", onClientAbort);
  res.on("finish", clearBotGuardTimer);

  if (isBotGuardReq) {
    botGuardTimer = setTimeout(function () {
      botGuardTimer = null;
      if (clientAborted || res.finished || res.writableEnded) return;
      botGuardTimedOut = true;
      upstreamAbort.abort();
      destroyActiveStreams();
      if (!res.headersSent) {
        res.status(504).send("Upstream Timeout");
      } else if (!res.finished) {
        try { res.end(); } catch (e) {}
      }
    }, effectiveTimeoutMs);
    if (botGuardTimer && typeof botGuardTimer.unref === "function") {
      botGuardTimer.unref();
    }
  }

  var upstreamHeaders = authTracker.buildUpstreamHeaders(req, parsedTarget, isCorsBypass);
  var cfgSnap = readProxyConfigSnapshot();
  if (fetch && typeof fetch.setDohFallbackEnabled === "function") {
    fetch.setDohFallbackEnabled(!(cfgSnap && cfgSnap.enableDohFallback === false));
  }
  if (!isCorsBypass && (cfgSnap.userAgentProfile === "rotate" || cfgSnap.userAgentProfile === "ps4")) {
    upstreamHeaders["user-agent"] = uaRotator.getUserAgent(cfgSnap.userAgentProfile);
    if (typeof authHeaders.stripClientHintHeaders === "function") {
      authHeaders.stripClientHintHeaders(upstreamHeaders);
    }
  }
  var fetchOptions = {
    method: req.method,
    headers: upstreamHeaders,
    body: hasBody ? req.rawBody : undefined,
    redirect: "manual",
    timeout: effectiveTimeoutMs,
    agent: selectUpstreamAgent(parsedTarget, req),
    signal: upstreamAbort.signal,
    decompress: false,
    retryOnSocketDrop: false
  };

  fetchUpstream(targetUrl, fetchOptions, 1)
    .then(function (response) {
      if (clientAborted || botGuardTimedOut || res.finished) {
        clearBotGuardTimer();
        if (response.body && typeof response.body.destroy === "function") {
          try { response.body.destroy(); } catch (e) {}
        }
        return;
      }
      if (response.body && typeof response.body.on === "function") {
        response.body.on("end", clearBotGuardTimer);
        response.body.on("close", clearBotGuardTimer);
        response.body.on("error", clearBotGuardTimer);
      } else {
        clearBotGuardTimer();
      }

      logSuspiciousMedia(req, targetUrl, response);
      var contentType = response.headers.get("content-type") || "";
      var lowerCt = String(contentType || "").toLowerCase();
      var isSwReq = !isCorsBypass && isServiceWorkerPath(req.url);

      if (isSwReq && (response.status !== 200 || lowerCt.indexOf("javascript") === -1)) {
        if (response.body) {
          try {
            if (typeof response.body.resume === "function") response.body.resume();
            if (typeof response.body.destroy === "function") response.body.destroy();
          } catch (e) {}
        }
        res.status(200);
        res.setHeader("Content-Type", "application/javascript; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache");
        authHeaders.applyCors(req, res);
        sendBufferResponse(res, toBuffer(NOOP_SW_JS), false);
        return;
      }

      var needsRewrite = shouldRewriteResponse(contentType, response.status, req.method, targetUrl);
      var skipHeaders = needsRewrite ? REWRITE_SKIP_HEADERS : PASSTHROUGH_SKIP_HEADERS;

      res.status(req.method === "OPTIONS" ? 200 : response.status);
      var rawHeaders = response.headers.raw();
      Object.keys(rawHeaders).forEach(function (key) {
        var lower = key.toLowerCase();
        if (skipHeaders[lower]) return;
        if (lower === "set-cookie") {
          var corsHost = String((parsedTarget && parsedTarget.hostname) || "").toLowerCase();
          if (isCorsBypass && !(authHeaders.COOKIE_CORS_HOSTS && authHeaders.COOKIE_CORS_HOSTS[corsHost])) return;
          var cookies = rawHeaders[key];
          if (Array.isArray(cookies)) {
            var rewrittenCookies = authHeaders.rewriteSetCookieHeader(cookies);
            var existingSetCookie = res.getHeader ? res.getHeader("Set-Cookie") : null;
            if (Array.isArray(existingSetCookie)) {
              res.setHeader("Set-Cookie", existingSetCookie.concat(rewrittenCookies));
            } else if (existingSetCookie) {
              res.setHeader("Set-Cookie", [String(existingSetCookie)].concat(rewrittenCookies));
            } else {
              res.setHeader("Set-Cookie", rewrittenCookies);
            }
          }
          return;
        }
        if (lower === "location") {
          var location = response.headers.get(key);
          if (location !== null) {
            res.setHeader(
              key,
              isCorsBypass
                ? authHeaders.rewriteCorsRedirect(location, targetUrl, reqOrigin)
                : authHeaders.rewriteNonCorsRedirect(location, targetUrl, reqOrigin)
            );
          }
          return;
        }
        var value = response.headers.get(key);
        if (value !== null) res.setHeader(key, value);
      });
      if (isSwReq) {
        res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      }
      authHeaders.applyCors(req, res, response.headers.get("access-control-expose-headers"));

      if (isTimedtextReq) {
        if (response.status === 429) {
          var rlInfo = timedtextGuard.recordRateLimit(response.headers.get("retry-after"));
          diagnostics.record("warn", "timedtext 429 backoff " + Math.ceil(rlInfo.delayMs / 1000) + "s (#" + rlInfo.consecutive429s + ")");
          if (timedtextFallback.getTlangFromUrl(targetUrl)) {
            if (response.body) {
              try {
                if (typeof response.body.resume === "function") response.body.resume();
                if (typeof response.body.destroy === "function") response.body.destroy();
              } catch (e) {}
            }
            return tryTimedtextTranslateFallback(req, res, targetUrl, timedtextKey, fetchOptions).then(function (ok) {
              if (ok || clientAborted || res.finished) return;
              res.status(429);
              res.setHeader("Content-Type", "text/plain; charset=utf-8");
              authHeaders.applyCors(req, res);
              res.send("Timedtext rate-limited");
            });
          }
        } else if (response.status === 200) {
          timedtextGuard.recordSuccess();
          if (timedtextKey && response.body) {
            activeUpstreamBody = response.body;
            var ttEncoding = response.headers.get("content-encoding") || "";
            return readRawBuffer(response.body).then(function (rawBuf) {
              if (clientAborted || res.finished) return;
              if (rawBuf && rawBuf.length > 0) {
                timedtextGuard.setCached(timedtextKey, {
                  body: rawBuf,
                  contentType: contentType || "text/xml; charset=utf-8",
                  contentEncoding: ttEncoding
                });
              }
              res.setHeader("X-AxoTube-Timedtext-Cache", "MISS");
              sendBufferResponse(res, rawBuf, false);
            });
          }
        }
      }

      var attLabel = getAttestationEndpointLabel(parsedTarget);
      if (!needsRewrite) {
        if (attLabel) {
          var attMsg = attLabel + " status=" + response.status;
          diagnostics.record(response.status >= 400 ? "warn" : "info", attMsg);
          if (isProxyDebugEnabled("service")) console.log("[AxoTube:proxy] " + attMsg);
        }
        if (response.body) {
          activeUpstreamBody = response.body;
          if (/\/videoplayback/.test(targetUrl)) {
            var umpDone = false;
            var umpChunks = [];
            var umpBytes = 0;
            var UMP_SNIFF_LIMIT = 4096;
            var finishUmpSniff = function () {
              if (umpDone) return;
              umpDone = true;
              if (typeof response.body.removeListener === "function") {
                response.body.removeListener("data", onUmpData);
              }
              var chunks = umpChunks;
              umpChunks = null;
              if (!chunks || !chunks.length) return;
              try {
                var combined = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, umpBytes);
                var umpStatus = umpProtection.parseUmpProtectionStatus(combined);
                if (umpStatus) {
                  diagnostics.recordUmpProtectionStatus(umpStatus);
                  diagnostics.record(
                    umpStatus.statusLabel === "required" ? "warn" : "info",
                    "UMP protection=" + umpStatus.statusLabel + " (code=" + umpStatus.statusCode + ")"
                  );
                }
              } catch (e) {}
            };
            var onUmpData = function (chunk) {
              if (umpDone) return;
              try {
                var buf = Buffer.isBuffer(chunk) ? chunk : toBuffer(chunk);
                var remaining = UMP_SNIFF_LIMIT - umpBytes;
                if (remaining <= 0) {
                  finishUmpSniff();
                  return;
                }
                if (buf.length > remaining) {
                  umpChunks.push(buf.slice(0, remaining));
                  umpBytes += remaining;
                  finishUmpSniff();
                  return;
                }
                umpChunks.push(buf);
                umpBytes += buf.length;
                if (umpBytes >= UMP_SNIFF_LIMIT) {
                  finishUmpSniff();
                }
              } catch (e) {
                umpDone = true;
                umpChunks = null;
              }
            };
            response.body.on("data", onUmpData);
            if (typeof response.body.once === "function") {
              response.body.once("end", finishUmpSniff);
            }
          }
          response.body.on("error", function () {
            if (!res.headersSent) res.status(502);
            if (!res.finished) res.end();
          });
          response.body.pipe(res);
        } else {
          res.end();
        }
        return;
      }

      var clientWantsGzip = bundleServe.acceptsGzip(req);
      var clientIsLoopback = isLoopbackClient(req);
      var canCacheAsset = req.method === "GET" && isCacheableStaticAsset(targetUrl, contentType, response);
      var cacheKey = "";
      var assetEtag = "";
      if (canCacheAsset) {
        assetEtag = response.headers.get("etag") || "";
        var lastModified = response.headers.get("last-modified") || "";
        cacheKey = isImmutableReq
          ? immutableCacheKey
          : (reqOrigin + "|" + targetUrl + "|" + (assetEtag || lastModified || ""));
        var cached = rewriteCache.get(cacheKey);
        if (cached) {
          if (response.body) {
            try {
              if (typeof response.body.resume === "function") response.body.resume();
              if (typeof response.body.destroy === "function") response.body.destroy();
            } catch (e) {}
          }
          if (clientWantsGzip && cached.gzip) {
            sendBufferResponse(res, cached.gzip, true);
            return;
          }
          if (clientWantsGzip && cached.raw.length >= GZIP_MIN_BYTES) {
            zlib.gzip(cached.raw, function (gzErr, gzBuf) {
              if (clientAborted || res.finished) return;
              if (gzErr) {
                sendBufferResponse(res, cached.raw, false);
                return;
              }
              rewriteCache.attachGzip(cacheKey, gzBuf);
              sendBufferResponse(res, gzBuf, true);
            });
            return;
          }
          sendBufferResponse(res, cached.raw, false);
          return;
        }
      }

      activeUpstreamBody = response.body || null;
      return readDecompressedText(response, function (s) { activeDecompressStream = s; }).then(function (text) {
        if (clientAborted || res.finished) return;
        var isTvHtml = !isCorsBypass && lowerCt.indexOf("text/html") !== -1 && isHtmlShellPath(req.url);
        if (isTvHtml && authHeaders.isUnsupportedDeviceResponse(response.status, text)) {
          var rotated = uaRotator.rotateNext();
          diagnostics.record("warn", "UA rejected by YouTube; rotated to " + rotated.id);
          var retryHeaders = {};
          var hKeys = Object.keys(fetchOptions.headers || {});
          for (var hi = 0; hi < hKeys.length; hi++) retryHeaders[hKeys[hi]] = fetchOptions.headers[hKeys[hi]];
          retryHeaders["user-agent"] = rotated.ua;
          if (typeof authHeaders.stripClientHintHeaders === "function") {
            authHeaders.stripClientHintHeaders(retryHeaders);
          }
          return fetchUpstream(targetUrl, {
            method: fetchOptions.method,
            headers: retryHeaders,
            body: fetchOptions.body,
            redirect: "manual",
            timeout: effectiveTimeoutMs,
            agent: fetchOptions.agent,
            signal: upstreamAbort.signal,
            decompress: false
          }, 0).then(function (retryRes) {
            activeUpstreamBody = retryRes && retryRes.body ? retryRes.body : null;
            return readDecompressedText(retryRes, function (s) { activeDecompressStream = s; }).then(function (retryText) {
              if (clientAborted || res.finished) return;
              if (isAdBlockEnabled()) {
                if (typeof rewrite.filterPreBootHomeAds === "function") retryText = rewrite.filterPreBootHomeAds(retryText, contentType);
              }
              var selBundle = bundleServe.selectUserScriptBundle(req.headers["user-agent"], bundleUpdater);
              retryText = rewrite.injectPageBundles(retryText, {
                port: PORT,
                selectedBundle: selBundle,
                safeMode: isSafeModeRequested(req.url)
              });
              retryText = rewrite.rewriteTrustedText(retryText, { port: PORT, origin: reqOrigin, contentType: contentType });
              res.status(retryRes.status || 200);
              sendBufferResponse(res, toBuffer(retryText), false);
            });
          });
        }
        if (!isCorsBypass && response.status === 200 && isAdBlockEnabled()) {
          if (isTvHtml) {
            if (typeof rewrite.filterPreBootHomeAds === "function") text = rewrite.filterPreBootHomeAds(text, contentType);
          } else if (lowerCt.indexOf("application/json") !== -1 && adStrip.shouldStripPath(req.url)) {
            var stripResult = adStrip.stripInnertubeAds(text, req.url);
            if (stripResult && !stripResult.skipped && stripResult.strippedCount > 0) {
              text = stripResult.text;
              if (!res.headersSent) res.setHeader("X-AxoTube-Trimmed", "1");
              if (isProxyDebugEnabled("ads")) {
                console.log("[AxoTube:proxy] adStrip stripped=" + stripResult.strippedCount + " path=" + stripQueryString(req.url));
              }
            }
          }
        }
        if (isTvHtml && response.status === 200) {
          if (typeof rewrite.rewriteHtmlInlineStyles === "function") {
            text = rewrite.rewriteHtmlInlineStyles(text);
          }
          var selectedBundle = bundleServe.selectUserScriptBundle(req.headers["user-agent"], bundleUpdater);
          text = rewrite.injectPageBundles(text, {
            port: PORT,
            selectedBundle: selectedBundle,
            safeMode: isSafeModeRequested(req.url)
          });
        }
        if (attLabel === "GenerateIT") {
          var genDiag = text.length < GENERATE_IT_DIAG_MAX_BYTES
            ? formatGenerateItDiagnostic(response.status, text, { parsedTarget: parsedTarget, reqBody: req.rawBody })
            : null;
          var genMsg = genDiag || ("GenerateIT status=" + response.status + " bytes=" + text.length);
          diagnostics.record(response.status >= 400 ? "warn" : "info", genMsg);
          if (isProxyDebugEnabled("service")) console.log("[AxoTube:proxy] " + genMsg);
        } else if (attLabel) {
          var attJsonMsg = attLabel + " status=" + response.status + " bytes=" + text.length;
          diagnostics.record(response.status >= 400 ? "warn" : "info", attJsonMsg);
          if (isProxyDebugEnabled("service")) console.log("[AxoTube:proxy] " + attJsonMsg);
        }
        text = rewrite.rewriteTrustedText(text, { port: PORT, origin: reqOrigin, contentType: contentType, url: targetUrl });
        var rawBuf = toBuffer(text);
        var effectiveEtag = assetEtag;
        if (isImmutableReq && !effectiveEtag) {
          effectiveEtag = '"ax-' + rawBuf.length.toString(16) + "-" +
            crypto.createHash("sha1").update(rawBuf).digest("hex").slice(0, 12) + '"';
        }
        if (isImmutableReq && effectiveEtag && !res.headersSent) {
          res.setHeader("ETag", effectiveEtag);
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        }

        var skipLoopbackGzip =
          clientIsLoopback &&
          !canCacheAsset &&
          !isTvHtml &&
          (req.method === "POST" || lowerCt.indexOf("application/json") !== -1);
        if (clientWantsGzip && !skipLoopbackGzip && rawBuf.length >= GZIP_MIN_BYTES) {
          zlib.gzip(rawBuf, function (gzErr, gzBuf) {
            if (clientAborted || res.finished) return;
            if (gzErr) {
              if (canCacheAsset) {
                rewriteCache.set(cacheKey, { raw: rawBuf, gzip: null, contentType: contentType, etag: effectiveEtag });
              }
              if (isImmutableReq) {
                ytBundleDiskCache.set(immutableCacheKey, { raw: rawBuf, gzip: null, contentType: contentType, etag: effectiveEtag });
              }
              sendBufferResponse(res, rawBuf, false);
              return;
            }
            if (canCacheAsset) {
              rewriteCache.set(cacheKey, { raw: rawBuf, gzip: gzBuf, contentType: contentType, etag: effectiveEtag });
            }
            if (isImmutableReq) {
              ytBundleDiskCache.set(immutableCacheKey, { raw: rawBuf, gzip: gzBuf, contentType: contentType, etag: effectiveEtag });
            }
            sendBufferResponse(res, gzBuf, true);
          });
          return;
        }

        if (canCacheAsset) {
          rewriteCache.set(cacheKey, { raw: rawBuf, gzip: null, contentType: contentType, etag: effectiveEtag });
          if (rawBuf.length >= GZIP_MIN_BYTES) {
            zlib.gzip(rawBuf, function (bgErr, bgGz) {
              if (!bgErr && bgGz) {
                rewriteCache.attachGzip(cacheKey, bgGz);
                if (isImmutableReq) {
                  ytBundleDiskCache.set(immutableCacheKey, { raw: rawBuf, gzip: bgGz, contentType: contentType, etag: effectiveEtag });
                }
              }
            });
          } else if (isImmutableReq) {
            ytBundleDiskCache.set(immutableCacheKey, { raw: rawBuf, gzip: null, contentType: contentType, etag: effectiveEtag });
          }
        }
        sendBufferResponse(res, rawBuf, false);
      });
    })
    .catch(function (error) {
      clearBotGuardTimer();
      if (clientAborted || botGuardTimedOut) return;
      var failedAttLabel = getAttestationEndpointLabel(parsedTarget);
      if (failedAttLabel) {
        diagnostics.record("warn", failedAttLabel + " error=" + (error && error.name ? error.name : "network"));
      }
      if (error && (error.name === "AbortError" || error.code === "ETIMEDOUT" || error.code === "ESOCKETTIMEDOUT")) {
        if (!res.headersSent) res.status(504).send("Upstream Timeout");
        return;
      }
      console.error("Proxy Error for [" + targetUrl + "]: " + error);
      if (!res.headersSent) res.status(502).send("Proxy Connection Broken");
    });
  }
  if (isImmutableReq) {
    var immCached = rewriteCache.get(immutableCacheKey);
    if (immCached) {
      sendImmutableCachedEntry(immCached, "HIT");
      return;
    }
    ytBundleDiskCache.get(immutableCacheKey, function (_diskErr, diskEntry) {
      if (res.finished) return;
      if (diskEntry && diskEntry.buf) {
        var promoted = {
          raw: diskEntry.isGzipped ? null : diskEntry.buf,
          gzip: diskEntry.isGzipped ? diskEntry.buf : null,
          contentType: diskEntry.contentType,
          etag: diskEntry.etag
        };
        if (promoted.raw) {
          rewriteCache.set(immutableCacheKey, promoted);
        }
        sendImmutableCachedEntry(promoted, "DISK-HIT");
        return;
      }
      continueProxyRequest();
    });
    return;
  }
  continueProxyRequest();
});

global.axotubeListenStarted = true;
var server = app.listen(PORT, "0.0.0.0", function () {
  if (proxyStopped) {
    try {
      server.close();
    } catch (e) {}
    return;
  }
  var lanIp = authRoutes.getPrimaryLanIp();
  console.log("[AxoTube:service] listening on 0.0.0.0:" + PORT + (lanIp ? " (LAN " + lanIp + ":" + PORT + ")" : ""));
  if (typeof global.axotubeOnHealthy === "function") {
    try {
      global.axotubeOnHealthy();
    } catch (err) {
      console.error("[AxoTube:service] health hook failed: " + err.message);
    }
  }
  var deferredInit = setTimeout(function () {
    if (proxyStopped) return;
    if (!certGuard.isClockValid()) {
      diagnostics.record("warn", "system clock invalid (pre-2024): " + certGuard.getClockDiagnostics().iso);
    }
    startDeferredBundleChecks();
  }, 0);
  if (deferredInit && typeof deferredInit.unref === "function") deferredInit.unref();
});

server.on("error", function (err) {
  console.error("[AxoTube:service] could not listen on port " + PORT + ": " + err.code);
  if (typeof global.axotubeOnListenError === "function") {
    try {
      global.axotubeOnListenError(err.code);
    } catch (hookErr) {
      // The loader is best effort.
    }
  }
});

function onExit() {
  proxyStopped = true;
  clearProxyTimers();
}

function stop(callback) {
  proxyStopped = true;
  clearProxyTimers();
  try {
    process.removeListener("SIGTERM", onSignal);
    process.removeListener("SIGINT", onSignal);
    process.removeListener("exit", onExit);
  } catch (e) {}
  if (upstreamHttpsAgent && typeof upstreamHttpsAgent.destroy === "function") {
    try {
      upstreamHttpsAgent.destroy();
    } catch (e) {}
  }
  if (upstreamHttpAgent && typeof upstreamHttpAgent.destroy === "function") {
    try {
      upstreamHttpAgent.destroy();
    } catch (e) {}
  }
  if (assetSocketPools && typeof assetSocketPools.destroy === "function") {
    try {
      assetSocketPools.destroy();
    } catch (e) {}
  }
  if (legacyTlsProxyHelper && typeof legacyTlsProxyHelper.destroy === "function") {
    try {
      legacyTlsProxyHelper.destroy();
    } catch (e) {}
  }
  if (server && typeof server.close === "function") {
    try {
      server.close(function () {
        if (typeof callback === "function") callback();
      });
      return;
    } catch (e) {}
  }
  if (typeof callback === "function") callback();
}

function onSignal() {
  var exitTimer = setTimeout(function () { process.exit(0); }, 250);
  if (exitTimer && typeof exitTimer.unref === "function") exitTimer.unref();
  stop(function () {
    clearTimeout(exitTimer);
    process.exit(0);
  });
}

process.once("SIGTERM", onSignal);
process.once("SIGINT", onSignal);
process.once("exit", onExit);

module.exports = {
  app: app,
  PORT: PORT,
  server: server,
  stop: stop,
  close: stop,
  shouldRewriteResponse: shouldRewriteResponse,
  isHtmlShellPath: isHtmlShellPath,
  isServiceWorkerPath: isServiceWorkerPath,
  createRewriteCache: createRewriteCache,
  rewriteCache: rewriteCache,
  isCacheableStaticAsset: isCacheableStaticAsset,
  upstreamHttpsAgent: upstreamHttpsAgent,
  upstreamHttpAgent: upstreamHttpAgent,
  hasLocalBundlesOnDisk: hasLocalBundlesOnDisk,
  parseCorsTarget: authHeaders.parseCorsTarget,
  isAllowedCorsTarget: authHeaders.isAllowedCorsTarget,
  isPrivateHostname: authHeaders.isPrivateHostname,
  rewriteCorsRedirect: authHeaders.rewriteCorsRedirect,
  rewriteNonCorsRedirect: authHeaders.rewriteNonCorsRedirect,
  rewriteTrustedText: rewrite.rewriteTrustedText,
  extractScriptNonce: rewrite.extractScriptNonce,
  injectPageBundles: rewrite.injectPageBundles,
  selectUserScriptBundle: function (ua) {
    return bundleServe.selectUserScriptBundle(ua, bundleUpdater);
  },
  isSafeModeRequested: isSafeModeRequested,
  resolveRequestOrigin: resolveRequestOrigin,
  CONTROL_PORT: CONTROL_PORT,
  resolveConfigRedirectUrl: resolveConfigRedirectUrl,
  isTimedtextTarget: isTimedtextTarget,
  createTimedtextGuard: createTimedtextGuard,
  timedtextGuard: timedtextGuard,
  PROXY_SESSION_TOKEN: PROXY_SESSION_TOKEN,
  getSessionToken: getSessionToken,
  getProxySessionToken: getSessionToken,
  validateSessionToken: validateSessionToken,
  resolveProxyOrigin: resolveProxyOrigin,
  getLanIp: httpUtils.getPrimaryLanIpv4,
  assetHttpsAgent: assetHttpsAgent,
  assetHttpAgent: assetHttpAgent,
  assetAgent: assetHttpsAgent,
  selectUpstreamAgent: selectUpstreamAgent,
  hostCertManager: hostCertManager,
  certGuard: certGuard,
  getDnsStatus: getDnsStatus,
  uaRotator: uaRotator,
  timedtextTranslator: timedtextTranslator,
  filterPreBootHomeAds: rewrite.filterPreBootHomeAds,
  proxyDnsLookup: proxyDnsLookup,
  getLegacyTlsProxyHelper: getLegacyTlsProxyHelper,
  BOTGUARD_HARD_TIMEOUT_MS: BOTGUARD_HARD_TIMEOUT_MS,
  isBotGuardOrAttestationRequest: isBotGuardOrAttestationRequest,
  isGenerateItPath: isGenerateItPath,
  getAttestationEndpointLabel: getAttestationEndpointLabel,
  formatGenerateItDiagnostic: formatGenerateItDiagnostic,
  isProxyDebugEnabled: isProxyDebugEnabled,
  isLoopbackClient: isLoopbackClient,
  isImmutableBundleUrl: isImmutableBundleUrl,
  ensurePrettyPrintFalse: ensurePrettyPrintFalse,
  isAdTrackingEndpoint: isAdTrackingEndpoint,
  PASSTHROUGH_SKIP_HEADERS: PASSTHROUGH_SKIP_HEADERS,
  REWRITE_SKIP_HEADERS: REWRITE_SKIP_HEADERS,
  AGENT_MAX_HEADER_SIZE: AGENT_MAX_HEADER_SIZE
};
