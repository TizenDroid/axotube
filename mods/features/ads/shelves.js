import { hqify } from "../hqThumbnails.js";
import { addLongPress, addPreviews, hideVideo } from "../../chunks/browseFeedsLazy.js";
import {
  SHORTS_SHELF_TYPE,
  SHORTS_GRID_SHELF_TYPE,
  isAdItem,
  isShortsItem,
  isAdShelf,
  isBannerShelf,
  shelfTitle,
  optionalShelfKind,
} from "./rules.js";
import { bump } from "./stats.js";
import { debugLog } from "../../shared/debugLog.js";

// Per-item enhancements, in their existing order. Ad and Shorts removal happens
// before this runs, so no thumbnail or preview work is spent on dropped items.
// DeArrow runs once via its responsePipeline visitor (deArrow.js), avoiding
// duplicate per-tile processing here.
export function decorateItems(items, previews) {
  hqify(items);
  addLongPress(items);
  if (previews) addPreviews(items);
  return hideVideo(items);
}

function applyShelfFocusEffects(sr, opts) {
  if (!sr || typeof sr !== "object") return;
  var disableEnlarge = !!opts.disableEnlargingThumbnails;
  var enableShrink = !!opts.enableShrinkingThumbnails;
  if (!disableEnlarge && !enableShrink) return;
  if (!sr.tvhtml5Style || typeof sr.tvhtml5Style !== "object") {
    sr.tvhtml5Style = {};
  }
  var effects = sr.tvhtml5Style.effects;
  if (Array.isArray(effects)) {
    if (disableEnlarge) {
      for (var i = effects.length - 1; i >= 0; i--) {
        var eff = effects[i];
        if (
          eff === "TVHTML5_SHELF_EFFECT_ENLARGE_FOCUSED_ITEM" ||
          eff === "enlargeThumbnailOnFocus"
        ) {
          effects.splice(i, 1);
        }
      }
    }
    if (enableShrink && effects.indexOf("TVHTML5_SHELF_EFFECT_SHRINK_UNFOCUSED_ITEMS") === -1) {
      effects.push("TVHTML5_SHELF_EFFECT_SHRINK_UNFOCUSED_ITEMS");
    }
  } else {
    if (!effects || typeof effects !== "object") {
      effects = {};
      sr.tvhtml5Style.effects = effects;
    }
    if (disableEnlarge) {
      effects.enlargeThumbnailOnFocus = false;
      effects.disableEnlargingThumbnails = true;
    }
    if (enableShrink) {
      effects.shrinkUnfocusedThumbnails = true;
      effects.enableShrinkingThumbnails = true;
    }
  }
}

/**
 * opts: { removeAds, removeShorts, addPreviews, disableEnlargingThumbnails, enableShrinkingThumbnails, optional: { live, topLiveGames, mostRelevant } }
 *
 * A shelf is removed when this pass empties it. A shelf that YouTube already
 * sent empty is left alone.
 */
export function processShelves(shelves, opts) {
  if (!Array.isArray(shelves)) return;
  var o = opts || {};
  var optional = o.optional || {};
  var received = shelves.length;
  for (var i = shelves.length - 1; i >= 0; i--) {
    var shelve = shelves[i];
    if (!shelve || typeof shelve !== "object") continue;

    if (o.removeAds && (isAdShelf(shelve) || isBannerShelf(shelve))) {
      bump(isBannerShelf(shelve) ? "bannerRemoved" : "shelfRemoved");
      shelves.splice(i, 1);
      continue;
    }

    if (o.removeShorts && shelve.reelShelfRenderer) {
      bump("itemRemoved");
      shelves.splice(i, 1);
      continue;
    }

    var sr =
      shelve.shelfRenderer ||
      shelve.clusterShelfRenderer ||
      shelve.clusterShelfViewModel ||
      shelve.reelShelfRenderer;
    if (!sr) continue;

    var kind = optionalShelfKind(shelfTitle(sr));
    if (kind && optional[kind]) {
      bump("optionalShelfRemoved");
      shelves.splice(i, 1);
      continue;
    }

    var list =
      sr.content &&
      (sr.content.horizontalListRenderer ||
        sr.content.gridRenderer ||
        sr.content.verticalListRenderer ||
        sr.content.expandedShelfContentsRenderer ||
        sr.content.shelfListViewModel);
    var container = null;
    var itemsProp = null;
    if (list && Array.isArray(list.items)) {
      container = list;
      itemsProp = "items";
    } else if (Array.isArray(sr.items)) {
      container = sr;
      itemsProp = "items";
    } else if (Array.isArray(sr.contents)) {
      container = sr;
      itemsProp = "contents";
    }
    if (!container) continue;

    if (
      o.removeShorts &&
      (sr.tvhtml5ShelfRendererType === SHORTS_SHELF_TYPE ||
        sr.tvhtml5ShelfRendererType === (typeof SHORTS_GRID_SHELF_TYPE !== "undefined" ? SHORTS_GRID_SHELF_TYPE : "TVHTML5_SHELF_RENDERER_TYPE_SHORTS_GRID") ||
        sr.shelfType === SHORTS_SHELF_TYPE ||
        sr.shelfType === (typeof SHORTS_GRID_SHELF_TYPE !== "undefined" ? SHORTS_GRID_SHELF_TYPE : "TVHTML5_SHELF_RENDERER_TYPE_SHORTS_GRID"))
    ) {
      bump("itemRemoved");
      debugLog("filters", "removed a Shorts shelf");
      shelves.splice(i, 1);
      continue;
    }

    var items = container[itemsProp];
    var before = items.length;
    if (o.removeAds || o.removeShorts) {
      var skipBadgeWalk = o.skipBadgeWalk === true;
      items = items.filter(function (item) {
        return !(o.removeAds && isAdItem(item, skipBadgeWalk)) && !(o.removeShorts && isShortsItem(item));
      });
      var dropped = before - items.length;
      if (dropped) {
        bump("itemRemoved", dropped);
        debugLog("filters", "removed", dropped, "of", before, "items (ads or Shorts) from a shelf");
      }
    }

    // Also hides watched videos, so the check for an emptied shelf comes after it.
    // YouTube draws a shelf without items as a row of grey boxes.
    items = decorateItems(items, o.addPreviews !== false);
    if (before > 0 && items.length === 0) {
      bump("emptyShelfRemoved");
      debugLog("filters", "removed a row with nothing left to show");
      shelves.splice(i, 1);
      continue;
    }

    applyShelfFocusEffects(sr, o);
    container[itemsProp] = items;
  }
  debugLog("shelves", "kept", shelves.length, "of", received, "shelves");
}
