import { configRead, configChangeEmitter } from "../config.js";
import { getCurrentPlayer, getCurrentVideo, watchVideoId, PlayerController, onWatchEnter, onWatchLeave } from "../shared/playerLifecycle.js";
import { debugLog } from "../shared/debugLog.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";

import { subscribeRoute } from "../shared/eventBus.js";
import { scheduleTimeout } from "../shared/scheduler.js";
// Turns captions on when a video starts, in the language chosen in settings.
// A manual track in that language is preferred. An auto-generated track is used only when no
// manual one exists and auto-generated is allowed. When autoSubtitleForceEnglishAuto is enabled
// (independently of enableAutoSubtitles, or taking priority when both are enabled), an English
// auto-generated (ASR) track is preferred, falling back to an English manual track or
// auto-translating a translatable track to English.
//
// A caption track object carries the caption source of one video. A track from another video
// can share a language code with this one, so the track is never reused: it is always taken from
// the list of the video that is playing. It is set once when the video is known, and once more
// when playback starts, because the player can reset it at that point. Captions the viewer
// turned off (an empty track) stay off unless forceEnglishAuto is enabled.

var MAX_ATTEMPTS = 15;
var RETRY_MS = 1000;
var POST_APPLY_VERIFY_MS = 1200;
var LATE_VERIFY_MS = 3000;

var generation = 0;
function runAfter(fn, ms) {
  return typeof scheduleTimeout === "function" ? scheduleTimeout(fn, ms) : setTimeout(fn, ms);
}
var activeVideoId = null;
var activeRefreshCleanup = null;
var lastAppliedVideoId = null;
var lastAppliedTrack = null;

var TRANSLATION_LANGUAGE_NAMES = {
  en: "English",
};

function baseLanguage(code) {
  return String(code || "").toLowerCase().split("-")[0];
}

export function isAsrTrack(track) {
  if (!track) return false;
  if (String(track.kind || "").toLowerCase() === "asr") return true;
  var vss = String(track.vss_id || track.vssId || "");
  return /^a\./.test(vss);
}

function cloneTrackWithTranslation(track, languageCode, languageName) {
  var copy = {};
  for (var key in track) {
    if (Object.prototype.hasOwnProperty.call(track, key)) {
      copy[key] = track[key];
    }
  }
  var resolvedName =
    languageName ||
    TRANSLATION_LANGUAGE_NAMES[baseLanguage(languageCode)] ||
    String(languageCode || "");
  copy.translationLanguage = {
    languageCode: languageCode,
    languageName: resolvedName,
  };
  return copy;
}

export function chooseTrack(tracks, language, allowAuto, forceEnglishAuto) {
  if (!Array.isArray(tracks) || !tracks.length) return null;

  if (forceEnglishAuto) {
    var enMatches = tracks.filter(function (track) {
      return track && baseLanguage(track.languageCode) === "en";
    });
    var enAsr = null;
    var enManual = null;
    for (var i = 0; i < enMatches.length; i++) {
      if (isAsrTrack(enMatches[i])) {
        if (!enAsr) enAsr = enMatches[i];
      } else if (!enManual) {
        enManual = enMatches[i];
      }
    }
    if (enAsr) return enAsr;
    if (enManual) return enManual;
    for (var j = 0; j < tracks.length; j++) {
      var candidate = tracks[j];
      if (
        candidate &&
        (candidate.is_translateable || candidate.is_translatable || candidate.isTranslatable)
      ) {
        return cloneTrackWithTranslation(candidate, "en", "English");
      }
    }
    return null;
  }

  var matches = tracks.filter(function (track) {
    return track && baseLanguage(track.languageCode) === language;
  });
  var manual = null;
  var autoTrack = null;
  for (var k = 0; k < matches.length; k++) {
    if (!isAsrTrack(matches[k])) {
      if (!manual) manual = matches[k];
    } else if (!autoTrack) {
      autoTrack = matches[k];
    }
  }
  if (manual) return manual;
  if (allowAuto) return autoTrack || null;
  return null;
}

