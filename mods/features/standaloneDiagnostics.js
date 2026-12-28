// The red key opens the standalone app's diagnostics page on the proxy. It does
// nothing in the normal Tizen module, where there is no proxy to ask.
// Also surfaces per-feature boot timings, error summaries, Safe Mode watchdog state,
// non-fatal diagnostic telemetry, YouTube TV DOM selector health, and an on-screen
// DNS fallback warning banner when /api/dns-status reports degraded TV DNS.
import { configRead } from "../config.js";
import { scheduleTimeout, scheduleInterval } from "../shared/scheduler.js";
import { checkSelectorHealth, hasOpenOverlayInDom, isTextInputActive } from "../shared/ytSelectors.js";
import { isAudioModeActive } from "../chunks/audioModeLazy.js";
import { registerKeyHandler, KEY_PRIORITIES, isNavBusy } from "../shared/keyDispatcher.js";
import { getDiagErrors } from "../shared/diagTelemetry.js";
import {
  getProxyUrl,
  getServiceUrl,
  getBootMetrics,
  getDiagErrors as getRuntimeDiagErrors,
  getSafeMode,
  setDiagnosticsSummaryFn,
  getSelectorHealthState,
  getBootWatchdog,
} from "../core/runtimeState.js";
import { getVideoId, getBandwidthEstimate, getPlaybackQuality, getMaxPlaybackQuality } from "../shared/player/controller.js";
import { getResolutionClampInfo } from "./preferredVideoQuality.js";

var KEY_RED = 403;
var initialized = false;
var unregisterKeys = null;
var fallbackKeyDown = null;

// DNS status check & on-screen warning banner state
export var DNS_STATUS_POLL_MS = 60000;
export var DNS_STATUS_DEGRADED_POLL_MS = 10000;
export var DNS_WARNING_COOLDOWN_MS = 120000;
export var DNS_BANNER_AUTO_HIDE_MS = 8000;
export var DNS_BANNER_ID = "axo-dns-warning-banner";

var dnsPollTimer = null;
var dnsBannerHideTimer = null;
var dnsOnlineListener = null;
var dnsWakeListener = null;
var lastDnsWarningAt = 0;
var lastDnsStatus = null;
var lastDnsPollDelayMs = DNS_STATUS_POLL_MS;

function proxyBase() {
  var proxyUrl = typeof getProxyUrl === "function" ? getProxyUrl() : (typeof window !== "undefined" ? window.__axotubeProxyUrl : null);
  if (proxyUrl) return proxyUrl;
  if (typeof location !== "undefined" && location && location.port === "8081") {
    return location.protocol + "//" + location.hostname + ":8081";
  }
  return null;
}

function dnsStatusUrl(opts) {
  var options = opts || {};
  if (typeof options.url === "string" && options.url) return options.url;
  var base = null;
  try {
    if (typeof options.serviceUrl === "string" && options.serviceUrl) base = options.serviceUrl;
    else if (typeof getServiceUrl === "function") base = getServiceUrl(options.window);
  } catch (e) {}
  if (!base) {
    try {
      base = proxyBase();
    } catch (e2) {}
  }
  if (base) return String(base).replace(/\/+$/, "") + "/api/dns-status";
  return "/api/dns-status";
}

function formatFallbackServers(info) {
  if (info && Array.isArray(info.fallbackServers) && info.fallbackServers.length > 0) {
    return info.fallbackServers.join(" / ");
  }
  if (info && typeof info.fallbackServer === "string" && info.fallbackServer) {
    return info.fallbackServer;
  }
  if (info && typeof info.fallbackDns === "string" && info.fallbackDns) {
    return info.fallbackDns;
  }
  return "1.1.1.1 / 8.8.8.8";
}

export function dismissDnsWarningBanner(doc) {
  var d = doc || (typeof document !== "undefined" ? document : null);
  if (dnsBannerHideTimer !== null) {
    try {
      if (typeof clearTimeout === "function") clearTimeout(dnsBannerHideTimer);
    } catch (e) {}
    dnsBannerHideTimer = null;
  }
  if (!d || typeof d.getElementById !== "function") return false;
  try {
    var el = d.getElementById(DNS_BANNER_ID);
    if (el && el.parentNode && typeof el.parentNode.removeChild === "function") {
      el.parentNode.removeChild(el);
      return true;
    }
  } catch (e2) {}
  return false;
}

