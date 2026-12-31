"use strict";

var SCRIPT_NONCE_RE = /<script\b[^>]*\bnonce\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>\x60]+))/i;
var VALID_NONCE_RE = /^[A-Za-z0-9+/=_-]{4,128}$/;

function extractScriptNonce(html) {
  if (!html || typeof html !== "string") return "";
  var m = SCRIPT_NONCE_RE.exec(html);
  if (!m) return "";
  var candidate = m[1] || m[2] || m[3] || "";
  return VALID_NONCE_RE.test(candidate) ? candidate : "";
}

function extractHostname(origin) {
  var match = /^https?:\/\/([^\/?#:]+)/i.exec(String(origin || ""));
  return match ? match[1] : "";
}

function hasRewritableToken(text) {
  return (
    text.indexOf("googlevideo.com") !== -1 ||
    text.indexOf("youtube.com") !== -1 ||
    text.indexOf("ytimg.com") !== -1 ||
    text.indexOf("gstatic.com") !== -1 ||
    text.indexOf("ggpht.com") !== -1 ||
    text.indexOf("googleapis.com") !== -1 ||
    text.indexOf("yt3.googleusercontent.com") !== -1 ||
    text.indexOf("clients1.google.com") !== -1 ||
    text.indexOf("youtu.be") !== -1 ||
    text.indexOf("location.href") !== -1 ||
    text.indexOf("location.toString") !== -1 ||
    text.indexOf("euri:") !== -1 ||
    text.indexOf("this.scheme") !== -1 ||
    text.indexOf("js/th/") !== -1 ||
    text.indexOf("js\\/th\\/") !== -1
  );
}

var HEAVY_CSS_HINT_RE = /backdrop-filter|box-shadow|blur\(|@media\s+print|:hover|shimmer|skeleton|pulse|glow|breathing/i;
var FOCUS_SELECTOR_RE = /focus/i;
var PRINT_MEDIA_RE = /^@media\s+print\b/i;
var HOVER_ONLY_PROTECTED_RE = /focus|active|checked|disabled|selected|zylon/i;
var HEAVY_ANIM_VALUE_RE = /\b(?:shimmer|skeleton|pulse|glow|breathing)\b/i;
var SOLID_RING_SHADOW_RE = /^(?:inset\s+)?0(?:px)?\s+0(?:px)?\s+0(?:px)?\s+/i;

var NOT_HOVER_RE = /:not\([^)]*:hover/i;

function isHoverOnlySelector(trimmedSel) {
  if (!trimmedSel || trimmedSel.indexOf(":hover") === -1) return false;
  var parts = trimmedSel.split(",");
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i].trim();
    if (!p) continue;
    if (p.indexOf(":hover") === -1 || NOT_HOVER_RE.test(p) || HOVER_ONLY_PROTECTED_RE.test(p)) {
      return false;
    }
  }
  return true;
}

// Checks whether a CSS box-shadow value is a crisp solid outline/focus ring
// (zero blur radius) so we preserve focus rings while removing blurred drop shadows.
function isSolidRingBoxShadow(val) {
  var v = String(val || "").trim();
  if (!v) return false;
  var lower = v.toLowerCase();
  if (lower === "none" || lower === "inherit" || lower === "initial" || lower === "unset") return true;
  if (lower.indexOf("var(") !== -1) return true;
  // Multiple comma-separated shadows: keep only if every layer is a solid 0-blur ring.
  var depth = 0;
  var start = 0;
  for (var i = 0; i <= v.length; i++) {
    var ch = i < v.length ? v.charAt(i) : ",";
    if (ch === "(") depth += 1;
    else if (ch === ")") depth = depth > 0 ? depth - 1 : 0;
    else if (ch === "," && depth === 0) {
      var part = v.slice(start, i).trim();
      if (!SOLID_RING_SHADOW_RE.test(part)) return false;
      start = i + 1;
    }
  }
  return true;
}

function isBlurBoundaryChar(ch) {
  return !ch || ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "," || ch === "/" || ch === ")";
}

function stripBlurTokensFromFilter(val) {
  var s = String(val || "");
  var len = s.length;
  var out = "";
  var inStr = "";
  var inComment = false;
  var parenDepth = 0;
  var removedAny = false;
  var lastKept = "";
  var i = 0;

  while (i < len) {
    var ch = s.charAt(i);
    var next = i + 1 < len ? s.charAt(i + 1) : "";
    if (inComment) {
      out += ch;
      if (ch === "*" && next === "/") {
        out += "/";
        inComment = false;
        lastKept = "/";
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (inStr) {
      out += ch;
      if (ch === "\\") {
        if (i + 1 < len) { out += next; i += 2; }
        else i += 1;
        continue;
      }
      if (ch === inStr) {
        inStr = "";
        lastKept = ch;
      }
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      out += "/*";
      inComment = true;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (parenDepth === 0 && isBlurBoundaryChar(lastKept) && s.slice(i, i + 4).toLowerCase() === "blur") {
      var j = i + 4;
      while (j < len) {
        var ws = s.charAt(j);
        if (ws !== " " && ws !== "\t" && ws !== "\n" && ws !== "\r" && ws !== "\f") break;
        j += 1;
      }
      if (j < len && s.charAt(j) === "(") {
        var depth = 1;
        var k = j + 1;
        var innerStr = "";
        var innerComment = false;
        while (k < len && depth > 0) {
          var ich = s.charAt(k);
          var inext = k + 1 < len ? s.charAt(k + 1) : "";
          if (innerComment) {
            if (ich === "*" && inext === "/") { innerComment = false; k += 2; continue; }
            k += 1;
            continue;
          }
          if (innerStr) {
            if (ich === "\\") { k += 2; continue; }
            if (ich === innerStr) innerStr = "";
            k += 1;
            continue;
          }
          if (ich === "/" && inext === "*") { innerComment = true; k += 2; continue; }
          if (ich === '"' || ich === "'") { innerStr = ich; k += 1; continue; }
          if (ich === "(") depth += 1;
          else if (ich === ")") depth -= 1;
          k += 1;
        }
        if (depth !== 0) {
          return null;
        }
        removedAny = true;
        i = k;
        continue;
      }
    }
    if (ch === "(") parenDepth += 1;
    else if (ch === ")") parenDepth = parenDepth > 0 ? parenDepth - 1 : 0;
    out += ch;
    lastKept = ch;
    i += 1;
  }

  if (!removedAny) return null;

  var norm = "";
  var nLen = out.length;
  var nStr = "";
  var nComment = false;
  var prevWasSpace = false;
  for (var n = 0; n < nLen; n++) {
    var nch = out.charAt(n);
    var nnext = n + 1 < nLen ? out.charAt(n + 1) : "";
    if (nComment) {
      norm += nch;
      if (nch === "*" && nnext === "/") {
        norm += "/";
        nComment = false;
        n += 1;
      }
      prevWasSpace = false;
      continue;
    }
    if (nStr) {
      norm += nch;
      if (nch === "\\") {
        if (n + 1 < nLen) { norm += nnext; n += 1; }
        continue;
      }
      if (nch === nStr) nStr = "";
      prevWasSpace = false;
      continue;
    }
    if (nch === "/" && nnext === "*") {
      norm += "/*";
      nComment = true;
      n += 1;
      prevWasSpace = false;
      continue;
    }
    if (nch === '"' || nch === "'") {
      norm += nch;
      nStr = nch;
      prevWasSpace = false;
      continue;
    }
    if (nch === " " || nch === "\t" || nch === "\n" || nch === "\r" || nch === "\f") {
      if (norm.length > 0 && !prevWasSpace) {
        norm += " ";
        prevWasSpace = true;
      }
      continue;
    }
    norm += nch;
    prevWasSpace = false;
  }
  norm = norm.replace(/\s+$/, "");

  var nonImportant = norm
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/!\s*important\b/gi, "")
    .trim();
  if (!nonImportant) return "";
  return norm;
}

function shouldStripCssDeclaration(prop, val, isFocusRule) {
  var p = String(prop || "").trim().toLowerCase();
  if (p === "backdrop-filter" || p === "-webkit-backdrop-filter") return true;
  if (p === "filter" || p === "-webkit-filter") {
    if (!/blur\s*\(/i.test(String(val || ""))) return false;
    return stripBlurTokensFromFilter(val) === "";
  }
  if (p === "box-shadow" || p === "-webkit-box-shadow") {
    if (isFocusRule) return false;
    return !isSolidRingBoxShadow(val);
  }
  if (p === "animation" || p === "-webkit-animation" || p === "animation-name" || p === "-webkit-animation-name") {
    return HEAVY_ANIM_VALUE_RE.test(String(val || ""));
  }
  return false;
}

function rewriteCssDeclaration(prop, rawVal, isFocusRule) {
  var p = String(prop || "").trim().toLowerCase();
  var valStr = String(rawVal || "");
  if (p === "filter" || p === "-webkit-filter") {
    if (/blur\s*\(/i.test(valStr)) {
      var stripped = stripBlurTokensFromFilter(valStr);
      if (stripped === null) return { drop: false, replacementVal: null };
      if (stripped === "") return { drop: true, replacementVal: null };
      return { drop: false, replacementVal: stripped };
    }
    return { drop: false, replacementVal: null };
  }
  var cleanVal = valStr.replace(/\/\*[\s\S]*?\*\//g, "").trim();
  return {
    drop: shouldStripCssDeclaration(prop, cleanVal, isFocusRule),
    replacementVal: null
  };
}

function filterCssBlockBody(body, isFocusRule) {
  if (!body || !HEAVY_CSS_HINT_RE.test(body)) return { text: body, changed: false };
  var len = body.length;
  var out = "";
  var segStart = 0;
  var changed = false;
  var inStr = "";
  var inComment = false;
  var parenDepth = 0;
  var i = 0;

  while (i < len) {
    var ch = body.charAt(i);
    var next = i + 1 < len ? body.charAt(i + 1) : "";
    if (inComment) {
      if (ch === "*" && next === "/") { inComment = false; i += 2; continue; }
      i += 1;
      continue;
    }
    if (inStr) {
      if (ch === "\\") { i += 2; continue; }
      if (ch === inStr) inStr = "";
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") { inComment = true; i += 2; continue; }
    if (ch === '"' || ch === "'") { inStr = ch; i += 1; continue; }
    if (ch === "(") { parenDepth += 1; i += 1; continue; }
    if (ch === ")") { parenDepth = parenDepth > 0 ? parenDepth - 1 : 0; i += 1; continue; }
    if (ch === ";" && parenDepth === 0) {
      var decl = body.slice(segStart, i);
      var colonIdx = decl.indexOf(":");
      if (colonIdx !== -1) {
        var propRaw = decl.slice(0, colonIdx);
        var valRaw = decl.slice(colonIdx + 1);
        var prop = propRaw.replace(/\/\*[\s\S]*?\*\//g, "").trim();
        var res = rewriteCssDeclaration(prop, valRaw, isFocusRule);
        if (res.drop) {
          changed = true;
          segStart = i + 1;
          i += 1;
          continue;
        }
        if (res.replacementVal !== null) {
          changed = true;
          out += propRaw + ": " + res.replacementVal + ";";
          segStart = i + 1;
          i += 1;
          continue;
        }
      }
      out += decl + ";";
      segStart = i + 1;
      i += 1;
      continue;
    }
    i += 1;
  }

  var tail = body.slice(segStart);
  if (tail) {
    var tColon = tail.indexOf(":");
    if (tColon !== -1) {
      var tPropRaw = tail.slice(0, tColon);
      var tValRaw = tail.slice(tColon + 1);
      var tProp = tPropRaw.replace(/\/\*[\s\S]*?\*\//g, "").trim();
      var tRes = rewriteCssDeclaration(tProp, tValRaw, isFocusRule);
      if (tRes.drop) {
        changed = true;
      } else if (tRes.replacementVal !== null) {
        changed = true;
        out += tPropRaw + ": " + tRes.replacementVal;
      } else {
        out += tail;
      }
    } else {
      out += tail;
    }
  }
  return { text: changed ? out : body, changed: changed };
}

function countBracesBalanced(css) {
  var len = css.length;
  var depth = 0;
  var inStr = "";
  var inComment = false;
  for (var i = 0; i < len; i++) {
    var ch = css.charAt(i);
    var next = i + 1 < len ? css.charAt(i + 1) : "";
    if (inComment) {
      if (ch === "*" && next === "/") { inComment = false; i += 1; }
      continue;
    }
    if (inStr) {
      if (ch === "\\") { i += 1; continue; }
      if (ch === inStr) inStr = "";
      continue;
    }
    if (ch === "/" && next === "*") { inComment = true; i += 1; continue; }
    if (ch === '"' || ch === "'") { inStr = ch; continue; }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0 && !inStr && !inComment;
}

function stripExpensiveCssDeclarations(css) {
  if (!css || typeof css !== "string") return css;
  if (
    css.indexOf("backdrop-filter") === -1 &&
    css.indexOf("box-shadow") === -1 &&
    css.indexOf("blur(") === -1 &&
    !HEAVY_CSS_HINT_RE.test(css)
  ) {
    return css;
  }
  try {
    var len = css.length;
    var out = "";
    var selectorStack = [];
    var bufStart = 0;
    var changed = false;
    var inStr = "";
    var inComment = false;
    var i = 0;

    while (i < len) {
      var ch = css.charAt(i);
      var next = i + 1 < len ? css.charAt(i + 1) : "";
      if (inComment) {
        if (ch === "*" && next === "/") { inComment = false; i += 2; continue; }
        i += 1;
        continue;
      }
      if (inStr) {
        if (ch === "\\") { i += 2; continue; }
        if (ch === inStr) inStr = "";
        i += 1;
        continue;
      }
      if (ch === "/" && next === "*") { inComment = true; i += 2; continue; }
      if (ch === '"' || ch === "'") { inStr = ch; i += 1; continue; }
      if (ch === "{") {
        var header = css.slice(bufStart, i);
        selectorStack.push({ header: header, outStart: out.length });
        out += header + "{";
        bufStart = i + 1;
        i += 1;
        continue;
      }
      if (ch === "}") {
        if (selectorStack.length === 0) return css;
        var blockContent = css.slice(bufStart, i);
        var entry = selectorStack.pop();
        var trimmedSel = entry.header.trim();
        var isAtRule = trimmedSel.charAt(0) === "@";
        if (isAtRule && PRINT_MEDIA_RE.test(trimmedSel)) {
          out = out.slice(0, entry.outStart);
          changed = true;
        } else if (!isAtRule && blockContent.indexOf("{") === -1) {
          if (isHoverOnlySelector(trimmedSel)) {
            out = out.slice(0, entry.outStart);
            changed = true;
          } else {
            var isFocus = FOCUS_SELECTOR_RE.test(trimmedSel);
            var filtered = filterCssBlockBody(blockContent, isFocus);
            if (filtered.changed) changed = true;
            out += filtered.text + "}";
          }
        } else {
          out += blockContent + "}";
        }
        bufStart = i + 1;
        i += 1;
        continue;
      }
      i += 1;
    }

    if (selectorStack.length !== 0 || inStr || inComment) return css;
    if (!changed) return css;
    out += css.slice(bufStart);
    return countBracesBalanced(out) ? out : css;
  } catch (e) {
    return css;
  }
}

function rewriteHtmlInlineStyles(html) {
  if (!html || typeof html !== "string") return html;
  if (html.indexOf("<style") === -1 || !HEAVY_CSS_HINT_RE.test(html)) return html;
  return html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, function (match, open, body, close) {
    var stripped = stripExpensiveCssDeclarations(body);
    return stripped === body ? match : open + stripped + close;
  });
}

var TELEMETRY_SINK_RE =
  /(?:ytcsi\.(?:tick|setSpan|info|infoGel|report)|\.(?:logInteraction|logGelEvent|logKeypress|logInteractionEvent|logCsi|logClientEvent|logClick|logImpression|logVisibility|sendLogEvent|sendGelEvent|sendCsi|reportLatency|reportCsi|flushLogs|flushGelEvents|scheduleLogFlush|recordKeypressLatency))\s*=\s*function\s*(?:[A-Za-z_$][\w$]*)?\s*\([^)]*\)\s*\{/g;
var TELEMETRY_HINT_RE =
  /ytcsi\.|logInteraction|logGelEvent|logKeypress|logCsi|logClientEvent|logClick|logImpression|logVisibility|sendLogEvent|sendGelEvent|sendCsi|reportLatency|reportCsi|flushLogs|flushGelEvents|scheduleLogFlush|recordKeypressLatency/;

// Regex-literal-aware balanced brace scanner. Conservatively returns -1 on
// template literals or ambiguous division/regex boundaries so a telemetry sink
// replacement can never corrupt a surrounding JS bundle.
function isRegexStartPrevChar(ch) {
  return (
    !ch ||
    ch === "(" || ch === "[" || ch === "{" || ch === "," || ch === ";" ||
    ch === "=" || ch === ":" || ch === "?" || ch === "!" || ch === "&" ||
    ch === "|" || ch === "^" || ch === "~" || ch === "+" || ch === "-" ||
    ch === "*" || ch === "%" || ch === "<" || ch === ">"
  );
}

var REGEX_KEYWORD_RE = /(?:^|[^A-Za-z0-9_$])(?:return|throw|case|in|instanceof|typeof|void|delete|new|do|else|yield)$/;

function findMatchingBraceEnd(src, openIdx) {
  var len = src.length;
  var depth = 0;
  var inStr = "";
  var inLineComment = false;
  var inBlockComment = false;
  var inRegex = false;
  var inRegexClass = false;
  var lastNonWs = "";
  var lastIdentEnd = -1;
  for (var i = openIdx; i < len; i++) {
    var ch = src.charAt(i);
    var next = i + 1 < len ? src.charAt(i + 1) : "";
    if (inLineComment) {
      if (ch === "\n" || ch === "\r") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") { inBlockComment = false; i += 1; }
      continue;
    }
    if (inRegex) {
      if (ch === "\\") { i += 1; continue; }
      if (ch === "[") { inRegexClass = true; continue; }
      if (ch === "]") { inRegexClass = false; continue; }
      if (ch === "\n" || ch === "\r") return -1;
      if (ch === "/" && !inRegexClass) {
        inRegex = false;
        lastNonWs = "/";
        lastIdentEnd = -1;
      }
      continue;
    }
    if (inStr) {
      if (ch === "\\") { i += 1; continue; }
      if (ch === inStr) {
        inStr = "";
        lastNonWs = ch;
        lastIdentEnd = -1;
      }
      continue;
    }
    if (ch === "/" && next === "/") { inLineComment = true; i += 1; continue; }
    if (ch === "/" && next === "*") { inBlockComment = true; i += 1; continue; }
    if (ch === "`") return -1;
    if (ch === '"' || ch === "'") { inStr = ch; continue; }
    if (ch === "/") {
      var prevSlice = src.slice(Math.max(0, i - 20), i).replace(/\s+$/, "");
      var dotBeforeKeyword = /\.\s*(?:return|throw|case|in|instanceof|typeof|void|delete|new|else|do|yield|await)$/.test(prevSlice);
      var prevIsKeyword =
        !dotBeforeKeyword &&
        lastNonWs &&
        /[A-Za-z0-9_$]/.test(lastNonWs) &&
        REGEX_KEYWORD_RE.test(prevSlice);
      if (isRegexStartPrevChar(lastNonWs) || prevIsKeyword) {
        inRegex = true;
        inRegexClass = false;
        continue;
      }
      // Ambiguous "/" (division vs regex): bail safely instead of risking corruption.
      return -1;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    if (ch !== " " && ch !== "\t" && ch !== "\n" && ch !== "\r") {
      lastNonWs = ch;
      lastIdentEnd = /[A-Za-z0-9_$]/.test(ch) ? i : -1;
    }
  }
  return -1;
}

function isYoutubeJsBundleUrl(urlStr) {
  var s = String(urlStr || "").toLowerCase();
  if (!s) return false;
  if (s.indexOf("/axotube/") !== -1) return false;
  return (
    s.indexOf("/s/_/kabuki/") !== -1 ||
    s.indexOf("/s/tv/") !== -1 ||
    s.indexOf("/s/player/") !== -1 ||
    s.indexOf("/yts/jsbin/") !== -1 ||
    s.indexOf("tv-player") !== -1
  );
}

// Advances a lexical scanner state from `state.pos` up to `targetIdx`, tracking
// strings, comments, and regex literals so callers never match inside literals
// and run in O(N) total time across all matches.
function advanceLexState(src, state, targetIdx) {
  var len = src.length;
  var limit = targetIdx < len ? targetIdx : len;
  var i;
  for (i = state.pos; i < limit; i++) {
    var ch = src.charAt(i);
    var next = i + 1 < len ? src.charAt(i + 1) : "";
    if (state.inLine) {
      if (ch === "\n") state.inLine = false;
      continue;
    }
    if (state.inBlock) {
      if (ch === "*" && next === "/") { state.inBlock = false; i += 1; }
      continue;
    }
    if (state.inStr) {
      if (ch === "\\") { i += 1; continue; }
      if (ch === state.inStr) {
        state.inStr = "";
        state.lastNonWs = ch;
      }
      continue;
    }
    if (state.inRegex) {
      if (ch === "\\") { i += 1; continue; }
      if (ch === "[") { state.inRegexClass = true; continue; }
      if (ch === "]") { state.inRegexClass = false; continue; }
      if (ch === "/" && !state.inRegexClass) {
        state.inRegex = false;
        state.lastNonWs = "/";
      }
      continue;
    }
    if (ch === "/" && next === "/") { state.inLine = true; i += 1; continue; }
    if (ch === "/" && next === "*") { state.inBlock = true; i += 1; continue; }
    if (ch === '"' || ch === "'" || ch === "`") { state.inStr = ch; continue; }
    if (ch === "/") {
      var prevSlice = src.slice(Math.max(0, i - 20), i).replace(/\s+$/, "");
      var dotBeforeKeyword = /\.\s*(?:return|throw|case|in|instanceof|typeof|void|delete|new|else|do|yield|await)$/.test(prevSlice);
      var prevIsKeyword =
        !dotBeforeKeyword &&
        state.lastNonWs &&
        /[A-Za-z0-9_$]/.test(state.lastNonWs) &&
        REGEX_KEYWORD_RE.test(prevSlice);
      if (isRegexStartPrevChar(state.lastNonWs) || prevIsKeyword) {
        state.inRegex = true;
        state.inRegexClass = false;
        continue;
      }
    }
    if (ch !== " " && ch !== "\t" && ch !== "\n" && ch !== "\r") {
      state.lastNonWs = ch;
    }
  }
  state.pos = i;
  return !!(state.inStr || state.inLine || state.inBlock || state.inRegex);
}

// Resiliently neutralizes unambiguous YouTube JS telemetry/logging method bodies
// (balanced-brace replacement -> `{}`). Never touches ytcsi.now, sendBeacon,
// playback/watchtime/atr/ptracking, BotGuard/attestation, or api/lounge.
function neutralizeJsTelemetrySinks(jsText) {
  if (!jsText || typeof jsText !== "string") return jsText;
  if (!TELEMETRY_HINT_RE.test(jsText)) return jsText;
  try {
    TELEMETRY_SINK_RE.lastIndex = 0;
    var lex = {
      pos: 0,
      inStr: "",
      inLine: false,
      inBlock: false,
      inRegex: false,
      inRegexClass: false,
      lastNonWs: ""
    };
    var m;
    var out = "";
    var pos = 0;
    var changed = false;
    while ((m = TELEMETRY_SINK_RE.exec(jsText)) !== null) {
      var openBraceIdx = m.index + m[0].length - 1;
      if (advanceLexState(jsText, lex, m.index)) continue;
      var closeEnd = findMatchingBraceEnd(jsText, openBraceIdx);
      if (closeEnd <= openBraceIdx) continue;
      var inner = jsText.slice(openBraceIdx + 1, closeEnd - 1);
      // Safety guard: never strip a method that touches playback/watch-history/attestation/lounge.
      if (/playback|watchtime|ptracking|generate_it|attestation|api\/lounge|\/stats\/atr/i.test(inner)) {
        continue;
      }
      if (inner.length > 0) {
        out += jsText.slice(pos, openBraceIdx + 1) + "}";
        pos = closeEnd;
        changed = true;
      }
      lex.pos = closeEnd;
      lex.lastNonWs = "}";
      TELEMETRY_SINK_RE.lastIndex = closeEnd;
    }
    if (!changed) return jsText;
    return out + jsText.slice(pos);
  } catch (e) {
    return jsText;
  }
}

function rewriteTrustedText(text, portOrOpts, contentTypeArg) {
  if (!text || typeof text !== "string") return text;

  var isObj = portOrOpts && typeof portOrOpts === "object";
  var isContentTypeSecond = typeof portOrOpts === "string";
  var contentType = "";
  if (typeof contentTypeArg === "string") {
    contentType = contentTypeArg;
  } else if (isContentTypeSecond) {
    contentType = portOrOpts;
  } else if (isObj && typeof portOrOpts.contentType === "string") {
    contentType = portOrOpts.contentType;
  }
  var ct = String(contentType || "").toLowerCase();
  var isJson = ct.indexOf("application/json") !== -1 || ct.indexOf("+json") !== -1;
  var isCss = ct.indexOf("text/css") !== -1;
  var isJs = !isJson && !isCss && (ct.indexOf("javascript") !== -1 || ct.indexOf("ecmascript") !== -1);
  var stripHeavyCss = !(isObj && portOrOpts.stripHeavyCss === false);
  var stripTelemetry = !(isObj && portOrOpts.stripTelemetry === false);
  var targetUrl = isObj && typeof portOrOpts.url === "string" ? portOrOpts.url : "";

  if (isCss && stripHeavyCss) {
    text = stripExpensiveCssDeclarations(text);
  }
  if (isJs && stripTelemetry && (!targetUrl || isYoutubeJsBundleUrl(targetUrl))) {
    text = neutralizeJsTelemetrySinks(text);
  }
  if (!hasRewritableToken(text)) return text;

  var targetPort =
    (isObj ? portOrOpts.port : (typeof portOrOpts === "number" ? portOrOpts : 8081)) || 8081;
  var origin =
    isObj && typeof portOrOpts.origin === "string" && portOrOpts.origin
      ? portOrOpts.origin.replace(/\/+$/, "")
      : "http://localhost:" + targetPort;
  var isHttps =
    isObj && typeof portOrOpts.isHttps === "boolean"
      ? portOrOpts.isHttps
      : /^https:\/\//i.test(origin);

  var isJson = ct.indexOf("application/json") !== -1 || ct.indexOf("+json") !== -1;
  var isCss = ct.indexOf("text/css") !== -1;
  var runJsRules = !isJson && !isCss;
  var runNonCssApiRules = !isCss;

  var origText = text;
  var proxyPrefix = origin + "/cors-bypass/";
  var escapedOrigin = origin.replace(/\//g, "\\/");
  var escapedProxyPrefix = escapedOrigin + "\\/cors-bypass\\/";
  var originHost = extractHostname(origin);

  if (text.indexOf("googlevideo.com") !== -1) {
    text = text.replace(/https:\/\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g, proxyPrefix + "https://$1.googlevideo.com");
    if (runNonCssApiRules) {
      text = text.replace(
        /https:\\\/\\\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g,
        escapedProxyPrefix + "https:\\/\\/$1.googlevideo.com"
      );
      text = text.replace(/"\/\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g, '"' + proxyPrefix + "https://$1.googlevideo.com");
    }
  }

  if (text.indexOf("gstatic.com") !== -1) {
    text = text.replace(/https:\/\/www\.gstatic\.com/g, proxyPrefix + "https://www.gstatic.com");
    text = text.replace(/http:\/\/www\.gstatic\.com/g, proxyPrefix + "https://www.gstatic.com");
    text = text.replace(/"\/\/www\.gstatic\.com/g, '"' + proxyPrefix + "https://www.gstatic.com");
    text = text.replace(/\(\/\/www\.gstatic\.com/g, "(" + proxyPrefix + "https://www.gstatic.com");
  }

  if (runNonCssApiRules && text.indexOf("youtube.com") !== -1) {
    // TV lounge pairing calls www.youtube.com/api/lounge from the page origin
    // (localhost or proxy origin), which YouTube does not allow. Route those through cors-bypass.
    if (text.indexOf("api/lounge") !== -1) {
      text = text.replace(/(^|[^\/.:A-Za-z0-9])(?:https?:)?\/\/www\.youtube\.com\/api\/lounge/g, function (match, before) {
        return before + proxyPrefix + "https://www.youtube.com/api/lounge";
      });
    }
    if (text.indexOf("api\\/lounge") !== -1) {
      text = text.replace(
        /https?:\\\/\\\/www\.youtube\.com\\\/api\\\/lounge/g,
        escapedProxyPrefix + "https:\\/\\/www.youtube.com\\/api\\/lounge"
      );
    }
    if (text.indexOf("suggestqueries-clients6.youtube.com") !== -1) {
      text = text.replace(
        /https:\/\/suggestqueries-clients6\.youtube\.com/g,
        proxyPrefix + "https://suggestqueries-clients6.youtube.com"
      );
      text = text.replace(
        /http:\/\/suggestqueries-clients6\.youtube\.com/g,
        proxyPrefix + "https://suggestqueries-clients6.youtube.com"
      );
      text = text.replace(
        /https:\\\/\\\/suggestqueries-clients6\.youtube\.com/g,
        escapedProxyPrefix + "https:\\/\\/suggestqueries-clients6.youtube.com"
      );
      text = text.replace(
        /"\/\/suggestqueries-clients6\.youtube\.com/g,
        '"' + proxyPrefix + "https://suggestqueries-clients6.youtube.com"
      );
    }
  }

  if (text.indexOf("yt3.ggpht.com") !== -1) {
    text = text.replace(/https:\/\/yt3\.ggpht\.com/g, proxyPrefix + "https://yt3.ggpht.com");
  }

  if (runNonCssApiRules && text.indexOf("clients1.google.com") !== -1) {
    text = text.replace(/https:\/\/clients1\.google\.com/g, proxyPrefix + "https://clients1.google.com");
    text = text.replace(/http:\/\/clients1\.google\.com/g, proxyPrefix + "https://clients1.google.com");
    text = text.replace(/"\/\/clients1\.google\.com/g, '"' + proxyPrefix + "https://clients1.google.com");
  }

  if (runJsRules) {
    if (originHost && originHost !== "localhost" && text.indexOf("http://local") !== -1) {
      text = text.replace(/http:\/\/local(?![A-Za-z0-9_])/g, (isHttps ? "https://" : "http://") + originHost);
    }
    if (text.indexOf('Set(["www.youtube.com","accounts.google.com"]);') !== -1) {
      var extraHosts = '"localhost"';
      if (originHost && originHost !== "localhost") {
        extraHosts += ', "' + originHost.replace(/"/g, "") + '"';
      }
      text = text.replace(
        'Set(["www.youtube.com","accounts.google.com"]);',
        'Set(["www.youtube.com", "accounts.google.com", ' + extraHosts + "]);"
      );
    }
    if (text.indexOf("location.toString") !== -1) {
      text = text.replace(
        /:document\.location\.toString\(\)/g,
        ':document.location.toString().replace("' + origin + '", "https://www.youtube.com")'
      );
    }
    // Only rewrite a value that cannot span an argument list: no commas, parens or
    // braces, or a plain name() call.
    if (text.indexOf("euri:") !== -1) {
      text = text.replace(
        /euri:(?:[^,(){}]+|[\w$.]+\(\)),/g,
        'euri:document.location.toString().replace("' + origin + '", "https://www.youtube.com"),'
      );
    }
  }

  // Watch-history & playback stats endpoints on s.youtube.com (plain, escaped \/, and protocol-relative).
  if (runNonCssApiRules && text.indexOf("s.youtube.com") !== -1) {
    text = text.replace(/https:\/\/s\.youtube\.com/g, proxyPrefix + "https://s.youtube.com");
    text = text.replace(
      /https:\\\/\\\/s\.youtube\.com/g,
      escapedProxyPrefix + "https:\\/\\/s.youtube.com"
    );
    text = text.replace(/"\/\/s\.youtube\.com/g, '"' + proxyPrefix + "https://s.youtube.com");
  }

  // Bare hostname only: skip one already preceded by a URL character (no lookbehind for Node 4).
  if (runNonCssApiRules && text.indexOf("redirector.googlevideo.com") !== -1) {
    text = text.replace(/(^|[^\/.A-Za-z0-9])redirector\.googlevideo\.com/g, function (match, before) {
      return before + proxyPrefix + "https://redirector.googlevideo.com";
    });
  }

  if (runJsRules && !isHttps && text.indexOf("this.scheme") !== -1) {
    var hasBotGuardPath =
      text.indexOf("www.google.com/js/th") !== -1 ||
      text.indexOf("www.google.com\\/js\\/th") !== -1 ||
      text.indexOf("/js/th/") !== -1;
    if (!hasBotGuardPath) {
      text = text.replace(
        /this\.scheme="https"/,
        'this.scheme=(typeof location!=="undefined"&&location.protocol==="https:"?"https":"http")'
      );
    }
  }

  if (runNonCssApiRules && (text.indexOf("js/th/") !== -1 || text.indexOf("js\\/th\\/") !== -1)) {
    text = text.replace(/http:\/\/www\.google\.com\/js\/th\//g, "https://www.google.com/js/th/");
    text = text.replace(/http:\\\/\\\/www\.google\.com\\\/js\\\/th\\\//g, "https:\\/\\/www.google.com\\/js\\/th\\/");
    text = text.replace(/"\/\/www\.google\.com\/js\/th\//g, '"https://www.google.com/js/th/');
    text = text.replace(/'\/\/www\.google\.com\/js\/th\//g, "'https://www.google.com/js/th/");
    text = text.replace(/"\\\/\\\/www\.google\.com\\\/js\\\/th\\\//g, '"https:\\/\\/www.google.com\\/js\\/th\\/');
    text = text.replace(/'\\\/\\\/www\.google\.com\\\/js\\\/th\\\//g, "'https:\\/\\/www.google.com\\/js\\/th\\/");
  }

  if (runNonCssApiRules && text.indexOf("googleapis.com") !== -1) {
    if (text.indexOf("jnn-pa.googleapis.com") !== -1) {
      text = text.replace(/https:\/\/jnn-pa\.googleapis\.com/g, function (match, offset, str) {
        if (offset >= 13 && str.slice(offset - 13, offset) === "/cors-bypass/") return match;
        return proxyPrefix + "https://jnn-pa.googleapis.com";
      });
      text = text.replace(/http:\/\/jnn-pa\.googleapis\.com/g, function (match, offset, str) {
        if (offset >= 13 && str.slice(offset - 13, offset) === "/cors-bypass/") return match;
        return proxyPrefix + "https://jnn-pa.googleapis.com";
      });
      text = text.replace(/https:\\\/\\\/jnn-pa\.googleapis\.com/g, function (match, offset, str) {
        if (offset >= 15 && str.slice(offset - 15, offset) === "\\/cors-bypass\\/") return match;
        return escapedProxyPrefix + "https:\\/\\/jnn-pa.googleapis.com";
      });
      text = text.replace(/"\/\/jnn-pa\.googleapis\.com/g, '"' + proxyPrefix + "https://jnn-pa.googleapis.com");
      text = text.replace(/'\/\/jnn-pa\.googleapis\.com/g, "'" + proxyPrefix + "https://jnn-pa.googleapis.com");
    }
    if (text.indexOf("youtubetoken-pa.googleapis.com") !== -1) {
      text = text.replace(
        /https:\/\/youtubetoken-pa\.googleapis\.com/g,
        proxyPrefix + "https://youtubetoken-pa.googleapis.com"
      );
      text = text.replace(
        /https:\\\/\\\/youtubetoken-pa\.googleapis\.com/g,
        escapedProxyPrefix + "https:\\/\\/youtubetoken-pa.googleapis.com"
      );
      text = text.replace(
        /"\/\/youtubetoken-pa\.googleapis\.com/g,
        '"' + proxyPrefix + "https://youtubetoken-pa.googleapis.com"
      );
    }
    if (text.indexOf("oauthdelegation-pa.googleapis.com") !== -1) {
      text = text.replace(
        /https:\/\/oauthdelegation-pa\.googleapis\.com/g,
        proxyPrefix + "https://oauthdelegation-pa.googleapis.com"
      );
      text = text.replace(
        /https:\\\/\\\/oauthdelegation-pa\.googleapis\.com/g,
        escapedProxyPrefix + "https:\\/\\/oauthdelegation-pa.googleapis.com"
      );
      text = text.replace(
        /"\/\/oauthdelegation-pa\.googleapis\.com/g,
        '"' + proxyPrefix + "https://oauthdelegation-pa.googleapis.com"
      );
    }
    if (text.indexOf("youtubei-att.googleapis.com") !== -1) {
      text = text.replace(
        /https:\/\/youtubei-att\.googleapis\.com/g,
        proxyPrefix + "https://youtubei-att.googleapis.com"
      );
      text = text.replace(
        /https:\\\/\\\/youtubei-att\.googleapis\.com/g,
        escapedProxyPrefix + "https:\\/\\/youtubei-att.googleapis.com"
      );
      text = text.replace(
        /"\/\/youtubei-att\.googleapis\.com/g,
        '"' + proxyPrefix + "https://youtubei-att.googleapis.com"
      );
    }
    if (text.indexOf("youtubei.googleapis.com") !== -1) {
      text = text.replace(
        /https:\/\/youtubei\.googleapis\.com/g,
        proxyPrefix + "https://youtubei.googleapis.com"
      );
      text = text.replace(
        /https:\\\/\\\/youtubei\.googleapis\.com/g,
        escapedProxyPrefix + "https:\\/\\/youtubei.googleapis.com"
      );
      text = text.replace(
        /"\/\/youtubei\.googleapis\.com/g,
        '"' + proxyPrefix + "https://youtubei.googleapis.com"
      );
    }
  }

  if (text.indexOf("yt3.googleusercontent.com") !== -1) {
    text = text.replace(/https:\/\/yt3\.googleusercontent\.com/g, proxyPrefix + "https://yt3.googleusercontent.com");
    text = text.replace(/"\/\/yt3\.googleusercontent\.com/g, '"' + proxyPrefix + "https://yt3.googleusercontent.com");
  }

  if (runJsRules && text.indexOf("location.href") !== -1) {
    text = text.replace(
      /=window\.location\.href;/g,
      '=window.location.href.replace("' + origin + '", "https://www.youtube.com");'
    );
    text = text.replace(
      /=document\.location\.href/g,
      '=document.location.href.replace("' + origin + '", "https://www.youtube.com")'
    );
  }

  // Collapse any stacked cors-bypass prefixes so rewriting is idempotent.
  if (text !== origText) {
    var doubled = proxyPrefix + proxyPrefix;
    while (text.indexOf(doubled) !== -1) text = text.split(doubled).join(proxyPrefix);

    var escapedDoubled = escapedProxyPrefix + escapedProxyPrefix;
    while (text.indexOf(escapedDoubled) !== -1) text = text.split(escapedDoubled).join(escapedProxyPrefix);
  }

  return text;
}

function injectPageBundles(text, options) {
  var opts = options || {};
  var selectedBundle = opts.selectedBundle || "userScript.js";
  var safeModeFlag = opts.safeMode ? "window.__AXOTUBE_SAFE_MODE__=true;" : "";
  var serviceUrlSnippet =
    typeof opts.serviceUrl === "string" && opts.serviceUrl
      ? 'window.__axotubeServiceUrl=' + JSON.stringify(opts.serviceUrl) + ";"
      : 'if(typeof location!=="undefined"){if(location.hostname==="localhost"||location.hostname==="127.0.0.1"){window.__axotubeServiceUrl="http://127.0.0.1:8090";}else if(/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(location.hostname)){window.__axotubeServiceUrl="http://"+location.hostname+":8090";}}';
  var proxyOriginSnippet =
    'if(typeof location!=="undefined"&&location.origin){window.__axotubeProxyOrigin=location.origin;}';

  var nonce = extractScriptNonce(text);
  var nonceAttr = nonce ? ' nonce="' + nonce + '"' : "";

  var earlyTag =
    "<script" + nonceAttr + ">" +
    proxyOriginSnippet +
    serviceUrlSnippet +
    safeModeFlag +
    "</script>" +
    "<script" + nonceAttr + ' src="/axotube/early.js"></script>';

  var out = /<head(\s[^>]*)?>/i.test(text)
    ? text.replace(/<head(\s[^>]*)?>/i, function (m) { return m + earlyTag; })
    : earlyTag + text;

  var bundleTag = "<script" + nonceAttr + ' src="/axotube/' + selectedBundle + '"></script>';
  if (/<\/body>/i.test(out)) {
    out = out.replace(/<\/body>/i, function (m) { return bundleTag + m; });
  } else if (/<\/html>/i.test(out)) {
    out = out.replace(/<\/html>/i, function (m) { return bundleTag + m; });
  } else {
    out += bundleTag;
  }
  return out;
}


var PREBOOT_AD_RENDERER_KEYS = {
  adSlotRenderer: true,
  promotedSparklesWebRenderer: true,
  displayAdRenderer: true,
  compactPromotedVideoRenderer: true,
  brandVideoSingletonRenderer: true,
  inFeedAdLayoutRenderer: true,
  promotedVideoRenderer: true,
  adPlacementRenderer: true,
  videoMastheadAdRenderer: true
};

function isAdItemObject(node) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return false;
  var keys = Object.keys(node);
  for (var i = 0; i < keys.length; i++) {
    if (PREBOOT_AD_RENDERER_KEYS[keys[i]]) return true;
  }
  if (node.richItemRenderer && node.richItemRenderer.content && isAdItemObject(node.richItemRenderer.content)) {
    return true;
  }
  if (node.itemSectionRenderer && Array.isArray(node.itemSectionRenderer.contents) && node.itemSectionRenderer.contents.length > 0) {
    var allAds = true;
    for (var j = 0; j < node.itemSectionRenderer.contents.length; j++) {
      if (!isAdItemObject(node.itemSectionRenderer.contents[j])) {
        allAds = false;
        break;
      }
    }
    if (allAds) return true;
  }
  return false;
}

function stripHomeFeedAdsFromObject(root) {
  var removed = 0;

  function walk(node, depth) {
    if (!node || typeof node !== "object" || depth > 24) return;
    if (Array.isArray(node)) {
      for (var i = node.length - 1; i >= 0; i--) {
        if (isAdItemObject(node[i])) {
          node.splice(i, 1);
          removed += 1;
        } else {
          walk(node[i], depth + 1);
        }
      }
      return;
    }
    var keys = Object.keys(node);
    for (var k = 0; k < keys.length; k++) {
      var key = keys[k];
      if (PREBOOT_AD_RENDERER_KEYS[key]) {
        delete node[key];
        removed += 1;
        continue;
      }
      if (key === "masthead" && node[key] && typeof node[key] === "object") {
        if (isAdItemObject(node[key]) || node[key].videoMastheadAdRenderer || node[key].adSlotRenderer || node[key].brandVideoSingletonRenderer) {
          delete node[key];
          removed += 1;
          continue;
        }
      }
      walk(node[key], depth + 1);
    }
  }

  walk(root, 0);
  return removed;
}

function findBalancedJsonEnd(str, startIdx) {
  var len = str.length;
  if (startIdx < 0 || startIdx >= len || str.charAt(startIdx) !== "{") return -1;
  var depth = 0;
  var inStr = false;
  var esc = false;
  for (var i = startIdx; i < len; i++) {
    var ch = str.charAt(i);
    if (inStr) {
      if (esc) {
        esc = false;
      } else if (ch === "\\") {
        esc = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function hasAnyAdToken(text) {
  return (
    text.indexOf("adSlotRenderer") !== -1 ||
    text.indexOf("promotedSparklesWebRenderer") !== -1 ||
    text.indexOf("displayAdRenderer") !== -1 ||
    text.indexOf("compactPromotedVideoRenderer") !== -1 ||
    text.indexOf("brandVideoSingletonRenderer") !== -1 ||
    text.indexOf("inFeedAdLayoutRenderer") !== -1 ||
    text.indexOf("promotedVideoRenderer") !== -1 ||
    text.indexOf("adPlacementRenderer") !== -1 ||
    text.indexOf("videoMastheadAdRenderer") !== -1 ||
    text.indexOf('"masthead"') !== -1
  );
}

function filterPreBootHomeAdsJson(text) {
  if (!text || typeof text !== "string" || !hasAnyAdToken(text)) return text;
  try {
    var parsed = JSON.parse(text);
    var removed = stripHomeFeedAdsFromObject(parsed);
    if (removed > 0) return JSON.stringify(parsed);
  } catch (e) {}
  return text;
}

function escapeJsonForHtmlScript(jsonStr) {
  return String(jsonStr || "")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function findJsStringEnd(str, quoteIdx) {
  var quote = str.charAt(quoteIdx);
  var len = str.length;
  var esc = false;
  for (var i = quoteIdx + 1; i < len; i++) {
    var ch = str.charAt(i);
    if (esc) {
      esc = false;
      continue;
    }
    if (ch === "\\") {
      esc = true;
      continue;
    }
    if (ch === quote) return i;
  }
  return -1;
}

function decodeJsStringLiteral(inner, quote) {
  var out = "";
  var len = inner.length;
  for (var i = 0; i < len; i++) {
    var ch = inner.charAt(i);
    if (ch !== "\\" || i + 1 >= len) {
      out += ch;
      continue;
    }
    var next = inner.charAt(i + 1);
    if (next === "x" && i + 3 < len) {
      var hex2 = inner.slice(i + 2, i + 4);
      if (/^[0-9a-fA-F]{2}$/.test(hex2)) {
        out += String.fromCharCode(parseInt(hex2, 16));
        i += 3;
        continue;
      }
    } else if (next === "u" && i + 5 < len) {
      var hex4 = inner.slice(i + 2, i + 6);
      if (/^[0-9a-fA-F]{4}$/.test(hex4)) {
        out += String.fromCharCode(parseInt(hex4, 16));
        i += 5;
        continue;
      }
    } else if (next === "n") {
      out += "\n";
      i += 1;
      continue;
    } else if (next === "r") {
      out += "\r";
      i += 1;
      continue;
    } else if (next === "t") {
      out += "\t";
      i += 1;
      continue;
    } else if (next === "\\" || next === quote || next === "'" || next === '"' || next === "/") {
      out += next;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out;
}

function encodeJsStringInner(text, quote) {
  var s = String(text || "")
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  if (quote === "'") return s.replace(/'/g, "\\'");
  return s.replace(/"/g, '\\"');
}

function filterPreBootHomeAdsHtml(html) {
  if (!html || typeof html !== "string" || !hasAnyAdToken(html)) return html;
  var re = /(?:var\s+ytInitialData|window\s*\[\s*["']ytInitialData["']\s*\]|window\.ytInitialData)\s*=\s*(?:JSON\.parse\s*\(\s*)?([{"'])/g;
  var m = re.exec(html);
  if (!m) return html;
  var delim = m[1];
  var startIdx = m.index + m[0].length - 1;
  if (delim === "{") {
    var jsonEnd = findBalancedJsonEnd(html, startIdx);
    if (jsonEnd <= startIdx) return html;
    var rawJson = html.slice(startIdx, jsonEnd);
    try {
      var parsed = JSON.parse(rawJson);
      var removed = stripHomeFeedAdsFromObject(parsed);
      if (removed > 0) {
        return html.slice(0, startIdx) + escapeJsonForHtmlScript(JSON.stringify(parsed)) + html.slice(jsonEnd);
      }
    } catch (e) {}
    return html;
  }
  var endQuote = findJsStringEnd(html, startIdx);
  if (endQuote <= startIdx) return html;
  var inner = html.slice(startIdx + 1, endQuote);
  try {
    var decoded = decodeJsStringLiteral(inner, delim);
    var parsedStr = JSON.parse(decoded);
    var removedStr = stripHomeFeedAdsFromObject(parsedStr);
    if (removedStr > 0) {
      var reEncoded = encodeJsStringInner(JSON.stringify(parsedStr), delim);
      return html.slice(0, startIdx + 1) + reEncoded + html.slice(endQuote);
    }
  } catch (e2) {}
  return html;
}

function filterPreBootHomeAds(text, contentType) {
  if (!text || typeof text !== "string") return text;
  var ct = String(contentType || "").toLowerCase();
  if (ct.indexOf("application/json") !== -1 || ct.indexOf("+json") !== -1) {
    return filterPreBootHomeAdsJson(text);
  }
  if (ct.indexOf("text/html") !== -1) {
    return filterPreBootHomeAdsHtml(text);
  }
  return text;
}

module.exports = {
  stripHomeFeedAdsFromObject: stripHomeFeedAdsFromObject,
  filterPreBootHomeAdsJson: filterPreBootHomeAdsJson,
  filterPreBootHomeAdsHtml: filterPreBootHomeAdsHtml,
  filterPreBootHomeAds: filterPreBootHomeAds,

  extractScriptNonce: extractScriptNonce,
  stripExpensiveCssDeclarations: stripExpensiveCssDeclarations,
  rewriteHtmlInlineStyles: rewriteHtmlInlineStyles,
  neutralizeJsTelemetrySinks: neutralizeJsTelemetrySinks,
  isYoutubeJsBundleUrl: isYoutubeJsBundleUrl,
  rewriteTrustedText: rewriteTrustedText,
  injectPageBundles: injectPageBundles
};
