// Shared DOM Mutation Bus for AxoTube.
// Consolidates MutationObservers onto one shared root observer per document
// (upgrading from documentElement to body) plus optional element-scoped
// observers, batched per animation frame and auto-disconnecting at 0 subs.
// Strictly ES5 / Chromium 38-47 safe.

import { invalidateOverlayCache, beginOverlayCacheFlush, endOverlayCacheFlush } from "./ytSelectors.js";
import { getDomBusCoalesceMs } from "./performanceMode.js";
import { isNavBusy } from "./keyDispatcher.js";

var ROOT_CFG = {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["class", "style", "aria-hidden", "src", "srcset"],
};
var rootBuses = [];
var elBuses = [];
var directObs = [];

function getDoc(o) { return o != null ? o : typeof document !== "undefined" ? document : null; }
function isHidden(d) { try { return !!(d && d.hidden === true); } catch (e) { return false; } }
function isWatchLocation(d) {
  try {
    var loc =
      (d && d.defaultView && d.defaultView.location) ||
      (typeof location !== "undefined" ? location : null) ||
      (typeof window !== "undefined" && window ? window.location : null);
    var hash = loc && typeof loc.hash === "string" ? loc.hash : "";
    return hash.indexOf("/watch") !== -1;
  } catch (e) {
    return false;
  }
}
function readCoalesceMs() {
  try {
    if (typeof getDomBusCoalesceMs === "function") {
      var ms = Number(getDomBusCoalesceMs());
      if (isFinite(ms) && ms > 0) return ms;
    }
  } catch (e) {}
  return 0;
}
function bodyCls(d) { try { return d && d.body && typeof d.body.className === "string" ? d.body.className : ""; } catch (e) { return ""; } }
function rm(a, x) { var i = a.indexOf(x); if (i !== -1) a.splice(i, 1); }

function clearDeb(s) {
  if (s && s.dt !== null) { try { clearTimeout(s.dt); } catch (e) {} s.dt = null; }
  if (s) s.pb = null;
}

var OVERLAY_ROOT_TAGS = {
  "yt-unified-overlay-stage": 1,
  "ytlr-overlay-panel-renderer": 1,
  "ytlr-engagement-panel-section-list-renderer": 1,
  "ytlr-overlay-section-renderer": 1,
  "ytlr-animated-overlay": 1,
  "ytlr-dialog-renderer": 1,
  "ytlr-dialog-layout-renderer": 1,
  "ytlr-popup-container": 1,
  "ytlr-modal-dialog-renderer": 1,
  "ytlr-modal-overlay-renderer": 1,
  body: 1,
  html: 1,
};
function isPureFocusClassBatch(batch) {
  if (!batch || !batch.length) return false;
  for (var i = 0; i < batch.length; i++) {
    var m = batch[i];
    if (!m || m.type !== "attributes" || m.attributeName !== "class") return false;
    var t = m.target;
    if (!t || !t.tagName) return false;
    if (OVERLAY_ROOT_TAGS[String(t.tagName).toLowerCase()]) return false;
    var id = t.id;
    if (id && (id === "axo-video-details-modal" || id === "axotube-share-qr-modal" || id === "axo-audio-mode-overlay" || id === "axo-sleep-timer-overlay")) {
      return false;
    }
    if (t.classList && typeof t.classList.contains === "function") {
      try {
        var hasOverlayCls = t.classList.contains("axo-settings-open") || t.classList.contains("zylon-hidden") || t.classList.contains("closing");
        if (hasOverlayCls) {
          try { t.__axoOverlayCls = true; } catch (e2) {}
          return false;
        }
        if (t.__axoOverlayCls) {
          try { t.__axoOverlayCls = false; } catch (e3) {}
          return false;
        }
      } catch (e) {}
    }
    if (typeof m.oldValue === "string" && m.oldValue) {
      var ov = " " + m.oldValue + " ";
      if (ov.indexOf(" axo-settings-open ") !== -1 || ov.indexOf(" zylon-hidden ") !== -1 || ov.indexOf(" closing ") !== -1) return false;
    }
    if (typeof t.getAttribute === "function") {
      try { if (t.getAttribute("role") === "dialog") return false; } catch (e) {}
    }
  }
  return true;
}

