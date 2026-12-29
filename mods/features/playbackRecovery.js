// When YouTube's player shows its error overlay, offer a retry from the same point.
// The blue key reloads the watch page with a start time, so playback resumes where
// it stopped. Also runs a lightweight Auto-Unstall Watchdog while playing on the
// watch page: SSAI/USDAI safe auto-skip, SABR silent HTTP 200 freeze detection,
// escalating seamless recovery (nudge -> quality/loadVideoById -> opt-in fallback),
// and 6+ hour long-session mid-stream refresh.
import { configRead, configChangeEmitter } from "../config.js";
import { t } from "../translations/t.js";
import { showToast } from "../ui/ytUI.js";
import { PlayerController, onWatchEnter, onWatchLeave } from "../shared/playerLifecycle.js";
import {
  getPlayer,
  getVideo,
  getCurrentTime,
  seekTo,
  isAdPlaying,
  isErrorState,
  setQualityRange,
  getAccumulatedWatchTime,
} from "../shared/player/controller.js";
import { isWatchPageActive, hasOpenOverlayInDom, isTextInputActive, extractVideoId } from "../shared/ytSelectors.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { subscribeDom } from "../shared/domBus.js";
import { scheduleInterval, scheduleTimeout } from "../shared/scheduler.js";
import { subscribeRoute } from "../shared/eventBus.js";
import { debugLog } from "../shared/debugLog.js";
import { detectSsaiAdState } from "./ads/player.js";
import { attemptSsaiAdRecovery, resetSsaiRecoveryStateForTests } from "./ads/fallback.js";

import {
  TV_ERROR_OVERLAY_SELECTOR,
  LIVE_EDGE_WINDOW_SEC,
  RESTRICTION_TEXT,
  parseSabrDebugInfo,
  countRecentSabrHttp200,
  getBufferedAhead,
  detectAttestationOrWebOs457,
  detectAdblockEnforcementError,
  isRestrictedError,
  getSeekableEndSec,
  isLiveStreamVideo,
  isAtLiveEdge,
} from "./playbackRecovery/detectors.js";

export {
  LIVE_EDGE_WINDOW_SEC,
  RESTRICTION_TEXT,
  parseSabrDebugInfo,
  countRecentSabrHttp200,
  detectAttestationOrWebOs457,
  detectAdblockEnforcementError,
  isRestrictedError,
  isAtLiveEdge,
};

var KEY_BLUE = 406;
var CHECK_DELAY_MS = 500;

export var AUTO_UNSTALL_POLL_MS = 2000;
export var AUTO_UNSTALL_NUDGE_MS = 8000;
export var AUTO_UNSTALL_RELOAD_MS = 15000;
export var AUTO_UNSTALL_COOLDOWN_MS = 60000;
export var SABR_SILENT_NUDGE_MS = 6000;
export var SABR_SILENT_RELOAD_MS = 12000;
export var SABR_SILENT_FALLBACK_MS = 20000;
export var AUTO_UNSTALL_FALLBACK_MS = 24000;
export var LIVE_AUTO_UNSTALL_NUDGE_MS = 45000;
export var LIVE_AUTO_UNSTALL_RELOAD_MS = 45000;
export var LIVE_AUTO_UNSTALL_FALLBACK_MS = 60000;
export var LONG_SESSION_REFRESH_MS = 330 * 60 * 1000; // 5.5 hours (330 min)
export var IPV6_TIP_COOLDOWN_MS = 600000; // 10 minutes

var UNSTALL_STORAGE_KEY = "axotube_unstall_reload";
var IPV6_TIP_STORAGE_KEY = "axotube_ipv6_tip_ts";

var retryArmed = false;
var checkTimer = null;
var startTimer = null;
var destroyed = false;
var bodyObserver = null;
var unsubVideoChange = null;
var unsubWatchEnter = null;
var unsubWatchLeave = null;
var fallbackHashAttached = false;
var unregisterKeys = null;
var fallbackKeyAttached = false;
var configListener = null;

// Auto-Unstall Watchdog + SABR Silent Freeze + Long-Session state
var unstallTimer = null;
var boundVideo = null;
var lastObservedVideoId = null;
var enforcementReloadedVideoId = null;
var lastObservedTime = null;
var stallStartedAt = null;
var nudgedThisStall = false;
var softReinitThisStall = false;
var unstuckLadderStep = 0;
var unstuckLadderLastAction = null;
var unstuckLadderHistory = [];
var lastReloadAtByVideo = {};
var sabrStallCountByVideo = {};
var lastIpv6TipAt = 0;
var sessionStartedAt = 0;
var lastSessionRefreshAt = 0;

function currentSeconds() {
  var ct = getCurrentTime();
  if (typeof ct !== "number" || !isFinite(ct)) return 0;
  return Math.max(0, Math.floor(ct));
}

