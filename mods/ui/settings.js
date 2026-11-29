import { nativeHost } from "../shared/nativeHost.js";
import { isWebOS } from "../shared/webos.js";
import AXOTUBE_VERSION from "../version.js";
import { t } from "../translations/t.js";
import configSchema from "../../config-schema.json";
import { configRead } from "../config.js";
import { writeClientSetting } from "../shared/clientSettings.js";
import { generateQRCode } from "./qrCode.js";
import { getPairingInfo } from "../shared/pairingInfo.js";
import { getServiceStatus, refreshStatus, setLaunchMode } from "../shared/serviceStatus.js";
import {
  showModal,
  showToast,
  buttonItem,
  overlayPanelItemListRenderer,
  overlayMessageRenderer,
  QrCodeRenderer,
} from "./ytUI.js";

const GITHUB_URL = "https://github.com/TizenDroid/axotube";
const DISCORD_URL = "https://discord.gg/UDb8nak5YD";
// The service's diagnostics page on the proxy, the same page the red key opens on the splash.
const DIAGNOSTICS_URL = "http://127.0.0.1:8081/axotube/diagnostics";

// The settings tree is plain data: labels, config keys and nesting. It is
// rendered as YouTube's own modal panels. Node kinds:
//   value: "<key>"          toggle bound to a boolean config key
//   key + value             radio choice for a string or number config key
//   arrayToEdit: "<key>"    multi-select over an array config key
//   stepper: <step>         numeric stepper bound to value (range from schema)
//   segment: "<type>"       SponsorBlock segment type: skip automatically,
//                           show a skip button, or off (cycles on press)
//   options: [...]          submenu
//   options: { title, subtitle, content }   information panel (text, { qrLink })
//   launchDebugger: <bool>  radio row for the service's launch mode
//   action: "<ACTION>"      runs a custom action
// A node may carry refresh: a function that updates live state and then calls its
// callback. It runs each time the panel opens, so status rows are current.
// A null entry is left out. That is how a feature the device lacks is hidden.

// Each segment type has one enable key. Whether it is shown as a skip button
// (listed in sponsorBlockManualSkips) is a separate flag, so the mode is derived
// from both.
const SEGMENT_TYPES = [
  { type: "sponsor", key: "enableSponsorBlockSponsor", icon: "MONEY_HEART" },
  { type: "intro", key: "enableSponsorBlockIntro", icon: "PLAY_CIRCLE" },
  { type: "outro", key: "enableSponsorBlockOutro", icon: "PAUSE" },
  { type: "interaction", key: "enableSponsorBlockInteraction", icon: "SUBSCRIBE" },
  { type: "selfpromo", key: "enableSponsorBlockSelfPromo", icon: "BROADCAST" },
  { type: "preview", key: "enableSponsorBlockPreview", icon: "PLAY_ARROW_CIRCLE" },
  { type: "filler", key: "enableSponsorBlockFiller", icon: "TIMER" },
  { type: "music_offtopic", key: "enableSponsorBlockMusicOfftopic", icon: "MUSIC" },
];

const SEGMENT_NEXT_MODE = { skip: "show", show: "off", off: "skip" };

const PRESET_NAMES = [
  "default",
  "black",
  "darkGray",
  "charcoal",
  "navy",
  "darkRed",
  "darkGreen",
  "darkPurple",
];
const TEXT_THEMES = ["default", "white", "gray", "red", "blue", "green", "purple", "yellow"];
const QUALITIES = ["auto", "2160p", "1440p", "1080p", "720p", "480p", "360p", "240p", "144p"];
const CODECS = ["any", "vp9", "av01", "avc1"];
const SUBTITLE_LANGUAGES = ["en", "hi", "es", "fr", "de", "pt", "ja", "ko", "ru"];
const EXPERIMENTAL_RESOLUTIONS = ["1440p", "2160p"];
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

// What a segment type does right now: off, a skip button, or skipped automatically.
function segmentMode(type) {
  const entry = segmentEntry(type);
  if (!entry || !configRead(entry.key)) return "off";
  const manual = configRead("sponsorBlockManualSkips") || [];
  return manual.indexOf(type) !== -1 ? "show" : "skip";
}

function segmentEntry(type) {
  for (let i = 0; i < SEGMENT_TYPES.length; i++) {
    if (SEGMENT_TYPES[i].type === type) return SEGMENT_TYPES[i];
  }
  return null;
}

