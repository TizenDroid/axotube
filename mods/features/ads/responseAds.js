import { isAdItem, isBannerShelf } from "./rules.js";
import { bump } from "./stats.js";
import { walkJsonTree, REMOVE_NODE } from "../../shared/responsePipeline.js";

// Top-level ad fields on a response: ad placements, player ads, ad slots,
// SSDAI/player ad params, and reel entries flagged as ads.
function clearAdFieldsOn(obj) {
  if (!obj || typeof obj !== "object") return;
  const videoAds = [obj.adPlacements, obj.playerAds, obj.adSlots].reduce(
    (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
    0,
  );
  if (videoAds) bump("videoAdsRemoved", videoAds);
  if (obj.adPlacements) obj.adPlacements = [];
  if (obj.playerAds) obj.playerAds = [];
  if (obj.adSlots) obj.adSlots = [];
  if (Object.prototype.hasOwnProperty.call(obj, "ssdaiAdsConfig")) delete obj.ssdaiAdsConfig;
  if (Object.prototype.hasOwnProperty.call(obj, "playerAdParams")) delete obj.playerAdParams;
}

export function isAdFlagTrue(val) {
  return val === true || val === "true";
}

export function isReelAdEntry(elm) {
  if (!elm || typeof elm !== "object") return false;
  var ep =
    (elm.command && elm.command.reelWatchEndpoint) ||
    elm.reelWatchEndpoint ||
    (elm.reelItemRenderer && elm.reelItemRenderer.navigationEndpoint && elm.reelItemRenderer.navigationEndpoint.reelWatchEndpoint) ||
    null;
  if (!ep || typeof ep !== "object") return false;
  if (ep.reelVideoType === "REEL_VIDEO_TYPE_AD") return true;
  if (ep.adClientParams && isAdFlagTrue(ep.adClientParams.isAd)) return true;
  if (ep.adSlotRenderer || ep.adLayoutLoggingData) return true;
  return false;
}

export function stripPlaybackCapActions(r) {
  if (!r || typeof r !== "object") return 0;
  var actionKeys = [
    "onResponseReceivedActions",
    "onResponseReceivedEndpoints",
    "onResponseReceivedCommands",
    "actions",
  ];
  var removed = 0;
  for (var k = 0; k < actionKeys.length; k++) {
    var list = r[actionKeys[k]];
    if (!Array.isArray(list)) continue;
    for (var i = list.length - 1; i >= 0; i--) {
      var entry = list[i];
      if (entry && entry.openPopupAction && entry.openPopupAction.uniqueId === "playback-cap") {
        list.splice(i, 1);
        removed++;
      }
    }
  }
  return removed;
}

export function applyTopLevelAdFields(r) {
  clearAdFieldsOn(r);
  if (r && r.playerResponse && typeof r.playerResponse === "object") {
    clearAdFieldsOn(r.playerResponse);
  }
  if (!Array.isArray(r) && Array.isArray(r.entries)) {
    r.entries = r.entries.filter(function (elm) {
      return !isReelAdEntry(elm);
    });
  }
}

// Ad slot items placed directly in the browse section list. Banner shelves
// (tvMastheadRenderer) and items inside shelves are handled by processShelves,
// so banner stats and empty-shelf checks see their removal.
export function removeBrowseAdSlots(contents) {
  return contents.filter(function (el) {
    return !isAdItem(el) || isBannerShelf(el);
  });
}

var SUPER_THANKS_ICONS = {
  MONEY_HEART: 1,
  HANDS_HEART: 1,
  SUPER_THANKS: 1,
  THANKS: 1,
};

var SHOPPING_ICONS = {
  SHOPPING_BAG: 1,
  LOCAL_MALL: 1,
  STOREFRONT: 1,
  SHOPPING_CART: 1,
  TAG: 1,
  OFFER: 1,
  SELL: 1,
  QR_CODE: 1,
  QR_CODE_2: 1,
  QR_CODE_SCANNER: 1,
  SHOPPING_BASKET: 1,
  PURCHASE_TAG: 1,
  STORE: 1,
};

var ASK_AI_ICONS = {
  ASK: 1,
  SPARK: 1,
  SPARKLES: 1,
  AI_CHAT: 1,
  AI_SPARK: 1,
  GEMINI: 1,
};

export const SHOPPING_RENDERER_KEYS = [
  "productsInVideoOverlayRenderer",
  "productsInVideoRenderer",
  "productsInVideoShelfRenderer",
  "shoppingOverlayRenderer",
  "shoppingShelfRenderer",
  "productListRenderer",
  "merchandiseShelfRenderer",
  "productShelfRenderer",
  "qrCodeOverlayRenderer",
  "inVideoQrCodeRenderer",
  "inVideoQrCodeOverlayRenderer",
  "adInfoRenderer",
  "visitAdvertiserLink",
  "brandInteractionRenderer",
  "shoppingTimelyAction",
  "productOverlayRenderer",
  "tvSurfaceQrCodeRenderer",
  "shoppingTimelyActionRenderer",
  "shoppingTimelyShelfRenderer",
  "productStickerRenderer",
  "productCardRenderer",
  "productItemRenderer",
  "productDetailsRenderer",
  "productOfferRenderer",
  "shoppingCardRenderer",
  "shoppingCarouselRenderer",
  "shoppingPanelRenderer",
  "merchandiseCardRenderer",
  "featuredProductsOverlayRenderer",
  "featuredProductRenderer",
  "inVideoProductOverlayRenderer",
  "shoppingOverlayCardRenderer",
];

export const SHOPPING_RENDERER_KEY_SET = {
  productsInVideoOverlayRenderer: 1,
  productsInVideoRenderer: 1,
  productsInVideoShelfRenderer: 1,
  shoppingOverlayRenderer: 1,
  shoppingShelfRenderer: 1,
  productListRenderer: 1,
  merchandiseShelfRenderer: 1,
  productShelfRenderer: 1,
  qrCodeOverlayRenderer: 1,
  inVideoQrCodeRenderer: 1,
  inVideoQrCodeOverlayRenderer: 1,
  adInfoRenderer: 1,
  visitAdvertiserLink: 1,
  brandInteractionRenderer: 1,
  shoppingTimelyAction: 1,
  productOverlayRenderer: 1,
  tvSurfaceQrCodeRenderer: 1,
  shoppingTimelyActionRenderer: 1,
  shoppingTimelyShelfRenderer: 1,
  productStickerRenderer: 1,
  productCardRenderer: 1,
  productItemRenderer: 1,
  productDetailsRenderer: 1,
  productOfferRenderer: 1,
  shoppingCardRenderer: 1,
  shoppingCarouselRenderer: 1,
  shoppingPanelRenderer: 1,
  merchandiseCardRenderer: 1,
  featuredProductsOverlayRenderer: 1,
  featuredProductRenderer: 1,
  inVideoProductOverlayRenderer: 1,
  shoppingOverlayCardRenderer: 1,
};

var SINGLE_PASS_DIRECT_AD_SET = {
  adSlotRenderer: 1,
  adPlacementRenderer: 1,
  adActionInterstitialRenderer: 1,
  tvMastheadRenderer: 1,
  tvMastheadAutoplayVideoRenderer: 1,
  inFeedAdLayoutRenderer: 1,
  displayAdRenderer: 1,
  promotedVideoRenderer: 1,
  promotedSparklesWebRenderer: 1,
  promotedSparklesTextSearchRenderer: 1,
  promotedSparklesTextHomeRenderer: 1,
  compactPromotedItemRenderer: 1,
  compactPromotedVideoRenderer: 1,
  videoDisplayFullButtonedAdRenderer: 1,
  pageTopAdLayoutRenderer: 1,
  sequenceItemInPlayerAdLayoutRenderer: 1,
  playerBytesSequenceItemAdLayoutRenderer: 1,
  aboveFeedAdLayoutRenderer: 1,
  belowPlayerAdLayoutRenderer: 1,
  playerUnderlayAdLayoutRenderer: 1,
  videoInterstitialButtonedCenteredLayoutRenderer: 1,
  videoInterstitialCenteredLayoutViewModel: 1,
  mealbarPromoRenderer: 1,
  genericPromoRenderer: 1,
  inVideoQrCodeRenderer: 1,
  inVideoQrCodeOverlayRenderer: 1,
  singleQuestionSurveyRenderer: 1,
  multiQuestionSurveyRenderer: 1,
  inlineSurveyRenderer: 1,
  surveyTriggerRenderer: 1,
  checkboxSurveyRenderer: 1,
  brandLiftSurveyRenderer: 1,
};

var SINGLE_PASS_PLAYER_TRACKING_SET = {
  adBreakHeartbeatParams: 1,
  adBreakParams: 1,
  ssdaiAdsConfig: 1,
  playerAdParams: 1,
};

var SINGLE_PASS_CLEAR_ARRAY_SET = {
  adPlacements: 1,
  playerAds: 1,
  adSlots: 1,
};

var SINGLE_PASS_EXTRA_SHOPPING_PROPS = [
  "featuredProducts",
  "productsOverlay",
  "shoppingOverlay",
  "featuredProductsOverlay",
  "productList",
  "productShelf",
];

// Split into fast structural markers + rare prose fallback so non-matching
// responses stay fast on V8/Chromium 47 without /i Unicode folding overhead.
var COMMERCE_STRUCT_RE =
  /SUPER_THANKS|MONEY_HEART|HANDS_HEART|SHOPPING|LOCAL_MALL|STOREFRONT|QR_CODE|productsInVideo|shoppingOverlay|shoppingShelf|featuredProduct|productListRenderer|merchandiseShelf|productShelf|qrCodeOverlay|qrCodeRenderer|inVideoQrCode|qrCodeImage|qrCodeUrl|adInfoRenderer|adActionInterstitial|visitAdvertiserLink|brandInteractionRenderer|shoppingTimely|productOverlay|productSticker|productCard|productItem|productDetails|productOffer|shoppingCard|shoppingCarousel|shoppingPanel|merchandiseCard|inVideoProductOverlay|tvSurfaceQrCode|timelyActionRenderer|engagement-panel-shopping|PAproduct_list|singleQuestionSurvey|multiQuestionSurvey|inlineSurveyRenderer|surveyTriggerRenderer|checkboxSurveyRenderer|brandLiftSurveyRenderer|TRANSPORT_CONTROLS_BUTTON_TYPE_ASK|TRANSPORT_CONTROLS_BUTTON_TYPE_YOUCHAT_BUTTON|"ASK"|"SPARK"|"SPARKLES"|"AI_CHAT"|chat_ai|conversation|hasAlteredContent|syntheticMedia|alteredContentDisclosure|"THANKS"|"TAG"|"OFFER"|"SELL"|"Thanks"|"Shop"|"Ask"/;
var COMMERCE_PROSE_RE =
  /super thanks|view products|featured products|tagged products|see products|shop products|scan with|scan code|scan the qr|ask about this video|altered or synthetic content/i;

var lastCommerceText = null;
var lastCommerceResult = false;

export function clearCommerceTextScanCache() {
  lastCommerceText = null;
}

export function textMayHaveCommerceClutter(text) {
  if (typeof text !== "string") return true;
  if (text.length < 16) return false;
  if (text === lastCommerceText) return lastCommerceResult;
  var res = COMMERCE_STRUCT_RE.test(text) || COMMERCE_PROSE_RE.test(text);
  lastCommerceText = text;
  lastCommerceResult = res;
  return res;
}

function _extractText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node.simpleText === "string") return node.simpleText;
  if (typeof node.content === "string") return node.content;
  if (Array.isArray(node.runs)) {
    var out = "";
    for (var i = 0; i < node.runs.length; i++) {
      if (node.runs[i] && typeof node.runs[i].text === "string") out += node.runs[i].text;
    }
    return out;
  }
  return "";
}

