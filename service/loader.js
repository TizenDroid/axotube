// Entry point of the standalone service (service/dist/index.js in the WGT).
//
// This file only decides which service to run. The service itself is core.js,
// shipped in the WGT, or a newer version-stamped copy (service-core-<ver>-<hash>.js)
// the service updater downloaded into the service cache. A newer copy is kept only
// once it proves it works: its content proxy must answer on 127.0.0.1:8081. A copy
// that fails to load, crashes, or never answers is rolled back to the previous
// valid copy or the shipped core.
//
// Written in ES5 on purpose. It runs on the TV's Node 4 runtime, the same as the
// service, and it must keep working even when the code it starts is broken.
"use strict";

var fs = require("fs");
var os = require("os");
var path = require("path");
var fsUtils = null;
var semverUtils = null;
try {
  fsUtils = require("./shared/fsUtils.cjs");
} catch (e) {
  fsUtils = {
    mkdirp: function (dir) {
      if (!dir || fs.existsSync(dir)) return;
      var parent = path.dirname(dir);
      if (parent && parent !== dir) fsUtils.mkdirp(parent);
      fs.mkdirSync(dir);
    },
    readJson: function (file) {
      try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
      } catch (err) {
        return null;
      }
    }
  };
}
try {
  semverUtils = require("./shared/semver.cjs");
} catch (e) {
  semverUtils = {
    compareSemver: function (a, b) {
      var pa = String(a || "0").split("-")[0].split(".");
      var pb = String(b || "0").split("-")[0].split(".");
      for (var i = 0; i < 3; i++) {
        var x = parseInt(pa[i] || "0", 10) || 0;
        var y = parseInt(pb[i] || "0", 10) || 0;
        if (x > y) return 1;
        if (x < y) return -1;
      }
      return 0;
    }
  };
}
var mkdirp = fsUtils.mkdirp;
var readJson = fsUtils.readJson;
var compareSemver = semverUtils.compareSemver;
var crypto = require("crypto");

var SHIPPED_DIR = __dirname;
var SHIPPED_CORE = path.join(SHIPPED_DIR, "core.js");
var SHIPPED_META = path.join(SHIPPED_DIR, "version.json");
var CACHE_DIR_NAME = "service-cache";
var FALLBACK_CACHE_NAME = "axotube-service-cache";
var STATE_NAME = "state.json";
var CACHE_CORE_META_NAME = "service-core.json";
var CACHE_META_NAME = "meta.json";
var VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+$/;
var VERSIONED_CORE_FILE_RE = /^service-core-[0-9]+\.[0-9]+\.[0-9]+-[0-9a-f]{8,16}\.js$/;
var LEGACY_CORE_FILE_RE = /^core-[0-9]+\.[0-9]+\.[0-9]+\.js$/;
var CORE_CACHE_PURGE_RE = /^(?:service-)?core(?:-[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9a-f]{8,16})?)?\.js$/i;

// Starts allowed without the service answering before a cached copy is rolled back.
var MAX_STARTS_WITHOUT_HEALTH = 2;
// A cached copy that has not answered after this long is restarted. The environment
// override exists for the tests only; nothing on the TV sets it.
var HEALTH_TIMEOUT_MS = Number(process.env.AXOTUBE_HEALTH_TIMEOUT_MS) > 0
  ? Number(process.env.AXOTUBE_HEALTH_TIMEOUT_MS)
  : 45 * 1000;
// This many crashes inside the window roll a cached copy back, even after it answered.
var CRASH_WINDOW_MS = 10 * 60 * 1000;
var CRASH_LIMIT = 3;
// Listen errors that say another instance still holds the ports.
var PORT_BUSY_ERRORS = ["EADDRINUSE"];
var MODERN_CHROMIUM_MIN = 88;

function isValidCoreFilename(name) {
  return typeof name === "string" && (VERSIONED_CORE_FILE_RE.test(name) || LEGACY_CORE_FILE_RE.test(name));
}

