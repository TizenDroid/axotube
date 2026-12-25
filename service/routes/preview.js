"use strict";

var nonTizenLogged = false;

var fs = require("fs");
var path = require("path");
var os = require("os");
var diagnostics = require("../diagnostics.js");

var PREVIEW_FILE = "preview-data.json";
var PUBLISHED_STATE_FILE = "preview-published.json";
var PREVIEW_MIN_GAP_MS = 10 * 60 * 1000 + 15000;
var MAX_PREVIEW_SECTIONS = 20;
var MAX_PREVIEW_TILES_TOTAL = 100;

var _previewPublishTimer = null;

function recordPreviewLog(level, msg) {
  if (level === "error" || level === "warn") console.warn("[Preview] " + msg);
  else console.log("[Preview] " + msg);
  if (diagnostics && typeof diagnostics.record === "function") {
    diagnostics.record(level, "[Preview] " + msg);
  }
}

function getTizenPackageId() {
  if (typeof tizen === "undefined" || !tizen || !tizen.application) return "";
  try {
    if (typeof tizen.application.getAppInfo === "function") {
      var info = tizen.application.getAppInfo();
      if (info && info.packageId) return String(info.packageId);
      if (info && info.id) return String(info.id).split(".")[0];
    }
  } catch (e) {}
  try {
    if (typeof tizen.application.getCurrentApplication === "function") {
      var app = tizen.application.getCurrentApplication();
      var appInfo = app && app.appInfo;
      if (appInfo && appInfo.packageId) return String(appInfo.packageId);
      if (appInfo && appInfo.id) return String(appInfo.id).split(".")[0];
    }
  } catch (e) {}
  return "";
}

function mkdirpSync(dir) {
  var normalized = String(dir || "").split("\\").join("/");
  var parts = normalized.split("/");
  var built = normalized.charAt(0) === "/" ? "" : ".";
  for (var i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    built = built ? built + "/" + parts[i] : "/" + parts[i];
    try {
      if (!fs.existsSync(built)) fs.mkdirSync(built);
    } catch (e) {}
  }
}

function persistentDirCandidates(fallbackDir) {
  var out = [];
  var pkg = getTizenPackageId();
  if (!pkg) {
    var parts = String(__dirname).split("\\").join("/").split("/");
    var idx = parts.indexOf("apps");
    if (idx !== -1 && parts[idx + 1]) pkg = parts[idx + 1];
  }
  if (pkg) {
    if (process.env.HOME) {
      out.push(path.join(process.env.HOME, "apps_rw", pkg, "data"));
    }
    out.push(path.join("/opt/usr/home/owner/apps_rw", pkg, "data"));
    out.push(path.join("/home/owner/apps_rw", pkg, "data"));
    out.push(path.join("/opt/usr/apps", pkg, "data"));
  }
  if (fallbackDir && out.indexOf(fallbackDir) === -1) {
    out.push(fallbackDir);
  }
  var tmp = os.tmpdir();
  if (tmp && out.indexOf(tmp) === -1) {
    out.push(tmp);
  }
  return out;
}

function resolvePersistentPreviewDir(fallbackDir) {
  var list = persistentDirCandidates(fallbackDir);
  // First prefer a candidate that already has preview-data.json
  for (var i = 0; i < list.length; i++) {
    try {
      if (fs.existsSync(path.join(list[i], PREVIEW_FILE))) {
        fs.accessSync(list[i], ((fs["constants"] && typeof fs["constants"].W_OK === "number") ? fs["constants"].W_OK : fs.W_OK));
        return list[i];
      }
    } catch (e) {}
  }
  // Next prefer the first writable persistent candidate (apps_rw before fallback/tmp)
  for (var j = 0; j < list.length; j++) {
    try {
      mkdirpSync(list[j]);
      fs.accessSync(list[j], ((fs["constants"] && typeof fs["constants"].W_OK === "number") ? fs["constants"].W_OK : fs.W_OK));
      return list[j];
    } catch (e) {}
  }
  return fallbackDir || os.tmpdir();
}

function lastPreviewPublishAt(dir) {
  if (!dir) return 0;
  try {
    var raw = fs.readFileSync(path.join(dir, PUBLISHED_STATE_FILE), "utf8");
    var at = Number(JSON.parse(raw).at);
    return isFinite(at) ? at : 0;
  } catch (e) {
    return 0;
  }
}

function launchPreviewService() {
  if (
    typeof tizen === "undefined" ||
    !tizen ||
    !tizen.application ||
    typeof tizen.application.launchAppControl !== "function"
  ) {
    if (!nonTizenLogged) {
      nonTizenLogged = true;
      recordPreviewLog("info", "tizen.application.launchAppControl unavailable (non-Tizen host)");
    }
    return false;
  }
  var pkgId = getTizenPackageId() || "axotubeapp";
  var serviceId = pkgId + ".PreviewService";
  try {
    tizen.application.launchAppControl(
      new tizen.ApplicationControl(
        "http://tizen.org/appcontrol/operation/pick",
        null,
        "image/jpeg",
        null,
        [new tizen.ApplicationControlData("caller", ["ForegroundApp"])]
      ),
      serviceId,
      function () {
        recordPreviewLog("info", "launched " + serviceId);
      },
      function (err) {
        var msg = err && err.message ? err.message : String(err);
        recordPreviewLog("error", "launchAppControl(" + serviceId + ") failed: " + msg);
      }
    );
    return true;
  } catch (e) {
    recordPreviewLog(
      "error",
      "launchAppControl(" + serviceId + ") threw: " + (e && e.message ? e.message : String(e))
    );
    return false;
  }
}

