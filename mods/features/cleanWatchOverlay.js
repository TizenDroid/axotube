// Clean Watch Overlay: strips app-quality-root from document.body.classList
// immediately and via domBus subscribeBodyClass on document.body class changes.
// Strictly ES5 / Chromium 47+ safe.
import { configRead, configChangeEmitter } from "../config.js";
import { subscribeBodyClass } from "../shared/domBus.js";

export var OVERLAY_CLASS = "app-quality-root";

var unsubBodyClass = null;
var configListener = null;
var initialized = false;
var hadOverlayClass = false;
var activeDoc = null;

function isEnabled() {
  if (typeof configRead !== "function") return false;
  return !!configRead("enableCleanWatchOverlay");
}

function getDoc(docOverride) {
  return docOverride || (typeof document !== "undefined" ? document : null);
}

export function stripOverlayClass(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc || !doc.body || !doc.body.classList) return false;
  try {
    if (typeof doc.body.classList.contains === "function" && doc.body.classList.contains(OVERLAY_CLASS)) {
      hadOverlayClass = true;
      doc.body.classList.remove(OVERLAY_CLASS);
      return true;
    }
    if (typeof doc.body.classList.remove === "function") {
      doc.body.classList.remove(OVERLAY_CLASS);
    }
  } catch (e) {}
  return false;
}

function restoreOverlayClass(docOverride) {
  if (!hadOverlayClass) return;
  var doc = getDoc(docOverride || activeDoc);
  hadOverlayClass = false;
  if (!doc || !doc.body || !doc.body.classList || typeof doc.body.classList.add !== "function") return;
  try {
    doc.body.classList.add(OVERLAY_CLASS);
  } catch (e) {}
}

function disconnectObserver() {
  if (unsubBodyClass) {
    try {
      unsubBodyClass();
    } catch (e) {}
    unsubBodyClass = null;
  }
}

function enableCleanOverlay(docOverride) {
  var doc = getDoc(docOverride || activeDoc);
  activeDoc = doc;
  stripOverlayClass(doc);
  if (unsubBodyClass || !doc || !doc.body) return;
  if (typeof subscribeBodyClass === "function") {
    try {
      unsubBodyClass = subscribeBodyClass(function () {
        stripOverlayClass(doc);
      }, { doc: doc });
    } catch (e) {
      unsubBodyClass = null;
    }
  }
}

export function initCleanWatchOverlay(docOverride) {
  if (initialized) return;
  initialized = true;
  activeDoc = getDoc(docOverride);
  if (isEnabled()) {
    enableCleanOverlay(docOverride);
  }
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configListener = function (ev) {
      var key = ev && ev.detail ? ev.detail.key : null;
      if (key === "enableCleanWatchOverlay") {
        if (isEnabled()) {
          enableCleanOverlay(docOverride);
        } else {
          disconnectObserver();
          restoreOverlayClass(docOverride);
        }
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
}

export function destroyCleanWatchOverlay() {
  initialized = false;
  disconnectObserver();
  restoreOverlayClass(activeDoc);
  activeDoc = null;
  if (configListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    try {
      configChangeEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
    configListener = null;
  }
}
