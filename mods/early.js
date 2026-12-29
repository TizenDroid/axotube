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
    var vals = { hidden: false, visibilityState: "visible", webkitHidden: false, webkitVisibilityState: "visible" };
    Object.keys(vals).forEach(function (k) {
      try { Object.defineProperty(d, k, { configurable: true, enumerable: true, get: function () { return vals[k]; } }); } catch (e) {}
    });
  } catch (e1) {}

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

  function attachVis(t) {
    if (t && typeof t.addEventListener === "function") {
      t.addEventListener("visibilitychange", interceptVisibilityEvent, true);
      t.addEventListener("webkitvisibilitychange", interceptVisibilityEvent, true);
    }
  }
  attachVis(d);
  attachVis(w);

  w.__AXOTUBE_TIZEN_VISIBILITY_SHIELD__ = {
    active: true,
    eventName: REAL_VISIBILITY_EVENT,
    getRealHidden: readRealHidden,
  };
  return true;
}

// Defer YouTube's 25ms (40 Hz) mouse-shake detector (kabuki/tv-player) until
// first mousemove so D-pad TV remotes avoid 40 timer wakeups/sec forever.
var MOUSE_GATE_KEY = "__AXOTUBE_MOUSE_TIMER_GATE__";
var YT_TIMER_STACK_RE = /(?:kabuki|tv-player)/i;

export function installMouseShakeTimerGate(win) {
  var w = win || (typeof window !== "undefined" ? window : null);
  if (!w || w[MOUSE_GATE_KEY] || typeof w.setInterval !== "function" || typeof w.clearInterval !== "function" || typeof w.addEventListener !== "function") return false;
  var origSet = w.setInterval, origClear = w.clearInterval, moved = false, nextId = 900000000, deferred = {}, promoted = {}, count = 0;

  function onMove() {
    if (moved) return;
    moved = true;
    try { w.removeEventListener && w.removeEventListener("mousemove", onMove, true); } catch (e) {}
    var k = Object.keys(deferred), i;
    for (i = 0; i < k.length; i++) {
      var id = k[i], args = deferred[id];
      delete deferred[id];
      if (args) try { promoted[id] = origSet.apply(w, args); } catch (e2) {}
    }
    count = 0;
  }

  try { w.addEventListener("mousemove", onMove, true); } catch (e) { return false; }

  w.setInterval = function (fn, delay) {
    if (typeof fn === "function" && ((delay === 25 && !moved) || delay === 100)) {
      if (delay === 25 && stackMatches(YT_TIMER_STACK_RE)) {
        var h = nextId++;
        deferred[h] = Array.prototype.slice.call(arguments);
        count++;
        return h;
      }
      if (delay === 100 && stackMatches(TV_PLAYER_RE)) {
        var last = 0, v = null, d = w.document, args = Array.prototype.slice.call(arguments);
        args[0] = function () {
          var now = Date.now(), gap = 0;
          try {
            if (w.__AXOTUBE_REAL_HIDDEN__ === true || (d && d.hidden)) gap = 1000;
            else {
              if (!v || !v.parentNode) v = d && d.getElementsByTagName ? d.getElementsByTagName("video")[0] : null;
              if (v && v.paused && !v.seeking) gap = 500;
            }
          } catch (e3) {}
          if (gap && now - last < gap) return;
          last = now;
          return fn.apply(this, arguments);
        };
        return origSet.apply(w, args);
      }
    }
    return origSet.apply(w, arguments);
  };

  w.clearInterval = function (id) {
    if (id >= 900000000) {
      if (deferred[id]) { delete deferred[id]; if (count > 0) count--; return; }
      if (promoted[id] !== undefined) { var r = promoted[id]; delete promoted[id]; return origClear.call(w, r); }
    }
    return origClear.call(w, id);
  };

  w[MOUSE_GATE_KEY] = {
    active: true,
    isMouseMoved: function () { return moved; },
    getDeferredCount: function () { return count; },
  };
  return true;
}

