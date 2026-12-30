// Hide every video of the channels picked with "Hide this channel" in the long-press menu.
//
// Channels are matched by name, like in subscriptionFilter.js: a tile carries no channel id.
// Uploaders which that filter has looked up are used, but none are looked up from here.
// So a renamed channel shows up again, and two channels with the same name are hidden together.
// Tiles that show no channel name (Shorts, for example) cannot be matched.
// Strictly ES5 / Chromium 47+ safe.
import { configChangeEmitter, configRead, configWrite } from "../config.js";
import { debugLog } from "../shared/debugLog.js";
import { subscribeRoute } from "../shared/eventBus.js";
import { tryDispatchNativeCommand } from "../shared/nativeCommand.js";
import { registerNodeVisitor, REMOVE_NODE } from "../shared/responsePipeline.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { buildLookup, firstChannelName, isCardOfChannels, nameKey } from "./subscriptionFilter.js";
import { t } from "../translations/t.js";
import { showToast } from "../ui/ytUI.js";

var CARD_TYPES = ["tileRenderer", "lockupViewModel"];
var SHELF_TYPES = ["richSectionRenderer", "shelfRenderer", "clusterShelfRenderer", "clusterShelfViewModel"];
var SHELF_LIST_KEYS = [
  "horizontalListRenderer",
  "gridRenderer",
  "verticalListRenderer",
  "expandedShelfContentsRenderer",
  "shelfListViewModel",
];

var unregisterVisitor = null;
// Lookup of the hidden names, rebuilt for each response while the list is not empty.
var hiddenLookup = {};

function hiddenChannels() {
  var stored = configRead("hiddenChannels");
  return Array.isArray(stored) ? stored : [];
}

function isHiddenCard(item) {
  return isCardOfChannels(item, hiddenLookup);
}

function filterItems(holder, prop) {
  var items = holder[prop];
  // A new array: injected shelves can share theirs with the video queue.
  var kept = items.filter(function (item) {
    return !isHiddenCard(item);
  });
  var dropped = items.length - kept.length;
  if (dropped) {
    holder[prop] = kept;
    debugLog("filters", "removed", dropped, "of", items.length, "items (hidden channels) from a shelf");
  }
  return dropped > 0 && kept.length === 0;
}

// True when the shelf had only videos of hidden channels.
function emptiesShelf(shelf) {
  var content = shelf.content;
  if (content && typeof content === "object") {
    for (var i = 0; i < SHELF_LIST_KEYS.length; i++) {
      var list = content[SHELF_LIST_KEYS[i]];
      if (list && Array.isArray(list.items)) return filterItems(list, "items");
    }
  }
  if (Array.isArray(shelf.items)) return filterItems(shelf, "items");
  if (Array.isArray(shelf.contents)) return filterItems(shelf, "contents");
  return false;
}

function hiddenChannelVisitor(node, ctx) {
  if (SHELF_TYPES.indexOf(ctx.key) !== -1) {
    return emptiesShelf(node) ? REMOVE_NODE : undefined;
  }
  var card = {};
  card[ctx.key] = node;
  if (isHiddenCard(card)) {
    debugLog("filters", "removed a video of a hidden channel");
    return REMOVE_NODE;
  }
}

function shouldRun(_root, meta) {
  var names = hiddenChannels();
  if (!names.length) return false;
  if (meta && (meta.endpoint === "player" || meta.endpoint === "guide")) return false;
  hiddenLookup = buildLookup(names);
  return true;
}

// YouTube keeps the loaded Home and shows it again without a request, so it has to be reloaded
// after the list has changed. Its own soft reload does that; opening Home again does not.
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
    debugLog("filters", "reloading the page, the hidden channels changed");
    tryDispatchNativeCommand({ signalAction: { signal: "SOFT_RELOAD_PAGE" } });
  }, RELOAD_DELAY_MS);
}

function onConfigChange(event) {
  if (event && event.detail && event.detail.key === "hiddenChannels") homeOutdated = true;
}

function onRouteChange() {
  if (homeOutdated && onHome()) reloadPageSoon(onHome);
}

// A reload would restart the video on the watch page.
function onBrowsePage() {
  return onHome() || /^#\/browse/.test(pageHash());
}

export function initChannelHider() {
  if (unregisterVisitor) return;
  configChangeEmitter.addEventListener("configChange", onConfigChange);
  unsubscribeRoute = subscribeRoute(onRouteChange);
  unregisterVisitor = registerNodeVisitor(CARD_TYPES.concat(SHELF_TYPES), hiddenChannelVisitor, {
    name: "channelHider",
    priority: 14,
    shouldRun: shouldRun,
  });
}

export function destroyChannelHider() {
  if (!unregisterVisitor) return;
  unregisterVisitor();
  unregisterVisitor = null;
  hiddenLookup = {};
  configChangeEmitter.removeEventListener("configChange", onConfigChange);
  if (unsubscribeRoute) unsubscribeRoute();
  unsubscribeRoute = null;
  if (cancelReload) cancelReload();
  cancelReload = null;
  homeOutdated = false;
}

// Runs the long-press entry. Showing a channel again is a plain list edit in the settings.
export function hideChannel(name) {
  var clean = firstChannelName(String(name || "").trim());
  if (!clean) return false;
  var names = hiddenChannels();
  if (!buildLookup(names)[nameKey(clean)] && !configWrite("hiddenChannels", names.concat([clean]))) {
    showToast(t("app.name"), t("toasts.channelHideFailed"));
    return false;
  }
  debugLog("filters", "hid the channel", clean);
  showToast(t("app.name"), t("toasts.channelHidden", { name: clean }));
  if (onBrowsePage()) reloadPageSoon(onBrowsePage);
  return true;
}