export function tracksMatch(a, b) {
  if (!a || !b) return false;
  if (baseLanguage(a.languageCode) !== baseLanguage(b.languageCode)) return false;
  var aVss = String(a.vss_id || a.vssId || "");
  var bVss = String(b.vss_id || b.vssId || "");
  if (aVss && bVss && aVss !== bVss) return false;
  if (!aVss || !bVss) {
    if (isAsrTrack(a) !== isAsrTrack(b)) return false;
  }
  var aTl = a.translationLanguage && a.translationLanguage.languageCode ? baseLanguage(a.translationLanguage.languageCode) : "";
  var bTl = b.translationLanguage && b.translationLanguage.languageCode ? baseLanguage(b.translationLanguage.languageCode) : "";
  return aTl === bTl;
}

function describe(track) {
  if (!track) return "none";
  var kind = isAsrTrack(track) ? "asr" : track.kind || "manual";
  var tl =
    track.translationLanguage && track.translationLanguage.languageCode
      ? "->" + track.translationLanguage.languageCode
      : "";
  return (track.languageCode || "?") + "/" + kind + tl;
}

function playerVideoId(player) {
  try {
    var data = player && typeof player.getVideoData === "function" ? player.getVideoData() : null;
    return data && data.video_id ? data.video_id : null;
  } catch (e) {
    if (typeof reportNonFatal === "function") reportNonFatal("autoSubtitles:getVideoData", e);
    return null;
  }
}

var manualOverrideVideoIds = {};

export function markManualSubtitleAction(videoId, disabled) {
  var vid = videoId ? String(videoId) : "";
  if (!vid) return false;
  if (disabled === false) {
    delete manualOverrideVideoIds[vid];
    if (typeof window !== "undefined" && window && window.__axotubeUserCaptionOffVideoId === vid) {
      window.__axotubeUserCaptionOffVideoId = null;
    }
    return false;
  }
  manualOverrideVideoIds[vid] = true;
  if (typeof window !== "undefined" && window) {
    window.__axotubeUserCaptionOffVideoId = vid;
  }
  return true;
}

export function isManualTrackCommand(videoId) {
  if (!videoId) return false;
  var vid = String(videoId);
  if (manualOverrideVideoIds[vid]) return true;
  if (typeof window !== "undefined" && window && window.__axotubeUserCaptionOffVideoId === vid) {
    return true;
  }
  return false;
}

export function triggerNativeCcButtonFallback(docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.querySelector !== "function") return false;
  var selectors = [
    'ytlr-toggle-button-renderer[aria-label*="Subtitles"]',
    'ytlr-toggle-button-renderer[aria-label*="Captions"]',
    'ytlr-button-renderer[aria-label*="Captions"]',
    '[idomkey*="caption"]',
    '[aria-label*="Subtitles/closed captions"]',
    'button[aria-label*="Captions"]',
  ];
  var btn = null;
  for (var i = 0; i < selectors.length; i++) {
    try {
      btn = doc.querySelector(selectors[i]);
      if (btn) break;
    } catch (e) {}
  }
  if (!btn) return false;
  if (btn.__instance && typeof btn.__instance.onSelect === "function") {
    try {
      btn.__instance.onSelect();
      return true;
    } catch (e) {}
  }
  if (typeof btn.click === "function") {
    try {
      btn.click();
      return true;
    } catch (e) {}
  }
  return false;
}

