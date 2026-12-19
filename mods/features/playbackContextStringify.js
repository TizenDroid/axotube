// Playback fix: while stringifying a playback-context request, the no-ad flag is
// set to true, and the caller's object is restored afterwards.
export function installPlaybackStringifyFix() {
  const origStringify = JSON.stringify;
  JSON.stringify = function (value, replacer, space) {
    try {
      if (value && (value.attestationRequest || value.captionsRequested || value.settingItemIds)) {
        return origStringify.apply(this, arguments);
      }
      const playbackContext = value && value.playbackContext && value.playbackContext.contentPlaybackContext;
      if (playbackContext && !playbackContext.isInlinePlaybackNoAd) {
        const hadOwnValue = Object.prototype.hasOwnProperty.call(playbackContext, "isInlinePlaybackNoAd");
        const previousValue = playbackContext.isInlinePlaybackNoAd;
        try {
          playbackContext.isInlinePlaybackNoAd = true;
          return origStringify.apply(this, arguments);
        } finally {
          try {
            if (hadOwnValue) playbackContext.isInlinePlaybackNoAd = previousValue;
            else delete playbackContext.isInlinePlaybackNoAd;
          } catch (_restoreErr) {}
        }
      }
    } catch (_err) {
      return origStringify.apply(this, arguments);
    }
    return origStringify.apply(this, arguments);
  };
  try {
    window.JSON.stringify = JSON.stringify;
  } catch (_assignErr) {}
}
