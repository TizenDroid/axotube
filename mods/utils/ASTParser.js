// Zero-dependency strict-ES5 JS scanner for axotube, used for finding code patterns.
// Preserves extractAssignedFunctions(code)'s
// exact return shape: Array<{ left: string | null, rhs: string, returned: string | null }>.

var REGEX_PREV_KEYWORDS = {
  "return": true,
  "case": true,
  "throw": true,
  "delete": true,
  "void": true,
  "typeof": true,
  "in": true,
  "instanceof": true,
  "new": true,
  "of": true,
  "yield": true,
  "await": true,
  "else": true,
  "do": true
};

var CONTROL_PAREN_KEYWORDS = {
  "if": true,
  "while": true,
  "for": true,
  "with": true
};

var NON_METHOD_KEYWORDS = {
  "if": true,
  "while": true,
  "for": true,
  "with": true,
  "switch": true,
  "catch": true,
  "return": true,
  "throw": true,
  "typeof": true,
  "void": true,
  "delete": true,
  "new": true,
  "case": true,
  "in": true,
  "instanceof": true,
  "else": true
};

var PREV_CONTINUATION_KEYWORDS = {
  "return": true,
  "throw": true,
  "typeof": true,
  "void": true,
  "delete": true,
  "new": true,
  "in": true,
  "instanceof": true,
  "function": true,
  "async": true,
  "class": true,
  "extends": true,
  "await": true,
  "yield": true,
  "case": true,
  "else": true,
  "do": true
};

var NEXT_CONTINUATION_PUNCTS = {
  ".": true,
  "?.": true,
  "+": true,
  "-": true,
  "*": true,
  "/": true,
  "%": true,
  "**": true,
  "&&": true,
  "||": true,
  "??": true,
  "?": true,
  ":": true,
  "==": true,
  "!=": true,
  "===": true,
  "!==": true,
  "<": true,
  ">": true,
  "<=": true,
  ">=": true,
  "&": true,
  "|": true,
  "^": true,
  "<<": true,
  ">>": true,
  ">>>": true,
  "(": true,
  "[": true,
  "=": true,
  "+=": true,
  "-=": true,
  "*=": true,
  "/=": true,
  "%=": true,
  "**=": true,
  "<<=": true,
  ">>=": true,
  ">>>=": true,
  "&=": true,
  "|=": true,
  "^=": true,
  "&&=": true,
  "||=": true,
  "??=": true,
  "=>": true
};

var FOUR_CHAR_PUNCTS = {
  ">>>=": true
};

var THREE_CHAR_PUNCTS = {
  "===": true,
  "!==": true,
  ">>>": true,
  "<<=": true,
  ">>=": true,
  "**=": true,
  "&&=": true,
  "||=": true,
  "??=": true,
  "...": true
};

var TWO_CHAR_PUNCTS = {
  "==": true,
  "!=": true,
  "<=": true,
  ">=": true,
  "=>": true,
  "++": true,
  "--": true,
  "&&": true,
  "||": true,
  "??": true,
  "<<": true,
  ">>": true,
  "**": true,
  "?.": true,
  "+=": true,
  "-=": true,
  "*=": true,
  "/=": true,
  "%=": true,
  "&=": true,
  "|=": true,
  "^=": true
};

function hasKey(map, key) {
  return Object.prototype.hasOwnProperty.call(map, key);
}

function isIdentStart(ch) {
  return (
    (ch >= 65 && ch <= 90) ||
    (ch >= 97 && ch <= 122) ||
    ch === 95 ||
    ch === 36 ||
    ch >= 128
  );
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= 48 && ch <= 57);
}

function isDigit(ch) {
  return ch >= 48 && ch <= 57;
}

