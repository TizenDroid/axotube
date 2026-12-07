// Keeps only the preferred video codec in adaptive formats when one is available.
// Audio formats are always kept.
function matchesPreferredCodec(mimeType, preferredCodec) {
  if (!mimeType || typeof mimeType !== "string") return false;
  var lower = mimeType.toLowerCase();
  var pref = String(preferredCodec || "").toLowerCase();
  if (pref === "vp9" || pref === "vp09") {
    return lower.indexOf("vp9") !== -1 || lower.indexOf("vp09") !== -1;
  }
  return lower.indexOf(pref) !== -1;
}

export function applyStreamFormatFilter(r, preferredCodec) {
  if (!r || !r.streamingData || !r.streamingData.adaptiveFormats) return;
  if (!preferredCodec || preferredCodec === "any") return;
  const formats = r.streamingData.adaptiveFormats;
  const hasPreferredCodec = formats.find(
    (format) => format && matchesPreferredCodec(format.mimeType, preferredCodec),
  );
  if (!hasPreferredCodec) return;
  r.streamingData.adaptiveFormats = formats.filter((format) => {
    if (format && format.mimeType && format.mimeType.indexOf("audio/") === 0) return true;
    return format && matchesPreferredCodec(format.mimeType, preferredCodec);
  });
}
