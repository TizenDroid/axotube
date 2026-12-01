// Smart Hub Preview Service (axotubeapp.PreviewService).
//
// Dedicated Tizen background service required by Samsung's
// <tizen:metadata key="http://samsung.com/tv/metadata/use.preview" value="bg_service"/>.
// Reads preview-data.json written by StandaloneService (or fetches it from
// 127.0.0.1:8090/axotube/preview.json), publishes it via
// webapis.preview.setPreviewData() (with 16:9 -> 4:3 hqdefault fallback and
// Samsung's 10-minute throttle guard), and exits cleanly so Tizen never kills it.
//
// Written in strict Node 4 ES5 (runs unbundled on Tizen's Node 4.4.3 runtime).
"use strict";

var fs = require("fs");
var os = require("os");
var path = require("path");
var http = require("http");

var PREVIEW_FILE = "preview-data.json";
var STATE_FILE = "preview-published.json";
var MIN_GAP_MS = 10 * 60 * 1000;

var publishedThisRun = false;
var startFallbackTimer = null;
var exitTimer = null;

function report(level, message) {
  try {
    var body = JSON.stringify({
      level: String(level || "INFO"),
      message: "[PreviewService] " + String(message || "")
    });
    var req = http.request({
      host: "127.0.0.1",
      port: 8090,
      path: "/axotube/preview/event",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body)
      }
    });
    req.on("error", function () {});
    req.setTimeout(3000, function () {
      try { req.abort(); } catch (e) {}
    });
    req.end(body);
  } catch (e) {}
}

function candidates() {
  var parts = String(__dirname).split("\\").join("/").split("/");
  var idx = parts.indexOf("apps");
  var pkg = idx !== -1 && parts[idx + 1] ? parts[idx + 1] : "axotubeapp";
  var out = [];
  if (typeof os.tmpdir === "function") {
    try {
      out.push(path.join(os.tmpdir(), PREVIEW_FILE));
    } catch (e) {}
  }
  if (process.env.HOME) {
    out.push(path.join(process.env.HOME, "apps_rw", pkg, "data", PREVIEW_FILE));
  }
  out.push(path.join("/opt/usr/home/owner/apps_rw", pkg, "data", PREVIEW_FILE));
  out.push(path.join("/home/owner/apps_rw", pkg, "data", PREVIEW_FILE));
  out.push(path.join("/opt/usr/apps", pkg, "data", PREVIEW_FILE));
  out.push(path.join(__dirname, "..", "service", "dist", PREVIEW_FILE));
  return out;
}

function readPreviewFromDisk() {
  var list = candidates();
  for (var i = 0; i < list.length; i++) {
    try {
      var raw = fs.readFileSync(list[i], "utf8");
      var data = JSON.parse(raw);
      if (data && data.sections && data.sections.length > 0) {
        return { data: data, raw: raw, dir: path.dirname(list[i]), source: list[i] };
      }
    } catch (e) {}
  }
  return null;
}

function fetchPreviewFromService(cb) {
  var done = false;
  function finish(val) {
    if (done) return;
    done = true;
    cb(val);
  }
  try {
    var req = http.get(
      { host: "127.0.0.1", port: 8090, path: "/axotube/preview.json", timeout: 3000 },
      function (res) {
        var chunks = "";
        res.setEncoding("utf8");
        res.on("data", function (chunk) { chunks += chunk; });
        res.on("end", function () {
          try {
            var data = JSON.parse(chunks);
            if (data && data.sections && data.sections.length > 0) {
              var stateDir = typeof os.tmpdir === "function" ? os.tmpdir() : __dirname;
              finish({ data: data, raw: JSON.stringify(data), dir: stateDir, source: "http://127.0.0.1:8090/axotube/preview.json" });
              return;
            }
          } catch (e) {}
          finish(null);
        });
      }
    );
    req.on("error", function () { finish(null); });
    req.setTimeout(3000, function () {
      try { req.abort(); } catch (e) {}
      finish(null);
    });
  } catch (e) {
    finish(null);
  }
}

function readState(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, STATE_FILE), "utf8")) || {};
  } catch (e) {
    return {};
  }
}

function writeState(dir, raw) {
  try {
    fs.writeFileSync(path.join(dir, STATE_FILE), JSON.stringify({ at: Date.now(), raw: raw }));
  } catch (e) {}
}