// Writes only the keys that need to change. An array write toggles membership,
// so it is sent only when the type's membership is wrong.
function writeSegmentMode(type, mode) {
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

function toggle(name, key, icon, hint) {
  return { name, icon, value: key, hint };
}

// also lists other stored values that this row should show as checked (for example
// "auto" means the same as "samsung" for the user agent).
function radio(name, key, value, also) {
  return { name, key, value, also };
}

// refresh (optional) is called when the panel opens, before its rows are drawn again.
function submenu(name, icon, options, menuHeader, refresh) {
  return { name, icon, value: null, menuHeader, options, refresh };
}

function heading(title, subtitle) {
  return { title, subtitle };
}

// An information panel whose content is produced when it is opened, so live values
// (like the pairing code) are current every time. refresh works as for submenu.
function livePanel(name, icon, title, subtitle, content, refresh, links) {
  return { name, icon, value: null, options: { title, subtitle, content, links }, refresh };
}

// Sets a one-line description shown under a row's title.
function withHint(node, hint) {
  node.hint = hint;
  return node;
}

// A row that picks the service's launch mode: proxy (false) or SDB debugger (true).
function launchChoice(name, icon, debuggerOn) {
  return { name, icon, launchDebugger: debuggerOn };
}

// Lines for the phone-sync panel. The QR code carries the pairing code too, so a
// phone that scans it pairs without anyone typing the code.
function phoneSyncLines() {
  const info = getPairingInfo();
  if (!info) return [t("settings.phoneSync.waiting")];
  const lines = [t("settings.phoneSync.intro")];
  const address = info.urls.filter((url) => !!url)[0];
  if (address) lines.push(t("settings.phoneSync.address", { url: address }));
  lines.push(t("settings.phoneSync.code", { code: info.code }));
  return lines;
}

// The QR panel: an instruction line (the panel subtitle) and the code as its only row.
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

// Web config panel: service state first, then the pairing code and phone addresses.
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

// About panel: which parts are running, then the project links as QR codes.
function aboutLines() {
  const lines = [t("settings.about.userscript", { version: AXOTUBE_VERSION })];
  if (isWebOS()) return lines;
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

// Socials: a list of names. Each one opens its own QR code.
function socialsPanel() {
  const github = {
    name: "GitHub",
    icon: "PRIVACY_PUBLIC",
    value: null,
    options: {
      title: "GitHub",
      subtitle: t("settings.about.socials.githubHint"),
      content: [t("settings.about.scanMessage", { name: "GitHub" }), { qrLink: GITHUB_URL }],
    },
  };
  const discord = {
    name: "Discord",
    icon: "COMMENT",
    value: null,
    options: {
      title: "Discord",
      subtitle: t("settings.about.socials.discordHint"),
      content: [t("settings.about.scanMessage", { name: "Discord" }), { qrLink: DISCORD_URL }],
    },
  };
  return submenu(
    t("settings.about.socials.title"),
    "PEOPLE",
    [github, discord],
    heading(t("settings.about.socials.title"), t("settings.about.socials.subtitle")),
  );
}

// The frame-rate row needs the TV's native frame-rate call.
function frameRateSupported() {
  const host = nativeHost();
  return !!(host && host.SetFrameRate);
}

export function buildSettingsTree() {
  const webos = isWebOS();
  const settings = [
    submenu(
      t("settings.playback.title"),
      "PLAY_CIRCLE",
      [
        submenu(
          t("settings.playback.quality.title"),
          "VIDEO_QUALITY",
          QUALITIES.map((quality) =>
            radio(
              quality === "auto" ? t("settings.common.auto") : quality,
              "preferredVideoQuality",
              quality,
            ),
          ),
          heading(t("settings.playback.quality.title"), t("settings.playback.quality.subtitle")),
        ),
        submenu(
          t("settings.playback.codec.title"),
          "VIDEO_QUALITY",
          CODECS.map((codec) =>
            radio(
              codec === "any" ? t("settings.common.any") : codec.toUpperCase(),
              "videoPreferredCodec",
              codec,
            ),
          ),
          heading(t("settings.playback.codec.title"), t("settings.playback.codec.subtitle")),
        ),
        submenu(
          t("settings.playback.speedStep.title"),
          "SLOW_MOTION_VIDEO",
          SPEED_STEPS.map((step) => radio(`${step}x`, "speedSettingsIncrement", step)),
          heading(
            t("settings.playback.speedStep.title"),
            t("settings.playback.speedStep.subtitle"),
          ),
        ),
        frameRateSupported()
          ? submenu(
              t("settings.playback.frameRate.title"),
              "SYNC",
              [
                toggle(t("settings.playback.frameRate.match"), "autoFrameRate", "SCREEN_SWITCH"),
                submenu(
                  t("settings.playback.frameRate.pause.title"),
                  "TIMER",
                  PAUSE_SECONDS.map((seconds) =>
                    radio(secondsLabel(seconds), "autoFrameRatePauseVideoFor", seconds * 1000),
                  ),
                  heading(
                    t("settings.playback.frameRate.pause.title"),
                    t("settings.playback.frameRate.pause.subtitle"),
                  ),
                ),
              ],
              heading(
                t("settings.playback.frameRate.title"),
                t("settings.playback.frameRate.subtitle"),
              ),
            )
          : null,
        submenu(
          t("settings.playback.captions.title"),
          "CAPTIONS",
          [
            toggle(t("settings.playback.captions.onByDefault"), "enableAutoSubtitles", "CLOSED_CAPTION_SELECTED"),
            submenu(
              t("settings.playback.captions.language.title"),
              "TRANSLATE",
              SUBTITLE_LANGUAGES.map((code) =>
                radio(t(`settings.playback.languages.${code}`), "autoSubtitleLanguage", code),
              ),
              heading(
                t("settings.playback.captions.language.title"),
                t("settings.playback.captions.language.subtitle"),
              ),
            ),
            toggle(t("settings.playback.captions.allowAuto"), "autoSubtitleAllowAuto", "SPARKLE"),
            toggle(t("settings.playback.captions.myLanguage"), "enableShowUserLanguage", "LANGUAGE"),
            toggle(t("settings.playback.captions.otherLanguages"), "enableShowOtherLanguages", "TRANSLATE"),
          ],
          heading(t("settings.playback.captions.title"), t("settings.playback.captions.subtitle")),
        ),
        submenu(
          t("settings.playback.panelShrink.title"),
          "COMMENT",
          [
            toggle(t("settings.playback.panelShrink.on"), "enablePanelShrink", "COMMENT"),
            submenu(
              t("settings.playback.panelShrink.size.title"),
              "VIDEO_QUALITY",
              [
                radio("50%", "panelShrinkPercent", "50"),
                radio("60%", "panelShrinkPercent", "60"),
                radio("70%", "panelShrinkPercent", "70"),
              ],
              heading(
                t("settings.playback.panelShrink.size.title"),
                t("settings.playback.panelShrink.size.subtitle"),
              ),
            ),
          ],
          heading(
            t("settings.playback.panelShrink.title"),
            t("settings.playback.panelShrink.subtitle"),
          ),
        ),
        toggle(t("settings.playback.pauseInBackground"), "enablePauseOnBlur", "PAUSE"),
        toggle(t("settings.playback.remainingTime"), "enableRemainingTime", "TIMER"),
      ],
      heading(t("settings.playback.title"), t("settings.playback.subtitle")),
    ),
    submenu(
      t("settings.playerControls.title"),
      "SETTINGS_REMOTE",
      [
        toggle(
          t("settings.playerControls.customize"),
          "enablePatchingVideoPlayer",
          "EDIT",
          t("settings.playerControls.hints.customize"),
        ),
        toggle(
          t("settings.playerControls.previousNext"),
          "enablePreviousNextButtons",
          "SKIP_NEXT",
          t("settings.playerControls.hints.previousNext"),
        ),
        toggle(
          t("settings.playerControls.speed"),
          "enableSpeedControlsButton",
          "SLOW_MOTION_VIDEO",
          t("settings.playerControls.hints.speed"),
        ),
        toggle(
          t("settings.playerControls.superThanks"),
          "enableSuperThanksButton",
          "HANDS_HEART",
          t("settings.playerControls.hints.superThanks"),
        ),
        toggle(
          t("settings.playerControls.miniPlayer"),
          "enableMPButton",
          "MULTIVIEW",
          t("settings.playerControls.hints.miniPlayer"),
        ),
        toggle(
          t("settings.playerControls.pipInsteadOfMini"),
          "enableSwapMPWithPIP",
          "SCREEN_SWITCH",
          t("settings.playerControls.hints.pipInsteadOfMini"),
        ),
        toggle(
          t("settings.ads.paidPromotion"),
          "enablePaidPromotionOverlay",
          "PAID",
          t("settings.playerControls.hints.paidPromotion"),
        ),
        toggle(
          t("settings.playerControls.onePress"),
          "enableOnePressMode",
          "SPACE_BAR",
          t("settings.playerControls.hints.onePress"),
        ),
      ],
      heading(t("settings.playerControls.title"), t("settings.playerControls.subtitle")),
    ),
    submenu(
      t("settings.ads.title"),
      "SLASH_CIRCLE_LEFT",
      [
        toggle(t("settings.ads.blockAds"), "enableAdBlock", "HEALTH_AND_SAFETY"),
        toggle(t("settings.ads.viewStats"), "blockViewStatsTelemetry", "HEALTH_AND_SAFETY"),
        toggle(t("settings.ads.eventLogging"), "blockEventLogging", "HEALTH_AND_SAFETY"),
        toggle(t("settings.ads.liveVideos"), "removeLiveVideos", "VISIBILITY_OFF"),
        toggle(t("settings.ads.topLiveGames"), "removeTopLiveGames", "VISIBILITY_OFF"),
        toggle(t("settings.ads.mostRelevant"), "removeMostRelevant", "VISIBILITY_OFF"),
        toggle(t("settings.ads.sponsorBlock"), "enableSponsorBlock", "SPONSORSHIP_STAR"),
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
        toggle(t("settings.ads.highlightButton"), "enableSponsorBlockHighlight", "STAR"),
        toggle(t("settings.ads.notices"), "enableSponsorBlockToasts", "INFO"),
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
            toggle(t("settings.browsing.hqThumbnails"), "enableHqThumbnails", "VIDEO_QUALITY"),
            submenu(
              t("settings.browsing.hqQuality.title"),
              "VIDEO_QUALITY",
              [
                radio(t("settings.browsing.hqQuality.max"), "hqThumbnailQuality", "max"),
                radio(t("settings.browsing.hqQuality.sd"), "hqThumbnailQuality", "sd"),
                radio(t("settings.browsing.hqQuality.hq"), "hqThumbnailQuality", "hq"),
                radio(t("settings.browsing.hqQuality.mq"), "hqThumbnailQuality", "mq"),
                radio(t("settings.browsing.hqQuality.default"), "hqThumbnailQuality", "default"),
              ],
              heading(
                t("settings.browsing.hqQuality.title"),
                t("settings.browsing.hqQuality.subtitle"),
              ),
            ),
            toggle(t("settings.browsing.deArrowTitles"), "enableDeArrowTitles", "TEXT_BOX"),
            toggle(t("settings.browsing.deArrowThumbnails"), "enableDeArrowThumbnails", "EYE"),
            toggle(t("settings.browsing.deArrowPeek"), "enableDeArrowPeek", "VISIBILITY"),
          ],
          heading(
            t("settings.browsing.thumbnails.title"),
            t("settings.browsing.thumbnails.subtitle"),
          ),
        ),
        submenu(
          t("settings.browsing.previews.title"),
          "PLAY_CIRCLE",
          [
            toggle(t("settings.browsing.previews.on"), "enablePreviews", "PLAY_ARROW_CIRCLE"),
            {
              name: t("settings.browsing.previews.length"),
              icon: "TIMER",
              value: "previewLengthSeconds",
              stepper: 5,
            },
            submenu(
              t("settings.browsing.previews.quality.title"),
              "PLAY_CIRCLE",
              [
                radio(t("settings.browsing.previews.quality.off"), "previewMaxQuality", "off"),
                radio(t("settings.browsing.previews.quality.480p"), "previewMaxQuality", "480p"),
                radio(t("settings.browsing.previews.quality.720p"), "previewMaxQuality", "720p"),
              ],
              heading(
                t("settings.browsing.previews.quality.title"),
                t("settings.browsing.previews.quality.subtitle"),
              ),
            ),
            toggle(t("settings.browsing.previews.sound"), "previewSound", "PLAY_ARROW_CIRCLE"),
          ],
          heading(t("settings.browsing.previews.title"), t("settings.browsing.previews.subtitle")),
        ),
        toggle(t("settings.browsing.prefetch"), "prefetchContinuations", "TV"),
        submenu(
          t("settings.browsing.hideWatched.title"),
          "VISIBILITY_OFF",
          [
            toggle(t("settings.browsing.hideWatched.on"), "enableHideWatchedVideos", "VISIBILITY_OFF"),
            submenu(
              t("settings.browsing.hideWatched.threshold.title"),
              "TIMER",
              WATCHED_THRESHOLDS.map((percent) =>
                radio(`${percent}%`, "hideWatchedVideosThreshold", percent),
              ),
              heading(
                t("settings.browsing.hideWatched.threshold.title"),
                t("settings.browsing.hideWatched.threshold.subtitle"),
              ),
            ),
            {
              name: t("settings.browsing.hideWatched.pages.title"),
              value: null,
              arrayToEdit: "hideWatchedVideosPages",
              menuHeader: heading(
                t("settings.browsing.hideWatched.pages.title"),
                t("settings.browsing.hideWatched.pages.subtitle"),
              ),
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
          heading(
            t("settings.browsing.hideWatched.title"),
            t("settings.browsing.hideWatched.subtitle"),
          ),
        ),
        toggle(t("settings.browsing.shorts"), "enableShorts", "YOUTUBE_SHORTS_FILL_24"),
        toggle(t("settings.browsing.endScreens"), "enableHideEndScreenCards", "VISIBILITY_OFF"),
        toggle(t("settings.browsing.longPress"), "enableLongPress", "ADD_TO_PLAYLIST"),
        toggle(t("settings.browsing.stillWatching"), "enableYouThereRenderer", "PERSON"),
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
          STARTUP_PAGES.map((page) => ({
            name: page.name,
            icon: page.icon,
            key: "launchToOnStartup",
            value: page.value,
          })),
          heading(t("settings.home.startup.title"), t("settings.home.startup.subtitle")),
        ),
        toggle(t("settings.home.reloadHome"), "reloadHomeOnStartup", "ARROW_CIRCLE"),
        {
          name: t("settings.home.sidebarItems.title"),
          icon: "LIST",
          value: null,
          arrayToEdit: "disabledSidebarContents",
          menuHeader: heading(
            t("settings.home.sidebarItems.title"),
            t("settings.home.sidebarItems.subtitle"),
          ),
          options: SIDEBAR_ITEMS.map((item) => ({
            name: item.name,
            icon: item.icon,
            value: item.icon,
          })),
        },
        toggle(t("settings.home.hideChannels"), "disableChannelsOnSidebar", "PERSON_MINUS"),
        toggle(t("settings.home.sortSubscriptions"), "sortSubscriptionsByAlphabet", "SORT"),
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
            submenu(
              t("settings.appearance.theme.presets.title"),
              "LENS_MAGENTA",
              PRESET_NAMES.map((name) =>
                radio(t(`settings.appearance.colors.${name}`), "themePreset", name),
              ),
              heading(
                t("settings.appearance.theme.presets.title"),
                t("settings.appearance.theme.presets.subtitle"),
              ),
            ),
            submenu(
              t("settings.appearance.theme.background.title"),
              "LENS_BLACK",
              [toggle(t("settings.appearance.theme.background.useCustom"), "useCustomBackground", "LENS_BLACK")].concat(
                PRESET_NAMES.map((name) =>
                  radio(
                    t(`settings.appearance.colors.${name}`),
                    "routeColor",
                    configSchema.themePresetColors[name],
                  ),
                ),
              ),
              heading(
                t("settings.appearance.theme.background.title"),
                t("settings.appearance.theme.background.subtitle"),
              ),
            ),
            submenu(
              t("settings.appearance.theme.text.title"),
              "TEXT_BOX",
              TEXT_THEMES.map((name) =>
                radio(t(`settings.appearance.textColors.${name}`), "textTheme", name),
              ),
              heading(
                t("settings.appearance.theme.text.title"),
                t("settings.appearance.theme.text.subtitle"),
              ),
            ),
          ],
          heading(t("settings.appearance.theme.title"), t("settings.appearance.theme.subtitle")),
        ),
        submenu(
          t("settings.appearance.dimming.title"),
          "EYE_OFF",
          [
            toggle(t("settings.appearance.dimming.on"), "enableScreenDimming", "EYE_OFF"),
            submenu(
              t("settings.appearance.dimming.timeout.title"),
              "TIMER",
              DIM_TIMEOUTS.map((seconds) => radio(dimLabel(seconds), "dimmingTimeout", seconds)),
              heading(
                t("settings.appearance.dimming.timeout.title"),
                t("settings.appearance.dimming.timeout.subtitle"),
              ),
            ),
            submenu(
              t("settings.appearance.dimming.opacity.title"),
              "LENS_BLUE",
              DIM_OPACITIES.map((opacity) =>
                radio(`${Math.round(opacity * 100)}%`, "dimmingOpacity", opacity),
              ),
              heading(
                t("settings.appearance.dimming.opacity.title"),
                t("settings.appearance.dimming.opacity.subtitle"),
              ),
            ),
          ],
          heading(
            t("settings.appearance.dimming.title"),
            t("settings.appearance.dimming.subtitle"),
          ),
        ),
        toggle(t("settings.appearance.performance"), "enablePerformanceMode", "SPEED_RUN"),
        submenu(
          t("settings.appearance.clock.title"),
          "SCHEDULE",
          [
            submenu(
              t("settings.appearance.clock.show.title"),
              "VISIBILITY",
              [
                radio(t("settings.appearance.clock.show.off"), "clockMode", "off"),
                radio(t("settings.appearance.clock.show.always"), "clockMode", "always"),
                radio(
                  t("settings.appearance.clock.show.notPlaying"),
                  "clockMode",
                  "notPlaying",
                ),
              ],
              heading(
                t("settings.appearance.clock.show.title"),
                t("settings.appearance.clock.show.subtitle"),
              ),
            ),
            submenu(
              t("settings.appearance.clock.format.title"),
              "TEXT_BOX",
              [
                radio(t("settings.appearance.clock.format.h24"), "clockFormat", "24h"),
                radio(t("settings.appearance.clock.format.h12"), "clockFormat", "12h"),
                radio(
                  t("settings.appearance.clock.format.h12NoAmPm"),
                  "clockFormat",
                  "12hNoAmPm",
                ),
              ],
              heading(
                t("settings.appearance.clock.format.title"),
                t("settings.appearance.clock.format.subtitle"),
              ),
            ),
            submenu(
              t("settings.appearance.clock.position.title"),
              "LOCATION_POINT",
              [
                radio(t("settings.appearance.clock.position.topLeft"), "clockPosition", "topLeft"),
                radio(t("settings.appearance.clock.position.topRight"), "clockPosition", "topRight"),
                radio(
                  t("settings.appearance.clock.position.bottomLeft"),
                  "clockPosition",
                  "bottomLeft",
                ),
                radio(
                  t("settings.appearance.clock.position.bottomRight"),
                  "clockPosition",
                  "bottomRight",
                ),
              ],
              heading(
                t("settings.appearance.clock.position.title"),
                t("settings.appearance.clock.position.subtitle"),
              ),
            ),
            toggle(t("settings.appearance.clock.seconds"), "clockShowSeconds", "TIMER"),
          ],
          heading(
            t("settings.appearance.clock.title"),
            t("settings.appearance.clock.subtitle"),
          ),
        ),
        toggle(t("settings.appearance.fullAnimations"), "enableFixedUI", "PROGRESS_ACTIVITY"),
      ],
      heading(t("settings.appearance.title"), t("settings.appearance.subtitle")),
    ),
    submenu(
      t("settings.axotube.title"),
      "SPARK",
      [
      webos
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
            toggle(t("settings.system.whosWatching.on"), "enableWhoIsWatchingMenu", "PEOPLE"),
            toggle(t("settings.system.whosWatching.always"), "permanentlyEnableWhoIsWatchingMenu", "PERSON"),
            toggle(t("settings.system.whosWatching.onExit"), "enableWhosWatchingMenuOnAppExit", "EXIT_APP"),
          ],
          heading(
            t("settings.system.whosWatching.title"),
            t("settings.system.whosWatching.subtitle"),
          ),
        ),
        toggle(t("settings.system.signInReminder"), "enableSigninReminder", "SIGN_IN"),
        toggle(t("settings.system.welcome"), "showWelcomeToast", "SPARKLE"),
        webos
          ? null
          : submenu(
              t("settings.system.updates.title"),
              "SYSTEM_UPDATE",
              [
                {
                  name: t("settings.system.updates.checkNow"),
                  icon: "SYSTEM_UPDATE",
                  action: "CHECK_FOR_UPDATES",
                },
                toggle(t("settings.system.updates.onStartup"), "enableUpdater", "SYSTEM_UPDATE"),
              ],
              heading(
                t("settings.system.updates.title"),
                t("settings.system.updates.subtitle", { version: AXOTUBE_VERSION }),
              ),
            ),
        webos ? null : { name: t("settings.system.restartCast"), icon: "CAST_ICON", action: "AXO_CAST_RESTART" },
        { name: t("settings.system.reload"), icon: "REPLAY", action: "AXO_RELOAD_PAGE" },
      ],
      heading(t("settings.axotube.title"), t("settings.axotube.subtitle")),
    ),
    submenu(
      t("settings.advanced.title"),
      "SETTINGS",
      [
        webos
          ? null
          : {
              name: t("settings.advanced.diagnostics.title"),
              icon: "BUG_REPORT",
              action: "SETTINGS_OPEN_DIAGNOSTICS",
            },
        submenu(
          t("settings.advanced.userAgent.title"),
          "LANGUAGE",
          [
            radio(t("settings.advanced.userAgent.samsung"), "userAgentProfile", "samsung", ["auto"]),
            radio(t("settings.advanced.userAgent.android"), "userAgentProfile", "android"),
          ],
          heading(
            t("settings.advanced.userAgent.title"),
            t("settings.advanced.userAgent.subtitle"),
          ),
        ),
        toggle(t("settings.advanced.debugLogs"), "enableDebugLogs", "BUG_REPORT"),
        toggle(t("settings.advanced.lowMemory"), "enableLowMemoryMode", "HEALTH_AND_SAFETY"),
        toggle(t("settings.advanced.reducedMotion"), "enableReducedMotion", "HEALTH_AND_SAFETY"),
        toggle(t("settings.advanced.stripTracking"), "stripTrackingParams", "HEALTH_AND_SAFETY"),
        webos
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
            toggle(t("settings.playback.experimental.unlock"), "enableExperimentalResolution", "VIDEO_QUALITY_8K"),
            submenu(
              t("settings.playback.experimental.max.title"),
              "VIDEO_QUALITY",
              EXPERIMENTAL_RESOLUTIONS.map((res) => radio(res, "experimentalMaxResolution", res)),
              heading(
                t("settings.playback.experimental.max.title"),
                t("settings.playback.experimental.max.subtitle"),
              ),
            ),
          ],
          heading(
            t("settings.playback.experimental.title"),
            t("settings.playback.experimental.subtitle"),
          ),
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
    webos ? null : { text: t("settings.moreOnWeb.text") },
  ];

  return settings;
}