function formatTime(seconds) {
  var m = Math.floor(seconds / 60);
  var s = seconds % 60;
  return m + ":" + (s < 10 ? "0" + s : String(s));
}

// The TV's YouTube keeps its place in the hash, for example #/watch?v=ID. Returns
// that hash with t set to the given seconds, or null when this is not a watch page.
function hashWithStartTime(hash, seconds, appendSuffix) {
  var q = hash.indexOf("?");
  if (q === -1 || !/\/watch$/.test(hash.slice(0, q))) return null;
  var parts = hash.slice(q + 1).split("&").filter(function (part) {
    return part && part.split("=")[0] !== "t";
  });
  parts.push("t=" + seconds + (appendSuffix ? "s" : ""));
  return hash.slice(0, q + 1) + parts.join("&");
}

function extractVideoIdFromHash(hash) {
  if (typeof extractVideoId === "function") return extractVideoId(hash);
  var m = /[?&]v=([^&]+)/.exec(String(hash || ""));
  return m ? m[1] : null;
}

function errorVisible() {
  if (isErrorState()) return true;
  if (typeof document === "undefined" || !document || typeof document.querySelector !== "function") {
    return false;
  }
  var el = document.querySelector(TV_ERROR_OVERLAY_SELECTOR);
  if (!el) return false;
  if (el.hidden === true) return false;
  if (el.style && (el.style.display === "none" || el.style.visibility === "hidden")) return false;
  if (typeof el.getAttribute === "function" && el.getAttribute("aria-hidden") === "true") return false;
  return el.offsetWidth > 0 && el.offsetHeight > 0;
}

function isWatchActive() {
  var win = typeof window !== "undefined" ? window : null;
  var doc = typeof document !== "undefined" ? document : null;
  var loc = (win && win.location) || (typeof location !== "undefined" ? location : null);
  var effectiveWin = win && win.location ? win : loc ? { location: loc, getComputedStyle: win && win.getComputedStyle } : null;
  if (typeof isWatchPageActive === "function") return isWatchPageActive(effectiveWin, doc);
  return !!(loc && String(loc.hash || "").indexOf("#/watch") === 0);
}

function isAutoUnstallEnabled() {
  if (typeof configRead === "function") {
    return configRead("enableAutoUnstall") !== false;
  }
  return true;
}

function isSsaiRecoveryEnabled() {
  if (typeof configRead === "function") {
    if (configRead("enableAdBlock") === false) return false;
    return configRead("enableSsaiRecovery") !== false;
  }
  return true;
}

function isLongSessionRefreshEnabled() {
  if (typeof configRead === "function") {
    return configRead("enableLongSessionRefresh") !== false;
  }
  return true;
}

function getSabrFallbackMode() {
  if (typeof configRead === "function") {
    var mode = configRead("sabrFallbackMode");
    if (mode === "off" || mode === "auto" || mode === "progressive360p") {
      return mode;
    }
  }
  return "auto";
}

function getLastReloadTimestamp(videoId) {
  var ts = lastReloadAtByVideo[videoId] || 0;
  try {
    if (typeof sessionStorage !== "undefined" && sessionStorage && typeof sessionStorage.getItem === "function") {
      var raw = sessionStorage.getItem(UNSTALL_STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.id === videoId && typeof parsed.ts === "number" && parsed.ts > ts) {
          ts = parsed.ts;
        }
      }
    }
  } catch (e) {}
  return ts;
}

function recordReloadTimestamp(videoId, now) {
  lastReloadAtByVideo[videoId] = now;
  try {
    if (typeof sessionStorage !== "undefined" && sessionStorage && typeof sessionStorage.setItem === "function") {
      sessionStorage.setItem(UNSTALL_STORAGE_KEY, JSON.stringify({ id: videoId, ts: now }));
    }
  } catch (e) {}
}


export function maybeShowIpv6TipToast(reason, nowOverride) {
  var now = typeof nowOverride === "number" ? nowOverride : Date.now();
  var lastTs = lastIpv6TipAt;
  try {
    if (typeof sessionStorage !== "undefined" && sessionStorage && typeof sessionStorage.getItem === "function") {
      var stored = Number(sessionStorage.getItem(IPV6_TIP_STORAGE_KEY) || "0");
      if (isFinite(stored) && stored > lastTs) lastTs = stored;
    }
  } catch (e) {}
  if (lastTs > 0 && now - lastTs < IPV6_TIP_COOLDOWN_MS) {
    return false;
  }
  lastIpv6TipAt = now;
  try {
    if (typeof sessionStorage !== "undefined" && sessionStorage && typeof sessionStorage.setItem === "function") {
      sessionStorage.setItem(IPV6_TIP_STORAGE_KEY, String(now));
    }
  } catch (e2) {}
  try {
    var appName = typeof t === "function" ? t("app.name") : "AxoTube";
    showToast(
      appName,
      "Repeated SABR/attestation stall (" + (reason || "#457") + "). Disabling IPv6 in TV Network Settings often resolves this.",
      null
    );
  } catch (e3) {}
  return true;
}



