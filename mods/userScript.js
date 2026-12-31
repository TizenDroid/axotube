/**
 * userScript.js - axotube entry point.
 *
 * Boots all features through the staged FeatureRegistry with zero top-level
 * import side effects:
 *   1. "pre-boot" - bootLoader, userAgentSpoofing, initActivePlatform, lowMemoryMode,
 *                   experimentalResolution, codecPreference
 *   2. "boot"     - performanceMode, core UI, adblock, theme, settings, cast, clock, focusPrefetch
 *   3. "player"   - SponsorBlock, Return YouTube Dislike, pauseOnBlur, autoSubtitles, etc.
 *   4. "idle"     - deferred non-critical features (videoDetailsModal, webConfig,
 *                   standaloneDiagnostics, pictureInPicture, moreSubtitles)
 *
 * Legacy polyfills are loaded by entry.legacy.js (omitted in entry.modern.js).
 */

// Pre-boot critical imports (exact ordering preserved)
import {
  initBootLoader,
  recordBootStart,
  scheduleBootHealthy,
  isSafeModeActive,
  showSafeModeBanner,
} from "./ui/bootLoader.js";
import { initUserAgentSpoofing } from "./features/userAgentSpoofing.js";
import { initActivePlatform, getPlatformCapabilities } from "./platforms/index.js";
import { initLowMemoryMode } from "./features/lowMemoryMode.js";
import { initYoutubeTurbo, destroyYoutubeTurbo } from "./features/youtubeTurbo.js";
import { initExperimentalResolution } from "./features/experimentalResolution.js";
import { initCodecPreference } from "./features/codecPreference.js";

// Core config & FeatureRegistry
import { initConfig, configRead, configChangeEmitter } from "./config.js";
import { initPerformanceMode, shouldAllowFocusPrefetch, shouldAllowIdlePrewarm } from "./shared/performanceMode.js";
import AXOTUBE_VERSION from "./version.js";
import { registerFeature, bootFeatures } from "./core/featureRegistry.js";
import { installRuntimeBridge } from "./core/runtimeBridge.js";
import { getServiceUrl, getProxyUrl } from "./core/runtimeState.js";
import {
  initPreviewTeardownLazy as initPreviewTeardown,
  destroyPreviewTeardownLazy as destroyPreviewTeardown,
  initWatchedVideosDimmerLazy as initWatchedVideosDimmer,
  destroyWatchedVideosDimmerLazy as destroyWatchedVideosDimmer,
  initContinueWatchingShelfLazy as initContinueWatchingShelf,
  destroyContinueWatchingShelfLazy as destroyContinueWatchingShelf,
  initLongPressPanelLazy as initLongPressPanel,
  destroyLongPressPanelLazy as destroyLongPressPanel,
} from "./chunks/browseFeedsLazy.js";
import { scheduleIdlePrewarm } from "./core/chunkLoader.js";

