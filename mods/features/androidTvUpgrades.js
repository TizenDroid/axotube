// Android TV Upgrades JS bridge:
// 1. VP9 Red-Tint Fix (deprioritizes broken VP9 profiles when AVC/H.264 or AV1 is available)
// 2. Watch Next Row progress reporting (5%-92% throttled every 15s + pause/exit, >=92% remove)
// 3. Voice Search Bridge (window.__axotubeVoiceSearch(query) with TV toast + search routing)
// Strictly ES5 / Chromium 47+ safe. Zero inset, zero clamp(), zero backdrop-filter, zero flex gap.

import { configRead, configChangeEmitter } from "../config.js";
import { subscribeVisibility } from "../shared/eventBus.js";
import { scheduleInterval } from "../shared/scheduler.js";

export var WATCH_NEXT_THROTTLE_MS = 15000;
export var WATCH_NEXT_MIN_RATIO = 0.05;
export var WATCH_NEXT_COMPLETE_RATIO = 0.92;
export var VOICE_TOAST_ID = "axo-voice-search-toast";
export var VOICE_TOAST_DURATION_MS = 3200;

var VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
var VP9_CODEC_RE = /\bvp0?9(?:\.\d{2})?\b/i;

var initialized = false;
// Compile-time platform gate: the Android Watch Next bridge does not exist on Tizen
// or webOS, so both fallbacks below are dropped from those bundles entirely
// (enforced by tests/v7-features.test.cjs).
var CAN_USE_ANDROID_BRIDGE =
  typeof __AXOTUBE_PLATFORM__ === "undefined" ||
  __AXOTUBE_PLATFORM__ === "all" ||
  __AXOTUBE_PLATFORM__ === "android";
var activeDeps = null;
var vp9FixActive = false;
var watchNextTimer = null;
var cancelWatchNextTimer = null;
var lastWatchNextReportAt = 0;
var lastWatchNextVideoId = "";
var removedVideoIds = {};
var configListener = null;
var boundVideoEl = null;
var videoPauseHandler = null;
var videoEndedHandler = null;
var pageHideHandler = null;
var visibilityUnsub = null;
var voiceToastTimer = null;
var ownVoiceSearchFn = null;

function safeConfigRead(readFn, key, fallback) {
  if (typeof readFn !== "function") return fallback;
  try {
    var val = readFn(key);
    return val === undefined ? fallback : val;
  } catch (e) {
    return fallback;
  }
}

export function getNativeAndroidBridge(win) {
  var w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  if (!w) return null;
  if (w.AxoTubeAndroid && typeof w.AxoTubeAndroid === "object") return w.AxoTubeAndroid;
  if (w.AndroidBridge && typeof w.AndroidBridge === "object") return w.AndroidBridge;
  return null;
}

export function isAndroidTvEnvironment(win, nav) {
  var w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  var n = nav !== undefined ? nav : typeof navigator !== "undefined" ? navigator : null;
  if (getNativeAndroidBridge(w)) return true;
  var ua = n && typeof n.userAgent === "string" ? n.userAgent : "";
  return /Android/i.test(ua);
}

// --- 1. VP9 Red-Tint Fix ---

export function isVp9MimeType(mimeType) {
  if (typeof mimeType !== "string" || !mimeType) return false;
  var lower = mimeType.toLowerCase();
  if (lower.indexOf("codecs") === -1 && lower.indexOf("vp9") === -1 && lower.indexOf("vp09") === -1) {
    return false;
  }
  return VP9_CODEC_RE.test(lower);
}

function hasAlternativeVideoCodec(nativeIsTypeSupported) {
  if (typeof nativeIsTypeSupported !== "function") return false;
  var candidates = [
    'video/mp4; codecs="avc1.640028"',
    'video/mp4; codecs="avc1.4d401f"',
    'video/mp4; codecs="av01.0.04M.08"',
  ];
  for (var i = 0; i < candidates.length; i++) {
    try {
      if (nativeIsTypeSupported(candidates[i])) return true;
    } catch (e) {}
  }
  return false;
}

function hasAlternativeCanPlay(nativeCanPlay, mediaEl) {
  if (typeof nativeCanPlay !== "function") return false;
  var candidates = [
    'video/mp4; codecs="avc1.640028"',
    'video/mp4; codecs="avc1.4d401f"',
    'video/mp4; codecs="av01.0.04M.08"',
  ];
  for (var i = 0; i < candidates.length; i++) {
    try {
      var res = nativeCanPlay.call(mediaEl, candidates[i]);
      if (res === "probably" || res === "maybe") return true;
    } catch (e) {}
  }
  return false;
}

