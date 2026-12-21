"use strict";

var PART_STREAM_PROTECTION_STATUS = 58;
var STATUS_LABELS = {
  1: "ok",
  2: "pending",
  3: "required"
};

function readUmpVarint(buf, offset) {
  if (offset >= buf.length) return null;
  var b0 = buf[offset];
  if (b0 < 128) return { value: b0, nextOffset: offset + 1 };
  if (b0 < 192 && offset + 1 < buf.length) {
    return { value: (b0 & 0x3f) + (buf[offset + 1] << 6), nextOffset: offset + 2 };
  }
  if (b0 < 224 && offset + 2 < buf.length) {
    return { value: (b0 & 0x1f) + (buf[offset + 1] << 5) + (buf[offset + 2] << 13), nextOffset: offset + 3 };
  }
  if (b0 < 240 && offset + 3 < buf.length) {
    return { value: (b0 & 0x0f) + (buf[offset + 1] << 4) + (buf[offset + 2] << 12) + (buf[offset + 3] << 20), nextOffset: offset + 4 };
  }
  if (b0 === 240 && offset + 4 < buf.length) {
    return { value: buf[offset + 1] + (buf[offset + 2] << 8) + (buf[offset + 3] << 16) + (buf[offset + 4] * 16777216), nextOffset: offset + 5 };
  }
  return null;
}

function parseUmpProtectionStatus(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 2) return null;
  var offset = 0;
  while (offset < buf.length) {
    var partType = readUmpVarint(buf, offset);
    if (!partType) return null;
    var partSize = readUmpVarint(buf, partType.nextOffset);
    if (!partSize || partSize.value < 0) return null;
    var payloadStart = partSize.nextOffset;
    var payloadEnd = payloadStart + partSize.value;
    if (partType.value === PART_STREAM_PROTECTION_STATUS && payloadEnd <= buf.length && partSize.value >= 2) {
      for (var i = payloadStart; i < payloadEnd - 1; i++) {
        if (buf[i] === 0x08) {
          var statusCode = buf[i + 1] & 0x7f;
          var label = STATUS_LABELS[statusCode];
          if (label) {
            return { statusCode: statusCode, statusLabel: label };
          }
        }
      }
      return null;
    }
    if (payloadEnd > buf.length) return null;
    offset = payloadEnd;
  }
  return null;
}

module.exports = {
  parseUmpProtectionStatus: parseUmpProtectionStatus
};
