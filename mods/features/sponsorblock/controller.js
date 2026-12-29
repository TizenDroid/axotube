// SponsorBlock playback controller & progress-bar segment stylesheet renderer.
// Owns SponsorBlockHandler lifecycle (loading, v6 per-category modes, mute-only mode,
// segment matching, seek retries, settle window, Undo/Reskip lifecycle, outro end-of-video
// notification, and chapter-aware CSS progress-bar rendering).
// ES5 / Chromium 38-47 safe. Zero em-dashes.
import { configRead } from "../../config.js";
import { getCurrentVideo } from "../../shared/playerLifecycle.js";
import {
  getCurrentTime,
  getDuration,
  seekTo as controllerSeekTo,
  isAdPlaying,
} from "../../shared/player/controller.js";
import { isWatchPageActive } from "../../shared/ytSelectors.js";
import { setStyle, removeStyle } from "../../shared/styleManager.js";
import { OVERLAY_ID, renderSponsorBlockOverlay, clearSponsorBlockOverlay } from "../sponsorBlockBar.js";
import { segmentCache, colorOf, modeOf, normalize, requestSegments } from "./fetcher.js";
import {
  MIN_MOVE_S,
  END_CLAMP_S,
  REARM_MARGIN_S,
  SEEK_RETRY_MARGINS_S,
  KEYFRAME_SLACK_S,
  LANDING_TOLERANCE_S,
  LANDING_MAX_MS,
  UNDO_WINDOW_S,
  SEEK_STUCK_MS,
  SETTLE_MS,
  DURATION_TOLERANCE_S,
  categoryName,
  getUndoWindowMs,
  getMinSegmentDurationSec,
  findDueSegmentIndex,
  findActiveMuteSegment,
  isNearMuteBoundary,
  computeJumpTarget,
  rearmSegments,
  isNearNextSegment,
  createLastSkippedRecord,
  createLastUndoneRecord,
  isWithinUndoWallWindow,
} from "./skipper.js";
import {
  showSkipToast,
  showUndoToast,
  showReskipToast,
  hideSkipNotice,
  showMutePill,
  hideMutePill,
  syncFullSponsorBadge,
  unmountFullSponsorBadge,
} from "./hud.js";
import { debugLog } from "../../shared/debugLog.js";

// While playing, the bar is checked from timeupdate at most this often (no timers).
var BAR_REFRESH_MS = 1000;

// Segments are drawn with CSS on the progress bar's slider, the same way
// VacuumTube does it. The rules live in a <style> element in <head>, so a bar
// that leanback re-renders keeps them.
var STYLE_ID = "axotube-sponsorblock-segments";
var SLIDER_SELECTOR = "ytlr-progress-bar > div:first-child";
var CHAPTER_PIECE_SELECTOR = "ytlr-multi-markers-player-bar-renderer > div > div";
var CHAPTER_SELECTOR = "ytlr-multi-markers-player-bar-renderer > div > div";
var BAR_BASE_RULE =
  SLIDER_SELECTOR +
  "::after, " +
  CHAPTER_SELECTOR +
  "::after { content: ''; position: absolute; top: 0; right: 0; bottom: 0; left: 0; pointer-events: none; z-index: 3; opacity: 0.75; }";

function isOnWatchPage() {
  var win = typeof window !== "undefined" ? window : null;
  var doc = typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function") return isWatchPageActive(win, doc);
  return !!(win && win.location && String(win.location.hash || "").indexOf("#/watch") === 0);
}

function setSegmentStyle(css) {
  if (!css) {
    removeStyle(STYLE_ID);
    return;
  }
  setStyle(STYLE_ID, css);
}

function layersFor(items, from, to) {
  var layers = [];
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    if (item.end <= from || item.start >= to) continue;
    var start = Math.max(0, ((item.start - from) / (to - from)) * 100);
    var end = Math.min(100, ((item.end - from) / (to - from)) * 100);
    layers.push(
      "linear-gradient(to right, transparent " +
        start +
        "%, " +
        item.color +
        " " +
        start +
        "%, " +
        item.color +
        " " +
        end +
        "%, transparent " +
        end +
        "%)",
    );
  }
  return layers.length ? layers.join(", ") : "none";
}

