/**
 * Continue Watching Horizontal Shelf for YouTube TV Home Feed.
 *
 * - Records watch progress for non-short videos (duration >= 90s, 5%..92% watched)
 *   into a bounded LRU list (max 20 entries) persisted in
 *   localStorage["axotube:continueWatching:v1"].
 * - Auto-removes videos once watched past 92% or explicitly dismissed.
 * - Injects a D-pad navigable TV-style "Continue Watching" horizontal shelf at
 *   the top of the Home feed when `enableContinueWatchingShelf` is true.
 *
 * Strictly ES5 / Chromium 47+ safe.
 */
import { configRead, configChangeEmitter, nativeJSONParse, nativeJSONStringify } from "../config.js";
import { PlayerController, getCurrentPlayer } from "../shared/playerLifecycle.js";
import { subscribeRoute } from "../shared/eventBus.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import { tryDispatchNativeCommand } from "../shared/nativeCommand.js";
import { setStyle, removeStyle } from "../shared/styleManager.js";

export var CONTINUE_WATCHING_STORAGE_KEY = "axotube:continueWatching:v1";
export var CONTINUE_WATCHING_SHELF_ID = "axotube-continue-watching-shelf";
export var CONTINUE_WATCHING_STYLE_ID = "axotube-continue-watching-style";
export var MAX_CONTINUE_WATCHING_ENTRIES = 20;
export var MIN_DURATION_SEC = 90;
export var MIN_PROGRESS_RATIO = 0.05;
export var MAX_PROGRESS_RATIO = 0.92;
var RECORD_THROTTLE_MS = 5000;

var initialized = false;
var playerUnsubs = [];
var unsubRoute = null;
var configListener = null;
var lastRecordAt = 0;
var unsubResponseHook = null;
var shelfDismissed = false;
var videoMetaCache = {};
var videoMetaOrder = [];
var MAX_VIDEO_META_CACHE = 40;

function getWin(winOverride) {
  return winOverride !== undefined ? winOverride : (typeof window !== "undefined" ? window : null);
}

function getDoc(docOverride) {
  return docOverride !== undefined ? docOverride : (typeof document !== "undefined" ? document : null);
}

function getStorage(storageOverride) {
  if (storageOverride !== undefined) return storageOverride;
  var win = getWin();
  try {
    if (win && win.localStorage) return win.localStorage;
  } catch (e) {}
  return null;
}

function readBoolConfig(key, defaultVal, readFn) {
  var reader = typeof readFn === "function" ? readFn : configRead;
  try {
    var val = reader(key);
    if (val === undefined || val === null) return defaultVal;
    return !!val;
  } catch (e) {
    return defaultVal;
  }
}

function safeParse(str) {
  var parseFn = typeof nativeJSONParse === "function" ? nativeJSONParse : JSON.parse;
  return parseFn(str);
}

function safeStringify(obj) {
  var stringifyFn = typeof nativeJSONStringify === "function" ? nativeJSONStringify : JSON.stringify;
  return stringifyFn(obj);
}

function formatTime(sec) {
  var s = typeof sec === "number" && isFinite(sec) && sec >= 0 ? Math.floor(sec) : 0;
  var hrs = Math.floor(s / 3600);
  var mins = Math.floor((s % 3600) / 60);
  var secs = s % 60;
  var secStr = secs < 10 ? "0" + secs : String(secs);
  if (hrs > 0) {
    var minStr = mins < 10 ? "0" + mins : String(mins);
    return hrs + ":" + minStr + ":" + secStr;
  }
  return mins + ":" + secStr;
}

function readStorageItem(storage, key) {
  if (!storage) return null;
  try {
    if (typeof storage.getItem === "function") return storage.getItem(key);
    if (Object.prototype.hasOwnProperty.call(storage, key)) return storage[key];
  } catch (e) {}
  return null;
}

function writeStorageItem(storage, key, val) {
  if (!storage) return false;
  try {
    if (typeof storage.setItem === "function") {
      storage.setItem(key, val);
    } else {
      storage[key] = val;
    }
    return true;
  } catch (e) {
    return false;
  }
}

function sanitizeEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  var videoId = typeof raw.videoId === "string" ? raw.videoId.trim() : "";
  if (!videoId) return null;
  var duration = typeof raw.duration === "number" && isFinite(raw.duration) ? raw.duration : 0;
  var currentTime = typeof raw.currentTime === "number" && isFinite(raw.currentTime) ? raw.currentTime : 0;
  if (duration < MIN_DURATION_SEC || currentTime < 0) return null;
  return {
    videoId: videoId,
    title: typeof raw.title === "string" && raw.title ? raw.title : "Untitled Video",
    channel: typeof raw.channel === "string" ? raw.channel : "",
    thumbnail:
      typeof raw.thumbnail === "string" && raw.thumbnail
        ? raw.thumbnail
        : "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg",
    currentTime: Math.min(duration, Math.max(0, currentTime)),
    duration: duration,
    updatedAt: typeof raw.updatedAt === "number" && isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
  };
}

export function getContinueWatchingList(storageOverride) {
  var storage = getStorage(storageOverride);
  var rawStr = readStorageItem(storage, CONTINUE_WATCHING_STORAGE_KEY);
  if (!rawStr || typeof rawStr !== "string") return [];
  try {
    var parsed = safeParse(rawStr);
    if (!Array.isArray(parsed)) return [];
    var out = [];
    var seen = {};
    for (var i = 0; i < parsed.length; i++) {
      var clean = sanitizeEntry(parsed[i]);
      if (clean && !seen[clean.videoId]) {
        seen[clean.videoId] = true;
        out.push(clean);
      }
    }
    out.sort(function (a, b) {
      return b.updatedAt - a.updatedAt;
    });
    if (out.length > MAX_CONTINUE_WATCHING_ENTRIES) {
      out = out.slice(0, MAX_CONTINUE_WATCHING_ENTRIES);
    }
    return out;
  } catch (e) {
    return [];
  }
}

function persistList(list, storageOverride) {
  var storage = getStorage(storageOverride);
  var bounded = Array.isArray(list) ? list.slice(0, MAX_CONTINUE_WATCHING_ENTRIES) : [];
  writeStorageItem(storage, CONTINUE_WATCHING_STORAGE_KEY, safeStringify(bounded));
  return bounded;
}

export function recordWatchProgress(entry, storageOverride) {
  var list = getContinueWatchingList(storageOverride);
  if (!entry || typeof entry !== "object") {
    return { action: "ignored_invalid", list: list };
  }
  var videoId = typeof entry.videoId === "string" ? entry.videoId.trim() : "";
  var duration = typeof entry.duration === "number" && isFinite(entry.duration) ? entry.duration : 0;
  var currentTime = typeof entry.currentTime === "number" && isFinite(entry.currentTime) ? entry.currentTime : 0;

  if (!videoId || duration < MIN_DURATION_SEC || currentTime < 0) {
    return { action: "ignored_short_or_invalid", list: list };
  }

  var ratio = currentTime / duration;

  // Auto-remove once watched past 92%
  if (ratio >= MAX_PROGRESS_RATIO) {
    var filtered = [];
    var removed = false;
    for (var i = 0; i < list.length; i++) {
      if (list[i].videoId === videoId) {
        removed = true;
      } else {
        filtered.push(list[i]);
      }
    }
    if (removed) persistList(filtered, storageOverride);
    return { action: "removed_completed", list: filtered };
  }

  // Ignore if below 5%
  if (ratio < MIN_PROGRESS_RATIO) {
    return { action: "ignored_too_early", list: list };
  }

  var existing = null;
  for (var k = 0; k < list.length; k++) {
    if (list[k].videoId === videoId) {
      existing = list[k];
      break;
    }
  }
  var incomingTitle = typeof entry.title === "string" ? entry.title.trim() : "";
  var mergedTitle =
    incomingTitle && incomingTitle !== "Untitled Video"
      ? incomingTitle
      : (existing && existing.title && existing.title !== "Untitled Video" ? existing.title : incomingTitle);
  var incomingChannel = typeof entry.channel === "string" ? entry.channel.trim() : "";
  var mergedChannel = incomingChannel || (existing && existing.channel ? existing.channel : "");

  var normalized = sanitizeEntry({
    videoId: videoId,
    title: mergedTitle,
    channel: mergedChannel,
    thumbnail: entry.thumbnail,
    currentTime: currentTime,
    duration: duration,
    updatedAt: typeof entry.updatedAt === "number" && isFinite(entry.updatedAt) ? entry.updatedAt : Date.now(),
  });

  var next = [normalized];
  for (var j = 0; j < list.length; j++) {
    if (list[j].videoId !== videoId) {
      next.push(list[j]);
    }
  }
  if (next.length > MAX_CONTINUE_WATCHING_ENTRIES) {
    next = next.slice(0, MAX_CONTINUE_WATCHING_ENTRIES);
  }
  persistList(next, storageOverride);
  return { action: "recorded", entry: normalized, list: next };
}