function hashWithoutStartTime(hash) {
  var q = hash.indexOf("?");
  if (q === -1 || !/\/watch$/.test(hash.slice(0, q))) return null;
  var parts = hash.slice(q + 1).split("&").filter(function (part) {
    return part && part.split("=")[0] !== "t";
  });
  return hash.slice(0, q + 1) + parts.join("&");
}

function reloadAtTimestamp(player, videoId, sec, hash, loc, extraOpts) {
  var opts = extraOpts || {};
  var omitStartTime = !!opts.liveEdge;
  if (player && typeof player.loadVideoById === "function" && videoId && videoId !== "__watch__") {
    try {
      if (omitStartTime) {
        var livePayload = { videoId: videoId };
        if (opts.suggestedQuality) livePayload.suggestedQuality = opts.suggestedQuality;
        player.loadVideoById(livePayload);
      } else if (opts.suggestedQuality) {
        player.loadVideoById({
          videoId: videoId,
          startSeconds: sec,
          suggestedQuality: opts.suggestedQuality,
        });
      } else {
        player.loadVideoById(videoId, sec);
      }
      return "loadVideoById";
    } catch (eLoad) {}
  }
  var nextHash = omitStartTime ? hashWithoutStartTime(hash) : hashWithStartTime(hash, sec, true);
  if (nextHash && loc) {
    loc.hash = nextHash;
  } else if (videoId && videoId !== "__watch__" && loc) {
    loc.hash = omitStartTime ? "#/watch?v=" + videoId : "#/watch?v=" + videoId + "&t=" + sec + "s";
  }
  if (typeof window !== "undefined" && window && window.location && typeof window.location.reload === "function") {
    window.location.reload();
  }
  return "pageReload";
}

export function applySabrFallbackMode(mode, ctx) {
  if (!mode || mode === "off") return null;
  var c = ctx || {};
  var player = c.player || null;
  var videoId = c.videoId || "__watch__";
  var sec = typeof c.seconds === "number" ? Math.max(0, Math.floor(c.seconds)) : 0;
  var now = typeof c.now === "number" ? c.now : Date.now();
  var win = typeof window !== "undefined" ? window : null;

  if (mode === "progressive360p") {
    if (win) {
      win.__AXOTUBE_SABR_FORCE_ITAG__ = 18;
      try {
        if (win.sessionStorage && typeof win.sessionStorage.setItem === "function") {
          win.sessionStorage.setItem(
            "axotube_sabr_force_itag18",
            JSON.stringify({ videoId: videoId, ts: now })
          );
        }
      } catch (e0) {}
    }
    if (typeof setQualityRange === "function") {
      try {
        setQualityRange("medium", "medium", { player: player });
      } catch (e1) {}
    }
    reloadAtTimestamp(player, videoId, sec, c.hash || "", c.loc || null, { suggestedQuality: "medium" });
    return "progressive360p";
  }

  if (mode === "auto") {
    if (c.isAttestation) {
      maybeShowIpv6TipToast("ATTESTATION_REQUIRED", now);
    } else if (c.stallCount >= 2) {
      maybeShowIpv6TipToast("SABR stall #" + c.stallCount, now);
      if (typeof setQualityRange === "function") {
        try {
          setQualityRange("medium", "medium", { player: player });
        } catch (e2) {}
      }
    }
    reloadAtTimestamp(player, videoId, sec, c.hash || "", c.loc || null, {});
    return "auto";
  }

  return null;
}

export function checkLongSessionRefresh(nowOverride, ctx) {
  if (!isLongSessionRefreshEnabled()) return false;
  var now = typeof nowOverride === "number" ? nowOverride : Date.now();
  if (sessionStartedAt <= 0) {
    sessionStartedAt = now;
    return false;
  }
  if (lastSessionRefreshAt > 0 && now - lastSessionRefreshAt < AUTO_UNSTALL_COOLDOWN_MS) {
    return false;
  }
  var c = ctx || {};
  var player = c.player || null;
  var video = c.video || null;
  var uptimeMs = now - sessionStartedAt;
  if (typeof getAccumulatedWatchTime === "function" && player) {
    try {
      var wtSec = getAccumulatedWatchTime({ player: player });
      if (typeof wtSec === "number" && wtSec * 1000 > uptimeMs) {
        uptimeMs = wtSec * 1000;
      }
    } catch (e) {}
  }
  var sabrNet = c.sabrNet || countRecentSabrHttp200(now, 60000);
  var atBoundary =
    !!sabrNet.expiringSoon ||
    (video && typeof video.readyState === "number" && video.readyState < 3) ||
    !!c.forceBoundary;

  if (uptimeMs >= LONG_SESSION_REFRESH_MS && atBoundary) {
    lastSessionRefreshAt = now;
    sessionStartedAt = now;
    var sec = typeof c.seconds === "number" ? Math.max(0, Math.floor(c.seconds)) : currentSeconds();
    reloadAtTimestamp(player, c.videoId || "__watch__", sec, c.hash || "", c.loc || null, {});
    return true;
  }
  return false;
}

