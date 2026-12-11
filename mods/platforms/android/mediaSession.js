import { getQueuedVideos } from "../../core/runtimeState.js";
// Android TV MediaSession synchronization and transport control callback handler.
// Syncs active <video> playback state/metadata to AndroidBridge.updateMediaSession
// and AndroidBridge.notifyPlaybackState via unified PlayerController event bus,
// and handles window.__AXOTUBE_ANDROID_MEDIA_ACTION__.
// ES5 safe.
import { updateMediaSession, notifyPlaybackState } from "./bridge.js";
import {
  watchVideo,
  watchPlayer,
  getCurrentPlayer,
  getCurrentVideo,
  PlayerController,
} from "../../shared/playerLifecycle.js";
import { getCurrentTime, getDuration, seekTo } from "../../shared/player/controller.js";

var initialized = false;
var boundWin = null;
var boundVideo = null;
var boundPlayer = null;
var unwatchVideo = null;
var unwatchPlayer = null;
var controllerUnsubs = [];
var lastTimeSyncAt = 0;
var videoSyncListener = null;
var videoTimeUpdateListener = null;
var videoEndedListener = null;
var syncMediaFn = null;

function readMetadata(player) {
  var title = "";
  var channel = "";
  if (player && typeof player.getVideoData === "function") {
    try {
      var data = player.getVideoData();
      if (data) {
        if (data.title) title = data.title;
        if (data.author) channel = data.author;
      }
    } catch (e) {}
  }
  return { title: title, channel: channel };
}