// Boot-stage modules
import { initAdblock } from "./features/adblock.js";
import { initWatchPageRowsHider, destroyWatchPageRowsHider } from "./features/watchPageRowsHider.js";
import { initLibraryTabHider, destroyLibraryTabHider } from "./features/libraryTabHider.js";
import { initBadgedVideoHider, destroyBadgedVideoHider } from "./features/badgedVideoHider.js";
import { initChannelShelfHider, destroyChannelShelfHider } from "./features/channelShelfHider.js";
import { initMusicShelfHider, destroyMusicShelfHider } from "./features/musicShelfHider.js";
import { initPlaylistEndStopper, destroyPlaylistEndStopper } from "./features/playlistEndStopper.js";
import { initQualityBadgeHider, destroyQualityBadgeHider } from "./features/qualityBadgeHider.js";
import { initPlayerButtonHider, destroyPlayerButtonHider } from "./features/playerButtonHider.js";
import { initSpecialPlaylistHider, destroySpecialPlaylistHider } from "./features/specialPlaylistHider.js";
import { initChannelHider, destroyChannelHider } from "./features/channelHider.js";
import { initViewCountHider, destroyViewCountHider } from "./features/viewCountHider.js";
import { initSidebarLayout, destroySidebarLayout } from "./features/sidebarLayout.js";
import { initHomeReload, destroyHomeReload } from "./features/homeReload.js";
import {
  initCustomUILazy as initCustomUI,
  initHqThumbnailsFocusObserverLazy as initHqThumbnailsFocusObserver,
  initDisableWhosWatchingLazy as initDisableWhosWatching,
  initPanelShrinkLazy as initPanelShrink,
  initFocusPrefetchLazy as initFocusPrefetch,
  destroyFocusPrefetchLazy as destroyFocusPrefetch,
  initContinuationPrefetchLazy as initContinuationPrefetch,
  initFeatureTweaksLazy as initFeatureTweaks,
  initEnableFeaturesLazy as initEnableFeatures,
} from "./chunks/browseUiLazy.js";
import { initUI, destroyUI } from "./ui/ui.js";
import { initSpeedUI } from "./ui/speedUI.js";
import { initTheme } from "./ui/theme.js";
import "./chunks/settingsLazy.js";
import { initCastReceiver } from "./features/castReceiver.js";
import { initSubscriptionFilter, destroySubscriptionFilter } from "./features/subscriptionFilter.js";
import {
  initWebConfigLazy as initWebConfig,
  initStandaloneDiagnosticsLazy as initStandaloneDiagnostics,
  destroyStandaloneDiagnosticsLazy as destroyStandaloneDiagnostics,
  initPauseOnBlurLazy as initPauseOnBlur,
  destroyPauseOnBlurLazy as destroyPauseOnBlur,
  initPictureInPictureLazy as initPictureInPicture,
  initUpdaterLazy as initUpdater,
  initCastDiscoveryLazy as initCastDiscovery,
} from "./chunks/idleServicesLazy.js";
import {
  initQwertyKeyboardLazy,
  destroyQwertyKeyboardLazy,
  initOriginalTitlesLazy,
  destroyOriginalTitlesLazy,
  initClockLazy,
  destroyClockLazy,
  initNumberKeyShortcutsLazy,
  destroyNumberKeyShortcutsLazy,
  initFidelityModeLazy,
  destroyFidelityModeLazy,
} from "./chunks/browseExtrasLazy.js";
import { initSessionStability, destroySessionStability } from "./features/sessionStability.js";

// Player-stage modules
import {
  initSponsorBlockLazy,
  destroySponsorBlockLazy,
  initReturnDislikeLazy,
  destroyReturnDislikeLazy,
  initRemainingTimeLazy,
  destroyRemainingTimeLazy,
  initLiveTweaksLazy,
  destroyLiveTweaksLazy,
  initCinemaZoomLazy,
  destroyCinemaZoomLazy,
  initVideoLoopLazy,
  destroyVideoLoopLazy,
  initExactUploadDateLazy,
  destroyExactUploadDateLazy,
  initChapterStripLazy,
  destroyChapterStripLazy,
  initSponsorBlockSubmitterLazy,
  destroySponsorBlockSubmitterLazy,
  initCleanWatchOverlayLazy,
  destroyCleanWatchOverlayLazy,
  initDetachedMediaGuardLazy,
  destroyDetachedMediaGuardLazy,
} from "./chunks/watchLazy.js";
import {
  initMostReplayedHeatmapLazy,
  destroyMostReplayedHeatmapLazy,
  initCreatorHeartsLazy,
  destroyCreatorHeartsLazy,
} from "./chunks/watchExtrasLazy.js";
import {
  initScrollBoostLazy,
  destroyScrollBoostLazy,
  initExitLifecycleLazy,
  destroyExitLifecycleLazy,
  initVoiceCapabilityLazy,
  destroyVoiceCapabilityLazy,
  initCdnResilienceLazy,
  destroyCdnResilienceLazy,
} from "./chunks/tvEnhancementsLazy.js";
import {
  initNoTranslationLazy,
  destroyNoTranslationLazy,
} from "./chunks/noTranslationLazy.js";
import { initDesktopLiveChatLazy, destroyDesktopLiveChatLazy } from "./chunks/liveChatLazy.js";
import {
  initGifCommentsLazy,
  destroyGifCommentsLazy,
} from "./chunks/gifCommentsLazy.js";
import {
  initOnePressModeLazy,
  destroyOnePressModeLazy,
  initPlaybackRecoveryLazy,
  initAutoSubtitlesLazy,
  destroyAutoSubtitlesLazy,
  initCaptionStylePersistenceLazy,
  destroyCaptionStylePersistenceLazy,
  initAutoFrameRateLazy,
  destroyAutoFrameRateLazy,
  initPlaybackTweaksLazy,
  destroyPlaybackTweaksLazy,
} from "./chunks/watchPlaybackLazy.js";
import { initNavigationLog, destroyNavigationLog, initPlaybackLog, destroyPlaybackLog } from "./features/youtubeLog.js";
import { debugLogsOn } from "./shared/debugLog.js";
import { initPreferredVideoQuality, seedYtPlayerQuality } from "./features/preferredVideoQuality.js";
import { initVideoQueuing } from "./features/videoQueuing.js";
import { initAudioModeLazy, destroyAudioModeLazy, initSleepTimerLazy, destroySleepTimerLazy } from "./chunks/audioModeLazy.js";
import { initWebosNoReloadSpeedLazy, destroyWebosNoReloadSpeedLazy } from "./chunks/platformWebosLazy.js";

