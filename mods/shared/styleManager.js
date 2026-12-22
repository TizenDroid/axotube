// Centralized runtime <style> manager with CSP nonce & head-end cascade order (ES5-safe).

import { subscribeElement } from "./domBus.js";

var AXO_DEDICATED_STYLE_ID = "axotube-theme-style";
var managedStyles = {};
var unsubHeadObserver = null;
var observedHead = null;
var isReordering = false;

function isDocLike(x) {
  return !!(
    x &&
    typeof x === "object" &&
    (typeof x.getElementById === "function" ||
      typeof x.createElement === "function" ||
      typeof x.querySelector === "function")
  );
}

function resolveOptions(docOrOpts) {
  var fallbackDoc = typeof document !== "undefined" ? document : null;
  if (!docOrOpts || typeof docOrOpts !== "object") {
    return { doc: fallbackDoc, preferNonceStyle: false };
  }
  if (isDocLike(docOrOpts)) {
    return { doc: docOrOpts, preferNonceStyle: false };
  }
  return {
    doc: docOrOpts.doc || fallbackDoc,
    preferNonceStyle: !!docOrOpts.preferNonceStyle,
    blockPrefix: docOrOpts.blockPrefix || null,
    blockSuffix: docOrOpts.blockSuffix || null,
  };
}

function readElementNonce(el) {
  if (!el) return "";
  if (typeof el.nonce === "string" && el.nonce) return el.nonce;
  if (typeof el.getAttribute === "function") {
    try {
      var attr = el.getAttribute("nonce");
      if (typeof attr === "string" && attr) return attr;
    } catch (e) {}
  }
  return "";
}

var pageNonceCache = typeof WeakMap === "function" ? new WeakMap() : null;
var lastNonceDoc = null;
var lastNonceValue = "";
var hasLastNonce = false;

function getPageNonce(doc) {
  if (!doc) return "";
  if (pageNonceCache) {
    if (pageNonceCache.has(doc)) return pageNonceCache.get(doc);
  } else if (hasLastNonce && lastNonceDoc === doc) {
    return lastNonceValue;
  }
  var found = "";
  var n;
  try {
    var list = typeof doc.querySelectorAll === "function" ? doc.querySelectorAll("style[nonce]") : null;
    for (var i = (list ? list.length : 0) - 1; i >= 0; i--) {
      if ((n = readElementNonce(list[i]))) {
        found = n;
        break;
      }
    }
    if (!found && typeof doc.querySelector === "function") {
      found = readElementNonce(doc.querySelector("style[nonce]")) || readElementNonce(doc.querySelector("script[nonce]")) || "";
    }
  } catch (e) {}
  if (pageNonceCache) {
    try { pageNonceCache.set(doc, found); } catch (e) {}
  } else {
    lastNonceDoc = doc;
    lastNonceValue = found;
    hasLastNonce = true;
  }
  return found;
}

export function resetNonceCache() {
  pageNonceCache = typeof WeakMap === "function" ? new WeakMap() : null;
  lastNonceDoc = null;
  lastNonceValue = "";
  hasLastNonce = false;
}

function getLastNonceStyleElement(doc) {
  if (!doc) return null;
  if (typeof doc.querySelectorAll === "function") {
    try {
      var list = doc.querySelectorAll("style[nonce]");
      if (list && list.length) {
        for (var i = list.length - 1; i >= 0; i--) {
          var el = list[i];
          if (el && el.id !== AXO_DEDICATED_STYLE_ID && !managedStyles[el.id]) return el;
        }
        return list[list.length - 1] || null;
      }
    } catch (e) {}
  }
  if (typeof doc.querySelector === "function") {
    try {
      return doc.querySelector("style[nonce]");
    } catch (e) {}
  }
  return null;
}

function applyNonceToStyle(el, nonce) {
  if (!el || !nonce) return;
  try {
    if (typeof el.setAttribute === "function") el.setAttribute("nonce", nonce);
  } catch (e) {}
  try {
    el.nonce = nonce;
  } catch (e) {}
}

function isManagedStyleElement(node) {
  return !!(node && node.id && (node.id === AXO_DEDICATED_STYLE_ID || managedStyles[node.id]));
}

function moveStyleToHeadEnd(doc, styleEl) {
  var head = doc && doc.head;
  if (!head || !styleEl || typeof head.appendChild !== "function") return;
  if (head.lastChild === styleEl) return;
  if (head.lastChild !== undefined || !styleEl.parentNode) {
    isReordering = true;
    try {
      head.appendChild(styleEl);
    } catch (e) {}
    isReordering = false;
  }
}

