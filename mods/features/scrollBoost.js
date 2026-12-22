// Scroll Boost & Rapid D-pad Queue for YouTube TV's Kabuki virtual lists.
// Tunes tectonicConfig.featureSwitches list animation durations and queues
// rapid fresh D-pad taps while a yt-virtual-list is mid-scroll.
// Strictly ES5 / Chromium 47+ safe.
import { configRead, configChangeEmitter } from "../config.js";
import { scheduleInterval, scheduleTimeout } from "../shared/scheduler.js";

export var DEFAULT_DURATIONS = {
  verticalListDurationMs: 300,
  horizontalListDurationMs: 200,
};

export var SCROLL_PRESETS = {
  "1": { verticalListDurationMs: 300, horizontalListDurationMs: 200 },
  "1.25": { verticalListDurationMs: 224, horizontalListDurationMs: 144 },
  "1.5": { verticalListDurationMs: 173, horizontalListDurationMs: 106 },
  "2": { verticalListDurationMs: 110, horizontalListDurationMs: 60 },
  "2.5": { verticalListDurationMs: 71, horizontalListDurationMs: 31 },
  "3": { verticalListDurationMs: 46, horizontalListDurationMs: 13 },
};

var MAX_QUEUE_LEN = 10;
var FRESH_TAP_GAP_MS = 90;
var DRAIN_TICK_MS = 16;
var MAX_DRAIN_TICKS = 120;
var RETRY_MS = 250;
var MAX_RETRIES = 40;

var initialized = false;
var configListener = null;
var retryTimer = null;
var retries = 0;
var wrappedProto = null;
var originalOnKeyDown = null;
var queueStore = null;
var fallbackEntries = [];
var activeDrainStates = [];
var savedSwitchDefaults = null;

function nowMs() {
  return Date.now ? Date.now() : new Date().getTime();
}

function getFeatureSwitches(winOverride) {
  var win = winOverride || (typeof window !== "undefined" ? window : null);
  if (!win || !win.tectonicConfig || typeof win.tectonicConfig.featureSwitches !== "object") {
    return null;
  }
  return win.tectonicConfig.featureSwitches;
}

function getQueueState(component) {
  if (!component) return null;
  if (typeof WeakMap === "function") {
    if (!queueStore) queueStore = new WeakMap();
    var state = queueStore.get(component);
    if (!state) {
      state = { queue: [], lastTapAt: 0, drainStop: null, drainTicks: 0 };
      queueStore.set(component, state);
    }
    return state;
  }
  for (var i = 0; i < fallbackEntries.length; i++) {
    if (fallbackEntries[i].key === component) return fallbackEntries[i].value;
  }
  var entryState = { queue: [], lastTapAt: 0, drainStop: null, drainTicks: 0 };
  fallbackEntries.push({ key: component, value: entryState });
  return entryState;
}

export function getQueueForComponent(component) {
  var state = getQueueState(component);
  return state ? state.queue : [];
}

export function isVirtualListMoving(component) {
  return !!(component && component.j && typeof component.j.isActive === "function" && component.j.isActive());
}

function untrackDrainState(state) {
  var idx = activeDrainStates.indexOf(state);
  if (idx !== -1) activeDrainStates.splice(idx, 1);
}

function stopDrain(state) {
  if (state && state.drainStop) {
    try { state.drainStop(); } catch (e) {}
    state.drainStop = null;
  }
  if (state) {
    state.drainTicks = 0;
    untrackDrainState(state);
  }
}

function flushAllQueues() {
  var copy = activeDrainStates.slice();
  for (var i = 0; i < copy.length; i++) {
    copy[i].queue.length = 0;
    stopDrain(copy[i]);
  }
  activeDrainStates = [];
}

var BLOCKING_UI_TTL_MS = 250;
var blockingUiCacheVal = false;
var blockingUiCacheAt = -1;
var blockingUiCacheDoc = null;

export function invalidateBlockingUiCache() {
  blockingUiCacheAt = -1;
  blockingUiCacheDoc = null;
}