// Idle-stage modules
import { initSyslogRelay, destroySyslogRelay } from "./features/syslogRelay.js";
import { initMoreSubtitlesLazy, destroyMoreSubtitlesLazy } from "./chunks/subtitlesLazy.js";
import { destroyShareQrModal } from "./chunks/modalsLazy.js";
import { initAndroidTvUpgradesLazy, destroyAndroidTvUpgradesLazy } from "./chunks/platformAndroidLazy.js";

// 0. Initialize config, runtime bridge, and boot loader before feature registration
initConfig();
installRuntimeBridge();
initBootLoader();
recordBootStart();
var safeModeActive = isSafeModeActive();

// 1. Pre-boot stage
registerFeature({ id: "bootLoader", stage: "pre-boot", safeModeEssential: true, init: initBootLoader });
registerFeature({ id: "userAgentSpoofing", stage: "pre-boot", init: initUserAgentSpoofing });
registerFeature({
  id: "initActivePlatform",
  stage: "pre-boot",
  safeModeEssential: true,
  init: function () {
    initActivePlatform();
  },
});
registerFeature({ id: "lowMemoryMode", stage: "pre-boot", init: initLowMemoryMode });
registerFeature({ id: "youtubeTurbo", stage: "pre-boot", init: function () { initYoutubeTurbo(); }, destroy: function () { destroyYoutubeTurbo(); } });
registerFeature({
  id: "experimentalResolution",
  stage: "pre-boot",
  init: initExperimentalResolution
});
registerFeature({
  id: "codecPreference",
  stage: "pre-boot",
  init: initCodecPreference
});
registerFeature({
  id: "preStreamQualitySeed",
  stage: "pre-boot",
  init: function () {
    seedYtPlayerQuality();
  }
});
registerFeature({
  id: "scrollBoost",
  stage: "pre-boot",
  init: initScrollBoostLazy,
  destroy: destroyScrollBoostLazy
});
registerFeature({
  id: "voiceCapability",
  stage: "pre-boot",
  init: initVoiceCapabilityLazy,
  destroy: destroyVoiceCapabilityLazy
});

