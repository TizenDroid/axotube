// Centralized runtime <style> element manager for AxoTube.
// Strictly ES5 / Chromium 38-47 safe.
//
// Features:
// - Idempotent: skips writing textContent when CSS is unchanged.
// - Safe when document or document.head is absent.
// - Supports optional CSP nonce style block mode (preferNonceStyle: true)
//   for YouTube TV pages that enforce a nonce on <style> tags.

var managedStyles = {};

function resolveDoc(docOrOpts) {
  if (docOrOpts && typeof docOrOpts === "object") {
    if (docOrOpts.doc) return docOrOpts.doc;
    if (
      typeof docOrOpts.getElementById === "function" ||
      typeof docOrOpts.createElement === "function" ||
      typeof docOrOpts.querySelector === "function"
    ) {
      return docOrOpts;
    }
  }
  return typeof document !== "undefined" ? document : null;
}

function resolveOptions(docOrOpts) {
  if (!docOrOpts || typeof docOrOpts !== "object") {
    return { doc: resolveDoc(null), preferNonceStyle: false };
  }
  if (
    typeof docOrOpts.getElementById === "function" ||
    typeof docOrOpts.createElement === "function" ||
    typeof docOrOpts.querySelector === "function"
  ) {
    return { doc: docOrOpts, preferNonceStyle: false };
  }
  return {
    doc: resolveDoc(docOrOpts),
    preferNonceStyle: !!docOrOpts.preferNonceStyle,
    blockPrefix: docOrOpts.blockPrefix || null,
    blockSuffix: docOrOpts.blockSuffix || null,
  };
}

function getNonceStyleElement(doc) {
  if (!doc || typeof doc.querySelector !== "function") return null;
  try {
    return doc.querySelector("style[nonce]");
  } catch (e) {
    return null;
  }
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
  return {
    startIdx: startIdx,
    endIdx: endIdx + suffix.length,
    body: text.slice(startIdx + prefix.length, endIdx),
  };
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

  if (opts.preferNonceStyle) {
    var nonceEl = getNonceStyleElement(doc);
    if (nonceEl) {
      var markers = buildBlockMarkers(id, opts);
      var currentText = String(nonceEl.textContent || "");
      var blockText = markers.prefix + "\n" + cssText + "\n" + markers.suffix;
      var existing = extractBlock(currentText, markers.prefix, markers.suffix);
      if (existing) {
        var existingWrapped = currentText.slice(existing.startIdx, existing.endIdx);
        if (existingWrapped !== blockText) {
          nonceEl.textContent =
            currentText.slice(0, existing.startIdx) +
            blockText +
            currentText.slice(existing.endIdx);
        }
      } else {
        nonceEl.textContent = currentText + "\n" + blockText;
      }
      if (typeof doc.getElementById === "function") {
        var staleEl = doc.getElementById(id);
        if (staleEl && staleEl !== nonceEl) {
          if (staleEl.parentNode && typeof staleEl.parentNode.removeChild === "function") {
            staleEl.parentNode.removeChild(staleEl);
          } else {
            staleEl.textContent = "";
          }
        }
      }
      managedStyles[id] = {
        nonce: true,
        prefix: markers.prefix,
        suffix: markers.suffix,
      };
      return true;
    }
  }

  var styleEl = typeof doc.getElementById === "function" ? doc.getElementById(id) : null;
  if (!styleEl) {
    if (typeof doc.createElement !== "function") return false;
    var mountTarget = doc.head || doc.documentElement;
    if (!mountTarget || typeof mountTarget.appendChild !== "function") return false;
    styleEl = doc.createElement("style");
    styleEl.id = id;
    mountTarget.appendChild(styleEl);
  }
  if (styleEl.textContent !== cssText) {
    styleEl.textContent = cssText;
  }
  managedStyles[id] = { nonce: false };
  return true;
}

export function removeStyle(id, docOrOpts) {
  if (!id || typeof id !== "string") return false;
  var opts = resolveOptions(docOrOpts);
  var doc = opts.doc;
  var removed = false;
  var record = managedStyles[id];

  if (doc && record && record.nonce) {
    var nonceEl = getNonceStyleElement(doc);
    if (nonceEl) {
      var text = String(nonceEl.textContent || "");
      var existing = extractBlock(text, record.prefix, record.suffix);
      if (existing) {
        nonceEl.textContent = text.slice(0, existing.startIdx) + text.slice(existing.endIdx);
        removed = true;
      }
    }
  }

  if (doc && typeof doc.getElementById === "function") {
    var styleEl = doc.getElementById(id);
    if (styleEl) {
      if (styleEl.parentNode && typeof styleEl.parentNode.removeChild === "function") {
        styleEl.parentNode.removeChild(styleEl);
      } else {
        styleEl.textContent = "";
      }
      removed = true;
    }
  }

  delete managedStyles[id];
  return removed;
}

export function hasStyle(id, docOrOpts) {
  if (!id || typeof id !== "string") return false;
  var opts = resolveOptions(docOrOpts);
  var doc = opts.doc;
  if (!doc) return false;

  var record = managedStyles[id];
  if (record && record.nonce) {
    var nonceEl = getNonceStyleElement(doc);
    if (nonceEl && extractBlock(String(nonceEl.textContent || ""), record.prefix, record.suffix)) {
      return true;
    }
  }

  if (typeof doc.getElementById === "function") {
    var el = doc.getElementById(id);
    if (el) return true;
  }
  return false;
}

export function clearAllStyles(docOrOpts) {
  var keys = Object.keys(managedStyles);
  var count = 0;
  for (var i = 0; i < keys.length; i++) {
    if (removeStyle(keys[i], docOrOpts)) count += 1;
  }
  return count;
}
