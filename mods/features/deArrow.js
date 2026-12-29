// DeArrow - community-approved video titles & thumbnails.
//
// Registered on the single-pass responsePipeline visitor for tileRenderer and lockupViewModel nodes.
// Browse fetches only run when titles or thumbnails are enabled and shouldAllowDeArrow()
// allows them (disabled in ultra performance mode). Peek fetches on-demand when invoked.
// When sponsor.ajay.app resolves asynchronously after JSON.parse has returned,
// live rendered tile DOM nodes are retroactively patched via patchLiveDomForVideo
// and domBus (no raw MutationObserver).
import { configRead, configChangeEmitter } from "../config.js";
import { getDeviceBudget } from "../core/deviceBudget.js";
import { fetchWithTimeout } from "../shared/fetch.js";
import { debugLog } from "../shared/debugLog.js";
import { requestJsonWithRetry } from "../shared/apiClient.js";
import { createBoundedCache } from "../shared/boundedCache.js";
import { registerNodeVisitor } from "../shared/responsePipeline.js";
import { subscribeDom } from "../shared/domBus.js";
import { isNavBusy, getNavBusyRemainingMs } from "../shared/keyDispatcher.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { shouldAllowDeArrow } from "../shared/performanceMode.js";
import { queryAll, findTileTitleElement } from "../shared/ytSelectors.js";
import {
  unwrapCard,
  getLockupVideoId,
  getLockupTitle,
  setLockupTitle,
  getLockupThumbnails,
} from "../shared/lockupHelper.js";

export var MAX_DEARROW_CACHE_ENTRIES = 256;

function getDeArrowCacheLimit() {
  if (typeof getDeviceBudget === "function") {
    try {
      var budget = getDeviceBudget();
      if (budget && typeof budget.deArrowCacheMax === "number" && budget.deArrowCacheMax > 0) {
        return budget.deArrowCacheMax;
      }
    } catch (e) {}
  }
  return MAX_DEARROW_CACHE_ENTRIES;
}

function getDeArrowConcurrencyLimit() {
  if (typeof getDeviceBudget === "function") {
    try {
      var budget = getDeviceBudget();
      if (budget && typeof budget.deArrowConcurrency === "number" && budget.deArrowConcurrency > 0) {
        return budget.deArrowConcurrency;
      }
    } catch (e) {}
  }
  return 4;
}

function createBudgetedCache(getLimit) {
  if (typeof Map === "function") {
    var map = new Map();
    return {
      get: function (key) { return map.get(key); },
      has: function (key) { return map.has(key); },
      set: function (key, value) {
        var max = getLimit();
        map.set(key, value);
        while (map.size > max) {
          map.delete(map.keys().next().value);
        }
        return value;
      },
      delete: function (key) { return map.delete(key); },
      clear: function () { map.clear(); },
      size: function () { return map.size; },
    };
  }
  return createBoundedCache(getLimit());
}

var deArrowCache = createBudgetedCache(getDeArrowCacheLimit);
var deArrowNotFoundCache = createBoundedCache(1024);
var DEARROW_NOT_FOUND_TTL_MS = 30 * 60 * 1000;
var originalByVideoId = createBudgetedCache(getDeArrowCacheLimit);
var activeDeArrowFetches = 0;
var deArrowFetchQueue = [];
var deArrowNavRetryTimer = null;
var deArrowDrainRetryTimer = null;

var THUMB_ID_RE = /\/vi(?:_webp)?\/([a-zA-Z0-9_-]{11})\//;
var DEARROW_VID_RE = /[?&]videoID=([a-zA-Z0-9_-]{11})(?:&|$)/;
var PENDING_DOM_TTL_MS = 5000;

var pendingDomPatches = {};
var domBusUnsub = null;
var configListenerBound = false;

function canRunDeArrow() {
  if (typeof shouldAllowDeArrow === "function") {
    return !!shouldAllowDeArrow();
  }
  return true;
}

function setNodeData(el, datasetKey, attrName, value) {
  if (!el) return;
  if (el.dataset) {
    el.dataset[datasetKey] = value;
  }
  if (typeof el.setAttribute === "function") {
    el.setAttribute(attrName, value);
  }
}

function getNodeData(el, datasetKey, attrName) {
  if (!el) return null;
  if (el.dataset && typeof el.dataset[datasetKey] === "string") {
    return el.dataset[datasetKey];
  }
  if (typeof el.getAttribute === "function") {
    return el.getAttribute(attrName);
  }
  return null;
}

function removeNodeData(el, datasetKey, attrName) {
  if (!el) return;
  if (el.dataset && Object.prototype.hasOwnProperty.call(el.dataset, datasetKey)) {
    delete el.dataset[datasetKey];
  }
  if (typeof el.removeAttribute === "function") {
    el.removeAttribute(attrName);
  } else if (typeof el.setAttribute === "function") {
    el.setAttribute(attrName, "");
  }
}

