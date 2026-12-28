// Shared async non-blocking per-video HTTP JSON helper for third-party APIs
// (SponsorBlock, DeArrow, Return YouTube Dislike).
//
// Design rules:
//  - NO circuit breaker and NO host lockout: transient errors retry up to
//    `maxRetries` (default 2) with short async backoff (400ms, 1000ms) for
//    that individual request, then stop cleanly.
//  - Never retries 4xx responses (404 resolves to null via getJSON; other 4xx
//    reject immediately).
//  - Single-flight in-flight deduplication keyed by URL / requestKey so focus
//    prefetch and video open never fire duplicate HTTP requests for the same
//    videoId.
//  - Tracks live per-service latency & status on `window.__axotubeApiStats`
//    and posts a lightweight, throttled fire-and-forget update to
//    `/axotube/diagnostics/apis` when a local proxy is available.
import { getJSON } from "./getJSON.js";
import { setApiStats, getProxyUrl } from "../core/runtimeState.js";

import { scheduleTimeout } from "./scheduler.js";
import { isNavBusy, getNavBusyRemainingMs } from "./keyDispatcher.js";
export const DEFAULT_MAX_RETRIES = 2;
export const DEFAULT_BACKOFF_MS = [400, 1000];
export const DEFAULT_TIMEOUT_MS = 5000;

const KNOWN_SERVICES = ["sponsorblock", "dearrow", "ryd"];
const DIAGNOSTICS_POST_MIN_INTERVAL_MS = 30000;
const DIAGNOSTICS_POST_TIMEOUT_MS = 1500;

function emptyServiceStat() {
  return {
    ok: 0,
    fail: 0,
    lastLatencyMs: null,
    lastStatus: null,
    lastCheckedAt: null,
  };
}

function createInitialStats() {
  return {
    sponsorblock: emptyServiceStat(),
    dearrow: emptyServiceStat(),
    ryd: emptyServiceStat(),
  };
}

let apiStats = createInitialStats();
const inFlight = new Map();
let lastDiagnosticsPostAt = 0;
let diagnosticsPostTimer = null;
let diagnosticsPostDisabled = false;

function syncWindowStats() {
  if (typeof setApiStats !== "function") return;
  setApiStats({
    sponsorblock: Object.assign({}, apiStats.sponsorblock),
    dearrow: Object.assign({}, apiStats.dearrow),
    ryd: Object.assign({}, apiStats.ryd),
  });
}

export function getApiStats() {
  return {
    sponsorblock: Object.assign({}, apiStats.sponsorblock),
    dearrow: Object.assign({}, apiStats.dearrow),
    ryd: Object.assign({}, apiStats.ryd),
  };
}

export function resetApiClientState() {
  inFlight.clear();
  apiStats = createInitialStats();
  lastDiagnosticsPostAt = 0;
  diagnosticsPostDisabled = false;
  if (diagnosticsPostTimer !== null) {
    if (typeof diagnosticsPostTimer === "function") diagnosticsPostTimer();
    diagnosticsPostTimer = null;
  }
  syncWindowStats();
}

function parseErrorStatus(err) {
  if (!err) return 0;
  if (typeof err.status === "number" && isFinite(err.status)) return err.status;
  const msg = String(err.message || "");
  const match = /\bHTTP\s+(\d{3})\b/i.exec(msg);
  return match ? parseInt(match[1], 10) : 0;
}

function isAbortedError(err) {
  return !!(err && String(err.message || "").toLowerCase() === "aborted");
}

function isRetryableError(err) {
  if (isAbortedError(err)) return false;
  const status = parseErrorStatus(err);
  // Never retry 4xx client errors (404 is already resolved to null by getJSON).
  if (status >= 400 && status < 500) return false;
  return true;
}

function getDiagnosticsEndpoint() {
  if (diagnosticsPostDisabled) return null;
  if (typeof window === "undefined" || typeof XMLHttpRequest !== "function") return null;
  if (window.__axotubeDisableDiagnosticsPost) return null;
  if (window.webOSSystem) return null;
  const proxyUrl = typeof getProxyUrl === "function" ? getProxyUrl() : null;
  if (typeof proxyUrl === "string" && proxyUrl) {
    return proxyUrl.replace(/\/+$/, "") + "/axotube/diagnostics/apis";
  }
  if (typeof location === "undefined") return null;
  const proto = String(location.protocol || "");
  if (proto !== "http:" && proto !== "https:") return null;
  const host = String(location.hostname || "").toLowerCase();
  if (host !== "localhost" && host !== "127.0.0.1") return null;
  return "/axotube/diagnostics/apis";
}

function canPostDiagnostics() {
  return getDiagnosticsEndpoint() !== null;
}

function sendDiagnosticsSnapshot() {
  diagnosticsPostTimer = null;
  if (typeof isNavBusy === "function" && isNavBusy()) {
    const rem = typeof getNavBusyRemainingMs === "function" ? getNavBusyRemainingMs() : 250;
    diagnosticsPostTimer = scheduleTimeout(sendDiagnosticsSnapshot, Math.max(80, rem + 40));
    return;
  }
  const endpoint = getDiagnosticsEndpoint();
  if (!endpoint) return;
  lastDiagnosticsPostAt = Date.now();
  try {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", endpoint, true);
    xhr.timeout = DIAGNOSTICS_POST_TIMEOUT_MS;
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.onload = function () {
      if (xhr.status === 404 || xhr.status === 405) {
        diagnosticsPostDisabled = true;
      }
    };
    xhr.onerror = function () {
      diagnosticsPostDisabled = true;
    };
    xhr.ontimeout = function () {};
    xhr.send(JSON.stringify(getApiStats()));
  } catch (e) {
    diagnosticsPostDisabled = true;
  }
}