function getChapters(duration) {
  if (typeof document === "undefined" || !document || typeof document.querySelectorAll !== "function") {
    return null;
  }
  var pieces = document.querySelectorAll(CHAPTER_PIECE_SELECTOR);
  if (!pieces || pieces.length === 0 || !(duration > 0)) return null;

  var total = 0;
  for (var i = 0; i < pieces.length; i++) total += parseFloat(pieces[i].style.width);
  if (!(total > 0)) return null;

  var chapters = [];
  var start = 0;
  for (var j = 0; j < pieces.length; j++) {
    var width = parseFloat(pieces[j].style.width);
    chapters.push({
      key: j + 1,
      from: (start / total) * duration,
      to: ((start + width) / total) * duration,
    });
    start += width;
  }
  return chapters;
}

function buildSegmentCss(items, duration, chapters) {
  if (!items || items.length === 0 || !(duration > 0)) return "";
  var sorted = items.slice().sort(function (a, b) {
    return a.end - a.start - (b.end - b.start);
  });
  var css = BAR_BASE_RULE + " " + SLIDER_SELECTOR + "::after { background: " + layersFor(sorted, 0, duration) + "; }";
  if (chapters) {
    for (var i = 0; i < chapters.length; i++) {
      var nth = Number(chapters[i].key) || i + 1;
      css +=
        " ytlr-multi-markers-player-bar-renderer > div > div:nth-child(" +
        nth +
        ")::after { background: " +
        layersFor(sorted, chapters[i].from, chapters[i].to) +
        "; }";
    }
  }
  return css;
}

function chapterKey(chapters) {
  if (!chapters) return "-";
  var key = "";
  for (var i = 0; i < chapters.length; i++) {
    key += chapters[i].key + ":" + chapters[i].from + ":" + chapters[i].to + ";";
  }
  return key;
}

function emitOutroEndEvent(detail) {
  try {
    var doc = typeof document !== "undefined" ? document : null;
    if (doc && typeof doc.dispatchEvent === "function") {
      var evt =
        typeof CustomEvent === "function"
          ? new CustomEvent("axotube:sb:outroEnd", { detail: detail })
          : { type: "axotube:sb:outroEnd", detail: detail };
      doc.dispatchEvent(evt);
    }
  } catch (e) {}
}

var EXCLUDED_CHANNELS_STORAGE_KEY = "axotube:sb:excludedChannels";
var memoryExcludedChannels = null;

export function getExcludedChannels(readCfgFn) {
  var fn = typeof readCfgFn === "function" ? readCfgFn : configRead;
  var raw;
  try {
    raw = typeof fn === "function" ? fn("sponsorBlockExcludedChannels") : undefined;
  } catch (e) {
    raw = undefined;
  }
  if (raw === undefined && Array.isArray(memoryExcludedChannels)) {
    return memoryExcludedChannels.slice();
  }
  if (raw === undefined && typeof localStorage !== "undefined" && localStorage && typeof localStorage.getItem === "function") {
    try {
      var stored = localStorage.getItem(EXCLUDED_CHANNELS_STORAGE_KEY);
      if (stored) raw = JSON.parse(stored);
    } catch (e) {}
  }
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch (e) {
      raw = [];
    }
  }
  if (!Array.isArray(raw)) return [];
  var out = [];
  for (var i = 0; i < raw.length; i++) {
    var id = typeof raw[i] === "string" ? raw[i].replace(/^\s+|\s+$/g, "") : "";
    if (id && out.indexOf(id) === -1) out.push(id);
  }
  return out;
}

export function isChannelExcluded(channelId, readCfgFn) {
  var target = typeof channelId === "string" ? channelId.replace(/^\s+|\s+$/g, "").toLowerCase() : "";
  if (!target) return false;
  var list = getExcludedChannels(readCfgFn);
  for (var i = 0; i < list.length; i++) {
    if (list[i].toLowerCase() === target) return true;
  }
  return false;
}

