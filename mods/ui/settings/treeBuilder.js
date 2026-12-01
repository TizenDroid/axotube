// Declarative manifest-driven TV settings tree builder, capability gating,
// option label formatting, and live info panel data providers.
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

export function areDependenciesMet(entry) {
  if (!entry || !Array.isArray(entry.dependsOn) || !entry.dependsOn.length) return true;
  for (let i = 0; i < entry.dependsOn.length; i++) {
    const d = entry.dependsOn[i];
    if (typeof d === "string") { if (!configRead(d)) return false; }
    else if (d && d.key) {
      const v = configRead(d.key);
      if ((d.notValue !== undefined && v === d.notValue) || (d.value !== undefined && v !== d.value)) return false;
    }
  }
  return true;
}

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

const SECTION_ICON = { ads: "HEALTH_AND_SAFETY", playback: "PLAY_CIRCLE", browse: "EXPLORE", appearance: "AUTO_AWESOME", interface: "SETTINGS_REMOTE", account: "ACCOUNT_CIRCLE", system: "SETTINGS" };
const CUSTOM_CONTROLS = { segmentMode: 1, derived: 1, tags: 1, json: 1, themeColor: 1, url: 1 };
const SPECIAL_RENDER = {
  enableAdBlock: ["settings.ads.blockAds", "HEALTH_AND_SAFETY"],
  enableSponsorBlock: ["settings.ads.sponsorBlock", "SPONSORSHIP_STAR"],
  previewLengthSeconds: ["settings.browsing.previews.length", "TIMER", null, null, 5],
  watchedVideosMode: ["settings.browsing.hideWatched.mode.title", "VISIBILITY_OFF", "settings.browsing.hideWatched.mode.subtitle"],
  hideWatchedVideosThreshold: ["settings.browsing.hideWatched.threshold.title", "TIMER", "settings.browsing.hideWatched.threshold.subtitle"],
  separateWatchedShelf: ["settings.browsing.hideWatched.separateShelf", "REPLAY"],
  dimmingTimeout: [null, "TIMER", null, dimLabel, "dimTimeouts"],
};