function deliver(s, batch, pureFocus) {
  if (!s || s.off) return;
  if (pureFocus && s.ifc) return;
  if (s.deb > 0 && typeof setTimeout === "function") {
    if (s.pb) {
      for (var bi = 0; bi < batch.length; bi++) s.pb.push(batch[bi]);
    } else {
      s.pb = batch.slice();
    }
    if (s.dt !== null) try { clearTimeout(s.dt); } catch (e) {}
    s.dt = setTimeout(function () {
      s.dt = null;
      var out = s.pb || [];
      s.pb = null;
      if (!s.off) try { s.cb(out); } catch (e) {}
    }, s.deb);
    return;
  }
  try { s.cb(batch); } catch (e) {}
}

function killBus(b) {
  if (b.obs) { try { b.obs.disconnect(); } catch (e) {} b.obs = null; }
  b.node = null;
  if (b.fh) {
    try { (b.fh.r ? cancelAnimationFrame : clearTimeout)(b.fh.id); } catch (e) {}
    b.fh = null;
  }
  b.pm = null;
  b.pf = null;
}

function attachObs(b, target, cfg, doc, onFlush) {
  if (typeof MutationObserver !== "function" || !target) return;
  if (b.obs) try { b.obs.disconnect(); } catch (e) {}
  else {
    b.obs = new MutationObserver(function (muts) {
      if (!muts || !muts.length) {
        if (!b.pm) {
          b.pm = [];
          b.pf = false;
        }
      } else if (b.pm) {
        for (var i = 0; i < muts.length; i++) b.pm.push(muts[i]);
        if (b.pf === true) b.pf = isPureFocusClassBatch(muts);
      } else {
        var copy = [];
        for (var mi = 0; mi < muts.length; mi++) copy.push(muts[mi]);
        b.pm = copy;
        b.pf = isPureFocusClassBatch(copy);
      }
      if (b.fh !== null) return;
      var done = false;
      var run = function () {
        done = true;
        b.fh = null;
        var batch = b.pm || [];
        var pureFocus = b.pf === true;
        b.pm = null;
        b.pf = null;
        if (!pureFocus) {
          if (typeof beginOverlayCacheFlush === "function") {
            try { beginOverlayCacheFlush(); } catch (e) {}
          } else if (typeof invalidateOverlayCache === "function") {
            try { invalidateOverlayCache(); } catch (e) {}
          }
        }
        try {
          onFlush(batch, pureFocus);
        } finally {
          if (!pureFocus && typeof endOverlayCacheFlush === "function") {
            try { endOverlayCacheFlush(); } catch (e) {}
          }
        }
      };
      var baseCoalesce = readCoalesceMs();
      var navBusy = typeof isNavBusy === "function" && isNavBusy();
      var pureStyle = false;
      if (!b.pf && navBusy && b.pm && b.pm.length) {
        pureStyle = true;
        for (var ps = 0; ps < b.pm.length; ps++) {
          var pm = b.pm[ps];
          if (!pm || pm.type !== "attributes" || pm.attributeName !== "style") {
            pureStyle = false;
            break;
          }
          var pTag = pm.target && pm.target.tagName ? String(pm.target.tagName).toLowerCase() : "";
          if (OVERLAY_ROOT_TAGS[pTag]) {
            pureStyle = false;
            break;
          }
        }
      }
      var coalesceMs = !isWatchLocation(doc)
        ? (navBusy
            ? (b.pf === true
                ? (baseCoalesce > 0 ? Math.min(baseCoalesce, 32) : 32)
                : (pureStyle ? (baseCoalesce > 0 ? Math.min(baseCoalesce, 48) : 48) : baseCoalesce))
            : baseCoalesce)
        : (b.pf === true ? (baseCoalesce > 0 ? Math.min(baseCoalesce, 32) : 32) : 0);
      if (coalesceMs > 0 && typeof setTimeout === "function") b.fh = { r: 0, id: setTimeout(run, coalesceMs) };
      else if (typeof requestAnimationFrame === "function" && !isHidden(doc)) b.fh = { r: 1, id: requestAnimationFrame(run) };
      else if (typeof setTimeout === "function") b.fh = { r: 0, id: setTimeout(run, 16) };
      else run();
      if (done) b.fh = null;
    });
  }
  try { b.obs.observe(target, cfg); b.node = target; } catch (e) { killBus(b); }
}