function dimLabel(seconds) {
  return seconds >= 60 ? t("settings.minutes", { count: seconds / 60 }) : secondsLabel(seconds);
}

// ── Native rendering ─────────────────────────────────────────────────────────
// Panels are built lazily. Opening the menu registers the tree's nodes by id
// ("root.2.0" etc.); each click then rebuilds only the panel it touches and
// updates that modal in place (update: true with the same unique id), which is
// how YouTube's own menus refresh. Submenus push a new modal, so Back works.

const ROOT_ID = "root";
const MODAL_PREFIX = "axo-settings";
let nodes = new Map();
let tree = null;

function registerNodes(list, parentId) {
  for (let i = 0; i < list.length; i++) {
    const node = list[i];
    if (!node) continue;
    const id = `${parentId}.${i}`;
    nodes.set(id, node);
    if (Array.isArray(node.options)) registerNodes(node.options, id);
    if (node.options && Array.isArray(node.options.links)) registerNodes(node.options.links, `${id}.links`);
  }
}

function uniqueIdFor(panelId) {
  return `${MODAL_PREFIX}:${panelId}`;
}

function settingCommand(action, parameters) {
  return [{ customAction: { action, parameters } }];
}

function secondsLabel(count) {
  return t("settings.seconds", { count });
}

function rowFor(node, id, arrayKey, panelId) {
  if (node.text !== undefined) return overlayMessageRenderer(node.text);

  if (node.action) {
    return buttonItem({ title: node.name }, { icon: node.icon }, [
      { customAction: { action: node.action } },
    ]);
  }

  if (node.segment !== undefined) {
    const mode = segmentMode(node.segment);
    return buttonItem(
      { title: node.name, subtitle: t(`settings.segmentModes.${mode}`) },
      { icon: node.icon },
      settingCommand("SETTINGS_SEGMENT", {
        category: node.segment,
        panel: panelId,
        index: idIndex(id),
      }),
    );
  }

  if (arrayKey !== undefined) {
    const on = (configRead(arrayKey) || []).indexOf(node.value) !== -1;
    return buttonItem(
      { title: node.name },
      {
        icon: node.icon,
        secondaryIcon: on ? "CHECK_BOX" : "CHECK_BOX_OUTLINE_BLANK",
      },
      settingCommand("SETTINGS_SET", {
        key: arrayKey,
        valName: "arrayValue",
        value: node.value,
        panel: panelId,
        index: idIndex(id),
      }),
    );
  }

  if (node.launchDebugger !== undefined) {
    const status = getServiceStatus();
    const chosen = status.service ? status.service.launchDebugger : null;
    return buttonItem(
      { title: node.name },
      {
        icon: node.icon,
        secondaryIcon: chosen === node.launchDebugger ? "RADIO_BUTTON_CHECKED" : "RADIO_BUTTON_UNCHECKED",
      },
      settingCommand("SETTINGS_LAUNCH", {
        debugger: node.launchDebugger,
        panel: panelId,
        index: idIndex(id),
      }),
    );
  }

  if (node.key !== undefined) {
    const stored = configRead(node.key);
    const on = stored === node.value || (!!node.also && node.also.indexOf(stored) !== -1);
    return buttonItem(
      { title: node.name },
      {
        icon: node.icon,
        secondaryIcon: on ? "RADIO_BUTTON_CHECKED" : "RADIO_BUTTON_UNCHECKED",
      },
      settingCommand("SETTINGS_SET", {
        key: node.key,
        valName: "stringValue",
        value: node.value,
        panel: panelId,
        index: idIndex(id),
      }),
    );
  }

  if (node.stepper !== undefined) {
    return buttonItem(
      { title: node.name, subtitle: secondsLabel(configRead(node.value)) },
      {
        icon: node.icon,
      },
      settingCommand("SETTINGS_OPEN", { id }),
    );
  }

  if (node.arrayToEdit !== undefined || (node.options && typeof node.options === "object")) {
    return buttonItem(
      { title: node.name, subtitle: node.hint },
      { icon: node.icon },
      settingCommand("SETTINGS_OPEN", { id }),
    );
  }

  if (typeof node.value === "string") {
    return buttonItem(
      { title: node.name, subtitle: node.hint },
      {
        icon: node.icon,
        secondaryIcon: configRead(node.value) ? "CHECK_BOX" : "CHECK_BOX_OUTLINE_BLANK",
      },
      settingCommand("SETTINGS_TOGGLE", { key: node.value, panel: panelId, index: idIndex(id) }),
    );
  }

  return null;
}

