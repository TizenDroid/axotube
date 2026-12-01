// SponsorBlock orchestrator/facade.
// Delegates fetching/voting to ./sponsorblock/fetcher.js, segment matching & undo/highlight
// logic to ./sponsorblock/skipper.js, toasts/key-capture/full-sponsor badge to
// ./sponsorblock/hud.js, and playback monitoring/bar rendering to ./sponsorblock/controller.js.
// Preserves all legacy exports and full destroy() cleanup.
import { configRead, configChangeEmitter } from "../config.js";
import { getCurrentVideo, watchVideo, PlayerController, onWatchEnter, onWatchLeave, onVideoChange } from "../shared/playerLifecycle.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import {
  voteOnSegment,
  getOrCreateSponsorBlockUserId,
  getCachedSponsorBlockSegments,
  fetchSponsorBlockSegments,
  prefetchSponsorBlock,
} from "./sponsorblock/fetcher.js";
import { jumpToHighlight } from "./sponsorblock/skipper.js";
import {
  KEY_BACK,
  KEY_LEFT,
  unmountFullSponsorBadge,
  handleUndoKeyPress,
  voteLastSkippedSegment,
} from "./sponsorblock/hud.js";
import { SponsorBlockHandler } from "./sponsorblock/controller.js";

window.sponsorblock = null;

var undoneKeyCode = 0;
var sbInitialized = false;
var sbDomReadyListener = null;
var sbUnsubs = [];
var unregisterKeys = null;
var fallbackKeyListeners = false;
var fallbackHashListener = false;

function onSponsorBlockKeyDown(event) {
  var handler = window.sponsorblock;
  if (!handler || !handleUndoKeyPress(event, handler)) return false;
  undoneKeyCode = event.keyCode;
  if (typeof event.preventDefault === "function") event.preventDefault();
  if (typeof event.stopPropagation === "function") event.stopPropagation();
  if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
  return { handled: true };
}

function onSponsorBlockKeyUp(event) {
  if (!undoneKeyCode || (event.keyCode !== KEY_BACK && event.keyCode !== KEY_LEFT)) return false;
  if (event.keyCode !== undoneKeyCode) return false;
  undoneKeyCode = 0;
  if (typeof event.preventDefault === "function") event.preventDefault();
  if (typeof event.stopPropagation === "function") event.stopPropagation();
  if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
  return { handled: true };
}

