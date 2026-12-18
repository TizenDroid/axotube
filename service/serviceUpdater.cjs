// Keeps the standalone service current through jsDelivr, the same way the page
// bundles update. A newer core is downloaded into the service cache under a
// version-and-hash stamped filename (service-core-<version>-<shortHash>.js) so
// Tizen 6.5-9.0's shared Node process never serves a stale require.cache entry.
// Nothing is swapped while the service runs: the loader (index.js) starts the
// new core on the next service start, and rolls it back if it does not answer.
//
// ES5 on purpose, like the loader: it runs on the TV's Node 4 runtime.
"use strict";

var crypto = require("crypto");
var fs = require("fs");
var path = require("path");
var bundleUpdates = require("./bundleUpdates.cjs");

var CDN = "https://cdn.jsdelivr.net/npm/";
var PACKAGE = "axotube";
var CORE_FILE = "service-core.js";
var MANIFEST_FILE = "service-core.json";
var META_FILE = "meta.json";
var SHORT_HASH_LEN = 8;
var VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+$/;
var SHA256_RE = /^[0-9a-f]{64}$/;
var VERSIONED_CORE_RE = /^service-core-[0-9]+\.[0-9]+\.[0-9]+-[0-9a-f]{8,16}\.js$/;
var LEGACY_CORE_RE = /^core-[0-9]+\.[0-9]+\.[0-9]+\.js$/;
var ANY_CACHED_CORE_RE = /^(?:service-)?core(?:-[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9a-f]{8,16})?)?\.js$/;
var MIN_CORE_BYTES = 80 * 1000;
var MAX_CORE_BYTES = 5 * 1024 * 1024;
var FIRST_CHECK_DELAY_MS = 90 * 1000;
var CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

function sha256Hex(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function versionedCoreFilename(version, digest) {
  var ver = String(version || "0.0.0");
  var shortHash = String(digest || "").toLowerCase().slice(0, SHORT_HASH_LEN);
  if (!VERSION_RE.test(ver)) {
    throw new Error("invalid core version: " + ver);
  }
  if (!/^[0-9a-f]{8,}$/.test(shortHash)) {
    throw new Error("invalid core digest for versioned filename");
  }
  return "service-core-" + ver + "-" + shortHash + ".js";
}

function writeJsonAtomic(filePath, value) {
  var tmp = filePath + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value), "utf8");
  fs.renameSync(tmp, filePath);
}

function pruneOldCores(cacheDir, keepFiles) {
  var keep = Array.isArray(keepFiles) ? keepFiles : [];
  var pruned = [];
  if (!cacheDir) return pruned;
  var entries;
  try {
    entries = fs.readdirSync(cacheDir);
  } catch (err) {
    return pruned;
  }
  entries.forEach(function (name) {
    if (ANY_CACHED_CORE_RE.test(name) && keep.indexOf(name) === -1) {
      try {
        fs.unlinkSync(path.join(cacheDir, name));
        pruned.push(name);
      } catch (err) {
        // Harmless: an unused old copy.
      }
    }
  });
  return pruned;
}

var fsUtils = require("./shared/fsUtils.cjs");
var readJson = fsUtils.readJson;
var mkdirp = fsUtils.mkdirp;

function readLocalMeta(cacheDir) {
  if (!cacheDir) return null;
  var primary = readJson(path.join(cacheDir, MANIFEST_FILE));
  if (primary && typeof primary === "object") return primary;
  var legacy = readJson(path.join(cacheDir, META_FILE));
  if (legacy && typeof legacy === "object") return legacy;
  return null;
}

function parseRemoteVersion(text) {
  var parsed = JSON.parse(text);
  if (!parsed || !VERSION_RE.test(String(parsed.version || ""))) {
    throw new Error("remote package.json has no usable version");
  }
  return String(parsed.version);
}

function parseManifest(text, version) {
  var manifest = JSON.parse(text);
  if (!manifest || manifest.version !== version) {
    throw new Error("manifest version does not match " + version);
  }
  if (typeof manifest.sha256 !== "string" || !SHA256_RE.test(manifest.sha256)) {
    throw new Error("manifest has no usable checksum");
  }
  return manifest;
}

