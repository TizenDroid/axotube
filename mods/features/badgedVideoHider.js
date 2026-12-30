// Removes videos by the badge they carry, from every row and grid.
// Stays in the main bundle: a lazy chunk would miss the first Home response.
import { configRead } from "../config.js";
import { registerNodeVisitor, REMOVE_NODE } from "../shared/responsePipeline.js";
import { badgeCategories } from "../shared/videoBadges.js";
import { debugLog } from "../shared/debugLog.js";

// Badge category (shared/videoBadges.js) -> the setting that hides it.
var SETTING_BY_CATEGORY = {
  members: "hideMembersOnlyVideos",
  paid: "hidePaidVideos",
  free: "hideFreeWithAdsVideos",
};

var VIDEO_KEYS = [
  "tileRenderer",
  "lockupViewModel",
  "videoRenderer",
  "gridVideoRenderer",
  "compactVideoRenderer",
];
var SHELF_KEYS = ["shelfRenderer", "clusterShelfRenderer", "clusterShelfViewModel"];

var unregister = null;
// Categories to hide in the current response, set by shouldRun.
var activeCategories = [];

function readActiveCategories() {
  var out = [];
  for (var category in SETTING_BY_CATEGORY) {
    if (configRead(SETTING_BY_CATEGORY[category])) out.push(category);
  }
  return out;
}

function hiddenCategory(video) {
  var found = badgeCategories(video);
  for (var i = 0; i < found.length; i++) {
    if (activeCategories.indexOf(found[i]) !== -1) return found[i];
  }
  return "";
}

function videoIn(item) {
  if (!item || typeof item !== "object") return null;
  for (var i = 0; i < VIDEO_KEYS.length; i++) {
    if (item[VIDEO_KEYS[i]]) return item[VIDEO_KEYS[i]];
  }
  return null;
}

function shelfItems(shelf) {
  var content = shelf.content;
  if (content && typeof content === "object") {
    var keys = Object.keys(content);
    for (var i = 0; i < keys.length; i++) {
      if (content[keys[i]] && Array.isArray(content[keys[i]].items)) return content[keys[i]].items;
    }
  }
  if (Array.isArray(shelf.items)) return shelf.items;
  return Array.isArray(shelf.contents) ? shelf.contents : [];
}

// A row where every video goes would leave its title behind. Stops at the first
// video that stays, so normal rows cost one extra check.
function losesAllVideos(shelf) {
  var items = shelfItems(shelf);
  for (var i = 0; i < items.length; i++) {
    var video = videoIn(items[i]);
    if (!video || !hiddenCategory(video)) return false;
  }
  return items.length > 0;
}

function badgedVideoVisitor(node, ctx) {
  if (SHELF_KEYS.indexOf(ctx.key) !== -1) {
    if (!losesAllVideos(node)) return;
    debugLog("filters", "removed a row with only badged videos");
    return REMOVE_NODE;
  }
  var category = hiddenCategory(node);
  if (!category) return;
  debugLog("filters", "removed a video, badge:", category, node.contentId || node.videoId || "");
  return REMOVE_NODE;
}

export function initBadgedVideoHider() {
  if (unregister) return;
  unregister = registerNodeVisitor(VIDEO_KEYS.concat(SHELF_KEYS), badgedVideoVisitor, {
    name: "badgedVideoHider",
    priority: 14,
    shouldRun: function (_root, meta) {
      activeCategories = readActiveCategories();
      if (!activeCategories.length) return false;
      // "adge" covers badge and Badge.
      return !meta || typeof meta.text !== "string" || meta.text.indexOf("adge") !== -1;
    },
  });
}

export function destroyBadgedVideoHider() {
  if (unregister) unregister();
  unregister = null;
}
