"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("./support/chrome47.cjs");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function stripModule(rel) {
  return read(rel)
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
}

function loadYtSelectors(winOverride, docOverride) {
  const win = winOverride || {};
  const doc = docOverride || null;
  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    Date,
    console,
  });
  const src =
    stripModule("mods/shared/ytSelectors.js") +
    "\n;globalThis.__ytSelectors = { YT_SELECTORS, queryOne, queryAll, isElementClosingOrHidden, hasOpenOverlayInDom, checkSelectorHealth };";
  vm.runInContext(src, ctx, { filename: "mods/shared/ytSelectors.js" });
  return { mod: ctx.__ytSelectors, win };
}

function makeEl(opts) {
  const o = opts || {};
  const classes = new Set(o.classes || []);
  const attrs = Object.assign({}, o.attrs || {});
  const children = o.children || {};
  return {
    id: o.id || "",
    className: Array.from(classes).join(" "),
    classList: {
      contains: (c) => classes.has(c),
    },
    style: Object.assign({}, o.style || {}),
    getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
    querySelector: (sel) => (Object.prototype.hasOwnProperty.call(children, sel) ? children[sel] : null),
  };
}

test("ytSelectors.js is ES5-safe and exports complete YT_SELECTORS registry", () => {
  const src = read("mods/shared/ytSelectors.js").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(src, /\b(const|let)\s+/, "ytSelectors.js must use var only (ES5)");
  assert.doesNotMatch(src, /=>/, "ytSelectors.js must not use arrow functions (ES5)");
  assert.doesNotMatch(src, /\.closest\(/, "ytSelectors.js must not use unguarded .closest()");

  const { mod } = loadYtSelectors();
  const s = mod.YT_SELECTORS;
  const requiredArrayKeys = [
    "video",
    "player",
    "playerContainer",
    "watchPage",
    "progressBar",
    "overlayContainer",
    "overlayPanels",
    "overlayPopups",
    "overlayModals",
    "overlayAll",
    "tile",
    "focusedTile",
    "liveBadge",
    "liveChat",
    "liveSuperChat",
    "livePoll",
  ];
  for (const key of requiredArrayKeys) {
    assert.ok(Array.isArray(s[key]) && s[key].length > 0, `YT_SELECTORS.${key} must be a non-empty array`);
  }
  assert.equal("overlayClosingClass" in s, false);
});

test("ytSelectors queryOne and queryAll resolve fallback chains and deduplicate matches", () => {
  const fallbackPlayer = makeEl({ id: "fallback-player" });
  const modalA = makeEl({ id: "modal-a" });
  const modalB = makeEl({ id: "modal-b" });

  const mockDoc = {
    querySelector(sel) {
      if (sel === ".html5-video-player") return null;
      if (sel === "ytlr-player") return fallbackPlayer;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "ytlr-modal-dialog-renderer") return [modalA];
      if (sel === "[role='dialog']") return [modalA, modalB];
      return [];
    },
  };

  const { mod } = loadYtSelectors({}, mockDoc);
  assert.equal(mod.queryOne("player", mockDoc), fallbackPlayer, "queryOne falls back to ytlr-player");

  const modals = mod.queryAll("overlayModals", mockDoc);
  assert.ok(Array.isArray(modals), "queryAll returns a plain Array");
  assert.equal(modals.length, 2, "queryAll deduplicates shared nodes across fallback selectors");
  assert.equal(modals[0], modalA);
  assert.equal(modals[1], modalB);
});

