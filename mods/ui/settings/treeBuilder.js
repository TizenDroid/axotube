// Declarative manifest-driven TV settings tree builder, capability gating,
// dependency filtering, option label formatting, and live info panel providers.
import { nativeHost } from "../../shared/nativeHost.js";
import { getPlatformCapabilities } from "../../platforms/index.js";
import AXOTUBE_VERSION from "../../version.js";
import { isSafeModeActive } from "../bootLoader.js";
import { t } from "../../translations/t.js";
import { MANIFEST_SECTIONS, MANIFEST_SETTINGS, MANIFEST_THEME_COLORS } from "./manifestSettings.generated.js";
import { configRead } from "../../config.js";
import { writeClientSetting } from "../../shared/clientSettings.js";
import { getPairingInfo } from "../../shared/pairingInfo.js";
import { getServiceStatus, refreshStatus } from "../../shared/serviceStatus.js";
import { getSleepTimerLabel } from "../../features/sleepTimer.js";

export const GITHUB_URL = "https://github.com/TizenDroid/axotube";
export const DISCORD_URL = "https://discord.gg/UDb8nak5YD";
export const DIAGNOSTICS_URL = "http://127.0.0.1:8081/axotube/diagnostics";

let _indexSrc = null;
let _byKey = null;
let _cachedTables = null;

function manifestList() { return typeof MANIFEST_SETTINGS !== "undefined" && Array.isArray(MANIFEST_SETTINGS) ? MANIFEST_SETTINGS : []; }

function manifestIndex() {
  const list = manifestList();
  if (_byKey && _indexSrc === list) return _byKey;
  const map = {};
  for (let i = 0; i < list.length; i++) map[list[i].key] = list[i];
  _indexSrc = list;
  _byKey = map;
  return map;
}

export function manifestRef() {
  return typeof configSchema !== "undefined" && configSchema
    ? configSchema
    : { sections: MANIFEST_SECTIONS || [], settings: manifestIndex(), themePresetColors: MANIFEST_THEME_COLORS || {} };
}
export function manifestSetting(key) { return manifestIndex()[key] || null; }
export function manifestSectionKeys(sectionId) {
  const list = manifestList();
  const keys = [];
  for (let i = 0; i < list.length; i++) {
    if (list[i] && list[i].section === sectionId) keys.push(list[i].key);
  }
  return keys;
}
export function manifestEnum(key, fallback) {
  const s = manifestSetting(key);
  if (s && s.options) return Object.keys(s.options);
  const m = manifestRef();
  return m.enums && Array.isArray(m.enums[key]) ? m.enums[key] : fallback || [];
}
export function manifestRange(key) {
  const s = manifestSetting(key);
  if (s && typeof s.min === "number" && typeof s.max === "number") return [s.min, s.max];
  const m = manifestRef();
  return (m.ranges && m.ranges[key]) || null;
}
export function manifestThemeColors() {
  return typeof MANIFEST_THEME_COLORS !== "undefined" && MANIFEST_THEME_COLORS ? MANIFEST_THEME_COLORS : manifestRef().themePresetColors || {};
}

export const SEGMENT_NEXT_MODE = { skip: "show", show: "off", off: "skip" };

function getSettingsTables() {
  if (_cachedTables) return _cachedTables;
  const nav = [
    ["Search", "SEARCH", null], ["Home", "WHAT_TO_WATCH", "FEtopics"], ["Sports", "TROPHY", "FEtopics_sports"],
    ["News", "NEWS", "FEtopics_news"], ["Music", "YOUTUBE_MUSIC", "FEtopics_music"], ["Podcasts", "BROADCAST", "FEtopics_podcasts"],
    ["Movies & TV", "CLAPPERBOARD", "FEtopics_movies"], ["Live", "LIVE", "FEtopics_live"], ["Gaming", "GAMING", "FEtopics_gaming"],
    ["Subscriptions", "SUBSCRIPTIONS", "FEsubscriptions"], ["Library", "TAB_LIBRARY", "FElibrary"], ["More", "TAB_MORE", "FEtopics_more"],
  ];
  const segs = [
    ["sponsor", "enableSponsorBlockSponsor", "MONEY_HEART"], ["intro", "enableSponsorBlockIntro", "PLAY_CIRCLE"],
    ["outro", "enableSponsorBlockOutro", "PAUSE"], ["interaction", "enableSponsorBlockInteraction", "SUBSCRIBE"],
    ["selfpromo", "enableSponsorBlockSelfPromo", "BROADCAST"], ["preview", "enableSponsorBlockPreview", "PLAY_ARROW_CIRCLE"],
    ["filler", "enableSponsorBlockFiller", "TIMER"], ["music_offtopic", "enableSponsorBlockMusicOfftopic", "MUSIC"],
  ];
  const pages = [
    ["Home", "WHAT_TO_WATCH", "home"], ["Subscriptions", "SUBSCRIPTIONS", "subscriptions"], ["Channels", "ACCOUNT_CIRCLE", "channels"],
    ["Search Results", "SEARCH", "search"], ["Music", "YOUTUBE_MUSIC", "music"], ["Gaming", "GAMING", "gaming"],
    ["Library", "TAB_LIBRARY", "library"], ["More", "TAB_MORE", "more"],
  ];
  _cachedTables = {
    segmentTypes: segs.map((x) => ({ type: x[0], key: x[1], icon: x[2] })),
    dimTimeouts: [10, 20, 30, 60, 120, 180, 240, 300],
    watchedPages: pages.map((x) => ({ name: x[0], icon: x[1], value: x[2] })),
    sidebarItems: nav.map((x) => ({ name: x[0], icon: x[1], value: x[1] })),
    startupPages: nav.map((x) => ({
      name: x[0], icon: x[1], key: "launchToOnStartup",
      value: JSON.stringify(x[2] ? { browseEndpoint: { browseId: x[2] } } : { searchEndpoint: { query: "" } }),
    })),
  };
  return _cachedTables;
}