export function removeContinueWatchingEntry(videoId, storageOverride) {
  var list = getContinueWatchingList(storageOverride);
  var next = [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].videoId !== videoId) next.push(list[i]);
  }
  return persistList(next, storageOverride);
}

export function clearContinueWatching(storageOverride) {
  return persistList([], storageOverride);
}

var SHELF_CSS = [
  "#axotube-continue-watching-shelf {",
  "  position: fixed;",
  "  left: 108px;",
  "  right: 48px;",
  "  bottom: 24px;",
  "  padding: 16px 24px 14px 24px;",
  "  background-color: rgba(15, 15, 15, 0.94);",
  "  border: 1px solid rgba(255, 255, 255, 0.14);",
  "  border-radius: 12px;",
  "  color: #f1f1f1;",
  "  font-family: Roboto, Arial, sans-serif;",
  "  z-index: 950;",
  "}",
  ".axo-cw-header {",
  "  display: block;",
  "  margin-bottom: 12px;",
  "  overflow: hidden;",
  "}",
  ".axo-cw-title {",
  "  float: left;",
  "  font-size: 22px;",
  "  font-weight: 700;",
  "  line-height: 32px;",
  "  color: #ffffff;",
  "}",
  ".axo-cw-clear-btn, .axo-cw-hide-btn {",
  "  float: right;",
  "  margin-left: 8px;",
  "  background-color: rgba(255, 255, 255, 0.12);",
  "  color: #ffffff;",
  "  border: 2px solid transparent;",
  "  border-radius: 6px;",
  "  padding: 4px 14px;",
  "  font-size: 14px;",
  "  cursor: pointer;",
  "}",
  ".axo-cw-clear-btn:focus, .axo-cw-hide-btn:focus {",
  "  background-color: #ffffff;",
  "  color: #0f0f0f;",
  "  border-color: #3ea6ff;",
  "  outline: none;",
  "}",
  ".axo-cw-row {",
  "  display: block;",
  "  overflow-x: auto;",
  "  white-space: nowrap;",
  "  padding-bottom: 6px;",
  "}",
  ".axo-cw-card {",
  "  display: inline-block;",
  "  vertical-align: top;",
  "  width: 260px;",
  "  margin-right: 16px;",
  "  background-color: rgba(255, 255, 255, 0.06);",
  "  border: 2px solid transparent;",
  "  border-radius: 8px;",
  "  overflow: hidden;",
  "  white-space: normal;",
  "  cursor: pointer;",
  "}",
  ".axo-cw-card:last-child {",
  "  margin-right: 0;",
  "}",
  ".axo-cw-card:focus {",
  "  border-color: #ffffff;",
  "  background-color: rgba(255, 255, 255, 0.14);",
  "  outline: none;",
  "}",
  ".axo-cw-thumb-wrap {",
  "  position: relative;",
  "  width: 260px;",
  "  height: 146px;",
  "  background-color: #181818;",
  "}",
  ".axo-cw-thumb {",
  "  display: block;",
  "  width: 100%;",
  "  height: 100%;",
  "  object-fit: cover;",
  "}",
  ".axo-cw-progress-track {",
  "  position: absolute;",
  "  left: 0;",
  "  right: 0;",
  "  bottom: 0;",
  "  height: 4px;",
  "  background-color: rgba(255, 255, 255, 0.28);",
  "}",
  ".axo-cw-progress-fill {",
  "  position: absolute;",
  "  left: 0;",
  "  top: 0;",
  "  bottom: 0;",
  "  background-color: #ff0000;",
  "}",
  ".axo-cw-time-badge {",
  "  position: absolute;",
  "  right: 6px;",
  "  bottom: 8px;",
  "  padding: 2px 6px;",
  "  border-radius: 4px;",
  "  background-color: rgba(0, 0, 0, 0.82);",
  "  color: #ffffff;",
  "  font-size: 12px;",
  "}",
  ".axo-cw-meta {",
  "  padding: 10px 10px 8px 10px;",
  "}",
  ".axo-cw-card-title {",
  "  font-size: 15px;",
  "  font-weight: 500;",
  "  line-height: 20px;",
  "  color: #ffffff;",
  "  overflow: hidden;",
  "  text-overflow: ellipsis;",
  "  white-space: nowrap;",
  "  margin-bottom: 4px;",
  "}",
  ".axo-cw-card-channel {",
  "  font-size: 13px;",
  "  color: #aaaaaa;",
  "  overflow: hidden;",
  "  text-overflow: ellipsis;",
  "  white-space: nowrap;",
  "}",
  ".axo-cw-remove-btn {",
  "  margin-top: 6px;",
  "  background-color: rgba(255, 255, 255, 0.1);",
  "  color: #cccccc;",
  "  border: 1px solid transparent;",
  "  border-radius: 4px;",
  "  padding: 2px 8px;",
  "  font-size: 12px;",
  "}",
].join("\n");