// 2. Boot stage (strictly first-paint & core runtime only)
registerFeature({
  id: "performanceMode",
  stage: "boot",
  safeModeEssential: true,
  init: initPerformanceMode
});
registerFeature({ id: "adblock", stage: "boot", init: initAdblock });
registerFeature({ id: "watchPageRowsHider", stage: "boot", init: initWatchPageRowsHider, destroy: destroyWatchPageRowsHider });
registerFeature({ id: "libraryTabHider", stage: "boot", init: initLibraryTabHider, destroy: destroyLibraryTabHider });
registerFeature({ id: "badgedVideoHider", stage: "boot", init: initBadgedVideoHider, destroy: destroyBadgedVideoHider });
registerFeature({ id: "channelShelfHider", stage: "boot", init: initChannelShelfHider, destroy: destroyChannelShelfHider });
registerFeature({ id: "musicShelfHider", stage: "boot", init: initMusicShelfHider, destroy: destroyMusicShelfHider });
registerFeature({ id: "qualityBadgeHider", stage: "boot", init: initQualityBadgeHider, destroy: destroyQualityBadgeHider });
registerFeature({ id: "playerButtonHider", stage: "boot", init: initPlayerButtonHider, destroy: destroyPlayerButtonHider });
registerFeature({ id: "specialPlaylistHider", stage: "boot", init: initSpecialPlaylistHider, destroy: destroySpecialPlaylistHider });
registerFeature({ id: "channelHider", stage: "boot", init: initChannelHider, destroy: destroyChannelHider });
registerFeature({ id: "viewCountHider", stage: "boot", init: initViewCountHider, destroy: destroyViewCountHider });
registerFeature({ id: "sidebarLayout", stage: "boot", init: initSidebarLayout, destroy: destroySidebarLayout });
registerFeature({ id: "homeReload", stage: "boot", init: initHomeReload, destroy: destroyHomeReload });
registerFeature({
  id: "playlistEndStopper",
  stage: "boot",
  enabledWhen: "enableStopAtPlaylistEnd",
  init: initPlaylistEndStopper,
  destroy: destroyPlaylistEndStopper,
});
registerFeature({ id: "subscriptionFilter", stage: "boot", init: initSubscriptionFilter, destroy: destroySubscriptionFilter });
registerFeature({ id: "featureTweaks", stage: "boot", init: initFeatureTweaks });
registerFeature({ id: "ui", stage: "boot", init: initUI, destroy: destroyUI });
registerFeature({ id: "theme", stage: "boot", init: initTheme });
registerFeature({ id: "settings", stage: "boot", safeModeEssential: true, init: function () {} });

// 2b. Deferred non-first-paint features (idle stage: requestIdleCallback / setTimeout 150ms)
registerFeature({
  id: "syslogRelay",
  stage: "idle",
  enabledWhen: "syslogEnabled",
  requiresCapability: "hasControlServer",
  init: initSyslogRelay,
  destroy: destroySyslogRelay,
});
registerFeature({ id: "watchedVideosDimmer", stage: "boot", init: initWatchedVideosDimmer, destroy: destroyWatchedVideosDimmer });
registerFeature({
  id: "hqThumbnailsFocusObserver",
  stage: "boot",
  init: initHqThumbnailsFocusObserver
});
registerFeature({ id: "continuationPrefetch", stage: "boot", init: initContinuationPrefetch });
registerFeature({
  id: "focusPrefetch",
  stage: "idle",
  enabledWhen: function () {
    return shouldAllowFocusPrefetch();
  },
  init: initFocusPrefetch,
  destroy: destroyFocusPrefetch,
});
registerFeature({ id: "speedUI", stage: "boot", init: initSpeedUI });
registerFeature({
  id: "disableWhosWatching",
  stage: "idle",
  init: initDisableWhosWatching
});
registerFeature({
  id: "updater",
  stage: "idle",
  requiresCapability: "hasNativeUpdater",
  safeModeEssential: true,
  init: initUpdater
});
registerFeature({ id: "enableFeatures", stage: "idle", init: initEnableFeatures });
registerFeature({ id: "castReceiver", stage: "idle", init: initCastReceiver });
registerFeature({ id: "castDiscovery", stage: "idle", init: initCastDiscovery });
registerFeature({
  id: "clock",
  stage: "idle",
  enabledWhen: function (ctx) {
    return ctx.configRead("clockMode") !== "off";
  },
  init: initClockLazy,
  destroy: destroyClockLazy,
});
registerFeature({ id: "panelShrink", stage: "boot", init: initPanelShrink });
registerFeature({ id: "customUI", stage: "boot", init: initCustomUI });
registerFeature({
  id: "numberKeyShortcuts",
  stage: "idle",
  enabledWhen: function (ctx) {
    var m = ctx.configRead("numberKeyMode");
    return m === "navigation" || m === "seekPercent";
  },
  init: initNumberKeyShortcutsLazy,
  destroy: destroyNumberKeyShortcutsLazy,
});
registerFeature({
  id: "sessionStability",
  stage: "idle",
  enabledWhen: "enableSessionMemoryGuard",
  init: initSessionStability,
  destroy: destroySessionStability,
});
registerFeature({
  id: "qwertyKeyboard",
  stage: "idle",
  enabledWhen: function (ctx) {
    return !!(ctx.configRead("enableQwertyKeyboard") || ctx.configRead("enableSystemKeyboard"));
  },
  init: initQwertyKeyboardLazy,
  destroy: destroyQwertyKeyboardLazy,
});
registerFeature({
  id: "continueWatchingShelf",
  stage: "boot",
  enabledWhen: "enableContinueWatchingShelf",
  init: initContinueWatchingShelf,
  destroy: destroyContinueWatchingShelf,
});
registerFeature({
  id: "fidelityMode",
  stage: "idle",
  enabledWhen: "enableFidelityMode",
  init: initFidelityModeLazy,
  destroy: destroyFidelityModeLazy,
});
registerFeature({
  id: "originalTitles",
  stage: "idle",
  enabledWhen: "enableNoTranslationTitles",
  init: initOriginalTitlesLazy,
  destroy: destroyOriginalTitlesLazy,
});
registerFeature({
  id: "previewTeardown",
  stage: "boot",
  init: initPreviewTeardown,
  destroy: destroyPreviewTeardown,
});
registerFeature({
  id: "longPressPanel",
  stage: "boot",
  enabledWhen: "enableLongPress",
  init: initLongPressPanel,
  destroy: destroyLongPressPanel,
});
registerFeature({
  id: "exitLifecycle",
  stage: "boot",
  init: initExitLifecycleLazy,
  destroy: destroyExitLifecycleLazy,
});
registerFeature({
  id: "cleanWatchOverlay",
  stage: "idle",
  enabledWhen: "enableCleanWatchOverlay",
  init: initCleanWatchOverlayLazy,
  destroy: destroyCleanWatchOverlayLazy,
});
registerFeature({
  id: "detachedMediaGuard",
  stage: "boot",
  init: initDetachedMediaGuardLazy,
  destroy: destroyDetachedMediaGuardLazy,
});
registerFeature({
  id: "cdnResilience",
  stage: "boot",
  enabledWhen: "enableCdnResilience",
  init: initCdnResilienceLazy,
  destroy: destroyCdnResilienceLazy,
});

