/**
 * adblock.js - response filter orchestrator.
 *
 * This file only decides which feature runs on each response, in a fixed
 * order. The logic lives in the modules it imports:
 *
 *   ads/rules.js            recognition rules (pure)
 *   ads/responseAds.js      top-level ad fields, browse ad slots, commerce predicates
 *   ads/player.js           player attestation / ad-break tracking
 *   ads/shelves.js          shelf and item processing, empty-shelf cleanup
 *   ads/fallback.js         bounded search for ad keys on large responses
 *   ads/domFallback.js      cold-boot CSS + bounded DOM sweep for ad tiles
 *   ads/breaker.js          per-section error isolation
 *   ads/stats.js            counters and debug-only logging
 *   telemetry/endpoints.js  telemetry URL rules
 *   telemetry/hooks.js      XHR / fetch / beacon hooks
 *   streamFormats.js        preferred video codec
 *   playerNotices.js        paid promo, end screens, you-there, sign-in prompts
 *   sponsorBlockActions.js  SponsorBlock skip buttons
 *   queuedVideosShelf.js    queued videos shelf
 *   playbackContextStringify.js  JSON.stringify playback fix
 *
 * Guide filtering is registered alongside these filters in the response pipeline.
 * Per-renderer tree walks (avatars, HQ thumbnails, DeArrow, hideWatchedVideos,
 * tile/shelf ad checks, and Super Thanks / shopping clutter pruning) execute in
 * ONE single-pass AST visitor sweep.
 */
import { configRead } from "../config.js";
import { PatchSettings } from "../ui/customYTSettings.js";
import { filterGuideItems, initCustomGuideAction } from "../ui/customGuideAction.js";
import { initAvatarQuality } from "./avatarQuality.js";
import { initDeArrow } from "./deArrow.js";
import { initHqThumbnails } from "./hqThumbnails.js";
import {
  installResponsePipeline,
  registerNodeVisitor,
  REMOVE_NODE,
} from "../shared/responsePipeline.js";
import {
  hasKnownTopLevelKey,
  textMayHaveAds,
  isAdItem,
  isShortsItem,
  isAdShelf,
  isBannerShelf,
} from "./ads/rules.js";
import { runGuarded } from "./ads/breaker.js";
import { bump, debugLog } from "./ads/stats.js";
import {
  applyTopLevelAdFields,
  removeBrowseAdSlots,
  isSuperThanksItem,
  isShoppingItem,
  isAskAiItem,
  isAiDisclosedVideo,
  SHOPPING_RENDERER_KEYS,
  SHOPPING_RENDERER_KEY_SET,
  textMayHaveCommerceClutter,
} from "./ads/responseAds.js";
import { stripPlayerTracking, initPlayerTrackingVisitor } from "./ads/player.js";
import { processShelves, decorateItems } from "./ads/shelves.js";
import { boundedAdSearch, FALLBACK_MIN_TEXT_LENGTH } from "./ads/fallback.js";
import { installDomAdFallback } from "./ads/domFallback.js";
import { applyStreamFormatFilter } from "./streamFormats.js";
import { applyPlayerNotices, applySigninPromptFilter } from "./playerNotices.js";
import { applySponsorBlockActions } from "./sponsorBlockActions.js";
import { injectQueuedVideosShelf } from "./queuedVideosShelf.js";
import { applySeparateWatchedShelf } from "./hideWatchedVideos.js";
import { installPlaybackStringifyFix } from "./playbackContextStringify.js";
import { installTelemetryHooks } from "./telemetry/hooks.js";