var TV_PLAYER_RE = /tv-player/i;
var LOUNGE_RE = /\/api\/lounge\/bc\/(?:bind|test)(?:[?#]|$)/i;

function stackMatches(re) {
  try { return re.test(String(new Error().stack || "")); } catch (e) { return false; }
}

// Coalesce same-tick 0ms setTimeout bursts into a single FIFO turn (no Error().stack overhead),
// preserving order, args, and clearTimeout cancellation.
export function installEarlyTimerAndSizeOpts(win) {
  var w = win || (typeof window !== "undefined" ? window : null);
  if (!w || w.__AXOTUBE_EARLY_OPTS__) return false;
  var origTo = w.setTimeout, origClearTo = w.clearTimeout;
  if (typeof origTo === "function" && typeof origClearTo === "function") {
    var q = [], qMap = {}, nextToId = 800000000, scheduled = false;
    function flushQ() {
      var batch = q, i, it;
      q = [];
      scheduled = false;
      for (i = 0; i < batch.length; i++) {
        it = batch[i];
        delete qMap[it.id];
        if (!it.c) try { it.fn.apply(w, it.a); } catch (e) {}
      }
    }
    w.setTimeout = function (fn, delay) {
      if (typeof fn === "function" && (delay === 0 || delay === undefined)) {
        var id = nextToId++, it = { id: id, fn: fn, a: arguments.length > 2 ? Array.prototype.slice.call(arguments, 2) : undefined, c: false };
        q.push(it);
        qMap[id] = it;
        if (!scheduled) { scheduled = true; origTo.call(w, flushQ, 0); }
        return id;
      }
      return origTo.apply(w, arguments);
    };
    w.clearTimeout = function (id) {
      if (id >= 800000000 && qMap[id]) { qMap[id].c = true; delete qMap[id]; return; }
      return origClearTo.call(w, id);
    };
  }

  var origGcs = w.getComputedStyle;
  if (typeof origGcs === "function") {
    var gen = 0, cache = [];
    function bump() { gen++; cache.length = 0; }
    if (typeof w.addEventListener === "function") {
      ["resize", "orientationchange", "fullscreenchange", "webkitfullscreenchange", "hashchange", "popstate"].forEach(function (ev) {
        try { w.addEventListener(ev, bump, true); } catch (e) {}
      });
    }
    w.getComputedStyle = function (el, pseudo) {
      if (pseudo || !el || el.nodeType !== 1) return origGcs.apply(w, arguments);
      var d = w.document, isRoot = d && (el === d.documentElement || el === d.body), now = isRoot ? 0 : Date.now(), i, c;
      for (i = 0; i < cache.length; i++) {
        c = cache[i];
        if (c.el === el && c.g === gen && (isRoot || now - c.t < 100)) return c.s;
      }
      var res = origGcs.call(w, el, pseudo);
      if (cache.length >= 8) cache.shift();
      cache.push({ el: el, g: gen, t: now, s: res });
      return res;
    };
    w.__AXOTUBE_INVALIDATE_GCS_CACHE__ = bump;
  }

  w.__AXOTUBE_EARLY_OPTS__ = true;
  return true;
}

// Opt-in Lounge remote/Cast poll blocker: zero overhead unless enableLoungeRemoteControl === false.
export function installLoungeGate(win, forceDisable) {
  var w = win || (typeof window !== "undefined" ? window : null);
  if (!w || w.__AXOTUBE_LOUNGE_GATE__) return false;
  var disabled = forceDisable === true;
  if (!disabled) {
    try {
      var p = JSON.parse((w.localStorage && w.localStorage.getItem("axotube:config:v2")) || "null");
      disabled = ((p && p.data) || p || {}).enableLoungeRemoteControl === false;
    } catch (e) {}
  }
  if (!disabled) return false;
  if (typeof w.fetch === "function") {
    var origFetch = w.fetch;
    w.fetch = function (input) {
      if (LOUNGE_RE.test(typeof input === "string" ? input : (input && input.url) || "") && typeof w.Promise === "function") {
        return w.Promise.resolve(typeof w.Response === "function" ? new w.Response("", { status: 200 }) : { ok: true, status: 200, text: function () { return w.Promise.resolve(""); }, json: function () { return w.Promise.resolve({}); } });
      }
      return origFetch.apply(this, arguments);
    };
  }
  var xp = w.XMLHttpRequest && w.XMLHttpRequest.prototype;
  if (xp && typeof xp.open === "function" && typeof xp.send === "function") {
    var origOpen = xp.open, origSend = xp.send, setTo = w.setTimeout;
    xp.open = function (m, url) { this.__axoDropLounge = LOUNGE_RE.test(String(url || "")); return origOpen.apply(this, arguments); };
    xp.send = function () {
      if (!this.__axoDropLounge) return origSend.apply(this, arguments);
      var xhr = this, props = { readyState: 4, status: 200, responseText: "" };
      Object.keys(props).forEach(function (k) {
        try { Object.defineProperty(xhr, k, { configurable: true, get: function () { return props[k]; } }); } catch (e) {}
      });
      if (typeof setTo === "function") setTo.call(w, function () {
        ["onreadystatechange", "onload", "onloadend"].forEach(function (h) {
          try { if (typeof xhr[h] === "function") xhr[h](); } catch (e) {}
        });
      }, 0);
    };
  }
  w.__AXOTUBE_LOUNGE_GATE__ = true;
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

  // Batch tv-player 0ms setTimeout bursts & cache live getComputedStyle lookups.
  try {
    installEarlyTimerAndSizeOpts(window);
  } catch (e) {}

  // Opt-in Lounge remote/Cast blocker (zero overhead when enableLoungeRemoteControl !== false).
  try {
    installLoungeGate(window);
  } catch (e) {}
}