function recordLadderStep(step, action, vid, time, now) {
  unstuckLadderStep = step;
  unstuckLadderLastAction = action;
  unstuckLadderHistory.push({
    step: step,
    action: action,
    videoId: vid || null,
    time: time,
    at: now,
  });
  if (unstuckLadderHistory.length > 20) {
    unstuckLadderHistory.shift();
  }
}

export function getUnstuckLadderState() {
  return {
    step: unstuckLadderStep,
    lastAction: unstuckLadderLastAction,
    videoId: lastObservedVideoId,
    stallStartedAt: stallStartedAt,
    nudged: nudgedThisStall,
    softReinit: softReinitThisStall,
    history: unstuckLadderHistory.slice(),
  };
}

function computeBoundedNudgeTarget(ct, video, player) {
  var dur = NaN;
  if (video && typeof video.duration === "number" && isFinite(video.duration) && video.duration > 0) {
    dur = video.duration;
  } else if (player && typeof player.getDuration === "function") {
    try {
      var pd = player.getDuration();
      if (typeof pd === "number" && isFinite(pd) && pd > 0) dur = pd;
    } catch (e) {}
  }
  if (isFinite(dur) && dur > 0 && ct + 0.25 >= dur - 0.05) {
    return Math.max(0, Math.round((ct - 0.1) * 100) / 100);
  }
  return ct + 0.25;
}

function resetStallState() {
  lastObservedTime = null;
  stallStartedAt = null;
  nudgedThisStall = false;
  softReinitThisStall = false;
  unstuckLadderStep = 0;
}

function stopUnstallPoll() {
  if (typeof unstallTimer === "function") {
    try {
      unstallTimer();
    } catch (e) {}
    unstallTimer = null;
  }
  resetStallState();
}

function onVideoPlay() {
  if (destroyed || !isAutoUnstallEnabled() || !isWatchActive()) return;
  startUnstallPoll();
}

function onVideoPauseOrEnd() {
  stopUnstallPoll();
}

function detachVideoListeners() {
  if (boundVideo && typeof boundVideo.removeEventListener === "function") {
    try { boundVideo.removeEventListener("play", onVideoPlay); } catch (e) {}
    try { boundVideo.removeEventListener("playing", onVideoPlay); } catch (e) {}
    try { boundVideo.removeEventListener("pause", onVideoPauseOrEnd); } catch (e) {}
    try { boundVideo.removeEventListener("ended", onVideoPauseOrEnd); } catch (e) {}
  }
  boundVideo = null;
}

function attachVideoListeners(video) {
  if (boundVideo === video) return;
  detachVideoListeners();
  boundVideo = video;
  if (boundVideo && typeof boundVideo.addEventListener === "function") {
    boundVideo.addEventListener("play", onVideoPlay);
    boundVideo.addEventListener("playing", onVideoPlay);
    boundVideo.addEventListener("pause", onVideoPauseOrEnd);
    boundVideo.addEventListener("ended", onVideoPauseOrEnd);
  }
}

