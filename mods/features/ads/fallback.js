import { hasOwn } from "./rules.js";
import { debugLog } from "../../shared/debugLog.js";

// Bounded fallback search. It runs only after the known paths, and only for
// large responses, so it cannot make normal responses slower. Limits:
export const FALLBACK_MAX_DEPTH = 8;
export const FALLBACK_MAX_NODES = 2000;
export const FALLBACK_MIN_TEXT_LENGTH = 10000;

// Bounded SSAI/USDAI recovery limits so auto-skip NEVER loops or stalls.
export const SSAI_MAX_RETRIES_PER_AD = 3;
export const SSAI_SKIP_COOLDOWN_MS = 4000;
export const SSAI_FAST_FORWARD_RATE = 16;

// Only exact ad keys are removed. Content items are never matched.
var ITEM_KEYS = [
  "adSlotRenderer",
  "adPlacementRenderer",
  "adActionInterstitialRenderer",
  "promoShelfRenderer",
  "tvMastheadRenderer",
  "tvMastheadAutoplayVideoRenderer",
  "inFeedAdLayoutRenderer",
  "displayAdRenderer",
  "promotedVideoRenderer",
  "promotedSparklesWebRenderer",
  "promotedSparklesTextSearchRenderer",
  "promotedSparklesTextHomeRenderer",
  "compactPromotedItemRenderer",
  "compactPromotedVideoRenderer",
  "videoDisplayFullButtonedAdRenderer",
  "pageTopAdLayoutRenderer",
  "sequenceItemInPlayerAdLayoutRenderer",
  "playerBytesSequenceItemAdLayoutRenderer",
  "aboveFeedAdLayoutRenderer",
  "belowPlayerAdLayoutRenderer",
  "playerUnderlayAdLayoutRenderer",
  "videoInterstitialButtonedCenteredLayoutRenderer",
  "videoInterstitialCenteredLayoutViewModel",
  "mealbarPromoRenderer",
  "genericPromoRenderer",
  "inVideoQrCodeRenderer",
  "inVideoQrCodeOverlayRenderer",
  "singleQuestionSurveyRenderer",
  "multiQuestionSurveyRenderer",
  "inlineSurveyRenderer",
  "surveyTriggerRenderer",
  "checkboxSurveyRenderer",
  "brandLiftSurveyRenderer",
];
var CLEAR_ARRAY_KEYS = ["adPlacements", "adSlots", "playerAds"];
var DELETE_AD_KEYS = ["ssdaiAdsConfig", "playerAdParams"];
var PLAYER_KEYS = ["adBreakHeartbeatParams", "adBreakParams"];

function hasAnyItemKey(el) {
  for (var i = 0; i < ITEM_KEYS.length; i++) {
    if (hasOwn(el, ITEM_KEYS[i])) return true;
  }
  return false;
}

/**
 * Breadth-first walk of a parsed response. Returns { removed, nodes, truncated }.
 * opts.player: also strip player tracking keys.
 */
export function boundedAdSearch(root, opts) {
  var stripPlayer = !!(opts && opts.player);
  var removed = 0;
  var nodes = 0;
  var truncated = false;
  var queue = [{ node: root, depth: 0 }];
  var head = 0;

  while (head < queue.length) {
    var cur = queue[head++];
    var node = cur.node;
    if (!node || typeof node !== "object") continue;
    if (++nodes > FALLBACK_MAX_NODES) {
      truncated = true;
      break;
    }

    if (Array.isArray(node)) {
      for (var i = node.length - 1; i >= 0; i--) {
        var el = node[i];
        if (el && typeof el === "object" && hasAnyItemKey(el)) {
          node.splice(i, 1);
          removed++;
        }
      }
      if (cur.depth < FALLBACK_MAX_DEPTH) {
        for (var j = 0; j < node.length; j++) {
          queue.push({ node: node[j], depth: cur.depth + 1 });
        }
      }
      continue;
    }

    for (var k = 0; k < CLEAR_ARRAY_KEYS.length; k++) {
      var arrKey = CLEAR_ARRAY_KEYS[k];
      if (Array.isArray(node[arrKey])) {
        if (node[arrKey].length) {
          node[arrKey] = [];
          removed++;
        }
      } else if (node[arrKey]) {
        node[arrKey] = [];
        removed++;
      }
    }
    for (var d = 0; d < DELETE_AD_KEYS.length; d++) {
      var delKey = DELETE_AD_KEYS[d];
      if (hasOwn(node, delKey)) {
        delete node[delKey];
        removed++;
      }
    }
    if (stripPlayer) {
      for (var p = 0; p < PLAYER_KEYS.length; p++) {
        if (hasOwn(node, PLAYER_KEYS[p])) {
          delete node[PLAYER_KEYS[p]];
          removed++;
        }
      }
    }

    if (cur.depth < FALLBACK_MAX_DEPTH) {
      for (var key in node) {
        if (hasOwn(node, key) && node[key] && typeof node[key] === "object") {
          queue.push({ node: node[key], depth: cur.depth + 1 });
        }
      }
    }
  }

  if (truncated) debugLog("ads", "fallback search hit node cap", FALLBACK_MAX_NODES);
  return { removed: removed, nodes: nodes, truncated: truncated };
}

