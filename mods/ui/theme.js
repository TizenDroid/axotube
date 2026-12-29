import { configRead, configChangeEmitter } from "../config.js";
import { setStyle, removeStyle } from "../shared/styleManager.js";

import { subscribeRoute } from "../shared/eventBus.js";
import { scheduleTimeout } from "../shared/scheduler.js";

var THEME_STYLE_ID = "axotube-theme-style";
var THEME_BLOCK_PREFIX = "/* ytaf-theme-start */";
var THEME_BLOCK_SUFFIX = "/* ytaf-theme-end */";
var css = "";

export var THEME_PRESET_COLORS = {
  default: "#0f0f0f",
  black: "#000000",
  darkGray: "#1c1a1a",
  charcoal: "#121212",
  navy: "#0d1b2a",
  darkRed: "#3b0505",
  darkGreen: "#052e1b",
  darkPurple: "#1a1025",
};

var TEXT_THEMES = {
  default: null,
  white: ["#ffffff", "#e0e0e0", "#c0c0c0"],
  gray: ["#d0d0d0", "#9a9a9a", "#7f7f7f"],
  red: ["#ff7a7a", "#e06a6a", "#c25b5b"],
  blue: ["#8ab4ff", "#6f96e8", "#5a79c9"],
  green: ["#81c995", "#68a87a", "#538c64"],
  purple: ["#d7aefb", "#b28fd8", "#8f70b5"],
  yellow: ["#fdd663", "#d9b34d", "#b5913c"],
};

var THEME_REACTIVE_KEYS = {
  routeColor: true,
  routeBackgroundUrl: true,
  useCustomBackground: true,
  themePreset: true,
  textTheme: true,
};

var lastColorSource = null;
var hasSeenThemeConfig = false;
var lastSeenPreset = undefined;
var lastSeenRouteColor = undefined;
var lastAppliedCss = null;
var lastBodyClassName = null;

function safeColor(value) {
  return /^#[0-9a-f]{6}$/i.test(String(value || "")) ? String(value) : "#0f0f0f";
}

function getPresetColor(preset) {
  if (typeof preset !== "string") return null;
  if (Object.prototype.hasOwnProperty.call(THEME_PRESET_COLORS, preset)) {
    return THEME_PRESET_COLORS[preset];
  }
  return null;
}

export function resolveThemeRouteColor(routeColor, themePreset, colorSource) {
  var presetColor = getPresetColor(themePreset);
  var validRoute = /^#[0-9a-f]{6}$/i.test(String(routeColor || "")) ? String(routeColor) : null;
  if (colorSource === "themePreset" && presetColor) {
    return presetColor;
  }
  if (colorSource === "routeColor" && validRoute) {
    return validRoute;
  }
  var hasExplicitRouteColor = validRoute && validRoute.toLowerCase() !== "#0f0f0f";
  if (!hasExplicitRouteColor && presetColor) {
    return presetColor;
  }
  return safeColor(routeColor);
}

function clampByte(n) {
  if (n < 0) return 0;
  if (n > 255) return 255;
  return Math.round(n);
}

function toHexByte(n) {
  var h = clampByte(n).toString(16);
  return h.length < 2 ? "0" + h : h;
}

function liftHexColor(hex, delta) {
  var clean = safeColor(hex);
  var r = parseInt(clean.slice(1, 3), 16);
  var g = parseInt(clean.slice(3, 5), 16);
  var b = parseInt(clean.slice(5, 7), 16);
  return "#" + toHexByte(r + delta) + toHexByte(g + delta) + toHexByte(b + delta);
}

export function computeThemeTokens(routeColor, textTheme) {
  var bg = safeColor(routeColor);
  var surface = liftHexColor(bg, 18);
  var elevated = liftHexColor(bg, 30);
  var palette = TEXT_THEMES[textTheme] || null;
  var textPrimary = palette ? palette[0] : "#f1f1f1";
  var textSecondary = palette ? palette[1] : "#aaaaaa";
  return {
    bg: bg,
    surface: surface,
    surfaceElevated: elevated,
    scrim: "rgba(0, 0, 0, 0.55)",
    textPrimary: textPrimary,
    textSecondary: textSecondary,
  };
}

function safeBackgroundUrl(value) {
  var raw = String(value || "").trim();
  if (!raw) return "";
  try {
    var parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return raw
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/[\r\n]/g, "");
  } catch (e) {
    return "";
  }
}