export function checkAutoUnstallTick(nowOverride) {
  if (destroyed || !isAutoUnstallEnabled() || !isWatchActive()) {
    stopUnstallPoll();
    return "inactive";
  }
  if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(document)) {
    resetStallState();
    return "overlay";
  }
  var video = getVideo();
  if (!video || video.paused || video.ended) {
    stopUnstallPoll();
    return "not-playing";
  }
  if (video.seeking) {
    resetStallState();
    return "seeking";
  }

  var now = typeof nowOverride === "number" ? nowOverride : Date.now();
  if (sessionStartedAt <= 0) sessionStartedAt = now;

  var player = typeof getPlayer === "function" ? getPlayer() : null;
  var loc = (typeof window !== "undefined" && window && window.location) || (typeof location !== "undefined" ? location : null);
  var hash = (loc && loc.hash) || "";
  var vid = extractVideoIdFromHash(hash) || "__watch__";
  var doc = typeof document !== "undefined" ? document : null;
  if (lastObservedVideoId !== null && lastObservedVideoId !== vid) {
    resetStallState();
  }
  lastObservedVideoId = vid;

  // Never auto-retry age-restricted, region-blocked, members-only, or private video errors.
  if (isRestrictedError(player, doc)) {
    resetStallState();
    return "restricted";
  }

  var isLive = isLiveStreamVideo(video, player);
  var atLiveEdge = isLive && isAtLiveEdge(video, player);

  // 2.3 Server-Side Ad (SSAI / USDAI / SSAP) detection and bounded safe recovery.
  if (isSsaiRecoveryEnabled() && typeof detectSsaiAdState === "function" && typeof attemptSsaiAdRecovery === "function") {
    var ssaiInfo = detectSsaiAdState(player, video, doc);
    if (ssaiInfo && ssaiInfo.isSsaiAd) {
      resetStallState();
      var ssaiOutcome = attemptSsaiAdRecovery({
        player: player,
        video: video,
        doc: doc,
        now: now,
        videoId: vid,
        ssaiState: ssaiInfo,
        onReload: function (targetVid, resumeSec) {
          reloadAtTimestamp(player, targetVid, resumeSec, hash, loc, { liveEdge: atLiveEdge });
        },
      });
      return "ssai-" + ssaiOutcome;
    }
    var postAdOutcome = attemptSsaiAdRecovery({
      player: player,
      video: video,
      doc: doc,
      now: now,
      videoId: vid,
      ssaiState: ssaiInfo,
      onReload: function (targetVid, resumeSec) {
        reloadAtTimestamp(player, targetVid, resumeSec, hash, loc, { liveEdge: atLiveEdge });
      },
    });
    if (postAdOutcome === "post-ad-nudge" || postAdOutcome === "post-ad-reload" || postAdOutcome === "restored") {
      return "ssai-" + postAdOutcome;
    }
  }

  // 2.3b Bounded one-shot loadVideoById fallback on adblock enforcement error.
  if (vid && vid !== "__watch__" && enforcementReloadedVideoId !== vid && detectAdblockEnforcementError(player, doc)) {
    enforcementReloadedVideoId = vid;
    resetStallState();
    var enforceSec = Math.max(0, Math.floor(getCurrentTime({ video: video }) || 0));
    reloadAtTimestamp(player, vid, enforceSec, hash, loc, { liveEdge: atLiveEdge });
    return "enforcement-reload";
  }
  if (isAdPlaying()) {
    resetStallState();
    return "ad";
  }
  attachVideoListeners(video);

  var ct = getCurrentTime({ video: video });
  var rs = typeof video.readyState === "number" ? video.readyState : 4;

  // 2.4 Long-session 6h+ mid-stream refresh before googlevideo signatures expire.
  // Short-circuit while well below threshold to avoid polling SABR/watch-time every 2s.
  if (now - sessionStartedAt >= LONG_SESSION_REFRESH_MS) {
    if (
      checkLongSessionRefresh(now, {
        player: player,
        video: video,
        videoId: vid,
        seconds: Math.max(0, Math.floor(ct)),
        hash: hash,
        loc: loc,
        sabrNet: countRecentSabrHttp200(now, 30000),
      })
    ) {
      resetStallState();
      return "session-refreshed";
    }
  }

  // Normal forward playback: reset stall trackers & unstuck ladder without
  // parsing SABR debug info or querying buffer ranges every 2 seconds.
  if (rs >= 3 && (lastObservedTime === null || ct !== lastObservedTime)) {
    lastObservedTime = ct;
    stallStartedAt = null;
    nudgedThisStall = false;
    softReinitThisStall = false;
    unstuckLadderStep = 0;
    return "playing";
  }

  // Progress after a ladder action at readyState >= 2 also resets the ladder cleanly.
  if (rs >= 2 && unstuckLadderStep > 0 && lastObservedTime !== null && ct > lastObservedTime + 0.05) {
    lastObservedTime = ct;
    stallStartedAt = null;
    nudgedThisStall = false;
    softReinitThisStall = false;
    unstuckLadderStep = 0;
    return "playing";
  }

  var sabrInfo = parseSabrDebugInfo(player);
  var sabrNet = countRecentSabrHttp200(now, 30000);
  var bufferedAhead = getBufferedAhead(video, ct);

  // Silent freeze detection: readyState >= 2 with currentTime frozen while SABR/HTTP-200 or buffer is present.
  var isSilentFreeze =
    rs >= 2 &&
    lastObservedTime !== null &&
    ct === lastObservedTime &&
    (sabrInfo.isSabr || sabrNet.count > 0 || bufferedAhead > 0.5);

  if (rs >= 3 && !isSilentFreeze) {
    lastObservedTime = ct;
    stallStartedAt = null;
    nudgedThisStall = false;
    softReinitThisStall = false;
    unstuckLadderStep = 0;
    return "playing";
  }

  if (lastObservedTime === null || ct !== lastObservedTime) {
    lastObservedTime = ct;
    stallStartedAt = now;
    nudgedThisStall = false;
    softReinitThisStall = false;
    unstuckLadderStep = 0;
    return "stalling";
  }

  if (stallStartedAt === null) {
    stallStartedAt = now;
    return "stalling";
  }

  var isSabrSilent = isSilentFreeze && (sabrInfo.isSabr || sabrNet.count > 0);
  var nudgeThreshold = isLive
    ? LIVE_AUTO_UNSTALL_NUDGE_MS
    : isSabrSilent
      ? SABR_SILENT_NUDGE_MS
      : AUTO_UNSTALL_NUDGE_MS;
  var softReinitThreshold = isLive
    ? LIVE_AUTO_UNSTALL_RELOAD_MS
    : isSabrSilent
      ? SABR_SILENT_RELOAD_MS
      : AUTO_UNSTALL_RELOAD_MS;
  var fallbackThreshold = isLive
    ? LIVE_AUTO_UNSTALL_FALLBACK_MS
    : isSabrSilent
      ? SABR_SILENT_FALLBACK_MS
      : AUTO_UNSTALL_FALLBACK_MS;

  var stalledMs = now - stallStartedAt;

  // Step 1: Micro-seek nudge (+0.25s or -0.1s bounded within duration) to kick decoder/MSE.
  if (stalledMs >= nudgeThreshold && !nudgedThisStall) {
    nudgedThisStall = true;
    var nudgeTarget = computeBoundedNudgeTarget(ct, video, player);
    try {
      seekTo(nudgeTarget, { video: video });
      lastObservedTime = nudgeTarget;
    } catch (e) {}
    recordLadderStep(1, "micro-seek-nudge", vid, nudgeTarget, now);
    try {
      var appName = typeof t === "function" ? t("app.name") : "AxoTube";
      showToast(appName, "Unstalling playback...", null);
    } catch (e) {}
    return "nudged";
  }

  // Step 2: Soft player re-init / loadVideoById at saved currentTime (when player API is available).
  var sec = Math.max(0, Math.floor(ct));
  if (stalledMs >= softReinitThreshold && !softReinitThisStall) {
    var canSoftReinit = !!(player && vid && vid !== "__watch__" && typeof player.loadVideoById === "function");
    var isAttestation = detectAttestationOrWebOs457(player, doc);
    var fallbackMode = getSabrFallbackMode();

    if (canSoftReinit) {
      softReinitThisStall = true;
      var stallCount = (sabrStallCountByVideo[vid] || 0) + 1;
      sabrStallCountByVideo[vid] = stallCount;
      recordLadderStep(2, "soft-reinit", vid, sec, now);

      if (
        (isSabrSilent || isAttestation || stallCount >= 2) &&
        fallbackMode !== "off" &&
        (fallbackMode === "progressive360p" || isAttestation || stallCount >= 2)
      ) {
        applySabrFallbackMode(fallbackMode, {
          player: player,
          videoId: vid,
          seconds: sec,
          hash: hash,
          loc: loc,
          now: now,
          isAttestation: isAttestation,
          stallCount: stallCount,
          liveEdge: atLiveEdge,
          reason: isAttestation ? "ATTESTATION_REQUIRED" : "SABR",
        });
        return "reloaded";
      }

      try {
        if (atLiveEdge) {
          player.loadVideoById({ videoId: vid });
        } else {
          player.loadVideoById(vid, sec);
        }
        lastObservedTime = ct;
        return "reloaded";
      } catch (e2) {
        // Soft re-init failed: fall through to Step 3 clean recovery fallback.
      }
    }
  }

  // Step 3: Clean recovery fallback (reload/re-navigate to current video with timestamp) with strict cooldown.
  var shouldFallback =
    (softReinitThisStall && stalledMs >= fallbackThreshold) ||
    (!softReinitThisStall && stalledMs >= softReinitThreshold);

  if (shouldFallback) {
    var lastTs = getLastReloadTimestamp(vid);
    if (lastTs > 0 && now - lastTs < AUTO_UNSTALL_COOLDOWN_MS) {
      return "cooldown";
    }
    var escalatedFromStep2 = softReinitThisStall;
    recordReloadTimestamp(vid, now);
    recordLadderStep(3, "fallback-reload", vid, sec, now);
    resetStallState();
    sabrStallCountByVideo[vid] = (sabrStallCountByVideo[vid] || 0) + 1;

    var reloadMethod = reloadAtTimestamp(null, vid, sec, hash, loc, { forcePageReload: true, liveEdge: atLiveEdge });
    if (reloadMethod === "pageReload") {
      stopUnstallPoll();
    }
    unstuckLadderStep = 3;
    return escalatedFromStep2 ? "fallback-reloaded" : "reloaded";
  }

  return "stalling";
}