test("ytSelectors hasOpenOverlayInDom distinguishes open, closing (frHKed), hidden, and nested panels", () => {
  const openPanel = makeEl({
    children: { "ytlr-animated-overlay": makeEl({ classes: ["ytLrAnimatedOverlay"] }) },
  });
  const closingNestedPanel = makeEl({
    children: { "ytlr-animated-overlay": makeEl({ attrs: { "aria-hidden": "true" } }) },
  });
  const closingSelf = makeEl({ attrs: { "aria-hidden": "true" } });
  const displayNone = makeEl({ style: { display: "none" } });
  const visHidden = makeEl({ style: { visibility: "hidden" } });
  const ariaHidden = makeEl({ attrs: { "aria-hidden": "true" } });

  const { mod } = loadYtSelectors();

  assert.equal(mod.isElementClosingOrHidden(openPanel), false);
  assert.equal(mod.isElementClosingOrHidden(closingNestedPanel), true);
  assert.equal(mod.isElementClosingOrHidden(closingSelf), true);
  assert.equal(mod.isElementClosingOrHidden(displayNone), true);
  assert.equal(mod.isElementClosingOrHidden(visHidden), true);
  assert.equal(mod.isElementClosingOrHidden(ariaHidden), true);

  const docOnlyHidden = {
    querySelectorAll(sel) {
      if (sel === "ytlr-engagement-panel-section-list-renderer") {
        return [closingNestedPanel, displayNone, visHidden, ariaHidden];
      }
      if (sel === "ytlr-modal-dialog-renderer") return [closingSelf];
      return [];
    },
  };
  assert.equal(mod.hasOpenOverlayInDom(docOnlyHidden), false, "all closing/hidden overlays report closed");

  const docMixed = {
    querySelectorAll(sel) {
      if (sel === "ytlr-engagement-panel-section-list-renderer") {
        return [closingNestedPanel, openPanel];
      }
      return [];
    },
  };
  assert.equal(mod.hasOpenOverlayInDom(docMixed), true, "open sibling panel behind closing panel reports open");

  // Nested dialog inside a hidden popup container reports closed
  const hiddenParent = makeEl({ style: { display: "none" } });
  const nestedDialog = Object.assign(makeEl(), { parentNode: hiddenParent });
  assert.equal(mod.isElementClosingOrHidden(nestedDialog), true, "dialog inside display:none parent reports hidden");

  // checkSelectorHealth never throws on missing or partial document
  const missingDocReport = mod.checkSelectorHealth(null);
  assert.equal(missingDocReport.okCount, 0);
  assert.equal(missingDocReport.totalCount, 5);
  const partialDocReport = mod.checkSelectorHealth({});
  assert.equal(partialDocReport.okCount, 0);
  assert.equal(partialDocReport.totalCount, 5);
});

test("ytSelectors checkSelectorHealth reports healthy vs drifted DOM and wires into standaloneDiagnostics", () => {
  const healthyDoc = {
    querySelector(sel) {
      if (sel === "video") return makeEl();
      if (sel === ".html5-video-player") return makeEl();
      if (sel === "ytlr-watch-default") return makeEl();
      if (sel === "ytlr-popup-container") return makeEl();
      if (sel === "ytlr-tile-renderer") return makeEl();
      return null;
    },
  };

  const winHealthy = {};
  const { mod } = loadYtSelectors(winHealthy, healthyDoc);
  const healthyReport = mod.checkSelectorHealth(healthyDoc);
  assert.equal(healthyReport.okCount, 5);
  assert.deepEqual(Array.from(healthyReport.missingKeys), []);
  assert.equal(typeof healthyReport.checkedAt, "number");
  assert.equal(healthyReport.results.video.matchedSelector, "video");
  assert.equal(healthyReport.okCount, 5);

  const driftedDoc = {
    querySelector(sel) {
      if (sel === "video") return makeEl();
      if (sel === "ytlr-player") return makeEl();
      return null;
    },
  };
  const driftedReport = mod.checkSelectorHealth(driftedDoc);
  assert.equal(driftedReport.okCount, 2);
  assert.deepEqual(Array.from(driftedReport.missingKeys), ["watchPage", "overlayContainer", "tile"]);
  assert.equal(driftedReport.results.player.matchedSelector, "ytlr-player");

  // Verify standaloneDiagnostics.js surfaces selectorHealth via __AXOTUBE_GET_DIAGNOSTICS_SUMMARY__
  const diagWin = {
    __AXOTUBE_BOOT_METRICS__: [{ id: "sponsorblock", stage: "idle", status: "ok", durationMs: 2.5 }],
    addEventListener() {},
  };
  const diagCtx = chrome47.createContext({
    window: diagWin,
    document: driftedDoc,
    location: { port: "8081", protocol: "http:", hostname: "127.0.0.1", href: "" },
    Date,
    console,
  });
  const diagSrc =
    stripModule("mods/core/runtimeState.js") + "\n" + stripModule("mods/shared/ytSelectors.js") + "\n" + stripModule("mods/features/standaloneDiagnostics.js") + "\n;exposeDebugHandle(window);setBootMetrics([{ id: 'sponsorblock', stage: 'idle', status: 'ok', durationMs: 2.5 }]);initStandaloneDiagnostics();";
  vm.runInContext(diagSrc, diagCtx, { filename: "standaloneDiagnostics-integration.js" });

  assert.equal(typeof (diagWin.__AXOTUBE__ && diagWin.__AXOTUBE__.getDiagnosticsSummary), "function");
  const summary = diagWin.__AXOTUBE__.getDiagnosticsSummary();
  assert.equal(summary.ok, 1);
  assert.ok(summary.selectorHealth, "diagnostics summary includes selectorHealth");
  assert.equal(summary.selectorHealth.okCount, 2);
  assert.deepEqual(Array.from(summary.selectorHealth.missingKeys), ["watchPage", "overlayContainer", "tile"]);
});