// Settings are read once per response, not once per section.
function readFlags() {
  return {
    adBlock: !!configRead("enableAdBlock"),
    signin: !!configRead("enableSigninReminder"),
    paidPromo: !!configRead("enablePaidPromotionOverlay"),
    hideEndScreens: !!configRead("enableHideEndScreenCards"),
    youThere: !!configRead("enableYouThereRenderer"),
    shorts: !!configRead("enableShorts"),
    sortSubscriptions: !!configRead("sortSubscriptionsByAlphabet"),
    preferredCodec: configRead("videoPreferredCodec"),
    blockPlayerTracking: configRead("blockPlayerAdTracking") !== false,
    removeLiveVideos: !!configRead("removeLiveVideos"),
    removeTopLiveGames: !!configRead("removeTopLiveGames"),
    removeMostRelevant: !!configRead("removeMostRelevant"),
    hideUpdateReminder: configRead("hideUpdateReminder") !== false,
    sponsorManualSkips: configRead("sponsorBlockManualSkips"),
    sponsorHighlight: !!configRead("enableSponsorBlockHighlight"),
  };
}

function shelfOptions(flags, adsOn, previews) {
  return {
    removeAds: adsOn,
    removeShorts: !flags.shorts,
    addPreviews: previews,
    optional: {
      live: flags.removeLiveVideos,
      topLiveGames: flags.removeTopLiveGames,
      mostRelevant: flags.removeMostRelevant,
    },
  };
}


const UPDATE_REMINDER_RE = /no longer (?:fully )?supports|newer device|unsupported device|device is no longer supported|update (?:your )?(?:youtube|app|device|tv)|upgrade (?:your )?device|app version is no longer/i;

function collectAlertText(n) {
  if (!n) return "";
  if (typeof n === "string") return n;
  if (typeof n.simpleText === "string") return n.simpleText;
  if (typeof n.content === "string") return n.content;
  if (Array.isArray(n.runs)) return n.runs.map((r) => (r && r.text) || "").join("");
  if (typeof n !== "object") return "";
  return ["alertMessage", "text", "title", "subtitle", "header", "body", "message"].map((k) => (n[k] ? collectAlertText(n[k]) : "")).join(" ");
}

export function isUpdateReminderRenderer(renderer, key) {
  if (!renderer || typeof renderer !== "object") return false;
  const txt = collectAlertText(renderer);
  if (UPDATE_REMINDER_RE.test(txt)) return true;
  if (key === "alertWithActionsRenderer") {
    const lower = txt.toLowerCase();
    if (lower.indexOf("sign in") === -1 && lower.indexOf("account") === -1) {
      if (lower.indexOf("support") !== -1 || lower.indexOf("device") !== -1 || lower.indexOf("update") !== -1) {
        return true;
      }
    }
  }
  return false;
}

const UPDATE_REMINDER_KEYS = ["alertWithActionsRenderer", "statementBannerRenderer", "bannerRenderer", "alertRenderer"];
export function stripUpdateReminderItems(list, enabled) {
  if (!enabled || !Array.isArray(list)) return list;
  return list.filter((item) => {
    if (!item || typeof item !== "object") return true;
    for (let i = 0; i < UPDATE_REMINDER_KEYS.length; i++) {
      const k = UPDATE_REMINDER_KEYS[i];
      if (item[k] && isUpdateReminderRenderer(item[k], k)) return false;
    }
    return true;
  });
}

function sortSecondaryNavTabs(tabs) {
  tabs.sort((a, b) => {
    const aTitle = a?.tabRenderer?.title;
    const bTitle = b?.tabRenderer?.title;
    if (a.tabRenderer?.selected && !b.tabRenderer?.selected) return -1;
    if (!a.tabRenderer?.selected && b.tabRenderer?.selected) return 1;
    if (aTitle && bTitle) return aTitle.localeCompare(bTitle);
    return 0;
  });
}