// 3. Player stage
registerFeature({
  id: "sponsorblock",
  stage: "player",
  enabledWhen: "enableSponsorBlock",
  init: initSponsorBlockLazy,
  destroy: destroySponsorBlockLazy,
});
registerFeature({
  id: "returnDislike",
  stage: "player",
  enabledWhen: "enableReturnDislike",
  init: initReturnDislikeLazy,
  destroy: destroyReturnDislikeLazy,
});
registerFeature({
  id: "remainingTime",
  stage: "player",
  init: initRemainingTimeLazy,
  destroy: destroyRemainingTimeLazy,
});
registerFeature({
  id: "pauseOnBlur",
  stage: "player",
  init: initPauseOnBlur,
  destroy: destroyPauseOnBlur,
});
registerFeature({
  id: "onePressMode",
  stage: "player",
  enabledWhen: "enableOnePressMode",
  init: initOnePressModeLazy,
  destroy: destroyOnePressModeLazy,
});
registerFeature({
  id: "autoSubtitles",
  stage: "player",
  enabledWhen: "enableAutoSubtitles",
  init: initAutoSubtitlesLazy,
  destroy: destroyAutoSubtitlesLazy,
});
registerFeature({
  id: "captionStylePersistence",
  stage: "player",
  enabledWhen: "enableCaptionStylePersistence",
  init: initCaptionStylePersistenceLazy,
  destroy: destroyCaptionStylePersistenceLazy,
});
registerFeature({ id: "playbackRecovery", stage: "player", init: initPlaybackRecoveryLazy });
registerFeature({
  id: "navigationLog",
  stage: "player",
  enabledWhen: function () {
    return debugLogsOn("navigation");
  },
  init: initNavigationLog,
  destroy: destroyNavigationLog,
});
registerFeature({
  id: "playbackLog",
  stage: "player",
  enabledWhen: function () {
    return debugLogsOn("playback");
  },
  init: initPlaybackLog,
  destroy: destroyPlaybackLog,
});
registerFeature({
  id: "preferredVideoQuality",
  stage: "player",
  init: initPreferredVideoQuality
});
registerFeature({ id: "videoQueuing", stage: "player", init: initVideoQueuing });
registerFeature({
  id: "autoFrameRate",
  stage: "player",
  enabledWhen: function (ctx) {
    if (ctx && ctx.capabilities && ctx.capabilities.supportsFrameRateSwitch) return true;
    if (
      typeof window !== "undefined" &&
      window &&
      window.h5vcc &&
      window.h5vcc.tizentube &&
      typeof window.h5vcc.tizentube.SetFrameRate === "function"
    ) {
      return true;
    }
    return false;
  },
  init: initAutoFrameRateLazy,
  destroy: destroyAutoFrameRateLazy,
});
registerFeature({
  id: "audioMode",
  stage: "player",
  enabledWhen: "enableAudioOnlyMode",
  init: initAudioModeLazy,
  destroy: destroyAudioModeLazy,
});
registerFeature({
  id: "liveTweaks",
  stage: "player",
  enabledWhen: function (ctx) {
    return !!(
      ctx.configRead("enableCompactLiveChat") ||
      ctx.configRead("hideLiveSuperChats") ||
      ctx.configRead("hideLivePolls") ||
      ctx.configRead("enableLiveEdgeAutoSnap")
    );
  },
  init: initLiveTweaksLazy,
  destroy: destroyLiveTweaksLazy,
});
registerFeature({
  id: "desktopLiveChat",
  stage: "player",
  enabledWhen: "enableDesktopLiveChat",
  init: initDesktopLiveChatLazy,
  destroy: destroyDesktopLiveChatLazy,
});
registerFeature({
  id: "gifComments",
  stage: "player",
  enabledWhen: "enableGifComments",
  init: initGifCommentsLazy,
  destroy: destroyGifCommentsLazy,
});
registerFeature({
  id: "cinemaZoom",
  stage: "player",
  init: initCinemaZoomLazy,
  destroy: destroyCinemaZoomLazy,
});
registerFeature({
  id: "videoLoop",
  stage: "player",
  init: initVideoLoopLazy,
  destroy: destroyVideoLoopLazy,
});
registerFeature({
  id: "playbackTweaks",
  stage: "player",
  enabledWhen: function (ctx) {
    return !!(ctx.configRead("enableStartFromZero") || ctx.configRead("enableGoHomeOnVideoEnd"));
  },
  init: initPlaybackTweaksLazy,
  destroy: destroyPlaybackTweaksLazy,
});
registerFeature({
  id: "noTranslation",
  stage: "player",
  enabledWhen: function (ctx) {
    return !!(ctx.configRead("enableNoTranslationAudio") || ctx.configRead("enableNoTranslationTitles"));
  },
  init: initNoTranslationLazy,
  destroy: destroyNoTranslationLazy,
});
registerFeature({
  id: "exactUploadDate",
  stage: "player",
  enabledWhen: "enableExactUploadDate",
  init: initExactUploadDateLazy,
  destroy: destroyExactUploadDateLazy,
});
registerFeature({
  id: "chapterStrip",
  stage: "player",
  enabledWhen: "enableChapterStrip",
  init: initChapterStripLazy,
  destroy: destroyChapterStripLazy,
});
registerFeature({
  id: "sponsorBlockSubmitter",
  stage: "player",
  enabledWhen: function (ctx) {
    return !!(ctx.configRead("enableSponsorBlock") && ctx.configRead("enableSponsorBlockSubmit"));
  },
  init: initSponsorBlockSubmitterLazy,
  destroy: destroySponsorBlockSubmitterLazy,
});
registerFeature({
  id: "sleepTimer",
  stage: "player",
  init: initSleepTimerLazy,
  destroy: destroySleepTimerLazy,
});
registerFeature({
  id: "mostReplayedHeatmap",
  stage: "player",
  enabledWhen: function (ctx) {
    return !!(
      ctx.configRead("enableMostReplayedHeatmap") ||
      ctx.configRead("enableJumpToPeak") ||
      ctx.configRead("hidePremiumJumpAheadPrompt")
    );
  },
  init: initMostReplayedHeatmapLazy,
  destroy: destroyMostReplayedHeatmapLazy,
});
registerFeature({
  id: "webosNoReloadSpeed",
  stage: "player",
  enabledWhen: "enableWebosNoReloadSpeed",
  init: initWebosNoReloadSpeedLazy,
  destroy: destroyWebosNoReloadSpeedLazy,
});
registerFeature({
  id: "creatorHearts",
  stage: "player",
  enabledWhen: "enableCreatorHearts",
  init: initCreatorHeartsLazy,
  destroy: destroyCreatorHeartsLazy,
});

