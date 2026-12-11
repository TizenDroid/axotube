import { getSafeMode, setSafeMode, setReleaseBootLoader, setBootWatchdog } from "../core/runtimeState.js";
// Hold the native YouTube TV splash screen (the #loader with the YouTube logo)
// on screen until axotube has finished initializing (ui.js execute_once_dom_loaded).
// Also implements the Crash-Loop Safe Mode & Boot Watchdog (Chromium 38-47 ES5 safe).

import { setBootHeld } from "../shared/bootState.js";

import { scheduleTimeout } from "../shared/scheduler.js";
var WATCHDOG_STORAGE_KEY = "axotube:boot:watchdog";
var CONFIG_STORAGE_KEY = "axotube:config:v2";
var WATCHDOG_WINDOW_MS = 10000;
var WATCHDOG_FAILURE_LIMIT = 3;
var WATCHDOG_HEALTHY_MS = 10000;

var held = false;
var overlay = null;
var grabbed = false;
var observer = null;

var QUIET_MS = 1500;
var HARD_CAP_MS = 20000;
var quietTimer = null;
var settleObserver = null;
var readyRequested = false;

var healthyTimer = null;
var bootHealthy = false;
var fatalErrorOccurred = false;
var errorListenersBound = false;

function defaultWatchdogState() {
  return {
    attempts: [],
    safeMode: false,
    trippedAt: null,
    reason: null
  };
}

function resolveStorages(options) {
  var list = [];
  if (options && options.storage) {
    list.push(options.storage);
    return list;
  }
  try {
    if (typeof window !== "undefined" && window && window.sessionStorage) {
      list.push(window.sessionStorage);
    } else if (typeof sessionStorage !== "undefined" && sessionStorage) {
      list.push(sessionStorage);
    }
  } catch (e) {
    /* noop */
  }
  try {
    if (typeof window !== "undefined" && window && window.localStorage) {
      if (list.indexOf(window.localStorage) === -1) list.push(window.localStorage);
    } else if (typeof localStorage !== "undefined" && localStorage) {
      if (list.indexOf(localStorage) === -1) list.push(localStorage);
    }
  } catch (e) {
    /* noop */
  }
  return list;
}

function normalizeWatchdogState(raw) {
  var state = defaultWatchdogState();
  if (!raw || typeof raw !== "object") return state;
  if (Array.isArray(raw.attempts)) {
    for (var i = 0; i < raw.attempts.length; i++) {
      var ts = Number(raw.attempts[i]);
      if (typeof ts === "number" && isFinite(ts) && ts > 0) {
        state.attempts.push(ts);
      }
    }
  }
  state.safeMode = !!raw.safeMode;
  state.trippedAt =
    typeof raw.trippedAt === "number" && isFinite(raw.trippedAt) ? raw.trippedAt : null;
  state.reason = typeof raw.reason === "string" && raw.reason ? raw.reason : null;
  return state;
}

export function getWatchdogState(options) {
  var storages = resolveStorages(options);
  for (var i = 0; i < storages.length; i++) {
    try {
      var raw = storages[i].getItem(WATCHDOG_STORAGE_KEY);
      if (raw) {
        return normalizeWatchdogState(JSON.parse(raw));
      }
    } catch (e) {
      /* ignore corrupt or restricted storage */
    }
  }
  return defaultWatchdogState();
}

function saveWatchdogState(state, options) {
  var normalized = normalizeWatchdogState(state);
  var encoded = JSON.stringify(normalized);
  var storages = resolveStorages(options);
  for (var i = 0; i < storages.length; i++) {
    try {
      storages[i].setItem(WATCHDOG_STORAGE_KEY, encoded);
    } catch (e) {
      /* noop */
    }
  }
  return normalized;
}

function hasSafeModeUrlParam(options) {
  var search = "";
  if (options && typeof options.search === "string") {
    search = options.search;
  } else {
    try {
      if (typeof window !== "undefined" && window && window.location && typeof window.location.search === "string") {
        search = window.location.search;
      } else if (typeof location !== "undefined" && location && typeof location.search === "string") {
        search = location.search;
      }
    } catch (e) {
      search = "";
    }
  }
  return /[?&]axotube_safe_mode=(?:1|true)(?:&|$)/i.test(search);
}