export function getSegmentTypes() { return getSettingsTables().segmentTypes; }
export function segmentEntry(type) { return getSegmentTypes().find((s) => s.type === type) || null; }
export function segmentMode(type) {
  const e = segmentEntry(type);
  if (!e || !configRead(e.key)) return "off";
  return (configRead("sponsorBlockManualSkips") || []).indexOf(type) !== -1 ? "show" : "skip";
}
export function writeSegmentMode(type, mode) {
  const e = segmentEntry(type);
  if (!e) return;
  const want = mode !== "off";
  if (!!configRead(e.key) !== want) writeClientSetting(e.key, "boolValue", want);
  const manual = configRead("sponsorBlockManualSkips") || [];
  if ((manual.indexOf(type) !== -1) !== (mode === "show")) writeClientSetting("sponsorBlockManualSkips", "arrayValue", type);
}

export function secondsLabel(count) { return t("settings.seconds", { count }); }
export function dimLabel(s) { return s >= 60 ? t("settings.minutes", { count: s / 60 }) : secondsLabel(s); }

function toggle(name, key, icon, hint) { return { name, icon, value: key, hint }; }
function radio(name, key, value, also) { return { name, key, value, also }; }
function submenu(name, icon, options, menuHeader, refresh) { return { name, icon, value: null, menuHeader, options, refresh }; }
function heading(title, subtitle) { return { title, subtitle }; }
function livePanel(name, icon, title, subtitle, content, refresh, links) { return { name, icon, value: null, options: { title, subtitle, content, links }, refresh }; }
function withHint(node, hint) { node.hint = hint; return node; }
function launchChoice(name, icon, debuggerOn) { return { name, icon, launchDebugger: debuggerOn }; }

export function platformCaps() {
  if (typeof getPlatformCapabilities === "function") return getPlatformCapabilities();
  const webos = typeof isWebOS === "function" ? isWebOS() : false;
  return { hasLocalProxy: !webos, hasControlServer: true, hasNativeUpdater: !webos, hasDialCasting: true, supportsUserAgentOverride: !webos, hasHardwareBackKey: true };
}

function frameRateSupported() {
  const host = nativeHost();
  return !!(host && host.SetFrameRate) || !!(platformCaps() && platformCaps().supportsFrameRateSwitch);
}

export function isSettingAllowed(entry, caps) {
  if (!entry) return false;
  if (entry.requiresCapability) {
    if (entry.requiresCapability === "supportsFrameRateSwitch") { if (!frameRateSupported()) return false; }
    else if (caps && caps[entry.requiresCapability] === false) return false;
  }
  if (Array.isArray(entry.platforms) && entry.platforms.length && typeof isWebOS === "function" && isWebOS() && entry.platforms.indexOf("webos") === -1) return false;
  return true;
}

export function isDependencyMet(def) {
  if (!def) return true;
  const deps = Array.isArray(def.dependsOn) ? def.dependsOn : Array.isArray(def.dependencies) ? def.dependencies : null;
  if (!deps || !deps.length) return true;
  for (let i = 0; i < deps.length; i++) {
    const d = deps[i];
    if (typeof d === "string") {
      if (!configRead(d)) return false;
    } else if (d && d.key) {
      const v = configRead(d.key);
      if ((d.notValue !== undefined && v === d.notValue) || (d.value !== undefined && v !== d.value)) return false;
    }
  }
  return true;
}