export function renderManifestSetting(entry, caps) {
  if (!entry || !isSettingAllowed(entry, caps) || CUSTOM_CONTROLS[entry.control]) return null;
  const sp = SPECIAL_RENDER[entry.key];
  const label = sp && sp[0] ? t(sp[0]) : entry.label;
  const icon = (sp && sp[1]) || entry.icon || SECTION_ICON[entry.section] || "SETTINGS";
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

export function buildSettingsTree() {
  const caps = platformCaps();
  const list = manifestList();

  if (configRead("settingsMode") === "simple") {
    const rows = [settingsModeRow(true)];
    for (let i = 0; i < list.length; i++) {
      if (list[i].tier === "simple" && list[i].key !== "settingsMode") {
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
  const sub = (title, subtitle, icon, ch) => submenu(title, icon, ch, heading(title, subtitle));
  const arrSub = (p, key, opts) => { const title = t(`${p}.title`); return { name: title, icon: "LIST", value: null, arrayToEdit: key, menuHeader: heading(title, t(`${p}.subtitle`)), options: opts }; };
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
  const previewsSub = sec("settings.browsing.previews", "PLAY_CIRCLE", picks(["enablePreviews", "previewLengthSeconds", "previewMaxQuality", "previewSound"]));
  const watchedSub = sec("settings.browsing.hideWatched", "VISIBILITY_OFF", [
    ...picks(["watchedVideosMode", "hideWatchedVideosThreshold", "separateWatchedShelf"]),
    arrSub("settings.browsing.hideWatched.pages", "hideWatchedVideosPages", tables.watchedPages),
  ]);
  const homePicks = picks(["reloadHomeOnStartup", "disableChannelsOnSidebar", "sortSubscriptionsByAlphabet"]);
  const themeRows = picks(["themePreset", "useCustomBackground", "textTheme"]);
  const updaterRow = pick("enableUpdater");
  const presetColors = manifestThemeColors();

  return [
    settingsModeRow(false),
    sub(t("settings.playback.title"), t("settings.playback.subtitle"), "PLAY_CIRCLE", [...renderSection("playback"), sleepTimerRow()]),
    sec("settings.playerControls", "SETTINGS_REMOTE", renderSection("interface")),
    sub(t("settings.ads.title"), t("settings.ads.subtitle"), "SLASH_CIRCLE_LEFT", [
      pick("enableAdBlock"),
      pick("enableSponsorBlock"),
      sec("settings.ads.segmentTypes", "SETTINGS", segs.map((e) => ({ name: t(`settings.ads.segments.${e.type}`), icon: e.icon, segment: e.type }))),
      ...renderSection("ads"),
    ]),
    sec("settings.browsing", "EXPLORE", [previewsSub, watchedSub, ...renderSection("browse")]),
    sec("settings.home", "HOME", [
      sec("settings.home.startup", "TV", tables.startupPages),
      homePicks[0],
      arrSub("settings.home.sidebarItems", "disabledSidebarContents", tables.sidebarItems),
      homePicks[1], homePicks[2],
      { name: t("settings.home.refreshFeed"), icon: "REPLAY", action: "AXO_REFRESH_FEED" },
    ]),
    sec("settings.appearance", "AUTO_AWESOME", [
      sec("settings.appearance.theme", "LENS_BLUE", [
        themeRows[0],
        sec("settings.appearance.theme.background", "LENS_BLACK", [
          themeRows[1],
          ...manifestEnum("themePreset").map((n) => radio(t(`settings.appearance.colors.${n}`), "routeColor", presetColors[n])),
        ]),
        themeRows[2],
      ]),
      ...renderSection("appearance"),
    ]),
    sub(t("settings.axotube.title"), t("settings.axotube.subtitle"), "SPARK", [
      !caps.hasControlServer ? null : withHint(livePanel(t("settings.webConfig.title"), "PHONELINK", t("settings.webConfig.title"), t("settings.webConfig.subtitle"), webConfigLines, refreshStatus, [phoneQrPanel()]), t("settings.webConfig.rowHint")),
      ...renderSection("account"),
      !caps.hasNativeUpdater ? null : submenu(t("settings.system.updates.title"), "SYSTEM_UPDATE", [{ name: t("settings.system.updates.checkNow"), icon: "SYSTEM_UPDATE", action: "CHECK_FOR_UPDATES" }, updaterRow], heading(t("settings.system.updates.title"), t("settings.system.updates.subtitle", { version: AXOTUBE_VERSION }))),
      !caps.hasControlServer ? null : { name: t("settings.system.restartCast"), icon: "CAST_ICON", action: "AXO_CAST_RESTART" },
      !(typeof isSafeModeActive === "function" && isSafeModeActive()) ? null : { name: "Exit Safe Mode & Reload", icon: "REPLAY", action: "AXO_EXIT_SAFE_MODE" },
      { name: t("settings.system.reload"), icon: "REPLAY", action: "AXO_RELOAD_PAGE" },
    ]),
    sub(t("settings.advanced.title"), t("settings.advanced.subtitle"), "SETTINGS", [
      !caps.hasLocalProxy ? null : { name: t("settings.advanced.diagnostics.title"), icon: "BUG_REPORT", action: "SETTINGS_OPEN_DIAGNOSTICS" },
      sec("settings.advanced.userAgent", "LANGUAGE", [
        radio(t("settings.advanced.userAgent.samsung"), "userAgentProfile", "samsung", ["auto"]),
        radio(t("settings.advanced.userAgent.android"), "userAgentProfile", "android"),
      ]),
      !caps.hasControlServer ? null : submenu(t("settings.advanced.launch.title"), "CAST_MOBILE", [launchChoice(t("settings.advanced.launch.proxy"), "TV", false), launchChoice(t("settings.advanced.launch.debugger"), "SETTINGS_REMOTE", true)], heading(t("settings.advanced.launch.title"), t("settings.advanced.launch.subtitle")), refreshStatus),
      ...renderSection("system"),
    ]),
    livePanel(t("settings.about.title"), "INFO", t("settings.about.title"), t("settings.about.subtitle"), aboutLines, refreshStatus, [socialsPanel()]),
    !caps.hasControlServer ? null : { text: t("settings.moreOnWeb.text") },
  ];
}
