"use strict";

var defaultFs = require("fs");
var defaultOs = require("os");
var defaultPath = require("path");
var defaultMkdirp = require("../shared/fsUtils.cjs").mkdirp;

function mkdirpWithDeps(dir, fsMod, pathMod) {
  if (!dir || fsMod.existsSync(dir)) return;
  var parent = pathMod.dirname(dir);
  if (parent && parent !== dir) mkdirpWithDeps(parent, fsMod, pathMod);
  fsMod.mkdirSync(dir);
}

function resolveProxyPaths(opts) {
  var o = opts || {};
  var g = o.globalObj || (typeof global !== "undefined" ? global : {});
  var dir = o.dirname || __dirname;
  var fsMod = o.fs || defaultFs;
  var pathMod = o.path || defaultPath;
  var osMod = o.os || defaultOs;
  var mkdirpFn = typeof o.mkdirp === "function"
    ? o.mkdirp
    : ((o.fs || o.path) ? function (d) { mkdirpWithDeps(d, fsMod, pathMod); } : defaultMkdirp);

  var DATA_DIR = g.axotubeDataDir || dir;
  var SHIPPED_DIR = g.axotubeShippedDir || dir;

  var candidates = [
    pathMod.join(SHIPPED_DIR, "..", "..", "userscript"),
    pathMod.join(SHIPPED_DIR, "..", "standalone", "userscript"),
    pathMod.join(DATA_DIR, "..", "..", "userscript"),
    pathMod.join(DATA_DIR, "..", "standalone", "userscript"),
    pathMod.join(dir, "..", "..", "userscript"),
    pathMod.join(dir, "..", "standalone", "userscript")
  ];
  var BUNDLED_DIR = candidates[0];
  for (var i = 0; i < candidates.length; i++) {
    if (fsMod.existsSync(pathMod.join(candidates[i], "userScript.js"))) {
      BUNDLED_DIR = candidates[i];
      break;
    }
  }

  var BUNDLE_CACHE_DIR = pathMod.join(osMod.tmpdir(), "axotube-bundle-cache");
  var preferred = pathMod.join(DATA_DIR, "bundle-cache");
  try {
    mkdirpFn(preferred);
    var writeFlag = (fsMod["constants"] && typeof fsMod["constants"].W_OK === "number")
      ? fsMod["constants"].W_OK
      : fsMod.W_OK; // fs.constants is missing on Node 4
    if (typeof fsMod.accessSync === "function" && writeFlag !== undefined) {
      fsMod.accessSync(preferred, writeFlag);
    }
    BUNDLE_CACHE_DIR = preferred;
  } catch (e) {}

  return {
    DATA_DIR: DATA_DIR,
    SHIPPED_DIR: SHIPPED_DIR,
    BUNDLED_DIR: BUNDLED_DIR,
    BUNDLE_CACHE_DIR: BUNDLE_CACHE_DIR
  };
}

function resolveServiceVersion(opts) {
  var o = opts || {};
  var g = o.globalObj || (typeof global !== "undefined" ? global : {});
  var dir = o.dirname || __dirname;
  var shippedDir = o.shippedDir || g.axotubeShippedDir || dir;
  var dataDir = o.dataDir || g.axotubeDataDir || dir;
  var fsMod = o.fs || defaultFs;
  var pathMod = o.path || defaultPath;

  if (typeof g.axotubeServiceVersion === "string" && g.axotubeServiceVersion) {
    return g.axotubeServiceVersion;
  }
  var files = [
    pathMod.join(shippedDir, "version.json"),
    pathMod.join(dataDir, "version.json"),
    pathMod.join(dir, "version.json")
  ];
  for (var i = 0; i < files.length; i++) {
    try {
      var v = JSON.parse(fsMod.readFileSync(files[i], "utf8")).version;
      if (v) return v;
    } catch (e) {
      // Try the next location.
    }
  }
  return "unknown";
}

module.exports = {
  resolveProxyPaths: resolveProxyPaths,
  resolveServiceVersion: resolveServiceVersion
};