function ensureRoot(b) {
  if (!b || !b.doc) return;
  var target = b.doc.body || b.doc.documentElement;
  if (!target || (b.obs && b.node === target)) return;
  if (b.obs) killBus(b);
  attachObs(b, target, ROOT_CFG, b.doc, function (batch, pureFocus) {
    if (b.doc && b.doc.body && b.node !== b.doc.body && b.obs) ensureRoot(b);
    if (!pureFocus && b.cls.length) {
      var cur = bodyCls(b.doc), cs = b.cls.slice();
      for (var c = 0; c < cs.length; c++) {
        if (!cs[c].off && cur !== cs[c].last) {
          var prev = cs[c].last;
          cs[c].last = cur;
          try { cs[c].cb(cur, prev, batch); } catch (e) {}
        }
      }
    }
    var ds = b.dom.slice();
    for (var d = 0; d < ds.length; d++) deliver(ds[d], batch, pureFocus);
  });
}

function rootFor(doc) {
  for (var i = 0; i < rootBuses.length; i++) if (rootBuses[i].doc === doc) return rootBuses[i];
  var b = { doc: doc, obs: null, node: null, fh: null, pm: null, dom: [], cls: [] };
  rootBuses.push(b);
  return b;
}

function pruneRoot(b) {
  if (!b.dom.length && !b.cls.length) { killBus(b); rm(rootBuses, b); }
}

export function subscribeDom(cb, opts) {
  if (typeof cb !== "function") return function () {};
  var o = opts || {}, doc = getDoc(o.doc);
  if (!doc) return function () {};
  var b = rootFor(doc);
  var s = { cb: cb, deb: o.debounceMs > 0 ? Number(o.debounceMs) : 0, ifc: !!o.ignoreFocusClass, dt: null, pb: null, off: false };
  b.dom.push(s);
  ensureRoot(b);
  return function () { if (s.off) return; s.off = true; clearDeb(s); rm(b.dom, s); pruneRoot(b); };
}

export function subscribeBodyClass(cb, opts) {
  if (typeof cb !== "function") return function () {};
  var doc = getDoc((opts || {}).doc);
  if (!doc) return function () {};
  var b = rootFor(doc);
  var s = { cb: cb, last: bodyCls(doc), off: false };
  b.cls.push(s);
  ensureRoot(b);
  return function () { if (s.off) return; s.off = true; rm(b.cls, s); pruneRoot(b); };
}

function syncEl(eb) {
  if (!eb.subs.length) { killBus(eb); rm(elBuses, eb); return; }
  var cfg = {}, af = [], allA = false;
  for (var i = 0; i < eb.subs.length; i++) {
    var o = eb.subs[i].o;
    if (o.childList) cfg.childList = true;
    if (o.subtree) cfg.subtree = true;
    if (o.characterData) cfg.characterData = true;
    if (o.attributes) {
      cfg.attributes = true;
      if (o.attributeFilter && o.attributeFilter.length) { for (var j = 0; j < o.attributeFilter.length; j++) if (af.indexOf(o.attributeFilter[j]) === -1) af.push(o.attributeFilter[j]); }
      else allA = true;
    }
  }
  if (!cfg.childList && !cfg.attributes && !cfg.characterData) { cfg.childList = true; cfg.subtree = true; }
  if (cfg.attributes && !allA && af.length) cfg.attributeFilter = af;
  attachObs(eb, eb.el, cfg, (eb.el && eb.el.ownerDocument) || getDoc(), function (batch, pureFocus) {
    var ss = eb.subs.slice();
    for (var s = 0; s < ss.length; s++) deliver(ss[s], batch, pureFocus);
  });
}