export function areDependenciesMet(entry) { return isDependencyMet(entry); }

function rangeValuesFor(entry) {
  const min = typeof entry.min === "number" ? entry.min : 0;
  const max = typeof entry.max === "number" ? entry.max : 10;
  let step = typeof entry.step === "number" && entry.step > 0 ? entry.step : 1;
  while ((max - min) / step > 20) step = Math.round(step * 2 * 1000) / 1000;
  const vals = [];
  for (let v = min; v <= max + step * 0.001; v += step) vals.push(Math.round(v * 1000) / 1000);
  return vals;
}

function formatRangeVal(val, entry) {
  const n = typeof entry.scale === "number" ? Math.round(val * entry.scale * 100) / 100 : val;
  return entry.unit ? `${n}${entry.unit}` : String(n);
}

const SECTION_ICON = {
  playback: "VIDEO_QUALITY",
  ads: "HEALTH_AND_SAFETY",
  browse: "EXPLORE",
  subtitles: "CLOSED_CAPTION",
  remote: "SETTINGS_REMOTE",
  appearance: "AUTO_AWESOME",
  account: "SWITCH_ACCOUNTS",
  system: "TV",
};

const SETTING_ICON = {
  // Playback
  preferredVideoQuality: "VIDEO_QUALITY_4K",
  videoPreferredCodec: "VIDEO_QUALITY",
  cinemaZoomMode: "SCREEN_SWITCH",
  videoSpeed: "SLOW_MOTION_VIDEO",
  speedSettingsIncrement: "SPEED_RUN",
  enableStartFromZero: "SKIP_PREVIOUS",
  enableGoHomeOnVideoEnd: "HOME",
  enableReturnDislike: "DISLIKE",
  enableExactUploadDate: "SCHEDULE",
  enableChapterStrip: "PLAYLISTS",
  enablePauseOnBlur: "EYE_OFF",
  enableAutoResumeOnMenuClose: "REDO",
  enableAutoUnstall: "IMPROVE_YOUTUBE",
  enablePatchingVideoPlayer: "EQUALIZER",
  enableSpeedControlsButton: "SLOW_MOTION_VIDEO",
  enablePreviousNextButtons: "SKIP_NEXT",
  enableMPButton: "MULTIVIEW",
  enableSwapMPWithPIP: "SWAP_HORIZ",
  enableSuperThanksButton: "SPONSORSHIP_STAR",
  enableRemainingTime: "TIMER",
  enableLiveEdgeSync: "LIVE",
  enableCompactLiveChat: "FILTER",
  hideLiveSuperChats: "SLASH_CIRCLE_LEFT",
  hideLivePolls: "VISIBILITY_OFF",
  enableAudioOnlyMode: "HEADSET",
  audioModeShowClock: "SCHEDULE",
  audioModeDropVideoQuality: "VIDEO_QUALITY",
  sleepTimerExitApp: "EXIT_APP",
  // Ads & SponsorBlock
  enableAdBlock: "HEALTH_AND_SAFETY",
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
  reloadHomeOnStartup: "REPLAY",
  removeLiveVideos: "LIVE",
  removeTopLiveGames: "GAMEPAD",
  removeMostRelevant: "FILTER",
  sortSubscriptionsByAlphabet: "SORT",
  disableChannelsOnSidebar: "SUBSCRIPTIONS",
  // Subtitles & Language
  enableAutoSubtitles: "CAPTIONS",
  autoSubtitleLanguage: "LANGUAGE",
  autoSubtitleAllowAuto: "CLOSED_CAPTION",
  autoSubtitleForceEnglishAuto: "LOCK",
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
  enableReducedThumbnailBrightness: "LENS_BLACK",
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
  dimmingOpacity: "LENS_BLACK",
  // Profiles & Casting
  enableWhoIsWatchingMenu: "ACCOUNT_CIRCLE",
  permanentlyEnableWhoIsWatchingMenu: "SWITCH_ACCOUNTS",
  enableWhosWatchingMenuOnAppExit: "EXIT_APP",
  enableAutoSelectProfileOnLaunch: "CAST_ICON",
  enableSigninReminder: "NOTIFICATIONS",
  // TV & System
  enablePerformanceMode: "SPARK",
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
  showWelcomeToast: "NOTIFICATIONS",
};

const CUSTOM_CONTROLS = { segmentMode: 1, derived: 1, tags: 1, json: 1, themeColor: 1, url: 1 };
const SPECIAL_RENDER = {
  previewLengthSeconds: [null, "TIMER", null, null, 5],
  dimmingTimeout: [null, "TIMER", null, dimLabel, "dimTimeouts"],
};

