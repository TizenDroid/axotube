import { getSponsorBlock } from "../../core/runtimeState.js";
// SponsorBlock segment matching, auto-skip calculation, mute-only matching,
// Undo/Reskip state records with per-video session exemption, and Jump to Highlight helper.
// ES5 / Chromium 38-47 safe.
import { configRead } from "../../config.js";
import { showToast } from "../../ui/ytUI.js";
import { t } from "../../translations/t.js";
import { isWatchPageActive } from "../../shared/ytSelectors.js";
import { getCurrentPlayer } from "../../shared/playerLifecycle.js";
import { getVideo, seekTo } from "../../shared/player/controller.js";

// Times are in media seconds.
export var LEAD_S = 0.1;
export var CHAIN_GAP_S = 0.25;
export var MIN_MOVE_S = 0.25;
export var END_CLAMP_S = 1;
export var TERMINAL_TAIL_S = 1.0;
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
export var UNDO_WINDOW_MIN_MS = 1000;
export var UNDO_WINDOW_MAX_MS = 30000;
export var SEEK_STUCK_MS = 2000;
export var SETTLE_MS = 3000;
export var DURATION_TOLERANCE_S = 3;

var FALLBACK_CATEGORY_NAMES = {
  sponsor: "Sponsor",
  intro: "Intro",
  outro: "Outro",
  interaction: "Interaction",
  selfpromo: "Self-Promotion",
  preview: "Preview",
  filler: "Filler",
  music_offtopic: "Non-Music",
  poi_highlight: "Highlight",
  exclusive_access: "Exclusive Access",
  chapter: "Chapter",
  hook: "Hook",
};

function resolveRateScale(playbackRate) {
  var r = Number(playbackRate);
  if (!isFinite(r) || r <= 1) return 1;
  return r;
}

// Resolves optional minimum segment duration filter in seconds (default 0).
export function getMinSegmentDurationSec(readCfgFn) {
  var fn = typeof readCfgFn === "function" ? readCfgFn : configRead;
  var raw;
  try {
    raw = typeof fn === "function" ? fn("sponsorBlockMinDurationSec") : undefined;
  } catch (e) {
    raw = undefined;
  }
  var num = Number(raw);
  if (!isFinite(num) || num <= 0) return 0;
  return num;
}

export function categoryName(category) {
  var segKey = "sponsorblock.segments." + category;
  var translated = typeof t === "function" ? t(segKey) : "";
  if (translated && translated !== segKey) return translated;
  return FALLBACK_CATEGORY_NAMES[category] || category;
}

// Formats a duration in seconds as M:SS or H:MM:SS (e.g., 42 -> "0:42", 125 -> "2:05").
export function formatSegmentDuration(seconds) {
  if (typeof seconds !== "number" || !isFinite(seconds) || seconds <= 0) return "";
  var total = Math.round(seconds);
  var hrs = Math.floor(total / 3600);
  var mins = Math.floor((total % 3600) / 60);
  var secs = total % 60;
  var secStr = secs < 10 ? "0" + secs : String(secs);
  if (hrs > 0) {
    var minStr = mins < 10 ? "0" + mins : String(mins);
    return hrs + ":" + minStr + ":" + secStr;
  }
  return mins + ":" + secStr;
}

// Resolves configurable Undo/Skip Notice window in milliseconds (default 5000ms).
export function getUndoWindowMs(readCfgFn) {
  var fn = typeof readCfgFn === "function" ? readCfgFn : configRead;
  var raw;
  try {
    raw = typeof fn === "function" ? fn("sponsorBlockUndoWindowMs") : undefined;
  } catch (e) {
    raw = undefined;
  }
  var num = Number(raw);
  if (!isFinite(num) || num <= 0) return UNDO_WALL_MS;
  if (num < UNDO_WINDOW_MIN_MS) return UNDO_WINDOW_MIN_MS;
  if (num > UNDO_WINDOW_MAX_MS) return UNDO_WINDOW_MAX_MS;
  return Math.round(num);
}

// Names without repeats, joined for a toast: "sponsored segment, self-promotion".
export function joinNames(names) {
  var unique = [];
  for (var i = 0; i < names.length; i++) {
    if (unique.indexOf(names[i]) === -1) unique.push(names[i]);
  }
  return unique.join(", ");
}