// Purges prior service-core*.js / core*.js entries and the target path from
// require.cache so Tizen 6.5-9.0's shared Node host always loads the newly
// selected core instead of reusing a stale cached module.
function purgeCoreRequireCache(targetFile, cacheObj) {
  var cache = cacheObj || (typeof require !== "undefined" && require.cache ? require.cache : null);
  var removed = [];
  if (!cache || typeof cache !== "object") return removed;
  var resolvedTarget = null;
  if (targetFile) {
    try {
      resolvedTarget = require.resolve(targetFile);
    } catch (err) {
      resolvedTarget = path.resolve(targetFile);
    }
  }
  var keys = Object.keys(cache);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var base = path.basename(key);
    var isTarget = false;
    if (resolvedTarget) {
      isTarget = key === resolvedTarget || path.resolve(key) === resolvedTarget;
    }
    if (isTarget || CORE_CACHE_PURGE_RE.test(base)) {
      delete cache[key];
      removed.push(key);
    }
  }
  return removed;
}

function selectUserScriptBundle(userAgent, availableFiles) {
  var ua = String(userAgent || "");
  var match = /(?:Chrom(?:e|ium))\/(\d+)/i.exec(ua);
  var major = match ? parseInt(match[1], 10) : 0;
  var preferred = major >= MODERN_CHROMIUM_MIN ? "userScript.modern.js" : "userScript.legacy.js";
  if (Array.isArray(availableFiles)) {
    if (availableFiles.indexOf(preferred) !== -1) return preferred;
    if (availableFiles.indexOf("userScript.js") !== -1) return "userScript.js";
  }
  return preferred;
}

function hasSafeModeQuery(urlStr) {
  return /[?&]axotube_safe_mode=(?:1|true)(?:&|$)/i.test(String(urlStr || ""));
}

function isSafeModeFlagSet(argv, env) {
  var e = env || process.env || {};
  var envVal = String(e.AXOTUBE_SAFE_MODE || "").toLowerCase();
  if (envVal === "1" || envVal === "true") return true;
  var args = Array.isArray(argv) ? argv : process.argv || [];
  for (var i = 0; i < args.length; i++) {
    var arg = String(args[i] || "");
    if (arg === "--safe-mode" || arg === "--axotube-safe-mode" || hasSafeModeQuery(arg) || arg.indexOf("axotube_safe_mode=1") !== -1) {
      return true;
    }
  }
  return false;
}

function getWatchdogStatus(state, safeMode) {
  var st = state || emptyState();
  return {
    safeMode: !!safeMode,
    pending: st.pending || null,
    activeFile: st.activeFile || null,
    attempts: st.attempts || 0,
    maxStartsWithoutHealth: MAX_STARTS_WITHOUT_HEALTH,
    crashCount: Array.isArray(st.crashes) ? st.crashes.length : 0,
    crashLimit: CRASH_LIMIT,
    lastHealthy: st.lastHealthy || null,
    lastListenError: st.lastListenError || null,
    rejectedVersions: Array.isArray(st.bad) ? st.bad.slice() : []
  };
}

function log(message) {
  console.log("[AxoTube:loader] " + message);
}

function warn(message) {
  console.error("[AxoTube:loader] " + message);
}

function isVersion(value) {
  return typeof value === "string" && VERSION_RE.test(value);
}

function isTimestamp(value) {
  return typeof value === "number" && isFinite(value);
}

// compareSemver and readJson imported from ./shared/semver.cjs and ./shared/fsUtils.cjs

function writeJson(file, value) {
  var tmp = file + ".tmp";
  try {
    fs.writeFileSync(tmp, JSON.stringify(value), "utf8");
    fs.renameSync(tmp, file);
    return true;
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (e) {}
    warn("could not write " + path.basename(file) + ": " + err.message);
    return false;
  }
}


// The writable check uses ((fs["constants"] && typeof fs["constants"].W_OK === "number") ? fs["constants"].W_OK : fs.W_OK): fs.constants does not exist on Node 4.
function canWrite(dir) {
  try {
    fs.accessSync(dir, ((fs["constants"] && typeof fs["constants"].W_OK === "number") ? fs["constants"].W_OK : fs.W_OK));
    return true;
  } catch (err) {
    return false;
  }
}

