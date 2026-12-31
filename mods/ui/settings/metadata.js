// Declarative manifest metadata, capability gating, dependency filtering, and node helpers.
// Strictly ES5 / Chromium 38-47 safe.
import { nativeHost } from "../../shared/nativeHost.js";
import { getPlatformCapabilities, getActivePlatformId } from "../../platforms/index.js";
import { isWebOS } from "../../shared/webos.js";
import { t } from "../../translations/t.js";
import { MANIFEST_SECTIONS, MANIFEST_SETTINGS, MANIFEST_THEME_COLORS } from "./manifestSettings.generated.js";
import { configRead } from "../../config.js";
import { writeClientSetting } from "../../shared/clientSettings.js";
export var GITHUB_URL = "https://github.com/TizenDroid/axotube";
export var DISCORD_URL = "https://discord.gg/UDb8nak5YD";
export var DIAGNOSTICS_URL = "http://127.0.0.1:8081/axotube/diagnostics";
var _indexSrc = null;
var _byKey = null;
var _bySection = null;
var _cachedTables = null;
var _rangeCache = typeof WeakMap === "function" ? new WeakMap() : null;
var _enumKeysCache = typeof WeakMap === "function" ? new WeakMap() : null;
function manifestList() {
  return typeof MANIFEST_SETTINGS !== "undefined" && Array.isArray(MANIFEST_SETTINGS) ? MANIFEST_SETTINGS : [];
}
function ensureManifestIndexes() {
  var list = manifestList();
  if (_byKey && _bySection && _indexSrc === list) return;
  var map = {};
  var sections = {};
  for (var i = 0; i < list.length; i++) {
    var entry = list[i];
    if (!entry) continue;
    map[entry.key] = entry;
    var sec = entry.section || "";
    if (!sections[sec]) sections[sec] = [];
    sections[sec].push(entry);
  }
  _indexSrc = list;
  _byKey = map;
  _bySection = sections;
}
function manifestIndex() {
  ensureManifestIndexes();
  return _byKey;
}
export function manifestSectionList(sectionId) {
  ensureManifestIndexes();
  return _bySection[sectionId || ""] || [];
}
export function manifestOptionKeys(entry) {
  if (!entry || !entry.options) return [];
  if (_enumKeysCache) {
    var cached = _enumKeysCache.get(entry);
    if (cached) return cached;
    var computed = Object.keys(entry.options);
    _enumKeysCache.set(entry, computed);
    return computed;
  }
  return Object.keys(entry.options);
}
export function manifestRef() {
  return typeof configSchema !== "undefined" && configSchema ? configSchema : {
    sections: MANIFEST_SECTIONS || [],
    settings: manifestIndex(),
    themePresetColors: MANIFEST_THEME_COLORS || {}
  };
}
export function manifestSetting(key) {
  return manifestIndex()[key] || null;
}
export function manifestSectionKeys(sectionId) {
  var entries = manifestSectionList(sectionId);
  var keys = new Array(entries.length);
  for (var i = 0; i < entries.length; i++) keys[i] = entries[i].key;
  return keys;
}
export function manifestEnum(key, fallback) {
  var s = manifestSetting(key);
  if (s && s.options) return Object.keys(s.options);
  var m = manifestRef();
  return m.enums && Array.isArray(m.enums[key]) ? m.enums[key] : fallback || [];
}
export function manifestRange(key) {
  var s = manifestSetting(key);
  if (s && typeof s.min === "number" && typeof s.max === "number") return [s.min, s.max];
  var m = manifestRef();
  return m.ranges && m.ranges[key] || null;
}
export function manifestThemeColors() {
  return typeof MANIFEST_THEME_COLORS !== "undefined" && MANIFEST_THEME_COLORS ? MANIFEST_THEME_COLORS : manifestRef().themePresetColors || {};
}
export var SEGMENT_NEXT_MODE = {
  skip: "show",
  show: "off",
  off: "skip"
};
function getSettingsTables() {
  if (_cachedTables) return _cachedTables;
  var nav = [["Search", "SEARCH", null], ["Home", "WHAT_TO_WATCH", "FEtopics"], ["Sports", "TROPHY", "FEtopics_sports"], ["News", "NEWS", "FEtopics_news"], ["Music", "YOUTUBE_MUSIC", "FEtopics_music"], ["Podcasts", "BROADCAST", "FEtopics_podcasts"], ["Movies & TV", "CLAPPERBOARD", "FEtopics_movies"], ["Live", "LIVE", "FEtopics_live"], ["Gaming", "GAMING", "FEtopics_gaming"], ["Subscriptions", "SUBSCRIPTIONS", "FEsubscriptions"], ["Library", "TAB_LIBRARY", "FElibrary"], ["More", "TAB_MORE", "FEtopics_more"]];
  var segs = [["sponsor", "enableSponsorBlockSponsor", "MONEY_HEART"], ["intro", "enableSponsorBlockIntro", "PLAY_CIRCLE"], ["outro", "enableSponsorBlockOutro", "PAUSE"], ["interaction", "enableSponsorBlockInteraction", "SUBSCRIBE"], ["selfpromo", "enableSponsorBlockSelfPromo", "BROADCAST"], ["preview", "enableSponsorBlockPreview", "PLAY_ARROW_CIRCLE"], ["filler", "enableSponsorBlockFiller", "TIMER"], ["music_offtopic", "enableSponsorBlockMusicOfftopic", "MUSIC"]];
  var pages = [["Home", "WHAT_TO_WATCH", "home"], ["Subscriptions", "SUBSCRIPTIONS", "subscriptions"], ["Channels", "ACCOUNT_CIRCLE", "channels"], ["Search Results", "SEARCH", "search"], ["Music", "YOUTUBE_MUSIC", "music"], ["Gaming", "GAMING", "gaming"], ["History", "WATCH_HISTORY", "history"], ["Library", "TAB_LIBRARY", "library"], ["More", "TAB_MORE", "more"]];
  _cachedTables = {
    segmentTypes: segs.map(function (x) {
      return {
        type: x[0],
        key: x[1],
        icon: x[2]
      };
    }),
    dimTimeouts: [10, 20, 30, 60, 120, 180, 240, 300],
    syslogPorts: [514, 1514, 5140, 5514],
    watchedPages: pages.map(function (x) {
      return {
        name: x[0],
        icon: x[1],
        value: x[2]
      };
    }),
    sidebarItems: nav.map(function (x) {
      return {
        name: x[0],
        icon: x[1],
        value: x[1]
      };
    }),
    startupPages: nav.map(function (x) {
      var command = JSON.stringify(x[2] ? {
        browseEndpoint: {
          browseId: x[2]
        }
      } : {
        searchEndpoint: {
          query: ""
        }
      });
      // Home is the normal start, saved as null. Older versions saved its command.
      var isHome = x[2] === "FEtopics";
      return {
        name: x[0],
        icon: x[1],
        key: "launchToOnStartup",
        value: isHome ? null : command,
        also: isHome ? [command] : undefined
      };
    })
  };
  return _cachedTables;
}
// Startup pages without the ones hidden in the sidebar. Home and the current
// choice always stay, so the setting never shows without a selected page.
export function visibleStartupPages() {
  var hidden = configRead("disabledSidebarContents") || [];
  var current = configRead("launchToOnStartup");
  return getSettingsTables().startupPages.filter(function (page) {
    return page.value === null || page.value === current || hidden.indexOf(page.icon) === -1;
  });
}
export function getSegmentTypes() {
  return getSettingsTables().segmentTypes;
}
export function segmentEntry(type) {
  return getSegmentTypes().find(function (s) {
    return s.type === type;
  }) || null;
}
export function segmentMode(type) {
  var e = segmentEntry(type);
  if (!e || !configRead(e.key)) return "off";
  return (configRead("sponsorBlockManualSkips") || []).indexOf(type) !== -1 ? "show" : "skip";
}
export function writeSegmentMode(type, mode) {
  var e = segmentEntry(type);
  if (!e) return;
  var want = mode !== "off";
  if (!!configRead(e.key) !== want) writeClientSetting(e.key, "boolValue", want);
  var manual = configRead("sponsorBlockManualSkips") || [];
  if (manual.indexOf(type) !== -1 !== (mode === "show")) writeClientSetting("sponsorBlockManualSkips", "arrayValue", type);
}
export function secondsLabel(count) {
  return t("settings.seconds", {
    count: count
  });
}
export function dimLabel(s) {
  return s >= 60 ? t("settings.minutes", {
    count: s / 60
  }) : secondsLabel(s);
}
function toggle(name, key, icon, hint) {
  return {
    name: name,
    icon: icon,
    value: key,
    hint: hint
  };
}
function radio(name, key, value, also) {
  return {
    name: name,
    key: key,
    value: value,
    also: also
  };
}
function submenu(name, icon, options, menuHeader, refresh) {
  return {
    name: name,
    icon: icon,
    value: null,
    menuHeader: menuHeader,
    options: options,
    refresh: refresh
  };
}
function heading(title, subtitle) {
  return {
    title: title,
    subtitle: subtitle
  };
}
function livePanel(name, icon, title, subtitle, content, refresh, links) {
  return {
    name: name,
    icon: icon,
    value: null,
    options: {
      title: title,
      subtitle: subtitle,
      content: content,
      links: links
    },
    refresh: refresh
  };
}
function withHint(node, hint) {
  node.hint = hint;
  return node;
}
function launchChoice(name, icon, mode) {
  var resolvedMode = typeof mode === "string" ? mode : (mode ? "debugger" : "proxy");
  return {
    name: name,
    icon: icon,
    launchMode: resolvedMode,
    launchDebugger: resolvedMode === "debugger"
  };
}
export function platformCaps() {
  if (typeof getPlatformCapabilities === "function") return getPlatformCapabilities();
  var webos = typeof isWebOS === "function" ? isWebOS() : false;
  return {
    hasLocalProxy: !webos,
    hasControlServer: true,
    hasNativeUpdater: !webos,
    hasDialCasting: true,
    supportsUserAgentOverride: !webos,
    hasHardwareBackKey: true
  };
}
function frameRateSupported() {
  var host = nativeHost();
  return !!(host && host.SetFrameRate) || !!(platformCaps() && platformCaps().supportsFrameRateSwitch);
}
export function getActivePlatformCached() {
  if (typeof getActivePlatformId === "function") return getActivePlatformId();
  if (typeof isWebOS === "function" && isWebOS()) return "webos";
  return "";
}
export function isSettingAllowed(entry, caps, activePlatformOverride) {
  if (!entry) return false;
  if (entry.requiresCapability) {
    if (entry.requiresCapability === "supportsFrameRateSwitch") {
      if (!frameRateSupported()) return false;
    } else if (caps && caps[entry.requiresCapability] === false) return false;
  }
  if (Array.isArray(entry.platforms) && entry.platforms.length) {
    var activePlatform = activePlatformOverride !== undefined ? activePlatformOverride : getActivePlatformCached();
    if (activePlatform && entry.platforms.indexOf(activePlatform) === -1) return false;
  }
  return true;
}
export function isDependencyMet(def) {
  if (!def) return true;
  var deps = Array.isArray(def.dependsOn) ? def.dependsOn : Array.isArray(def.dependencies) ? def.dependencies : null;
  if (!deps || !deps.length) return true;
  for (var i = 0; i < deps.length; i++) {
    var d = deps[i];
    if (typeof d === "string") {
      if (!configRead(d)) return false;
    } else if (d && d.key) {
      var v = configRead(d.key);
      if (d.notValue !== undefined && v === d.notValue || d.value !== undefined && v !== d.value) return false;
    }
  }
  return true;
}
export function areDependenciesMet(entry) {
  return isDependencyMet(entry);
}
function rangeValuesFor(entry) {
  if (_rangeCache && entry && typeof entry === "object") {
    var cached = _rangeCache.get(entry);
    if (cached) return cached;
  }
  var min = typeof entry.min === "number" ? entry.min : 0;
  var max = typeof entry.max === "number" ? entry.max : 10;
  var step = typeof entry.step === "number" && entry.step > 0 ? entry.step : 1;
  while ((max - min) / step > 20) step = Math.round(step * 2 * 1000) / 1000;
  var vals = [];
  for (var v = min; v <= max + step * 0.001; v += step) vals.push(Math.round(v * 1000) / 1000);
  if (_rangeCache && entry && typeof entry === "object") _rangeCache.set(entry, vals);
  return vals;
}
function formatRangeVal(val, entry) {
  var n = typeof entry.scale === "number" ? Math.round(val * entry.scale * 100) / 100 : val;
  return entry.unit ? String(n) + entry.unit : String(n);
}
var SECTION_ICON = {
  playback: "VIDEO_QUALITY",
  ads: "HEALTH_AND_SAFETY",
  browse: "EXPLORE",
  subtitles: "CLOSED_CAPTION",
  remote: "SETTINGS_REMOTE",
  appearance: "AUTO_AWESOME",
  account: "SWITCH_ACCOUNTS",
  system: "TV"
};
var SETTING_ICON = {
  // Playback
  preferredVideoQuality: "VIDEO_QUALITY_4K",
  videoPreferredCodec: "VIDEO_QUALITY",
  codecPriority: "VIDEO_QUALITY",
  cap30fps: "VIDEO_QUALITY",
  preferDolby51Passthrough: "VOLUME_UP",
  blockVoiceBoostAudio: "VOLUME_UP",
  cinemaZoomMode: "SCREEN_SWITCH",
  videoSpeed: "SLOW_MOTION_VIDEO",
  speedSettingsIncrement: "SPEED_RUN",
  enableStartFromZero: "SKIP_PREVIOUS",
  enableGoHomeOnVideoEnd: "HOME",
  enableStopAtPlaylistEnd: "PLAYLISTS",
  enableReturnDislike: "DISLIKE",
  enableExactUploadDate: "SCHEDULE",
  enableChapterStrip: "PLAYLISTS",
  enablePauseOnBlur: "EYE_OFF",
  enableAutoResumeOnMenuClose: "REDO",
  enableAutoUnstall: "IMPROVE_YOUTUBE",
  sabrFallbackMode: "IMPROVE_YOUTUBE",
  enableLongSessionRefresh: "REPLAY",
  enablePatchingVideoPlayer: "EQUALIZER",
  enableSpeedControlsButton: "SLOW_MOTION_VIDEO",
  enableLoopButton: "REPLAY",
  enableChaptersButton: "PLAYLISTS",
  enableCinemaZoomButton: "SCREEN_SWITCH",
  enableMPButton: "MULTIVIEW",
  enableSwapMPWithPIP: "SWAP_HORIZ",
  enableSuperThanksButton: "SPONSORSHIP_STAR",
  enableRemainingTime: "TIMER",
  enableDesktopLiveChat: "COMMENT",
  enableCompactLiveChat: "FILTER",
  hideLiveSuperChats: "SLASH_CIRCLE_LEFT",
  hideLivePolls: "VISIBILITY_OFF",
  enableLiveEdgeAutoSnap: "LIVE",
  enableAudioOnlyMode: "HEADSET",
  audioModeShowClock: "SCHEDULE",
  audioModeDropVideoQuality: "VIDEO_QUALITY",
  sleepTimerExitApp: "EXIT_APP",
  // Ads & SponsorBlock
  enableAdBlock: "HEALTH_AND_SAFETY",
  enableSsaiRecovery: "REPLAY",
  enableCleanNetworkMachine: "HEALTH_AND_SAFETY",
  sponsorBlockUndoWindowMs: "TIMER",
  enableSponsorBlockExclusiveAccess: "SPONSORSHIP_STAR",
  enableSponsorBlockChapter: "PLAYLISTS",
  enablePaidPromotionOverlay: "INFO",
  enableSponsorBlock: "SPONSORSHIP_STAR",
  enableSponsorBlockBar: "EQUALIZER",
  enableSponsorBlockToasts: "NOTIFICATIONS",
  enableSponsorBlockUndoSkip: "UNDO",
  enableSponsorBlockFullBadge: "CREST",
  enableSponsorBlockHighlight: "SPARKLE",
  enableSponsorBlockSubmit: "FLAG",
  hideAskAiButton: "SLASH_CIRCLE_LEFT",
  hideAiDisclosedVideos: "MODERATOR",
  enableHideEndScreenCards: "VISIBILITY_OFF",
  // Home & Browsing
  enableShorts: "YOUTUBE_SHORTS_FILL_24",
  hideMembersOnlyVideos: "VISIBILITY_OFF",
  hidePaidVideos: "VISIBILITY_OFF",
  hideFreeWithAdsVideos: "VISIBILITY_OFF",
  hideQualityBadges: "VISIBILITY_OFF",
  hideViewCounts: "VISIBILITY_OFF",
  watchedVideosMode: "EYE_OFF",
  hideWatchedVideosThreshold: "TIMER",
  separateWatchedShelf: "WATCH_HISTORY",
  enableDeArrowTitles: "SPARKLE",
  enableDeArrowThumbnails: "EYE",
  enableDeArrowPeek: "VISIBILITY",
  enablePreviews: "MULTIVIEW",
  previewLengthSeconds: "TIMER",
  previewMaxQuality: "VIDEO_QUALITY",
  previewSound: "VOLUME_UP",
  enableHqThumbnails: "VIDEO_QUALITY_4K",
  hqThumbnailQuality: "VIDEO_QUALITY",
  disableEnlargingThumbnails: "SCREEN_SWITCH",
  enableShrinkingThumbnails: "SCREEN_SWITCH",
  reloadHomeOnStartup: "REPLAY",
  removeLiveVideos: "LIVE",
  removeTopLiveGames: "GAMEPAD",
  removeMostRelevant: "FILTER",
  hideChannelShelves: "ACCOUNT_CIRCLE",
  hideMusicShelf: "YOUTUBE_MUSIC",
  hideUpdateReminder: "VISIBILITY_OFF",
  sortSubscriptionsByAlphabet: "SORT",
  disableChannelsOnSidebar: "SUBSCRIPTIONS",
  hideAccountOnSidebar: "ACCOUNT_CIRCLE",
  enableSidebarChannelButton: "BOOKMARK",
  // Subtitles & Language
  enableAutoSubtitles: "CAPTIONS",
  autoSubtitleLanguage: "LANGUAGE",
  autoSubtitleAllowAuto: "CLOSED_CAPTION",
  enableNoTranslationAudio: "AUDIO",
  enableNoTranslationTitles: "TRANSLATE",
  enableShowUserLanguage: "BOOKMARK",
  enableShowOtherLanguages: "LANGUAGE",
  // Remote & Controls
  enableOnePressMode: "GAMEPAD",
  enableLongPress: "QUEUE_MUSIC",
  numberKeyMode: "SETTINGS_REMOTE",
  remoteKeyRed: "LENS_RED",
  remoteKeyGreen: "LENS_GREEN",
  remoteKeyYellow: "LENS_YELLOW",
  remoteKeyBlue: "LENS_BLUE",
  remoteKeyInfo: "INFO",
  remoteKeyChannelUp: "SKIP_NEXT",
  remoteKeyChannelDown: "SKIP_PREVIOUS",
  webosWheelAction: "SWAP_HORIZ",
  enableWebosPointerAutoHide: "EYE_OFF",
  // Look & Comfort
  themePreset: "AUTO_AWESOME",
  useCustomBackground: "SPARKLE",
  textTheme: "LENS_YELLOW",
  enableReducedThumbnailBrightness: "VISIBILITY_OFF",
  enableYouThereRenderer: "NOTIFICATIONS",
  enablePanelShrink: "SCREEN_SWITCH",
  panelShrinkPercent: "SWAP_HORIZ",
  clockMode: "SCHEDULE",
  clockOnlyWhenPaused: "EYE_OFF",
  clockFormat: "TIMER",
  clockPosition: "SCREEN_SWITCH",
  clockShowSeconds: "SPEED_RUN",
  enableScreenDimming: "VISIBILITY_OFF",
  dimmingTimeout: "TIMER",
  dimmingOpacity: "VISIBILITY_OFF",
  // Profiles & Casting
  enableWhoIsWatchingMenu: "ACCOUNT_CIRCLE",
  permanentlyEnableWhoIsWatchingMenu: "SWITCH_ACCOUNTS",
  enableWhosWatchingMenuOnAppExit: "EXIT_APP",
  enableAutoSelectProfileOnLaunch: "CAST_ICON",
  enableSigninReminder: "NOTIFICATIONS",
  // TV & System
  performanceMode: "SPARK",
  enableLowMemoryMode: "CLEAR_COOKIES",
  enableReducedMotion: "SLOW_MOTION_VIDEO",
  enableFixedUI: "AUTO_AWESOME",
  prefetchContinuations: "OFFLINE_DOWNLOAD",
  stripTrackingParams: "MODERATOR",
  blockViewStatsTelemetry: "LOCK",
  blockEventLogging: "SLASH_CIRCLE_LEFT",
  enableUpdater: "OFFLINE_DOWNLOAD",
  enableTizenSmartHubPreview: "YOUTUBE_TV",
  enableTizenScreenWake: "EYE",
  enableWebosNativeToasts: "NOTIFICATIONS",
  enableWebosExperimentalSpeed: "SPEED_RUN",
  enableWebosHardwareScreenOff: "POWER_SETTINGS_NEW",
  enableAndroidHomeChannel: "HOME",
  enableAndroidSystemPip: "MULTIVIEW",
  enableAndroidBackgroundAudio: "HEADSET",
  autoFrameRate: "VIDEO_QUALITY",
  autoFrameRatePauseVideoFor: "TIMER",
  enableExperimentalResolution: "VIDEO_QUALITY_4K",
  experimentalMaxResolution: "VIDEO_QUALITY",
  enableDebugLogs: "BUG_REPORT",
  syslogEnabled: "BUG_REPORT",
  showWelcomeToast: "NOTIFICATIONS",
  showPairingToast: "NOTIFICATIONS",
  // Batch 3A, 3B, 4A, 4B
  enableMostReplayedHeatmap: "EQUALIZER",
  enableJumpToPeak: "REPLAY",
  preferSponsorBlockHighlight: "SPARKLE",
  hidePremiumJumpAheadPrompt: "VISIBILITY_OFF",
  enableQwertyKeyboard: "SEARCH",
  enableSystemKeyboard: "GAMEPAD",
  enableContinueWatchingShelf: "WATCH_HISTORY",
  enableFidelityMode: "SPARKLE",
  enableDwellPrefetch: "OFFLINE_DOWNLOAD",
  enableThumbnailOverSpinner: "VIDEO_QUALITY",
  enableSessionMemoryGuard: "CLEAR_COOKIES",
  enableKeylessOriginalTitles: "TRANSLATE",
  youtubeDataApiKey: "LOCK",
  enableWebosNoReloadSpeed: "SPEED_RUN",
  enableDohFallback: "PRIVACY_PUBLIC",
  dohTimeoutMs: "TIMER",
  enableLegacyTlsProxy: "LOCK",
  enableFcastReceiver: "CAST_ICON",
  fcastPort: "SETTINGS",
  fcastLanOnlyMedia: "LOCK",
  enableAndroidVp9RedTintFix: "VIDEO_QUALITY",
  enableAndroidAmbilight: "AUTO_AWESOME",
  enableAndroidWatchNext: "WATCH_HISTORY",
  enableAndroidVoiceSearch: "SEARCH",
  enableGifComments: "COMMENT",
  enableDetachedMediaGuard: "VOLUME_UP",
  enableCdnResilience: "PRIVACY_PUBLIC",
  preferRedirectEnd: "PRIVACY_PUBLIC",
  hideWatchPageRows: "VISIBILITY_OFF",
  enableDeviceBudget: "CLEAR_COOKIES",
  enableExitLifecycleFix: "EXIT_APP",
  enableCommentsPanelFix: "COMMENT"
};
var CUSTOM_CONTROLS = {
  segmentMode: 1,
  derived: 1,
  tags: 1,
  json: 1,
  themeColor: 1,
  url: 1,
  text: 1,
  sleepTimer: 1
};
var SPECIAL_RENDER = {
  previewLengthSeconds: [null, "TIMER", null, null, 5],
  dimmingTimeout: [null, "TIMER", null, dimLabel, "dimTimeouts"],
  syslogPort: [null, "SETTINGS", null, null, "syslogPorts"]
};
var SIMPLE_MODE_ITEMS = [["enableAdBlock", "Block Ads"], ["enableSponsorBlock", "SponsorBlock"], ["enableDeArrowTitles", "DeArrow Titles"], ["enableShorts", "Show Shorts"], ["preferredVideoQuality", "Video Quality"], ["watchedVideosMode", "Watched Videos"], ["cinemaZoomMode", "Cinema Zoom"], ["enableAudioOnlyMode", "Audio-only screen off"], ["enableAutoSubtitles", "Auto Subtitles"], ["enableNoTranslationAudio", "Original Audio"], ["enableReducedThumbnailBrightness", "Dark-Room Mode"], ["themePreset", "Theme"]];
export { manifestList, getSettingsTables, toggle, radio, submenu, heading, livePanel, withHint, launchChoice, frameRateSupported, rangeValuesFor, formatRangeVal, SECTION_ICON, SETTING_ICON, CUSTOM_CONTROLS, SPECIAL_RENDER, SIMPLE_MODE_ITEMS };