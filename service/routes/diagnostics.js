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

var cachedHttpClient = null;
function getDefaultDnsStatus() {
  try {
    if (!cachedHttpClient) {
      cachedHttpClient = require("../httpClient.js");
    }
    if (cachedHttpClient && typeof cachedHttpClient.getDnsStatus === "function") {
      return cachedHttpClient.getDnsStatus();
    }
  } catch (e) {}
  return {
    degraded: false,
    reason: null,
    fallbackActive: false,
    fallbackServer: null,
    lastFailureAt: null,
    failureCount: 0
  };
}

function createModsPingStore() {
  var state = {
    loaded: false,
    version: null,
    ts: null,
    ua: "",
    receivedAt: null,
    count: 0
  };

  function record(payload, fallbackUa) {
    var data = payload && typeof payload === "object" ? payload : {};
    var now = Date.now();
    var tsVal = typeof data.ts === "number" && isFinite(data.ts) ? data.ts : Number(data.ts);
    state.loaded = true;
    state.version = data.version !== undefined && data.version !== null && String(data.version).trim()
      ? String(data.version).trim()
      : "unknown";
    state.ts = isFinite(tsVal) && tsVal > 0 ? tsVal : now;
    state.ua = typeof data.ua === "string" && data.ua.trim()
      ? data.ua.trim()
      : String(fallbackUa || "");
    state.receivedAt = now;
    state.count += 1;
    return getStatus();
  }

  function getStatus() {
    return {
      loaded: state.loaded,
      version: state.version,
      ts: state.ts,
      ua: state.ua,
      receivedAt: state.receivedAt,
      count: state.count
    };
  }

  function reset() {
    state.loaded = false;
    state.version = null;
    state.ts = null;
    state.ua = "";
    state.receivedAt = null;
    state.count = 0;
  }

  return {
    record: record,
    getStatus: getStatus,
    reset: reset
  };
}

var defaultModsPingStore = createModsPingStore();

function readJsonRequestBody(req, limitBytes, callback) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    var keys = Object.keys(req.body);
    if (keys.length > 0 || !req.rawBody) {
      callback(null, req.body);
      return;
    }
  }
  if (Buffer.isBuffer(req.rawBody)) {
    if (req.rawBody.length > limitBytes) {
      var rawOverflowErr = new Error("Payload too large");
      rawOverflowErr.status = 413;
      callback(rawOverflowErr);
      return;
    }
    var rawText = req.rawBody.toString("utf8").trim();
    if (!rawText) {
      callback(null, {});
      return;
    }
    try {
      callback(null, JSON.parse(rawText));
    } catch (e) {
      var rawParseErr = new Error("Invalid JSON");
      rawParseErr.status = 400;
      callback(rawParseErr);
    }
    return;
  }
  var chunks = [];
  var total = 0;
  var overflow = false;
  var done = false;
  function finish(err, value) {
    if (done) return;
    done = true;
    callback(err, value);
  }
  req.on("data", function (chunk) {
    if (done || overflow) return;
    total += chunk.length;
    if (total > limitBytes) {
      overflow = true;
      chunks = [];
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", function () {
    if (overflow) {
      var err = new Error("Payload too large");
      err.status = 413;
      finish(err);
      return;
    }
    var raw = Buffer.concat(chunks).toString("utf8").trim();
    if (!raw) {
      finish(null, {});
      return;
    }
    try {
      finish(null, JSON.parse(raw));
    } catch (e) {
      var parseErr = new Error("Invalid JSON");
      parseErr.status = 400;
      finish(parseErr);
    }
  });
  req.on("error", function () {
    var readErr = new Error("Read error");
    readErr.status = 400;
    finish(readErr);
  });
}

function mountDnsAndModsPingRoutes(app, deps) {
  var d = deps || {};
  var diagnostics = d.diagnostics;
  var getDnsStatus = typeof d.getDnsStatus === "function" ? d.getDnsStatus : getDefaultDnsStatus;
  var modsPingStore = d.modsPingStore || defaultModsPingStore;

  app.get("/api/dns-status", function (_req, res) {
    var status = getDnsStatus() || {};
    var payload = {
      ok: true,
      degraded: !!status.degraded,
      reason: status.reason || null,
      fallbackActive: !!status.fallbackActive,
      fallbackServer: status.fallbackServer || null,
      lastFailureAt: status.lastFailureAt || null,
      failureCount: typeof status.failureCount === "number" ? status.failureCount : 0
    };
    if (payload.degraded) {
      res.setHeader("X-AxoTube-Dns-Fallback", "1");
    }
    res.status(200).json(payload);
  });

  app.get("/api/mods-ping", function (_req, res) {
    var status = modsPingStore.getStatus();
    res.status(200).json({
      ok: true,
      loaded: status.loaded,
      version: status.version,
      ts: status.ts,
      ua: status.ua,
      receivedAt: status.receivedAt,
      count: status.count
    });
  });

  app.post("/api/mods-ping", function (req, res) {
    readJsonRequestBody(req, 8192, function (err, parsed) {
      if (err) {
        if (!res.headersSent) {
          res.status(err.status || 400).json({ ok: false, error: err.message || "Bad request" });
        }
        return;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        res.status(400).json({ ok: false, error: "Invalid payload" });
        return;
      }
      var fallbackUa = req && req.headers ? req.headers["user-agent"] : "";
      var updated = modsPingStore.record(parsed, fallbackUa);
      if (diagnostics && typeof diagnostics.record === "function") {
        diagnostics.record("info", "mods-ping version=" + updated.version);
      }
      res.status(200).json({
        ok: true,
        loaded: updated.loaded,
        version: updated.version,
        ts: updated.ts,
        ua: updated.ua,
        receivedAt: updated.receivedAt,
        count: updated.count
      });
    });
  });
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

  readJsonRequestBody(req, 4096, function (err, parsed) {
    if (err) {
      if (!res.headersSent) {
        res.status(err.status || 400).json({ ok: false, error: err.message || "Bad request" });
      }
      return;
    }
    executeRecovery(parsed || {});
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

  mountDnsAndModsPingRoutes(app, deps);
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
    summary.dns = (typeof deps.getDnsStatus === "function" ? deps.getDnsStatus : getDefaultDnsStatus)();
    summary.modsPing = (deps.modsPingStore || defaultModsPingStore).getStatus();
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
    readJsonRequestBody(req, 8192, function (err, parsed) {
      if (err) {
        if (!res.headersSent) {
          res.status(err.status || 400).json({ ok: false, error: err.message || "Bad request" });
        }
        return;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length === 0) {
        return res.status(400).json({ ok: false, error: "Invalid payload" });
      }
      diagnostics.setApiStats(parsed);
      res.json({ ok: true, apis: diagnostics.getApiStats() });
    });
  });

  app.post("/api/diagnostics/clean-boot", function (req, res) {
    handleCleanBootRequest(req, res, diagnostics, deps.storeDir);
  });

  mountDnsAndModsPingRoutes(app, deps);
}

module.exports = {
  createModsPingStore: createModsPingStore,
  recordModsPing: function (payload, ua) { return defaultModsPingStore.record(payload, ua); },
  getModsPingStatus: function () { return defaultModsPingStore.getStatus(); },
  resetModsPingStatus: function () { return defaultModsPingStore.reset(); },
  mountControlDiagnosticsRoutes: mountControlDiagnosticsRoutes,
  mountProxyDiagnosticsRoutes: mountProxyDiagnosticsRoutes
};