export function buildContinueWatchingShelfElement(entries, docOverride, handlers) {
  var doc = getDoc(docOverride);
  var h = handlers || {};
  if (!doc || typeof doc.createElement !== "function" || !Array.isArray(entries) || entries.length === 0) {
    return null;
  }

  var shelf = doc.createElement("section");
  shelf.id = CONTINUE_WATCHING_SHELF_ID;
  shelf.className = "axo-cw-shelf";
  if (typeof shelf.setAttribute === "function") {
    shelf.setAttribute("role", "region");
    shelf.setAttribute("aria-label", "Continue Watching");
  }

  var header = doc.createElement("div");
  header.className = "axo-cw-header";

  var titleEl = doc.createElement("div");
  titleEl.className = "axo-cw-title";
  titleEl.textContent = "Continue Watching";
  header.appendChild(titleEl);

  var clearBtn = doc.createElement("button");
  clearBtn.className = "axo-cw-clear-btn";
  clearBtn.textContent = "Clear";
  if (typeof clearBtn.setAttribute === "function") {
    clearBtn.setAttribute("type", "button");
    clearBtn.setAttribute("data-action", "clear-all");
    clearBtn.setAttribute("tabindex", "0");
  }
  if (typeof clearBtn.addEventListener === "function") {
    clearBtn.addEventListener("click", function () {
      if (typeof h.onClear === "function") h.onClear();
    });
  }
  header.appendChild(clearBtn);

  if (typeof h.onHide === "function") {
    var hideBtn = doc.createElement("button");
    hideBtn.className = "axo-cw-hide-btn";
    hideBtn.textContent = "Hide";
    if (typeof hideBtn.setAttribute === "function") {
      hideBtn.setAttribute("type", "button");
      hideBtn.setAttribute("data-action", "hide");
      hideBtn.setAttribute("tabindex", "0");
    }
    if (typeof hideBtn.addEventListener === "function") {
      hideBtn.addEventListener("click", function () {
        h.onHide();
      });
    }
    header.appendChild(hideBtn);
  }
  shelf.appendChild(header);

  var row = doc.createElement("div");
  row.className = "axo-cw-row";

  var cardEls = [];
  for (var i = 0; i < entries.length; i++) {
    (function (entry, idx) {
      var card = doc.createElement("div");
      card.className = "axo-cw-card";
      if (typeof card.setAttribute === "function") {
        card.setAttribute("tabindex", "0");
        card.setAttribute("role", "button");
        card.setAttribute("data-video-id", entry.videoId);
        card.setAttribute("data-resume-time", String(Math.floor(entry.currentTime)));
      }

      var thumbWrap = doc.createElement("div");
      thumbWrap.className = "axo-cw-thumb-wrap";

      var img = doc.createElement("img");
      img.className = "axo-cw-thumb";
      img.src = entry.thumbnail;
      img.alt = entry.title;
      thumbWrap.appendChild(img);

      var pct = Math.max(0, Math.min(100, Math.round((entry.currentTime / entry.duration) * 100)));
      var track = doc.createElement("div");
      track.className = "axo-cw-progress-track";
      var fill = doc.createElement("div");
      fill.className = "axo-cw-progress-fill";
      if (fill.style) fill.style.width = pct + "%";
      if (typeof fill.setAttribute === "function") fill.setAttribute("data-progress-pct", String(pct));
      track.appendChild(fill);
      thumbWrap.appendChild(track);

      var badge = doc.createElement("span");
      badge.className = "axo-cw-time-badge";
      badge.textContent = formatTime(entry.currentTime) + " / " + formatTime(entry.duration);
      thumbWrap.appendChild(badge);
      card.appendChild(thumbWrap);

      var meta = doc.createElement("div");
      meta.className = "axo-cw-meta";

      var cardTitle = doc.createElement("div");
      cardTitle.className = "axo-cw-card-title";
      cardTitle.textContent = entry.title;
      meta.appendChild(cardTitle);

      if (entry.channel) {
        var chEl = doc.createElement("div");
        chEl.className = "axo-cw-card-channel";
        chEl.textContent = entry.channel;
        meta.appendChild(chEl);
      }

      var removeBtn = doc.createElement("button");
      removeBtn.className = "axo-cw-remove-btn";
      removeBtn.textContent = "Remove";
      if (typeof removeBtn.setAttribute === "function") {
        removeBtn.setAttribute("type", "button");
        removeBtn.setAttribute("data-action", "remove");
        removeBtn.setAttribute("data-video-id", entry.videoId);
      }
      if (typeof removeBtn.addEventListener === "function") {
        removeBtn.addEventListener("click", function (ev) {
          if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
          if (typeof h.onRemove === "function") h.onRemove(entry.videoId);
        });
      }
      meta.appendChild(removeBtn);
      card.appendChild(meta);

      if (typeof card.addEventListener === "function") {
        card.addEventListener("click", function () {
          if (typeof h.onResume === "function") h.onResume(entry);
        });
        card.addEventListener("keydown", function (ev) {
          var code = ev ? (ev.keyCode || ev.which || 0) : 0;
          var key = ev && ev.key ? ev.key : "";
          if (code === 13 || key === "Enter") {
            if (typeof ev.preventDefault === "function") ev.preventDefault();
            if (typeof h.onResume === "function") h.onResume(entry);
          } else if (code === 37 || key === "ArrowLeft") {
            if (idx > 0 && cardEls[idx - 1] && typeof cardEls[idx - 1].focus === "function") {
              cardEls[idx - 1].focus();
            }
          } else if (code === 39 || key === "ArrowRight") {
            if (idx < cardEls.length - 1 && cardEls[idx + 1] && typeof cardEls[idx + 1].focus === "function") {
              cardEls[idx + 1].focus();
            }
          } else if (code === 46 || key === "Delete") {
            if (typeof h.onRemove === "function") h.onRemove(entry.videoId);
          }
        });
      }

      cardEls.push(card);
      row.appendChild(card);
    })(entries[i], i);
  }

  shelf.appendChild(row);
  return shelf;
}