function canPrecedeRegex(tokens, matchOpen) {
  if (tokens.length === 0) return true;
  var prev = tokens[tokens.length - 1];
  if (prev.type === "ident") {
    if (tokens.length >= 2) {
      var beforePrev = tokens[tokens.length - 2];
      if (beforePrev.type === "punct" && (beforePrev.value === "." || beforePrev.value === "?.")) {
        return false;
      }
    }
    return hasKey(REGEX_PREV_KEYWORDS, prev.value);
  }
  if (
    prev.type === "number" ||
    prev.type === "string" ||
    prev.type === "template" ||
    prev.type === "tpl_tail" ||
    prev.type === "regex"
  ) {
    return false;
  }
  if (prev.type === "tpl_head" || prev.type === "tpl_mid") {
    return true;
  }
  if (prev.type === "punct") {
    if (prev.value === "]" || prev.value === "++" || prev.value === "--") {
      return false;
    }
    if (prev.value === ")") {
      var openIdx = matchOpen[tokens.length - 1];
      if (openIdx > 0 && tokens[openIdx - 1].type === "ident") {
        if (openIdx >= 2) {
          var beforeCtrl = tokens[openIdx - 2];
          if (beforeCtrl.type === "punct" && (beforeCtrl.value === "." || beforeCtrl.value === "?.")) {
            return false;
          }
        }
        return hasKey(CONTROL_PAREN_KEYWORDS, tokens[openIdx - 1].value);
      }
      return false;
    }
    return true;
  }
  return true;
}

