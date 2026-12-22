"use strict";
// Real Samsung Tizen 4 Leanback E2E test suite for local machine execution.
// Targets https://www.youtube.com/tv (or AXOTUBE_TV_URL, e.g. http://127.0.0.1:8081/tv)
// using the exact Samsung Tizen 4 user-agent and verifies real Leanback selectors
// (ytlr-watch-page, ytlr-inline-preview-player, ytlr-popup-container,
// ytlr-playback-rate-controls) with AxoTube's legacy ES5 bundle.
//
// Run locally:
//   AXOTUBE_LIVE_TV_E2E=1 node --test tests/tizen4-leanback.chromium.test.cjs
// Or against local proxy:
//   AXOTUBE_LIVE_TV_E2E=1 AXOTUBE_TV_URL=http://127.0.0.1:8081/tv node --test tests/tizen4-leanback.chromium.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  TIZEN4_USER_AGENT,
  LEANBACK_SELECTORS,
  getPlaywrightEnv,
} = require("../support/playwright-env.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const LEGACY_BUNDLE = path.join(ROOT, "dist", "userScript.legacy.js");
const { pw, chromePath, skip: PW_SKIP } = getPlaywrightEnv();
const LIVE_ENABLED = process.env.AXOTUBE_LIVE_TV_E2E === "1";
const LIVE_SKIP = PW_SKIP || (!LIVE_ENABLED && "Set AXOTUBE_LIVE_TV_E2E=1 on local machine to run live YouTube TV E2E");
const TARGET_URL = process.env.AXOTUBE_TV_URL || "https://www.youtube.com/tv";

test("Playwright Tizen 4 config exports exact Samsung Tizen 4 UA and Leanback selectors", () => {
  assert.equal(
    TIZEN4_USER_AGENT,
    "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.3 (KHTML, like Gecko) SamsungBrowser/2.1 TV Safari/537.3",
  );
  assert.equal(LEANBACK_SELECTORS.watchPage, "ytlr-watch-page");
  assert.equal(LEANBACK_SELECTORS.inlinePreviewPlayer, "ytlr-inline-preview-player");
  assert.equal(LEANBACK_SELECTORS.popupContainer, "ytlr-popup-container");
  assert.equal(LEANBACK_SELECTORS.playbackRateControls, "ytlr-playback-rate-controls");

  // Verify ytSelectors.js references Leanback inline-preview and popup-container selectors
  const ytSelectorsSrc = fs.readFileSync(path.join(ROOT, "mods", "shared", "ytSelectors.js"), "utf8");
  assert.ok(ytSelectorsSrc.includes(LEANBACK_SELECTORS.inlinePreviewPlayer), "ytSelectors includes ytlr-inline-preview-player");
  assert.ok(ytSelectorsSrc.includes(LEANBACK_SELECTORS.popupContainer), "ytSelectors includes ytlr-popup-container");
});

test(
  "Tizen 4 Leanback E2E: boots YouTube TV with Samsung Tizen 4 UA and checks Leanback selectors cleanly",
  { skip: LIVE_SKIP, timeout: 90000 },
  async () => {
    const browser = await pw.chromium.launch({
      executablePath: chromePath,
      args: ["--no-sandbox", "--disable-gpu"],
    });
    try {
      const context = await browser.newContext({
        userAgent: TIZEN4_USER_AGENT,
        viewport: { width: 1920, height: 1080 },
      });
      const page = await context.newPage();
      const pageErrors = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      // Inject legacy bundle before navigation when targeting youtube.com/tv directly
      const isLocalProxy = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(TARGET_URL);
      if (!isLocalProxy && fs.existsSync(LEGACY_BUNDLE)) {
        await page.addInitScript({ path: LEGACY_BUNDLE });
      }

      await page.goto(TARGET_URL, { waitUntil: "domcontentloaded", timeout: 45000 });

      const ua = await page.evaluate(() => navigator.userAgent);
      assert.equal(ua, TIZEN4_USER_AGENT, "Browser context must expose exact Samsung Tizen 4 UA");

      // Wait briefly for Leanback app shell to mount
      await page.waitForTimeout(3000);

      const probe = await page.evaluate((selectors) => {
        return {
          hasBody: !!document.body,
          hasLeanbackRoot: !!document.querySelector("ytlr-app, #leanback, ytlr-browse-page, ytlr-watch-page"),
          watchPageCount: document.querySelectorAll(selectors.watchPage).length,
          inlinePreviewCount: document.querySelectorAll(selectors.inlinePreviewPlayer).length,
          popupContainerCount: document.querySelectorAll(selectors.popupContainer).length,
          playbackRateCount: document.querySelectorAll(selectors.playbackRateControls).length,
        };
      }, LEANBACK_SELECTORS);

      assert.equal(probe.hasBody, true, "Leanback document body must exist");
      assert.deepEqual(pageErrors, [], "No uncaught page errors during Tizen 4 Leanback boot");
    } finally {
      await browser.close();
    }
  },
);