function _isProtectedTimelyPrompt(text, cmd) {
  var resolvedCmd = cmd && cmd.innertubeCommand ? cmd.innertubeCommand : cmd;
  if (
    resolvedCmd &&
    (resolvedCmd.customAction || (resolvedCmd.signalAction && resolvedCmd.signalAction.customAction))
  ) {
    return true;
  }
  var lower = String(text || "").toLowerCase();
  if (!lower) return false;
  if (
    lower.indexOf("skip sponsor") !== -1 ||
    lower.indexOf("skip intro") !== -1 ||
    lower.indexOf("skip outro") !== -1 ||
    lower.indexOf("skip segment") !== -1 ||
    lower.indexOf("skip interaction") !== -1 ||
    lower.indexOf("skip selfpromo") !== -1 ||
    lower.indexOf("skip preview") !== -1 ||
    lower.indexOf("skip filler") !== -1 ||
    lower.indexOf("skip highlight") !== -1 ||
    lower.indexOf("jump to highlight") !== -1 ||
    lower.indexOf("sponsorblock") !== -1
  ) {
    return true;
  }
  if (
    lower.indexOf("sign in") !== -1 ||
    lower.indexOf("signin") !== -1 ||
    lower.indexOf("link with tv") !== -1 ||
    lower.indexOf("link tv") !== -1 ||
    lower.indexOf("tv code") !== -1 ||
    lower.indexOf("connect your") !== -1 ||
    lower.indexOf("pair device") !== -1 ||
    lower.indexOf("activate") !== -1
  ) {
    return true;
  }
  return false;
}