export function subscribeElement(targetEl, cb, opts) {
  if (!targetEl || typeof cb !== "function") return function () {};
  var o = opts || {}, eb = null;
  for (var i = 0; i < elBuses.length; i++) if (elBuses[i].el === targetEl) { eb = elBuses[i]; break; }
  if (!eb) { eb = { el: targetEl, obs: null, node: null, fh: null, pm: null, subs: [] }; elBuses.push(eb); }
  var s = {
    cb: cb,
    o: o,
    deb: o.debounceMs > 0 ? Number(o.debounceMs) : 0,
    ifc: !!o.ignoreFocusClass,
    dt: null, pb: null, off: false,
  };
  eb.subs.push(s);
  syncEl(eb);
  return function () { if (s.off) return; s.off = true; clearDeb(s); rm(eb.subs, s); syncEl(eb); };
}

export function observeDirectChildren(targetEl, cb, docOverride) {
  if (!targetEl || typeof cb !== "function") return function () {};
  var doc = docOverride || (targetEl && targetEl.ownerDocument) || getDoc();
  var view = doc && doc.defaultView ? doc.defaultView : (typeof window !== "undefined" ? window : null);
  var MO = view && typeof view.MutationObserver === "function"
    ? view.MutationObserver
    : (typeof MutationObserver === "function" ? MutationObserver : null);
  if (!MO) return function () {};
  var obs = null;
  var off = false;
  try {
    obs = new MO(function (muts) {
      if (off) return;
      try { cb(muts); } catch (e) {}
    });
    obs.observe(targetEl, { childList: true });
  } catch (e) {
    return function () {};
  }
  var entry = { obs: obs };
  directObs.push(entry);
  return function () {
    if (off) return;
    off = true;
    if (entry.obs) {
      try { entry.obs.disconnect(); } catch (e) {}
      entry.obs = null;
    }
    rm(directObs, entry);
  };
}

export function getDomBusStats() {
  var ro = 0, rs = 0, eo = 0, es = 0, i;
  for (i = 0; i < rootBuses.length; i++) { if (rootBuses[i].obs) ro++; rs += rootBuses[i].dom.length + rootBuses[i].cls.length; }
  for (i = 0; i < elBuses.length; i++) { if (elBuses[i].obs) eo++; es += elBuses[i].subs.length; }
  return { rootObservers: ro, elementObservers: eo + directObs.length, rootSubscribers: rs, elementSubscribers: es + directObs.length };
}

export function resetDomBus() {
  var i, j;
  for (i = 0; i < rootBuses.length; i++) {
    for (j = 0; j < rootBuses[i].dom.length; j++) { rootBuses[i].dom[j].off = true; clearDeb(rootBuses[i].dom[j]); }
    for (j = 0; j < rootBuses[i].cls.length; j++) rootBuses[i].cls[j].off = true;
    killBus(rootBuses[i]);
  }
  for (i = 0; i < elBuses.length; i++) {
    for (j = 0; j < elBuses[i].subs.length; j++) { elBuses[i].subs[j].off = true; clearDeb(elBuses[i].subs[j]); }
    killBus(elBuses[i]);
  }
  for (i = 0; i < directObs.length; i++) {
    if (directObs[i] && directObs[i].obs) {
      try { directObs[i].obs.disconnect(); } catch (e) {}
      directObs[i].obs = null;
    }
  }
  rootBuses = [];
  elBuses = [];
  directObs = [];
}