function hasBlockingUi(docOverride, clockFn) {
  var doc = docOverride || (typeof document !== "undefined" ? document : null);
  if (!doc) return false;
  var active = doc.activeElement;
  if (active) {
    var tag = active.tagName ? String(active.tagName).toUpperCase() : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || active.isContentEditable) {
      return true;
    }
  }
  var now = typeof clockFn === "function" ? clockFn() : nowMs();
  if (blockingUiCacheDoc === doc && blockingUiCacheAt >= 0 && now - blockingUiCacheAt < BLOCKING_UI_TTL_MS) {
    return blockingUiCacheVal;
  }
  var blocked = false;
  if (typeof doc.querySelector === "function") {
    try {
      var dialog = doc.querySelector('#axotube-settings-overlay, [role="dialog"]');
      if (
        dialog &&
        !dialog.__instance &&
        (dialog.id === "axotube-settings-overlay" ||
          (typeof dialog.getAttribute === "function" && dialog.getAttribute("role") === "dialog"))
      ) {
        blocked = true;
      } else {
        var popup = doc.querySelector("ytlr-popup-container");
        if (popup && popup.children && popup.children.length > 0) {
          blocked = true;
        }
      }
    } catch (e) {}
  }
  blockingUiCacheDoc = doc;
  blockingUiCacheVal = blocked;
  blockingUiCacheAt = now;
  return blocked;
}

function clearComponentQueue(component) {
  var state = getQueueState(component);
  if (!state) return;
  state.queue.length = 0;
  stopDrain(state);
}

function ensureDrainLoop(component, state, invokeOriginal) {
  if (state.drainStop) return;
  state.drainTicks = 0;
  if (activeDrainStates.indexOf(state) === -1) {
    activeDrainStates.push(state);
  }
  state.drainStop = scheduleInterval(DRAIN_TICK_MS, function () {
    if (!state.queue.length) {
      stopDrain(state);
      return;
    }
    state.drainTicks += 1;
    if (state.drainTicks > MAX_DRAIN_TICKS) {
      state.queue.length = 0;
      stopDrain(state);
      return;
    }
    if (isVirtualListMoving(component)) return;
    state.drainTicks = 0;
    var nextEvent = state.queue.shift();
    try {
      invokeOriginal.call(component, nextEvent);
    } catch (e) {}
    if (!state.queue.length) {
      stopDrain(state);
    }
  });
}

function readScrollSpeed() {
  var val = typeof configRead === "function" ? configRead("scrollSpeed") : "1";
  if (val === null || val === undefined || val === "") return "1";
  var str = String(val);
  return Object.prototype.hasOwnProperty.call(SCROLL_PRESETS, str) ? str : "1";
}

function isRapidQueueEnabled() {
  if (typeof configRead !== "function") return true;
  var val = configRead("enableRapidDpadQueue");
  return val === undefined ? true : !!val;
}

export function applyScrollSpeed(speedOverride, winOverride) {
  var sw = getFeatureSwitches(winOverride);
  if (!sw) return false;
  var speed = speedOverride !== undefined ? String(speedOverride) : readScrollSpeed();
  var preset = Object.prototype.hasOwnProperty.call(SCROLL_PRESETS, speed)
    ? SCROLL_PRESETS[speed]
    : SCROLL_PRESETS["1"];

  if (!savedSwitchDefaults) {
    savedSwitchDefaults = {
      verticalListDurationMs: sw.verticalListDurationMs,
      horizontalListDurationMs: sw.horizontalListDurationMs,
      enableCancellableJobDeferral: sw.enableCancellableJobDeferral,
      enableDeferredThumbnailOnScroll: sw.enableDeferredThumbnailOnScroll,
      enableVirtualListItemTransition: sw.enableVirtualListItemTransition,
    };
  }

  if (speed === "1") {
    sw.verticalListDurationMs =
      savedSwitchDefaults && savedSwitchDefaults.verticalListDurationMs !== undefined
        ? savedSwitchDefaults.verticalListDurationMs
        : DEFAULT_DURATIONS.verticalListDurationMs;
    sw.horizontalListDurationMs =
      savedSwitchDefaults && savedSwitchDefaults.horizontalListDurationMs !== undefined
        ? savedSwitchDefaults.horizontalListDurationMs
        : DEFAULT_DURATIONS.horizontalListDurationMs;
    if (savedSwitchDefaults) {
      if (savedSwitchDefaults.enableCancellableJobDeferral !== undefined) {
        sw.enableCancellableJobDeferral = savedSwitchDefaults.enableCancellableJobDeferral;
      }
      if (savedSwitchDefaults.enableDeferredThumbnailOnScroll !== undefined) {
        sw.enableDeferredThumbnailOnScroll = savedSwitchDefaults.enableDeferredThumbnailOnScroll;
      }
      if (savedSwitchDefaults.enableVirtualListItemTransition !== undefined) {
        sw.enableVirtualListItemTransition = savedSwitchDefaults.enableVirtualListItemTransition;
      }
    }
    return true;
  }

  sw.verticalListDurationMs = preset.verticalListDurationMs;
  sw.horizontalListDurationMs = preset.horizontalListDurationMs;
  sw.enableCancellableJobDeferral = true;
  sw.enableDeferredThumbnailOnScroll = true;
  sw.enableVirtualListItemTransition = false;
  return true;
}

