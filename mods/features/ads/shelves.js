import { hqify } from "../hqThumbnails.js";
import { addLongPress } from "../longPressMenu.js";
import { addPreviews } from "../videoPreviews.js";
import { hideVideo } from "../hideWatchedVideos.js";
import {
  SHORTS_SHELF_TYPE,
  isAdItem,
  isShortsItem,
  isAdShelf,
  isBannerShelf,
  shelfTitle,
  optionalShelfKind,
} from "./rules.js";
import { bump } from "./stats.js";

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

/**
 * opts: { removeAds, removeShorts, addPreviews, optional: { live, topLiveGames, mostRelevant } }
 *
 * A shelf is removed when this pass empties it. A shelf that YouTube already
 * sent empty is left alone.
 */
export function processShelves(shelves, opts) {
  var o = opts || {};
  var optional = o.optional || {};
  for (var i = shelves.length - 1; i >= 0; i--) {
    var shelve = shelves[i];
    if (!shelve || typeof shelve !== "object") continue;

    if (o.removeAds && (isAdShelf(shelve) || isBannerShelf(shelve))) {
      bump(isBannerShelf(shelve) ? "bannerRemoved" : "shelfRemoved");
      shelves.splice(i, 1);
      continue;
    }
    var sr =
      shelve.shelfRenderer ||
      shelve.clusterShelfRenderer ||
      shelve.clusterShelfViewModel;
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
        sr.shelfType === SHORTS_SHELF_TYPE)
    ) {
      shelves.splice(i, 1);
      continue;
    }

    var items = container[itemsProp];
    var dropped = 0;
    if (o.removeAds || o.removeShorts) {
      var before = items.length;
      items = items.filter(function (item) {
        return !(o.removeAds && isAdItem(item)) && !(o.removeShorts && isShortsItem(item));
      });
      dropped = before - items.length;
      if (dropped) {
        container[itemsProp] = items;
        bump("itemRemoved", dropped);
      }
    }

    if (dropped > 0 && items.length === 0) {
      bump("emptyShelfRemoved");
      shelves.splice(i, 1);
      continue;
    }

    container[itemsProp] = decorateItems(items, o.addPreviews !== false);
  }
}