function tokenize(code) {
  var tokens = [];
  var matchClose = {};
  var matchOpen = {};
  var bracketStack = [];
  var braceKindStack = [];
  var len = code.length;
  var i = 0;
  var sawNewline = false;

  function pushToken(type, value, start, end) {
    var idx = tokens.length;
    tokens.push({
      type: type,
      value: value,
      start: start,
      end: end,
      newlineBefore: sawNewline
    });
    sawNewline = false;
    return idx;
  }

  function scanTemplateSegment(startPos, isHead) {
    var pos = startPos + 1;
    while (pos < len) {
      var c = code.charCodeAt(pos);
      if (c === 92) { // '\'
        pos += 2;
        continue;
      }
      if (c === 96) { // '`'
        var endIdx = pushToken(isHead ? "template" : "tpl_tail", "`", startPos, pos + 1);
        if (!isHead && bracketStack.length > 0) {
          var openTpl = bracketStack.pop();
          matchClose[openTpl] = endIdx;
          matchOpen[endIdx] = openTpl;
        }
        return pos + 1;
      }
      if (c === 36 && pos + 1 < len && code.charCodeAt(pos + 1) === 123) { // '${'
        var segIdx = pushToken(isHead ? "tpl_head" : "tpl_mid", "${", startPos, pos + 2);
        if (!isHead && bracketStack.length > 0) {
          var prevTpl = bracketStack.pop();
          matchClose[prevTpl] = segIdx;
          matchOpen[segIdx] = prevTpl;
        }
        bracketStack.push(segIdx);
        braceKindStack.push("tpl");
        return pos + 2;
      }
      pos++;
    }
    var eofIdx = pushToken(isHead ? "template" : "tpl_tail", "`", startPos, len);
    if (!isHead && bracketStack.length > 0) {
      var openEof = bracketStack.pop();
      matchClose[openEof] = eofIdx;
      matchOpen[eofIdx] = openEof;
    }
    return len;
  }

  while (i < len) {
    var ch = code.charCodeAt(i);

    // Whitespace
    if (ch === 32 || ch === 9 || ch === 11 || ch === 12 || ch === 160) {
      i++;
      continue;
    }
    if (ch === 10 || ch === 13 || ch === 0x2028 || ch === 0x2029) {
      sawNewline = true;
      i++;
      continue;
    }

    // Comments or regex or division
    if (ch === 47) { // '/'
      var nextCh = i + 1 < len ? code.charCodeAt(i + 1) : 0;
      if (nextCh === 47) { // '//'
        i += 2;
        while (i < len) {
          var lc = code.charCodeAt(i);
          if (lc === 10 || lc === 13 || lc === 0x2028 || lc === 0x2029) {
            sawNewline = true;
            i++;
            break;
          }
          i++;
        }
        continue;
      }
      if (nextCh === 42) { // '/*'
        i += 2;
        while (i < len) {
          var bc = code.charCodeAt(i);
          if (bc === 10 || bc === 13 || bc === 0x2028 || bc === 0x2029) {
            sawNewline = true;
          }
          if (bc === 42 && i + 1 < len && code.charCodeAt(i + 1) === 47) {
            i += 2;
            break;
          }
          i++;
        }
        continue;
      }
      if (canPrecedeRegex(tokens, matchOpen)) {
        var rStart = i;
        var rPos = i + 1;
        var inClass = false;
        var closed = false;
        while (rPos < len) {
          var rc = code.charCodeAt(rPos);
          if (rc === 10 || rc === 13 || rc === 0x2028 || rc === 0x2029) {
            break;
          }
          if (rc === 92) { // '\'
            if (rPos + 1 >= len) break;
            var escNext = code.charCodeAt(rPos + 1);
            if (escNext === 10 || escNext === 13 || escNext === 0x2028 || escNext === 0x2029) {
              break;
            }
            rPos += 2;
            continue;
          }
          if (rc === 91) { // '['
            inClass = true;
            rPos++;
            continue;
          }
          if (rc === 93) { // ']'
            inClass = false;
            rPos++;
            continue;
          }
          if (rc === 47 && !inClass) { // '/'
            rPos++;
            while (rPos < len && isIdentPart(code.charCodeAt(rPos))) {
              rPos++;
            }
            closed = true;
            break;
          }
          rPos++;
        }
        if (closed) {
          pushToken("regex", code.slice(rStart, rPos), rStart, rPos);
          i = rPos;
          continue;
        }
      }
    }

    // String literals
    if (ch === 39 || ch === 34) { // '\'' or '"'
      var sStart = i;
      var quote = ch;
      i++;
      while (i < len) {
        var sc = code.charCodeAt(i);
        if (sc === 92) { // '\'
          i += 2;
          continue;
        }
        if (sc === quote) {
          i++;
          break;
        }
        i++;
      }
      pushToken("string", code.slice(sStart, i), sStart, i);
      continue;
    }

    // Template literals
    if (ch === 96) { // '`'
      i = scanTemplateSegment(i, true);
      continue;
    }

    // Closing brace that might resume a template literal
    if (ch === 125) { // '}'
      if (braceKindStack.length > 0 && braceKindStack[braceKindStack.length - 1] === "tpl") {
        braceKindStack.pop();
        i = scanTemplateSegment(i, false);
        continue;
      }
      if (braceKindStack.length > 0) {
        braceKindStack.pop();
      }
      var closeBraceIdx = pushToken("punct", "}", i, i + 1);
      if (bracketStack.length > 0) {
        var openBraceIdx = bracketStack.pop();
        matchClose[openBraceIdx] = closeBraceIdx;
        matchOpen[closeBraceIdx] = openBraceIdx;
      }
      i++;
      continue;
    }

    if (ch === 123) { // '{'
      var openB = pushToken("punct", "{", i, i + 1);
      bracketStack.push(openB);
      braceKindStack.push("block");
      i++;
      continue;
    }

    if (ch === 40 || ch === 91) { // '(' or '['
      var openP = pushToken("punct", code.charAt(i), i, i + 1);
      bracketStack.push(openP);
      i++;
      continue;
    }

    if (ch === 41 || ch === 93) { // ')' or ']'
      var closeP = pushToken("punct", code.charAt(i), i, i + 1);
      if (bracketStack.length > 0) {
        var openMatch = bracketStack.pop();
        matchClose[openMatch] = closeP;
        matchOpen[closeP] = openMatch;
      }
      i++;
      continue;
    }

    // Numbers
    if (isDigit(ch) || (ch === 46 && i + 1 < len && isDigit(code.charCodeAt(i + 1)))) {
      var nStart = i;
      if (ch === 48 && i + 1 < len) {
        var n2 = code.charCodeAt(i + 1);
        if (n2 === 120 || n2 === 88 || n2 === 98 || n2 === 66 || n2 === 111 || n2 === 79) {
          i += 2;
          while (i < len && (isIdentPart(code.charCodeAt(i)) || code.charCodeAt(i) === 95)) {
            i++;
          }
          pushToken("number", code.slice(nStart, i), nStart, i);
          continue;
        }
      }
      while (i < len && (isDigit(code.charCodeAt(i)) || code.charCodeAt(i) === 95)) {
        i++;
      }
      if (i < len && code.charCodeAt(i) === 46) {
        i++;
        while (i < len && (isDigit(code.charCodeAt(i)) || code.charCodeAt(i) === 95)) {
          i++;
        }
      }
      if (i < len && (code.charCodeAt(i) === 101 || code.charCodeAt(i) === 69)) {
        i++;
        if (i < len && (code.charCodeAt(i) === 43 || code.charCodeAt(i) === 45)) {
          i++;
        }
        while (i < len && (isDigit(code.charCodeAt(i)) || code.charCodeAt(i) === 95)) {
          i++;
        }
      }
      if (i < len && code.charCodeAt(i) === 110) { // BigInt 'n'
        i++;
      }
      pushToken("number", code.slice(nStart, i), nStart, i);
      continue;
    }

    // Identifiers and keywords
    if (isIdentStart(ch)) {
      var idStart = i;
      i++;
      while (i < len && isIdentPart(code.charCodeAt(i))) {
        i++;
      }
      pushToken("ident", code.slice(idStart, i), idStart, i);
      continue;
    }

    // Multi-char punctuators
    if (i + 3 < len) {
      var s4 = code.slice(i, i + 4);
      if (hasKey(FOUR_CHAR_PUNCTS, s4)) {
        pushToken("punct", s4, i, i + 4);
        i += 4;
        continue;
      }
    }
    if (i + 2 < len) {
      var s3 = code.slice(i, i + 3);
      if (hasKey(THREE_CHAR_PUNCTS, s3)) {
        pushToken("punct", s3, i, i + 3);
        i += 3;
        continue;
      }
    }
    if (i + 1 < len) {
      var s2 = code.slice(i, i + 2);
      if (hasKey(TWO_CHAR_PUNCTS, s2)) {
        pushToken("punct", s2, i, i + 2);
        i += 2;
        continue;
      }
    }

    pushToken("punct", code.charAt(i), i, i + 1);
    i++;
  }

  return {
    tokens: tokens,
    matchClose: matchClose,
    matchOpen: matchOpen
  };
}