function selectBestDeArrowEntry(entries, isValid) {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  var best = null;
  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    if (!entry || typeof entry !== "object") continue;
    if (entry.original === true) continue;
    if (typeof entry.votes === "number" && entry.votes < 0) continue;
    if (isValid && !isValid(entry)) continue;
    if (!best) {
      best = entry;
      continue;
    }
    var entryLocked = entry.locked === true;
    var bestLocked = best.locked === true;
    if (entryLocked && !bestLocked) {
      best = entry;
    } else if (entryLocked === bestLocked) {
      var entryVotes = typeof entry.votes === "number" ? entry.votes : 0;
      var bestVotes = typeof best.votes === "number" ? best.votes : 0;
      if (entryVotes > bestVotes) best = entry;
    }
  }
  return best;
}

export function deArrowTitleFor(data) {
  if (!data || !Array.isArray(data.titles) || data.titles.length === 0) return null;
  var best = selectBestDeArrowEntry(data.titles, function (entry) {
    return typeof entry.title === "string" && entry.title.length > 0;
  });
  if (!best) return null;
  var cleaned = best.title.replace(/>/g, "");
  return cleaned.length > 0 ? cleaned : null;
}

// Returns the thumbnail array DeArrow would show, or null.
export function deArrowThumbnailsFor(videoId, data) {
  if (!data || !Array.isArray(data.thumbnails) || data.thumbnails.length === 0) return null;
  var best = selectBestDeArrowEntry(data.thumbnails, function (entry) {
    return (
      entry.timestamp !== undefined &&
      entry.timestamp !== null &&
      isFinite(Number(entry.timestamp))
    );
  });
  if (!best) return null;
  return [
    {
      url: "https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=" + encodeURIComponent(videoId) + "&time=" + best.timestamp,
      width: 1280,
      height: 720,
    },
  ];
}

// The DeArrow data for a video, once it has been fetched. Null before that.
export function getDeArrowData(videoId) {
  var entry = deArrowCache.get(videoId);
  return entry && entry.data ? entry.data : null;
}

// The original title and thumbnails as YouTube sent them, recorded before DeArrow changed them.
export function getOriginalTile(videoId) {
  return originalByVideoId.get(videoId) || null;
}

function extractVideoIdFromUrl(str) {
  if (typeof str !== "string" || !str) return null;
  var m = THUMB_ID_RE.exec(str);
  if (m && m[1]) return m[1];
  var dm = DEARROW_VID_RE.exec(str);
  if (dm && dm[1]) return dm[1];
  return null;
}

function extractVideoIdFromTileElement(tile) {
  if (!tile) return null;
  if (typeof tile.getAttribute === "function") {
    var attrKeys = ["content-id", "data-content-id", "video-id", "data-video-id"];
    for (var i = 0; i < attrKeys.length; i++) {
      var val = tile.getAttribute(attrKeys[i]);
      if (val && typeof val === "string") return val;
    }
  }
  if (typeof tile.querySelector === "function") {
    try {
      var thumbDetails = tile.querySelector("ytlr-thumbnail-details");
      if (thumbDetails) {
        if (thumbDetails.style && thumbDetails.style.backgroundImage) {
          var bgId = extractVideoIdFromUrl(thumbDetails.style.backgroundImage);
          if (bgId) return bgId;
        }
        if (typeof thumbDetails.getAttribute === "function") {
          var styleAttr = thumbDetails.getAttribute("style");
          var attrId = extractVideoIdFromUrl(styleAttr);
          if (attrId) return attrId;
        }
        var thumbImg = typeof thumbDetails.querySelector === "function" ? thumbDetails.querySelector("img") : null;
        if (thumbImg) {
          var tSrc = thumbImg.src || (typeof thumbImg.getAttribute === "function" ? thumbImg.getAttribute("src") : "");
          var tId = extractVideoIdFromUrl(tSrc);
          if (tId) return tId;
        }
      }
      var img = tile.querySelector("img");
      if (img) {
        var src = img.src || (typeof img.getAttribute === "function" ? img.getAttribute("src") : "");
        var imgId = extractVideoIdFromUrl(src);
        if (imgId) return imgId;
      }
    } catch (e) {}
  }
  return null;
}

