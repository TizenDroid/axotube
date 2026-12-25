"use strict";

var URL = require("url");
var httpUtils = require("../shared/httpUtils.cjs");
var toBuffer = httpUtils.toBuffer;

var TIMEDTEXT_CACHE_MAX_ENTRIES = 30;
var TIMEDTEXT_CACHE_TTL_MS = 5 * 60 * 1000;
var TIMEDTEXT_BACKOFF_STEPS_MS = [10000, 30000, 60000];

function isTimedtextTarget(parsedTarget) {
  if (!parsedTarget || typeof parsedTarget.pathname !== "string") return false;
  return parsedTarget.pathname.indexOf("/api/timedtext") !== -1;
}

function createTimedtextGuard(opts) {
  var o = opts || {};
  var maxEntries = typeof o.maxEntries === "number" && o.maxEntries > 0 ? o.maxEntries : TIMEDTEXT_CACHE_MAX_ENTRIES;
  var ttlMs = typeof o.ttlMs === "number" && o.ttlMs > 0 ? o.ttlMs : TIMEDTEXT_CACHE_TTL_MS;
  var nowFn = typeof o.now === "function" ? o.now : function () { return Date.now(); };
  var map = {};
  var order = [];
  var hits = 0;
  var misses = 0;
  var backoffBlocks = 0;
  var consecutive429s = 0;
  var cooldownUntil = 0;

  function buildCacheKey(targetUrl) {
    if (!targetUrl) return null;
    var parsed = typeof targetUrl === "string" ? URL.parse(targetUrl, true) : targetUrl;
    var q = (parsed && parsed.query) || {};
    var v = String(q.v || "").trim();
    if (!v) return null;
    var lang = String(q.lang || "").trim().toLowerCase();
    var tlang = String(q.tlang || "").trim().toLowerCase();
    var kind = String(q.kind || "").trim().toLowerCase();
    var fmt = String(q.fmt || "").trim().toLowerCase();
    return "v=" + v + "&lang=" + lang + "&tlang=" + tlang + "&kind=" + kind + "&fmt=" + fmt;
  }

  function removeKey(key) {
    if (!Object.prototype.hasOwnProperty.call(map, key)) return;
    delete map[key];
    var idx = order.indexOf(key);
    if (idx !== -1) order.splice(idx, 1);
  }

  function pruneExpired(now) {
    for (var i = order.length - 1; i >= 0; i--) {
      var k = order[i];
      var entry = map[k];
      if (!entry || now >= entry.expiresAt) {
        delete map[k];
        order.splice(i, 1);
      }
    }
  }

  function getCached(key) {
    if (!key) {
      misses += 1;
      return null;
    }
    var now = nowFn();
    if (Object.prototype.hasOwnProperty.call(map, key)) {
      var entry = map[key];
      if (entry && now < entry.expiresAt) {
        hits += 1;
        var idx = order.indexOf(key);
        if (idx !== -1) order.splice(idx, 1);
        order.push(key);
        return entry;
      }
      removeKey(key);
    }
    misses += 1;
    return null;
  }

  function setCached(key, entry) {
    if (!key || !entry || !entry.body || entry.body.length === 0) return false;
    var now = nowFn();
    pruneExpired(now);
    if (Object.prototype.hasOwnProperty.call(map, key)) {
      removeKey(key);
    }
    while (order.length >= maxEntries && order.length > 0) {
      var oldest = order.shift();
      if (oldest !== undefined && Object.prototype.hasOwnProperty.call(map, oldest)) {
        delete map[oldest];
      }
    }
    map[key] = {
      body: Buffer.isBuffer(entry.body) ? entry.body : toBuffer(entry.body),
      contentType: entry.contentType || "text/xml; charset=utf-8",
      contentEncoding: entry.contentEncoding || "",
      status: 200,
      cachedAt: now,
      expiresAt: now + ttlMs
    };
    order.push(key);
    return true;
  }

  function parseRetryAfterMs(headerVal, now) {
    if (headerVal === null || headerVal === undefined) return 0;
    var trimmed = String(headerVal).trim();
    if (!trimmed) return 0;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      var secs = parseFloat(trimmed);
      if (isFinite(secs) && secs > 0) return Math.ceil(secs * 1000);
      return 0;
    }
    var dateMs = Date.parse(trimmed);
    if (!isNaN(dateMs) && dateMs > now) {
      return dateMs - now;
    }
    return 0;
  }

  function recordRateLimit(retryAfterHeader) {
    var now = nowFn();
    consecutive429s += 1;
    var delayMs = parseRetryAfterMs(retryAfterHeader, now);
    if (!(delayMs > 0)) {
      var stepIdx = Math.min(consecutive429s - 1, TIMEDTEXT_BACKOFF_STEPS_MS.length - 1);
      delayMs = TIMEDTEXT_BACKOFF_STEPS_MS[stepIdx];
    }
    cooldownUntil = now + delayMs;
    return {
      delayMs: delayMs,
      cooldownUntil: cooldownUntil,
      consecutive429s: consecutive429s
    };
  }

  function recordSuccess() {
    consecutive429s = 0;
    cooldownUntil = 0;
  }

  function getBackoffRemainingMs() {
    var rem = cooldownUntil - nowFn();
    return rem > 0 ? rem : 0;
  }

  function noteBackoffBlock() {
    backoffBlocks += 1;
  }

  function clear() {
    map = {};
    order = [];
    hits = 0;
    misses = 0;
    backoffBlocks = 0;
    consecutive429s = 0;
    cooldownUntil = 0;
  }

  function stats() {
    return {
      entries: order.length,
      maxEntries: maxEntries,
      ttlMs: ttlMs,
      hits: hits,
      misses: misses,
      backoffBlocks: backoffBlocks,
      consecutive429s: consecutive429s,
      backoffRemainingMs: getBackoffRemainingMs()
    };
  }

  return {
    buildCacheKey: buildCacheKey,
    getCached: getCached,
    setCached: setCached,
    recordRateLimit: recordRateLimit,
    recordSuccess: recordSuccess,
    getBackoffRemainingMs: getBackoffRemainingMs,
    noteBackoffBlock: noteBackoffBlock,
    clear: clear,
    stats: stats
  };
}

module.exports = {
  TIMEDTEXT_CACHE_MAX_ENTRIES: TIMEDTEXT_CACHE_MAX_ENTRIES,
  TIMEDTEXT_CACHE_TTL_MS: TIMEDTEXT_CACHE_TTL_MS,
  TIMEDTEXT_BACKOFF_STEPS_MS: TIMEDTEXT_BACKOFF_STEPS_MS,
  isTimedtextTarget: isTimedtextTarget,
  createTimedtextGuard: createTimedtextGuard
};
