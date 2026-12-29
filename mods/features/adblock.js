/**
 * adblock.js - response filter orchestrator.
 *
 * This file only decides which feature runs on each response, in a fixed
 * order. The logic lives in the modules it imports:
 *
 *   ads/rules.js            recognition rules (pure)
 *   ads/responseAds.js      top-level ad fields, browse ad slots, single-pass pruning
 *   ads/player.js           player ad-break tracking & SSAI/USDAI detection
 *   ads/shelves.js          shelf and item processing, empty-shelf cleanup
 *   ads/fallback.js         bounded search for ad keys + bounded SSAI recovery
 *   ads/domFallback.js      cold-boot CSS + bounded DOM sweep for ad tiles/overlays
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
 * tile/shelf ad checks, QR/product/survey/end-screen/paid-promo pruning, and
 * Super Thanks / shopping clutter pruning) execute in ONE single-pass AST visitor sweep.
 */
import { configRead } from "../config.js";
import { PatchSettings } from "../ui/customYTSettings.js";
import { filterGuideItems, initCustomGuideAction } from "../ui/customGuideAction.js";
import { initAvatarQuality } from "./avatarQuality.js";
import { initDeArrow, applySeparateWatchedShelf, injectContinueWatchingShelf } from "../chunks/browseFeedsLazy.js";
import { initHqThumbnails } from "./hqThumbnails.js";
import {
  installResponsePipeline,
  registerNodeVisitor,
  REMOVE_NODE,
} from "../shared/responsePipeline.js";
import {
  hasKnownTopLevelKey,
  textMayHaveAds,
  textMayHaveAdBadge,
  isAdItem,
  isShortsItem,
  isAdShelf,
  isBannerShelf,
  isEndscreenKey,
  isPaidPromoKey,
  isDynamicAdOrQrKey,
  SURVEY_RENDERER_KEYS,
  ENDSCREEN_RENDERER_KEYS,
  PAID_PROMO_KEYS,
} from "./ads/rules.js";
import { runGuarded } from "./ads/breaker.js";
import { bump } from "./ads/stats.js";
import { debugLog } from "../shared/debugLog.js";
import {
  applyTopLevelAdFields,
  stripPlaybackCapActions,
  removeBrowseAdSlots,
  isSuperThanksItem,
  isShoppingItem,
  isAskAiItem,
  isAiDisclosedVideo,
  isProtectedQrRenderer,
  SHOPPING_RENDERER_KEYS,
  SHOPPING_RENDERER_KEY_SET,
  textMayHaveCommerceClutter,
} from "./ads/responseAds.js";
import {
  stripPlayerTracking,
  initPlayerTrackingVisitor,
  extractSsaiAdCuepoints,
} from "./ads/player.js";
import { processShelves, decorateItems } from "./ads/shelves.js";
import { boundedAdSearch, FALLBACK_MIN_TEXT_LENGTH } from "./ads/fallback.js";
import { installDomAdFallback } from "./ads/domFallback.js";
import { applyStreamFormatFilter } from "./streamFormats.js";
import {
  applyPlayerNotices,
  applySigninPromptFilter,
  initYouThereActivityKeepalive,
} from "./playerNotices.js";
import { initCommentsPanelFix } from "./commentsPanelFix.js";
import { applySponsorBlockActions } from "./sponsorBlockActions.js";
import { injectQueuedVideosShelf } from "./queuedVideosShelf.js";
import { installPlaybackStringifyFix } from "./playbackContextStringify.js";
import { installTelemetryHooks } from "./telemetry/hooks.js";

export function isCleanNetworkMachineEnabled() {
  return configRead("enableCleanNetworkMachine") === true;
}

export function shouldSkipPlayerNetworkInterception(url) {
  if (!isCleanNetworkMachineEnabled()) return false;
  if (typeof url !== "string" || !url) return true;
  return (
    url.indexOf("/youtubei/v1/player") !== -1 ||
    url.indexOf("/youtubei/v1/get_watch") !== -1
  );
}

