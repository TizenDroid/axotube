// SponsorBlock TV Segment Submitter coordinator (Channel + to mark Start, Channel - to mark End).
// Delegates API submission to submitterApi.js and HUD/category picker modal to submitterModal.js.
// Strictly ES5 / Chromium 38-47 safe. Zero em-dashes.
import { configRead, configChangeEmitter } from "../../config.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../../shared/keyDispatcher.js";
import {
  getCurrentPlayer,
  getCurrentVideo,
  getPlayerVideoId,
  onWatchLeave,
  onVideoChange,
} from "../../shared/playerLifecycle.js";
import { isWatchPageActive, hasOpenOverlayInDom, isTextInputActive } from "../../shared/ytSelectors.js";
import { getCurrentTime } from "../../shared/player/controller.js";
import { showToast } from "../../ui/ytUI.js";
import { t } from "../../translations/t.js";
import {
  SB_SUBMIT_ENDPOINT,
  SUBMIT_CATEGORIES,
  submitSponsorSegmentRequest,
} from "./submitterApi.js";
import {
  SB_SUBMIT_HUD_ID,
  SB_SUBMIT_MODAL_ID,
  isSubmitModalOpen,
  getSubmitModalFocusedIdx,
  hideSubmitHud,
  showSubmitHud,
  closeSubmitModal,
  openCategoryPickerModal,
} from "./submitterModal.js";

import { subscribeRoute } from "../../shared/eventBus.js";
export {
  SB_SUBMIT_HUD_ID,
  SB_SUBMIT_MODAL_ID,
  SB_SUBMIT_ENDPOINT,
  SUBMIT_CATEGORIES,
  hideSubmitHud,
  closeSubmitModal,
};

var KEY_CHANNEL_UP = 427;
var KEY_CHANNEL_DOWN = 428;

var initialized = false;
var unregisterChannelKeys = null;
var unsubscribers = [];
var configListener = null;
var hashListener = null;

var markedVideoId = null;
var markedStartTime = null;
var markedEndTime = null;

function isOnWatch(opts) {
  var o = opts || {};
  var win = o.window !== undefined ? o.window : typeof window !== "undefined" ? window : null;
  var doc = o.document !== undefined ? o.document : typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function") return isWatchPageActive(win, doc);
  return !!(win && win.location && String(win.location.hash || "").indexOf("#/watch") === 0);
}

function isSubmitterEnabled(opts) {
  var readCfg = opts && typeof opts.configRead === "function" ? opts.configRead : configRead;
  if (readCfg("enableSponsorBlock") === false) return false;
  return !!readCfg("enableSponsorBlockSubmit");
}

function resolveVideoId(opts) {
  var o = opts || {};
  if (typeof o.videoId === "string" && o.videoId) return o.videoId;
  var player = typeof o.getCurrentPlayer === "function" ? o.getCurrentPlayer() : getCurrentPlayer();
  if (player) {
    try {
      var pid = getPlayerVideoId(player);
      if (pid) return pid;
    } catch (e) {}
  }
  var win = o.window !== undefined ? o.window : typeof window !== "undefined" ? window : null;
  if (win && win.location && typeof win.location.hash === "string") {
    var m = /[?&]v=([^&]+)/.exec(win.location.hash);
    if (m && m[1]) return m[1];
  }
  return null;
}

export function resetMarkers(docOverride) {
  markedVideoId = null;
  markedStartTime = null;
  markedEndTime = null;
  hideSubmitHud(docOverride);
}

export function getSubmitterState() {
  return {
    initialized: initialized,
    videoId: markedVideoId,
    startTime: markedStartTime,
    endTime: markedEndTime,
    modalOpen: isSubmitModalOpen(),
    modalFocusedIdx: getSubmitModalFocusedIdx(),
  };
}

export function submitSponsorSegment(videoId, startTime, endTime, category, opts) {
  var o = opts ? Object.assign({}, opts) : {};
  o.onSubmitted = resetMarkers;
  return submitSponsorSegmentRequest(videoId, startTime, endTime, category, o);
}

export function markSegmentStart(opts) {
  var o = opts || {};
  if (!o.force && !isSubmitterEnabled(o)) return { ok: false, error: "disabled" };
  if (!isOnWatch(o)) return { ok: false, error: "not_watch" };
  var video = typeof o.getCurrentVideo === "function" ? o.getCurrentVideo() : getCurrentVideo();
  var vid = resolveVideoId(o);
  var startSec = video ? getCurrentTime({ video: video }) : NaN;
  if (!video || !isFinite(startSec) || !vid) {
    return { ok: false, error: "no_video" };
  }
  markedVideoId = vid;
  markedStartTime = startSec;
  markedEndTime = null;
  showSubmitHud(markedStartTime, o);
  return { ok: true, videoId: vid, startTime: markedStartTime };
}

