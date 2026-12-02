import { configRead, configChangeEmitter } from "../config.js";
import { getCurrentPlayer, watchVideoId, PlayerController, onWatchEnter, onWatchLeave } from "../shared/playerLifecycle.js";
import { debugLog } from "../shared/debugLog.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";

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

const MAX_ATTEMPTS = 15;
const RETRY_MS = 1000;

let generation = 0;
let activeVideoId = null;
let activeRefreshCleanup = null;

function reportErr(tag, err) {
  if (typeof reportNonFatal === "function") {
    reportNonFatal(tag, err);
  }
}

function baseLanguage(code) {
  return String(code || "").toLowerCase().split("-")[0];
}

export function isAsrTrack(track) {
  if (!track) return false;
  if (String(track.kind || "").toLowerCase() === "asr") return true;
  const vss = String(track.vss_id || track.vssId || "");
  return /^a\./.test(vss);
}

function cloneTrackWithTranslation(track, languageCode) {
  const copy = {};
  for (const key in track) {
    if (Object.prototype.hasOwnProperty.call(track, key)) {
      copy[key] = track[key];
    }
  }
  copy.translationLanguage = { languageCode: languageCode };
  return copy;
}

export function chooseTrack(tracks, language, allowAuto, forceEnglishAuto) {
  if (!Array.isArray(tracks) || !tracks.length) return null;

  if (forceEnglishAuto) {
    const enMatches = tracks.filter((track) => track && baseLanguage(track.languageCode) === "en");
    const enAsr = enMatches.find((track) => isAsrTrack(track));
    if (enAsr) return enAsr;
    const enManual = enMatches.find((track) => !isAsrTrack(track));
    if (enManual) return enManual;
    const translatable = tracks.find(
      (track) => track && (track.is_translatable || track.isTranslatable),
    );
    if (translatable) return cloneTrackWithTranslation(translatable, "en");
    return null;
  }

  const matches = tracks.filter((track) => track && baseLanguage(track.languageCode) === language);
  const manual = matches.find((track) => !isAsrTrack(track));
  if (manual) return manual;
  if (allowAuto) return matches.find((track) => isAsrTrack(track)) || null;
  return null;
}

function describe(track) {
  if (!track) return "none";
  const kind = isAsrTrack(track) ? "asr" : track.kind || "manual";
  const tl =
    track.translationLanguage && track.translationLanguage.languageCode
      ? "->" + track.translationLanguage.languageCode
      : "";
  return (track.languageCode || "?") + "/" + kind + tl;
}

function playerVideoId(player) {
  try {
    const data = player && typeof player.getVideoData === "function" ? player.getVideoData() : null;
    return data && data.video_id ? data.video_id : null;
  } catch (e) {
    reportErr("autoSubtitles:getVideoData", e);
    return null;
  }
}

// "set": a track was set now. "done": nothing to set. "retry": the player is not ready for this
// video yet (it still reports the previous video, or its caption list is not loaded).
// refresh: only put back a track that is already set; never turn captions on (unless forceEnglishAuto is true).
export function tryEnable(player, videoId, language, allowAuto, refresh, forceEnglishAuto) {
  if (!player || typeof player.getOptions !== "function" || typeof player.getOption !== "function") {
    return "retry";
  }
  const reported = playerVideoId(player);
  if (videoId && reported && reported !== videoId) return "retry";
  // Load the captions module BEFORE checking getOptions(): on YouTube TV,
  // "captions" is often absent from getOptions() until loadModule("captions") runs.
  if (typeof player.loadModule === "function") {
    try {
      player.loadModule("captions");
    } catch (e) {
      reportErr("autoSubtitles:loadModule", e);
    }
  }
  const options = player.getOptions() || [];
  if (options.indexOf("captions") === -1) return "retry";
  const current = player.getOption("captions", "track");
  if (refresh && !forceEnglishAuto && !(current && current.languageCode)) return "done";
  const tracks = player.getOption("captions", "tracklist") || [];
  if (!tracks.length) return "retry";
  const pick = chooseTrack(tracks, language, allowAuto, !!forceEnglishAuto);
  debugLog(
    "subtitles",
    refresh ? "refresh" : "set",
    videoId,
    "tracks=" + tracks.length,
    "current=" + describe(current),
    "pick=" + describe(pick),
  );
  if (!pick) return "done";
  if (typeof player.setOption === "function") player.setOption("captions", "track", pick);
  if (typeof player.toggleSubtitlesOn === "function") {
    try {
      player.toggleSubtitlesOn();
    } catch (e) {
      reportErr("autoSubtitles:toggleSubtitlesOn", e);
    }
  }
  return "set";
}

function isWatchActive() {
  var win = typeof window !== "undefined" ? window : null;
  var doc = typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function") {
    return isWatchPageActive(win, doc);
  }
  if (!win || !win.location) return false;
  var hash = String(win.location.hash || "");
  return /^#\/watch(?:[?&]|$)/i.test(hash) && /[?&]v=[^&]+/.test(hash);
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
    const fn = activeRefreshCleanup;
    activeRefreshCleanup = null;
    fn();
  }
}

