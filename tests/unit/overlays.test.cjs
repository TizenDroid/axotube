"use strict";

// --- Merged from panel-shrink.test.cjs ---
{
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
// Panel open/closed is read from the markup in the probe dump:
// one root per panel; inner overlay gets "frHKed" while closing; root removed when closed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const source = fs
  .readFileSync(path.join(ROOT, "mods/features/panelShrink.js"), "utf8")
  .replace(BLANK_IMPORT, blank)
  .replace(BLANK_EXPORT_LIST, blank).replace(BLANK_EXPORT, blank)
  .replace(/^start\(\);\s*$/m, "");
const ctx = chrome47.createContext({
  configRead: () => true,
  configChangeEmitter: { addEventListener() {} },
  document: { body: null, getElementById: () => null, querySelector: () => null },
  window: { addEventListener() {} },
  location: { hash: "" },
  requestAnimationFrame: () => 0,
  MutationObserver: function () {
    this.observe = () => {};
    this.disconnect = () => {};
  },
  setTimeout: () => 0,
});
vm.runInContext(source + "\n;globalThis.engagementPanelOpen = engagementPanelOpen;", ctx);
const engagementPanelOpen = ctx.engagementPanelOpen;

function panel(innerClass) {
  return {
    querySelector(sel) {
      if (sel !== "ytlr-animated-overlay") return null;
      return { classList: { contains: (c) => innerClass.split(" ").indexOf(c) !== -1 } };
    },
  };
}

test("no panel root means closed", () => {
  assert.equal(engagementPanelOpen(null), false);
});

test("an open panel (inner overlay not closing) means open", () => {
  assert.equal(engagementPanelOpen(panel("xwpPM RAE3Re UCPDVb zylon-focus")), true);
});

test("a closing/hidden panel (aria-hidden=true) means closed", () => {
  const p = panel("xwpPM RAE3Re");
  p.getAttribute = (k) => (k === "aria-hidden" ? "true" : null);
  assert.equal(engagementPanelOpen(p), false);
});

test("a root with no inner overlay is treated as open", () => {
  assert.equal(engagementPanelOpen({ querySelector: () => null }), true);
});
}

// --- Merged from pause-overlay.test.cjs ---
{
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const source = fs
  .readFileSync(path.join(ROOT, "mods/features/overlayState.js"), "utf8")
  .replace(BLANK_IMPORT, blank).replace(BLANK_EXPORT_LIST, blank).replace(BLANK_EXPORT, blank);
const ctx = chrome47.createContext({});
vm.runInContext(source + "\n;globalThis.s = { isOverlayOpenCommand, classifyOverlayCommand };", ctx);
const { isOverlayOpenCommand, classifyOverlayCommand } = ctx.s;

test("dropdowns and popups over the video are popups", () => {
  assert.equal(classifyOverlayCommand({ openPopupAction: { popupType: "MODAL", popup: {} } }), "popup");
  assert.equal(classifyOverlayCommand({ openPopupAction: { popup: {} } }), "popup");
});

test("description and comments panels are reading panels", () => {
  assert.equal(
    classifyOverlayCommand({ showEngagementPanelEndpoint: { panelIdentifier: "comments" } }),
    "reading",
  );
});

test("toasts, skip actions and ordinary commands are not overlays", () => {
  assert.equal(isOverlayOpenCommand({ openPopupAction: { popupType: "TOAST", popup: {} } }), false);
  assert.equal(
    isOverlayOpenCommand({
      showEngagementPanelEndpoint: { customAction: { action: "SKIP", parameters: {} } },
    }),
    false,
  );
  assert.equal(isOverlayOpenCommand({ watchEndpoint: { videoId: "x" } }), false);
  assert.equal(isOverlayOpenCommand({ customAction: { action: "ADD_TO_QUEUE" } }), false);
  assert.equal(isOverlayOpenCommand(null), false);
});

test("AXO settings open commands count, but setting writes do not", () => {
  assert.equal(isOverlayOpenCommand({ customAction: { action: "AXO_SETTINGS_SHOW" } }), true);
  assert.equal(isOverlayOpenCommand({ customAction: { action: "SETTINGS_SET" } }), false);
});
}
