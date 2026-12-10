import { getSponsorBlock } from "../../core/runtimeState.js";
// SponsorBlock segment matching, auto-skip calculation, 5-second Undo Skip state
// with per-video session exemption, and Jump to Highlight helper.
// ES5 / Chromium 38-47 safe.
import { configRead } from "../../config.js";
import { showToast } from "../../ui/ytUI.js";
import { t } from "../../translations/t.js";
import { isWatchPageActive } from "../../shared/ytSelectors.js";
import { getCurrentPlayer, seekPlayerVideo } from "../../shared/playerLifecycle.js";

// Times are in media seconds.
export var LEAD_S = 0.1;
export var CHAIN_GAP_S = 0.25;
export var MIN_MOVE_S = 0.25;
export var END_CLAMP_S = 1;
export var END_AUTOPLAY_MARGIN_S = 1.5;
export var END_AUTOPLAY_CATEGORIES = {
  outro: true,
  sponsor: true,
  selfpromo: true,
  interaction: true,
  preview: true,
};
export var REARM_MARGIN_S = 1;
export var NEAR_S = 1.5;
export var SEEK_RETRY_MARGINS_S = [2, 5, 10];
export var KEYFRAME_SLACK_S = 10;
export var LANDING_TOLERANCE_S = 0.5;
export var LANDING_MAX_MS = 4000;
export var UNDO_WINDOW_S = 10;
export var UNDO_WALL_MS = 5000;
export var SEEK_STUCK_MS = 2000;
export var SETTLE_MS = 3000;
export var DURATION_TOLERANCE_S = 3;

export function categoryName(category) {
  var segKey = "sponsorblock.segments." + category;
  return t(segKey) || category;
}

// Names without repeats, joined for a toast: "sponsored segment, self-promotion".
export function joinNames(names) {
  var unique = [];
  for (var i = 0; i < names.length; i++) {
    if (unique.indexOf(names[i]) === -1) unique.push(names[i]);
  }
  return unique.join(", ");
}

// Returns true if `time` is inside a manual ("show") segment.
export function isInManualSegment(active, time) {
  for (var i = 0; i < active.length; i++) {
    var seg = active[i];
    if (seg.start > time) break;
    if (seg.mode === "show" && seg.end > time) return true;
  }
  return false;
}

// Returns the index of the first segment to auto-skip at `time`, or -1.
// Skips segments already in `done` or exempted via `exemptUuids`.
export function findDueSegmentIndex(active, done, exemptUuids, time) {
  if (isInManualSegment(active, time)) return -1;
  for (var i = 0; i < active.length; i++) {
    var seg = active[i];
    if (seg.start - LEAD_S > time) break;
    if (
      seg.mode !== "skip" ||
      seg.end <= time ||
      done[seg.key] ||
      (exemptUuids && (exemptUuids[seg.key] || (seg.uuid && exemptUuids[seg.uuid])))
    ) {
      continue;
    }
    return i;
  }
  return -1;
}

// Computes chained jump target starting at `index`.
export function computeJumpTarget(active, index, time, duration) {
  var first = active[index];
  var to = first.end;
  var cut = false;
  var members = [first];
  for (var j = index + 1; j < active.length; j++) {
    var next = active[j];
    if (next.start > to + CHAIN_GAP_S) break;
    if (next.mode === "show") {
      if (next.start > time && next.start < to && next.start > first.start) {
        to = next.start;
        cut = true;
      }
      break;
    }
    members.push(next);
    if (next.end > to) to = next.end;
  }
  var hasEndAutoplayCategory = false;
  for (var c = 0; c < members.length; c++) {
    if (members[c] && END_AUTOPLAY_CATEGORIES[members[c].category]) {
      hasEndAutoplayCategory = true;
      break;
    }
  }
  if (duration > 0) {
    var clampThreshold = hasEndAutoplayCategory ? END_AUTOPLAY_MARGIN_S : END_CLAMP_S;
    if (to >= duration - clampThreshold) {
      to = Math.max(0, duration - END_CLAMP_S);
    }
  }
  var keys = [];
  var uuids = [];
  var names = [];
  for (var m = 0; m < members.length; m++) {
    var seg = members[m];
    if (seg.start >= to) continue;
    names.push(categoryName(seg.category));
    if (!cut || seg.end <= to) {
      keys.push(seg.key);
      if (seg.uuid) uuids.push(seg.uuid);
    }
  }
  return {
    to: to,
    keys: keys,
    uuids: uuids,
    names: names,
    uuid: first.uuid || first.key,
    category: first.category,
  };
}

