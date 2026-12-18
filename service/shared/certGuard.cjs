"use strict";

var fs = require("fs");
var path = require("path");
var fsUtils = require("./fsUtils.cjs");

// 2024-01-01T00:00:00.000Z - any system clock earlier than this indicates a
// reset/unsynced RTC (commonly 1970-01-01 on cold-booted TVs).
var MIN_VALID_EPOCH_MS = Date.UTC(2024, 0, 1);
var MIN_VALID_CLOCK_MS = MIN_VALID_EPOCH_MS;
var DEFAULT_LEAF_CERT_FILENAME = "axotube-leaf-cert.json";
var DEFAULT_CA_CERT_FILENAME = "axotube-ca-cert.json";

function toTimestampMs(value) {
  if (typeof value === "number") {
    return isFinite(value) ? value : NaN;
  }
  if (value instanceof Date) {
    var t = value.getTime();
    return isFinite(t) ? t : NaN;
  }
  if (typeof value === "string" && value.trim()) {
    var num = Number(value);
    if (isFinite(num) && num > 0) return num;
    var parsed = Date.parse(value);
    return isFinite(parsed) ? parsed : NaN;
  }
  return NaN;
}

function resolveNowMs(nowMs) {
  if (nowMs === undefined || nowMs === null) return Date.now();
  return toTimestampMs(nowMs);
}

function isClockValid(nowMs) {
  var now = resolveNowMs(nowMs);
  return isFinite(now) && now >= MIN_VALID_EPOCH_MS;
}

function isCertValidForTime(notBeforeMs, notAfterMs, nowMs) {
  var now = resolveNowMs(nowMs);
  if (!isClockValid(now)) return false;
  var nb = toTimestampMs(notBeforeMs);
  var na = toTimestampMs(notAfterMs);
  if (!isFinite(nb) || !isFinite(na)) return false;
  if (nb < MIN_VALID_EPOCH_MS || na < MIN_VALID_EPOCH_MS) return false;
  if (na <= nb) return false;
  return now >= nb && now <= na;
}

function shouldPersistCert(certMeta, nowMs) {
  var now = resolveNowMs(nowMs);
  if (!isClockValid(now)) return false;
  if (!certMeta || typeof certMeta !== "object") return false;
  var nb = certMeta.notBeforeMs !== undefined ? certMeta.notBeforeMs : certMeta.notBefore;
  var na = certMeta.notAfterMs !== undefined ? certMeta.notAfterMs : certMeta.notAfter;
  if (nb === undefined || na === undefined) return false;
  return isCertValidForTime(nb, na, now);
}

function isFileMtimeValid(filePath, fsMod) {
  var mod = fsMod || fs;
  if (!filePath || !mod || typeof mod.statSync !== "function") return true;
  try {
    var stat = mod.statSync(filePath);
    if (!stat) return false;
    var mtimeMs = NaN;
    if (typeof stat.mtimeMs === "number" && isFinite(stat.mtimeMs)) {
      mtimeMs = stat.mtimeMs;
    } else if (stat.mtime instanceof Date) {
      mtimeMs = stat.mtime.getTime();
    } else if (stat.mtime !== undefined) {
      mtimeMs = toTimestampMs(stat.mtime);
    }
    if (!isFinite(mtimeMs)) return false;
    return mtimeMs >= MIN_VALID_EPOCH_MS;
  } catch (e) {
    return false;
  }
}

function leafCertFilePath(caDir, filename) {
  var dir = String(caDir || "");
  var name = typeof filename === "string" && filename ? filename : DEFAULT_LEAF_CERT_FILENAME;
  return path.join(dir, name);
}

function sanitizeHostFilename(hostname) {
  var clean = String(hostname || "default").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "_");
  if (!clean) clean = "default";
  return "host-" + clean + ".json";
}

function loadPersistedCertRecord(caDir, defaultFilename, opts) {
  var o = opts || {};
  var now = resolveNowMs(o.nowMs);
  if (!isClockValid(now)) return null;
  if (!caDir) return null;
  var fsMod = o.fs || fs;
  var filePath = leafCertFilePath(caDir, o.filename || defaultFilename);
  var raw;
  try {
    if (!fsMod.existsSync(filePath)) return null;
    if (!isFileMtimeValid(filePath, fsMod)) return null;
    raw = fsMod.readFileSync(filePath, "utf8");
  } catch (e) {
    return null;
  }
  var parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  if (typeof parsed.cert !== "string" || !parsed.cert || typeof parsed.key !== "string" || !parsed.key) {
    return null;
  }
  if (parsed.savedAtMs !== undefined) {
    var savedAt = toTimestampMs(parsed.savedAtMs);
    if (!isFinite(savedAt) || savedAt < MIN_VALID_EPOCH_MS) {
      return null;
    }
  }
  var nb = parsed.notBeforeMs !== undefined ? parsed.notBeforeMs : parsed.notBefore;
  var na = parsed.notAfterMs !== undefined ? parsed.notAfterMs : parsed.notAfter;
  if (!isCertValidForTime(nb, na, now)) {
    return null;
  }
  if (o.hostname && parsed.hostname && String(parsed.hostname) !== String(o.hostname)) {
    return null;
  }
  return parsed;
}

