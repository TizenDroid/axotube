"use strict";

var BOTGUARD_HARD_TIMEOUT_MS = 8000;
var GENERATE_IT_DIAG_MAX_BYTES = 16384;

function isBotGuardOrAttestationRequest(parsedTarget) {
  if (!parsedTarget) return false;
  var host = String(parsedTarget.hostname || "").toLowerCase();
  var pathname = String(parsedTarget.pathname || "");
  var isGoogleHost =
    host === "www.google.com" ||
    host === "google.com" ||
    host.slice(-11) === ".google.com" ||
    host === "www.gstatic.com" ||
    host === "gstatic.com" ||
    host.slice(-12) === ".gstatic.com";
  if (isGoogleHost && pathname.indexOf("/js/th/") !== -1) return true;
  if (pathname.indexOf("/api/jnn/v1/GenerateIT") !== -1 || pathname.indexOf("Waa/GenerateIT") !== -1) return true;
  if (pathname.indexOf("/att/get") !== -1 || pathname.indexOf("/youtubei/v1/att/get") !== -1) return true;
  return false;
}

function isGenerateItPath(parsedTarget) {
  if (!parsedTarget || typeof parsedTarget.pathname !== "string") return false;
  var p = parsedTarget.pathname;
  return p.indexOf("/api/jnn/v1/GenerateIT") !== -1 || p.indexOf("Waa/GenerateIT") !== -1;
}

function getAttestationEndpointLabel(parsedTarget) {
  if (!parsedTarget || typeof parsedTarget.pathname !== "string") return null;
  var p = parsedTarget.pathname;
  if (p.indexOf("/api/jnn/v1/GenerateIT") !== -1 || p.indexOf("Waa/GenerateIT") !== -1) return "GenerateIT";
  if (p.indexOf("/api/jnn/v1/Create") !== -1 || p.indexOf("Waa/Create") !== -1) return "Waa/Create";
  if (p.indexOf("/youtubei/v1/att/get") !== -1 || p.indexOf("/att/get") !== -1) return "att/get";
  if (p.indexOf("/youtubei/v1/att/esr") !== -1 || p.indexOf("/att/esr") !== -1) return "att/esr";
  return null;
}

function summarizeGenerateItElement(val) {
  if (val === null) return "null";
  if (val === undefined) return "undef";
  if (Array.isArray(val)) return "arr(" + val.length + ")";
  var t = typeof val;
  if (t === "string") return "str(" + val.length + ")";
  if (t === "number") return "num(" + val + ")";
  if (t === "boolean") return "bool(" + (val ? "1" : "0") + ")";
  return t;
}

function summarizeGenerateItRequest(reqBody) {
  if (!reqBody) return "req=0";
  var bufLen = Buffer.isBuffer(reqBody) ? reqBody.length : String(reqBody).length;
  var out = "req=" + bufLen;
  if (bufLen === 0 || bufLen >= 65536) return out;
  var rawStr = Buffer.isBuffer(reqBody) ? reqBody.toString("utf8") : String(reqBody);
  var reqParsed;
  try {
    reqParsed = JSON.parse(rawStr);
  } catch (e) {
    return out;
  }
  if (!Array.isArray(reqParsed)) return out;
  var bgCandidate = typeof reqParsed[1] === "string" ? reqParsed[1] : null;
  if (bgCandidate === null) {
    for (var i = 0; i < reqParsed.length; i++) {
      if (typeof reqParsed[i] === "string" && (bgCandidate === null || reqParsed[i].length > bgCandidate.length)) {
        bgCandidate = reqParsed[i];
      }
    }
  }
  if (bgCandidate !== null) {
    out += " bg=" + bgCandidate.length;
    if (bgCandidate.charAt(0) === "!") out += " bgErr=1";
  }
  return out;
}

function formatGenerateItDiagnostic(status, bodyText, extraOpts) {
  var len = typeof bodyText === "string" ? bodyText.length : 0;
  if (len === 0 || len >= GENERATE_IT_DIAG_MAX_BYTES) return null;
  var parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch (e) {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  var elemCount = parsed.length;
  var tokenLen = typeof parsed[0] === "string" ? parsed[0].length : -1;
  var hint = "unknown";
  if (tokenLen >= 84 && tokenLen <= 88) hint = "healthy";
  else if (tokenLen >= 92) hint = "degraded";
  var line =
    "GenerateIT status=" + status +
    " elements=" + elemCount +
    " tokenLen=" + tokenLen +
    " health=" + hint;
  if (extraOpts && typeof extraOpts === "object") {
    var host = extraOpts.parsedTarget && extraOpts.parsedTarget.hostname
      ? String(extraOpts.parsedTarget.hostname)
      : "";
    if (host) line += " host=" + host;
    if (extraOpts.reqBody !== undefined) {
      line += " " + summarizeGenerateItRequest(extraOpts.reqBody);
    }
    var shapes = [];
    var limit = elemCount < 6 ? elemCount : 6;
    for (var i = 0; i < limit; i++) {
      shapes.push(summarizeGenerateItElement(parsed[i]));
    }
    if (shapes.length > 0) line += " shape=[" + shapes.join(",") + "]";
  }
  return line;
}

module.exports = {
  BOTGUARD_HARD_TIMEOUT_MS: BOTGUARD_HARD_TIMEOUT_MS,
  GENERATE_IT_DIAG_MAX_BYTES: GENERATE_IT_DIAG_MAX_BYTES,
  isBotGuardOrAttestationRequest: isBotGuardOrAttestationRequest,
  isGenerateItPath: isGenerateItPath,
  getAttestationEndpointLabel: getAttestationEndpointLabel,
  summarizeGenerateItElement: summarizeGenerateItElement,
  summarizeGenerateItRequest: summarizeGenerateItRequest,
  formatGenerateItDiagnostic: formatGenerateItDiagnostic
};