export function isProtectedQrRenderer(node) {
  if (!node || typeof node !== "object") return false;
  var txt = (
    _extractText(node.title || node.header) +
    " " +
    _extractText(node.subtitle || node.description || node.bodyText || node.text || node.label) +
    " " +
    String(node.accessibilityLabel || "")
  ).trim();
  return _isProtectedTimelyPrompt(txt, node.command || node.navigationEndpoint);
}

function _hasCommerceOrQrEndpoint(cmd) {
  if (!cmd || typeof cmd !== "object") return false;
  var resolved = cmd.innertubeCommand && typeof cmd.innertubeCommand === "object" ? cmd.innertubeCommand : cmd;
  if (resolved.visitAdvertiserLink) return true;
  var panelId =
    resolved.showEngagementPanelEndpoint &&
    typeof resolved.showEngagementPanelEndpoint.panelIdentifier === "string"
      ? resolved.showEngagementPanelEndpoint.panelIdentifier.toLowerCase()
      : "";
  if (
    panelId.indexOf("shopping") !== -1 ||
    panelId.indexOf("product") !== -1 ||
    panelId.indexOf("merch") !== -1 ||
    panelId.indexOf("affiliate") !== -1 ||
    panelId.indexOf("qr") !== -1
  ) {
    return true;
  }
  var url =
    resolved.urlEndpoint && typeof resolved.urlEndpoint.url === "string"
      ? resolved.urlEndpoint.url.toLowerCase()
      : "";
  if (
    url &&
    (url.indexOf("shopping") !== -1 ||
      url.indexOf("affiliate") !== -1 ||
      url.indexOf("product") !== -1 ||
      url.indexOf("adurl=") !== -1)
  ) {
    return true;
  }
  return false;
}

