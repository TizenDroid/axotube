// Action handlers for shared TV remote shortcuts.
// Strictly ES5 / Chromium 38-47 safe.
import { hasOpenOverlayInDom } from "../../../shared/ytSelectors.js";
import {
  isWatchActive,
  resolveVideoDetails,
  togglePlayerSubtitles,
} from "./helpers.js";

var previousNon2xSpeed = 1;

export function executeShortcutAction(actionId, ctx) {
  var d = ctx.rawDeps;
  var readCfg = ctx.readCfg;
  var writeCfg = ctx.writeCfg;
  var toast = ctx.toast;
  var translate = ctx.translate;

  if (actionId === "toggleSponsorBlock") {
    var nextSb = !readCfg("enableSponsorBlock");
    writeCfg("enableSponsorBlock", nextSb);
    toast(
      "SponsorBlock",
      nextSb
        ? translate("shortcuts.sponsorBlockEnabled", "SponsorBlock enabled")
        : translate("shortcuts.sponsorBlockDisabled", "SponsorBlock disabled")
    );
    return true;
  }

  if (actionId === "toggle2xSpeed") {
    if (!isWatchActive(d.window, d.document)) {
      toast("Playback Speed", translate("shortcuts.watchOnly", "Available while watching a video"));
      return false;
    }
    var video = ctx.getVideo();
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
    var playerForDetails = ctx.getPlayer();
    var details = resolveVideoDetails(playerForDetails, d.window, docForDetails);
    if (!details) {
      toast(
        "Video Details",
        translate("shortcuts.videoDetailsUnavailable", "No active video for details")
      );
      return false;
    }
    ctx.openDetails(details);
    toast("Video Details", details.title || details.videoId);
    return true;
  }

  if (actionId === "toggleForceEnglishSubtitles") {
    var curLang = String(readCfg("autoSubtitleLanguage") || "en").toLowerCase().split("-")[0];
    var nextForceEn = !(readCfg("enableAutoSubtitles") && curLang === "en");
    var playerForForce = ctx.getPlayer();
    var forceVid = null;
    if (playerForForce && typeof playerForForce.getVideoData === "function") {
      try {
        var fData = playerForForce.getVideoData();
        if (fData && fData.video_id) forceVid = fData.video_id;
      } catch (e) {}
    }
    if (!nextForceEn) {
      if (typeof window !== "undefined" && window) {
        window.__axotubeUserCaptionOffVideoId = forceVid || "__force_en_off__";
      }
      if (playerForForce && isWatchActive(d.window, d.document)) {
        try {
          if (typeof playerForForce.setOption === "function") {
            playerForForce.setOption("captions", "track", {});
          }
          if (typeof playerForForce.toggleSubtitlesOff === "function") {
            playerForForce.toggleSubtitlesOff();
          }
        } catch (e) {}
      }
      writeCfg("enableAutoSubtitles", false);
    } else {
      if (typeof window !== "undefined" && window) {
        window.__axotubeUserCaptionOffVideoId = null;
      }
      writeCfg("autoSubtitleLanguage", "en");
      writeCfg("autoSubtitleAllowAuto", true);
      writeCfg("enableAutoSubtitles", true);
    }
    toast(
      "English Subtitles",
      nextForceEn
        ? translate("shortcuts.forceEnglishOn", "Force English subtitles enabled")
        : translate("shortcuts.forceEnglishOff", "Force English subtitles disabled")
    );
    return true;
  }

  if (actionId === "toggleSubtitles") {
    if (!isWatchActive(d.window, d.document)) {
      toast("Subtitles", translate("shortcuts.subtitlesUnavailable", "No subtitles available"));
      return false;
    }
    var playerForSub = ctx.getPlayer();
    var subResult = togglePlayerSubtitles(playerForSub, readCfg);
    if (!subResult.ok) {
      toast("Subtitles", translate("shortcuts.subtitlesUnavailable", "No subtitles available"));
      return false;
    }
    toast(
      "Subtitles",
      subResult.state === "on"
        ? translate("shortcuts.subtitlesOn", "Subtitles on") +
            (subResult.label ? " (" + subResult.label + ")" : "")
        : translate("shortcuts.subtitlesOff", "Subtitles off")
    );
    return true;
  }

  if (actionId === "queueNext") {
    var advanced = false;
    try {
      advanced = !!ctx.nextQueue();
    } catch (e) {}
    if (!advanced) {
      var playerForNext = ctx.getPlayer();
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
        ? translate("shortcuts.queueNext", "Playing next video")
        : translate("shortcuts.queueEmpty", "No queued video available")
    );
    return advanced;
  }

  if (actionId === "queuePrev") {
    var rewound = false;
    try {
      rewound = !!ctx.prevQueue();
    } catch (e) {}
    if (!rewound) {
      var playerForPrev = ctx.getPlayer();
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
        ? translate("shortcuts.queuePrev", "Playing previous video")
        : translate("shortcuts.queueEmpty", "No queued video available")
    );
    return rewound;
  }

  if (actionId === "toggleAudioMode") {
    if (readCfg("enableAudioOnlyMode") === false) {
      toast(
        "OLED Audio-Only Mode",
        translate("shortcuts.audioModeDisabled", "OLED Audio-Only Mode is disabled")
      );
      return false;
    }
    ctx.toggleAudio();
    return true;
  }

  if (actionId === "jumpToHighlight") {
    if (!isWatchActive(d.window, d.document)) {
      toast(
        "SponsorBlock",
        translate("sponsorblock.toasts.noHighlight", "No highlight found for this video")
      );
      return false;
    }
    return !!ctx.doJumpHighlight();
  }

  if (actionId === "undoSponsorSkip") {
    if (!isWatchActive(d.window, d.document)) {
      toast("SponsorBlock", translate("shortcuts.noSkipToUndo", "No recent skip to undo"));
      return false;
    }
    var undone = !!ctx.doUndoSkip();
    if (!undone) {
      toast("SponsorBlock", translate("shortcuts.noSkipToUndo", "No recent skip to undo"));
    }
    return undone;
  }

  if (actionId === "jumpToLiveEdge") {
    if (!isWatchActive(d.window, d.document)) {
      toast("Live", translate("live.notLive", "Not watching a live stream"));
      return false;
    }
    return !!ctx.doJumpLiveEdge();
  }

  if (actionId === "cycleCinemaZoom") {
    if (!isWatchActive(d.window, d.document)) {
      toast("Cinema Zoom", translate("shortcuts.watchOnly", "Available while watching a video"));
      return false;
    }
    ctx.doCycleCinemaZoom(d);
    return true;
  }

  if (actionId === "cycleLoop") {
    if (!isWatchActive(d.window, d.document)) {
      toast("Loop", translate("shortcuts.watchOnly", "Available while watching a video"));
      return false;
    }
    ctx.doCycleLoop(d);
    return true;
  }

  if (actionId === "openShareQr") {
    var docForQr = d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null;
    if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(docForQr)) {
      return false;
    }
    var playerForQr = ctx.getPlayer();
    var qrDetails = resolveVideoDetails(playerForQr, d.window, docForQr);
    if (!qrDetails || !qrDetails.videoId) {
      toast("Share Video", translate("shareQr.noVideo", "No active video to share"));
      return false;
    }
    return !!ctx.doOpenShareQr(qrDetails, { window: d.window, document: docForQr });
  }

  if (actionId === "refreshFeed") {
    return !!ctx.doRefreshFeed(d);
  }

  if (actionId === "cycleSleepTimer") {
    ctx.doCycleSleepTimer(d);
    return true;
  }

  if (actionId === "openChapterStrip") {
    if (!isWatchActive(d.window, d.document)) {
      toast("Chapters", translate("shortcuts.watchOnly", "Available while watching a video"));
      return false;
    }
    return !!ctx.doOpenChapterStrip(d);
  }

  if (actionId === "nextChapter") {
    if (!isWatchActive(d.window, d.document)) {
      toast("Chapters", translate("shortcuts.watchOnly", "Available while watching a video"));
      return false;
    }
    return !!ctx.doNextChapter(d);
  }

  if (actionId === "prevChapter") {
    if (!isWatchActive(d.window, d.document)) {
      toast("Chapters", translate("shortcuts.watchOnly", "Available while watching a video"));
      return false;
    }
    return !!ctx.doPrevChapter(d);
  }

  if (actionId === "cycleWebosAudioOutput") {
    var switched = !!ctx.doCycleWebosAudioOutput(d);
    if (!switched) {
      toast("Audio Output", translate("shortcuts.audioOutputUnavailable", "Audio output switch unavailable"));
    }
    return switched;
  }

  return false;
}
