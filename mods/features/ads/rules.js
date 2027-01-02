/**
 * Recognition rules for ad, banner, promo, survey, QR, end-screen and optional-shelf
 * content. Pure functions: no config reads and no side effects.
 */
const SHORTS_SHELF_TYPE = "TVHTML5_SHELF_RENDERER_TYPE_SHORTS";
const SHORTS_GRID_SHELF_TYPE = "TVHTML5_SHELF_RENDERER_TYPE_SHORTS_GRID";

// Any response that contains none of these substrings cannot contain the ad
// structures below, so the ad pass can be skipped for it. Keep in sync with the
// keys the filters test for.
var AD_TEXT_MARKERS = [
  "adSlot",
  "adPlacement",
  "adPlacements",
  "playerAds",
  "ssdaiAdsConfig",
  "playerAdParams",
  "promo",
  "Promo",
  "hideLogo",
  "tvMasthead",
  "adBreak",
  "adClientParams",
  "REEL_VIDEO_TYPE_AD",
  "TILE_CONTENT_TYPE_VIDEO_AD",
  "playback-cap",
  "inFeedAd",
  "displayAd",
  "adBadge",
  "adDisclosureBannerViewModel",
  "BADGE_STYLE_TYPE_AD",
  "sparkles",
  "promotedSparkles",
  "promotedVideo",
  "compactPromoted",
  "adInfo",
  "adDetails",
  "adActionInterstitial",
  "inVideoQrCode",
  "qrCodeRenderer",
  "qrCodeOverlay",
  "singleQuestionSurvey",
  "multiQuestionSurvey",
  "inlineSurvey",
  "surveyTrigger",
  "checkboxSurvey",
  "brandLiftSurvey",
  "endscreen",
  "Endscreen",
  "paidContentOverlay",
  "merchandiseShelf",
  "productListRenderer",
  "shoppingOverlay",
  "productsInVideo",
  "videoDisplayFullButtonedAd",
  "pageTopAdLayoutRenderer",
  "sequenceItemInPlayerAdLayoutRenderer",
  "playerBytesSequenceItemAdLayoutRenderer",
  "aboveFeedAdLayoutRenderer",
  "belowPlayerAdLayoutRenderer",
  "playerUnderlayAdLayoutRenderer",
  "videoInterstitialButtonedCenteredLayoutRenderer",
  "videoInterstitialCenteredLayoutViewModel",
];

// Top-level response keys the orchestrator cares about. A response with none
// of them is returned before any other work.
export const KNOWN_TOP_LEVEL_KEYS = [
  "adPlacements",
  "playerAds",
  "adSlots",
  "ssdaiAdsConfig",
  "playerAdParams",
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
  "adBreakHeartbeatParams",
  "adBreakParams",
  "playerResponse",
  "frameworkUpdates",
];

export const SURVEY_RENDERER_KEYS = [
  "singleQuestionSurveyRenderer",
  "multiQuestionSurveyRenderer",
  "inlineSurveyRenderer",
  "surveyTriggerRenderer",
  "checkboxSurveyRenderer",
  "brandLiftSurveyRenderer",
];

export const ENDSCREEN_RENDERER_KEYS = [
  "endscreen",
  "endscreenRenderer",
  "endscreenElementRenderer",
  "playerOverlayEndscreenRenderer",
];

export const PAID_PROMO_KEYS = [
  "paidContentOverlay",
  "paidContentOverlayRenderer",
];

export const AD_ITEM_KEYS = [
  "adSlotRenderer",
  "adPlacementRenderer",
  "adActionInterstitialRenderer",
  "tvMastheadRenderer",
  "tvMastheadAutoplayVideoRenderer",
  "inFeedAdLayoutRenderer",
  "displayAdRenderer",
  "promotedVideoRenderer",
  "promotedSparklesWebRenderer",
  "promotedSparklesTextSearchRenderer",
  "promotedSparklesTextHomeRenderer",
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
  "inVideoQrCodeRenderer",
  "inVideoQrCodeOverlayRenderer",
  "singleQuestionSurveyRenderer",
  "multiQuestionSurveyRenderer",
  "inlineSurveyRenderer",
  "surveyTriggerRenderer",
  "checkboxSurveyRenderer",
  "brandLiftSurveyRenderer",
];