// Settings are read once per response, not once per section.
function readFlags() {
  return {
    adBlock: !!configRead("enableAdBlock"),
    cleanNetworkMachine: isCleanNetworkMachineEnabled(),
    signin: !!configRead("enableSigninReminder"),
    paidPromo: !!configRead("enablePaidPromotionOverlay"),
    hideEndScreens: !!configRead("enableHideEndScreenCards"),
    youThere: !!configRead("enableYouThereRenderer"),
    shorts: !!configRead("enableShorts"),
    sortSubscriptions: !!configRead("sortSubscriptionsByAlphabet"),
    preferredCodec: configRead("videoPreferredCodec"),
    codecPriority: configRead("codecPriority"),
    preferredVideoQuality: configRead("preferredVideoQuality"),
    cap30fps: configRead("cap30fps") === true,
    preferDolby51Passthrough: configRead("preferDolby51Passthrough") !== false,
    blockVoiceBoostAudio: configRead("blockVoiceBoostAudio") === true,
    blockPlayerTracking: configRead("blockPlayerAdTracking") !== false,
    removeLiveVideos: !!configRead("removeLiveVideos"),
    removeTopLiveGames: !!configRead("removeTopLiveGames"),
    removeMostRelevant: !!configRead("removeMostRelevant"),
    hideUpdateReminder: configRead("hideUpdateReminder") !== false,
    disableEnlargingThumbnails: configRead("disableEnlargingThumbnails") === true,
    enableShrinkingThumbnails: configRead("enableShrinkingThumbnails") === true,
    sponsorManualSkips: configRead("sponsorBlockManualSkips"),
    sponsorHighlight: !!configRead("enableSponsorBlockHighlight"),
  };
}

function shelfOptions(flags, adsOn, previews, skipBadgeWalk) {
  return {
    removeAds: adsOn,
    removeShorts: !flags.shorts,
    addPreviews: previews,
    skipBadgeWalk: !!skipBadgeWalk,
    disableEnlargingThumbnails: !!flags.disableEnlargingThumbnails,
    enableShrinkingThumbnails: !!flags.enableShrinkingThumbnails,
    optional: {
      live: flags.removeLiveVideos,
      topLiveGames: flags.removeTopLiveGames,
      mostRelevant: flags.removeMostRelevant,
    },
  };
}

var UPDATE_REMINDER_RE = /no longer (?:fully )?supports|newer device|unsupported device|device is no longer supported|update (?:your )?(?:youtube|app|device|tv)|upgrade (?:your )?device|app version is no longer/i;

function collectAlertText(n) {
  if (!n) return "";
  if (typeof n === "string") return n;
  if (typeof n.simpleText === "string") return n.simpleText;
  if (typeof n.content === "string") return n.content;
  if (Array.isArray(n.runs)) {
    return n.runs
      .map(function (r) {
        return (r && r.text) || "";
      })
      .join("");
  }
  if (typeof n !== "object") return "";
  return ["alertMessage", "text", "title", "subtitle", "header", "body", "message"]
    .map(function (k) {
      return n[k] ? collectAlertText(n[k]) : "";
    })
    .join(" ");
}

export function isUpdateReminderRenderer(renderer, key) {
  if (!renderer || typeof renderer !== "object") return false;
  var txt = collectAlertText(renderer);
  if (UPDATE_REMINDER_RE.test(txt)) return true;
  if (key === "alertWithActionsRenderer") {
    var lower = txt.toLowerCase();
    if (lower.indexOf("sign in") === -1 && lower.indexOf("account") === -1) {
      if (lower.indexOf("support") !== -1 || lower.indexOf("device") !== -1 || lower.indexOf("update") !== -1) {
        return true;
      }
    }
  }
  return false;
}

var UPDATE_REMINDER_KEYS = ["alertWithActionsRenderer", "statementBannerRenderer", "bannerRenderer", "alertRenderer"];
export function stripUpdateReminderItems(list, enabled) {
  if (!enabled || !Array.isArray(list)) return list;
  return list.filter(function (item) {
    if (!item || typeof item !== "object") return true;
    for (var i = 0; i < UPDATE_REMINDER_KEYS.length; i++) {
      var k = UPDATE_REMINDER_KEYS[i];
      if (item[k] && isUpdateReminderRenderer(item[k], k)) return false;
    }
    return true;
  });
}

function sortSecondaryNavTabs(tabs) {
  tabs.sort(function (a, b) {
    var aTitle = a && a.tabRenderer && a.tabRenderer.title;
    var bTitle = b && b.tabRenderer && b.tabRenderer.title;
    var aSel = a && a.tabRenderer && a.tabRenderer.selected;
    var bSel = b && b.tabRenderer && b.tabRenderer.selected;
    if (aSel && !bSel) return -1;
    if (!aSel && bSel) return 1;
    if (aTitle && bTitle) return aTitle.localeCompare(bTitle);
    return 0;
  });
}

var INNERTUBE_TOP_KEYS = [
  "contents",
  "continuationContents",
  "onResponseReceivedActions",
  "onResponseReceivedEndpoints",
  "onResponseReceivedCommands",
  "engagementPanels",
  "frameworkUpdates",
  "playerResponse",
  "streamingData",
  "playabilityStatus",
  "adPlacements",
  "playerAds",
  "adSlots",
  "responseContext",
  "items",
  "title",
  "microformat",
  "overlay",
  "alerts",
  "actions",
  "entries",
  "playerOverlays",
  "cards",
  "endscreen",
  "paidContentOverlay",
  "messages",
  "playbackTracking",
];