function patchSingleTileElement(tile, newTitle, newThumbUrl) {
  var touched = false;
  if (newTitle) {
    var titleEl = findTileTitleElement(tile);
    if (titleEl && titleEl.textContent !== newTitle) {
      if (getNodeData(titleEl, "axoOrigTitle", "data-axo-orig-title") === null) {
        var origTitleText = typeof titleEl.textContent === "string" ? titleEl.textContent : "";
        setNodeData(titleEl, "axoOrigTitle", "data-axo-orig-title", origTitleText);
      }
      titleEl.textContent = newTitle;
      touched = true;
    }
    if (titleEl && typeof titleEl.setAttribute === "function") {
      titleEl.setAttribute("data-axo-dearrow-title", "1");
    }
  }

  if (newThumbUrl && typeof tile.querySelector === "function") {
    var thumbDetails = null;
    try {
      thumbDetails = tile.querySelector("ytlr-thumbnail-details");
    } catch (e) {}
    var img = null;
    try {
      img = (thumbDetails && typeof thumbDetails.querySelector === "function" ? thumbDetails.querySelector("img") : null) ||
        tile.querySelector("img");
    } catch (e) {}
    if (img) {
      if (img.src !== newThumbUrl) {
        if (getNodeData(img, "axoOrigThumbSrc", "data-axo-orig-thumb-src") === null) {
          var origSrc = img.src || (typeof img.getAttribute === "function" ? img.getAttribute("src") : "") || "";
          setNodeData(img, "axoOrigThumbSrc", "data-axo-orig-thumb-src", origSrc);
        }
        img.src = newThumbUrl;
        touched = true;
      }
      if (typeof img.setAttribute === "function") {
        img.setAttribute("src", newThumbUrl);
      }
    }
    if (thumbDetails && thumbDetails.style) {
      var nextBg = 'url("' + newThumbUrl + '")';
      if (!img || thumbDetails.style.backgroundImage) {
        if (thumbDetails.style.backgroundImage !== nextBg) {
          if (getNodeData(thumbDetails, "axoOrigThumbBg", "data-axo-orig-thumb-bg") === null) {
            var origBg = typeof thumbDetails.style.backgroundImage === "string" ? thumbDetails.style.backgroundImage : "";
            setNodeData(thumbDetails, "axoOrigThumbBg", "data-axo-orig-thumb-bg", origBg);
          }
          thumbDetails.style.backgroundImage = nextBg;
          touched = true;
        }
      }
    }
    if (thumbDetails && typeof thumbDetails.setAttribute === "function") {
      thumbDetails.setAttribute("data-axo-dearrow-thumb", "1");
    }
  }

  return touched;
}

export function patchLiveDomForVideo(videoId, data, titlesEnabled, thumbnailsEnabled, docOverride) {
  if (!videoId || !data) return 0;
  if (!titlesEnabled && !thumbnailsEnabled) return 0;
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.querySelectorAll !== "function") return 0;

  var newTitle = titlesEnabled ? deArrowTitleFor(data) : null;
  var newThumbs = thumbnailsEnabled ? deArrowThumbnailsFor(videoId, data) : null;
  var newThumbUrl = newThumbs && newThumbs[0] ? newThumbs[0].url : null;
  if (!newTitle && !newThumbUrl) return 0;

  var tiles = queryAll("tile", doc);

  var patchedCount = 0;
  for (var i = 0; i < tiles.length; i++) {
    var tile = tiles[i];
    if (!tile) continue;
    var tileVid = extractVideoIdFromTileElement(tile);
    if (tileVid !== videoId) continue;

    if (patchSingleTileElement(tile, newTitle, newThumbUrl)) {
      patchedCount += 1;
    }
  }

  return patchedCount;
}