export function isHomeRoute(winOverride, docOverride) {
  var win = getWin(winOverride);
  var doc = getDoc(docOverride);
  if (!win || !win.location) return false;
  var search = String(win.location.search || "").toLowerCase();
  if (/(?:^|[?&])v=/.test(search)) return false;
  if (doc && doc.body && typeof doc.body.className === "string") {
    if (doc.body.className.indexOf("WEB_PAGE_TYPE_WATCH") !== -1 || doc.body.className.indexOf("WEB_PAGE_TYPE_ACCOUNT_SELECTOR") !== -1) return false;
  }
  if (doc && typeof doc.querySelector === "function") {
    if (
      doc.querySelector(
        "ytlr-who-is-watching-renderer, ytlr-account-picker-renderer, ytlr-profile-picker-renderer, ytlr-account-selector, ytlr-carousel-account"
      )
    ) {
      return false;
    }
  }
  var hash = String(win.location.hash || "").toLowerCase();
  if (!hash || hash === "#" || hash === "#/" || hash === "#/home") {
    return true;
  }
  if (hash.indexOf("#/browse") === 0) {
    if (hash.indexOf("c=") === -1 || hash.indexOf("c=fewhat_to_watch") !== -1) {
      return true;
    }
    return false;
  }
  return false;
}

export function unmountContinueWatchingShelf(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc) return false;
  removeStyle(CONTINUE_WATCHING_STYLE_ID, doc);
  if (typeof doc.getElementById !== "function") return false;
  var existing = doc.getElementById(CONTINUE_WATCHING_SHELF_ID);
  if (existing && existing.parentNode && typeof existing.parentNode.removeChild === "function") {
    existing.parentNode.removeChild(existing);
    return true;
  }
  return false;
}

