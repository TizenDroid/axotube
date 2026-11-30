// Declarative manifest-driven TV settings tree builder, capability gating,
// option label formatting, and live info panel data providers.
import { nativeHost } from "../../shared/nativeHost.js";
import { getPlatformCapabilities } from "../../platforms/index.js";
import AXOTUBE_VERSION from "../../version.js";
import { isSafeModeActive } from "../bootLoader.js";
import { t } from "../../translations/t.js";
import settingsManifest from "../../../settings-manifest.json";
import { configRead } from "../../config.js";
import { writeClientSetting } from "../../shared/clientSettings.js";
import { getPairingInfo } from "../../shared/pairingInfo.js";
import { getServiceStatus, refreshStatus } from "../../shared/serviceStatus.js";

export const GITHUB_URL = "https://github.com/TizenDroid/axotube";
export const DISCORD_URL = "https://discord.gg/UDb8nak5YD";
// The service's diagnostics page on the proxy, the same page the red key opens on the splash.
export const DIAGNOSTICS_URL = "http://127.0.0.1:8081/axotube/diagnostics";

// ── Manifest accessors (single source of truth) ─────────────────────────────
export function manifestRef() {
  if (typeof settingsManifest !== "undefined" && settingsManifest) return settingsManifest;
  if (typeof configSchema !== "undefined" && configSchema) return configSchema;
  return { settings: {}, enums: {}, ranges: {}, themePresetColors: {} };
}

export function manifestSetting(key) {
  const m = manifestRef();
  return (m.settings && m.settings[key]) || null;
}

export function manifestEnum(key, fallback) {
  const s = manifestSetting(key);
  if (s && Array.isArray(s.enum)) return s.enum;
  const m = manifestRef();
  if (m.enums && Array.isArray(m.enums[key])) return m.enums[key];
  return fallback || [];
}

export function manifestRange(key) {
  const s = manifestSetting(key);
  if (s && typeof s.min === "number" && typeof s.max === "number") return [s.min, s.max];
  const m = manifestRef();
  return (m.ranges && m.ranges[key]) || null;
}

export function manifestThemeColors() {
  const m = manifestRef();
  return m.themePresetColors || {};
}

// Each segment type has one enable key. Whether it is shown as a skip button
// (listed in sponsorBlockManualSkips) is a separate flag, so the mode is derived
// from both.
export const SEGMENT_TYPES = [
  { type: "sponsor", key: "enableSponsorBlockSponsor", icon: "MONEY_HEART" },
  { type: "intro", key: "enableSponsorBlockIntro", icon: "PLAY_CIRCLE" },
  { type: "outro", key: "enableSponsorBlockOutro", icon: "PAUSE" },
  { type: "interaction", key: "enableSponsorBlockInteraction", icon: "SUBSCRIBE" },
  { type: "selfpromo", key: "enableSponsorBlockSelfPromo", icon: "BROADCAST" },
  { type: "preview", key: "enableSponsorBlockPreview", icon: "PLAY_ARROW_CIRCLE" },
  { type: "filler", key: "enableSponsorBlockFiller", icon: "TIMER" },
  { type: "music_offtopic", key: "enableSponsorBlockMusicOfftopic", icon: "MUSIC" },
];

export const SEGMENT_NEXT_MODE = { skip: "show", show: "off", off: "skip" };

const SPEED_STEPS = [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5];
const PAUSE_SECONDS = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];
const WATCHED_THRESHOLDS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
const DIM_TIMEOUTS = [10, 20, 30, 60, 120, 180, 240, 300];
const DIM_OPACITIES = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];

// YouTube section names are shown as YouTube spells them, so they stay untranslated.
const SIDEBAR_ITEMS = [
  { name: "Search", icon: "SEARCH" },
  { name: "Home", icon: "WHAT_TO_WATCH" },
  { name: "Sports", icon: "TROPHY" },
  { name: "News", icon: "NEWS" },
  { name: "Music", icon: "YOUTUBE_MUSIC" },
  { name: "Podcasts", icon: "BROADCAST" },
  { name: "Movies & TV", icon: "CLAPPERBOARD" },
  { name: "Live", icon: "LIVE" },
  { name: "Gaming", icon: "GAMING" },
  { name: "Subscriptions", icon: "SUBSCRIPTIONS" },
  { name: "Library", icon: "TAB_LIBRARY" },
  { name: "More", icon: "TAB_MORE" },
];

function browseValue(browseId) {
  return JSON.stringify({ browseEndpoint: { browseId } });
}

