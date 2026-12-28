// Response-level HQ thumbnails.
//
// Sets every video tile's thumbnail list to the preferred size and the sizes below it,
// at response-parse time (before it reaches the DOM), so tiles render at the chosen
// quality without waiting for the focus observer. The focus observer in
// hqThumbnailsFocusObserver.js only handles tiles the response patch missed.
// Registered on the single-pass responsePipeline visitor for tileRenderer and
// lockupViewModel nodes.

import {
  buildThumbnailArray,
  createPrefetcher,
  resolveThumbnailQuality,
  MAX_HQ_CACHE_ENTRIES,
  isVideoThumbnailArray,
} from "../shared/hqThumbnails.js";
import { createBoundedCache } from "../shared/boundedCache.js";
import { installThumbnailFallback, uninstallThumbnailFallback } from "./thumbnailFallback.js";
import { hqThumbnailMode, isUltraPerformance } from "../shared/performanceMode.js";
import { getDeviceBudget } from "../core/deviceBudget.js";
import { configRead, configChangeEmitter } from "../config.js";
import { registerNodeVisitor } from "../shared/responsePipeline.js";

const hqThumbnailsCache = createBoundedCache(MAX_HQ_CACHE_ENTRIES);
const RE_VALID_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const RE_AB_YTIMG_HOST = /^https?:\/\/i[1-9]\d*\.ytimg\.com\//i;
const RE_LIVE_THUMB = /_live(?:\.(?:jpg|webp))?(?:[?#]|$)/i;

function isSkippableThumbUrl(url) {
  if (typeof url !== "string" || !url) return false;
  return RE_AB_YTIMG_HOST.test(url) || RE_LIVE_THUMB.test(url);
}

function hasSkippableThumbnails(list) {
  if (!Array.isArray(list) || !list.length) return false;
  for (let i = 0; i < list.length; i++) {
    if (list[i] && isSkippableThumbUrl(list[i].url)) return true;
  }
  return false;
}

function getHqMode() {
  if (typeof hqThumbnailMode === "function") {
    return hqThumbnailMode();
  }
  return configRead("enableHqThumbnails") ? "eager" : "off";
}

function capPreferredForMode(preferred, mode) {
  let out = preferred;
  if (mode === "hover" && out === "max") {
    out = "sd";
  }
  try {
    const ultra = typeof isUltraPerformance === "function" && isUltraPerformance();
    const budget = typeof getDeviceBudget === "function" ? getDeviceBudget() : null;
    if (ultra) {
      if (out === "max" || out === "sd" || out === "hq") return "mq";
    } else if (budget && budget.tier === 0) {
      if (out === "max" || out === "sd") return "hq";
    }
  } catch (e) {}
  return out;
}

// The browser fetches each new tile's preferred image before the TV asks for it. Created on
// first use, so evaluating this module needs no Image.
let prefetcher = null;
function warmThumbnails(urls) {
  if (getHqMode() === "off") return;
  try {
    const budget = typeof getDeviceBudget === "function" ? getDeviceBudget() : null;
    if (budget && budget.tier === 0) return;
  } catch (e) {}
  if (!prefetcher) {
    if (typeof Image === "undefined") return;
    prefetcher = createPrefetcher(Image);
  }
  prefetcher.enqueue(urls);
}

let hqConfigListener = null;
let hqInitialized = false;

export function buildHqThumbnails(videoID, preferredId) {
  var chain = buildThumbnailArray(videoID, preferredId);
  // 2026 Leanback Watch-Next (ytlr-pivot) picks the LAST entry in thumbnails[].
  // Passing a single preferred entry ensures both [0] and [length - 1] resolve
  // to the chosen HQ image, while thumbnailFallback.js steps down on 404/120x90.
  return chain && chain.length > 0 ? [chain[0]] : chain;
}

function deepSetThumbnails(obj, thumbnails) {
  if (!obj || typeof obj !== "object") return;
  for (const key in obj) {
    if ((key === "thumbnails" || key === "sources") && isVideoThumbnailArray(obj[key])) {
      if (hasSkippableThumbnails(obj[key])) continue;
      obj[key] = thumbnails;
    } else if (typeof obj[key] === "object") {
      deepSetThumbnails(obj[key], thumbnails);
    }
  }
}

export function hqifyTileRenderer(tileRenderer, preferredOverride, warmOut) {
  const mode = getHqMode();
  if (mode === "off") return;
  if (!tileRenderer || typeof tileRenderer !== "object") return;
  const rawPreferred = preferredOverride || resolveThumbnailQuality(configRead("hqThumbnailQuality"));
  const preferred = capPreferredForMode(rawPreferred, mode);
  try {
    const videoID = tileRenderer.onSelectCommand?.watchEndpoint?.videoId;
    if (!videoID) return;

    const primaryThumbnails = tileRenderer.header?.tileHeaderRenderer?.thumbnail?.thumbnails;
    if (hasSkippableThumbnails(primaryThumbnails)) return;

    const cacheKey = preferred + ":" + videoID;
    if (primaryThumbnails === hqThumbnailsCache.get(cacheKey)) return;

    let thumbnails = hqThumbnailsCache.get(cacheKey);
    if (!thumbnails) {
      thumbnails = hqThumbnailsCache.set(cacheKey, buildHqThumbnails(videoID, preferred));
      if (thumbnails && thumbnails.length > 0) {
        if (Array.isArray(warmOut)) warmOut.push(thumbnails[0].url);
        else warmThumbnails([thumbnails[0].url]);
      }
    }

    if (tileRenderer.header?.tileHeaderRenderer?.thumbnail?.thumbnails) {
      tileRenderer.header.tileHeaderRenderer.thumbnail.thumbnails = thumbnails;
    }

    if (
      tileRenderer.onFocusCommand?.startInlinePlaybackCommand?.playbackEndpoint
        ?.startPlaylistItemEndpoint?.playlistItemData?.thumbnail?.thumbnails
    ) {
      tileRenderer.onFocusCommand.startInlinePlaybackCommand.playbackEndpoint.startPlaylistItemEndpoint.playlistItemData.thumbnail.thumbnails =
        thumbnails;
    }

    if (tileRenderer.onFocusCommand) {
      deepSetThumbnails(tileRenderer.onFocusCommand, thumbnails);
    }
  } catch (e) {
    console.warn("[AxoTube:hqThumbnails] Error processing thumbnail:", e);
  }
}

export function hqifyLockupViewModel(lockupViewModel, preferredOverride, warmOut) {
  const mode = getHqMode();
  if (mode === "off") return;
  if (!lockupViewModel || typeof lockupViewModel !== "object") return;
  const rawPreferred = preferredOverride || resolveThumbnailQuality(configRead("hqThumbnailQuality"));
  const preferred = capPreferredForMode(rawPreferred, mode);
  try {
    let videoID =
      typeof lockupViewModel.contentId === "string" && RE_VALID_VIDEO_ID.test(lockupViewModel.contentId)
        ? lockupViewModel.contentId
        : null;
    if (!videoID) {
      const epVid =
        lockupViewModel.rendererContext?.commandContext?.onTap?.innertubeCommand?.watchEndpoint?.videoId;
      if (typeof epVid === "string" && RE_VALID_VIDEO_ID.test(epVid)) {
        videoID = epVid;
      }
    }
    if (!videoID) return;

    const imageObj = lockupViewModel.contentImage?.thumbnailViewModel?.image;
    if (imageObj && hasSkippableThumbnails(imageObj.sources)) return;
    const cacheKey = preferred + ":" + videoID;
    if (imageObj && imageObj.sources === hqThumbnailsCache.get(cacheKey)) return;

    let thumbnails = hqThumbnailsCache.get(cacheKey);
    if (!thumbnails) {
      thumbnails = hqThumbnailsCache.set(cacheKey, buildHqThumbnails(videoID, preferred));
      if (thumbnails && thumbnails.length > 0) {
        if (Array.isArray(warmOut)) warmOut.push(thumbnails[0].url);
        else warmThumbnails([thumbnails[0].url]);
      }
    }

    if (imageObj && isVideoThumbnailArray(imageObj.sources)) {
      imageObj.sources = thumbnails;
    } else if (lockupViewModel.contentImage) {
      deepSetThumbnails(lockupViewModel.contentImage, thumbnails);
    }
  } catch (e) {
    console.warn("[AxoTube:hqThumbnails] Error processing lockupViewModel thumbnail:", e);
  }
}

export function hqify(items) {
  // In performance mode the focus observer upgrades only the tile being focused,
  // and in ultra / off mode thumbnail upgrades and warming are skipped completely.
  if (getHqMode() !== "eager") return;
  const preferred = resolveThumbnailQuality(configRead("hqThumbnailQuality"));
  const warm = [];
  for (const item of items) {
    if (!item) continue;
    if (item.tileRenderer) {
      hqifyTileRenderer(item.tileRenderer, preferred, warm);
    } else if (item.lockupViewModel) {
      hqifyLockupViewModel(item.lockupViewModel, preferred, warm);
    }
  }
  if (warm.length > 0) warmThumbnails(warm);
}

export function initHqThumbnails() {
  if (hqInitialized) return;
  hqInitialized = true;
  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    hqConfigListener = (event) => {
      if (event.detail && event.detail.key === "hqThumbnailQuality") hqThumbnailsCache.clear();
    };
    configChangeEmitter.addEventListener("configChange", hqConfigListener);
  }
  if (typeof registerNodeVisitor === "function") {
    registerNodeVisitor(
      "tileRenderer",
      function hqThumbnailsVisitor(tileRenderer) {
        if (getHqMode() !== "eager") return;
        hqifyTileRenderer(tileRenderer);
      },
      {
        name: "hqThumbnails",
        priority: 20,
        shouldRun: function () {
          return getHqMode() === "eager";
        },
      },
    );
    registerNodeVisitor(
      "lockupViewModel",
      function hqLockupThumbnailsVisitor(lockupViewModel) {
        if (getHqMode() !== "eager") return;
        hqifyLockupViewModel(lockupViewModel);
      },
      {
        name: "hqThumbnailsLockup",
        priority: 20,
        shouldRun: function () {
          return getHqMode() === "eager";
        },
      },
    );
  }
  // Tiles the response did not cover, and images that fail later, step down to a file that exists.
  installThumbnailFallback(typeof document !== "undefined" ? document : null);
}

export function destroyHqThumbnails() {
  hqInitialized = false;
  if (hqConfigListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", hqConfigListener);
    hqConfigListener = null;
  }
  if (typeof uninstallThumbnailFallback === "function") {
    uninstallThumbnailFallback();
  }
}
