"use strict";

var defaultDiagnosticsPage = require("../diagnosticsPage.js").diagnosticsPage;
var updatesModule = require("./updates.js");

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
}

function mountProxyDiagnosticsRoutes(app, deps) {
  var diagnostics = deps.diagnostics;
  var bundleUpdater = deps.bundleUpdater;
  var diagnosticsHtml = deps.diagnosticsPage || defaultDiagnosticsPage;
  var getServiceUpdateStatus = typeof deps.getServiceUpdateStatus === "function"
    ? deps.getServiceUpdateStatus
    : updatesModule.getServiceUpdateStatus;

  // The diagnostics page the red key opens on the TV, and the data it reads. Served
  // from the proxy, so it still works when YouTube's page is not loaded.
  app.get("/axotube/diagnostics", function (req, res) {
    res.type("html").send(diagnosticsHtml);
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
}

module.exports = {
  mountControlDiagnosticsRoutes: mountControlDiagnosticsRoutes,
  mountProxyDiagnosticsRoutes: mountProxyDiagnosticsRoutes
};
