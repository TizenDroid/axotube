/**
 * userScript.js – axotube entry point.
 *
 * Boots all features through the staged FeatureRegistry:
 *   1. "pre-boot" – bootLoader, userAgentSpoofing, initActivePlatform, lowMemoryMode,
 *                   experimentalResolution, codecPreference
 *   2. "boot"     – core UI, adblock, theme, settings, cast, clock, focusPrefetch
 *   3. "player"   – SponsorBlock, Return YouTube Dislike, pauseOnBlur, autoSubtitles, etc.
 *   4. "idle"     – deferred non-critical features (videoDetailsModal, webConfig,
 *                   standaloneDiagnostics, pictureInPicture, moreSubtitles)
 *
 * Legacy polyfills are loaded by entry.legacy.js (omitted in entry.modern.js).
 */

// ── Mark FeatureRegistry-managed boot before any feature module evaluates ────
import "./core/registryManaged.js";

// ── Pre-boot critical imports (exact ordering preserved) ─────────────────────
import {
  recordBootStart,
  scheduleBootHealthy,
  isSafeModeActive,
  showSafeModeBanner,
} from "./ui/bootLoader.js";
import "./features/userAgentSpoofing.js";
import { initActivePlatform } from "./platforms/index.js";
import { getPlatformCapabilities } from "./platforms/index.js";
import "./features/lowMemoryMode.js";
import "./features/experimentalResolution.js";
import "./features/codecPreference.js";

// ── Core config & FeatureRegistry ────────────────────────────────────────────
import { configRead, configChangeEmitter } from "./config.js";
import { registerFeature, bootFeatures } from "./core/featureRegistry.js";

// ── Boot-stage modules ───────────────────────────────────────────────────────
import "./features/adblock.js";
import "./features/featureTweaks.js";
import "./features/hqThumbnailsFocusObserver.js";
import "./features/continuationPrefetch.js";
import { initFocusPrefetch, destroyFocusPrefetch } from "./features/focusPrefetch.js";
import { initUI, destroyUI } from "./ui/ui.js";
import "./ui/speedUI.js";
import "./ui/theme.js";
import "./ui/settings.js";
import "./ui/disableWhosWatching.js";
import "./features/updater.js";
import "./features/enableFeatures.js";
import "./features/castReceiver.js";
import "./features/castDiscovery.js";
import { initClock, destroyClock } from "./features/clock.js";
import "./features/panelShrink.js";
import "./ui/customUI.js";

// ── Player-stage modules ─────────────────────────────────────────────────────
import { initSponsorBlock, destroySponsorBlock } from "./features/sponsorblock.js";
import { initReturnDislike, destroyReturnDislike } from "./features/returnDislike.js";
import "./features/remainingTime.js";
import { initPauseOnBlur, destroyPauseOnBlur } from "./features/pauseOnBlur.js";
import { initOnePressMode, destroyOnePressMode } from "./features/onePressMode.js";
import { initAutoSubtitles, destroyAutoSubtitles } from "./features/autoSubtitles.js";
import "./features/playbackRecovery.js";
import "./features/preferredVideoQuality.js";
import "./features/videoQueuing.js";
import "./features/autoFrameRate.js";
import { initAudioMode, destroyAudioMode } from "./features/audioMode.js";
import { initLiveTweaks, destroyLiveTweaks } from "./features/liveTweaks.js";

// ── Idle-stage modules ───────────────────────────────────────────────────────
import "./features/videoDetailsModal.js";
import "./features/webConfig.js";
import { initStandaloneDiagnostics, destroyStandaloneDiagnostics } from "./features/standaloneDiagnostics.js";
import "./features/pictureInPicture.js";
import "./features/moreSubtitles.js";

// ── 0. Record boot start for Crash-Loop Safe Mode Watchdog ───────────────────
recordBootStart();
var safeModeActive = isSafeModeActive();

// ── 1. Pre-boot stage ────────────────────────────────────────────────────────
registerFeature({ id: "bootLoader", stage: "pre-boot", safeModeEssential: true, init: function () {} });
registerFeature({ id: "userAgentSpoofing", stage: "pre-boot", init: function () {} });
registerFeature({
  id: "initActivePlatform",
  stage: "pre-boot",
  safeModeEssential: true,
  init: function () {
    initActivePlatform();
  },
});
registerFeature({ id: "lowMemoryMode", stage: "pre-boot", init: function () {} });
registerFeature({ id: "experimentalResolution", stage: "pre-boot", init: function () {} });
registerFeature({ id: "codecPreference", stage: "pre-boot", init: function () {} });