var TILE_AD_META_KEYS = [
  "adBadgeRenderer",
  "adInfoRenderer",
  "adDetails",
  "adBadgeViewModel",
  "adDisclosureBannerViewModel",
];

var RE_RECOMMEND = /recommend/i;
var RE_TOP_LIVE_GAMES = /top\s+live\s+games?/i;
var RE_MOST_RELEVANT = /most\s+relevant/i;
var RE_LIVE_NOW = /^live(\s+now)?$/i;

export function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function hasKnownTopLevelKey(r) {
  for (var i = 0; i < KNOWN_TOP_LEVEL_KEYS.length; i++) {
    if (r[KNOWN_TOP_LEVEL_KEYS[i]]) return true;
  }
  return false;
}

var AD_BADGE_TEXT_MARKERS_RE =
  /adBadge|adInfo|adDetails|adDisclosureBannerViewModel|BADGE_STYLE_TYPE_AD|TILE_CONTENT_TYPE_VIDEO_AD|REEL_VIDEO_TYPE_AD|adClientParams|adSlotRenderer|adLayoutLoggingData/;

var AD_TEXT_MARKERS_RE = new RegExp(
  AD_TEXT_MARKERS.map(function (m) {
    return m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }).join("|")
);

var lastAdsText = null;
var lastAdsResult = false;
var lastBadgeText = null;
var lastBadgeResult = false;

export function clearAdTextScanCache() {
  lastAdsText = null;
  lastBadgeText = null;
}

/** True when the raw text might hold ad structures. No text means "unknown", so scan. */
export function textMayHaveAds(text) {
  if (typeof text !== "string") return true;
  if (text === lastAdsText) return lastAdsResult;
  var res = AD_TEXT_MARKERS_RE.test(text);
  lastAdsText = text;
  lastAdsResult = res;
  return res;
}

/** True when raw text might hold tile/lockup ad badges or reel ad metadata. */
export function textMayHaveAdBadge(text) {
  if (typeof text !== "string") return true;
  if (text === lastBadgeText) return lastBadgeResult;
  var res = AD_BADGE_TEXT_MARKERS_RE.test(text);
  lastBadgeText = text;
  lastBadgeResult = res;
  return res;
}

export function dropItemsWithKey(list, key) {
  return list.filter(function (el) {
    return !(el && el[key]);
  });
}

export function isSurveyKey(key) {
  if (typeof key !== "string" || !key) return false;
  for (var i = 0; i < SURVEY_RENDERER_KEYS.length; i++) {
    if (SURVEY_RENDERER_KEYS[i] === key) return true;
  }
  return false;
}

export function isEndscreenKey(key) {
  if (typeof key !== "string" || !key) return false;
  if (
    key === "endscreen" ||
    key === "endscreenRenderer" ||
    key === "endscreenElementRenderer"
  ) {
    return true;
  }
  return key.indexOf("playerOverlayEndscreen") === 0;
}

export function isPaidPromoKey(key) {
  return key === "paidContentOverlay" || key === "paidContentOverlayRenderer";
}

export function isDynamicAdOrQrKey(key) {
  if (typeof key !== "string" || !key) return false;
  if (key.indexOf("inVideoQrCode") === 0) return true;
  if (key.indexOf("promotedSparkles") === 0) return true;
  if (key.indexOf("productsInVideo") === 0) return true;
  return false;
}

export function isSurveyItem(item) {
  if (!item || typeof item !== "object") return false;
  for (var i = 0; i < SURVEY_RENDERER_KEYS.length; i++) {
    if (item[SURVEY_RENDERER_KEYS[i]]) return true;
  }
  return false;
}

