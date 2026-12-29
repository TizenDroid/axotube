/**
 * Native Continue Watching Shelf for YouTube TV Home Feed.
 *
 * - Records watch progress for non-short videos (duration >= 90s, 5%..92% watched)
 *   into a bounded LRU list (max 20 entries) persisted in
 *   localStorage["axotube:continueWatching:v1"].
 * - Auto-removes videos once watched past 92% or explicitly removed/cleared.
 * - Injects a native YouTube TV `shelfRenderer` row (matching Recommendations /
 *   Recently Uploaded 1:1 with `tileRenderer` cards, native resume progress bar,
 *   D-pad navigation, `watchEndpoint.startTimeSeconds` resume, and native
 *   long-press Remove/Clear actions) into the Home `/youtubei/v1/browse`
 *   `sectionListRenderer.contents` when `enableContinueWatchingShelf` is true.
 *
 * Zero floating HTML overlays or custom fixed DOM bars.
 * Strictly ES5 / Chromium 47+ safe.
 */
import { configRead, nativeJSONParse, nativeJSONStringify } from "../config.js";
import { PlayerController, getCurrentPlayer } from "../shared/playerLifecycle.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import { ShelfRenderer } from "../ui/ytUI.js";

export var CONTINUE_WATCHING_STORAGE_KEY = "axotube:continueWatching:v1";
export var CONTINUE_WATCHING_SHELF_ID = "axotube-continue-watching-shelf";
export var CONTINUE_WATCHING_SHELF_TITLE = "Continue Watching";
export var MAX_CONTINUE_WATCHING_ENTRIES = 20;
export var MIN_DURATION_SEC = 90;
export var MIN_PROGRESS_RATIO = 0.05;
export var MAX_PROGRESS_RATIO = 0.92;
var RECORD_THROTTLE_MS = 15000;

var initialized = false;
var playerUnsubs = [];
var lastRecordAt = 0;
var unsubResponseHook = null;
var videoMetaCache = {};
var videoMetaOrder = [];
var MAX_VIDEO_META_CACHE = 40;
var cachedListStorage = null;
var cachedListRaw = null;
var cachedListVal = null;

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
  if (!rawStr || typeof rawStr !== "string") {
    cachedListStorage = storage;
    cachedListRaw = null;
    cachedListVal = [];
    return [];
  }
  if (storage === cachedListStorage && rawStr === cachedListRaw && cachedListVal) {
    return cachedListVal.slice();
  }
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
    cachedListStorage = storage;
    cachedListRaw = rawStr;
    cachedListVal = out;
    return out.slice();
  } catch (e) {
    return [];
  }
}