// 4. Idle stage (deferred via requestIdleCallback / setTimeout 150ms)
registerFeature({ id: "videoDetailsModal", stage: "idle", init: function () {} });
registerFeature({
  id: "webConfig",
  stage: "idle",
  requiresCapability: "hasControlServer",
  safeModeEssential: true,
  init: initWebConfig
});
registerFeature({
  id: "standaloneDiagnostics",
  stage: "idle",
  requiresCapability: "hasLocalProxy",
  safeModeEssential: true,
  init: initStandaloneDiagnostics,
  destroy: destroyStandaloneDiagnostics,
});
registerFeature({
  id: "pictureInPicture",
  stage: "idle",
  init: initPictureInPicture
});
registerFeature({ id: "moreSubtitles", stage: "idle", init: initMoreSubtitlesLazy, destroy: destroyMoreSubtitlesLazy });
registerFeature({ id: "shareQrModal", stage: "idle", init: function () {}, destroy: destroyShareQrModal });
registerFeature({
  id: "androidTvUpgrades",
  stage: "idle",
  init: initAndroidTvUpgradesLazy,
  destroy: destroyAndroidTvUpgradesLazy,
});

function resolveModsPingUrl(win) {
  var base = null;
  try {
    if (typeof getServiceUrl === "function") base = getServiceUrl(win);
  } catch (e) {}
  if (!base) {
    try {
      if (typeof getProxyUrl === "function") base = getProxyUrl(win);
    } catch (e2) {}
  }
  if (base) return String(base).replace(/\/+$/, "") + "/api/mods-ping";
  return "/api/mods-ping";
}

