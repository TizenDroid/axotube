// Live Stream Edge Sync & Compact Chat tweaks.
// Subscribes to PlayerController, detects active live streams, renders a subtle
// corner drift pill (#axo-live-drift-pill) when drift > 10s, exports jumpToLiveEdge(),
// and toggles compact chat / hide SuperChats / hide Polls body classes live.
// ES5 / Chromium 38-47 safe.
import { configRead, configChangeEmitter } from "../config.js";
import { PlayerController, getCurrentVideo } from "../shared/playerLifecycle.js";
import { queryOne, isElementClosingOrHidden, isWatchPageActive } from "../shared/ytSelectors.js";
import { showToast } from "../ui/ytUI.js";
import { t } from "../translations/t.js";

export var LIVE_DRIFT_PILL_ID = "axo-live-drift-pill";
export var LIVE_DRIFT_THRESHOLD_S = 10;

export var CLASS_COMPACT_CHAT = "axo-compact-live-chat";
export var CLASS_HIDE_SUPERCHATS = "axo-hide-live-superchats";
export var CLASS_HIDE_POLLS = "axo-hide-live-polls";

var initialized = false;
var activeDeps = null;
var unsubs = [];
var configListener = null;
var boundConfigEmitter = null;
var pillClickHandler = null;
var hashChangeListener = null;
var boundWindow = null;

function resolveDeps(deps) {
  var d = deps || activeDeps || {};
  return {
    window: d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null,
    document: d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null,
    configRead: typeof d.configRead === "function" ? d.configRead : configRead,
    configChangeEmitter:
      d.configChangeEmitter !== undefined ? d.configChangeEmitter : configChangeEmitter,
    playerController:
      d.playerController !== undefined
        ? d.playerController
        : typeof PlayerController !== "undefined"
          ? PlayerController
          : null,
    getCurrentVideo: typeof d.getCurrentVideo === "function" ? d.getCurrentVideo : getCurrentVideo,
    showToast: typeof d.showToast === "function" ? d.showToast : showToast,
    t: typeof d.t === "function" ? d.t : t,
  };
}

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
  var cur = video.currentTime;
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

export function removeLiveDriftPill(docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.getElementById !== "function") return false;
  var existing = doc.getElementById(LIVE_DRIFT_PILL_ID);
  if (existing) {
    if (pillClickHandler && typeof existing.removeEventListener === "function") {
      try {
        existing.removeEventListener("click", pillClickHandler);
      } catch (e) {}
    }
    if (existing.parentNode && typeof existing.parentNode.removeChild === "function") {
      existing.parentNode.removeChild(existing);
    }
    return true;
  }
  return false;
}

function isWatchActive(d) {
  if (typeof isWatchPageActive === "function") {
    return isWatchPageActive(d.window, d.document);
  }
  if (!d.window || !d.window.location) return false;
  var hash = String(d.window.location.hash || "");
  return /^#\/watch(?:[?&]|$)/i.test(hash) && /[?&]v=[^&]+/.test(hash);
}

export function updateLiveDriftPill(video, depsOverride) {
  var d = resolveDeps(depsOverride);
  var doc = d.document;
  if (!doc) return null;

  if (d.configRead("enableLiveEdgeSync") === false || !isWatchActive(d)) {
    removeLiveDriftPill(doc);
    return null;
  }

  var v = video || (typeof d.getCurrentVideo === "function" ? d.getCurrentVideo() : null);
  if (!v || !isLiveStream(v, doc)) {
    removeLiveDriftPill(doc);
    return null;
  }

  var drift = getLiveEdgeDrift(v);
  if (!(drift > LIVE_DRIFT_THRESHOLD_S)) {
    removeLiveDriftPill(doc);
    return null;
  }

  var secondsBehind = Math.round(drift);
  var label = "LIVE -" + secondsBehind + "s";

  var pill = typeof doc.getElementById === "function" ? doc.getElementById(LIVE_DRIFT_PILL_ID) : null;
  if (!pill && typeof doc.createElement === "function") {
    pill = doc.createElement("div");
    pill.id = LIVE_DRIFT_PILL_ID;
    pill.className = "axo-live-drift-pill";
    if (pill.style) {
      pill.style.position = "fixed";
      pill.style.top = "24px";
      pill.style.right = "28px";
      pill.style.zIndex = "9998";
      pill.style.padding = "5px 12px";
      pill.style.borderRadius = "14px";
      pill.style.backgroundColor = "rgba(204, 0, 0, 0.85)";
      pill.style.color = "#ffffff";
      pill.style.fontSize = "14px";
      pill.style.fontWeight = "700";
      pill.style.letterSpacing = "0.03em";
      pill.style.cursor = "pointer";
    }
    pillClickHandler = function () {
      jumpToLiveEdge(d);
    };
    if (typeof pill.addEventListener === "function") {
      pill.addEventListener("click", pillClickHandler);
    }
    var host = doc.body || doc.documentElement;
    if (host && typeof host.appendChild === "function") {
      host.appendChild(pill);
    }
  }
  if (pill && pill.textContent !== label) {
    pill.textContent = label;
  }
  return pill;
}

