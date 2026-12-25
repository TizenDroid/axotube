// Chapter extraction, normalization, bounded cache, description timestamp fallback,
// and player marker fallback. Strictly ES5 / Chromium 38-47 safe.
import { createBoundedCache } from "../../shared/boundedCache.js";
import { getCurrentPlayer, getCurrentVideo, getPlayerVideoId } from "../../shared/playerLifecycle.js";

export var MAX_CHAPTER_CACHE = 50;

var CHAPTER_BAR_PIECE_SELECTOR =
  'ytlr-multi-markers-player-bar-renderer > div > div[style*="width"]';

var BACK_KEY_CODES = [27, 8, 461, 10009];
var chapterCache = createBoundedCache(MAX_CHAPTER_CACHE);

function extractText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node.simpleText === "string") return node.simpleText;
  if (typeof node.content === "string") return node.content;
  if (Array.isArray(node.runs)) {
    var out = "";
    for (var i = 0; i < node.runs.length; i++) {
      if (node.runs[i] && typeof node.runs[i].text === "string") {
        out += node.runs[i].text;
      }
    }
    return out;
  }
  return "";
}

function extractThumbnailUrl(thumbObj) {
  if (!thumbObj || typeof thumbObj !== "object") return "";
  var list = Array.isArray(thumbObj.thumbnails)
    ? thumbObj.thumbnails
    : thumbObj.image && Array.isArray(thumbObj.image.sources)
      ? thumbObj.image.sources
      : null;
  if (!list || list.length === 0) return "";
  // Prefer a crisp mid/high thumbnail without picking broken empty URLs.
  for (var i = list.length - 1; i >= 0; i--) {
    if (list[i] && typeof list[i].url === "string" && list[i].url) {
      return list[i].url;
    }
  }
  return "";
}

export function formatChapterTime(seconds) {
  var total = Math.max(0, Math.floor(Number(seconds) || 0));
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

function parseTimestampSeconds(raw) {
  if (typeof raw !== "string") return -1;
  var parts = raw.trim().split(":");
  if (parts.length !== 2 && parts.length !== 3) return -1;
  var nums = [];
  for (var i = 0; i < parts.length; i++) {
    if (!/^\d+$/.test(parts[i])) return -1;
    nums.push(parseInt(parts[i], 10));
  }
  if (parts.length === 2) {
    if (nums[1] >= 60) return -1;
    return nums[0] * 60 + nums[1];
  }
  if (nums[1] >= 60 || nums[2] >= 60) return -1;
  return nums[0] * 3600 + nums[1] * 60 + nums[2];
}

function sortAndDedupeChapters(found) {
  if (!Array.isArray(found) || found.length === 0) return [];
  found.sort(function (a, b) {
    return a.startTime - b.startTime;
  });

  var deduped = [];
  for (var j = 0; j < found.length; j++) {
    var prev = deduped.length > 0 ? deduped[deduped.length - 1] : null;
    if (prev && Math.abs(prev.startTime - found[j].startTime) < 0.5) {
      if (!prev.thumbnailUrl && found[j].thumbnailUrl) {
        prev.thumbnailUrl = found[j].thumbnailUrl;
      }
      continue;
    }
    deduped.push(found[j]);
  }
  return deduped;
}

/**
 * Parses standard YouTube description chapter timestamp lists
 * (e.g. "0:00 Intro", "00:01:23 - Topic Name", "(2:15) Summary").
 */
export function parseChaptersFromDescription(descriptionText, durationSeconds) {
  if (typeof descriptionText !== "string" || !descriptionText) return [];
  var lines = descriptionText.split(/\r?\n/);
  var found = [];
  var maxDur = typeof durationSeconds === "number" && isFinite(durationSeconds) && durationSeconds > 0
    ? durationSeconds
    : 0;
  var lineRe = /^[\s*\u2022\u00b7\-(\[]*(\d{1,2}:\d{2}(?::\d{2})?)[\)\]\s\-:|/\u2022\u00b7]+(.+)$/;

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line || line.indexOf(":") === -1) continue;
    var match = lineRe.exec(line);
    if (!match) continue;
    var sec = parseTimestampSeconds(match[1]);
    if (sec < 0) continue;
    if (maxDur > 0 && sec >= maxDur) continue;
    var title = match[2].replace(/^[\s\-:|/\u2022\u00b7]+/, "").trim();
    if (!title) title = "Chapter " + (found.length + 1);
    found.push({
      title: title,
      timeRangeStartMillis: sec * 1000,
      startTime: sec,
      thumbnailUrl: "",
    });
  }

  var deduped = sortAndDedupeChapters(found);
  if (deduped.length < 2) return [];
  if (deduped[0].startTime > 5) return [];
  if (deduped.length === 2 && deduped[0].startTime !== 0) return [];
  return deduped;
}