function markModsLoadedAndPing(win) {
  var w = win || (typeof window !== "undefined" ? window : null);
  var ts = Date.now ? Date.now() : new Date().getTime();
  var payload = {
    ready: true,
    version: typeof AXOTUBE_VERSION === "string" ? AXOTUBE_VERSION : "unknown",
    ts: ts,
  };
  if (w) {
    try {
      w.__AXOTUBE_MODS_LOADED__ = payload;
    } catch (e) {}
  }
  var url = resolveModsPingUrl(w);
  var body = "";
  try {
    body = JSON.stringify(payload);
  } catch (e2) {
    body = '{"ready":true}';
  }
  try {
    var fetchFn = (w && typeof w.fetch === "function" && w.fetch) || (typeof fetch === "function" && fetch) || null;
    if (fetchFn) {
      var p = fetchFn(url, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: body,
      });
      if (p && typeof p.catch === "function") p.catch(function () {});
      return;
    }
  } catch (e3) {}
  try {
    var XhrCtor = (w && w.XMLHttpRequest) || (typeof XMLHttpRequest !== "undefined" ? XMLHttpRequest : null);
    if (XhrCtor) {
      var xhr = new XhrCtor();
      xhr.open("POST", url, true);
      if (typeof xhr.setRequestHeader === "function") {
        xhr.setRequestHeader("Content-Type", "application/json");
      }
      xhr.onerror = function () {};
      xhr.ontimeout = function () {};
      xhr.send(body);
    }
  } catch (e4) {}
}

// Boot all stages
bootFeatures({
  capabilities: getPlatformCapabilities(),
  configRead: configRead,
  configChangeEmitter: configChangeEmitter,
  safeMode: safeModeActive,
});

markModsLoadedAndPing(typeof window !== "undefined" ? window : null);

scheduleBootHealthy();
if (!safeModeActive && shouldAllowIdlePrewarm()) {
  scheduleIdlePrewarm(["browse-feeds", "browse-ui", "watch", "watch-playback"], 6000);
}

if (safeModeActive) {
  if (typeof document !== "undefined" && document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      showSafeModeBanner();
    });
  } else {
    showSafeModeBanner();
  }
}
