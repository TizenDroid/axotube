// Channel and profile avatars. YouTube names the size in the URL (for example =s88, =s48,
// =w88-h88, or -s68-), and the TV draws them small. This asks for the 176px file instead
// (or 88px in balanced performance mode; skipped completely in ultra mode).
// Only URLs and declared sizes in the response change, and an avatar is never made smaller.
// Registered as a single-pass AST visitor on responsePipeline.js.
import { registerResponseVisitor, walkJsonTree } from "../shared/responsePipeline.js";
import { getPerformanceMode, shouldAllowAvatarUpgrade } from "../shared/performanceMode.js";
import { configRead } from "../config.js";
import { getDeviceBudget } from "../core/deviceBudget.js";

export var AVATAR_TARGET_PX = 176;
export var AVATAR_BALANCED_TARGET_PX = 88;

var AVATAR_HOST = /(ggpht\.com|googleusercontent\.com)\//;
var SIZE_PARAM = /=s(\d+)/;
var WH_PARAM = /=w(\d+)-h(\d+)/;
var DASH_SIZE_PARAM = /-s(\d+)-/;

function avatarUpgradeAllowed() {
  if (typeof configRead === "function" && configRead("enableHqThumbnails") === false) {
    return false;
  }
  if (typeof shouldAllowAvatarUpgrade === "function") {
    return !!shouldAllowAvatarUpgrade();
  }
  return true;
}

var avatarTargetPxCache = null;

function resolveAvatarTargetPx() {
  if (typeof getPerformanceMode === "function") {
    var mode = getPerformanceMode();
    if (mode === "balanced") return AVATAR_BALANCED_TARGET_PX;
  }
  if (typeof getDeviceBudget === "function") {
    try {
      var budget = getDeviceBudget();
      if (budget && budget.tier === 0) return AVATAR_BALANCED_TARGET_PX;
    } catch (e) {}
  }
  return AVATAR_TARGET_PX;
}

export function upgradeAvatarEntry(entry, targetPxOverride) {
  if (!entry || typeof entry.url !== "string") return;
  var url = entry.url;
  if (url.indexOf("ggpht.com/") === -1 && url.indexOf("googleusercontent.com/") === -1) return;
  if (url.indexOf("=s") === -1 && url.indexOf("=w") === -1 && url.indexOf("-s") === -1) return;
  if (!AVATAR_HOST.test(url)) return;
  var targetPx =
    typeof targetPxOverride === "number" && targetPxOverride > 0
      ? targetPxOverride
      : (avatarTargetPxCache !== null ? avatarTargetPxCache : resolveAvatarTargetPx());
  var upgraded = false;
  var match = SIZE_PARAM.exec(url);
  if (match) {
    if (parseInt(match[1], 10) < targetPx) {
      entry.url = url.replace(SIZE_PARAM, "=s" + targetPx);
      upgraded = true;
    }
  } else {
    var whMatch = WH_PARAM.exec(url);
    if (whMatch) {
      var w = parseInt(whMatch[1], 10);
      var h = parseInt(whMatch[2], 10);
      if (w < targetPx && h < targetPx) {
        entry.url = url.replace(WH_PARAM, "=w" + targetPx + "-h" + targetPx);
        upgraded = true;
      }
    } else {
      var dashMatch = DASH_SIZE_PARAM.exec(url);
      if (dashMatch && parseInt(dashMatch[1], 10) < targetPx) {
        entry.url = url.replace(DASH_SIZE_PARAM, "-s" + targetPx + "-");
        upgraded = true;
      }
    }
  }
  if (!upgraded) return;
  if (typeof entry.width === "number" && entry.width < targetPx) entry.width = targetPx;
  if (typeof entry.height === "number" && entry.height < targetPx) entry.height = targetPx;
}

function textHasAvatarHost(text) {
  if (typeof text !== "string") return true;
  return text.indexOf("ggpht.com") !== -1 || text.indexOf("googleusercontent.com") !== -1;
}

function avatarQualityVisitor(node) {
  if (node && typeof node.url === "string") {
    upgradeAvatarEntry(node);
  }
}

function walkForAvatarsIterative(root) {
  if (!root || typeof root !== "object") return;
  var stack = [{ node: root, depth: 0 }];
  var seen = typeof WeakSet === "function" ? new WeakSet() : null;
  while (stack.length > 0) {
    var cur = stack.pop();
    var node = cur.node;
    var depth = cur.depth;
    if (!node || typeof node !== "object" || depth > 60) continue;
    if (seen) {
      if (seen.has(node)) continue;
      seen.add(node);
    }
    if (Array.isArray(node)) {
      for (var i = node.length - 1; i >= 0; i--) {
        if (node[i] && typeof node[i] === "object") {
          stack.push({ node: node[i], depth: depth + 1 });
        }
      }
      continue;
    }
    avatarQualityVisitor(node);
    var keys = Object.keys(node);
    for (var k = keys.length - 1; k >= 0; k--) {
      var val = node[keys[k]];
      if (val && typeof val === "object") {
        stack.push({ node: val, depth: depth + 1 });
      }
    }
  }
}

// Standalone response filter kept for backward compatibility and direct unit tests.
// The text check skips the walk for responses with no avatar hosts at all.
export function filterAvatarQuality(result, text) {
  if (!avatarUpgradeAllowed()) return;
  if (typeof text !== "string") return;
  if (!textHasAvatarHost(text)) return;
  avatarTargetPxCache = resolveAvatarTargetPx();
  try {
    if (typeof walkJsonTree === "function") {
      walkJsonTree(result, [avatarQualityVisitor], { text: text });
    } else {
      walkForAvatarsIterative(result);
    }
  } finally {
    avatarTargetPxCache = null;
  }
}

// Register on the single-pass AST visitor pipeline so avatars are upgraded in
// the same single sweep as tiles, shelves, DeArrow, and HQ thumbnails.
var avatarVisitorRegistered = false;

export function initAvatarQuality() {
  if (avatarVisitorRegistered || typeof registerResponseVisitor !== "function") return;
  avatarVisitorRegistered = true;
  registerResponseVisitor(
    "*",
    avatarQualityVisitor,
    {
      name: "avatarQuality",
      priority: 50,
      shouldRun: function (_root, meta) {
        if (!avatarUpgradeAllowed()) return false;
        if (meta && !textHasAvatarHost(meta.text)) return false;
        avatarTargetPxCache = resolveAvatarTargetPx();
        return true;
      },
    }
  );
}
