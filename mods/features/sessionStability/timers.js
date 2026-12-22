// Zero-GC hot-path timer helpers for low-RAM TVs (ES5-safe).

function defaultNow() {
  return Date.now ? Date.now() : new Date().getTime();
}


export function createZeroGcThrottle(fn, waitMs, nowFn) {
  var wait = typeof waitMs === "number" && isFinite(waitMs) && waitMs > 0 ? waitMs : 16;
  var clock = typeof nowFn === "function" ? nowFn : defaultNow;
  var lastRun = 0;
  var hasRun = false;

  function throttled(a0, a1, a2, a3) {
    var now = clock();
    if (!hasRun || now - lastRun >= wait) {
      hasRun = true;
      lastRun = now;
      return fn(a0, a1, a2, a3);
    }
    return undefined;
  }

  throttled.cancel = function () {
    hasRun = false;
    lastRun = 0;
  };

  return throttled;
}

export function createZeroGcDebounce(fn, waitMs, opts) {
  var wait = typeof waitMs === "number" && isFinite(waitMs) && waitMs >= 0 ? waitMs : 100;
  var o = opts || {};
  var setFn = typeof o.setTimeout === "function" ? o.setTimeout : typeof setTimeout === "function" ? setTimeout : null;
  var clearFn = typeof o.clearTimeout === "function" ? o.clearTimeout : typeof clearTimeout === "function" ? clearTimeout : null;

  var timerId = null;
  var pending = false;
  var lastA0;
  var lastA1;
  var lastA2;
  var lastA3;

  function invoke() {
    timerId = null;
    if (!pending) return;
    pending = false;
    var a0 = lastA0;
    var a1 = lastA1;
    var a2 = lastA2;
    var a3 = lastA3;
    lastA0 = undefined;
    lastA1 = undefined;
    lastA2 = undefined;
    lastA3 = undefined;
    fn(a0, a1, a2, a3);
  }

  function debounced(a0, a1, a2, a3) {
    lastA0 = a0;
    lastA1 = a1;
    lastA2 = a2;
    lastA3 = a3;
    pending = true;
    if (timerId !== null && clearFn) {
      try { clearFn(timerId); } catch (e) {}
      timerId = null;
    }
    if (setFn) {
      timerId = setFn(invoke, wait);
    } else {
      invoke();
    }
  }

  debounced.cancel = function () {
    pending = false;
    lastA0 = undefined;
    lastA1 = undefined;
    lastA2 = undefined;
    lastA3 = undefined;
    if (timerId !== null && clearFn) {
      try { clearFn(timerId); } catch (e) {}
    }
    timerId = null;
  };

  debounced.flush = function () {
    if (timerId !== null && clearFn) {
      try { clearFn(timerId); } catch (e) {}
      timerId = null;
    }
    if (pending) invoke();
  };

  return debounced;
}

export function createRafCoalescer(fn, rafFn, cancelRafFn) {
  var req =
    typeof rafFn === "function"
      ? rafFn
      : typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : null;
  var cancelReq =
    typeof cancelRafFn === "function"
      ? cancelRafFn
      : typeof cancelAnimationFrame === "function"
        ? cancelAnimationFrame
        : null;

  var rafId = null;
  var scheduled = false;
  var lastA0;
  var lastA1;
  var lastA2;
  var lastA3;

  function flushFrame() {
    rafId = null;
    if (!scheduled) return;
    scheduled = false;
    var a0 = lastA0;
    var a1 = lastA1;
    var a2 = lastA2;
    var a3 = lastA3;
    lastA0 = undefined;
    lastA1 = undefined;
    lastA2 = undefined;
    lastA3 = undefined;
    fn(a0, a1, a2, a3);
  }

  function coalesced(a0, a1, a2, a3) {
    lastA0 = a0;
    lastA1 = a1;
    lastA2 = a2;
    lastA3 = a3;
    if (scheduled) return;
    scheduled = true;
    if (req) {
      rafId = req(flushFrame);
    } else {
      flushFrame();
    }
  }

  coalesced.cancel = function () {
    scheduled = false;
    lastA0 = undefined;
    lastA1 = undefined;
    lastA2 = undefined;
    lastA3 = undefined;
    if (rafId !== null && cancelReq) {
      try { cancelReq(rafId); } catch (e) {}
    }
    rafId = null;
  };

  return coalesced;
}
