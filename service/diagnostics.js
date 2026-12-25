"use strict";

var launchSettings = require("./launchSettings.js");
var certGuard = require("./shared/certGuard.cjs");

// What the launcher and the proxy did recently, for the diagnostics page and the
// config page. Kept in memory: it is cleared on restart. Nothing here may hold a
// token, a cookie or a request body; entries are short, fixed sentences.

var MAX_EVENTS = 100;
var MAX_TEXT = 300;
var events = [];
var launchStatus = { state: "idle", reason: "", telemetry: null };
var bundle = { current: null, latest: null, available: false, error: null };
var serviceUpdate = { state: "idle", current: null, latest: null, error: null, checkedAt: null };
var serviceVersion = "unknown";
var startedAt = Date.now();
var KNOWN_APIS = ["sponsorblock", "dearrow", "ryd"];
var bootMetrics = null;
var umpProtection = null;

function emptyApiEntry() {
  return {
    ok: 0,
    fail: 0,
    lastLatencyMs: null,
    lastStatus: null,
    lastCheckedAt: null,
  };
}

var apiStats = {
  sponsorblock: emptyApiEntry(),
  dearrow: emptyApiEntry(),
  ryd: emptyApiEntry(),
};

function record(level, message) {
  events.push({
    t: Date.now(),
    level: level || "info",
    message: String(message || "").slice(0, MAX_TEXT),
  });
  if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
}

function snapshot() {
  return events.slice();
}

function setLaunchStatus(status) {
  launchStatus = {
    state: status.state,
    reason: status.reason || "",
    telemetry: status.telemetry || null,
  };
}

function getLaunchStatus() {
  return {
    state: launchStatus.state,
    reason: launchStatus.reason,
    telemetry: launchStatus.telemetry || null,
  };
}

function uptimeSeconds() {
  return Math.floor((Date.now() - startedAt) / 1000);
}

function setBundle(status) {
  bundle = {
    current: status.current || null,
    latest: status.latest || null,
    available: !!status.available,
    error: status.error || null,
  };
}

function setServiceUpdate(status) {
  if (!status || typeof status !== "object") {
    serviceUpdate = { state: "idle", current: null, latest: null, error: null, checkedAt: null };
    return;
  }
  serviceUpdate = {
    state: status.state || "idle",
    current: status.current || null,
    latest: status.latest || null,
    error: status.error || null,
    checkedAt: typeof status.checkedAt === "number" ? status.checkedAt : null,
  };
}

function setServiceVersion(version) {
  serviceVersion = version || "unknown";
}

function sanitizeApiEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  var ok = typeof raw.ok === "number" && isFinite(raw.ok) && raw.ok >= 0 ? Math.floor(raw.ok) : 0;
  var fail = typeof raw.fail === "number" && isFinite(raw.fail) && raw.fail >= 0 ? Math.floor(raw.fail) : 0;
  var lastLatencyMs =
    typeof raw.lastLatencyMs === "number" && isFinite(raw.lastLatencyMs) && raw.lastLatencyMs >= 0
      ? Math.round(raw.lastLatencyMs)
      : null;
  var lastStatus =
    typeof raw.lastStatus === "number" && isFinite(raw.lastStatus) ? Math.floor(raw.lastStatus) : null;
  var lastCheckedAt =
    typeof raw.lastCheckedAt === "number" && isFinite(raw.lastCheckedAt) ? Math.floor(raw.lastCheckedAt) : null;
  return {
    ok: ok,
    fail: fail,
    lastLatencyMs: lastLatencyMs,
    lastStatus: lastStatus,
    lastCheckedAt: lastCheckedAt,
  };
}

function setApiStats(stats) {
  if (!stats || typeof stats !== "object") return;
  for (var i = 0; i < KNOWN_APIS.length; i++) {
    var key = KNOWN_APIS[i];
    if (stats[key] && typeof stats[key] === "object") {
      var sanitized = sanitizeApiEntry(stats[key]);
      if (sanitized) apiStats[key] = sanitized;
    }
  }
}