// Index of the row inside its panel, used to keep focus where the viewer was.
function idIndex(id) {
  const dot = id.lastIndexOf(".");
  return Number(id.slice(dot + 1));
}

function rowsFor(list, parentId, arrayKey) {
  const rows = [];
  for (let i = 0; i < list.length; i++) {
    const node = list[i];
    if (!node) continue;
    const id = `${parentId}.${i}`;
    const row = rowFor(node, id, arrayKey, parentId);
    if (row) rows.push(row);
  }
  return rows;
}

function infoRows(content) {
  const rows = [];
  for (const line of content) {
    if (typeof line === "string") {
      rows.push(overlayMessageRenderer(line));
    } else if (line && line.qrLink) {
      const qr = generateQRCode(line.qrLink);
      if (qr) rows.push(QrCodeRenderer(qr));
    }
  }
  return rows;
}

// Buttons under an information panel's text. Each opens its own panel.
function linkRows(node, id) {
  const rows = [];
  const links = (node.options && node.options.links) || [];
  for (let i = 0; i < links.length; i++) {
    if (!links[i]) continue;
    const row = rowFor(links[i], `${id}.links.${i}`, undefined, id);
    if (row) rows.push(row);
  }
  return rows;
}

// Header and rows for one panel. Unknown ids fall back to the root panel.
function panelFor(id) {
  if (id === ROOT_ID || !nodes.has(id)) {
    return {
      header: {
        title: t("settings.ttSettings.title"),
        subtitle: t("settings.ttSettings.madeByText"),
      },
      rows: rowsFor(tree, ROOT_ID),
    };
  }

  const node = nodes.get(id);

  if (node.stepper !== undefined) {
    const value = configRead(node.value);
    const step = node.stepper;
    return {
      header: { title: node.name },
      rows: [
        buttonItem(
          { title: `−${secondsLabel(step)}` },
          null,
          settingCommand("SETTINGS_STEP", {
            key: node.value,
            step: -step,
            panel: id,
          }),
        ),
        overlayMessageRenderer(secondsLabel(value)),
        buttonItem(
          { title: `+${secondsLabel(step)}` },
          null,
          settingCommand("SETTINGS_STEP", {
            key: node.value,
            step,
            panel: id,
          }),
        ),
      ],
    };
  }

  if (node.arrayToEdit !== undefined) {
    return {
      header: node.menuHeader || { title: node.name },
      rows: rowsFor(node.options, id, node.arrayToEdit),
    };
  }

  if (node.options && typeof node.options === "object" && !Array.isArray(node.options)) {
    const content = typeof node.options.content === "function" ? node.options.content() : node.options.content || [];
    const hasQr = content.some((line) => line && line.qrLink);
    if (hasQr) {
      // A QR code is drawn over whatever follows it in a list, so it gets a panel of its
      // own: the text becomes the subtitle and the code is the only row.
      const texts = content.filter((line) => typeof line === "string");
      return {
        header: { title: node.options.title, subtitle: texts.length ? texts.join(" ") : node.options.subtitle },
        rows: infoRows(content.filter((line) => line && line.qrLink)),
      };
    }
    return {
      header: { title: node.options.title, subtitle: node.options.subtitle },
      rows: infoRows(content).concat(linkRows(node, id)),
    };
  }

  return {
    header: node.menuHeader || { title: node.name },
    rows: rowsFor(node.options || [], id),
  };
}