export function initAndroidMediaSession(deps) {
  if (initialized) return false;
  var d = deps || {};
  var win = d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null;
  var watchVid = typeof d.watchVideo === "function" ? d.watchVideo : watchVideo;
  var watchPly = typeof d.watchPlayer === "function" ? d.watchPlayer : watchPlayer;
  var getPlayer = typeof d.getCurrentPlayer === "function" ? d.getCurrentPlayer : getCurrentPlayer;
  var getVideo = typeof d.getCurrentVideo === "function" ? d.getCurrentVideo : getCurrentVideo;
  var sendUpdate = typeof d.updateMediaSession === "function" ? d.updateMediaSession : updateMediaSession;
  var sendPlaybackState =
    typeof d.notifyPlaybackState === "function"
      ? d.notifyPlaybackState
      : typeof notifyPlaybackState === "function"
        ? notifyPlaybackState
        : null;
  var nextQueue =
    typeof d.playNextInQueue === "function"
      ? d.playNextInQueue
      : function () {
          var q = typeof getQueuedVideos === "function" ? getQueuedVideos() : (typeof window !== "undefined" && window.queuedVideos);
          return !!(q && typeof q.playNext === "function" && q.playNext());
        };
  var prevQueue =
    typeof d.playPrevInQueue === "function"
      ? d.playPrevInQueue
      : function () {
          var q = typeof getQueuedVideos === "function" ? getQueuedVideos() : (typeof window !== "undefined" && window.queuedVideos);
          return !!(q && typeof q.playPrev === "function" && q.playPrev());
        };
  var nowFn =
    typeof d.now === "function"
      ? d.now
      : function () {
          return Date.now();
        };
  var ctrl =
    d.playerController !== undefined
      ? d.playerController
      : typeof PlayerController !== "undefined"
        ? PlayerController
        : null;
  var useController =
    !!(ctrl && typeof ctrl.on === "function") &&
    (d.playerController !== undefined || typeof d.watchVideo !== "function");

  initialized = true;
  boundWin = win;
  lastTimeSyncAt = 0;
  controllerUnsubs = [];

  syncMediaFn = function (forcedState) {
    var st = useController && ctrl && typeof ctrl.getState === "function" ? ctrl.getState() : null;
    var video = boundVideo || (st && st.video) || getVideo();
    var player = boundPlayer || (st && st.player) || getPlayer();
    var meta = readMetadata(player);
    var state = forcedState;
    if (!state) {
      if (!video || video.ended) state = "stopped";
      else if (video.paused) state = "paused";
      else state = "playing";
    }
    var curSec = getCurrentTime({ video: video, player: player });
    var durSec = getDuration({ video: video, player: player });
    var posMs = isFinite(curSec) && curSec >= 0 ? Math.floor(curSec * 1000) : 0;
    var durMs = isFinite(durSec) && durSec > 0 ? Math.floor(durSec * 1000) : 0;
    sendUpdate(meta.title, meta.channel, state, posMs, durMs, win);
    if (sendPlaybackState) {
      try {
        sendPlaybackState(state === "playing", meta.title, win);
      } catch (e) {}
    }
  };

  videoSyncListener = function () {
    lastTimeSyncAt = nowFn();
    syncMediaFn();
  };

  videoEndedListener = function () {
    lastTimeSyncAt = nowFn();
    syncMediaFn("stopped");
  };

  videoTimeUpdateListener = function () {
    var now = nowFn();
    if (now - lastTimeSyncAt < 1000) return;
    lastTimeSyncAt = now;
    syncMediaFn();
  };

  if (useController) {
    controllerUnsubs.push(
      ctrl.on("play", function (evt) {
        if (evt && evt.video) boundVideo = evt.video;
        lastTimeSyncAt = nowFn();
        syncMediaFn("playing");
      }),
    );
    controllerUnsubs.push(
      ctrl.on("pause", function (evt) {
        if (evt && evt.video) boundVideo = evt.video;
        lastTimeSyncAt = nowFn();
        syncMediaFn("paused");
      }),
    );
    controllerUnsubs.push(
      ctrl.on("ended", function (evt) {
        if (evt && evt.video) boundVideo = evt.video;
        lastTimeSyncAt = nowFn();
        syncMediaFn("stopped");
      }),
    );
    controllerUnsubs.push(
      ctrl.on("seek", function (evt) {
        if (evt && evt.phase === "seeked") {
          if (evt.video) boundVideo = evt.video;
          lastTimeSyncAt = nowFn();
          syncMediaFn();
        }
      }),
    );
    controllerUnsubs.push(
      ctrl.on("timeTick", function (evt) {
        if (evt && evt.video) boundVideo = evt.video;
        videoTimeUpdateListener();
      }),
    );
    controllerUnsubs.push(
      ctrl.on("videoChange", function (evt) {
        boundVideo = (evt && evt.video) || null;
        boundPlayer = (evt && evt.player) || boundPlayer;
        lastTimeSyncAt = nowFn();
        syncMediaFn(boundVideo ? undefined : "stopped");
      }),
    );
    if (typeof watchPly === "function") {
      unwatchPlayer = watchPly(function (player) {
        boundPlayer = player || null;
        if (boundVideo) syncMediaFn();
      });
    }
    syncMediaFn();
  } else {
    var detachVideo = function () {
      if (!boundVideo) return;
      try {
        boundVideo.removeEventListener("playing", videoSyncListener);
        boundVideo.removeEventListener("play", videoSyncListener);
        boundVideo.removeEventListener("pause", videoSyncListener);
        boundVideo.removeEventListener("seeked", videoSyncListener);
        boundVideo.removeEventListener("loadedmetadata", videoSyncListener);
        boundVideo.removeEventListener("ended", videoEndedListener);
        boundVideo.removeEventListener("timeupdate", videoTimeUpdateListener);
      } catch (e) {}
      boundVideo = null;
    };

    var attachVideo = function (video) {
      if (video === boundVideo) return;
      detachVideo();
      if (!video || typeof video.addEventListener !== "function") {
        syncMediaFn("stopped");
        return;
      }
      boundVideo = video;
      try {
        boundVideo.addEventListener("playing", videoSyncListener);
        boundVideo.addEventListener("play", videoSyncListener);
        boundVideo.addEventListener("pause", videoSyncListener);
        boundVideo.addEventListener("seeked", videoSyncListener);
        boundVideo.addEventListener("loadedmetadata", videoSyncListener);
        boundVideo.addEventListener("ended", videoEndedListener);
        boundVideo.addEventListener("timeupdate", videoTimeUpdateListener);
      } catch (e) {}
      syncMediaFn();
    };

    var attachPlayer = function (player) {
      boundPlayer = player || null;
      if (boundVideo) syncMediaFn();
    };

    if (typeof watchVid === "function") {
      unwatchVideo = watchVid(attachVideo);
    } else {
      attachVideo(getVideo());
    }
    if (typeof watchPly === "function") {
      unwatchPlayer = watchPly(attachPlayer);
    }
  }

  if (win) {
    win.__AXOTUBE_ANDROID_MEDIA_ACTION__ = function (action, arg) {
      var video = boundVideo || getVideo();
      var player = boundPlayer || getPlayer();
      if (action === "play") {
        if (video && typeof video.play === "function") {
          try {
            var p = video.play();
            if (p && typeof p.catch === "function") p.catch(function () {});
          } catch (e) {}
        }
        return true;
      }
      if (action === "pause" || action === "stop") {
        if (video && typeof video.pause === "function") {
          try {
            video.pause();
          } catch (e) {}
        }
        if (action === "stop") syncMediaFn("stopped");
        return true;
      }
      if (action === "next") {
        var didNext = false;
        try {
          didNext = !!nextQueue();
        } catch (e) {}
        if (!didNext && player && typeof player.nextVideo === "function") {
          try {
            player.nextVideo();
            didNext = true;
          } catch (e) {}
        }
        return didNext;
      }
      if (action === "prev") {
        var didPrev = false;
        try {
          didPrev = !!prevQueue();
        } catch (e) {}
        if (!didPrev && player && typeof player.previousVideo === "function") {
          try {
            player.previousVideo();
            didPrev = true;
          } catch (e) {}
        }
        return didPrev;
      }
      if (action === "seekTo") {
        var posMs = Number(arg);
        if ((video || player) && isFinite(posMs) && posMs >= 0) {
          if (seekTo(posMs / 1000, { video: video, player: player })) {
            syncMediaFn();
            return true;
          }
        }
        return false;
      }
      return false;
    };
  }

  return true;
}

