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
import { initPreviewTeardown, destroyPreviewTeardown } from "./features/videoPreviews.js";
import { scheduleIdlePrewarm } from "./core/chunkLoader.js";

// Boot-stage modules
import { initAdblock } from "./features/adblock.js";
import { initWatchedVideosDimmer, destroyWatchedVideosDimmer } from "./features/hideWatchedVideos.js";
import { initFeatureTweaks } from "./features/featureTweaks.js";
import { initHqThumbnailsFocusObserver } from "./features/hqThumbnailsFocusObserver.js";
import { initContinuationPrefetch } from "./features/continuationPrefetch.js";
import { initFocusPrefetch, destroyFocusPrefetch } from "./features/focusPrefetch.js";
import { initUI, destroyUI } from "./ui/ui.js";
import { initSpeedUI } from "./ui/speedUI.js";
import { initTheme } from "./ui/theme.js";
import "./chunks/settingsLazy.js";
import { initDisableWhosWatching } from "./ui/disableWhosWatching.js";
import { initUpdater } from "./features/updater.js";
import { initEnableFeatures } from "./features/enableFeatures.js";
import { initCastReceiver } from "./features/castReceiver.js";
import { initCastDiscovery } from "./features/castDiscovery.js";
import { initClock, destroyClock } from "./features/clock.js";
import { initNumberKeyShortcuts, destroyNumberKeyShortcuts } from "./features/numberKeyShortcuts.js";
import { initPanelShrink } from "./features/panelShrink.js";
import { initCustomUI } from "./ui/customUI.js";
import { initQwertyKeyboard, destroyQwertyKeyboard } from "./features/qwertyKeyboard.js";
import { initContinueWatchingShelf, destroyContinueWatchingShelf } from "./features/continueWatchingShelf.js";
import { initFidelityMode, destroyFidelityMode } from "./features/fidelityMode.js";
import { initSessionStability, destroySessionStability } from "./features/sessionStability.js";
import { initOriginalTitles, destroyOriginalTitles } from "./features/originalTitles.js";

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
import { initPauseOnBlur, destroyPauseOnBlur } from "./features/pauseOnBlur.js";
import { initOnePressMode, destroyOnePressMode } from "./features/onePressMode.js";
import { initAutoSubtitles, destroyAutoSubtitles } from "./features/autoSubtitles.js";
import { initCaptionStylePersistence, destroyCaptionStylePersistence } from "./features/captionStylePersistence.js";
import { initPlaybackRecovery } from "./features/playbackRecovery.js";
import { initPreferredVideoQuality, seedYtPlayerQuality } from "./features/preferredVideoQuality.js";
import { initVideoQueuing } from "./features/videoQueuing.js";
import { initAutoFrameRate, destroyAutoFrameRate } from "./features/autoFrameRate.js";
import { initAudioModeLazy, destroyAudioModeLazy, initSleepTimerLazy, destroySleepTimerLazy } from "./chunks/audioModeLazy.js";
import { initPlaybackTweaks, destroyPlaybackTweaks } from "./features/playbackTweaks.js";
import { initWebosNoReloadSpeed, destroyWebosNoReloadSpeed } from "./features/webosNoReloadSpeed.js";

// Idle-stage modules
import { initWebConfig } from "./features/webConfig.js";
import { initStandaloneDiagnostics, destroyStandaloneDiagnostics } from "./features/standaloneDiagnostics.js";
import { initPictureInPicture } from "./features/pictureInPicture.js";
import { initMoreSubtitlesLazy, destroyMoreSubtitlesLazy } from "./chunks/subtitlesLazy.js";
import { destroyShareQrModal } from "./chunks/modalsLazy.js";
import { initAndroidTvUpgrades, destroyAndroidTvUpgrades } from "./features/androidTvUpgrades.js";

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
  enabledWhen: "enableVoiceCapabilityFix",
  init: initVoiceCapabilityLazy,
  destroy: destroyVoiceCapabilityLazy
});