var cleanedPayloadSet = typeof WeakSet === "function" ? new WeakSet() : null;
var CLEANED_FALLBACK_PROP = "__axotubeAdblockCleaned";

export function isInnertubePayload(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  for (var i = 0; i < INNERTUBE_TOP_KEYS.length; i++) {
    if (obj[INNERTUBE_TOP_KEYS[i]] !== undefined) return true;
  }
  return false;
}

export function isPayloadCleaned(obj) {
  if (!obj || typeof obj !== "object") return false;
  if (cleanedPayloadSet) return cleanedPayloadSet.has(obj);
  return obj[CLEANED_FALLBACK_PROP] === true;
}

export function markPayloadCleaned(obj) {
  if (!obj || typeof obj !== "object") return;
  if (cleanedPayloadSet) {
    cleanedPayloadSet.add(obj);
    return;
  }
  try {
    Object.defineProperty(obj, CLEANED_FALLBACK_PROP, {
      value: true,
      configurable: true,
      enumerable: false,
      writable: true,
    });
  } catch (e) {
    // Frozen or non-extensible object; skip fallback property write.
  }
}

export function resetAdblockCleanedCache() {
  if (typeof WeakSet === "function") {
    cleanedPayloadSet = new WeakSet();
  }
}

export function isInnertubeUrl(url) {
  if (typeof url !== "string" || !url) return false;
  return url.indexOf("/youtubei/v1/") !== -1 || url.indexOf("youtubei/v1/") !== -1;
}

export function applyInlineNoAdFlag(r) {
  if (!r || typeof r !== "object" || Array.isArray(r)) return r;
  var isFrozen = typeof Object.isFrozen === "function";
  if (
    (r.playabilityStatus !== undefined || r.streamingData !== undefined || r.contents !== undefined) &&
    !(isFrozen && Object.isFrozen(r))
  ) {
    try {
      r.isInlinePlaybackNoAd = true;
    } catch (e) {}
  }
  if (
    r.playerResponse &&
    typeof r.playerResponse === "object" &&
    !Array.isArray(r.playerResponse) &&
    !(isFrozen && Object.isFrozen(r.playerResponse))
  ) {
    try {
      r.playerResponse.isInlinePlaybackNoAd = true;
    } catch (e2) {}
  }
  return r;
}

export function installResponseJsonFastPath(win, filterFn) {
  var targetWin = win || (typeof window !== "undefined" ? window : null);
  var Resp =
    (targetWin && targetWin.Response) ||
    (typeof Response === "function" ? Response : null);
  if (
    !Resp ||
    !Resp.prototype ||
    typeof Resp.prototype.json !== "function" ||
    Resp.prototype.json.__axotubePipelineWrapped ||
    Resp.prototype.json.__axotubeAdblockJsonFastPath
  ) {
    return false;
  }
  var origJson = Resp.prototype.json;
  var runFilter = typeof filterFn === "function" ? filterFn : filterYoutubeResponse;
  var wrapped = function adblockResponseJsonFastPath() {
    var respUrl = this && typeof this.url === "string" ? this.url : "";
    if (respUrl && !isInnertubeUrl(respUrl)) {
      return origJson.apply(this, arguments);
    }
    var promise = origJson.apply(this, arguments);
    if (!promise || typeof promise.then !== "function") {
      return promise;
    }
    return promise.then(function (parsed) {
      if (isInnertubePayload(parsed) && !isPayloadCleaned(parsed)) {
        runFilter(parsed, undefined);
      }
      return parsed;
    });
  };
  try {
    Object.defineProperty(wrapped, "__axotubeAdblockJsonFastPath", {
      value: true,
      configurable: true,
      enumerable: false,
      writable: true,
    });
  } catch (e) {
    wrapped.__axotubeAdblockJsonFastPath = true;
  }
  Resp.prototype.json = wrapped;
  return true;
}