export function restoreLiveDomDeArrow(restoreTitles, restoreThumbnails, docOverride) {
  if (!restoreTitles && !restoreThumbnails) return 0;
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.querySelectorAll !== "function") return 0;

  var tiles = queryAll("tile", doc);

  var restoredCount = 0;
  for (var i = 0; i < tiles.length; i++) {
    var tile = tiles[i];
    if (!tile) continue;
    var tileVid = extractVideoIdFromTileElement(tile);
    var origRecord = tileVid ? originalByVideoId.get(tileVid) : null;
    var touched = false;

    if (restoreTitles) {
      var titleEl = findTileTitleElement(tile);
      if (titleEl) {
        var savedTitle = getNodeData(titleEl, "axoOrigTitle", "data-axo-orig-title");
        if (savedTitle !== null && savedTitle !== "") {
          if (titleEl.textContent !== savedTitle) {
            titleEl.textContent = savedTitle;
            touched = true;
          }
          removeNodeData(titleEl, "axoOrigTitle", "data-axo-orig-title");
          removeNodeData(titleEl, "axoDearrowTitle", "data-axo-dearrow-title");
        } else if (origRecord && typeof origRecord.title === "string" && origRecord.title) {
          if (titleEl.textContent !== origRecord.title) {
            titleEl.textContent = origRecord.title;
            touched = true;
          }
          removeNodeData(titleEl, "axoDearrowTitle", "data-axo-dearrow-title");
        }
      }
    }

    if (restoreThumbnails && typeof tile.querySelector === "function") {
      var thumbDetails = null;
      try {
        thumbDetails = tile.querySelector("ytlr-thumbnail-details");
      } catch (e) {}
      var img = null;
      try {
        img = (thumbDetails && typeof thumbDetails.querySelector === "function" ? thumbDetails.querySelector("img") : null) ||
          tile.querySelector("img");
      } catch (e) {}

      var fallbackThumbUrl = null;
      if (origRecord && Array.isArray(origRecord.thumbnails) && origRecord.thumbnails.length > 0) {
        var lastThumb = origRecord.thumbnails[origRecord.thumbnails.length - 1];
        fallbackThumbUrl = (lastThumb && lastThumb.url) || (origRecord.thumbnails[0] && origRecord.thumbnails[0].url) || null;
      }

      if (img) {
        var savedSrc = getNodeData(img, "axoOrigThumbSrc", "data-axo-orig-thumb-src");
        if (savedSrc !== null && savedSrc !== "") {
          if (img.src !== savedSrc) {
            img.src = savedSrc;
            touched = true;
          }
          if (typeof img.setAttribute === "function") {
            img.setAttribute("src", savedSrc);
          }
          removeNodeData(img, "axoOrigThumbSrc", "data-axo-orig-thumb-src");
        } else if (
          fallbackThumbUrl &&
          typeof img.src === "string" &&
          img.src.indexOf("dearrow-thumb.ajay.app") !== -1
        ) {
          img.src = fallbackThumbUrl;
          if (typeof img.setAttribute === "function") {
            img.setAttribute("src", fallbackThumbUrl);
          }
          touched = true;
        }
      }

      if (thumbDetails && thumbDetails.style) {
        var savedBg = getNodeData(thumbDetails, "axoOrigThumbBg", "data-axo-orig-thumb-bg");
        if (savedBg !== null) {
          if (thumbDetails.style.backgroundImage !== savedBg) {
            thumbDetails.style.backgroundImage = savedBg;
            touched = true;
          }
          removeNodeData(thumbDetails, "axoOrigThumbBg", "data-axo-orig-thumb-bg");
          removeNodeData(thumbDetails, "axoDearrowThumb", "data-axo-dearrow-thumb");
        } else if (
          fallbackThumbUrl &&
          typeof thumbDetails.style.backgroundImage === "string" &&
          thumbDetails.style.backgroundImage.indexOf("dearrow-thumb.ajay.app") !== -1
        ) {
          thumbDetails.style.backgroundImage = 'url("' + fallbackThumbUrl + '")';
          removeNodeData(thumbDetails, "axoDearrowThumb", "data-axo-dearrow-thumb");
          touched = true;
        }
      }
    }

    if (touched) restoredCount += 1;
  }

  return restoredCount;
}

function prunePendingDomPatches(disableTitles, disableThumbnails) {
  var keys = Object.keys(pendingDomPatches);
  var remaining = 0;
  for (var i = 0; i < keys.length; i++) {
    var vid = keys[i];
    var rec = pendingDomPatches[vid];
    if (!rec) {
      delete pendingDomPatches[vid];
      continue;
    }
    if (disableTitles) rec.titlesEnabled = false;
    if (disableThumbnails) rec.thumbnailsEnabled = false;
    if (!rec.titlesEnabled && !rec.thumbnailsEnabled) {
      delete pendingDomPatches[vid];
    } else {
      remaining += 1;
    }
  }
  if (remaining === 0) {
    detachPendingDomObserver();
  }
}

function onDeArrowConfigChange(ev) {
  var key = ev && ev.detail && ev.detail.key;
  if (key === "enableDeArrowTitles" && !configRead("enableDeArrowTitles")) {
    prunePendingDomPatches(true, false);
    restoreLiveDomDeArrow(true, false);
  } else if (key === "enableDeArrowThumbnails" && !configRead("enableDeArrowThumbnails")) {
    prunePendingDomPatches(false, true);
    restoreLiveDomDeArrow(false, true);
  }
}

function detachPendingDomObserver() {
  if (typeof domBusUnsub === "function") {
    try {
      domBusUnsub();
    } catch (e) {}
    domBusUnsub = null;
  }
}