function fallbackRaw(raw) {
  return String(raw)
    .split("/mqdefault.jpg").join("/hqdefault.jpg")
    .split('"16by9"').join('"4by3"');
}

function exitSoon() {
  if (exitTimer) clearTimeout(exitTimer);
  exitTimer = setTimeout(function () {
    exitTimer = null;
    try {
      if (typeof tizen !== "undefined" && tizen.application) {
        tizen.application.getCurrentApplication().exit();
      }
    } catch (e) {}
  }, 1500);
}

function publishStored(stored, trigger) {
  if (!stored) {
    report("INFO", "no preview data available yet (trigger=" + trigger + ")");
    exitSoon();
    return;
  }

  var tileCount = 0;
  for (var i = 0; i < stored.data.sections.length; i++) {
    var tiles = stored.data.sections[i] && stored.data.sections[i].tiles;
    if (tiles && tiles.length) tileCount += tiles.length;
  }
  if (tileCount === 0) {
    report("INFO", "preview data has 0 tiles (trigger=" + trigger + ")");
    exitSoon();
    return;
  }

  var state = readState(stored.dir);
  var sinceMs = Date.now() - Number(state.at || 0);

  if (state.raw === stored.raw && trigger === "app") {
    exitSoon();
    return;
  }
  if (sinceMs >= 0 && sinceMs < MIN_GAP_MS) {
    report("INFO", "row changed, waiting " + Math.round((MIN_GAP_MS - sinceMs) / 1000) + "s for Samsung 10-min window (trigger=" + trigger + ")");
    exitSoon();
    return;
  }

  function attempt(rawPayload, label, onFail) {
    try {
      webapis.preview.setPreviewData(
        rawPayload,
        function () {
          writeState(stored.dir, stored.raw);
          report("INFO", "published " + stored.data.sections.length + " sections, " + tileCount + " tiles from " + stored.source + label + " (trigger=" + trigger + ")");
          exitSoon();
        },
        function (err) {
          var msg = err && err.name ? err.name + ": " + err.message : String(err);
          report("ERROR", "setPreviewData failed" + label + " (trigger=" + trigger + "): " + msg);
          if (onFail) onFail();
          else exitSoon();
        }
      );
    } catch (e) {
      report("ERROR", "setPreviewData threw" + label + " (trigger=" + trigger + "): " + (e && e.message ? e.message : String(e)));
      if (onFail) onFail();
      else exitSoon();
    }
  }

  var fallback = fallbackRaw(stored.raw);
  attempt(
    stored.raw,
    "",
    fallback !== stored.raw
      ? function () {
          attempt(fallback, " (4:3 hqdefault fallback)", null);
        }
      : null
  );
}

function publish(trigger) {
  if (publishedThisRun) return;
  publishedThisRun = true;
  if (startFallbackTimer) {
    clearTimeout(startFallbackTimer);
    startFallbackTimer = null;
  }

  var hasPreview =
    typeof webapis !== "undefined" &&
    webapis &&
    webapis.preview &&
    typeof webapis.preview.setPreviewData === "function";

  if (!hasPreview) {
    report("ERROR", "webapis.preview is not available (trigger=" + trigger + ")");
    exitSoon();
    return;
  }

  var diskStored = readPreviewFromDisk();
  if (diskStored) {
    publishStored(diskStored, trigger);
    return;
  }

  fetchPreviewFromService(function (httpStored) {
    publishStored(httpStored, trigger);
  });
}

module.exports.onStart = function () {
  // Some Tizen 4 firmware launches call onStart without onRequest; wait briefly
  // for onRequest, then publish directly if it didn't fire.
  startFallbackTimer = setTimeout(function () {
    publish("start");
  }, 500);
};

module.exports.onRequest = function () {
  var trigger = "system";
  try {
    var req = tizen.application.getCurrentApplication().getRequestedAppControl();
    var data = (req && req.appControl && req.appControl.data) || [];
    for (var i = 0; i < data.length; i++) {
      if (data[i].key === "caller" && data[i].value && data[i].value[0] === "ForegroundApp") {
        trigger = "app";
      }
    }
  } catch (e) {}
  publish(trigger);
};

module.exports.onExit = function () {
  if (startFallbackTimer) {
    clearTimeout(startFallbackTimer);
    startFallbackTimer = null;
  }
  if (exitTimer) {
    clearTimeout(exitTimer);
    exitTimer = null;
  }
};
