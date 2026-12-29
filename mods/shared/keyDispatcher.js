// Unified capture-phase key dispatcher with global priority tiers,
// keyup suppression for consumed keydown events, and text-input guards.
// Strictly ES5 / Chromium 38-47 safe.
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
var DEFAULT_KEYUP_TTL = 1500;
var registry = [];
var byEvent = {};
var nextSeq = 1;
var attachedByTarget = [];
var suppressedKeyUps = [];
var lastEvent = null;
var lastType = "";

function nowMs() { return Date.now ? Date.now() : new Date().getTime(); }
function resolveWin(o) { return o !== undefined ? o : typeof window !== "undefined" ? window : null; }
function resolveDoc(o, w) { return o !== undefined ? o : w && w.document ? w.document : typeof document !== "undefined" ? document : null; }
function resolvePrimary(w, d) {
  if (w && typeof w.addEventListener === "function") return w;
  if (d && typeof d.addEventListener === "function") return d;
  return null;
}

function findTargetEntry(target) {
  for (var i = 0; i < attachedByTarget.length; i++) {
    if (attachedByTarget[i].target === target) return attachedByTarget[i];
  }
  return null;
}

function hasPendingKeyUp(target) {
  var now = nowMs();
  for (var i = suppressedKeyUps.length - 1; i >= 0; i--) {
    if (suppressedKeyUps[i].expiresAt <= now) {
      suppressedKeyUps.splice(i, 1);
      continue;
    }
    if (!target || suppressedKeyUps[i].target === target) return true;
  }
  return false;
}

function hasAnyHandlersFor(target, eventType) {
  if (eventType === "keyup" && hasPendingKeyUp(target)) return true;
  for (var i = 0; i < registry.length; i++) {
    var e = registry[i];
    if ((e.target === target || e.fallbackTarget === target) && e.events.indexOf(eventType) !== -1) return true;
  }
  return false;
}

function rebuildRegistrySnapshot() {
  var next = {};
  for (var i = 0; i < registry.length; i++) {
    var e = registry[i];
    if (e.removed) continue;
    for (var j = 0; j < e.events.length; j++) {
      var ev = e.events[j];
      if (!next[ev]) next[ev] = [];
      next[ev].push(e);
    }
  }
  byEvent = next;
}

function sortHandlers() {
  registry.sort(function (a, b) {
    return a.priority !== b.priority ? a.priority - b.priority : a.seq - b.seq;
  });
  rebuildRegistrySnapshot();
}

function stopEvent(ev) {
  if (!ev) return;
  if (typeof ev.preventDefault === "function") try { ev.preventDefault(); } catch (e) {}
  if (typeof ev.stopImmediatePropagation === "function") try { ev.stopImmediatePropagation(); } catch (e) {}
  if (typeof ev.stopPropagation === "function") try { ev.stopPropagation(); } catch (e) {}
}

function eventCode(ev) {
  if (!ev) return 0;
  if (typeof ev.keyCode === "number" && ev.keyCode > 0) return ev.keyCode;
  if (typeof ev.which === "number" && ev.which > 0) return ev.which;
  return 0;
}

function matchAndClearKeyUp(ev) {
  var now = nowMs();
  for (var j = suppressedKeyUps.length - 1; j >= 0; j--) {
    if (suppressedKeyUps[j].expiresAt <= now) {
      var exp = suppressedKeyUps.splice(j, 1)[0];
      if (exp && exp.target) cleanupTargetListener(exp.target, "keyup");
    }
  }
  if (!suppressedKeyUps.length) return false;
  var code = eventCode(ev);
  var keyStr = ev && typeof ev.key === "string" ? ev.key : "";
  for (var i = suppressedKeyUps.length - 1; i >= 0; i--) {
    var rec = suppressedKeyUps[i];
    if ((rec.keyCode > 0 && code === rec.keyCode) || (rec.key && keyStr && rec.key === keyStr)) {
      suppressedKeyUps.splice(i, 1);
      if (rec.target) cleanupTargetListener(rec.target, "keyup");
      return true;
    }
  }
  return false;
}

var navBusyUntil = 0;

export function markNavBusy(durationMs) {
  var dur = typeof durationMs === "number" && isFinite(durationMs) && durationMs > 0 ? durationMs : 250;
  var next = nowMs() + dur;
  if (next > navBusyUntil) navBusyUntil = next;
  return navBusyUntil;
}

export function getNavBusyRemainingMs() {
  var rem = navBusyUntil - nowMs();
  return rem > 0 ? rem : 0;
}

export function isNavBusy() {
  return getNavBusyRemainingMs() > 0;
}