function detectPackageId(shippedDir) {
  if (typeof tizen !== "undefined" && tizen && tizen.application) {
    try {
      if (typeof tizen.application.getAppInfo === "function") {
        var info = tizen.application.getAppInfo();
        if (info && info.packageId) return String(info.packageId);
        if (info && info.id) return String(info.id).split(".")[0];
      }
    } catch (e) {}
    try {
      if (typeof tizen.application.getCurrentApplication === "function") {
        var app = tizen.application.getCurrentApplication();
        var appInfo = app && app.appInfo;
        if (appInfo && appInfo.packageId) return String(appInfo.packageId);
        if (appInfo && appInfo.id) return String(appInfo.id).split(".")[0];
      }
    } catch (e) {}
  }
  var dir = String(shippedDir || SHIPPED_DIR || "").split("\\").join("/");
  var parts = dir.split("/");
  var idx = parts.indexOf("apps");
  if (idx !== -1 && parts[idx + 1]) return parts[idx + 1];
  return "";
}

function tryPersistentCandidate(dir, allowGrandparent) {
  try {
    if (fs.existsSync(dir)) {
      if (canWrite(dir)) return dir;
      return null;
    }
    var parent = path.dirname(dir);
    var grandParent = path.dirname(parent);
    var anchorExists = fs.existsSync(parent) || (allowGrandparent && fs.existsSync(grandParent));
    if (!anchorExists) return null;
    mkdirp(dir);
    if (canWrite(dir)) return dir;
  } catch (err) {
    // Try next candidate.
  }
  return null;
}

function chooseDataDir(options) {
  var opts = options || {};
  var shippedDir = opts.shippedDir || SHIPPED_DIR;
  var homeDir = typeof opts.homeDir === "string" ? opts.homeDir : (process.env && process.env.HOME ? process.env.HOME : "");
  var tmpDir = opts.tmpDir || os.tmpdir();
  var pkg = typeof opts.packageId === "string" ? opts.packageId : detectPackageId(shippedDir);

  if (pkg) {
    var tizenCandidates = [];
    if (homeDir) {
      tizenCandidates.push({ dir: path.join(homeDir, "apps_rw", pkg, "data"), allowGrandparent: true });
    }
    tizenCandidates.push({ dir: path.join("/opt/usr/home/owner/apps_rw", pkg, "data"), allowGrandparent: true });
    tizenCandidates.push({ dir: path.join("/home/owner/apps_rw", pkg, "data"), allowGrandparent: true });
    tizenCandidates.push({ dir: path.join("/opt/usr/apps", pkg, "data"), allowGrandparent: false });
    for (var i = 0; i < tizenCandidates.length; i++) {
      var found = tryPersistentCandidate(tizenCandidates[i].dir, tizenCandidates[i].allowGrandparent);
      if (found) return found;
    }
  }

  if (shippedDir && canWrite(shippedDir)) {
    return shippedDir;
  }
  return tmpDir;
}

function chooseCacheDir(dataDir, options) {
  var opts = options || {};
  var tmpDir = opts.tmpDir || os.tmpdir();
  var resolvedDataDir = dataDir || chooseDataDir(opts);
  if (resolvedDataDir && path.resolve(resolvedDataDir) !== path.resolve(tmpDir)) {
    var preferred = path.join(resolvedDataDir, CACHE_DIR_NAME);
    try {
      mkdirp(preferred);
      if (canWrite(preferred)) return preferred;
    } catch (err) {
      // Fall through to the temp folder.
    }
  }
  var fallback = path.join(tmpDir, FALLBACK_CACHE_NAME);
  try {
    mkdirp(fallback);
    if (canWrite(fallback)) return fallback;
  } catch (err) {
    // No writable place at all: run the shipped core without a cache.
  }
  return null;
}

function emptyState() {
  return {
    pending: null,
    activeFile: null,
    attempts: 0,
    bad: [],
    crashes: [],
    lastHealthy: null,
    lastListenError: null
  };
}

// Reads state.json defensively: a damaged file means a fresh start, not a crash.
function loadState(dir) {
  var raw = readJson(path.join(dir, STATE_NAME));
  var state = emptyState();
  if (!raw || typeof raw !== "object") return state;
  if (isVersion(raw.pending)) state.pending = raw.pending;
  if (typeof raw.activeFile === "string") state.activeFile = raw.activeFile;
  if (typeof raw.attempts === "number" && isFinite(raw.attempts) && raw.attempts >= 0) {
    state.attempts = Math.floor(raw.attempts);
  }
  if (Array.isArray(raw.bad)) state.bad = raw.bad.filter(isVersion);
  if (Array.isArray(raw.crashes)) state.crashes = raw.crashes.filter(isTimestamp);
  if (isVersion(raw.lastHealthy)) state.lastHealthy = raw.lastHealthy;
  if (typeof raw.lastListenError === "string") state.lastListenError = raw.lastListenError;
  return state;
}

