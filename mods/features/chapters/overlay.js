// Chapter Strip +/-5s floating pill and visual horizontal modal overlay.
// Strictly ES5 / Chromium 38-47 safe.
import { configRead } from "../../config.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../../shared/keyDispatcher.js";
import { getCurrentPlayer, getCurrentVideo } from "../../shared/playerLifecycle.js";
import { isWatchPageActive, hasOpenOverlayInDom, isTextInputActive } from "../../shared/ytSelectors.js";
import { showToast } from "../../ui/ytUI.js";
import { t } from "../../translations/t.js";
import {
  formatChapterTime,
  resolveActiveVideoId,
  getChaptersForVideo,
  getCurrentChapterIndex,
} from "./parser.js";

import { scheduleTimeout } from "../../shared/scheduler.js";
export var CHAPTER_PILL_ID = "axo-chapter-pill";
export var CHAPTER_STRIP_ID = "axo-chapter-strip";
export var CHAPTER_PILL_WINDOW_S = 5;
export var CHAPTER_PILL_DURATION_MS = 5000;

var BACK_KEY_CODES = [27, 8, 461, 10009];
var lastPillVideoId = "";
var lastPillChapterIdx = -1;
var pillHideTimer = null;

var stripOpen = false;
var stripChapters = [];
var stripFocusedIdx = 0;
var stripDetachKeys = null;
var stripVideoId = "";

function isOnWatch(opts) {
  var o = opts || {};
  var win = o.window !== undefined ? o.window : typeof window !== "undefined" ? window : null;
  var doc = o.document !== undefined ? o.document : typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function") return isWatchPageActive(win, doc);
  return !!(win && win.location && String(win.location.hash || "").indexOf("#/watch") === 0);
}

function isEnabled(opts) {
  var readCfg = opts && typeof opts.configRead === "function" ? opts.configRead : configRead;
  return readCfg("enableChapterStrip") !== false;
}

function showChapterToast(chapter, opts) {
  var toastFn = opts && typeof opts.showToast === "function" ? opts.showToast : showToast;
  if (typeof toastFn !== "function" || !chapter) return;
  toastFn(
    t("chapters.title", "Chapters"),
    "Chapter: " + chapter.title + " (" + formatChapterTime(chapter.startTime) + ")"
  );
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
    if (typeof pillHideTimer === "function") pillHideTimer();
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
  applyStyles(titleSpan, { fontWeight: "700", marginRight: "12px" });

  var hintSpan = doc.createElement("span");
  hintSpan.className = "axo-chapter-pill-hint";
  hintSpan.textContent = t("chapters.pressOk", "Press OK for Chapters");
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
  pillHideTimer = scheduleTimeout(function () {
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
      toastFn(t("chapters.title", "Chapters"), t("shortcuts.watchOnly", "Available while watching a video"));
    }
    return false;
  }

  var vid = resolveActiveVideoId(o);
  var chapters = getChaptersForVideo(vid, o);
  if (!chapters || chapters.length === 0) {
    if (typeof toastFn === "function") {
      toastFn(t("chapters.title", "Chapters"), t("chapters.none", "No chapters available"));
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
  header.textContent = t("chapters.title", "Chapters") + " (" + chapters.length + ")";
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
        marginRight: idx < chapters.length - 1 ? "16px" : "0",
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
    if (code === 38 || code === 40 || key === "ArrowUp" || key === "ArrowDown") {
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

export function resetChapterPillState() {
  lastPillVideoId = "";
  lastPillChapterIdx = -1;
}

export { isOnWatch, isEnabled, showChapterToast };