function persistList(list, storageOverride) {
  var storage = getStorage(storageOverride);
  var bounded = Array.isArray(list) ? list.slice(0, MAX_CONTINUE_WATCHING_ENTRIES) : [];
  var serialized = safeStringify(bounded);
  writeStorageItem(storage, CONTINUE_WATCHING_STORAGE_KEY, serialized);
  cachedListStorage = storage;
  cachedListRaw = serialized;
  cachedListVal = bounded.slice();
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

function markNonEnumerableFlag(obj, key) {
  if (!obj || typeof obj !== "object") return;
  try {
    Object.defineProperty(obj, key, {
      value: true,
      configurable: true,
      enumerable: false,
    });
  } catch (e) {
    obj[key] = true;
  }
}

function extractShelfTitleText(shelf) {
  var sr = shelf && (shelf.shelfRenderer || shelf.clusterShelfRenderer || shelf.clusterShelfViewModel);
  if (!sr || typeof sr !== "object") return "";
  var title =
    (sr.headerRenderer && sr.headerRenderer.shelfHeaderRenderer && sr.headerRenderer.shelfHeaderRenderer.title) ||
    (sr.headerRenderer && sr.headerRenderer.tvHeaderRenderer && sr.headerRenderer.tvHeaderRenderer.title) ||
    (sr.shelfHeaderRenderer && sr.shelfHeaderRenderer.title) ||
    (sr.header && sr.header.shelfHeaderViewModel && sr.header.shelfHeaderViewModel.title) ||
    (sr.header && sr.header.title) ||
    sr.title;
  if (!title) return "";
  if (typeof title === "string") return title;
  if (typeof title.simpleText === "string") return title.simpleText;
  if (typeof title.content === "string") return title.content;
  if (Array.isArray(title.runs)) {
    var out = "";
    for (var i = 0; i < title.runs.length; i++) {
      if (title.runs[i] && typeof title.runs[i].text === "string") out += title.runs[i].text;
    }
    return out;
  }
  return "";
}

export function isHomeBrowseResponse(response, opts, winOverride) {
  if (opts && typeof opts.isHome === "boolean") return opts.isHome;
  var tvBrowse = response && response.contents && response.contents.tvBrowseRenderer;
  if (!tvBrowse) return false;

  var surfaceBrowseId =
    (tvBrowse.content &&
      tvBrowse.content.tvSurfaceContentRenderer &&
      tvBrowse.content.tvSurfaceContentRenderer.browseId) ||
    response.browseId ||
    "";
  if (typeof surfaceBrowseId === "string" && surfaceBrowseId) {
    return surfaceBrowseId === "FEwhat_to_watch" || surfaceBrowseId === "FEtopics";
  }

  var foundBrowseId = "";
  var params = response.responseContext && response.responseContext.serviceTrackingParams;
  if (Array.isArray(params)) {
    for (var i = 0; i < params.length; i++) {
      var list = params[i] && params[i].params;
      if (!Array.isArray(list)) continue;
      for (var j = 0; j < list.length; j++) {
        var entry = list[j];
        if (!entry) continue;
        var val = entry.value;
        if (val === "FEwhat_to_watch" || val === "FEtopics") return true;
        if (entry.key === "browse_id" && typeof val === "string" && val) {
          foundBrowseId = val;
        } else if (typeof val === "string" && val.indexOf("FE") === 0) {
          foundBrowseId = val;
        }
      }
    }
  }
  if (foundBrowseId) return false;

  var doc = getDoc(opts && opts.document);
  var bodyCls = doc && doc.body && typeof doc.body.className === "string" ? doc.body.className : "";
  if (bodyCls.indexOf("WEB_PAGE_TYPE_ACCOUNT_SELECTOR") !== -1 || bodyCls.indexOf("WEB_PAGE_TYPE_WATCH") !== -1) {
    return false;
  }

  var win = getWin(winOverride);
  var search = win && win.location && typeof win.location.search === "string" ? win.location.search : "";
  if (/(?:^|[?&])v=/.test(search)) return false;

  var hash = win && win.location && typeof win.location.hash === "string" ? win.location.hash : "";
  if (!hash || hash === "#" || hash === "#/" || hash === "#!/" || /^#\/(?:home|browse)$/i.test(hash)) {
    return true;
  }
  if (/[?&]c=(?:FEwhat_to_watch|FEtopics)(?:&|$)/i.test(hash)) return true;
  return false;
}

export function buildContinueWatchingTile(entry) {
  var clean = sanitizeEntry(entry);
  if (!clean) return null;

  var startSeconds = Math.floor(clean.currentTime);
  var percent = Math.max(1, Math.min(100, Math.round((clean.currentTime / clean.duration) * 100)));
  var progressText = formatTime(clean.currentTime) + " / " + formatTime(clean.duration);
  var subtitleText = clean.channel ? clean.channel + " \u2022 " + progressText : progressText;

  var tile = {
    tileRenderer: {
      contentId: clean.videoId,
      contentType: "TILE_CONTENT_TYPE_VIDEO",
      style: "TILE_STYLE_YTLR_DEFAULT",
      header: {
        tileHeaderRenderer: {
          thumbnail: {
            thumbnails: [
              {
                url: clean.thumbnail,
                width: 480,
                height: 360,
              },
            ],
          },
          thumbnailOverlays: [
            {
              thumbnailOverlayResumePlaybackRenderer: {
                percentDurationWatched: percent,
              },
            },
            {
              thumbnailOverlayTimeStatusRenderer: {
                text: {
                  simpleText: formatTime(clean.duration),
                },
                style: "DEFAULT",
              },
            },
          ],
          movingThumbnailDetails: null,
        },
      },
      metadata: {
        tileMetadataRenderer: {
          title: {
            simpleText: clean.title,
          },
          lines: [
            {
              lineRenderer: {
                items: [
                  {
                    lineItemRenderer: {
                      text: {
                        simpleText: subtitleText,
                      },
                    },
                  },
                ],
              },
            },
          ],
        },
      },
      onSelectCommand: {
        clickTrackingParams: null,
        watchEndpoint: {
          videoId: clean.videoId,
          startTimeSeconds: startSeconds,
        },
      },
      onLongPressCommand: {
        clickTrackingParams: null,
        showMenuCommand: {
          contentId: clean.videoId,
          thumbnail: {
            thumbnails: [{ url: clean.thumbnail }],
          },
          title: {
            simpleText: clean.title,
          },
          subtitle: {
            simpleText: clean.channel || progressText,
          },
          menu: {
            menuRenderer: {
              items: [
                {
                  menuNavigationItemRenderer: {
                    text: { runs: [{ text: "Resume (" + formatTime(clean.currentTime) + ")" }] },
                    navigationEndpoint: {
                      clickTrackingParams: null,
                      watchEndpoint: {
                        videoId: clean.videoId,
                        startTimeSeconds: startSeconds,
                      },
                    },
                    trackingParams: null,
                  },
                },
                {
                  menuNavigationItemRenderer: {
                    text: { runs: [{ text: "Play from beginning" }] },
                    navigationEndpoint: {
                      clickTrackingParams: null,
                      watchEndpoint: {
                        videoId: clean.videoId,
                        startTimeSeconds: 0,
                      },
                    },
                    trackingParams: null,
                  },
                },
                {
                  menuServiceItemRenderer: {
                    text: { runs: [{ text: "Remove from Continue Watching" }] },
                    serviceEndpoint: {
                      clickTrackingParams: null,
                      signalAction: {
                        customAction: {
                          action: "REMOVE_CONTINUE_WATCHING",
                          parameters: clean.videoId,
                        },
                      },
                    },
                    trackingParams: null,
                  },
                },
                {
                  menuServiceItemRenderer: {
                    text: { runs: [{ text: "Clear Continue Watching" }] },
                    serviceEndpoint: {
                      clickTrackingParams: null,
                      signalAction: {
                        customAction: {
                          action: "CLEAR_CONTINUE_WATCHING",
                        },
                      },
                    },
                    trackingParams: null,
                  },
                },
              ],
              trackingParams: null,
              accessibility: {
                accessibilityData: {
                  label: "Video options",
                },
              },
            },
          },
        },
      },
    },
  };

  markNonEnumerableFlag(tile.tileRenderer, "__axoRewatchTile");
  markNonEnumerableFlag(tile.tileRenderer, "__axoContinueWatchingTile");
  return tile;
}

export function buildContinueWatchingShelf(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  var tiles = [];
  for (var i = 0; i < entries.length; i++) {
    var tile = buildContinueWatchingTile(entries[i]);
    if (tile) tiles.push(tile);
  }
  if (!tiles.length) return null;

  var shelf =
    typeof ShelfRenderer === "function"
      ? ShelfRenderer(CONTINUE_WATCHING_SHELF_TITLE, tiles, 0)
      : {
          shelfRenderer: {
            shelfHeaderRenderer: {
              title: { simpleText: CONTINUE_WATCHING_SHELF_TITLE },
            },
            tvhtml5ShelfRendererType: "TVHTML5_SHELF_RENDERER_TYPE_GRID",
            content: {
              horizontalListRenderer: {
                items: tiles,
                selectedIndex: 0,
                visibleItemCount: 3,
              },
            },
          },
        };
  if (shelf && shelf.shelfRenderer) {
    markNonEnumerableFlag(shelf.shelfRenderer, "__axoContinueWatchingShelf");
  }
  return shelf;
}

export function injectContinueWatchingShelf(shelves, response, opts) {
  if (!Array.isArray(shelves)) return false;
  var o = opts || {};
  if (!readBoolConfig("enableContinueWatchingShelf", true, o.configRead)) return false;
  if (!isHomeBrowseResponse(response, o, o.window)) return false;

  for (var i = 0; i < shelves.length; i++) {
    var s = shelves[i];
    if (s && s.shelfRenderer && s.shelfRenderer.__axoContinueWatchingShelf) return false;
    var existingTitle = extractShelfTitleText(s).trim().toLowerCase();
    if (existingTitle === "continue watching") return false;
  }

  var entries = getContinueWatchingList(o.storage);
  if (!entries.length) return false;

  var shelf = buildContinueWatchingShelf(entries);
  if (!shelf) return false;

  shelves.unshift(shelf);
  return true;
}

export function unmountContinueWatchingShelf(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc || typeof doc.getElementById !== "function") return;
  var existing = doc.getElementById(CONTINUE_WATCHING_SHELF_ID);
  if (existing && existing.parentNode && typeof existing.parentNode.removeChild === "function") {
    existing.parentNode.removeChild(existing);
  }
}