function isParamListOpen(tokens, openIdx, matchClose) {
  var closeIdx = matchClose[openIdx];
  if (closeIdx === undefined) return false;
  var afterClose = closeIdx + 1 < tokens.length ? tokens[closeIdx + 1] : null;
  // Arrow function parameters: (...) =>
  if (afterClose && afterClose.type === "punct" && afterClose.value === "=>") {
    return true;
  }
  if (openIdx === 0) return false;
  var prev = tokens[openIdx - 1];
  // Anonymous function: function(...)
  if (prev.type === "ident" && prev.value === "function") {
    return true;
  }
  // Generator anonymous function: function*(...)
  if (prev.type === "punct" && prev.value === "*" && openIdx >= 2) {
    var p2 = tokens[openIdx - 2];
    if (p2.type === "ident" && p2.value === "function") return true;
  }
  // Named function or class/object method: function foo(...) or foo(...) {
  if (prev.type === "ident") {
    if (openIdx >= 2) {
      var beforeName = tokens[openIdx - 2];
      if (beforeName.type === "ident" && beforeName.value === "function") {
        return true;
      }
      if (beforeName.type === "punct" && beforeName.value === "*" && openIdx >= 3) {
        var beforeStar = tokens[openIdx - 3];
        if (beforeStar.type === "ident" && beforeStar.value === "function") {
          return true;
        }
      }
    }
    if (
      !hasKey(NON_METHOD_KEYWORDS, prev.value) &&
      afterClose &&
      afterClose.type === "punct" &&
      afterClose.value === "{"
    ) {
      return true;
    }
  }
  return false;
}

function canEndExpr(tok) {
  if (!tok) return false;
  if (tok.type === "number" || tok.type === "string" || tok.type === "template" || tok.type === "tpl_tail" || tok.type === "regex") {
    return true;
  }
  if (tok.type === "ident") {
    return !hasKey(PREV_CONTINUATION_KEYWORDS, tok.value);
  }
  if (tok.type === "punct") {
    return tok.value === ")" || tok.value === "]" || tok.value === "}" || tok.value === "++" || tok.value === "--";
  }
  return false;
}

function canContinueExpr(tok, prevTok) {
  if (!tok) return false;
  if (tok.type === "ident") {
    return tok.value === "in" || tok.value === "instanceof";
  }
  if (tok.type === "punct") {
    if (tok.value === "{" && prevTok && (prevTok.value === "=>" || prevTok.value === ")")) {
      return true;
    }
    return hasKey(NEXT_CONTINUATION_PUNCTS, tok.value);
  }
  return false;
}

