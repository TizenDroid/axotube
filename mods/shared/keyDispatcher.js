// Unified capture-phase key dispatcher with priority tiers and automatic
// text-input / untrusted-event guards.
// Strictly ES5 / Chromium 38-47 safe (no const/let, no arrows, no classes).
import { isTextInputActive } from "./ytSelectors.js";
import { reportNonFatal } from "./diagTelemetry.js";

export var KEY_PRIORITIES = {
  MODAL: 10,
  AUDIO_MODE: 20,
  OVERLAY_UI: 30,
  RECOVERY: 40,
  SHORTCUTS: 50,
  PLAYER_WATCH: 60,
};

var DEFAULT_EVENTS = ["keydown"];
var registry = [];
var nextSeq = 1;
var attachedByTarget = [];

function resolveWindow(winOverride) {
  if (winOverride !== undefined) return winOverride;
  return typeof window !== "undefined" ? window : null;
}

function resolveDocument(docOverride, win) {
  if (docOverride !== undefined) return docOverride;
  if (win && win.document) return win.document;
  return typeof document !== "undefined" ? document : null;
}

function resolveTarget(win, doc) {
  if (win && typeof win.addEventListener === "function") return win;
  if (doc && typeof doc.addEventListener === "function") return doc;
  return null;
}

function findTargetEntry(target) {
  for (var i = 0; i < attachedByTarget.length; i++) {
    if (attachedByTarget[i].target === target) return attachedByTarget[i];
  }
  return null;
}

function hasAnyHandlersFor(target, eventType) {
  for (var i = 0; i < registry.length; i++) {
    var entry = registry[i];
    if (entry.target === target && entry.events.indexOf(eventType) !== -1) {
      return true;
    }
  }
  return false;
}

function sortHandlers() {
  registry.sort(function (a, b) {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.seq - b.seq;
  });
}

function stopEvent(event) {
  if (!event) return;
  if (typeof event.preventDefault === "function") {
    try {
      event.preventDefault();
    } catch (e) {}
  }
  if (typeof event.stopImmediatePropagation === "function") {
    try {
      event.stopImmediatePropagation();
    } catch (e) {}
  }
  if (typeof event.stopPropagation === "function") {
    try {
      event.stopPropagation();
    } catch (e) {}
  }
}

function dispatchForTargetAndType(target, eventType, event) {
  var snapshot = registry.slice();
  for (var i = 0; i < snapshot.length; i++) {
    var entry = snapshot[i];
    if (entry.removed) continue;
    if (entry.target !== target) continue;
    if (entry.events.indexOf(eventType) === -1) continue;
    if (!entry.allowUntrusted && event && event.isTrusted === false) continue;
    if (!entry.allowInTextInput) {
      var doc = resolveDocument(entry.docOverride, entry.winOverride || resolveWindow(undefined));
      if (typeof isTextInputActive === "function" && isTextInputActive(event, doc)) {
        continue;
      }
    }
    var result;
    try {
      result = entry.handler(event);
    } catch (e) {
      if (typeof reportNonFatal === "function") {
        reportNonFatal("keyDispatcher:" + entry.id, e);
      }
      continue;
    }
    if (result === true || (result && result.handled === true)) {
      stopEvent(event);
      return;
    }
  }
}

function ensureTargetListener(target, eventType) {
  if (!target || typeof target.addEventListener !== "function") return;
  var tEntry = findTargetEntry(target);
  if (!tEntry) {
    tEntry = { target: target, listeners: {} };
    attachedByTarget.push(tEntry);
  }
  if (tEntry.listeners[eventType]) return;
  var listener = function (event) {
    dispatchForTargetAndType(target, eventType, event);
  };
  tEntry.listeners[eventType] = listener;
  target.addEventListener(eventType, listener, true);
}

function cleanupTargetListener(target, eventType) {
  if (!target || hasAnyHandlersFor(target, eventType)) return;
  var tEntry = findTargetEntry(target);
  if (!tEntry || !tEntry.listeners[eventType]) return;
  if (typeof target.removeEventListener === "function") {
    try {
      target.removeEventListener(eventType, tEntry.listeners[eventType], true);
    } catch (e) {}
  }
  delete tEntry.listeners[eventType];
  var remaining = false;
  for (var k in tEntry.listeners) {
    if (Object.prototype.hasOwnProperty.call(tEntry.listeners, k)) {
      remaining = true;
      break;
    }
  }
  if (!remaining) {
    var idx = attachedByTarget.indexOf(tEntry);
    if (idx !== -1) attachedByTarget.splice(idx, 1);
  }
}

export function registerKeyHandler(opts) {
  if (!opts || typeof opts.handler !== "function") {
    return function () {};
  }
  var id = opts.id ? String(opts.id) : "handler_" + nextSeq;
  var priority = typeof opts.priority === "number" ? opts.priority : KEY_PRIORITIES.SHORTCUTS;
  var events =
    Object.prototype.toString.call(opts.events) === "[object Array]" && opts.events.length > 0
      ? opts.events.slice()
      : DEFAULT_EVENTS.slice();
  var win = resolveWindow(opts.window);
  var doc = resolveDocument(opts.document, win);
  var target = opts.target !== undefined ? opts.target : resolveTarget(win, doc);
  if (!target || typeof target.addEventListener !== "function") {
    return function () {};
  }

  // Deduplicate by id if re-registered without prior unregister.
  for (var i = registry.length - 1; i >= 0; i--) {
    if (registry[i].id === id && registry[i].target === target) {
      var old = registry[i];
      old.removed = true;
      registry.splice(i, 1);
      for (var j = 0; j < old.events.length; j++) {
        cleanupTargetListener(old.target, old.events[j]);
      }
    }
  }

  var entry = {
    id: id,
    seq: nextSeq++,
    priority: priority,
    events: events,
    handler: opts.handler,
    allowInTextInput: !!opts.allowInTextInput,
    allowUntrusted: !!opts.allowUntrusted,
    target: target,
    winOverride: opts.window,
    docOverride: opts.document,
    removed: false,
  };
  registry.push(entry);
  sortHandlers();

  for (var eIdx = 0; eIdx < events.length; eIdx++) {
    ensureTargetListener(target, events[eIdx]);
  }

  return function unregister() {
    if (entry.removed) return;
    entry.removed = true;
    var idx = registry.indexOf(entry);
    if (idx !== -1) registry.splice(idx, 1);
    for (var k = 0; k < entry.events.length; k++) {
      cleanupTargetListener(entry.target, entry.events[k]);
    }
  };
}

export function clearAllKeyHandlers() {
  for (var i = 0; i < registry.length; i++) {
    registry[i].removed = true;
  }
  registry = [];
  for (var j = 0; j < attachedByTarget.length; j++) {
    var tEntry = attachedByTarget[j];
    var target = tEntry.target;
    for (var eventType in tEntry.listeners) {
      if (Object.prototype.hasOwnProperty.call(tEntry.listeners, eventType)) {
        if (target && typeof target.removeEventListener === "function") {
          try {
            target.removeEventListener(eventType, tEntry.listeners[eventType], true);
          } catch (e) {}
        }
      }
    }
  }
  attachedByTarget = [];
}

export function getRegisteredKeyHandlers() {
  var out = [];
  for (var i = 0; i < registry.length; i++) {
    out.push({
      id: registry[i].id,
      priority: registry[i].priority,
      events: registry[i].events.slice(),
    });
  }
  return out;
}