function onSponsorBlockKeyEvent(event) {
  if (!event) return false;
  if (event.type === "keydown") return onSponsorBlockKeyDown(event);
  if (event.type === "keyup") return onSponsorBlockKeyUp(event);
  return false;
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

function currentVideoID() {
  if (!isWatchActive()) return null;
  var match = /[?&]v=([^&]+)/.exec(location.hash);
  return match ? match[1] : null;
}

function destroyCurrent() {
  var handler = window.sponsorblock;
  if (!handler) {
    unmountFullSponsorBadge();
    return;
  }
  window.sponsorblock = null;
  try {
    handler.destroy();
  } catch (err) {}
}

function syncSponsorBlockForCurrentRoute() {
  if (!sbInitialized) {
    destroyCurrent();
    return;
  }
  var videoID = currentVideoID();
  if (!videoID || !configRead("enableSponsorBlock")) {
    destroyCurrent();
    return;
  }
  if (window.sponsorblock && window.sponsorblock.videoID === videoID) return;

  destroyCurrent();
  var handler = new SponsorBlockHandler(videoID);
  window.sponsorblock = handler;
  handler.load();
  handler.attach(getCurrentVideo());
}

function onSponsorBlockConfigChange(event) {
  var key = (event.detail && event.detail.key) || "";
  if (key.indexOf("enableSponsorBlock") !== 0 && key !== "sponsorBlockManualSkips") return;
  var handler = window.sponsorblock;
  if (!handler || key === "enableSponsorBlock") {
    syncSponsorBlockForCurrentRoute();
    return;
  }
  handler.refresh();
  handler.tick();
}

export function initSponsorBlock() {
  if (sbInitialized) {
    syncSponsorBlockForCurrentRoute();
    return;
  }
  sbInitialized = true;
  if (typeof registerKeyHandler === "function") {
    unregisterKeys = registerKeyHandler({
      id: "sponsorblock",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.SHORTCUTS + 5 : 55,
      events: ["keydown", "keyup"],
      allowUntrusted: true,
      handler: onSponsorBlockKeyEvent,
    });
  } else {
    window.addEventListener("keydown", onSponsorBlockKeyDown, true);
    window.addEventListener("keyup", onSponsorBlockKeyUp, true);
    fallbackKeyListeners = true;
  }
  if (typeof onWatchEnter === "function" && typeof onWatchLeave === "function") {
    sbUnsubs.push(onWatchEnter(syncSponsorBlockForCurrentRoute));
    sbUnsubs.push(onWatchLeave(syncSponsorBlockForCurrentRoute));
    if (typeof onVideoChange === "function") {
      sbUnsubs.push(onVideoChange(syncSponsorBlockForCurrentRoute));
    }
  } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("hashchange", syncSponsorBlockForCurrentRoute, false);
    fallbackHashListener = true;
  }
  configChangeEmitter.addEventListener("configChange", onSponsorBlockConfigChange);
  if (typeof watchVideo === "function") {
    var u = watchVideo(function (video) {
      var handler = window.sponsorblock;
      if (handler) handler.attach(video);
    });
    if (typeof u === "function") sbUnsubs.push(u);
  }
  if (
    typeof onVideoChange !== "function" &&
    typeof PlayerController !== "undefined" &&
    PlayerController &&
    typeof PlayerController.on === "function"
  ) {
    sbUnsubs.push(
      PlayerController.on("videoChange", function () {
        syncSponsorBlockForCurrentRoute();
      }),
    );
  }
  if (document.readyState === "loading") {
    sbDomReadyListener = syncSponsorBlockForCurrentRoute;
    document.addEventListener("DOMContentLoaded", syncSponsorBlockForCurrentRoute);
  } else {
    syncSponsorBlockForCurrentRoute();
  }
}

export function destroySponsorBlock() {
  sbInitialized = false;
  undoneKeyCode = 0;
  destroyCurrent();
  for (var i = 0; i < sbUnsubs.length; i++) {
    try {
      sbUnsubs[i]();
    } catch (e) {}
  }
  sbUnsubs = [];
  if (typeof unregisterKeys === "function") {
    try {
      unregisterKeys();
    } catch (e) {}
    unregisterKeys = null;
  }
  if (fallbackKeyListeners) {
    window.removeEventListener("keydown", onSponsorBlockKeyDown, true);
    window.removeEventListener("keyup", onSponsorBlockKeyUp, true);
    fallbackKeyListeners = false;
  }
  if (fallbackHashListener && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("hashchange", syncSponsorBlockForCurrentRoute, false);
    fallbackHashListener = false;
  }
  configChangeEmitter.removeEventListener("configChange", onSponsorBlockConfigChange);
  if (sbDomReadyListener) {
    document.removeEventListener("DOMContentLoaded", sbDomReadyListener);
    sbDomReadyListener = null;
  }
}

export var destroy = destroySponsorBlock;

export function undoLastSkip() {
  var handler = typeof window !== "undefined" ? window.sponsorblock : null;
  if (!handler || typeof handler.tryUndoLastSkip !== "function") return false;
  return handler.tryUndoLastSkip({ fromLeftKey: false });
}

export function getLastSkippedSegment() {
  var handler = typeof window !== "undefined" ? window.sponsorblock : null;
  return (handler && handler.lastSkippedSegment) || null;
}

if (typeof window === "undefined" || !window.__AXOTUBE_REGISTRY_MANAGED__) {
  initSponsorBlock();
}

export {
  SponsorBlockHandler,
  getCachedSponsorBlockSegments,
  fetchSponsorBlockSegments,
  prefetchSponsorBlock,
  voteOnSegment,
  getOrCreateSponsorBlockUserId,
  jumpToHighlight,
  voteLastSkippedSegment,
};