function startUnstallPoll() {
  if (destroyed || !isAutoUnstallEnabled() || !isWatchActive()) {
    stopUnstallPoll();
    return;
  }
  var video = getVideo();
  if (!video) {
    stopUnstallPoll();
    return;
  }
  attachVideoListeners(video);
  if (video.paused || video.ended) {
    stopUnstallPoll();
    return;
  }
  if (unstallTimer === null && typeof scheduleInterval === "function") {
    resetStallState();
    unstallTimer = scheduleInterval(AUTO_UNSTALL_POLL_MS, function () {
      logOutcome(checkAutoUnstallTick());
    });
  }
}

// What the watchdog did or saw, once per change. The normal states are left out.
var QUIET_OUTCOMES = ["playing", "not-playing", "inactive", "overlay", "seeking", "stalling", "cooldown"];
var lastOutcome = "";

function logOutcome(outcome) {
  if (outcome === lastOutcome) return;
  lastOutcome = outcome;
  if (!outcome || QUIET_OUTCOMES.indexOf(outcome) !== -1) return;
  if (outcome === "ad") debugLog("ads", "an ad is playing");
  else if (outcome.indexOf("ssai-") === 0) debugLog("ads", "ad inside the stream:", outcome.slice(5));
  else debugLog("playback", "recovery:", outcome);
}