const STARTUP_PAGES = [
  { name: "Search", icon: "SEARCH", value: JSON.stringify({ searchEndpoint: { query: "" } }) },
  { name: "Home", icon: "WHAT_TO_WATCH", value: browseValue("FEtopics") },
  { name: "Sports", icon: "TROPHY", value: browseValue("FEtopics_sports") },
  { name: "News", icon: "NEWS", value: browseValue("FEtopics_news") },
  { name: "Music", icon: "YOUTUBE_MUSIC", value: browseValue("FEtopics_music") },
  { name: "Podcasts", icon: "BROADCAST", value: browseValue("FEtopics_podcasts") },
  { name: "Movies & TV", icon: "CLAPPERBOARD", value: browseValue("FEtopics_movies") },
  { name: "Gaming", icon: "GAMING", value: browseValue("FEtopics_gaming") },
  { name: "Live", icon: "LIVE", value: browseValue("FEtopics_live") },
  { name: "Subscriptions", icon: "SUBSCRIPTIONS", value: browseValue("FEsubscriptions") },
  { name: "Library", icon: "TAB_LIBRARY", value: browseValue("FElibrary") },
  { name: "More", icon: "TAB_MORE", value: browseValue("FEtopics_more") },
];

export function segmentEntry(type) {
  for (let i = 0; i < SEGMENT_TYPES.length; i++) {
    if (SEGMENT_TYPES[i].type === type) return SEGMENT_TYPES[i];
  }
  return null;
}

export function segmentMode(type) {
  const entry = segmentEntry(type);
  if (!entry || !configRead(entry.key)) return "off";
  const manual = configRead("sponsorBlockManualSkips") || [];
  return manual.indexOf(type) !== -1 ? "show" : "skip";
}

export function writeSegmentMode(type, mode) {
  const entry = segmentEntry(type);
  if (!entry) return;
  const wantEnabled = mode !== "off";
  if (!!configRead(entry.key) !== wantEnabled) {
    writeClientSetting(entry.key, "boolValue", wantEnabled);
  }
  const manual = configRead("sponsorBlockManualSkips") || [];
  const isManual = manual.indexOf(type) !== -1;
  if (isManual !== (mode === "show")) {
    writeClientSetting("sponsorBlockManualSkips", "arrayValue", type);
  }
}

export function secondsLabel(count) {
  return t("settings.seconds", { count });
}

export function dimLabel(seconds) {
  return seconds >= 60 ? t("settings.minutes", { count: seconds / 60 }) : secondsLabel(seconds);
}

// ── Declarative node builders ────────────────────────────────────────────────
function toggle(name, key, icon, hint) {
  return { name, icon, value: key, hint };
}

function radio(name, key, value, also) {
  return { name, key, value, also };
}

function submenu(name, icon, options, menuHeader, refresh) {
  return { name, icon, value: null, menuHeader, options, refresh };
}

function heading(title, subtitle) {
  return { title, subtitle };
}

function livePanel(name, icon, title, subtitle, content, refresh, links) {
  return { name, icon, value: null, options: { title, subtitle, content, links }, refresh };
}

function withHint(node, hint) {
  node.hint = hint;
  return node;
}

function launchChoice(name, icon, debuggerOn) {
  return { name, icon, launchDebugger: debuggerOn };
}

function capabilityAllowed(key, caps) {
  const def = manifestSetting(key);
  if (!def || !def.requiresCapability) return true;
  if (def.requiresCapability === "supportsFrameRateSwitch") return frameRateSupported();
  return caps[def.requiresCapability] !== false;
}

// Declaratively builds a radio submenu from manifest enum values or an explicit value list.
function manifestSelectSubmenu(key, titleKey, subtitleKey, icon, formatLabel, valuesOverride) {
  const values = valuesOverride || manifestEnum(key);
  const title = t(titleKey);
  return submenu(
    title,
    icon,
    values.map((val) => radio(formatLabel(val), key, val)),
    heading(title, t(subtitleKey)),
  );
}

// Declaratively builds a toggle row gated by manifest capability requirements.
function manifestToggle(key, labelKey, icon, caps, hintKey) {
  if (!capabilityAllowed(key, caps)) return null;
  return toggle(t(labelKey), key, icon, hintKey ? t(hintKey) : undefined);
}

function manifestStepper(key, labelKey, icon, step) {
  return { name: t(labelKey), icon, value: key, stepper: step };
}

// ── Live info panels & platform capabilities ─────────────────────────────────
function phoneSyncLines() {
  const info = getPairingInfo();
  if (!info) return [t("settings.phoneSync.waiting")];
  const lines = [t("settings.phoneSync.intro")];
  const address = info.urls.filter((url) => !!url)[0];
  if (address) lines.push(t("settings.phoneSync.address", { url: address }));
  lines.push(t("settings.phoneSync.code", { code: info.code }));
  return lines;
}

function phoneQrLines() {
  const info = getPairingInfo();
  const address = info && info.urls.filter((url) => !!url)[0];
  if (!info || !address) return [t("settings.phoneSync.noQr")];
  return [t("settings.phoneSync.qrHint"), { qrLink: `${address}/?code=${info.code}` }];
}

function phoneQrPanel() {
  return {
    name: t("settings.webConfig.qrTitle"),
    icon: "SMARTPHONE",
    value: null,
    options: { title: t("settings.webConfig.qrTitle"), subtitle: t("settings.webConfig.qrSubtitle"), content: phoneQrLines },
  };
}

