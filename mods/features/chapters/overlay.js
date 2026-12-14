// Chapter Strip +/-5s floating pill and visual horizontal modal overlay.
// Strictly ES5 / Chromium 38-47 safe.
import { configRead } from "../../config.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../../shared/keyDispatcher.js";
import { getCurrentPlayer, getCurrentVideo } from "../../shared/playerLifecycle.js";
import { getCurrentTime, seekTo, getStoryboardFrameAtTime } from "../../shared/player/controller.js";
import { isWatchPageActive, hasOpenOverlayInDom, isTextInputActive, isPlayerControlsVisible } from "../../shared/ytSelectors.js";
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
export var CHAPTER_CH_HINT_ID = "axo-chapter-ch-hint";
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

var CHAPTER_HUD_HIDE_MS = 2200;

export function showChapterHud(text, opts) {
  var o = opts || {};
  var doc = o.document !== undefined ? o.document : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.createElement !== "function") return false;
  var host = doc.body || doc.documentElement;
  if (!host || typeof host.appendChild !== "function") return false;

  var pill = typeof doc.getElementById === "function" ? doc.getElementById(CHAPTER_PILL_ID) : null;
  if (!pill) {
    pill = doc.createElement("div");
    pill.id = CHAPTER_PILL_ID;
    applyStyles(pill, {
      position: "fixed",
      left: "50%",
      bottom: "164px",
      transform: "translateX(-50%)",
      zIndex: "999998",
      pointerEvents: "none",
      padding: "10px 20px",
      borderRadius: "9999px",
      backgroundColor: "rgba(18, 18, 20, 0.90)",
      border: "1px solid rgba(255, 255, 255, 0.16)",
      boxShadow: "0 8px 24px rgba(0, 0, 0, 0.55)",
      color: "#ffffff",
      fontFamily: '"YouTube Sans", Roboto, Arial, sans-serif',
      fontSize: "17px",
      fontWeight: "700",
      whiteSpace: "nowrap",
      maxWidth: "80%",
      overflow: "hidden",
      textOverflow: "ellipsis",
    });
    host.appendChild(pill);
  }

  pill.textContent = String(text || "");

  if (pillHideTimer !== null && typeof pillHideTimer === "function") {
    try { pillHideTimer(); } catch (e) {}
    pillHideTimer = null;
  }
  if (typeof scheduleTimeout === "function") {
    pillHideTimer = scheduleTimeout(function () {
      hideChapterPill(doc);
    }, o.hideMs || CHAPTER_HUD_HIDE_MS);
  }
  return true;
}

function showChapterToast(chapter, opts) {
  if (!chapter) return;
  var o = opts || {};
  var timeLabel = formatChapterTime(chapter.startTime);
  var hasIndex = typeof o.index === "number" && typeof o.total === "number" && o.total > 0;
  var hudText = hasIndex
    ? "Chapter " + (o.index + 1) + "/" + o.total + " • " + chapter.title + " (" + timeLabel + ")"
    : "Chapter: " + chapter.title + " (" + timeLabel + ")";
  if (typeof o.showToast === "function") {
    o.showToast(
      t("chapters.title", "Chapters"),
      "Chapter: " + chapter.title + " (" + timeLabel + ")"
    );
    return;
  }
  if (showChapterHud(hudText, o)) return;
  if (typeof showToast === "function") {
    showToast(
      t("chapters.title", "Chapters"),
      "Chapter: " + chapter.title + " (" + timeLabel + ")"
    );
  }
}

function applyStyles(el, styles) {
  if (!el || !el.style) return;
  var keys = Object.keys(styles);
  for (var i = 0; i < keys.length; i++) {
    el.style[keys[i]] = styles[keys[i]];
  }
}

