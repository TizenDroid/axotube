// Cast presence on the TV side. Asks the on-device service to re-announce the
// TV on the local network: when the app comes back to the front, and from the
// "Restart cast receiver" settings button. The service rate-limits restarts and
// also watches for standby on its own, so the app only needs to ask.
import { getServiceUrl } from "../core/runtimeState.js";
import { nativeHost } from "../shared/nativeHost.js";
import { isWebOS } from "../shared/webos.js";
import { fetchWithTimeout } from "../shared/fetch.js";
import { t } from "../translations/t.js";
import { showToast } from "../ui/ytUI.js";

import { subscribeVisibility } from "../shared/eventBus.js";
const SERVICE_URL = "http://127.0.0.1:8090";
const MAX_FOCUS_FAILURES = 3;
const FOCUS_BACKOFF_BASE_MS = 15000;
const FOCUS_BACKOFF_MAX_MS = 300000;
const FOCUS_MIN_HIDDEN_MS = 5000;
const FOCUS_SUCCESS_COOLDOWN_MS = 60000;

let focusFailures = 0;
let nextFocusAllowedAt = 0;
let lastHiddenAt = 0;
let lastFocusSentAt = 0;

function serviceHost() {
  if (typeof window === "undefined") return false;
  return (
    typeof getServiceUrl() === "string" ||
    !!nativeHost() ||
    typeof window.tizen !== "undefined" ||
    isWebOS()
  );
}

function serviceBaseUrl() {
  const url = getServiceUrl();
  if (typeof url === "string" && url.trim()) {
    return url.trim().replace(/\/+$/, "");
  }
  return SERVICE_URL;
}

export function resetCastDiscoveryBackoff() {
  focusFailures = 0;
  nextFocusAllowedAt = 0;
  lastHiddenAt = 0;
  lastFocusSentAt = 0;
}

export function getCastDiscoveryState() {
  return {
    focusFailures,
    circuitOpen: focusFailures >= MAX_FOCUS_FAILURES,
    nextFocusAllowedAt,
    baseUrl: serviceBaseUrl(),
  };
}

export function requestCastRestart(reason, onDone) {
  fetchWithTimeout(`${serviceBaseUrl()}/api/cast/restart`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason }),
  })
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
    .then((body) => {
      focusFailures = 0;
      nextFocusAllowedAt = 0;
      if (onDone) onDone(null, body);
    })
    .catch((err) => {
      if (reason === "focus") {
        focusFailures += 1;
        const backoff = Math.min(
          FOCUS_BACKOFF_BASE_MS * Math.pow(2, focusFailures - 1),
          FOCUS_BACKOFF_MAX_MS,
        );
        nextFocusAllowedAt = Date.now() + backoff;
      }
      if (onDone) onDone(err, null);
    });
}

// Settings button: says what happened, so a user who presses it twice in a row
// is told it was already restarting, not left guessing.
export function restartCastReceiver() {
  requestCastRestart("manual", (err, body) => {
    if (err || !body || !body.ok) {
      showToast(t("app.name"), t("toasts.castRestartFailed"));
      return;
    }
    // Reasons come from restartCastDiscovery() in service/service.js.
    if (body.restarted) showToast(t("app.name"), t("toasts.castRestarted"));
    else if (body.reason === "too-soon") showToast(t("app.name"), t("toasts.castRestartWait"));
    else if (body.reason === "discovery-not-running") showToast(t("app.name"), t("toasts.castRestartNotRunning"));
    else if (body.reason === "in-progress") showToast(t("app.name"), t("toasts.castRestarting"));
    else showToast(t("app.name"), t("toasts.castRestartFailed"));
  });
}

// Front-of-screen refresh. Only the transition to visible matters; hidden is
// left to the service's own standby detection.
let visibilityListener = null;

export function initCastDiscovery() {
  if (visibilityListener || typeof document === "undefined" || typeof document.addEventListener !== "function") return;
  resetCastDiscoveryBackoff();
  visibilityListener = function () {
    if (document.hidden) {
      lastHiddenAt = Date.now();
      return;
    }
    if (!serviceHost()) return;
    if (focusFailures >= MAX_FOCUS_FAILURES) return;
    const now = Date.now();
    if (now < nextFocusAllowedAt) return;
    if (lastHiddenAt && now - lastHiddenAt < FOCUS_MIN_HIDDEN_MS) return;
    if (lastFocusSentAt && now - lastFocusSentAt < FOCUS_SUCCESS_COOLDOWN_MS) return;
    lastFocusSentAt = now;
    requestCastRestart("focus");
  };
  visibilityListener = subscribeVisibility(visibilityListener);
}

export function destroyCastDiscovery() {
  if (typeof visibilityListener === "function") {
    visibilityListener();
  }
  visibilityListener = null;
  resetCastDiscoveryBackoff();
}
