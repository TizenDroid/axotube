"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function loadPruneHelper() {
  const src = fs
    .readFileSync(path.join(ROOT, "mods", "features", "ads", "responseAds.js"), "utf8")
    .replace(/^import .*$/gm, "")
    .replace(/export function /g, "function ");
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
  assert.ok(speedSrc.includes("ytlr-inline-preview-player"), "skips inline preview video elements");
});