export function toggleChannelExclusion(channelId, opts) {
  var id = typeof channelId === "string" ? channelId.replace(/^\s+|\s+$/g, "") : "";
  if (!id) return { excluded: false, channels: getExcludedChannels(opts && opts.configRead) };
  var o = opts || {};
  var list = getExcludedChannels(o.configRead);
  var lower = id.toLowerCase();
  var foundIdx = -1;
  for (var i = 0; i < list.length; i++) {
    if (list[i].toLowerCase() === lower) {
      foundIdx = i;
      break;
    }
  }
  var excluded;
  if (foundIdx !== -1) {
    list.splice(foundIdx, 1);
    excluded = false;
  } else {
    list.push(id);
    excluded = true;
  }
  memoryExcludedChannels = list.slice();
  if (typeof o.writeConfig === "function") {
    try {
      o.writeConfig("sponsorBlockExcludedChannels", list.slice());
    } catch (e) {}
  }
  var store = o.storage !== undefined ? o.storage : (typeof localStorage !== "undefined" ? localStorage : null);
  if (store && typeof store.setItem === "function") {
    try {
      store.setItem(EXCLUDED_CHANNELS_STORAGE_KEY, JSON.stringify(list));
    } catch (e) {}
  }
  return { excluded: excluded, channels: list };
}

export class SponsorBlockHandler {
  constructor(videoID) {
    this.videoID = videoID;
    this.channelId = null;
    this.destroyed = false;
    this.segments = [];
    this.active = [];
    this.muteSegments = [];
    this.drawn = [];
    this.drawnKey = "";
    this.barKey = null;
    this.barCss = "";
    this.hasFullSponsor = false;
    this.hasExclusiveAccess = false;
    // Active mute-only state: { segment, prevMuted, video } | null
    this.activeMute = null;
    // key -> true once a segment has been skipped (or played through) in this pass.
    this.done = {};
    // uuid/key -> true once a segment was explicitly undone by the user in this video session.
    this.exemptUuids = {};
    // Structured record of the last skipped segment for Undo Skip & HUD.
    this.lastSkippedSegment = null;
    // Structured record of the last undone segment for one-press Reskip.
    this.lastUndoneSegment = null;
    // Preserved after undo so TV Voting can still vote on the last skipped segment.
    this.lastVotableSegment = null;
    // Legacy alias kept for compatibility.
    this.lastSkip = null;
    this.pending = null;
    this.settle = null;
    this.lastT = 0;
    this.videoDuration = 0;
    this.video = null;
    this.listeners = null;
    this.request = null;
    this.frameId = null;
    this.seekIssuedAt = 0;
    this.barAt = 0;
    this.missingOverlayRetryAt = 0;

    var self = this;
    this.onTick = function () {
      self.tick();
    };
    this.onSeeked = function () {
      self.handleSeeked();
    };
    this.onDuration = function () {
      self.syncVideoDurationFallback();
      self.redrawBar();
      self.tick();
    };
    this.frame = function () {
      self.frameId = null;
      self.tick();
    };

    this.refresh();
  }

  load() {
    var self = this;
    var cached = segmentCache.get(this.videoID);
    if (cached) {
      this.apply(cached);
      return;
    }
    var request = requestSegments(this.videoID);
    this.request = request;
    request.promise.then(
      function (entries) {
        if (self.request !== request) return;
        self.request = null;
        if (self.destroyed || !entries) return;
        var segments = normalize(entries);
        segmentCache.set(self.videoID, segments);
        self.apply(segments);
      },
      function () {
        if (self.request === request) self.request = null;
      },
    );
  }

  resolveVideoDuration(explicitDuration) {
    var dur = Number(explicitDuration);
    if (isFinite(dur) && dur > 0) return dur;
    if (typeof isAdPlaying === "function" && isAdPlaying()) return 0;
    var video = this.video || (typeof getCurrentVideo === "function" ? getCurrentVideo() : null);
    var live = typeof getDuration === "function" ? getDuration({ video: video }) : 0;
    return typeof live === "number" && isFinite(live) && live > 0 ? live : 0;
  }

  syncVideoDurationFallback() {
    if (this.videoDuration > 0) return;
    var live = this.resolveVideoDuration(0);
    if (live > 0) this.videoDuration = live;
  }

  apply(segments) {
    if (this.destroyed) return;
    this.segments = segments;
    this.videoDuration = this.resolveVideoDuration(segments && segments.videoDuration);
    this.hasFullSponsor = !!(segments && segments.hasFullSponsor);
    this.hasExclusiveAccess = !!(segments && segments.hasExclusiveAccess);
    if (typeof window !== "undefined" && window) {
      window.__axotubeSponsorBlockHighlight = segments && segments.highlight ? segments.highlight : null;
    }
    this.refresh();
    this.tick();
  }