export function resetAutoUnstallStateForTests() {
  stopUnstallPoll();
  detachVideoListeners();
  lastObservedVideoId = null;

  enforcementReloadedVideoId = null;
  unstuckLadderLastAction = null;
  unstuckLadderHistory = [];
  lastReloadAtByVideo = {};
  sabrStallCountByVideo = {};
  lastIpv6TipAt = 0;
  sessionStartedAt = 0;
  lastSessionRefreshAt = 0;
  if (typeof resetSsaiRecoveryStateForTests === "function") {
    resetSsaiRecoveryStateForTests();
  }
  try {
    if (typeof sessionStorage !== "undefined" && sessionStorage && typeof sessionStorage.removeItem === "function") {
      sessionStorage.removeItem(UNSTALL_STORAGE_KEY);
      sessionStorage.removeItem(IPV6_TIP_STORAGE_KEY);
    }
  } catch (e) {}
}

function arm() {
  if (retryArmed || !isWatchActive()) return;
  retryArmed = true;
  showToast(t("app.name"), t("playback.retryPrompt", { time: formatTime(currentSeconds()) }), null);
}

function retry() {
  retryArmed = false;
  var hash = hashWithStartTime(location.hash, currentSeconds(), false);
  if (hash) location.hash = hash;
  window.location.reload();
}

function checkNow() {
  checkTimer = null;
  if (errorVisible()) arm();
  else retryArmed = false;
  if (isWatchActive() && isAutoUnstallEnabled()) {
    var v = getVideo();
    if (v) {
      attachVideoListeners(v);
      if (!v.paused && !v.ended && unstallTimer === null) startUnstallPoll();
    }
  }
}

function hasErrorOverlayRelevantMutation(mutations) {
  if (!mutations || !mutations.length) return true;
  for (var i = 0; i < mutations.length; i++) {
    var m = mutations[i];
    if (!m) continue;
    if (m.type === "childList") return true;
    if (m.type === "attributes" && (m.attributeName === "class" || m.attributeName === "hidden" || m.attributeName === "aria-hidden" || m.attributeName === "style")) {
      return true;
    }
  }
  return false;
}

function scheduleCheck(mutations) {
  if (Array.isArray(mutations) && !hasErrorOverlayRelevantMutation(mutations)) return;
  if (checkTimer === null) checkTimer = scheduleTimeout(checkNow, CHECK_DELAY_MS);
}

// The error overlay exists only on the watch page, so the whole-page observer runs only there.
function syncBodyObserver() {
  if (!document.body) return;
  var onWatch = isWatchActive();
  if (!onWatch) {
    retryArmed = false;
    stopUnstallPoll();
    detachVideoListeners();
  } else if (isAutoUnstallEnabled()) {
    var v = getVideo();
    if (v) {
      attachVideoListeners(v);
      if (!v.paused && !v.ended) startUnstallPoll();
    }
  }
  if (onWatch && !bodyObserver && typeof subscribeDom === "function") {
    bodyObserver = subscribeDom(scheduleCheck, { debounceMs: 500, ignoreFocusClass: true });
  } else if (!onWatch && bodyObserver) {
    if (typeof bodyObserver === "function") {
      try {
        bodyObserver();
      } catch (e) {}
    }
    bodyObserver = null;
    if (checkTimer !== null) {
      if (typeof checkTimer === "function") checkTimer();
      checkTimer = null;
    }
  }
}

