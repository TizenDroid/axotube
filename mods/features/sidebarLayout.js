// Sidebar order and the account row above Home. Hiding entries is mods/ui/customGuideAction.js;
// it runs before this (response hooks follow the response filters), so hidden entries are never
// listed for sorting.
// Strictly ES5 / Chromium 38-47 safe.
import { configRead, configWrite } from "../config.js";
import { resolveGuideItemKey } from "../ui/customGuideAction.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import { debugLog } from "../shared/debugLog.js";

// The entries of the last sidebar YouTube sent, in YouTube's own order: [{ key, title, icon }].
var seenEntries = [];
var unhook = null;

function sidebarOrder() {
  var value = configRead("sidebarContentsOrder");
  return Array.isArray(value) ? value : [];
}

function textOf(value) {
  if (!value) return "";
  if (Array.isArray(value.runs)) {
    return value.runs.map(function (run) { return (run && run.text) || ""; }).join("");
  }
  return value.simpleText || "";
}

function entryKey(item) {
  var entry = item && item.guideEntryRenderer;
  if (!entry) return "";
  var nav = entry.navigationEndpoint || entry.serviceEndpoint;
  // The page first: channels can share an icon.
  return (nav && nav.browseEndpoint && nav.browseEndpoint.browseId) || resolveGuideItemKey(entry);
}

// Stored order first, then everything it does not name. Array.sort is not stable before Chrome 70.
function sortByOrder(list, keyOf) {
  var order = sidebarOrder();
  if (!order.length) return list.slice();
  return list.map(function (item, index) {
    var rank = order.indexOf(keyOf(item));
    return { item: item, index: index, rank: rank === -1 ? order.length : rank };
  }).sort(function (a, b) {
    return a.rank - b.rank || a.index - b.index;
  }).map(function (row) {
    return row.item;
  });
}

function hideAccountRow(guide) {
  var section = guide.topbar && guide.topbar.guideSectionRenderer;
  if (!section || !Array.isArray(section.items) || !configRead("hideAccountOnSidebar")) return;
  // Only the account row: YouTube may put something else up there later.
  section.items = section.items.filter(function (item) {
    return !(item && item.guideAccountEntryRenderer);
  });
}

export function applySidebarLayout(r) {
  if (!r || !Array.isArray(r.items)) return;
  var section = r.items[0] && r.items[0].guideSectionRenderer;
  if (!section || !Array.isArray(section.items)) return;

  hideAccountRow(r);

  var known = {};
  seenEntries = [];
  section.items.forEach(function (item) {
    var key = entryKey(item);
    if (!key || known[key]) return;
    known[key] = true;
    var entry = item.guideEntryRenderer;
    seenEntries.push({
      key: key,
      title: textOf(entry.formattedTitle) || textOf(entry.title) || key,
      // Channels show their picture instead of an icon.
      icon: (entry.icon && entry.icon.iconType) || "ACCOUNT_CIRCLE",
    });
  });

  if (!sidebarOrder().length) return;
  section.items = sortByOrder(section.items, entryKey);
  debugLog("navigation", "sorted the sidebar:", section.items.length, "entries");
}

// The entries as the sidebar shows them now, for the "Sort sidebar" screen.
export function getSidebarEntries() {
  return sortByOrder(seenEntries, function (entry) { return entry.key; });
}

// The same entries for the phone page, as "<key>|<title>". They keep YouTube's order: the page
// sorts them itself, also by an order that is not saved yet.
export function listSidebarEntries() {
  return seenEntries.map(function (entry) { return entry.key + "|" + entry.title; });
}

// Moves an entry to the place another one holds. Hidden entries keep their place in the list.
export function moveSidebarEntry(key, targetKey) {
  var order = sidebarOrder().slice();
  seenEntries.forEach(function (entry) {
    if (order.indexOf(entry.key) === -1) order.push(entry.key);
  });
  var from = order.indexOf(key);
  var to = order.indexOf(targetKey);
  if (from === -1 || to === -1 || from === to) return;
  order.splice(from, 1);
  order.splice(to, 0, key);
  configWrite("sidebarContentsOrder", order);
}

export function initSidebarLayout() {
  if (unhook) return;
  unhook = registerResponseHook(applySidebarLayout, { name: "sidebarLayout" });
}

export function destroySidebarLayout() {
  if (unhook) unhook();
  unhook = null;
  seenEntries = [];
}
