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

var MAX_REHOOKS = 10;
var originals = null;
var buffer = [];
var droppedLines = 0;
var stopFlush = null;
var flushing = false;
var inRelay = false;
var wrappers = {};
var sessionGen = 0;
var rehookCount = 0;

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

// Wraps the console methods that are not ours (any more). Returns how many.
function hookConsole() {
  var hooked = 0;
  METHODS.forEach(function (method) {
    var original = console[method];
    if (typeof original !== "function" || original === wrappers[method]) return;
    var wrapper = function () {
      queue(method, arguments);
      // What replaced our wrapper may still call it: do not send the line twice.
      var nested = inRelay;
      inRelay = true;
      try {
        return original.apply(console, arguments);
      } finally {
        inRelay = nested;
      }
    };
    originals[method] = original;
    wrappers[method] = wrapper;
    console[method] = wrapper;
    hooked += 1;
  });
  return hooked;
}

function flush() {
  // The page can replace the console after we hooked it; its lines would be lost.
  if (originals && rehookCount < MAX_REHOOKS && hookConsole()) {
    rehookCount += 1;
    queue("warn", ["[AxoTube:syslog] the page replaced the console, hooked again"]);
  }
  if (flushing || !buffer.length) return;
  var batch = buffer.splice(0, MAX_BATCH);
  if (droppedLines) {
    batch.unshift({ level: "warn", message: "[AxoTube:syslog] " + droppedLines + " page log lines dropped (buffer full)" });
    droppedLines = 0;
  }
  var gen = sessionGen;
  flushing = true;
  // A failed post drops the batch: logs must never pile up or retry forever.
  fetchWithTimeout(serviceBaseUrl() + "/api/log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: nativeJSONStringify({ lines: batch }),
  })
    .catch(function () {})
    .then(function () {
      if (gen === sessionGen) flushing = false;
    });
}

export function initSyslogRelay() {
  if (originals || typeof console === "undefined") return true;
  sessionGen += 1;
  flushing = false;
  rehookCount = 0;
  originals = {};
  hookConsole();
  // Also while the app is hidden: those lines are often the interesting ones.
  stopFlush = scheduleInterval(FLUSH_MS, flush, { runWhenHidden: true });
  queue("info", ["[AxoTube:syslog] page logs are sent to syslog"]);
  return true;
}

export function destroySyslogRelay() {
  sessionGen += 1;
  flushing = false;
  rehookCount = 0;
  if (stopFlush) {
    stopFlush();
    stopFlush = null;
  }
  if (originals) {
    Object.keys(originals).forEach(function (method) {
      if (console[method] === wrappers[method]) console[method] = originals[method];
    });
    originals = null;
    wrappers = {};
  }
  buffer = [];
  droppedLines = 0;
  return true;
}