function textThemeCss(theme, tokens) {
  var palette = TEXT_THEMES[theme];
  if (!palette) return "";
  var primary = (tokens && tokens.textPrimary) || palette[0];
  var secondary = (tokens && tokens.textSecondary) || palette[1];
  return (
    "body.app-quality-root #container,body.app-quality-root yt-formatted-string,body.app-quality-root yt-core-attributed-string,body.app-quality-root ytlr-tile-metadata-renderer,body.app-quality-root yt-lockup-metadata-view-model,body.app-quality-root ytlr-guide-entry-renderer,body.app-quality-root ytlr-video-title-tray,body.app-quality-root ytlr-watch-metadata,body.app-quality-root ytlr-overlay-panel-header-renderer," +
    "#container,yt-formatted-string,yt-core-attributed-string,ytlr-tile-metadata-renderer,yt-lockup-metadata-view-model,ytlr-guide-entry-renderer,ytlr-video-title-tray,ytlr-watch-metadata,ytlr-overlay-panel-header-renderer{color:" +
    primary +
    "!important}" +
    "body.app-quality-root ytlr-line,body.app-quality-root ytlr-line-renderer,body.app-quality-root ytlr-tile-metadata-renderer ytlr-line,body.app-quality-root ytlr-tile-metadata-renderer ytlr-line-renderer,body.app-quality-root yt-content-metadata-view-model,body.app-quality-root yt-metadata-row,body.app-quality-root yt-lockup-metadata-view-model yt-metadata-row," +
    "ytlr-line,ytlr-line-renderer,ytlr-tile-metadata-renderer ytlr-line,ytlr-tile-metadata-renderer ytlr-line-renderer,yt-content-metadata-view-model,yt-metadata-row,yt-lockup-metadata-view-model yt-metadata-row{color:" +
    secondary +
    "!important}"
  );
}