function saveState(dir, state) {
  writeJson(path.join(dir, STATE_NAME), state);
}

function readCacheMeta(dir) {
  var primary = readJson(path.join(dir, CACHE_CORE_META_NAME));
  if (primary && typeof primary === "object") return primary;
  var legacy = readJson(path.join(dir, CACHE_META_NAME));
  if (legacy && typeof legacy === "object") return legacy;
  return null;
}

function unlinkQuiet(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch (err) {
    // Already gone.
  }
}

function verifyCoreFile(dir, fileName, expectedSha256) {
  if (!isValidCoreFilename(fileName) || typeof expectedSha256 !== "string") return null;
  var fullPath = path.join(dir, fileName);
  var data;
  try {
    data = fs.readFileSync(fullPath);
  } catch (err) {
    return null;
  }
  var digest = crypto.createHash("sha256").update(data).digest("hex");
  if (digest !== expectedSha256) return null;
  return fullPath;
}

// Removes the cached copy for one version, and only that version, so a newer
// download that landed meanwhile is left alone. If a verified previous rollback
// core was retained in metadata, promotes it to active; otherwise clears meta.
function removeCache(dir, version) {
  var meta = readCacheMeta(dir);
  if (!meta || meta.version !== version) return;
  if (isValidCoreFilename(meta.file)) {
    unlinkQuiet(path.join(dir, meta.file));
  }
  if (
    isVersion(meta.previousVersion) &&
    meta.previousVersion !== version &&
    isValidCoreFilename(meta.previousFile) &&
    typeof meta.previousSha256 === "string" &&
    verifyCoreFile(dir, meta.previousFile, meta.previousSha256)
  ) {
    var promoted = {
      version: meta.previousVersion,
      sha256: meta.previousSha256,
      file: meta.previousFile
    };
    writeJson(path.join(dir, CACHE_CORE_META_NAME), promoted);
    writeJson(path.join(dir, CACHE_META_NAME), promoted);
    return;
  }
  unlinkQuiet(path.join(dir, CACHE_CORE_META_NAME));
  unlinkQuiet(path.join(dir, CACHE_META_NAME));
}

// Returns the cached copy only if its bytes match the checksum recorded for it.
function readCache(dir, isRetry) {
  var meta = readCacheMeta(dir);
  if (
    !meta ||
    !isVersion(meta.version) ||
    typeof meta.sha256 !== "string" ||
    !isValidCoreFilename(meta.file)
  ) {
    return null;
  }
  var file = path.join(dir, meta.file);
  var data;
  try {
    data = fs.readFileSync(file);
  } catch (err) {
    warn("cached service " + meta.version + " is unreadable; discarding it");
    removeCache(dir, meta.version);
    return !isRetry ? readCache(dir, true) : null;
  }
  var digest = crypto.createHash("sha256").update(data).digest("hex");
  if (digest !== meta.sha256) {
    warn("cached service " + meta.version + " failed its checksum; discarding it");
    removeCache(dir, meta.version);
    return !isRetry ? readCache(dir, true) : null;
  }
  return { version: meta.version, file: file, fileName: meta.file };
}

function rejectVersion(dir, state, version) {
  if (state.bad.indexOf(version) === -1) state.bad.push(version);
  state.pending = null;
  state.attempts = 0;
  state.crashes = [];
  if (dir) {
    saveState(dir, state);
    removeCache(dir, version);
  }
  warn("service " + version + " was rolled back; falling back to previous or shipped core");
}