function reorderAllManagedStyles(doc) {
  if (!doc || !doc.head || typeof doc.getElementById !== "function") return;
  var keys = Object.keys(managedStyles);
  for (var i = 0; i < keys.length; i++) {
    var rec = managedStyles[keys[i]];
    if (rec && !rec.nonce) {
      var el = doc.getElementById(keys[i]);
      if (el) moveStyleToHeadEnd(doc, el);
    }
  }
  var dedicated = doc.getElementById(AXO_DEDICATED_STYLE_ID);
  if (dedicated) moveStyleToHeadEnd(doc, dedicated);
}

function disconnectHeadObserver() {
  if (typeof unsubHeadObserver === "function") {
    try {
      unsubHeadObserver();
    } catch (e) {}
  }
  unsubHeadObserver = null;
  observedHead = null;
}

function ensureHeadCascadeObserver(doc) {
  if (!doc || !doc.head || typeof subscribeElement !== "function") return;
  if (unsubHeadObserver && observedHead === doc.head) return;
  disconnectHeadObserver();
  var targetDoc = doc;
  observedHead = doc.head;
  unsubHeadObserver = subscribeElement(
    doc.head,
    function (mutations) {
      if (isReordering || !mutations || !mutations.length) return;
      for (var i = 0; i < mutations.length; i++) {
        var added = mutations[i].addedNodes;
        for (var j = 0; added && j < added.length; j++) {
          var node = added[j];
          var tag = node && node.tagName ? String(node.tagName).toUpperCase() : "";
          if ((tag === "STYLE" || tag === "LINK") && !isManagedStyleElement(node)) {
            reorderAllManagedStyles(targetDoc);
            return;
          }
        }
      }
    },
    { childList: true }
  );
}

function buildBlockMarkers(id, opts) {
  return {
    prefix: (opts && opts.blockPrefix) || "/* axo-style-start:" + id + " */",
    suffix: (opts && opts.blockSuffix) || "/* axo-style-end:" + id + " */",
  };
}

function extractBlock(text, prefix, suffix) {
  var startIdx = text.indexOf(prefix);
  if (startIdx === -1) return null;
  var endIdx = text.indexOf(suffix, startIdx + prefix.length);
  if (endIdx === -1) return null;
  return { startIdx: startIdx, endIdx: endIdx + suffix.length };
}

function removeDomElementById(doc, id, skipEl) {
  if (!doc || typeof doc.getElementById !== "function") return false;
  var el = doc.getElementById(id);
  if (el && el !== skipEl) {
    if (el.parentNode && typeof el.parentNode.removeChild === "function") {
      el.parentNode.removeChild(el);
    } else {
      el.textContent = "";
    }
    return true;
  }
  return false;
}

function writeMarkedBlock(targetEl, id, cssText, opts) {
  var markers = buildBlockMarkers(id, opts);
  var currentText = String(targetEl.textContent || "");
  var blockText = markers.prefix + "\n" + cssText + "\n" + markers.suffix;
  var existing = extractBlock(currentText, markers.prefix, markers.suffix);
  if (existing) {
    if (currentText.slice(existing.startIdx, existing.endIdx) !== blockText) {
      targetEl.textContent =
        currentText.slice(0, existing.startIdx) + blockText + currentText.slice(existing.endIdx);
    }
  } else {
    targetEl.textContent = currentText ? currentText + "\n" + blockText : blockText;
  }
  return markers;
}

function getOrCreateDedicatedThemeStyle(doc, nonce) {
  var existing = typeof doc.getElementById === "function" ? doc.getElementById(AXO_DEDICATED_STYLE_ID) : null;
  if (existing) {
    applyNonceToStyle(existing, nonce);
    moveStyleToHeadEnd(doc, existing);
    return existing;
  }
  var mountTarget = doc.head || doc.documentElement;
  if (typeof doc.createElement !== "function" || !mountTarget || typeof mountTarget.appendChild !== "function") {
    return null;
  }
  var el = doc.createElement("style");
  el.id = AXO_DEDICATED_STYLE_ID;
  applyNonceToStyle(el, nonce);
  isReordering = true;
  try {
    mountTarget.appendChild(el);
  } finally {
    isReordering = false;
  }
  return el;
}

