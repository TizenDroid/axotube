import { isAdItem, isBannerShelf } from "./rules.js";
import { walkJsonTree, REMOVE_NODE } from "../../shared/responsePipeline.js";

// Top-level ad fields on a response: ad placements, player ads, ad slots,
// SSDAI/player ad params, and reel entries flagged as ads.
function clearAdFieldsOn(obj) {
  if (!obj || typeof obj !== "object") return;
  if (obj.adPlacements) obj.adPlacements = [];
  if (obj.playerAds) obj.playerAds = [];
  if (obj.adSlots) obj.adSlots = [];
  if (Object.prototype.hasOwnProperty.call(obj, "ssdaiAdsConfig")) delete obj.ssdaiAdsConfig;
  if (Object.prototype.hasOwnProperty.call(obj, "playerAdParams")) delete obj.playerAdParams;
}

export function applyTopLevelAdFields(r) {
  clearAdFieldsOn(r);
  if (r && r.playerResponse && typeof r.playerResponse === "object") {
    clearAdFieldsOn(r.playerResponse);
  }
  if (!Array.isArray(r) && r.entries) {
    r.entries = r.entries.filter(function (elm) {
      return !(
        elm &&
        elm.command &&
        elm.command.reelWatchEndpoint &&
        elm.command.reelWatchEndpoint.adClientParams &&
        elm.command.reelWatchEndpoint.adClientParams.isAd
      );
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
  "shoppingOverlayRenderer",
  "productListRenderer",
  "merchandiseShelfRenderer",
  "productShelfRenderer",
  "qrCodeOverlayRenderer",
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
  shoppingOverlayRenderer: 1,
  productListRenderer: 1,
  merchandiseShelfRenderer: 1,
  productShelfRenderer: 1,
  qrCodeOverlayRenderer: 1,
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

var COMMERCE_TEXT_RE =
  /SUPER_THANKS|MONEY_HEART|HANDS_HEART|SHOPPING|LOCAL_MALL|STOREFRONT|QR_CODE|productsInVideoOverlayRenderer|shoppingOverlayRenderer|featuredProducts|productListRenderer|merchandiseShelfRenderer|productShelfRenderer|qrCodeOverlayRenderer|qrCodeRenderer|qrCodeImage|qrCodeUrl|adInfoRenderer|visitAdvertiserLink|brandInteractionRenderer|shoppingTimelyAction|shoppingTimelyShelf|productOverlayRenderer|productStickerRenderer|productCardRenderer|productItemRenderer|productDetailsRenderer|productOfferRenderer|shoppingCardRenderer|shoppingCarouselRenderer|shoppingPanelRenderer|merchandiseCardRenderer|featuredProduct|inVideoProductOverlay|tvSurfaceQrCodeRenderer|timelyActionRenderer|engagement-panel-shopping|PAproduct_list|super thanks|view products|featured products|tagged products|see products|shop products|scan with|scan code|scan the qr|TRANSPORT_CONTROLS_BUTTON_TYPE_ASK|"ASK"|"SPARK"|"SPARKLES"|"AI_CHAT"|ask about this video|chat_ai|conversation|hasAlteredContent|syntheticMedia|alteredContentDisclosure|altered or synthetic content|"THANKS"|"TAG"|"OFFER"|"SELL"|"Thanks"|"Shop"|"Ask"/i;

export function textMayHaveCommerceClutter(text) {
  if (typeof text !== "string") return true;
  return COMMERCE_TEXT_RE.test(text);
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
  if (item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_SHOPPING") return true;
  for (var k = 0; k < SHOPPING_RENDERER_KEYS.length; k++) {
    if (item[SHOPPING_RENDERER_KEYS[k]]) return true;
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
  if (item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_ASK") return true;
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

export function prunePlayerCommerceClutter(root, opts) {
  if (!root || typeof root !== "object") return 0;
  var hideSuperThanks = !!(opts && opts.hideSuperThanks);
  var hideShopping = !!(opts && opts.hideShopping);
  var hideAskAi = !!(opts && opts.hideAskAi);
  var hideAiDisclosed = !!(opts && opts.hideAiDisclosed);
  if (!hideSuperThanks && !hideShopping && !hideAskAi && !hideAiDisclosed) return 0;

  var extraProps = ["featuredProducts", "productsOverlay", "shoppingOverlay", "featuredProductsOverlay", "productList", "productShelf"];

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
