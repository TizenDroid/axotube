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

var AD_TELEMETRY_DOMAINS = ["doubleclick.net", "googleadservices.com"];

function extractUrlParts(url) {
  var qIdx = url.indexOf("?");
  var hIdx = url.indexOf("#");
  var cut = qIdx !== -1 && (hIdx === -1 || qIdx < hIdx) ? qIdx : hIdx;
  var withoutQuery = cut !== -1 ? url.slice(0, cut) : url;
  var schemeIdx = withoutQuery.indexOf("://");
  if (schemeIdx !== -1) {
    var afterScheme = withoutQuery.slice(schemeIdx + 3);
    var slashIdx = afterScheme.indexOf("/");
    if (slashIdx !== -1) {
      return {
        host: afterScheme.slice(0, slashIdx).toLowerCase(),
        pathname: afterScheme.slice(slashIdx),
      };
    }
    return {
      host: afterScheme.toLowerCase(),
      pathname: "/",
    };
  }
  return { host: "", pathname: withoutQuery };
}

function matchesAny(str, paths) {
  for (var i = 0; i < paths.length; i++) {
    if (str.indexOf(paths[i]) !== -1) return true;
  }
  return false;
}

function matchesHost(host, domains) {
  if (!host) return false;
  for (var i = 0; i < domains.length; i++) {
    var d = domains[i];
    if (host === d || host.slice(-(d.length + 1)) === "." + d) return true;
  }
  return false;
}

export function shouldBlockRequestUrl(url, flags) {
  if (typeof url !== "string" || !url) return false;
  var parts = extractUrlParts(url);
  var pathname = parts.pathname;
  var host = parts.host;
  if (flags.ads) {
    if (matchesAny(pathname, AD_TELEMETRY_PATHS)) return true;
    if (matchesAny(pathname, EXTRA_AD_TELEMETRY_PATHS)) return true;
    if (matchesHost(host, AD_TELEMETRY_DOMAINS)) {
      if (host.indexOf("doubleclick.net") !== -1) return true;
      if (pathname.indexOf("/pagead/") !== -1) return true;
    }
  }
  if (flags.adBlock && matchesAny(pathname, AD_BREAK_PATHS)) return true;
  if (flags.viewStats && matchesAny(pathname, VIEW_STATS_PATHS)) return true;
  if (flags.eventLogging && matchesAny(pathname, EVENT_LOG_PATHS)) return true;
  return false;
}