  refresh() {
    var manual = configRead("sponsorBlockManualSkips");
    var list = Array.isArray(manual) ? manual : [];
    var active = [];
    var muteSegments = [];
    var drawn = [];
    for (var i = 0; i < this.segments.length; i++) {
      var seg = this.segments[i];
      var resolved = modeOf(seg.category, list);
      if (resolved === "skip" && seg.actionType === "mute") {
        resolved = "mute";
      }
      seg.mode = resolved;
      if (seg.mode === "skip" || seg.mode === "manual" || seg.mode === "show") {
        active.push(seg);
      } else if (seg.mode === "mute") {
        muteSegments.push(seg);
      }
      if (seg.mode !== "off") {
        drawn.push(seg);
      }
    }
    this.active = active;
    this.muteSegments = muteSegments;
    this.drawn = drawn;
    this.drawnKey = drawn
      .map(function (seg) {
        return seg.key + ":" + seg.start + ":" + seg.end + ":" + seg.category + ":" + seg.mode;
      })
      .join(",");
    if (this.activeMute) {
      if (!this.video || this.muteSegments.length === 0) {
        this.restoreMuteState();
      } else {
        this.syncMuteState(getCurrentTime({ video: this.video }) || 0);
      }
    }
    this.redrawBar();
    syncFullSponsorBadge(this.hasFullSponsor);
  }

  syncMuteState(time) {
    var video = this.video;
    if (this.destroyed || !video) {
      this.restoreMuteState();
      return;
    }
    var seg = typeof findActiveMuteSegment === "function" ? findActiveMuteSegment(this.muteSegments, time) : null;
    if (seg) {
      if (!this.activeMute) {
        this.activeMute = {
          segment: seg,
          prevMuted: !!video.muted,
          video: video,
          userOverrode: false,
        };
        try {
          video.muted = true;
        } catch (e) {}
      } else if (this.activeMute.segment !== seg) {
        this.activeMute.segment = seg;
        this.activeMute.userOverrode = false;
        try {
          video.muted = true;
        } catch (e) {}
      } else if (!video.muted) {
        this.activeMute.userOverrode = true;
        if (typeof hideMutePill === "function") {
          hideMutePill();
        }
        return;
      }
      if (this.activeMute.userOverrode) {
        return;
      }
      var rem = Math.max(0, Math.ceil(seg.end - time));
      if (typeof showMutePill === "function") {
        showMutePill(typeof categoryName === "function" ? categoryName(seg.category) : seg.category, rem);
      }
    } else if (this.activeMute) {
      this.restoreMuteState();
    }
  }

  restoreMuteState() {
    if (this.activeMute) {
      var state = this.activeMute;
      this.activeMute = null;
      if (state.video && !state.userOverrode) {
        try {
          state.video.muted = state.prevMuted;
        } catch (e) {}
      }
    }
    if (typeof hideMutePill === "function") {
      hideMutePill();
    }
  }

  attach(video) {
    if (this.destroyed || video === this.video) return;
    this.detach();
    if (!video) return;
    this.video = video;
    this.lastT = getCurrentTime({ video: video }) || 0;
    this.listeners = [
      ["timeupdate", this.onTick],
      ["play", this.onTick],
      ["playing", this.onTick],
      ["ratechange", this.onTick],
      ["seeked", this.onSeeked],
      ["durationchange", this.onDuration],
      ["loadedmetadata", this.onDuration],
    ];
    for (var i = 0; i < this.listeners.length; i++) {
      video.addEventListener(this.listeners[i][0], this.listeners[i][1]);
    }
    this.syncVideoDurationFallback();
    this.redrawBar();
    syncFullSponsorBadge(this.hasFullSponsor);
    this.tick();
  }

  detach() {
    this.restoreMuteState();
    if (this.video && this.listeners) {
      for (var i = 0; i < this.listeners.length; i++) {
        this.video.removeEventListener(this.listeners[i][0], this.listeners[i][1]);
      }
    }
    this.listeners = null;
    this.video = null;
    if (this.frameId !== null) {
      cancelAnimationFrame(this.frameId);
      this.frameId = null;
    }
  }