// 2. Boot stage
registerFeature({
  id: "performanceMode",
  stage: "boot",
  safeModeEssential: true,
  init: initPerformanceMode
});
registerFeature({ id: "adblock", stage: "boot", init: initAdblock });
registerFeature({ id: "watchedVideosDimmer", stage: "boot", init: initWatchedVideosDimmer, destroy: destroyWatchedVideosDimmer });
registerFeature({ id: "featureTweaks", stage: "boot", init: initFeatureTweaks });
registerFeature({
  id: "hqThumbnailsFocusObserver",
  stage: "boot",
  init: initHqThumbnailsFocusObserver
});
registerFeature({ id: "continuationPrefetch", stage: "boot", init: initContinuationPrefetch });
registerFeature({
  id: "focusPrefetch",
  stage: "boot",
  enabledWhen: function () {
    return shouldAllowFocusPrefetch();
  },
  init: initFocusPrefetch,
  destroy: destroyFocusPrefetch,
});
registerFeature({ id: "ui", stage: "boot", init: initUI, destroy: destroyUI });
registerFeature({ id: "speedUI", stage: "boot", init: initSpeedUI });
registerFeature({ id: "theme", stage: "boot", init: initTheme });
registerFeature({ id: "settings", stage: "boot", safeModeEssential: true, init: function () {} });
registerFeature({
  id: "disableWhosWatching",
  stage: "boot",
  init: initDisableWhosWatching
});
registerFeature({
  id: "updater",
  stage: "boot",
  requiresCapability: "hasNativeUpdater",
  safeModeEssential: true,
  init: initUpdater
});
registerFeature({ id: "enableFeatures", stage: "boot", init: initEnableFeatures });
registerFeature({ id: "castReceiver", stage: "boot", init: initCastReceiver });
registerFeature({ id: "castDiscovery", stage: "boot", init: initCastDiscovery });
registerFeature({
  id: "clock",
  stage: "boot",
  enabledWhen: function (ctx) {
    return ctx.configRead("clockMode") !== "off";
  },
  init: initClock,
  destroy: destroyClock,
});
registerFeature({ id: "panelShrink", stage: "boot", init: initPanelShrink });
registerFeature({ id: "customUI", stage: "boot", init: initCustomUI });
registerFeature({
  id: "numberKeyShortcuts",
  stage: "boot",
  enabledWhen: function (ctx) {
    var m = ctx.configRead("numberKeyMode");
    return m === "navigation" || m === "seekPercent";
  },
  init: initNumberKeyShortcuts,
  destroy: destroyNumberKeyShortcuts,
});
registerFeature({
  id: "sessionStability",
  stage: "boot",
  enabledWhen: "enableSessionMemoryGuard",
  init: initSessionStability,
  destroy: destroySessionStability,
});
registerFeature({
  id: "qwertyKeyboard",
  stage: "boot",
  enabledWhen: function (ctx) {
    return !!(ctx.configRead("enableQwertyKeyboard") || ctx.configRead("enableSystemKeyboard"));
  },
  init: initQwertyKeyboard,
  destroy: destroyQwertyKeyboard,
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
  stage: "boot",
  enabledWhen: "enableFidelityMode",
  init: initFidelityMode,
  destroy: destroyFidelityMode,
});
registerFeature({
  id: "originalTitles",
  stage: "boot",
  enabledWhen: "enableKeylessOriginalTitles",
  init: initOriginalTitles,
  destroy: destroyOriginalTitles,
});
registerFeature({
  id: "previewTeardown",
  stage: "boot",
  init: initPreviewTeardown,
  destroy: destroyPreviewTeardown,
});
registerFeature({
  id: "exitLifecycle",
  stage: "boot",
  enabledWhen: "enableExitLifecycleFix",
  init: initExitLifecycleLazy,
  destroy: destroyExitLifecycleLazy,
});
registerFeature({
  id: "cleanWatchOverlay",
  stage: "boot",
  enabledWhen: "enableCleanWatchOverlay",
  init: initCleanWatchOverlayLazy,
  destroy: destroyCleanWatchOverlayLazy,
});
registerFeature({
  id: "detachedMediaGuard",
  stage: "boot",
  enabledWhen: "enableDetachedMediaGuard",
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
  init: initOnePressMode,
  destroy: destroyOnePressMode,
});
registerFeature({
  id: "autoSubtitles",
  stage: "player",
  enabledWhen: function (ctx) {
    return !!(ctx.configRead("enableAutoSubtitles") || ctx.configRead("autoSubtitleForceEnglishAuto"));
  },
  init: initAutoSubtitles,
  destroy: destroyAutoSubtitles,
});
registerFeature({
  id: "captionStylePersistence",
  stage: "player",
  enabledWhen: "enableCaptionStylePersistence",
  init: initCaptionStylePersistence,
  destroy: destroyCaptionStylePersistence,
});
registerFeature({ id: "playbackRecovery", stage: "player", init: initPlaybackRecovery });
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
  init: initAutoFrameRate,
  destroy: destroyAutoFrameRate,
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
  init: initPlaybackTweaks,
  destroy: destroyPlaybackTweaks,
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
  init: initWebosNoReloadSpeed,
  destroy: destroyWebosNoReloadSpeed,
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
  enabledWhen: function (ctx) {
    return !!(
      ctx.configRead("enableAndroidVp9RedTintFix") ||
      ctx.configRead("enableAndroidWatchNext") ||
      ctx.configRead("enableAndroidVoiceSearch")
    );
  },
  init: initAndroidTvUpgrades,
  destroy: destroyAndroidTvUpgrades,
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
  scheduleIdlePrewarm(["watch", "settings"], 6000);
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