function clearPreviewPublishTimer() {
  if (_previewPublishTimer) {
    clearTimeout(_previewPublishTimer);
    _previewPublishTimer = null;
  }
}

function schedulePreviewPublish(storeDir) {
  if (_previewPublishTimer) return;
  var waitMs = Math.max(0, lastPreviewPublishAt(storeDir) + PREVIEW_MIN_GAP_MS - Date.now());
  if (!waitMs) {
    launchPreviewService();
    return;
  }
  recordPreviewLog(
    "info",
    "row updated; scheduling PreviewService in " + Math.round(waitMs / 1000) + "s (Samsung 10-min window)"
  );
  _previewPublishTimer = setTimeout(function () {
    _previewPublishTimer = null;
    launchPreviewService();
  }, waitMs);
  if (_previewPublishTimer && typeof _previewPublishTimer.unref === "function") {
    _previewPublishTimer.unref();
  }
}

function validatePreviewPayload(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray(body.sections)) {
    return null;
  }
  if (body.sections.length > MAX_PREVIEW_SECTIONS) {
    return null;
  }
  var tileCount = 0;
  var sections = [];
  for (var i = 0; i < body.sections.length; i++) {
    var sec = body.sections[i];
    if (!sec || typeof sec !== "object" || Array.isArray(sec) || !Array.isArray(sec.tiles)) {
      return null;
    }
    tileCount += sec.tiles.length;
    if (tileCount > MAX_PREVIEW_TILES_TOTAL) {
      return null;
    }
    for (var j = 0; j < sec.tiles.length; j++) {
      var tile = sec.tiles[j];
      if (!tile || typeof tile !== "object" || Array.isArray(tile)) {
        return null;
      }
    }
    sections.push(sec);
  }
  return { data: { sections: sections }, tileCount: tileCount };
}

function loadPreviewStore(previewPath) {
  try {
    var parsed = JSON.parse(fs.readFileSync(previewPath, "utf8"));
    var validated = validatePreviewPayload(parsed);
    if (validated) {
      return validated.data;
    }
  } catch (err) {
    // Missing or corrupt file: fall back cleanly to empty sections.
  }
  return { sections: [] };
}

function savePreviewStore(previewPath, data) {
  var tmpPath = previewPath + ".tmp";
  try {
    mkdirpSync(path.dirname(previewPath));
    var body = JSON.stringify(data);
    fs.writeFileSync(tmpPath, body, { encoding: "utf8", mode: 384 });
    fs.renameSync(tmpPath, previewPath);
    return true;
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (e) {}
    console.warn("Failed to persist Smart Hub preview data:", err.message);
    return false;
  }
}

function createPreviewStore(storeDir) {
  var dir = resolvePersistentPreviewDir(storeDir);
  var previewPath = path.join(dir, PREVIEW_FILE);
  var cached = loadPreviewStore(previewPath);

  return {
    dir: dir,
    path: previewPath,
    get: function () {
      return cached || { sections: [] };
    },
    save: function (data) {
      if (!savePreviewStore(previewPath, data)) return false;
      cached = data;
      return true;
    },
    reload: function () {
      cached = loadPreviewStore(previewPath);
      return cached;
    }
  };
}

function mountPreviewRoutes(app, previewStore, requireApiAuth) {
  // Samsung Smart Hub Preview suggestions cache (served to Tizen preview background service).
  app.post("/axotube/preview/event", function (req, res) {
    var body = req && req.body && typeof req.body === "object" ? req.body : {};
    var level = String(body.level || "INFO").toUpperCase();
    var msg = String(body.message || "").slice(0, 500);
    if (msg) {
      if (level === "ERROR") console.warn(msg);
      else console.log(msg);
      if (diagnostics && typeof diagnostics.record === "function") {
        diagnostics.record(level === "ERROR" ? "error" : "info", "[Preview] " + msg);
      }
    }
    res.json({ ok: true });
  });

  app.get("/axotube/preview.json", function (req, res) {
    res.json(previewStore.get());
  });

  app.post("/axotube/preview", requireApiAuth, function (req, res) {
    var validated = validatePreviewPayload(req.body);
    if (!validated) {
      res.status(400).json({ ok: false, error: "Invalid preview payload: sections array required" });
      return;
    }
    if (!previewStore.save(validated.data)) {
      res.status(503).json({ ok: false, error: "Unable to save preview data" });
      return;
    }
    recordPreviewLog("info", "saved " + validated.tileCount + " tiles to " + previewStore.path);
    schedulePreviewPublish(previewStore.dir || path.dirname(previewStore.path));
    res.json({ ok: true, tileCount: validated.tileCount });
  });
}

module.exports = {
  MAX_PREVIEW_SECTIONS: MAX_PREVIEW_SECTIONS,
  MAX_PREVIEW_TILES_TOTAL: MAX_PREVIEW_TILES_TOTAL,
  validatePreviewPayload: validatePreviewPayload,
  loadPreviewStore: loadPreviewStore,
  savePreviewStore: savePreviewStore,
  createPreviewStore: createPreviewStore,
  mountPreviewRoutes: mountPreviewRoutes,
  clearPreviewPublishTimer: clearPreviewPublishTimer
};
