// The red key opens the standalone app's diagnostics page on the proxy. It does
// nothing in the normal Tizen module, where there is no proxy to ask.
// Also surfaces per-feature boot timings, error summaries, Safe Mode watchdog state,
// non-fatal diagnostic telemetry, and YouTube TV DOM selector health.
import { configRead } from "../config.js";
import { checkSelectorHealth, hasOpenOverlayInDom, isTextInputActive } from "../shared/ytSelectors.js";
import { isAudioModeActive } from "../chunks/audioModeLazy.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { getDiagErrors } from "../shared/diagTelemetry.js";
import { getProxyUrl, getBootMetrics, getDiagErrors as getRuntimeDiagErrors, getSafeMode, setDiagnosticsSummaryFn, getSelectorHealthState, getBootWatchdog } from "../core/runtimeState.js";
import { getVideoId, getBandwidthEstimate, getPlaybackQuality, getMaxPlaybackQuality } from "../shared/player/controller.js";
import { getResolutionClampInfo } from "./preferredVideoQuality.js";

var KEY_RED = 403;
var initialized = false;
var unregisterKeys = null;
var fallbackKeyDown = null;

function proxyBase() {
  var proxyUrl = typeof getProxyUrl === "function" ? getProxyUrl() : (typeof window !== "undefined" ? window.__axotubeProxyUrl : null);
  if (proxyUrl) return proxyUrl;
  if (location.port === "8081") return location.protocol + "//" + location.hostname + ":8081";
  return null;
}

function getPlaybackTelemetry() {
  var videoId = typeof getVideoId === "function" ? getVideoId() : null;
  var bwRaw = typeof getBandwidthEstimate === "function" ? getBandwidthEstimate() : null;
  var bandwidthBytesPerSec =
    typeof bwRaw === "number" && isFinite(bwRaw) && bwRaw >= 0 ? Math.round(bwRaw) : null;
  var bandwidthMbps =
    bandwidthBytesPerSec !== null
      ? Math.round(((bandwidthBytesPerSec * 8) / 1000000) * 100) / 100
      : null;
  var preferredVideoQuality =
    typeof configRead === "function" ? configRead("preferredVideoQuality") || "auto" : "auto";
  var videoPreferredCodec =
    typeof configRead === "function" ? configRead("videoPreferredCodec") || "auto" : "auto";
  var codecPriority =
    typeof configRead === "function" ? configRead("codecPriority") || "auto" : "auto";
  var currentQuality =
    typeof getPlaybackQuality === "function" ? getPlaybackQuality() : null;
  var maxPlaybackQuality =
    typeof getMaxPlaybackQuality === "function" ? getMaxPlaybackQuality() : null;
  var resolutionClamp =
    typeof getResolutionClampInfo === "function" ? getResolutionClampInfo() : null;
  return {
    videoId: videoId || null,
    bandwidthBytesPerSec: bandwidthBytesPerSec,
    bandwidthMbps: bandwidthMbps,
    preferredVideoQuality: preferredVideoQuality,
    videoPreferredCodec: videoPreferredCodec,
    codecPriority: codecPriority,
    currentQuality: currentQuality || null,
    maxPlaybackQuality: maxPlaybackQuality || null,
    resolutionClamp: resolutionClamp,
  };
}

function getBootMetricsSummary() {
  var metrics = typeof getBootMetrics === "function" ? getBootMetrics() : null;
  var list = Array.isArray(metrics) ? metrics : [];
  var selectorHealth =
    typeof checkSelectorHealth === "function"
      ? checkSelectorHealth()
      : (typeof getSelectorHealthState === "function" ? getSelectorHealthState() : null);
  var watchdogApi = typeof getBootWatchdog === "function" ? getBootWatchdog() : null;
  var nonFatalErrors =
    typeof getDiagErrors === "function"
      ? getDiagErrors()
      : (typeof getRuntimeDiagErrors === "function" && Array.isArray(getRuntimeDiagErrors()))
        ? getRuntimeDiagErrors().slice()
        : [];
  var summary = {
    total: list.length,
    ok: 0,
    skipped: 0,
    error: 0,
    deferred: 0,
    totalDurationMs: 0,
    errors: [],
    nonFatalErrors: nonFatalErrors,
    features: list,
    selectorHealth: selectorHealth,
    safeMode: Boolean(
      (watchdogApi && typeof watchdogApi.isSafeModeActive === "function" && watchdogApi.isSafeModeActive()) ||
      (typeof getSafeMode === "function" && getSafeMode())
    ),
    watchdog: watchdogApi && typeof watchdogApi.getWatchdogState === "function"
      ? watchdogApi.getWatchdogState()
      : null,
    playback: getPlaybackTelemetry(),
  };
  for (var i = 0; i < list.length; i++) {
    var m = list[i];
    if (!m) continue;
    if (summary[m.status] !== undefined) summary[m.status] += 1;
    summary.totalDurationMs += Number(m.durationMs) || 0;
    if (m.status === "error") {
      summary.errors.push({ id: m.id, stage: m.stage, error: m.error || "unknown error" });
    }
  }
  summary.totalDurationMs = Math.round(summary.totalDurationMs * 100) / 100;
  return summary;
}

function onDiagnosticsKeyDown(event) {
  if (!event || event.keyCode !== KEY_RED) return false;
  if (event.isTrusted === false) return false;
  if (typeof isAudioModeActive === "function" && isAudioModeActive()) return false;
  if (typeof isTextInputActive === "function" && isTextInputActive(event, document)) return false;
  if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(document)) return false;
  var redOverride = typeof configRead === "function" ? configRead("remoteKeyRed") : null;
  if (redOverride && redOverride !== "none") return false;
  var base = proxyBase();
  if (!base) return false;
  if (typeof event.preventDefault === "function") event.preventDefault();
  if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
  if (typeof event.stopPropagation === "function") event.stopPropagation();
  location.href = base + "/axotube/diagnostics";
  return { handled: true };
}

export function initStandaloneDiagnostics() {
  if (initialized) return;
  initialized = true;
  if (typeof setDiagnosticsSummaryFn === "function") {
    setDiagnosticsSummaryFn(getBootMetricsSummary);
  }
  if (typeof registerKeyHandler === "function") {
    unregisterKeys = registerKeyHandler({
      id: "standaloneDiagnostics",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.SHORTCUTS : 50,
      events: ["keydown"],
      handler: onDiagnosticsKeyDown,
    });
  } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    fallbackKeyDown = onDiagnosticsKeyDown;
    window.addEventListener("keydown", fallbackKeyDown, true);
  }
}

export function destroyStandaloneDiagnostics() {
  if (!initialized) return;
  initialized = false;
  if (typeof unregisterKeys === "function") {
    try {
      unregisterKeys();
    } catch (e) {}
    unregisterKeys = null;
  }
  if (fallbackKeyDown && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("keydown", fallbackKeyDown, true);
    fallbackKeyDown = null;
  }
}

export function getDiagnosticsSummary() {
  return getBootMetricsSummary();
}

export var destroy = destroyStandaloneDiagnostics;