function decide(shippedVersion, cacheDir, state) {
  var shipped = { version: shippedVersion, file: SHIPPED_CORE, cached: false };
  if (!cacheDir) return shipped;

  var cached = readCache(cacheDir);
  if (!cached) {
    state.pending = null;
    state.attempts = 0;
    return shipped;
  }
  if (compareSemver(cached.version, shippedVersion) <= 0) {
    state.pending = null;
    state.attempts = 0;
    return shipped;
  }
  if (state.bad.indexOf(cached.version) !== -1) {
    state.pending = null;
    state.attempts = 0;
    return shipped;
  }

  // The last start of this copy may have been killed or may have failed to answer.
  var priorListenError = state.lastListenError;
  state.lastListenError = null;
  if (state.pending === cached.version) {
    if (PORT_BUSY_ERRORS.indexOf(priorListenError) === -1) state.attempts += 1;
  } else {
    state.pending = cached.version;
    state.attempts = 1;
  }

  if (state.attempts > MAX_STARTS_WITHOUT_HEALTH) {
    warn("service " + cached.version + " did not answer on " + (state.attempts - 1) + " starts");
    rejectVersion(cacheDir, state, cached.version);
    var promoted = readCache(cacheDir);
    if (
      promoted &&
      compareSemver(promoted.version, shippedVersion) > 0 &&
      state.bad.indexOf(promoted.version) === -1
    ) {
      state.pending = promoted.version;
      state.attempts = 1;
      return { version: promoted.version, file: promoted.file, cached: true };
    }
    return shipped;
  }
  return { version: cached.version, file: cached.file, cached: true };
}

var loaderStarted = false;

