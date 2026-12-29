// GGC CDN Resilience for YouTube TV (ES5 / Chromium 47+ safe).
// - Persistent localStorage['tt-problem-cdns-v1'] journal of failing *.googlevideo.com
//   hosts (max LIMIT = 50 entries, pruned oldest-first).
// - 2-strike candidate gate within 600000ms (10 min) requiring distinct requestId
//   before blacklisting a host.
// - playbackGuard() monitoring <video> for 7000ms stalls (readyState < 3 or no
//   currentTime advance while unpaused) and HTTP 503 responses on /videoplayback.
// - Automatic mn=/fvip=/fallback_count rewrite to alternate GGC host + 5-minute
//   hostPins map (max 32 entries; auto-unpin if the fallback host itself fails).
// - cdnCode(host) POP decoder and getCdnResilienceStats() for Diagnostics/OSD.
import { configRead } from "../config.js";
import { scheduleInterval } from "../shared/scheduler.js";
import { debugLog } from "../shared/debugLog.js";

var STORAGE_KEY = "tt-problem-cdns-v1";
var HOST_LIMIT = 50;
var STRIKE_WINDOW_MS = 600000; // 10 minutes
var PIN_TTL_MS = 300000; // 5 minutes
var PIN_LIMIT = 32;
var STALL_THRESHOLD_MS = 7000;
var GUARD_POLL_MS = 2000;
var REFUSAL_RING_LIMIT = 4;
var GGC_HOST_RE = /\.googlevideo\.com$/i;
var POP_CODE_RE = /^rr\d+---sn-([a-z0-9]{3})/i;

var initialized = false;
var guardStop = null;
var origFetch = null;
var wrappedFetch = null;

var blacklisted = Object.create(null); // host -> { ts, strikes, reason }
var blacklistOrder = []; // oldest-first list of hosts
var candidates = Object.create(null); // host -> { firstTs, requestId }
var hostPins = Object.create(null); // originalHost -> { fallbackHost, ts }
var hostPinOrder = []; // oldest-first list of pinned original hosts
var recentRefusals = []; // 4-entry ring buffer: { host, status, sessionAgeMs }
var sessionStartedAt = 0;

var fallbackCount = 0;
var lastFallbackHost = "";
var lastPopCode = "";
var stallVideoRef = null;
var stallLastTime = null;
var stallStartedAt = null;
var stallEpisodeId = 0;
var lastObservedVideoHost = "";

function nowMs(override) {
  if (typeof override === "number" && isFinite(override)) return override;
  return Date.now ? Date.now() : new Date().getTime();
}

function isEnabled() {
  if (typeof configRead === "function") {
    try {
      return configRead("enableCdnResilience") !== false;
    } catch (e) {
      return true;
    }
  }
  return true;
}