function updateStyle() {
  // The switch in the TV menu turns the custom background off without touching the URL.
  var bgUrl =
    configRead("useCustomBackground") === false
      ? ""
      : safeBackgroundUrl(configRead("routeBackgroundUrl"));
  var curRouteColor = configRead("routeColor");
  var curPreset = configRead("themePreset");

  if (hasSeenThemeConfig) {
    if (curRouteColor !== lastSeenRouteColor) {
      lastColorSource = "routeColor";
    } else if (curPreset !== lastSeenPreset) {
      lastColorSource = "themePreset";
    }
  }
  hasSeenThemeConfig = true;
  lastSeenRouteColor = curRouteColor;
  lastSeenPreset = curPreset;

  var effectiveColor = resolveThemeRouteColor(curRouteColor, curPreset, lastColorSource);
  var tokens = computeThemeTokens(effectiveColor, configRead("textTheme"));
  var hasCustomTheme = !!bgUrl || effectiveColor.toLowerCase() !== "#0f0f0f";

  var rootVars =
    ":root{--axo-bg:" + tokens.bg +
    ";--axo-surface:" + tokens.surface +
    ";--axo-surface-elevated:" + tokens.surfaceElevated +
    ";--axo-scrim:" + tokens.scrim +
    ";--axo-text-primary:" + tokens.textPrimary +
    ";--axo-text-secondary:" + tokens.textSecondary + "}";

  var bgImgRules = bgUrl
    ? 'background-color:' + tokens.bg + '!important;background-image:linear-gradient(rgba(0,0,0,0.5),rgba(0,0,0,0.5)),url("' +
      bgUrl +
      '")!important;background-size:cover!important;background-position:center!important;background-repeat:no-repeat!important'
    : "";

  var containerBg = bgUrl
    ? bgImgRules
    : "background-color:" + tokens.bg + "!important;background-image:none!important";

  var pageContainersBg = bgUrl
    ? bgImgRules
    : "background-color:" + tokens.bg + "!important;background-image:none!important";

  var pageContainers =
    "html,body,body.app-quality-root,body.app-quality-root #container,body.app-quality-root ytlr-app,body.app-quality-root ytlr-surface-page,body.app-quality-root ytlr-tv-browse-renderer,body.app-quality-root ytlr-classic-search-page,body.app-quality-root ytlr-welcome,body.app-quality-root ytlr-welcome-immersive-value-prop," +
    "ytlr-app,ytlr-surface-page,ytlr-tv-browse-renderer,ytlr-classic-search-page,ytlr-welcome,ytlr-welcome-immersive-value-prop{" +
    pageContainersBg + "}";

  var backdropOverrides =
    "body.app-quality-root ytlr-app-background-container,body.app-quality-root ytlr-app-background-container::before,body.app-quality-root ytlr-app-background-container::after," +
    "ytlr-app-background-container,ytlr-app-background-container::before,ytlr-app-background-container::after{background-color:transparent!important;background-image:none!important}" +
    (hasCustomTheme
      ? "body.app-quality-root ytlr-app-background-container > div,ytlr-app-background-container > div{background-color:transparent!important;background-image:none!important;opacity:0!important}"
      : "");

  var surfaceContainers =
    "body.app-quality-root ytlr-animated-overlay,body.app-quality-root ytlr-overlay-panel-renderer > div,body.app-quality-root yt-overlay-toast-renderer," +
    "ytlr-animated-overlay,ytlr-overlay-panel-renderer > div,yt-overlay-toast-renderer{background-color:" + tokens.surface + "!important}" +
    "body.app-quality-root ytlr-overlay-panel-renderer > div > div,body.app-quality-root ytlr-overlay-panel-renderer ytlr-overlay-panel-item-list-renderer," +
    "ytlr-overlay-panel-renderer > div > div,ytlr-overlay-panel-renderer ytlr-overlay-panel-item-list-renderer{background-color:transparent!important;background-image:none!important;border:none!important;box-shadow:none!important}" +
    "body.app-quality-root ytlr-ghost-box,ytlr-ghost-box{background-color:" + tokens.surfaceElevated + "!important}" +
    "body.app-quality-root.WEB_PAGE_TYPE_WATCH,body.app-quality-root.WEB_PAGE_TYPE_WATCH #container,body.app-quality-root.WEB_PAGE_TYPE_WATCH ytlr-surface-page,body.app-quality-root.WEB_PAGE_TYPE_WATCH ytlr-tv-browse-renderer," +
    ".WEB_PAGE_TYPE_WATCH #container,.WEB_PAGE_TYPE_WATCH ytlr-surface-page,.WEB_PAGE_TYPE_WATCH ytlr-tv-browse-renderer{background-color:transparent!important;background-image:none!important}" +
    "body.app-quality-root.WEB_PAGE_TYPE_WATCH ytlr-watch-default ytlr-animated-overlay,.WEB_PAGE_TYPE_WATCH ytlr-watch-default ytlr-animated-overlay,ytlr-watch-default ytlr-animated-overlay{background-color:transparent!important}";

  var textTheme = textThemeCss(configRead("textTheme"), tokens);

  var navbar =
    "body.app-quality-root ytlr-guide-response,ytlr-guide-response{background-image:none!important;background-color:transparent!important}" +
    "body.app-quality-root ytlr-guide-response > div,body.app-quality-root ytlr-guide-response .zylon-ve,ytlr-guide-response > div,ytlr-guide-response .zylon-ve{background-image:none!important;background-color:transparent!important}";

  css =
    rootVars +
    "#container{" + containerBg + "}" +
    pageContainers +
    backdropOverrides +
    surfaceContainers +
    textTheme +
    navbar;

  if (css === lastAppliedCss) return;
  lastAppliedCss = css;

  setStyle(THEME_STYLE_ID, css, {
    preferNonceStyle: true,
    blockPrefix: THEME_BLOCK_PREFIX,
    blockSuffix: THEME_BLOCK_SUFFIX,
  });
}

var MIRRORED_STATE_PREFIXES = ["axotube-", "axo-"];

function isMirroredStateClass(cls) {
  if (!cls || typeof cls !== "string") return false;
  for (var i = 0; i < MIRRORED_STATE_PREFIXES.length; i++) {
    if (cls.indexOf(MIRRORED_STATE_PREFIXES[i]) === 0) return true;
  }
  return false;
}