function _hasCommerceOrQrText(text) {
  var lower = String(text || "").toLowerCase().trim();
  if (!lower) return false;
  return (
    lower.indexOf("view products") !== -1 ||
    lower.indexOf("featured products") !== -1 ||
    lower.indexOf("shop now") !== -1 ||
    lower.indexOf("shop ") === 0 ||
    lower === "shop" ||
    lower.indexOf("buy now") !== -1 ||
    lower.indexOf("scan qr") !== -1 ||
    lower.indexOf("scan to shop") !== -1 ||
    lower.indexOf("scan to buy") !== -1 ||
    lower.indexOf("qr code") !== -1 ||
    lower.indexOf("affiliate") !== -1 ||
    lower.indexOf("visit advertiser") !== -1 ||
    lower.indexOf("sponsored product") !== -1 ||
    lower.indexOf("products in this video") !== -1 ||
    lower.indexOf("tagged products") !== -1 ||
    lower.indexOf("see products") !== -1 ||
    lower.indexOf("shop products") !== -1 ||
    lower.indexOf("shop this") !== -1 ||
    lower.indexOf("shop the") !== -1 ||
    lower.indexOf("scan with") !== -1 ||
    lower.indexOf("scan code") !== -1 ||
    lower.indexOf("scan the qr") !== -1 ||
    lower.indexOf("featured in this video") !== -1 ||
    lower.indexOf("items in this video") !== -1
  );
}

