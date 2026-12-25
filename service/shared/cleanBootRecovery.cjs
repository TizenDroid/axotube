"use strict";

// Pure Node 4.4.3 ES5 Diagnostics Clean-Boot Recovery helper.
// Safely resets corrupted TLS leaf/CA certs, clears stale proxy/bundle caches,
// backs up existing config.json before resetting corrupted JSON to defaults,
// and preserves user auth/cookies unless includeAuth: true is explicitly passed.

var fs = require("fs");
var path = require("path");
var fsUtils = require("./fsUtils.cjs");

var DEFAULT_CERT_FILES = [
  "ca.pem",
  "ca-key.pem",
  "ca.crt",
  "ca.key",
  "leaf.pem",
  "leaf-key.pem",
  "cert.pem",
  "key.pem",
];

var DEFAULT_CERT_SUBDIRS = [
  "certs",
  "tls-certs",
];

var DEFAULT_CACHE_DIRS = [
  "bundle-cache",
  "proxy-cache",
  "cache",
];

var DEFAULT_AUTH_FILES = [
  "auth.json",
  "cookies.json",
  "session.json",
  "tokens.json",
  "oauth.json",
];

function isJsonFileValid(filePath) {
  try {
    var raw = fs.readFileSync(filePath, "utf8");
    var parsed = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed);
  } catch (e) {
    return false;
  }
}

function safeUnlink(filePath, removedFiles, errors, dryRun) {
  try {
    if (!fs.existsSync(filePath)) return false;
    var stat = fs.lstatSync(filePath);
    if (stat.isDirectory()) return false;
    if (!dryRun) {
      fs.unlinkSync(filePath);
    }
    removedFiles.push(filePath);
    return true;
  } catch (e) {
    errors.push("unlink failed (" + filePath + "): " + e.message);
    return false;
  }
}

// Node 4 safe recursive directory cleaner (removes contents, optionally removes dir itself).
function clearDirectoryRecursive(dirPath, removeRoot, removedFiles, errors, dryRun) {
  try {
    if (!fs.existsSync(dirPath)) return;
    var stat = fs.lstatSync(dirPath);
    if (!stat.isDirectory()) return;
    var entries = fs.readdirSync(dirPath);
    for (var i = 0; i < entries.length; i++) {
      var full = path.join(dirPath, entries[i]);
      var entryStat;
      try {
        entryStat = fs.lstatSync(full);
      } catch (e) {
        errors.push("stat failed (" + full + "): " + e.message);
        continue;
      }
      if (entryStat.isDirectory()) {
        clearDirectoryRecursive(full, true, removedFiles, errors, dryRun);
      } else {
        safeUnlink(full, removedFiles, errors, dryRun);
      }
    }
    if (removeRoot && !dryRun) {
      try {
        fs.rmdirSync(dirPath);
      } catch (e) {
        errors.push("rmdir failed (" + dirPath + "): " + e.message);
      }
    }
  } catch (e) {
    errors.push("clearDir failed (" + dirPath + "): " + e.message);
  }
}

function resolveUnderBase(baseDir, entry) {
  if (!entry) return null;
  if (path.isAbsolute(entry)) return entry;
  return path.join(baseDir, entry);
}

