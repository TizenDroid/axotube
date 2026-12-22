"use strict";

var fs = require("fs");
var path = require("path");
var zlib = require("zlib");

var MODERN_CHROMIUM_MIN = 88;
var CHUNK_NAME_RE = /^[a-z0-9-]+\.js$/;
var CHUNK_NAMES = [
  "settings.js",
  "subtitles.js",
  "modals.js",
  "audio-mode.js",
  "watch.js",
  "watch-playback.js",
  "watch-extras.js",
  "no-translation.js",
  "live-chat.js",
  "gif-comments.js",
  "tv-enhancements.js",
  "browse-extras.js",
  "platform-webos.js",
  "platform-android.js",
    "idle-services.js",
    "browse-ui.js",
    "browse-feeds.js"
];
var MAX_GZIP_CACHE_ENTRIES = 32;
var EXISTS_CACHE_TTL_MS = 5000;
var MAX_EXISTS_CACHE_ENTRIES = 64;

// Bounded in-memory gzip cache keyed by filepath, validated by (mtimeMs, size).
var gzipCache = {};
var gzipCacheOrder = [];
var gzipCacheHits = 0;
var gzipCacheMisses = 0;

// Short-TTL file existence cache to avoid synchronous fs.existsSync on every request.
var existsCache = {};
var existsCacheOrder = [];

function fileExistsCached(filePath) {
  if (!filePath) return false;
  var now = Date.now();
  if (Object.prototype.hasOwnProperty.call(existsCache, filePath)) {
    var entry = existsCache[filePath];
    if (now - entry.ts < EXISTS_CACHE_TTL_MS) {
      return entry.exists;
    }
  }
  var exists = false;
  try {
    exists = fs.existsSync(filePath);
  } catch (e) {
    exists = false;
  }
  if (!Object.prototype.hasOwnProperty.call(existsCache, filePath)) {
    if (existsCacheOrder.length >= MAX_EXISTS_CACHE_ENTRIES) {
      var oldest = existsCacheOrder.shift();
      if (oldest) delete existsCache[oldest];
    }
    existsCacheOrder.push(filePath);
  }
  existsCache[filePath] = { exists: exists, ts: now };
  return exists;
}

function clearExistsCache() {
  existsCache = {};
  existsCacheOrder = [];
}

function acceptsGzip(req) {
  var ae = req && req.headers && req.headers["accept-encoding"];
  if (!ae) return false;
  var str = String(ae);
  if (/(?:^|,|\s)gzip\s*;\s*q\s*=\s*0(?:\.0+)?(?:\s|,|$)/i.test(str)) return false;
  return /(?:^|,|\s)gzip(?:;|\s|,|$)/i.test(str);
}

function getCachedGzip(file, mtimeMs, size, callback) {
  var existing = Object.prototype.hasOwnProperty.call(gzipCache, file) ? gzipCache[file] : null;
  if (existing && existing.mtimeMs === mtimeMs && existing.size === size) {
    gzipCacheHits += 1;
    return callback(null, existing.gzip);
  }
  fs.readFile(file, function (readErr, raw) {
    if (readErr) return callback(readErr);
    zlib.gzip(raw, function (gzErr, gz) {
      if (gzErr) return callback(gzErr);
      gzipCacheMisses += 1;
      if (!Object.prototype.hasOwnProperty.call(gzipCache, file)) {
        if (gzipCacheOrder.length >= MAX_GZIP_CACHE_ENTRIES) {
          var oldest = gzipCacheOrder.shift();
          if (oldest) delete gzipCache[oldest];
        }
        gzipCacheOrder.push(file);
      }
      gzipCache[file] = {
        mtimeMs: mtimeMs,
        size: size,
        gzip: gz
      };
      return callback(null, gz);
    });
  });
}

function clearGzipCache() {
  gzipCache = {};
  gzipCacheOrder = [];
  gzipCacheHits = 0;
  gzipCacheMisses = 0;
  clearExistsCache();
}

function getGzipCacheStats() {
  return {
    entries: gzipCacheOrder.length,
    hits: gzipCacheHits,
    misses: gzipCacheMisses,
    maxEntries: MAX_GZIP_CACHE_ENTRIES
  };
}

function hasVersionQueryParam(req) {
  var rawUrl = String((req && (req.originalUrl || req.url)) || "");
  var qIdx = rawUrl.indexOf("?");
  if (qIdx === -1) return false;
  var query = rawUrl.substring(qIdx + 1).split("#")[0];
  return /(?:^|&)v=[^&]+/.test(query);
}

// Scripts are revalidated on every load, but a 304 avoids the transfer when the
// file has not changed. Versioned URLs (?v=...) are served as immutable.
function serveScript(file, req, res, extraVary) {
  fs.stat(file, function (statErr, stat) {
    if (statErr) return res.status(404).end();
    var mtimeMs = typeof stat.mtimeMs === "number" ? stat.mtimeMs : stat.mtime.getTime();
    var useGzip = acceptsGzip(req);
    var etag = '"' + stat.size.toString(16) + "-" + Math.floor(mtimeMs).toString(16) + (useGzip ? "-gzip" : "") + '"';
    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", hasVersionQueryParam(req) ? "public, max-age=31536000, immutable" : "no-cache");
    res.setHeader("Vary", extraVary ? "Accept-Encoding, " + extraVary : "Accept-Encoding");
    if (req.headers["if-none-match"] === etag) return res.status(304).end();
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");

    var isHead = String((req && req.method) || "GET").toUpperCase() === "HEAD";
    if (useGzip) {
      return getCachedGzip(file, mtimeMs, stat.size, function (gzErr, gzBuf) {
        if (gzErr) {
          if (!res.headersSent) res.status(404).end();
          return;
        }
        res.setHeader("Content-Encoding", "gzip");
        res.setHeader("Content-Length", gzBuf.length);
        if (isHead) return res.end();
        res.end(gzBuf);
      });
    }

    res.setHeader("Content-Length", stat.size);
    if (isHead) return res.end();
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
    if (preferredPath && fileExistsCached(preferredPath)) return preferred;
    return "userScript.js";
  }
  return preferred;
}

function serveScriptWithFallback(bundleUpdater, primaryName, fallbackName, req, res) {
  var primary = bundleUpdater.filePath(primaryName);
  if (primary && fileExistsCached(primary)) {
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
    if (fileExistsCached(candidates[j])) return candidates[j];
  }
  return null;
}

function mountBundleRoutes(app, bundleUpdater, options) {
  var opts = options || {};
  var extraChunkDirs = Array.isArray(opts.chunkDirs) ? opts.chunkDirs : [];

  app.get("/axotube/userScript.js", function (req, res) {
    var ua = req && req.headers ? req.headers["user-agent"] : "";
    var selected = selectUserScriptBundle(ua, bundleUpdater);
    serveScript(bundleUpdater.filePath(selected), req, res, "User-Agent");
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
  CHUNK_NAMES: CHUNK_NAMES,
  EXISTS_CACHE_TTL_MS: EXISTS_CACHE_TTL_MS,
  fileExistsCached: fileExistsCached,
  clearExistsCache: clearExistsCache,
  acceptsGzip: acceptsGzip,
  clearGzipCache: clearGzipCache,
  getGzipCacheStats: getGzipCacheStats,
  serveScript: serveScript,
  selectUserScriptBundle: selectUserScriptBundle,
  serveScriptWithFallback: serveScriptWithFallback,
  extractSafeChunkName: extractSafeChunkName,
  resolveChunkFile: resolveChunkFile,
  mountBundleRoutes: mountBundleRoutes
};
