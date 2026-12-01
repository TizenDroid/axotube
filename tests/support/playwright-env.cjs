"use strict";
const fs = require("node:fs");

const TIZEN4_USER_AGENT =
  "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.3 (KHTML, like Gecko) SamsungBrowser/2.1 TV Safari/537.3";

const LEANBACK_SELECTORS = Object.freeze({
  watchPage: "ytlr-watch-page",
  inlinePreviewPlayer: "ytlr-inline-preview-player",
  popupContainer: "ytlr-popup-container",
  playbackRateControls: "ytlr-playback-rate-controls",
});

function isPlaywrightDisabledInEnv() {
  if (process.env.AXOTUBE_RUN_PLAYWRIGHT === "1") return false;
  if (process.env.AXOTUBE_SKIP_PLAYWRIGHT === "1") return true;
  if (process.env.GITHUB_ACTIONS === "true" || process.env.CI === "true") return true;
  return false;
}

function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_PATH,
    "playwright",
    "playwright-core",
    "/opt/npm-tools/node_modules/playwright",
  ];
  for (const c of candidates) {
    if (!c) continue;
    try {
      return require(c);
    } catch (e) {
      // try next location
    }
  }
  return null;
}

function resolveChromePath(pw) {
  const envCandidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    process.env.CHROME_PATH,
  ];
  for (const p of envCandidates) {
    if (p && fs.existsSync(p)) return p;
  }
  if (!pw || !pw.chromium || typeof pw.chromium.executablePath !== "function") {
    return null;
  }
  try {
    const p = pw.chromium.executablePath();
    return p && fs.existsSync(p) ? p : null;
  } catch (e) {
    return null;
  }
}

function getPlaywrightEnv() {
  if (isPlaywrightDisabledInEnv()) {
    return { pw: null, chromePath: null, skip: "Playwright tests disabled on CI" };
  }
  const pw = loadPlaywright();
  const chromePath = resolveChromePath(pw);
  const skip = pw && chromePath ? false : "Playwright Chromium not installed";
  return { pw, chromePath, skip };
}

module.exports = {
  TIZEN4_USER_AGENT,
  LEANBACK_SELECTORS,
  isPlaywrightDisabledInEnv,
  loadPlaywright,
  resolveChromePath,
  getPlaywrightEnv,
};