const SIMPLE_MODE_ITEMS = [
  ["enableAdBlock", "Block Ads"],
  ["enableSponsorBlock", "SponsorBlock"],
  ["enableDeArrowTitles", "DeArrow Titles"],
  ["enableShorts", "Show Shorts"],
  ["preferredVideoQuality", "Video Quality"],
  ["watchedVideosMode", "Watched Videos"],
  ["cinemaZoomMode", "Cinema Zoom"],
  ["enableAudioOnlyMode", "Audio-only screen off"],
  ["enableAutoSubtitles", "Auto Subtitles"],
  ["enableNoTranslationAudio", "Original Audio"],
  ["enableReducedThumbnailBrightness", "Dark-Room Mode"],
  ["themePreset", "Theme"],
];

export function renderManifestSetting(entry, caps, labelOverride) {
  if (!entry || !isSettingAllowed(entry, caps) || !isDependencyMet(entry) || CUSTOM_CONTROLS[entry.control]) return null;
  const sp = SPECIAL_RENDER[entry.key];
  const label = labelOverride || (sp && sp[0] ? t(sp[0]) : entry.label);
  const icon = (sp && sp[1]) || SETTING_ICON[entry.key] || entry.icon || SECTION_ICON[entry.section] || "SETTINGS";
  const sub = sp && sp[2] ? t(sp[2]) : (entry.description || "");
  const fmt = sp && sp[3];
  const extra = sp && sp[4];

  if (entry.type === "boolean") return toggle(label, entry.key, icon);
  if (entry.type === "enum") {
    const f = fmt || ((v) => (entry.options && entry.options[v]) || String(v));
    return submenu(label, icon, Object.keys(entry.options || {}).map((v) => radio(f(v), entry.key, v)), heading(label, sub));
  }
  if (entry.type === "number") {
    if (typeof extra === "number") return { name: label, icon, value: entry.key, stepper: extra };
    const vals = (typeof extra === "string" && getSettingsTables()[extra]) || rangeValuesFor(entry);
    const f = fmt || ((v) => formatRangeVal(v, entry));
    return submenu(label, icon, vals.map((v) => radio(f(v), entry.key, v)), heading(label, sub));
  }
  return null;
}

function phoneSyncLines() {
  const info = getPairingInfo();
  if (!info) return [t("settings.phoneSync.waiting")];
  const lines = [t("settings.phoneSync.intro")];
  const addr = info.urls.filter((u) => !!u)[0];
  if (addr) lines.push(t("settings.phoneSync.address", { url: addr }));
  lines.push(t("settings.phoneSync.code", { code: info.code }));
  return lines;
}

function phoneQrPanel() {
  const content = () => {
    const info = getPairingInfo();
    const addr = info && info.urls.filter((u) => !!u)[0];
    return !info || !addr ? [t("settings.phoneSync.noQr")] : [t("settings.phoneSync.qrHint"), { qrLink: `${addr}/?code=${info.code}` }];
  };
  const title = t("settings.webConfig.qrTitle");
  return { name: title, icon: "SMARTPHONE", value: null, options: { title, subtitle: t("settings.webConfig.qrSubtitle"), content } };
}

function webConfigLines() {
  const st = getServiceStatus();
  if (!st.checked) return [t("settings.status.checking")];
  return st.service ? [t("settings.webConfig.online")].concat(phoneSyncLines()) : [t("settings.webConfig.offline")];
}

function phoneSyncRow(caps) {
  return !caps.hasControlServer ? null : withHint(
    livePanel(
      t("settings.webConfig.title"),
      "PHONELINK",
      t("settings.webConfig.title"),
      t("settings.webConfig.subtitle"),
      webConfigLines,
      refreshStatus,
      [phoneQrPanel()],
    ),
    t("settings.webConfig.rowHint"),
  );
}

function aboutLines() {
  const lines = [t("settings.about.userscript", { version: AXOTUBE_VERSION })];
  const caps = platformCaps();
  if (!caps.hasControlServer && !caps.hasLocalProxy) return lines;
  const st = getServiceStatus();
  if (!st.checked) { lines.push(t("settings.status.checking")); return lines; }
  lines.push(st.service ? t("settings.about.serviceOnline", { version: st.service.version }) : t("settings.about.serviceOffline"));
  lines.push(st.proxy ? t("settings.about.proxyOnline", { version: st.proxy.version }) : t("settings.about.proxyOffline"));
  const b = st.service && st.service.bundle;
  lines.push(!b || !b.current ? t("settings.about.bundleUnknown") : b.available && b.latest ? t("settings.about.bundleUpdate", { current: b.current, latest: b.latest }) : t("settings.about.bundleCurrent", { version: b.current }));
  lines.push(!st.service ? t("settings.about.launchUnknown") : t("settings.about.launchMode", { mode: st.service.launchDebugger ? t("settings.advanced.launch.debuggerShort") : t("settings.advanced.launch.proxyShort") }));
  return lines;
}