function start() {
  if (loaderStarted) return;
  loaderStarted = true;
  var shippedMeta = readJson(SHIPPED_META);
  var shippedVersion = shippedMeta && isVersion(shippedMeta.version) ? shippedMeta.version : "0.0.0";
  var safeMode = isSafeModeFlagSet(process.argv, process.env);

  var dataDir = chooseDataDir();
  var cacheDir = null;
  var state = emptyState();
  var choice;
  try {
    cacheDir = chooseCacheDir(dataDir);
    if (cacheDir) state = loadState(cacheDir);
    choice = decide(shippedVersion, cacheDir, state);
    state.activeFile = path.basename(choice.file);
    if (cacheDir) saveState(cacheDir, state);
  } catch (err) {
    // Any surprise while deciding: run the shipped core and skip the cache.
    warn("could not choose a service version (" + (err && err.message) + "); running the shipped core");
    cacheDir = null;
    choice = { version: shippedVersion, file: SHIPPED_CORE, cached: false };
  }

  var healthy = false;
  var healthTimer = null;
  var stateFile = cacheDir ? path.join(cacheDir, STATE_NAME) : null;

  // The core reports through these hooks. They must never throw into the service.
  global.axotubeShippedDir = SHIPPED_DIR;
  global.axotubeDataDir = dataDir;
  global.axotubeSelectUserScriptBundle = selectUserScriptBundle;
  global.axotubeSafeMode = safeMode;
  global.axotubeHasSafeModeQuery = hasSafeModeQuery;
  global.axotubeGetWatchdogStatus = function () {
    return getWatchdogStatus(state, global.axotubeSafeMode);
  };
  global.axotubeServiceVersion = choice.version;
  global.axotubeServiceActiveFile = path.basename(choice.file);
  global.axotubeServiceShippedVersion = shippedVersion;
  global.axotubeServiceCacheDir = cacheDir;
  global.axotubeServiceIsRejected = function (version) {
    if (!cacheDir) return false;
    return loadState(cacheDir).bad.indexOf(version) !== -1;
  };
  global.axotubeOnHealthy = function () {
    if (healthy) return;
    healthy = true;
    if (healthTimer) clearTimeout(healthTimer);
    if (choice.cached && stateFile) {
      state.pending = null;
      state.attempts = 0;
      state.lastHealthy = choice.version;
      state.activeFile = path.basename(choice.file);
      state.lastListenError = null;
      saveState(cacheDir, state);
    }
    log(
      "service " + choice.version + (choice.cached ? " (downloaded)" : " (shipped)") +
      " is answering" + (global.axotubeSafeMode ? " [SAFE MODE]" : "") +
      " (watchdog: attempts=" + state.attempts + ", crashes=" + state.crashes.length + ")"
    );
  };
  global.axotubeOnListenError = function (code) {
    if (!stateFile) return;
    state.lastListenError = String(code || "");
    saveState(cacheDir, state);
  };

  if (safeMode) {
    log("safe mode flag detected; propagating ?axotube_safe_mode=1 / __AXOTUBE_SAFE_MODE__ to page bundles");
  }

  process.on("uncaughtException", function (err) {
    warn("uncaught error in service " + choice.version + ": " + (err && err.stack ? err.stack : err));
    if (choice.cached && cacheDir) {
      var now = Date.now();
      state.crashes = state.crashes
        .filter(function (time) {
          return now - time < CRASH_WINDOW_MS;
        })
        .concat([now]);
      if (!healthy || state.crashes.length >= CRASH_LIMIT) {
        rejectVersion(cacheDir, state, choice.version);
      } else {
        saveState(cacheDir, state);
      }
    }
    process.exit(1);
  });

  if (choice.cached) {
    healthTimer = setTimeout(function () {
      if (healthy) return;
      warn("service " + choice.version + " did not answer within " + HEALTH_TIMEOUT_MS / 1000 + "s; restarting");
      process.exit(1);
    }, HEALTH_TIMEOUT_MS);
  }

  try {
    purgeCoreRequireCache(choice.file);
    require(choice.file);
  } catch (err) {
    warn("service " + choice.version + " failed to load: " + (err && err.message));
    if (!choice.cached) throw err;
    if (healthTimer) clearTimeout(healthTimer);
    rejectVersion(cacheDir, state, choice.version);
    if (global.axotubeListenStarted) {
      process.exit(1);
    }
    var fallbackChoice = { version: shippedVersion, file: SHIPPED_CORE, cached: false };
    if (cacheDir) {
      var promoted = readCache(cacheDir);
      if (
        promoted &&
        compareSemver(promoted.version, shippedVersion) > 0 &&
        state.bad.indexOf(promoted.version) === -1
      ) {
        fallbackChoice = { version: promoted.version, file: promoted.file, cached: true };
      }
    }
    choice = fallbackChoice;
    global.axotubeServiceVersion = choice.version;
    global.axotubeServiceActiveFile = path.basename(choice.file);
    state.activeFile = path.basename(choice.file);
    if (choice.cached) {
      state.pending = choice.version;
      state.attempts = 1;
      healthTimer = setTimeout(function () {
        if (healthy) return;
        warn("service " + choice.version + " did not answer within " + HEALTH_TIMEOUT_MS / 1000 + "s; restarting");
        process.exit(1);
      }, HEALTH_TIMEOUT_MS);
    } else {
      healthTimer = null;
    }
    if (cacheDir) saveState(cacheDir, state);
    log("starting " + (choice.cached ? ("previous core " + choice.version) : "the shipped core") + " in its place");
    try {
      purgeCoreRequireCache(choice.file);
      require(choice.file);
    } catch (fallbackErr) {
      if (healthTimer) {
        clearTimeout(healthTimer);
        healthTimer = null;
      }
      if (!choice.cached) throw fallbackErr;
      warn("rollback core " + choice.version + " also failed to load: " + (fallbackErr && fallbackErr.message));
      rejectVersion(cacheDir, state, choice.version);
      choice = { version: shippedVersion, file: SHIPPED_CORE, cached: false };
      global.axotubeServiceVersion = shippedVersion;
      global.axotubeServiceActiveFile = path.basename(SHIPPED_CORE);
      state.activeFile = path.basename(SHIPPED_CORE);
      if (cacheDir) saveState(cacheDir, state);
      purgeCoreRequireCache(SHIPPED_CORE);
      require(SHIPPED_CORE);
    }
  }
}

var skipAutostart =
  (typeof process !== "undefined" && process.env && process.env.AXOTUBE_LOADER_NO_AUTOSTART === "1") ||
  (typeof global !== "undefined" && global.__AXOTUBE_LOADER_NO_AUTOSTART__ === true);

module.exports = {
  selectUserScriptBundle: selectUserScriptBundle,
  hasSafeModeQuery: hasSafeModeQuery,
  isSafeModeFlagSet: isSafeModeFlagSet,
  getWatchdogStatus: getWatchdogStatus,
  detectPackageId: detectPackageId,
  chooseDataDir: chooseDataDir,
  chooseCacheDir: chooseCacheDir,
  isValidCoreFilename: isValidCoreFilename,
  purgeCoreRequireCache: purgeCoreRequireCache,
  readCacheMeta: readCacheMeta,
  readCache: readCache,
  removeCache: removeCache,
  decide: decide,
  loadState: loadState,
  emptyState: emptyState,
  start: start,
  onStart: start
};

// Samsung Tizen's web service host loads service/dist/index.js via require(),
// so require.main !== module on real TVs. Always auto-start unless a unit test
// explicitly opts out via AXOTUBE_LOADER_NO_AUTOSTART.
if (!skipAutostart) {
  start();
}
