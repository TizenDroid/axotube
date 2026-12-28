// Silent feature-flag tweaks. Writes live-used tectonicConfig feature switch
// values so YouTube TV behaves the way axotube wants, without exposing a
// settings entry for each one. Everything here is a no-op when the config
// object hasn't materialised yet (the module retries a few times).
//
// Read live via window.tectonicConfig.featureSwitches (see main.js _.D()). We:
//   1. Make sure disallowUnifiedFlagAccess is false (protected/Nka flags like
//      abortPendingPageRequests would otherwise throw when read).
//   2. Enable Premium HBR playback quality support.
//   3. Abort stale in-flight navigation requests when leaving a page.
//   4. Suppress premium-lite upsells / premium page deeplinks.
//   5. Disable ad/telemetry/reporting switches that this build reads.
//   6. Flip commonly-consumed UX switches (captions persistence, one-click
//      seek, grid watch next, ...) that other chunks likely read.
import { configChangeEmitter, configRead } from "../config.js";

import { scheduleTimeout } from "../shared/scheduler.js";
const tweaks = {
  enablePremiumHbrSupport: true,
  abortPendingPageRequests: true,
  enableWebGlobalConfigHotConfig: false,

  // Premium-lite upsells / deeplink surfaced to free users' UI.
  enablePremiumLiteUpsellLr: false,
  enablePremiumPageDeeplink: false,
  premiumLiteUpsellMaxTimesSeen: Number.MAX_SAFE_INTEGER,
  premiumLiteUpsellSeenRecentlyDays: 9999,
  premiumLiteUpsellSerializedParams: "",

  // Ad + telemetry/logging switches this bundle reads via featureSwitches.
  // Kept silent: these exist as either w-map/d-map entries here or are likely
  // read inside other chunks (player/watch/search) that ship separately.
  enableIfaReporting: false,
  enableIfaEncryption: false,
  enableAdsClientLogging: false,
  enableNetworkMonitoringUnified: false,
  enableHiddenVisibilityLogging: false,
  enableCobaltMetrics: false,
  enableCobaltRequestHistograms: false,
  enableCobaltHttpCache: false,
  enableCobaltHttpCacheLogging: false,
  reportAuthCredentialIntervalSeconds: 0,

  // Additional live-TV YouTube telemetry, logging, and list/nav overhead flags.
  enableListLatencyMeasurements: false,
  lrLoggingAvoidBlockingDuringNavigation: true,
  disableLifecycleLogging: true,
  disableMdxFlowLogging: true,
  enableIpValidationGelEvents: false,
  enableMdxShortsReporting: false,
  enableReportCastMisattribution: false,
  enableShortsReportingForPlaybackStart: false,
  enableUserFeedbackLogging: false,
  enableKabukiReminderForAudioLogging: false,
  interactionLatencyLogPct: 0,
  deviceSnapshotLoggingIntervalMs: 0,
  enablePageServiceCache: true,
  leftNavDebounceAll: true,
  enableMemoryTotalKbytesLogging: false,
  enablePreloadMainCssCleanup: true,
  enableKeyPressLogging: false,
  enableSignInStreamzLogging: false,
  enableCleanExitLogging: false,
  enableCobaltHangReporting: false,
  enableVisibilityLoggingForPartiallyVisibleItems: false,
  enableWatchdogPingMonitoring: false,
  enablePeriodicDeviceSnapshots: false,
  enableAdPlayerActionsContainer: false,
  enableNetworkCollectorForThumbnailLoading: false,
  enableAttentionLogging: false,
  enableAttentionLoggingExportToGel: false,
  enableGelSliLogging: false,
  logPlayerInSqueezeback: false,
  preloadWatchPageFromPreviewDelayMs: 4000,

  // Plausible-other-chunk flags. main.js never reads these directly (map +
  // defaults snapshot only, hence "dead" inside this single bundle), but the
  // player/watch/search/settings chunks shipped separately likely consume
  // them via the same _.D() mechanism. Cheap to set, harmless if unread.
  oneClickSeek: "on",
  enableSkipPreviousButton5sThreshold: true,
  enableCaptionsPersistence: true,
  enableKabukiCaptionPersistence: true,
  enableGridWatchNext: true,
  enableNavLoadOnRightArrow: true,
  enableRenderSingleSearchBar: true,
  lazyLoadingAlgorithm: 0,
  enableNewAudioSettingsMenu: true,
  enableDirectEntryToShortsClient: true,
  enableYtlrKeyboardForSearch: true,
  enablePostPlayMode: true,
  enablePaidTosViewer: true,
  useReduxForPlayerStyles: true,
};

function buildTweaks() {
  var out = {};
  var keys = Object.keys(tweaks);
  for (var i = 0; i < keys.length; i++) {
    out[keys[i]] = tweaks[keys[i]];
  }
  if (typeof configRead === "function") {
    var hbr = configRead("enablePremiumHbrSupport");
    if (typeof hbr === "boolean") out.enablePremiumHbrSupport = hbr;
    var abortNav = configRead("abortPendingPageRequests");
    if (typeof abortNav === "boolean") out.abortPendingPageRequests = abortNav;
    var gridWn = configRead("enableGridWatchNext");
    if (typeof gridWn === "boolean") out.enableGridWatchNext = gridWn;
  }
  return out;
}

function apply() {
  try {
    if (
      typeof window === "undefined" ||
      !window.tectonicConfig ||
      typeof window.tectonicConfig.featureSwitches !== "object"
    ) {
      return false;
    }

    window.tectonicConfig.disallowUnifiedFlagAccess = false;
    Object.assign(window.tectonicConfig.featureSwitches, buildTweaks());
    return true;
  } catch (err) {
    return false;
  }
}

// Fire once config exists, retrying in case the config loads late. The first
// apply is enough; afterwards the values stay (hot re-merge is disabled by
// enableWebGlobalConfigHotConfig=false which we also enforce here).
const RETRY_ATTEMPTS = 50;
const RETRY_DELAY_MS = 200;
let retries = 0;

let tweakTimer = null;
let tweakConfigListener = null;
let tweakInitialized = false;

function tryApply() {
  if (apply()) return;
  retries += 1;
  if (retries >= RETRY_ATTEMPTS) return;
  tweakTimer = scheduleTimeout(tryApply, RETRY_DELAY_MS);
}

export function initFeatureTweaks() {
  if (tweakInitialized) return;
  tweakInitialized = true;
  retries = 0;
  tryApply();
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    tweakConfigListener = () => {
      apply();
    };
    configChangeEmitter.addEventListener("configChange", tweakConfigListener);
  }
}

export function destroyFeatureTweaks() {
  tweakInitialized = false;
  if (tweakTimer) {
    if (typeof tweakTimer === "function") tweakTimer();
    tweakTimer = null;
  }
  if (tweakConfigListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", tweakConfigListener);
    tweakConfigListener = null;
  }
}
