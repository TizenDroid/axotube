// Hides chosen tabs of the Library page (hiddenLibraryTabs, a list of browse ids).
// YouTube sends the tabs as a tab row (tvSecondaryNavSectionRenderer) or as tiles in a
// shelf, whose tiles can also arrive later in a horizontalListContinuation.
// Stays in the main bundle: a lazy chunk would miss the first Library response.
import { configRead } from "../config.js";
import { registerNodeVisitor, REMOVE_NODE } from "../shared/responsePipeline.js";
import { debugLog } from "../shared/debugLog.js";

var LIBRARY_ID = "felibrary";
var LIBRARY_HASH = /[?&]c=felibrary(?:&|$)/i;

var unregister = null;
var hiddenIds = []; // lower case, read once per response in shouldRun

function readHiddenIds() {
  var list = configRead("hiddenLibraryTabs");
  if (!Array.isArray(list)) return [];
  return list
    .filter(function (id) { return typeof id === "string" && id; })
    .map(function (id) { return id.toLowerCase(); });
}

// The id can carry a prefix or suffix, so it is searched for, not compared.
function isHiddenId(value) {
  if (typeof value !== "string" || !value) return false;
  var id = value.toLowerCase();
  return hiddenIds.some(function (hidden) { return id.indexOf(hidden) !== -1; });
}

function browseIdOf(endpoint) {
  return endpoint && endpoint.browseEndpoint && endpoint.browseEndpoint.browseId;
}

function isHiddenItem(item) {
  if (!item) return false;
  var tab = item.tabRenderer;
  return (
    isHiddenId(item.tileRenderer && item.tileRenderer.contentId) ||
    isHiddenId(tab && browseIdOf(tab.endpoint)) ||
    isHiddenId(browseIdOf(item.navigationEndpoint)) ||
    isHiddenId(browseIdOf(item))
  );
}

function withoutHidden(items) {
  var kept = items.filter(function (item) { return !isHiddenItem(item); });
  if (kept.length !== items.length) debugLog("filters", "hid library tabs:", items.length - kept.length);
  return kept;
}

function hasContent(tab) {
  return !!(tab && tab.tabRenderer && tab.tabRenderer.content);
}

function filterTabRow(section) {
  if (!Array.isArray(section.tabs)) return;
  var kept = withoutHidden(section.tabs);
  // The open tab carries the content of the page. Without any such tab the page would be blank.
  if (section.tabs.some(hasContent) && !kept.some(hasContent)) {
    var open = section.tabs.filter(hasContent)[0];
    kept = section.tabs.filter(function (tab) { return tab === open || kept.indexOf(tab) !== -1; });
  }
  section.tabs = kept;
}

function filterShelf(node) {
  var shelf = (node.content && node.content.shelfRenderer) || node;
  var list = shelf.content && shelf.content.horizontalListRenderer;
  if (!list || !Array.isArray(list.items) || !list.items.length) return;
  list.items = withoutHidden(list.items);
  // An empty shelf would leave a gap, but one with a continuation still gets tiles.
  var more = Array.isArray(list.continuations) && list.continuations.length;
  if (!list.items.length && !more) return REMOVE_NODE;
}

function libraryTabVisitor(node, ctx) {
  if (ctx.key === "tvSecondaryNavSectionRenderer") return filterTabRow(node);
  if (ctx.key === "horizontalListContinuation") {
    if (Array.isArray(node.items)) node.items = withoutHidden(node.items);
    return;
  }
  return filterShelf(node);
}

// The page a response says it belongs to, "" when it does not say.
function responseBrowseId(root) {
  var services = root.responseContext && root.responseContext.serviceTrackingParams;
  if (Array.isArray(services)) {
    for (var i = 0; i < services.length; i++) {
      var params = services[i] && services[i].params;
      if (!Array.isArray(params)) continue;
      for (var j = 0; j < params.length; j++) {
        if (params[j] && params[j].key === "browse_id" && params[j].value) return String(params[j].value);
      }
    }
  }
  var browse = root.contents && root.contents.tvBrowseRenderer;
  var target = browse && browse.targetId;
  return typeof target === "string" && target.indexOf("browse-feed") === 0 ? target.slice(11) : "";
}

// The response goes first, because the address can still be the old page while it loads.
function isLibraryResponse(root) {
  var id = responseBrowseId(root);
  if (id) return id.toLowerCase() === LIBRARY_ID;
  return LIBRARY_HASH.test((typeof location !== "undefined" && location && location.hash) || "");
}

export function initLibraryTabHider() {
  if (unregister) return;
  unregister = registerNodeVisitor(
    ["tvSecondaryNavSectionRenderer", "richSectionRenderer", "shelfRenderer", "horizontalListContinuation"],
    libraryTabVisitor,
    {
      name: "libraryTabHider",
      priority: 13,
      shouldRun: function (root, meta) {
        hiddenIds = readHiddenIds();
        if (!hiddenIds.length) return false;
        if (meta && (meta.endpoint === "next" || meta.endpoint === "player" || meta.endpoint === "guide")) return false;
        return isLibraryResponse(root);
      },
    }
  );
}

export function destroyLibraryTabHider() {
  if (unregister) unregister();
  unregister = null;
}