// "set": a track was set now. "done": nothing to set. "retry": the player is not ready for this
// video yet (it still reports the previous video, or its caption list is not loaded).
// refresh: only put back a track that is already set; never turn captions on (unless forceEnglishAuto is true).
export function tryEnable(player, videoId, language, allowAuto, refresh, forceEnglishAuto) {
  if (isManualTrackCommand(videoId)) return "done";
  if (!player || typeof player.getOptions !== "function" || typeof player.getOption !== "function") {
    return "retry";
  }
  var reported = playerVideoId(player);
  if (videoId && reported && reported !== videoId) return "retry";
  // Load the captions module BEFORE checking getOptions(): on YouTube TV,
  // "captions" is often absent from getOptions() until loadModule("captions") runs.
  if (typeof player.loadModule === "function") {
    try {
      player.loadModule("captions");
    } catch (e) {
      if (typeof reportNonFatal === "function") reportNonFatal("autoSubtitles:loadModule", e);
    }
  }
  var options = player.getOptions() || [];
  if (options.indexOf("captions") === -1) return "retry";
  var current = player.getOption("captions", "track");
  if (refresh && !forceEnglishAuto && !(current && current.languageCode)) return "done";
  var rawTracks = player.getOption("captions", "tracklist", { includeAsr: true });
  var hasTracklistApi = Array.isArray(rawTracks);
  var tracks = hasTracklistApi && rawTracks.length ? rawTracks : null;
  if (!tracks) {
    var fallbackTracks = player.getOption("captions", "tracklist");
    if (Array.isArray(fallbackTracks)) hasTracklistApi = true;
    tracks = Array.isArray(fallbackTracks) ? fallbackTracks : [];
  }
  if (!tracks.length) {
    if (!refresh && !hasTracklistApi && triggerNativeCcButtonFallback()) {
      return "set";
    }
    return "retry";
  }
  var pick = chooseTrack(tracks, language, allowAuto, !!forceEnglishAuto);
  debugLog(
    "playback",
    "subtitles",
    refresh ? "refresh" : "set",
    videoId,
    "tracks=" + tracks.length,
    "current=" + describe(current),
    "pick=" + describe(pick),
  );
  if (!pick) return "done";
  // Skip redundant setOption calls when the exact same translated track is already active
  // (or already applied for this same video), preventing unnecessary /api/timedtext 429s.
  var subOn = typeof player.isSubtitlesOn === "function" ? !!player.isSubtitlesOn() : !!(current && current.languageCode);
  if (refresh && pick.translationLanguage && tracksMatch(current, pick)) {
    if (subOn) return "set";
  }
  var alreadyAppliedForVideo = !!(videoId && videoId === lastAppliedVideoId && tracksMatch(lastAppliedTrack, pick));
  if (!refresh && alreadyAppliedForVideo && tracksMatch(current, pick) && subOn) {
    return "set";
  }
  if (typeof player.setOption === "function") player.setOption("captions", "track", pick);
  if (videoId) {
    lastAppliedVideoId = videoId;
    lastAppliedTrack = pick;
  }
  if (typeof player.toggleSubtitlesOn === "function") {
    try {
      player.toggleSubtitlesOn();
    } catch (e) {
      if (typeof reportNonFatal === "function") reportNonFatal("autoSubtitles:toggleSubtitlesOn", e);
    }
    if (forceEnglishAuto && typeof player.getOption === "function" && typeof player.setOption === "function") {
      try {
        var afterToggle = player.getOption("captions", "track");
        if (!tracksMatch(afterToggle, pick)) {
          player.setOption("captions", "track", pick);
        }
      } catch (e2) {}
    }
  }
  return "set";
}

function isWatchActive() {
  var win = typeof window !== "undefined" ? window : null;
  var doc = typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function") return isWatchPageActive(win, doc);
  return !!(win && win.location && String(win.location.hash || "").indexOf("#/watch") === 0);
}

function isAutoSubtitlesActive() {
  return !!(configRead("enableAutoSubtitles") || configRead("autoSubtitleForceEnglishAuto"));
}

function settings() {
  return {
    language: configRead("autoSubtitleLanguage") || "en",
    allowAuto: !!configRead("autoSubtitleAllowAuto"),
    forceEnglishAuto: !!configRead("autoSubtitleForceEnglishAuto"),
  };
}

function detachActiveRefresh() {
  if (activeRefreshCleanup) {
    var fn = activeRefreshCleanup;
    activeRefreshCleanup = null;
    fn();
  }
}

