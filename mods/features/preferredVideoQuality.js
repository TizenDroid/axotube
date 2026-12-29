// Preferred Video Quality handler with Pre-Stream Quality Lock.
// Strictly ES5 / Chromium 47+ safe (no class, let/const, arrow functions, ?., ??).
import { setPreferredVideoQualityHandler } from "../core/runtimeState.js";
import { configRead, configChangeEmitter } from "../config.js";
import { getCurrentPlayer, watchPlayer, watchVideoId, onWatchEnter, onWatchLeave } from "../shared/playerLifecycle.js";
import {
  getAvailableQualityData,
  getMaxPlaybackQuality,
  qualityLevelToLabel,
  setQualityRange,
  getPlayerStateObject,
  getVideoId,
} from "../shared/player/controller.js";
import { subscribeRoute } from "../shared/eventBus.js";
import { scheduleInterval, scheduleTimeout } from "../shared/scheduler.js";
import { debugLog } from "../shared/debugLog.js";
import { getDeviceBudget } from "../core/deviceBudget.js";

var EVENTS = { YT_STATE_CHANGE: "onStateChange", YT_QUALITY_CHANGE: "onPlaybackQualityChange", CONFIG_CHANGE: "configChange" };
var CONFIG_KEYS = { QUALITY: "preferredVideoQuality", PREVIEW_CAP: "previewMaxQuality" };
var STORAGE_KEY = "yt-player-quality";
var THIRTY_DAYS_MS = 30 * 86400000;

var MAX_APPLY_RETRIES = 10;
var APPLY_RETRY_DELAY_MS = 500;
var PRESTREAM_POLL_MS = 250;
var PRESTREAM_MAX_MS = 8000;
var MAX_OVERRIDE_ENTRIES = 64;

export var NAMED = {
  2160: "hd2160",
  1440: "hd1440",
  1080: "hd1080",
  720: "hd720",
  480: "large",
  360: "medium",
  240: "small",
  144: "tiny",
};

var NAMED_HEIGHTS = [2160, 1440, 1080, 720, 480, 360, 240, 144];
var HIGH_RES_PREFERENCES = { "1080p": 1080, "1440p": 1440, "2160p": 2160 };