function filterYoutubeResponse(r, text) {
  if (!isInnertubePayload(r)) return;
  if (isPayloadCleaned(r)) return;
  if (!hasKnownTopLevelKey(r)) return;

  var flags = readFlags();
  // The text pre-scan skips ad work for responses that cannot contain ad structures.
  var scanAds = textMayHaveAds(text);
  var adsOn = flags.adBlock && scanAds;
  var skipBadgeWalk = adsOn && typeof text === "string" && !textMayHaveAdBadge(text);

  if (flags.adBlock) {
    applyInlineNoAdFlag(r);
  }

  // Record SSAI/USDAI cuepoints before top-level ad fields are cleared so
  // playbackRecovery can safely skip server-stitched ad pods if they still play.
  if (scanAds && typeof extractSsaiAdCuepoints === "function") {
    runGuarded("ssaiCuepoints", function () { extractSsaiAdCuepoints(r); });
  }

  if (adsOn) runGuarded("topLevelAds", function () { applyTopLevelAdFields(r); });
  if (flags.adBlock && !flags.signin) {
    runGuarded("playbackCap", function () {
      var capRemoved = stripPlaybackCapActions(r);
      if (capRemoved) bump("itemRemoved", capRemoved);
    });
  }
  if (!playerTrackingHandledByVisitor && scanAds && flags.blockPlayerTracking) {
    runGuarded("playerTracking", function () { stripPlayerTracking(r); });
  }
  runGuarded("streamFormats", function () {
    applyStreamFormatFilter(r, flags.preferredCodec, flags.codecPriority, {
      preferredVideoQuality: flags.preferredVideoQuality,
      cap30fps: flags.cap30fps,
      preferDolby51Passthrough: flags.preferDolby51Passthrough,
      blockVoiceBoostAudio: flags.blockVoiceBoostAudio,
    });
  });
  runGuarded("playerNotices", function () { applyPlayerNotices(r, flags); });

  var browseList =
    r &&
    r.contents &&
    r.contents.tvBrowseRenderer &&
    r.contents.tvBrowseRenderer.content &&
    r.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer &&
    r.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content &&
    r.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer;
  if (browseList && browseList.contents) {
    runGuarded("browse", function () {
      browseList.contents = applySigninPromptFilter(browseList.contents, "feedNudgeRenderer", flags);
      if (flags.hideUpdateReminder) browseList.contents = stripUpdateReminderItems(browseList.contents, true);
      if (adsOn) browseList.contents = removeBrowseAdSlots(browseList.contents);
      applySeparateWatchedShelf(browseList.contents, r);
      processShelves(browseList.contents, shelfOptions(flags, adsOn, true, skipBadgeWalk));
      injectContinueWatchingShelf(browseList.contents, r);
    });
  }

  if (r && r.title && r.title.runs) PatchSettings(r);

  if (r && r.contents && r.contents.sectionListRenderer && r.contents.sectionListRenderer.contents) {
    runGuarded("sectionList", function () {
      if (flags.hideUpdateReminder) {
        r.contents.sectionListRenderer.contents = stripUpdateReminderItems(r.contents.sectionListRenderer.contents, true);
      }
      if (adsOn) {
        r.contents.sectionListRenderer.contents = removeBrowseAdSlots(r.contents.sectionListRenderer.contents);
      }
      processShelves(r.contents.sectionListRenderer.contents, shelfOptions(flags, adsOn, true, skipBadgeWalk));
    });
  }

  if (
    r &&
    r.continuationContents &&
    r.continuationContents.sectionListContinuation &&
    r.continuationContents.sectionListContinuation.contents
  ) {
    runGuarded("sectionContinuation", function () {
      var slc = r.continuationContents.sectionListContinuation;
      slc.contents = applySigninPromptFilter(slc.contents, "feedNudgeRenderer", flags);
      if (flags.hideUpdateReminder) {
        slc.contents = stripUpdateReminderItems(slc.contents, true);
      }
      if (adsOn) {
        slc.contents = removeBrowseAdSlots(slc.contents);
      }
      processShelves(slc.contents, shelfOptions(flags, adsOn, true, skipBadgeWalk));
    });
  }

  if (
    r &&
    r.continuationContents &&
    r.continuationContents.horizontalListContinuation &&
    Array.isArray(r.continuationContents.horizontalListContinuation.items)
  ) {
    runGuarded("horizontalContinuation", function () {
      var list = r.continuationContents.horizontalListContinuation;
      var items = list.items;
      if (adsOn || !flags.shorts) {
        var before = items.length;
        items = items.filter(function (item) {
          return !(adsOn && isAdItem(item, skipBadgeWalk)) && !(!flags.shorts && isShortsItem(item));
        });
        var dropped = before - items.length;
        if (dropped) bump("itemRemoved", dropped);
      }
      list.items = decorateItems(items, false);
    });
  }

  if (
    r &&
    r.continuationContents &&
    r.continuationContents.gridContinuation &&
    Array.isArray(r.continuationContents.gridContinuation.items)
  ) {
    runGuarded("gridContinuation", function () {
      var grid = r.continuationContents.gridContinuation;
      var items = grid.items;
      if (adsOn || !flags.shorts) {
        var before = items.length;
        items = items.filter(function (item) {
          return !(adsOn && isAdItem(item, skipBadgeWalk)) && !(!flags.shorts && isShortsItem(item));
        });
        var dropped = before - items.length;
        if (dropped) bump("itemRemoved", dropped);
      }
      grid.items = decorateItems(items, false);
    });
  }

  var secondaryNav =
    r &&
    r.contents &&
    r.contents.tvBrowseRenderer &&
    r.contents.tvBrowseRenderer.content &&
    r.contents.tvBrowseRenderer.content.tvSecondaryNavRenderer &&
    r.contents.tvBrowseRenderer.content.tvSecondaryNavRenderer.sections;
  if (secondaryNav) {
    runGuarded("secondaryNav", function () {
      for (var i = 0; i < secondaryNav.length; i++) {
        var section = secondaryNav[i].tvSecondaryNavSectionRenderer;
        if (!section || !section.tabs) continue;
        if (flags.sortSubscriptions) sortSecondaryNavTabs(section.tabs);
        for (var j = 0; j < section.tabs.length; j++) {
          var tab = section.tabs[j];
          var surface =
            tab &&
            tab.tabRenderer &&
            tab.tabRenderer.content &&
            tab.tabRenderer.content.tvSurfaceContentRenderer &&
            tab.tabRenderer.content.tvSurfaceContentRenderer.content;
          if (surface && surface.sectionListRenderer && surface.sectionListRenderer.contents) {
            surface.sectionListRenderer.contents = applySigninPromptFilter(
              surface.sectionListRenderer.contents,
              "feedNudgeRenderer",
              flags,
            );
            if (flags.hideUpdateReminder) {
              surface.sectionListRenderer.contents = stripUpdateReminderItems(
                surface.sectionListRenderer.contents,
                true,
              );
            }
            if (adsOn) {
              surface.sectionListRenderer.contents = removeBrowseAdSlots(
                surface.sectionListRenderer.contents,
              );
            }
            processShelves(surface.sectionListRenderer.contents, shelfOptions(flags, adsOn, true, skipBadgeWalk));
          }
        }
      }
    });
  }

  var watchNext =
    r &&
    r.contents &&
    r.contents.singleColumnWatchNextResults &&
    r.contents.singleColumnWatchNextResults.pivot &&
    r.contents.singleColumnWatchNextResults.pivot.sectionListRenderer;
  if (watchNext) {
    runGuarded("watchNext", function () {
      watchNext.contents = applySigninPromptFilter(watchNext.contents, "alertWithActionsRenderer", flags);
      if (flags.hideUpdateReminder) watchNext.contents = stripUpdateReminderItems(watchNext.contents, true);
      if (adsOn) watchNext.contents = removeBrowseAdSlots(watchNext.contents);
      processShelves(watchNext.contents, shelfOptions(flags, adsOn, false, skipBadgeWalk));
      injectQueuedVideosShelf(watchNext.contents);
    });
  }

  /*
    Chapters are disabled due to the API removing description data used to generate chapters
    (see commented version in git history)
    */

  runGuarded("sponsorBlock", function () { applySponsorBlockActions(r, flags); });

  // Last step: when the single-pass AST visitor pipeline is not active (e.g.
  // direct filter invocation on large responses), run boundedAdSearch as fallback.
  if (
    adsOn &&
    !singlePassAdVisitorRegistered &&
    typeof text === "string" &&
    text.length >= FALLBACK_MIN_TEXT_LENGTH
  ) {
    runGuarded("fallback", function () {
      var result = boundedAdSearch(r, { player: !playerTrackingHandledByVisitor && flags.blockPlayerTracking });
      if (result.removed) {
        bump("knownPathMiss", result.removed);
        bump("fallbackRemoved", result.removed);
        debugLog("ads", "fallback removed", result.removed, "entries from", result.nodes, "nodes");
      }
    });
  }
  markPayloadCleaned(r);
}