// Re-arms segments ahead of `time`, EXCEPT segments explicitly exempted via Undo Skip.
export function rearmSegments(active, done, exemptUuids, time) {
  for (var i = 0; i < active.length; i++) {
    var seg = active[i];
    if (exemptUuids && (exemptUuids[seg.key] || (seg.uuid && exemptUuids[seg.uuid]))) {
      continue;
    }
    if (seg.start > time + REARM_MARGIN_S) {
      delete done[seg.key];
    }
  }
}

// Whether the next unskipped segment is close enough to check every animation frame.
export function isNearNextSegment(active, done, exemptUuids, time) {
  for (var i = 0; i < active.length; i++) {
    var seg = active[i];
    if (
      seg.mode !== "skip" ||
      seg.end <= time ||
      done[seg.key] ||
      (exemptUuids && (exemptUuids[seg.key] || (seg.uuid && exemptUuids[seg.uuid])))
    ) {
      continue;
    }
    return seg.start - time < NEAR_S;
  }
  return false;
}

// Creates a structured lastSkippedSegment record.
export function createLastSkippedRecord(videoId, seek, nowMs) {
  return {
    uuid: seek.uuid || (seek.keys && seek.keys[0]) || "",
    videoId: videoId || "",
    startTime: seek.from,
    endTime: seek.to,
    category: seek.category || "sponsor",
    skippedAt: typeof nowMs === "number" ? nowMs : Date.now(),
    names: seek.names || [],
    keys: seek.keys || [],
    uuids: seek.uuids || (seek.uuid ? [seek.uuid] : []),
  };
}

// Checks whether the 5-second wall-clock Undo Skip window is currently active.
export function isWithinUndoWallWindow(lastSkipped, nowMs) {
  if (!lastSkipped || typeof lastSkipped.skippedAt !== "number") return false;
  var now = typeof nowMs === "number" ? nowMs : Date.now();
  var elapsed = now - lastSkipped.skippedAt;
  return elapsed >= 0 && elapsed <= UNDO_WALL_MS;
}

// Finds the first poi_highlight segment in a segment list.
export function findHighlightSegment(segments) {
  if (!Array.isArray(segments)) return null;
  if (segments.highlight && typeof segments.highlight.start === "number") {
    return segments.highlight;
  }
  for (var i = 0; i < segments.length; i++) {
    var seg = segments[i];
    if (seg && seg.category === "poi_highlight" && typeof seg.start === "number") {
      return seg;
    }
  }
  return null;
}

// Seeks directly to the video's poi_highlight startTime with toast feedback.
export function jumpToHighlight(handlerOverride, deps) {
  var d = deps || {};
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  var toast = typeof d.showToast === "function" ? d.showToast : showToast;
  var translate = typeof d.t === "function" ? d.t : t;
  var handler =
    handlerOverride ||
    (typeof getSponsorBlock === "function" ? getSponsorBlock() : null);

  if (readCfg("enableSponsorBlockHighlight") === false) {
    return false;
  }

  var win = d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null;
  var doc = d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function" && !isWatchPageActive(win, doc)) {
    toast(
      translate("app.name") || "AxoTube",
      translate("sponsorblock.toasts.noHighlight") || "No highlight found for this video",
    );
    return false;
  }

  var video = (handler && handler.video) || (typeof d.getVideo === "function" ? d.getVideo() : null);
  if (!video && typeof document !== "undefined" && typeof document.querySelector === "function") {
    video = document.querySelector("video");
  }

  var highlight = handler ? findHighlightSegment(handler.segments) : null;
  if (!handler || !video || !highlight) {
    toast(
      translate("app.name") || "AxoTube",
      translate("sponsorblock.toasts.noHighlight") || "No highlight found for this video",
    );
    return false;
  }

  var player =
    typeof d.getCurrentPlayer === "function"
      ? d.getCurrentPlayer()
      : typeof getCurrentPlayer === "function"
        ? getCurrentPlayer()
        : null;
  var sought = false;
  if (typeof seekPlayerVideo === "function") {
    sought = seekPlayerVideo(video, highlight.start, player);
  } else if (player && typeof player.seekTo === "function") {
    try {
      player.seekTo(highlight.start, true);
      sought = true;
    } catch (e) {}
  }
  if (!sought) {
    try {
      video.currentTime = highlight.start;
      sought = true;
    } catch (e) {
      return false;
    }
  }
  toast(
    translate("app.name") || "AxoTube",
    translate("sponsorblock.toasts.jumpedToHighlight") || "Jumped to highlight",
  );
  return true;
}