function savePersistedCertRecord(caDir, defaultFilename, certData, opts) {
  var o = opts || {};
  var now = resolveNowMs(o.nowMs);
  if (!caDir || !certData || typeof certData !== "object") return false;
  if (typeof certData.cert !== "string" || !certData.cert || typeof certData.key !== "string" || !certData.key) {
    return false;
  }
  if (!shouldPersistCert(certData, now)) return false;
  var fsMod = o.fs || fs;
  var nb = toTimestampMs(certData.notBeforeMs !== undefined ? certData.notBeforeMs : certData.notBefore);
  var na = toTimestampMs(certData.notAfterMs !== undefined ? certData.notAfterMs : certData.notAfter);
  var payload = {
    hostname: certData.hostname ? String(certData.hostname) : "",
    cert: certData.cert,
    key: certData.key,
    notBeforeMs: nb,
    notAfterMs: na,
    savedAtMs: now
  };
  var filePath = leafCertFilePath(caDir, o.filename || defaultFilename);
  try {
    if (!o.fs) {
      fsUtils.mkdirp(caDir);
    } else if (typeof fsMod.existsSync === "function" && !fsMod.existsSync(caDir) && typeof fsMod.mkdirSync === "function") {
      fsMod.mkdirSync(caDir);
    }
    var tmpPath = filePath + ".tmp";
    fsMod.writeFileSync(tmpPath, JSON.stringify(payload), { encoding: "utf8", mode: 384 });
    if (typeof fsMod.renameSync === "function") {
      fsMod.renameSync(tmpPath, filePath);
    } else {
      fsMod.writeFileSync(filePath, JSON.stringify(payload), { encoding: "utf8", mode: 384 });
    }
    return true;
  } catch (e) {
    return false;
  }
}

function loadPersistedLeafCert(caDir, opts) {
  return loadPersistedCertRecord(caDir, DEFAULT_LEAF_CERT_FILENAME, opts);
}

function savePersistedLeafCert(caDir, certData, opts) {
  return savePersistedCertRecord(caDir, DEFAULT_LEAF_CERT_FILENAME, certData, opts);
}

function loadPersistedCaCert(caDir, opts) {
  return loadPersistedCertRecord(caDir, DEFAULT_CA_CERT_FILENAME, opts);
}

function savePersistedCaCert(caDir, certData, opts) {
  return savePersistedCertRecord(caDir, DEFAULT_CA_CERT_FILENAME, certData, opts);
}