function setGlobalSafeMode(active) {
  try {
    if (typeof window !== "undefined" && window) {
      if (typeof setSafeMode === "function") setSafeMode(!!active);
    }
  } catch (e) {
    /* noop */
  }
}

export function isSafeModeActive(options) {
  try {
    if (typeof getSafeMode === "function" && getSafeMode()) {
      return true;
    }
  } catch (e) {
    /* noop */
  }
  if (hasSafeModeUrlParam(options)) return true;
  return getWatchdogState(options).safeMode === true;
}

function onFatalBootError() {
  if (bootHealthy) return;
  fatalErrorOccurred = true;
  if (healthyTimer !== null) {
    clearTimeout(healthyTimer);
    healthyTimer = null;
  }
}

function bindErrorListeners() {
  if (errorListenersBound) return;
  errorListenersBound = true;
  try {
    if (typeof window !== "undefined" && window && typeof window.addEventListener === "function") {
      window.addEventListener("error", onFatalBootError);
      window.addEventListener("unhandledrejection", onFatalBootError);
    }
  } catch (e) {
    /* noop */
  }
}

export function recordBootStart(options) {
  var opts = options || {};
  var now = typeof opts.now === "number" && isFinite(opts.now) ? opts.now : Date.now();
  bootHealthy = false;
  fatalErrorOccurred = false;
  if (healthyTimer !== null) {
    clearTimeout(healthyTimer);
    healthyTimer = null;
  }
  bindErrorListeners();

  var state = getWatchdogState(opts);

  if (hasSafeModeUrlParam(opts) || (typeof getSafeMode === "function" && getSafeMode())) {
    state.safeMode = true;
    if (!state.trippedAt) state.trippedAt = now;
    if (!state.reason) state.reason = "url-param";
    setGlobalSafeMode(true);
    return saveWatchdogState(state, opts);
  }

  var recent = [];
  for (var i = 0; i < state.attempts.length; i++) {
    if (now - state.attempts[i] <= WATCHDOG_WINDOW_MS) {
      recent.push(state.attempts[i]);
    }
  }
  recent.push(now);
  state.attempts = recent;

  if (state.attempts.length >= WATCHDOG_FAILURE_LIMIT) {
    state.safeMode = true;
    state.trippedAt = now;
    state.reason = "crash-loop";
  }

  setGlobalSafeMode(state.safeMode);
  return saveWatchdogState(state, opts);
}

export function markBootHealthy(options) {
  var opts = options || {};
  if (healthyTimer !== null) {
    clearTimeout(healthyTimer);
    healthyTimer = null;
  }
  bootHealthy = true;
  var state = getWatchdogState(opts);
  state.attempts = [];
  return saveWatchdogState(state, opts);
}

export function scheduleBootHealthy(options) {
  var opts = options || {};
  if (fatalErrorOccurred || bootHealthy) return;
  if (healthyTimer !== null) {
    clearTimeout(healthyTimer);
    healthyTimer = null;
  }
  var delay = typeof opts.delayMs === "number" && opts.delayMs >= 0 ? opts.delayMs : WATCHDOG_HEALTHY_MS;
  var st = (opts && typeof opts.setTimeout === "function" && opts.setTimeout) || setTimeout;
  healthyTimer = st(function () {
    healthyTimer = null;
    if (!fatalErrorOccurred) {
      markBootHealthy(opts);
    }
  }, delay);
}

export function clearSafeMode(options) {
  var opts = options || {};
  if (healthyTimer !== null) {
    clearTimeout(healthyTimer);
    healthyTimer = null;
  }
  bootHealthy = true;
  fatalErrorOccurred = false;
  var clean = defaultWatchdogState();
  setGlobalSafeMode(false);
  saveWatchdogState(clean, opts);

  try {
    if (typeof document !== "undefined" && document && document.getElementById) {
      var banner = document.getElementById("axotube-safe-mode-banner");
      if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
    }
  } catch (e) {
    /* noop */
  }

  if (opts.reload) {
    try {
      if (typeof window !== "undefined" && window && window.location) {
        var href = String(window.location.href || "");
        var cleaned = href
          .replace(/([?&])axotube_safe_mode=[^&]*&?/gi, "$1")
          .replace(/[?&]$/, "");
        if (cleaned && cleaned !== href && typeof window.location.replace === "function") {
          window.location.replace(cleaned);
        } else if (typeof window.location.reload === "function") {
          window.location.reload();
        }
      }
    } catch (e) {
      /* noop */
    }
  }

  return clean;
}