function parseQualityHeight(labelOrLevel) {
  if (typeof labelOrLevel === "number") {
    return isFinite(labelOrLevel) && labelOrLevel > 0 ? Math.floor(labelOrLevel) : 0;
  }
  if (typeof labelOrLevel !== "string" || !labelOrLevel || labelOrLevel === "auto") return 0;
  var label = typeof qualityLevelToLabel === "function" ? qualityLevelToLabel(labelOrLevel) : labelOrLevel;
  var parsed = parseInt(label || labelOrLevel, 10);
  return isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function normalizeQualityLabel(labelOrLevel) {
  if (typeof labelOrLevel !== "string" || !labelOrLevel) return null;
  var label = typeof qualityLevelToLabel === "function" ? qualityLevelToLabel(labelOrLevel) : labelOrLevel;
  var px = parseInt(label || labelOrLevel, 10);
  if (isFinite(px) && px > 0) return String(px) + "p";
  return label || null;
}

export function capNamed(target) {
  var h = parseQualityHeight(target);
  if (!h) return null;
  if (NAMED[h]) return NAMED[h];
  for (var i = 0; i < NAMED_HEIGHTS.length; i++) {
    if (NAMED_HEIGHTS[i] <= h) return NAMED[NAMED_HEIGHTS[i]];
  }
  return NAMED[144];
}

export function nearestBelow(availableQualities, target) {
  if (!Array.isArray(availableQualities) || availableQualities.length === 0) return null;
  var targetValue = parseQualityHeight(target);
  if (!targetValue) return null;

  var bestQuality = null;
  var bestHeight = -1;
  for (var i = 0; i < availableQualities.length; i++) {
    var entry = availableQualities[i];
    if (!entry) continue;
    var qName = typeof entry === "string" ? entry : entry.quality;
    var qLabel = typeof entry === "string" ? entry : (entry.qualityLabel || entry.quality);
    var h = parseQualityHeight(qLabel);
    if (!h || h > targetValue) continue;
    if (h > bestHeight) {
      bestHeight = h;
      bestQuality = qName || NAMED[h] || null;
    }
  }
  return bestQuality;
}

export function isWatchHash(hashOverride) {
  var h = typeof hashOverride === "string"
    ? hashOverride
    : (typeof location !== "undefined" && location && location.hash ? location.hash : "");
  return h.indexOf("#/watch") === 0;
}

function onWatchRoute() {
  var h = typeof location !== "undefined" && location && location.hash ? location.hash : "";
  return /#\/watch/.test(h);
}

export function isShortsVideo(player) {
  if (!player || typeof player.getVideoStats !== "function") return false;
  try {
    var stats = player.getVideoStats();
    if (!stats || typeof stats !== "object") return false;
    var keys = Object.keys(stats);
    for (var i = 0; i < keys.length; i++) {
      var val = stats[keys[i]];
      if (val === "shortspage") return true;
    }
  } catch (e) {}
  return false;
}

function previewCap() {
  var cap = typeof configRead === "function" ? configRead(CONFIG_KEYS.PREVIEW_CAP) : null;
  if (cap !== "240p" && cap !== "360p" && cap !== "480p" && cap !== "720p") return null;
  try {
    var budget = typeof getDeviceBudget === "function" ? getDeviceBudget() : null;
    if (budget && budget.tier === 0 && (cap === "480p" || cap === "720p")) {
      return "360p";
    }
  } catch (e) {}
  return cap;
}

function isPlaybackActiveState(state) {
  return !!(state && (state.isPlaying || state.isBuffering || state.isOrWillBePlaying));
}

function getOverrideKey(player) {
  if (!player) return "";
  try {
    var stats = typeof player.getVideoStats === "function" ? player.getVideoStats() : null;
    if (stats && stats.cpn) return String(stats.cpn);
  } catch (e) {}
  try {
    var data = typeof player.getVideoData === "function" ? player.getVideoData() : null;
    if (data && data.cpn) return String(data.cpn);
    if (data && data.video_id) return String(data.video_id);
  } catch (e) {}
  return getVideoId({ player: player }) || "";
}

var lastSeededHeight = 0;
var lastSeededRaw = "";

function invalidateSeedCache() {
  lastSeededHeight = 0;
  lastSeededRaw = "";
}

export function seedYtPlayerQuality(preferredOverride, nowOverride, storageOverride) {
  var pref = preferredOverride !== undefined
    ? preferredOverride
    : (typeof configRead === "function" ? configRead(CONFIG_KEYS.QUALITY) : null);
  var h = parseQualityHeight(pref);
  if (!h) return false;
  var storage = storageOverride || (typeof localStorage !== "undefined" ? localStorage : null);
  if (!storage || typeof storage.setItem !== "function") return false;
  var isDefaultCall = preferredOverride === undefined && nowOverride === undefined && storageOverride === undefined;
  if (isDefaultCall && lastSeededHeight === h && lastSeededRaw) {
    try {
      if (typeof storage.getItem === "function" && storage.getItem(STORAGE_KEY) === lastSeededRaw) {
        return true;
      }
    } catch (eRead) {}
  }
  var now = typeof nowOverride === "number" && isFinite(nowOverride)
    ? nowOverride
    : (Date.now ? Date.now() : new Date().getTime());
  var payload = {
    data: JSON.stringify({ quality: h, previousQuality: h }),
    expiration: now + THIRTY_DAYS_MS,
    creation: now,
  };
  var serialized = JSON.stringify(payload);
  try {
    storage.setItem(STORAGE_KEY, serialized);
    if (isDefaultCall) {
      lastSeededHeight = h;
      lastSeededRaw = serialized;
    }
    return true;
  } catch (e) {
    return false;
  }
}

function setBoundedEntry(mapObj, key, value) {
  if (!mapObj || !key) return;
  if (!Object.prototype.hasOwnProperty.call(mapObj, key)) {
    var keys = Object.keys(mapObj);
    if (keys.length >= MAX_OVERRIDE_ENTRIES) {
      delete mapObj[keys[0]];
    }
  }
  mapObj[key] = value;
}

function hasStreamingData(player) {
  if (!player) return false;
  try {
    if (player.streamingData) return true;
    if (typeof player.getPlayerResponse === "function") {
      var resp = player.getPlayerResponse();
      if (resp && resp.streamingData) return true;
    }
  } catch (e) {}
  return false;
}

class PreferredQualityHandler {
  #unsubscribers = [];
  #configListener = null;

  constructor() {
  var self = this;
  this._player = null;
  this._applyRetryTimer = null;
  this._applyRetryAttempts = 0;
  this._preStreamStop = null;
  this._preStreamStart = 0;
  this._lastVideoId = null;
  this._hasAppliedQuality = false;
  this._appliedRange = null;
  this._lastAppliedByKey = {};
  this._manualOverrides = {};
  this._applyingInternally = false;
  this._hashListener = null;

  this._handleStateChange = function () {
    self._onStateChange();
  };
  this._handleQualityChange = function (newQuality) {
    self._onQualityChange(newQuality);
  };

  // Seed localStorage['yt-player-quality'] at boot when a preferred height is configured.
  seedYtPlayerQuality();

  var routeIsWatch = onWatchRoute();
  var onRouteTransition = function () {
    var nowWatch = onWatchRoute();
    if (nowWatch === routeIsWatch) return;
    routeIsWatch = nowWatch;
    self._resetApplyState();
    if (isWatchHash()) {
      seedYtPlayerQuality();
      self._startPreStreamLock();
      self._onStateChange();
    } else {
      invalidateSeedCache();
    }
  };

  if (typeof onWatchEnter === "function" && typeof onWatchLeave === "function") {
    this.#trackUnsub(onWatchEnter(onRouteTransition));
    this.#trackUnsub(onWatchLeave(onRouteTransition));
  } else if (typeof subscribeRoute === "function") {
    this.#trackUnsub(subscribeRoute(onRouteTransition));
  }

  // Ensure pre-stream lock restarts on watch-to-watch hash navigation.
  if (typeof subscribeRoute === "function") {
    this.#trackUnsub(subscribeRoute(function () {
      if (isWatchHash() && self._player && !self._hasAppliedQuality && !isShortsVideo(self._player)) {
        seedYtPlayerQuality();
        self._startPreStreamLock();
      }
    }));
  }

  this._setupConfigListener();
  this.#trackUnsub(watchPlayer(function (player) { self._attachPlayer(player); }));
  this.#trackUnsub(
    watchVideoId(function (id) {
      if (id === self._lastVideoId) return;
      self._lastVideoId = id;
      self._resetApplyState();
      if (isWatchHash()) {
        self._startPreStreamLock();
      }
      self._onStateChange();
    })
  );
  }

  #trackUnsub(fn) {
  if (typeof fn === "function") this.#unsubscribers.push(fn);
  }

  _clearApplyRetry() {
  if (this._applyRetryTimer) {
    if (typeof this._applyRetryTimer === "function") this._applyRetryTimer();
    this._applyRetryTimer = null;
  }
  }

  _stopPreStreamPoll() {
  if (this._preStreamStop) {
    try { this._preStreamStop(); } catch (e) {}
    this._preStreamStop = null;
  }
  this._preStreamStart = 0;
  }

  _isManuallyOverridden(key) {
  if (!key) return false;
  return !!this._manualOverrides[key];
  }

  markManualOverride(key, quality) {
  if (!key) return;
  setBoundedEntry(this._manualOverrides, key, quality || true);
  this._stopPreStreamPoll();
  this._clearApplyRetry();
  }

  _onQualityChange(newQuality) {
  if (this._applyingInternally || !this._player) return;
  if (!isWatchHash() || isShortsVideo(this._player)) return;
  var key = getOverrideKey(this._player);
  if (!key) return;
  var expected = this._lastAppliedByKey[key];
  if (expected && newQuality && String(newQuality) !== expected) {
    invalidateSeedCache();
    this.markManualOverride(key, String(newQuality));
  }
  }

  _setRange(minQuality, maxQuality) {
  var videoId = this._currentVideoId();
  var minQ = minQuality;
  var maxQ = maxQuality !== undefined ? maxQuality : minQuality;
  var key = videoId + "|" + minQ + "|" + maxQ;
  if (this._appliedRange === key) return true;

  var overrideKey = getOverrideKey(this._player);
  if (this._isManuallyOverridden(overrideKey)) return false;

  this._applyingInternally = true;
  var ok = false;
  try {
    ok = setQualityRange(minQ, maxQ, { player: this._player });
  } finally {
    this._applyingInternally = false;
  }
  if (ok) {
    this._appliedRange = key;
    debugLog("playback", "quality set to", minQ === maxQ ? maxQ : minQ + " to " + maxQ);
    if (overrideKey) {
      setBoundedEntry(this._lastAppliedByKey, overrideKey, String(maxQ));
    }
  }
  return ok;
  }

  _currentVideoId() {
  return getVideoId({ player: this._player }) || "";
  }

  _resetApplyState() {
  this._clearApplyRetry();
  this._stopPreStreamPoll();
  this._applyRetryAttempts = 0;
  this._hasAppliedQuality = false;
  this._appliedRange = null;
  this._fallbackAttempted = false;
  }

  _attachPlayer(playerElement) {
  if (!playerElement) {
    if (this._player) {
      try {
        this._player.removeEventListener(EVENTS.YT_STATE_CHANGE, this._handleStateChange);
        this._player.removeEventListener(EVENTS.YT_QUALITY_CHANGE, this._handleQualityChange);
      } catch (e) {}
    }
    this._player = null;
    this._lastVideoId = null;
    this._resetApplyState();
    return;
  }
  if (playerElement === this._player) return;

  if (this._player) {
    try {
      this._player.removeEventListener(EVENTS.YT_STATE_CHANGE, this._handleStateChange);
      this._player.removeEventListener(EVENTS.YT_QUALITY_CHANGE, this._handleQualityChange);
    } catch (e) {}
  }
  this._player = playerElement;
  this._lastVideoId = null;
  this._resetApplyState();
  try {
    this._player.addEventListener(EVENTS.YT_STATE_CHANGE, this._handleStateChange);
  } catch (e) {
    console.warn("[AxoTube:preferredVideoQuality] Could not attach state change listener:", e);
  }
  try {
    this._player.addEventListener(EVENTS.YT_QUALITY_CHANGE, this._handleQualityChange);
  } catch (e) {}
  if (isWatchHash() && !isShortsVideo(this._player)) {
    this._startPreStreamLock();
  }
  this._onStateChange();
  }

  _setupConfigListener() {
  var self = this;
  if (!configChangeEmitter || typeof configChangeEmitter.addEventListener !== "function") return;
  this.#configListener = function (ev) {
    var key = ev && ev.detail ? ev.detail.key : null;
    if (key === CONFIG_KEYS.QUALITY || key === CONFIG_KEYS.PREVIEW_CAP) {
      invalidateSeedCache();
      seedYtPlayerQuality();
      self._resetApplyState();
      self._hasAppliedQuality = self._applyQuality();
      if (!self._hasAppliedQuality) self._scheduleApplyRetry();
    }
  };
  configChangeEmitter.addEventListener(EVENTS.CONFIG_CHANGE, this.#configListener);
  }

  _applyEarlyPreStreamRange() {
  if (!this._player || !isWatchHash() || isShortsVideo(this._player)) return false;
  var preferredQuality = typeof configRead === "function" ? configRead(CONFIG_KEYS.QUALITY) : null;
  var named = capNamed(preferredQuality);
  if (!named) return false;
  var overrideKey = getOverrideKey(this._player);
  if (this._isManuallyOverridden(overrideKey)) return false;
  // Avoid issuing a redundant ('auto', named) call when available qualities are already loaded
  // and playback is already active, so _applyQuality sends the exact locked range once.
  var available = getAvailableQualityData({ player: this._player });
  var state = getPlayerStateObject({ player: this._player });
  if (Array.isArray(available) && available.length > 0 && isPlaybackActiveState(state)) {
    return false;
  }
  return this._setRange("auto", named);
  }

  _startPreStreamLock() {
  var self = this;
  if (!this._player || !isWatchHash() || isShortsVideo(this._player)) return;
  var preferredQuality = typeof configRead === "function" ? configRead(CONFIG_KEYS.QUALITY) : null;
  var named = capNamed(preferredQuality);
  if (!named) return;
  var overrideKey = getOverrideKey(this._player);
  if (this._isManuallyOverridden(overrideKey)) return;

  // Apply early pre-stream range immediately if available qualities aren't ready yet.
  this._applyEarlyPreStreamRange();

  if (this._preStreamStop) return;
  var now = Date.now ? Date.now() : new Date().getTime();
  this._preStreamStart = now;
  this._preStreamStop = scheduleInterval(PRESTREAM_POLL_MS, function () {
    if (!self._player || !isWatchHash() || isShortsVideo(self._player)) {
      self._stopPreStreamPoll();
      return;
    }
    var key = getOverrideKey(self._player);
    if (self._isManuallyOverridden(key)) {
      self._stopPreStreamPoll();
      return;
    }
    var curNow = Date.now ? Date.now() : new Date().getTime();
    if (curNow - self._preStreamStart >= PRESTREAM_MAX_MS) {
      self._stopPreStreamPoll();
      return;
    }
    var available = getAvailableQualityData({ player: self._player });
    if (Array.isArray(available) && available.length > 0) {
      var applied = self._applyQuality();
      if (applied) {
        self._hasAppliedQuality = true;
        self._stopPreStreamPoll();
      }
      return;
    }
    if (hasStreamingData(self._player)) {
      self._applyEarlyPreStreamRange();
    }
  });
  }

  _scheduleApplyRetry() {
  var self = this;
  if (
    this._applyRetryTimer ||
    this._hasAppliedQuality ||
    this._applyRetryAttempts >= MAX_APPLY_RETRIES
  ) {
    return;
  }

  this._applyRetryAttempts += 1;
  this._applyRetryTimer = scheduleTimeout(function () {
    self._applyRetryTimer = null;
    try {
      var state = getPlayerStateObject({ player: self._player });
      if (!isPlaybackActiveState(state) || self._player !== getCurrentPlayer()) return;
      self._hasAppliedQuality = self._applyQuality();
      if (!self._hasAppliedQuality) self._scheduleApplyRetry();
    } catch (e) {
      console.warn("[AxoTube:preferredVideoQuality] Retry failed:", e);
    }
  }, APPLY_RETRY_DELAY_MS);
  }

  _onStateChange() {
  try {
    var state = getPlayerStateObject({ player: this._player });
    var videoData = this._player && typeof this._player.getVideoData === "function"
      ? this._player.getVideoData()
      : null;
    var videoId = videoData && videoData.video_id ? videoData.video_id : null;
    if (videoId !== this._lastVideoId) {
      this._lastVideoId = videoId;
      this._resetApplyState();
    }
    var overrideKey = getOverrideKey(this._player);
    if (this._isManuallyOverridden(overrideKey)) return;

    var isShorts = isShortsVideo(this._player);
    if (isShorts) {
      this._stopPreStreamPoll();
      return;
    }
    if (isWatchHash() && hasStreamingData(this._player) && !this._hasAppliedQuality && !this._preStreamStop) {
      this._startPreStreamLock();
    }
    if (isPlaybackActiveState(state) && !this._hasAppliedQuality) {
      this._hasAppliedQuality = this._applyQuality();
      if (this._hasAppliedQuality) {
        this._stopPreStreamPoll();
      } else {
        this._scheduleApplyRetry();
      }
    }
  } catch (e) {
    console.warn("[AxoTube:preferredVideoQuality] State change handler failed:", e);
  }
  }

  _applyQuality() {
  if (
    !this._player ||
    (typeof this._player.setPlaybackQualityRange !== "function" &&
      typeof this._player.setPlaybackQuality !== "function")
  ) {
    return false;
  }
  var overrideKey = getOverrideKey(this._player);
  if (this._isManuallyOverridden(overrideKey)) return false;

  var preferredQuality = typeof configRead === "function" ? configRead(CONFIG_KEYS.QUALITY) : null;
  var cap = onWatchRoute() ? null : previewCap();
  try {
    if (cap) {
      var capValue = parseInt(cap, 10);
      var prefValue = parseInt(preferredQuality, 10) || 0;
      var target = prefValue && prefValue < capValue ? preferredQuality : cap;
      var capQuality = this._determineQuality(target);
      if (!capQuality) return false;
      return this._setRange(capQuality, capQuality);
    }
    if (!preferredQuality || preferredQuality === "auto") {
      return this._setRange("auto", "auto");
    }
    var quality = this._determineQuality(preferredQuality);
    if (!quality) return false;
    return this._setRange(quality, quality);
  } catch (e) {
    console.warn("[AxoTube:preferredVideoQuality] Failed to apply quality:", e);
    return false;
  }
  }

  _determineQuality(preference) {
  try {
    var availableQualities = getAvailableQualityData({ player: this._player });
    if (!Array.isArray(availableQualities) || availableQualities.length === 0) return null;
    // Preferred resolution is a strict ceiling: never pick a higher rung.
    return nearestBelow(availableQualities, preference);
  } catch (e) {
    console.warn("[AxoTube:preferredVideoQuality] Quality determination failed:", e);
    return null;
  }
  }

  _stepDownQualityOnError() {
  if (this._fallbackAttempted || !this._player) return false;
  var available = getAvailableQualityData({ player: this._player });
  if (!Array.isArray(available) || available.length === 0) return false;
  var currentRange = this._appliedRange ? this._appliedRange.split("|") : [];
  var currentMax = currentRange.length === 3 ? currentRange[2] : "";
  var currentHeight = parseQualityHeight(currentMax);
  if (!currentHeight) {
    var pref = typeof configRead === "function" ? configRead(CONFIG_KEYS.QUALITY) : null;
    currentHeight = parseQualityHeight(pref);
  }
  if (!currentHeight) return false;
  var nextLower = nearestBelow(available, currentHeight - 1);
  if (!nextLower) return false;
  this._fallbackAttempted = true;
  var ok = this._setRange(nextLower, nextLower);
  if (ok) {
    this.restorePositionAfterReload();
  }
  return ok;
  }

  restorePositionAfterReload(savedPositionOverride) {
  var self = this;
  var player = this._player;
  if (!player) return false;
  var savedPos = typeof savedPositionOverride === "number" && isFinite(savedPositionOverride)
    ? savedPositionOverride
    : (typeof player.getCurrentTime === "function" ? player.getCurrentTime() : 0);
  if (!isFinite(savedPos) || savedPos <= 0) return false;
  if (this._restorePosStop) {
    try { this._restorePosStop(); } catch (e) {}
    this._restorePosStop = null;
  }
  var startTs = Date.now ? Date.now() : new Date().getTime();
  this._restorePosStop = scheduleInterval(500, function () {
    var nowTs = Date.now ? Date.now() : new Date().getTime();
    if (!self._player || nowTs - startTs >= 15000) {
      if (self._restorePosStop) {
        try { self._restorePosStop(); } catch (e1) {}
        self._restorePosStop = null;
      }
      return;
    }
    var cur = 0;
    try {
      cur = typeof self._player.getCurrentTime === "function" ? self._player.getCurrentTime() : 0;
    } catch (e2) {}
    if (typeof cur === "number" && isFinite(cur) && cur >= savedPos - 1) {
      if (self._restorePosStop) {
        try { self._restorePosStop(); } catch (e3) {}
        self._restorePosStop = null;
      }
      return;
    }
    try {
      if (typeof self._player.seekTo === "function") {
        self._player.seekTo(savedPos, true);
      }
    } catch (e4) {}
  });
  return true;
  }

  destroy() {
  this._clearApplyRetry();
  this._stopPreStreamPoll();
  if (this._restorePosStop) {
    try { this._restorePosStop(); } catch (e) {}
    this._restorePosStop = null;
  }
  if (this._player) {
    try {
      this._player.removeEventListener(EVENTS.YT_STATE_CHANGE, this._handleStateChange);
      this._player.removeEventListener(EVENTS.YT_QUALITY_CHANGE, this._handleQualityChange);
    } catch (e) {}
    this._player = null;
  }
  if (
    this.#configListener &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    try {
      configChangeEmitter.removeEventListener(EVENTS.CONFIG_CHANGE, this.#configListener);
    } catch (e) {}
    this.#configListener = null;
  }
  for (var i = 0; i < this.#unsubscribers.length; i++) {
    try {
      this.#unsubscribers[i]();
    } catch (e) {}
  }
  this.#unsubscribers = [];
  this._lastVideoId = null;
  this._appliedRange = null;
  this._hasAppliedQuality = false;
  this._fallbackAttempted = false;
  this._lastAppliedByKey = {};
  this._manualOverrides = {};
  }

}