var DIRECT_AD_REMOVE_KEYS = {
  adSlotRenderer: 1,
  adPlacementRenderer: 1,
  adActionInterstitialRenderer: 1,
  tvMastheadRenderer: 1,
  tvMastheadAutoplayVideoRenderer: 1,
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
  promotedSparklesWebRenderer: 1,
  promotedSparklesTextSearchRenderer: 1,
  promotedSparklesTextHomeRenderer: 1,
  inVideoQrCodeRenderer: 1,
  inVideoQrCodeOverlayRenderer: 1,
  singleQuestionSurveyRenderer: 1,
  multiQuestionSurveyRenderer: 1,
  inlineSurveyRenderer: 1,
  surveyTriggerRenderer: 1,
  checkboxSurveyRenderer: 1,
  brandLiftSurveyRenderer: 1,
};

var ADBLOCK_VISITOR_TYPES = [
  "adSlotRenderer",
  "adPlacementRenderer",
  "adActionInterstitialRenderer",
  "tvMastheadRenderer",
  "tvMastheadAutoplayVideoRenderer",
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
  "promotedSparklesWebRenderer",
  "promotedSparklesTextSearchRenderer",
  "promotedSparklesTextHomeRenderer",
  "inVideoQrCodeRenderer",
  "inVideoQrCodeOverlayRenderer",
  "qrCodeRenderer",
  "tileRenderer",
  "lockupViewModel",
  "shelfRenderer",
  "clusterShelfRenderer",
  "clusterShelfViewModel",
  "singleQuestionSurveyRenderer",
  "multiQuestionSurveyRenderer",
  "inlineSurveyRenderer",
  "surveyTriggerRenderer",
  "checkboxSurveyRenderer",
  "brandLiftSurveyRenderer",
  "endscreen",
  "endscreenRenderer",
  "endscreenElementRenderer",
  "playerOverlayEndscreenRenderer",
  "paidContentOverlay",
  "paidContentOverlayRenderer",
  "*",
];