export function markSegmentEnd(opts) {
  var o = opts || {};
  var toastFn = typeof o.showToast === "function" ? o.showToast : showToast;
  if (!o.force && !isSubmitterEnabled(o)) return { ok: false, error: "disabled" };
  if (!isOnWatch(o)) return { ok: false, error: "not_watch" };
  if (markedStartTime === null || !markedVideoId) {
    if (typeof toastFn === "function") {
      toastFn("SponsorBlock", t("sponsorblock.markStartFirst", "Press Ch+ to mark Start first"));
    }
    return { ok: false, error: "no_start" };
  }
  var video = typeof o.getCurrentVideo === "function" ? o.getCurrentVideo() : getCurrentVideo();
  var vid = resolveVideoId(o);
  var end = video ? getCurrentTime({ video: video }) : NaN;
  if (!video || !isFinite(end) || !vid || vid !== markedVideoId) {
    return { ok: false, error: "no_video" };
  }
  if (!(end > markedStartTime)) {
    if (typeof toastFn === "function") {
      toastFn("SponsorBlock", t("sponsorblock.endAfterStart", "End time must be after Start"));
    }
    return { ok: false, error: "invalid_range" };
  }
  markedEndTime = end;
  var capturedVideoId = markedVideoId;
  var capturedStart = markedStartTime;
  var capturedEnd = markedEndTime;
  openCategoryPickerModal(
    capturedVideoId,
    capturedStart,
    capturedEnd,
    {
      onCancel: function (doc) {
        resetMarkers(doc);
      },
      onSelect: function (categoryId) {
        submitSponsorSegment(capturedVideoId, capturedStart, capturedEnd, categoryId, o);
      },
    },
    o
  );
  return { ok: true, videoId: capturedVideoId, startTime: capturedStart, endTime: capturedEnd };
}

function onChannelKeyDown(event) {
  if (!initialized || isSubmitModalOpen()) return false;
  if (!event || event.isTrusted === false) return false;
  if (!isSubmitterEnabled()) return false;
  if (!isOnWatch()) return false;
  var doc = typeof document !== "undefined" ? document : null;
  if (typeof isTextInputActive === "function" && isTextInputActive(event, doc)) return false;
  if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(doc)) return false;

  var code = event.keyCode;
  var key = event.key;
  if (code === KEY_CHANNEL_UP || key === "ChannelUp") {
    markSegmentStart();
    return { handled: true };
  }
  if (code === KEY_CHANNEL_DOWN || key === "ChannelDown") {
    markSegmentEnd();
    return { handled: true };
  }
  return false;
}

export function initSponsorBlockSubmitter(opts) {
  var o = opts || {};
  if (initialized) return;
  initialized = true;

  var win = o.window !== undefined ? o.window : typeof window !== "undefined" ? window : null;
  var doc = o.document !== undefined ? o.document : typeof document !== "undefined" ? document : null;

  if (typeof registerKeyHandler === "function") {
    unregisterChannelKeys = registerKeyHandler({
      id: "sponsorBlockSubmitter",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.SHORTCUTS - 5 : 45,
      events: ["keydown"],
      window: win,
      document: doc,
      handler: onChannelKeyDown,
    });
  } else if (win && typeof win.addEventListener === "function") {
    win.addEventListener("keydown", onChannelKeyDown, true);
    unregisterChannelKeys = function () {
      win.removeEventListener("keydown", onChannelKeyDown, true);
    };
  }

  var cleanupOnLeave = function () {
    closeSubmitModal(doc);
    resetMarkers(doc);
  };

  if (typeof onWatchLeave === "function") {
    unsubscribers.push(onWatchLeave(cleanupOnLeave));
  }
  if (typeof onVideoChange === "function") {
    unsubscribers.push(onVideoChange(cleanupOnLeave));
  }
  if (typeof onWatchLeave !== "function" && typeof subscribeRoute === "function") {
    hashListener = subscribeRoute(cleanupOnLeave, { window: win });
  }

  if (
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configListener = function (event) {
      var k = event && event.detail && event.detail.key;
      if ((k === "enableSponsorBlockSubmit" || k === "enableSponsorBlock") && !isSubmitterEnabled()) {
        cleanupOnLeave();
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
}

export function destroySponsorBlockSubmitter(docOverride) {
  initialized = false;
  closeSubmitModal(docOverride);
  resetMarkers(docOverride);

  if (typeof unregisterChannelKeys === "function") {
    try {
      unregisterChannelKeys();
    } catch (e) {}
    unregisterChannelKeys = null;
  }

  for (var i = 0; i < unsubscribers.length; i++) {
    try {
      unsubscribers[i]();
    } catch (e) {}
  }
  unsubscribers = [];

  if (hashListener && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    if (typeof hashListener === "function") hashListener();
    hashListener = null;
  }

  if (
    configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }
}

export var destroy = destroySponsorBlockSubmitter;
