// Shared remote shortcut dispatcher coordinator for TV platforms (Samsung Tizen, LG webOS).
// Delegates DOM/video/feed helpers and action handlers to remoteShortcuts/{helpers,handlers}.js.
// Strictly ES5 / Chromium 38-47 safe.
import { getQueuedVideos, getCycleWebosAudioOutput } from "../../core/runtimeState.js";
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
import { getCurrentPlayer, getCurrentVideo } from "../../shared/playerLifecycle.js";
import { t } from "../../translations/t.js";
import { isTextInputFocused, refreshFeedAction } from "./remoteShortcuts/helpers.js";
import { executeShortcutAction } from "./remoteShortcuts/handlers.js";

export { isTextInputFocused, refreshFeedAction };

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

function noopFalse() {
  return false;
}

export function dispatchShortcutAction(actionId, deps) {
  if (!actionId || actionId === "none") return false;
  var d = deps || {};
  var ctx = {
    rawDeps: d,
    readCfg: typeof d.configRead === "function" ? d.configRead : typeof configRead === "function" ? configRead : noopFalse,
    writeCfg: typeof d.configWrite === "function" ? d.configWrite : typeof configWrite === "function" ? configWrite : noopFalse,
    toast: typeof d.showToast === "function" ? d.showToast : typeof showToast === "function" ? showToast : noopFalse,
    openDetails: typeof d.showVideoDetailsModal === "function" ? d.showVideoDetailsModal : typeof showVideoDetailsModal === "function" ? showVideoDetailsModal : noopFalse,
    nextQueue:
      typeof d.playNextInQueue === "function"
        ? d.playNextInQueue
        : function () {
            var q =
              typeof getQueuedVideos === "function"
                ? getQueuedVideos()
                : typeof window !== "undefined" && window.queuedVideos;
            return !!(q && typeof q.playNext === "function" && q.playNext());
          },
    prevQueue:
      typeof d.playPrevInQueue === "function"
        ? d.playPrevInQueue
        : function () {
            var q =
              typeof getQueuedVideos === "function"
                ? getQueuedVideos()
                : typeof window !== "undefined" && window.queuedVideos;
            return !!(q && typeof q.playPrev === "function" && q.playPrev());
          },
    getPlayer: typeof d.getCurrentPlayer === "function" ? d.getCurrentPlayer : typeof getCurrentPlayer === "function" ? getCurrentPlayer : noopFalse,
    getVideo: typeof d.getCurrentVideo === "function" ? d.getCurrentVideo : typeof getCurrentVideo === "function" ? getCurrentVideo : noopFalse,
    translate: typeof d.t === "function" ? d.t : typeof t === "function" ? t : function (k, fb) { return fb || k; },
    toggleAudio: typeof d.toggleAudioMode === "function" ? d.toggleAudioMode : typeof toggleAudioMode === "function" ? toggleAudioMode : noopFalse,
    doJumpHighlight: typeof d.jumpToHighlight === "function" ? d.jumpToHighlight : typeof jumpToHighlight === "function" ? jumpToHighlight : noopFalse,
    doUndoSkip: typeof d.undoLastSkip === "function" ? d.undoLastSkip : typeof undoLastSkip === "function" ? undoLastSkip : noopFalse,
    doJumpLiveEdge: typeof d.jumpToLiveEdge === "function" ? d.jumpToLiveEdge : typeof jumpToLiveEdge === "function" ? jumpToLiveEdge : noopFalse,
    doCycleCinemaZoom: typeof d.cycleCinemaZoom === "function" ? d.cycleCinemaZoom : typeof cycleCinemaZoom === "function" ? cycleCinemaZoom : noopFalse,
    doCycleLoop: typeof d.cycleLoopMode === "function" ? d.cycleLoopMode : typeof cycleLoopMode === "function" ? cycleLoopMode : noopFalse,
    doCycleSleepTimer: typeof d.cycleSleepTimer === "function" ? d.cycleSleepTimer : typeof cycleSleepTimer === "function" ? cycleSleepTimer : noopFalse,
    doRefreshFeed: typeof d.refreshFeedAction === "function" ? d.refreshFeedAction : refreshFeedAction,
    doOpenChapterStrip: typeof d.openChapterStrip === "function" ? d.openChapterStrip : typeof openChapterStrip === "function" ? openChapterStrip : noopFalse,
    doNextChapter: typeof d.jumpNextChapter === "function" ? d.jumpNextChapter : typeof jumpNextChapter === "function" ? jumpNextChapter : noopFalse,
    doPrevChapter: typeof d.jumpPrevChapter === "function" ? d.jumpPrevChapter : typeof jumpPrevChapter === "function" ? jumpPrevChapter : noopFalse,
    doCycleWebosAudioOutput:
      typeof d.cycleWebosAudioOutput === "function"
        ? d.cycleWebosAudioOutput
        : function () {
            var cycleFn = typeof getCycleWebosAudioOutput === "function" ? getCycleWebosAudioOutput() : null;
            return typeof cycleFn === "function" ? cycleFn() : false;
          },
    doOpenShareQr: typeof d.openShareQrModal === "function" ? d.openShareQrModal : typeof openShareQrModal === "function" ? openShareQrModal : noopFalse,
  };
  return executeShortcutAction(actionId, ctx);
}