function setBootMetrics(list) {
  if (!Array.isArray(list)) {
    bootMetrics = null;
    return;
  }
  var sanitized = [];
  for (var i = 0; i < list.length && sanitized.length < 100; i++) {
    var item = list[i];
    if (!item || typeof item !== "object" || typeof item.id !== "string") continue;
    sanitized.push({
      id: String(item.id).slice(0, 64),
      stage: String(item.stage || "boot").slice(0, 16),
      status: String(item.status || "ok").slice(0, 16),
      durationMs: typeof item.durationMs === "number" && isFinite(item.durationMs) ? Math.round(item.durationMs * 100) / 100 : 0,
      error: item.error ? String(item.error).slice(0, MAX_TEXT) : null,
    });
  }
  bootMetrics = sanitized;
}

function getBootMetrics() {
  return bootMetrics ? bootMetrics.slice() : null;
}

function recordUmpProtectionStatus(status) {
  if (!status || typeof status !== "object") return;
  var code = typeof status.statusCode === "number" && isFinite(status.statusCode)
    ? Math.floor(status.statusCode)
    : null;
  var label = typeof status.statusLabel === "string" ? status.statusLabel.slice(0, 32) : "unknown";
  umpProtection = {
    statusCode: code,
    statusLabel: label,
    recordedAt: Date.now()
  };
}

function getUmpProtectionStatus() {
  if (!umpProtection) return null;
  return {
    statusCode: umpProtection.statusCode,
    statusLabel: umpProtection.statusLabel,
    recordedAt: umpProtection.recordedAt
  };
}

function getApiStats() {
  var out = {};
  for (var i = 0; i < KNOWN_APIS.length; i++) {
    var key = KNOWN_APIS[i];
    var e = apiStats[key] || emptyApiEntry();
    out[key] = {
      ok: e.ok,
      fail: e.fail,
      lastLatencyMs: e.lastLatencyMs,
      lastStatus: e.lastStatus,
      lastCheckedAt: e.lastCheckedAt,
    };
  }
  return out;
}

function getWatchdogStatus() {
  if (typeof global.axotubeGetWatchdogStatus === "function") {
    try {
      return global.axotubeGetWatchdogStatus();
    } catch (err) {
      // Fall back to minimal status below.
    }
  }
  return {
    safeMode: !!global.axotubeSafeMode,
    pending: null,
    attempts: 0,
    crashCount: 0
  };
}

// Everything the diagnostics page shows, as one object.
function summary() {
  var settings = launchSettings.read();
  return {
    service: {
      version: serviceVersion,
      node: process.version,
      uptimeSeconds: uptimeSeconds(),
      update: serviceUpdate,
    },
    bundle: bundle,
    launch: {
      mode: settings.mode,
      debugger: settings.debugger,
      autoFallback: settings.autoFallback || null,
      state: launchStatus.state,
      reason: launchStatus.reason,
      telemetry: launchStatus.telemetry || null,
    },
    clock: certGuard.getClockDiagnostics(),
    watchdog: getWatchdogStatus(),
    umpProtection: getUmpProtectionStatus(),
    apis: getApiStats(),
    bootMetrics: getBootMetrics(),
    events: snapshot(),
  };
}

function formatApiLine(label, entry) {
  if (!entry || (entry.ok === 0 && entry.fail === 0 && entry.lastLatencyMs === null)) {
    return "  " + label + ": idle";
  }
  var latency = entry.lastLatencyMs !== null ? entry.lastLatencyMs + " ms" : "n/a";
  var status = entry.lastStatus !== null ? "HTTP " + entry.lastStatus : "n/a";
  return "  " + label + ": " + latency + " (" + status + ", ok=" + entry.ok + ", fail=" + entry.fail + ")";
}