// Once per video, when playback starts: put the video's own track back if it is set
// (or force English auto-generated captions when forceEnglishAuto is enabled).
// onApiChange only re-applies without detaching, so it never prematurely cancels the
// onStateChange(1) / onPlaybackStartExternal one-shot refresh.
function refreshOnPlaybackStart(player, videoId, currentGen) {
  detachActiveRefresh();
  if (!player || typeof player.addEventListener !== "function") return;
  var fired = false;
  var unsubPlay = null;
  var videoEl = typeof getCurrentVideo === "function" ? getCurrentVideo() : null;
  var videoTimeupdateChecked = false;
  var onVideoPlaying = function () {
    var s = settings();
    if (s.forceEnglishAuto) {
      runRefresh(false);
      schedulePostApplyVerify(videoId, currentGen);
    } else {
      runRefresh(true);
    }
  };
  var onVideoTimeupdate = function () {
    if (videoTimeupdateChecked) return;
    if (!videoEl || !(videoEl.currentTime > 0.1)) return;
    videoTimeupdateChecked = true;
    try {
      if (videoEl && typeof videoEl.removeEventListener === "function") {
        videoEl.removeEventListener("timeupdate", onVideoTimeupdate, false);
      }
    } catch (e) {}
    var s = settings();
    if (s.forceEnglishAuto) {
      runRefresh(false);
    }
  };
  var cleanup = function () {
    if (activeRefreshCleanup === cleanup) activeRefreshCleanup = null;
    if (typeof unsubPlay === "function") {
      try {
        unsubPlay();
      } catch (e) {}
      unsubPlay = null;
    }
    try {
      if (videoEl && typeof videoEl.removeEventListener === "function") {
        videoEl.removeEventListener("playing", onVideoPlaying, false);
        videoEl.removeEventListener("timeupdate", onVideoTimeupdate, false);
      }
    } catch (e) {}
    try {
      if (typeof player.removeEventListener === "function") {
        player.removeEventListener("onPlaybackStartExternal", onExternalStart);
        player.removeEventListener("onStateChange", onStateChange);
        player.removeEventListener("onApiChange", onApiChange);
      }
    } catch (e) {}
  };
  var runRefresh = function (finalize) {
    if (fired) return;
    if (currentGen !== generation || !isAutoSubtitlesActive() || !isWatchActive()) {
      fired = true;
      cleanup();
      return;
    }
    var s = settings();
    var res = tryEnable(player, videoId, s.language, s.allowAuto, true, s.forceEnglishAuto);
    if (res === "retry") return;
    if (finalize) {
      fired = true;
      cleanup();
    }
  };
  var onExternalStart = function () {
    runRefresh(true);
  };
  var onApiChange = function () {
    runRefresh(false);
  };
  var onStateChange = function (evt) {
    var state = evt && typeof evt === "object" ? evt.data : evt;
    if (state === 1) runRefresh(true);
  };
  activeRefreshCleanup = cleanup;
  player.addEventListener("onPlaybackStartExternal", onExternalStart);
  player.addEventListener("onStateChange", onStateChange);
  player.addEventListener("onApiChange", onApiChange);
  if (videoEl && typeof videoEl.addEventListener === "function") {
    try {
      videoEl.addEventListener("playing", onVideoPlaying, false);
      videoEl.addEventListener("timeupdate", onVideoTimeupdate, false);
    } catch (e) {}
  }
  if (typeof PlayerController !== "undefined" && PlayerController && typeof PlayerController.on === "function") {
    unsubPlay = PlayerController.on("play", function (evt) {
      if (!evt || !videoId || !evt.videoId || evt.videoId === videoId) {
        runRefresh(true);
      }
    });
  }
}

var retryTimerId = null;
var verifyTimerId = null;
var lateVerifyTimerId = null;
var initialized = false;
var configChangeListener = null;
var unsubVideoChange = null;
var hashChangeListener = null;
var unsubWatchEnter = null;
var unsubWatchLeave = null;

function isUserCaptionOffForVideo(videoId) {
  return isManualTrackCommand(videoId);
}

function clearVerifyTimer() {
  if (verifyTimerId !== null) {
    if (typeof verifyTimerId === "function") {
      verifyTimerId();
    } else if (typeof clearTimeout === "function") {
      clearTimeout(verifyTimerId);
    }
    verifyTimerId = null;
  }
  if (lateVerifyTimerId !== null) {
    if (typeof lateVerifyTimerId === "function") {
      lateVerifyTimerId();
    } else if (typeof clearTimeout === "function") {
      clearTimeout(lateVerifyTimerId);
    }
    lateVerifyTimerId = null;
  }
}

function clearRetryTimer() {
  if (retryTimerId !== null) {
    if (typeof retryTimerId === "function") retryTimerId();
    else if (typeof clearTimeout === "function") clearTimeout(retryTimerId);
    retryTimerId = null;
  }
  clearVerifyTimer();
}

