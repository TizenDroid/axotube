import { setDiagErrors } from "../core/runtimeState.js";
// Lightweight, ES5-safe throttled diagnostic telemetry for non-fatal errors.
// Caps each tag to at most one entry per THROTTLE_MS (60s) and stores a
// bounded ring buffer on window.__axotubeDiagErrors without console spam.

var THROTTLE_MS = 60000;
var MAX_ENTRIES = 50;
var lastReportedByTag = {};
var ringBuffer = [];

function formatError(err) {
  if (!err) return "unknown error";
  if (typeof err === "string") return err;
  if (typeof err.message === "string" && err.message) return err.message;
  try {
    return String(err);
  } catch (e) {
    return "unknown error";
  }
}

export function reportNonFatal(tag, err) {
  try {
    var key = tag ? String(tag) : "unknown";
    var now = Date.now();
    var prev = lastReportedByTag[key];
    if (typeof prev === "number" && now - prev < THROTTLE_MS) {
      return false;
    }
    lastReportedByTag[key] = now;
    var entry = {
      tag: key,
      message: formatError(err),
      timestamp: now,
    };
    ringBuffer.push(entry);
    if (ringBuffer.length > MAX_ENTRIES) {
      ringBuffer.shift();
    }
    if (typeof setDiagErrors === "function") {
      try {
        setDiagErrors(ringBuffer.slice());
      } catch (e) {}
    }
    return true;
  } catch (e) {
    return false;
  }
}

export function getDiagErrors() {
  return ringBuffer.slice();
}

export function clearDiagErrors() {
  lastReportedByTag = {};
  ringBuffer = [];
  if (typeof setDiagErrors === "function") {
    try {
      setDiagErrors([]);
    } catch (e) {}
  }
}
