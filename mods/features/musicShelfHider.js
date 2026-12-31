// Removes the YouTube Music row from Home ("Listen again" with a "More music" link).
// The row is recognised by where it links to: its title is translated and changes,
// the browse id of the music section is the same in every language.
// Stays in the main bundle: a lazy chunk would miss the first Home response.
import { configRead } from "../config.js";
import { registerNodeVisitor, REMOVE_NODE } from "../shared/responsePipeline.js";
import { debugLog } from "../shared/debugLog.js";

// richSectionRenderer wraps a shelf; removing only the shelf would leave it empty.
var SHELF_KEYS = ["richSectionRenderer", "shelfRenderer", "clusterShelfRenderer", "clusterShelfViewModel"];
// FEmusic_home and friends, and the TV app's own music section.
var MUSIC_BROWSE_ID = /^FE(?:music|topics_music)/;
var HOME_BROWSE_ID = /^FE(?:what_to_watch|topics)$/;
var HOME_HASH = /^#?!?\/?(?:(?:home|browse)\/?)?$/i;
var HOME_HASH_PARAM = /[?&]c=(?:FEwhat_to_watch|FEtopics)(?:&|$)/;
var MAX_DEPTH = 12; // shelf -> link of a tile in it

var unregister = null;
var lastHashWithId = null;
var sawHomeOnHash = false;

function findMusicLink(node, depth) {
  if (!node || typeof node !== "object" || depth > MAX_DEPTH) return "";
  var id = node.browseEndpoint && node.browseEndpoint.browseId;
  if (typeof id === "string" && MUSIC_BROWSE_ID.test(id)) return id;
  var keys = Object.keys(node);
  for (var i = 0; i < keys.length; i++) {
    // Long-press menus and action parameters can hold copies of other cards.
    if (keys[i] === "parameters" || keys[i] === "onLongPressCommand") continue;
    var found = findMusicLink(node[keys[i]], depth + 1);
    if (found) return found;
  }
  return "";
}

// The page a response says it belongs to, "" when it does not say.
function responseBrowseId(root) {
  var browse = root.contents && root.contents.tvBrowseRenderer;
  var surface = browse && browse.content && browse.content.tvSurfaceContentRenderer;
  if (surface && typeof surface.browseId === "string" && surface.browseId) return surface.browseId;
  var services = root.responseContext && root.responseContext.serviceTrackingParams;
  if (!Array.isArray(services)) return "";
  for (var i = 0; i < services.length; i++) {
    var params = services[i] && services[i].params;
    if (!Array.isArray(params)) continue;
    for (var j = 0; j < params.length; j++) {
      if (params[j] && params[j].key === "browse_id" && params[j].value) return String(params[j].value);
    }
  }
  return "";
}

// Only Home: on the Music page itself every row may link to music. The response
// goes first, because the address can still be the old page while it loads.
function isHomeResponse(root) {
  var id = responseBrowseId(root);
  var hash = (typeof location !== "undefined" && location && location.hash) || "";
  if (id) {
    var home = HOME_BROWSE_ID.test(id);
    lastHashWithId = hash;
    sawHomeOnHash = home;
    return home;
  }
  if (lastHashWithId === hash && !sawHomeOnHash) return false;
  return HOME_HASH.test(hash) || HOME_HASH_PARAM.test(hash);
}

function musicShelfVisitor(node) {
  var id = findMusicLink(node, 0);
  if (!id) return;
  debugLog("filters", "removed the music row, link:", id);
  return REMOVE_NODE;
}

export function initMusicShelfHider() {
  if (unregister) return;
  unregister = registerNodeVisitor(SHELF_KEYS, musicShelfVisitor, {
    name: "musicShelfHider",
    priority: 13,
    shouldRun: function (root, meta) {
      if (!configRead("hideMusicShelf")) return false;
      if (meta && (meta.endpoint === "next" || meta.endpoint === "player" || meta.endpoint === "guide")) return false;
      if (meta && typeof meta.text === "string" && !/FE(?:music|topics_music)/.test(meta.text)) return false;
      return isHomeResponse(root);
    },
  });
}

export function destroyMusicShelfHider() {
  if (unregister) unregister();
  unregister = null;
  lastHashWithId = null;
  sawHomeOnHash = false;
}
