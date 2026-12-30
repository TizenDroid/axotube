"use strict";

var DEFAULT_MAX_ENTRIES = 24;
var DEFAULT_MAX_BYTES = 12 * 1024 * 1024;

function createRewriteCache(maxEntries, maxBytes) {
  var entryLimit = typeof maxEntries === "number" && maxEntries > 0 ? maxEntries : DEFAULT_MAX_ENTRIES;
  var byteLimit = typeof maxBytes === "number" && maxBytes > 0 ? maxBytes : DEFAULT_MAX_BYTES;
  var map = {};
  var order = [];
  var totalBytes = 0;
  var hits = 0;
  var misses = 0;

  function calcBytes(entry) {
    if (!entry) return 0;
    return (entry.raw ? entry.raw.length : 0) + (entry.gzip ? entry.gzip.length : 0);
  }

  function removeKey(key) {
    if (!Object.prototype.hasOwnProperty.call(map, key)) return;
    totalBytes -= map[key].bytes;
    delete map[key];
    var idx = order.indexOf(key);
    if (idx !== -1) order.splice(idx, 1);
  }

  function touch(key) {
    var idx = order.indexOf(key);
    if (idx !== -1) order.splice(idx, 1);
    order.push(key);
  }

  function get(key) {
    if (Object.prototype.hasOwnProperty.call(map, key)) {
      hits += 1;
      touch(key);
      return map[key];
    }
    misses += 1;
    return null;
  }

  function set(key, entry) {
    if (!key || !entry || (!entry.raw && !entry.gzip)) return false;
    var size = calcBytes(entry);
    if (size > byteLimit) return false;
    if (Object.prototype.hasOwnProperty.call(map, key)) {
      removeKey(key);
    }
    while (order.length >= entryLimit || (totalBytes + size > byteLimit && order.length > 0)) {
      var oldest = order.shift();
      if (oldest !== undefined && Object.prototype.hasOwnProperty.call(map, oldest)) {
        totalBytes -= map[oldest].bytes;
        delete map[oldest];
      }
    }
    if (totalBytes + size > byteLimit) return false;
    var stored = {
      raw: entry.raw || null,
      gzip: entry.gzip || null,
      contentType: entry.contentType || "",
      etag: entry.etag || "",
      bytes: size
    };
    map[key] = stored;
    order.push(key);
    totalBytes += size;
    return true;
  }

  function attachGzip(key, gzBuf) {
    if (!gzBuf || !Object.prototype.hasOwnProperty.call(map, key)) return false;
    var existing = map[key];
    if (existing.gzip) return true;
    var added = gzBuf.length;
    if (existing.bytes + added > byteLimit) return false;
    while (totalBytes + added > byteLimit && order.length > 1) {
      var candidate = order[0];
      if (candidate === key) break;
      order.shift();
      if (Object.prototype.hasOwnProperty.call(map, candidate)) {
        totalBytes -= map[candidate].bytes;
        delete map[candidate];
      }
    }
    if (totalBytes + added > byteLimit) return false;
    existing.gzip = gzBuf;
    existing.bytes += added;
    totalBytes += added;
    return true;
  }

  function clear() {
    map = {};
    order = [];
    totalBytes = 0;
    hits = 0;
    misses = 0;
  }

  function stats() {
    return {
      entries: order.length,
      bytes: totalBytes,
      hits: hits,
      misses: misses,
      maxEntries: entryLimit,
      maxBytes: byteLimit
    };
  }

  return {
    get: get,
    set: set,
    attachGzip: attachGzip,
    clear: clear,
    stats: stats
  };
}

module.exports = {
  REWRITE_CACHE_MAX_ENTRIES: DEFAULT_MAX_ENTRIES,
  REWRITE_CACHE_MAX_BYTES: DEFAULT_MAX_BYTES,
  createRewriteCache: createRewriteCache
};
