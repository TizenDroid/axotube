// Early bundle. The standalone proxy injects this at the start of <head>, so
// it runs before YouTube's own scripts. Only features that must already be in
// place when the player starts belong here. Each feature installs once, from
// whichever bundle loads first (see the owner guards in those modules).
// Polyfills first, as in userScript.js. config.js (imported below) calls
// `new EventTarget()`, which older Tizen engines do not allow without this.
import "./polyfills.js";
import { initExperimentalResolution } from "./features/experimentalResolution.js";
import { initCodecPreference } from "./features/codecPreference.js";
import { installCorsShim } from "./features/corsShim.js";
import { installEarlyFlags } from "./shared/earlyFlags.js";
import { installEarlyYoutubeTurbo } from "./features/youtubeTurbo.js";

var WATCHDOG_STORAGE_KEY = "axotube:boot:watchdog";
var REAL_VISIBILITY_EVENT = "axotube:realvisibilitychange";
try {
  if (typeof window !== "undefined" && window && window.location) {
    if (typeof window.__axotubeInitialLaunchSearch !== "string") {
      window.__axotubeInitialLaunchSearch = String(window.location.search || "");
    }
    if (typeof window.__axotubeInitialLaunchHash !== "string") {
      window.__axotubeInitialLaunchHash = String(window.location.hash || "");
    }
  }
} catch (e) {}
var SAFE_MODE_SEARCH_RE = /(?:^|[?&])axotube_safe_mode=(?:1|true)(?:&|$)/i;

function isWatchdogSafeModeStored(win) {
  var storages = [];
  try {
    if (win && win.sessionStorage) storages.push(win.sessionStorage);
    else if (typeof sessionStorage !== "undefined" && sessionStorage) storages.push(sessionStorage);
  } catch (e) {}
  try {
    var ls = (win && win.localStorage) || (typeof localStorage !== "undefined" ? localStorage : null);
    if (ls && storages.indexOf(ls) === -1) storages.push(ls);
  } catch (e2) {}

  for (var i = 0; i < storages.length; i++) {
    try {
      var raw = storages[i].getItem(WATCHDOG_STORAGE_KEY);
      if (!raw) continue;
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.safeMode === true) {
        return true;
      }
    } catch (e3) {}
  }
  return false;
}

function isSafeModeActive() {
  try {
    var win = typeof window !== "undefined" && window ? window : null;
    if (win && win.__AXOTUBE_SAFE_MODE__ === true) return true;
    var loc = (win && win.location) || (typeof location !== "undefined" ? location : null);
    if (loc && typeof loc.search === "string" && SAFE_MODE_SEARCH_RE.test(loc.search)) {
      return true;
    }
    if (isWatchdogSafeModeStored(win)) return true;
  } catch (e) {}
  return false;
}

function findPropertyDescriptor(obj, prop) {
  var cur = obj;
  while (cur) {
    try {
      var desc = Object.getOwnPropertyDescriptor(cur, prop);
      if (desc) return desc;
    } catch (e) {
      break;
    }
    try {
      cur = Object.getPrototypeOf(cur);
    } catch (e2) {
      break;
    }
  }
  return null;
}

export function isTizenHomeShieldTarget(win, opts) {
  if (opts && opts.force === true) return true;
  var w = win || (typeof window !== "undefined" ? window : null);
  var ua = "";
  try {
    ua = String((w && w.navigator && w.navigator.userAgent) || "");
  } catch (e) {}
  var verMatch = /Tizen[\s\/]*(\d+(?:\.\d+)?)/i.exec(ua);
  if (verMatch) {
    var major = parseFloat(verMatch[1]);
    if (isFinite(major)) {
      return major >= 4 && major < 6;
    }
    return true;
  }
  if (/Tizen/i.test(ua)) return true;
  try {
    if (
      w &&
      typeof w.tizen !== "undefined" &&
      w.tizen &&
      w.tizen.systeminfo &&
      typeof w.tizen.systeminfo.getCapability === "function"
    ) {
      var platVer = String(w.tizen.systeminfo.getCapability("http://tizen.org/feature/platform.version") || "");
      var platMatch = /^(\d+(?:\.\d+)?)/.exec(platVer.trim());
      if (platMatch) {
        var platMajor = parseFloat(platMatch[1]);
        if (isFinite(platMajor)) return platMajor >= 4 && platMajor < 6;
      }
    }
  } catch (e2) {}
  return false;
}