export function mountContinueWatchingShelf(docOverride, winOverride, storageOverride, readCfg) {
  var doc = getDoc(docOverride);
  var win = getWin(winOverride);

  if (
    !doc ||
    shelfDismissed ||
    !readBoolConfig("enableContinueWatchingShelf", true, readCfg) ||
    !isHomeRoute(win, doc)
  ) {
    unmountContinueWatchingShelf(doc);
    return null;
  }

  var container =
    typeof doc.querySelector === "function"
      ? doc.querySelector("ytlr-browse-renderer") || doc.querySelector("ytlr-tv-browse-renderer")
      : null;
  if (!container) {
    unmountContinueWatchingShelf(doc);
    return null;
  }

  var entries = getContinueWatchingList(storageOverride);
  if (entries.length === 0) {
    unmountContinueWatchingShelf(doc);
    return null;
  }

  unmountContinueWatchingShelf(doc);
  setStyle(CONTINUE_WATCHING_STYLE_ID, SHELF_CSS, doc);

  var shelf = buildContinueWatchingShelfElement(entries, doc, {
    onResume: function (entry) {
      var startSec = Math.floor(entry.currentTime);
      var dispatched = false;
      if (typeof tryDispatchNativeCommand === "function") {
        try {
          dispatched = !!tryDispatchNativeCommand({
            watchEndpoint: {
              videoId: entry.videoId,
              startTimeSeconds: startSec,
            },
          });
        } catch (e) {
          dispatched = false;
        }
      }
      if (!dispatched && win && win.location) {
        win.location.hash = "#/watch?v=" + encodeURIComponent(entry.videoId) + "&t=" + startSec + "s";
      }
    },
    onRemove: function (videoId) {
      removeContinueWatchingEntry(videoId, storageOverride);
      mountContinueWatchingShelf(doc, win, storageOverride, readCfg);
    },
    onClear: function () {
      clearContinueWatching(storageOverride);
      unmountContinueWatchingShelf(doc);
    },
    onHide: function () {
      shelfDismissed = true;
      unmountContinueWatchingShelf(doc);
    },
  });

  if (!shelf) return null;

  if (container.firstChild && typeof container.insertBefore === "function") {
    container.insertBefore(shelf, container.firstChild);
  } else if (typeof container.appendChild === "function") {
    container.appendChild(shelf);
  }
  return shelf;
}

export function cacheVideoMetadata(videoId, title, channel) {
  if (!videoId || typeof videoId !== "string") return;
  var t = typeof title === "string" ? title.trim() : "";
  var ch = typeof channel === "string" ? channel.trim() : "";
  if (!t && !ch) return;
  var prev = videoMetaCache[videoId] || {};
  videoMetaCache[videoId] = {
    title: t || prev.title || "",
    channel: ch || prev.channel || "",
  };
  var idx = videoMetaOrder.indexOf(videoId);
  if (idx !== -1) videoMetaOrder.splice(idx, 1);
  videoMetaOrder.push(videoId);
  while (videoMetaOrder.length > MAX_VIDEO_META_CACHE) {
    var evicted = videoMetaOrder.shift();
    delete videoMetaCache[evicted];
  }
}

export function readCurrentWatchMetadata(docOverride, videoId) {
  var doc = getDoc(docOverride);
  var title = "";
  var channel = "";

  if (videoId && videoMetaCache[videoId]) {
    if (videoMetaCache[videoId].title) title = videoMetaCache[videoId].title;
    if (videoMetaCache[videoId].channel) channel = videoMetaCache[videoId].channel;
  }

  if ((!title || !channel) && typeof getCurrentPlayer === "function") {
    try {
      var player = getCurrentPlayer();
      if (player && typeof player.getVideoData === "function") {
        var vd = player.getVideoData();
        if (vd && (!videoId || !vd.video_id || vd.video_id === videoId)) {
          if (!title && typeof vd.title === "string" && vd.title.trim()) {
            title = vd.title.trim();
          }
          if (!channel && typeof vd.author === "string" && vd.author.trim()) {
            channel = vd.author.trim();
          }
        }
      }
    } catch (e) {}
  }

  if ((!title || !channel) && doc && typeof doc.querySelector === "function") {
    if (!title) {
      var titleEl = doc.querySelector(
        "ytlr-watch-metadata > yt-formatted-string, ytlr-watch-metadata yt-formatted-string, ytlr-watch-metadata yt-core-attributed-string, ytlr-video-title-tray yt-formatted-string, yt-formatted-string.XGffTd.WVWtef, ytlr-video-title, .ytlr-video-title, h1"
      );
      if (titleEl && titleEl.textContent) title = String(titleEl.textContent).trim();
    }
    if (!channel) {
      var chEl = doc.querySelector(
        "ytlr-watch-metadata ytlr-video-metadata-line yt-formatted-string, yt-formatted-string.XGffTd.y98TDb, ytlr-video-owner-renderer, .ytlr-channel-name"
      );
      if (chEl && chEl.textContent) channel = String(chEl.textContent).trim();
    }
  }

  return { title: title, channel: channel };
}

