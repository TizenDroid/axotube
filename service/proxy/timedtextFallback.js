"use strict";

var URL = require("url");

var DEFAULT_MAX_CHUNK_CHARS = 1400;
var DEFAULT_CONCURRENCY = 2;
var DEFAULT_CACHE_MAX = 60;
var TRANSLATE_ENDPOINT = "https://translate.googleapis.com/translate_a/single";

function stripTlangFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  var parsed = URL.parse(rawUrl, true);
  if (!parsed || !parsed.query) return rawUrl;
  var q = parsed.query;
  var nextQuery = {};
  var keys = Object.keys(q);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (k.toLowerCase() === "tlang") continue;
    nextQuery[k] = q[k];
  }
  delete parsed.search;
  parsed.query = nextQuery;
  return URL.format(parsed);
}

function getTlangFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  var parsed = URL.parse(rawUrl, true);
  var tlang = parsed && parsed.query && parsed.query.tlang;
  if (Array.isArray(tlang)) tlang = tlang[0];
  return typeof tlang === "string" ? tlang.trim() : "";
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/gi, function (_m, hex) {
      var code = parseInt(hex, 16);
      return isFinite(code) ? String.fromCharCode(code) : _m;
    })
    .replace(/&#(\d+);/g, function (_m, n) {
      var code = parseInt(n, 10);
      return isFinite(code) ? String.fromCharCode(code) : _m;
    })
    .replace(/&amp;/g, "&");
}