export function flushPendingDomPatches(docOverride) {
  var now = Date.now ? Date.now() : new Date().getTime();
  var keys = Object.keys(pendingDomPatches);
  var activeMap = {};
  var activeCount = 0;

  for (var i = 0; i < keys.length; i++) {
    var vid = keys[i];
    var rec = pendingDomPatches[vid];
    if (!rec || rec.expiresAt <= now || (!rec.titlesEnabled && !rec.thumbnailsEnabled)) {
      delete pendingDomPatches[vid];
      continue;
    }
    var newTitle = rec.titlesEnabled ? deArrowTitleFor(rec.data) : null;
    var newThumbs = rec.thumbnailsEnabled ? deArrowThumbnailsFor(vid, rec.data) : null;
    var newThumbUrl = newThumbs && newThumbs[0] ? newThumbs[0].url : null;
    if (!newTitle && !newThumbUrl) {
      delete pendingDomPatches[vid];
      continue;
    }
    activeMap[vid] = { newTitle: newTitle, newThumbUrl: newThumbUrl };
    activeCount += 1;
  }

  if (activeCount === 0) {
    detachPendingDomObserver();
    return 0;
  }

  if (!docOverride && typeof isNavBusy === "function" && isNavBusy()) {
    if (!deArrowNavRetryTimer) {
      var patchRem = typeof getNavBusyRemainingMs === "function" ? getNavBusyRemainingMs() : 250;
      deArrowNavRetryTimer = scheduleTimeout(function () {
        deArrowNavRetryTimer = null;
        flushPendingDomPatches();
      }, Math.max(60, patchRem + 40));
    }
    return 0;
  }
  var doc =
    docOverride && typeof docOverride.querySelectorAll === "function"
      ? docOverride
      : typeof document !== "undefined"
        ? document
        : null;
  if (!doc || typeof doc.querySelectorAll !== "function") return 0;

  var tiles = queryAll("tile", doc);

  var patchedByVid = {};
  var totalPatched = 0;
  for (var t = 0; t < tiles.length; t++) {
    var tile = tiles[t];
    if (!tile) continue;
    var tileVid = extractVideoIdFromTileElement(tile);
    if (!tileVid || !activeMap[tileVid]) continue;
    var entry = activeMap[tileVid];
    if (patchSingleTileElement(tile, entry.newTitle, entry.newThumbUrl)) {
      patchedByVid[tileVid] = true;
      totalPatched += 1;
    }
  }

  var patchedKeys = Object.keys(patchedByVid);
  for (var p = 0; p < patchedKeys.length; p++) {
    delete pendingDomPatches[patchedKeys[p]];
  }

  if (Object.keys(pendingDomPatches).length === 0) {
    detachPendingDomObserver();
  }
  return totalPatched;
}

function scheduleLiveDomPatch(videoId, data, titlesEnabled, thumbnailsEnabled) {
  if (!titlesEnabled && !thumbnailsEnabled) return;
  if (typeof document === "undefined" || !document) return;
  var navBusy = typeof isNavBusy === "function" && isNavBusy();
  if (!navBusy) {
    var patched = patchLiveDomForVideo(videoId, data, titlesEnabled, thumbnailsEnabled, document);
    if (patched > 0) return;
  }

  var now = Date.now ? Date.now() : new Date().getTime();
  pendingDomPatches[videoId] = {
    data: data,
    titlesEnabled: titlesEnabled,
    thumbnailsEnabled: thumbnailsEnabled,
    expiresAt: now + PENDING_DOM_TTL_MS,
  };
  if (navBusy && !deArrowNavRetryTimer && typeof scheduleTimeout === "function") {
    var patchRem = typeof getNavBusyRemainingMs === "function" ? getNavBusyRemainingMs() : 250;
    deArrowNavRetryTimer = scheduleTimeout(function () {
      deArrowNavRetryTimer = null;
      flushPendingDomPatches();
    }, Math.max(60, patchRem + 40));
  }
  if (!domBusUnsub && typeof subscribeDom === "function") {
    domBusUnsub = subscribeDom(
      function (mutations) {
        if (mutations && mutations.length) {
          var relevant = false;
          for (var i = 0; i < mutations.length; i++) {
            var m = mutations[i];
            if (m && (m.type === "childList" || (m.type === "attributes" && (m.attributeName === "src" || m.attributeName === "srcset")))) {
              relevant = true;
              break;
            }
          }
          if (!relevant) return;
        }
        flushPendingDomPatches();
      },
      { debounceMs: 80, ignoreFocusClass: true }
    );
  }
}

function fetchDeArrowJson(videoId) {
  var url = "https://sponsor.ajay.app/api/branding?videoID=" + encodeURIComponent(videoId);
  if (typeof requestJsonWithRetry === "function") {
    return requestJsonWithRetry(url, {
      service: "dearrow",
      timeoutMs: 5000,
      maxRetries: 2,
      backoffMs: [400, 1000],
      requestKey: url,
    }).promise;
  }
  return fetchWithTimeout(url).then(function (res) {
    if (!res.ok) throw new Error("DeArrow HTTP " + res.status);
    return res.json();
  });
}

