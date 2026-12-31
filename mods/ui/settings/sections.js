// Manifest setting renderer, live info panels, and section tree builders.
// Strictly ES5 / Chromium 38-47 safe.
import { nativeHost } from "../../shared/nativeHost.js";
import { isWebOS } from "../../shared/webos.js";
import AXOTUBE_VERSION from "../../version.js";
import { isSafeModeActive } from "../bootLoader.js";
import { t } from "../../translations/t.js";
import { configRead } from "../../config.js";
import { getPairingInfo } from "../../shared/pairingInfo.js";
import { getServiceStatus, refreshStatus } from "../../shared/serviceStatus.js";
import { getSleepTimerLabel } from "../../chunks/audioModeLazy.js";
import { getResolutionClampInfo } from "../../features/preferredVideoQuality.js";
import { GITHUB_URL, DISCORD_URL, DIAGNOSTICS_URL, manifestList, manifestSectionList, manifestOptionKeys, manifestSetting, manifestEnum, manifestThemeColors, getSettingsTables, visibleStartupPages, getSegmentTypes, segmentMode, toggle, radio, submenu, heading, livePanel, withHint, launchChoice, platformCaps, getActivePlatformCached, isSettingAllowed, isDependencyMet, rangeValuesFor, formatRangeVal, SECTION_ICON, SETTING_ICON, CUSTOM_CONTROLS, SPECIAL_RENDER, SIMPLE_MODE_ITEMS } from "./metadata.js";
import { pinnedChannelsNode, sidebarOrderNode } from "./sidebarOrder.js";
import { subscriptionChannelsNode } from "./subscriptionChannels.js";
function resolveManifestText(key, fallback) {
  if (!key) return fallback;
  var translated = t(key);
  return translated && translated !== key ? translated : fallback;
}
export function renderManifestSetting(entry, caps, labelOverride, activePlatformOverride, clampInfoOverride) {
  if (!entry || !isSettingAllowed(entry, caps, activePlatformOverride) || !isDependencyMet(entry) || CUSTOM_CONTROLS[entry.control]) return null;
  var sp = SPECIAL_RENDER[entry.key];
  var label = labelOverride || (sp && sp[0] ? t(sp[0]) : resolveManifestText(entry.labelKey, entry.label));
  var icon = sp && sp[1] || SETTING_ICON[entry.key] || entry.icon || SECTION_ICON[entry.section] || "SETTINGS";
  var sub = sp && sp[2] ? t(sp[2]) : resolveManifestText(entry.descriptionKey, entry.description || "");
  var fmt = sp && sp[3];
  var extra = sp && sp[4];
  if (entry.type === "boolean") return toggle(label, entry.key, icon);
  if (entry.type === "enum") {
    var f = fmt || function (v) {
      return entry.options && entry.options[v] || String(v);
    };
    var optKeys = manifestOptionKeys(entry);
    var opts = new Array(optKeys.length);
    for (var oi = 0; oi < optKeys.length; oi++) {
      var v = optKeys[oi];
      opts[oi] = radio(f(v), entry.key, v);
    }
    var enumNode = submenu(label, icon, opts, heading(label, sub));
    if (entry.key === "preferredVideoQuality") {
      var clampInfo = clampInfoOverride !== undefined ? clampInfoOverride : (typeof getResolutionClampInfo === "function" ? getResolutionClampInfo() : null);
      if (clampInfo && clampInfo.clamped && clampInfo.hint) {
        withHint(enumNode, clampInfo.hint);
      }
    }
    return enumNode;
  }
  if (entry.type === "number") {
    if (typeof extra === "number") return {
      name: label,
      icon: icon,
      value: entry.key,
      stepper: extra
    };
    var vals = typeof extra === "string" && getSettingsTables()[extra] || rangeValuesFor(entry);
    var _f = fmt || function (v) {
      return formatRangeVal(v, entry);
    };
    var rOpts = new Array(vals.length);
    for (var ri = 0; ri < vals.length; ri++) {
      rOpts[ri] = radio(_f(vals[ri]), entry.key, vals[ri]);
    }
    return submenu(label, icon, rOpts, heading(label, sub));
  }
  return null;
}
// The server and the name are text, which only the phone page can edit. Show them here.
function syslogTargetRow(caps) {
  if (!caps.hasControlServer || !configRead("syslogEnabled")) return null;
  var host = configRead("syslogHost");
  return {
    text: host ? t("settings.syslog.target", {
      host: host,
      port: configRead("syslogPort"),
      name: configRead("syslogName") || "AxoTube"
    }) : t("settings.syslog.noServer")
  };
}
function phoneSyncLines() {
  var info = getPairingInfo();
  if (!info) return [t("settings.phoneSync.waiting")];
  var lines = [t("settings.phoneSync.intro")];
  var addr = info.urls.filter(function (u) {
    return !!u;
  })[0];
  if (addr) lines.push(t("settings.phoneSync.address", {
    url: addr
  }));
  lines.push(t("settings.phoneSync.code", {
    code: info.code
  }));
  return lines;
}
function phoneQrPanel() {
  var content = function content() {
    var info = getPairingInfo();
    var addr = info && info.urls.filter(function (u) {
      return !!u;
    })[0];
    return !info || !addr ? [t("settings.phoneSync.noQr")] : [t("settings.phoneSync.qrHint"), {
      qrLink: "".concat(addr, "/?code=").concat(info.code)
    }];
  };
  var title = t("settings.webConfig.qrTitle");
  return {
    name: title,
    icon: "SMARTPHONE",
    value: null,
    options: {
      title: title,
      subtitle: t("settings.webConfig.qrSubtitle"),
      content: content
    }
  };
}
function webConfigLines() {
  var st = getServiceStatus();
  if (!st.checked) return [t("settings.status.checking")];
  return st.service ? [t("settings.webConfig.online")].concat(phoneSyncLines()) : [t("settings.webConfig.offline")];
}
function phoneSyncRow(caps) {
  return !caps.hasControlServer ? null : withHint(livePanel(t("settings.webConfig.title"), "PHONELINK", t("settings.webConfig.title"), t("settings.webConfig.subtitle"), webConfigLines, refreshStatus, [phoneQrPanel()]), t("settings.webConfig.rowHint"));
}
function aboutLines() {
  var lines = [t("settings.about.userscript", {
    version: AXOTUBE_VERSION
  })];
  var caps = platformCaps();
  if (!caps.hasControlServer && !caps.hasLocalProxy) return lines;
  var st = getServiceStatus();
  if (!st.checked) {
    lines.push(t("settings.status.checking"));
    return lines;
  }
  lines.push(st.service ? t("settings.about.serviceOnline", {
    version: st.service.version
  }) : t("settings.about.serviceOffline"));
  lines.push(st.proxy ? t("settings.about.proxyOnline", {
    version: st.proxy.version
  }) : t("settings.about.proxyOffline"));
  var b = st.service && st.service.bundle;
  lines.push(!b || !b.current ? t("settings.about.bundleUnknown") : b.available && b.latest ? t("settings.about.bundleUpdate", {
    current: b.current,
    latest: b.latest
  }) : t("settings.about.bundleCurrent", {
    version: b.current
  }));
  lines.push(!st.service ? t("settings.about.launchUnknown") : t("settings.about.launchMode", {
    mode: st.service.launchMode === "auto"
      ? t("settings.advanced.launch.autoShort")
      : (st.service.launchDebugger ? t("settings.advanced.launch.debuggerShort") : t("settings.advanced.launch.proxyShort"))
  }));
  return lines;
}
function socialsPanel() {
  var mk = function mk(name, icon, hintKey, url) {
    return {
      name: name,
      icon: icon,
      value: null,
      options: {
        title: name,
        subtitle: t(hintKey),
        content: [t("settings.about.scanMessage", {
          name: name
        }), {
          qrLink: url
        }]
      }
    };
  };
  var title = t("settings.about.socials.title");
  return submenu(title, "PEOPLE", [mk("GitHub", "PRIVACY_PUBLIC", "settings.about.socials.githubHint", GITHUB_URL), mk("Discord", "COMMENT", "settings.about.socials.discordHint", DISCORD_URL)], heading(title, t("settings.about.socials.subtitle")));
}
function settingsModeRow(isSimple) {
  return {
    name: t("settings.mode.title"),
    icon: "SETTINGS",
    hint: isSimple ? t("settings.mode.simpleHint") : t("settings.mode.advancedHint"),
    settingsModeToggle: true
  };
}
function sleepTimerRow() {
  return {
    name: t("settings.playback.sleepTimer.cycle") + " (" + (typeof getSleepTimerLabel === "function" ? getSleepTimerLabel(t) : "Off") + ")",
    icon: "TIMER", action: "AXO_SLEEP_TIMER_SHOW"
  };
}
function resetSectionRow(sectionId) {
  return {
    name: t("settings.reset.sectionTitle"),
    icon: "REPLAY", action: "SETTINGS_RESET_SECTION",
    actionParams: {
      section: sectionId
    }
  };
}
// Selecting a channel takes it off the list (an array write toggles the value).
function hiddenChannelsNode() {
  var stored = configRead("hiddenChannels");
  var names = Array.isArray(stored) ? stored : [];
  var title = t("settings.browsing.hiddenChannels.title");
  var rows = names.map(function (name, i) {
    return {
      name: name,
      icon: "ACCOUNT_CIRCLE",
      hint: t("settings.browsing.hiddenChannels.showAgain"),
      action: "SETTINGS_SET",
      actionParams: {
        key: "hiddenChannels",
        valName: "arrayValue",
        value: name,
        // The list gets one row shorter, so keep the focus on a row that is still there.
        index: Math.max(0, Math.min(i, names.length - 2))
      }
    };
  });
  if (!rows.length) rows.push({
    name: t("settings.browsing.hiddenChannels.empty"),
    icon: "INFO",
    cancelPopup: true
  });
  return submenu(title, "EYE_OFF", rows, heading(title, t("settings.browsing.hiddenChannels.subtitle")));
}
export function buildSettingsTree() {
  var caps = platformCaps();
  var activePlatform = getActivePlatformCached();
  var clampInfo = typeof getResolutionClampInfo === "function" ? getResolutionClampInfo() : null;
  var list = manifestList();
  if (configRead("settingsMode") === "simple") {
    var rows = [settingsModeRow(true), phoneSyncRow(caps)];
    var shownKeys = {
      settingsMode: 1
    };
    for (var i = 0; i < SIMPLE_MODE_ITEMS.length; i++) {
      var key = SIMPLE_MODE_ITEMS[i][0];
      var simpleLabel = SIMPLE_MODE_ITEMS[i][1];
      var entry = manifestSetting(key);
      if (entry && entry.tier === "simple") {
        shownKeys[key] = 1;
        var r = renderManifestSetting(entry, caps, simpleLabel, activePlatform, clampInfo);
        if (r) rows.push(r);
      }
    }
    for (var _i = 0; _i < list.length; _i++) {
      if (list[_i].tier === "simple" && !shownKeys[list[_i].key]) {
        var _r = renderManifestSetting(list[_i], caps, undefined, activePlatform, clampInfo);
        if (_r) rows.push(_r);
      }
    }
    rows.push(hiddenChannelsNode(), sleepTimerRow());
    return rows;
  }
  var placed = {
    settingsMode: 1,
    userAgentProfile: 1,
    routeColor: 1,
    launchToOnStartup: 1,
    disabledSidebarContents: 1,
    sidebarContentsOrder: 1,
    sidebarPinnedChannels: 1,
    sleepTimerMinutes: 1,
    hideWatchedVideosPages: 1,
    subscriptionHiddenChannels: 1,
    hiddenChannels: 1,
    sponsorBlockManualSkips: 1,
    sponsorBlockCategoryModes: 1,
    sponsorBlockMuteCategories: 1
  };
  var segs = getSegmentTypes();
  for (var _i2 = 0; _i2 < segs.length; _i2++) placed[segs[_i2].key] = 1;
  var pick = function pick(k) {
    placed[k] = 1;
    return renderManifestSetting(manifestSetting(k), caps, undefined, activePlatform, clampInfo);
  };
  var picks = function picks(ks) {
    return ks.map(pick);
  };
  var sec = function sec(p, icon, ch) {
    var title = t(p + ".title");
    return submenu(title, icon, ch, heading(title, t(p + ".subtitle")));
  };
  var arrSub = function arrSub(p, key, opts, icon) {
    var title = t(p + ".title");
    return {
      name: title,
      icon: icon || "TAB_MORE",
      value: null,
      arrayToEdit: key,
      menuHeader: heading(title, t(p + ".subtitle")),
      options: opts
    };
  };
  // A list setting with a fixed set of values, named by the manifest.
  var tagsNode = function tagsNode(key, icon) {
    placed[key] = 1;
    var entry = manifestSetting(key);
    if (!entry || !isDependencyMet(entry)) return null;
    var title = resolveManifestText(entry.labelKey, entry.label);
    return {
      name: title,
      icon: icon,
      value: null,
      arrayToEdit: key,
      menuHeader: heading(title, resolveManifestText(entry.descriptionKey, entry.description)),
      options: Object.keys(entry.options).map(function (id) {
        return { name: entry.options[id], icon: icon, value: id };
      })
    };
  };
  var renderSection = function renderSection(secId) {
    var secEntries = manifestSectionList(secId);
    var out = [];
    for (var _i3 = 0; _i3 < secEntries.length; _i3++) {
      var e = secEntries[_i3];
      if (!placed[e.key]) {
        placed[e.key] = 1;
        var _r2 = renderManifestSetting(e, caps, undefined, activePlatform, clampInfo);
        if (_r2) out.push(_r2);
      }
    }
    return out;
  };
  var tables = getSettingsTables();
  var presetColors = manifestThemeColors();

  // 1. Playback
  var qualityFormatSub = sec("settings.submenus.qualityFormat", "VIDEO_QUALITY_4K", picks(["preferredVideoQuality", "videoPreferredCodec", "codecPriority", "cap30fps", "blockAiSuperResolution", "preferDolby51Passthrough", "blockVoiceBoostAudio", "cinemaZoomMode"]));
  if (clampInfo && clampInfo.clamped && clampInfo.hint) {
    withHint(qualityFormatSub, clampInfo.hint);
  }
  var speedSub = sec("settings.submenus.speed", "SPEED_RUN", picks(["videoSpeed", "speedSettingsIncrement", "enableSpeedPerChannel"]));
  var videoBehaviorSub = sec("settings.submenus.videoBehavior", "REPLAY", picks(["enableStartFromZero", "enableGoHomeOnVideoEnd", "enableStopAtPlaylistEnd", "enableReturnDislike", "enableExactUploadDate", "enableChapterStrip", "enablePauseOnBlur", "enableAutoResumeOnMenuClose", "enableAutoUnstall", "sabrFallbackMode", "enableLongSessionRefresh", "enableMostReplayedHeatmap", "enableJumpToPeak", "preferSponsorBlockHighlight", "hidePremiumJumpAheadPrompt", "enableGifComments", "enableCdnResilience", "preferRedirectEnd", "hideWatchPageRows"]));
  var playerButtonsSub = sec("settings.submenus.playerButtons", "EQUALIZER", picks(["enablePatchingVideoPlayer", "enableSpeedControlsButton", "enableLoopButton", "enableChaptersButton", "enableCinemaZoomButton", "enableMPButton", "enableSwapMPWithPIP", "enableSuperThanksButton"]).concat(tagsNode("hiddenPlayerButtons", "VISIBILITY_OFF"), picks(["enableRemainingTime", "showEndingTime"])));
  var liveStreamsSub = sec("settings.submenus.liveStreams", "LIVE", picks(["enableDesktopLiveChat", "enableCompactLiveChat", "hideLiveSuperChats", "hideLivePolls", "enableLiveEdgeAutoSnap"]));
  var oledScreenOffSub = sec("settings.submenus.oledScreenOff", "HEADSET", picks(["enableAudioOnlyMode", "audioModeShowClock", "audioModeDropVideoQuality"]));
  var sleepTimerSub = sec("settings.submenus.sleepTimer", "TIMER", [sleepTimerRow(), pick("sleepTimerExitApp")]);
  var playbackSection = sec("settings.sections.playback", "VIDEO_QUALITY", [qualityFormatSub, speedSub, videoBehaviorSub, playerButtonsSub, liveStreamsSub, oledScreenOffSub, sleepTimerSub].concat(renderSection("playback"), [resetSectionRow("playback")]));

  // 2. Ads & SponsorBlock
  var sponsorBlockSub = sec("settings.submenus.sponsorBlock", "SPONSORSHIP_STAR", [pick("enableSponsorBlock"), configRead("enableSponsorBlock") ? sec("settings.ads.segmentTypes", "FILTER", segs.map(function (e) {
    return {
      name: (function (k) { return t(k); })("settings.ads.segments." + e.type),
      icon: e.icon,
      segment: e.type
    };
  })) : null].concat(picks(["enableSponsorBlockBar", "enableSponsorBlockToasts", "enableSponsorBlockUndoSkip", "sponsorBlockUndoWindowMs", "enableSponsorBlockFullBadge", "enableSponsorBlockHighlight", "enableSponsorBlockExclusiveAccess", "enableSponsorBlockHook", "sponsorBlockMinDurationSec", "enableSponsorBlockChapter", "enableSponsorBlockSubmit"])));
  var aiClutterSub = sec("settings.submenus.aiClutter", "SLASH_CIRCLE_LEFT", picks(["hideAskAiButton", "hideAiDisclosedVideos", "enableHideEndScreenCards"]));
  var adsSection = sec("settings.sections.ads", "HEALTH_AND_SAFETY", [].concat(picks(["enableAdBlock", "hidePromoShelves", "enableSsaiRecovery", "enableCleanNetworkMachine", "enablePaidPromotionOverlay"]), [sponsorBlockSub, aiClutterSub], renderSection("ads"), [resetSectionRow("ads")]));

  // 3. Home & Browsing
  var watchedPagesNode = isDependencyMet(manifestSetting("hideWatchedVideosPages")) ? arrSub("settings.browsing.hideWatched.pages", "hideWatchedVideosPages", tables.watchedPages, "BOOKMARK") : null;
  var watchedSub = sec("settings.browsing.hideWatched", "WATCH_HISTORY", [].concat(picks(["watchedVideosMode", "hideWatchedVideosThreshold", "separateWatchedShelf"]), [watchedPagesNode]));
  // Everything that takes something off the pages. The menu says "hide", so the labels do not.
  var hideElementsSub = sec("settings.submenus.hideElements", "VISIBILITY_OFF", [
    pick("hideMembersOnlyVideos"),
    pick("hidePaidVideos"),
    pick("hideFreeWithAdsVideos"),
    pick("hideChannelShelves"),
    pick("hideMusicShelf"),
    pick("hideQualityBadges"),
    hiddenChannelsNode(),
    pick("hideViewCounts"),
    // Settings for one part of YouTube only get a menu of their own.
    sec("settings.submenus.hideLibrary", "TAB_LIBRARY", [
      tagsNode("hiddenSpecialPlaylistShelves", "TAB_LIBRARY"),
      tagsNode("hiddenSpecialPlaylistTiles", "PLAY_CIRCLE"),
      tagsNode("hiddenLibraryTabs", "TAB_LIBRARY"),
    ]),
    sec("settings.submenus.hideSubscriptions", "SUBSCRIPTIONS", [
      subscriptionChannelsNode(),
    ]),
  ]);
  var deArrowSub = sec("settings.submenus.deArrow", "SPARKLE", picks(["enableDeArrowTitles", "enableDeArrowThumbnails", "enableDeArrowPeek"]));
  var hoverPreviewsSub = sec("settings.submenus.hoverPreviews", "MULTIVIEW", picks(["enablePreviews", "previewLengthSeconds", "previewMaxQuality", "previewSound"]));
  var thumbnailsSub = sec("settings.submenus.thumbnails", "VIDEO_QUALITY", picks(["enableHqThumbnails", "hqThumbnailQuality", "disableEnlargingThumbnails", "enableShrinkingThumbnails"]));
  var homeFeedSub = sec("settings.submenus.homeFeed", "HOME", [sec("settings.home.startup", "HOME", visibleStartupPages()), {
    name: t("settings.home.refreshFeed"),
    icon: "REPLAY", action: "AXO_REFRESH_FEED"
  }].concat(picks(["reloadHomeOnStartup", "removeLiveVideos", "removeTopLiveGames", "removeMostRelevant", "hideUpdateReminder", "enableContinueWatchingShelf", "scrollSpeed", "enableCreatorHearts"])));
  var sidebarSub = sec("settings.submenus.sidebar", "TAB_LIBRARY", [].concat(picks(["sortSubscriptionsByAlphabet", "disableChannelsOnSidebar", "hideAccountOnSidebar", "enableSidebarChannelButton"]), [arrSub("settings.home.sidebarItems", "disabledSidebarContents", tables.sidebarItems, "TAB_MORE"), sidebarOrderNode(), pinnedChannelsNode()]));
  var browseSection = sec("settings.sections.browse", "EXPLORE", [pick("enableShorts"), watchedSub, hideElementsSub, deArrowSub, hoverPreviewsSub, thumbnailsSub, homeFeedSub, sidebarSub].concat(renderSection("browse"), [resetSectionRow("browse")]));

  // 4. Subtitles & Language
  var subtitlesSection = sec("settings.sections.subtitles", "CLOSED_CAPTION", [sec("settings.submenus.autoSubtitles", "CAPTIONS", picks(["enableAutoSubtitles", "autoSubtitleLanguage", "autoSubtitleAllowAuto", "enableCaptionStylePersistence"])), sec("settings.submenus.originalLanguage", "TRANSLATE", picks(["enableNoTranslationAudio", "enableNoTranslationTitles"])), sec("settings.submenus.translateMenu", "LANGUAGE", picks(["enableShowUserLanguage", "enableShowOtherLanguages"]))].concat(renderSection("subtitles"), [resetSectionRow("subtitles")]));

  // 5. Remote & Controls
  var remoteButtonItems = picks(["remoteKeyRed", "remoteKeyGreen", "remoteKeyYellow", "remoteKeyBlue", "remoteKeyInfo", "remoteKeyChannelUp", "remoteKeyChannelDown"]);
  var magicRemoteItems = picks(["webosWheelAction", "enableWebosPointerAutoHide"]);
  var remoteSection = sec("settings.sections.remote", "SETTINGS_REMOTE", [].concat(picks(["enableOnePressMode", "enableLongPress", "enableLongPressFeedbackFallback", "enableLongPressPlayFromStart", "numberKeyMode", "enableQwertyKeyboard", "enableSystemKeyboard"]), [remoteButtonItems.some(Boolean) ? sec("settings.submenus.remoteButtons", "GAMEPAD", remoteButtonItems) : null, magicRemoteItems.some(Boolean) ? sec("settings.submenus.lgMagicRemote", "SETTINGS_REMOTE", magicRemoteItems) : null], renderSection("remote"), [resetSectionRow("remote")]));

  // 6. Look & Comfort
  var themeColorsSub = sec("settings.submenus.themeColors", "LENS_BLUE", [pick("themePreset"), sec("settings.appearance.theme.background", "SCREEN_SWITCH", [pick("useCustomBackground")].concat(manifestEnum("themePreset").map(function (n) {
    return radio((function (k) { return t(k); })("settings.appearance.colors." + n), "routeColor", presetColors[n]);
  }))), pick("textTheme"), pick("enableCleanWatchOverlay")]);
  var clockSub = sec("settings.submenus.onScreenClock", "SCHEDULE", picks(["clockMode", "clockFormat", "clockPosition", "clockShowSeconds"]));
  var dimmingSub = sec("settings.submenus.idleDimming", "VISIBILITY_OFF", picks(["enableScreenDimming", "dimmingTimeout", "dimmingOpacity"]));
  var sidePanelSub = sec("settings.submenus.sidePanel", "SCREEN_SWITCH", picks(["enablePanelShrink", "panelShrinkPercent"]));
  var appearanceSection = sec("settings.sections.appearance", "AUTO_AWESOME", [themeColorsSub, clockSub, dimmingSub, sidePanelSub].concat(picks(["enableReducedThumbnailBrightness", "enableYouThereRenderer"]), renderSection("appearance"), [resetSectionRow("appearance")]));

  // 7. Profiles & Casting
  var whosWatchingSub = sec("settings.submenus.whosWatching", "ACCOUNT_CIRCLE", picks(["enableWhoIsWatchingMenu", "permanentlyEnableWhoIsWatchingMenu", "enableWhosWatchingMenuOnAppExit", "enableAutoSelectProfileOnLaunch"]));
  var accountSection = sec("settings.sections.account", "SWITCH_ACCOUNTS", [whosWatchingSub, pick("enableSigninReminder"), !caps.hasControlServer ? null : {
    name: t("settings.system.restartCast"),
    icon: "CAST_ICON", action: "AXO_CAST_RESTART"
  }].concat(picks(["enableFcastReceiver", "fcastPort", "fcastLanOnlyMedia"]), renderSection("account"), [resetSectionRow("account")]));

  // 8. TV & System
  var speedMemorySub = sec("settings.submenus.speedMemory", "SPARK", picks(["performanceMode", "enableLowMemoryMode", "enableReducedMotion", "prefetchContinuations", "stripTrackingParams", "blockViewStatsTelemetry", "blockEventLogging", "enableSessionMemoryGuard", "enableFidelityMode", "enableDwellPrefetch", "enableThumbnailOverSpinner", "enableDohFallback", "dohTimeoutMs", "enableLegacyTlsProxy", "enableDeviceBudget", "enableGridWatchNext", "enablePremiumHbrSupport", "abortPendingPageRequests"]));
  var updaterRow = pick("enableUpdater");
  var updatesSub = !caps.hasNativeUpdater ? null : submenu(t("settings.system.updates.title"), "SYSTEM_UPDATE", [{
    name: t("settings.system.updates.checkNow"),
    icon: "SYSTEM_UPDATE", action: "CHECK_FOR_UPDATES"
  }, updaterRow], heading(t("settings.system.updates.title"), t("settings.system.updates.subtitle", {
    version: AXOTUBE_VERSION
  })));
  var userAgentEntry = manifestSetting("userAgentProfile");
  var userAgentSub = isSettingAllowed(userAgentEntry, caps, activePlatform) ? sec("settings.advanced.userAgent", "LANGUAGE", [radio(t("settings.advanced.userAgent.samsung"), "userAgentProfile", "samsung", ["auto"]), radio(t("settings.advanced.userAgent.android"), "userAgentProfile", "android"), radio(t("settings.advanced.userAgent.ps4"), "userAgentProfile", "ps4"), radio(t("settings.advanced.userAgent.rotate"), "userAgentProfile", "rotate")]) : null;
  var isWebosRuntime = typeof isWebOS === "function" && isWebOS();
  var launchSub = caps.supportsUserAgentOverride === false || isWebosRuntime ? null : !caps.hasControlServer ? null : submenu(t("settings.advanced.launch.title"), "CAST_MOBILE", [launchChoice(t("settings.advanced.launch.auto"), "AUTO_AWESOME", "auto"), launchChoice(t("settings.advanced.launch.proxy"), "TV", "proxy"), launchChoice(t("settings.advanced.launch.debugger"), "SETTINGS_REMOTE", "debugger")], heading(t("settings.advanced.launch.title"), t("settings.advanced.launch.subtitle")), refreshStatus);
  var tvExtrasItems = [pick("enableTizenSmartHubPreview"), pick("enableTizenScreenWake"), userAgentSub, launchSub, pick("enableWebosNativeToasts"), pick("enableWebosHardwareScreenOff"), pick("enableWebosNoReloadSpeed"), pick("enableAndroidHomeChannel"), pick("enableAndroidSystemPip"), pick("enableAndroidBackgroundAudio"), pick("enableAndroidVp9RedTintFix"), pick("enableAndroidAmbilight"), pick("autoFrameRate"), pick("autoFrameRatePauseVideoFor")];
  var tvExtrasSub = tvExtrasItems.some(Boolean) ? sec("settings.submenus.tvExtras", "YOUTUBE_TV", tvExtrasItems) : null;
  var logCategoriesNode = tagsNode("logCategories", "BUG_REPORT");
  var experimentalSub = sec("settings.submenus.experimental", "IMPROVE_YOUTUBE", picks(["enableExperimentalResolution", "experimentalMaxResolution", "enableDebugLogs", "logCategories"]).concat(logCategoriesNode, picks(["syslogEnabled", "syslogPort"]), syslogTargetRow(caps)));
  var resetAllTitle = t("settings.reset.allTitle");
  var resetAllSub = submenu(resetAllTitle, "TRASH", [{
    name: t("settings.reset.confirmAll"),
    icon: "TRASH", action: "SETTINGS_RESET_ALL"
  }, {
    name: t("settings.reset.cancel"),
    icon: "UNDO",
    cancelPopup: true
  }], heading(resetAllTitle, t("settings.reset.allSubtitle")));
  var systemSection = sec("settings.sections.system", "TV", [speedMemorySub, updatesSub, tvExtrasSub, experimentalSub, !caps.hasLocalProxy ? null : {
    name: t("settings.advanced.diagnostics.title"),
    icon: "BUG_REPORT", action: "SETTINGS_OPEN_DIAGNOSTICS"
  }, !(typeof isSafeModeActive === "function" && isSafeModeActive()) ? null : {
    name: "Exit Safe Mode",
    icon: "REPLAY", action: "AXO_EXIT_SAFE_MODE"
  }, {
    name: t("settings.system.reload"),
    icon: "YT_OUTLINE_ARROW_REPEAT_1_24", action: "AXO_RELOAD_PAGE"
  }, !caps.hasControlServer ? null : {
    name: t("settings.devAccess.title"),
    icon: "BUG_REPORT", action: "AXO_DEV_ACCESS_SHOW"
  }, pick("showWelcomeToast"), pick("showPairingToast")].concat(renderSection("system"), [resetSectionRow("system"), resetAllSub]));
  return [settingsModeRow(false), phoneSyncRow(caps), playbackSection, adsSection, browseSection, subtitlesSection, remoteSection, appearanceSection, accountSection, systemSection, livePanel(t("settings.about.title"), "INFO", t("settings.about.title"), t("settings.about.subtitle"), aboutLines, refreshStatus, [socialsPanel()]), !caps.hasControlServer ? null : {
    text: t("settings.moreOnWeb.text")
  }];
}