export function setStyle(id, css, docOrOpts) {
  if (!id || typeof id !== "string") return false;
  var opts = resolveOptions(docOrOpts);
  var doc = opts.doc;
  if (!doc) return false;

  var cssText = css === null || css === undefined ? "" : String(css);
  if (!cssText) {
    removeStyle(id, opts);
    return true;
  }

  var pageNonce = getPageNonce(doc);

  if (opts.preferNonceStyle) {
    if (pageNonce) {
      var dedicatedEl = getOrCreateDedicatedThemeStyle(doc, pageNonce);
      if (dedicatedEl) {
        var dedMarkers = writeMarkedBlock(dedicatedEl, id, cssText, opts);
        if (id !== AXO_DEDICATED_STYLE_ID) removeDomElementById(doc, id, dedicatedEl);
        managedStyles[id] = {
          nonce: true,
          dedicated: true,
          prefix: dedMarkers.prefix,
          suffix: dedMarkers.suffix,
        };
        ensureHeadCascadeObserver(doc);
        return true;
      }
    }
    var nonceEl = getLastNonceStyleElement(doc);
    if (nonceEl) {
      var markers = writeMarkedBlock(nonceEl, id, cssText, opts);
      removeDomElementById(doc, id, nonceEl);
      managedStyles[id] = {
        nonce: true,
        dedicated: false,
        targetEl: nonceEl,
        prefix: markers.prefix,
        suffix: markers.suffix,
      };
      return true;
    }
  }

  var styleEl = typeof doc.getElementById === "function" ? doc.getElementById(id) : null;
  if (!styleEl) {
    var mountTarget = doc.head || doc.documentElement;
    if (typeof doc.createElement !== "function" || !mountTarget || typeof mountTarget.appendChild !== "function") {
      return false;
    }
    styleEl = doc.createElement("style");
    styleEl.id = id;
    if (pageNonce) applyNonceToStyle(styleEl, pageNonce);
    isReordering = true;
    try {
      mountTarget.appendChild(styleEl);
    } finally {
      isReordering = false;
    }
  } else {
    if (pageNonce) applyNonceToStyle(styleEl, pageNonce);
    moveStyleToHeadEnd(doc, styleEl);
  }
  if (styleEl.textContent !== cssText) styleEl.textContent = cssText;
  managedStyles[id] = { nonce: false };
  ensureHeadCascadeObserver(doc);
  return true;
}

function getNonceContainer(doc, record) {
  if (record.dedicated) {
    return typeof doc.getElementById === "function" ? doc.getElementById(AXO_DEDICATED_STYLE_ID) : null;
  }
  return record.targetEl || getLastNonceStyleElement(doc);
}

export function removeStyle(id, docOrOpts) {
  if (!id || typeof id !== "string") return false;
  var opts = resolveOptions(docOrOpts);
  var doc = opts.doc;
  var removed = false;
  var record = managedStyles[id];

  if (doc && record && record.nonce) {
    var nonceContainer = getNonceContainer(doc, record);
    if (nonceContainer) {
      var text = String(nonceContainer.textContent || "");
      var existing = extractBlock(text, record.prefix, record.suffix);
      if (existing) {
        var nextText = (text.slice(0, existing.startIdx) + text.slice(existing.endIdx)).trim();
        nonceContainer.textContent = nextText;
        removed = true;
        if (record.dedicated && !nextText) removeDomElementById(doc, AXO_DEDICATED_STYLE_ID, null);
      }
    }
  }

  if (doc && removeDomElementById(doc, id, null)) removed = true;
  delete managedStyles[id];
  if (Object.keys(managedStyles).length === 0) disconnectHeadObserver();
  return removed;
}

export function hasStyle(id, docOrOpts) {
  if (!id || typeof id !== "string") return false;
  var opts = resolveOptions(docOrOpts);
  var doc = opts.doc;
  if (!doc) return false;

  var record = managedStyles[id];
  if (record && record.nonce) {
    var nonceContainer = getNonceContainer(doc, record);
    if (nonceContainer && extractBlock(String(nonceContainer.textContent || ""), record.prefix, record.suffix)) {
      return true;
    }
  }
  return !!(typeof doc.getElementById === "function" && doc.getElementById(id));
}

export function clearAllStyles(docOrOpts) {
  var keys = Object.keys(managedStyles);
  var count = 0;
  for (var i = 0; i < keys.length; i++) {
    if (removeStyle(keys[i], docOrOpts)) count += 1;
  }
  disconnectHeadObserver();
  return count;
}