// -----------------------------------------------------------------------------
// Bounded Server-Side Ad (SSAI / USDAI / SSAP) Recovery & Safe Auto-Skip
// -----------------------------------------------------------------------------

var ssaiState = {
  videoId: null,
  activeAdKey: null,
  retries: 0,
  lastAttemptAt: 0,
  fastForwarding: false,
  savedMuted: null,
  savedPlaybackRate: null,
  lastSeekTarget: null,
  seekBlocked: false,
  adEndedAt: 0,
  postAdRecoveryStage: 0,
  lastContentTime: 0,
};

export function resetSsaiRecoveryStateForTests() {
  ssaiState.videoId = null;
  ssaiState.activeAdKey = null;
  ssaiState.retries = 0;
  ssaiState.lastAttemptAt = 0;
  ssaiState.fastForwarding = false;
  ssaiState.savedMuted = null;
  ssaiState.savedPlaybackRate = null;
  ssaiState.lastSeekTarget = null;
  ssaiState.seekBlocked = false;
  ssaiState.adEndedAt = 0;
  ssaiState.postAdRecoveryStage = 0;
  ssaiState.lastContentTime = 0;
}

export function getSsaiRecoveryStateForTests() {
  return {
    activeAdKey: ssaiState.activeAdKey,
    retries: ssaiState.retries,
    lastAttemptAt: ssaiState.lastAttemptAt,
    fastForwarding: ssaiState.fastForwarding,
    savedMuted: ssaiState.savedMuted,
    savedPlaybackRate: ssaiState.savedPlaybackRate,
    seekBlocked: ssaiState.seekBlocked,
    postAdRecoveryStage: ssaiState.postAdRecoveryStage,
  };
}

function restoreAfterFastForward(video) {
  if (!ssaiState.fastForwarding) return;
  ssaiState.fastForwarding = false;
  if (video) {
    try {
      if (ssaiState.savedMuted !== null) video.muted = ssaiState.savedMuted;
    } catch (e1) {}
    try {
      video.playbackRate = ssaiState.savedPlaybackRate && ssaiState.savedPlaybackRate > 0
        ? ssaiState.savedPlaybackRate
        : 1;
    } catch (e2) {}
  }
  ssaiState.savedMuted = null;
  ssaiState.savedPlaybackRate = null;
}

function safeCurrentTime(player, video) {
  if (player && typeof player.getCurrentTime === "function") {
    try {
      var pt = player.getCurrentTime();
      if (typeof pt === "number" && isFinite(pt)) return pt;
    } catch (e) {}
  }
  if (video && typeof video.currentTime === "number" && isFinite(video.currentTime)) {
    return video.currentTime;
  }
  return 0;
}

function safeSeek(player, video, target) {
  if (!isFinite(target) || target < 0) return false;
  if (player && typeof player.seekTo === "function") {
    try {
      player.seekTo(target, true);
      return true;
    } catch (e1) {}
  }
  if (video) {
    try {
      video.currentTime = target;
      return true;
    } catch (e2) {}
  }
  return false;
}

/**
 * Attempts bounded SSAI/USDAI ad skip or mute+fast-forward fallback, and
 * recovers from post-ad black-screen/buffer stalls.
 *
 * Returns one of:
 *   "idle" | "cooldown" | "budget-exhausted" | "skipAd" | "seeked" |
 *   "fastForward" | "restored" | "post-ad-nudge" | "post-ad-reload"
 */
