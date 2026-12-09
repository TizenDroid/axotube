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

function textThemeCss(theme) {
  var palette = TEXT_THEMES[theme];
  if (!palette) return "";
  return (
    "\n    #container,\n" +
    "    yt-formatted-string,\n" +
    "    ytlr-tile-metadata-renderer,\n" +
    '    ytlr-tile-metadata-renderer [idomkey="title"],\n' +
    "    ytlr-guide-entry-renderer,\n" +
    "    ytlr-video-title-tray,\n" +
    "    ytlr-watch-metadata,\n" +
    "    ytlr-overlay-panel-header-renderer {\n" +
    "        color: var(--axo-text-primary) !important;\n" +
    "    }\n" +
    "    ytlr-line,\n" +
    "    ytlr-line-renderer,\n" +
    "    ytlr-tile-metadata-renderer ytlr-line,\n" +
    "    ytlr-tile-metadata-renderer ytlr-line-renderer,\n" +
    '    ytlr-watch-metadata [idomkey="details-container"],\n' +
    '    ytlr-overlay-panel-header-renderer [idomkey="subtitle"] {\n' +
    "        color: var(--axo-text-secondary) !important;\n" +
    "    }\n"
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

  var rootVars =
    "\n    :root {\n" +
    "        --axo-bg: " + tokens.bg + ";\n" +
    "        --axo-surface: " + tokens.surface + ";\n" +
    "        --axo-surface-elevated: " + tokens.surfaceElevated + ";\n" +
    "        --axo-scrim: " + tokens.scrim + ";\n" +
    "        --axo-text-primary: " + tokens.textPrimary + ";\n" +
    "        --axo-text-secondary: " + tokens.textSecondary + ";\n" +
    "    }\n";

  // A dark scrim sits between the background and the content, so text stays readable on top of it.
  var containerBg = bgUrl
    ? '\n        background-color: var(--axo-bg) !important;\n        background-image: linear-gradient(rgba(0, 0, 0, 0.5), rgba(0, 0, 0, 0.5)), url("' +
      bgUrl +
      '") !important;\n        background-size: cover !important;\n        background-position: center !important;\n        background-repeat: no-repeat !important;'
    : "\n        background-color: " + tokens.bg + " !important;\n        background-image: none !important;";

  var pageContainersBg = bgUrl
    ? '\n        background-color: var(--axo-bg) !important;\n        background-image: linear-gradient(rgba(0, 0, 0, 0.5), rgba(0, 0, 0, 0.5)), url("' +
      bgUrl +
      '") !important;\n        background-size: cover !important;\n        background-position: center !important;\n        background-repeat: no-repeat !important;'
    : "\n        background-color: var(--axo-bg) !important;\n        background-image: none !important;";

  var pageContainers =
    "\n    html,\n" +
    "    body,\n" +
    "    ytlr-app,\n" +
    "    ytlr-surface-page,\n" +
    "    ytlr-tv-browse-renderer,\n" +
    "    ytlr-classic-search-page,\n" +
    "    ytlr-welcome,\n" +
    "    ytlr-welcome-immersive-value-prop {" +
    pageContainersBg +
    "\n    }\n";

  var backdropOverrides =
    "\n    ytlr-app-background-container,\n" +
    "    ytlr-app-background-container::before,\n" +
    "    ytlr-app-background-container::after {\n" +
    "        background-color: transparent !important;\n" +
    "        background-image: none !important;\n" +
    "    }\n";

  var surfaceContainers =
    "\n    ytlr-animated-overlay,\n" +
    "    ytlr-overlay-panel-renderer > div,\n" +
    "    yt-overlay-toast-renderer {\n" +
    "        background-color: var(--axo-surface) !important;\n" +
    "    }\n" +
    '    ytlr-overlay-panel-renderer [idomkey="overlay-content-container"] {\n' +
    "        background-color: transparent !important;\n" +
    "        background-image: none !important;\n" +
    "        border: none !important;\n" +
    "        box-shadow: none !important;\n" +
    "    }\n" +
    "    ytlr-ghost-box {\n" +
    "        background-color: var(--axo-surface-elevated) !important;\n" +
    "    }\n";

  var textTheme = textThemeCss(configRead("textTheme"));

  // The navigation bar is transparent so it shows the page behind it without painting a block.
  var navbar =
    "\n      ytlr-guide-response {\n" +
    "          background-image: none !important;\n" +
    "          background-color: transparent !important;\n" +
    "      }\n" +
    "      ytlr-guide-response > div {\n" +
    "          background-image: none !important;\n" +
    "          background-color: transparent !important;\n" +
    "      }\n" +
    "      ytlr-guide-response .zylon-ve {\n" +
    "          background-image: none !important;\n" +
    "          background-color: transparent !important;\n" +
    "      }\n";

  css =
    rootVars +
    "\n    #container {" +
    containerBg +
    "\n    }\n" +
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

var reapplyTimer = null;
var initialTimer = null;
var hashListener = null;
var themeConfigListener = null;
var themeInitialized = false;

function onThemeConfigChange(e) {
  var key = e && e.detail ? e.detail.key : null;
  if (!key || !THEME_REACTIVE_KEYS[key]) return;
  if (key === "themePreset") {
    lastColorSource = "themePreset";
  } else if (key === "routeColor") {
    lastColorSource = "routeColor";
  }
  updateStyle();
}

export function initTheme() {
  if (themeInitialized) {
    updateStyle();
    return;
  }
  themeInitialized = true;
  updateStyle();
  initialTimer = scheduleTimeout(updateStyle, 1500);
  if (typeof window !== "undefined" && window.addEventListener) {
    hashListener = function () {
      if (typeof reapplyTimer === "function") reapplyTimer();
      reapplyTimer = scheduleTimeout(updateStyle, 150);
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