function onErrorEvent(event) {
  if (event.target && event.target.tagName === "VIDEO" && isWatchActive()) arm();
}

function onKeyDownEvent(event) {
  if (event && event.keyCode === KEY_BLUE && retryArmed) {
    if (event.isTrusted === false) return false;
    if (!isWatchActive()) {
      retryArmed = false;
      return false;
    }
    if (typeof isTextInputActive === "function" && isTextInputActive(event, document)) return false;
    if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(document)) return false;
    if (typeof event.preventDefault === "function") event.preventDefault();
    if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
    event.stopPropagation();
    retry();
    return { handled: true };
  }
  return false;
}

function start() {
  startTimer = null;
  if (destroyed) return;
  if (!document.body) {
    startTimer = scheduleTimeout(start, 200);
    return;
  }
  syncBodyObserver();
  if (typeof onWatchEnter === "function" && typeof onWatchLeave === "function") {
    if (!unsubWatchEnter) unsubWatchEnter = onWatchEnter(syncBodyObserver);
    if (!unsubWatchLeave) unsubWatchLeave = onWatchLeave(syncBodyObserver);
  } else if (typeof subscribeRoute === "function") {
    fallbackHashAttached = subscribeRoute(syncBodyObserver);
  }
  if (
    !unsubVideoChange &&
    typeof PlayerController !== "undefined" &&
    PlayerController &&
    typeof PlayerController.on === "function"
  ) {
    unsubVideoChange = PlayerController.on("videoChange", function () {
      retryArmed = false;
      lastObservedVideoId = null;

      enforcementReloadedVideoId = null;
      if (typeof resetSsaiRecoveryStateForTests === "function") {
        resetSsaiRecoveryStateForTests();
      }
      stopUnstallPoll();
      syncBodyObserver();
    });
  }
}

export function initPlaybackRecovery() {
  destroyed = false;
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("error", onErrorEvent, true);
  }
  if (typeof registerKeyHandler === "function") {
    unregisterKeys = registerKeyHandler({
      id: "playbackRecovery",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.RECOVERY : 40,
      events: ["keydown"],
      handler: onKeyDownEvent,
    });
  } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("keydown", onKeyDownEvent, true);
    fallbackKeyAttached = true;
  }
  if (
    !configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configListener = function (event) {
      if (!event || !event.detail || event.detail.key !== "enableAutoUnstall") return;
      if (destroyed) return;
      if (isAutoUnstallEnabled()) {
        if (isWatchActive()) startUnstallPoll();
      } else {
        stopUnstallPoll();
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
  start();
}

export function destroyPlaybackRecovery() {
  destroyed = true;
  retryArmed = false;
  lastObservedVideoId = null;

  enforcementReloadedVideoId = null;
  sabrStallCountByVideo = {};
  sessionStartedAt = 0;
  lastSessionRefreshAt = 0;
  if (typeof resetSsaiRecoveryStateForTests === "function") {
    resetSsaiRecoveryStateForTests();
  }
  stopUnstallPoll();
  detachVideoListeners();
  if (startTimer !== null) {
    if (typeof startTimer === "function") startTimer();
    startTimer = null;
  }
  if (checkTimer !== null) {
    if (typeof checkTimer === "function") checkTimer();
    checkTimer = null;
  }
  if (typeof bodyObserver === "function") {
    try {
      bodyObserver();
    } catch (e) {}
    bodyObserver = null;
  }
  if (typeof unsubVideoChange === "function") {
    try {
      unsubVideoChange();
    } catch (e) {}
    unsubVideoChange = null;
  }
  if (typeof unregisterKeys === "function") {
    try {
      unregisterKeys();
    } catch (e) {}
    unregisterKeys = null;
  }
  if (typeof unsubWatchEnter === "function") {
    try { unsubWatchEnter(); } catch (e) {}
    unsubWatchEnter = null;
  }
  if (typeof unsubWatchLeave === "function") {
    try { unsubWatchLeave(); } catch (e) {}
    unsubWatchLeave = null;
  }
  if (
    configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    try {
      configChangeEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
    configListener = null;
  }
  if (typeof window !== "undefined" && window && typeof window.removeEventListener === "function") {
    if (fallbackHashAttached) {
      if (typeof fallbackHashAttached === "function") fallbackHashAttached();
      fallbackHashAttached = false;
    }
    if (fallbackKeyAttached) {
      window.removeEventListener("keydown", onKeyDownEvent, true);
      fallbackKeyAttached = false;
    }
  }
  if (typeof document !== "undefined" && document && typeof document.removeEventListener === "function") {
    document.removeEventListener("error", onErrorEvent, true);
  }
}

export var destroy = destroyPlaybackRecovery;
