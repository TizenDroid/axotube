// Playback fix: while stringifying a playback-context request, the no-ad flag is
// set to true, and the caller's object is restored afterwards. Frozen objects
// are shallow-copied in ES5 so setting the flag never throws.
function shallowCopyObj(src) {
  var out = {};
  var keys = Object.keys(src);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    out[k] = src[k];
  }
  return out;
}

function isFrozenObj(obj) {
  return typeof Object.isFrozen === "function" && Object.isFrozen(obj);
}

function stringifyWithNoAdFlag(origStringify, self, args) {
  var value = args[0];
  var playbackContext =
    value && value.playbackContext && value.playbackContext.contentPlaybackContext;
  if (!playbackContext || playbackContext.isInlinePlaybackNoAd) {
    return origStringify.apply(self, args);
  }
  if (isFrozenObj(playbackContext) || isFrozenObj(value.playbackContext) || isFrozenObj(value)) {
    var copiedCtx = shallowCopyObj(playbackContext);
    copiedCtx.isInlinePlaybackNoAd = true;
    var copiedPlayback = shallowCopyObj(value.playbackContext);
    copiedPlayback.contentPlaybackContext = copiedCtx;
    var copiedValue = shallowCopyObj(value);
    copiedValue.playbackContext = copiedPlayback;
    var copiedArgs = Array.prototype.slice.call(args);
    copiedArgs[0] = copiedValue;
    return origStringify.apply(self, copiedArgs);
  }
  var hadOwnValue = Object.prototype.hasOwnProperty.call(playbackContext, "isInlinePlaybackNoAd");
  var previousValue = playbackContext.isInlinePlaybackNoAd;
  try {
    playbackContext.isInlinePlaybackNoAd = true;
    return origStringify.apply(self, args);
  } finally {
    try {
      if (hadOwnValue) playbackContext.isInlinePlaybackNoAd = previousValue;
      else delete playbackContext.isInlinePlaybackNoAd;
    } catch (_restoreErr) {}
  }
}

export function installPlaybackStringifyFix() {
  var origStringify = JSON.stringify;
  JSON.stringify = function (value, replacer, space) {
    // Fast-path non-objects/primitives/null/unrelated payloads without touching
    // `arguments` (which prevents V8 fast-path dispatch during watch-idle telemetry).
    if (
      value === null ||
      typeof value !== "object" ||
      !value.playbackContext ||
      value.attestationRequest ||
      value.captionsRequested ||
      value.settingItemIds ||
      value.botguardData
    ) {
      return replacer === undefined && space === undefined
        ? origStringify.call(this, value)
        : origStringify.call(this, value, replacer, space);
    }
    try {
      return stringifyWithNoAdFlag(origStringify, this, arguments);
    } catch (_err) {
      return replacer === undefined && space === undefined
        ? origStringify.call(this, value)
        : origStringify.call(this, value, replacer, space);
    }
  };
  try {
    window.JSON.stringify = JSON.stringify;
  } catch (_assignErr) {}
}
