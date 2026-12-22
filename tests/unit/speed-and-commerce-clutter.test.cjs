"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");

function loadPruneHelper() {
  const src = fs
    .readFileSync(path.join(ROOT, "mods", "features", "ads", "responseAds.js"), "utf8")
    .replace(/^import .*$/gm, "")
    .replace(/export (function|const) /g, "$1 ");
  const sandbox = { module: { exports: {} } };
  vm.runInNewContext(src + "\nmodule.exports = { prunePlayerCommerceClutter };", sandbox);
  return sandbox.module.exports.prunePlayerCommerceClutter;
}

test("prunePlayerCommerceClutter strips Super Thanks & 'View products' timelyAction while keeping SponsorBlock skip prompt", () => {
  const prune = loadPruneHelper();
  const payload = {
    playerOverlays: {
      playerOverlayRenderer: {
        productsInVideoOverlayRenderer: { title: "LTT Store" },
        timelyActions: [
          {
            timelyActionRenderer: {
              actionButtons: [
                {
                  buttonRenderer: {
                    text: { runs: [{ text: "View products" }] },
                    icon: { iconType: "SHOPPING_BAG" },
                    command: {
                      showEngagementPanelEndpoint: { panelIdentifier: "shopping_panel_item_list" },
                    },
                  },
                },
              ],
            },
          },
          {
            timelyActionRenderer: {
              actionButtons: [
                {
                  buttonRenderer: {
                    text: { runs: [{ text: "Skip Sponsor" }] },
                    icon: { iconType: "SKIP_NEXT" },
                    command: { customAction: { action: "SB_SKIP" } },
                  },
                },
              ],
            },
          },
        ],
      },
    },
    engagementActions: [
      { type: "TRANSPORT_CONTROLS_BUTTON_TYPE_LIKE" },
      { type: "TRANSPORT_CONTROLS_BUTTON_TYPE_SUPER_THANKS" },
      { type: "TRANSPORT_CONTROLS_BUTTON_TYPE_SHOPPING" },
      {
        button: {
          buttonRenderer: {
            icon: { iconType: "HANDS_HEART" },
            text: { simpleText: "Thanks" },
          },
        },
      },
    ],
  };

  const removed = prune(payload, { hideSuperThanks: true, hideShopping: true });
  assert.ok(removed >= 5, "removed products overlay, View products timelyAction, Super Thanks, and Shopping buttons");
  assert.equal(payload.playerOverlays.playerOverlayRenderer.productsInVideoOverlayRenderer, undefined);
  assert.equal(payload.playerOverlays.playerOverlayRenderer.timelyActions.length, 1);
  assert.equal(
    payload.playerOverlays.playerOverlayRenderer.timelyActions[0].timelyActionRenderer.actionButtons[0].buttonRenderer.text.runs[0].text,
    "Skip Sponsor"
  );
  assert.equal(payload.engagementActions.length, 1);
  assert.equal(payload.engagementActions[0].type, "TRANSPORT_CONTROLS_BUTTON_TYPE_LIKE");
});

test("SET_PLAYER_SPEED persists configWrite('videoSpeed') and calls applySpeedToPlayer (player.setPlaybackRate + defaultPlaybackRate)", () => {
  const rcSrc = fs.readFileSync(path.join(ROOT, "mods", "resolveCommand.js"), "utf8");
  const speedSrc = fs.readFileSync(path.join(ROOT, "mods", "ui", "speedUI.js"), "utf8");
  assert.ok(rcSrc.includes('configWrite("videoSpeed", speed)'), "SET_PLAYER_SPEED persists videoSpeed");
  assert.ok(rcSrc.includes("applySpeedToPlayer(speed)"), "SET_PLAYER_SPEED invokes applySpeedToPlayer");
  assert.ok(speedSrc.includes("player.setPlaybackRate(rate)"), "calls YouTube player.setPlaybackRate");
  assert.ok(speedSrc.includes("defaultPlaybackRate = rate"), "sets defaultPlaybackRate on watch video");
  assert.ok((speedSrc.includes("isInlinePreviewVideo") || speedSrc.includes("ytlr-inline-preview-player")), "skips inline preview video elements");
});