export function installVp9RedTintFix(win) {
  var w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  if (!w) return false;
  var installed = false;

  if (w.MediaSource && typeof w.MediaSource.isTypeSupported === "function") {
    var nativeIsType =
      w.MediaSource.isTypeSupported.__axoVp9FixNative ||
      w.MediaSource.isTypeSupported.bind(w.MediaSource);

    var wrappedIsType = function (type) {
      if (isVp9MimeType(type) && hasAlternativeVideoCodec(nativeIsType)) {
        return false;
      }
      return nativeIsType(type);
    };
    wrappedIsType.__axoVp9FixNative = nativeIsType;
    w.MediaSource.isTypeSupported = wrappedIsType;
    installed = true;
  }

  if (
    w.HTMLMediaElement &&
    w.HTMLMediaElement.prototype &&
    typeof w.HTMLMediaElement.prototype.canPlayType === "function"
  ) {
    var nativeCanPlay =
      w.HTMLMediaElement.prototype.canPlayType.__axoVp9FixNative ||
      w.HTMLMediaElement.prototype.canPlayType;

    var wrappedCanPlay = function (type) {
      if (isVp9MimeType(type) && hasAlternativeCanPlay(nativeCanPlay, this)) {
        return "";
      }
      return nativeCanPlay.call(this, type);
    };
    wrappedCanPlay.__axoVp9FixNative = nativeCanPlay;
    w.HTMLMediaElement.prototype.canPlayType = wrappedCanPlay;
    installed = true;
  }

  var bridge = getNativeAndroidBridge(w);
  if (bridge && typeof bridge.setVp9RedTintFixEnabled === "function") {
    try {
      bridge.setVp9RedTintFixEnabled(true);
    } catch (e) {}
  }

  vp9FixActive = installed;
  return installed;
}

export function uninstallVp9RedTintFix(win) {
  var w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  if (!w) {
    vp9FixActive = false;
    return false;
  }
  var restored = false;

  if (w.MediaSource && w.MediaSource.isTypeSupported && w.MediaSource.isTypeSupported.__axoVp9FixNative) {
    w.MediaSource.isTypeSupported = w.MediaSource.isTypeSupported.__axoVp9FixNative;
    restored = true;
  }

  if (
    w.HTMLMediaElement &&
    w.HTMLMediaElement.prototype &&
    w.HTMLMediaElement.prototype.canPlayType &&
    w.HTMLMediaElement.prototype.canPlayType.__axoVp9FixNative
  ) {
    w.HTMLMediaElement.prototype.canPlayType = w.HTMLMediaElement.prototype.canPlayType.__axoVp9FixNative;
    restored = true;
  }

  var bridge = getNativeAndroidBridge(w);
  if (bridge && typeof bridge.setVp9RedTintFixEnabled === "function") {
    try {
      bridge.setVp9RedTintFixEnabled(false);
    } catch (e) {}
  }

  vp9FixActive = false;
  return restored;
}

// --- 2. Watch Next Progress Reporting ---