function applyDeArrow(item, videoId, data, titlesEnabled, thumbnailsEnabled) {
  try {
    if (titlesEnabled && data.titles && data.titles.length > 0) {
      var title = deArrowTitleFor(data);
      if (title) {
        if (item.lockupViewModel) {
          setLockupTitle(item.lockupViewModel, title);
        } else if (
          item.tileRenderer &&
          item.tileRenderer.metadata &&
          item.tileRenderer.metadata.tileMetadataRenderer &&
          item.tileRenderer.metadata.tileMetadataRenderer.title
        ) {
          var titleObj = item.tileRenderer.metadata.tileMetadataRenderer.title;
          titleObj.simpleText = title;
          if (Array.isArray(titleObj.runs)) {
            titleObj.runs = [{ text: title }];
          }
        }
      }
    }

    if (thumbnailsEnabled) {
      var thumbnails = deArrowThumbnailsFor(videoId, data);
      if (thumbnails) {
        if (
          item.lockupViewModel &&
          item.lockupViewModel.contentImage &&
          item.lockupViewModel.contentImage.thumbnailViewModel &&
          item.lockupViewModel.contentImage.thumbnailViewModel.image
        ) {
          item.lockupViewModel.contentImage.thumbnailViewModel.image.sources = thumbnails;
        } else if (
          item.tileRenderer &&
          item.tileRenderer.header &&
          item.tileRenderer.header.tileHeaderRenderer &&
          item.tileRenderer.header.tileHeaderRenderer.thumbnail
        ) {
          item.tileRenderer.header.tileHeaderRenderer.thumbnail.thumbnails = thumbnails;
        }
      }
    }
  } catch (e) {
    console.warn("[AxoTube:deArrow] Error processing DeArrow data:", e);
  }
}

var RE_VALID_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

function extractVideoIdFromItem(item) {
  var card = unwrapCard(item);
  if (!card) return null;
  if (card.type === "lockupViewModel") {
    var lvVid = getLockupVideoId(card.node);
    return typeof lvVid === "string" && RE_VALID_VIDEO_ID.test(lvVid) ? lvVid : null;
  }
  var tile = card.node;
  var candidate = tile.contentId;
  if (typeof candidate === "string" && RE_VALID_VIDEO_ID.test(candidate)) return candidate;
  if (tile.onSelectCommand && tile.onSelectCommand.watchEndpoint && tile.onSelectCommand.watchEndpoint.videoId) {
    var epVid = tile.onSelectCommand.watchEndpoint.videoId;
    if (typeof epVid === "string" && RE_VALID_VIDEO_ID.test(epVid)) return epVid;
  }
  return null;
}

function recordOriginal(item, videoId) {
  if (originalByVideoId.get(videoId)) return;
  if (item && item.lockupViewModel) {
    var lvTitle = getLockupTitle(item.lockupViewModel) || null;
    var lvThumbs = getLockupThumbnails(item.lockupViewModel);
    originalByVideoId.set(videoId, {
      title: lvTitle,
      thumbnails: lvThumbs,
    });
    return;
  }
  var tile = item.tileRenderer;
  var titleObj = tile && tile.metadata && tile.metadata.tileMetadataRenderer && tile.metadata.tileMetadataRenderer.title;
  var origTitle = null;
  if (titleObj) {
    if (typeof titleObj.simpleText === "string") {
      origTitle = titleObj.simpleText;
    } else if (Array.isArray(titleObj.runs)) {
      var joined = "";
      for (var i = 0; i < titleObj.runs.length; i++) {
        if (titleObj.runs[i] && typeof titleObj.runs[i].text === "string") joined += titleObj.runs[i].text;
      }
      if (joined) origTitle = joined;
    }
  }
  var origThumbs =
    tile &&
    tile.header &&
    tile.header.tileHeaderRenderer &&
    tile.header.tileHeaderRenderer.thumbnail &&
    tile.header.tileHeaderRenderer.thumbnail.thumbnails
      ? tile.header.tileHeaderRenderer.thumbnail.thumbnails
      : null;

  originalByVideoId.set(videoId, {
    title: origTitle,
    thumbnails: origThumbs,
  });
}

function drainDeArrowQueue() {
  var limit = getDeArrowConcurrencyLimit();
  if (deArrowFetchQueue.length > 0 && typeof isNavBusy === "function" && isNavBusy()) {
    if (!deArrowDrainRetryTimer) {
      var drainRem = typeof getNavBusyRemainingMs === "function" ? getNavBusyRemainingMs() : 250;
      deArrowDrainRetryTimer = scheduleTimeout(function () {
        deArrowDrainRetryTimer = null;
        drainDeArrowQueue();
      }, Math.max(60, drainRem + 40));
    }
    return;
  }
  while (activeDeArrowFetches < limit && deArrowFetchQueue.length > 0) {
    var item = deArrowFetchQueue.shift();
    activeDeArrowFetches += 1;
    item.start();
  }
}