function runVerifyPass(videoId, currentGen) {
  if (!initialized || currentGen !== generation || !isAutoSubtitlesActive() || !isWatchActive()) return;
  if (isUserCaptionOffForVideo(videoId)) return;
  var p = getCurrentPlayer();
  if (!p || typeof p.getOption !== "function") return;
  var reported = playerVideoId(p);
  if (videoId && reported && reported !== videoId) return;
  var cur = null;
  var tracks = [];
  try {
    cur = p.getOption("captions", "track");
    tracks = p.getOption("captions", "tracklist", { includeAsr: true });
    if (!Array.isArray(tracks) || !tracks.length) {
      tracks = p.getOption("captions", "tracklist") || [];
    }
  } catch (e) {}
  var s = settings();
  var pick = chooseTrack(tracks, s.language, s.allowAuto, s.forceEnglishAuto);
  var subOn = typeof p.isSubtitlesOn === "function" ? !!p.isSubtitlesOn() : !!(cur && cur.languageCode);
  if (pick && tracksMatch(cur, pick) && subOn) return;
  if (!pick && ((cur && cur.languageCode) || subOn)) return;
  tryEnable(p, videoId, s.language, s.allowAuto, false, s.forceEnglishAuto);
}

function schedulePostApplyVerify(videoId, currentGen) {
  clearVerifyTimer();
  var sched =
    typeof scheduleTimeout === "function"
      ? scheduleTimeout
      : typeof setTimeout === "function"
        ? setTimeout
        : null;
  if (!sched) return;
  verifyTimerId = sched(function () {
    verifyTimerId = null;
    runVerifyPass(videoId, currentGen);
  }, POST_APPLY_VERIFY_MS);
  if (settings().forceEnglishAuto) {
    lateVerifyTimerId = sched(function () {
      lateVerifyTimerId = null;
      runVerifyPass(videoId, currentGen);
    }, LATE_VERIFY_MS);
  }
}

function startForVideo(videoId) {
  detachActiveRefresh();
  clearRetryTimer();
  var current = ++generation;
  if (!isWatchActive()) return;
  var attempts = 0;
  var step = function () {
    retryTimerId = null;
    if (!initialized || current !== generation || !isAutoSubtitlesActive() || !isWatchActive()) return;
    var player = getCurrentPlayer();
    var s = settings();
    var result = tryEnable(player, videoId, s.language, s.allowAuto, false, s.forceEnglishAuto);
    attempts += 1;
    if (result === "retry") {
      if (attempts < MAX_ATTEMPTS) retryTimerId = runAfter(step, RETRY_MS);
      return;
    }
    if (result === "set") {
      refreshOnPlaybackStart(player, videoId, current);
      schedulePostApplyVerify(videoId, current);
    }
  };
  step();
}

function handleVideoIdChange(videoId) {
  if (videoId && videoId !== lastAppliedVideoId) {
    lastAppliedVideoId = null;
    lastAppliedTrack = null;
  }
  if (
    videoId &&
    typeof window !== "undefined" &&
    window &&
    window.__axotubeUserCaptionOffVideoId &&
    window.__axotubeUserCaptionOffVideoId !== videoId
  ) {
    window.__axotubeUserCaptionOffVideoId = null;
  }
  activeVideoId = videoId || null;
  if (!initialized) return;
  if (videoId && isWatchActive()) {
    startForVideo(videoId);
  } else {
    generation += 1;
    clearRetryTimer();
    detachActiveRefresh();
  }
}