function filterYoutubeResponse(r, text) {
  if (!hasKnownTopLevelKey(r)) return;

  const flags = readFlags();
  // The text pre-scan skips ad work for responses that cannot contain ad structures.
  const scanAds = textMayHaveAds(text);
  const adsOn = flags.adBlock && scanAds;

  if (adsOn) runGuarded("topLevelAds", () => applyTopLevelAdFields(r));
  if (!playerTrackingHandledByVisitor && scanAds && flags.blockPlayerTracking) {
    runGuarded("playerTracking", () => stripPlayerTracking(r));
  }
  runGuarded("streamFormats", () => applyStreamFormatFilter(r, flags.preferredCodec));
  runGuarded("playerNotices", () => applyPlayerNotices(r, flags));

  const browseList = r?.contents?.tvBrowseRenderer?.content?.tvSurfaceContentRenderer?.content
    ?.sectionListRenderer;
  if (browseList?.contents) {
    runGuarded("browse", () => {
      browseList.contents = applySigninPromptFilter(browseList.contents, "feedNudgeRenderer", flags);
      if (flags.hideUpdateReminder) browseList.contents = stripUpdateReminderItems(browseList.contents, true);
      if (adsOn) browseList.contents = removeBrowseAdSlots(browseList.contents);
      applySeparateWatchedShelf(browseList.contents, r);
      processShelves(browseList.contents, shelfOptions(flags, adsOn, true));
    });
  }

  if (r?.title?.runs) PatchSettings(r);

  if (r?.contents?.sectionListRenderer?.contents) {
    runGuarded("sectionList", () => {
      if (flags.hideUpdateReminder) {
        r.contents.sectionListRenderer.contents = stripUpdateReminderItems(r.contents.sectionListRenderer.contents, true);
      }
      processShelves(r.contents.sectionListRenderer.contents, shelfOptions(flags, adsOn, true));
    });
  }

  if (r?.continuationContents?.sectionListContinuation?.contents) {
    runGuarded("sectionContinuation", () => {
      if (flags.hideUpdateReminder) {
        r.continuationContents.sectionListContinuation.contents = stripUpdateReminderItems(
          r.continuationContents.sectionListContinuation.contents,
          true,
        );
      }
      processShelves(
        r.continuationContents.sectionListContinuation.contents,
        shelfOptions(flags, adsOn, true),
      );
    });
  }

  if (Array.isArray(r?.continuationContents?.horizontalListContinuation?.items)) {
    runGuarded("horizontalContinuation", () => {
      const list = r.continuationContents.horizontalListContinuation;
      let items = list.items;
      if (adsOn || !flags.shorts) {
        const before = items.length;
        items = items.filter(
          (item) => !(adsOn && isAdItem(item)) && !(!flags.shorts && isShortsItem(item)),
        );
        const dropped = before - items.length;
        if (dropped) bump("itemRemoved", dropped);
      }
      list.items = decorateItems(items, false);
    });
  }

  const secondaryNav = r?.contents?.tvBrowseRenderer?.content?.tvSecondaryNavRenderer?.sections;
  if (secondaryNav) {
    runGuarded("secondaryNav", () => {
      for (let i = 0; i < secondaryNav.length; i++) {
        const section = secondaryNav[i].tvSecondaryNavSectionRenderer;
        if (!section || !section.tabs) continue;
        if (flags.sortSubscriptions) sortSecondaryNavTabs(section.tabs);
        for (let j = 0; j < section.tabs.length; j++) {
          const tab = section.tabs[j];
          const surface = tab.tabRenderer.content?.tvSurfaceContentRenderer?.content;
          if (surface?.sectionListRenderer?.contents) {
            processShelves(surface.sectionListRenderer.contents, shelfOptions(flags, adsOn, true));
          }
        }
      }
    });
  }

  const watchNext = r?.contents?.singleColumnWatchNextResults?.pivot?.sectionListRenderer;
  if (watchNext) {
    runGuarded("watchNext", () => {
      watchNext.contents = applySigninPromptFilter(watchNext.contents, "alertWithActionsRenderer", flags);
      if (flags.hideUpdateReminder) watchNext.contents = stripUpdateReminderItems(watchNext.contents, true);
      processShelves(watchNext.contents, shelfOptions(flags, adsOn, false));
      injectQueuedVideosShelf(watchNext.contents);
    });
  }

  /*
    Chapters are disabled due to the API removing description data used to generate chapters
    (see commented version in git history)
    */

  runGuarded("sponsorBlock", () => applySponsorBlockActions(r, flags));

  // Last step: the marker text is still present, so the large-response search
  // runs for keys the known paths did not catch. Everything it finds is a miss
  // to report.
  if (adsOn && typeof text === "string" && text.length >= FALLBACK_MIN_TEXT_LENGTH) {
    runGuarded("fallback", () => {
      const result = boundedAdSearch(r, { player: !playerTrackingHandledByVisitor && flags.blockPlayerTracking });
      if (result.removed) {
        bump("knownPathMiss", result.removed);
        bump("fallbackRemoved", result.removed);
        debugLog("fallback removed", result.removed, "entries from", result.nodes, "nodes");
      }
    });
  }
}