function normalizeHost(hostOrUrl) {
  if (!hostOrUrl || typeof hostOrUrl !== "string") return "";
  var s = hostOrUrl.trim().toLowerCase();
  if (!s) return "";
  var m = /^https?:\/\/([^\/?#:]+)/i.exec(s);
  if (m && m[1]) return m[1].toLowerCase();
  return s.split("/")[0].split(":")[0];
}

function isGgcHost(host) {
  return !!host && GGC_HOST_RE.test(host);
}

function getStorage() {
  try {
    if (typeof localStorage !== "undefined" && localStorage) return localStorage;
  } catch (e) {}
  return null;
}

function loadBlacklist() {
  blacklisted = Object.create(null);
  blacklistOrder = [];
  var ls = getStorage();
  if (!ls || typeof ls.getItem !== "function") return;
  try {
    var raw = ls.getItem(STORAGE_KEY);
    if (!raw) return;
    var parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    for (var i = 0; i < parsed.length; i++) {
      var entry = parsed[i];
      if (!entry || typeof entry.host !== "string") continue;
      var h = normalizeHost(entry.host);
      if (!isGgcHost(h) || blacklisted[h]) continue;
      blacklisted[h] = {
        ts: typeof entry.ts === "number" ? entry.ts : nowMs(),
        strikes: typeof entry.strikes === "number" ? entry.strikes : 2,
        reason: typeof entry.reason === "string" ? entry.reason : "persisted",
      };
      blacklistOrder.push(h);
    }
    while (blacklistOrder.length > HOST_LIMIT) {
      var old = blacklistOrder.shift();
      delete blacklisted[old];
    }
  } catch (e) {}
}

function saveBlacklist() {
  var ls = getStorage();
  if (!ls || typeof ls.setItem !== "function") return;
  try {
    var arr = [];
    for (var i = 0; i < blacklistOrder.length; i++) {
      var h = blacklistOrder[i];
      var rec = blacklisted[h];
      if (rec) {
        arr.push({
          host: h,
          ts: rec.ts,
          strikes: rec.strikes,
          reason: rec.reason,
        });
      }
    }
    ls.setItem(STORAGE_KEY, JSON.stringify(arr));
  } catch (e) {}
}

function prunePins(tsNow) {
  var kept = [];
  for (var i = 0; i < hostPinOrder.length; i++) {
    var orig = hostPinOrder[i];
    var pin = hostPins[orig];
    if (!pin || tsNow - pin.ts >= PIN_TTL_MS) {
      delete hostPins[orig];
      continue;
    }
    kept.push(orig);
  }
  hostPinOrder = kept;
  while (hostPinOrder.length > PIN_LIMIT) {
    var oldest = hostPinOrder.shift();
    delete hostPins[oldest];
  }
}

function unpinFallbackHost(failedFallbackHost) {
  var kept = [];
  var removedAny = false;
  for (var i = 0; i < hostPinOrder.length; i++) {
    var orig = hostPinOrder[i];
    var pin = hostPins[orig];
    if (pin && pin.fallbackHost === failedFallbackHost) {
      delete hostPins[orig];
      removedAny = true;
      continue;
    }
    kept.push(orig);
  }
  hostPinOrder = kept;
  return removedAny;
}

function setPin(origHost, altHost, tsNow) {
  prunePins(tsNow);
  if (hostPins[origHost]) {
    var idx = hostPinOrder.indexOf(origHost);
    if (idx !== -1) hostPinOrder.splice(idx, 1);
  }
  hostPins[origHost] = { fallbackHost: altHost, ts: tsNow };
  hostPinOrder.push(origHost);
  while (hostPinOrder.length > PIN_LIMIT) {
    var oldest = hostPinOrder.shift();
    delete hostPins[oldest];
  }
}

function getQueryParam(url, name) {
  var re = new RegExp("[?&]" + name + "=([^&]+)");
  var m = re.exec(url);
  return m && m[1] ? decodeURIComponent(m[1]) : "";
}

function setQueryParam(url, name, value) {
  var re = new RegExp("([?&])" + name + "=[^&]*");
  if (re.test(url)) {
    return url.replace(re, "$1" + name + "=" + encodeURIComponent(value));
  }
  return url + (url.indexOf("?") === -1 ? "?" : "&") + name + "=" + encodeURIComponent(value);
}

export function forgetFailuresIfAllFailed() {
  if (blacklistOrder.length === 0) return false;
  blacklisted = Object.create(null);
  blacklistOrder = [];
  candidates = Object.create(null);
  saveBlacklist();
  return true;
}

function recordRefusal(hostOrUrl, status, tsNow) {
  var host = normalizeHost(hostOrUrl);
  if (!host) return;
  if (sessionStartedAt <= 0) sessionStartedAt = tsNow;
  recentRefusals.push({
    host: host,
    status: status,
    sessionAgeMs: Math.max(0, tsNow - sessionStartedAt),
  });
  while (recentRefusals.length > REFUSAL_RING_LIMIT) {
    recentRefusals.shift();
  }
}

export function getRecentRefusals() {
  return recentRefusals.slice();
}

function isPreferRedirectEndEnabled() {
  if (typeof configRead === "function") {
    try {
      return configRead("preferRedirectEnd") !== false;
    } catch (e) {}
  }
  return true;
}

function deriveAlternateHost(origHost, url, tsNow, _retried) {
  var existingPin = hostPins[origHost];
  if (existingPin && tsNow - existingPin.ts < PIN_TTL_MS && !blacklisted[existingPin.fallbackHost]) {
    return existingPin.fallbackHost;
  }

  var mn = getQueryParam(url, "mn");
  if (mn) {
    var parts = mn.split(",");
    for (var i = 0; i < parts.length; i++) {
      var candidateMn = parts[i].trim().toLowerCase();
      if (!candidateMn) continue;
      if (candidateMn.indexOf("sn-") !== 0) {
        candidateMn = "sn-" + candidateMn;
      }
      var rebuilt = origHost.replace(/^(rr\d+---)[^.]+/i, "$1" + candidateMn);
      if (rebuilt === origHost) {
        rebuilt = origHost.replace(/^sn-[^.]+/i, candidateMn);
      }
      if (rebuilt !== origHost && isGgcHost(rebuilt) && !blacklisted[rebuilt]) {
        return rebuilt;
      }
    }
  }

  var rrMatch = /^(rr(\d+))---([^.]+)\.googlevideo\.com$/i.exec(origHost);
  if (rrMatch) {
    var num = parseInt(rrMatch[2], 10);
    for (var step = 1; step <= 8; step++) {
      var nextNum = ((num - 1 + step) % 8) + 1;
      var candidate = "rr" + nextNum + "---" + rrMatch[3] + ".googlevideo.com";
      if (candidate !== origHost && !blacklisted[candidate]) {
        return candidate;
      }
    }
  }

  if (!_retried && forgetFailuresIfAllFailed()) {
    return deriveAlternateHost(origHost, url, tsNow, true);
  }

  return "";
}

export function cdnCode(host) {
  var h = normalizeHost(host);
  if (!h) return "";
  var m = POP_CODE_RE.exec(h);
  if (m && m[1]) return m[1].toUpperCase();
  var snMatch = /(?:^|[.-])sn-([a-z0-9]{3})/i.exec(h);
  if (snMatch && snMatch[1]) return snMatch[1].toUpperCase();
  return "";
}

export function isHostBlacklisted(host) {
  var h = normalizeHost(host);
  return !!blacklisted[h];
}

export function recordCdnFailure(hostOrUrl, opts) {
  var host = normalizeHost(hostOrUrl);
  if (!isGgcHost(host)) return false;

  var o = opts || {};
  var ts = nowMs(o.now);
  var reqId = typeof o.requestId === "string" && o.requestId ? o.requestId : "";
  var reason = typeof o.reason === "string" && o.reason ? o.reason : "failure";

  // Auto-unpin if a previously pinned fallback host itself fails.
  unpinFallbackHost(host);

  if (blacklisted[host]) {
    blacklisted[host].ts = ts;
    blacklisted[host].strikes += 1;
    blacklisted[host].reason = reason;
    var existingIdx = blacklistOrder.indexOf(host);
    if (existingIdx !== -1) blacklistOrder.splice(existingIdx, 1);
    blacklistOrder.push(host);
    saveBlacklist();
    return true;
  }

  // 2-strike candidate gate within STRIKE_WINDOW_MS requiring distinct requestId.
  var cand = candidates[host];
  if (!cand || ts - cand.firstTs > STRIKE_WINDOW_MS) {
    candidates[host] = { firstTs: ts, requestId: reqId };
    return false;
  }
  if (reqId && cand.requestId && cand.requestId === reqId) {
    return false;
  }

  delete candidates[host];
  blacklisted[host] = { ts: ts, strikes: 2, reason: reason };
  blacklistOrder.push(host);
  while (blacklistOrder.length > HOST_LIMIT) {
    var evicted = blacklistOrder.shift();
    delete blacklisted[evicted];
  }
  saveBlacklist();
  debugLog("playback", "video server", host, "is avoided:", reason);
  return true;
}

export function rewriteFallbackUrl(url, opts) {
  if (!url || typeof url !== "string") return url;
  var origHost = normalizeHost(url);
  if (!isGgcHost(origHost)) return url;

  var o = opts || {};
  var ts = nowMs(o.now);
  prunePins(ts);

  var altHost = o.fallbackHost ? normalizeHost(o.fallbackHost) : deriveAlternateHost(origHost, url, ts);
  if (!altHost || altHost === origHost || !isGgcHost(altHost)) {
    return url;
  }

  var rewritten = url.replace(/^(https?:\/\/)([^\/?#:]+)/i, "$1" + altHost);

  var rawFvip = getQueryParam(rewritten, "fvip");
  var nextFvip = rawFvip ? String((parseInt(rawFvip, 10) || 1) + 1) : "2";
  rewritten = setQueryParam(rewritten, "fvip", nextFvip);

  var rawFallback = getQueryParam(rewritten, "fallback_count");
  var nextFallback = rawFallback ? String((parseInt(rawFallback, 10) || 0) + 1) : "1";
  rewritten = setQueryParam(rewritten, "fallback_count", nextFallback);

  setPin(origHost, altHost, ts);
  fallbackCount += 1;
  lastFallbackHost = altHost;
  lastPopCode = cdnCode(altHost);
  debugLog("playback", "video server", origHost, "replaced by", altHost);
  return rewritten;
}

export function getCdnResilienceStats(nowOverride) {
  prunePins(nowMs(nowOverride));
  return {
    blacklistedCount: blacklistOrder.length,
    pinnedCount: hostPinOrder.length,
    fallbackCount: fallbackCount,
    lastFallbackHost: lastFallbackHost,
    lastPopCode: lastPopCode,
    recentRefusals: recentRefusals.slice(),
  };
}

function getActiveVideo() {
  try {
    if (typeof document !== "undefined" && document && typeof document.querySelector === "function") {
      return document.querySelector("video");
    }
  } catch (e) {}
  return null;
}

export function playbackGuard(nowOverride) {
  if (!isEnabled()) return "disabled";
  try {
    if (
      typeof location !== "undefined" &&
      location &&
      typeof location.hash === "string" &&
      location.hash &&
      location.hash.indexOf("/watch") === -1
    ) {
      stallVideoRef = null;
      stallLastTime = null;
      stallStartedAt = null;
      return "idle";
    }
  } catch (e) {}
  var video = getActiveVideo();
  if (!video || video.paused || video.ended) {
    stallVideoRef = null;
    stallLastTime = null;
    stallStartedAt = null;
    return "idle";
  }

  var ts = nowMs(nowOverride);
  var ct = typeof video.currentTime === "number" ? video.currentTime : 0;
  var rs = typeof video.readyState === "number" ? video.readyState : 4;

  if (stallVideoRef !== video) {
    stallVideoRef = video;
    stallLastTime = ct;
    stallStartedAt = rs < 3 ? ts : null;
    if (rs < 3) stallEpisodeId += 1;
    return rs < 3 ? "buffering" : "playing";
  }

  if (rs >= 3 && ct !== stallLastTime) {
    stallLastTime = ct;
    stallStartedAt = null;
    return "playing";
  }

  if (stallStartedAt === null) {
    stallStartedAt = ts;
    stallLastTime = ct;
    stallEpisodeId += 1;
    return "stalling";
  }

  if (ts - stallStartedAt >= STALL_THRESHOLD_MS) {
    var src = video.currentSrc || video.src || "";
    var host = normalizeHost(src);
    if (!isGgcHost(host) && lastObservedVideoHost) {
      host = lastObservedVideoHost;
    }
    if (isGgcHost(host)) {
      recordCdnFailure(host, {
        now: ts,
        requestId: "stall:" + stallEpisodeId + ":" + Math.floor(ct),
        reason: "stall-7s",
      });
    }
    stallStartedAt = ts;
    return "stall-recorded";
  }

  return "stalling";
}

function hookFetchFor503() {
  if (typeof window === "undefined" || !window || typeof window.fetch !== "function") return;
  if (window.fetch.__axotubeCdnGuard) return;
  origFetch = window.fetch;
  wrappedFetch = function cdnResilienceFetch(input, init) {
    var url =
      typeof input === "string"
        ? input
        : input && typeof input.url === "string"
          ? input.url
          : "";
    if (!url || url.indexOf("/videoplayback") === -1) {
      return arguments.length <= 1
        ? origFetch.call(this, input)
        : arguments.length === 2
          ? origFetch.call(this, input, init)
          : origFetch.apply(this, arguments);
    }
    var promise = arguments.length <= 1
      ? origFetch.call(this, input)
      : arguments.length === 2
        ? origFetch.call(this, input, init)
        : origFetch.apply(this, arguments);
    if (!promise || typeof promise.then !== "function") {
      return promise;
    }
    var reqHost = normalizeHost(url);
    if (isGgcHost(reqHost)) {
      lastObservedVideoHost = reqHost;
    }
    return promise.then(function (res) {
      if (isEnabled() && res) {
        var resHost = normalizeHost(res.url || url);
        if (isGgcHost(resHost)) {
          lastObservedVideoHost = resHost;
        }
        var ts = nowMs();
        if (res.status === 401 || res.status === 403 || res.status === 503) {
          recordRefusal(res.url || url, res.status, ts);
        }
        if (res.status === 503) {
          var reqId = "http503:" + ts + ":" + Math.random().toString(36).slice(2, 8);
          recordCdnFailure(url, { now: ts, requestId: reqId, reason: "http-503" });
        } else if (
          res.status >= 200 &&
          res.status < 300 &&
          isPreferRedirectEndEnabled() &&
          typeof res.url === "string" &&
          res.url
        ) {
          var origHost = normalizeHost(url);
          var finalHost = normalizeHost(res.url);
          if (
            origHost &&
            finalHost &&
            finalHost !== origHost &&
            isGgcHost(origHost) &&
            isGgcHost(finalHost) &&
            !blacklisted[finalHost]
          ) {
            setPin(origHost, finalHost, ts);
            lastFallbackHost = finalHost;
            lastPopCode = cdnCode(finalHost);
          }
        }
      }
      return res;
    });
  };
  try {
    wrappedFetch.__axotubeCdnGuard = true;
  } catch (e) {}
  window.fetch = wrappedFetch;
}

export function initCdnResilience() {
  if (initialized) return;
  initialized = true;
  if (sessionStartedAt <= 0) sessionStartedAt = nowMs();
  loadBlacklist();
  hookFetchFor503();
  if (typeof scheduleInterval === "function") {
    guardStop = scheduleInterval(GUARD_POLL_MS, function () {
      playbackGuard();
    });
  }
}

export function destroyCdnResilience() {
  if (!initialized) return;
  initialized = false;
  if (typeof guardStop === "function") {
    try { guardStop(); } catch (e) {}
    guardStop = null;
  }
  if (
    typeof window !== "undefined" &&
    window &&
    origFetch &&
    window.fetch === wrappedFetch
  ) {
    window.fetch = origFetch;
  }
  origFetch = null;
  wrappedFetch = null;
  stallVideoRef = null;
  stallLastTime = null;
  stallStartedAt = null;
  stallEpisodeId = 0;
  lastObservedVideoHost = "";
}
