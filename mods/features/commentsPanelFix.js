// Comments & Description engagement panel 0-height ResizeObserver fix.
//
// YouTube TV applies a closing-animation class ("frHKed") on engagement panels
// while tearing them down. A ResizeObserver firing during that animation can
// observe height === 0 and corrupt the cached panel height for subsequent opens.
// This ES5 module wraps ResizeObserver callbacks (when present) to ignore
// 0-height measurements on closing Comments/Description panels.
import { configRead } from "../config.js";

var COMMENTS_PANEL_SELECTORS =
  "ytlr-engagement-panel-section-list-renderer, ytlr-engagement-panel-title-header-renderer";
var CLOSING_CLASS = "frHKed";

var installed = false;
var targetWin = null;
var origResizeObserver = null;

function isCommentsPanelFixEnabled() {
  var val = configRead("enableCommentsPanelFix");
  return val === undefined ? true : !!val;
}

function isClosingPanelElement(el) {
  if (!el || typeof el !== "object") return false;
  var cur = el;
  var depth = 0;
  while (cur && depth < 12) {
    var cls = typeof cur.className === "string" ? cur.className : "";
    if (
      cls &&
      (cls.indexOf(CLOSING_CLASS) !== -1 || cls.indexOf("closing") !== -1)
    ) {
      return true;
    }
    if (typeof cur.getAttribute === "function") {
      if (
        cur.getAttribute("aria-hidden") === "true" ||
        cur.getAttribute("data-closing") === "true" ||
        cur.getAttribute("hidden") !== null
      ) {
        return true;
      }
    }
    var tag = typeof cur.tagName === "string" ? cur.tagName.toUpperCase() : "";
    if (
      tag === "YTLR-ENGAGEMENT-PANEL-SECTION-LIST-RENDERER" ||
      tag === "YTLR-ENGAGEMENT-PANEL-TITLE-HEADER-RENDERER"
    ) {
      return false;
    }
    cur = cur.parentNode || cur.parentElement || null;
    depth += 1;
  }
  return false;
}

function isEngagementPanelElement(el) {
  if (!el || typeof el !== "object") return false;
  if (typeof el.matches === "function") {
    try {
      if (el.matches(COMMENTS_PANEL_SELECTORS)) return true;
    } catch (e) {}
  }
  var cur = el;
  var depth = 0;
  while (cur && depth < 12) {
    var tag = typeof cur.tagName === "string" ? cur.tagName.toUpperCase() : "";
    if (
      tag === "YTLR-ENGAGEMENT-PANEL-SECTION-LIST-RENDERER" ||
      tag === "YTLR-ENGAGEMENT-PANEL-TITLE-HEADER-RENDERER"
    ) {
      return true;
    }
    var id = typeof cur.id === "string" ? cur.id.toLowerCase() : "";
    if (id.indexOf("comments") !== -1 || id.indexOf("description") !== -1) {
      return true;
    }
    cur = cur.parentNode || cur.parentElement || null;
    depth += 1;
  }
  return false;
}

function entryHasZeroHeight(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (entry.contentRect && typeof entry.contentRect.height === "number" && entry.contentRect.height === 0) {
    return true;
  }
  if (Array.isArray(entry.borderBoxSize) && entry.borderBoxSize[0]) {
    if (entry.borderBoxSize[0].blockSize === 0) return true;
  } else if (entry.borderBoxSize && typeof entry.borderBoxSize.blockSize === "number") {
    if (entry.borderBoxSize.blockSize === 0) return true;
  }
  return false;
}

export function filterCommentsResizeEntries(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return entries;
  if (!isCommentsPanelFixEnabled()) return entries;
  var filtered = [];
  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    if (
      entry &&
      entryHasZeroHeight(entry) &&
      isEngagementPanelElement(entry.target) &&
      isClosingPanelElement(entry.target)
    ) {
      continue;
    }
    filtered.push(entry);
  }
  return filtered;
}

export function initCommentsPanelFix(winOverride) {
  if (installed) return true;
  if (!isCommentsPanelFixEnabled()) return false;
  var w = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  if (!w || typeof w.ResizeObserver !== "function") return false;
  if (w.ResizeObserver.__axotubeCommentsPanelFix) return true;

  var OrigRO = w.ResizeObserver;
  function WrappedResizeObserver(callback) {
    if (typeof callback !== "function") {
      return new OrigRO(callback);
    }
    var wrappedCb = function (entries, observer) {
      var nextEntries = filterCommentsResizeEntries(entries);
      if (nextEntries && nextEntries.length === 0 && entries && entries.length > 0) {
        return;
      }
      return callback.call(this, nextEntries, observer);
    };
    return new OrigRO(wrappedCb);
  }

  WrappedResizeObserver.prototype = OrigRO.prototype;
  WrappedResizeObserver.__axotubeCommentsPanelFix = true;

  try {
    w.ResizeObserver = WrappedResizeObserver;
  } catch (e) {
    return false;
  }

  installed = true;
  targetWin = w;
  origResizeObserver = OrigRO;
  return true;
}

export function destroyCommentsPanelFix() {
  if (!installed) return;
  if (targetWin && origResizeObserver) {
    try {
      targetWin.ResizeObserver = origResizeObserver;
    } catch (e) {}
  }
  installed = false;
  targetWin = null;
  origResizeObserver = null;
}
