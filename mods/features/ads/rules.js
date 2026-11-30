/**
 * Recognition rules for ad, banner, promo and optional-shelf content. Pure
 * functions: no config reads and no side effects.
 */
export const SHORTS_SHELF_TYPE = "TVHTML5_SHELF_RENDERER_TYPE_SHORTS";

// Any response that contains none of these substrings cannot contain the ad
// structures below, so the ad pass can be skipped for it. Keep in sync with the
// keys the filters test for.
const AD_TEXT_MARKERS = [
  "adSlot",
  "adPlacements",
  "playerAds",
  "promo",
  "Promo",
  "hideLogo",
  "tvMasthead",
  "attestation",
  "adBreak",
  "adClientParams",
  "inFeedAd",
  "displayAd",
  "adBadge",
  "BADGE_STYLE_TYPE_AD",
  "sparkles",
  "promotedVideo",
  "compactPromoted",
  "adInfo",
  "adDetails",
  "videoDisplayFullButtonedAd",
];

// Top-level response keys the orchestrator cares about. A response with none
// of them is returned before any other work.
export const KNOWN_TOP_LEVEL_KEYS = [
  "adPlacements",
  "playerAds",
  "adSlots",
  "paidContentOverlay",
  "streamingData",
  "contents",
  "endscreen",
  "messages",
  "entries",
  "title",
  "continuationContents",
  "playerOverlays",
  "transportControls",
  "attestation",
  "adBreakHeartbeatParams",
  "playerResponse",
];

const AD_ITEM_KEYS = [
  "adSlotRenderer",
  "tvMastheadRenderer",
  "inFeedAdLayoutRenderer",
  "displayAdRenderer",
  "promotedVideoRenderer",
  "promotedSparklesWebRenderer",
  "compactPromotedItemRenderer",
  "compactPromotedVideoRenderer",
  "videoDisplayFullButtonedAdRenderer",
];

const TILE_AD_META_KEYS = [
  "adBadgeRenderer",
  "adInfoRenderer",
  "adDetails",
  "adBadgeViewModel",
];

const RE_RECOMMEND = /recommend/i;
const RE_TOP_LIVE_GAMES = /top\s+live\s+games?/i;
const RE_MOST_RELEVANT = /most\s+relevant/i;
const RE_LIVE_NOW = /^live(\s+now)?$/i;

export function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function hasKnownTopLevelKey(r) {
  for (let i = 0; i < KNOWN_TOP_LEVEL_KEYS.length; i++) {
    if (r[KNOWN_TOP_LEVEL_KEYS[i]]) return true;
  }
  return false;
}

/** True when the raw text might hold ad structures. No text means "unknown", so scan. */
export function textMayHaveAds(text) {
  if (typeof text !== "string") return true;
  for (let i = 0; i < AD_TEXT_MARKERS.length; i++) {
    if (text.indexOf(AD_TEXT_MARKERS[i]) !== -1) return true;
  }
  return false;
}

export function dropItemsWithKey(list, key) {
  return list.filter((el) => !(el && el[key]));
}

function hasAdBadgeOrMeta(node, depth) {
  if (!node || typeof node !== "object" || depth > 6) return false;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const el = node[i];
      if (el && typeof el === "object" && hasAdBadgeOrMeta(el, depth + 1)) return true;
    }
    return false;
  }
  for (let i = 0; i < TILE_AD_META_KEYS.length; i++) {
    if (node[TILE_AD_META_KEYS[i]]) return true;
  }
  if (
    node.style === "BADGE_STYLE_TYPE_AD" ||
    node.badgeStyle === "BADGE_STYLE_TYPE_AD"
  ) {
    return true;
  }
  if (
    node.metadataBadgeRenderer &&
    node.metadataBadgeRenderer.style === "BADGE_STYLE_TYPE_AD"
  ) {
    return true;
  }
  if (depth < 6) {
    for (const key in node) {
      if (!hasOwn(node, key)) continue;
      const val = node[key];
      if (val === "BADGE_STYLE_TYPE_AD") return true;
      if (val && typeof val === "object" && hasAdBadgeOrMeta(val, depth + 1)) {
        return true;
      }
    }
  }
  return false;
}

export function isAdItem(item) {
  if (!item || typeof item !== "object") return false;
  for (let i = 0; i < AD_ITEM_KEYS.length; i++) {
    if (item[AD_ITEM_KEYS[i]]) return true;
  }
  if (item.tileRenderer && hasAdBadgeOrMeta(item.tileRenderer, 0)) {
    return true;
  }
  return false;
}

export function isShortsItem(item) {
  return !!(
    item &&
    item.tileRenderer &&
    (item.tileRenderer.tvhtml5ShelfRendererType === "TVHTML5_TILE_RENDERER_TYPE_SHORTS" ||
      (item.tileRenderer.onSelectCommand && item.tileRenderer.onSelectCommand.reelWatchEndpoint))
  );
}

export function isAdShelf(shelve) {
  if (!shelve || typeof shelve !== "object") return false;
  // promoShelfRenderer and similar promotional containers (avoid Object.keys allocation).
  for (const key in shelve) {
    if (hasOwn(shelve, key) && key.toLowerCase().indexOf("promo") !== -1) return true;
  }
  // Premium upsell shelves are flagged with hideLogo.
  return !!(shelve.shelfRenderer && shelve.shelfRenderer.tvhtml5Metadata &&
    shelve.shelfRenderer.tvhtml5Metadata.hideLogo);
}

/** The full-width home banner (tvMastheadRenderer). */
export function isBannerShelf(shelve) {
  return !!(shelve && typeof shelve === "object" && shelve.tvMastheadRenderer);
}

/** English shelf title text, or "" when the shape is not recognised. */
export function shelfTitle(shelfRenderer) {
  if (!shelfRenderer) return "";
  const title =
    shelfRenderer.title ||
    (shelfRenderer.headerRenderer && shelfRenderer.headerRenderer.tvHeaderRenderer &&
      shelfRenderer.headerRenderer.tvHeaderRenderer.title);
  if (!title) return "";
  if (typeof title.simpleText === "string") return title.simpleText;
  if (title.runs && title.runs[0] && typeof title.runs[0].text === "string") {
    return title.runs[0].text;
  }
  return "";
}

/**
 * Which optional shelf a title belongs to, or null. A title that mentions
 * recommendations is never matched, so recommendation shelves cannot be removed
 * by these toggles.
 */
export function optionalShelfKind(title) {
  if (!title) return null;
  if (RE_RECOMMEND.test(title)) return null;
  if (RE_TOP_LIVE_GAMES.test(title)) return "topLiveGames";
  if (RE_MOST_RELEVANT.test(title)) return "mostRelevant";
  if (RE_LIVE_NOW.test(title.trim())) return "live";
  return null;
}