function buildStoryboardSpriteStyles(frame) {
  var cols = frame.columns > 0 ? frame.columns : 1;
  var rows = frame.rows > 0 ? frame.rows : 1;
  var col = Math.max(0, Math.min(cols - 1, Number(frame.column) || 0));
  var row = Math.max(0, Math.min(rows - 1, Number(frame.row) || 0));
  var posX = cols > 1 ? (col / (cols - 1)) * 100 : 0;
  var posY = rows > 1 ? (row / (rows - 1)) * 100 : 0;
  var safeUrl = String(frame.url || "").replace(/"/g, '\\"');
  return {
    width: "100%",
    height: "112px",
    borderRadius: "8px",
    marginBottom: "8px",
    backgroundColor: "#111111",
    backgroundImage: 'url("' + safeUrl + '")',
    backgroundRepeat: "no-repeat",
    backgroundSize: (cols * 100) + "% " + (rows * 100) + "%",
    backgroundPosition: posX + "% " + posY + "%",
  };
}

export function hideChapterPill(docOverride) {
  if (pillHideTimer !== null) {
    if (typeof pillHideTimer === "function") {
      try { pillHideTimer(); } catch (e) {}
    }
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

function showChapterPill() {
  return false;
}

function createKeycapBadge(doc, keyText, descText, addMarginLeft) {
  var wrap = doc.createElement("span");
  wrap.className = "axo-chapter-key-hint";
  applyStyles(wrap, {
    display: "inline-flex",
    alignItems: "center",
    marginLeft: addMarginLeft ? "14px" : "0",
    fontSize: "13px",
    fontWeight: "600",
    color: "rgba(255, 255, 255, 0.78)",
  });
  var badge = doc.createElement("span");
  badge.className = "axo-chapter-keycap";
  badge.textContent = keyText;
  applyStyles(badge, {
    display: "inline-block",
    padding: "2px 7px",
    marginRight: "6px",
    borderRadius: "6px",
    backgroundColor: "rgba(255, 255, 255, 0.14)",
    border: "1px solid rgba(255, 255, 255, 0.28)",
    color: "#ffffff",
    fontSize: "12px",
    fontWeight: "700",
    letterSpacing: "0.02em",
  });
  wrap.appendChild(badge);
  if (descText) {
    var desc = doc.createElement("span");
    desc.textContent = descText;
    wrap.appendChild(desc);
  }
  return wrap;
}

function isProgressBarVisible(doc, win) {
  if (!doc || typeof doc.querySelector !== "function") return null;
  if (typeof isPlayerControlsVisible === "function" && !isPlayerControlsVisible(doc, win)) {
    return null;
  }
  var bar = doc.querySelector("ytlr-progress-bar");
  if (!bar) return null;
  if (typeof bar.getBoundingClientRect === "function") {
    try {
      var rect = bar.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return null;
      if (win && typeof win.getComputedStyle === "function") {
        var cs = win.getComputedStyle(bar);
        if (cs && (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0)) {
          return null;
        }
      }
      return { el: bar, rect: rect };
    } catch (e) {
      return null;
    }
  }
  return null;
}

export function hideChapterChannelHint(docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (doc && typeof doc.getElementById === "function") {
    var existing = doc.getElementById(CHAPTER_CH_HINT_ID);
    if (existing && existing.parentNode && typeof existing.parentNode.removeChild === "function") {
      existing.parentNode.removeChild(existing);
    }
  }
}

export function syncChapterChannelHint(opts) {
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
  if (!doc || typeof doc.createElement !== "function") return false;
  if (!isEnabled(o) || stripOpen || !isOnWatch(o)) {
    hideChapterChannelHint(doc);
    return false;
  }
  if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(doc)) {
    hideChapterChannelHint(doc);
    return false;
  }
  var vid = resolveActiveVideoId(o);
  var chapters = vid ? getChaptersForVideo(vid, o) : [];
  if (!chapters || chapters.length === 0) {
    hideChapterChannelHint(doc);
    return false;
  }
  var barInfo = isProgressBarVisible(doc, win);
  if (!barInfo) {
    hideChapterChannelHint(doc);
    return false;
  }
  var vpH = win && typeof win.innerHeight === "number" ? win.innerHeight : 0;
  var bottomPx = vpH > 0 && barInfo.rect.top > 0 && barInfo.rect.top < vpH
    ? Math.max(12, Math.round(vpH - barInfo.rect.top) + 10)
    : 132;
  var host = doc.body || doc.documentElement;
  if (!host || typeof host.appendChild !== "function") return false;

  var hint = typeof doc.getElementById === "function" ? doc.getElementById(CHAPTER_CH_HINT_ID) : null;
  if (!hint) {
    hint = doc.createElement("div");
    hint.id = CHAPTER_CH_HINT_ID;
    hint.className = "axo-chapter-ch-hint";
    if (typeof hint.setAttribute === "function") {
      hint.setAttribute("aria-hidden", "true");
    }
    applyStyles(hint, {
      position: "fixed",
      right: "48px",
      bottom: bottomPx + "px",
      zIndex: "999990",
      pointerEvents: "none",
      display: "inline-flex",
      alignItems: "center",
      padding: "5px 12px",
      borderRadius: "9999px",
      backgroundColor: "rgba(20, 20, 22, 0.82)",
      border: "1px solid rgba(255, 255, 255, 0.16)",
      color: "#ffffff",
      fontFamily: '"YouTube Sans", Roboto, Arial, sans-serif',
    });
    hint.appendChild(createKeycapBadge(doc, "CH-", "", false));
    hint.appendChild(createKeycapBadge(doc, "CH+", t("chapters.title", "Chapters"), false));
    host.appendChild(hint);
  } else if (hint.style) {
    hint.style.bottom = bottomPx + "px";
  }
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
  var curTime = video ? getCurrentTime({ video: video }) : NaN;
  if (!video || !isFinite(curTime)) return false;
  var vid = resolveActiveVideoId(o);
  if (!vid) return false;
  var chapters = getChaptersForVideo(vid, o);
  if (!chapters || chapters.length === 0) return false;

  if (vid !== lastPillVideoId) {
    lastPillVideoId = vid;
    lastPillChapterIdx = -1;
  }

  var curIdx = getCurrentChapterIndex(chapters, curTime);
  if (curIdx < 0) return false;
  var chapter = chapters[curIdx];
  var delta = Math.abs(curTime - chapter.startTime);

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
    if (focused) {
      var supportsSmooth =
        doc &&
        doc.documentElement &&
        doc.documentElement.style &&
        "scrollBehavior" in doc.documentElement.style;
      if (supportsSmooth && typeof card.scrollIntoView === "function") {
        try {
          card.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
        } catch (e) {}
      } else if (card.parentNode && typeof card.parentNode.scrollLeft === "number") {
        try {
          var parent = card.parentNode;
          var targetLeft =
            (card.offsetLeft || 0) -
            Math.max(0, ((parent.clientWidth || 0) - (card.offsetWidth || 0)) / 2);
          parent.scrollLeft = Math.max(0, targetLeft);
        } catch (e) {}
      }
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
  var player =
    typeof o.getCurrentPlayer === "function"
      ? o.getCurrentPlayer()
      : typeof getCurrentPlayer === "function"
        ? getCurrentPlayer()
        : null;
  if (video || (player && typeof player.seekTo === "function")) {
    seekTo(chapter.startTime, { video: video, player: player || undefined });
  }
  showChapterToast(chapter, { document: doc, showToast: o.showToast, index: idx, total: stripChapters.length });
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
  hideChapterChannelHint(doc);
  closeChapterStrip(doc);

  var video = typeof o.getCurrentVideo === "function" ? o.getCurrentVideo() : getCurrentVideo();
  var player =
    o.player !== undefined
      ? o.player
      : typeof o.getCurrentPlayer === "function"
        ? o.getCurrentPlayer()
        : typeof getCurrentPlayer === "function"
          ? getCurrentPlayer()
          : null;
  var sbFrameFn =
    typeof o.getStoryboardFrameAtTime === "function"
      ? o.getStoryboardFrameAtTime
      : typeof getStoryboardFrameAtTime === "function"
        ? getStoryboardFrameAtTime
        : null;

  var activeIdx = getCurrentChapterIndex(chapters, video ? getCurrentTime({ video: video }) : 0);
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
  var bottomOffset = "0";
  var progressBarEl =
    typeof doc.querySelector === "function" ? doc.querySelector("ytlr-progress-bar") : null;
  if (progressBarEl && typeof progressBarEl.getBoundingClientRect === "function") {
    try {
      var pbRect = progressBarEl.getBoundingClientRect();
      var vpH = win && typeof win.innerHeight === "number" ? win.innerHeight : 0;
      if (pbRect && pbRect.height > 0 && vpH > 0 && pbRect.top > 0 && pbRect.top < vpH) {
        var aboveBar = Math.max(0, Math.round(vpH - pbRect.top) + 12);
        if (aboveBar > 0 && aboveBar < vpH * 0.5) {
          bottomOffset = aboveBar + "px";
          if (typeof overlay.setAttribute === "function") {
            overlay.setAttribute("data-anchor", "ytlr-progress-bar");
          }
        }
      }
    } catch (e) {}
  }
  applyStyles(overlay, {
    position: "fixed",
    left: "0",
    right: "0",
    bottom: bottomOffset,
    zIndex: "999999",
    padding: "24px 40px 32px 40px",
    backgroundColor: "rgba(12, 12, 12, 0.92)",
    borderTop: "1px solid rgba(255, 255, 255, 0.14)",
    color: "#ffffff",
    fontFamily: '"YouTube Sans", Roboto, Arial, sans-serif',
  });

  var header = doc.createElement("div");
  header.className = "axo-chapter-strip-header";
  applyStyles(header, {
    display: "flex",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: "14px",
  });
  var headerTitle = doc.createElement("div");
  headerTitle.className = "axo-chapter-strip-title";
  headerTitle.textContent = t("chapters.title", "Chapters") + " (" + chapters.length + ")";
  applyStyles(headerTitle, {
    fontSize: "20px",
    fontWeight: "700",
  });
  header.appendChild(headerTitle);

  var chHints = doc.createElement("div");
  chHints.className = "axo-chapter-ch-hints";
  applyStyles(chHints, {
    display: "flex",
    flexDirection: "row",
    alignItems: "center",
  });
  chHints.appendChild(createKeycapBadge(doc, "CH-", "Prev", false));
  chHints.appendChild(createKeycapBadge(doc, "CH+", "Next", true));
  chHints.appendChild(createKeycapBadge(doc, "OK", "Jump", true));
  header.appendChild(chHints);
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
      var startSec = typeof ch.startTime === "number" ? ch.startTime : (typeof ch.startSec === "number" ? ch.startSec : 0);
      if (typeof card.setAttribute === "function") {
        card.setAttribute("data-chapter-index", String(idx));
        card.setAttribute("data-chapter-time", String(startSec));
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

      var thumbUrl = ch.thumbnailUrl || ch.thumbnail || "";
      if (thumbUrl) {
        var img = doc.createElement("img");
        img.src = thumbUrl;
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
      } else if (sbFrameFn) {
        var sbFrame = null;
        try {
          sbFrame = sbFrameFn(startSec, { player: player });
        } catch (e) {
          sbFrame = null;
        }
        if (sbFrame && sbFrame.url) {
          var sbThumb = doc.createElement("div");
          sbThumb.className = "axo-chapter-thumb axo-chapter-storyboard-thumb";
          if (typeof sbThumb.setAttribute === "function") {
            sbThumb.setAttribute("aria-label", ch.title || "");
            if (typeof sbFrame.levelIndex === "number") {
              sbThumb.setAttribute("data-storyboard-level", String(sbFrame.levelIndex));
            }
            if (typeof sbFrame.frameIndex === "number") {
              sbThumb.setAttribute("data-storyboard-frame", String(sbFrame.frameIndex));
            }
          }
          applyStyles(sbThumb, buildStoryboardSpriteStyles(sbFrame));
          card.appendChild(sbThumb);
        }
      }

      var timeEl = doc.createElement("div");
      timeEl.className = "axo-chapter-time";
      timeEl.textContent = formatChapterTime(startSec) + (idx === activeIdx ? " (Now)" : "");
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
    if (code === 37 || key === "ArrowLeft" || code === 428 || code === 34 || key === "ChannelDown" || key === "PageDown") {
      if (stripFocusedIdx > 0) {
        stripFocusedIdx -= 1;
        updateStripFocusVisuals(doc);
      }
      return { handled: true };
    }
    if (code === 39 || key === "ArrowRight" || code === 427 || code === 33 || key === "ChannelUp" || key === "PageUp") {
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
      return { handled: true, swallowKeyUp: true };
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

export { isOnWatch, isEnabled, showChapterToast, buildStoryboardSpriteStyles };