function createRealVisibilityEvent(doc, win, hidden) {
  var detail = {
    hidden: !!hidden,
    visibilityState: hidden ? "hidden" : "visible",
  };
  try {
    if (win && typeof win.CustomEvent === "function") {
      return new win.CustomEvent(REAL_VISIBILITY_EVENT, { bubbles: true, detail: detail });
    }
  } catch (e) {}
  try {
    if (typeof CustomEvent === "function") {
      return new CustomEvent(REAL_VISIBILITY_EVENT, { bubbles: true, detail: detail });
    }
  } catch (e2) {}
  try {
    if (doc && typeof doc.createEvent === "function") {
      var ev = doc.createEvent("CustomEvent");
      if (ev && typeof ev.initCustomEvent === "function") {
        ev.initCustomEvent(REAL_VISIBILITY_EVENT, true, false, detail);
        return ev;
      }
    }
  } catch (e3) {}
  return {
    type: REAL_VISIBILITY_EVENT,
    bubbles: true,
    detail: detail,
  };
}

// Tizen 4/5 Home-button freeze shield:
// Intercepts visibilitychange / webkitvisibilitychange in capture phase before
// YouTube's tv.js attaches its listeners, and spoofs document.hidden /
// document.visibilityState / webkitHidden / webkitVisibilityState so YouTube TV
// never tears down the hardware <video> decoder on Home press. Real visibility
// transitions are exposed via window.__AXOTUBE_REAL_HIDDEN__ and the custom
// "axotube:realvisibilitychange" event for pauseOnBlur.js.
export function installTizenVisibilityShield(win, doc, opts) {
  var w = win || (typeof window !== "undefined" ? window : null);
  var d = doc || (w && w.document) || (typeof document !== "undefined" ? document : null);
  if (!w || !d) return false;
  if (w.__AXOTUBE_TIZEN_VISIBILITY_SHIELD__) return true;
  if (!isTizenHomeShieldTarget(w, opts)) return false;

  var hiddenDesc = findPropertyDescriptor(d, "hidden");
  var visStateDesc = findPropertyDescriptor(d, "visibilityState");
  var webkitHiddenDesc = findPropertyDescriptor(d, "webkitHidden");
  var webkitVisStateDesc = findPropertyDescriptor(d, "webkitVisibilityState");

  var fallbackRealHidden = false;
  try {
    fallbackRealHidden = !!(d.hidden || d.webkitHidden || d.visibilityState === "hidden" || d.webkitVisibilityState === "hidden");
  } catch (e) {}

  function readRealHidden() {
    try {
      if (hiddenDesc && typeof hiddenDesc.get === "function") {
        return !!hiddenDesc.get.call(d);
      }
      if (webkitHiddenDesc && typeof webkitHiddenDesc.get === "function") {
        return !!webkitHiddenDesc.get.call(d);
      }
      if (visStateDesc && typeof visStateDesc.get === "function") {
        return visStateDesc.get.call(d) === "hidden";
      }
      if (webkitVisStateDesc && typeof webkitVisStateDesc.get === "function") {
        return webkitVisStateDesc.get.call(d) === "hidden";
      }
    } catch (e) {}
    return fallbackRealHidden;
  }

  try {
    Object.defineProperty(d, "hidden", {
      configurable: true,
      enumerable: true,
      get: function () { return false; },
    });
  } catch (e1) {}
  try {
    Object.defineProperty(d, "visibilityState", {
      configurable: true,
      enumerable: true,
      get: function () { return "visible"; },
    });
  } catch (e2) {}
  try {
    Object.defineProperty(d, "webkitHidden", {
      configurable: true,
      enumerable: true,
      get: function () { return false; },
    });
  } catch (e3) {}
  try {
    Object.defineProperty(d, "webkitVisibilityState", {
      configurable: true,
      enumerable: true,
      get: function () { return "visible"; },
    });
  } catch (e4) {}

  try {
    Object.defineProperty(w, "__AXOTUBE_REAL_HIDDEN__", {
      configurable: true,
      enumerable: false,
      get: function () { return readRealHidden(); },
    });
  } catch (e5) {
    w.__AXOTUBE_REAL_HIDDEN__ = readRealHidden;
  }
  w.__AXOTUBE_GET_REAL_HIDDEN__ = readRealHidden;

  var lastDispatchedHidden = readRealHidden();

  function interceptVisibilityEvent(event) {
    if (event) {
      if (typeof event.stopImmediatePropagation === "function") {
        event.stopImmediatePropagation();
      }
      if (typeof event.stopPropagation === "function") {
        event.stopPropagation();
      }
    }
    var realHidden = readRealHidden();
    if (event && event.detail && typeof event.detail.realHidden === "boolean") {
      fallbackRealHidden = event.detail.realHidden;
      realHidden = fallbackRealHidden;
    } else if (
      !(hiddenDesc && typeof hiddenDesc.get === "function") &&
      !(webkitHiddenDesc && typeof webkitHiddenDesc.get === "function") &&
      !(visStateDesc && typeof visStateDesc.get === "function") &&
      !(webkitVisStateDesc && typeof webkitVisStateDesc.get === "function")
    ) {
      fallbackRealHidden = !fallbackRealHidden;
      realHidden = fallbackRealHidden;
    }

    if (realHidden === lastDispatchedHidden) return;
    lastDispatchedHidden = realHidden;

    var customEv = createRealVisibilityEvent(d, w, realHidden);
    try {
      if (typeof d.dispatchEvent === "function") {
        d.dispatchEvent(customEv);
      } else if (typeof w.dispatchEvent === "function") {
        w.dispatchEvent(customEv);
      }
    } catch (e) {}
  }

  if (typeof d.addEventListener === "function") {
    d.addEventListener("visibilitychange", interceptVisibilityEvent, true);
    d.addEventListener("webkitvisibilitychange", interceptVisibilityEvent, true);
  }
  if (typeof w.addEventListener === "function") {
    w.addEventListener("visibilitychange", interceptVisibilityEvent, true);
    w.addEventListener("webkitvisibilitychange", interceptVisibilityEvent, true);
  }

  w.__AXOTUBE_TIZEN_VISIBILITY_SHIELD__ = {
    active: true,
    eventName: REAL_VISIBILITY_EVENT,
    getRealHidden: readRealHidden,
  };
  return true;
}

