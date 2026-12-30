import { configChangeEmitter, configRead } from "../config.js";
import getCommandExecutor from "./customCommandExecution.js";

var BROWSE_ID_TO_SIDEBAR_KEY = {
  FEshorts: "SHORTS",
  FEwhat_to_watch: "WHAT_TO_WATCH",
  FEtopics: "WHAT_TO_WATCH",
  FEtopics_sports: "TROPHY",
  FEtopics_news: "NEWS",
  FEtopics_music: "YOUTUBE_MUSIC",
  FEtopics_podcasts: "BROADCAST",
  FEtopics_movies: "CLAPPERBOARD",
  FEtopics_live: "LIVE",
  FEtopics_gaming: "GAMING",
  FEsubscriptions: "SUBSCRIPTIONS",
  FElibrary: "TAB_LIBRARY",
  FEtopics_more: "TAB_MORE",
};

export function resolveGuideItemKey(item) {
  if (!item || typeof item !== "object") return "";
  var nav = item.navigationEndpoint || item.serviceEndpoint || null;
  // Explicit searchEndpoint always resolves to "SEARCH" so fallback keys
  // (or Shorts/missing iconType entries) can never collide with Search.
  if (nav && nav.searchEndpoint) {
    return "SEARCH";
  }
  var iconType = item.icon && typeof item.icon.iconType === "string" ? item.icon.iconType : "";
  if (iconType) return iconType;
  var browseId = nav && nav.browseEndpoint && typeof nav.browseEndpoint.browseId === "string"
    ? nav.browseEndpoint.browseId
    : "";
  if (browseId && Object.prototype.hasOwnProperty.call(BROWSE_ID_TO_SIDEBAR_KEY, browseId)) {
    return BROWSE_ID_TO_SIDEBAR_KEY[browseId];
  }
  if (item.reelWatchEndpoint || (nav && nav.reelWatchEndpoint)) {
    return "SHORTS";
  }
  return "";
}

// Registered after the AdBlock response filter in the shared JSON pipeline.
export function filterGuideItems(r) {
  if (!r || !Array.isArray(r.items)) return;
  var disabledSidebarContents = configRead("disabledSidebarContents");
  var disableChannelsOnSidebar = configRead("disableChannelsOnSidebar");
  var hasDisabled = Array.isArray(disabledSidebarContents) && disabledSidebarContents.length > 0;
  if (!hasDisabled && !disableChannelsOnSidebar) return;

  var disabledSet = {};
  if (hasDisabled) {
    for (var d = 0; d < disabledSidebarContents.length; d++) {
      var entry = disabledSidebarContents[d];
      if (typeof entry === "string" && entry) {
        disabledSet[entry] = true;
      }
    }
  }

  for (var i = 0; i < r.items.length; i++) {
    var section = r.items[i] && r.items[i].guideSectionRenderer;
    if (!section || !Array.isArray(section.items)) continue;
    for (var j = 0; j < section.items.length; j++) {
      var item = section.items[j] && section.items[j].guideEntryRenderer;
      if (!item) continue;
      var itemNav = item.navigationEndpoint || item.serviceEndpoint;
      var isSearchItem = !!(itemNav && itemNav.searchEndpoint);
      var key = resolveGuideItemKey(item);
      var hideByKey = hasDisabled && key && !!disabledSet[key];
      // Never hide a searchEndpoint entry unless "SEARCH" is explicitly disabled.
      if (isSearchItem && !disabledSet.SEARCH) {
        hideByKey = false;
      }
      var hideChannel = !!(disableChannelsOnSidebar && item.thumbnail && !isSearchItem);
      if (hideByKey || hideChannel) {
        section.items.splice(j, 1);
        j--;
      }
    }
  }
}

// These settings change the sidebar while its response is read, so it has to load again.
var GUIDE_RELOAD_KEYS = [
  "disabledSidebarContents",
  "disableChannelsOnSidebar",
  "sidebarContentsOrder",
  "sidebarPinnedChannels",
  "hideAccountOnSidebar",
];

var guideConfigListener = null;

export function initCustomGuideAction() {
  if (guideConfigListener || !configChangeEmitter || typeof configChangeEmitter.addEventListener !== "function") return;
  guideConfigListener = function (e) {
    if (GUIDE_RELOAD_KEYS.indexOf(e.detail.key) !== -1) {
      try {
        var commandExecutor = getCommandExecutor();
        if (commandExecutor) {
          commandExecutor.executeFunction(new commandExecutor.commandFunction("reloadGuideAction"));
        }
      } catch (err) {
        console.warn("[AxoTube:customGuideAction] Guide reload failed:", err);
      }
    }
  };
  configChangeEmitter.addEventListener("configChange", guideConfigListener);
}

export function destroyCustomGuideAction() {
  if (guideConfigListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", guideConfigListener);
  }
  guideConfigListener = null;
}