function scheduleDiagnosticsPost() {
  if (!canPostDiagnostics()) return;
  if (diagnosticsPostTimer !== null) return;
  const elapsed = Date.now() - lastDiagnosticsPostAt;
  const delay = elapsed >= DIAGNOSTICS_POST_MIN_INTERVAL_MS ? 0 : DIAGNOSTICS_POST_MIN_INTERVAL_MS - elapsed;
  if (delay === 0) {
    sendDiagnosticsSnapshot();
  } else {
    diagnosticsPostTimer = scheduleTimeout(sendDiagnosticsSnapshot, delay);
  }
}

export function recordApiTelemetry(service, ok, latencyMs, status) {
  if (!service || KNOWN_SERVICES.indexOf(service) === -1) return;
  const entry = apiStats[service] || emptyServiceStat();
  if (ok) entry.ok += 1;
  else entry.fail += 1;
  entry.lastLatencyMs = typeof latencyMs === "number" && isFinite(latencyMs) ? Math.max(0, Math.round(latencyMs)) : null;
  entry.lastStatus = typeof status === "number" && isFinite(status) ? status : null;
  entry.lastCheckedAt = Date.now();
  apiStats[service] = entry;
  syncWindowStats();
  scheduleDiagnosticsPost();
}

/**
 * Fetches JSON from `url` with async per-request retry (no circuit breaker)
 * and single-flight in-flight deduplication keyed by `requestKey || url`.
 *
 * Returns `{ promise, abort }`.
 */
export function requestJsonWithRetry(url, options) {
  const opts = options || {};
  const service = opts.service || null;
  const timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  const maxRetries =
    typeof opts.maxRetries === "number" && opts.maxRetries >= 0 ? Math.floor(opts.maxRetries) : DEFAULT_MAX_RETRIES;
  const backoffMs =
    Array.isArray(opts.backoffMs) && opts.backoffMs.length > 0 ? opts.backoffMs : DEFAULT_BACKOFF_MS;
  const key = opts.requestKey || url;
  const fetcher = typeof opts.fetcher === "function" ? opts.fetcher : getJSON;

  let shared = inFlight.get(key);
  if (!shared) {
    let activeReq = null;
    let retryTimer = null;
    let aborted = false;
    let settled = false;

    const cleanup = () => {
      if (retryTimer !== null) {
        if (typeof retryTimer === "function") retryTimer();
        retryTimer = null;
      }
      if (shared && inFlight.get(key) === shared) {
        inFlight.delete(key);
      }
    };

    const promise = new Promise((resolve, reject) => {
      let attempt = 0;

      function runAttempt() {
        if (aborted || settled) {
          reject(new Error("aborted"));
          return;
        }
        const startedAt = Date.now();
        let req;
        try {
          req = fetcher(url, timeoutMs);
        } catch (err) {
          handleFailure(err, Date.now() - startedAt);
          return;
        }
        activeReq = req;
        req.promise.then(
          (data) => {
            if (aborted || settled) return;
            activeReq = null;
            settled = true;
            cleanup();
            const latency = Date.now() - startedAt;
            // getJSON resolves 404 to null.
            const status = data === null ? 404 : 200;
            recordApiTelemetry(service, true, latency, status);
            resolve(data);
          },
          (err) => {
            activeReq = null;
            handleFailure(err, Date.now() - startedAt);
          },
        );
      }

      function handleFailure(err, latency) {
        if (aborted || isAbortedError(err)) {
          if (!settled) {
            settled = true;
            cleanup();
            reject(new Error("aborted"));
          }
          return;
        }
        if (attempt < maxRetries && isRetryableError(err)) {
          const delay = backoffMs[Math.min(attempt, backoffMs.length - 1)];
          attempt += 1;
          retryTimer = scheduleTimeout(() => {
            retryTimer = null;
            runAttempt();
          }, delay);
          return;
        }
        if (!settled) {
          settled = true;
          cleanup();
          const status = parseErrorStatus(err);
          recordApiTelemetry(service, false, latency, status);
          reject(err);
        }
      }

      runAttempt();
    });

    shared = {
      promise,
      callers: 0,
      abortUnderlying() {
        if (aborted || settled) return;
        aborted = true;
        if (retryTimer !== null) {
          if (typeof retryTimer === "function") retryTimer();
          retryTimer = null;
        }
        if (activeReq && typeof activeReq.abort === "function") {
          try {
            activeReq.abort();
          } catch (e) {}
          activeReq = null;
        }
        cleanup();
      },
    };
    if (!settled && !aborted) {
      inFlight.set(key, shared);
    }
  }

  shared.callers += 1;
  let callerAborted = false;
  let rejectCaller = null;

  const callerPromise = new Promise((resolve, reject) => {
    rejectCaller = reject;
    shared.promise.then(
      (value) => {
        if (callerAborted) reject(new Error("aborted"));
        else resolve(value);
      },
      (err) => {
        reject(callerAborted ? new Error("aborted") : err);
      },
    );
  });

  return {
    promise: callerPromise,
    abort() {
      if (callerAborted) return;
      callerAborted = true;
      shared.callers = Math.max(0, shared.callers - 1);
      if (shared.callers === 0) {
        shared.abortUnderlying();
      }
      if (rejectCaller) {
        const rej = rejectCaller;
        rejectCaller = null;
        rej(new Error("aborted"));
      }
    },
  };
}