function findLhsStart(tokens, eqIdx, matchOpen) {
  var i = eqIdx - 1;
  if (i < 0) return -1;

  while (i >= 0) {
    var t = tokens[i];
    if (t.type === "ident") {
      if (i >= 2 && tokens[i - 1].type === "punct" && (tokens[i - 1].value === "." || tokens[i - 1].value === "?.")) {
        i -= 2;
        continue;
      }
      return i;
    }
    if (t.type === "punct" && (t.value === "]" || t.value === ")")) {
      var openIdx = matchOpen[i];
      if (openIdx === undefined) return -1;
      if (openIdx > 0) {
        var before = tokens[openIdx - 1];
        if (
          (before.type === "ident" && !hasKey(NON_METHOD_KEYWORDS, before.value)) ||
          (before.type === "punct" && (before.value === "]" || before.value === ")"))
        ) {
          i = openIdx - 1;
          continue;
        }
      }
      return openIdx;
    }
    if (t.type === "punct" && t.value === "}") {
      var openObj = matchOpen[i];
      if (openObj === undefined) return -1;
      return openObj;
    }
    return -1;
  }
  return -1;
}

function isVariableDeclarator(tokens, lhsStart, matchOpen) {
  if (lhsStart <= 0) return false;
  var imm = tokens[lhsStart - 1];
  if (imm.type === "ident" && (imm.value === "var" || imm.value === "let" || imm.value === "const")) {
    return true;
  }
  // A multi-declarator LHS (e.g. var a = 1, b = 2) must be immediately preceded by ","
  if (imm.type !== "punct" || imm.value !== ",") {
    return false;
  }
  var i = lhsStart - 2;
  while (i >= 0) {
    var t = tokens[i];
    if (t.type === "ident" && (t.value === "var" || t.value === "let" || t.value === "const")) {
      return true;
    }
    if (t.type === "punct") {
      if (t.value === ";" || t.value === "{" || t.value === "(" || t.value === "[" || t.value === "=>") {
        return false;
      }
      if (t.value === ")" || t.value === "]" || t.value === "}") {
        var openIdx = matchOpen[i];
        if (openIdx === undefined) return false;
        i = openIdx - 1;
        continue;
      }
    }
    if (t.newlineBefore) {
      var prevT = i > 0 ? tokens[i - 1] : null;
      if (prevT && !(prevT.type === "ident" && (prevT.value === "var" || prevT.value === "let" || prevT.value === "const"))) {
        if (canEndExpr(prevT) && !canContinueExpr(t, prevT)) {
          return false;
        }
      }
    }
    i--;
  }
  return false;
}

function scanExprEnd(tokens, startIdx, endLimit, matchClose, stopOnComma) {
  var j = startIdx;
  var ternaryDepth = 0;

  while (j <= endLimit) {
    var t = tokens[j];
    if (j > startIdx && t.newlineBefore) {
      if (canEndExpr(tokens[j - 1]) && !canContinueExpr(t, tokens[j - 1])) {
        break;
      }
    }
    if (t.type === "punct") {
      if (
        t.value === ";" ||
        (stopOnComma && t.value === ",") ||
        t.value === ")" ||
        t.value === "]" ||
        t.value === "}"
      ) {
        break;
      }
      if (t.value === "?") {
        ternaryDepth++;
        j++;
        continue;
      }
      if (t.value === ":") {
        if (ternaryDepth > 0) {
          ternaryDepth--;
          j++;
          continue;
        }
        break;
      }
      if (t.value === "(" || t.value === "[" || t.value === "{") {
        var closeJ = matchClose[j];
        if (closeJ !== undefined && closeJ <= endLimit) {
          j = closeJ + 1;
          continue;
        }
        break;
      }
    }
    if (t.type === "tpl_mid" || t.type === "tpl_tail") {
      break;
    }
    if (t.type === "tpl_head") {
      var cur = j;
      while (matchClose[cur] !== undefined && matchClose[cur] <= endLimit) {
        cur = matchClose[cur];
        if (tokens[cur].type === "tpl_tail") break;
      }
      j = cur + 1;
      continue;
    }
    j++;
  }
  return j - 1;
}