export function attemptSsaiAdRecovery(ctx) {
  var c = ctx || {};
  var player = c.player || null;
  var video = c.video || null;
  var now = typeof c.now === "number" ? c.now : Date.now();
  var ssai = c.ssaiState || null;
  var videoId = c.videoId || "__watch__";
  var ct = safeCurrentTime(player, video);

  if (ssaiState.videoId && videoId && ssaiState.videoId !== videoId) {
    restoreAfterFastForward(video);
    ssaiState.activeAdKey = null;
    ssaiState.retries = 0;
    ssaiState.lastAttemptAt = 0;
    ssaiState.seekBlocked = false;
    ssaiState.lastSeekTarget = null;
    ssaiState.adEndedAt = 0;
    ssaiState.postAdRecoveryStage = 0;
    ssaiState.lastContentTime = 0;
  }
  ssaiState.videoId = videoId;

  if (!ssai || !ssai.isSsaiAd) {
    var wasFastForwarding = ssaiState.fastForwarding;
    if (ssaiState.activeAdKey !== null) {
      restoreAfterFastForward(video);
      ssaiState.activeAdKey = null;
      ssaiState.retries = 0;
      ssaiState.seekBlocked = false;
      ssaiState.lastSeekTarget = null;
      ssaiState.adEndedAt = now;
      ssaiState.postAdRecoveryStage = 0;
      if (wasFastForwarding) return "restored";
    }

    // Post-ad black-screen / buffer stall recovery within 15s of SSAI ad end.
    if (
      ssaiState.adEndedAt > 0 &&
      now - ssaiState.adEndedAt <= 15000 &&
      video &&
      !video.paused &&
      !video.ended &&
      typeof video.readyState === "number" &&
      video.readyState < 3
    ) {
      if (ssaiState.postAdRecoveryStage === 0) {
        ssaiState.postAdRecoveryStage = 1;
        safeSeek(player, video, ct + 0.5);
        return "post-ad-nudge";
      }
      if (ssaiState.postAdRecoveryStage === 1 && now - ssaiState.adEndedAt >= 4000) {
        ssaiState.postAdRecoveryStage = 2;
        ssaiState.adEndedAt = 0;
        var resumeAt = Math.max(0, Math.floor(ssaiState.lastContentTime || ct));
        if (typeof c.onReload === "function") {
          try {
            c.onReload(videoId, resumeAt);
          } catch (eReload) {}
        } else if (player && typeof player.loadVideoById === "function" && videoId !== "__watch__") {
          try {
            player.loadVideoById(videoId, resumeAt);
          } catch (eLoad) {}
        }
        return "post-ad-reload";
      }
    } else if (!ssai || !ssai.isAd) {
      ssaiState.lastContentTime = ct;
      if (ssaiState.adEndedAt > 0 && video && typeof video.readyState === "number" && video.readyState >= 3) {
        ssaiState.adEndedAt = 0;
        ssaiState.postAdRecoveryStage = 0;
      }
    }
    return "idle";
  }

  // Active SSAI ad segment detected.
  var adKey =
    videoId +
    ":" +
    (ssai.cuepointEnd !== null ? String(Math.floor(ssai.cuepointEnd)) : ssai.reason || "ad");

  if (ssaiState.activeAdKey !== adKey) {
    ssaiState.activeAdKey = adKey;
    ssaiState.retries = 0;
    ssaiState.seekBlocked = false;
    ssaiState.lastSeekTarget = null;
  }

  if (ssaiState.retries >= SSAI_MAX_RETRIES_PER_AD) {
    return "budget-exhausted";
  }

  if (ssaiState.lastAttemptAt > 0 && now - ssaiState.lastAttemptAt < SSAI_SKIP_COOLDOWN_MS) {
    return "cooldown";
  }

  // Detect if previous seek was rejected by SSAI manifest (currentTime did not advance).
  if (ssaiState.lastSeekTarget !== null && ct < ssaiState.lastSeekTarget - 1) {
    ssaiState.seekBlocked = true;
  }

  ssaiState.lastAttemptAt = now;
  ssaiState.retries += 1;

  // 1. Native skipAd() if available on player.
  if (player && typeof player.skipAd === "function" && ssaiState.retries === 1) {
    try {
      player.skipAd();
      debugLog("ads", "SSAI recovery invoked player.skipAd()");
      return "skipAd";
    } catch (eSkip) {}
  }

  // 2. Seek past known cuepointEnd or adDuration when seeking is not blocked.
  var targetEnd = null;
  if (typeof ssai.cuepointEnd === "number" && isFinite(ssai.cuepointEnd) && ssai.cuepointEnd > ct) {
    targetEnd = ssai.cuepointEnd + 0.5;
  } else if (typeof ssai.adDuration === "number" && isFinite(ssai.adDuration) && ssai.adDuration > 0 && ct < ssai.adDuration) {
    targetEnd = ssai.adDuration + 0.5;
  }

  if (!ssaiState.seekBlocked && targetEnd !== null) {
    ssaiState.lastSeekTarget = targetEnd;
    if (safeSeek(player, video, targetEnd)) {
      debugLog("ads", "SSAI recovery seeked past cuepoint to", targetEnd);
      return "seeked";
    }
    ssaiState.seekBlocked = true;
  }

  // 3. Mute + fast-forward fallback when seeking is blocked or no cuepoint end is known.
  if (video) {
    if (!ssaiState.fastForwarding) {
      ssaiState.savedMuted = typeof video.muted === "boolean" ? video.muted : false;
      ssaiState.savedPlaybackRate =
        typeof video.playbackRate === "number" && video.playbackRate > 0 ? video.playbackRate : 1;
      ssaiState.fastForwarding = true;
    }
    try {
      video.muted = true;
    } catch (eMute) {}
    try {
      video.playbackRate = SSAI_FAST_FORWARD_RATE;
    } catch (eRate) {
      try {
        video.playbackRate = 8;
      } catch (eRate2) {}
    }
    debugLog("ads", "SSAI recovery engaged mute+fastForward fallback");
    return "fastForward";
  }

  return "budget-exhausted";
}
