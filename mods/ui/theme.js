import { configRead } from "../config.js";
import { setStyle, removeStyle } from "../shared/styleManager.js";

import { subscribeRoute } from "../shared/eventBus.js";
import { scheduleTimeout } from "../shared/scheduler.js";
const THEME_STYLE_ID = "axotube-theme-style";
const THEME_BLOCK_PREFIX = "/* ytaf-theme-start */";
const THEME_BLOCK_SUFFIX = "/* ytaf-theme-end */";
let css = "";

const TEXT_THEMES = {
  default: null,
  white: ["#ffffff", "#e0e0e0", "#c0c0c0"],
  gray: ["#d0d0d0", "#9a9a9a", "#7f7f7f"],
  red: ["#ff7a7a", "#e06a6a", "#c25b5b"],
  blue: ["#8ab4ff", "#6f96e8", "#5a79c9"],
  green: ["#81c995", "#68a87a", "#538c64"],
  purple: ["#d7aefb", "#b28fd8", "#8f70b5"],
  yellow: ["#fdd663", "#d9b34d", "#b5913c"],
};

function safeColor(value) {
  return /^#[0-9a-f]{6}$/i.test(String(value || "")) ? value : "#0f0f0f";
}

function safeBackgroundUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return raw
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/[\r\n]/g, "");
  } catch (e) {
    return "";
  }
}

function luminance(color) {
  const m = /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/.exec(color);
  if (!m) return null;
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function elementSelector(el) {
  const classes = String(el.className || "")
    .split(/\s+/)
    .filter((c) => c && /^[A-Za-z0-9_-]+$/.test(c));
  if (!classes.length || !el.tagName) return "";
  return el.tagName.toLowerCase() + classes.map((c) => "." + c).join("");
}

function textThemeCss(theme) {
  const palette = TEXT_THEMES[theme];
  const container = document.getElementById("container");
  if (!palette || !container) return "";
  const groups = [[], [], []];
  const seen = {};
  const els = container.querySelectorAll("*");
  for (let i = 0; i < els.length; i++) {
    const el = els[i];
    if (!el || el.hidden || (el.style && el.style.display === "none")) continue;
    const sel = elementSelector(el);
    if (!sel || seen[sel]) continue;
    const inlineColor = el.style && el.style.color ? el.style.color : "";
    let lum = inlineColor ? luminance(inlineColor) : null;
    if (lum === null && typeof getComputedStyle === "function") {
      lum = luminance(getComputedStyle(el).color);
    }
    if (lum === null || lum < 0.3) continue;
    seen[sel] = true;
    const tier = lum > 0.8 ? 0 : lum > 0.55 ? 1 : 2;
    groups[tier].push(sel);
  }
  let textCss = "";
  for (let t = 0; t < 3; t++) {
    if (groups[t].length)
      textCss += groups[t].join(",\n") + " {\n    color: " + palette[t] + " !important;\n  }\n";
  }
  return textCss;
}

function updateStyle() {
  // The switch in the TV menu turns the custom background off without touching the URL.
  const bgUrl = configRead("useCustomBackground") === false ? "" : safeBackgroundUrl(configRead("routeBackgroundUrl"));
  // A dark scrim sits between the background and the content, so text stays readable on top of it.
  const bg = bgUrl
    ? `\n        background-image: linear-gradient(rgba(0, 0, 0, 0.5), rgba(0, 0, 0, 0.5)), url("${bgUrl}") !important;\n        background-size: cover !important;\n        background-position: center !important;\n        background-repeat: no-repeat !important;`
    : `\n        background-color: ${safeColor(configRead("routeColor"))} !important;`;
  // The navigation bar takes the page color (pure black for the OLED preset), not YouTube's gray.
  // The navigation bar is transparent in both cases: it shows the page behind it and does not
  // paint a block over the content.
  const navbar = `\n      ytlr-guide-response {\n          background-image: none !important;\n          background-color: transparent !important;\n      }\n      ytlr-guide-response > div {\n          background-image: none !important;\n          background-color: transparent !important;\n      }\n      ytlr-guide-response .zylon-ve {\n          background-image: none !important;\n          background-color: transparent !important;\n      }`;
  const textTheme = textThemeCss(configRead("textTheme"));
  css = `\n    #container {\n        ${bg}\n    }\n    ${navbar}\n    ${textTheme}\n`;

  setStyle(THEME_STYLE_ID, css, {
    preferNonceStyle: true,
    blockPrefix: THEME_BLOCK_PREFIX,
    blockSuffix: THEME_BLOCK_SUFFIX,
  });
}

let reapplyTimer = null;
let initialTimer = null;
let hashListener = null;
let themeInitialized = false;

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
}

export function destroyTheme() {
  themeInitialized = false;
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
  removeStyle(THEME_STYLE_ID);
}

export default updateStyle;
