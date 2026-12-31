// Shared helpers for reading YouTube TV InnerTube browse/shelf JSON payloads.
// Strictly ES5 / Chromium 38-47 safe and stateless (safe to import from chunks).

export var SHELF_TYPES = [
  "richSectionRenderer",
  "shelfRenderer",
  "clusterShelfRenderer",
  "clusterShelfViewModel",
];

export var SHELF_LIST_KEYS = [
  "horizontalListRenderer",
  "gridRenderer",
  "verticalListRenderer",
  "expandedShelfContentsRenderer",
  "shelfListViewModel",
];

export function textOf(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value !== "object") return "";
  if (typeof value.simpleText === "string") return value.simpleText;
  if (typeof value.content === "string") return value.content;
  var runs = value.runs;
  if (!Array.isArray(runs)) return "";
  var out = "";
  for (var i = 0; i < runs.length; i++) {
    if (runs[i] && typeof runs[i].text === "string") out += runs[i].text;
  }
  return out;
}

// The browseId a response belongs to, or "" when the payload does not specify one.
export function responseBrowseId(root) {
  if (!root || typeof root !== "object") return "";
  var browse = root.contents && root.contents.tvBrowseRenderer;
  var surface = browse && browse.content && browse.content.tvSurfaceContentRenderer;
  if (surface && typeof surface.browseId === "string" && surface.browseId) {
    return surface.browseId;
  }
  var services = root.responseContext && root.responseContext.serviceTrackingParams;
  if (Array.isArray(services)) {
    for (var i = 0; i < services.length; i++) {
      var params = services[i] && services[i].params;
      if (!Array.isArray(params)) continue;
      for (var j = 0; j < params.length; j++) {
        if (params[j] && params[j].key === "browse_id" && params[j].value) {
          return String(params[j].value);
        }
      }
    }
  }
  var target = browse && browse.targetId;
  if (typeof target === "string" && target.indexOf("browse-feed") === 0) {
    return target.slice(11);
  }
  return "";
}

export function getShelfItems(shelf) {
  if (!shelf || typeof shelf !== "object") return [];
  var content = shelf.content;
  if (content && typeof content === "object") {
    for (var i = 0; i < SHELF_LIST_KEYS.length; i++) {
      var list = content[SHELF_LIST_KEYS[i]];
      if (list && Array.isArray(list.items)) return list.items;
    }
    var keys = Object.keys(content);
    for (var j = 0; j < keys.length; j++) {
      var child = content[keys[j]];
      if (child && Array.isArray(child.items)) return child.items;
    }
  }
  if (Array.isArray(shelf.items)) return shelf.items;
  return Array.isArray(shelf.contents) ? shelf.contents : [];
}
