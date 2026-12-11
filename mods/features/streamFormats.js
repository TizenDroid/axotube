// Keeps only the preferred video codec in adaptive formats when one is available.
// Audio formats are always kept. Handles nested playerResponse.streamingData and
// preserves SABR-compatible formats unless codec preference explicitly blocks them.
var KNOWN_VIDEO_CODEC_MARKERS = ["avc1", "vp9", "vp09", "av01", "hev1", "hvc1"];

function matchesPreferredCodec(mimeType, preferredCodec) {
  if (!mimeType || typeof mimeType !== "string") return false;
  var lower = mimeType.toLowerCase();
  var pref = String(preferredCodec || "").toLowerCase();
  if (pref === "vp9" || pref === "vp09") {
    return lower.indexOf("vp9") !== -1 || lower.indexOf("vp09") !== -1;
  }
  return lower.indexOf(pref) !== -1;
}

function isExplicitlyBlockedVideoCodec(mimeType, preferredCodec) {
  if (!mimeType || typeof mimeType !== "string") return false;
  var lower = mimeType.toLowerCase();
  if (lower.indexOf("audio/") === 0) return false;
  if (matchesPreferredCodec(lower, preferredCodec)) return false;
  for (var i = 0; i < KNOWN_VIDEO_CODEC_MARKERS.length; i++) {
    if (lower.indexOf(KNOWN_VIDEO_CODEC_MARKERS[i]) !== -1) {
      return true;
    }
  }
  return false;
}

function filterStreamingData(streamingData, preferredCodec) {
  if (!streamingData || !Array.isArray(streamingData.adaptiveFormats)) return;
  var formats = streamingData.adaptiveFormats;
  var hasPreferredCodec = false;
  for (var i = 0; i < formats.length; i++) {
    if (formats[i] && matchesPreferredCodec(formats[i].mimeType, preferredCodec)) {
      hasPreferredCodec = true;
      break;
    }
  }
  if (!hasPreferredCodec) return;

  var isSabr = typeof streamingData.serverAbrStreamingUrl === "string" && streamingData.serverAbrStreamingUrl.length > 0;
  streamingData.adaptiveFormats = formats.filter(function (format) {
    if (!format) return false;
    if (format.mimeType && format.mimeType.indexOf("audio/") === 0) return true;
    if (isSabr) {
      return !isExplicitlyBlockedVideoCodec(format.mimeType, preferredCodec);
    }
    return matchesPreferredCodec(format.mimeType, preferredCodec);
  });
}

export function applyStreamFormatFilter(r, preferredCodec) {
  if (!r || typeof r !== "object") return;
  if (!preferredCodec || preferredCodec === "any") return;
  if (r.streamingData) {
    filterStreamingData(r.streamingData, preferredCodec);
  }
  if (r.playerResponse && r.playerResponse.streamingData) {
    filterStreamingData(r.playerResponse.streamingData, preferredCodec);
  }
}
