// Captions style persistence for YouTube TV.
// Persists `localStorage['yt-player-caption-display-settings']` with a 10-year expiration
// plus a backup key, and reapplies settings via `updateSubtitlesUserSettings(..., true)`
// with bounded retries (20 x 500ms) when the player resets.
// Strictly ES5 / Chromium 47 safe.
import { configRead } from "../config.js";
import { getCurrentPlayer, PlayerController } from "../shared/playerLifecycle.js";

export var YT_CAPTION_SETTINGS_KEY = "yt-player-caption-display-settings";
export var CAPTION_BACKUP_KEY = "axotube:caption-display-settings-backup";
export var TEN_YEARS_MS = 10 * 365 * 24 * 60 * 60 * 1000;
export var MAX_REAPPLY_ATTEMPTS = 20;
export var REAPPLY_INTERVAL_MS = 500;

var initialized = false;
var unsubVideoChange = null;
var activeRetryCancel = null;

function getStorage(storageOverride) {
  if (storageOverride !== undefined) return storageOverride;
  return typeof localStorage !== "undefined" ? localStorage : null;
}

export function isCaptionStylePersistenceEnabled(readCfgFn) {
  var fn = typeof readCfgFn === "function" ? readCfgFn : configRead;
  try {
    var val = typeof fn === "function" ? fn("enableCaptionStylePersistence") : undefined;
    return val !== false;
  } catch (e) {
    return true;
  }
}

export function parseCaptionSettings(raw) {
  if (!raw) return null;
  var obj = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }
  if (!obj || typeof obj !== "object") return null;
  if (typeof obj.data === "string") {
    try {
      var inner = JSON.parse(obj.data);
      return inner && typeof inner === "object" ? inner : null;
    } catch (e) {
      return null;
    }
  }
  if (obj.data && typeof obj.data === "object") {
    return obj.data;
  }
  return obj;
}

export function persistCaptionSettings(rawOrObj, opts) {
  var o = opts || {};
  if (!isCaptionStylePersistenceEnabled(o.configRead)) return null;
  var store = getStorage(o.storage);
  var data = parseCaptionSettings(rawOrObj);
  if (!data) return null;
  var now = typeof o.now === "number" ? o.now : Date.now();
  var envelope = {
    data: JSON.stringify(data),
    expiration: now + TEN_YEARS_MS,
    creation: now,
  };
  var serialized = JSON.stringify(envelope);
  if (store && typeof store.setItem === "function") {
    try {
      store.setItem(YT_CAPTION_SETTINGS_KEY, serialized);
      store.setItem(CAPTION_BACKUP_KEY, serialized);
    } catch (e) {}
  }
  return envelope;
}

export function readPersistedCaptionSettings(storageOverride) {
  var store = getStorage(storageOverride);
  if (!store || typeof store.getItem !== "function") return null;
  var keys = [YT_CAPTION_SETTINGS_KEY, CAPTION_BACKUP_KEY];
  for (var i = 0; i < keys.length; i++) {
    try {
      var raw = store.getItem(keys[i]);
      if (!raw) continue;
      var data = parseCaptionSettings(raw);
      if (data) return data;
    } catch (e) {}
  }
  return null;
}

function cancelActiveRetry() {
  if (typeof activeRetryCancel === "function") {
    var fn = activeRetryCancel;
    activeRetryCancel = null;
    try {
      fn();
    } catch (e) {}
  }
}

export function reapplyCaptionStyle(playerOverride, opts) {
  var o = opts || {};
  if (!isCaptionStylePersistenceEnabled(o.configRead)) {
    return { applied: false, attempts: 0, cancel: function () {} };
  }
  var store = getStorage(o.storage);
  var data = o.settings ? parseCaptionSettings(o.settings) : readPersistedCaptionSettings(store);
  if (!data) {
    return { applied: false, attempts: 0, cancel: function () {} };
  }

  // Keep primary key fresh with 10-year expiration on reapply.
  persistCaptionSettings(data, {
    storage: store,
    configRead: o.configRead,
    now: o.now,
  });

  var setFn = typeof o.setTimeout === "function" ? o.setTimeout : setTimeout;
  var clearFn = typeof o.clearTimeout === "function" ? o.clearTimeout : clearTimeout;
  var maxAttempts =
    typeof o.maxAttempts === "number" && o.maxAttempts > 0
      ? Math.floor(o.maxAttempts)
      : MAX_REAPPLY_ATTEMPTS;
  var intervalMs =
    typeof o.intervalMs === "number" && o.intervalMs >= 0
      ? o.intervalMs
      : REAPPLY_INTERVAL_MS;

  var cancelled = false;
  var timerId = null;
  var state = {
    applied: false,
    attempts: 0,
    cancel: function () {
      cancelled = true;
      if (timerId !== null && typeof clearFn === "function") {
        try {
          clearFn(timerId);
        } catch (e) {}
        timerId = null;
      }
    },
  };

  function getPlayer() {
    if (playerOverride) return playerOverride;
    if (typeof o.getCurrentPlayer === "function") return o.getCurrentPlayer();
    return typeof getCurrentPlayer === "function" ? getCurrentPlayer() : null;
  }

  function attempt() {
    timerId = null;
    if (cancelled) return;
    state.attempts += 1;
    var p = getPlayer();
    if (p && typeof p.updateSubtitlesUserSettings === "function") {
      try {
        p.updateSubtitlesUserSettings(data, true);
        state.applied = true;
        if (typeof o.onApplied === "function") o.onApplied(state.attempts, data);
        return;
      } catch (e) {}
    }
    if (state.attempts < maxAttempts && typeof setFn === "function") {
      timerId = setFn(attempt, intervalMs);
    }
  }

  attempt();
  return state;
}

export function initCaptionStylePersistence(deps) {
  if (initialized) return false;
  var d = deps || {};
  initialized = true;

  var store = getStorage(d.storage);
  var existing = readPersistedCaptionSettings(store);
  if (existing) {
    persistCaptionSettings(existing, {
      storage: store,
      configRead: d.configRead,
      now: d.now,
    });
  }

  var ctrl =
    d.playerController !== undefined
      ? d.playerController
      : typeof PlayerController !== "undefined"
        ? PlayerController
        : null;
  if (ctrl && typeof ctrl.on === "function") {
    unsubVideoChange = ctrl.on("videoChange", function () {
      cancelActiveRetry();
      var handle = reapplyCaptionStyle(null, d);
      activeRetryCancel = handle && handle.cancel ? handle.cancel : null;
    });
  }

  if (isCaptionStylePersistenceEnabled(d.configRead)) {
    var handle = reapplyCaptionStyle(d.player || null, d);
    activeRetryCancel = handle && handle.cancel ? handle.cancel : null;
  }
  return true;
}

export function destroyCaptionStylePersistence() {
  initialized = false;
  cancelActiveRetry();
  if (typeof unsubVideoChange === "function") {
    try {
      unsubVideoChange();
    } catch (e) {}
    unsubVideoChange = null;
  }
  return true;
}

export var destroy = destroyCaptionStylePersistence;
