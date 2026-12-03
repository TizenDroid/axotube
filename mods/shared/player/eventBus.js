// Subscriber registries and event dispatching for playerLifecycle.
// Strictly ES5 / Chromium 38-47 safe.
import { reportNonFatal } from "../diagTelemetry.js";

var VALID_EVENTS = {
  videoChange: true,
  play: true,
  pause: true,
  ended: true,
  timeTick: true,
  seek: true,
  rateChange: true,
  overlayOpen: true,
  overlayClose: true,
};

var legacyListeners = { player: [], video: [], videoId: [] };
var busListeners = {};
var routeListeners = { watchEnter: [], watchLeave: [], videoChange: [] };

function reportLifecycleError(tag, err) {
  if (typeof reportNonFatal === "function") {
    try {
      reportNonFatal(tag, err);
    } catch (e) {}
  }
}

function notifyRouteSubscribers(kind, payload) {
  var list = routeListeners[kind];
  if (!list || !list.length) return;
  var snapshot = list.slice();
  for (var i = 0; i < snapshot.length; i++) {
    if (list.indexOf(snapshot[i]) === -1) continue;
    try {
      snapshot[i](payload);
    } catch (e) {
      reportLifecycleError("playerLifecycle:" + kind, e);
      if (typeof console !== "undefined" && console && console.warn) {
        console.warn("[AxoTube:playerLifecycle] Route listener failed for " + kind + ":", e);
      }
    }
  }
}

function notifyLegacy(kind, value, previous) {
  var live = legacyListeners[kind];
  var list = live.slice();
  for (var i = 0; i < list.length; i++) {
    if (live.indexOf(list[i]) === -1) continue;
    try {
      list[i](value, previous);
    } catch (e) {
      if (typeof console !== "undefined" && console && console.warn) {
        console.warn("[AxoTube:playerLifecycle] Listener failed:", e);
      }
    }
  }
}

function emitEvent(eventName, payload) {
  var list = busListeners[eventName];
  if (!list || !list.length) return;
  var snapshot = list.slice();
  for (var i = 0; i < snapshot.length; i++) {
    if (list.indexOf(snapshot[i]) === -1) continue;
    try {
      snapshot[i](payload);
    } catch (e) {
      if (typeof console !== "undefined" && console && console.warn) {
        console.warn("[AxoTube:PlayerController] Listener failed for " + eventName + ":", e);
      }
    }
  }
}

function hasAnySubscribers() {
  if (
    legacyListeners.player.length ||
    legacyListeners.video.length ||
    legacyListeners.videoId.length ||
    routeListeners.watchEnter.length ||
    routeListeners.watchLeave.length ||
    routeListeners.videoChange.length
  ) {
    return true;
  }
  for (var key in busListeners) {
    if (Object.prototype.hasOwnProperty.call(busListeners, key) && busListeners[key].length) {
      return true;
    }
  }
  return false;
}

function addLegacyListener(kind, listener) {
  var list = legacyListeners[kind];
  if (!list || typeof listener !== "function") return function () {};
  if (list.indexOf(listener) === -1) list.push(listener);
  return function () {
    var idx = list.indexOf(listener);
    if (idx !== -1) list.splice(idx, 1);
  };
}

function addRouteListener(kind, cb) {
  var list = routeListeners[kind];
  if (!list || typeof cb !== "function") return function () {};
  if (list.indexOf(cb) === -1) list.push(cb);
  return function () {
    var idx = list.indexOf(cb);
    if (idx !== -1) list.splice(idx, 1);
  };
}

function addBusListener(eventName, handler) {
  if (!VALID_EVENTS[eventName] || typeof handler !== "function") return false;
  if (!busListeners[eventName]) busListeners[eventName] = [];
  if (busListeners[eventName].indexOf(handler) === -1) {
    busListeners[eventName].push(handler);
  }
  return true;
}

function removeBusListener(eventName, handler) {
  var list = busListeners[eventName];
  if (!list) return;
  var idx = list.indexOf(handler);
  if (idx !== -1) list.splice(idx, 1);
}

function clearAllSubscribers() {
  legacyListeners.player.length = 0;
  legacyListeners.video.length = 0;
  legacyListeners.videoId.length = 0;
  routeListeners.watchEnter.length = 0;
  routeListeners.watchLeave.length = 0;
  routeListeners.videoChange.length = 0;
  for (var key in busListeners) {
    if (Object.prototype.hasOwnProperty.call(busListeners, key)) {
      busListeners[key].length = 0;
    }
  }
}

export {
  VALID_EVENTS,
  reportLifecycleError,
  notifyRouteSubscribers,
  notifyLegacy,
  emitEvent,
  hasAnySubscribers,
  addLegacyListener,
  addRouteListener,
  addBusListener,
  removeBusListener,
  clearAllSubscribers,
};
