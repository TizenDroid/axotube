// Detached Media Guard: tracks up to 20 <video>/<audio> elements in a ring
// buffer and pauses any detached or still-playing elements 1200ms after
// WEB_PAGE_TYPE_WATCH leaves document.body.classList.
// Strictly ES5 / Chromium 47+ safe.
import { configRead, configChangeEmitter } from "../config.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { subscribeBodyClass } from "../shared/domBus.js";

export var WATCH_BODY_CLASS = "WEB_PAGE_TYPE_WATCH";
export var MAX_MEDIA_SEEN = 20;
export var SWEEP_DELAY_MS = 1200;

var mediaSeen = [];
var writeIndex = 0;
var unsubBodyClass = null;
var sweepTimer = null;
var wasOnWatch = false;
var playListener = null;
var playingListener = null;
var configListener = null;
var initialized = false;
var activeDoc = null;

function isEnabled() {
  if (typeof configRead !== "function") return true;
  var val = configRead("enableDetachedMediaGuard");
  return val === undefined ? true : !!val;
}

function getDoc(docOverride) {
  return docOverride || (typeof document !== "undefined" ? document : null);
}

function isMediaElement(el) {
  if (!el || !el.tagName) return false;
  var tag = String(el.tagName).toUpperCase();
  return tag === "VIDEO" || tag === "AUDIO";
}

function isInlinePreviewMedia(el) {
  if (!el || typeof el.closest !== "function") return false;
  try {
    return !!el.closest("ytlr-thumbnail-overlay, ytlr-inline-playback, ytlr-inline-video-player, ytlr-video-preview");
  } catch (e) {
    return false;
  }
}

function isWatchHashActive() {
  try {
    if (typeof location !== "undefined" && location && typeof location.hash === "string" && location.hash) {
      return location.hash.indexOf("#/watch") === 0;
    }
  } catch (e) {}
  return false;
}

export function recordMediaElement(el) {
  if (!isMediaElement(el) || isInlinePreviewMedia(el)) return false;
  var freeIdx = -1;
  for (var i = 0; i < mediaSeen.length; i++) {
    if (mediaSeen[i] === el) return false;
    if (mediaSeen[i] === null && freeIdx === -1) freeIdx = i;
  }
  if (freeIdx !== -1) {
    mediaSeen[freeIdx] = el;
  } else if (mediaSeen.length < MAX_MEDIA_SEEN) {
    mediaSeen.push(el);
  } else {
    var evicted = mediaSeen[writeIndex];
    if (evicted && isElementDetached(evicted)) {
      releaseMediaElement(evicted);
    }
    mediaSeen[writeIndex] = el;
    writeIndex = (writeIndex + 1) % MAX_MEDIA_SEEN;
  }
  return true;
}

export function getMediaSeen() {
  return mediaSeen.slice();
}

export function clearMediaSeen() {
  mediaSeen = [];
  writeIndex = 0;
}

export function isElementDetached(el, docOverride) {
  var doc = getDoc(docOverride);
  if (!el) return true;
  if (el.isConnected === false) return true;
  if (doc && doc.body && typeof doc.body.contains === "function") {
    try {
      if (!doc.body.contains(el)) return true;
    } catch (e) {}
  }
  return false;
}

function isBodyOnWatch(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc || !doc.body || !doc.body.classList || typeof doc.body.classList.contains !== "function") {
    return false;
  }
  return doc.body.classList.contains(WATCH_BODY_CLASS);
}

function scanMediaElements(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc || typeof doc.querySelectorAll !== "function") return;
  try {
    var nodes = doc.querySelectorAll("video, audio");
    for (var i = 0; i < nodes.length; i++) {
      recordMediaElement(nodes[i]);
    }
  } catch (e) {}
}

function releaseMediaElement(el) {
  if (!el) return;
  try {
    if (typeof el.pause === "function") el.pause();
  } catch (e) {}
  try {
    if (typeof el.removeAttribute === "function") el.removeAttribute("src");
  } catch (e) {}
  try {
    el.src = "";
  } catch (e) {}
  try {
    el.srcObject = null;
  } catch (e) {}
  try {
    if (typeof el.querySelectorAll === "function") {
      var sources = el.querySelectorAll("source");
      for (var s = sources.length - 1; s >= 0; s--) {
        var srcEl = sources[s];
        if (srcEl && srcEl.parentNode && typeof srcEl.parentNode.removeChild === "function") {
          srcEl.parentNode.removeChild(srcEl);
        } else if (srcEl && typeof srcEl.remove === "function") {
          srcEl.remove();
        }
      }
    }
  } catch (e) {}
  try {
    if (typeof el.load === "function") el.load();
  } catch (e) {}
}