function isManualMode(mode) {
  return mode === "manual" || mode === "show";
}

// Returns true if `time` is inside a manual ("manual" / "show") segment.
export function isInManualSegment(active, time) {
  for (var i = 0; i < active.length; i++) {
    var seg = active[i];
    if (seg.start > time) break;
    if (isManualMode(seg.mode) && seg.end > time) return true;
  }
  return false;
}

// Returns the index of the first segment to auto-skip at `time`, or -1.
// Skips segments already in `done` or exempted via `exemptUuids`.
// Scales LEAD_S by Math.max(1, playbackRate) so high playback speeds do not miss short segments.
export function findDueSegmentIndex(active, done, exemptUuids, time, playbackRate, minDurationSec) {
  if (isInManualSegment(active, time)) return -1;
  var lead = LEAD_S * resolveRateScale(playbackRate);
  var minDur = typeof minDurationSec === "number" && isFinite(minDurationSec) && minDurationSec > 0 ? minDurationSec : 0;
  for (var i = 0; i < active.length; i++) {
    var seg = active[i];
    if (seg.start - lead > time) break;
    if (
      seg.mode !== "skip" ||
      seg.end <= time ||
      done[seg.key] ||
      (exemptUuids && (exemptUuids[seg.key] || (seg.uuid && exemptUuids[seg.uuid])))
    ) {
      continue;
    }
    if (minDur > 0 && seg.end - seg.start < minDur) {
      continue;
    }
    return i;
  }
  return -1;
}

// Finds the active mute-only segment containing `time`, or null.
export function findActiveMuteSegment(muteSegments, time) {
  if (!Array.isArray(muteSegments) || !(time >= 0)) return null;
  for (var i = 0; i < muteSegments.length; i++) {
    var seg = muteSegments[i];
    if (!seg || seg.mode !== "mute") continue;
    if (seg.start > time) break;
    if (time >= seg.start && time < seg.end) {
      return seg;
    }
  }
  return null;
}

// Returns true if playback is close to entering or exiting a mute segment.
export function isNearMuteBoundary(muteSegments, time, playbackRate) {
  if (!Array.isArray(muteSegments) || !(time >= 0)) return false;
  var near = NEAR_S * resolveRateScale(playbackRate);
  for (var i = 0; i < muteSegments.length; i++) {
    var seg = muteSegments[i];
    if (!seg || seg.mode !== "mute") continue;
    if (seg.end <= time) continue;
    if (time < seg.start && seg.start - time < near) return true;
    if (time >= seg.start && seg.end - time < near) return true;
  }
  return false;
}

