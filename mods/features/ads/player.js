import { hasOwn, textMayHaveAds } from "./rules.js";
import { bump } from "./stats.js";
import { configRead } from "../../config.js";
import { registerResponseVisitor, walkJsonTree } from "../../shared/responsePipeline.js";

// Player-level ad-break tracking and SSDAI ad parameters. Attestation is
// intentionally preserved so BotGuard / PO-token integrity checks remain intact.
export var PLAYER_TRACKING_KEYS = [
  "adBreakHeartbeatParams",
  "adBreakParams",
  "ssdaiAdsConfig",
  "playerAdParams",
];

function stripKeys(obj) {
  var n = 0;
  for (var i = 0; i < PLAYER_TRACKING_KEYS.length; i++) {
    if (hasOwn(obj, PLAYER_TRACKING_KEYS[i])) {
      delete obj[PLAYER_TRACKING_KEYS[i]];
      n++;
    }
  }
  return n;
}

export function stripPlayerTracking(r) {
  if (!r || typeof r !== "object") return 0;
  var n = 0;
  if (typeof walkJsonTree === "function") {
    walkJsonTree(
      r,
      [
        {
          types: ["$root", "playerResponse"],
          fn: function (node, ctx) {
            if (!ctx || ctx.parent === null || ctx.key === "playerResponse") {
              n += stripKeys(node);
            }
          },
        },
      ],
      { maxDepth: 2 }
    );
  } else {
    n = stripKeys(r);
    if (r.playerResponse && typeof r.playerResponse === "object") {
      n += stripKeys(r.playerResponse);
    }
  }
  if (n) bump("playerTrackingRemoved", n);
  return n;
}

var playerTrackingVisitorRegistered = false;

export function initPlayerTrackingVisitor() {
  if (playerTrackingVisitorRegistered) return true;
  if (typeof registerResponseVisitor !== "function") return false;
  playerTrackingVisitorRegistered = true;
  registerResponseVisitor(
    ["playerResponse", "$root"],
    function playerTrackingVisitor(node, ctx) {
      if (!ctx || ctx.parent === null || ctx.key === "playerResponse") {
        var n = stripKeys(node);
        if (n) bump("playerTrackingRemoved", n);
      }
    },
    {
      name: "playerTracking",
      priority: 8,
      shouldRun: function (_root, meta) {
        if (typeof configRead === "function") {
          if (configRead("blockPlayerAdTracking") === false) {
            return false;
          }
        }
        if (meta && typeof meta.text === "string" && typeof textMayHaveAds === "function") {
          return textMayHaveAds(meta.text);
        }
        return true;
      },
    }
  );
  return true;
}