  tick() {
    var video = this.video;
    if (this.destroyed || !video) return;
    if (!isOnWatchPage()) {
      this.restoreMuteState();
      unmountFullSponsorBadge();
      return;
    }
    this.refreshBar();
    if (isAdPlaying()) {
      this.restoreMuteState();
      return;
    }
    if (video.paused) return;
    if (video.seeking && Date.now() - this.seekIssuedAt < SEEK_STUCK_MS) return;
    var time = getCurrentTime({ video: video });
    if (!(time >= 0)) return;
    var dur = getDuration({ video: video });
    if (!(this.videoDuration > 0) && dur > 0) {
      this.videoDuration = dur;
    }
    if (
      this.videoDuration > 0 &&
      dur > 0 &&
      Math.abs(dur - this.videoDuration) > DURATION_TOLERANCE_S
    ) {
      return;
    }
    if (this.pending) {
      if (Date.now() - this.pending.issuedAt < LANDING_MAX_MS) return;
      this.pending = null;
    }
    if (time < this.lastT - REARM_MARGIN_S && !this.settling(time)) this.rearm(time);
    this.lastT = time;

    // Skip SponsorBlock actions when the current channel is in the exclusion list.
    if (this.channelId && isChannelExcluded(this.channelId, configRead)) {
      this.restoreMuteState();
      return;
    }

    // Sync mute-only segments (never skips; restores prior mute state immediately on exit).
    this.syncMuteState(time);

    var rate = video && typeof video.playbackRate === "number" && isFinite(video.playbackRate) ? video.playbackRate : 1;
    var minDur = typeof getMinSegmentDurationSec === "function" ? getMinSegmentDurationSec(configRead) : 0;
    var index = findDueSegmentIndex(this.active, this.done, this.exemptUuids, time, rate, minDur);
    if (index !== -1) {
      this.skipAt(index, time);
      time = getCurrentTime({ video: this.video });
    }

    if (
      this.video &&
      this.frameId === null &&
      (isNearNextSegment(this.active, this.done, this.exemptUuids, time, rate) ||
        (typeof isNearMuteBoundary === "function" && isNearMuteBoundary(this.muteSegments, time, rate)))
    ) {
      this.frameId = requestAnimationFrame(this.frame);
    }
  }

  skipAt(index, time) {
    var seg = this.active[index];
    var duration = getDuration({ video: this.video }) || NaN;
    var jump = computeJumpTarget(this.active, index, time, duration);
    for (var i = 0; i < jump.keys.length; i++) this.done[jump.keys[i]] = true;
    if (jump.to <= time + MIN_MOVE_S) return;
    this.startSeek({
      kind: "skip",
      to: jump.to,
      from: seg.start,
      names: jump.names,
      keys: jump.keys,
      uuids: jump.uuids,
      uuid: jump.uuid,
      category: jump.category,
      clampedToEnd: !!jump.clampedToEnd,
      hasOutro: !!jump.hasOutro,
      duration: duration,
    });
  }

  startSeek(seek) {
    seek.attempt = 0;
    seek.lastTarget = seek.to;
    seek.issuedAt = Date.now();
    this.pending = seek;
    debugLog("sponsorblock", seek.kind, "to", seek.to, "in", this.videoID);
    this.seekTo(seek.to);
  }

  retrySeek(seek) {
    if (seek.attempt >= SEEK_RETRY_MARGINS_S.length) return false;
    seek.attempt += 1;
    var target = seek.to + SEEK_RETRY_MARGINS_S[seek.attempt - 1];
    var duration = getDuration({ video: this.video }) || NaN;
    if (duration > 0 && target > duration - END_CLAMP_S) target = Math.max(0, duration - END_CLAMP_S);
    if (!(target > seek.lastTarget + MIN_MOVE_S)) return false;
    seek.lastTarget = target;
    seek.issuedAt = Date.now();
    this.pending = seek;
    this.seekTo(target);
    return true;
  }