function extractVideoIdFromResponse(r) {
  if (!r || typeof r !== "object") return null;
  if (r.videoDetails && typeof r.videoDetails.videoId === "string" && r.videoDetails.videoId) {
    return r.videoDetails.videoId;
  }
  if (
    r.currentVideoEndpoint &&
    r.currentVideoEndpoint.watchEndpoint &&
    typeof r.currentVideoEndpoint.watchEndpoint.videoId === "string"
  ) {
    return r.currentVideoEndpoint.watchEndpoint.videoId;
  }
  if (
    r.responseContext &&
    r.responseContext.videoId &&
    typeof r.responseContext.videoId === "string"
  ) {
    return r.responseContext.videoId;
  }
  return null;
}

function normalizeChapterItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  var ms = Number(raw.timeRangeStartMillis);
  if (!isFinite(ms) || ms < 0) {
    if (raw.startTimeSeconds !== undefined) {
      var secNum = Number(raw.startTimeSeconds);
      if (isFinite(secNum) && secNum >= 0) ms = secNum * 1000;
    } else if (raw.timeDescription) {
      var parsedSec = parseTimestampSeconds(extractText(raw.timeDescription));
      if (parsedSec >= 0) ms = parsedSec * 1000;
    } else if (raw.timestamp) {
      var parsedTs = parseTimestampSeconds(extractText(raw.timestamp));
      if (parsedTs >= 0) ms = parsedTs * 1000;
    }
  }
  if (!isFinite(ms) || ms < 0) return null;
  var title = extractText(raw.title || raw.label).trim();
  if (!title) title = "Chapter";
  var thumb = extractThumbnailUrl(raw.thumbnail);
  return {
    title: title,
    timeRangeStartMillis: ms,
    startTime: ms / 1000,
    thumbnailUrl: thumb,
  };
}

