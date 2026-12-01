"use strict";

var fs = require("fs");
var path = require("path");

var MODERN_CHROMIUM_MIN = 88;
var CHUNK_NAME_RE = /^[a-z0-9-]+\.js$/;

// Scripts are revalidated on every load, but a 304 avoids the transfer when the
// file has not changed. The tag is built from size and mtime, which change on
// every build, so no content hashing is needed.
function serveScript(file, req, res) {
  fs.stat(file, function (statErr, stat) {
    if (statErr) return res.status(404).end();
    var mtimeMs = typeof stat.mtimeMs === "number" ? stat.mtimeMs : stat.mtime.getTime();
    var etag = '"' + stat.size.toString(16) + "-" + Math.floor(mtimeMs).toString(16) + '"';
    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", "no-cache");
    if (req.headers["if-none-match"] === etag) return res.status(304).end();
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    fs.createReadStream(file)
      .on("error", function () {
        if (!res.headersSent) res.status(404).end();
      })
      .pipe(res);
  });
}

function selectUserScriptBundle(userAgent, bundleUpdater) {
  var ua = String(userAgent || "");
  var match = /(?:Chrom(?:e|ium))\/(\d+)/i.exec(ua);
  var major = match ? parseInt(match[1], 10) : 0;
  var preferred = major >= MODERN_CHROMIUM_MIN ? "userScript.modern.js" : "userScript.legacy.js";
  if (bundleUpdater && typeof bundleUpdater.filePath === "function") {
    var preferredPath = bundleUpdater.filePath(preferred);
    if (preferredPath && fs.existsSync(preferredPath)) return preferred;
    return "userScript.js";
  }
  return preferred;
}

function serveScriptWithFallback(bundleUpdater, primaryName, fallbackName, req, res) {
  var primary = bundleUpdater.filePath(primaryName);
  if (primary && fs.existsSync(primary)) {
    return serveScript(primary, req, res);
  }
  return serveScript(bundleUpdater.filePath(fallbackName), req, res);
}

function extractSafeChunkName(rawUrl, parsedPath) {
  var urlPath = String(rawUrl || "").split("?")[0].split("#")[0];
  var prefix = "/axotube/chunks/";
  if (urlPath.indexOf(prefix) !== 0) return null;
  var rawSuffix = urlPath.slice(prefix.length);
  if (!CHUNK_NAME_RE.test(rawSuffix)) return null;
  if (parsedPath && parsedPath.indexOf(prefix) === 0) {
    var parsedSuffix = parsedPath.slice(prefix.length);
    if (!CHUNK_NAME_RE.test(parsedSuffix) || parsedSuffix !== rawSuffix) return null;
  }
  return rawSuffix;
}

function resolveChunkFile(bundleUpdater, chunkName, extraDirs) {
  var candidates = [];
  if (bundleUpdater && typeof bundleUpdater.filePath === "function") {
    var primary = bundleUpdater.filePath(path.join("chunks", chunkName));
    if (primary) candidates.push(primary);
  }
  if (Array.isArray(extraDirs)) {
    for (var i = 0; i < extraDirs.length; i++) {
      if (extraDirs[i]) {
        candidates.push(path.join(extraDirs[i], chunkName));
      }
    }
  }
  for (var j = 0; j < candidates.length; j++) {
    if (fs.existsSync(candidates[j])) return candidates[j];
  }
  return null;
}

function mountBundleRoutes(app, bundleUpdater, options) {
  var opts = options || {};
  var extraChunkDirs = Array.isArray(opts.chunkDirs) ? opts.chunkDirs : [];

  app.get("/axotube/userScript.js", function (req, res) {
    serveScript(bundleUpdater.filePath("userScript.js"), req, res);
  });

  app.get("/axotube/userScript.legacy.js", function (req, res) {
    serveScriptWithFallback(bundleUpdater, "userScript.legacy.js", "userScript.js", req, res);
  });

  app.get("/axotube/userScript.modern.js", function (req, res) {
    serveScriptWithFallback(bundleUpdater, "userScript.modern.js", "userScript.js", req, res);
  });

  app.get("/axotube/early.js", function (req, res) {
    serveScript(bundleUpdater.filePath("early.js"), req, res);
  });

  // Strict allowlist for on-demand chunks (/axotube/chunks/<name>.js).
  // Mounted via prefix middleware so traversal attempts like /axotube/chunks/../userScript.js
  // or /axotube/chunks/..%2Ffoo.js are rejected with 400 rather than proxied upstream.
  app.use("/axotube/chunks", function (req, res) {
    var method = String(req.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      return res.status(405).end();
    }
    var name = extractSafeChunkName(req.url, req.path);
    if (!name) {
      return res.status(400).json({ ok: false, error: "Invalid chunk name" });
    }
    var file = resolveChunkFile(bundleUpdater, name, extraChunkDirs);
    if (!file) {
      return res.status(404).json({ ok: false, error: "Chunk not found" });
    }
    return serveScript(file, req, res);
  });
}

module.exports = {
  MODERN_CHROMIUM_MIN: MODERN_CHROMIUM_MIN,
  CHUNK_NAME_RE: CHUNK_NAME_RE,
  serveScript: serveScript,
  selectUserScriptBundle: selectUserScriptBundle,
  serveScriptWithFallback: serveScriptWithFallback,
  extractSafeChunkName: extractSafeChunkName,
  resolveChunkFile: resolveChunkFile,
  mountBundleRoutes: mountBundleRoutes
};