function handlePlaybackPayload(payload, force) {
  if (!payload || !payload.videoId) return;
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
  unmountContinueWatchingShelf();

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
      PlayerController.on("timeTick", function (payload) {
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
        var dur =
          payload && typeof payload.duration === "number" && isFinite(payload.duration) && payload.duration > 0
            ? payload.duration
            : payload && payload.video && typeof payload.video.duration === "number" && isFinite(payload.video.duration)
              ? payload.video.duration
              : 0;
        if (payload && payload.videoId && dur > 0) {
          handlePlaybackPayload(
            {
              videoId: payload.videoId,
              currentTime: dur,
              duration: dur,
            },
            true
          );
        }
      })
    );
  }
  if (PlayerController && typeof PlayerController.onWatchLeave === "function") {
    playerUnsubs.push(
      PlayerController.onWatchLeave(function (payload) {
        handlePlaybackPayload(payload, true);
      })
    );
  }
}

export function destroyContinueWatchingShelf() {
  initialized = false;
  lastRecordAt = 0;
  videoMetaCache = {};
  videoMetaOrder = [];
  cachedListStorage = null;
  cachedListRaw = null;
  cachedListVal = null;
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
  unmountContinueWatchingShelf();
}

export var init = initContinueWatchingShelf;
export var destroy = destroyContinueWatchingShelf;