function dispatchForTarget(target, eventType, event) {
  if (event && event === lastEvent && eventType === lastType) return;
  lastEvent = event || null;
  lastType = eventType;

  if (eventType === "keydown" && event) {
    var navCode = eventCode(event);
    if (navCode === 38 || navCode === 40) {
      // Up/Down scroll vertical virtual lists (300ms default animation + settle margin).
      markNavBusy(360);
    } else if (navCode === 37 || navCode === 39) {
      // Left/Right scroll horizontal rows (200ms default animation + settle margin).
      markNavBusy(250);
    } else if (navCode === 13 || navCode === 27 || navCode === 8 || navCode === 461 || navCode === 10009) {
      // Enter/OK and Back/Return trigger video start, exit, or overlay transitions.
      markNavBusy(450);
    } else if (navCode === 33 || navCode === 34 || navCode === 427 || navCode === 428) {
      // PageUp/PageDown and ChannelUp/ChannelDown jump lists or switch channels/chapters.
      markNavBusy(320);
    }
  }

  if (eventType === "keyup" && matchAndClearKeyUp(event)) {
    stopEvent(event);
    return;
  }

  var snapshot = byEvent[eventType];
  if (!snapshot || !snapshot.length) return;
  var consumed = false;
  var defaultWin = undefined;
  var textInputChecked = false;
  var textInputActive = false;
  var textInputDoc = null;
  for (var i = 0; i < snapshot.length; i++) {
    var entry = snapshot[i];
    if (entry.removed) continue;
    if (entry.target !== target && entry.fallbackTarget !== target) continue;
    if (consumed && !entry.passive) continue;
    if (!entry.allowUntrusted && event && event.isTrusted === false) continue;
    if (entry.ignoreRepeat && eventType === "keydown" && event && event.repeat === true) continue;
    if (!entry.allowInTextInput) {
      var doc;
      if (entry.docOverride !== undefined || entry.winOverride !== undefined) {
        if (entry.winOverride === undefined && defaultWin === undefined) defaultWin = resolveWin(undefined);
        doc = resolveDoc(entry.docOverride, entry.winOverride !== undefined ? entry.winOverride : defaultWin);
      } else {
        if (defaultWin === undefined) defaultWin = resolveWin(undefined);
        doc = resolveDoc(undefined, defaultWin);
      }
      if (!textInputChecked || doc !== textInputDoc) {
        textInputChecked = true;
        textInputDoc = doc;
        textInputActive = typeof isTextInputActive === "function" ? !!isTextInputActive(event, doc) : false;
      }
      if (textInputActive) continue;
    }
    var result;
    try {
      result = entry.handler(event);
    } catch (e) {
      if (typeof reportNonFatal === "function") reportNonFatal("keyDispatcher:" + entry.id, e);
      continue;
    }
    if (!entry.passive && (result === true || (result && result.handled === true))) {
      consumed = true;
      stopEvent(event);
      if (result && result.swallowKeyUp === true && eventType === "keydown") {
        consumeKeyUp(eventCode(event), result.swallowKeyUpTtlMs, {
          target: entry.target,
          key: event && typeof event.key === "string" ? event.key : "",
        });
      }
    }
  }
}

function ensureTargetListener(target, eventType) {
  if (!target || typeof target.addEventListener !== "function") return;
  if ((eventType === "keypress" || eventType === "keyup") && !hasAnyHandlersFor(target, eventType)) return;
  var tEntry = findTargetEntry(target);
  if (!tEntry) {
    tEntry = { target: target, listeners: {} };
    attachedByTarget.push(tEntry);
  }
  if (tEntry.listeners[eventType]) return;
  var listener = function (event) { dispatchForTarget(target, eventType, event); };
  tEntry.listeners[eventType] = listener;
  target.addEventListener(eventType, listener, true);
}

function cleanupTargetListener(target, eventType) {
  if (!target || hasAnyHandlersFor(target, eventType)) return;
  var tEntry = findTargetEntry(target);
  if (!tEntry || !tEntry.listeners[eventType]) return;
  if (typeof target.removeEventListener === "function") {
    try { target.removeEventListener(eventType, tEntry.listeners[eventType], true); } catch (e) {}
  }
  delete tEntry.listeners[eventType];
  for (var k in tEntry.listeners) {
    if (Object.prototype.hasOwnProperty.call(tEntry.listeners, k)) return;
  }
  var idx = attachedByTarget.indexOf(tEntry);
  if (idx !== -1) attachedByTarget.splice(idx, 1);
}