// Single-pass AST visitor for ad slots, banners, and ad-badged tiles/shelves.
let adblockInitialized = false;
let playerTrackingHandledByVisitor = false;

export function initAdblock() {
  if (adblockInitialized) return;
  adblockInitialized = true;
  if (typeof initPlayerTrackingVisitor === "function") {
    playerTrackingHandledByVisitor = !!initPlayerTrackingVisitor();
  }
  if (typeof initAvatarQuality === "function") initAvatarQuality();
  if (typeof initDeArrow === "function") initDeArrow();
  if (typeof initHqThumbnails === "function") initHqThumbnails();
  if (typeof initCustomGuideAction === "function") initCustomGuideAction();
  if (typeof registerNodeVisitor === "function") {
    registerNodeVisitor(
      ["adSlotRenderer", "tvMastheadRenderer", "tileRenderer", "shelfRenderer"],
      function adblockNodeVisitor(node, ctx) {
        if (!configRead("enableAdBlock")) return;
        const key = ctx && ctx.key;
        if (key === "adSlotRenderer" || key === "tvMastheadRenderer") {
          bump(key === "tvMastheadRenderer" ? "bannerRemoved" : "itemRemoved");
          return REMOVE_NODE;
        }
        if (key === "tileRenderer") {
          if (isAdItem({ tileRenderer: node })) {
            bump("itemRemoved");
            return REMOVE_NODE;
          }
        } else if (key === "shelfRenderer") {
          if (isAdShelf({ shelfRenderer: node }) || isBannerShelf({ shelfRenderer: node })) {
            bump("shelfRemoved");
            return REMOVE_NODE;
          }
        }
      },
      {
        name: "adblock",
        priority: 10,
        shouldRun: function (_root, meta) {
          if (!configRead("enableAdBlock")) return false;
          if (meta && typeof meta.text === "string") return textMayHaveAds(meta.text);
          return true;
        },
      },
    );

    // Single-pass AST visitor for Super Thanks, "View products" / QR affiliate timelyActions,
    // shopping/QR overlays, "Ask" AI button, and AI-disclosed video pruning (priority 12).
    let commerceHideSuperThanks = false;
    let commerceHideShopping = false;
    let commerceHideAskAi = true;
    let commerceHideAiDisclosed = false;
    registerNodeVisitor(
      SHOPPING_RENDERER_KEYS.concat(["tileRenderer", "videoRenderer", "gridVideoRenderer", "compactVideoRenderer", "*"]),
      function commerceClutterNodeVisitor(node, ctx) {
        if (!commerceHideSuperThanks && !commerceHideShopping && !commerceHideAskAi && !commerceHideAiDisclosed) {
          return;
        }
        const key = ctx && ctx.key;
        if (commerceHideShopping && key && SHOPPING_RENDERER_KEY_SET[key]) {
          return REMOVE_NODE;
        }
        if (commerceHideShopping) {
          if (node.featuredProducts !== undefined && Object.prototype.hasOwnProperty.call(node, "featuredProducts")) delete node.featuredProducts;
          if (node.productsOverlay !== undefined && Object.prototype.hasOwnProperty.call(node, "productsOverlay")) delete node.productsOverlay;
          if (node.shoppingOverlay !== undefined && Object.prototype.hasOwnProperty.call(node, "shoppingOverlay")) delete node.shoppingOverlay;
          if (node.featuredProductsOverlay !== undefined && Object.prototype.hasOwnProperty.call(node, "featuredProductsOverlay")) delete node.featuredProductsOverlay;
          if (node.productList !== undefined && Object.prototype.hasOwnProperty.call(node, "productList")) delete node.productList;
          if (node.productShelf !== undefined && Object.prototype.hasOwnProperty.call(node, "productShelf")) delete node.productShelf;
        }
        if (
          commerceHideAiDisclosed &&
          (key === "tileRenderer" || key === "videoRenderer" || key === "gridVideoRenderer" || key === "compactVideoRenderer") &&
          isAiDisclosedVideo(node)
        ) {
          return REMOVE_NODE;
        }
        if (ctx && Array.isArray(ctx.parent)) {
          // Cheap key-presence guard so leaf array elements (thumbnails, text runs, tracking params)
          // skip all 4 commerce/AI predicate calls.
          const hasButtonKey =
            node.type !== undefined ||
            node.button !== undefined ||
            node.buttonRenderer !== undefined ||
            node.toggleButtonRenderer !== undefined ||
            node.compactLinkRenderer !== undefined;
          if (commerceHideSuperThanks && hasButtonKey && isSuperThanksItem(node)) {
            return REMOVE_NODE;
          }
          if (commerceHideShopping) {
            if (
              hasButtonKey ||
              node.timelyActionRenderer !== undefined ||
              node.engagementPanelSectionListRenderer !== undefined ||
              node.cardRenderer !== undefined
            ) {
              if (isShoppingItem(node)) return REMOVE_NODE;
            } else if (node.url === undefined && node.text === undefined && node.key === undefined) {
              for (const sk in node) {
                if (SHOPPING_RENDERER_KEY_SET[sk]) return REMOVE_NODE;
              }
            }
          }
          if (
            commerceHideAskAi &&
            (hasButtonKey || node.chipCloudChipRenderer !== undefined || node.buttonViewModel !== undefined) &&
            isAskAiItem(node)
          ) {
            return REMOVE_NODE;
          }
          if (
            commerceHideAiDisclosed &&
            (node.tileRenderer !== undefined ||
              node.videoRenderer !== undefined ||
              node.gridVideoRenderer !== undefined ||
              node.compactVideoRenderer !== undefined ||
              node.hasAlteredContent !== undefined ||
              node.syntheticMedia !== undefined ||
              node.alteredContentDisclosure !== undefined ||
              node.disclosure !== undefined ||
              node.badges !== undefined ||
              node.metadataBadges !== undefined ||
              node.ownerBadges !== undefined ||
              node.microformat !== undefined ||
              node.metadata !== undefined) &&
            isAiDisclosedVideo(node)
          ) {
            return REMOVE_NODE;
          }
        }
      },
      {
        name: "commerceClutter",
        priority: 12,
        shouldRun: function (_root, meta) {
          const adBlock = !!configRead("enableAdBlock");
          const hideSuperThanks = !configRead("enableSuperThanksButton");
          const hideShopping = adBlock || hideSuperThanks;
          const hideAskAi = configRead("hideAskAiButton") !== false;
          const hideAiDisclosed = !!configRead("hideAiDisclosedVideos");
          commerceHideSuperThanks = hideSuperThanks;
          commerceHideShopping = hideShopping;
          commerceHideAskAi = hideAskAi;
          commerceHideAiDisclosed = hideAiDisclosed;
          if (!hideSuperThanks && !hideShopping && !hideAskAi && !hideAiDisclosed) return false;
          if (meta && typeof meta.text === "string") return textMayHaveCommerceClutter(meta.text);
          return true;
        },
      },
    );
  }

  if (typeof registerNodeVisitor === "function") {
    registerNodeVisitor(
      ["alertWithActionsRenderer", "statementBannerRenderer", "bannerRenderer"],
      function updateReminderVisitor(node, ctx) {
        if (configRead("hideUpdateReminder") === false) return;
        if (isUpdateReminderRenderer(node, ctx && ctx.key)) {
          bump("bannerRemoved");
          return REMOVE_NODE;
        }
      },
      { name: "hideUpdateReminder", priority: 11 },
    );
  }

  installTelemetryHooks(typeof window !== "undefined" ? window : null);
  installResponsePipeline([filterYoutubeResponse, filterGuideItems]);
  installPlaybackStringifyFix();
  if (typeof installDomAdFallback === "function") installDomAdFallback();
}