// Seeks the active live stream to seekableEnd - 1s and updates the drift pill.
export function jumpToLiveEdge(depsOverride) {
  var d = resolveDeps(depsOverride);
  var doc = d.document;
  if (!isWatchActive(d)) {
    var notWatchLiveMsg = d.t("live.notLive");
    if (!notWatchLiveMsg || notWatchLiveMsg === "live.notLive") notWatchLiveMsg = "Not watching a live stream";
    d.showToast(d.t("app.name") || "axotube", notWatchLiveMsg);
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
    d.showToast(d.t("app.name") || "axotube", notLiveMsg);
    return false;
  }

  var end = getSeekableEnd(video);
  if (!isFinite(end)) {
    return false;
  }

  var target = Math.max(0, end - 1);
  try {
    video.currentTime = target;
  } catch (e) {
    return false;
  }

  updateLiveDriftPill(video, d);
  var jumpedMsg = d.t("live.jumpedToEdge");
  if (!jumpedMsg || jumpedMsg === "live.jumpedToEdge") jumpedMsg = "Jumped to live edge";
  d.showToast(d.t("app.name") || "axotube", jumpedMsg);
  return true;
}

export function initLiveTweaks(deps) {
  if (initialized) {
    applyLiveChatClasses(deps);
    updateLiveDriftPill(null, deps);
    return false;
  }
  var d = resolveDeps(deps);
  activeDeps = d;
  initialized = true;
  unsubs = [];

  applyLiveChatClasses(d);

  var ctrl = d.playerController;
  if (ctrl && typeof ctrl.on === "function") {
    var syncFromEvent = function (evt) {
      var v = (evt && evt.video) || (typeof d.getCurrentVideo === "function" ? d.getCurrentVideo() : null);
      updateLiveDriftPill(v, d);
    };
    unsubs.push(ctrl.on("timeTick", syncFromEvent));
    unsubs.push(ctrl.on("pause", syncFromEvent));
    unsubs.push(ctrl.on("play", syncFromEvent));
    unsubs.push(
      ctrl.on("videoChange", function (evt) {
        removeLiveDriftPill(d.document);
        syncFromEvent(evt);
      }),
    );
  }

  if (d.configChangeEmitter && typeof d.configChangeEmitter.addEventListener === "function") {
    boundConfigEmitter = d.configChangeEmitter;
    configListener = function (evt) {
      var key = evt && evt.detail && evt.detail.key;
      if (
        !key ||
        key === "enableLiveEdgeSync" ||
        key === "enableCompactLiveChat" ||
        key === "hideLiveSuperChats" ||
        key === "hideLivePolls"
      ) {
        applyLiveChatClasses(d);
        updateLiveDriftPill(null, d);
      }
    };
    boundConfigEmitter.addEventListener("configChange", configListener);
  }

  if (d.window && typeof d.window.addEventListener === "function") {
    boundWindow = d.window;
    hashChangeListener = function () {
      if (!isWatchActive(d)) {
        removeLiveDriftPill(d.document);
      } else {
        updateLiveDriftPill(null, d);
      }
    };
    boundWindow.addEventListener("hashchange", hashChangeListener, false);
  }

  updateLiveDriftPill(null, d);
  return true;
}

export function destroyLiveTweaks() {
  if (!initialized) return false;
  for (var i = 0; i < unsubs.length; i++) {
    try {
      unsubs[i]();
    } catch (e) {}
  }
  unsubs = [];

  if (boundConfigEmitter && configListener && typeof boundConfigEmitter.removeEventListener === "function") {
    try {
      boundConfigEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
  }
  boundConfigEmitter = null;
  configListener = null;

  if (boundWindow && hashChangeListener && typeof boundWindow.removeEventListener === "function") {
    try {
      boundWindow.removeEventListener("hashchange", hashChangeListener, false);
    } catch (e) {}
  }
  boundWindow = null;
  hashChangeListener = null;

  var doc = activeDeps && activeDeps.document;
  removeLiveDriftPill(doc);
  clearLiveChatClasses(doc);
  pillClickHandler = null;
  activeDeps = null;
  initialized = false;
  return true;
}

export var destroy = destroyLiveTweaks;