export function sweepDetachedMedia(docOverride) {
  var doc = getDoc(docOverride);
  var onWatch = isBodyOnWatch(doc);
  var pausedCount = 0;
  for (var i = 0; i < mediaSeen.length; i++) {
    var el = mediaSeen[i];
    if (!el || typeof el.pause !== "function") continue;
    var detached = isElementDetached(el, doc);
    if (!detached && isInlinePreviewMedia(el)) continue;
    var playingOffWatch = !onWatch && !isWatchHashActive() && el.paused === false;
    if (detached || playingOffWatch) {
      if (detached) {
        releaseMediaElement(el);
        mediaSeen[i] = null;
        pausedCount++;
      } else {
        try {
          el.pause();
          pausedCount++;
        } catch (e) {}
      }
    }
  }
  return pausedCount;
}

function cancelSweepTimer() {
  if (sweepTimer) {
    if (typeof sweepTimer === "function") sweepTimer();
    sweepTimer = null;
  }
}

function handleBodyClassChange(docOverride) {
  var doc = getDoc(docOverride);
  var nowWatch = isBodyOnWatch(doc);
  if (nowWatch) {
    cancelSweepTimer();
    scanMediaElements(doc);
  } else if (wasOnWatch && !nowWatch) {
    cancelSweepTimer();
    sweepTimer = scheduleTimeout(function () {
      sweepTimer = null;
      if (!isBodyOnWatch(doc)) {
        sweepDetachedMedia(doc);
      }
    }, SWEEP_DELAY_MS);
  }
  wasOnWatch = nowWatch;
}

function attachMediaListeners(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc || typeof doc.addEventListener !== "function") return;
  if (!playListener) {
    playListener = function (evt) {
      if (evt && evt.target) recordMediaElement(evt.target);
    };
    try {
      doc.addEventListener("play", playListener, true);
    } catch (e) {}
  }
  if (!playingListener) {
    playingListener = function (evt) {
      if (evt && evt.target) recordMediaElement(evt.target);
    };
    try {
      doc.addEventListener("playing", playingListener, true);
    } catch (e) {}
  }
}

function detachMediaListeners(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc || typeof doc.removeEventListener !== "function") return;
  if (playListener) {
    try {
      doc.removeEventListener("play", playListener, true);
    } catch (e) {}
    playListener = null;
  }
  if (playingListener) {
    try {
      doc.removeEventListener("playing", playingListener, true);
    } catch (e) {}
    playingListener = null;
  }
}

function enableGuard(docOverride) {
  var doc = getDoc(docOverride || activeDoc);
  activeDoc = doc;
  wasOnWatch = isBodyOnWatch(doc);
  attachMediaListeners(doc);
  if (wasOnWatch) scanMediaElements(doc);
  if (!unsubBodyClass && doc && doc.body && typeof subscribeBodyClass === "function") {
    try {
      unsubBodyClass = subscribeBodyClass(function () {
        handleBodyClassChange(doc);
      }, { doc: doc });
    } catch (e) {
      unsubBodyClass = null;
    }
  }
}

function disableGuard(docOverride) {
  cancelSweepTimer();
  detachMediaListeners(docOverride || activeDoc);
  if (unsubBodyClass) {
    try {
      unsubBodyClass();
    } catch (e) {}
    unsubBodyClass = null;
  }
  wasOnWatch = false;
}

export function initDetachedMediaGuard(docOverride) {
  if (initialized) return;
  initialized = true;
  activeDoc = getDoc(docOverride);
  if (isEnabled()) {
    enableGuard(docOverride);
  }
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configListener = function (ev) {
      var key = ev && ev.detail ? ev.detail.key : null;
      if (key === "enableDetachedMediaGuard") {
        if (isEnabled()) {
          enableGuard(docOverride);
        } else {
          disableGuard(docOverride);
        }
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
}

export function destroyDetachedMediaGuard(docOverride) {
  initialized = false;
  disableGuard(docOverride || activeDoc);
  activeDoc = null;
  clearMediaSeen();
  if (configListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    try {
      configChangeEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
    configListener = null;
  }
}
