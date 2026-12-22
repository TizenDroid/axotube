// ES5 Proto3 XTags Decoder for YouTube format/audio metadata.
// Supports both plain colon-separated "k=v:k2=v2" strings and base64 proto3
// repeated Tag { string key = 1; string value = 2; } payloads.
var B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeBase64(str) {
  var clean = String(str || "").replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
  while (clean.length % 4 !== 0) clean += "=";
  if (typeof atob === "function") {
    try { return atob(clean); } catch (e) {}
  }
  var out = "";
  var i = 0;
  while (i < clean.length) {
    var c1 = B64_CHARS.indexOf(clean.charAt(i++));
    var c2 = B64_CHARS.indexOf(clean.charAt(i++));
    var ch3 = clean.charAt(i++);
    var ch4 = clean.charAt(i++);
    var c3 = ch3 === "=" ? 64 : B64_CHARS.indexOf(ch3);
    var c4 = ch4 === "=" ? 64 : B64_CHARS.indexOf(ch4);
    if (c1 === -1 || c2 === -1 || c3 === -1 || c4 === -1) return "";
    out += String.fromCharCode((c1 << 2) | (c2 >> 4));
    if (c3 !== 64) out += String.fromCharCode(((c2 & 15) << 4) | (c3 >> 2));
    if (c4 !== 64) out += String.fromCharCode(((c3 & 3) << 6) | c4);
  }
  return out;
}

function readVarint(bytes, pos, end) {
  var value = 0;
  var shift = 0;
  while (pos < end && shift < 35) {
    var b = bytes.charCodeAt(pos++);
    if (shift === 28 && (b & 0xf0) !== 0) return null;
    value |= (b & 127) << shift;
    if ((b & 128) === 0) return { value: value >>> 0, pos: pos };
    shift += 7;
  }
  return null;
}

function readTagEntry(bytes, start, end, map) {
  var pos = start;
  var key = "";
  var val = "";
  while (pos < end) {
    var tag = readVarint(bytes, pos, end);
    if (!tag) return;
    pos = tag.pos;
    var field = tag.value >>> 3;
    var wire = tag.value & 7;
    if (wire === 2) {
      var len = readVarint(bytes, pos, end);
      if (!len || len.value < 0 || len.value > end - len.pos) return;
      var slice = bytes.slice(len.pos, len.pos + len.value);
      pos = len.pos + len.value;
      if (field === 1) key = slice;
      else if (field === 2) val = slice;
    } else if (wire === 0) {
      var skipped = readVarint(bytes, pos, end);
      if (!skipped) return;
      pos = skipped.pos;
    } else {
      return;
    }
  }
  if (key) map[key] = val;
}

export function decodeXtags(xtags) {
  var map = {};
  if (!xtags || typeof xtags !== "string") return map;
  var raw = xtags.trim();
  if (!raw) return map;

  if (raw.indexOf("=") !== -1 && (raw.indexOf(":") !== -1 || /^[a-z0-9_-]+=[^=]+$/i.test(raw))) {
    var parts = raw.split(":");
    for (var i = 0; i < parts.length; i++) {
      var eq = parts[i].indexOf("=");
      if (eq > 0) map[parts[i].slice(0, eq)] = parts[i].slice(eq + 1);
    }
    return map;
  }

  var bytes = decodeBase64(raw);
  if (!bytes) return map;
  var pos = 0;
  var end = bytes.length;
  while (pos < end) {
    var tag = readVarint(bytes, pos, end);
    if (!tag) break;
    pos = tag.pos;
    var wire = tag.value & 7;
    if (wire === 2) {
      var len = readVarint(bytes, pos, end);
      if (!len || len.value < 0 || len.value > end - len.pos) break;
      readTagEntry(bytes, len.pos, len.pos + len.value, map);
      pos = len.pos + len.value;
    } else if (wire === 0) {
      var skipped = readVarint(bytes, pos, end);
      if (!skipped) break;
      pos = skipped.pos;
    } else {
      break;
    }
  }
  return map;
}

export function isAiSuperResolutionFormat(format) {
  if (!format || typeof format !== "object") return false;
  var raw = typeof format.xtags === "string" ? format.xtags.trim() : "";
  if (!raw) return false;
  if (raw === "CgcKAnNyEgEx") return true;
  var tags = decodeXtags(raw);
  return tags.upscaled === "1" || tags.sr === "1";
}

export function isAutoDubbedXtags(xtags) {
  if (!xtags || typeof xtags !== "string") return false;
  var tags = decodeXtags(xtags);
  var acont = typeof tags.acont === "string" ? tags.acont.toLowerCase() : "";
  return acont === "dubbed-auto" || acont === "dubbed";
}

export function isOriginalXtags(xtags) {
  if (!xtags || typeof xtags !== "string") return false;
  var tags = decodeXtags(xtags);
  var acont = typeof tags.acont === "string" ? tags.acont.toLowerCase() : "";
  return acont === "original";
}

export function isDrcXtags(xtags) {
  if (!xtags || typeof xtags !== "string") return false;
  var tags = decodeXtags(xtags);
  return tags.drc === "1";
}

export function isVoiceBoostXtags(xtags) {
  if (!xtags || typeof xtags !== "string") return false;
  var tags = decodeXtags(xtags);
  return tags.vb === "1";
}

export function isVoiceBoostFormat(format) {
  if (!format || typeof format !== "object") return false;
  if (format.isVb === true) return true;
  if (format.audioTrack && format.audioTrack.isVb === true) return true;
  if (typeof format.xtags === "string" && isVoiceBoostXtags(format.xtags)) return true;
  return false;
}