var qualityHandlerInstance = null;

export function initPreferredVideoQuality() {
  if (qualityHandlerInstance) return qualityHandlerInstance;
  try {
    qualityHandlerInstance = new PreferredQualityHandler();
    setPreferredVideoQualityHandler(qualityHandlerInstance);
  } catch (e) {
    console.error(
      "[AxoTube:preferredVideoQuality] PreferredQualityHandler initialization failed:",
      e
    );
  }
  return qualityHandlerInstance;
}

export function destroyPreferredVideoQuality() {
  if (qualityHandlerInstance && typeof qualityHandlerInstance.destroy === "function") {
    try {
      qualityHandlerInstance.destroy();
    } catch (e) {}
  }
  qualityHandlerInstance = null;
  setPreferredVideoQualityHandler(null);
}

export function getResolutionClampInfo(opts) {
  var o = opts || {};
  var preferred =
    o.preferred !== undefined
      ? o.preferred
      : typeof configRead === "function"
        ? configRead(CONFIG_KEYS.QUALITY)
        : null;
  var preferredStr = typeof preferred === "string" && preferred ? preferred : "auto";
  var experimentalResolutionEnabled =
    typeof o.experimentalResolutionEnabled === "boolean"
      ? o.experimentalResolutionEnabled
      : typeof configRead === "function"
        ? !!configRead("enableExperimentalResolution")
        : false;
  var viewportHeight =
    typeof o.viewportHeight === "number" && isFinite(o.viewportHeight)
      ? o.viewportHeight
      : typeof window !== "undefined" && window && typeof window.innerHeight === "number" && isFinite(window.innerHeight)
        ? window.innerHeight
        : null;
  var player =
    o.player !== undefined
      ? o.player
      : typeof getCurrentPlayer === "function"
        ? getCurrentPlayer()
        : null;

  var actualMaxPx = 0;
  var actualMaxLabel = null;

  var maxPlayback =
    typeof getMaxPlaybackQuality === "function" ? getMaxPlaybackQuality({ player: player }) : null;
  if (maxPlayback && maxPlayback !== "auto") {
    var mpPx = parseQualityHeight(maxPlayback);
    if (mpPx > 0) {
      actualMaxPx = mpPx;
      actualMaxLabel = normalizeQualityLabel(maxPlayback);
    }
  }

  if (actualMaxPx === 0 && typeof getAvailableQualityData === "function") {
    var available = getAvailableQualityData({ player: player });
    if (Array.isArray(available) && available.length > 0) {
      for (var i = 0; i < available.length; i++) {
        var entry = available[i];
        if (!entry) continue;
        var candidate = entry.qualityLabel || entry.quality;
        var px = parseQualityHeight(candidate);
        if (px > actualMaxPx) {
          actualMaxPx = px;
          actualMaxLabel = normalizeQualityLabel(candidate);
        }
      }
    }
  }

  var preferredPx = Object.prototype.hasOwnProperty.call(HIGH_RES_PREFERENCES, preferredStr)
    ? HIGH_RES_PREFERENCES[preferredStr]
    : 0;
  var clamped = !!(
    preferredPx >= 1080 &&
    !experimentalResolutionEnabled &&
    actualMaxPx > 0 &&
    actualMaxPx < preferredPx
  );

  return {
    clamped: clamped,
    preferred: preferredStr,
    actualMax: actualMaxLabel,
    viewportHeight: viewportHeight,
    experimentalResolutionEnabled: experimentalResolutionEnabled,
    hint: clamped
      ? "Clamped to " + actualMaxLabel + " - enable Unlock 1440p / 4K in Experimental"
      : null,
  };
}
