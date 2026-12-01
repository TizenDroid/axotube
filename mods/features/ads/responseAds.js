import { isAdItem, isBannerShelf } from "./rules.js";

// Top-level ad fields on a response: ad placements, player ads, ad slots and
// the reel entries flagged as ads.
export function applyTopLevelAdFields(r) {
  if (r.adPlacements) r.adPlacements = [];
  if (r.playerAds) r.playerAds = false;
  if (r.adSlots) r.adSlots = [];
  if (!Array.isArray(r) && r.entries) {
    r.entries = r.entries.filter(
      (elm) => !(elm && elm.command && elm.command.reelWatchEndpoint &&
        elm.command.reelWatchEndpoint.adClientParams && elm.command.reelWatchEndpoint.adClientParams.isAd),
    );
  }
}

// Ad slot items placed directly in the browse section list. Banner shelves
// (tvMastheadRenderer) and items inside shelves are handled by processShelves,
// so banner stats and empty-shelf checks see their removal.
export function removeBrowseAdSlots(contents) {
  return contents.filter((el) => !isAdItem(el) || isBannerShelf(el));
}

const SUPER_THANKS_ICONS = {
  MONEY_HEART: 1,
  HANDS_HEART: 1,
  SUPER_THANKS: 1,
  THANKS: 1,
};

const SHOPPING_ICONS = {
  SHOPPING_BAG: 1,
  LOCAL_MALL: 1,
  STOREFRONT: 1,
  SHOPPING_CART: 1,
  TAG: 1,
  OFFER: 1,
  SELL: 1,
};

function _extractText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node.simpleText === "string") return node.simpleText;
  if (Array.isArray(node.runs)) {
    let out = "";
    for (let i = 0; i < node.runs.length; i++) {
      if (node.runs[i] && typeof node.runs[i].text === "string") out += node.runs[i].text;
    }
    return out;
  }
  return "";
}

function _isSuperThanksItem(item) {
  if (!item || typeof item !== "object") return false;
  if (item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_SUPER_THANKS") return true;
  const br =
    (item.button && (item.button.buttonRenderer || item.button.toggleButtonRenderer)) ||
    item.buttonRenderer ||
    item.toggleButtonRenderer ||
    item.compactLinkRenderer ||
    null;
  if (!br || typeof br !== "object") return false;
  const iconType = br.icon && br.icon.iconType;
  if (iconType && SUPER_THANKS_ICONS[iconType]) return true;
  const label = (
    _extractText(br.text || br.title) +
    " " +
    (br.tooltip || "") +
    " " +
    (br.accessibility && br.accessibility.label ? br.accessibility.label : "")
  ).toLowerCase();
  if (label.indexOf("super thanks") !== -1 || label.trim() === "thanks") return true;
  return false;
}

function _isShoppingItem(item) {
  if (!item || typeof item !== "object") return false;
  if (item.type === "TRANSPORT_CONTROLS_BUTTON_TYPE_SHOPPING") return true;
  if (
    item.productsInVideoOverlayRenderer ||
    item.shoppingOverlayRenderer ||
    item.productListRenderer ||
    item.merchandiseShelfRenderer ||
    item.productShelfRenderer
  ) {
    return true;
  }
  const tar = item.timelyActionRenderer;
  if (tar && typeof tar === "object") {
    const btns = Array.isArray(tar.actionButtons) ? tar.actionButtons : [];
    for (let i = 0; i < btns.length; i++) {
      const br = btns[i] && btns[i].buttonRenderer;
      if (!br) continue;
      const iconType = br.icon && br.icon.iconType;
      if (iconType && SHOPPING_ICONS[iconType]) return true;
      const text = (
        _extractText(br.text) +
        " " +
        (br.tooltip || "") +
        " " +
        (br.accessibility && br.accessibility.label ? br.accessibility.label : "")
      ).toLowerCase();
      if (
        text.indexOf("view products") !== -1 ||
        text.indexOf("featured products") !== -1 ||
        text.indexOf("shop ") === 0 ||
        text.trim() === "shop"
      ) {
        return true;
      }
      const cmd = br.command || br.navigationEndpoint || br.serviceEndpoint;
      const panelId =
        cmd &&
        cmd.showEngagementPanelEndpoint &&
        typeof cmd.showEngagementPanelEndpoint.panelIdentifier === "string"
          ? cmd.showEngagementPanelEndpoint.panelIdentifier.toLowerCase()
          : "";
      if (
        panelId.indexOf("shopping") !== -1 ||
        panelId.indexOf("product") !== -1 ||
        panelId.indexOf("merch") !== -1
      ) {
        return true;
      }
    }
    return false;
  }
  const br =
    (item.button && (item.button.buttonRenderer || item.button.toggleButtonRenderer)) ||
    item.buttonRenderer ||
    item.toggleButtonRenderer ||
    item.compactLinkRenderer ||
    null;
  if (br && typeof br === "object") {
    const iconType = br.icon && br.icon.iconType;
    if (iconType && SHOPPING_ICONS[iconType]) return true;
    const text = _extractText(br.text || br.title).toLowerCase();
    if (text.indexOf("view products") !== -1 || text.indexOf("featured products") !== -1) {
      return true;
    }
  }
  return false;
}

export function prunePlayerCommerceClutter(root, opts) {
  if (!root || typeof root !== "object") return 0;
  const hideSuperThanks = !!(opts && opts.hideSuperThanks);
  const hideShopping = !!(opts && opts.hideShopping);
  if (!hideSuperThanks && !hideShopping) return 0;

  let removed = 0;
  const stack = [root];
  const seen = typeof Set === "function" ? new Set() : null;
  let steps = 0;
  const MAX_STEPS = 4000;

  while (stack.length > 0 && steps < MAX_STEPS) {
    steps++;
    const cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;
    if (seen) {
      if (seen.has(cur)) continue;
      seen.add(cur);
    }

    if (Array.isArray(cur)) {
      for (let i = cur.length - 1; i >= 0; i--) {
        const el = cur[i];
        if (
          (hideSuperThanks && _isSuperThanksItem(el)) ||
          (hideShopping && _isShoppingItem(el))
        ) {
          cur.splice(i, 1);
          removed++;
        } else if (el && typeof el === "object") {
          stack.push(el);
        }
      }
      continue;
    }

    if (hideShopping) {
      const shopKeys = [
        "productsInVideoOverlayRenderer",
        "shoppingOverlayRenderer",
        "featuredProducts",
        "productListRenderer",
        "merchandiseShelfRenderer",
        "productShelfRenderer",
      ];
      for (let k = 0; k < shopKeys.length; k++) {
        if (Object.prototype.hasOwnProperty.call(cur, shopKeys[k])) {
          delete cur[shopKeys[k]];
          removed++;
        }
      }
    }

    const keys = Object.keys(cur);
    for (let i = 0; i < keys.length; i++) {
      const val = cur[keys[i]];
      if (val && typeof val === "object") stack.push(val);
    }
  }
  return removed;
}
