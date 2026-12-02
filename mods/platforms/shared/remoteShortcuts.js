// Shared remote shortcut dispatcher for TV platforms (Samsung Tizen, LG webOS).
// ES5 / Chromium 38-47 safe.
import { configRead, configWrite } from "../../config.js";
import { showToast } from "../../ui/ytUI.js";
import { showVideoDetailsModal, openShareQrModal } from "../../chunks/modalsLazy.js";
import { toggleAudioMode, cycleSleepTimer } from "../../chunks/audioModeLazy.js";
import {
  jumpToHighlight,
  undoLastSkip,
  jumpToLiveEdge,
  cycleCinemaZoom,
  cycleLoopMode,
  openChapterStrip,
  jumpNextChapter,
  jumpPrevChapter,
} from "../../chunks/watchLazy.js";
import { tryDispatchNativeCommand } from "../../shared/nativeCommand.js";
import {
  getCurrentPlayer,
  getCurrentVideo,
  getPlayerVideoId,
} from "../../shared/playerLifecycle.js";
import { t } from "../../translations/t.js";
import { isWatchPageActive, hasOpenOverlayInDom, queryOne } from "../../shared/ytSelectors.js";

export var REMOTE_SHORTCUT_ACTIONS = [
  "none",
  "toggleSponsorBlock",
  "toggle2xSpeed",
  "openVideoDetails",
  "toggleForceEnglishSubtitles",
  "toggleSubtitles",
  "queueNext",
  "queuePrev",
  "toggleAudioMode",
  "jumpToHighlight",
  "undoSponsorSkip",
  "jumpToLiveEdge",
  "cycleCinemaZoom",
  "cycleLoop",
  "openShareQr",
  "refreshFeed",
  "cycleSleepTimer",
  "openChapterStrip",
  "nextChapter",
  "prevChapter",
  "cycleWebosAudioOutput",
];

var previousNon2xSpeed = 1;

function tr(translate, key, fallback) {
  try {
    var val = translate(key);
    if (typeof val === "string" && val && val !== key) return val;
  } catch (e) {}
  return fallback;
}

export function isTextInputFocused(docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc) return false;
  var el = doc.activeElement;
  if (!el) return false;
  var tag = String(el.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  return false;
}

function isWatchActive(winOverride, docOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function") {
    return isWatchPageActive(win, doc);
  }
  if (!win || !win.location) return false;
  var hash = String(win.location.hash || "");
  return /^#\/watch(?:[?&]|$)/i.test(hash) && /[?&]v=[^&]+/.test(hash);
}

function resolveFocusedTileDetails(docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc) return null;
  var tile = null;
  if (typeof queryOne === "function") {
    tile = queryOne("focusedTile", doc);
  } else if (typeof doc.querySelector === "function") {
    try {
      tile = doc.querySelector("ytlr-tile-renderer.zylon-focus");
    } catch (e) {}
  }
  if (!tile) return null;
  var videoId = "";
  var title = "";
  var channel = "";
  if (typeof tile.getAttribute === "function") {
    videoId =
      tile.getAttribute("data-video-id") ||
      tile.getAttribute("content-id") ||
      tile.getAttribute("video-id") ||
      "";
    title = tile.getAttribute("aria-label") || tile.getAttribute("title") || "";
  }
  if (!videoId && tile.dataset && tile.dataset.videoId) {
    videoId = tile.dataset.videoId;
  }
  if (!videoId && tile.__data && tile.__data.contentId) {
    videoId = tile.__data.contentId;
  }
  if (!videoId) return null;
  return {
    videoId: videoId,
    title: title,
    channel: channel,
  };
}

