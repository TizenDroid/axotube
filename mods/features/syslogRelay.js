// Page half of the opt-in syslog output. Off by default: the feature registry only
// runs initSyslogRelay while "syslogEnabled" is on, so a normal start does nothing.
//
// While on, it copies the page's AxoTube console lines (and every warning and error)
// into a small buffer and posts it to the TV service every two seconds
// (POST /api/log on 8090), which sends them to the syslog server. The page cannot
// send UDP itself. The console keeps working as before.
import { getServiceUrl } from "../core/runtimeState.js";
import { fetchWithTimeout } from "../shared/fetch.js";
import { nativeJSONStringify } from "../config.js";
import { scheduleInterval } from "../shared/scheduler.js";

var SERVICE_URL = "http://127.0.0.1:8090";
var FLUSH_MS = 2000;
var MAX_BUFFER = 200;
var MAX_BATCH = 50;
var MAX_LINE_CHARS = 900;
var METHODS = ["log", "info", "debug", "warn", "error"];

var originals = null;
var buffer = [];
var droppedLines = 0;
var stopFlush = null;
var flushing = false;
var inRelay = false;

function serviceBaseUrl() {
  var url = getServiceUrl();
  if (typeof url === "string" && url.trim()) return url.trim().replace(/\/+$/, "");
  return SERVICE_URL;
}

function describe(arg) {
  if (typeof arg === "string") return arg;
  if (arg instanceof Error) return String(arg.name || "Error") + ": " + String(arg.message || "");
  if (arg === null || typeof arg !== "object") return String(arg);
  try {
    return nativeJSONStringify(arg);
  } catch (err) {
    return Object.prototype.toString.call(arg);
  }
}

function formatArgs(args) {
  var parts = [];
  for (var i = 0; i < args.length; i++) parts.push(describe(args[i]));
  var text = parts.join(" ");
  return text.length > MAX_LINE_CHARS ? text.slice(0, MAX_LINE_CHARS) + "..." : text;
}

// YouTube's own console is noisy: plain lines are only sent when they are ours.
function wanted(level, args) {
  if (level === "warn" || level === "error") return true;
  return typeof args[0] === "string" && args[0].indexOf("[AxoTube") === 0;
}

function queue(level, args) {
  if (inRelay || !wanted(level, args)) return;
  inRelay = true;
  try {
    if (buffer.length >= MAX_BUFFER) {
      buffer.shift();
      droppedLines += 1;
    }
    buffer.push({ level: level, message: formatArgs(args) });
  } catch (err) {
    // Logging is best-effort.
  }
  inRelay = false;
}

function flush() {
  if (flushing || !buffer.length) return;
  var batch = buffer.splice(0, MAX_BATCH);
  if (droppedLines) {
    batch.unshift({ level: "warn", message: "[AxoTube:syslog] " + droppedLines + " page log lines dropped (buffer full)" });
    droppedLines = 0;
  }
  flushing = true;
  // A failed post drops the batch: logs must never pile up or retry forever.
  fetchWithTimeout(serviceBaseUrl() + "/api/log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: nativeJSONStringify({ lines: batch }),
  })
    .catch(function () {})
    .then(function () {
      flushing = false;
    });
}

export function initSyslogRelay() {
  if (originals || typeof console === "undefined") return true;
  originals = {};
  METHODS.forEach(function (method) {
    var original = console[method];
    if (typeof original !== "function") return;
    originals[method] = original;
    console[method] = function () {
      queue(method, arguments);
      return original.apply(console, arguments);
    };
  });
  // Also while the app is hidden: those lines are often the interesting ones.
  stopFlush = scheduleInterval(FLUSH_MS, flush, { runWhenHidden: true });
  queue("info", ["[AxoTube:syslog] page logs are sent to syslog"]);
  return true;
}

export function destroySyslogRelay() {
  if (stopFlush) {
    stopFlush();
    stopFlush = null;
  }
  if (originals) {
    Object.keys(originals).forEach(function (method) {
      console[method] = originals[method];
    });
    originals = null;
  }
  buffer = [];
  droppedLines = 0;
  return true;
}