// Computes chained jump target starting at `index`.
// Preserves `segment.apiEnd` before applying terminal clamp (0.25s tail + currentTime < naturalEndTarget guard).
export function computeJumpTarget(active, index, time, duration) {
  var first = active[index];
  if (first && first.apiEnd === undefined) {
    first.apiEnd = first.end;
  }
  var to = first.end;
  var rawEnd = first.apiEnd !== undefined ? first.apiEnd : first.end;
  var cut = false;
  var members = [first];
  for (var j = index + 1; j < active.length; j++) {
    var next = active[j];
    if (next.start > to + CHAIN_GAP_S) break;
    if (isManualMode(next.mode)) {
      if (next.start > time && next.start < to && next.start > first.start) {
        to = next.start;
        cut = true;
      }
      break;
    }
    if (next.mode !== "skip") break;
    if (next.apiEnd === undefined) {
      next.apiEnd = next.end;
    }
    members.push(next);
    if (next.end > to) {
      to = next.end;
      rawEnd = next.apiEnd !== undefined ? next.apiEnd : next.end;
    }
  }
  var hasEndAutoplayCategory = false;
  var hasOutro = false;
  for (var c = 0; c < members.length; c++) {
    if (members[c] && END_AUTOPLAY_CATEGORIES[members[c].category]) {
      hasEndAutoplayCategory = true;
    }
    if (members[c] && members[c].category === "outro") {
      hasOutro = true;
    }
  }
  var clampedToEnd = false;
  if (duration > 0) {
    var naturalEndTarget = Math.max(0, duration - TERMINAL_TAIL_S);
    var clampThreshold = hasEndAutoplayCategory ? END_AUTOPLAY_MARGIN_S : END_CLAMP_S;
    if (to >= duration - clampThreshold || to > naturalEndTarget) {
      if (time >= naturalEndTarget) {
        to = time;
      } else {
        to = naturalEndTarget;
      }
      clampedToEnd = true;
    }
  }
  var keys = [];
  var uuids = [];
  var names = [];
  for (var m = 0; m < members.length; m++) {
    var seg = members[m];
    if (seg.start >= to && !(clampedToEnd && seg.start < duration)) continue;
    names.push(categoryName(seg.category));
    if (!cut || seg.end <= to) {
      keys.push(seg.key);
      if (seg.uuid) uuids.push(seg.uuid);
    }
  }
  return {
    to: to,
    apiEnd: rawEnd,
    keys: keys,
    uuids: uuids,
    names: names,
    uuid: first.uuid || first.key,
    category: first.category,
    clampedToEnd: clampedToEnd,
    hasOutro: hasOutro,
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
export function isNearNextSegment(active, done, exemptUuids, time, playbackRate) {
  var near = NEAR_S * resolveRateScale(playbackRate);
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
    return seg.start - time < near;
  }
  return false;
}

// Creates a structured lastSkippedSegment record.
export function createLastSkippedRecord(videoId, seek, nowMs) {
  var startTime = typeof seek.from === "number" ? seek.from : 0;
  var endTime = typeof seek.to === "number" ? seek.to : startTime;
  return {
    uuid: seek.uuid || (seek.keys && seek.keys[0]) || "",
    videoId: videoId || "",
    startTime: startTime,
    endTime: endTime,
    durationSec: Math.max(0, endTime - startTime),
    category: seek.category || "sponsor",
    skippedAt: typeof nowMs === "number" ? nowMs : Date.now(),
    names: seek.names || [],
    keys: seek.keys || [],
    uuids: seek.uuids || (seek.uuid ? [seek.uuid] : []),
  };
}

// Creates a structured lastUndoneSegment record so the user can Reskip with one press.
export function createLastUndoneRecord(skippedRec, nowMs) {
  if (!skippedRec) return null;
  return {
    uuid: skippedRec.uuid || "",
    videoId: skippedRec.videoId || "",
    startTime: skippedRec.startTime,
    endTime: skippedRec.endTime,
    durationSec:
      typeof skippedRec.durationSec === "number"
        ? skippedRec.durationSec
        : Math.max(0, (skippedRec.endTime || 0) - (skippedRec.startTime || 0)),
    category: skippedRec.category || "sponsor",
    undoneAt: typeof nowMs === "number" ? nowMs : Date.now(),
    names: Array.isArray(skippedRec.names) ? skippedRec.names.slice() : [],
    keys: Array.isArray(skippedRec.keys) ? skippedRec.keys.slice() : [],
    uuids: Array.isArray(skippedRec.uuids) ? skippedRec.uuids.slice() : [],
  };
}

// Checks whether the configurable wall-clock Undo Skip window is currently active.
export function isWithinUndoWallWindow(lastSkipped, nowMs, windowMs) {
  if (!lastSkipped) return false;
  var stamp =
    typeof lastSkipped.skippedAt === "number"
      ? lastSkipped.skippedAt
      : typeof lastSkipped.undoneAt === "number"
        ? lastSkipped.undoneAt
        : null;
  if (stamp === null) return false;
  var now = typeof nowMs === "number" ? nowMs : Date.now();
  var limit = typeof windowMs === "number" && isFinite(windowMs) && windowMs > 0 ? windowMs : UNDO_WALL_MS;
  var elapsed = now - stamp;
  return elapsed >= 0 && elapsed <= limit;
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

  var video = (handler && handler.video) || (typeof d.getVideo === "function" ? d.getVideo() : getVideo());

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
  if (!seekTo(highlight.start, { video: video, player: player || undefined })) {
    return false;
  }
  toast(
    translate("app.name") || "AxoTube",
    translate("sponsorblock.toasts.jumpedToHighlight") || "Jumped to highlight",
  );
  return true;
}