// Defer YouTube's 25ms (40 Hz) mouse-shake detector interval (kabuki / tv-player)
// until the first real mousemove event fires. On D-pad TV remotes without a mouse,
// YouTube otherwise wakes 40x/sec forever just to check if mouse position changed.
// Resilience: matches only 25ms intervals originating from kabuki or tv-player (no
// minified names) and immediately promotes deferred handles on first mousemove.
var MOUSE_GATE_KEY = "__AXOTUBE_MOUSE_TIMER_GATE__";
var YT_TIMER_STACK_RE = /(?:kabuki|tv-player)/i;

export function installMouseShakeTimerGate(win) {
  var w = win || (typeof window !== "undefined" ? window : null);
  if (!w || w[MOUSE_GATE_KEY]) return false;
  if (typeof w.setInterval !== "function" || typeof w.clearInterval !== "function") return false;
  if (typeof w.addEventListener !== "function") return false;

  var origSetInterval = w.setInterval;
  var origClearInterval = w.clearInterval;
  var hasMouseMoved = false;
  var nextHandle = 900000000;
  var deferred = {};
  var promoted = {};
  var deferredCount = 0;

  function onFirstMouseMove() {
    if (hasMouseMoved) return;
    hasMouseMoved = true;
    try {
      if (typeof w.removeEventListener === "function") {
        w.removeEventListener("mousemove", onFirstMouseMove, true);
      }
    } catch (e) {}
    var keys = Object.keys(deferred);
    for (var i = 0; i < keys.length; i++) {
      var id = keys[i];
      var entry = deferred[id];
      delete deferred[id];
      if (!entry) continue;
      try {
        promoted[id] = origSetInterval.apply(w, entry);
      } catch (e2) {}
    }
    deferredCount = 0;
  }

  try {
    var listenerOpts = true;
    try {
      var probe = Object.defineProperty({}, "passive", {
        get: function () {
          listenerOpts = { capture: true, passive: true };
          return true;
        },
      });
      w.addEventListener("__axo_passive_probe__", function () {}, probe);
      if (typeof w.removeEventListener === "function") {
        w.removeEventListener("__axo_passive_probe__", function () {}, probe);
      }
    } catch (ep) {
      listenerOpts = true;
    }
    w.addEventListener("mousemove", onFirstMouseMove, listenerOpts);
  } catch (e) {
    return false;
  }

  w.setInterval = function (fn, delay) {
    if (!hasMouseMoved && delay === 25 && typeof fn === "function") {
      var stack = "";
      try {
        stack = String(new Error().stack || "");
      } catch (es) {}
      if (YT_TIMER_STACK_RE.test(stack)) {
        var handle = nextHandle++;
        var argLen = arguments.length;
        var args = new Array(argLen);
        for (var i = 0; i < argLen; i++) args[i] = arguments[i];
        deferred[handle] = args;
        deferredCount += 1;
        return handle;
      }
    }
    return origSetInterval.apply(w, arguments);
  };

  w.clearInterval = function (id) {
    if (id !== undefined && id !== null && id >= 900000000) {
      if (Object.prototype.hasOwnProperty.call(deferred, id)) {
        delete deferred[id];
        if (deferredCount > 0) deferredCount -= 1;
        return;
      }
      if (Object.prototype.hasOwnProperty.call(promoted, id)) {
        var realId = promoted[id];
        delete promoted[id];
        return origClearInterval.call(w, realId);
      }
    }
    return origClearInterval.call(w, id);
  };

  try {
    Object.defineProperty(w, MOUSE_GATE_KEY, {
      configurable: true,
      enumerable: false,
      writable: true,
      value: {
        active: true,
        isMouseMoved: function () { return hasMouseMoved; },
        getDeferredCount: function () { return deferredCount; },
      },
    });
  } catch (e) {
    w[MOUSE_GATE_KEY] = { active: true };
  }
  return true;
}

// Route runtime fetch/XHR to allowlisted hosts through the proxy (see corsShim.js).
// Keep polyfills and corsShim active even in Safe Mode so YouTube can still boot on the proxy.
installCorsShim(window);

if (!isSafeModeActive()) {
  // Install Tizen 4/5 Home-button freeze shield BEFORE YouTube's tv.js attaches
  // visibilitychange listeners.
  try {
    installTizenVisibilityShield(window, typeof document !== "undefined" ? document : null);
  } catch (e) {}

  // Install resolution and codec overrides BEFORE YouTube probes
  // MediaSource.isTypeSupported / h5vcc.system.
  try {
    initExperimentalResolution();
  } catch (e) {}

  try {
    initCodecPreference();
  } catch (e) {}

  // Install centralized early YouTube TV experiment flag hooks (ytcfg + environment).
  try {
    installEarlyFlags(window);
  } catch (e) {}

  // Pre-boot YouTube TV turbo hooks when performanceMode is medium, balanced, or ultra.
  try {
    installEarlyYoutubeTurbo(window);
  } catch (e) {}

  // Defer YouTube's 40 Hz (25ms) mouse-shake poller until first mousemove on TV remotes.
  try {
    installMouseShakeTimerGate(window);
  } catch (e) {}
}
