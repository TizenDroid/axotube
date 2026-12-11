import { hasOwn } from "./rules.js";
import { debugLog } from "./stats.js";

// Bounded fallback search. It runs only after the known paths, and only for
// large responses, so it cannot make normal responses slower. Limits:
export const FALLBACK_MAX_DEPTH = 8;
export const FALLBACK_MAX_NODES = 2000;
export const FALLBACK_MIN_TEXT_LENGTH = 10000;

// Only exact ad keys are removed. Content items are never matched.
var ITEM_KEYS = [
  "adSlotRenderer",
  "promoShelfRenderer",
  "tvMastheadRenderer",
  "tvMastheadAutoplayVideoRenderer",
  "inFeedAdLayoutRenderer",
  "displayAdRenderer",
  "promotedVideoRenderer",
  "promotedSparklesWebRenderer",
  "compactPromotedItemRenderer",
  "compactPromotedVideoRenderer",
  "videoDisplayFullButtonedAdRenderer",
  "pageTopAdLayoutRenderer",
  "sequenceItemInPlayerAdLayoutRenderer",
  "playerBytesSequenceItemAdLayoutRenderer",
  "aboveFeedAdLayoutRenderer",
  "belowPlayerAdLayoutRenderer",
  "playerUnderlayAdLayoutRenderer",
  "videoInterstitialButtonedCenteredLayoutRenderer",
  "videoInterstitialCenteredLayoutViewModel",
  "mealbarPromoRenderer",
  "genericPromoRenderer",
];
var CLEAR_ARRAY_KEYS = ["adPlacements", "adSlots", "playerAds"];
var DELETE_AD_KEYS = ["ssdaiAdsConfig", "playerAdParams"];
var PLAYER_KEYS = ["adBreakHeartbeatParams", "adBreakParams"];

function hasAnyItemKey(el) {
  for (var i = 0; i < ITEM_KEYS.length; i++) {
    if (hasOwn(el, ITEM_KEYS[i])) return true;
  }
  return false;
}

/**
 * Breadth-first walk of a parsed response. Returns { removed, nodes, truncated }.
 * opts.player: also strip player tracking keys.
 */
export function boundedAdSearch(root, opts) {
  var stripPlayer = !!(opts && opts.player);
  var removed = 0;
  var nodes = 0;
  var truncated = false;
  var queue = [{ node: root, depth: 0 }];
  var head = 0;

  while (head < queue.length) {
    var cur = queue[head++];
    var node = cur.node;
    if (!node || typeof node !== "object") continue;
    if (++nodes > FALLBACK_MAX_NODES) {
      truncated = true;
      break;
    }

    if (Array.isArray(node)) {
      for (var i = node.length - 1; i >= 0; i--) {
        var el = node[i];
        if (el && typeof el === "object" && hasAnyItemKey(el)) {
          node.splice(i, 1);
          removed++;
        }
      }
      if (cur.depth < FALLBACK_MAX_DEPTH) {
        for (var j = 0; j < node.length; j++) {
          queue.push({ node: node[j], depth: cur.depth + 1 });
        }
      }
      continue;
    }

    for (var k = 0; k < CLEAR_ARRAY_KEYS.length; k++) {
      var arrKey = CLEAR_ARRAY_KEYS[k];
      if (Array.isArray(node[arrKey])) {
        if (node[arrKey].length) {
          node[arrKey] = [];
          removed++;
        }
      } else if (node[arrKey]) {
        node[arrKey] = [];
        removed++;
      }
    }
    for (var d = 0; d < DELETE_AD_KEYS.length; d++) {
      var delKey = DELETE_AD_KEYS[d];
      if (hasOwn(node, delKey)) {
        delete node[delKey];
        removed++;
      }
    }
    if (stripPlayer) {
      for (var p = 0; p < PLAYER_KEYS.length; p++) {
        if (hasOwn(node, PLAYER_KEYS[p])) {
          delete node[PLAYER_KEYS[p]];
          removed++;
        }
      }
    }

    if (cur.depth < FALLBACK_MAX_DEPTH) {
      for (var key in node) {
        if (hasOwn(node, key) && node[key] && typeof node[key] === "object") {
          queue.push({ node: node[key], depth: cur.depth + 1 });
        }
      }
    }
  }

  if (truncated) debugLog("fallback search hit node cap", FALLBACK_MAX_NODES);
  return { removed: removed, nodes: nodes, truncated: truncated };
}
