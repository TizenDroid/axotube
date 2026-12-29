"use strict";

// Bounded persistent disk cache (L2) for immutable versioned YouTube JS/CSS bundles
// (m=base, m=main, tv-player*.js, versioned CSS). Strictly Node 4.4.4 ES5, zero deps.
// Keyed by SHA-1(cacheKey), stores gzipped payload + tiny JSON metadata sidecar,
// atomic writes (.tmp + rename), fail-open on all I/O errors, byte & entry capped.

var crypto = require("crypto");
var fs = require("fs");
var os = require("os");
var path = require("path");
var mkdirp = require("../shared/fsUtils.cjs").mkdirp;

var DEFAULT_MAX_ENTRIES = 24;
var DEFAULT_MAX_BYTES = 16 * 1024 * 1024;
var DEFAULT_MAX_ENTRY_BYTES = 6 * 1024 * 1024;

function hashKey(key) {
  return crypto.createHash("sha1").update(String(key || "")).digest("hex");
}

function createBundleDiskCache(options) {
  var opts = options || {};
  var maxEntries = typeof opts.maxEntries === "number" && opts.maxEntries > 0 ? Math.floor(opts.maxEntries) : DEFAULT_MAX_ENTRIES;
  var maxBytes = typeof opts.maxBytes === "number" && opts.maxBytes > 0 ? Math.floor(opts.maxBytes) : DEFAULT_MAX_BYTES;
  var maxEntryBytes = typeof opts.maxEntryBytes === "number" && opts.maxEntryBytes > 0 ? Math.floor(opts.maxEntryBytes) : DEFAULT_MAX_ENTRY_BYTES;
  var cacheDir = opts.cacheDir || path.join(os.tmpdir(), "axotube-yt-bundle-cache");
  var disabled = false;
  var dirReady = false;
  var index = {};
  var order = [];
  var totalBytes = 0;
  var hits = 0;
  var misses = 0;
  var writes = 0;
  var evictions = 0;
  var writeInFlight = {};

  function ensureDir() {
    if (disabled || dirReady) return !disabled;
    try {
      mkdirp(cacheDir);
      var writeFlag = fs["constants"] && typeof fs["constants"].W_OK === "number" ? fs["constants"].W_OK : fs.W_OK;
      if (typeof fs.accessSync === "function" && writeFlag !== undefined) {
        fs.accessSync(cacheDir, writeFlag);
      }
      dirReady = true;
      return true;
    } catch (e) {
      if (opts.cacheDir) {
        try {
          cacheDir = path.join(os.tmpdir(), "axotube-yt-bundle-cache");
          mkdirp(cacheDir);
          dirReady = true;
          return true;
        } catch (e2) {}
      }
      disabled = true;
      return false;
    }
  }

  function dataPath(id) {
    return path.join(cacheDir, id + ".gz");
  }

  function metaPath(id) {
    return path.join(cacheDir, id + ".json");
  }

  function removeFiles(id) {
    try { fs.unlink(dataPath(id), function () {}); } catch (e) {}
    try { fs.unlink(metaPath(id), function () {}); } catch (e2) {}
  }

  function removeFromOrder(id) {
    var idx = order.indexOf(id);
    if (idx !== -1) order.splice(idx, 1);
  }

  function touch(id) {
    removeFromOrder(id);
    order.push(id);
  }

  function evictIfNeeded(neededBytes) {
    while ((order.length >= maxEntries || totalBytes + neededBytes > maxBytes) && order.length > 0) {
      var oldest = order.shift();
      if (oldest && Object.prototype.hasOwnProperty.call(index, oldest)) {
        totalBytes -= index[oldest].bytes;
        delete index[oldest];
        evictions += 1;
        removeFiles(oldest);
      }
    }
  }

  // Hydrate metadata index once asynchronously on startup (never blocks .listen()).
  function scanExistingAsync() {
    if (!ensureDir()) return;
    fs.readdir(cacheDir, function (err, files) {
      if (err || !Array.isArray(files)) return;
      var entries = [];
      var remaining = 0;
      for (var i = 0; i < files.length; i++) {
        if (files[i].slice(-5) === ".json") {
          remaining += 1;
        }
      }
      if (remaining === 0) return;
      function finalize() {
        entries.sort(function (a, b) { return a.ts - b.ts; });
        for (var j = 0; j < entries.length; j++) {
          var ent = entries[j];
          if (Object.prototype.hasOwnProperty.call(index, ent.id)) continue;
          if (order.length >= maxEntries || totalBytes + ent.bytes > maxBytes) {
            removeFiles(ent.id);
            evictions += 1;
            continue;
          }
          index[ent.id] = {
            key: ent.key,
            contentType: ent.contentType,
            etag: ent.etag,
            rawLength: ent.rawLength,
            bytes: ent.bytes,
            isGzipped: ent.isGzipped,
            ts: ent.ts
          };
          order.push(ent.id);
          totalBytes += ent.bytes;
        }
      }
      for (var k = 0; k < files.length; k++) {
        (function (fileName) {
          if (fileName.slice(-5) !== ".json") return;
          var id = fileName.slice(0, -5);
          fs.readFile(path.join(cacheDir, fileName), "utf8", function (readErr, raw) {
            if (!readErr && raw) {
              try {
                var parsed = JSON.parse(raw);
                if (parsed && typeof parsed.key === "string" && typeof parsed.bytes === "number" && parsed.bytes > 0) {
                  entries.push({
                    id: id,
                    key: parsed.key,
                    contentType: parsed.contentType || "",
                    etag: parsed.etag || "",
                    rawLength: parsed.rawLength || 0,
                    bytes: parsed.bytes,
                    isGzipped: !!parsed.isGzipped,
                    ts: typeof parsed.ts === "number" ? parsed.ts : 0
                  });
                }
              } catch (e) {}
            }
            remaining -= 1;
            if (remaining === 0) finalize();
          });
        })(files[k]);
      }
    });
  }

  function get(key, callback) {
    var cb = typeof callback === "function" ? callback : function () {};
    if (disabled || !key || !ensureDir()) {
      misses += 1;
      cb(null, null);
      return;
    }
    var id = hashKey(key);
    var meta = Object.prototype.hasOwnProperty.call(index, id) ? index[id] : null;
    if (meta && meta.key !== key) {
      misses += 1;
      cb(null, null);
      return;
    }

    function readData(resolvedMeta) {
      fs.readFile(dataPath(id), function (dataErr, buf) {
        if (dataErr || !buf || buf.length === 0) {
          if (Object.prototype.hasOwnProperty.call(index, id)) {
            totalBytes -= index[id].bytes;
            delete index[id];
            removeFromOrder(id);
          }
          misses += 1;
          cb(null, null);
          return;
        }
        if (!Object.prototype.hasOwnProperty.call(index, id)) {
          evictIfNeeded(buf.length);
          if (totalBytes + buf.length <= maxBytes) {
            index[id] = {
              key: resolvedMeta.key,
              contentType: resolvedMeta.contentType || "",
              etag: resolvedMeta.etag || "",
              rawLength: resolvedMeta.rawLength || 0,
              bytes: buf.length,
              isGzipped: !!resolvedMeta.isGzipped,
              ts: Date.now()
            };
            order.push(id);
            totalBytes += buf.length;
          }
        } else {
          index[id].ts = Date.now();
          touch(id);
        }
        hits += 1;
        cb(null, {
          buf: buf,
          isGzipped: !!resolvedMeta.isGzipped,
          contentType: resolvedMeta.contentType || "",
          etag: resolvedMeta.etag || "",
          rawLength: resolvedMeta.rawLength || 0
        });
      });
    }

    if (meta) {
      readData(meta);
      return;
    }

    // Check disk directly in case entry was written before async startup scan finished.
    fs.readFile(metaPath(id), "utf8", function (metaErr, raw) {
      if (metaErr || !raw) {
        misses += 1;
        cb(null, null);
        return;
      }
      var parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {}
      if (!parsed || parsed.key !== key) {
        misses += 1;
        cb(null, null);
        return;
      }
      readData(parsed);
    });
  }

  function set(key, entry, callback) {
    var cb = typeof callback === "function" ? callback : function () {};
    if (disabled || !key || !entry || !ensureDir()) {
      cb(false);
      return;
    }
    var buf = entry.gzip && Buffer.isBuffer(entry.gzip)
      ? entry.gzip
      : (entry.raw && Buffer.isBuffer(entry.raw) ? entry.raw : null);
    var isGzipped = !!(entry.gzip && Buffer.isBuffer(entry.gzip));
    if (!buf || buf.length === 0 || buf.length > maxEntryBytes || buf.length > maxBytes) {
      cb(false);
      return;
    }
    var id = hashKey(key);
    if (writeInFlight[id]) {
      cb(false);
      return;
    }
    writeInFlight[id] = true;

    var rawLength = entry.raw && Buffer.isBuffer(entry.raw) ? entry.raw.length : (typeof entry.rawLength === "number" ? entry.rawLength : buf.length);
    var metaObj = {
      key: key,
      contentType: entry.contentType || "",
      etag: entry.etag || "",
      rawLength: rawLength,
      bytes: buf.length,
      isGzipped: isGzipped,
      ts: Date.now()
    };
    var tmpData = dataPath(id) + ".tmp";
    var tmpMeta = metaPath(id) + ".tmp";

    fs.writeFile(tmpData, buf, function (err1) {
      if (err1) {
        delete writeInFlight[id];
        try { fs.unlink(tmpData, function () {}); } catch (e) {}
        cb(false);
        return;
      }
      fs.rename(tmpData, dataPath(id), function (err2) {
        if (err2) {
          delete writeInFlight[id];
          try { fs.unlink(tmpData, function () {}); } catch (e2) {}
          cb(false);
          return;
        }
        fs.writeFile(tmpMeta, JSON.stringify(metaObj), "utf8", function (err3) {
          if (err3) {
            delete writeInFlight[id];
            try { fs.unlink(tmpMeta, function () {}); } catch (e3) {}
            cb(false);
            return;
          }
          fs.rename(tmpMeta, metaPath(id), function (err4) {
            delete writeInFlight[id];
            if (err4) {
              try { fs.unlink(tmpMeta, function () {}); } catch (e4) {}
              cb(false);
              return;
            }
            if (Object.prototype.hasOwnProperty.call(index, id)) {
              totalBytes -= index[id].bytes;
              removeFromOrder(id);
            }
            evictIfNeeded(buf.length);
            index[id] = metaObj;
            order.push(id);
            totalBytes += buf.length;
            writes += 1;
            cb(true);
          });
        });
      });
    });
  }

  function clear() {
    var oldOrder = order.slice();
    index = {};
    order = [];
    totalBytes = 0;
    hits = 0;
    misses = 0;
    writes = 0;
    evictions = 0;
    for (var i = 0; i < oldOrder.length; i++) {
      removeFiles(oldOrder[i]);
    }
  }

  function stats() {
    return {
      entries: order.length,
      bytes: totalBytes,
      hits: hits,
      misses: misses,
      writes: writes,
      evictions: evictions,
      maxEntries: maxEntries,
      maxBytes: maxBytes,
      cacheDir: cacheDir,
      disabled: disabled
    };
  }

  if (opts.autoScan !== false) {
    scanExistingAsync();
  }

  return {
    get: get,
    set: set,
    clear: clear,
    stats: stats,
    hashKey: hashKey
  };
}

module.exports = {
  DEFAULT_MAX_ENTRIES: DEFAULT_MAX_ENTRIES,
  DEFAULT_MAX_BYTES: DEFAULT_MAX_BYTES,
  DEFAULT_MAX_ENTRY_BYTES: DEFAULT_MAX_ENTRY_BYTES,
  createBundleDiskCache: createBundleDiskCache
};
