// Takes the resolution (4K, 8K, HDR) and auto-dubbed badges off video cards.
// Stays in the main bundle: a lazy chunk would miss the first Home response.
import { configRead } from "../config.js";
import { registerNodeVisitor } from "../shared/responsePipeline.js";
import { removeBadges } from "../shared/videoBadges.js";
import { debugLog, debugLogsOn } from "../shared/debugLog.js";

var VIDEO_KEYS = [
  "tileRenderer",
  "lockupViewModel",
  "videoRenderer",
  "gridVideoRenderer",
  "compactVideoRenderer",
];

// These badges have no telling style, so the text on them decides. Resolutions
// are the same in every language; "dubbed" is not, so a language missing here
// keeps its badge and the log shows the wording.
var RESOLUTION = /^(4K|8K|UHD|HDR)([\s•·|,]+(4K|8K|UHD|HDR))*$/i;
var DUBBED = /dubbed|dubbing|synchronis(iert|eerd)|doublé|doublage|doppiat|doblad|dublad|dublat|дубл/i;
// Video lengths sit in badges too and would fill the log.
var DURATION = /^[\d:.\s]+$/;

var MAX_LOGGED = 40;
var logged = [];
var unregister = null;

function logUnknown(badge) {
  if (logged.length >= MAX_LOGGED || DURATION.test(badge.label) || !debugLogsOn("filters")) return;
  var id = badge.style + "|" + badge.label;
  if (logged.indexOf(id) !== -1) return;
  logged.push(id);
  debugLog("filters", "badge kept, text:", badge.label || "(none)", "style:", badge.style || "(none)");
}

function isUnwanted(badge) {
  var label = badge.label.trim();
  if (RESOLUTION.test(label) || DUBBED.test(label)) return true;
  logUnknown(badge);
  return false;
}

function qualityBadgeVisitor(node) {
  removeBadges(node, isUnwanted);
}

export function initQualityBadgeHider() {
  if (unregister) return;
  unregister = registerNodeVisitor(VIDEO_KEYS, qualityBadgeVisitor, {
    name: "qualityBadgeHider",
    // After the filters that remove a video by its badge (badgedVideoHider, 14).
    priority: 60,
    shouldRun: function (_root, meta) {
      if (!configRead("hideQualityBadges")) return false;
      // "adge" covers badge and Badge.
      return !meta || typeof meta.text !== "string" || meta.text.indexOf("adge") !== -1;
    },
  });
}

export function destroyQualityBadgeHider() {
  if (unregister) unregister();
  unregister = null;
}