export function extractVideoIdFromLocation(loc) {
  var l = loc || (typeof location !== "undefined" ? location : null);
  if (!l) return "";
  var source = String(l.hash || "") + " " + String(l.search || "");
  var m = /[?&#]v=([A-Za-z0-9_-]{11})/.exec(source);
  return m && m[1] ? m[1] : "";
}

/**
 * Pure decision helper for Watch Next reporting.
 * Returns "update" (5%..92%), "remove" (>=92% or ended), or "skip" (<5% or invalid).
 */
export function evaluateWatchNextAction(state) {
  if (!state || typeof state !== "object") return "skip";
  var videoId = typeof state.videoId === "string" ? state.videoId.trim() : "";
  if (!VIDEO_ID_RE.test(videoId)) return "skip";

  var durationSec = Number(state.duration);
  var currentSec = Number(state.currentTime);
  if (state.ended) return "remove";
  if (!isFinite(durationSec) || durationSec <= 0 || !isFinite(currentSec) || currentSec < 0) {
    return "skip";
  }

  var ratio = currentSec / durationSec;
  if (ratio >= WATCH_NEXT_COMPLETE_RATIO) return "remove";
  if (ratio < WATCH_NEXT_MIN_RATIO) return "skip";
  return "update";
}

export function reportWatchNextProgress(state, depsOverride) {
  var deps = depsOverride || activeDeps;
  if (!deps) return { action: "skip", dispatched: false };

  var enabled = safeConfigRead(deps.configRead, "enableAndroidWatchNext", true) !== false;
  if (!enabled) return { action: "skip", dispatched: false };

  var bridge = getNativeAndroidBridge(deps.window);
  if (!bridge) return { action: "skip", dispatched: false };

  var action = evaluateWatchNextAction(state);
  if (action === "skip") return { action: "skip", dispatched: false };

  var videoId = state.videoId.trim();
  var nowMs = typeof deps.now === "function" ? deps.now() : Date.now();
  var force = !!(state && state.force);

  if (action === "remove") {
    if (removedVideoIds[videoId] && !force) {
      return { action: "remove", dispatched: false, throttled: true };
    }
    var removed = false;
    if (typeof bridge.removeWatchNext === "function") {
      try {
        bridge.removeWatchNext(videoId);
        removed = true;
      } catch (e) {}
    } else if (CAN_USE_ANDROID_BRIDGE && typeof bridge.publishWatchNext === "function") {
      try {
        bridge.publishWatchNext(JSON.stringify({ videoId: videoId, completed: true }));
        removed = true;
      } catch (e) {}
    }
    if (removed) {
      removedVideoIds[videoId] = true;
      lastWatchNextReportAt = nowMs;
      lastWatchNextVideoId = videoId;
    }
    return { action: "remove", dispatched: removed };
  }

  // Throttle periodic updates to once every 15s unless forced (pause/exit) or video changed.
  if (
    !force &&
    lastWatchNextVideoId === videoId &&
    nowMs - lastWatchNextReportAt < WATCH_NEXT_THROTTLE_MS
  ) {
    return { action: "update", dispatched: false, throttled: true };
  }

  var title = typeof state.title === "string" && state.title.trim() ? state.title.trim() : videoId;
  var channel = typeof state.channel === "string" ? state.channel.trim() : "";
  var posterArtUri =
    typeof state.posterArtUri === "string" && state.posterArtUri.trim()
      ? state.posterArtUri.trim()
      : "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";
  var positionMs = Math.max(0, Math.floor(Number(state.currentTime) * 1000));
  var durationMs = Math.max(0, Math.floor(Number(state.duration) * 1000));

  var dispatched = false;
  if (typeof bridge.updateWatchNext === "function") {
    try {
      bridge.updateWatchNext(videoId, title, channel, posterArtUri, positionMs, durationMs);
      dispatched = true;
    } catch (e) {}
  } else if (CAN_USE_ANDROID_BRIDGE && typeof bridge.publishWatchNext === "function") {
    try {
      bridge.publishWatchNext(
        JSON.stringify({
          videoId: videoId,
          title: title,
          channel: channel,
          posterArtUri: posterArtUri,
          positionMs: positionMs,
          durationMs: durationMs,
          completed: false,
        })
      );
      dispatched = true;
    } catch (e) {}
  }

  if (dispatched) {
    delete removedVideoIds[videoId];
    lastWatchNextReportAt = nowMs;
    lastWatchNextVideoId = videoId;
  }

  return { action: "update", dispatched: dispatched };
}

function collectCurrentPlaybackState(deps, force) {
  if (!deps) return null;
  if (typeof deps.getPlaybackState === "function") {
    try {
      var custom = deps.getPlaybackState();
      if (custom && typeof custom === "object") {
        custom.force = !!force;
        return custom;
      }
    } catch (e) {}
  }

  var doc = deps.document;
  var win = deps.window;
  var video = doc && typeof doc.querySelector === "function" ? doc.querySelector("video") : null;
  if (!video) return null;

  var videoId = extractVideoIdFromLocation(win && win.location);
  if (!videoId) return null;

  var title = doc && typeof doc.title === "string" ? doc.title.replace(/\s*-\s*YouTube\s*$/i, "").trim() : "";
  return {
    videoId: videoId,
    title: title || videoId,
    channel: "",
    posterArtUri: "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg",
    currentTime: Number(video.currentTime) || 0,
    duration: Number(video.duration) || 0,
    ended: !!video.ended,
    force: !!force,
  };
}

function bindVideoEvents(deps) {
  var doc = deps && deps.document;
  if (!doc || typeof doc.querySelector !== "function") return;
  var video = null;
  try {
    video = doc.querySelector("video");
  } catch (e) {}
  if (video === boundVideoEl) return;

  unbindVideoEvents();
  if (!video || typeof video.addEventListener !== "function") return;

  boundVideoEl = video;
  videoPauseHandler = function () {
    var st = collectCurrentPlaybackState(activeDeps, true);
    if (st) reportWatchNextProgress(st, activeDeps);
  };
  videoEndedHandler = function () {
    var st = collectCurrentPlaybackState(activeDeps, true);
    if (st) {
      st.ended = true;
      reportWatchNextProgress(st, activeDeps);
    }
  };
  boundVideoEl.addEventListener("pause", videoPauseHandler);
  boundVideoEl.addEventListener("ended", videoEndedHandler);
}

function unbindVideoEvents() {
  if (boundVideoEl && typeof boundVideoEl.removeEventListener === "function") {
    try {
      if (videoPauseHandler) boundVideoEl.removeEventListener("pause", videoPauseHandler);
      if (videoEndedHandler) boundVideoEl.removeEventListener("ended", videoEndedHandler);
    } catch (e) {}
  }
  boundVideoEl = null;
  videoPauseHandler = null;
  videoEndedHandler = null;
}

// --- 3. Voice Search Bridge ---

function clearVoiceToast(deps) {
  if (voiceToastTimer !== null && deps && typeof deps.clearTimeout === "function") {
    try {
      deps.clearTimeout(voiceToastTimer);
    } catch (e) {}
  }
  voiceToastTimer = null;
  var doc = deps && deps.document;
  if (doc && typeof doc.getElementById === "function") {
    var el = doc.getElementById(VOICE_TOAST_ID);
    if (el && el.parentNode && typeof el.parentNode.removeChild === "function") {
      try {
        el.parentNode.removeChild(el);
      } catch (e) {}
    }
  }
}

function showVoiceToast(message, deps) {
  if (deps && typeof deps.showToast === "function") {
    try {
      deps.showToast("AxoTube", message);
      return true;
    } catch (e) {}
  }
  var doc = deps && deps.document;
  if (!doc || typeof doc.createElement !== "function") return false;
  clearVoiceToast(deps);

  var el = doc.createElement("div");
  el.id = VOICE_TOAST_ID;
  el.textContent = message;
  if (el.style) {
    el.style.position = "fixed";
    el.style.left = "50%";
    el.style.bottom = "48px";
    el.style.transform = "translateX(-50%)";
    el.style.padding = "12px 22px";
    el.style.borderRadius = "12px";
    el.style.backgroundColor = "rgba(24,24,24,0.94)";
    el.style.color = "#ffffff";
    el.style.fontSize = "18px";
    el.style.zIndex = "2147483647";
    el.style.pointerEvents = "none";
  }

  var parent = doc.body || doc.documentElement;
  if (parent && typeof parent.appendChild === "function") {
    parent.appendChild(el);
  }
  if (deps && typeof deps.setTimeout === "function") {
    voiceToastTimer = deps.setTimeout(function () {
      clearVoiceToast(deps);
    }, VOICE_TOAST_DURATION_MS);
  }
  return true;
}

function trySubmitSearchInput(doc, query) {
  if (!doc || typeof doc.querySelector !== "function") return false;
  var selectors = [
    'input[type="search"]',
    'input[name="search_query"]',
    "ytlr-search-text-box input",
    "#search-input input",
  ];
  var input = null;
  for (var i = 0; i < selectors.length; i++) {
    try {
      var candidate = doc.querySelector(selectors[i]);
      if (candidate) {
        input = candidate;
        break;
      }
    } catch (e) {}
  }
  if (!input) return false;

  try {
    input.value = query;
    if (typeof input.dispatchEvent === "function") {
      if (typeof Event === "function") {
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
      if (typeof KeyboardEvent === "function") {
        var enterEvt = new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        });
        input.dispatchEvent(enterEvt);
      }
    }
    return true;
  } catch (e) {
    return false;
  }
}

