// Instant Chapter Jump, +/- 5s Chapter Pill, and Visual Chapter Strip Overlay.
// Extracts chapters from /player and /next payloads (macroMarkersListItemRenderer /
// chapterRenderer) into a bounded 50-entry cache with player marker fallback.
// Strictly ES5 / Chromium 38-47 safe. Zero em-dashes.
import { configRead, configChangeEmitter } from "../config.js";
import { createBoundedCache } from "../shared/boundedCache.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import {
  getCurrentPlayer,
  getCurrentVideo,
  getPlayerVideoId,
  watchVideo,
  onWatchEnter,
  onWatchLeave,
  onVideoChange,
} from "../shared/playerLifecycle.js";
import { isWatchPageActive, hasOpenOverlayInDom, isTextInputActive } from "../shared/ytSelectors.js";
import { showToast } from "../ui/ytUI.js";
import { t } from "../translations/t.js";

export var MAX_CHAPTER_CACHE = 50;
export var CHAPTER_PILL_ID = "axo-chapter-pill";
export var CHAPTER_STRIP_ID = "axo-chapter-strip";
export var CHAPTER_PILL_WINDOW_S = 5;
export var CHAPTER_PILL_DURATION_MS = 5000;

var CHAPTER_BAR_PIECE_SELECTOR =
  'ytlr-multi-markers-player-bar-renderer [idomkey="progress-bar"] > [idomkey^="chapter-"]';

var BACK_KEY_CODES = [27, 8, 461, 10009];
var chapterCache = createBoundedCache(MAX_CHAPTER_CACHE);

var hookRegistered = false;
var initialized = false;
var unsubscribers = [];
var configListener = null;
var hashListener = null;

var attachedVideo = null;
var videoTimeUpdateListener = null;
var lastPillVideoId = "";
var lastPillChapterIdx = -1;
var pillHideTimer = null;

var stripOpen = false;
var stripChapters = [];
var stripFocusedIdx = 0;
var stripDetachKeys = null;
var stripVideoId = "";

function tr(key, fallback) {
  try {
    var val = t(key);
    if (typeof val === "string" && val && val !== key) return val;
  } catch (e) {}
  return fallback;
}

