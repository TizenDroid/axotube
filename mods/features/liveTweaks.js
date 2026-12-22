import { scheduleInterval } from "../shared/scheduler.js";
// Live Stream Edge Sync & Compact Chat tweaks.
// Exports jumpToLiveEdge(), live stream / drift helpers, and toggles
// compact chat / hide SuperChats / hide Polls body classes live.
// ES5 / Chromium 38-47 safe.
import { configRead, configChangeEmitter } from "../config.js";
import { getCurrentVideo } from "../shared/playerLifecycle.js";
import { getCurrentTime, seekTo } from "../shared/player/controller.js";
import { queryOne, isElementClosingOrHidden, isWatchPageActive } from "../shared/ytSelectors.js";
import { showToast } from "../ui/ytUI.js";
import { t } from "../translations/t.js";
import { createDepResolver } from "../shared/featureDeps.js";

export var CLASS_COMPACT_CHAT = "axo-compact-live-chat";
export var CLASS_HIDE_SUPERCHATS = "axo-hide-live-superchats";
export var CLASS_HIDE_POLLS = "axo-hide-live-polls";

var initialized = false;
var activeDeps = null;
var configListener = null;
var boundConfigEmitter = null;

function getDefaultDeps(d) {
  return {
    window: typeof window !== "undefined" ? window : null,
    document: typeof document !== "undefined" ? document : null,
    configRead: configRead,
    configChangeEmitter: configChangeEmitter,
    getCurrentVideo: getCurrentVideo,
    showToast: showToast,
    t: t,
  };
}

var resolveDeps = createDepResolver(getDefaultDeps, function () { return activeDeps; });

function hasSeekableRange(video) {
  if (!video || !video.seekable) return false;
  try {
    return typeof video.seekable.length === "number" && video.seekable.length > 0;
  } catch (e) {
    return false;
  }
}

export function getSeekableEnd(video) {
  if (!hasSeekableRange(video)) return NaN;
  try {
    var end = video.seekable.end(video.seekable.length - 1);
    return typeof end === "number" && isFinite(end) ? end : NaN;
  } catch (e) {
    return NaN;
  }
}

function hasLiveBadgeInDom(doc) {
  if (!doc) return false;
  try {
    var badge =
      typeof queryOne === "function"
        ? queryOne("liveBadge", doc)
        : typeof doc.querySelector === "function"
          ? doc.querySelector(".ytp-live-badge, ytlr-live-badge")
          : null;
    if (!badge) return false;
    if (typeof isElementClosingOrHidden === "function") {
      return !isElementClosingOrHidden(badge);
    }
    if (badge.style && badge.style.display === "none") return false;
    return true;
  } catch (e) {
    return false;
  }
}

// Detects an active live stream via video.duration === Infinity or a seekable range
// accompanied by a visible live badge in the DOM.
export function isLiveStream(video, docOverride) {
  if (!video) return false;
  if (video.duration === Infinity) return true;
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (hasSeekableRange(video) && hasLiveBadgeInDom(doc)) {
    return true;
  }
  return false;
}

// Computes live edge drift in seconds: seekableEnd - video.currentTime.
export function getLiveEdgeDrift(video) {
  if (!video) return 0;
  var end = getSeekableEnd(video);
  var cur = getCurrentTime({ video: video });
  if (!isFinite(end) || typeof cur !== "number" || !isFinite(cur)) return 0;
  var drift = end - cur;
  return drift > 0 ? drift : 0;
}

function toggleBodyClass(doc, className, enabled) {
  if (!doc || !doc.body || !doc.body.classList) return;
  try {
    if (enabled) {
      if (typeof doc.body.classList.add === "function") doc.body.classList.add(className);
    } else {
      if (typeof doc.body.classList.remove === "function") doc.body.classList.remove(className);
    }
  } catch (e) {}
}

export function applyLiveChatClasses(depsOverride) {
  var d = resolveDeps(depsOverride);
  var doc = d.document;
  if (!doc || !doc.body) return;
  toggleBodyClass(doc, CLASS_COMPACT_CHAT, !!d.configRead("enableCompactLiveChat"));
  toggleBodyClass(doc, CLASS_HIDE_SUPERCHATS, !!d.configRead("hideLiveSuperChats"));
  toggleBodyClass(doc, CLASS_HIDE_POLLS, !!d.configRead("hideLivePolls"));
}

export function clearLiveChatClasses(docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc || !doc.body) return;
  toggleBodyClass(doc, CLASS_COMPACT_CHAT, false);
  toggleBodyClass(doc, CLASS_HIDE_SUPERCHATS, false);
  toggleBodyClass(doc, CLASS_HIDE_POLLS, false);
}

function isWatchActive(d) {
  if (typeof isWatchPageActive === "function") return isWatchPageActive(d.window, d.document);
  return !!(d.window && d.window.location && String(d.window.location.hash || "").indexOf("#/watch") === 0);
}

