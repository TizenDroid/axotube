"use strict";

var crypto = require("crypto");
var tls = require("tls");

var MIN_VALID_EPOCH = Date.UTC(2024, 0, 1);
var MAX_VALID_EPOCH = Date.UTC(2037, 11, 31);

var CLOCK_SKEW_CODES = {
  CERT_NOT_YET_VALID: true,
  CERT_HAS_EXPIRED: true
};

function resolveNowMs(nowMs) {
  return typeof nowMs === "number" && isFinite(nowMs) ? nowMs : Date.now();
}

function isClockSkewed(nowMs) {
  var now = resolveNowMs(nowMs);
  return now < MIN_VALID_EPOCH;
}

function shouldPersistCert(nowMs) {
  return !isClockSkewed(nowMs);
}

function clampCertNotAfter(ms) {
  if (typeof ms !== "number" || !isFinite(ms)) return MAX_VALID_EPOCH;
  return ms > MAX_VALID_EPOCH ? MAX_VALID_EPOCH : ms;
}

function positiveSerialHex(bytes) {
  var buf;
  if (Buffer.isBuffer(bytes)) {
    buf = new Buffer(bytes.length);
    bytes.copy(buf);
  } else if (typeof bytes === "number" && bytes > 0) {
    buf = crypto.randomBytes(Math.floor(bytes));
  } else if (Array.isArray(bytes) && bytes.length > 0) {
    buf = new Buffer(bytes);
  } else {
    buf = crypto.randomBytes(16);
  }
  if (buf.length === 0) {
    return "01";
  }
  buf[0] = buf[0] & 0x7f;
  var allZero = true;
  for (var i = 0; i < buf.length; i++) {
    if (buf[i] !== 0) {
      allZero = false;
      break;
    }
  }
  if (allZero) {
    buf[buf.length - 1] = 0x01;
  }
  return buf.toString("hex");
}

function acceptUpstreamTls(err, host, cert, nowMs) {
  if (!err || !CLOCK_SKEW_CODES[err.code]) return false;
  if (!isClockSkewed(nowMs)) return false;
  if (!host || !cert) return false;
  try {
    var identityErr = tls.checkServerIdentity(String(host), cert);
    return !identityErr;
  } catch (e) {
    return false;
  }
}

module.exports = {
  MIN_VALID_EPOCH: MIN_VALID_EPOCH,
  MAX_VALID_EPOCH: MAX_VALID_EPOCH,
  isClockSkewed: isClockSkewed,
  shouldPersistCert: shouldPersistCert,
  clampCertNotAfter: clampCertNotAfter,
  positiveSerialHex: positiveSerialHex,
  acceptUpstreamTls: acceptUpstreamTls
};