function hasAdBadgeOrMeta(node, depth) {
  if (!node || typeof node !== "object" || depth > 6) return false;
  if (Array.isArray(node)) {
    for (var i = 0; i < node.length; i++) {
      var el = node[i];
      if (el && typeof el === "object" && hasAdBadgeOrMeta(el, depth + 1)) return true;
    }
    return false;
  }
  for (var j = 0; j < TILE_AD_META_KEYS.length; j++) {
    if (node[TILE_AD_META_KEYS[j]]) return true;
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
    for (var key in node) {
      if (!hasOwn(node, key)) continue;
      var val = node[key];
      if (val === "BADGE_STYLE_TYPE_AD") return true;
      if (val && typeof val === "object" && hasAdBadgeOrMeta(val, depth + 1)) {
        return true;
      }
    }
  }
  return false;
}

function isReelAdEndpoint(ep) {
  if (!ep || typeof ep !== "object") return false;
  if (ep.reelVideoType === "REEL_VIDEO_TYPE_AD") return true;
  if (
    ep.adClientParams &&
    (ep.adClientParams.isAd === true || ep.adClientParams.isAd === "true")
  ) {
    return true;
  }
  if (ep.adSlotRenderer || ep.adLayoutLoggingData) return true;
  return false;
}

export function isAdItem(item, skipBadgeWalk) {
  if (!item || typeof item !== "object") return false;
  for (var i = 0; i < AD_ITEM_KEYS.length; i++) {
    if (item[AD_ITEM_KEYS[i]]) return true;
  }
  for (var key in item) {
    if (hasOwn(item, key) && isDynamicAdOrQrKey(key)) return true;
  }
  if (item.tileRenderer) {
    if (item.tileRenderer.contentType === "TILE_CONTENT_TYPE_VIDEO_AD") return true;
    if (
      item.tileRenderer.onSelectCommand &&
      isReelAdEndpoint(item.tileRenderer.onSelectCommand.reelWatchEndpoint)
    ) {
      return true;
    }
    if (!skipBadgeWalk && hasAdBadgeOrMeta(item.tileRenderer, 0)) return true;
  }
  if (item.lockupViewModel) {
    if (item.lockupViewModel.contentType === "TILE_CONTENT_TYPE_VIDEO_AD") return true;
    if (!skipBadgeWalk && hasAdBadgeOrMeta(item.lockupViewModel, 0)) return true;
  }
  if (item.reelWatchEndpoint && isReelAdEndpoint(item.reelWatchEndpoint)) {
    return true;
  }
  if (item.command && isReelAdEndpoint(item.command.reelWatchEndpoint)) {
    return true;
  }
  if (
    item.reelItemRenderer &&
    item.reelItemRenderer.navigationEndpoint &&
    isReelAdEndpoint(item.reelItemRenderer.navigationEndpoint.reelWatchEndpoint)
  ) {
    return true;
  }
  if (item.shortsLockupViewModel) {
    var slv = item.shortsLockupViewModel;
    var slvEp =
      slv.onTap &&
      slv.onTap.innertubeCommand &&
      slv.onTap.innertubeCommand.reelWatchEndpoint;
    if (isReelAdEndpoint(slvEp)) return true;
  }
  return false;
}

export function isShortsItem(item) {
  if (!item || typeof item !== "object") return false;
  if (item.isShorts === true) return true;
  if (item.reelItemRenderer || item.shortsLockupViewModel || item.reelShelfRenderer) {
    return true;
  }
  if (
    item.tileRenderer &&
    (item.tileRenderer.isShorts === true ||
      item.tileRenderer.tvhtml5ShelfRendererType === "TVHTML5_TILE_RENDERER_TYPE_SHORTS" ||
      (item.tileRenderer.onSelectCommand && item.tileRenderer.onSelectCommand.reelWatchEndpoint))
  ) {
    return true;
  }
  var lvm = item.lockupViewModel;
  if (lvm && typeof lvm === "object") {
    if (lvm.isShorts === true || lvm.contentType === "LOCKUP_CONTENT_TYPE_SHORT") return true;
    var rc = lvm.rendererContext;
    var cc = rc && rc.commandContext;
    var onTap = (cc && cc.onTap) || lvm.onTap;
    if (
      onTap &&
      onTap.innertubeCommand &&
      onTap.innertubeCommand.reelWatchEndpoint
    ) {
      return true;
    }
  }
  return false;
}