function resolveVideoDetails(player, winOverride, docOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!isWatchActive(win, doc)) {
    return resolveFocusedTileDetails(doc);
  }
  var videoId = null;
  var title = "";
  var channel = "";
  if (player && typeof player.getVideoData === "function") {
    try {
      var data = player.getVideoData();
      if (data) {
        if (data.video_id) videoId = data.video_id;
        if (data.title) title = data.title;
        if (data.author) channel = data.author;
      }
    } catch (e) {}
  }
  if (!videoId && player) {
    try {
      videoId = getPlayerVideoId(player);
    } catch (e) {}
  }
  if (!videoId && win && win.location && typeof win.location.hash === "string") {
    var m = /[?&]v=([^&]+)/.exec(win.location.hash);
    if (m && m[1]) videoId = m[1];
  }
  if (!videoId) return null;
  return {
    videoId: videoId,
    title: title,
    channel: channel,
  };
}

function togglePlayerSubtitles(player, readCfg) {
  if (!player || typeof player.getOption !== "function" || typeof player.setOption !== "function") {
    return { ok: false, state: "unavailable" };
  }
  try {
    if (typeof player.loadModule === "function") {
      try {
        player.loadModule("captions");
      } catch (e) {}
    }
    var current = player.getOption("captions", "track");
    if (current && current.languageCode) {
      player.setOption("captions", "track", {});
      return { ok: true, state: "off" };
    }
    var tracks = player.getOption("captions", "tracklist");
    if (!Array.isArray(tracks) || tracks.length === 0) {
      return { ok: false, state: "unavailable" };
    }
    var prefLang = String((readCfg && readCfg("autoSubtitleLanguage")) || "en").toLowerCase();
    var chosen = null;
    for (var i = 0; i < tracks.length; i++) {
      var trItem = tracks[i];
      if (trItem && trItem.languageCode && String(trItem.languageCode).toLowerCase().indexOf(prefLang) === 0) {
        chosen = trItem;
        break;
      }
    }
    if (!chosen) chosen = tracks[0];
    player.setOption("captions", "track", chosen);
    return {
      ok: true,
      state: "on",
      label: chosen.displayName || chosen.languageCode || "CC",
    };
  } catch (e) {
    return { ok: false, state: "unavailable" };
  }
}

export function refreshFeedAction(deps) {
  var d = deps || {};
  var win = d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null;
  var doc = d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null;
  var toast = typeof d.showToast === "function" ? d.showToast : showToast;
  var translate = typeof d.t === "function" ? d.t : t;
  var dispatchCmd =
    typeof d.tryDispatchNativeCommand === "function"
      ? d.tryDispatchNativeCommand
      : tryDispatchNativeCommand;

  var hash = win && win.location ? String(win.location.hash || "") : "";
  var browseId = "FEtopics";
  var browseMatch = /^#\/browse\/([^?&/#]+)/i.exec(hash);
  if (browseMatch && browseMatch[1]) {
    browseId = browseMatch[1];
  }
  var onWatch = isWatchActive(win, doc);
  if (onWatch) {
    browseId = "FEtopics";
  }

  var dispatched = false;
  if (typeof dispatchCmd === "function") {
    try {
      var res = dispatchCmd({ browseEndpoint: { browseId: browseId } });
      dispatched = !!(res && res.dispatched);
    } catch (e) {}
  }

  if (!dispatched && win && win.location) {
    if (onWatch) {
      try {
        win.location.hash = "#/";
        dispatched = true;
      } catch (e) {}
    } else if (typeof win.location.reload === "function") {
      try {
        win.location.reload();
        dispatched = true;
      } catch (e) {}
    }
  }

  toast(
    tr(translate, "shortcuts.feedTitle", "Feed"),
    tr(translate, "shortcuts.refreshingFeed", "Refreshing feed…"),
  );
  return dispatched;
}