export function showSafeModeBanner(options) {
  if (!isSafeModeActive(options)) return null;
  if (typeof document === "undefined" || !document || !document.createElement) return null;
  if (document.getElementById && document.getElementById("axotube-safe-mode-banner")) {
    return document.getElementById("axotube-safe-mode-banner");
  }
  var parent = document.body || document.documentElement;
  if (!parent || typeof parent.appendChild !== "function") return null;

  var banner = document.createElement("div");
  banner.id = "axotube-safe-mode-banner";
  banner.setAttribute && banner.setAttribute("role", "alert");
  banner.style.cssText =
    "position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483646;" +
    "background:#2b1d0e;color:#f6c26b;border:2px solid #f6c26b;border-radius:10px;" +
    "padding:12px 18px;font-family:Roboto,Arial,sans-serif;font-size:18px;" +
    "display:flex;align-items:center;box-shadow:0 8px 24px rgba(0,0,0,0.65);";

  var label = document.createElement("span");
  label.textContent = "AxoTube Safe Mode active - non-essential features are paused.";

  var btn = document.createElement("button");
  btn.id = "axotube-exit-safe-mode-btn";
  btn.type = "button";
  btn.textContent = "Exit Safe Mode & Reload";
  btn.style.cssText =
    "background:#f6c26b;color:#0f0f0f;border:none;border-radius:6px;padding:8px 14px;" +
    "margin-left:14px;font-size:16px;font-weight:600;cursor:pointer;";
  btn.onclick = function () {
    clearSafeMode({ reload: true });
  };

  banner.appendChild(label);
  banner.appendChild(btn);
  parent.appendChild(banner);
  return banner;
}

function readConfiguredBootColor() {
  try {
    var ls =
      (typeof window !== "undefined" && window && window.localStorage) ||
      (typeof localStorage !== "undefined" ? localStorage : null);
    if (!ls || typeof ls.getItem !== "function") return "";
    var raw = ls.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return "";
    var parsed = JSON.parse(raw);
    var values =
      parsed && typeof parsed.data === "object" && parsed.data
        ? parsed.data
        : parsed && typeof parsed.values === "object" && parsed.values
          ? parsed.values
          : parsed;
    var color = values && typeof values.routeColor === "string" ? values.routeColor.trim() : "";
    if (/^#[0-9a-f]{6}$/i.test(color) && color.toLowerCase() !== "#0f0f0f") {
      return color;
    }
  } catch (e) {
    /* ignore restricted or malformed storage */
  }
  return "";
}

function clearGrabTimers() {
  for (var i = 0; i < grabTimers.length; i++) {
    if (typeof grabTimers[i] === "function") grabTimers[i]();
  }
  grabTimers = [];
}

function release() {
  if (typeof hardCapTimer === "function") {
    hardCapTimer();
    hardCapTimer = null;
  }
  clearGrabTimers();
  if (!held) return;
  held = false;
  setBootHeld(false);
  stopSettle();
  if (observer) {
    try {
      observer.disconnect();
    } catch (e) {
      /* noop */
    }
    observer = null;
  }
  if (overlay && overlay.parentNode) {
    overlay.parentNode.removeChild(overlay);
  }
  overlay = null;
}

function stopSettle() {
  if (settleObserver) {
    try {
      settleObserver.disconnect();
    } catch (e) {
      /* noop */
    }
    settleObserver = null;
  }
  if (quietTimer !== null) {
    if (typeof quietTimer === "function") quietTimer();
    quietTimer = null;
  }
}

function armQuiet() {
  if (typeof quietTimer === "function") quietTimer();
  quietTimer = scheduleTimeout(function () {
    quietTimer = null;
    release();
  }, QUIET_MS);
}