function webConfigLines() {
  const status = getServiceStatus();
  if (!status.checked) return [t("settings.status.checking")];
  if (!status.service) return [t("settings.webConfig.offline")];
  return [t("settings.webConfig.online")].concat(phoneSyncLines());
}

function bundleLine(status) {
  const bundle = status.service && status.service.bundle;
  if (!bundle || !bundle.current) return t("settings.about.bundleUnknown");
  if (bundle.available && bundle.latest) {
    return t("settings.about.bundleUpdate", { current: bundle.current, latest: bundle.latest });
  }
  return t("settings.about.bundleCurrent", { version: bundle.current });
}

function launchLine(status) {
  if (!status.service) return t("settings.about.launchUnknown");
  const mode = status.service.launchDebugger
    ? t("settings.advanced.launch.debuggerShort")
    : t("settings.advanced.launch.proxyShort");
  return t("settings.about.launchMode", { mode });
}

export function platformCaps() {
  if (typeof getPlatformCapabilities === "function") {
    return getPlatformCapabilities();
  }
  const webos = typeof isWebOS === "function" ? isWebOS() : false;
  return {
    hasLocalProxy: !webos,
    hasControlServer: !webos,
    hasNativeUpdater: !webos,
    hasDialCasting: true,
    supportsUserAgentOverride: !webos,
    hasHardwareBackKey: true,
  };
}

function aboutLines() {
  const lines = [t("settings.about.userscript", { version: AXOTUBE_VERSION })];
  const caps = platformCaps();
  if (!caps.hasControlServer && !caps.hasLocalProxy) return lines;
  const status = getServiceStatus();
  if (!status.checked) {
    lines.push(t("settings.status.checking"));
    return lines;
  }
  lines.push(
    status.service
      ? t("settings.about.serviceOnline", { version: status.service.version })
      : t("settings.about.serviceOffline"),
  );
  lines.push(
    status.proxy
      ? t("settings.about.proxyOnline", { version: status.proxy.version })
      : t("settings.about.proxyOffline"),
  );
  lines.push(bundleLine(status));
  lines.push(launchLine(status));
  return lines;
}

function socialsPanel() {
  const mkSocial = (name, icon, hintKey, url) => ({
    name,
    icon,
    value: null,
    options: {
      title: name,
      subtitle: t(hintKey),
      content: [t("settings.about.scanMessage", { name }), { qrLink: url }],
    },
  });
  return submenu(
    t("settings.about.socials.title"),
    "PEOPLE",
    [
      mkSocial("GitHub", "PRIVACY_PUBLIC", "settings.about.socials.githubHint", GITHUB_URL),
      mkSocial("Discord", "COMMENT", "settings.about.socials.discordHint", DISCORD_URL),
    ],
    heading(t("settings.about.socials.title"), t("settings.about.socials.subtitle")),
  );
}

function frameRateSupported() {
  const host = nativeHost();
  if (host && host.SetFrameRate) return true;
  const caps = platformCaps();
  return !!(caps && caps.supportsFrameRateSwitch);
}

