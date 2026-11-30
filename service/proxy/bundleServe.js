"use strict";

var fs = require("fs");

var MODERN_CHROMIUM_MIN = 88;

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
    res.setHeader("Content-Type", "application/javascript");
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

function mountBundleRoutes(app, bundleUpdater) {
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
}

module.exports = {
  MODERN_CHROMIUM_MIN: MODERN_CHROMIUM_MIN,
  serveScript: serveScript,
  selectUserScriptBundle: selectUserScriptBundle,
  serveScriptWithFallback: serveScriptWithFallback,
  mountBundleRoutes: mountBundleRoutes
};