export function showDnsWarningBanner(info, opts) {
  var options = opts || {};
  var now = typeof options.now === "number" && isFinite(options.now) ? options.now : (Date.now ? Date.now() : new Date().getTime());
  var cooldownMs =
    typeof options.cooldownMs === "number" && isFinite(options.cooldownMs) && options.cooldownMs >= 0
      ? options.cooldownMs
      : DNS_WARNING_COOLDOWN_MS;

  if (!options.force && lastDnsWarningAt > 0 && now - lastDnsWarningAt < cooldownMs) {
    return { shown: false, reason: "debounced" };
  }

  var d = options.document || (options.window && options.window.document) || (typeof document !== "undefined" ? document : null);
  if (!d || typeof d.createElement !== "function") {
    return { shown: false, reason: "no-document" };
  }
  var parent = d.body || d.documentElement || null;
  if (!parent || typeof parent.appendChild !== "function") {
    return { shown: false, reason: "no-body" };
  }

  dismissDnsWarningBanner(d);

  var servers = formatFallbackServers(info);
  var message = "TV DNS stalled. AxoTube switched to fallback DNS (" + servers + ").";

  var banner = d.createElement("div");
  banner.id = DNS_BANNER_ID;
  if (typeof banner.setAttribute === "function") {
    banner.setAttribute("role", "status");
    banner.setAttribute("aria-live", "polite");
    banner.setAttribute("data-axo-dns-banner", "1");
  }
  if (banner.style) {
    banner.style.position = "fixed";
    banner.style.top = "24px";
    banner.style.right = "24px";
    banner.style.maxWidth = "460px";
    banner.style.zIndex = "2147483647";
    banner.style.backgroundColor = "rgba(24, 24, 28, 0.94)";
    banner.style.color = "#ffffff";
    banner.style.borderLeft = "4px solid #f59e0b";
    banner.style.borderRadius = "6px";
    banner.style.padding = "12px 16px";
    banner.style.fontFamily = "Roboto, Arial, sans-serif";
    banner.style.fontSize = "16px";
    banner.style.lineHeight = "1.35";
    banner.style.boxShadow = "0 6px 20px rgba(0, 0, 0, 0.45)";
    banner.style.pointerEvents = "none";
  }
  banner.textContent = message;
  parent.appendChild(banner);

  lastDnsWarningAt = now;

  var autoHideMs =
    typeof options.autoHideMs === "number" && isFinite(options.autoHideMs)
      ? options.autoHideMs
      : DNS_BANNER_AUTO_HIDE_MS;
  var setFn =
    typeof options.setTimeout === "function"
      ? options.setTimeout
      : typeof setTimeout === "function"
        ? setTimeout
        : null;
  if (autoHideMs > 0 && setFn) {
    dnsBannerHideTimer = setFn(function () {
      dnsBannerHideTimer = null;
      dismissDnsWarningBanner(d);
    }, autoHideMs);
  }

  return { shown: true, message: message, element: banner };
}

function isDnsDegradedPayload(data) {
  if (!data || typeof data !== "object") return false;
  return data.degraded === true || data.fallbackActive === true || data.status === "degraded";
}

var dnsCheckInFlight = false;

export function checkDnsStatus(opts, callback) {
  var options = opts || {};
  var cb = typeof callback === "function" ? callback : function () {};
  if (!options.force && !options.fetch && typeof isNavBusy === "function" && isNavBusy()) {
    cb({ ok: false, degraded: false, reason: "nav-busy" });
    return null;
  }
  if (!options.fetch && dnsCheckInFlight) {
    cb({ ok: false, degraded: false, reason: "in-flight" });
    return null;
  }
  var url = dnsStatusUrl(options);
  var trackInFlight = !options.fetch;
  if (trackInFlight) dnsCheckInFlight = true;

  function finishOnce() {
    if (trackInFlight) dnsCheckInFlight = false;
  }

  function handlePayload(data) {
    finishOnce();
    lastDnsStatus = data || null;
    if (isDnsDegradedPayload(data)) {
      var bannerRes = showDnsWarningBanner(data, options);
      cb({ ok: true, degraded: true, banner: bannerRes, data: data });
      return;
    }
    cb({ ok: true, degraded: false, banner: { shown: false, reason: "healthy" }, data: data });
  }

  var fetchFn =
    typeof options.fetch === "function"
      ? options.fetch
      : (options.window && typeof options.window.fetch === "function" && options.window.fetch) ||
        (typeof fetch === "function" && fetch) ||
        null;

  if (fetchFn) {
    try {
      var p = fetchFn(url, { method: "GET", cache: "no-store" });
      if (p && typeof p.then === "function") {
        return p.then(
          function (res) {
            if (!res || (res.ok === false && !(typeof res.status === "number" && res.status >= 200 && res.status < 300))) {
              finishOnce();
              cb({ ok: false, degraded: false, reason: "http-error" });
              return null;
            }
            if (typeof res.json === "function") {
              return res.json().then(
                function (json) {
                  handlePayload(json);
                  return json;
                },
                function () {
                  finishOnce();
                  cb({ ok: false, degraded: false, reason: "parse-error" });
                  return null;
                }
              );
            }
            handlePayload(res.data || null);
            return res.data || null;
          },
          function () {
            finishOnce();
            cb({ ok: false, degraded: false, reason: "network-error" });
            return null;
          }
        );
      }
    } catch (e) {
      finishOnce();
      cb({ ok: false, degraded: false, reason: "fetch-exception" });
      return null;
    }
  }

  var XhrCtor =
    (options.window && options.window.XMLHttpRequest) ||
    (typeof XMLHttpRequest !== "undefined" ? XMLHttpRequest : null);
  if (XhrCtor) {
    try {
      var xhr = new XhrCtor();
      xhr.open("GET", url, true);
      xhr.timeout = 4000;
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            handlePayload(JSON.parse(xhr.responseText || "{}"));
          } catch (e2) {
            cb({ ok: false, degraded: false, reason: "parse-error" });
          }
        } else {
          cb({ ok: false, degraded: false, reason: "http-error" });
        }
      };
      xhr.onerror = function () { cb({ ok: false, degraded: false, reason: "network-error" }); };
      xhr.ontimeout = function () { cb({ ok: false, degraded: false, reason: "timeout" }); };
      xhr.send();
      return null;
    } catch (e3) {}
  }

  cb({ ok: false, degraded: false, reason: "no-transport" });
  return null;
}