// Single-pass AST visitor for ad slots, banners, QR/survey/end-screen/paid-promo,
// and ad-badged tiles/shelves.
var adblockInitialized = false;
var playerTrackingHandledByVisitor = false;
var singlePassAdVisitorRegistered = false;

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
    singlePassAdVisitorRegistered = true;
    var adPassAdBlock = true;
    var adPassHideEndScreens = false;
    var adPassHidePaidPromo = true;
    var adPassCheckBadges = true;
    var adPassCheckDynamicKeys = true;
    var adPassCheckBanners = true;
    var BANNER_SHELF_TEXT_RE =
      /tvMasthead|promo|Promo|hideLogo|adActionInterstitial|adPlacement|pageTopAd|aboveFeedAd|belowPlayerAd|playerUnderlayAd|sequenceItemInPlayerAd|playerBytesSequenceItemAd|videoInterstitial|merchandiseShelf|productListRenderer|productShelfRenderer|Survey/;
    var EXTRA_SHOPPING_TEXT_RE =
      /featuredProducts|productsOverlay|shoppingOverlay|featuredProductsOverlay|productList|productShelf/;
    var SHOPPING_KEY_FAST_RE =
      /productsInVideo|shoppingOverlay|shoppingShelf|productList|merchandiseShelf|productShelf|qrCode|adInfoRenderer|visitAdvertiserLink|brandInteractionRenderer|shoppingTimely|productOverlay|tvSurfaceQrCode|productSticker|productCard|productItem|productDetails|productOffer|shoppingCard|shoppingCarousel|shoppingPanel|merchandiseCard|featuredProduct|timelyActionRenderer|engagement-panel-shopping|PAproduct_list|SHOPPING|LOCAL_MALL|STOREFRONT|TAG|OFFER|SELL|view products|featured products|tagged products|see products|shop products|shop now|buy now|scan qr|scan to |scan with|scan code|scan the qr|visit advertiser|affiliate|sponsored product|items in this video|Shop/i;
    var SUPER_THANKS_FAST_RE = /SUPER_THANKS|MONEY_HEART|HANDS_HEART|super thanks|thanks/i;
    var ASK_AI_FAST_RE =
      /TRANSPORT_CONTROLS_BUTTON_TYPE_ASK|TRANSPORT_CONTROLS_BUTTON_TYPE_YOUCHAT_BUTTON|"ASK"|"SPARK"|"SPARKLES"|"AI_CHAT"|ask about this video|ask ai|chat_ai|conversation|"Ask"/i;
    var AI_DISCLOSED_FAST_RE =
      /hasAlteredContent|syntheticMedia|alteredContentDisclosure|altered or synthetic content/i;
    registerNodeVisitor(
      ADBLOCK_VISITOR_TYPES,
      function adblockNodeVisitor(node, ctx) {
        var key = ctx && ctx.key;
        if (!key) return;
        if (adPassHideEndScreens && isEndscreenKey(key)) {
          bump("itemRemoved");
          return REMOVE_NODE;
        }
        if (adPassHidePaidPromo && isPaidPromoKey(key)) {
          bump("itemRemoved");
          return REMOVE_NODE;
        }
        if (!adPassAdBlock) return;
        if (DIRECT_AD_REMOVE_KEYS[key] || (adPassCheckDynamicKeys && isDynamicAdOrQrKey(key))) {
          bump(
            key === "tvMastheadRenderer" || key === "tvMastheadAutoplayVideoRenderer"
              ? "bannerRemoved"
              : "itemRemoved",
          );
          return REMOVE_NODE;
        }
        if (key === "qrCodeRenderer" && !isProtectedQrRenderer(node)) {
          bump("itemRemoved");
          return REMOVE_NODE;
        }
        if (adPassCheckBadges) {
          if (key === "tileRenderer") {
            if (isAdItem({ tileRenderer: node })) {
              bump("itemRemoved");
              return REMOVE_NODE;
            }
          } else if (key === "lockupViewModel") {
            if (isAdItem({ lockupViewModel: node })) {
              bump("itemRemoved");
              return REMOVE_NODE;
            }
          }
        }
        if (
          adPassCheckBanners &&
          (key === "shelfRenderer" ||
            key === "clusterShelfRenderer" ||
            key === "clusterShelfViewModel")
        ) {
          var wrapper = {};
          wrapper[key] = node;
          if (isAdShelf(wrapper) || isBannerShelf(wrapper)) {
            bump("shelfRemoved");
            return REMOVE_NODE;
          }
        }
      },
      {
        name: "adblock",
        priority: 10,
        shouldRun: function (_root, meta) {
          adPassAdBlock = !!configRead("enableAdBlock");
          adPassHideEndScreens = !!configRead("enableHideEndScreenCards");
          adPassHidePaidPromo = !configRead("enablePaidPromotionOverlay");
          if (!adPassAdBlock && !adPassHideEndScreens && !adPassHidePaidPromo) return false;
          if (meta && typeof meta.text === "string") {
            var txt = meta.text;
            if (!textMayHaveAds(txt)) return false;
            adPassCheckBadges = textMayHaveAdBadge(txt);
            adPassCheckDynamicKeys =
              txt.indexOf("inVideoQrCode") !== -1 ||
              txt.indexOf("promotedSparkles") !== -1 ||
              txt.indexOf("productsInVideo") !== -1;
            adPassCheckBanners = BANNER_SHELF_TEXT_RE.test(txt);
            return true;
          }
          adPassCheckBadges = true;
          adPassCheckDynamicKeys = true;
          adPassCheckBanners = true;
          return true;
        },
      },
    );

    // Single-pass AST visitor for Super Thanks, "View products" / QR affiliate timelyActions,
    // shopping/QR overlays, "Ask" AI button, and AI-disclosed video pruning (priority 12).
    var commerceHideSuperThanks = false;
    var commerceHideShopping = false;
    var commerceHideAskAi = true;
    var commerceHideAiDisclosed = false;
    var commerceHasExtraProps = false;
    var commerceHasShoppingKeys = false;
    var commerceHasSuperThanks = false;
    var commerceHasAskAi = false;
    var commerceHasAiDisclosed = false;
    registerNodeVisitor(
      SHOPPING_RENDERER_KEYS.concat([
        "tileRenderer",
        "lockupViewModel",
        "videoRenderer",
        "gridVideoRenderer",
        "compactVideoRenderer",
        "*",
      ]),
      function commerceClutterNodeVisitor(node, ctx) {
        if (
          !commerceHasExtraProps &&
          !commerceHasShoppingKeys &&
          !commerceHasSuperThanks &&
          !commerceHasAskAi &&
          !commerceHasAiDisclosed
        ) {
          return;
        }
        var key = ctx && ctx.key;
        if (commerceHasShoppingKeys && key && SHOPPING_RENDERER_KEY_SET[key]) {
          return REMOVE_NODE;
        }
        if (commerceHasExtraProps) {
          if (node.featuredProducts !== undefined && Object.prototype.hasOwnProperty.call(node, "featuredProducts")) delete node.featuredProducts;
          if (node.productsOverlay !== undefined && Object.prototype.hasOwnProperty.call(node, "productsOverlay")) delete node.productsOverlay;
          if (node.shoppingOverlay !== undefined && Object.prototype.hasOwnProperty.call(node, "shoppingOverlay")) delete node.shoppingOverlay;
          if (node.featuredProductsOverlay !== undefined && Object.prototype.hasOwnProperty.call(node, "featuredProductsOverlay")) delete node.featuredProductsOverlay;
          if (node.productList !== undefined && Object.prototype.hasOwnProperty.call(node, "productList")) delete node.productList;
          if (node.productShelf !== undefined && Object.prototype.hasOwnProperty.call(node, "productShelf")) delete node.productShelf;
        }
        if (
          commerceHasAiDisclosed &&
          (key === "tileRenderer" ||
            key === "lockupViewModel" ||
            key === "videoRenderer" ||
            key === "gridVideoRenderer" ||
            key === "compactVideoRenderer") &&
          isAiDisclosedVideo(node)
        ) {
          return REMOVE_NODE;
        }
        if (ctx && Array.isArray(ctx.parent)) {
          // Cheap key-presence guard so leaf array elements (thumbnails, text runs, tracking params)
          // skip all 4 commerce/AI predicate calls.
          var hasButtonKey =
            node.type !== undefined ||
            node.button !== undefined ||
            node.buttonRenderer !== undefined ||
            node.toggleButtonRenderer !== undefined ||
            node.compactLinkRenderer !== undefined ||
            node.buttonViewModel !== undefined;
          if (commerceHasSuperThanks && hasButtonKey && isSuperThanksItem(node)) {
            return REMOVE_NODE;
          }
          if (commerceHasShoppingKeys) {
            if (
              hasButtonKey ||
              node.timelyActionRenderer !== undefined ||
              node.engagementPanelSectionListRenderer !== undefined ||
              node.cardRenderer !== undefined
            ) {
              if (isShoppingItem(node)) return REMOVE_NODE;
            } else if (node.url === undefined && node.text === undefined && node.key === undefined) {
              var hasShoppingKey = false;
              var hasOtherContentKey = false;
              for (var sk in node) {
                if (!Object.prototype.hasOwnProperty.call(node, sk)) continue;
                if (SHOPPING_RENDERER_KEY_SET[sk]) {
                  hasShoppingKey = true;
                } else if (sk !== "trackingParams" && sk !== "clickTrackingParams") {
                  hasOtherContentKey = true;
                  break;
                }
              }
              if (hasShoppingKey && !hasOtherContentKey) return REMOVE_NODE;
            }
          }
          if (
            commerceHasAskAi &&
            (hasButtonKey || node.chipCloudChipRenderer !== undefined) &&
            isAskAiItem(node)
          ) {
            return REMOVE_NODE;
          }
          if (
            commerceHasAiDisclosed &&
            (node.tileRenderer !== undefined ||
              node.lockupViewModel !== undefined ||
              node.lockupMetadataViewModel !== undefined ||
              node.contentMetadataViewModel !== undefined ||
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
          var hideSuperThanks = !configRead("enableSuperThanksButton");
          var hideShopping = configRead("hidePromoShelves") !== false;
          var hideAskAi = configRead("hideAskAiButton") !== false;
          var hideAiDisclosed = !!configRead("hideAiDisclosedVideos");
          commerceHideSuperThanks = hideSuperThanks;
          commerceHideShopping = hideShopping;
          commerceHideAskAi = hideAskAi;
          commerceHideAiDisclosed = hideAiDisclosed;
          if (!hideSuperThanks && !hideShopping && !hideAskAi && !hideAiDisclosed) return false;
          if (meta && typeof meta.text === "string") {
            var txt = meta.text;
            if (!textMayHaveCommerceClutter(txt)) return false;
            commerceHasExtraProps = hideShopping && EXTRA_SHOPPING_TEXT_RE.test(txt);
            commerceHasShoppingKeys = hideShopping && SHOPPING_KEY_FAST_RE.test(txt);
            commerceHasSuperThanks = hideSuperThanks && SUPER_THANKS_FAST_RE.test(txt);
            commerceHasAskAi = hideAskAi && ASK_AI_FAST_RE.test(txt);
            commerceHasAiDisclosed = hideAiDisclosed && AI_DISCLOSED_FAST_RE.test(txt);
            return (
              commerceHasExtraProps ||
              commerceHasShoppingKeys ||
              commerceHasSuperThanks ||
              commerceHasAskAi ||
              commerceHasAiDisclosed
            );
          }
          commerceHasExtraProps = hideShopping;
          commerceHasShoppingKeys = hideShopping;
          commerceHasSuperThanks = hideSuperThanks;
          commerceHasAskAi = hideAskAi;
          commerceHasAiDisclosed = hideAiDisclosed;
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

  // When enableCleanNetworkMachine is active, skip aggressive fetch/XHR and
  // JSON.stringify request mutation hooks on /youtubei/v1/player, relying on
  // clean ytcfg flags + JSON response pruning to avoid bot/attestation triggers.
  var targetWin = typeof window !== "undefined" ? window : null;
  if (!isCleanNetworkMachineEnabled()) {
    installTelemetryHooks(targetWin);
    installPlaybackStringifyFix();
  }
  installResponsePipeline([filterYoutubeResponse, filterGuideItems]);
  installResponseJsonFastPath(targetWin, filterYoutubeResponse);
  hookPendingEarlyBrowse(targetWin, filterYoutubeResponse);
  if (typeof initYouThereActivityKeepalive === "function") initYouThereActivityKeepalive();
  if (typeof initCommentsPanelFix === "function") initCommentsPanelFix(targetWin);
  if (typeof installDomAdFallback === "function") installDomAdFallback();
}

export function hookPendingEarlyBrowse(win, filterFn) {
  var targetWin = win || (typeof window !== "undefined" ? window : null);
  if (
    !targetWin ||
    !targetWin.pendingEarlyBrowse ||
    typeof targetWin.pendingEarlyBrowse.then !== "function" ||
    targetWin.pendingEarlyBrowse.__axotubeEarlyBrowseHooked
  ) {
    return false;
  }
  var runFilter = typeof filterFn === "function" ? filterFn : filterYoutubeResponse;
  var wrapped = targetWin.pendingEarlyBrowse.then(function (data) {
    if (data && typeof data === "object") {
      if (isInnertubePayload(data) && !isPayloadCleaned(data)) {
        runFilter(data, undefined);
      } else if (
        data.response &&
        typeof data.response === "object" &&
        isInnertubePayload(data.response) &&
        !isPayloadCleaned(data.response)
      ) {
        runFilter(data.response, undefined);
      }
    }
    return data;
  });
  try {
    wrapped.__axotubeEarlyBrowseHooked = true;
    targetWin.pendingEarlyBrowse = wrapped;
  } catch (e) {}
  return true;
}