export function destroyAndroidMediaSession() {
  if (!initialized) return false;
  for (var i = 0; i < controllerUnsubs.length; i++) {
    try {
      controllerUnsubs[i]();
    } catch (e) {}
  }
  controllerUnsubs = [];
  if (typeof unwatchVideo === "function") {
    try {
      unwatchVideo();
    } catch (e) {}
    unwatchVideo = null;
  }
  if (typeof unwatchPlayer === "function") {
    try {
      unwatchPlayer();
    } catch (e) {}
    unwatchPlayer = null;
  }
  if (boundVideo && videoSyncListener) {
    try {
      boundVideo.removeEventListener("playing", videoSyncListener);
      boundVideo.removeEventListener("play", videoSyncListener);
      boundVideo.removeEventListener("pause", videoSyncListener);
      boundVideo.removeEventListener("seeked", videoSyncListener);
      boundVideo.removeEventListener("loadedmetadata", videoSyncListener);
      boundVideo.removeEventListener("ended", videoEndedListener);
      boundVideo.removeEventListener("timeupdate", videoTimeUpdateListener);
    } catch (e) {}
    boundVideo = null;
  }
  if (boundWin && boundWin.__AXOTUBE_ANDROID_MEDIA_ACTION__) {
    try {
      delete boundWin.__AXOTUBE_ANDROID_MEDIA_ACTION__;
    } catch (e) {
      boundWin.__AXOTUBE_ANDROID_MEDIA_ACTION__ = undefined;
    }
  }
  boundWin = null;
  boundPlayer = null;
  videoSyncListener = null;
  videoTimeUpdateListener = null;
  videoEndedListener = null;
  syncMediaFn = null;
  initialized = false;
  return true;
}

export var destroy = destroyAndroidMediaSession;