export function handleVoiceSearchQuery(rawQuery, depsOverride) {
  var deps = depsOverride || activeDeps;
  if (!deps) return false;
  var enabled = safeConfigRead(deps.configRead, "enableAndroidVoiceSearch", true) !== false;
  if (!enabled) return false;

  if (typeof rawQuery !== "string") return false;
  var query = rawQuery.replace(/[\r\n\t]+/g, " ").trim();
  if (!query) return false;

  showVoiceToast("Voice search: " + query, deps);

  var submittedInput = trySubmitSearchInput(deps.document, query);
  var win = deps.window;
  var targetHash = "#/search?q=" + encodeURIComponent(query);
  if (!submittedInput && win && win.location) {
    win.location.hash = targetHash;
  }
  return { query: query, hash: targetHash, usedInput: submittedInput };
}

// --- Lifecycle ---

function resolveDeps(overrides) {
  var d = overrides || {};
  return {
    window: d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null,
    document: d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null,
    navigator: d.navigator !== undefined ? d.navigator : typeof navigator !== "undefined" ? navigator : null,
    configRead: typeof d.configRead === "function" ? d.configRead : configRead,
    configChangeEmitter: d.configChangeEmitter !== undefined ? d.configChangeEmitter : configChangeEmitter,
    customTimers: typeof d.setInterval === "function",
    setInterval: typeof d.setInterval === "function" ? d.setInterval : setInterval,
    clearInterval: typeof d.clearInterval === "function" ? d.clearInterval : clearInterval,
    setTimeout: typeof d.setTimeout === "function" ? d.setTimeout : setTimeout,
    clearTimeout: typeof d.clearTimeout === "function" ? d.clearTimeout : clearTimeout,
    now: typeof d.now === "function" ? d.now : function () { return Date.now(); },
    showToast: typeof d.showToast === "function" ? d.showToast : null,
    getPlaybackState: typeof d.getPlaybackState === "function" ? d.getPlaybackState : null,
  };
}

