/**
 * Request URL rules for telemetry. Pure; no side effects.
 *
 * Ad tracking is on by default. Quality-of-experience stats (/api/stats/qoe)
 * are an optional group that is off by default.
 * /api/stats/atr (attestation reporting), /api/stats/watchtime,
 * /api/stats/playback, and /ptracking are intentionally never blocked here so
 * BotGuard/PO-token attestation, watch history, and resume position always work.
 * /youtubei/v1/ad_break and /youtubei/v1/player/ad_break are gated by flags.adBlock.
 * /youtubei/v1/log_event is gated by flags.eventLogging.
 */
export var AD_TELEMETRY_PATHS = ["/pagead/", "/eligibility_check", "/api/stats/ads"];
var EXTRA_AD_TELEMETRY_PATHS = [
  "/measurement/follow_on/",
  "doubleclick.net",
  "/pcs/activeview",
  "googleadservices.com/pagead/",
];

export var AD_BREAK_PATHS = ["/youtubei/v1/ad_break", "/youtubei/v1/player/ad_break"];

// Event logging (clicks, impressions, interactions). YouTube also uses it to shape home and
// recommendations, so it is blocked only when the setting says so.
export var EVENT_LOG_PATHS = ["/youtubei/v1/log_event"];

export var VIEW_STATS_PATHS = [
  "/api/stats/qoe",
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
  if (flags.adBlock && matchesAny(url, AD_BREAK_PATHS)) return true;
  if (flags.viewStats && matchesAny(url, VIEW_STATS_PATHS)) return true;
  if (flags.eventLogging && matchesAny(url, EVENT_LOG_PATHS)) return true;
  return false;
}
