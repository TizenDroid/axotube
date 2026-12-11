const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");

function readRel(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

test("ui.css applies dark pills to ungrouped left/center player buttons without double-boxing grouped pills, and styles captions for bright frames", () => {
  const css = readRel("mods/ui/ui.css");

  assert.match(
    css,
    /body\.WEB_PAGE_TYPE_WATCH ytlr-player-actions-container > div > ytlr-button-renderer/,
    "WEB_PAGE_TYPE_WATCH should target ungrouped wrapper-child buttons"
  );
  assert.match(
    css,
    /body\.app-quality-root ytlr-player-actions-container > div > ytlr-button-renderer/,
    "app-quality-root should target ungrouped wrapper-child buttons"
  );
  assert.doesNotMatch(
    css,
    /ytlr-player-actions-container\s+ytlr-button-renderer\{background-color:rgba/,
    "must not use descendant selector that double-boxes grouped right-side pills"
  );
  assert.match(
    css,
    /body\.WEB_PAGE_TYPE_WATCH \.ytp-caption-segment\{[^}]*background-color:rgba\(8,8,8,0\.82\)!important[^}]*text-shadow:/,
    "caption segments should have high-contrast shadow and dark backdrop"
  );
});

test("dialServer.js exposes announceAlive() and service.js skips SSDP teardown on healthy focus pings", () => {
  const dialSrc = readRel("service/dialServer.js");
  const svcSrc = readRel("service/service.js");

  assert.match(dialSrc, /function announceAlive\(\)/);
  assert.match(dialSrc, /announceAlive:\s*announceAlive/);

  const { createDialServer } = require("../service/dialServer.js");
  const server = createDialServer({
    friendlyName: "AxoTube Test",
    httpPort: 8081,
    ssdpPort: 0,
    onEvent: function () {},
  });
  assert.equal(typeof server.announceAlive, "function");
  assert.equal(server.announceAlive(), false, "announceAlive returns false when SSDP is not bound");

  assert.match(
    svcSrc,
    /if\s*\(\s*reason\s*===\s*"focus"\s*&&\s*typeof dialServer\.isSsdpBound\s*===\s*"function"\s*&&\s*dialServer\.isSsdpBound\(\)\s*\)/
  );
  assert.match(svcSrc, /reason:\s*"already-healthy"/);
  assert.match(svcSrc, /dialServer\.announceAlive\(\)/);
});

test("castDiscovery.js debounces rapid focus transitions and enforces focus cooldown", () => {
  const cdSrc = readRel("mods/features/castDiscovery.js");
  assert.match(cdSrc, /FOCUS_MIN_HIDDEN_MS\s*=\s*5000/);
  assert.match(cdSrc, /FOCUS_SUCCESS_COOLDOWN_MS\s*=\s*60000/);
  assert.match(cdSrc, /lastHiddenAt\s*=\s*Date\.now\(\)/);
  assert.match(cdSrc, /now\s*-\s*lastHiddenAt\s*<\s*FOCUS_MIN_HIDDEN_MS/);
  assert.match(cdSrc, /now\s*-\s*lastFocusSentAt\s*<\s*FOCUS_SUCCESS_COOLDOWN_MS/);
});

test("zero em-dashes in polish and DIAL edited files", () => {
  const files = [
    "mods/ui/ui.css",
    "service/dialServer.js",
    "service/service.js",
    "mods/features/castDiscovery.js",
    "tests/polish-and-dial-fixes.test.cjs",
  ];
  for (const file of files) {
    assert.equal(readRel(file).indexOf("\u2014"), -1, `${file} must not contain em-dashes`);
  }
});
