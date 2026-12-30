// YouTube keeps the loaded Home and shows it again without a request. A setting that takes
// something off the pages would not show there until the next start, so Home is reloaded when it
// opens after such a change. YouTube's own soft reload does that; opening Home again does not.
// Strictly ES5 / Chromium 47+ safe.
import { configChangeEmitter } from "../config.js";
import { debugLog } from "../shared/debugLog.js";
import { subscribeRoute } from "../shared/eventBus.js";
import { tryDispatchNativeCommand } from "../shared/nativeCommand.js";
import { scheduleTimeout } from "../shared/scheduler.js";

// The "Hide Elements" settings that change Home.
var HOME_FILTER_KEYS = [
  "hiddenChannels",
  "hideViewCounts",
  "hideQualityBadges",
  "hideMembersOnlyVideos",
  "hidePaidVideos",
  "hideFreeWithAdsVideos",
  "hideChannelShelves",
  "hideMusicShelf",
  "hiddenSpecialPlaylistShelves",
  "hiddenSpecialPlaylistTiles",
];
var RELOAD_DELAY_MS = 500; // the long-press menu closes and the new page opens first
var homeOutdated = false;
var cancelReload = null;
var unsubscribeRoute = null;

function pageHash() {
  return typeof location !== "undefined" && location ? String(location.hash || "") : "";
}

function onHome() {
  return /^#?\/?(?:\?|$)/.test(pageHash()) || /[?&]c=(?:FEtopics|FEwhat_to_watch)(?:&|$)/.test(pageHash());
}

function reloadPageSoon(isWanted) {
  if (cancelReload) cancelReload();
  cancelReload = scheduleTimeout(function () {
    cancelReload = null;
    if (!isWanted()) return;
    if (onHome()) homeOutdated = false;
    debugLog("filters", "reloading the page, a hide setting changed");
    tryDispatchNativeCommand({ signalAction: { signal: "SOFT_RELOAD_PAGE" } });
  }, RELOAD_DELAY_MS);
}

function onConfigChange(event) {
  if (event && event.detail && HOME_FILTER_KEYS.indexOf(event.detail.key) !== -1) homeOutdated = true;
}

function onRouteChange() {
  if (homeOutdated && onHome()) reloadPageSoon(onHome);
}

// A reload would restart the video on the watch page.
function onBrowsePage() {
  return onHome() || /^#\/browse/.test(pageHash());
}

// Reloads the open page, unless it plays a video.
export function reloadBrowsePage() {
  if (onBrowsePage()) reloadPageSoon(onBrowsePage);
}

export function initHomeReload() {
  if (unsubscribeRoute) return;
  configChangeEmitter.addEventListener("configChange", onConfigChange);
  unsubscribeRoute = subscribeRoute(onRouteChange);
}

export function destroyHomeReload() {
  if (!unsubscribeRoute) return;
  configChangeEmitter.removeEventListener("configChange", onConfigChange);
  unsubscribeRoute();
  unsubscribeRoute = null;
  if (cancelReload) cancelReload();
  cancelReload = null;
  homeOutdated = false;
}
