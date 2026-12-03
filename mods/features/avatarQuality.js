// Channel and profile avatars. YouTube names the size in the URL (for example =s88 or =s48),
// and the TV draws them small. This asks for the 176px file instead. Only URLs and declared
// sizes in the response change, and an avatar is never made smaller.
// Registered as a single-pass AST visitor on responsePipeline.js.
import { registerResponseVisitor, walkJsonTree } from "../shared/responsePipeline.js";

export var AVATAR_TARGET_PX = 176;

var AVATAR_HOST = /(ggpht\.com|googleusercontent\.com)\//;
var SIZE_PARAM = /=s(\d+)/;

export function upgradeAvatarEntry(entry) {
  if (!entry || typeof entry.url !== "string") return;
  if (!AVATAR_HOST.test(entry.url)) return;
  var match = SIZE_PARAM.exec(entry.url);
  if (!match) return;
  if (!(parseInt(match[1], 10) < AVATAR_TARGET_PX)) return;
  entry.url = entry.url.replace(SIZE_PARAM, "=s" + AVATAR_TARGET_PX);
  if (typeof entry.width === "number" && entry.width < AVATAR_TARGET_PX) entry.width = AVATAR_TARGET_PX;
  if (typeof entry.height === "number" && entry.height < AVATAR_TARGET_PX) entry.height = AVATAR_TARGET_PX;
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
  if (typeof text !== "string") return;
  if (!textHasAvatarHost(text)) return;
  if (typeof walkJsonTree === "function") {
    walkJsonTree(result, [avatarQualityVisitor], { text: text });
  } else {
    walkForAvatarsIterative(result);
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
        return !meta || textHasAvatarHost(meta.text);
      },
    }
  );
}
