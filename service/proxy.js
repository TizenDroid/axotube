"use strict";

// axotube standalone content proxy (127.0.0.1:8081). Built into the standalone
// bundle together with service.js by service/rollup.config.mjs.
var express = require("express");
var app = express();
var PORT = 8081;
var UPSTREAM_TIMEOUT_MS = 10000;
var fetch = require("node-fetch");
var https = require("https");
var upstreamAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 16 });
var URL = require("url");
var path = require("path");
var fs = require("fs");
var os = require("os");

var bundleUpdates = require("./bundleUpdates.cjs");
var diagnostics = require("./diagnostics.js");
var diagnosticsPage = require("./diagnosticsPage.js").diagnosticsPage;
var authHeaders = require("./proxy/authHeaders.js");
var rewrite = require("./proxy/rewrite.js");
var bundleServe = require("./proxy/bundleServe.js");
var updateRoutes = require("./routes/updates.js");
var diagnosticsRoutes = require("./routes/diagnostics.js");

var DATA_DIR = global.axotubeDataDir || __dirname;
var BUNDLED_DIR = (function () {
  var candidates = [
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

function mkdirp(dir) {
  if (fs.existsSync(dir)) return;
  var parent = path.dirname(dir);
  if (parent !== dir) mkdirp(parent);
  fs.mkdirSync(dir);
}

var BUNDLE_CACHE_DIR = (function () {
  var preferred = path.join(DATA_DIR, "bundle-cache");
  try {
    mkdirp(preferred);
    fs.accessSync(preferred, fs.W_OK); // fs.constants is missing on Node 4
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
    return fetch(url, { timeout: 8000, agent: upstreamAgent }).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
      return res.text();
    });
  },
  log: function (msg) { console.log("[AxoTube:bundles] " + msg); }
});

var authTracker = authHeaders.createAuthHeaderTracker();

// One retry for a request that died on a reused keep-alive socket.
function fetchUpstream(url, options, retriesLeft) {
  return fetch(url, options).catch(function (err) {
    var stale = err && (err.code === "ECONNRESET" || err.code === "EPIPE" || /socket hang up/i.test(String(err.message || "")));
    var replayable = !options.body || Buffer.isBuffer(options.body);
    if (stale && retriesLeft > 0 && replayable) return fetchUpstream(url, options, retriesLeft - 1);
    throw err;
  });
}

// Node 4 has no AbortController, and node-fetch 2 accepts a signal only when its prototype
// constructor is named AbortSignal.
var AbortSignalType = new Function(
  "return function AbortSignal() { this.aborted = false; this.listeners = []; };"
)();
AbortSignalType.prototype.addEventListener = function (type, fn) {
  if (type === "abort") this.listeners.push(fn);
};
AbortSignalType.prototype.removeEventListener = function (type, fn) {
  var index = this.listeners.indexOf(fn);
  if (index !== -1) this.listeners.splice(index, 1);
};

function createUpstreamAbort() {
  var signal = new AbortSignalType();
  return {
    signal: signal,
    abort: function () {
      if (signal.aborted) return;
      signal.aborted = true;
      signal.listeners.slice().forEach(function (fn) { fn(); });
    }
  };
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

var SERVICE_VERSION = (function () {
  if (typeof global.axotubeServiceVersion === "string" && global.axotubeServiceVersion) {
    return global.axotubeServiceVersion;
  }
  var files = [path.join(DATA_DIR, "version.json"), path.join(__dirname, "version.json")];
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

app.get("/axotube/health", function (req, res) {
  res.status(200).json({ ok: true, version: SERVICE_VERSION });
});

function bundleText(name) {
  return fs.readFileSync(bundleUpdater.filePath(name), "utf8");
}

// Starts YouTube under the debugger when the TV allows it (service/cdp/launcher.js).
var launcher = require("./cdp/launcher.js").mountRoutes(app, bundleText);
function bundlesChanged() {
  try {
    launcher.refreshScripts();
  } catch (err) {
    console.error("[AxoTube:launch] refresh failed: " + err.message);
  }
}

bundleServe.mountBundleRoutes(app, bundleUpdater);
updateRoutes.mountUpdateRoutes(app, {
  bundleUpdater: bundleUpdater,
  diagnostics: diagnostics,
  onBundlesChanged: bundlesChanged
});
diagnosticsRoutes.mountProxyDiagnosticsRoutes(app, {
  diagnostics: diagnostics,
  bundleUpdater: bundleUpdater,
  diagnosticsPage: diagnosticsPage,
  getServiceUpdateStatus: updateRoutes.getServiceUpdateStatus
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

var firstBundleCheck = checkWithRetry(0);
var firstBundleCheckDone = false;
firstBundleCheck.then(function () { firstBundleCheckDone = true; });
bundleCheckTimer = setInterval(function () {
  if (proxyStopped) return;
  bundleUpdater.check().then(bundlesChanged);
}, BUNDLE_CHECK_INTERVAL_MS);
if (bundleCheckTimer && typeof bundleCheckTimer.unref === "function") {
  bundleCheckTimer.unref();
}

app.use(function (req, res, next) {
  if (firstBundleCheckDone || req.url.indexOf("/tv") !== 0 || req.url.indexOf("/tv_config") !== -1) {
    return next();
  }
  var cap = new Promise(function (resolve) { setTimeout(resolve, FIRST_CHECK_WAIT_MS); });
  Promise.race([firstBundleCheck, cap]).then(function () { next(); });
});

var MAX_REQUEST_BODY_BYTES = 16 * 1024 * 1024;
app.use(function (req, res, next) {
  if (["POST", "PUT", "PATCH"].indexOf(req.method) === -1) return next();
  var chunks = [];
  var size = 0;
  var failed = false;
  req.on("data", function (chunk) {
    size += chunk.length;
    if (size > MAX_REQUEST_BODY_BYTES) {
      failed = true;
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

app.all("*", function (req, res) {
  var isCorsBypass = req.path.indexOf("/cors-bypass/") === 0;
  var parsedTarget;

  if (isCorsBypass) {
    parsedTarget = authHeaders.parseCorsTarget(req.url.substring("/cors-bypass/".length));
    if (!parsedTarget) return res.status(403).send("Blocked CORS proxy target");
  } else {
    parsedTarget = URL.parse("https://www.youtube.com" + req.url);
  }

  var targetUrl = URL.format(parsedTarget);
  authTracker.rememberYoutubeAuthorization(req, parsedTarget);
  var hasBody = ["POST", "PUT", "PATCH"].indexOf(req.method) !== -1;
  var fetchOptions = {
    method: req.method,
    headers: authTracker.buildUpstreamHeaders(req, parsedTarget, isCorsBypass),
    body: hasBody ? req.rawBody : undefined,
    redirect: "manual",
    timeout: UPSTREAM_TIMEOUT_MS,
    agent: upstreamAgent
  };

  var upstreamAbort = createUpstreamAbort();
  fetchOptions.signal = upstreamAbort.signal;
  res.on("close", function () {
    if (!res.finished) upstreamAbort.abort();
  });

  fetchUpstream(targetUrl, fetchOptions, 1)
    .then(function (response) {
      logSuspiciousMedia(req, targetUrl, response);
      res.status(req.method === "OPTIONS" ? 200 : response.status);
      var rawHeaders = response.headers.raw();
      Object.keys(rawHeaders).forEach(function (key) {
        var lower = key.toLowerCase();
        var skip = {
          "content-encoding": true,
          "content-length": true,
          "transfer-encoding": true,
          "content-security-policy": true,
          "alt-svc": true,
          "access-control-allow-origin": true,
          connection: true
        };
        if (skip[lower]) return;
        if (lower === "set-cookie") {
          if (isCorsBypass) return;
          var cookies = rawHeaders[key];
          if (Array.isArray(cookies)) {
            res.setHeader("Set-Cookie", authHeaders.rewriteSetCookieHeader(cookies));
          }
          return;
        }
        if (lower === "location") {
          var location = response.headers.get(key);
          if (location !== null) {
            res.setHeader(
              key,
              isCorsBypass
                ? authHeaders.rewriteCorsRedirect(location, targetUrl, PORT)
                : location.replace("https://www.youtube.com/", "http://localhost:" + PORT + "/")
            );
          }
          return;
        }
        var value = response.headers.get(key);
        if (value !== null) res.setHeader(key, value);
      });
      authHeaders.applyCors(req, res);

      var contentType = response.headers.get("content-type") || "";
      var textLike =
        contentType.indexOf("text/html") !== -1 ||
        contentType.indexOf("application/json") !== -1 ||
        contentType.indexOf("javascript") !== -1 ||
        contentType.indexOf("text/css") !== -1;

      if (!textLike) {
        if (response.body) {
          response.body.on("error", function () {
            if (!res.finished) res.end();
          });
          response.body.pipe(res);
        } else {
          res.end();
        }
        return;
      }

      return response.text().then(function (text) {
        if (!isCorsBypass && req.url.indexOf("/tv") === 0 && req.url.indexOf("/tv_config") === -1) {
          var selectedBundle = bundleServe.selectUserScriptBundle(req.headers["user-agent"], bundleUpdater);
          text = rewrite.injectPageBundles(text, {
            port: PORT,
            selectedBundle: selectedBundle,
            safeMode: isSafeModeRequested(req.url)
          });
        }
        text = rewrite.rewriteTrustedText(text, PORT);
        res.send(text);
      });
    })
    .catch(function (error) {
      console.error("Proxy Error for [" + targetUrl + "]: " + error);
      if (!res.headersSent) res.status(502).send("Proxy Connection Broken");
    });
});

global.axotubeListenStarted = true;
var server = app.listen(PORT, "127.0.0.1", function () {
  console.log("[AxoTube:service] listening on 127.0.0.1:" + PORT);
  if (typeof global.axotubeOnHealthy === "function") {
    try {
      global.axotubeOnHealthy();
    } catch (err) {
      console.error("[AxoTube:service] health hook failed: " + err.message);
    }
  }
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
  if (upstreamAgent && typeof upstreamAgent.destroy === "function") {
    try {
      upstreamAgent.destroy();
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
  parseCorsTarget: authHeaders.parseCorsTarget,
  isAllowedCorsTarget: authHeaders.isAllowedCorsTarget,
  isPrivateHostname: authHeaders.isPrivateHostname,
  rewriteCorsRedirect: authHeaders.rewriteCorsRedirect,
  rewriteTrustedText: rewrite.rewriteTrustedText,
  injectPageBundles: rewrite.injectPageBundles,
  selectUserScriptBundle: function (ua) {
    return bundleServe.selectUserScriptBundle(ua, bundleUpdater);
  },
  isSafeModeRequested: isSafeModeRequested
};