// ── Declarative TV settings tree (manifest + capability driven) ──────────────
export function buildSettingsTree() {
  const caps = platformCaps();
  const presetNames = manifestEnum("themePreset", [
    "default", "black", "darkGray", "charcoal", "navy", "darkRed", "darkGreen", "darkPurple",
  ]);
  const presetColors = manifestThemeColors();

  return [
    submenu(
      t("settings.playback.title"),
      "PLAY_CIRCLE",
      [
        manifestSelectSubmenu(
          "preferredVideoQuality",
          "settings.playback.quality.title",
          "settings.playback.quality.subtitle",
          "VIDEO_QUALITY",
          (q) => (q === "auto" ? t("settings.common.auto") : q),
        ),
        manifestSelectSubmenu(
          "videoPreferredCodec",
          "settings.playback.codec.title",
          "settings.playback.codec.subtitle",
          "VIDEO_QUALITY",
          (c) => (c === "any" ? t("settings.common.any") : c.toUpperCase()),
        ),
        manifestSelectSubmenu(
          "speedSettingsIncrement",
          "settings.playback.speedStep.title",
          "settings.playback.speedStep.subtitle",
          "SLOW_MOTION_VIDEO",
          (s) => `${s}x`,
          SPEED_STEPS,
        ),
        frameRateSupported()
          ? submenu(
              t("settings.playback.frameRate.title"),
              "SYNC",
              [
                manifestToggle("autoFrameRate", "settings.playback.frameRate.match", "SCREEN_SWITCH", caps),
                submenu(
                  t("settings.playback.frameRate.pause.title"),
                  "TIMER",
                  PAUSE_SECONDS.map((s) => radio(secondsLabel(s), "autoFrameRatePauseVideoFor", s * 1000)),
                  heading(t("settings.playback.frameRate.pause.title"), t("settings.playback.frameRate.pause.subtitle")),
                ),
              ],
              heading(t("settings.playback.frameRate.title"), t("settings.playback.frameRate.subtitle")),
            )
          : null,
        submenu(
          t("settings.playback.captions.title"),
          "CAPTIONS",
          [
            manifestToggle("enableAutoSubtitles", "settings.playback.captions.onByDefault", "CLOSED_CAPTION_SELECTED", caps),
            manifestSelectSubmenu(
              "autoSubtitleLanguage",
              "settings.playback.captions.language.title",
              "settings.playback.captions.language.subtitle",
              "TRANSLATE",
              (code) => t(`settings.playback.languages.${code}`),
            ),
            manifestToggle("autoSubtitleAllowAuto", "settings.playback.captions.allowAuto", "SPARKLE", caps),
            manifestToggle("autoSubtitleForceEnglishAuto", "settings.playback.captions.forceEnglishAuto", "CLOSED_CAPTION_SELECTED", caps),
            manifestToggle("enableShowUserLanguage", "settings.playback.captions.myLanguage", "LANGUAGE", caps),
            manifestToggle("enableShowOtherLanguages", "settings.playback.captions.otherLanguages", "TRANSLATE", caps),
          ],
          heading(t("settings.playback.captions.title"), t("settings.playback.captions.subtitle")),
        ),
        submenu(
          t("settings.playback.panelShrink.title"),
          "COMMENT",
          [
            manifestToggle("enablePanelShrink", "settings.playback.panelShrink.on", "COMMENT", caps),
            manifestSelectSubmenu(
              "panelShrinkPercent",
              "settings.playback.panelShrink.size.title",
              "settings.playback.panelShrink.size.subtitle",
              "VIDEO_QUALITY",
              (pct) => `${pct}%`,
            ),
          ],
          heading(t("settings.playback.panelShrink.title"), t("settings.playback.panelShrink.subtitle")),
        ),
        manifestToggle("enablePauseOnBlur", "settings.playback.pauseInBackground", "PAUSE", caps),
        manifestToggle("enableAutoResumeOnMenuClose", "settings.playback.autoResumeOnMenuClose", "PLAY_ARROW_CIRCLE", caps),
        manifestToggle("enableRemainingTime", "settings.playback.remainingTime", "TIMER", caps),
        manifestToggle("enableReturnDislike", "settings.playback.returnDislike", "DISLIKE", caps),
        manifestToggle("enableAndroidSystemPip", "settings.playback.androidSystemPip", "SCREEN_SWITCH", caps),
        submenu(
          t("settings.playback.live.title"),
          "LIVE",
          [
            manifestToggle("enableLiveEdgeSync", "settings.playback.live.edgeSync", "LIVE", caps),
            manifestToggle("enableCompactLiveChat", "settings.playback.live.compactChat", "COMMENT", caps),
            manifestToggle("hideLiveSuperChats", "settings.playback.live.hideSuperChats", "VISIBILITY_OFF", caps),
            manifestToggle("hideLivePolls", "settings.playback.live.hidePolls", "VISIBILITY_OFF", caps),
          ],
          heading(t("settings.playback.live.title"), t("settings.playback.live.subtitle")),
        ),
        submenu(
          t("settings.playback.audioMode.title"),
          "EYE_OFF",
          [
            manifestToggle("enableAudioOnlyMode", "settings.playback.audioMode.enable", "EYE_OFF", caps),
            manifestToggle("audioModeShowClock", "settings.playback.audioMode.showClock", "SCHEDULE", caps),
            manifestToggle("audioModeDropVideoQuality", "settings.playback.audioMode.dropQuality", "VIDEO_QUALITY", caps),
          ],
          heading(t("settings.playback.audioMode.title"), t("settings.playback.audioMode.subtitle")),
        ),
      ],
      heading(t("settings.playback.title"), t("settings.playback.subtitle")),
    ),
    submenu(
      t("settings.playerControls.title"),
      "SETTINGS_REMOTE",
      [
        manifestToggle("enablePatchingVideoPlayer", "settings.playerControls.customize", "EDIT", caps, "settings.playerControls.hints.customize"),
        manifestToggle("enablePreviousNextButtons", "settings.playerControls.previousNext", "SKIP_NEXT", caps, "settings.playerControls.hints.previousNext"),
        manifestToggle("enableSpeedControlsButton", "settings.playerControls.speed", "SLOW_MOTION_VIDEO", caps, "settings.playerControls.hints.speed"),
        manifestToggle("enableSuperThanksButton", "settings.playerControls.superThanks", "HANDS_HEART", caps, "settings.playerControls.hints.superThanks"),
        manifestToggle("enableMPButton", "settings.playerControls.miniPlayer", "MULTIVIEW", caps, "settings.playerControls.hints.miniPlayer"),
        manifestToggle("enableSwapMPWithPIP", "settings.playerControls.pipInsteadOfMini", "SCREEN_SWITCH", caps, "settings.playerControls.hints.pipInsteadOfMini"),
        manifestToggle("enablePaidPromotionOverlay", "settings.ads.paidPromotion", "PAID", caps, "settings.playerControls.hints.paidPromotion"),
        manifestToggle("enableOnePressMode", "settings.playerControls.onePress", "SPACE_BAR", caps, "settings.playerControls.hints.onePress"),
        caps.supportsColorKeys || caps.supportsExtendedRemoteKeys
          ? submenu(
              t("settings.remoteShortcuts.title"),
              "SETTINGS_REMOTE",
              [
                capabilityAllowed("remoteKeyRed", caps)
                  ? manifestSelectSubmenu("remoteKeyRed", "settings.remoteShortcuts.red", "settings.remoteShortcuts.chooseAction", "LENS_RED", (a) => t(`settings.remoteShortcuts.actions.${a}`))
                  : null,
                capabilityAllowed("remoteKeyGreen", caps)
                  ? manifestSelectSubmenu("remoteKeyGreen", "settings.remoteShortcuts.green", "settings.remoteShortcuts.chooseAction", "LENS_GREEN", (a) => t(`settings.remoteShortcuts.actions.${a}`))
                  : null,
                capabilityAllowed("remoteKeyYellow", caps)
                  ? manifestSelectSubmenu("remoteKeyYellow", "settings.remoteShortcuts.yellow", "settings.remoteShortcuts.chooseAction", "LENS_YELLOW", (a) => t(`settings.remoteShortcuts.actions.${a}`))
                  : null,
                capabilityAllowed("remoteKeyBlue", caps)
                  ? manifestSelectSubmenu("remoteKeyBlue", "settings.remoteShortcuts.blue", "settings.remoteShortcuts.chooseAction", "LENS_BLUE", (a) => t(`settings.remoteShortcuts.actions.${a}`))
                  : null,
                capabilityAllowed("remoteKeyInfo", caps)
                  ? manifestSelectSubmenu("remoteKeyInfo", "settings.remoteShortcuts.info", "settings.remoteShortcuts.chooseAction", "INFO", (a) => t(`settings.remoteShortcuts.actions.${a}`))
                  : null,
                capabilityAllowed("remoteKeyChannelUp", caps)
                  ? manifestSelectSubmenu("remoteKeyChannelUp", "settings.remoteShortcuts.channelUp", "settings.remoteShortcuts.chooseAction", "SKIP_NEXT", (a) => t(`settings.remoteShortcuts.actions.${a}`))
                  : null,
                capabilityAllowed("remoteKeyChannelDown", caps)
                  ? manifestSelectSubmenu("remoteKeyChannelDown", "settings.remoteShortcuts.channelDown", "settings.remoteShortcuts.chooseAction", "SKIP_PREVIOUS", (a) => t(`settings.remoteShortcuts.actions.${a}`))
                  : null,
              ],
              heading(t("settings.remoteShortcuts.title"), t("settings.remoteShortcuts.subtitle")),
            )
          : null,
        caps.supportsMagicRemote || caps.supportsNativeToast
          ? submenu(
              t("settings.webos.title"),
              "SETTINGS_REMOTE",
              [
                capabilityAllowed("webosWheelAction", caps)
                  ? manifestSelectSubmenu("webosWheelAction", "settings.webos.wheelAction", "settings.webos.wheelActionSubtitle", "SETTINGS_REMOTE", (v) => t(`settings.webos.wheelOptions.${v}`))
                  : null,
                manifestToggle("enableWebosPointerAutoHide", "settings.webos.pointerAutoHide", "VISIBILITY_OFF", caps),
                manifestToggle("enableWebosNativeToasts", "settings.webos.nativeToasts", "INFO", caps),
              ],
              heading(t("settings.webos.title"), t("settings.webos.subtitle")),
            )
          : null,
      ],
      heading(t("settings.playerControls.title"), t("settings.playerControls.subtitle")),
    ),
    submenu(
      t("settings.ads.title"),
      "SLASH_CIRCLE_LEFT",
      [
        manifestToggle("enableAdBlock", "settings.ads.blockAds", "HEALTH_AND_SAFETY", caps),
        manifestToggle("blockViewStatsTelemetry", "settings.ads.viewStats", "HEALTH_AND_SAFETY", caps),
        manifestToggle("blockEventLogging", "settings.ads.eventLogging", "HEALTH_AND_SAFETY", caps),
        manifestToggle("removeLiveVideos", "settings.ads.liveVideos", "VISIBILITY_OFF", caps),
        manifestToggle("removeTopLiveGames", "settings.ads.topLiveGames", "VISIBILITY_OFF", caps),
        manifestToggle("removeMostRelevant", "settings.ads.mostRelevant", "VISIBILITY_OFF", caps),
        manifestToggle("enableSponsorBlock", "settings.ads.sponsorBlock", "SPONSORSHIP_STAR", caps),
        submenu(
          t("settings.ads.segmentTypes.title"),
          "SETTINGS",
          SEGMENT_TYPES.map((entry) => ({
            name: t(`settings.ads.segments.${entry.type}`),
            icon: entry.icon,
            segment: entry.type,
          })),
          heading(t("settings.ads.segmentTypes.title"), t("settings.ads.segmentTypes.subtitle")),
        ),
        manifestToggle("enableSponsorBlockHighlight", "settings.ads.highlightButton", "STAR", caps),
        manifestToggle("enableSponsorBlockToasts", "settings.ads.notices", "INFO", caps),
        manifestToggle("enableSponsorBlockBar", "settings.ads.progressBar", "PROGRESS_ACTIVITY", caps),
        manifestToggle("enableSponsorBlockUndoSkip", "settings.ads.undoSkip", "REPLAY", caps),
        manifestToggle("enableSponsorBlockFullBadge", "settings.ads.fullBadge", "PAID", caps),
      ],
      heading(t("settings.ads.title"), t("settings.ads.subtitle")),
    ),
    submenu(
      t("settings.browsing.title"),
      "EXPLORE",
      [
        submenu(
          t("settings.browsing.thumbnails.title"),
          "EYE",
          [
            manifestToggle("enableHqThumbnails", "settings.browsing.hqThumbnails", "VIDEO_QUALITY", caps),
            manifestSelectSubmenu(
              "hqThumbnailQuality",
              "settings.browsing.hqQuality.title",
              "settings.browsing.hqQuality.subtitle",
              "VIDEO_QUALITY",
              (q) => t(`settings.browsing.hqQuality.${q}`),
            ),
            manifestToggle("enableDeArrowTitles", "settings.browsing.deArrowTitles", "TEXT_BOX", caps),
            manifestToggle("enableDeArrowThumbnails", "settings.browsing.deArrowThumbnails", "EYE", caps),
            manifestToggle("enableDeArrowPeek", "settings.browsing.deArrowPeek", "VISIBILITY", caps),
          ],
          heading(t("settings.browsing.thumbnails.title"), t("settings.browsing.thumbnails.subtitle")),
        ),
        submenu(
          t("settings.browsing.previews.title"),
          "PLAY_CIRCLE",
          [
            manifestToggle("enablePreviews", "settings.browsing.previews.on", "PLAY_ARROW_CIRCLE", caps),
            manifestStepper("previewLengthSeconds", "settings.browsing.previews.length", "TIMER", 5),
            manifestSelectSubmenu(
              "previewMaxQuality",
              "settings.browsing.previews.quality.title",
              "settings.browsing.previews.quality.subtitle",
              "PLAY_CIRCLE",
              (q) => t(`settings.browsing.previews.quality.${q}`),
            ),
            manifestToggle("previewSound", "settings.browsing.previews.sound", "PLAY_ARROW_CIRCLE", caps),
          ],
          heading(t("settings.browsing.previews.title"), t("settings.browsing.previews.subtitle")),
        ),
        manifestToggle("prefetchContinuations", "settings.browsing.prefetch", "TV", caps),
        submenu(
          t("settings.browsing.hideWatched.title"),
          "VISIBILITY_OFF",
          [
            manifestToggle("enableHideWatchedVideos", "settings.browsing.hideWatched.on", "VISIBILITY_OFF", caps),
            manifestSelectSubmenu(
              "hideWatchedVideosThreshold",
              "settings.browsing.hideWatched.threshold.title",
              "settings.browsing.hideWatched.threshold.subtitle",
              "TIMER",
              (pct) => `${pct}%`,
              WATCHED_THRESHOLDS,
            ),
            {
              name: t("settings.browsing.hideWatched.pages.title"),
              value: null,
              arrayToEdit: "hideWatchedVideosPages",
              menuHeader: heading(t("settings.browsing.hideWatched.pages.title"), t("settings.browsing.hideWatched.pages.subtitle")),
              options: [
                { name: "Search Results", icon: "SEARCH", value: "search" },
                { name: "Home", icon: "WHAT_TO_WATCH", value: "home" },
                { name: "Music", icon: "YOUTUBE_MUSIC", value: "music" },
                { name: "Gaming", icon: "GAMING", value: "gaming" },
                { name: "Subscriptions", icon: "SUBSCRIPTIONS", value: "subscriptions" },
                { name: "Library", icon: "TAB_LIBRARY", value: "library" },
                { name: "More", icon: "TAB_MORE", value: "more" },
              ],
            },
          ],
          heading(t("settings.browsing.hideWatched.title"), t("settings.browsing.hideWatched.subtitle")),
        ),
        manifestToggle("enableShorts", "settings.browsing.shorts", "YOUTUBE_SHORTS_FILL_24", caps),
        manifestToggle("enableHideEndScreenCards", "settings.browsing.endScreens", "VISIBILITY_OFF", caps),
        manifestToggle("enableLongPress", "settings.browsing.longPress", "ADD_TO_PLAYLIST", caps),
        manifestToggle("enableYouThereRenderer", "settings.browsing.stillWatching", "PERSON", caps),
      ],
      heading(t("settings.browsing.title"), t("settings.browsing.subtitle")),
    ),
    submenu(
      t("settings.home.title"),
      "HOME",
      [
        submenu(
          t("settings.home.startup.title"),
          "TV",
          STARTUP_PAGES.map((page) => ({ name: page.name, icon: page.icon, key: "launchToOnStartup", value: page.value })),
          heading(t("settings.home.startup.title"), t("settings.home.startup.subtitle")),
        ),
        manifestToggle("reloadHomeOnStartup", "settings.home.reloadHome", "ARROW_CIRCLE", caps),
        {
          name: t("settings.home.sidebarItems.title"),
          icon: "LIST",
          value: null,
          arrayToEdit: "disabledSidebarContents",
          menuHeader: heading(t("settings.home.sidebarItems.title"), t("settings.home.sidebarItems.subtitle")),
          options: SIDEBAR_ITEMS.map((item) => ({ name: item.name, icon: item.icon, value: item.icon })),
        },
        manifestToggle("disableChannelsOnSidebar", "settings.home.hideChannels", "PERSON_MINUS", caps),
        manifestToggle("sortSubscriptionsByAlphabet", "settings.home.sortSubscriptions", "SORT", caps),
      ],
      heading(t("settings.home.title"), t("settings.home.subtitle")),
    ),
    submenu(
      t("settings.appearance.title"),
      "AUTO_AWESOME",
      [
        submenu(
          t("settings.appearance.theme.title"),
          "LENS_BLUE",
          [
            manifestSelectSubmenu(
              "themePreset",
              "settings.appearance.theme.presets.title",
              "settings.appearance.theme.presets.subtitle",
              "LENS_MAGENTA",
              (name) => t(`settings.appearance.colors.${name}`),
            ),
            submenu(
              t("settings.appearance.theme.background.title"),
              "LENS_BLACK",
              [manifestToggle("useCustomBackground", "settings.appearance.theme.background.useCustom", "LENS_BLACK", caps)].concat(
                presetNames.map((name) => radio(t(`settings.appearance.colors.${name}`), "routeColor", presetColors[name])),
              ),
              heading(t("settings.appearance.theme.background.title"), t("settings.appearance.theme.background.subtitle")),
            ),
            manifestSelectSubmenu(
              "textTheme",
              "settings.appearance.theme.text.title",
              "settings.appearance.theme.text.subtitle",
              "TEXT_BOX",
              (name) => t(`settings.appearance.textColors.${name}`),
            ),
          ],
          heading(t("settings.appearance.theme.title"), t("settings.appearance.theme.subtitle")),
        ),
        submenu(
          t("settings.appearance.dimming.title"),
          "EYE_OFF",
          [
            manifestToggle("enableScreenDimming", "settings.appearance.dimming.on", "EYE_OFF", caps),
            manifestSelectSubmenu(
              "dimmingTimeout",
              "settings.appearance.dimming.timeout.title",
              "settings.appearance.dimming.timeout.subtitle",
              "TIMER",
              (s) => dimLabel(s),
              DIM_TIMEOUTS,
            ),
            manifestSelectSubmenu(
              "dimmingOpacity",
              "settings.appearance.dimming.opacity.title",
              "settings.appearance.dimming.opacity.subtitle",
              "LENS_BLUE",
              (op) => `${Math.round(op * 100)}%`,
              DIM_OPACITIES,
            ),
          ],
          heading(t("settings.appearance.dimming.title"), t("settings.appearance.dimming.subtitle")),
        ),
        manifestToggle("enablePerformanceMode", "settings.appearance.performance", "SPEED_RUN", caps),
        submenu(
          t("settings.appearance.clock.title"),
          "SCHEDULE",
          [
            manifestSelectSubmenu(
              "clockMode",
              "settings.appearance.clock.show.title",
              "settings.appearance.clock.show.subtitle",
              "VISIBILITY",
              (m) => t(`settings.appearance.clock.show.${m}`),
            ),
            manifestSelectSubmenu(
              "clockFormat",
              "settings.appearance.clock.format.title",
              "settings.appearance.clock.format.subtitle",
              "TEXT_BOX",
              (f) => t(`settings.appearance.clock.format.${f === "24h" ? "h24" : f === "12h" ? "h12" : "h12NoAmPm"}`),
            ),
            manifestSelectSubmenu(
              "clockPosition",
              "settings.appearance.clock.position.title",
              "settings.appearance.clock.position.subtitle",
              "LOCATION_POINT",
              (pos) => t(`settings.appearance.clock.position.${pos}`),
            ),
            manifestToggle("clockShowSeconds", "settings.appearance.clock.seconds", "TIMER", caps),
          ],
          heading(t("settings.appearance.clock.title"), t("settings.appearance.clock.subtitle")),
        ),
        manifestToggle("enableFixedUI", "settings.appearance.fullAnimations", "PROGRESS_ACTIVITY", caps),
      ],
      heading(t("settings.appearance.title"), t("settings.appearance.subtitle")),
    ),
    submenu(
      t("settings.axotube.title"),
      "SPARK",
      [
        !caps.hasControlServer
          ? null
          : withHint(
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
            ),
        submenu(
          t("settings.system.whosWatching.title"),
          "ACCOUNT_CIRCLE",
          [
            manifestToggle("enableWhoIsWatchingMenu", "settings.system.whosWatching.on", "PEOPLE", caps),
            manifestToggle("permanentlyEnableWhoIsWatchingMenu", "settings.system.whosWatching.always", "PERSON", caps),
            manifestToggle("enableWhosWatchingMenuOnAppExit", "settings.system.whosWatching.onExit", "EXIT_APP", caps),
            manifestToggle("enableAutoSelectProfileOnLaunch", "settings.system.whosWatching.autoSelectOnLaunch", "CAST_ICON", caps),
          ],
          heading(t("settings.system.whosWatching.title"), t("settings.system.whosWatching.subtitle")),
        ),
        manifestToggle("enableSigninReminder", "settings.system.signInReminder", "SIGN_IN", caps),
        manifestToggle("showWelcomeToast", "settings.system.welcome", "SPARKLE", caps),
        manifestToggle("enableTizenScreenWake", "settings.system.tizenScreenWake", "TV", caps),
        manifestToggle("enableTizenSmartHubPreview", "settings.system.tizenSmartHubPreview", "TV", caps),
        manifestToggle("enableAndroidHomeChannel", "settings.system.androidHomeChannel", "TV", caps),
        !caps.hasNativeUpdater
          ? null
          : submenu(
              t("settings.system.updates.title"),
              "SYSTEM_UPDATE",
              [
                { name: t("settings.system.updates.checkNow"), icon: "SYSTEM_UPDATE", action: "CHECK_FOR_UPDATES" },
                manifestToggle("enableUpdater", "settings.system.updates.onStartup", "SYSTEM_UPDATE", caps),
              ],
              heading(t("settings.system.updates.title"), t("settings.system.updates.subtitle", { version: AXOTUBE_VERSION })),
            ),
        !caps.hasControlServer ? null : { name: t("settings.system.restartCast"), icon: "CAST_ICON", action: "AXO_CAST_RESTART" },
        !(typeof isSafeModeActive === "function" && isSafeModeActive()) ? null : { name: "Exit Safe Mode & Reload", icon: "REPLAY", action: "AXO_EXIT_SAFE_MODE" },
        { name: t("settings.system.reload"), icon: "REPLAY", action: "AXO_RELOAD_PAGE" },
      ],
      heading(t("settings.axotube.title"), t("settings.axotube.subtitle")),
    ),
    submenu(
      t("settings.advanced.title"),
      "SETTINGS",
      [
        !caps.hasLocalProxy
          ? null
          : { name: t("settings.advanced.diagnostics.title"), icon: "BUG_REPORT", action: "SETTINGS_OPEN_DIAGNOSTICS" },
        submenu(
          t("settings.advanced.userAgent.title"),
          "LANGUAGE",
          [
            radio(t("settings.advanced.userAgent.samsung"), "userAgentProfile", "samsung", ["auto"]),
            radio(t("settings.advanced.userAgent.android"), "userAgentProfile", "android"),
          ],
          heading(t("settings.advanced.userAgent.title"), t("settings.advanced.userAgent.subtitle")),
        ),
        manifestToggle("enableDebugLogs", "settings.advanced.debugLogs", "BUG_REPORT", caps),
        manifestToggle("enableLowMemoryMode", "settings.advanced.lowMemory", "HEALTH_AND_SAFETY", caps),
        manifestToggle("enableReducedMotion", "settings.advanced.reducedMotion", "HEALTH_AND_SAFETY", caps),
        manifestToggle("stripTrackingParams", "settings.advanced.stripTracking", "HEALTH_AND_SAFETY", caps),
        !caps.hasControlServer
          ? null
          : submenu(
              t("settings.advanced.launch.title"),
              "CAST_MOBILE",
              [
                launchChoice(t("settings.advanced.launch.proxy"), "TV", false),
                launchChoice(t("settings.advanced.launch.debugger"), "SETTINGS_REMOTE", true),
              ],
              heading(t("settings.advanced.launch.title"), t("settings.advanced.launch.subtitle")),
              refreshStatus,
            ),
        submenu(
          t("settings.playback.experimental.title"),
          "VIDEO_QUALITY_4K",
          [
            manifestToggle("enableExperimentalResolution", "settings.playback.experimental.unlock", "VIDEO_QUALITY_8K", caps),
            manifestSelectSubmenu(
              "experimentalMaxResolution",
              "settings.playback.experimental.max.title",
              "settings.playback.experimental.max.subtitle",
              "VIDEO_QUALITY",
              (res) => res,
            ),
          ],
          heading(t("settings.playback.experimental.title"), t("settings.playback.experimental.subtitle")),
        ),
      ],
      heading(t("settings.advanced.title"), t("settings.advanced.subtitle")),
    ),
    livePanel(
      t("settings.about.title"),
      "INFO",
      t("settings.about.title"),
      t("settings.about.subtitle"),
      aboutLines,
      refreshStatus,
      [socialsPanel()],
    ),
    !caps.hasControlServer ? null : { text: t("settings.moreOnWeb.text") },
  ];
}
