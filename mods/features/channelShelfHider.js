// Removes rows made of channel tiles ("Your top channels") from the feeds.
// Rows are recognised by their content, never by their translated title.
// Stays in the main bundle: a lazy chunk would miss the first Home response.
import { configRead } from "../config.js";
import { registerNodeVisitor, REMOVE_NODE } from "../shared/responsePipeline.js";
import { debugLog } from "../shared/debugLog.js";

var CHANNEL_ID_RE = /^UC[\w-]{22}$/;
var ROUND_TILE_STYLE = "TILE_STYLE_YTLR_ROUND";
// A majority, not all: these rows can end with a "More" tile that is no channel.
var MIN_CHANNEL_SHARE = 0.6;

var unregister = null;

function opensChannel(command) {
  var id = command && command.browseEndpoint && command.browseEndpoint.browseId;
  return typeof id === "string" && CHANNEL_ID_RE.test(id);
}

function isChannelTile(tile) {
  var command = tile.onSelectCommand || {};
  if (command.watchEndpoint) return false;
  if (opensChannel(command)) return true;
  var executor = command.commandExecutorCommand;
  if (executor && Array.isArray(executor.commands) && executor.commands.some(opensChannel)) return true;
  return tile.style === ROUND_TILE_STYLE;
}

// Only horizontal rows: a grid of channels is a page the user opened on purpose.
export function isChannelShelf(shelf) {
  var list = shelf && shelf.content && shelf.content.horizontalListRenderer;
  if (!list || !Array.isArray(list.items)) return false;
  var tiles = 0;
  var channels = 0;
  for (var i = 0; i < list.items.length; i++) {
    var tile = list.items[i] && list.items[i].tileRenderer;
    if (!tile) continue;
    tiles++;
    if (isChannelTile(tile)) channels++;
  }
  return tiles > 0 && channels >= tiles * MIN_CHANNEL_SHARE;
}

// Channels in search results are what the user searched for. The address can
// still say "search" while the next page loads, so a browse page always counts
// as a feed.
function isSearchResponse(root) {
  var contents = root && root.contents;
  if (contents && contents.tvBrowseRenderer) return false;
  if (contents && contents.sectionListRenderer) return true;
  var hash = (typeof location !== "undefined" && location.hash) || "";
  return /^#?\/?search/.test(hash);
}

function removeChannelShelf(shelf) {
  if (!isChannelShelf(shelf)) return undefined;
  debugLog("shelves", "removed a channel row");
  return REMOVE_NODE;
}

export function initChannelShelfHider() {
  if (unregister) return;
  unregister = registerNodeVisitor("shelfRenderer", removeChannelShelf, {
    name: "channelShelfHider",
    // Before the visitors that work on single tiles, so none is spent on a removed row.
    priority: 15,
    shouldRun: function (root, meta) {
      if (!configRead("hideChannelShelves")) return false;
      if (meta && typeof meta.text === "string" && meta.text.indexOf("shelfRenderer") === -1) return false;
      return !isSearchResponse(root);
    },
  });
}

export function destroyChannelShelfHider() {
  if (unregister) unregister();
  unregister = null;
}