function createServiceUpdater(options) {
  var cacheDir = options.cacheDir || null;
  var shippedVersion = options.shippedVersion || "0.0.0";
  var runningVersion = options.runningVersion || shippedVersion;
  var fetchText = options.fetchText;
  var fetchBytes = options.fetchBytes;
  var isRejected = options.isRejected || function () {
    return false;
  };
  var notify = options.notify || function () {};
  var log = options.log || function () {};
  var onStatus = typeof options.onStatus === "function" ? options.onStatus : function () {};
  var base = options.cdn || CDN;
  var packageName = options.packageName || PACKAGE;

  var inFlight = null;
  var timers = [];
  var announced = null;
  var status = {
    state: cacheDir ? "idle" : "disabled",
    current: runningVersion,
    latest: null,
    error: null,
    checkedAt: null
  };

  function emitStatus() {
    try {
      onStatus(status);
    } catch (err) {
      // Best effort: status observers must not break checks.
    }
  }

  function cachedVersion() {
    var meta = readLocalMeta(cacheDir);
    return meta && VERSION_RE.test(String(meta.version || "")) ? String(meta.version) : null;
  }

  // Writes the new core under a version-and-hash stamped filename, records it
  // in service-core.json (and legacy meta.json), and retains the active file
  // plus at most one previous rollback file while pruning older copies.
  function install(version, bytes, digest) {
    mkdirp(cacheDir);
    var prevMeta = readLocalMeta(cacheDir);
    var file = versionedCoreFilename(version, digest);
    var target = path.join(cacheDir, file);
    fs.writeFileSync(target + ".tmp", bytes);
    fs.renameSync(target + ".tmp", target);

    var meta = {
      version: version,
      sha256: digest,
      file: file
    };
    var keep = [file];
    if (
      prevMeta &&
      typeof prevMeta.file === "string" &&
      prevMeta.file !== file &&
      (VERSIONED_CORE_RE.test(prevMeta.file) || LEGACY_CORE_RE.test(prevMeta.file))
    ) {
      var prevPath = path.join(cacheDir, prevMeta.file);
      if (fs.existsSync(prevPath)) {
        meta.previousFile = prevMeta.file;
        if (typeof prevMeta.version === "string" && VERSION_RE.test(prevMeta.version)) {
          meta.previousVersion = prevMeta.version;
        }
        if (typeof prevMeta.sha256 === "string" && SHA256_RE.test(prevMeta.sha256)) {
          meta.previousSha256 = prevMeta.sha256;
        }
        keep.push(prevMeta.file);
      }
    }

    writeJsonAtomic(path.join(cacheDir, MANIFEST_FILE), meta);
    writeJsonAtomic(path.join(cacheDir, META_FILE), meta);

    pruneOldCores(cacheDir, keep);
  }

  function download(version) {
    var prefix = base + packageName + "@" + version + "/dist/";
    return fetchText(prefix + MANIFEST_FILE).then(function (manifestText) {
      var manifest = parseManifest(manifestText, version);
      return fetchBytes(prefix + CORE_FILE).then(function (bytes) {
        if (!bytes || typeof bytes.length !== "number") throw new Error("core download was empty");
        if (bytes.length < MIN_CORE_BYTES || bytes.length > MAX_CORE_BYTES) {
          throw new Error("core download has a suspicious size (" + bytes.length + " bytes)");
        }
        if (typeof manifest.bytes === "number" && manifest.bytes !== bytes.length) {
          throw new Error("core download is truncated");
        }
        var digest = sha256Hex(bytes);
        if (digest !== manifest.sha256) throw new Error("core download failed its checksum");
        install(version, bytes, digest);
        return version;
      });
    });
  }

  function run() {
    status.checkedAt = Date.now();
    status.error = null;
    return fetchText(base + packageName + "@latest/package.json").then(function (text) {
      var remote = parseRemoteVersion(text);
      status.latest = remote;
      if (
        bundleUpdates.compareSemver(remote, runningVersion) <= 0 ||
        bundleUpdates.compareSemver(remote, shippedVersion) <= 0
      ) {
        status.state = "current";
        return status;
      }
      if (isRejected(remote)) {
        status.state = "rejected";
        return status;
      }
      var have = cachedVersion();
      if (have && bundleUpdates.compareSemver(remote, have) <= 0) {
        status.state = "ready";
        return status;
      }
      return download(remote).then(function (version) {
        status.state = "ready";
        log("service " + version + " downloaded; it starts on the next service start");
        if (announced !== version) {
          announced = version;
          notify("AxoTube service " + version + " is ready. Restart AxoTube or the TV to finish the update.");
        }
        return status;
      });
    });
  }

  // Never rejects: a failed check only updates the status and waits for the next one.
  function check() {
    if (!cacheDir) return Promise.resolve(status);
    if (inFlight) return inFlight;
    inFlight = run().then(
      function (result) {
        inFlight = null;
        emitStatus();
        return result;
      },
      function (err) {
        inFlight = null;
        status.state = "error";
        status.error = String((err && err.message) || err);
        log("update check failed: " + status.error);
        emitStatus();
        return status;
      }
    );
    return inFlight;
  }

  function start() {
    if (!cacheDir) return;
    timers.push(
      setTimeout(function () {
        check();
        timers.push(setInterval(check, CHECK_INTERVAL_MS));
      }, FIRST_CHECK_DELAY_MS)
    );
  }

  function stop() {
    timers.forEach(function (timer) {
      clearTimeout(timer);
      clearInterval(timer);
    });
    timers = [];
  }

  return {
    check: check,
    start: start,
    stop: stop,
    status: function () {
      return status;
    }
  };
}

module.exports = {
  createServiceUpdater: createServiceUpdater,
  sha256Hex: sha256Hex,
  versionedCoreFilename: versionedCoreFilename,
  pruneOldCores: pruneOldCores,
  readLocalMeta: readLocalMeta,
  VERSIONED_CORE_RE: VERSIONED_CORE_RE,
  LEGACY_CORE_RE: LEGACY_CORE_RE,
  ANY_CACHED_CORE_RE: ANY_CACHED_CORE_RE
};