function handlePlaybackPayload(payload, force) {
  if (!payload || !payload.videoId) return;
  shelfDismissed = false;
  var now = Date.now();
  if (!force && now - lastRecordAt < RECORD_THROTTLE_MS) return;
  lastRecordAt = now;
  var meta = readCurrentWatchMetadata(undefined, payload.videoId);
  recordWatchProgress({
    videoId: payload.videoId,
    title: payload.title || meta.title,
    channel: payload.channel || meta.channel,
    thumbnail: payload.thumbnail || ("https://i.ytimg.com/vi/" + payload.videoId + "/hqdefault.jpg"),
    currentTime: payload.currentTime,
    duration: payload.duration,
    updatedAt: now,
  });
}

export function initContinueWatchingShelf() {
  if (initialized) return;
  initialized = true;
  shelfDismissed = false;

  if (typeof registerResponseHook === "function") {
    try {
      unsubResponseHook = registerResponseHook(
        function (data) {
          if (data && data.videoDetails && data.videoDetails.videoId) {
            cacheVideoMetadata(
              data.videoDetails.videoId,
              data.videoDetails.title,
              data.videoDetails.author
            );
          }
          return data;
        },
        { name: "continueWatchingMeta", priority: 25 }
      );
    } catch (e) {}
  }

  if (PlayerController && typeof PlayerController.on === "function") {
    playerUnsubs.push(
      PlayerController.on("timeupdate", function (payload) {
        handlePlaybackPayload(payload, false);
      })
    );
    playerUnsubs.push(
      PlayerController.on("pause", function (payload) {
        handlePlaybackPayload(payload, true);
      })
    );
    playerUnsubs.push(
      PlayerController.on("ended", function (payload) {
        if (payload && payload.videoId && payload.duration) {
          handlePlaybackPayload(
            {
              videoId: payload.videoId,
              currentTime: payload.duration,
              duration: payload.duration,
            },
            true
          );
        }
      })
    );
    playerUnsubs.push(
      PlayerController.on("watchLeave", function (payload) {
        handlePlaybackPayload(payload, true);
      })
    );
  }

  if (typeof subscribeRoute === "function") {
    unsubRoute = subscribeRoute(function () {
      mountContinueWatchingShelf();
    });
  }

  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configListener = function (event) {
      var key = event && event.detail ? event.detail.key : "";
      if (key === "enableContinueWatchingShelf") {
        shelfDismissed = false;
        mountContinueWatchingShelf();
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }

  mountContinueWatchingShelf();
}

export function destroyContinueWatchingShelf() {
  initialized = false;
  lastRecordAt = 0;
  shelfDismissed = false;
  videoMetaCache = {};
  videoMetaOrder = [];
  if (typeof unsubResponseHook === "function") {
    try {
      unsubResponseHook();
    } catch (e) {}
    unsubResponseHook = null;
  }
  for (var i = 0; i < playerUnsubs.length; i++) {
    try {
      if (typeof playerUnsubs[i] === "function") playerUnsubs[i]();
    } catch (e) {}
  }
  playerUnsubs = [];
  if (typeof unsubRoute === "function") {
    try {
      unsubRoute();
    } catch (e) {}
    unsubRoute = null;
  }
  if (configListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }
  unmountContinueWatchingShelf();
}

export var init = initContinueWatchingShelf;
export var destroy = destroyContinueWatchingShelf;