function runCleanBootRecovery(options) {
  var opts = options || {};
  var dryRun = opts.dryRun === true;
  var nowTs = typeof opts.now === "function" ? opts.now() : Date.now();
  var timestamp = new Date(nowTs).toISOString();
  var removedFiles = [];
  var preservedFiles = [];
  var errors = [];
  var backupPath = null;
  var configReset = false;
  var authCleared = false;

  var dataDir = opts.dataDir ? path.resolve(String(opts.dataDir)) : "";
  if (!dataDir) {
    return {
      ok: false,
      error: "dataDir is required",
      removedFiles: removedFiles,
      preservedFiles: preservedFiles,
      backupPath: null,
      configReset: false,
      authCleared: false,
      errors: ["dataDir is required"],
      timestamp: timestamp,
    };
  }

  if (!dryRun) {
    try {
      fsUtils.mkdirp(dataDir);
    } catch (e) {
      errors.push("mkdirp failed (" + dataDir + "): " + e.message);
    }
  }

  var certFiles = opts.certFiles || DEFAULT_CERT_FILES;
  var certSubdirs = opts.certSubdirs || DEFAULT_CERT_SUBDIRS;
  var cacheDirs = opts.cacheDirs || DEFAULT_CACHE_DIRS;
  var authFiles = opts.authFiles || DEFAULT_AUTH_FILES;
  var includeAuth = opts.includeAuth === true;
  var forceResetConfig = opts.forceResetConfig === true;
  var defaultConfig = opts.defaultConfig && typeof opts.defaultConfig === "object" ? opts.defaultConfig : {};
  var configFile = opts.configFile ? resolveUnderBase(dataDir, opts.configFile) : path.join(dataDir, "config.json");

  var i;

  // 1. Remove TLS leaf/CA cert files and cert subdirectories
  for (i = 0; i < certFiles.length; i++) {
    var cf = resolveUnderBase(dataDir, certFiles[i]);
    if (cf) safeUnlink(cf, removedFiles, errors, dryRun);
  }
  for (i = 0; i < certSubdirs.length; i++) {
    var cdir = resolveUnderBase(dataDir, certSubdirs[i]);
    if (cdir) clearDirectoryRecursive(cdir, false, removedFiles, errors, dryRun);
  }

  // 2. Clear stale proxy/bundle cache directories
  for (i = 0; i < cacheDirs.length; i++) {
    var dir = resolveUnderBase(dataDir, cacheDirs[i]);
    if (dir) clearDirectoryRecursive(dir, false, removedFiles, errors, dryRun);
  }

  // 3. Validate config.json; back up before resetting corrupted JSON (or when forced)
  if (configFile && fs.existsSync(configFile)) {
    var validConfig = isJsonFileValid(configFile);
    if (!validConfig || forceResetConfig) {
      if (!dryRun) {
        var bakName = configFile + ".bak." + String(nowTs);
        try {
          var existingRaw = fs.readFileSync(configFile);
          fs.writeFileSync(bakName, existingRaw);
          backupPath = bakName;
        } catch (e) {
          errors.push("config backup failed (" + configFile + "): " + e.message);
        }
        try {
          fs.writeFileSync(configFile, JSON.stringify(defaultConfig, null, 2) + "\n", "utf8");
          configReset = true;
        } catch (e) {
          errors.push("config reset failed (" + configFile + "): " + e.message);
        }
      }
    } else {
      preservedFiles.push(configFile);
    }
  }

  // 4. Preserve user auth/cookie files unless includeAuth: true is explicitly passed
  for (i = 0; i < authFiles.length; i++) {
    var af = resolveUnderBase(dataDir, authFiles[i]);
    if (!af || !fs.existsSync(af)) continue;
    if (includeAuth) {
      if (safeUnlink(af, removedFiles, errors, dryRun) && !dryRun) {
        authCleared = true;
      }
    } else {
      preservedFiles.push(af);
    }
  }

  return {
    ok: errors.length === 0,
    dryRun: dryRun,
    removedFiles: removedFiles,
    preservedFiles: preservedFiles,
    backupPath: backupPath,
    configReset: configReset,
    authCleared: authCleared,
    errors: errors,
    timestamp: timestamp,
  };
}

module.exports = {
  DEFAULT_CERT_FILES: DEFAULT_CERT_FILES,
  DEFAULT_CERT_SUBDIRS: DEFAULT_CERT_SUBDIRS,
  DEFAULT_CACHE_DIRS: DEFAULT_CACHE_DIRS,
  DEFAULT_AUTH_FILES: DEFAULT_AUTH_FILES,
  isJsonFileValid: isJsonFileValid,
  runCleanBootRecovery: runCleanBootRecovery,
};