function isShortsShelfType(type) {
  return type === SHORTS_SHELF_TYPE || type === SHORTS_GRID_SHELF_TYPE;
}

function hasShortsIcon(node) {
  var type = node && node.icon && node.icon.iconType;
  return typeof type === "string" && type.indexOf("YOUTUBE_SHORTS") === 0;
}

/**
 * A row of Shorts. Older TVs get the Shorts on Subscriptions as plain video tiles in a
 * row without a type. Only the icon in its heading tells, and it is the same in every language.
 */
export function isShortsShelf(shelfRenderer) {
  if (!shelfRenderer) return false;
  if (isShortsShelfType(shelfRenderer.tvhtml5ShelfRendererType) || isShortsShelfType(shelfRenderer.shelfType)) {
    return true;
  }
  var header = shelfRenderer.headerRenderer && shelfRenderer.headerRenderer.shelfHeaderRenderer;
  var lockup = header && header.avatarLockup && header.avatarLockup.avatarLockupRenderer;
  return hasShortsIcon(shelfRenderer) || hasShortsIcon(lockup);
}

export function isAdShelf(shelve) {
  if (!shelve || typeof shelve !== "object") return false;
  if (
    shelve.pageTopAdLayoutRenderer ||
    shelve.aboveFeedAdLayoutRenderer ||
    shelve.belowPlayerAdLayoutRenderer ||
    shelve.playerUnderlayAdLayoutRenderer ||
    shelve.sequenceItemInPlayerAdLayoutRenderer ||
    shelve.playerBytesSequenceItemAdLayoutRenderer ||
    shelve.videoInterstitialButtonedCenteredLayoutRenderer ||
    shelve.videoInterstitialCenteredLayoutViewModel ||
    shelve.adActionInterstitialRenderer ||
    shelve.adPlacementRenderer ||
    shelve.merchandiseShelfRenderer ||
    shelve.productListRenderer ||
    shelve.productShelfRenderer ||
    isSurveyItem(shelve)
  ) {
    return true;
  }
  // promoShelfRenderer and similar promotional containers (avoid Object.keys allocation).
  for (var key in shelve) {
    if (hasOwn(shelve, key) && key.toLowerCase().indexOf("promo") !== -1) return true;
  }
  // Premium upsell shelves are flagged with hideLogo.
  var sr = shelve.shelfRenderer || shelve.clusterShelfRenderer || shelve.clusterShelfViewModel;
  return !!(sr && sr.tvhtml5Metadata && sr.tvhtml5Metadata.hideLogo);
}

/** The full-width home banner (tvMastheadRenderer / tvMastheadAutoplayVideoRenderer). */
export function isBannerShelf(shelve) {
  return !!(
    shelve &&
    typeof shelve === "object" &&
    (shelve.tvMastheadRenderer || shelve.tvMastheadAutoplayVideoRenderer)
  );
}

/** English shelf title text, or "" when the shape is not recognised. */
export function shelfTitle(shelfRenderer) {
  if (!shelfRenderer) return "";
  var title =
    shelfRenderer.title ||
    (shelfRenderer.headerRenderer &&
      shelfRenderer.headerRenderer.tvHeaderRenderer &&
      shelfRenderer.headerRenderer.tvHeaderRenderer.title) ||
    (shelfRenderer.header &&
      shelfRenderer.header.shelfHeaderViewModel &&
      shelfRenderer.header.shelfHeaderViewModel.title) ||
    (shelfRenderer.header && shelfRenderer.header.title);
  if (!title) return "";
  if (typeof title === "string") return title;
  if (typeof title.simpleText === "string") return title.simpleText;
  if (typeof title.content === "string") return title.content;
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