function collectChaptersFromObject(root) {
  if (!root || typeof root !== "object") return [];
  var found = [];
  var descriptionCandidates = [];
  var stack = [root];
  var steps = 0;

  if (root.videoDetails && typeof root.videoDetails === "object") {
    if (typeof root.videoDetails.shortDescription === "string" && root.videoDetails.shortDescription) {
      descriptionCandidates.push(root.videoDetails.shortDescription);
    }
    if (root.videoDetails.description && typeof root.videoDetails.description === "object") {
      var rootDescText = extractText(root.videoDetails.description);
      if (rootDescText && rootDescText.indexOf(":") !== -1) {
        descriptionCandidates.push(rootDescText);
      }
    }
  }

  while (stack.length > 0 && steps < 15000) {
    steps++;
    var cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;

    if (cur.macroMarkersListItemRenderer && typeof cur.macroMarkersListItemRenderer === "object") {
      var itemA = normalizeChapterItem(cur.macroMarkersListItemRenderer);
      if (itemA) found.push(itemA);
      continue;
    }
    if (cur.chapterRenderer && typeof cur.chapterRenderer === "object") {
      var itemB = normalizeChapterItem(cur.chapterRenderer);
      if (itemB) found.push(itemB);
      continue;
    }
    if (cur.macroMarkerViewModel && typeof cur.macroMarkerViewModel === "object") {
      var itemC = normalizeChapterItem(cur.macroMarkerViewModel);
      if (itemC) found.push(itemC);
      continue;
    }
    if (cur.chapterViewModel && typeof cur.chapterViewModel === "object") {
      var itemD = normalizeChapterItem(cur.chapterViewModel);
      if (itemD) found.push(itemD);
      continue;
    }

    if (Array.isArray(cur)) {
      for (var i = cur.length - 1; i >= 0; i--) {
        if (cur[i] && typeof cur[i] === "object") stack.push(cur[i]);
      }
    } else {
      // Only extract description fallback from active video's own description renderers.
      var descRenderer =
        cur.videoSecondaryInfoRenderer ||
        cur.expandableVideoDescriptionBodyRenderer ||
        null;
      if (descRenderer && typeof descRenderer === "object") {
        if (
          descRenderer.attributedDescription &&
          typeof descRenderer.attributedDescription.content === "string"
        ) {
          descriptionCandidates.push(descRenderer.attributedDescription.content);
        }
        if (
          descRenderer.attributedDescriptionBodyText &&
          typeof descRenderer.attributedDescriptionBodyText.content === "string"
        ) {
          descriptionCandidates.push(descRenderer.attributedDescriptionBodyText.content);
        }
        if (descRenderer.description && typeof descRenderer.description === "object") {
          var drText = extractText(descRenderer.description);
          if (drText && drText.indexOf(":") !== -1) {
            descriptionCandidates.push(drText);
          }
        }
      }
      var keys = Object.keys(cur);
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k];
        // Skip huge unrelated and recommended/related video subtrees.
        if (
          key === "streamingData" ||
          key === "responseContext" ||
          key === "trackingParams" ||
          key === "secondaryResults" ||
          key === "compactVideoRenderer" ||
          key === "lockupViewModel" ||
          key === "gridVideoRenderer" ||
          key === "playlistPanelVideoRenderer" ||
          key === "reelItemRenderer" ||
          key === "richItemRenderer" ||
          key === "shelfRenderer" ||
          key === "horizontalListRenderer"
        ) {
          continue;
        }
        var child = cur[key];
        if (child && typeof child === "object") stack.push(child);
      }
    }
  }

  if (found.length > 0) {
    return sortAndDedupeChapters(found);
  }

  // Fallback: parse chapter timestamps from video description text in 2026 Leanback payloads.
  var durationSeconds =
    root.videoDetails && root.videoDetails.lengthSeconds
      ? Number(root.videoDetails.lengthSeconds)
      : 0;
  var bestDescChapters = [];
  for (var d = 0; d < descriptionCandidates.length; d++) {
    var parsed = parseChaptersFromDescription(descriptionCandidates[d], durationSeconds);
    if (parsed.length > bestDescChapters.length) {
      bestDescChapters = parsed;
    }
  }
  return bestDescChapters;
}

export function captureChaptersFromResponse(r, videoIdOverride) {
  if (!r || typeof r !== "object") return null;
  var videoId = videoIdOverride || extractVideoIdFromResponse(r);
  if (!videoId) return null;
  var chapters = collectChaptersFromObject(r);
  if (!chapters || chapters.length === 0) return null;
  chapterCache.set(videoId, chapters);
  return chapters;
}

