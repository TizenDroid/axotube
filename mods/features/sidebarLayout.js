// Sidebar layout: the order of the entries, channels pinned from their channel page, and the
// account row above Home. Hiding entries is mods/ui/customGuideAction.js; it runs before this
// (response hooks follow the response filters), so pinned channels stay when
// "Hide sidebar channels" is on.
// Strictly ES5 / Chromium 38-47 safe.
import { configRead, configWrite } from "../config.js";
import { resolveGuideItemKey } from "../ui/customGuideAction.js";
import { ButtonRenderer, showToast } from "../ui/ytUI.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import { debugLog } from "../shared/debugLog.js";
import { t } from "../translations/t.js";

var CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{10,}$/;

// The entries of the last sidebar YouTube sent, in YouTube's own order: [{ key, title, icon }].
var seenEntries = [];
var unhook = null;

function listSetting(key) {
  var value = configRead(key);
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

// Settings lists hold only strings, so a pinned channel is stored as "<channel id>|<name>".
export function getPinnedChannels() {
  return listSetting("sidebarPinnedChannels").map(function (stored) {
    var cut = stored.indexOf("|");
    var id = (cut === -1 ? stored : stored.slice(0, cut)).trim();
    return { id: id, title: (cut === -1 ? "" : stored.slice(cut + 1).trim()) || id, stored: stored };
  }).filter(function (channel) {
    return CHANNEL_ID_RE.test(channel.id);
  });
}

function isPinned(id) {
  return getPinnedChannels().some(function (channel) { return channel.id === id; });
}

// Stored order first, then everything it does not name. Array.sort is not stable before Chrome 70.
function sortByOrder(list, keyOf) {
  var order = listSetting("sidebarContentsOrder");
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

function addPinnedChannels(guide, section) {
  var present = {};
  guide.items.forEach(function (part) {
    var items = part && part.guideSectionRenderer && part.guideSectionRenderer.items;
    if (Array.isArray(items)) items.forEach(function (item) { present[entryKey(item)] = true; });
  });
  getPinnedChannels().forEach(function (channel) {
    if (present[channel.id]) return;
    present[channel.id] = true;
    section.items.push({
      guideEntryRenderer: {
        navigationEndpoint: { browseEndpoint: { browseId: channel.id } },
        trackingParams: null,
        formattedTitle: { simpleText: channel.title },
        icon: { iconType: "PERSON" },
      },
    });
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
  addPinnedChannels(r, section);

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

  if (listSetting("sidebarContentsOrder").length) section.items = sortByOrder(section.items, entryKey);
  debugLog("navigation", "sidebar:", section.items.length, "entries,", getPinnedChannels().length, "pinned");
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
  var order = listSetting("sidebarContentsOrder").slice();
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

function channelIdOf(r) {
  var services = (r.responseContext && r.responseContext.serviceTrackingParams) || [];
  for (var i = 0; i < services.length; i++) {
    var params = (services[i] && services[i].params) || [];
    for (var j = 0; j < params.length; j++) {
      if (params[j] && params[j].key === "browse_id" && CHANNEL_ID_RE.test(params[j].value)) {
        return params[j].value;
      }
    }
  }
  return "";
}

export function addSidebarChannelButton(r) {
  var browse = r && r.contents && r.contents.tvBrowseRenderer;
  var surface = browse && browse.content && browse.content.tvSurfaceContentRenderer;
  var header = surface && surface.header && surface.header.channelHeaderRenderer;
  if (!header || !Array.isArray(header.buttons) || !configRead("enableSidebarChannelButton")) return;
  var id = channelIdOf(r);
  var title = textOf(header.title);
  if (!id || !title) return;
  // The same response can pass through here twice.
  var added = header.buttons.some(function (button) {
    var command = button && button.buttonRenderer && button.buttonRenderer.command;
    return !!(command && command.customAction && command.customAction.action === "AXO_TOGGLE_SIDEBAR_CHANNEL");
  });
  if (added) return;
  var pinned = isPinned(id);
  header.buttons.push({
    buttonRenderer: ButtonRenderer(
      false,
      pinned ? t("sidebar.removeChannel") : t("sidebar.addChannel"),
      pinned ? "REMOVE" : "ADD",
      { customAction: { action: "AXO_TOGGLE_SIDEBAR_CHANNEL", parameters: { id: id, title: title } } }
    ),
  });
}

export function toggleSidebarChannel(channel) {
  if (!channel || !CHANNEL_ID_RE.test(channel.id)) return;
  var pinned = isPinned(channel.id);
  var next = getPinnedChannels().filter(function (other) {
    return other.id !== channel.id;
  }).map(function (other) {
    return other.stored;
  });
  if (!pinned) next.push(channel.id + "|" + channel.title);
  configWrite("sidebarPinnedChannels", next);
  showToast(t("app.name"), t(pinned ? "sidebar.channelRemoved" : "sidebar.channelAdded", { name: channel.title }));
}

export function initSidebarLayout() {
  if (unhook) return;
  unhook = registerResponseHook(function sidebarLayoutHook(r) {
    applySidebarLayout(r);
    addSidebarChannelButton(r);
  }, { name: "sidebarLayout" });
}

export function destroySidebarLayout() {
  if (unhook) unhook();
  unhook = null;
  seenEntries = [];
}