function encodeXmlEntities(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function parseGoogleTranslateResponse(jsonText) {
  var parsed = JSON.parse(jsonText);
  if (!Array.isArray(parsed) || !Array.isArray(parsed[0])) return "";
  var out = [];
  var segments = parsed[0];
  for (var i = 0; i < segments.length; i++) {
    if (Array.isArray(segments[i]) && typeof segments[i][0] === "string") {
      out.push(segments[i][0]);
    }
  }
  return out.join("");
}

function createLruCache(maxEntries) {
  var limit = typeof maxEntries === "number" && maxEntries > 0 ? maxEntries : DEFAULT_CACHE_MAX;
  var map = {};
  var order = [];

  function get(key) {
    if (!Object.prototype.hasOwnProperty.call(map, key)) return null;
    var idx = order.indexOf(key);
    if (idx !== -1) order.splice(idx, 1);
    order.push(key);
    return map[key];
  }

  function set(key, val) {
    if (Object.prototype.hasOwnProperty.call(map, key)) {
      var idx = order.indexOf(key);
      if (idx !== -1) order.splice(idx, 1);
    }
    while (order.length >= limit && order.length > 0) {
      var oldest = order.shift();
      if (oldest !== undefined) delete map[oldest];
    }
    map[key] = val;
    order.push(key);
  }

  function size() {
    return order.length;
  }

  return { get: get, set: set, size: size };
}

function runWithConcurrency(tasks, limit) {
  var maxConc = typeof limit === "number" && limit > 0 ? limit : DEFAULT_CONCURRENCY;
  return new Promise(function (resolve, reject) {
    if (!tasks || tasks.length === 0) {
      resolve([]);
      return;
    }
    var results = new Array(tasks.length);
    var nextIdx = 0;
    var active = 0;
    var completed = 0;
    var failed = false;

    function launch() {
      if (failed) return;
      while (active < maxConc && nextIdx < tasks.length) {
        (function (idx) {
          active += 1;
          Promise.resolve()
            .then(function () { return tasks[idx](); })
            .then(function (res) {
              if (failed) return;
              results[idx] = res;
              active -= 1;
              completed += 1;
              if (completed === tasks.length) {
                resolve(results);
              } else {
                launch();
              }
            })
            .catch(function (err) {
              if (failed) return;
              failed = true;
              reject(err);
            });
        })(nextIdx);
        nextIdx += 1;
      }
    }

    launch();
  });
}

function createTimedtextTranslator(options) {
  var opts = options || {};
  var fetchFn = opts.fetch;
  var agent = opts.agent;
  var maxChunkChars = typeof opts.maxChunkChars === "number" && opts.maxChunkChars > 100
    ? opts.maxChunkChars
    : DEFAULT_MAX_CHUNK_CHARS;
  var concurrency = typeof opts.concurrency === "number" && opts.concurrency > 0
    ? opts.concurrency
    : DEFAULT_CONCURRENCY;
  var cache = createLruCache(opts.cacheMax || DEFAULT_CACHE_MAX);

  function translateChunk(text, targetLang) {
    if (typeof fetchFn !== "function") {
      return Promise.reject(new Error("Missing fetch implementation"));
    }
    var cacheKey = targetLang + "|" + text;
    var cached = cache.get(cacheKey);
    if (cached !== null) return Promise.resolve(cached);

    var url =
      TRANSLATE_ENDPOINT +
      "?client=gtx&sl=auto&tl=" +
      encodeURIComponent(targetLang) +
      "&dt=t&q=" +
      encodeURIComponent(text);

    var fetchOpts = {
      method: "GET",
      timeout: 8000,
      headers: {
        "user-agent": "Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 TV Safari/537.36"
      }
    };
    if (agent) fetchOpts.agent = agent;

    return fetchFn(url, fetchOpts).then(function (res) {
      if (!res || !res.ok) {
        if (res && res.body) {
          try {
            if (typeof res.body.resume === "function") res.body.resume();
            if (typeof res.body.destroy === "function") res.body.destroy();
          } catch (e) {}
        }
        throw new Error("Translate HTTP " + (res ? res.status : "error"));
      }
      return res.text().then(function (body) {
        var translated = parseGoogleTranslateResponse(body);
        if (translated) cache.set(cacheKey, translated);
        return translated || text;
      });
    });
  }

  function translateSegments(segments, targetLang) {
    if (!Array.isArray(segments) || segments.length === 0) {
      return Promise.resolve([]);
    }
    var batches = [];
    var curBatch = [];
    var curLen = 0;

    for (var i = 0; i < segments.length; i++) {
      var seg = String(segments[i] || "");
      var markerLen = 14 + seg.length;
      if (curBatch.length > 0 && curLen + markerLen > maxChunkChars) {
        batches.push(curBatch);
        curBatch = [];
        curLen = 0;
      }
      curBatch.push({ index: i, text: seg });
      curLen += markerLen;
    }
    if (curBatch.length > 0) batches.push(curBatch);

    var translatedOut = new Array(segments.length);
    var tasks = batches.map(function (batch) {
      return function () {
        if (batch.length === 1) {
          var single = batch[0];
          if (!single.text.trim()) {
            translatedOut[single.index] = single.text;
            return Promise.resolve();
          }
          return translateChunk(single.text, targetLang).then(function (res) {
            translatedOut[single.index] = res;
          });
        }
        var sep = "\n@@@";
        var joinedParts = [];
        for (var j = 0; j < batch.length; j++) {
          joinedParts.push(batch[j].text.replace(/\r?\n/g, " "));
        }
        var joined = joinedParts.join(sep + "\n");
        return translateChunk(joined, targetLang).then(function (res) {
          var parts = res.split(/\s*@{2,4}\s*/);
          if (parts.length === batch.length) {
            for (var k = 0; k < batch.length; k++) {
              translatedOut[batch[k].index] = parts[k].trim();
            }
          } else {
            // Fallback: distribute lines or keep original on delimiter mismatch
            var lines = res.split(/\r?\n/);
            for (var m = 0; m < batch.length; m++) {
              translatedOut[batch[m].index] =
                lines[m] !== undefined && lines[m].trim() ? lines[m].trim() : batch[m].text;
            }
          }
        });
      };
    });

    return runWithConcurrency(tasks, concurrency).then(function () {
      return translatedOut;
    });
  }

  function translateJson3Payload(rawText, targetLang) {
    var parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (e) {
      return Promise.reject(new Error("Invalid json3 payload"));
    }
    if (!parsed || !Array.isArray(parsed.events)) {
      return Promise.resolve(rawText);
    }
    var cueIndices = [];
    var cueTexts = [];
    for (var i = 0; i < parsed.events.length; i++) {
      var ev = parsed.events[i];
      if (!ev || !Array.isArray(ev.segs) || ev.segs.length === 0) continue;
      var combined = "";
      for (var j = 0; j < ev.segs.length; j++) {
        if (ev.segs[j] && typeof ev.segs[j].utf8 === "string") {
          combined += ev.segs[j].utf8;
        }
      }
      if (!combined.trim()) continue;
      cueIndices.push(i);
      cueTexts.push(combined);
    }
    if (cueTexts.length === 0) {
      return Promise.resolve(rawText);
    }
    return translateSegments(cueTexts, targetLang).then(function (translated) {
      for (var k = 0; k < cueIndices.length; k++) {
        var evObj = parsed.events[cueIndices[k]];
        var txt = translated[k] !== undefined ? translated[k] : cueTexts[k];
        evObj.segs = [{ utf8: txt }];
      }
      return JSON.stringify(parsed);
    });
  }

  function translateXmlPayload(rawText, targetLang) {
    var re = /<(text|p)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    var matches = [];
    var m;
    while ((m = re.exec(rawText)) !== null) {
      matches.push({
        start: m.index,
        end: m.index + m[0].length,
        tag: m[1],
        attrs: m[2],
        inner: m[3],
        plain: decodeXmlEntities(m[3].replace(/<[^>]+>/g, ""))
      });
    }
    if (matches.length === 0) {
      return Promise.resolve(rawText);
    }
    var texts = [];
    for (var i = 0; i < matches.length; i++) {
      texts.push(matches[i].plain);
    }
    return translateSegments(texts, targetLang).then(function (translated) {
      var out = "";
      var cursor = 0;
      for (var j = 0; j < matches.length; j++) {
        var item = matches[j];
        out += rawText.slice(cursor, item.start);
        var tr = translated[j] !== undefined && translated[j] !== "" ? translated[j] : item.plain;
        out += "<" + item.tag + item.attrs + ">" + encodeXmlEntities(tr) + "</" + item.tag + ">";
        cursor = item.end;
      }
      out += rawText.slice(cursor);
      return out;
    });
  }

  function translateTimedtextPayload(rawText, contentType, targetLang) {
    var ct = String(contentType || "").toLowerCase();
    var trimmed = String(rawText || "").trim();
    if (!trimmed || !targetLang) return Promise.resolve(rawText);
    if (ct.indexOf("json") !== -1 || trimmed.charAt(0) === "{") {
      return translateJson3Payload(rawText, targetLang);
    }
    return translateXmlPayload(rawText, targetLang);
  }

  return {
    translateSegments: translateSegments,
    translateJson3Payload: translateJson3Payload,
    translateXmlPayload: translateXmlPayload,
    translateTimedtextPayload: translateTimedtextPayload,
    cacheSize: function () { return cache.size(); }
  };
}

module.exports = {
  stripTlangFromUrl: stripTlangFromUrl,
  getTlangFromUrl: getTlangFromUrl,
  decodeXmlEntities: decodeXmlEntities,
  encodeXmlEntities: encodeXmlEntities,
  parseGoogleTranslateResponse: parseGoogleTranslateResponse,
  createTimedtextTranslator: createTimedtextTranslator
};
