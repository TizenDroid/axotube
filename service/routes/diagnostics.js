"use strict";

var cachedDefaultDiagnosticsPage = null;
function getDefaultDiagnosticsPage() {
  if (cachedDefaultDiagnosticsPage === null) {
    cachedDefaultDiagnosticsPage = require("../diagnosticsPage.js").diagnosticsPage;
  }
  return cachedDefaultDiagnosticsPage;
}
var updatesModule = require("./updates.js");
var os = require("os");
var cachedCleanBoot = null;
function getCleanBootModule() {
  if (!cachedCleanBoot) {
    cachedCleanBoot = require("../shared/cleanBootRecovery.cjs");
  }
  return cachedCleanBoot;
}

function handleCleanBootRequest(req, res, diagnostics, storeDir) {
  var dataDir = storeDir || global.axotubeDataDir || os.tmpdir();
  function executeRecovery(body) {
    var dryRun = !!(body && body.dryRun === true);
    try {
      var cleanBoot = getCleanBootModule();
      var result = cleanBoot.runCleanBootRecovery({
        dataDir: dataDir,
        dryRun: dryRun
      });
      if (diagnostics && typeof diagnostics.record === "function") {
        diagnostics.record(
          "info",
          "clean-boot recovery " + (dryRun ? "(dry-run) " : "") + "completed: removed " +
            (result && result.removedFiles ? result.removedFiles.length : 0) + " item(s)"
        );
      }
      res.json({ ok: true, result: result });
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({ ok: false, error: err && err.message ? err.message : "Clean-boot recovery failed" });
      }
    }
  }

  if (req.body && typeof req.body === "object") {
    executeRecovery(req.body);
    return;
  }
  var chunks = [];
  var total = 0;
  var overflow = false;
  req.on("data", function (chunk) {
    total += chunk.length;
    if (total > 4096) {
      overflow = true;
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", function () {
    if (overflow) return res.status(413).json({ ok: false, error: "Payload too large" });
    var raw = Buffer.concat(chunks).toString("utf8").trim();
    if (!raw) {
      executeRecovery({});
      return;
    }
    try {
      executeRecovery(JSON.parse(raw));
    } catch (e) {
      res.status(400).json({ ok: false, error: "Invalid JSON" });
    }
  });
  req.on("error", function () {
    if (!res.headersSent) res.status(400).json({ ok: false, error: "Read error" });
  });
}

function mountControlDiagnosticsRoutes(app, deps) {
  var diagnostics = deps.diagnostics;

  // The same data as the TV's diagnostics page, for the phone.
  app.get("/api/diagnostics", function (req, res) {
    res.json(diagnostics.summary());
  });

  // Every error and log line as plain text, for copying or reading on a phone.
  app.get("/api/diagnostics/export", function (req, res) {
    res.type("text/plain; charset=utf-8").send(diagnostics.exportText(diagnostics.lanAddress()));
  });

  // The QR code of the export link, as a GIF.
  app.get("/api/diagnostics/qr", function (req, res) {
    var gif = diagnostics.qrGif();
    if (!gif) {
      return res.status(503).type("text/plain").send("No LAN address: the TV is not on a network.");
    }
    res.type("image/gif").send(gif);
  });

  app.post("/api/diagnostics/clean-boot", function (req, res) {
    handleCleanBootRequest(req, res, diagnostics, deps.storeDir);
  });
}

function mountProxyDiagnosticsRoutes(app, deps) {
  var diagnostics = deps.diagnostics;
  var bundleUpdater = deps.bundleUpdater;
  var getDiagnosticsHtml = typeof deps.getDiagnosticsPage === "function"
    ? deps.getDiagnosticsPage
    : function () { return deps.diagnosticsPage || getDefaultDiagnosticsPage(); };
  var getServiceUpdateStatus = typeof deps.getServiceUpdateStatus === "function"
    ? deps.getServiceUpdateStatus
    : updatesModule.getServiceUpdateStatus;

  // The diagnostics page the red key opens on the TV, and the data it reads. Served
  // from the proxy, so it still works when YouTube's page is not loaded.
  app.get("/axotube/diagnostics", function (req, res) {
    res.type("html").send(getDiagnosticsHtml());
  });

  app.get("/axotube/diagnostics.json", function (req, res) {
    if (bundleUpdater && typeof bundleUpdater.status === "function") {
      diagnostics.setBundle(bundleUpdater.status());
    }
    var serviceStatus = getServiceUpdateStatus();
    if (serviceStatus) diagnostics.setServiceUpdate(serviceStatus);
    var summary = diagnostics.summary();
    // The phone-readable report and its QR code. Null when the TV has no LAN address.
    summary.exportUrl = diagnostics.exportUrl();
    res.json(summary);
  });

  // The same report as plain text, for the page's copy button (same origin as the page).
  app.get("/axotube/diagnostics.txt", function (req, res) {
    if (bundleUpdater && typeof bundleUpdater.status === "function") {
      diagnostics.setBundle(bundleUpdater.status());
    }
    var serviceStatus = getServiceUpdateStatus();
    if (serviceStatus) diagnostics.setServiceUpdate(serviceStatus);
    res.type("text/plain; charset=utf-8").send(diagnostics.exportText(diagnostics.lanAddress()));
  });

  // The QR code of the export link, for the page.
  app.get("/axotube/diagnostics/qr", function (req, res) {
    var gif = diagnostics.qrGif();
    if (!gif) return res.status(503).type("text/plain").send("No LAN address");
    res.type("image/gif").send(gif);
  });

  // Lightweight fire-and-forget third-party API latency & status telemetry from
  // the TV userscript (SponsorBlock, DeArrow, Return YouTube Dislike).
  app.post("/axotube/diagnostics/apis", function (req, res) {
    var chunks = [];
    var total = 0;
    var limit = 8192;
    var overflow = false;
    req.on("data", function (chunk) {
      total += chunk.length;
      if (total > limit) {
        overflow = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", function () {
      if (overflow) return res.status(413).json({ ok: false, error: "Payload too large" });
      var raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return res.status(400).json({ ok: false, error: "Empty body" });
      var parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        return res.status(400).json({ ok: false, error: "Invalid JSON" });
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return res.status(400).json({ ok: false, error: "Invalid payload" });
      }
      diagnostics.setApiStats(parsed);
      res.json({ ok: true, apis: diagnostics.getApiStats() });
    });
    req.on("error", function () {
      if (!res.headersSent) res.status(400).json({ ok: false, error: "Read error" });
    });
  });

  app.post("/api/diagnostics/clean-boot", function (req, res) {
    handleCleanBootRequest(req, res, diagnostics, deps.storeDir);
  });
}

module.exports = {
  mountControlDiagnosticsRoutes: mountControlDiagnosticsRoutes,
  mountProxyDiagnosticsRoutes: mountProxyDiagnosticsRoutes
};
