// Takes the view count off every tile (hideViewCounts, off by default).
// Finds it by structure, never by the word "views", so any language works.
// Stays in the main bundle: a lazy chunk would miss the first Home response.
//
// YouTube sends the count in one of these forms:
//   tile, icon form:     channel | "   " | PLAY_ARROW icon | count | "   " | age
//   tile, text form:     badge | count (has a spoken label) | "•" | age
//   lockup, icon form:   channel | count (has the PLAY_ARROW icon) | age
//   lockup, text form:   row 1: channel, row 2: count | age (has a spoken label)
//   next-video cards:    a field named viewCountText or shortViewCountText
// Live tiles show current viewers in the same place. Those stay.
import { configRead } from "../config.js";
import { registerNodeVisitor } from "../shared/responsePipeline.js";
import { debugLog } from "../shared/debugLog.js";

var COUNT_ICON = /^PLAY_ARROW/;
var SEPARATOR = /^[\s\u00a0•·|]*$/;
var CARD_KEYS = [
  "pivotVideoRenderer",
  "playerOverlayAutoplayRenderer",
  "videoRenderer",
  "gridVideoRenderer",
  "compactVideoRenderer",
];
var CARD_FIELDS = ["viewCountText", "shortViewCountText"];

var unregister = null;

function plainText(text) {
  if (!text) return "";
  if (typeof text.simpleText === "string") return text.simpleText;
  var out = "";
  var runs = Array.isArray(text.runs) ? text.runs : [];
  for (var i = 0; i < runs.length; i++) out += (runs[i] && runs[i].text) || "";
  return out;
}

function lineItem(items, index) {
  return (items[index] && items[index].lineItemRenderer) || {};
}

function isSeparator(item) {
  return !!item.text && !item.icon && !item.badge && SEPARATOR.test(plainText(item.text));
}

function isCountIcon(item) {
  return !!item.icon && COUNT_ICON.test(item.icon.iconType || "");
}

// Text form. A count with nothing behind it looks like the age that the icon
// form leaves behind, but that age is always on the first line of a video.
function findLabelledCount(items, lineIndex, isPlaylist) {
  for (var i = 0; i < items.length; i++) {
    var item = lineItem(items, i);
    if (!item.text || isSeparator(item)) continue;
    if (!item.text.accessibility) return -1;
    return i < items.length - 1 || lineIndex > 0 || isPlaylist ? i : -1;
  }
  return -1;
}

// Removes the count and one separator next to it. Returns true if it did.
function stripLine(items, lineIndex, isPlaylist) {
  var start = -1;
  for (var i = 0; i < items.length && start === -1; i++) {
    if (isCountIcon(lineItem(items, i))) start = i;
  }
  var length = 2;
  if (start === -1) {
    start = findLabelledCount(items, lineIndex, isPlaylist);
    length = 1;
  }
  if (start === -1) return false;
  if (isSeparator(lineItem(items, start + length))) {
    length++;
  } else if (start > 0 && isSeparator(lineItem(items, start - 1))) {
    start--;
    length++;
  }
  items.splice(start, length);
  return true;
}

function isLiveTile(tile) {
  var header = tile.header && tile.header.tileHeaderRenderer;
  var overlays = (header && header.thumbnailOverlays) || [];
  for (var i = 0; i < overlays.length; i++) {
    var status = overlays[i] && overlays[i].thumbnailOverlayTimeStatusRenderer;
    if (status && status.style === "LIVE") return true;
  }
  return false;
}

function stripTile(tile) {
  var isPlaylist = tile.contentType === "TILE_CONTENT_TYPE_PLAYLIST";
  // Channel tiles carry a labelled subscriber count.
  if (!isPlaylist && tile.contentType !== "TILE_CONTENT_TYPE_VIDEO") return false;
  var meta = tile.metadata && tile.metadata.tileMetadataRenderer;
  if (!meta || !Array.isArray(meta.lines) || isLiveTile(tile)) return false;
  var changed = false;
  for (var i = meta.lines.length - 1; i >= 0; i--) {
    var line = meta.lines[i] && meta.lines[i].lineRenderer;
    if (!line || !Array.isArray(line.items) || !stripLine(line.items, i, isPlaylist)) continue;
    changed = true;
    if (!line.items.length) meta.lines.splice(i, 1);
  }
  // YouTube itself sends tiles without "lines", but never with an empty list.
  if (changed && !meta.lines.length) delete meta.lines;
  return changed;
}

function countPartIndex(parts, rowIndex) {
  for (var i = 0; i < parts.length; i++) {
    var icon = parts[i] && parts[i].leadingIcon;
    if (icon && COUNT_ICON.test(icon.name || "")) return i;
  }
  // The first row is the channel. In the text form only the age has a label.
  var isTextForm =
    rowIndex > 0 && parts.length > 1 && parts[0] && !parts[0].accessibilityLabel && parts[1] && parts[1].accessibilityLabel;
  return isTextForm ? 0 : -1;
}

function isLiveLockup(lockup) {
  var image = lockup.contentImage && lockup.contentImage.thumbnailViewModel;
  var overlays = (image && image.overlays) || [];
  for (var i = 0; i < overlays.length; i++) {
    var overlay = overlays[i] && overlays[i].thumbnailBottomOverlayViewModel;
    var badges = (overlay && overlay.badges) || [];
    for (var j = 0; j < badges.length; j++) {
      var badge = badges[j] && badges[j].thumbnailBadgeViewModel;
      if (badge && /_LIVE$/.test(badge.badgeStyle || "")) return true;
    }
  }
  return false;
}

function stripLockup(lockup) {
  var meta = lockup.metadata && lockup.metadata.lockupMetadataViewModel;
  var content = meta && meta.metadata && meta.metadata.contentMetadataViewModel;
  var rows = content && content.metadataRows;
  if (!Array.isArray(rows) || isLiveLockup(lockup)) return false;
  var changed = false;
  for (var i = rows.length - 1; i >= 0; i--) {
    var parts = rows[i] && rows[i].metadataParts;
    if (!Array.isArray(parts)) continue;
    var index = countPartIndex(parts, i);
    if (index === -1) continue;
    // The separator is the "delimiter" field, drawn only between two parts.
    parts.splice(index, 1);
    changed = true;
    if (!parts.length && !rows[i].badges) rows.splice(i, 1);
  }
  return changed;
}

function stripCard(card) {
  var changed = false;
  for (var i = 0; i < CARD_FIELDS.length; i++) {
    if (card[CARD_FIELDS[i]] === undefined) continue;
    delete card[CARD_FIELDS[i]];
    changed = true;
  }
  return changed;
}

function viewCountVisitor(node, ctx) {
  var changed;
  if (ctx.key === "tileRenderer") changed = stripTile(node);
  else if (ctx.key === "lockupViewModel") changed = stripLockup(node);
  else changed = stripCard(node);
  if (changed) debugLog("filters", "removed a view count:", ctx.key, node.contentId || node.videoId || "");
}

export function initViewCountHider() {
  if (unregister) return;
  unregister = registerNodeVisitor(["tileRenderer", "lockupViewModel"].concat(CARD_KEYS), viewCountVisitor, {
    name: "viewCountHider",
    // After the filters that remove whole tiles.
    priority: 30,
    shouldRun: function () {
      return configRead("hideViewCounts") === true;
    },
  });
}

export function destroyViewCountHider() {
  if (unregister) unregister();
  unregister = null;
}