test("commerceClutter single-pass visitor runs at priority 12 and filterYoutubeResponse does not call prunePlayerCommerceClutter", () => {
  const adblockSrc = fs.readFileSync(path.join(ROOT, "mods", "features", "adblock.js"), "utf8");
  assert.equal(
    adblockSrc.includes("prunePlayerCommerceClutter("),
    false,
    "filterYoutubeResponse must not run redundant prunePlayerCommerceClutter walk",
  );
  assert.match(adblockSrc, /name:\s*"commerceClutter"[\s\S]*?priority:\s*12/);

  const adsSrc = fs
    .readFileSync(path.join(ROOT, "mods", "features", "ads", "responseAds.js"), "utf8")
    .replace(/^import .*$/gm, "")
    .replace(/export (function|const) /g, "$1 ");
  const pipeSrc = fs
    .readFileSync(path.join(ROOT, "mods", "shared", "responsePipeline.js"), "utf8")
    .replace(/^import .*$/gm, "")
    .replace(/export (var|function) /g, "$1 ");
  const sandbox = { module: { exports: {} }, configRead: () => true, console };
  vm.runInNewContext(
    adsSrc +
      "\n" +
      pipeSrc +
      "\nmodule.exports = { registerNodeVisitor, runSinglePassVisitors, REMOVE_NODE, isSuperThanksItem, isShoppingItem, SHOPPING_RENDERER_KEYS, SHOPPING_RENDERER_KEY_SET, textMayHaveCommerceClutter };",
    sandbox,
  );
  const {
    registerNodeVisitor,
    runSinglePassVisitors,
    REMOVE_NODE,
    isSuperThanksItem,
    isShoppingItem,
    SHOPPING_RENDERER_KEYS,
    SHOPPING_RENDERER_KEY_SET,
    textMayHaveCommerceClutter,
  } = sandbox.module.exports;

  registerNodeVisitor(
    SHOPPING_RENDERER_KEYS.concat(["*"]),
    function (node, ctx) {
      const key = ctx && ctx.key;
      if (key && SHOPPING_RENDERER_KEY_SET[key]) return REMOVE_NODE;
      if (Object.prototype.hasOwnProperty.call(node, "featuredProducts")) delete node.featuredProducts;
      if (ctx && Array.isArray(ctx.parent) && (isSuperThanksItem(node) || isShoppingItem(node))) {
        return REMOVE_NODE;
      }
    },
    {
      name: "commerceClutter",
      priority: 12,
      shouldRun: (_root, meta) =>
        meta && typeof meta.text === "string" ? textMayHaveCommerceClutter(meta.text) : true,
    },
  );

  const payload = {
    playerOverlays: {
      playerOverlayRenderer: {
        productsInVideoOverlayRenderer: { title: "LTT Store" },
        featuredProducts: [{ id: "p1" }],
        timelyActions: [
          {
            timelyActionRenderer: {
              actionButtons: [
                {
                  buttonRenderer: {
                    text: { runs: [{ text: "View products" }] },
                    icon: { iconType: "SHOPPING_BAG" },
                  },
                },
              ],
            },
          },
          {
            timelyActionRenderer: {
              actionButtons: [
                {
                  buttonRenderer: {
                    text: { runs: [{ text: "Skip Sponsor" }] },
                    icon: { iconType: "SKIP_NEXT" },
                  },
                },
              ],
            },
          },
        ],
      },
    },
    engagementActions: [
      { type: "TRANSPORT_CONTROLS_BUTTON_TYPE_LIKE" },
      { type: "TRANSPORT_CONTROLS_BUTTON_TYPE_SUPER_THANKS" },
      { type: "TRANSPORT_CONTROLS_BUTTON_TYPE_SHOPPING" },
      {
        button: {
          buttonRenderer: {
            icon: { iconType: "HANDS_HEART" },
            text: { simpleText: "Thanks" },
          },
        },
      },
    ],
  };

  runSinglePassVisitors(payload, { text: JSON.stringify(payload) });
  assert.equal(payload.playerOverlays.playerOverlayRenderer.productsInVideoOverlayRenderer, undefined);
  assert.equal(payload.playerOverlays.playerOverlayRenderer.featuredProducts, undefined);
  assert.equal(payload.playerOverlays.playerOverlayRenderer.timelyActions.length, 1);
  assert.equal(
    payload.playerOverlays.playerOverlayRenderer.timelyActions[0].timelyActionRenderer.actionButtons[0].buttonRenderer.text.runs[0].text,
    "Skip Sponsor",
  );
  assert.equal(payload.engagementActions.length, 1);
  assert.equal(payload.engagementActions[0].type, "TRANSPORT_CONTROLS_BUTTON_TYPE_LIKE");
});