function extractText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node.simpleText === "string") return node.simpleText;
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
  var list = Array.isArray(thumbObj.thumbnails) ? thumbObj.thumbnails : null;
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
  if (!isFinite(ms) || ms < 0) return null;
  var title = extractText(raw.title).trim();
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
  var stack = [root];
  var steps = 0;
  while (stack.length > 0 && steps < 2000) {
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

    if (Array.isArray(cur)) {
      for (var i = cur.length - 1; i >= 0; i--) {
        if (cur[i] && typeof cur[i] === "object") stack.push(cur[i]);
      }
    } else {
      var keys = Object.keys(cur);
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k];
        // Skip huge unrelated subtrees for speed.
        if (key === "streamingData" || key === "responseContext" || key === "trackingParams") continue;
        var child = cur[key];
        if (child && typeof child === "object") stack.push(child);
      }
    }
  }

  if (found.length === 0) return [];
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
  // DOM fallback from multi-markers progress bar chapters if present.
  var d = doc || (typeof document !== "undefined" ? document : null);
  var duration = video && isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  if (d && typeof d.querySelectorAll === "function" && duration > 0) {
    try {
      var pieces = d.querySelectorAll(CHAPTER_BAR_PIECE_SELECTOR);
      if (pieces && pieces.length > 1) {
        var totalW = 0;
        var widths = [];
        for (var p = 0; p < pieces.length; p++) {
          var w = parseFloat(pieces[p].style && pieces[p].style.width);
          if (!(w > 0)) {
            totalW = 0;
            break;
          }
          widths.push(w);
          totalW += w;
        }
        if (totalW > 0) {
          var domChapters = [];
          var acc = 0;
          for (var q = 0; q < widths.length; q++) {
            var st = (acc / totalW) * duration;
            var label =
              (typeof pieces[q].getAttribute === "function" &&
                (pieces[q].getAttribute("aria-label") || pieces[q].getAttribute("title"))) ||
              "Chapter " + (q + 1);
            domChapters.push({
              title: label,
              timeRangeStartMillis: Math.round(st * 1000),
              startTime: st,
              thumbnailUrl: "",
            });
            acc += widths[q];
          }
          return domChapters;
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

function isOnWatch(opts) {
  var o = opts || {};
  var win = o.window !== undefined ? o.window : typeof window !== "undefined" ? window : null;
  var doc = o.document !== undefined ? o.document : typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function") return isWatchPageActive(win, doc);
  if (!win || !win.location) return false;
  var hash = String(win.location.hash || "");
  return /^#\/watch(?:[?&]|$)/i.test(hash) && /[?&]v=[^&]+/.test(hash);
}

function isEnabled(opts) {
  var readCfg = opts && typeof opts.configRead === "function" ? opts.configRead : configRead;
  return readCfg("enableChapterStrip") !== false;
}

function showChapterToast(chapter, opts) {
  var toastFn = opts && typeof opts.showToast === "function" ? opts.showToast : showToast;
  if (typeof toastFn !== "function" || !chapter) return;
  toastFn(
    tr("chapters.title", "Chapters"),
    "Chapter: " + chapter.title + " (" + formatChapterTime(chapter.startTime) + ")",
  );
}

export function jumpNextChapter(opts) {
  var o = opts || {};
  var toastFn = typeof o.showToast === "function" ? o.showToast : showToast;
  if (!isOnWatch(o)) {
    if (typeof toastFn === "function") {
      toastFn(tr("chapters.title", "Chapters"), tr("shortcuts.watchOnly", "Available while watching a video"));
    }
    return false;
  }
  var video = typeof o.getCurrentVideo === "function" ? o.getCurrentVideo() : getCurrentVideo();
  var chapters = getChaptersForVideo(o.videoId, o);
  if (!video || !chapters || chapters.length === 0) {
    if (typeof toastFn === "function") {
      toastFn(tr("chapters.title", "Chapters"), tr("chapters.none", "No chapters available"));
    }
    return false;
  }
  var curIdx = getCurrentChapterIndex(chapters, video.currentTime);
  if (curIdx < 0 || curIdx + 1 >= chapters.length) {
    if (typeof toastFn === "function") {
      toastFn(tr("chapters.title", "Chapters"), tr("chapters.lastChapter", "Already on last chapter"));
    }
    return false;
  }
  var target = chapters[curIdx + 1];
  try {
    video.currentTime = target.startTime;
  } catch (e) {}
  showChapterToast(target, o);
  return true;
}

export function jumpPrevChapter(opts) {
  var o = opts || {};
  var toastFn = typeof o.showToast === "function" ? o.showToast : showToast;
  if (!isOnWatch(o)) {
    if (typeof toastFn === "function") {
      toastFn(tr("chapters.title", "Chapters"), tr("shortcuts.watchOnly", "Available while watching a video"));
    }
    return false;
  }
  var video = typeof o.getCurrentVideo === "function" ? o.getCurrentVideo() : getCurrentVideo();
  var chapters = getChaptersForVideo(o.videoId, o);
  if (!video || !chapters || chapters.length === 0) {
    if (typeof toastFn === "function") {
      toastFn(tr("chapters.title", "Chapters"), tr("chapters.none", "No chapters available"));
    }
    return false;
  }
  var curIdx = getCurrentChapterIndex(chapters, video.currentTime);
  if (curIdx <= 0) {
    if (video.currentTime > chapters[0].startTime + 1) {
      try {
        video.currentTime = chapters[0].startTime;
      } catch (e) {}
      showChapterToast(chapters[0], o);
      return true;
    }
    if (typeof toastFn === "function") {
      toastFn(tr("chapters.title", "Chapters"), tr("chapters.firstChapter", "Already on first chapter"));
    }
    return false;
  }
  var target = chapters[curIdx - 1];
  try {
    video.currentTime = target.startTime;
  } catch (e) {}
  showChapterToast(target, o);
  return true;
}

function applyStyles(el, styles) {
  if (!el || !el.style) return;
  var keys = Object.keys(styles);
  for (var i = 0; i < keys.length; i++) {
    el.style[keys[i]] = styles[keys[i]];
  }
}

export function hideChapterPill(docOverride) {
  if (pillHideTimer !== null) {
    clearTimeout(pillHideTimer);
    pillHideTimer = null;
  }
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (doc && typeof doc.getElementById === "function") {
    var existing = doc.getElementById(CHAPTER_PILL_ID);
    if (existing && existing.parentNode && typeof existing.parentNode.removeChild === "function") {
      existing.parentNode.removeChild(existing);
    }
  }
}

function showChapterPill(chapter, opts) {
  var o = opts || {};
  var doc = o.document !== undefined ? o.document : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.createElement !== "function") return false;
  var host = doc.body || doc.documentElement;
  if (!host || typeof host.appendChild !== "function") return false;

  hideChapterPill(doc);

  var pill = doc.createElement("button");
  pill.id = CHAPTER_PILL_ID;
  pill.type = "button";
  if (typeof pill.setAttribute === "function") {
    pill.setAttribute("data-chapter-time", String(chapter.startTime));
  }
  applyStyles(pill, {
    position: "fixed",
    left: "48px",
    bottom: "120px",
    zIndex: "99990",
    display: "flex",
    alignItems: "center",
    gap: "12px",
    padding: "10px 18px",
    borderRadius: "999px",
    border: "1px solid rgba(255, 255, 255, 0.22)",
    backgroundColor: "rgba(18, 18, 18, 0.88)",
    color: "#ffffff",
    fontFamily: '"YouTube Sans", Roboto, Arial, sans-serif',
    fontSize: "16px",
    cursor: "pointer",
    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.55)",
    pointerEvents: "auto",
  });

  var titleSpan = doc.createElement("span");
  titleSpan.className = "axo-chapter-pill-title";
  titleSpan.textContent = chapter.title + " (" + formatChapterTime(chapter.startTime) + ")";
  applyStyles(titleSpan, { fontWeight: "700" });

  var hintSpan = doc.createElement("span");
  hintSpan.className = "axo-chapter-pill-hint";
  hintSpan.textContent = tr("chapters.pressOk", "Press OK for Chapters");
  applyStyles(hintSpan, {
    fontSize: "14px",
    color: "rgba(255, 255, 255, 0.72)",
    paddingLeft: "8px",
    borderLeft: "1px solid rgba(255, 255, 255, 0.2)",
  });

  pill.appendChild(titleSpan);
  pill.appendChild(hintSpan);

  if (typeof pill.addEventListener === "function") {
    pill.addEventListener("click", function () {
      hideChapterPill(doc);
      openChapterStrip(o);
    });
  }

  host.appendChild(pill);
  var durationMs = typeof o.pillDurationMs === "number" ? o.pillDurationMs : CHAPTER_PILL_DURATION_MS;
  pillHideTimer = setTimeout(function () {
    hideChapterPill(doc);
  }, durationMs);
  return true;
}

export function evaluateChapterPill(video, opts) {
  var o = opts || {};
  var doc = o.document !== undefined ? o.document : typeof document !== "undefined" ? document : null;
  if (!isEnabled(o) || stripOpen || !isOnWatch(o)) {
    hideChapterPill(doc);
    return false;
  }
  if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(doc)) {
    hideChapterPill(doc);
    return false;
  }
  if (!video || !isFinite(video.currentTime)) return false;
  var vid = resolveActiveVideoId(o);
  if (!vid) return false;
  var chapters = getChaptersForVideo(vid, o);
  if (!chapters || chapters.length === 0) return false;

  if (vid !== lastPillVideoId) {
    lastPillVideoId = vid;
    lastPillChapterIdx = -1;
  }

  var curIdx = getCurrentChapterIndex(chapters, video.currentTime);
  if (curIdx < 0) return false;
  var chapter = chapters[curIdx];
  var delta = Math.abs(video.currentTime - chapter.startTime);

  if (curIdx !== lastPillChapterIdx && delta <= CHAPTER_PILL_WINDOW_S) {
    lastPillChapterIdx = curIdx;
    return showChapterPill(chapter, o);
  }
  return false;
}

function isBackKey(event) {
  if (!event) return false;
  if (BACK_KEY_CODES.indexOf(event.keyCode) !== -1) return true;
  var k = event.key;
  return (
    k === "Escape" ||
    k === "GoBack" ||
    k === "XF86Back" ||
    k === "BrowserBack" ||
    k === "Backspace"
  );
}

function updateStripFocusVisuals(doc) {
  if (!doc || typeof doc.getElementById !== "function") return;
  var strip = doc.getElementById(CHAPTER_STRIP_ID);
  if (!strip || typeof strip.querySelectorAll !== "function") return;
  var cards = strip.querySelectorAll("[data-chapter-index]");
  for (var i = 0; i < cards.length; i++) {
    var card = cards[i];
    var focused = i === stripFocusedIdx;
    if (typeof card.setAttribute === "function") {
      card.setAttribute("data-focused", focused ? "true" : "false");
    }
    if (card.style) {
      card.style.borderColor = focused ? "#ffffff" : "rgba(255, 255, 255, 0.16)";
      card.style.transform = focused ? "scale(1.04)" : "scale(1)";
      card.style.backgroundColor = focused ? "rgba(255, 255, 255, 0.16)" : "rgba(30, 30, 30, 0.92)";
    }
    if (focused && typeof card.scrollIntoView === "function") {
      try {
        card.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
      } catch (e) {}
    }
  }
}

export function isChapterStripOpen() {
  return stripOpen;
}

export function closeChapterStrip(docOverride) {
  stripOpen = false;
  stripChapters = [];
  stripFocusedIdx = 0;
  stripVideoId = "";
  if (typeof stripDetachKeys === "function") {
    try {
      stripDetachKeys();
    } catch (e) {}
    stripDetachKeys = null;
  }
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (doc && typeof doc.getElementById === "function") {
    var el = doc.getElementById(CHAPTER_STRIP_ID);
    if (el && el.parentNode && typeof el.parentNode.removeChild === "function") {
      el.parentNode.removeChild(el);
    }
  }
}

function selectChapterAt(idx, opts) {
  var o = opts || {};
  var doc = o.document !== undefined ? o.document : typeof document !== "undefined" ? document : null;
  var chapter = stripChapters[idx];
  if (!chapter) return false;
  var video = typeof o.getCurrentVideo === "function" ? o.getCurrentVideo() : getCurrentVideo();
  if (video) {
    try {
      video.currentTime = chapter.startTime;
    } catch (e) {}
  }
  showChapterToast(chapter, o);
  closeChapterStrip(doc);
  return true;
}

export function openChapterStrip(opts) {
  var o = opts || {};
  var win = o.window !== undefined ? o.window : typeof window !== "undefined" ? window : null;
  var doc =
    o.document !== undefined
      ? o.document
      : win && win.document
        ? win.document
        : typeof document !== "undefined"
          ? document
          : null;
  var toastFn = typeof o.showToast === "function" ? o.showToast : showToast;

  if (!isOnWatch(o)) {
    if (typeof toastFn === "function") {
      toastFn(tr("chapters.title", "Chapters"), tr("shortcuts.watchOnly", "Available while watching a video"));
    }
    return false;
  }

  var vid = resolveActiveVideoId(o);
  var chapters = getChaptersForVideo(vid, o);
  if (!chapters || chapters.length === 0) {
    if (typeof toastFn === "function") {
      toastFn(tr("chapters.title", "Chapters"), tr("chapters.none", "No chapters available"));
    }
    return false;
  }

  if (!doc || typeof doc.createElement !== "function") return false;
  var host = doc.body || doc.documentElement;
  if (!host || typeof host.appendChild !== "function") return false;

  hideChapterPill(doc);
  closeChapterStrip(doc);

  var video = typeof o.getCurrentVideo === "function" ? o.getCurrentVideo() : getCurrentVideo();
  var activeIdx = getCurrentChapterIndex(chapters, video ? video.currentTime : 0);
  if (activeIdx < 0) activeIdx = 0;

  stripChapters = chapters.slice();
  stripFocusedIdx = activeIdx;
  stripVideoId = vid || "";

  var overlay = doc.createElement("div");
  overlay.id = CHAPTER_STRIP_ID;
  if (typeof overlay.setAttribute === "function") {
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("data-video-id", stripVideoId);
  }
  applyStyles(overlay, {
    position: "fixed",
    left: "0",
    right: "0",
    bottom: "0",
    zIndex: "999999",
    padding: "24px 40px 32px 40px",
    backgroundColor: "rgba(12, 12, 12, 0.92)",
    borderTop: "1px solid rgba(255, 255, 255, 0.14)",
    color: "#ffffff",
    fontFamily: '"YouTube Sans", Roboto, Arial, sans-serif',
  });

  var header = doc.createElement("div");
  header.textContent = tr("chapters.title", "Chapters") + " (" + chapters.length + ")";
  applyStyles(header, {
    fontSize: "20px",
    fontWeight: "700",
    marginBottom: "14px",
  });
  overlay.appendChild(header);

  var track = doc.createElement("div");
  track.className = "axo-chapter-strip-track";
  applyStyles(track, {
    display: "flex",
    flexDirection: "row",
    gap: "16px",
    overflowX: "auto",
    paddingBottom: "6px",
  });

  for (var i = 0; i < chapters.length; i++) {
    (function (idx, ch) {
      var card = doc.createElement("button");
      card.type = "button";
      card.className = "axo-chapter-card";
      if (typeof card.setAttribute === "function") {
        card.setAttribute("data-chapter-index", String(idx));
        card.setAttribute("data-chapter-time", String(ch.startTime));
        card.setAttribute("data-active", idx === activeIdx ? "true" : "false");
        card.setAttribute("data-focused", idx === stripFocusedIdx ? "true" : "false");
      }
      applyStyles(card, {
        flex: "0 0 220px",
        display: "flex",
        flexDirection: "column",
        textAlign: "left",
        padding: "10px",
        borderRadius: "12px",
        border: "2px solid " + (idx === stripFocusedIdx ? "#ffffff" : "rgba(255, 255, 255, 0.16)"),
        backgroundColor: idx === stripFocusedIdx ? "rgba(255, 255, 255, 0.16)" : "rgba(30, 30, 30, 0.92)",
        color: "#ffffff",
        cursor: "pointer",
      });

      if (ch.thumbnailUrl) {
        var img = doc.createElement("img");
        img.src = ch.thumbnailUrl;
        img.alt = ch.title;
        applyStyles(img, {
          width: "100%",
          height: "112px",
          objectFit: "cover",
          borderRadius: "8px",
          marginBottom: "8px",
          backgroundColor: "#111111",
        });
        card.appendChild(img);
      }

      var timeEl = doc.createElement("div");
      timeEl.className = "axo-chapter-time";
      timeEl.textContent = formatChapterTime(ch.startTime) + (idx === activeIdx ? " (Now)" : "");
      applyStyles(timeEl, {
        fontSize: "13px",
        fontWeight: "700",
        color: idx === activeIdx ? "#ff4e45" : "rgba(255, 255, 255, 0.72)",
        marginBottom: "4px",
      });
      card.appendChild(timeEl);

      var titleEl = doc.createElement("div");
      titleEl.className = "axo-chapter-title";
      titleEl.textContent = ch.title;
      applyStyles(titleEl, {
        fontSize: "15px",
        fontWeight: "600",
        lineHeight: "1.3",
        overflow: "hidden",
        textOverflow: "ellipsis",
      });
      card.appendChild(titleEl);

      if (typeof card.addEventListener === "function") {
        card.addEventListener("click", function () {
          selectChapterAt(idx, o);
        });
      }
      track.appendChild(card);
    })(i, chapters[i]);
  }

  overlay.appendChild(track);
  host.appendChild(overlay);
  stripOpen = true;

  var onKeyDown = function (event) {
    if (!stripOpen) return false;
    if (!event || event.isTrusted === false) return false;
    if (typeof isTextInputActive === "function" && isTextInputActive(event, doc)) return false;

    var code = event.keyCode;
    var key = event.key;
    if (isBackKey(event)) {
      closeChapterStrip(doc);
      return { handled: true };
    }
    if (code === 37 || key === "ArrowLeft") {
      if (stripFocusedIdx > 0) {
        stripFocusedIdx -= 1;
        updateStripFocusVisuals(doc);
      }
      return { handled: true };
    }
    if (code === 39 || key === "ArrowRight") {
      if (stripFocusedIdx < stripChapters.length - 1) {
        stripFocusedIdx += 1;
        updateStripFocusVisuals(doc);
      }
      return { handled: true };
    }
    if (code === 13 || key === "Enter") {
      selectChapterAt(stripFocusedIdx, o);
      return { handled: true };
    }
    return false;
  };

  if (typeof registerKeyHandler === "function") {
    stripDetachKeys = registerKeyHandler({
      id: "chapterStripModal",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.MODAL : 10,
      events: ["keydown"],
      window: win,
      document: doc,
      handler: onKeyDown,
    });
  } else if (win && typeof win.addEventListener === "function") {
    win.addEventListener("keydown", onKeyDown, true);
    stripDetachKeys = function () {
      win.removeEventListener("keydown", onKeyDown, true);
    };
  }

  return true;
}

function detachVideoListener() {
  if (attachedVideo && videoTimeUpdateListener && typeof attachedVideo.removeEventListener === "function") {
    try {
      attachedVideo.removeEventListener("timeupdate", videoTimeUpdateListener);
    } catch (e) {}
  }
  attachedVideo = null;
  videoTimeUpdateListener = null;
}

function attachVideoListener(video) {
  if (video === attachedVideo) return;
  detachVideoListener();
  if (!video || typeof video.addEventListener !== "function") return;
  attachedVideo = video;
  videoTimeUpdateListener = function () {
    if (!initialized) return;
    evaluateChapterPill(attachedVideo);
  };
  video.addEventListener("timeupdate", videoTimeUpdateListener);
}

function ensureResponseHook() {
  if (hookRegistered) return;
  hookRegistered = true;
  if (typeof registerResponseHook === "function") {
    registerResponseHook(
      function chapterStripResponseHook(r) {
        captureChaptersFromResponse(r);
      },
      { name: "chapterStrip", priority: 25 },
    );
  }
}

ensureResponseHook();

export function initChapterStrip() {
  ensureResponseHook();
  if (initialized) {
    attachVideoListener(getCurrentVideo());
    return;
  }
  initialized = true;

  var onRouteChange = function () {
    lastPillChapterIdx = -1;
    hideChapterPill();
    closeChapterStrip();
    if (isOnWatch()) {
      attachVideoListener(getCurrentVideo());
    } else {
      detachVideoListener();
    }
  };

  if (typeof watchVideo === "function") {
    var uVid = watchVideo(function (video) {
      if (!initialized) return;
      attachVideoListener(video);
    });
    if (typeof uVid === "function") unsubscribers.push(uVid);
  }

  if (typeof onWatchEnter === "function" && typeof onWatchLeave === "function") {
    unsubscribers.push(onWatchEnter(onRouteChange));
    unsubscribers.push(
      onWatchLeave(function () {
        lastPillChapterIdx = -1;
        lastPillVideoId = "";
        hideChapterPill();
        closeChapterStrip();
        detachVideoListener();
      }),
    );
    if (typeof onVideoChange === "function") {
      unsubscribers.push(onVideoChange(onRouteChange));
    }
  } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    hashListener = onRouteChange;
    window.addEventListener("hashchange", hashListener, false);
  }

  if (
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configListener = function (event) {
      if (event && event.detail && event.detail.key === "enableChapterStrip") {
        if (!configRead("enableChapterStrip")) {
          hideChapterPill();
          closeChapterStrip();
        }
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }

  attachVideoListener(getCurrentVideo());
}

export function destroyChapterStrip() {
  initialized = false;
  lastPillChapterIdx = -1;
  lastPillVideoId = "";
  detachVideoListener();
  hideChapterPill();
  closeChapterStrip();

  for (var i = 0; i < unsubscribers.length; i++) {
    try {
      unsubscribers[i]();
    } catch (e) {}
  }
  unsubscribers = [];

  if (hashListener && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("hashchange", hashListener, false);
    hashListener = null;
  }

  if (
    configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }
}

export var destroy = destroyChapterStrip;