// Lazy on-demand host TLS certificate manager.
// Performs ZERO RSA key/certificate generation on construction (safe before server.listen()).
// When Date.now() < MIN_VALID_EPOCH_MS (cold-boot 1970 clock), keeps ephemeral certs strictly
// in memory and never persists them to disk; once NTP syncs, upgrades and persists on demand.
function createLazyHostCertManager(options) {
  var opts = options || {};
  var caDir = opts.caDir || "";
  var fsMod = opts.fs || fs;
  var nowFn = typeof opts.now === "function" ? opts.now : function () { return Date.now(); };
  var generator = typeof opts.generateHostCert === "function" ? opts.generateHostCert : null;

  var memoryCache = {};
  var stats = {
    generatedCount: 0,
    diskHits: 0,
    memoryHits: 0,
    ephemeralCount: 0,
    persistedCount: 0,
    diskWritesSkippedPre2024: 0,
    rejectedInvalidDiskCerts: 0
  };

  function getCertForHost(rawHostname, callOpts) {
    var cOpts = callOpts || {};
    var host = String(rawHostname || "").trim().toLowerCase();
    if (!host) return null;
    var now = cOpts.nowMs !== undefined ? resolveNowMs(cOpts.nowMs) : nowFn();
    var clockValid = isClockValid(now);

    if (Object.prototype.hasOwnProperty.call(memoryCache, host)) {
      var cached = memoryCache[host];
      if (!clockValid && cached.ephemeral) {
        stats.memoryHits += 1;
        return cached;
      }
      if (clockValid && !cached.ephemeral && isCertValidForTime(cached.notBeforeMs, cached.notAfterMs, now)) {
        stats.memoryHits += 1;
        return cached;
      }
      // Clock synced after an ephemeral pre-2024 cert, or cert expired: evict and refresh.
      delete memoryCache[host];
    }

    var filename = sanitizeHostFilename(host);
    if (clockValid && caDir) {
      var filePath = leafCertFilePath(caDir, filename);
      var diskExisted = false;
      try {
        diskExisted = !!(fsMod && typeof fsMod.existsSync === "function" && fsMod.existsSync(filePath));
      } catch (e) {
        diskExisted = false;
      }
      var fromDisk = loadPersistedLeafCert(caDir, {
        filename: filename,
        hostname: host,
        nowMs: now,
        fs: fsMod
      });
      if (fromDisk) {
        var diskEntry = {
          hostname: host,
          cert: fromDisk.cert,
          key: fromDisk.key,
          notBeforeMs: fromDisk.notBeforeMs,
          notAfterMs: fromDisk.notAfterMs,
          ephemeral: false,
          persisted: true,
          source: "disk"
        };
        memoryCache[host] = diskEntry;
        stats.diskHits += 1;
        return diskEntry;
      }
      if (diskExisted) {
        stats.rejectedInvalidDiskCerts += 1;
      }
    }

    var genFn = typeof cOpts.generateHostCert === "function" ? cOpts.generateHostCert : generator;
    if (typeof genFn !== "function") {
      return null;
    }

    var generated = genFn(host, { nowMs: now, clockValid: clockValid });
    if (!generated || typeof generated.cert !== "string" || typeof generated.key !== "string") {
      return null;
    }
    stats.generatedCount += 1;

    var nb = toTimestampMs(generated.notBeforeMs !== undefined ? generated.notBeforeMs : generated.notBefore);
    var na = toTimestampMs(generated.notAfterMs !== undefined ? generated.notAfterMs : generated.notAfter);
    var persisted = false;
    var ephemeral = !clockValid;

    if (clockValid && caDir) {
      persisted = savePersistedLeafCert(caDir, {
        hostname: host,
        cert: generated.cert,
        key: generated.key,
        notBeforeMs: nb,
        notAfterMs: na
      }, {
        filename: filename,
        nowMs: now,
        fs: fsMod
      });
      if (persisted) {
        stats.persistedCount += 1;
      }
    } else if (!clockValid) {
      stats.ephemeralCount += 1;
      stats.diskWritesSkippedPre2024 += 1;
    }

    var entry = {
      hostname: host,
      cert: generated.cert,
      key: generated.key,
      notBeforeMs: isFinite(nb) ? nb : now,
      notAfterMs: isFinite(na) ? na : now,
      ephemeral: ephemeral,
      persisted: persisted,
      source: ephemeral ? "ephemeral" : "generated"
    };
    memoryCache[host] = entry;
    return entry;
  }

  function clearMemoryCache() {
    memoryCache = {};
  }

  function getStats() {
    return {
      generatedCount: stats.generatedCount,
      diskHits: stats.diskHits,
      memoryHits: stats.memoryHits,
      ephemeralCount: stats.ephemeralCount,
      persistedCount: stats.persistedCount,
      diskWritesSkippedPre2024: stats.diskWritesSkippedPre2024,
      rejectedInvalidDiskCerts: stats.rejectedInvalidDiskCerts,
      cachedHosts: Object.keys(memoryCache)
    };
  }

  return {
    getCertForHost: getCertForHost,
    clearMemoryCache: clearMemoryCache,
    getStats: getStats
  };
}

function getClockDiagnostics(nowMs) {
  var now = resolveNowMs(nowMs);
  var valid = isClockValid(now);
  var iso = "";
  try {
    iso = isFinite(now) ? new Date(now).toISOString() : "";
  } catch (e) {
    iso = "";
  }
  return {
    valid: valid,
    nowMs: isFinite(now) ? now : 0,
    iso: iso,
    minValidIso: "2024-01-01T00:00:00.000Z"
  };
}

module.exports = {
  MIN_VALID_EPOCH_MS: MIN_VALID_EPOCH_MS,
  MIN_VALID_CLOCK_MS: MIN_VALID_CLOCK_MS,
  DEFAULT_LEAF_CERT_FILENAME: DEFAULT_LEAF_CERT_FILENAME,
  DEFAULT_CA_CERT_FILENAME: DEFAULT_CA_CERT_FILENAME,
  isClockValid: isClockValid,
  isCertValidForTime: isCertValidForTime,
  isFileMtimeValid: isFileMtimeValid,
  shouldPersistCert: shouldPersistCert,
  loadPersistedLeafCert: loadPersistedLeafCert,
  savePersistedLeafCert: savePersistedLeafCert,
  loadPersistedCaCert: loadPersistedCaCert,
  savePersistedCaCert: savePersistedCaCert,
  createLazyHostCertManager: createLazyHostCertManager,
  getClockDiagnostics: getClockDiagnostics
};