export function syncHtmlStateClasses(docOverride) {
  var doc = docOverride || (typeof document !== "undefined" ? document : null);
  if (!doc || !doc.documentElement || !doc.documentElement.classList) return;
  var htmlCls = doc.documentElement.classList;
  var bodyCls = doc.body && doc.body.classList ? doc.body.classList : null;

  var perfMode = typeof configRead === "function" ? configRead("performanceMode") : "off";
  var wantMedium = perfMode === "medium";
  var wantBalanced = perfMode === "balanced" || perfMode === "ultra";
  var wantUltra = perfMode === "ultra";
  var wantReduced = wantBalanced || (typeof configRead === "function" && !!configRead("enableReducedMotion"));
  var wantDimThumbs = typeof configRead === "function" && !!configRead("enableReducedThumbnailBrightness");

  var perfClasses = [
    ["axotube-perf-medium", wantMedium],
    ["axotube-perf-balanced", wantBalanced],
    ["axotube-perf-ultra", wantUltra],
    ["axotube-reduced-motion", wantReduced],
    ["axo-dim-thumbnails", wantDimThumbs],
  ];
  var htmlHasContains = typeof htmlCls.contains === "function";
  var bodyHasContains = bodyCls && typeof bodyCls.contains === "function";
  for (var p = 0; p < perfClasses.length; p++) {
    var name = perfClasses[p][0];
    var active = perfClasses[p][1];
    if (active) {
      if (typeof htmlCls.add === "function" && (!htmlHasContains || !htmlCls.contains(name))) {
        htmlCls.add(name);
      }
      if (bodyCls && typeof bodyCls.add === "function" && (!bodyHasContains || !bodyCls.contains(name))) {
        bodyCls.add(name);
      }
    } else {
      if (typeof htmlCls.remove === "function" && (!htmlHasContains || htmlCls.contains(name))) {
        htmlCls.remove(name);
      }
      if (bodyCls && typeof bodyCls.remove === "function" && (!bodyHasContains || bodyCls.contains(name))) {
        bodyCls.remove(name);
      }
    }
  }

  if (bodyCls && typeof doc.body.className === "string" && doc.body.className) {
    var curClassName = doc.body.className;
    if (docOverride || curClassName !== lastBodyClassName) {
      if (!docOverride) lastBodyClassName = curClassName;
      var tokens = curClassName.split(/\s+/);
      for (var t = 0; t < tokens.length; t++) {
        var tok = tokens[t];
        if (
          isMirroredStateClass(tok) &&
          typeof htmlCls.add === "function" &&
          (!htmlHasContains || !htmlCls.contains(tok))
        ) {
          htmlCls.add(tok);
        }
      }
    }
  }
}

var reapplyTimer = null;
var initialTimer = null;
var hashListener = null;
var themeConfigListener = null;
var themeInitialized = false;

var STATE_CLASS_KEYS = {
  performanceMode: true,
  enableReducedMotion: true,
  enableReducedThumbnailBrightness: true,
  watchedVideosMode: true,
};

function onThemeConfigChange(e) {
  var key = e && e.detail ? e.detail.key : null;
  if (!key) return;
  if (STATE_CLASS_KEYS[key]) {
    syncHtmlStateClasses();
  }
  if (!THEME_REACTIVE_KEYS[key]) return;
  if (key === "themePreset") {
    lastColorSource = "themePreset";
  } else if (key === "routeColor") {
    lastColorSource = "routeColor";
  }
  updateStyle();
}

export function initTheme() {
  if (themeInitialized) {
    syncHtmlStateClasses();
    updateStyle();
    return;
  }
  themeInitialized = true;
  syncHtmlStateClasses();
  updateStyle();
  initialTimer = scheduleTimeout(function () {
    syncHtmlStateClasses();
    updateStyle();
  }, 1500);
  if (typeof window !== "undefined" && window.addEventListener) {
    hashListener = function () {
      if (typeof reapplyTimer === "function") reapplyTimer();
      reapplyTimer = scheduleTimeout(function () {
        syncHtmlStateClasses();
        updateStyle();
      }, 150);
    };
    hashListener = subscribeRoute(hashListener);
  }
  if (
    !themeConfigListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    themeConfigListener = onThemeConfigChange;
    configChangeEmitter.addEventListener("configChange", themeConfigListener);
  }
}

export function destroyTheme() {
  themeInitialized = false;
  lastColorSource = null;
  hasSeenThemeConfig = false;
  lastSeenPreset = undefined;
  lastSeenRouteColor = undefined;
  lastAppliedCss = null;
  lastBodyClassName = null;
  if (initialTimer) {
    if (typeof initialTimer === "function") initialTimer();
    initialTimer = null;
  }
  if (reapplyTimer) {
    if (typeof reapplyTimer === "function") reapplyTimer();
    reapplyTimer = null;
  }
  if (hashListener && typeof window !== "undefined" && window.removeEventListener) {
    if (typeof hashListener === "function") hashListener();
    hashListener = null;
  }
  if (
    themeConfigListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    configChangeEmitter.removeEventListener("configChange", themeConfigListener);
    themeConfigListener = null;
  }
  removeStyle(THEME_STYLE_ID);
}

export default updateStyle;