function socialsPanel() {
  const mk = (name, icon, hintKey, url) => ({ name, icon, value: null, options: { title: name, subtitle: t(hintKey), content: [t("settings.about.scanMessage", { name }), { qrLink: url }] } });
  const title = t("settings.about.socials.title");
  return submenu(title, "PEOPLE", [mk("GitHub", "PRIVACY_PUBLIC", "settings.about.socials.githubHint", GITHUB_URL), mk("Discord", "COMMENT", "settings.about.socials.discordHint", DISCORD_URL)], heading(title, t("settings.about.socials.subtitle")));
}

function settingsModeRow(isSimple) {
  return { name: t("settings.mode.title"), icon: "SETTINGS", hint: isSimple ? t("settings.mode.simpleHint") : t("settings.mode.advancedHint"), settingsModeToggle: true };
}

function sleepTimerRow() {
  return { name: t("settings.playback.sleepTimer.cycle") + " (" + (typeof getSleepTimerLabel === "function" ? getSleepTimerLabel(t) : "Off") + ")", icon: "TIMER", action: "AXO_CYCLE_SLEEP_TIMER" };
}

function resetSectionRow(sectionId) {
  return { name: t("settings.reset.sectionTitle"), icon: "REPLAY", action: "SETTINGS_RESET_SECTION", actionParams: { section: sectionId } };
}