// Once per video, when playback starts: put the video's own track back if it is set
// (or force English auto-generated captions when forceEnglishAuto is enabled).
function refreshOnPlaybackStart(player, videoId, currentGen) {
  detachActiveRefresh();
  if (!player || typeof player.addEventListener !== "function") return;
  let fired = false;
  let unsubPlay = null;
  const cleanup = function () {
    if (activeRefreshCleanup === cleanup) activeRefreshCleanup = null;
    if (typeof unsubPlay === "function") {
      try {
        unsubPlay();
      } catch (e) {}
      unsubPlay = null;
    }
    try {
      if (typeof player.removeEventListener === "function") {
        player.removeEventListener("onPlaybackStartExternal", onExternalStart);
        player.removeEventListener("onStateChange", onStateChange);
        player.removeEventListener("onApiChange", onApiChange);
      }
    } catch (e) {}
  };
  const runRefresh = function () {
    if (fired) return;
    if (currentGen !== generation || !isAutoSubtitlesActive() || !isWatchActive()) {
      fired = true;
      cleanup();
      return;
    }
    const s = settings();
    const res = tryEnable(player, videoId, s.language, s.allowAuto, true, s.forceEnglishAuto);
    if (res === "retry") return;
    fired = true;
    cleanup();
  };
  const onExternalStart = function () {
    runRefresh();
  };
  const onApiChange = function () {
    runRefresh();
  };
  const onStateChange = function (evt) {
    const state = evt && typeof evt === "object" ? evt.data : evt;
    if (state === 1) runRefresh();
  };
  activeRefreshCleanup = cleanup;
  player.addEventListener("onPlaybackStartExternal", onExternalStart);
  player.addEventListener("onStateChange", onStateChange);
  player.addEventListener("onApiChange", onApiChange);
  if (typeof PlayerController !== "undefined" && PlayerController && typeof PlayerController.on === "function") {
    unsubPlay = PlayerController.on("play", function (evt) {
      if (!evt || !videoId || !evt.videoId || evt.videoId === videoId) {
        runRefresh();
      }
    });
  }
}

let retryTimerId = null;
let initialized = false;
let configChangeListener = null;
let unsubVideoChange = null;
let hashChangeListener = null;
let unsubWatchEnter = null;
let unsubWatchLeave = null;

function clearRetryTimer() {
  if (retryTimerId !== null) {
    clearTimeout(retryTimerId);
    retryTimerId = null;
  }
}

function startForVideo(videoId) {
  detachActiveRefresh();
  clearRetryTimer();
  const current = ++generation;
  if (!isWatchActive()) return;
  let attempts = 0;
  const step = () => {
    retryTimerId = null;
    if (!initialized || current !== generation || !isAutoSubtitlesActive() || !isWatchActive()) return;
    const player = getCurrentPlayer();
    const s = settings();
    const result = tryEnable(player, videoId, s.language, s.allowAuto, false, s.forceEnglishAuto);
    attempts += 1;
    if (result === "retry") {
      if (attempts < MAX_ATTEMPTS) retryTimerId = setTimeout(step, RETRY_MS);
      return;
    }
    if (result === "set") refreshOnPlaybackStart(player, videoId, current);
  };
  step();
}

function handleVideoIdChange(videoId) {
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
    const player = getCurrentPlayer();
    const vid = playerVideoId(player) || activeVideoId;
    if (vid && isAutoSubtitlesActive()) startForVideo(vid);
    return;
  }
  initialized = true;

  if (!unsubVideoChange) {
    if (typeof PlayerController !== "undefined" && PlayerController && typeof PlayerController.on === "function") {
      unsubVideoChange = PlayerController.on("videoChange", function (evt) {
        handleVideoIdChange(evt && evt.videoId);
      });
      const st = PlayerController.getState ? PlayerController.getState() : null;
      if (st && st.videoId) activeVideoId = st.videoId;
    } else if (typeof watchVideoId === "function") {
      unsubVideoChange = watchVideoId(handleVideoIdChange);
    }
  }

  if (
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configChangeListener = (event) => {
      const key = event && event.detail && event.detail.key;
      if (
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
      const player = getCurrentPlayer();
      const vid = playerVideoId(player) || activeVideoId;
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
  if (typeof window !== "undefined" && window && typeof window.addEventListener === "function" && !hashChangeListener) {
    hashChangeListener = onHashSync;
    window.addEventListener("hashchange", hashChangeListener, false);
  }
  const player = getCurrentPlayer();
  const vid = playerVideoId(player) || activeVideoId;
  if (vid && isAutoSubtitlesActive() && isWatchActive()) startForVideo(vid);
}

export function destroyAutoSubtitles() {
  initialized = false;
  generation += 1;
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
    window.removeEventListener("hashchange", hashChangeListener, false);
    hashChangeListener = null;
  }
}

export const destroy = destroyAutoSubtitles;

if (typeof window === "undefined" || !window.__AXOTUBE_REGISTRY_MANAGED__) {
  initAutoSubtitles();
}