export function consumeKeyUp(keyCodeOrEvent, ttlMs, opts) {
  var o = opts || {};
  var code = typeof keyCodeOrEvent === "number" ? keyCodeOrEvent : eventCode(keyCodeOrEvent);
  var keyStr = typeof o.key === "string" ? o.key : keyCodeOrEvent && typeof keyCodeOrEvent.key === "string" ? keyCodeOrEvent.key : "";
  if (!code && !keyStr) return;

  var win = resolveWin(o.window);
  var target = o.target || resolvePrimary(win, resolveDoc(o.document, win));
  if (!target || typeof target.addEventListener !== "function") return;

  var ttl = typeof ttlMs === "number" && isFinite(ttlMs) && ttlMs > 0 ? ttlMs : DEFAULT_KEYUP_TTL;
  var expiresAt = nowMs() + ttl;

  for (var i = suppressedKeyUps.length - 1; i >= 0; i--) {
    var rec = suppressedKeyUps[i];
    if (rec.target === target && ((code > 0 && rec.keyCode === code) || (keyStr && rec.key === keyStr))) {
      rec.expiresAt = expiresAt;
      ensureTargetListener(target, "keyup");
      return;
    }
  }
  suppressedKeyUps.push({ keyCode: code, key: keyStr, target: target, expiresAt: expiresAt });
  ensureTargetListener(target, "keyup");
}

export var swallowNextKeyUp = consumeKeyUp;

export function registerKeyHandler(opts) {
  if (!opts || typeof opts.handler !== "function") return function () {};
  var id = opts.id ? String(opts.id) : "handler_" + nextSeq;
  var priority = typeof opts.priority === "number" ? opts.priority : KEY_PRIORITIES.SHORTCUTS;
  var events =
    Object.prototype.toString.call(opts.events) === "[object Array]" && opts.events.length > 0
      ? opts.events.slice()
      : DEFAULT_EVENTS.slice();
  var win = resolveWin(opts.window);
  var doc = resolveDoc(opts.document, win);
  var primary = resolvePrimary(win, doc);

  var target;
  var fallbackTarget = null;
  if (opts.target !== undefined) {
    if (opts.target === doc && primary && primary !== doc) {
      target = primary;
      fallbackTarget = doc;
    } else {
      target = opts.target;
    }
  } else {
    target = primary;
  }
  if (!target || typeof target.addEventListener !== "function") return function () {};

  for (var i = registry.length - 1; i >= 0; i--) {
    if (registry[i].id === id && registry[i].target === target) {
      var old = registry.splice(i, 1)[0];
      old.removed = true;
      for (var j = 0; j < old.events.length; j++) {
        cleanupTargetListener(old.target, old.events[j]);
        if (old.fallbackTarget) cleanupTargetListener(old.fallbackTarget, old.events[j]);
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
    ignoreRepeat: !!opts.ignoreRepeat,
    passive: !!opts.passive,
    target: target,
    fallbackTarget: fallbackTarget,
    winOverride: opts.window,
    docOverride: opts.document,
    removed: false,
  };
  registry.push(entry);
  sortHandlers();

  for (var eIdx = 0; eIdx < events.length; eIdx++) {
    ensureTargetListener(target, events[eIdx]);
    if (fallbackTarget) ensureTargetListener(fallbackTarget, events[eIdx]);
  }

  return function unregister() {
    if (entry.removed) return;
    entry.removed = true;
    var idx = registry.indexOf(entry);
    if (idx !== -1) {
      registry.splice(idx, 1);
      rebuildRegistrySnapshot();
    }
    for (var k = 0; k < entry.events.length; k++) {
      cleanupTargetListener(entry.target, entry.events[k]);
      if (entry.fallbackTarget) cleanupTargetListener(entry.fallbackTarget, entry.events[k]);
    }
  };
}

export function clearAllKeyHandlers() {
  for (var i = 0; i < registry.length; i++) registry[i].removed = true;
  registry = [];
  byEvent = {};
  suppressedKeyUps = [];
  lastEvent = null;
  lastType = "";
  for (var j = 0; j < attachedByTarget.length; j++) {
    var tEntry = attachedByTarget[j];
    var target = tEntry.target;
    for (var eventType in tEntry.listeners) {
      if (Object.prototype.hasOwnProperty.call(tEntry.listeners, eventType) && target && typeof target.removeEventListener === "function") {
        try { target.removeEventListener(eventType, tEntry.listeners[eventType], true); } catch (e) {}
      }
    }
  }
  attachedByTarget = [];
}

export function getRegisteredKeyHandlers() {
  var out = [];
  for (var i = 0; i < registry.length; i++) {
    out.push({ id: registry[i].id, priority: registry[i].priority, events: registry[i].events.slice() });
  }
  return out;
}