export function buildSettingsTree() {
  const caps = platformCaps();
  const list = manifestList();

  if (configRead("settingsMode") === "simple") {
    const rows = [settingsModeRow(true), phoneSyncRow(caps)];
    const shownKeys = { settingsMode: 1 };
    for (let i = 0; i < SIMPLE_MODE_ITEMS.length; i++) {
      const key = SIMPLE_MODE_ITEMS[i][0];
      const simpleLabel = SIMPLE_MODE_ITEMS[i][1];
      const entry = manifestSetting(key);
      if (entry && entry.tier === "simple") {
        shownKeys[key] = 1;
        const r = renderManifestSetting(entry, caps, simpleLabel);
        if (r) rows.push(r);
      }
    }
    for (let i = 0; i < list.length; i++) {
      if (list[i].tier === "simple" && !shownKeys[list[i].key]) {
        const r = renderManifestSetting(list[i], caps);
        if (r) rows.push(r);
      }
    }
    rows.push(sleepTimerRow());
    return rows;
  }

  const placed = { settingsMode: 1, userAgentProfile: 1, routeColor: 1, launchToOnStartup: 1, disabledSidebarContents: 1, hideWatchedVideosPages: 1, sponsorBlockManualSkips: 1 };
  const segs = getSegmentTypes();
  for (let i = 0; i < segs.length; i++) placed[segs[i].key] = 1;

  const pick = (k) => { placed[k] = 1; return renderManifestSetting(manifestSetting(k), caps); };
  const picks = (ks) => ks.map(pick);
  const sec = (p, icon, ch) => { const title = t(`${p}.title`); return submenu(title, icon, ch, heading(title, t(`${p}.subtitle`))); };
  const arrSub = (p, key, opts, icon) => { const title = t(`${p}.title`); return { name: title, icon: icon || "TAB_MORE", value: null, arrayToEdit: key, menuHeader: heading(title, t(`${p}.subtitle`)), options: opts }; };
  const renderSection = (secId) => {
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (e.section === secId && !placed[e.key]) {
        placed[e.key] = 1;
        const r = renderManifestSetting(e, caps);
        if (r) out.push(r);
      }
    }
    return out;
  };

  const tables = getSettingsTables();
  const presetColors = manifestThemeColors();

  // 1. Playback
  const qualityFormatSub = sec("settings.submenus.qualityFormat", "VIDEO_QUALITY_4K", picks([
    "preferredVideoQuality",
    "videoPreferredCodec",
    "cinemaZoomMode",
  ]));
  const speedSub = sec("settings.submenus.speed", "SPEED_RUN", picks([
    "videoSpeed",
    "speedSettingsIncrement",
  ]));
  const videoBehaviorSub = sec("settings.submenus.videoBehavior", "REPLAY", picks([
    "enableStartFromZero",
    "enableGoHomeOnVideoEnd",
    "enableReturnDislike",
    "enableExactUploadDate",
    "enableChapterStrip",
    "enablePauseOnBlur",
    "enableAutoResumeOnMenuClose",
    "enableAutoUnstall",
  ]));
  const playerButtonsSub = sec("settings.submenus.playerButtons", "EQUALIZER", picks([
    "enablePatchingVideoPlayer",
    "enableSpeedControlsButton",
    "enableLoopButton",
    "enableChaptersButton",
    "enableCinemaZoomButton",
    "enablePreviousNextButtons",
    "enableMPButton",
    "enableSwapMPWithPIP",
    "enableSuperThanksButton",
    "enableRemainingTime",
  ]));
  const liveStreamsSub = sec("settings.submenus.liveStreams", "LIVE", picks([
    "enableCompactLiveChat",
    "hideLiveSuperChats",
    "hideLivePolls",
  ]));
  const oledScreenOffSub = sec("settings.submenus.oledScreenOff", "HEADSET", picks([
    "enableAudioOnlyMode",
    "audioModeShowClock",
    "audioModeDropVideoQuality",
  ]));
  const sleepTimerSub = sec("settings.submenus.sleepTimer", "TIMER", [
    sleepTimerRow(),
    pick("sleepTimerExitApp"),
  ]);
  const playbackSection = sec("settings.sections.playback", "VIDEO_QUALITY", [
    qualityFormatSub,
    speedSub,
    videoBehaviorSub,
    playerButtonsSub,
    liveStreamsSub,
    oledScreenOffSub,
    sleepTimerSub,
    ...renderSection("playback"),
    resetSectionRow("playback"),
  ]);

  // 2. Ads & SponsorBlock
  const sponsorBlockSub = sec("settings.submenus.sponsorBlock", "SPONSORSHIP_STAR", [
    pick("enableSponsorBlock"),
    configRead("enableSponsorBlock")
      ? sec("settings.ads.segmentTypes", "FILTER", segs.map((e) => ({ name: t(`settings.ads.segments.${e.type}`), icon: e.icon, segment: e.type })))
      : null,
    ...picks([
      "enableSponsorBlockBar",
      "enableSponsorBlockToasts",
      "enableSponsorBlockUndoSkip",
      "enableSponsorBlockFullBadge",
      "enableSponsorBlockHighlight",
      "enableSponsorBlockSubmit",
    ]),
  ]);
  const aiClutterSub = sec("settings.submenus.aiClutter", "SLASH_CIRCLE_LEFT", picks([
    "hideAskAiButton",
    "hideAiDisclosedVideos",
    "enableHideEndScreenCards",
  ]));
  const adsSection = sec("settings.sections.ads", "HEALTH_AND_SAFETY", [
    ...picks(["enableAdBlock", "enablePaidPromotionOverlay"]),
    sponsorBlockSub,
    aiClutterSub,
    ...renderSection("ads"),
    resetSectionRow("ads"),
  ]);

  // 3. Home & Browsing
  const watchedPagesNode = isDependencyMet(manifestSetting("hideWatchedVideosPages"))
    ? arrSub("settings.browsing.hideWatched.pages", "hideWatchedVideosPages", tables.watchedPages, "BOOKMARK")
    : null;
  const watchedSub = sec("settings.browsing.hideWatched", "WATCH_HISTORY", [
    ...picks(["watchedVideosMode", "hideWatchedVideosThreshold", "separateWatchedShelf"]),
    watchedPagesNode,
  ]);
  const deArrowSub = sec("settings.submenus.deArrow", "SPARKLE", picks([
    "enableDeArrowTitles",
    "enableDeArrowThumbnails",
    "enableDeArrowPeek",
  ]));
  const hoverPreviewsSub = sec("settings.submenus.hoverPreviews", "MULTIVIEW", picks([
    "enablePreviews",
    "previewLengthSeconds",
    "previewMaxQuality",
    "previewSound",
  ]));
  const thumbnailsSub = sec("settings.submenus.thumbnails", "VIDEO_QUALITY", picks([
    "enableHqThumbnails",
    "hqThumbnailQuality",
  ]));
  const homeFeedSub = sec("settings.submenus.homeFeed", "HOME", [
    sec("settings.home.startup", "HOME", tables.startupPages),
    { name: t("settings.home.refreshFeed"), icon: "REPLAY", action: "AXO_REFRESH_FEED" },
    ...picks([
      "reloadHomeOnStartup",
      "removeLiveVideos",
      "removeTopLiveGames",
      "removeMostRelevant",
    ]),
  ]);
  const sidebarSub = sec("settings.submenus.sidebar", "TAB_LIBRARY", [
    ...picks([
      "sortSubscriptionsByAlphabet",
      "disableChannelsOnSidebar",
    ]),
    arrSub("settings.home.sidebarItems", "disabledSidebarContents", tables.sidebarItems, "TAB_MORE"),
  ]);
  const browseSection = sec("settings.sections.browse", "EXPLORE", [
    pick("enableShorts"),
    watchedSub,
    deArrowSub,
    hoverPreviewsSub,
    thumbnailsSub,
    homeFeedSub,
    sidebarSub,
    ...renderSection("browse"),
    resetSectionRow("browse"),
  ]);

  // 4. Subtitles & Language
  const subtitlesSection = sec("settings.sections.subtitles", "CLOSED_CAPTION", [
    sec("settings.submenus.autoSubtitles", "CAPTIONS", picks([
      "enableAutoSubtitles",
      "autoSubtitleLanguage",
      "autoSubtitleAllowAuto",
      "autoSubtitleForceEnglishAuto",
    ])),
    sec("settings.submenus.originalLanguage", "TRANSLATE", picks([
      "enableNoTranslationAudio",
      "enableNoTranslationTitles",
    ])),
    sec("settings.submenus.translateMenu", "LANGUAGE", picks([
      "enableShowUserLanguage",
      "enableShowOtherLanguages",
    ])),
    ...renderSection("subtitles"),
    resetSectionRow("subtitles"),
  ]);

  // 5. Remote & Controls
  const remoteButtonItems = picks([
    "remoteKeyRed",
    "remoteKeyGreen",
    "remoteKeyYellow",
    "remoteKeyBlue",
    "remoteKeyInfo",
    "remoteKeyChannelUp",
    "remoteKeyChannelDown",
  ]);
  const magicRemoteItems = picks([
    "webosWheelAction",
    "enableWebosPointerAutoHide",
  ]);
  const remoteSection = sec("settings.sections.remote", "SETTINGS_REMOTE", [
    ...picks(["enableOnePressMode", "enableLongPress", "numberKeyMode"]),
    remoteButtonItems.some(Boolean) ? sec("settings.submenus.remoteButtons", "GAMEPAD", remoteButtonItems) : null,
    magicRemoteItems.some(Boolean) ? sec("settings.submenus.lgMagicRemote", "SETTINGS_REMOTE", magicRemoteItems) : null,
    ...renderSection("remote"),
    resetSectionRow("remote"),
  ]);

  // 6. Look & Comfort
  const themeColorsSub = sec("settings.submenus.themeColors", "LENS_BLUE", [
    pick("themePreset"),
    sec("settings.appearance.theme.background", "LENS_BLACK", [
      pick("useCustomBackground"),
      ...manifestEnum("themePreset").map((n) => radio(t(`settings.appearance.colors.${n}`), "routeColor", presetColors[n])),
    ]),
    pick("textTheme"),
  ]);
  const clockSub = sec("settings.submenus.onScreenClock", "SCHEDULE", picks([
    "clockMode",
    "clockOnlyWhenPaused",
    "clockFormat",
    "clockPosition",
    "clockShowSeconds",
  ]));
  const dimmingSub = sec("settings.submenus.idleDimming", "VISIBILITY_OFF", picks([
    "enableScreenDimming",
    "dimmingTimeout",
    "dimmingOpacity",
  ]));
  const sidePanelSub = sec("settings.submenus.sidePanel", "SCREEN_SWITCH", picks([
    "enablePanelShrink",
    "panelShrinkPercent",
  ]));
  const appearanceSection = sec("settings.sections.appearance", "AUTO_AWESOME", [
    themeColorsSub,
    clockSub,
    dimmingSub,
    sidePanelSub,
    ...picks([
      "enableReducedThumbnailBrightness",
      "enableYouThereRenderer",
    ]),
    ...renderSection("appearance"),
    resetSectionRow("appearance"),
  ]);

  // 7. Profiles & Casting
  const whosWatchingSub = sec("settings.submenus.whosWatching", "ACCOUNT_CIRCLE", picks([
    "enableWhoIsWatchingMenu",
    "permanentlyEnableWhoIsWatchingMenu",
    "enableWhosWatchingMenuOnAppExit",
    "enableAutoSelectProfileOnLaunch",
  ]));
  const accountSection = sec("settings.sections.account", "SWITCH_ACCOUNTS", [
    whosWatchingSub,
    pick("enableSigninReminder"),
    !caps.hasControlServer ? null : { name: t("settings.system.restartCast"), icon: "CAST_ICON", action: "AXO_CAST_RESTART" },
    ...renderSection("account"),
    resetSectionRow("account"),
  ]);

  // 8. TV & System
  const speedMemorySub = sec("settings.submenus.speedMemory", "SPARK", picks([
    "enablePerformanceMode",
    "enableLowMemoryMode",
    "enableReducedMotion",
    "enableFixedUI",
    "prefetchContinuations",
    "stripTrackingParams",
    "blockViewStatsTelemetry",
    "blockEventLogging",
  ]));
  const updaterRow = pick("enableUpdater");
  const updatesSub = !caps.hasNativeUpdater ? null : submenu(
    t("settings.system.updates.title"),
    "SYSTEM_UPDATE",
    [{ name: t("settings.system.updates.checkNow"), icon: "SYSTEM_UPDATE", action: "CHECK_FOR_UPDATES" }, updaterRow],
    heading(t("settings.system.updates.title"), t("settings.system.updates.subtitle", { version: AXOTUBE_VERSION })),
  );
  const userAgentEntry = manifestSetting("userAgentProfile");
  const userAgentSub = isSettingAllowed(userAgentEntry, caps)
    ? sec("settings.advanced.userAgent", "LANGUAGE", [
      radio(t("settings.advanced.userAgent.samsung"), "userAgentProfile", "samsung", ["auto"]),
      radio(t("settings.advanced.userAgent.android"), "userAgentProfile", "android"),
    ])
    : null;
  const isWebosRuntime = typeof isWebOS === "function" && isWebOS();
  const launchSub = (caps.supportsUserAgentOverride === false || isWebosRuntime)
    ? null
    : !caps.hasControlServer ? null : submenu(
      t("settings.advanced.launch.title"),
      "CAST_MOBILE",
      [launchChoice(t("settings.advanced.launch.proxy"), "TV", false), launchChoice(t("settings.advanced.launch.debugger"), "SETTINGS_REMOTE", true)],
      heading(t("settings.advanced.launch.title"), t("settings.advanced.launch.subtitle")),
      refreshStatus,
    );
  const tvExtrasItems = [
    pick("enableTizenSmartHubPreview"),
    pick("enableTizenScreenWake"),
    userAgentSub,
    launchSub,
    pick("enableWebosNativeToasts"),
    pick("enableWebosExperimentalSpeed"),
    pick("enableWebosHardwareScreenOff"),
    pick("enableAndroidHomeChannel"),
    pick("enableAndroidSystemPip"),
    pick("enableAndroidBackgroundAudio"),
    pick("autoFrameRate"),
    pick("autoFrameRatePauseVideoFor"),
  ];
  const tvExtrasSub = tvExtrasItems.some(Boolean) ? sec("settings.submenus.tvExtras", "YOUTUBE_TV", tvExtrasItems) : null;
  const experimentalSub = sec("settings.submenus.experimental", "IMPROVE_YOUTUBE", picks([
    "enableExperimentalResolution",
    "experimentalMaxResolution",
    "enableDebugLogs",
  ]));
  const resetAllTitle = t("settings.reset.allTitle");
  const resetAllSub = submenu(
    resetAllTitle,
    "TRASH",
    [
      { name: t("settings.reset.confirmAll"), icon: "TRASH", action: "SETTINGS_RESET_ALL" },
      { name: t("settings.reset.cancel"), icon: "UNDO", cancelPopup: true },
    ],
    heading(resetAllTitle, t("settings.reset.allSubtitle")),
  );
  const systemSection = sec("settings.sections.system", "TV", [
    speedMemorySub,
    updatesSub,
    tvExtrasSub,
    experimentalSub,
    !caps.hasLocalProxy ? null : { name: t("settings.advanced.diagnostics.title"), icon: "BUG_REPORT", action: "SETTINGS_OPEN_DIAGNOSTICS" },
    !(typeof isSafeModeActive === "function" && isSafeModeActive()) ? null : { name: "Exit Safe Mode", icon: "REPLAY", action: "AXO_EXIT_SAFE_MODE" },
    { name: t("settings.system.reload"), icon: "YT_OUTLINE_ARROW_REPEAT_1_24", action: "AXO_RELOAD_PAGE" },
    pick("showWelcomeToast"),
    ...renderSection("system"),
    resetSectionRow("system"),
    resetAllSub,
  ]);

  return [
    settingsModeRow(false),
    phoneSyncRow(caps),
    playbackSection,
    adsSection,
    browseSection,
    subtitlesSection,
    remoteSection,
    appearanceSection,
    accountSection,
    systemSection,
    livePanel(t("settings.about.title"), "INFO", t("settings.about.title"), t("settings.about.subtitle"), aboutLines, refreshStatus, [socialsPanel()]),
    !caps.hasControlServer ? null : { text: t("settings.moreOnWeb.text") },
  ];
}
