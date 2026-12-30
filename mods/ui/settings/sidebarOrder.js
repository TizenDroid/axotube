// "Sort sidebar" and "Pinned channels" in the TV settings. The sidebar itself is changed by
// mods/features/sidebarLayout.js.
// Sorting takes two presses: pick an entry, then press the one whose place it should take.
// Strictly ES5 / Chromium 47+ safe.
import { configRead } from "../../config.js";
import { t } from "../../translations/t.js";
import { writeClientSetting } from "../../shared/clientSettings.js";
import { getPinnedChannels, getSidebarEntries, moveSidebarEntry } from "../../features/sidebarLayout.js";

// Refilled in place, so the open screen shows the new order.
var orderRows = [];
var pickedKey = null;

function fillOrderRows() {
  orderRows.length = 0;
  getSidebarEntries().forEach(function (entry) {
    orderRows.push({
      name: entry.title,
      icon: entry.icon,
      hint: entry.key === pickedKey ? t("settings.home.sidebarOrder.picked") : undefined,
      action: "SETTINGS_SORT_SIDEBAR",
      actionParams: { key: entry.key },
    });
  });
  if (!orderRows.length) orderRows.push({ text: t("settings.home.sidebarOrder.empty") });
  if ((configRead("sidebarContentsOrder") || []).length) {
    orderRows.push({
      name: t("settings.home.sidebarOrder.reset"),
      icon: "REPLAY",
      action: "SETTINGS_SORT_SIDEBAR",
      actionParams: { reset: true },
    });
  }
  return orderRows;
}

export function pressSidebarOrderRow(params) {
  if (params.reset) {
    writeClientSetting("sidebarContentsOrder", "rawValue", []);
    pickedKey = null;
  } else if (pickedKey === null) {
    pickedKey = params.key;
  } else {
    moveSidebarEntry(pickedKey, params.key);
    pickedKey = null;
  }
  fillOrderRows();
}

export function sidebarOrderNode() {
  var title = t("settings.home.sidebarOrder.title");
  return {
    name: title,
    icon: "SORT",
    value: null,
    menuHeader: { title: title, subtitle: t("settings.home.sidebarOrder.subtitle") },
    options: fillOrderRows(),
    refresh: function (show) {
      pickedKey = null;
      fillOrderRows();
      show();
    },
  };
}

export function pinnedChannelsNode() {
  var channels = getPinnedChannels();
  if (!channels.length) return null;
  var title = t("settings.home.pinnedChannels.title");
  return {
    name: title,
    icon: "ACCOUNT_CIRCLE",
    value: null,
    arrayToEdit: "sidebarPinnedChannels",
    menuHeader: { title: title, subtitle: t("settings.home.pinnedChannels.subtitle") },
    options: channels.map(function (channel) {
      return { name: channel.title, icon: "ACCOUNT_CIRCLE", value: channel.stored };
    }),
  };
}
