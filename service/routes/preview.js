"use strict";

function triggerPreviewService() {
  if (typeof tizen === "undefined" || !tizen || !tizen.application || typeof tizen.application.launchAppControl !== "function") {
    return;
  }
  try {
    var appId = tizen.application.getCurrentApplication().appInfo.id || "";
    var pkgId = appId.split(".")[0] || "axotubeapp";
    tizen.application.launchAppControl(
      new tizen.ApplicationControl(
        "http://tizen.org/appcontrol/operation/service",
        null, null, null,
        [new tizen.ApplicationControlData("caller", ["ForegroundApp"])]
      ),
      pkgId + ".PreviewService",
      function () {},
      function () {}
    );
  } catch (e) {}
}

var fs = require("fs");
var path = require("path");
var os = require("os");
var diagnostics = require("../diagnostics.js");

var MAX_PREVIEW_SECTIONS = 20;
var MAX_PREVIEW_TILES_TOTAL = 100;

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
  var dir = storeDir || os.tmpdir();
  var previewPath = path.join(dir, "preview-data.json");
  var cached = loadPreviewStore(previewPath);

  return {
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
        diagnostics.record(level === "ERROR" ? "error" : "info", "preview", msg);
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
    triggerPreviewService();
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
  mountPreviewRoutes: mountPreviewRoutes
};