// The same facts as summary(), as plain text for copying or a phone: versions,
// launch and bundle state, then every recorded event, oldest first, with its time.
// Built only from fixed sentences and the events, so it holds nothing secret.
function exportText(lanAddress) {
  var data = summary();
  var su = data.service.update || {};
  var apis = data.apis || {};
  var lines = [];
  lines.push("axotube diagnostics report");
  lines.push("generated: " + new Date().toISOString());
  lines.push("service: " + data.service.version + " (node " + data.service.node + ", up " + data.service.uptimeSeconds + " s)");
  lines.push("service update: state " + (su.state || "idle") +
    (su.latest ? ", latest " + su.latest : "") +
    (su.error ? ", error " + su.error : ""));
  lines.push("bundle: current " + (data.bundle.current || "?") + ", latest " + (data.bundle.latest || "?") +
    (data.bundle.error ? ", error " + data.bundle.error : ""));
  lines.push("launch: mode " + (data.launch.mode || (data.launch.debugger ? "debugger" : "proxy")) +
    (data.launch.autoFallback ? " (autoFallback=" + data.launch.autoFallback.reason + ")" : "") +
    ", state " + data.launch.state +
    (data.launch.reason ? ", reason " + data.launch.reason : ""));
  var clk = data.clock || certGuard.getClockDiagnostics();
  lines.push("clock: " + (clk.valid ? "ok" : "INVALID") + " (" + (clk.iso || "unknown") + ")");
  var wd = data.watchdog || {};
  lines.push("watchdog: safeMode=" + (wd.safeMode ? "true" : "false") + ", attempts=" + (wd.attempts || 0) + ", crashes=" + (wd.crashCount || 0));
  var ump = data.umpProtection;
  lines.push("umpProtection: " + (ump ? (ump.statusLabel + " (code=" + ump.statusCode + ")") : "unknown"));
  lines.push("apis:");
  lines.push(formatApiLine("sponsorblock", apis.sponsorblock));
  lines.push(formatApiLine("dearrow", apis.dearrow));
  lines.push(formatApiLine("ryd", apis.ryd));
  lines.push("export address: " + (lanAddress || "unknown (no LAN address found)"));
  lines.push("");
  lines.push("events (oldest first):");
  if (data.events.length === 0) lines.push("(none)");
  for (var i = 0; i < data.events.length; i++) {
    var e = data.events[i];
    lines.push(new Date(e.t).toISOString() + " " + e.level + " " + e.message);
  }
  return lines.join("\n") + "\n";
}

// The TV's first IPv4 address off loopback, which a phone on the same network can
// reach. Null when there is none (the TV is not on a network yet).
function lanAddress() {
  var nets = require("os").networkInterfaces();
  var names = Object.keys(nets);
  for (var i = 0; i < names.length; i++) {
    var list = nets[names[i]] || [];
    for (var j = 0; j < list.length; j++) {
      var a = list[j];
      if (a && a.family === "IPv4" && !a.internal) return a.address;
    }
  }
  return null;
}

// The link a phone opens to read the report, and the QR code of that link.
var EXPORT_PORT = 8090;
function exportUrl() {
  var host = lanAddress();
  return host ? "http://" + host + ":" + EXPORT_PORT + "/api/diagnostics/export" : null;
}

// The QR code of the export link as GIF bytes, or null when there is no link or no code.
function qrGif() {
  var link = exportUrl();
  if (!link) return null;
  var qrcodeFn = require("qrcode-npm").qrcode;
  var candidates = [[6, "H"], [8, "M"], [10, "M"], [10, "L"]];
  var qr = null;
  for (var i = 0; i < candidates.length; i++) {
    try {
      var attempt = qrcodeFn(candidates[i][0], candidates[i][1]);
      attempt.addData(link);
      attempt.make();
      qr = attempt;
      break;
    } catch (e) {}
  }
  if (!qr) return null;
  var match = qr.createImgTag(8, 8).match(/src="data:image\/gif;base64,([^"]+)"/);
  return match ? Buffer.from(match[1], "base64") : null;
}

module.exports = {
  exportText: exportText,
  exportUrl: exportUrl,
  qrGif: qrGif,
  lanAddress: lanAddress,
  record: record,
  snapshot: snapshot,
  setLaunchStatus: setLaunchStatus,
  getLaunchStatus: getLaunchStatus,
  uptimeSeconds: uptimeSeconds,
  setBundle: setBundle,
  setServiceUpdate: setServiceUpdate,
  setServiceVersion: setServiceVersion,
  setApiStats: setApiStats,
  getApiStats: getApiStats,
  setBootMetrics: setBootMetrics,
  getBootMetrics: getBootMetrics,
  recordUmpProtectionStatus: recordUmpProtectionStatus,
  getUmpProtectionStatus: getUmpProtectionStatus,
  getWatchdogStatus: getWatchdogStatus,
  summary: summary,
};