function syncVp9FixState(deps) {
  var win = deps && deps.window;
  var cfgEnabled = !!safeConfigRead(deps.configRead, "enableAndroidVp9RedTintFix", false);
  var nativeFlag = !!(win && win.__AXOTUBE_ANDROID_VP9_RED_TINT_FIX__);
  var shouldEnable = (cfgEnabled || nativeFlag) && isAndroidTvEnvironment(win, deps.navigator);
  if (shouldEnable) {
    installVp9RedTintFix(win);
  } else if (vp9FixActive) {
    uninstallVp9RedTintFix(win);
  }
}

function syncAndroidAmbilightState(deps) {
  var win = deps && deps.window;
  if (!isAndroidTvEnvironment(win, deps && deps.navigator)) return;
  var enabled = !!safeConfigRead(deps && deps.configRead, "enableAndroidAmbilight", false);
  if (win) win.__AXOTUBE_ANDROID_AMBILIGHT__ = enabled;
  var bridge = getNativeAndroidBridge(win);
  if (bridge && typeof bridge.setAndroidAmbilightEnabled === "function") {
    try {
      bridge.setAndroidAmbilightEnabled(enabled);
    } catch (e) {}
  }
}

export function initAndroidTvUpgrades(deps) {
  if (initialized) return false;
  activeDeps = resolveDeps(deps);
  initialized = true;
  lastWatchNextReportAt = 0;
  lastWatchNextVideoId = "";
  removedVideoIds = {};

  var win = activeDeps.window;
  var doc = activeDeps.document;

  // 1. VP9 Red-Tint Fix & Android Ambilight capture surface mode
  syncVp9FixState(activeDeps);
  syncAndroidAmbilightState(activeDeps);

  // 2. Watch Next periodic + lifecycle reporting
  var watchNextEnabled = safeConfigRead(activeDeps.configRead, "enableAndroidWatchNext", true) !== false;
  var bridge = getNativeAndroidBridge(win);
  if (bridge && typeof bridge.setWatchNextEnabled === "function") {
    try {
      bridge.setWatchNextEnabled(watchNextEnabled);
    } catch (e) {}
  }

  bindVideoEvents(activeDeps);
  var watchNextTick = function () {
    bindVideoEvents(activeDeps);
    var st = collectCurrentPlaybackState(activeDeps, false);
    if (st) reportWatchNextProgress(st, activeDeps);
  };
  if (activeDeps.customTimers && typeof activeDeps.setInterval === "function") {
    watchNextTimer = activeDeps.setInterval(watchNextTick, WATCH_NEXT_THROTTLE_MS);
  } else if (typeof scheduleInterval === "function") {
    cancelWatchNextTimer = scheduleInterval(watchNextTick, WATCH_NEXT_THROTTLE_MS);
  } else if (typeof activeDeps.setInterval === "function") {
    watchNextTimer = activeDeps.setInterval(watchNextTick, WATCH_NEXT_THROTTLE_MS);
  }

  if (win && typeof win.addEventListener === "function") {
    pageHideHandler = function () {
      var st = collectCurrentPlaybackState(activeDeps, true);
      if (st) reportWatchNextProgress(st, activeDeps);
    };
    win.addEventListener("pagehide", pageHideHandler);
    win.addEventListener("beforeunload", pageHideHandler);
  }

  if (doc && typeof subscribeVisibility === "function") {
    visibilityUnsub = subscribeVisibility(
      function () {
        if (doc.hidden) {
          var st = collectCurrentPlaybackState(activeDeps, true);
          if (st) reportWatchNextProgress(st, activeDeps);
        }
      },
      { document: doc, window: win }
    );
  }

  // 3. Voice Search Bridge
  var voiceEnabled = safeConfigRead(activeDeps.configRead, "enableAndroidVoiceSearch", true) !== false;
  if (bridge && typeof bridge.setVoiceSearchEnabled === "function") {
    try {
      bridge.setVoiceSearchEnabled(voiceEnabled);
    } catch (e) {}
  }

  if (win) {
    ownVoiceSearchFn = function (query) {
      return handleVoiceSearchQuery(query, activeDeps);
    };
    win.__axotubeVoiceSearch = ownVoiceSearchFn;
  }

  if (voiceEnabled && bridge && typeof bridge.consumePendingVoiceQuery === "function") {
    try {
      var pending = bridge.consumePendingVoiceQuery();
      if (typeof pending === "string" && pending.trim()) {
        handleVoiceSearchQuery(pending, activeDeps);
      }
    } catch (e) {}
  }

  // Config change listener
  var emitter = activeDeps.configChangeEmitter;
  if (emitter && typeof emitter.addEventListener === "function") {
    configListener = function (evt) {
      if (!evt || !evt.detail) return;
      if (evt.detail.key === "enableAndroidVp9RedTintFix") {
        syncVp9FixState(activeDeps);
      } else if (evt.detail.key === "enableAndroidAmbilight") {
        syncAndroidAmbilightState(activeDeps);
      } else if (evt.detail.key === "enableAndroidWatchNext") {
        var b = getNativeAndroidBridge(activeDeps.window);
        if (b && typeof b.setWatchNextEnabled === "function") {
          try {
            b.setWatchNextEnabled(evt.detail.value !== false);
          } catch (e) {}
        }
      } else if (evt.detail.key === "enableAndroidVoiceSearch") {
        var bv = getNativeAndroidBridge(activeDeps.window);
        if (bv && typeof bv.setVoiceSearchEnabled === "function") {
          try {
            bv.setVoiceSearchEnabled(evt.detail.value !== false);
          } catch (e) {}
        }
      }
    };
    emitter.addEventListener("configChange", configListener);
  }

  return true;
}

