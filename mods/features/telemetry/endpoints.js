/**
 * Request URL rules for telemetry. Pure; no side effects.
 *
 * Ad tracking is on by default. Quality-of-experience and attestation stats
 * (/api/stats/qoe, /api/stats/atr) are an optional group that is off by default.
 * /api/stats/watchtime, /api/stats/playback, and /ptracking are intentionally
 * never blocked here so YouTube watch history and resume position always work
 * even when telemetry blocking is enabled.
 * /youtubei/v1/log_event is gated by flags.eventLogging.
 */
export var AD_TELEMETRY_PATHS = ["/pagead/", "/eligibility_check", "/api/stats/ads"];
var EXTRA_AD_TELEMETRY_PATHS = ["/measurement/follow_on/", "doubleclick.net"];

// Event logging (clicks, impressions, interactions). YouTube also uses it to shape home and
// recommendations, so it is blocked only when the setting says so.
export var EVENT_LOG_PATHS = ["/youtubei/v1/log_event"];

export var VIEW_STATS_PATHS = [
  "/api/stats/qoe",
  "/api/stats/atr",
];

function matchesAny(url, paths) {
  for (var i = 0; i < paths.length; i++) {
    if (url.indexOf(paths[i]) !== -1) return true;
  }
  return false;
}

export function shouldBlockRequestUrl(url, flags) {
  if (typeof url !== "string" || !url) return false;
  if (flags.ads && (matchesAny(url, AD_TELEMETRY_PATHS) || matchesAny(url, EXTRA_AD_TELEMETRY_PATHS))) return true;
  if (flags.viewStats && matchesAny(url, VIEW_STATS_PATHS)) return true;
  if (flags.eventLogging && matchesAny(url, EVENT_LOG_PATHS)) return true;
  return false;
}