export function initAutoSubtitles() {
  if (initialized) {
    var existingPlayer = getCurrentPlayer();
    var existingVid = playerVideoId(existingPlayer) || activeVideoId;
    if (existingVid && isAutoSubtitlesActive()) startForVideo(existingVid);
    return;
  }
  initialized = true;
  var startedDuringInit = false;

  if (!unsubVideoChange) {
    if (typeof PlayerController !== "undefined" && PlayerController && typeof PlayerController.on === "function") {
      unsubVideoChange = PlayerController.on("videoChange", function (evt) {
        handleVideoIdChange(evt && evt.videoId);
      });
      var st = PlayerController.getState ? PlayerController.getState() : null;
      if (st && st.videoId) activeVideoId = st.videoId;
    } else if (typeof watchVideoId === "function") {
      unsubVideoChange = watchVideoId(function (vidFromWatch) {
        if (vidFromWatch && isWatchActive()) startedDuringInit = true;
        handleVideoIdChange(vidFromWatch);
      });
    }
  }

  if (
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configChangeListener = function (event) {
      var key = event && event.detail && event.detail.key;
      if (
        key &&
        key !== "*" &&
        key !== "enableAutoSubtitles" &&
        key !== "autoSubtitleLanguage" &&
        key !== "autoSubtitleAllowAuto" &&
        key !== "autoSubtitleForceEnglishAuto"
      ) {
        return;
      }
      if (!isAutoSubtitlesActive()) {
        generation += 1;
        clearRetryTimer();
        detachActiveRefresh();
        return;
      }
      var player = getCurrentPlayer();
      var vid = playerVideoId(player) || activeVideoId;
      // When Force English Subtitles is turned OFF (e.g. via remote shortcut), do not
      // immediately re-enable captions if the user just turned them off for this video.
      if (key === "autoSubtitleForceEnglishAuto" && !configRead("autoSubtitleForceEnglishAuto")) {
        if (isUserCaptionOffForVideo(vid)) {
          generation += 1;
          clearRetryTimer();
          detachActiveRefresh();
          return;
        }
      }
      if (vid) startForVideo(vid);
    };
    configChangeEmitter.addEventListener("configChange", configChangeListener);
  }
  var onRouteSync = function () {
    if (!initialized) return;
    if (!isWatchActive()) {
      generation += 1;
      clearRetryTimer();
      detachActiveRefresh();
      return;
    }
    if (isAutoSubtitlesActive()) {
      var p = getCurrentPlayer();
      var v = playerVideoId(p) || activeVideoId;
      if (v) startForVideo(v);
    }
  };
  var onHashSync = function () {
    if (!initialized) return;
    var win = typeof window !== "undefined" ? window : null;
    var hash = win && win.location && typeof win.location.hash === "string" ? win.location.hash : "";
    var match = /[?&]v=([^&]+)/.exec(hash);
    var hashVid = match ? match[1] : null;
    if (hashVid && hashVid !== activeVideoId && isWatchActive()) {
      handleVideoIdChange(hashVid);
      return;
    }
    onRouteSync();
  };
  if (typeof onWatchEnter === "function" && typeof onWatchLeave === "function") {
    if (!unsubWatchEnter) unsubWatchEnter = onWatchEnter(onRouteSync);
    if (!unsubWatchLeave) unsubWatchLeave = onWatchLeave(onRouteSync);
  }
  if (typeof subscribeRoute === "function" && !hashChangeListener) {
    hashChangeListener = subscribeRoute(onHashSync);
  }
  var player = getCurrentPlayer();
  var bootHash = typeof window !== "undefined" && window && window.location && typeof window.location.hash === "string"
    ? window.location.hash
    : "";
  var bootHashMatch = /[?&]v=([^&]+)/.exec(bootHash);
  var vid = playerVideoId(player) || activeVideoId || (player && bootHashMatch ? bootHashMatch[1] : null);
  if (vid && !activeVideoId) activeVideoId = vid;
  if (vid && !startedDuringInit && isAutoSubtitlesActive() && isWatchActive()) startForVideo(vid);
}

export function destroyAutoSubtitles() {
  initialized = false;
  generation += 1;
  activeVideoId = null;
  lastAppliedVideoId = null;
  lastAppliedTrack = null;
  clearRetryTimer();
  detachActiveRefresh();
  if (typeof unsubVideoChange === "function") {
    try {
      unsubVideoChange();
    } catch (e) {}
    unsubVideoChange = null;
  }
  if (
    configChangeListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    configChangeEmitter.removeEventListener("configChange", configChangeListener);
    configChangeListener = null;
  }
  if (typeof unsubWatchEnter === "function") {
    try { unsubWatchEnter(); } catch (e) {}
    unsubWatchEnter = null;
  }
  if (typeof unsubWatchLeave === "function") {
    try { unsubWatchLeave(); } catch (e) {}
    unsubWatchLeave = null;
  }
  if (hashChangeListener && typeof window !== "undefined" && window && typeof window.removeEventListener === "function") {
    if (typeof hashChangeListener === "function") hashChangeListener();
    hashChangeListener = null;
  }
}

export const destroy = destroyAutoSubtitles;