export function isSuperThanksItem(item) {
  if (!item || typeof item !== "object") return false;
  if (item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_SUPER_THANKS") return true;
  var br =
    (item.button &&
      (item.button.buttonRenderer ||
        item.button.toggleButtonRenderer ||
        item.button.buttonViewModel)) ||
    item.buttonRenderer ||
    item.toggleButtonRenderer ||
    item.compactLinkRenderer ||
    item.buttonViewModel ||
    null;
  if (!br || typeof br !== "object") return false;
  var iconType = (br.icon && br.icon.iconType) || br.iconName;
  if (iconType && SUPER_THANKS_ICONS[iconType]) return true;
  var label = (
    _extractText(br.text || br.title) +
    " " +
    (br.tooltip || "") +
    " " +
    (br.accessibility && br.accessibility.label ? br.accessibility.label : "") +
    " " +
    (br.accessibilityText || "")
  ).toLowerCase();
  if (label.indexOf("super thanks") !== -1 || label.trim() === "thanks") return true;
  return false;
}

function _hasNestedQrOrProduct(obj, depth) {
  if (!obj || typeof obj !== "object" || depth > 3) return false;
  if (
    obj.qrCode ||
    obj.qrCodeRenderer ||
    obj.qrCodeOverlayRenderer ||
    obj.qrCodeImage ||
    obj.qrCodeUrl ||
    obj.productDetails ||
    obj.featuredProducts ||
    obj.shoppingOverlay ||
    obj.productsInVideoOverlayRenderer ||
    obj.shoppingOverlayRenderer ||
    obj.productCardRenderer ||
    obj.merchandiseCardRenderer ||
    obj.shoppingCardRenderer
  ) {
    return true;
  }
  if (Array.isArray(obj)) {
    for (var i = 0; i < obj.length && i < 12; i++) {
      if (_hasNestedQrOrProduct(obj[i], depth + 1)) return true;
    }
    return false;
  }
  var keys = Object.keys(obj);
  for (var j = 0; j < keys.length && j < 20; j++) {
    var k = keys[j];
    if (SHOPPING_RENDERER_KEY_SET[k]) return true;
    var v = obj[k];
    if (v && typeof v === "object" && _hasNestedQrOrProduct(v, depth + 1)) return true;
  }
  return false;
}

export function isShoppingItem(item) {
  if (!item || typeof item !== "object") return false;
  if (
    item.videoDetails ||
    item.streamingData ||
    item.playabilityStatus ||
    item.tileRenderer ||
    item.videoRenderer ||
    item.compactVideoRenderer ||
    item.gridVideoRenderer ||
    item.playlistVideoRenderer ||
    item.lockupViewModel
  ) {
    return false;
  }
  if (item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_SHOPPING") return true;
  for (var k = 0; k < SHOPPING_RENDERER_KEYS.length; k++) {
    if (item[SHOPPING_RENDERER_KEYS[k]]) return true;
  }
  if (item.qrCodeRenderer && !isProtectedQrRenderer(item.qrCodeRenderer)) {
    return true;
  }
  var tar = item.timelyActionRenderer;
  if (tar && typeof tar === "object") {
    var tarHeaderText = (
      _extractText(tar.title || tar.header) +
      " " +
      _extractText(tar.subtitle || tar.description || tar.bodyText)
    ).trim();
    if (_isProtectedTimelyPrompt(tarHeaderText, tar.command || tar.navigationEndpoint)) {
      return false;
    }
    var btns = Array.isArray(tar.actionButtons) ? tar.actionButtons : [];
    for (var i = 0; i < btns.length; i++) {
      var btn =
        btns[i] &&
        (btns[i].buttonRenderer || btns[i].toggleButtonRenderer || btns[i].buttonViewModel);
      if (!btn) continue;
      var text = (
        _extractText(btn.text || btn.title) +
        " " +
        (btn.tooltip || "") +
        " " +
        (btn.accessibility && btn.accessibility.label ? btn.accessibility.label : "") +
        " " +
        (btn.accessibilityText || "")
      ).trim();
      var cmd = btn.command || btn.navigationEndpoint || btn.serviceEndpoint || btn.onTap;
      if (_isProtectedTimelyPrompt(text, cmd)) return false;
      var iconType = (btn.icon && btn.icon.iconType) || btn.iconName;
      if (iconType && SHOPPING_ICONS[iconType]) return true;
      if (_hasCommerceOrQrText(text) || _hasCommerceOrQrEndpoint(cmd)) {
        return true;
      }
    }
    var tarIcon = tar.icon && tar.icon.iconType;
    if (tarIcon && SHOPPING_ICONS[tarIcon]) return true;
    var tarExtraText = (
      _extractText(tar.text || tar.label || tar.badgeText) +
      " " +
      (tar.accessibilityLabel || "")
    ).trim();
    var tarCmd = tar.command || tar.navigationEndpoint || tar.serviceEndpoint || tar.actionCommand || tar.onTap || tar.endpoint;
    if (_isProtectedTimelyPrompt(tarExtraText, tarCmd)) return false;
    if (
      tar.qrCode ||
      tar.qrCodeRenderer ||
      tar.qrCodeOverlayRenderer ||
      tar.qrCodeImage ||
      tar.qrCodeUrl ||
      _hasCommerceOrQrText(tarHeaderText) ||
      _hasCommerceOrQrText(tarExtraText) ||
      _hasCommerceOrQrEndpoint(tarCmd) ||
      _hasNestedQrOrProduct(tar, 0)
    ) {
      return true;
    }
    return false;
  }
  var br =
    (item.button &&
      (item.button.buttonRenderer ||
        item.button.toggleButtonRenderer ||
        item.button.buttonViewModel)) ||
    item.buttonRenderer ||
    item.toggleButtonRenderer ||
    item.compactLinkRenderer ||
    item.buttonViewModel ||
    null;
  if (br && typeof br === "object") {
    var bCmd = br.command || br.navigationEndpoint || br.serviceEndpoint || br.onTap;
    var bText = (
      _extractText(br.text || br.title) +
      " " +
      (br.tooltip || "") +
      " " +
      (br.accessibility && br.accessibility.label ? br.accessibility.label : "") +
      " " +
      (br.accessibilityText || "")
    ).trim();
    if (_isProtectedTimelyPrompt(bText, bCmd)) return false;
    var bIconType = (br.icon && br.icon.iconType) || br.iconName;
    if (bIconType && SHOPPING_ICONS[bIconType]) return true;
    if (_hasCommerceOrQrText(bText) || _hasCommerceOrQrEndpoint(bCmd)) {
      return true;
    }
  }
  var epPanel = item.engagementPanelSectionListRenderer;
  if (epPanel && typeof epPanel === "object") {
    var pid = String(
      epPanel.panelIdentifier ||
        epPanel.targetId ||
        (epPanel.identifier && epPanel.identifier.tag) ||
        "",
    ).toLowerCase();
    if (
      pid.indexOf("shopping") !== -1 ||
      pid.indexOf("product") !== -1 ||
      pid.indexOf("merch") !== -1
    ) {
      return true;
    }
  }
  if (item.cardRenderer && typeof item.cardRenderer === "object") {
    if (_hasNestedQrOrProduct(item.cardRenderer, 0)) return true;
  }
  return false;
}

export function isAskAiItem(item) {
  if (!item || typeof item !== "object") return false;
  if (
    item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_ASK" ||
    item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_YOUCHAT_BUTTON"
  ) {
    return true;
  }
  var br =
    (item.button &&
      (item.button.buttonRenderer ||
        item.button.toggleButtonRenderer ||
        item.button.buttonViewModel)) ||
    item.buttonRenderer ||
    item.toggleButtonRenderer ||
    item.compactLinkRenderer ||
    item.chipCloudChipRenderer ||
    item.buttonViewModel ||
    null;
  if (!br || typeof br !== "object") return false;
  var iconType = (br.icon && br.icon.iconType) || br.iconName;
  if (iconType && ASK_AI_ICONS[iconType]) return true;
  var rawLabel = (
    _extractText(br.text || br.title) +
    " " +
    (br.tooltip || "") +
    " " +
    (br.accessibility && br.accessibility.label ? br.accessibility.label : "") +
    " " +
    (br.accessibilityText || "")
  )
    .toLowerCase()
    .trim();
  var titleOnly = _extractText(br.text || br.title).toLowerCase().trim();
  if (
    titleOnly === "ask" ||
    rawLabel === "ask" ||
    rawLabel.indexOf("ask about this video") !== -1 ||
    rawLabel.indexOf("ask ai") !== -1
  ) {
    return true;
  }
  var cmd = br.command || br.navigationEndpoint || br.serviceEndpoint || br.onTap;
  var resolvedCmd = cmd && cmd.innertubeCommand ? cmd.innertubeCommand : cmd;
  var ep = resolvedCmd && resolvedCmd.showEngagementPanelEndpoint;
  if (ep && typeof ep === "object") {
    var pid = String(
      ep.panelIdentifier ||
        (ep.identifier && ep.identifier.tag) ||
        ep.engagementPanelIdentifier ||
        "",
    ).toLowerCase();
    if (
      pid.indexOf("ask") !== -1 ||
      pid.indexOf("chat_ai") !== -1 ||
      pid.indexOf("conversation") !== -1
    ) {
      return true;
    }
  }
  return false;
}

function _textHasAiDisclosure(val) {
  if (!val) return false;
  var txt = _extractText(val).toLowerCase();
  return txt.indexOf("altered or synthetic content") !== -1;
}

function _nodeHasAiDisclosureFlag(obj, depth) {
  if (!obj || typeof obj !== "object" || depth > 5) return false;
  if (
    obj.hasAlteredContent === true ||
    obj.syntheticMedia === true ||
    obj.alteredContentDisclosure === true ||
    (obj.alteredContentDisclosure && typeof obj.alteredContentDisclosure === "object") ||
    (obj.syntheticMedia && typeof obj.syntheticMedia === "object")
  ) {
    return true;
  }
  if (typeof obj.label === "string" && obj.label.toLowerCase().indexOf("altered or synthetic content") !== -1) {
    return true;
  }
  if (
    _textHasAiDisclosure(obj.label) ||
    _textHasAiDisclosure(obj.text) ||
    _textHasAiDisclosure(obj.title) ||
    _textHasAiDisclosure(obj.content)
  ) {
    return true;
  }
  if (Array.isArray(obj)) {
    for (var i = 0; i < obj.length; i++) {
      if (_nodeHasAiDisclosureFlag(obj[i], depth + 1)) return true;
    }
    return false;
  }
  var checkKeys = [
    "metadata",
    "tileMetadataRenderer",
    "lockupMetadataViewModel",
    "contentMetadataViewModel",
    "metadataRows",
    "metadataParts",
    "contentImage",
    "thumbnailViewModel",
    "overlays",
    "thumbnailOverlayBadgeViewModel",
    "thumbnailBadges",
    "thumbnailBadgeViewModel",
    "buttonViewModel",
    "badges",
    "metadataBadges",
    "ownerBadges",
    "thumbnailOverlays",
    "lines",
    "lineRenderer",
    "items",
    "badgeRenderer",
    "metadataBadgeRenderer",
    "disclosure",
    "microformat",
    "playerMicroformatRenderer",
  ];
  for (var j = 0; j < checkKeys.length; j++) {
    var child = obj[checkKeys[j]];
    if (child && typeof child === "object" && _nodeHasAiDisclosureFlag(child, depth + 1)) {
      return true;
    }
  }
  return false;
}

export function isAiDisclosedVideo(item) {
  if (!item || typeof item !== "object") return false;
  var target =
    item.lockupViewModel ||
    item.tileRenderer ||
    item.videoRenderer ||
    item.gridVideoRenderer ||
    item.compactVideoRenderer ||
    item;
  if (!target || typeof target !== "object") return false;
  return _nodeHasAiDisclosureFlag(target, 0);
}

function _isDynamicStripKey(key, removeAds, hideEndScreens, hidePaidPromo) {
  if (typeof key !== "string" || !key) return false;
  if (removeAds) {
    if (SINGLE_PASS_DIRECT_AD_SET[key]) return true;
    if (key.indexOf("inVideoQrCode") === 0) return true;
    if (key.indexOf("promotedSparkles") === 0) return true;
    if (key.indexOf("productsInVideo") === 0) return true;
  }
  if (hideEndScreens) {
    if (
      key === "endscreen" ||
      key === "endscreenRenderer" ||
      key === "endscreenElementRenderer" ||
      key.indexOf("playerOverlayEndscreen") === 0
    ) {
      return true;
    }
  }
  if (hidePaidPromo && (key === "paidContentOverlay" || key === "paidContentOverlayRenderer")) {
    return true;
  }
  return false;
}

function _isEmptyWrapperObject(obj) {
  for (var k in obj) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
    if (k !== "trackingParams" && k !== "clickTrackingParams") return false;
  }
  return true;
}

/**
 * Unified single-pass recursive/iterative tree walker for InnerTube responses
 * (browse, next, search, player, get_watch). Performs ONE pass with cycle and
 * depth safety, stripping ads, QR/second-screen promos, product/shopping shelves
 * & overlays, surveys, end-screen cards, and paid promotion overlays.
 */
export function pruneResponseSinglePass(root, opts) {
  var result = { removed: 0, nodesVisited: 0 };
  if (!root || typeof root !== "object") return result;

  var o = opts || {};
  var removeAds = o.removeAds !== false;
  var hideShopping = o.hideShopping !== undefined ? !!o.hideShopping : removeAds;
  var hideSuperThanks = !!o.hideSuperThanks;
  var hideAskAi = !!o.hideAskAi;
  var hideAiDisclosed = !!o.hideAiDisclosed;
  var hideEndScreens = !!o.hideEndScreens;
  var hidePaidPromo = !!o.hidePaidPromo;
  var stripPlayerTracking = o.stripPlayerTracking !== false;
  var maxDepth = typeof o.maxDepth === "number" && o.maxDepth > 0 ? o.maxDepth : 40;

  var seen = typeof WeakSet === "function" ? new WeakSet() : null;

  function walk(node, depth) {
    if (!node || typeof node !== "object" || depth > maxDepth) return;
    if (seen) {
      if (seen.has(node)) return;
      seen.add(node);
    }
    result.nodesVisited++;

    if (Array.isArray(node)) {
      for (var i = node.length - 1; i >= 0; i--) {
        var el = node[i];
        if (!el || typeof el !== "object") continue;
        var drop = false;
        var isPlayerObj = !!(el.videoDetails || el.streamingData || el.playabilityStatus);
        if (!isPlayerObj && removeAds && typeof isAdItem === "function" && isAdItem(el)) {
          drop = true;
        } else if (hideSuperThanks && isSuperThanksItem(el)) {
          drop = true;
        } else if (hideShopping && isShoppingItem(el)) {
          drop = true;
        } else if (hideAskAi && isAskAiItem(el)) {
          drop = true;
        } else if (hideAiDisclosed && isAiDisclosedVideo(el)) {
          drop = true;
        }
        if (drop) {
          node.splice(i, 1);
          result.removed++;
        } else {
          var beforeRemoved = result.removed;
          walk(el, depth + 1);
          if (result.removed > beforeRemoved && !Array.isArray(el) && _isEmptyWrapperObject(el)) {
            node.splice(i, 1);
          }
        }
      }
      return;
    }

    // Plain object: prune direct keys in-place in the same pass.
    var keys = Object.keys(node);
    for (var j = 0; j < keys.length; j++) {
      var k = keys[j];
      if (!Object.prototype.hasOwnProperty.call(node, k)) continue;
      var val = node[k];

      if (removeAds && SINGLE_PASS_CLEAR_ARRAY_SET[k]) {
        if (Array.isArray(val)) {
          if (val.length > 0) {
            node[k] = [];
            result.removed++;
          }
        } else if (val) {
          node[k] = [];
          result.removed++;
        }
        continue;
      }

      if (stripPlayerTracking && SINGLE_PASS_PLAYER_TRACKING_SET[k]) {
        delete node[k];
        result.removed++;
        continue;
      }

      if (_isDynamicStripKey(k, removeAds, hideEndScreens, hidePaidPromo)) {
        delete node[k];
        result.removed++;
        continue;
      }

      if (k === "qrCodeRenderer" && (removeAds || hideShopping) && !isProtectedQrRenderer(val)) {
        delete node[k];
        result.removed++;
        continue;
      }

      if (hideShopping && SHOPPING_RENDERER_KEY_SET[k]) {
        delete node[k];
        result.removed++;
        continue;
      }

      if (hideShopping) {
        var matchedExtra = false;
        for (var ep = 0; ep < SINGLE_PASS_EXTRA_SHOPPING_PROPS.length; ep++) {
          if (k === SINGLE_PASS_EXTRA_SHOPPING_PROPS[ep]) {
            delete node[k];
            result.removed++;
            matchedExtra = true;
            break;
          }
        }
        if (matchedExtra) continue;
      }

      if (val && typeof val === "object") {
        walk(val, depth + 1);
      }
    }
  }

  walk(root, 0);
  return result;
}

export function prunePlayerCommerceClutter(root, opts) {
  if (!root || typeof root !== "object") return 0;
  var hideSuperThanks = !!(opts && opts.hideSuperThanks);
  var hideShopping = !!(opts && opts.hideShopping);
  var hideAskAi = !!(opts && opts.hideAskAi);
  var hideAiDisclosed = !!(opts && opts.hideAiDisclosed);
  if (!hideSuperThanks && !hideShopping && !hideAskAi && !hideAiDisclosed) return 0;

  var extraProps = SINGLE_PASS_EXTRA_SHOPPING_PROPS;

  if (typeof walkJsonTree === "function") {
    var removed = 0;
    walkJsonTree(root, [
      {
        types: ["*"],
        fn: function (cur, ctx) {
          if (ctx && Array.isArray(ctx.parent)) {
            if (
              (hideSuperThanks && isSuperThanksItem(cur)) ||
              (hideShopping && isShoppingItem(cur)) ||
              (hideAskAi && isAskAiItem(cur)) ||
              (hideAiDisclosed && isAiDisclosedVideo(cur))
            ) {
              removed++;
              return REMOVE_NODE;
            }
          }
          if (hideShopping) {
            for (var k = 0; k < SHOPPING_RENDERER_KEYS.length; k++) {
              if (Object.prototype.hasOwnProperty.call(cur, SHOPPING_RENDERER_KEYS[k])) {
                delete cur[SHOPPING_RENDERER_KEYS[k]];
                removed++;
              }
            }
            if (
              Object.prototype.hasOwnProperty.call(cur, "qrCodeRenderer") &&
              !isProtectedQrRenderer(cur.qrCodeRenderer)
            ) {
              delete cur.qrCodeRenderer;
              removed++;
            }
            for (var p = 0; p < extraProps.length; p++) {
              if (Object.prototype.hasOwnProperty.call(cur, extraProps[p])) {
                delete cur[extraProps[p]];
                removed++;
              }
            }
          }
        },
      },
    ]);
    return removed;
  }

  var removedFallback = 0;
  var stack = [root];
  var seen = typeof Set === "function" ? new Set() : null;
  var steps = 0;
  var MAX_STEPS = 4000;

  while (stack.length > 0 && steps < MAX_STEPS) {
    steps++;
    var cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;
    if (seen) {
      if (seen.has(cur)) continue;
      seen.add(cur);
    }

    if (Array.isArray(cur)) {
      for (var i = cur.length - 1; i >= 0; i--) {
        var el = cur[i];
        if (
          (hideSuperThanks && isSuperThanksItem(el)) ||
          (hideShopping && isShoppingItem(el)) ||
          (hideAskAi && isAskAiItem(el)) ||
          (hideAiDisclosed && isAiDisclosedVideo(el))
        ) {
          cur.splice(i, 1);
          removedFallback++;
        } else if (el && typeof el === "object") {
          stack.push(el);
        }
      }
      continue;
    }

    if (hideShopping) {
      for (var k2 = 0; k2 < SHOPPING_RENDERER_KEYS.length; k2++) {
        if (Object.prototype.hasOwnProperty.call(cur, SHOPPING_RENDERER_KEYS[k2])) {
          delete cur[SHOPPING_RENDERER_KEYS[k2]];
          removedFallback++;
        }
      }
      if (
        Object.prototype.hasOwnProperty.call(cur, "qrCodeRenderer") &&
        !isProtectedQrRenderer(cur.qrCodeRenderer)
      ) {
        delete cur.qrCodeRenderer;
        removedFallback++;
      }
      for (var p2 = 0; p2 < extraProps.length; p2++) {
        if (Object.prototype.hasOwnProperty.call(cur, extraProps[p2])) {
          delete cur[extraProps[p2]];
          removedFallback++;
        }
      }
    }

    var keys = Object.keys(cur);
    for (var j = 0; j < keys.length; j++) {
      var val = cur[keys[j]];
      if (val && typeof val === "object") stack.push(val);
    }
  }
  return removedFallback;
}