function matchFunctionBodyRange(tokens, s, e, matchClose) {
  var idx = s;
  if (idx <= e && tokens[idx].type === "ident" && tokens[idx].value === "async") {
    idx++;
  }
  if (idx <= e && tokens[idx].type === "ident" && tokens[idx].value === "function") {
    idx++;
    if (idx <= e && tokens[idx].type === "punct" && tokens[idx].value === "*") {
      idx++;
    }
    if (idx <= e && tokens[idx].type === "ident") {
      idx++;
    }
    if (idx <= e && tokens[idx].type === "punct" && tokens[idx].value === "(") {
      var closeP = matchClose[idx];
      if (closeP !== undefined && closeP + 1 <= e) {
        var bodyOpen = closeP + 1;
        if (tokens[bodyOpen].type === "punct" && tokens[bodyOpen].value === "{") {
          var bodyClose = matchClose[bodyOpen];
          if (bodyClose !== undefined && bodyClose <= e) {
            return { open: bodyOpen, close: bodyClose, isBlock: true };
          }
        }
      }
    }
  }
  return null;
}

function matchArrowFunction(tokens, s, e, matchClose) {
  var idx = s;
  if (idx <= e && tokens[idx].type === "ident" && tokens[idx].value === "async") {
    idx++;
  }
  if (idx > e) return null;
  var arrowIdx = -1;
  if (tokens[idx].type === "ident") {
    if (idx + 1 <= e && tokens[idx + 1].type === "punct" && tokens[idx + 1].value === "=>") {
      arrowIdx = idx + 1;
    }
  } else if (tokens[idx].type === "punct" && tokens[idx].value === "(") {
    var closeP = matchClose[idx];
    if (closeP !== undefined && closeP + 1 <= e && tokens[closeP + 1].type === "punct" && tokens[closeP + 1].value === "=>") {
      arrowIdx = closeP + 1;
    }
  }
  if (arrowIdx === -1 || arrowIdx + 1 > e) return null;
  var bodyStart = arrowIdx + 1;
  if (tokens[bodyStart].type === "punct" && tokens[bodyStart].value === "{") {
    var bodyClose = matchClose[bodyStart];
    if (bodyClose === e) {
      return { open: bodyStart, close: bodyClose, isBlock: true };
    }
    return null;
  }
  return { open: bodyStart, close: e, isBlock: false };
}

function extractFirstReturnFromBlock(code, tokens, bodyOpen, bodyClose, matchClose) {
  var k = bodyOpen + 1;
  while (k < bodyClose) {
    var t = tokens[k];
    if (t.type === "ident" && t.value === "return") {
      var argStart = k + 1;
      if (argStart >= bodyClose) return null;
      var nextT = tokens[argStart];
      if ((nextT.type === "punct" && (nextT.value === ";" || nextT.value === "}")) || nextT.newlineBefore) {
        return null;
      }
      var argEnd = scanExprEnd(tokens, argStart, bodyClose - 1, matchClose, false);
      if (argEnd < argStart) return null;
      return code.slice(tokens[argStart].start, tokens[argEnd].end);
    }
    if (t.type === "punct" && (t.value === "(" || t.value === "[" || t.value === "{")) {
      var c = matchClose[k];
      if (c !== undefined && c < bodyClose) {
        k = c + 1;
        continue;
      }
    }
    if (t.type === "tpl_head") {
      var cur = k;
      while (matchClose[cur] !== undefined && matchClose[cur] < bodyClose) {
        cur = matchClose[cur];
        if (tokens[cur].type === "tpl_tail") break;
      }
      k = cur + 1;
      continue;
    }
    k++;
  }
  return null;
}