  landed(seek) {
    if (seek.kind !== "skip" && seek.kind !== "reskip") return;
    var rec = createLastSkippedRecord(this.videoID, seek, Date.now());
    this.lastSkippedSegment = rec;
    this.lastVotableSegment = rec;
    this.lastUndoneSegment = null;
    this.lastSkip = { from: seek.from, to: seek.to, names: seek.names };
    this.settle = { from: seek.from, to: seek.to, until: Date.now() + SETTLE_MS };
    var windowMs = typeof getUndoWindowMs === "function" ? getUndoWindowMs(configRead) : 5000;
    if (seek.kind === "reskip") {
      if (typeof showReskipToast === "function") {
        showReskipToast(seek.names, { durationSec: rec.durationSec, windowMs: windowMs });
      }
    } else {
      showSkipToast(seek.names, true, { durationSec: rec.durationSec, windowMs: windowMs });
    }
    if (seek.clampedToEnd && seek.hasOutro) {
      emitOutroEndEvent({
        videoID: this.videoID,
        category: seek.category,
        endTime: seek.to,
        duration: seek.duration || this.videoDuration,
      });
    }
  }

  seekTo(target) {
    this.seekIssuedAt = Date.now();
    controllerSeekTo(target, { video: this.video, clampToDuration: false });
  }

  handleSeeked() {
    var video = this.video;
    if (this.destroyed || !video) return;
    var time = getCurrentTime({ video: video });
    var pending = this.pending;

    if (pending) {
      if (pending.kind === "undo") {
        this.pending = null;
      } else if (time >= pending.to - LANDING_TOLERANCE_S) {
        this.pending = null;
        this.landed(pending);
      } else if (!this.retrySeek(pending)) {
        this.pending = null;
      }
    } else if (this.settling(time)) {
      var settle = this.settle;
      this.settle = null;
      this.startSeek({ kind: "settle", to: settle.to, from: settle.from, names: [] });
    } else {
      this.rearm(time);
      this.lastSkip = null;
      this.lastSkippedSegment = null;
      this.lastUndoneSegment = null;
      this.settle = null;
    }
    this.lastT = time;
    this.syncMuteState(time);
    this.redrawBar();
    this.tick();
  }

  settling(time) {
    var settle = this.settle;
    if (!settle || Date.now() > settle.until) return false;
    return time >= settle.from - KEYFRAME_SLACK_S && time < settle.to - LANDING_TOLERANCE_S;
  }

  rearm(time) {
    rearmSegments(this.active, this.done, this.exemptUuids, time);
  }

  // Undoes the last skip, seeks back to startTime, exempts its UUID(s) for this video session,
  // and stores lastUndoneSegment so the user can Reskip with one press.
  tryUndoLastSkip(opts) {
    if (configRead("enableSponsorBlockUndoSkip") === false) return false;
    var rec = this.lastSkippedSegment;
    if (this.destroyed || !this.video || !rec) return false;
    var fromLeftKey = !!(opts && opts.fromLeftKey);
    var windowMs = typeof getUndoWindowMs === "function" ? getUndoWindowMs(configRead) : 5000;
    if (fromLeftKey) {
      if (!isWithinUndoWallWindow(rec, Date.now(), windowMs)) return false;
    } else {
      var since = getCurrentTime({ video: this.video }) - rec.endTime;
      if (since < 0 || since > UNDO_WINDOW_S) return false;
    }

    // Exempt the segment(s) so playback plays through without re-skipping.
    if (rec.uuid) this.exemptUuids[rec.uuid] = true;
    if (Array.isArray(rec.keys)) {
      for (var i = 0; i < rec.keys.length; i++) {
        this.exemptUuids[rec.keys[i]] = true;
        this.done[rec.keys[i]] = true;
      }
    }
    if (Array.isArray(rec.uuids)) {
      for (var j = 0; j < rec.uuids.length; j++) {
        this.exemptUuids[rec.uuids[j]] = true;
      }
    }

    this.lastUndoneSegment = typeof createLastUndoneRecord === "function" ? createLastUndoneRecord(rec, Date.now()) : { uuid: rec.uuid, videoId: rec.videoId, startTime: rec.startTime, endTime: rec.endTime, durationSec: rec.durationSec || 0, category: rec.category, undoneAt: Date.now(), names: rec.names || [], keys: rec.keys || [], uuids: rec.uuids || [] };
    this.lastSkippedSegment = null;
    this.lastSkip = null;
    this.settle = null;
    this.startSeek({ kind: "undo", to: rec.startTime, from: rec.startTime, names: [] });
    showUndoToast(rec.names, { canReskip: true, durationSec: rec.durationSec, windowMs: windowMs });
    return true;
  }

