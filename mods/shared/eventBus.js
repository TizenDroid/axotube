// Shared Listener Event Bus for AxoTube.
// Consolidates window "hashchange", document/window "visibilitychange",
// and global "keydown" (via keyDispatcher) onto single shared listeners
// per (target, useCapture) pair, auto-detaching when 0 subscribers remain.
// Strictly ES5 / Chromium 38-47 safe.

import { registerKeyHandler, KEY_PRIORITIES } from "./keyDispatcher.js";

var routeBuses = [];
var visibilityBuses = [];

function resolveWindow(override) {
  if (override !== undefined) return override;
  return typeof window !== "undefined" ? window : null;
}

function resolveDocument(override, win) {
  if (override !== undefined) return override;
  if (win && win.document) return win.document;
  return typeof document !== "undefined" ? document : null;
}

function removeFromArray(arr, item) {
  var idx = arr.indexOf(item);
  if (idx !== -1) arr.splice(idx, 1);
}

function findBus(list, target, useCapture) {
  var cap = !!useCapture;
  for (var i = 0; i < list.length; i++) {
    if (list[i].target === target && list[i].useCapture === cap) return list[i];
  }
  return null;
}

function subscribeTargetEvent(list, target, eventName, useCapture, fn) {
  if (typeof fn !== "function") return function () {};
  if (!target || typeof target.addEventListener !== "function") return function () {};

  var cap = !!useCapture;
  var bus = findBus(list, target, cap);
  if (!bus) {
    bus = {
      target: target,
      eventName: eventName,
      useCapture: cap,
      subs: [],
      listener: null,
    };
    bus.listener = function (event) {
      var snapshot = bus.subs.slice();
      for (var i = 0; i < snapshot.length; i++) {
        var entry = snapshot[i];
        if (!entry.off) {
          try {
            entry.fn(event);
          } catch (e) {}
        }
      }
    };
    list.push(bus);
    try {
      target.addEventListener(eventName, bus.listener, bus.useCapture);
    } catch (e) {
      removeFromArray(list, bus);
      return function () {};
    }
  }

  var sub = { fn: fn, off: false };
  bus.subs.push(sub);

  return function unsubscribe() {
    if (sub.off) return;
    sub.off = true;
    removeFromArray(bus.subs, sub);
    if (!bus.subs.length) {
      if (bus.target && typeof bus.target.removeEventListener === "function") {
        try {
          bus.target.removeEventListener(bus.eventName, bus.listener, bus.useCapture);
        } catch (e) {}
      }
      removeFromArray(list, bus);
    }
  };
}

export function subscribeRoute(fn, opts) {
  var o = opts || {};
  var win = resolveWindow(o.window);
  return subscribeTargetEvent(routeBuses, win, "hashchange", !!o.capture, fn);
}

export function subscribeVisibility(fn, opts) {
  var o = opts || {};
  var win = resolveWindow(o.window);
  var doc = resolveDocument(o.document, win);
  var target = o.target !== undefined ? o.target : doc || win;
  return subscribeTargetEvent(visibilityBuses, target, "visibilitychange", !!o.capture, fn);
}

export function subscribeKey(optsOrFn, opts) {
  if (typeof registerKeyHandler !== "function") return function () {};
  if (typeof optsOrFn === "function") {
    var merged = {};
    var src = opts || {};
    for (var k in src) {
      if (Object.prototype.hasOwnProperty.call(src, k)) {
        merged[k] = src[k];
      }
    }
    merged.handler = optsOrFn;
    return registerKeyHandler(merged);
  }
  return registerKeyHandler(optsOrFn);
}

export function getEventBusStats() {
  var routeSubs = 0;
  var visSubs = 0;
  for (var i = 0; i < routeBuses.length; i++) routeSubs += routeBuses[i].subs.length;
  for (var j = 0; j < visibilityBuses.length; j++) visSubs += visibilityBuses[j].subs.length;
  return {
    routeTargets: routeBuses.length,
    routeSubscribers: routeSubs,
    visibilityTargets: visibilityBuses.length,
    visibilitySubscribers: visSubs,
  };
}

function clearBusList(list) {
  for (var i = 0; i < list.length; i++) {
    var bus = list[i];
    for (var j = 0; j < bus.subs.length; j++) bus.subs[j].off = true;
    if (bus.target && typeof bus.target.removeEventListener === "function") {
      try {
        bus.target.removeEventListener(bus.eventName, bus.listener, bus.useCapture);
      } catch (e) {}
    }
  }
  list.length = 0;
}

export function resetEventBus() {
  clearBusList(routeBuses);
  clearBusList(visibilityBuses);
}

export { KEY_PRIORITIES };