function requestRelease() {
  if (readyRequested || !held) return;
  readyRequested = true;
  armQuiet();
  if (typeof MutationObserver !== "undefined" && document.documentElement) {
    settleObserver = new MutationObserver(function () {
      armQuiet();
    });
    settleObserver.observe(document.documentElement, { childList: true, subtree: true });
  }
  scheduleBootHealthy();
}

var hardCapTimer = null;
var grabTimers = [];
var bootLoaderInitialized = false;

function grab() {
  if (held || grabbed) return;
  if (!document.getElementById) return;

  var loader = document.getElementById("loader");
  if (!loader) return;

  var inlineStyle = loader.style || null;
  var hasInlineBg = !!(inlineStyle && inlineStyle.backgroundColor && inlineStyle.backgroundImage);
  var cs = null;
  if (!hasInlineBg && typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    try {
      cs = window.getComputedStyle(loader);
    } catch (e) {
      cs = null;
    }
  }

  overlay = document.createElement("div");
  overlay.id = "ytaf-boot-overlay";
  var configuredBg = readConfiguredBootColor();
  var bgColor =
    configuredBg ||
    (inlineStyle && inlineStyle.backgroundColor) ||
    (cs && cs.backgroundColor) ||
    "rgb(40, 40, 40)";
  var bgImage = (inlineStyle && inlineStyle.backgroundImage) || (cs && cs.backgroundImage) || "none";
  var bgPos = (inlineStyle && inlineStyle.backgroundPosition) || (cs && cs.backgroundPosition) || "center center";
  var bgRep = (inlineStyle && inlineStyle.backgroundRepeat) || (cs && cs.backgroundRepeat) || "no-repeat";
  var bgSize = (inlineStyle && inlineStyle.backgroundSize) || (cs && cs.backgroundSize) || "60%";
  overlay.style.cssText =
    "position:fixed;top:0;left:0;width:100%;height:100%;z-index:2147483647;" +
    "background-color:" + bgColor + ";" +
    "background-image:" + bgImage + ";" +
    "background-position:" + bgPos + ";" +
    "background-repeat:" + bgRep + ";" +
    "background-size:" + bgSize + ";";
  (document.body || document.documentElement).appendChild(overlay);
  held = true;
  setBootHeld(true);
  grabbed = true;
  clearGrabTimers();
}

function watch() {
  if (grabbed || !document.documentElement) return;

  // Catch #loader the instant it is parsed (fast, reliable at document-start).
  try {
    observer = new MutationObserver(function () {
      grab();
      if (grabbed && observer) observer.disconnect();
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true
    });
  } catch (e) {
    // MutationObserver unavailable: fall back to polling.
  }

  grab();
  if (!grabbed) {
    grabTimers.push(scheduleTimeout(grab, 50));
    grabTimers.push(scheduleTimeout(grab, 200));
    grabTimers.push(scheduleTimeout(grab, 800));
    grabTimers.push(scheduleTimeout(grab, 2000));
  }
}

export function initBootLoader() {
  if (bootLoaderInitialized) return;
  bootLoaderInitialized = true;
  if (typeof setReleaseBootLoader === "function") setReleaseBootLoader(requestRelease);
  if (typeof setBootWatchdog === "function") {
    setBootWatchdog({
      WATCHDOG_STORAGE_KEY: WATCHDOG_STORAGE_KEY,
      recordBootStart: recordBootStart,
      markBootHealthy: markBootHealthy,
      scheduleBootHealthy: scheduleBootHealthy,
      isSafeModeActive: isSafeModeActive,
      clearSafeMode: clearSafeMode,
      getWatchdogState: getWatchdogState,
      showSafeModeBanner: showSafeModeBanner
    });
  }
  hardCapTimer = scheduleTimeout(function () {
    hardCapTimer = null;
    stopSettle();
    release();
  }, HARD_CAP_MS);
  if (typeof document !== "undefined" && document) {
    if (document.documentElement) {
      watch();
    } else if (typeof document.addEventListener === "function") {
      document.addEventListener("DOMContentLoaded", watch);
    }
  }
}