  // Reskips the most recently undone segment back to its endTime.
  reskipLastSegment() {
    var rec = this.lastUndoneSegment;
    if (this.destroyed || !this.video || !rec) return false;
    if (rec.videoId && this.videoID && rec.videoId !== this.videoID) return false;

    this.lastUndoneSegment = null;
    if (Array.isArray(rec.keys)) {
      for (var i = 0; i < rec.keys.length; i++) {
        this.done[rec.keys[i]] = true;
      }
    }
    this.settle = null;
    this.startSeek({
      kind: "reskip",
      to: rec.endTime,
      from: rec.startTime,
      names: rec.names || [],
      keys: rec.keys || [],
      uuids: rec.uuids || [],
      uuid: rec.uuid || "",
      category: rec.category || "sponsor",
    });
    return true;
  }

  refreshBar() {
    if (this.drawn.length === 0 && this.barKey === "") return;
    var now = Date.now();
    if (now - this.barAt < BAR_REFRESH_MS) return;
    this.barAt = now;
    this.redrawBar();
  }

  redrawBar() {
    if (this.destroyed) return;
    if (configRead("enableSponsorBlockBar") === false || !isOnWatchPage()) {
      this.barKey = null;
      this.barCss = "";
      setSegmentStyle("");
      if (typeof clearSponsorBlockOverlay === "function") clearSponsorBlockOverlay();
      return;
    }
    if (this.drawn.length === 0) {
      if (this.barKey !== "") {
        this.barKey = "";
        this.barCss = "";
        setSegmentStyle("");
        if (typeof clearSponsorBlockOverlay === "function") clearSponsorBlockOverlay();
      }
      return;
    }
    var video = this.video || getCurrentVideo();
    var duration = getDuration({ video: video });
    var chapters = getChapters(duration);
    var key = this.drawnKey + "|" + duration + "|" + chapterKey(chapters);
    if (key !== this.barKey) {
      var items = [];
      for (var i = 0; i < this.drawn.length; i++) {
        var seg = this.drawn[i];
        items.push({ start: seg.start, end: seg.end, color: colorOf(seg.category), mode: seg.mode });
      }
      this.barKey = key;
      this.barCss = buildSegmentCss(items, duration, chapters);
      setSegmentStyle(this.barCss);
      if (typeof renderSponsorBlockOverlay === "function") {
        renderSponsorBlockOverlay(this.drawn, duration);
      }
    } else {
      if (this.barCss) {
        var existingStyleEl =
          typeof document !== "undefined" && typeof document.getElementById === "function"
            ? document.getElementById(STYLE_ID)
            : null;
        if (!existingStyleEl || existingStyleEl.textContent !== this.barCss) {
          setSegmentStyle(this.barCss);
        }
      }
      if (
        typeof renderSponsorBlockOverlay === "function" &&
        this.drawn.length > 0 &&
        isFinite(duration) &&
        duration > 0 &&
        typeof document !== "undefined" &&
        typeof document.getElementById === "function" &&
        !document.getElementById(OVERLAY_ID)
      ) {
        var retryNow = Date.now();
        if (this.missingOverlayRetryAt === 0 || retryNow - this.missingOverlayRetryAt >= 3000) {
          this.missingOverlayRetryAt = retryNow;
          renderSponsorBlockOverlay(this.drawn, duration);
        }
      }
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.restoreMuteState();
    if (typeof hideSkipNotice === "function") hideSkipNotice();
    var request = this.request;
    this.request = null;
    if (request) request.abort();
    this.detach();
    setSegmentStyle("");
    if (typeof clearSponsorBlockOverlay === "function") clearSponsorBlockOverlay();
    unmountFullSponsorBadge();
    this.done = {};
    this.exemptUuids = {};
    this.muteSegments = [];
    this.lastSkippedSegment = null;
    this.lastUndoneSegment = null;
    this.lastVotableSegment = null;
    this.lastSkip = null;
    this.pending = null;
    this.settle = null;
    this.hasFullSponsor = false;
    this.hasExclusiveAccess = false;
    if (typeof window !== "undefined" && window) {
      window.__axotubeSponsorBlockHighlight = null;
    }
  }
}