export function dispatchShortcutAction(actionId, deps) {
  if (!actionId || actionId === "none") return false;
  var d = deps || {};
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  var writeCfg = typeof d.configWrite === "function" ? d.configWrite : configWrite;
  var toast = typeof d.showToast === "function" ? d.showToast : showToast;
  var openDetails = typeof d.showVideoDetailsModal === "function" ? d.showVideoDetailsModal : showVideoDetailsModal;
  var nextQueue =
    typeof d.playNextInQueue === "function"
      ? d.playNextInQueue
      : function () {
          return typeof window !== "undefined" &&
            window.queuedVideos &&
            typeof window.queuedVideos.playNext === "function"
            ? window.queuedVideos.playNext()
            : false;
        };
  var prevQueue =
    typeof d.playPrevInQueue === "function"
      ? d.playPrevInQueue
      : function () {
          return typeof window !== "undefined" &&
            window.queuedVideos &&
            typeof window.queuedVideos.playPrev === "function"
            ? window.queuedVideos.playPrev()
            : false;
        };
  var getPlayer = typeof d.getCurrentPlayer === "function" ? d.getCurrentPlayer : getCurrentPlayer;
  var getVideo = typeof d.getCurrentVideo === "function" ? d.getCurrentVideo : getCurrentVideo;
  var translate = typeof d.t === "function" ? d.t : t;
  var toggleAudio =
    typeof d.toggleAudioMode === "function"
      ? d.toggleAudioMode
      : typeof toggleAudioMode === "function"
        ? toggleAudioMode
        : function () {
            return false;
          };
  var doJumpHighlight =
    typeof d.jumpToHighlight === "function"
      ? d.jumpToHighlight
      : typeof jumpToHighlight === "function"
        ? jumpToHighlight
        : function () {
            return false;
          };
  var doUndoSkip =
    typeof d.undoLastSkip === "function"
      ? d.undoLastSkip
      : typeof undoLastSkip === "function"
        ? undoLastSkip
        : function () {
            return false;
          };
  var doJumpLiveEdge =
    typeof d.jumpToLiveEdge === "function"
      ? d.jumpToLiveEdge
      : typeof jumpToLiveEdge === "function"
        ? jumpToLiveEdge
        : function () {
            return false;
          };
  var doCycleCinemaZoom =
    typeof d.cycleCinemaZoom === "function"
      ? d.cycleCinemaZoom
      : typeof cycleCinemaZoom === "function"
        ? cycleCinemaZoom
        : function () {
            return false;
          };
  var doCycleLoop =
    typeof d.cycleLoopMode === "function"
      ? d.cycleLoopMode
      : typeof cycleLoopMode === "function"
        ? cycleLoopMode
        : function () {
            return false;
          };
  var doCycleSleepTimer =
    typeof d.cycleSleepTimer === "function"
      ? d.cycleSleepTimer
      : typeof cycleSleepTimer === "function"
        ? cycleSleepTimer
        : function () {
            return false;
          };
  var doRefreshFeed =
    typeof d.refreshFeedAction === "function"
      ? d.refreshFeedAction
      : refreshFeedAction;
  var doOpenChapterStrip =
    typeof d.openChapterStrip === "function"
      ? d.openChapterStrip
      : typeof openChapterStrip === "function"
        ? openChapterStrip
        : function () {
            return false;
          };
  var doNextChapter =
    typeof d.jumpNextChapter === "function"
      ? d.jumpNextChapter
      : typeof jumpNextChapter === "function"
        ? jumpNextChapter
        : function () {
            return false;
          };
  var doPrevChapter =
    typeof d.jumpPrevChapter === "function"
      ? d.jumpPrevChapter
      : typeof jumpPrevChapter === "function"
        ? jumpPrevChapter
        : function () {
            return false;
          };
  var doCycleWebosAudioOutput =
    typeof d.cycleWebosAudioOutput === "function"
      ? d.cycleWebosAudioOutput
      : function () {
          return typeof window !== "undefined" && typeof window.__axotubeCycleWebosAudioOutput === "function"
            ? window.__axotubeCycleWebosAudioOutput()
            : false;
        };
  var doOpenShareQr =
    typeof d.openShareQrModal === "function"
      ? d.openShareQrModal
      : typeof openShareQrModal === "function"
        ? openShareQrModal
        : function () {
            return false;
          };

  if (actionId === "toggleSponsorBlock") {
    var nextSb = !readCfg("enableSponsorBlock");
    writeCfg("enableSponsorBlock", nextSb);
    toast(
      "SponsorBlock",
      nextSb
        ? tr(translate, "shortcuts.sponsorBlockEnabled", "SponsorBlock enabled")
        : tr(translate, "shortcuts.sponsorBlockDisabled", "SponsorBlock disabled"),
    );
    return true;
  }

  if (actionId === "toggle2xSpeed") {
    if (!isWatchActive(d.window, d.document)) {
      toast("Playback Speed", tr(translate, "shortcuts.watchOnly", "Available while watching a video"));
      return false;
    }
    var video = getVideo();
    var currentSpeed = Number(readCfg("videoSpeed")) || 1;
    if (video && typeof video.playbackRate === "number" && video.playbackRate > 0) {
      currentSpeed = video.playbackRate;
    }
    var nextSpeed;
    if (Math.abs(currentSpeed - 2) < 0.05) {
      nextSpeed = previousNon2xSpeed && Math.abs(previousNon2xSpeed - 2) >= 0.05 ? previousNon2xSpeed : 1;
    } else {
      previousNon2xSpeed = currentSpeed > 0 ? currentSpeed : 1;
      nextSpeed = 2;
    }
    writeCfg("videoSpeed", nextSpeed);
    if (video) {
      try {
        video.playbackRate = nextSpeed;
      } catch (e) {}
    }
    toast("Playback Speed", nextSpeed + "x");
    return true;
  }

  if (actionId === "openVideoDetails") {
    var docForDetails = d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null;
    if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(docForDetails)) {
      return false;
    }
    var playerForDetails = getPlayer();
    var details = resolveVideoDetails(playerForDetails, d.window, docForDetails);
    if (!details) {
      toast(
        "Video Details",
        tr(translate, "shortcuts.videoDetailsUnavailable", "No active video for details"),
      );
      return false;
    }
    openDetails(details);
    toast("Video Details", details.title || details.videoId);
    return true;
  }

  if (actionId === "toggleForceEnglishSubtitles") {
    var nextForceEn = !readCfg("autoSubtitleForceEnglishAuto");
    writeCfg("autoSubtitleForceEnglishAuto", nextForceEn);
    toast(
      "English Subtitles",
      nextForceEn
        ? tr(translate, "shortcuts.forceEnglishOn", "Force English subtitles enabled")
        : tr(translate, "shortcuts.forceEnglishOff", "Force English subtitles disabled"),
    );
    return true;
  }

  if (actionId === "toggleSubtitles") {
    if (!isWatchActive(d.window, d.document)) {
      toast(
        "Subtitles",
        tr(translate, "shortcuts.subtitlesUnavailable", "No subtitles available"),
      );
      return false;
    }
    var playerForSub = getPlayer();
    var subResult = togglePlayerSubtitles(playerForSub, readCfg);
    if (!subResult.ok) {
      toast(
        "Subtitles",
        tr(translate, "shortcuts.subtitlesUnavailable", "No subtitles available"),
      );
      return false;
    }
    toast(
      "Subtitles",
      subResult.state === "on"
        ? tr(translate, "shortcuts.subtitlesOn", "Subtitles on") +
            (subResult.label ? " (" + subResult.label + ")" : "")
        : tr(translate, "shortcuts.subtitlesOff", "Subtitles off"),
    );
    return true;
  }

  if (actionId === "queueNext") {
    var advanced = false;
    try {
      advanced = !!nextQueue();
    } catch (e) {}
    if (!advanced) {
      var playerForNext = getPlayer();
      if (playerForNext && typeof playerForNext.nextVideo === "function") {
        try {
          playerForNext.nextVideo();
          advanced = true;
        } catch (e) {}
      }
    }
    toast(
      "Queue",
      advanced
        ? tr(translate, "shortcuts.queueNext", "Playing next video")
        : tr(translate, "shortcuts.queueEmpty", "No queued video available"),
    );
    return advanced;
  }

  if (actionId === "queuePrev") {
    var rewound = false;
    try {
      rewound = !!prevQueue();
    } catch (e) {}
    if (!rewound) {
      var playerForPrev = getPlayer();
      if (playerForPrev && typeof playerForPrev.previousVideo === "function") {
        try {
          playerForPrev.previousVideo();
          rewound = true;
        } catch (e) {}
      }
    }
    toast(
      "Queue",
      rewound
        ? tr(translate, "shortcuts.queuePrev", "Playing previous video")
        : tr(translate, "shortcuts.queueEmpty", "No queued video available"),
    );
    return rewound;
  }

  if (actionId === "toggleAudioMode") {
    if (readCfg("enableAudioOnlyMode") === false) {
      toast(
        "OLED Audio-Only Mode",
        tr(translate, "shortcuts.audioModeDisabled", "OLED Audio-Only Mode is disabled"),
      );
      return false;
    }
    toggleAudio();
    return true;
  }

  if (actionId === "jumpToHighlight") {
    if (!isWatchActive(d.window, d.document)) {
      toast(
        "SponsorBlock",
        tr(translate, "sponsorblock.toasts.noHighlight", "No highlight found for this video"),
      );
      return false;
    }
    return !!doJumpHighlight();
  }

  if (actionId === "undoSponsorSkip") {
    if (!isWatchActive(d.window, d.document)) {
      toast(
        "SponsorBlock",
        tr(translate, "shortcuts.noSkipToUndo", "No recent skip to undo"),
      );
      return false;
    }
    var undone = !!doUndoSkip();
    if (!undone) {
      toast(
        "SponsorBlock",
        tr(translate, "shortcuts.noSkipToUndo", "No recent skip to undo"),
      );
    }
    return undone;
  }

  if (actionId === "jumpToLiveEdge") {
    if (!isWatchActive(d.window, d.document)) {
      toast(
        "Live",
        tr(translate, "live.notLive", "Not watching a live stream"),
      );
      return false;
    }
    return !!doJumpLiveEdge();
  }

  if (actionId === "cycleCinemaZoom") {
    if (!isWatchActive(d.window, d.document)) {
      toast("Cinema Zoom", tr(translate, "shortcuts.watchOnly", "Available while watching a video"));
      return false;
    }
    doCycleCinemaZoom(d);
    return true;
  }

  if (actionId === "cycleLoop") {
    if (!isWatchActive(d.window, d.document)) {
      toast("Loop", tr(translate, "shortcuts.watchOnly", "Available while watching a video"));
      return false;
    }
    doCycleLoop(d);
    return true;
  }

  if (actionId === "openShareQr") {
    var docForQr = d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null;
    if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(docForQr)) {
      return false;
    }
    var playerForQr = getPlayer();
    var qrDetails = resolveVideoDetails(playerForQr, d.window, docForQr);
    if (!qrDetails || !qrDetails.videoId) {
      toast("Share Video", tr(translate, "shareQr.noVideo", "No active video to share"));
      return false;
    }
    return !!doOpenShareQr(qrDetails, { window: d.window, document: docForQr });
  }

  if (actionId === "refreshFeed") {
    return !!doRefreshFeed(d);
  }

  if (actionId === "cycleSleepTimer") {
    doCycleSleepTimer(d);
    return true;
  }

  if (actionId === "openChapterStrip") {
    if (!isWatchActive(d.window, d.document)) {
      toast("Chapters", tr(translate, "shortcuts.watchOnly", "Available while watching a video"));
      return false;
    }
    return !!doOpenChapterStrip(d);
  }

  if (actionId === "nextChapter") {
    if (!isWatchActive(d.window, d.document)) {
      toast("Chapters", tr(translate, "shortcuts.watchOnly", "Available while watching a video"));
      return false;
    }
    return !!doNextChapter(d);
  }

  if (actionId === "prevChapter") {
    if (!isWatchActive(d.window, d.document)) {
      toast("Chapters", tr(translate, "shortcuts.watchOnly", "Available while watching a video"));
      return false;
    }
    return !!doPrevChapter(d);
  }

  if (actionId === "cycleWebosAudioOutput") {
    var switched = !!doCycleWebosAudioOutput(d);
    if (!switched) {
      toast("Audio Output", tr(translate, "shortcuts.audioOutputUnavailable", "Audio output switch unavailable"));
    }
    return switched;
  }

  return false;
}