export function wrapVirtualListPrototype(docOverride, opts) {
  var doc = docOverride || (typeof document !== "undefined" ? document : null);
  if (!doc || typeof doc.querySelector !== "function") return false;
  var vl = doc.querySelector("yt-virtual-list");
  if (!vl || !vl.__instance) return false;
  var proto = Object.getPrototypeOf(vl.__instance);
  if (!proto || typeof proto.onKeyDown !== "function") return false;
  if (proto.onKeyDown.__axoScrollBoostWrapped) return true;

  var orig = proto.onKeyDown;
  var enabledCheck = opts && typeof opts.isEnabled === "function" ? opts.isEnabled : isRapidQueueEnabled;
  var clockFn = opts && typeof opts.now === "function" ? opts.now : nowMs;

  function wrappedOnKeyDown(event) {
    if (!enabledCheck() || hasBlockingUi(doc, clockFn)) {
      clearComponentQueue(this);
      return orig.call(this, event);
    }
    var state = getQueueState(this);
    if (!state) return orig.call(this, event);

    // Held key repeat clears the queued taps and passes straight through.
    if (event && event.repeat) {
      clearComponentQueue(this);
      return orig.call(this, event);
    }

    var now = clockFn();
    var gap = state.lastTapAt > 0 ? now - state.lastTapAt : Infinity;
    state.lastTapAt = now;
    var isFreshTap = !(event && event.repeat) && gap > FRESH_TAP_GAP_MS;

    if (isVirtualListMoving(this) && isFreshTap) {
      if (state.queue.length < MAX_QUEUE_LEN) {
        state.queue.push(event);
      }
      if (state.queue.length > 0) {
        ensureDrainLoop(this, state, orig);
      }
      return undefined;
    }

    return orig.call(this, event);
  }

  wrappedOnKeyDown.__axoScrollBoostWrapped = true;
  wrappedProto = proto;
  originalOnKeyDown = orig;
  proto.onKeyDown = wrappedOnKeyDown;
  return true;
}

function clearRetry() {
  if (retryTimer) {
    if (typeof retryTimer === "function") retryTimer();
    retryTimer = null;
  }
}

function trySetup() {
  var speedOk = applyScrollSpeed();
  var queueOk = isRapidQueueEnabled() ? wrapVirtualListPrototype() : true;
  if (speedOk && queueOk) return;
  retries += 1;
  if (retries >= MAX_RETRIES) return;
  retryTimer = scheduleTimeout(trySetup, RETRY_MS);
}

export function initScrollBoost() {
  if (initialized) return;
  initialized = true;
  retries = 0;
  trySetup();

  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configListener = function (ev) {
      var key = ev && ev.detail ? ev.detail.key : null;
      if (key === "scrollSpeed") {
        applyScrollSpeed();
      } else if (key === "enableRapidDpadQueue") {
        if (isRapidQueueEnabled()) {
          wrapVirtualListPrototype();
        } else {
          flushAllQueues();
        }
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
}

export function destroyScrollBoost() {
  initialized = false;
  clearRetry();
  if (configListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    try {
      configChangeEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
    configListener = null;
  }
  if (wrappedProto && originalOnKeyDown) {
    try {
      wrappedProto.onKeyDown = originalOnKeyDown;
    } catch (e) {}
  }
  wrappedProto = null;
  originalOnKeyDown = null;
  flushAllQueues();
  for (var i = 0; i < fallbackEntries.length; i++) {
    stopDrain(fallbackEntries[i].value);
  }
  fallbackEntries = [];
  queueStore = null;
  applyScrollSpeed("1");
  savedSwitchDefaults = null;
  invalidateBlockingUiCache();
}
