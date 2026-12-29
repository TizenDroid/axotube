// Shared Timer Scheduler for AxoTube.
// Consolidates periodic polling onto one dynamic-period setInterval heartbeat
// that auto-stops when 0 tasks remain, and tracks one-shot timeouts via
// scheduleTimeout so teardown/reset cancels every pending timer cleanly.
// Strictly ES5 / Chromium 38-47 safe.

var MIN_MS = 16;
var tasks = [];
var timeouts = [];
var hbId = null;
var hbMs = 0;
var clockMs = 0;
var lastWall = 0;
var tickSnapshot = [];
var tickDepth = 0;

function nowMs() {
  return Date.now ? Date.now() : new Date().getTime();
}

function isHidden() {
  try { return typeof document !== "undefined" && !!document && document.hidden === true; } catch (e) { return false; }
}

function advanceClockToNow() {
  if (hbId !== null && lastWall > 0) {
    var now = nowMs();
    var elapsed = now - lastWall;
    if (elapsed > 0) {
      clockMs += elapsed;
    }
    lastWall = now;
  }
}

function stopHb() {
  if (hbId !== null) {
    try { clearInterval(hbId); } catch (e) {}
    hbId = null;
  }
  hbMs = 0;
}

function tick() {
  if (!tasks.length) { stopHb(); return; }
  var wall = nowMs();
  var delta = lastWall > 0 ? wall - lastWall : 0;
  lastWall = wall;
  var step = delta >= hbMs ? delta : hbMs;
  clockMs += step > 0 ? step : MIN_MS;
  var hidden = isHidden();
  var list;
  if (tickDepth === 0) {
    list = tickSnapshot;
    list.length = 0;
    for (var k = 0; k < tasks.length; k++) list.push(tasks[k]);
  } else {
    list = tasks.slice();
  }
  tickDepth++;
  try {
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (!t.off && clockMs >= t.next) {
        t.next = clockMs + t.ms;
        if (!hidden || t.bg) try { t.cb(); } catch (e) {}
      }
    }
  } finally {
    tickDepth--;
    if (tickDepth === 0) tickSnapshot.length = 0;
  }
  if (!tasks.length) stopHb();
}

function syncHb() {
  if (!tasks.length) {
    advanceClockToNow();
    stopHb();
    return;
  }
  var min = 0;
  for (var i = 0; i < tasks.length; i++) if (!min || tasks[i].ms < min) min = tasks[i].ms;
  var want = min < MIN_MS ? MIN_MS : min;
  if (hbId !== null && hbMs === want) return;
  advanceClockToNow();
  stopHb();
  if (typeof setInterval !== "function") return;
  hbMs = want;
  lastWall = nowMs();
  hbId = setInterval(tick, want);
  if (hbId && typeof hbId.unref === "function") try { hbId.unref(); } catch (e) {}
}

export function scheduleInterval(intervalMs, cb, opts) {
  if (typeof cb !== "function") return function () {};
  var ms = Number(intervalMs);
  if (!isFinite(ms) || ms <= 0) ms = MIN_MS;
  advanceClockToNow();
  var t = { ms: ms, cb: cb, bg: !!(opts && opts.runWhenHidden === true), next: clockMs + ms, off: false };
  tasks.push(t);
  syncHb();
  return function () {
    if (t.off) return;
    t.off = true;
    var idx = tasks.indexOf(t);
    if (idx !== -1) tasks.splice(idx, 1);
    syncHb();
  };
}

function removeTimeout(entry) {
  var idx = entry.idx;
  if (idx < 0 || idx >= timeouts.length || timeouts[idx] !== entry) return;
  var lastIdx = timeouts.length - 1;
  if (idx !== lastIdx) {
    var moved = timeouts[lastIdx];
    timeouts[idx] = moved;
    moved.idx = idx;
  }
  timeouts.pop();
  entry.idx = -1;
}

export function scheduleTimeout(fn, delayMs, opts) {
  if (typeof fn !== "function") return function () {};
  var setFn = opts && typeof opts.setTimeout === "function"
    ? opts.setTimeout
    : (typeof setTimeout === "function" ? setTimeout : null);
  if (!setFn) return function () {};
  var clearFn = opts && typeof opts.clearTimeout === "function"
    ? opts.clearTimeout
    : (typeof clearTimeout === "function" ? clearTimeout : null);

  var ms = typeof delayMs === "number" ? (delayMs > 0 && isFinite(delayMs) ? delayMs : 0) : Number(delayMs);
  if (!isFinite(ms) || ms < 0) ms = 0;

  var entry = {
    id: null,
    clearFn: clearFn,
    done: false,
    idx: timeouts.length,
  };

  function cancel() {
    if (entry.done) return;
    entry.done = true;
    removeTimeout(entry);
    if (entry.id !== null && entry.clearFn) {
      try {
        entry.clearFn(entry.id);
      } catch (e) {}
    }
    entry.id = null;
  }

  timeouts.push(entry);
  try {
    entry.id = setFn(function () {
      if (entry.done) return;
      entry.done = true;
      removeTimeout(entry);
      entry.id = null;
      try {
        fn();
      } catch (e) {}
    }, ms);
  } catch (e) {
    entry.done = true;
    removeTimeout(entry);
    return function () {};
  }

  return cancel;
}

export function getActiveTaskCount() {
  return tasks.length;
}

export function getActiveTimeoutCount() {
  return timeouts.length;
}

export function clearAllTimers() {
  for (var i = 0; i < tasks.length; i++) tasks[i].off = true;
  tasks = [];
  clockMs = 0;
  lastWall = 0;
  stopHb();

  var pending = timeouts.slice();
  timeouts = [];
  for (var j = 0; j < pending.length; j++) {
    var entry = pending[j];
    if (!entry.done) {
      entry.done = true;
      if (entry.id !== null && entry.clearFn) {
        try {
          entry.clearFn(entry.id);
        } catch (e) {}
      }
      entry.id = null;
    }
  }
}

export function resetScheduler() {
  clearAllTimers();
}
