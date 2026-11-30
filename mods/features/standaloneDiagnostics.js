// The red key opens the standalone app's diagnostics page on the proxy. It does
// nothing in the normal Tizen module, where there is no proxy to ask.
// Also surfaces per-feature boot timings, error summaries, Safe Mode watchdog state,
// and YouTube TV DOM selector health.
import { checkSelectorHealth } from "../shared/ytSelectors.js";

var KEY_RED = 403;

function proxyBase() {
  if (window.__axotubeProxyUrl) return window.__axotubeProxyUrl;
  if (location.port === "8081") return location.protocol + "//" + location.hostname + ":8081";
  return null;
}

function getBootMetricsSummary() {
  var list = Array.isArray(window.__AXOTUBE_BOOT_METRICS__) ? window.__AXOTUBE_BOOT_METRICS__ : [];
  var selectorHealth =
    typeof checkSelectorHealth === "function"
      ? checkSelectorHealth()
      : window.__AXOTUBE_SELECTOR_HEALTH__ || null;
  var summary = {
    total: list.length,
    ok: 0,
    skipped: 0,
    error: 0,
    deferred: 0,
    totalDurationMs: 0,
    errors: [],
    features: list,
    selectorHealth: selectorHealth,
    safeMode: Boolean(
      (window.__AXOTUBE_BOOT_WATCHDOG__ && typeof window.__AXOTUBE_BOOT_WATCHDOG__.isSafeModeActive === "function" && window.__AXOTUBE_BOOT_WATCHDOG__.isSafeModeActive()) ||
      window.__AXOTUBE_SAFE_MODE__ === true
    ),
    watchdog: window.__AXOTUBE_BOOT_WATCHDOG__ && typeof window.__AXOTUBE_BOOT_WATCHDOG__.getWatchdogState === "function"
      ? window.__AXOTUBE_BOOT_WATCHDOG__.getWatchdogState()
      : null,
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

window.__AXOTUBE_GET_DIAGNOSTICS_SUMMARY__ = getBootMetricsSummary;

window.addEventListener("keydown", function (event) {
  if (event.keyCode !== KEY_RED) return;
  var base = proxyBase();
  if (!base) return;
  event.stopPropagation();
  location.href = base + "/axotube/diagnostics";
}, true);