function runDeArrowFetchQueued(videoId, entry, onSuccess, onError) {
  function start() {
    var finished = false;
    function done() {
      if (finished) return;
      finished = true;
      activeDeArrowFetches = Math.max(0, activeDeArrowFetches - 1);
      drainDeArrowQueue();
    }
    var req;
    try {
      req = fetchDeArrowJson(videoId);
    } catch (e) {
      done();
      if (onError) onError(e);
      return;
    }
    req.then(
      function (data) {
        done();
        if (onSuccess) onSuccess(data);
      },
      function (err) {
        done();
        if (onError) onError(err);
      }
    );
  }
  var navBusy = typeof isNavBusy === "function" && isNavBusy();
  if (!navBusy && activeDeArrowFetches < getDeArrowConcurrencyLimit()) {
    activeDeArrowFetches += 1;
    start();
  } else {
    while (deArrowFetchQueue.length >= 64) {
      var dropped = deArrowFetchQueue.shift();
      if (dropped && dropped.videoId && deArrowCache.get(dropped.videoId) === dropped.entry) {
        deArrowCache.delete(dropped.videoId);
      }
    }
    deArrowFetchQueue.push({ videoId: videoId, entry: entry, start: start });
    if (navBusy) drainDeArrowQueue();
  }
}

function hasLiveOverlayList(overlays) {
  if (!Array.isArray(overlays)) return false;
  for (var i = 0; i < overlays.length; i++) {
    var ov = overlays[i];
    var ts = ov && ov.thumbnailOverlayTimeStatusRenderer;
    if (ts && (ts.style === "LIVE" || ts.style === "DEFAULT_LIVE")) return true;
    var badge = ov && ov.thumbnailOverlayBadgeRenderer;
    if (badge && badge.badgeStyle === "THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE") return true;
  }
  return false;
}

function isLiveDeArrowItem(item) {
  var tile = item && item.tileRenderer;
  if (tile) {
    if (tile.header && tile.header.tileHeaderRenderer && hasLiveOverlayList(tile.header.tileHeaderRenderer.thumbnailOverlays)) {
      return true;
    }
    if (Array.isArray(tile.badges)) {
      for (var tb = 0; tb < tile.badges.length; tb++) {
        var b = tile.badges[tb];
        var mbr = b && b.metadataBadgeRenderer;
        if (mbr && (mbr.style === "BADGE_STYLE_TYPE_LIVE_NOW" || (mbr.label && String(mbr.label).toUpperCase() === "LIVE"))) {
          return true;
        }
      }
    }
  }
  var alt = item && (item.playlistPanelVideoRenderer || item.compactVideoRenderer || item.videoRenderer);
  if (alt && hasLiveOverlayList(alt.thumbnailOverlays)) {
    return true;
  }
  var lockup = item && item.lockupViewModel;
  if (lockup && lockup.contentImage && lockup.contentImage.thumbnailViewModel) {
    var vmOverlays = lockup.contentImage.thumbnailViewModel.overlays;
    if (Array.isArray(vmOverlays)) {
      for (var j = 0; j < vmOverlays.length; j++) {
        var vov = vmOverlays[j];
        var tbo = vov && vov.thumbnailBottomOverlayViewModel;
        var badges = tbo && tbo.badges;
        if (Array.isArray(badges)) {
          for (var bv = 0; bv < badges.length; bv++) {
            var bvm = badges[bv] && badges[bv].thumbnailBadgeViewModel;
            if (bvm && bvm.badgeStyle === "THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE") return true;
            if (bvm && bvm.text && String(bvm.text).toUpperCase() === "LIVE") return true;
          }
        }
      }
    }
  }
  return false;
}

