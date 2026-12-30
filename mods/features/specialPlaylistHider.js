// Hides the Watch Later and Liked Videos playlists, as a row of their videos
// and as a playlist tile. They are recognised by playlist id, never by their
// translated title.
// Stays in the main bundle: a lazy chunk would miss the first response.
import { configRead } from "../config.js";
import { registerNodeVisitor, REMOVE_NODE } from "../shared/responsePipeline.js";
import { getLockupTapCommand, unwrapCard } from "../shared/lockupHelper.js";
import { debugLog } from "../shared/debugLog.js";

// The playlist's own id, or the id of the page that shows it.
var SPECIAL_IDS = {
  WL: "WL",
  VLWL: "WL",
  FEmy_youtube: "WL",
  LL: "LL",
  VLLL: "LL"
};

var unregister = null;

function toSpecialId(id) {
  return typeof id === "string" && Object.prototype.hasOwnProperty.call(SPECIAL_IDS, id) ? SPECIAL_IDS[id] : null;
}

function hiddenIds(key) {
  var ids = configRead(key);
  return Array.isArray(ids) ? ids : [];
}

function browseTarget(command) {
  return toSpecialId(command && command.browseEndpoint && command.browseEndpoint.browseId);
}

function commandOf(card) {
  return card.onSelectCommand || getLockupTapCommand(card);
}

function tilePlaylist(card) {
  return toSpecialId(card.contentId) || browseTarget(commandOf(card));
}

function shelfItems(shelf) {
  var list = shelf.content && shelf.content.horizontalListRenderer;
  return list && Array.isArray(list.items) ? list.items : [];
}

// The playlist all videos of the row play from. One such video is not enough:
// a mixed row can hold a video that was started from Watch Later.
function playlistOfVideos(items) {
  var found = null;
  for (var i = 0; i < items.length; i++) {
    var card = unwrapCard(items[i]);
    var command = card && commandOf(card.node);
    if (!command || !command.watchEndpoint) continue;
    var id = toSpecialId(command.watchEndpoint.playlistId);
    if (!id || (found && found !== id)) return null;
    found = id;
  }
  return found;
}

function shelfPlaylist(shelf) {
  var run = shelf.title && Array.isArray(shelf.title.runs) && shelf.title.runs[0];
  return (
    browseTarget(shelf.endpoint) ||
    browseTarget(run && run.navigationEndpoint) ||
    playlistOfVideos(shelfItems(shelf))
  );
}

function isHiddenTile(card, hidden) {
  var id = tilePlaylist(card);
  return !!id && hidden.indexOf(id) !== -1;
}

// Without its tiles such a row would stay behind as an empty title.
function hasOnlyHiddenTiles(shelf) {
  var hidden = hiddenIds("hiddenSpecialPlaylistTiles");
  var items = shelfItems(shelf);
  if (!hidden.length || !items.length) return false;
  return items.every(function (item) {
    var card = unwrapCard(item);
    return !!card && isHiddenTile(card.node, hidden);
  });
}

function visitShelf(shelf) {
  var id = shelfPlaylist(shelf);
  var hidden = !!id && hiddenIds("hiddenSpecialPlaylistShelves").indexOf(id) !== -1;
  if (!hidden && !hasOnlyHiddenTiles(shelf)) return undefined;
  debugLog("filters", "removed a playlist row", id || "(only hidden playlist tiles)");
  return REMOVE_NODE;
}

function visitTile(card) {
  if (!isHiddenTile(card, hiddenIds("hiddenSpecialPlaylistTiles"))) return undefined;
  debugLog("filters", "removed a playlist tile", tilePlaylist(card));
  return REMOVE_NODE;
}

export function initSpecialPlaylistHider() {
  if (unregister) return;
  var removers = [
    registerNodeVisitor("shelfRenderer", visitShelf, {
      name: "specialPlaylistRows",
      priority: 15,
      shouldRun: function () {
        return hiddenIds("hiddenSpecialPlaylistShelves").length > 0 || hiddenIds("hiddenSpecialPlaylistTiles").length > 0;
      }
    }),
    registerNodeVisitor(["tileRenderer", "lockupViewModel"], visitTile, {
      name: "specialPlaylistTiles",
      priority: 15,
      shouldRun: function () {
        return hiddenIds("hiddenSpecialPlaylistTiles").length > 0;
      }
    })
  ];
  unregister = function () {
    removers.forEach(function (remove) { remove(); });
  };
}

export function destroySpecialPlaylistHider() {
  if (unregister) unregister();
  unregister = null;
}
