// Centralized signed-out WEB InnerTube client helper (strict ES5 / Chromium 38-47 safe).
// Shared by liveChat, gifComments, creatorHearts, originalTitles, and other features
// that query /youtubei/v1/* endpoints.

export var WEB_CLIENT_NAME = "WEB";
export var WEB_CLIENT_VERSION = "2.20250401.00.00";

function getLocationSafe() {
  try {
    return typeof window !== "undefined" && window.location ? window.location : null;
  } catch (e) {
    return null;
  }
}

export function resolveInnertubeUrl(endpoint, query) {
  var ep = String(endpoint || "next").replace(/^\/+/, "");
  var suffix = "/youtubei/v1/" + ep + (query ? (query.charAt(0) === "?" ? query : "?" + query) : "?prettyPrint=false");
  var loc = getLocationSafe();
  if (!loc || !loc.hostname) return suffix;
  var host = String(loc.hostname).toLowerCase();
  if (host === "www.youtube.com" || host === "youtube.com" || host === "m.youtube.com" || host === "tv.youtube.com") {
    return suffix;
  }
  return "https://www.youtube.com" + suffix;
}

export function buildWebContext(overrides) {
  var client = {
    clientName: WEB_CLIENT_NAME,
    clientVersion: WEB_CLIENT_VERSION,
  };
  if (overrides && typeof overrides === "object") {
    var keys = Object.keys(overrides);
    for (var i = 0; i < keys.length; i++) {
      client[keys[i]] = overrides[keys[i]];
    }
  }
  return { client: client };
}

export function postWebInnertube(endpoint, payload, opts) {
  var options = opts || {};
  var fetchFn = typeof options.fetch === "function"
    ? options.fetch
    : (typeof fetch === "function" ? fetch : null);
  if (!fetchFn) {
    return Promise.resolve(null);
  }
  var url = options.url || resolveInnertubeUrl(endpoint, options.query);
  var body = {};
  if (payload && typeof payload === "object") {
    var pKeys = Object.keys(payload);
    for (var i = 0; i < pKeys.length; i++) {
      body[pKeys[i]] = payload[pKeys[i]];
    }
  }
  if (!body.context) {
    body.context = buildWebContext(options.clientOverrides);
  }
  var headers = { "Content-Type": "application/json" };
  if (options.headers && typeof options.headers === "object") {
    var hKeys = Object.keys(options.headers);
    for (var j = 0; j < hKeys.length; j++) {
      headers[hKeys[j]] = options.headers[hKeys[j]];
    }
  }
  var fetchInit = {
    method: "POST",
    headers: headers,
    credentials: options.credentials || "omit",
    body: JSON.stringify(body),
  };
  if (options.signal) {
    fetchInit.signal = options.signal;
  }
  return fetchFn(url, fetchInit).then(function (res) {
    if (!res || !res.ok) return null;
    return res.json();
  });
}
