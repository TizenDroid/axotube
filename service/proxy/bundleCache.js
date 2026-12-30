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
var MIN_VALID_EPOCH_MS = Date.UTC(2024, 0, 1);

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
  var maxValidTs = 0;
  var sessionIds = {};

  function nextTimestamp(prevTs) {
    var now = Date.now();
    var prev = typeof prevTs === "number" ? prevTs : 0;
    if (now >= MIN_VALID_EPOCH_MS) {
      maxValidTs = Math.max(maxValidTs, now, prev);
      return maxValidTs;
    }
    if (prev >= MIN_VALID_EPOCH_MS) {
      maxValidTs = Math.max(maxValidTs, prev) + 1;
      return maxValidTs;
    }
    if (maxValidTs >= MIN_VALID_EPOCH_MS) {
      maxValidTs += 1;
      return maxValidTs;
    }
    return Math.max(now, prev);
  }

  function persistTimestampAsync(id, meta, onDone) {
    var done = typeof onDone === "function" ? onDone : function () {};
    if (disabled || !id || !meta || writeInFlight[id]) {
      done();
      return;
    }
    var tmpBump = metaPath(id) + ".bump.tmp";
    var payload = {
      key: meta.key,
      contentType: meta.contentType || "",
      etag: meta.etag || "",
      rawLength: meta.rawLength || 0,
      bytes: meta.bytes,
      isGzipped: !!meta.isGzipped,
      ts: meta.ts,
      clockValid: meta.ts >= MIN_VALID_EPOCH_MS
    };
    try {
      fs.writeFile(tmpBump, JSON.stringify(payload), "utf8", function (wErr) {
        if (wErr) {
          try { fs.unlink(tmpBump, function () {}); } catch (e) {}
          done();
          return;
        }
        if (writeInFlight[id]) {
          try { fs.unlink(tmpBump, function () {}); } catch (e2) {}
          done();
          return;
        }
        fs.rename(tmpBump, metaPath(id), function (rErr) {
          if (rErr) {
            try { fs.unlink(tmpBump, function () {}); } catch (e3) {}
          }
          done();
        });
      });
    } catch (e) {
      done();
    }
  }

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
      var jsonIds = {};
      var jsonFiles = [];
      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        if (f.slice(-5) === ".json") {
          jsonIds[f.slice(0, -5)] = true;
          jsonFiles.push(f);
        }
      }
      for (var s = 0; s < files.length; s++) {
        var fileName = files[s];
        if (fileName.slice(-7) === ".gz.tmp") {
          var gzTmpId = fileName.slice(0, -7);
          if (!writeInFlight[gzTmpId]) {
            try { fs.unlink(path.join(cacheDir, fileName), function () {}); } catch (e1) {}
          }
        } else if (fileName.slice(-9) === ".json.tmp") {
          var jsonTmpId = fileName.slice(0, -9);
          if (!writeInFlight[jsonTmpId]) {
            try { fs.unlink(path.join(cacheDir, fileName), function () {}); } catch (e2) {}
          }
        } else if (fileName.slice(-14) === ".json.bump.tmp") {
          var bumpTmpId = fileName.slice(0, -14);
          if (!writeInFlight[bumpTmpId]) {
            try { fs.unlink(path.join(cacheDir, fileName), function () {}); } catch (e3) {}
          }
        } else if (fileName.slice(-4) === ".tmp") {
          var rawTmpId = fileName.slice(0, -4);
          if (!writeInFlight[rawTmpId]) {
            try { fs.unlink(path.join(cacheDir, fileName), function () {}); } catch (e4) {}
          }
        } else if (fileName.slice(-3) === ".gz") {
          var gzId = fileName.slice(0, -3);
          if (!Object.prototype.hasOwnProperty.call(jsonIds, gzId) && !writeInFlight[gzId]) {
            try { fs.unlink(path.join(cacheDir, fileName), function () {}); } catch (e5) {}
          }
        }
      }

      var entries = [];
      var remaining = jsonFiles.length;
      if (remaining === 0) return;

      function finalize() {
        for (var m = 0; m < entries.length; m++) {
          if (entries[m].ts >= MIN_VALID_EPOCH_MS && entries[m].ts > maxValidTs) {
            maxValidTs = entries[m].ts;
          }
        }
        var inProcessOrder = order.slice();
        for (var p = 0; p < inProcessOrder.length; p++) {
          var pid = inProcessOrder[p];
          if (Object.prototype.hasOwnProperty.call(index, pid) && index[pid].ts >= MIN_VALID_EPOCH_MS && index[pid].ts > maxValidTs) {
            maxValidTs = index[pid].ts;
          }
        }
        if (maxValidTs >= MIN_VALID_EPOCH_MS) {
          for (var si = 0; si < inProcessOrder.length; si++) {
            var sid = inProcessOrder[si];
            if (sessionIds[sid] && Object.prototype.hasOwnProperty.call(index, sid) && index[sid].ts < MIN_VALID_EPOCH_MS) {
              maxValidTs += 1;
              index[sid].ts = maxValidTs;
              persistTimestampAsync(sid, index[sid]);
            }
          }
        }

        entries.sort(function (a, b) { return a.ts - b.ts; });
        var filtered = [];
        var filteredBytes = 0;
        for (var j = 0; j < entries.length; j++) {
          var ent = entries[j];
          if (Object.prototype.hasOwnProperty.call(index, ent.id)) continue;
          filtered.push(ent);
          filteredBytes += ent.bytes;
        }

        var startIdx = 0;
        while (
          startIdx < filtered.length &&
          ((filtered.length - startIdx) + inProcessOrder.length > maxEntries || totalBytes + filteredBytes > maxBytes)
        ) {
          var dropped = filtered[startIdx];
          filteredBytes -= dropped.bytes;
          removeFiles(dropped.id);
          evictions += 1;
          startIdx += 1;
        }

        var scannedIds = [];
        for (var k2 = startIdx; k2 < filtered.length; k2++) {
          var kept = filtered[k2];
          if (scannedIds.length + inProcessOrder.length >= maxEntries || totalBytes + kept.bytes > maxBytes) {
            removeFiles(kept.id);
            evictions += 1;
            continue;
          }
          index[kept.id] = {
            key: kept.key,
            contentType: kept.contentType,
            etag: kept.etag,
            rawLength: kept.rawLength,
            bytes: kept.bytes,
            isGzipped: kept.isGzipped,
            ts: kept.ts
          };
          scannedIds.push(kept.id);
          totalBytes += kept.bytes;
        }
        order = scannedIds.concat(inProcessOrder);
      }

      for (var k = 0; k < jsonFiles.length; k++) {
        (function (fileName) {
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
        })(jsonFiles[k]);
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
        var prevTs = Object.prototype.hasOwnProperty.call(index, id)
          ? index[id].ts
          : (typeof resolvedMeta.ts === "number" ? resolvedMeta.ts : 0);
        var nextTs = nextTimestamp(prevTs);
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
              ts: nextTs
            };
            order.push(id);
            totalBytes += buf.length;
            sessionIds[id] = true;
          }
        } else {
          index[id].ts = nextTs;
          sessionIds[id] = true;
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

    var prevTs = Object.prototype.hasOwnProperty.call(index, id) ? index[id].ts : 0;
    var stampedTs = nextTimestamp(prevTs);
    var rawLength = entry.raw && Buffer.isBuffer(entry.raw) ? entry.raw.length : (typeof entry.rawLength === "number" ? entry.rawLength : buf.length);
    var metaObj = {
      key: key,
      contentType: entry.contentType || "",
      etag: entry.etag || "",
      rawLength: rawLength,
      bytes: buf.length,
      isGzipped: isGzipped,
      ts: stampedTs,
      clockValid: stampedTs >= MIN_VALID_EPOCH_MS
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
      fs.writeFile(tmpMeta, JSON.stringify(metaObj), "utf8", function (err2) {
        if (err2) {
          delete writeInFlight[id];
          try { fs.unlink(tmpData, function () {}); } catch (e1) {}
          try { fs.unlink(tmpMeta, function () {}); } catch (e2) {}
          cb(false);
          return;
        }
        fs.rename(tmpData, dataPath(id), function (err3) {
          if (err3) {
            delete writeInFlight[id];
            try { fs.unlink(tmpData, function () {}); } catch (e3) {}
            try { fs.unlink(tmpMeta, function () {}); } catch (e4) {}
            cb(false);
            return;
          }
          fs.rename(tmpMeta, metaPath(id), function (err4) {
            delete writeInFlight[id];
            if (err4) {
              try { fs.unlink(tmpMeta, function () {}); } catch (e5) {}
              removeFiles(id);
              if (Object.prototype.hasOwnProperty.call(index, id)) {
                totalBytes -= index[id].bytes;
                delete index[id];
                removeFromOrder(id);
              }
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
            sessionIds[id] = true;
            if (metaObj.ts < MIN_VALID_EPOCH_MS && (maxValidTs >= MIN_VALID_EPOCH_MS || Date.now() >= MIN_VALID_EPOCH_MS)) {
              var promotedTs = nextTimestamp(metaObj.ts);
              metaObj.ts = promotedTs;
              metaObj.clockValid = promotedTs >= MIN_VALID_EPOCH_MS;
              writes += 1;
              persistTimestampAsync(id, metaObj, function () { cb(true); });
              return;
            }
            if (metaObj.ts >= MIN_VALID_EPOCH_MS && metaObj.ts > maxValidTs) {
              maxValidTs = metaObj.ts;
            }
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
    maxValidTs = 0;
    sessionIds = {};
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