function getFallbackPlayerChapters(player, video, doc) {
  if (player && typeof player.getPlayerResponse === "function") {
    try {
      var pr = player.getPlayerResponse();
      if (pr) {
        var fromPr = collectChaptersFromObject(pr);
        if (fromPr.length > 0) return fromPr;
      }
    } catch (e) {}
  }
  if (player && typeof player.getChapters === "function") {
    try {
      var raw = player.getChapters();
      if (Array.isArray(raw) && raw.length > 0) {
        var out = [];
        for (var i = 0; i < raw.length; i++) {
          var c = raw[i];
          if (!c) continue;
          var start = typeof c.startTime === "number" ? c.startTime : Number(c.timeRangeStartMillis) / 1000;
          if (!isFinite(start) || start < 0) continue;
          out.push({
            title: String(c.title || ("Chapter " + (i + 1))),
            timeRangeStartMillis: Math.round(start * 1000),
            startTime: start,
            thumbnailUrl: c.thumbnailUrl || "",
          });
        }
        if (out.length > 0) return out;
      }
    } catch (e) {}
  }
  // DOM fallback from multi-markers progress bar chapters only when genuine distinct labels exist.
  var d = doc || (typeof document !== "undefined" ? document : null);
  var duration = video && isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  if (d && typeof d.querySelectorAll === "function" && duration > 0) {
    try {
      var pieces = d.querySelectorAll(CHAPTER_BAR_PIECE_SELECTOR);
      if (pieces && pieces.length > 1) {
        var totalW = 0;
        var widths = [];
        var labels = [];
        var distinctLabels = {};
        var distinctCount = 0;
        var labeledCount = 0;
        for (var p = 0; p < pieces.length; p++) {
          var w = parseFloat(pieces[p].style && pieces[p].style.width);
          if (!(w > 0)) {
            totalW = 0;
            break;
          }
          var rawLabel =
            typeof pieces[p].getAttribute === "function"
              ? (pieces[p].getAttribute("aria-label") || pieces[p].getAttribute("title") || "")
              : "";
          var trimmedLabel = String(rawLabel || "").trim();
          if (trimmedLabel) {
            labeledCount++;
            if (!distinctLabels[trimmedLabel]) {
              distinctLabels[trimmedLabel] = true;
              distinctCount++;
            }
          }
          widths.push(w);
          labels.push(trimmedLabel);
          totalW += w;
        }
        if (totalW > 0 && labeledCount >= 2 && distinctCount >= 2) {
          var domChapters = [];
          var acc = 0;
          for (var q = 0; q < widths.length; q++) {
            if (!labels[q]) {
              acc += widths[q];
              continue;
            }
            var st = (acc / totalW) * duration;
            domChapters.push({
              title: labels[q],
              timeRangeStartMillis: Math.round(st * 1000),
              startTime: st,
              thumbnailUrl: "",
            });
            acc += widths[q];
          }
          if (domChapters.length >= 2) return domChapters;
        }
      }
    } catch (e) {}
  }
  return [];
}

function resolveActiveVideoId(opts) {
  var o = opts || {};
  if (typeof o.videoId === "string" && o.videoId) return o.videoId;
  var player = typeof o.getCurrentPlayer === "function" ? o.getCurrentPlayer() : getCurrentPlayer();
  if (player) {
    try {
      var pid = getPlayerVideoId(player);
      if (pid) return pid;
    } catch (e) {}
  }
  var win = o.window !== undefined ? o.window : typeof window !== "undefined" ? window : null;
  if (win && win.location && typeof win.location.hash === "string") {
    var m = /[?&]v=([^&]+)/.exec(win.location.hash);
    if (m && m[1]) return m[1];
  }
  return null;
}

export function getChaptersForVideo(videoId, opts) {
  var o = opts || {};
  var vid = videoId || resolveActiveVideoId(o);
  if (vid) {
    var cached = chapterCache.get(vid);
    if (cached && cached.length > 0) return cached;
  }
  var player = typeof o.getCurrentPlayer === "function" ? o.getCurrentPlayer() : getCurrentPlayer();
  var video = typeof o.getCurrentVideo === "function" ? o.getCurrentVideo() : getCurrentVideo();
  var doc = o.document !== undefined ? o.document : typeof document !== "undefined" ? document : null;
  var fallback = getFallbackPlayerChapters(player, video, doc);
  if (fallback.length > 0 && vid) {
    chapterCache.set(vid, fallback);
  }
  return fallback;
}

export function hasChaptersForVideo(videoId, opts) {
  var list = getChaptersForVideo(videoId, opts);
  return Array.isArray(list) && list.length > 0;
}

export function clearChapterCache() {
  chapterCache.clear();
}

export function getCurrentChapterIndex(chapters, currentTime) {
  if (!Array.isArray(chapters) || chapters.length === 0) return -1;
  var time = Number(currentTime);
  if (!isFinite(time) || time < 0) time = 0;
  var idx = 0;
  for (var i = 0; i < chapters.length; i++) {
    if (chapters[i].startTime <= time + 0.25) {
      idx = i;
    } else {
      break;
    }
  }
  return idx;
}

export { extractText, extractThumbnailUrl, extractVideoIdFromResponse, resolveActiveVideoId };