export function resetDnsWarningStateForTests(doc) {
  dismissDnsWarningBanner(doc);
  lastDnsWarningAt = 0;
  lastDnsStatus = null;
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
    dnsStatus: lastDnsStatus,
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

export function initStandaloneDiagnostics(opts) {
  if (initialized) return;
  initialized = true;
  var options = opts || {};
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

  // Startup, periodic, and wake/online DNS health check for on-screen fallback warning banner.
  if (options.enableDnsMonitor !== false) {
    var healthyPollMs =
      typeof options.dnsPollMs === "number" && isFinite(options.dnsPollMs) && options.dnsPollMs > 0
        ? options.dnsPollMs
        : DNS_STATUS_POLL_MS;
    var degradedPollMs =
      typeof options.dnsDegradedPollMs === "number" && isFinite(options.dnsDegradedPollMs) && options.dnsDegradedPollMs > 0
        ? options.dnsDegradedPollMs
        : DNS_STATUS_DEGRADED_POLL_MS;
    var cancelDnsPoll = function () {
      if (typeof dnsPollTimer === "function") {
        try {
          dnsPollTimer();
        } catch (e) {}
        dnsPollTimer = null;
      }
    };
    var nextDnsPollAt = 0;
    var scheduleNextDnsPoll = function (result) {
      if (!initialized) return;
      var isDegradedOrError = !result || result.ok === false || result.degraded === true;
      var delayMs = isDegradedOrError ? degradedPollMs : healthyPollMs;
      lastDnsPollDelayMs = delayMs;
      nextDnsPollAt = Date.now() + delayMs;
      if (!dnsPollTimer && typeof scheduleInterval === "function") {
        dnsPollTimer = scheduleInterval(
          degradedPollMs,
          function () {
            if (!initialized) return;
            if (Date.now() < nextDnsPollAt) return;
            nextDnsPollAt = Date.now() + lastDnsPollDelayMs;
            checkDnsStatus(options, scheduleNextDnsPoll);
          },
          { label: "standaloneDiagnostics:dnsPoll" }
        );
      }
    };
    checkDnsStatus(options, scheduleNextDnsPoll);
    var w = options.window || (typeof window !== "undefined" ? window : null);
    if (w && typeof w.addEventListener === "function") {
      dnsOnlineListener = function () {
        if (!initialized) return;
        checkDnsStatus(options, scheduleNextDnsPoll);
      };
      dnsWakeListener = function () {
        if (!initialized) return;
        checkDnsStatus(options, scheduleNextDnsPoll);
      };
      w.addEventListener("online", dnsOnlineListener, false);
      w.addEventListener("axotube:standbywake", dnsWakeListener, false);
    }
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
  if (typeof dnsPollTimer === "function") {
    try {
      dnsPollTimer();
    } catch (e2) {}
    dnsPollTimer = null;
  }
  lastDnsPollDelayMs = DNS_STATUS_POLL_MS;
  if (typeof window !== "undefined" && window && typeof window.removeEventListener === "function") {
    if (dnsOnlineListener) {
      window.removeEventListener("online", dnsOnlineListener, false);
      dnsOnlineListener = null;
    }
    if (dnsWakeListener) {
      window.removeEventListener("axotube:standbywake", dnsWakeListener, false);
      dnsWakeListener = null;
    }
  }
  dismissDnsWarningBanner();
}

export function getDnsPollState() {
  return {
    lastDelayMs: lastDnsPollDelayMs,
    healthyPollMs: DNS_STATUS_POLL_MS,
    degradedPollMs: DNS_STATUS_DEGRADED_POLL_MS,
    lastStatus: lastDnsStatus,
  };
}

export function getDiagnosticsSummary() {
  return getBootMetricsSummary();
}

export var destroy = destroyStandaloneDiagnostics;