export function destroyAndroidTvUpgrades() {
  if (!initialized) return false;

  if (typeof cancelWatchNextTimer === "function") {
    try {
      cancelWatchNextTimer();
    } catch (e) {}
    cancelWatchNextTimer = null;
  }
  if (watchNextTimer !== null && activeDeps && typeof activeDeps.clearInterval === "function") {
    try {
      activeDeps.clearInterval(watchNextTimer);
    } catch (e) {}
  }
  watchNextTimer = null;

  unbindVideoEvents();

  if (activeDeps && activeDeps.window) {
    if (pageHideHandler && typeof activeDeps.window.removeEventListener === "function") {
      try {
        activeDeps.window.removeEventListener("pagehide", pageHideHandler);
        activeDeps.window.removeEventListener("beforeunload", pageHideHandler);
      } catch (e) {}
    }
    if (activeDeps.window.__axotubeVoiceSearch === ownVoiceSearchFn) {
      delete activeDeps.window.__axotubeVoiceSearch;
    }
    if (vp9FixActive) {
      uninstallVp9RedTintFix(activeDeps.window);
    }
  }

  if (typeof visibilityUnsub === "function") {
    try {
      visibilityUnsub();
    } catch (e) {}
  }

  if (
    configListener &&
    activeDeps &&
    activeDeps.configChangeEmitter &&
    typeof activeDeps.configChangeEmitter.removeEventListener === "function"
  ) {
    try {
      activeDeps.configChangeEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
  }

  clearVoiceToast(activeDeps);

  ownVoiceSearchFn = null;
  pageHideHandler = null;
  visibilityUnsub = null;
  configListener = null;
  activeDeps = null;
  lastWatchNextReportAt = 0;
  lastWatchNextVideoId = "";
  removedVideoIds = {};
  initialized = false;
  return true;
}

export var init = initAndroidTvUpgrades;
export var destroy = destroyAndroidTvUpgrades;
