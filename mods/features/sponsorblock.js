// SponsorBlock orchestrator/facade.
// Delegates fetching/voting to ./sponsorblock/fetcher.js, segment matching & undo/highlight
// logic to ./sponsorblock/skipper.js, toasts/key-capture/full-sponsor badge to
// ./sponsorblock/hud.js, and playback monitoring/bar rendering to ./sponsorblock/controller.js.
// Preserves all legacy exports and full destroy() cleanup.
import { configRead, configChangeEmitter } from "../config.js";
import { getCurrentVideo, watchVideo, PlayerController } from "../shared/playerLifecycle.js";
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

function onSponsorBlockKeyDown(event) {
  var handler = window.sponsorblock;
  if (!handler || !handleUndoKeyPress(event, handler)) return;
  undoneKeyCode = event.keyCode;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}

function onSponsorBlockKeyUp(event) {
  if (!undoneKeyCode || (event.keyCode !== KEY_BACK && event.keyCode !== KEY_LEFT)) return;
  if (event.keyCode !== undoneKeyCode) return;
  undoneKeyCode = 0;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}

function currentVideoID() {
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
  window.addEventListener("keydown", onSponsorBlockKeyDown, true);
  window.addEventListener("keyup", onSponsorBlockKeyUp, true);
  window.addEventListener("hashchange", syncSponsorBlockForCurrentRoute, false);
  configChangeEmitter.addEventListener("configChange", onSponsorBlockConfigChange);
  if (typeof watchVideo === "function") {
    var u = watchVideo(function (video) {
      var handler = window.sponsorblock;
      if (handler) handler.attach(video);
    });
    if (typeof u === "function") sbUnsubs.push(u);
  }
  if (typeof PlayerController !== "undefined" && PlayerController && typeof PlayerController.on === "function") {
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
  window.removeEventListener("keydown", onSponsorBlockKeyDown, true);
  window.removeEventListener("keyup", onSponsorBlockKeyUp, true);
  window.removeEventListener("hashchange", syncSponsorBlockForCurrentRoute, false);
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

initSponsorBlock();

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