function extractReturned(code, tokens, rhsStart, rhsEnd, matchClose) {
  var s = rhsStart;
  var e = rhsEnd;

  // Unwrap full-span balanced outer parentheses: ((...))
  while (
    s < e &&
    tokens[s].type === "punct" &&
    tokens[s].value === "(" &&
    matchClose[s] === e
  ) {
    s++;
    e--;
  }

  // Case 1a: Parenthesized IIFE: (function(...) { ... })(...) or ((...) => { ... })(...)
  if (tokens[s].type === "punct" && tokens[s].value === "(") {
    var calleeClose = matchClose[s];
    if (
      calleeClose !== undefined &&
      calleeClose + 1 <= e &&
      tokens[calleeClose + 1].type === "punct" &&
      tokens[calleeClose + 1].value === "(" &&
      matchClose[calleeClose + 1] === e
    ) {
      var cs = s + 1;
      var ce = calleeClose - 1;
      while (
        cs < ce &&
        tokens[cs].type === "punct" &&
        tokens[cs].value === "(" &&
        matchClose[cs] === ce
      ) {
        cs++;
        ce--;
      }
      var fnBody = matchFunctionBodyRange(tokens, cs, ce, matchClose);
      if (fnBody && fnBody.close === ce) {
        return extractFirstReturnFromBlock(code, tokens, fnBody.open, fnBody.close, matchClose);
      }
      var arrowBody = matchArrowFunction(tokens, cs, ce, matchClose);
      if (arrowBody) {
        if (arrowBody.isBlock) {
          return extractFirstReturnFromBlock(code, tokens, arrowBody.open, arrowBody.close, matchClose);
        }
        return code.slice(tokens[arrowBody.open].start, tokens[arrowBody.close].end);
      }
    }
  }

  // Case 1b: Unparenthesized IIFE: function(...) { ... }(...)
  var directFn = matchFunctionBodyRange(tokens, s, e, matchClose);
  if (directFn) {
    if (directFn.close === e) {
      return code.slice(tokens[s].start, tokens[e].end);
    }
    if (
      directFn.close + 1 <= e &&
      tokens[directFn.close + 1].type === "punct" &&
      tokens[directFn.close + 1].value === "(" &&
      matchClose[directFn.close + 1] === e
    ) {
      return extractFirstReturnFromBlock(code, tokens, directFn.open, directFn.close, matchClose);
    }
  }

  // Case 2: Arrow function expression
  if (matchArrowFunction(tokens, s, e, matchClose)) {
    return code.slice(tokens[s].start, tokens[e].end);
  }

  return null;
}

// Extract assignment RHS sources and inner returned functions (IIFEs)
export function extractAssignedFunctions(code) {
  if (typeof code !== "string" || !code) return [];

  var lex = tokenize(code);
  var tokens = lex.tokens;
  var matchClose = lex.matchClose;
  var matchOpen = lex.matchOpen;
  var out = [];
  var enclosingStack = [];
  var len = tokens.length;

  for (var i = 0; i < len; i++) {
    var t = tokens[i];

    if (t.type === "punct" && (t.value === "(" || t.value === "[" || t.value === "{")) {
      enclosingStack.push({
        value: t.value,
        isParamList: t.value === "(" ? isParamListOpen(tokens, i, matchClose) : false
      });
      continue;
    }

    if (t.type === "tpl_head") {
      enclosingStack.push({ value: "${", isParamList: false });
      continue;
    }
    if (t.type === "tpl_tail") {
      if (enclosingStack.length > 0) enclosingStack.pop();
      continue;
    }
    if (t.type === "punct" && (t.value === ")" || t.value === "]" || t.value === "}")) {
      if (enclosingStack.length > 0) enclosingStack.pop();
      continue;
    }

    if (t.type !== "punct" || t.value !== "=") {
      continue;
    }

    // Skip default parameter assignments inside function/arrow/method param lists
    if (enclosingStack.length > 0 && enclosingStack[enclosingStack.length - 1].isParamList) {
      continue;
    }

    var lhsStart = findLhsStart(tokens, i, matchOpen);
    if (lhsStart === -1) continue;

    // Skip var / let / const declarators
    if (isVariableDeclarator(tokens, lhsStart, matchOpen)) continue;

    var rhsStart = i + 1;
    if (rhsStart >= len) continue;

    var rhsEnd = scanExprEnd(tokens, rhsStart, len - 1, matchClose, true);
    if (rhsEnd < rhsStart) continue;

    var leftSrc = code.slice(tokens[lhsStart].start, tokens[i - 1].end);
    var rhsSrc = code.slice(tokens[rhsStart].start, tokens[rhsEnd].end);
    var returnedSrc = extractReturned(code, tokens, rhsStart, rhsEnd, matchClose);

    out.push({
      left: leftSrc,
      rhs: rhsSrc,
      returned: returnedSrc
    });
  }

  return out;
}