function processDeArrowItem(item, titlesEnabled, thumbnailsEnabled) {
  if (!unwrapCard(item)) return;
  if (isLiveDeArrowItem(item)) return;
  var videoId = extractVideoIdFromItem(item);
  if (!videoId) return;

  recordOriginal(item, videoId);

  var waiter = { item: item, titlesEnabled: titlesEnabled, thumbnailsEnabled: thumbnailsEnabled };
  var nfExp = deArrowNotFoundCache.get(videoId);
  if (typeof nfExp === "number") {
    if (Date.now() < nfExp) return;
    deArrowNotFoundCache.delete(videoId);
  }
  var cached = deArrowCache.get(videoId);
  if (cached) {
    if (cached.data) {
      applyDeArrow(item, videoId, cached.data, titlesEnabled, thumbnailsEnabled);
      return;
    } else if (Array.isArray(cached.waiters)) {
      var alreadyQueued = false;
      for (var w = 0; w < cached.waiters.length; w++) {
        if (cached.waiters[w].item === item) {
          alreadyQueued = true;
          break;
        }
      }
      if (!alreadyQueued) cached.waiters.push(waiter);
      return;
    }
  }

  var entry = { data: null, waiters: [waiter] };
  deArrowCache.set(videoId, entry);

  runDeArrowFetchQueued(
    videoId,
    entry,
    function (data) {
      if (!data) {
        deArrowNotFoundCache.set(videoId, Date.now() + DEARROW_NOT_FOUND_TTL_MS);
        if (deArrowCache.get(videoId) === entry) deArrowCache.delete(videoId);
        return;
      }
      entry.data = data;
      debugLog("thumbnails", "DeArrow", videoId, "titles=" + (data.titles || []).length, "thumbnails=" + (data.thumbnails || []).length);
      var waiters = entry.waiters.slice();
      entry.waiters.length = 0;
      var liveTitlesOn = !!configRead("enableDeArrowTitles");
      var liveThumbsOn = !!configRead("enableDeArrowThumbnails");
      var anyTitles = false;
      var anyThumbs = false;
      for (var i = 0; i < waiters.length; i++) {
        var pending = waiters[i];
        var applyTitle = !!(pending.titlesEnabled && liveTitlesOn);
        var applyThumb = !!(pending.thumbnailsEnabled && liveThumbsOn);
        if (applyTitle) anyTitles = true;
        if (applyThumb) anyThumbs = true;
        applyDeArrow(
          pending.item,
          videoId,
          data,
          applyTitle,
          applyThumb,
        );
      }
      if (anyTitles || anyThumbs) {
        scheduleLiveDomPatch(videoId, data, anyTitles, anyThumbs);
      }
    },
    function (err) {
      debugLog("thumbnails", "DeArrow failed for", videoId, err);
      var is404 = err && (err.status === 404 || err.statusCode === 404 || /\b404\b/.test(String(err.message || err)));
      if (is404) {
        deArrowNotFoundCache.set(videoId, Date.now() + DEARROW_NOT_FOUND_TTL_MS);
      }
      if (deArrowCache.get(videoId) === entry) {
        deArrowCache.delete(videoId);
      }
    }
  );
}

export function deArrowify(items) {
  if (!canRunDeArrow()) return;
  var titlesEnabled = !!configRead("enableDeArrowTitles");
  var thumbnailsEnabled = !!configRead("enableDeArrowThumbnails");
  if (!titlesEnabled && !thumbnailsEnabled) return;
  if (!Array.isArray(items)) return;

  for (var i = items.length - 1; i >= 0; i--) {
    var item = items[i];
    if (!item) continue;
    if (item.adSlotRenderer) {
      items.splice(i, 1);
      continue;
    }
    processDeArrowItem(item, titlesEnabled, thumbnailsEnabled);
  }
}

var deArrowVisitorRegistered = false;

export function initDeArrow() {
  if (
    !configListenerBound &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configListenerBound = true;
    configChangeEmitter.addEventListener("configChange", onDeArrowConfigChange);
  }
  if (deArrowVisitorRegistered || typeof registerNodeVisitor !== "function") return;
  deArrowVisitorRegistered = true;
  registerNodeVisitor(
    ["tileRenderer", "lockupViewModel"],
    function deArrowVisitor(node, ctx) {
      if (!canRunDeArrow()) return;
      var titlesEnabled = !!configRead("enableDeArrowTitles");
      var thumbnailsEnabled = !!configRead("enableDeArrowThumbnails");
      if (!titlesEnabled && !thumbnailsEnabled) return;
      var key =
        (ctx && ctx.key) ||
        (node && (node.contentImage || (node.metadata && node.metadata.lockupMetadataViewModel))
          ? "lockupViewModel"
          : "tileRenderer");
      var item;
      if (ctx && ctx.parent && ctx.parent[key] === node) {
        item = ctx.parent;
      } else {
        item = {};
        item[key] = node;
      }
      processDeArrowItem(item, titlesEnabled, thumbnailsEnabled);
    },
    {
      name: "deArrow",
      priority: 30,
      shouldRun: function () {
        if (!canRunDeArrow()) return false;
        return !!(configRead("enableDeArrowTitles") || configRead("enableDeArrowThumbnails"));
      },
    },
  );
}

export function resetDeArrowCache(videoID) {
  if (videoID) {
    deArrowCache.delete(videoID);
    delete pendingDomPatches[videoID];
    if (Object.keys(pendingDomPatches).length === 0) detachPendingDomObserver();
    return;
  }
  deArrowCache.clear();
  pendingDomPatches = {};
  if (typeof deArrowNavRetryTimer === "function") {
    try { deArrowNavRetryTimer(); } catch (e) {}
    deArrowNavRetryTimer = null;
  }
  if (typeof deArrowDrainRetryTimer === "function") {
    try { deArrowDrainRetryTimer(); } catch (e) {}
    deArrowDrainRetryTimer = null;
  }
  detachPendingDomObserver();
}

export function destroyDeArrow() {
  if (
    configListenerBound &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    try {
      configChangeEmitter.removeEventListener("configChange", onDeArrowConfigChange);
    } catch (e) {}
  }
  configListenerBound = false;
  resetDeArrowCache();
}