function showPanel(id, update, selectedIndex) {
  const panel = panelFor(id);
  showModal(
    panel.header,
    overlayPanelItemListRenderer(panel.rows, selectedIndex || 0),
    id === ROOT_ID ? MODAL_PREFIX : uniqueIdFor(id),
    update,
  );
}

// Writes a setting, then refreshes the panel that held the control.
function applyAndRefresh(write, panelId, index) {
  write();
  if (panelId) showPanel(panelId, true, index);
}

// Handles the SETTINGS_* custom actions dispatched by the rows above.
export function handleSettingsAction(action, parameters) {
  const p = parameters || {};
  switch (action) {
    case "SETTINGS_OPEN": {
      const node = nodes.get(p.id);
      showPanel(p.id, false);
      // A panel with a refresh draws its last answer now and again once the check
      // returns, updating the same modal in place.
      if (node && node.refresh) node.refresh(() => showPanel(p.id, true));
      return;
    }
    case "SETTINGS_OPEN_DIAGNOSTICS":
      // A plain page navigation: Back (10009) returns to YouTube.
      location.href = DIAGNOSTICS_URL;
      return;
    case "SETTINGS_LAUNCH":
      setLaunchMode(p.debugger, (ok) => {
        showToast(
          t("app.name"),
          ok ? t("settings.advanced.launch.saved") : t("settings.advanced.launch.failed"),
        );
        showPanel(p.panel, true, p.index);
      });
      return;
    case "SETTINGS_TOGGLE":
      applyAndRefresh(
        () => writeClientSetting(p.key, "boolValue", !configRead(p.key)),
        p.panel,
        p.index,
      );
      return;
    case "SETTINGS_SET":
      applyAndRefresh(() => writeClientSetting(p.key, p.valName, p.value), p.panel, p.index);
      return;
    case "SETTINGS_SEGMENT":
      applyAndRefresh(
        () => writeSegmentMode(p.category, SEGMENT_NEXT_MODE[segmentMode(p.category)]),
        p.panel,
        p.index,
      );
      return;
    case "SETTINGS_STEP": {
      const range = configSchema.ranges && configSchema.ranges[p.key];
      const current = Number(configRead(p.key)) || 0;
      let next = current + p.step;
      if (range) next = Math.min(range[1], Math.max(range[0], next));
      applyAndRefresh(() => writeClientSetting(p.key, "intValue", next), p.panel, 1);
      return;
    }
    default:
      return;
  }
}

export default function modernUI() {
  tree = buildSettingsTree();
  nodes = new Map();
  registerNodes(tree, ROOT_ID);
  showPanel(ROOT_ID, false);
}