// Seeks the active live stream to seekableEnd - 1s.
export function jumpToLiveEdge(depsOverride) {
  var d = resolveDeps(depsOverride);
  var doc = d.document;
  if (!isWatchActive(d)) {
    var notWatchLiveMsg = d.t("live.notLive");
    if (!notWatchLiveMsg || notWatchLiveMsg === "live.notLive") notWatchLiveMsg = "Not watching a live stream";
    d.showToast(d.t("app.name") || "AxoTube", notWatchLiveMsg);
    return false;
  }
  var video = typeof d.getCurrentVideo === "function" ? d.getCurrentVideo() : null;
  if (!video && doc) {
    video =
      typeof queryOne === "function"
        ? queryOne("video", doc)
        : typeof doc.querySelector === "function"
          ? doc.querySelector("video")
          : null;
  }
  if (!video || !isLiveStream(video, doc)) {
    var notLiveMsg = d.t("live.notLive");
    if (!notLiveMsg || notLiveMsg === "live.notLive") notLiveMsg = "Not watching a live stream";
    d.showToast(d.t("app.name") || "AxoTube", notLiveMsg);
    return false;
  }

  var end = getSeekableEnd(video);
  if (!isFinite(end)) {
    return false;
  }

  var target = Math.max(0, end - 1);
  if (!seekTo(target, { video: video, clampToDuration: false })) {
    return false;
  }

  var jumpedMsg = d.t("live.jumpedToEdge");
  if (!jumpedMsg || jumpedMsg === "live.jumpedToEdge") jumpedMsg = "Jumped to live edge";
  d.showToast(d.t("app.name") || "AxoTube", jumpedMsg);
  return true;
}

var AUTO_SNAP_POLL_MS = 10000;
var AUTO_SNAP_DRIFT_THRESHOLD_SEC = 15;
var autoSnapTimer = null;

export function maybeAutoSnapToLiveEdge(depsOverride) {
  var d = resolveDeps(depsOverride);
  if (d.configRead("enableLiveEdgeAutoSnap") !== true) return false;
  if (!isWatchActive(d)) return false;
  var doc = d.document;
  var video = typeof d.getCurrentVideo === "function" ? d.getCurrentVideo() : null;
  if (!video && doc) {
    video =
      typeof queryOne === "function"
        ? queryOne("video", doc)
        : typeof doc.querySelector === "function"
          ? doc.querySelector("video")
          : null;
  }
  if (!video || video.paused || video.ended || !isLiveStream(video, doc)) return false;
  var drift = getLiveEdgeDrift(video);
  if (drift <= AUTO_SNAP_DRIFT_THRESHOLD_SEC) return false;
  return jumpToLiveEdge(d);
}

function syncAutoSnapTimer(d) {
  var enabled = d.configRead("enableLiveEdgeAutoSnap") === true;
  if (enabled && autoSnapTimer === null) {
    if (typeof scheduleInterval === "function") {
      autoSnapTimer = scheduleInterval(AUTO_SNAP_POLL_MS, function () {
        maybeAutoSnapToLiveEdge(d);
      }, { label: "liveTweaks:autoSnap" });
    }
  } else if (!enabled && autoSnapTimer !== null) {
    if (typeof autoSnapTimer === "function") {
      try { autoSnapTimer(); } catch (e) {}
    }
    autoSnapTimer = null;
  }
}

export function initLiveTweaks(deps) {
  if (initialized) {
    applyLiveChatClasses(deps);
    syncAutoSnapTimer(resolveDeps(deps));
    return false;
  }
  var d = resolveDeps(deps);
  activeDeps = d;
  initialized = true;

  applyLiveChatClasses(d);
  syncAutoSnapTimer(d);

  if (d.configChangeEmitter && typeof d.configChangeEmitter.addEventListener === "function") {
    boundConfigEmitter = d.configChangeEmitter;
    configListener = function (evt) {
      var key = evt && evt.detail && evt.detail.key;
      if (
        !key ||
        key === "enableCompactLiveChat" ||
        key === "hideLiveSuperChats" ||
        key === "hideLivePolls"
      ) {
        applyLiveChatClasses(d);
      }
      if (!key || key === "enableLiveEdgeAutoSnap") {
        syncAutoSnapTimer(d);
      }
    };
    boundConfigEmitter.addEventListener("configChange", configListener);
  }

  return true;
}

export function destroyLiveTweaks() {
  if (!initialized) return false;

  if (autoSnapTimer !== null) {
    if (typeof autoSnapTimer === "function") {
      try { autoSnapTimer(); } catch (e) {}
    }
    autoSnapTimer = null;
  }

  if (boundConfigEmitter && configListener && typeof boundConfigEmitter.removeEventListener === "function") {
    try {
      boundConfigEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
  }
  boundConfigEmitter = null;
  configListener = null;

  var doc = activeDeps && activeDeps.document;
  clearLiveChatClasses(doc);
  activeDeps = null;
  initialized = false;
  return true;
}

export var destroy = destroyLiveTweaks;
