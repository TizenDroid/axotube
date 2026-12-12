"use strict";

var fs = require("fs");
var path = require("path");
var fsUtils = require("./fsUtils.cjs");

// 2024-01-01T00:00:00.000Z - any system clock earlier than this indicates a
// reset/unsynced RTC (commonly 1970-01-01 on cold-booted TVs).
var MIN_VALID_CLOCK_MS = Date.UTC(2024, 0, 1);
var DEFAULT_LEAF_CERT_FILENAME = "axotube-leaf-cert.json";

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
  return isFinite(now) && now >= MIN_VALID_CLOCK_MS;
}

function isCertValidForTime(notBeforeMs, notAfterMs, nowMs) {
  var now = resolveNowMs(nowMs);
  if (!isClockValid(now)) return false;
  var nb = toTimestampMs(notBeforeMs);
  var na = toTimestampMs(notAfterMs);
  if (!isFinite(nb) || !isFinite(na)) return false;
  if (nb < MIN_VALID_CLOCK_MS || na < MIN_VALID_CLOCK_MS) return false;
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

function leafCertFilePath(caDir, filename) {
  var dir = String(caDir || "");
  var name = typeof filename === "string" && filename ? filename : DEFAULT_LEAF_CERT_FILENAME;
  return path.join(dir, name);
}

function loadPersistedLeafCert(caDir, opts) {
  var o = opts || {};
  var now = resolveNowMs(o.nowMs);
  if (!isClockValid(now)) return null;
  if (!caDir) return null;
  var fsMod = o.fs || fs;
  var filePath = leafCertFilePath(caDir, o.filename);
  var raw;
  try {
    if (!fsMod.existsSync(filePath)) return null;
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
  if (!isCertValidForTime(parsed.notBeforeMs, parsed.notAfterMs, now)) {
    return null;
  }
  if (o.hostname && parsed.hostname && String(parsed.hostname) !== String(o.hostname)) {
    return null;
  }
  return parsed;
}

function savePersistedLeafCert(caDir, certData, opts) {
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
  var filePath = leafCertFilePath(caDir, o.filename);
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
  MIN_VALID_CLOCK_MS: MIN_VALID_CLOCK_MS,
  DEFAULT_LEAF_CERT_FILENAME: DEFAULT_LEAF_CERT_FILENAME,
  isClockValid: isClockValid,
  isCertValidForTime: isCertValidForTime,
  shouldPersistCert: shouldPersistCert,
  loadPersistedLeafCert: loadPersistedLeafCert,
  savePersistedLeafCert: savePersistedLeafCert,
  getClockDiagnostics: getClockDiagnostics
};