test("v8 cleanup: mods/ui/settings.js (<500 lines) and mods/features/sponsorblock.js (<300 lines) are de-bloated facades", () => {
  const settingsLines = read("mods/ui/settings.js").trimEnd().split("\n").length;
  const sponsorblockLines = read("mods/features/sponsorblock.js").trimEnd().split("\n").length;

  assert.ok(settingsLines < 500, `mods/ui/settings.js should be <500 lines (got ${settingsLines})`);
  assert.ok(sponsorblockLines < 300, `mods/features/sponsorblock.js should be <300 lines (got ${sponsorblockLines})`);

  // Verify split submodules exist
  for (const rel of [
    "mods/ui/settings/treeBuilder.js",
    "mods/ui/settings/actions.js",
    "mods/ui/settings/renderers.js",
    "mods/features/sponsorblock/controller.js",
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Expected submodule ${rel} to exist`);
  }

  // Verify settings.js preserves all exports
  const settingsSrc = read("mods/ui/settings.js");
  for (const sym of ["buildSettingsTree", "registerSettingsAction", "handleSettingsAction", "export default function modernUI"]) {
    assert.ok(settingsSrc.includes(sym), `mods/ui/settings.js missing export ${sym}`);
  }

  // Verify sponsorblock.js preserves all exports
  const sbSrc = read("mods/features/sponsorblock.js");
  for (const sym of [
    "initSponsorBlock",
    "destroySponsorBlock",
    "destroy",
    "undoLastSkip",
    "getLastSkippedSegment",
    "SponsorBlockHandler",
    "getCachedSponsorBlockSegments",
    "fetchSponsorBlockSegments",
    "prefetchSponsorBlock",
    "voteOnSegment",
    "getOrCreateSponsorBlockUserId",
    "jumpToHighlight",
    "voteLastSkippedSegment",
  ]) {
    assert.ok(sbSrc.includes(sym), `mods/features/sponsorblock.js missing export ${sym}`);
  }

  // Verify migrated consumers import from ytSelectors.js
  for (const rel of [
    "mods/shared/player/discovery.js",
    "mods/features/pauseOnBlur.js",
    "mods/features/overlayState.js",
    "mods/features/standaloneDiagnostics.js",
    "mods/platforms/webos/magicRemote.js",
    "mods/platforms/tizen/powerAndTuning.js",
    "mods/features/liveTweaks.js",
    "mods/features/pictureInPicture.js",
    "mods/features/sponsorBlockBar.js",
    "mods/features/panelShrink.js",
    "mods/features/sponsorblock/hud.js",
  ]) {
    assert.ok(read(rel).includes("ytSelectors.js"), `${rel} should import from ytSelectors.js`);
  }
});