// ── 2. Boot stage ────────────────────────────────────────────────────────────
registerFeature({ id: "adblock", stage: "boot", init: function () {} });
registerFeature({ id: "featureTweaks", stage: "boot", init: function () {} });
registerFeature({ id: "hqThumbnailsFocusObserver", stage: "boot", init: function () {} });
registerFeature({ id: "continuationPrefetch", stage: "boot", init: function () {} });
registerFeature({
  id: "focusPrefetch",
  stage: "boot",
  enabledWhen: function (ctx) {
    return !ctx.configRead("enablePerformanceMode");
  },
  init: initFocusPrefetch,
  destroy: destroyFocusPrefetch,
});
registerFeature({ id: "ui", stage: "boot", init: initUI, destroy: destroyUI });
registerFeature({ id: "speedUI", stage: "boot", init: function () {} });
registerFeature({ id: "theme", stage: "boot", init: function () {} });
registerFeature({ id: "settings", stage: "boot", safeModeEssential: true, init: function () {} });
registerFeature({ id: "disableWhosWatching", stage: "boot", init: function () {} });
registerFeature({
  id: "updater",
  stage: "boot",
  requiresCapability: "hasNativeUpdater",
  safeModeEssential: true,
  init: function () {},
});
registerFeature({ id: "enableFeatures", stage: "boot", init: function () {} });
registerFeature({ id: "castReceiver", stage: "boot", init: function () {} });
registerFeature({ id: "castDiscovery", stage: "boot", init: function () {} });
registerFeature({
  id: "clock",
  stage: "boot",
  enabledWhen: function (ctx) {
    return ctx.configRead("clockMode") !== "off";
  },
  init: initClock,
  destroy: destroyClock,
});
registerFeature({ id: "panelShrink", stage: "boot", init: function () {} });
registerFeature({ id: "customUI", stage: "boot", init: function () {} });

// ── 3. Player stage ──────────────────────────────────────────────────────────
registerFeature({
  id: "sponsorblock",
  stage: "player",
  enabledWhen: "enableSponsorBlock",
  init: initSponsorBlock,
  destroy: destroySponsorBlock,
});
registerFeature({
  id: "returnDislike",
  stage: "player",
  enabledWhen: "enableReturnDislike",
  init: initReturnDislike,
  destroy: destroyReturnDislike,
});
registerFeature({ id: "remainingTime", stage: "player", init: function () {} });
registerFeature({
  id: "pauseOnBlur",
  stage: "player",
  enabledWhen: "enablePauseOnBlur",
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
registerFeature({ id: "playbackRecovery", stage: "player", init: function () {} });
registerFeature({ id: "preferredVideoQuality", stage: "player", init: function () {} });
registerFeature({ id: "videoQueuing", stage: "player", init: function () {} });
registerFeature({ id: "autoFrameRate", stage: "player", init: function () {} });
registerFeature({
  id: "audioMode",
  stage: "player",
  enabledWhen: "enableAudioOnlyMode",
  init: initAudioMode,
  destroy: destroyAudioMode,
});
registerFeature({
  id: "liveTweaks",
  stage: "player",
  enabledWhen: function (ctx) {
    return !!(
      ctx.configRead("enableLiveEdgeSync") !== false ||
      ctx.configRead("enableCompactLiveChat") ||
      ctx.configRead("hideLiveSuperChats") ||
      ctx.configRead("hideLivePolls")
    );
  },
  init: initLiveTweaks,
  destroy: destroyLiveTweaks,
});

// ── 4. Idle stage (deferred via requestIdleCallback / setTimeout 150ms) ──────
registerFeature({ id: "videoDetailsModal", stage: "idle", init: function () {} });
registerFeature({
  id: "webConfig",
  stage: "idle",
  requiresCapability: "hasControlServer",
  safeModeEssential: true,
  init: function () {},
});
registerFeature({
  id: "standaloneDiagnostics",
  stage: "idle",
  requiresCapability: "hasLocalProxy",
  safeModeEssential: true,
  init: initStandaloneDiagnostics,
  destroy: destroyStandaloneDiagnostics,
});
registerFeature({ id: "pictureInPicture", stage: "idle", init: function () {} });
registerFeature({ id: "moreSubtitles", stage: "idle", init: function () {} });

// ── Boot all stages ──────────────────────────────────────────────────────────
bootFeatures({
  capabilities: getPlatformCapabilities(),
  configRead: configRead,
  configChangeEmitter: configChangeEmitter,
  safeMode: safeModeActive,
});

scheduleBootHealthy();

if (safeModeActive) {
  if (typeof document !== "undefined" && document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      showSafeModeBanner();
    });
  } else {
    showSafeModeBanner();
  }
}
