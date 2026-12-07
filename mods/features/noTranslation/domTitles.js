// Scoped DOM title & tile restoration for Disable Forced Translations.
// Strictly ES5 / Chromium 38-47 safe.
import { configRead } from "../../config.js";
import { deArrowTitleFor, getDeArrowData } from "../deArrow.js";

export var TILE_ORIG_TITLE_ATTR = "data-axo-orig-title";

var TITLE_SELECTORS = [
  'ytlr-video-title-tray [idomkey="title"]',
  "ytlr-video-title-tray yt-formatted-string",
  "ytlr-watch-metadata ytlr-video-title-tray",
  'ytlr-video-metadata-renderer [idomkey="title"]',
  'ytlr-watch-metadata [idomkey="title"]',
  "ytlr-video-title-renderer",
];
var TILE_TITLE_SELECTORS = [
  'ytlr-tile-metadata-renderer [idomkey="title"]',
  '[idomkey="title"]',
  "ytlr-tile-metadata-renderer yt-formatted-string",
  "yt-formatted-string.title",
  ".title",
  "h3",
  '[role="heading"]',
];
var APPLIED_ATTR = "data-axotube-notranslate-applied";
var PREV_TEXT_ATTR = "data-axotube-notranslate-prev";
var VIDEO_ID_ATTR = "data-axotube-notranslate-vid";
var TILE_VID_ATTR = "data-axo-notrans-vid";
var VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
var THUMB_ID_RE = /\/vi(?:_webp)?\/([a-zA-Z0-9_-]{11})\//;

function resolveScopedRoot(doc, selectors) {
  if (!doc) return null;
  if (selectors && typeof doc.querySelector === "function") {
    for (var i = 0; i < selectors.length; i++) {
      try {
        var el = doc.querySelector(selectors[i]);
        if (el && typeof el.querySelectorAll === "function") return el;
      } catch (e) {}
    }
  }
  if (typeof doc.getElementById === "function") {
    try {
      var container = doc.getElementById("container");
      if (container && typeof container.querySelectorAll === "function") return container;
    } catch (e) {}
  }
  return doc;
}

export function hasActiveDeArrowTitle(videoId, readCfg) {
  if (!readCfg("enableDeArrowTitles")) return false;
  try {
    var da = getDeArrowData(videoId);
    return !!(da && deArrowTitleFor(da));
  } catch (e) {
    return false;
  }
}

function findWatchTitleElement(docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.querySelector !== "function") return null;
  var scope = resolveScopedRoot(doc, ["ytlr-watch-default", "ytlr-player-page"]);
  for (var i = 0; i < TITLE_SELECTORS.length; i++) {
    try {
      var el =
        (scope && typeof scope.querySelector === "function" ? scope.querySelector(TITLE_SELECTORS[i]) : null) ||
        doc.querySelector(TITLE_SELECTORS[i]);
      if (el) return el;
    } catch (e) {}
  }
  return null;
}

export function applyOriginalTitleToDom(videoId, title, docOverride, opts) {
  if (!videoId || !title) return false;
  var options = opts || {};
  var readCfg = typeof options.configRead === "function" ? options.configRead : configRead;
  if (hasActiveDeArrowTitle(videoId, readCfg)) return false;

  var el = findWatchTitleElement(docOverride);
  if (!el) return false;

  if (typeof el.getAttribute === "function" && el.getAttribute(APPLIED_ATTR) !== "1") {
    if (typeof el.setAttribute === "function") {
      el.setAttribute(PREV_TEXT_ATTR, String(el.textContent || ""));
    }
  }
  if (el.textContent !== title) {
    el.textContent = title;
  }
  if (typeof el.setAttribute === "function") {
    el.setAttribute(APPLIED_ATTR, "1");
    el.setAttribute(VIDEO_ID_ATTR, videoId);
  }
  return true;
}

export function isAdOrShortsTile(tile) {
  if (!tile) return true;
  var tag = tile.tagName ? String(tile.tagName).toLowerCase() : "";
  if (
    tag.indexOf("ad-") !== -1 ||
    tag.indexOf("-ad-") !== -1 ||
    tag.indexOf("promoted") !== -1 ||
    tag.indexOf("reel") !== -1 ||
    tag.indexOf("shorts") !== -1
  ) {
    return true;
  }
  var cls = typeof tile.className === "string" ? tile.className.toLowerCase() : "";
  if (cls.indexOf("shorts") !== -1 || cls.indexOf("reel") !== -1 || /(?:^|\s)ad(?:$|\s|-)/.test(cls)) {
    return true;
  }
  if (typeof tile.getAttribute === "function") {
    var contentType = String(tile.getAttribute("content-type") || "").toLowerCase();
    if (contentType === "ad" || contentType === "shorts" || contentType === "reel") return true;
    if (
      tile.getAttribute("data-ad") === "true" ||
      tile.getAttribute("is-ad") !== null ||
      tile.getAttribute("data-is-shorts") === "true" ||
      tile.getAttribute("is-shorts") !== null
    ) {
      return true;
    }
  }
  if (typeof tile.querySelector === "function") {
    try {
      if (
        tile.querySelector(
          'ytlr-ad-badge-renderer, .ad-badge, [data-ad="true"], a[href*="/shorts/"], [overlay-style="SHORTS"]'
        )
      ) {
        return true;
      }
    } catch (e) {}
  }
  return false;
}

export function extractTileVideoId(tile) {
  if (!tile || isAdOrShortsTile(tile)) return null;
  if (typeof tile.getAttribute === "function") {
    var direct =
      tile.getAttribute("data-video-id") ||
      tile.getAttribute("video-id") ||
      tile.getAttribute("content-id");
    if (typeof direct === "string" && VIDEO_ID_RE.test(direct)) return direct;
  }
  var root = tile.shadowRoot || tile;
  if (typeof root.querySelector === "function") {
    var img = root.querySelector("img");
    if (img && img.src) {
      var imgMatch = THUMB_ID_RE.exec(String(img.src));
      if (imgMatch) return imgMatch[1];
    }
  }
  if (tile.style && tile.style.backgroundImage) {
    var selfBg = THUMB_ID_RE.exec(String(tile.style.backgroundImage));
    if (selfBg) return selfBg[1];
  }
  if (typeof root.querySelectorAll === "function") {
    var bgNodes = root.querySelectorAll('ytlr-thumbnail-details, [style*="background-image"]');
    for (var i = 0; i < bgNodes.length; i++) {
      var st = bgNodes[i] && bgNodes[i].style;
      if (st && st.backgroundImage) {
        var bgMatch = THUMB_ID_RE.exec(String(st.backgroundImage));
        if (bgMatch) return bgMatch[1];
      }
    }
  }
  if (typeof root.querySelector === "function") {
    var link = root.querySelector('a[href*="v="]');
    if (link && link.href) {
      var hrefMatch = /[?&]v=([a-zA-Z0-9_-]{11})/.exec(String(link.href));
      if (hrefMatch) return hrefMatch[1];
    }
  }
  return null;
}

function findTileTitleElement(tile) {
  if (!tile || typeof tile.querySelector !== "function") return null;
  for (var i = 0; i < TILE_TITLE_SELECTORS.length; i++) {
    try {
      var el = tile.querySelector(TILE_TITLE_SELECTORS[i]);
      if (el) return el;
    } catch (e) {}
  }
  return null;
}

export function applyOriginalTitleToTile(tile, videoId, title, opts) {
  if (!tile || !videoId || !title) return false;
  var options = opts || {};
  var readCfg = typeof options.configRead === "function" ? options.configRead : configRead;
  if (hasActiveDeArrowTitle(videoId, readCfg)) return false;

  var el = findTileTitleElement(tile);
  if (!el) return false;

  var hasOrig = typeof el.getAttribute === "function" && el.getAttribute(TILE_ORIG_TITLE_ATTR) !== null;
  var prevVid = typeof el.getAttribute === "function" ? el.getAttribute(TILE_VID_ATTR) : null;
  if (!hasOrig || (prevVid && prevVid !== videoId)) {
    if (typeof el.setAttribute === "function") {
      el.setAttribute(TILE_ORIG_TITLE_ATTR, String(el.textContent || ""));
    }
  }
  if (el.textContent !== title) {
    el.textContent = title;
  }
  if (typeof el.setAttribute === "function") {
    el.setAttribute(TILE_VID_ATTR, videoId);
  }
  return true;
}

export function findFocusedTile(target, doc) {
  var node = target || (doc && doc.activeElement) || null;
  if (node) {
    if (typeof node.closest === "function") {
      var found = node.closest("ytlr-tile-renderer");
      if (found) return found;
    } else {
      for (var cur = node; cur && cur !== doc; cur = cur.parentNode) {
        var tag = cur.tagName ? String(cur.tagName).toLowerCase() : "";
        if (tag === "ytlr-tile-renderer") return cur;
      }
    }
  }
  var scope = resolveScopedRoot(doc, [
    "ytlr-surface-page.zylon-focus",
    "ytlr-classic-search-page.zylon-focus",
    "ytlr-browse-page.zylon-focus",
    "ytlr-search-page.zylon-focus",
  ]);
  if (scope && typeof scope.querySelector === "function") {
    var zylon = scope.querySelector("ytlr-tile-renderer.zylon-focus") || scope.querySelector(".zylon-focus");
    if (zylon) {
      var zTag = zylon.tagName ? String(zylon.tagName).toLowerCase() : "";
      if (zTag === "ytlr-tile-renderer") return zylon;
      if (typeof zylon.closest === "function") {
        var parentTile = zylon.closest("ytlr-tile-renderer");
        if (parentTile) return parentTile;
      }
    }
  }
  return null;
}

export function restoreOriginalTitleInDom(docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.querySelectorAll !== "function") return 0;
  var restored = 0;

  var watchScope = resolveScopedRoot(doc, ["ytlr-watch-default", "ytlr-player-page"]);
  var watchNodes =
    watchScope && typeof watchScope.querySelectorAll === "function"
      ? watchScope.querySelectorAll("[" + APPLIED_ATTR + '="1"]')
      : doc.querySelectorAll("[" + APPLIED_ATTR + '="1"]');
  if ((!watchNodes || !watchNodes.length) && watchScope !== doc) {
    watchNodes = doc.querySelectorAll("[" + APPLIED_ATTR + '="1"]');
  }
  for (var i = 0; i < watchNodes.length; i++) {
    var el = watchNodes[i];
    var prev = typeof el.getAttribute === "function" ? el.getAttribute(PREV_TEXT_ATTR) : null;
    if (typeof prev === "string") {
      el.textContent = prev;
    }
    if (typeof el.removeAttribute === "function") {
      el.removeAttribute(APPLIED_ATTR);
      el.removeAttribute(PREV_TEXT_ATTR);
      el.removeAttribute(VIDEO_ID_ATTR);
    }
    restored++;
  }

  var tileScope = resolveScopedRoot(doc, null);
  var tileNodes =
    tileScope && typeof tileScope.querySelectorAll === "function"
      ? tileScope.querySelectorAll("[" + TILE_ORIG_TITLE_ATTR + "]")
      : doc.querySelectorAll("[" + TILE_ORIG_TITLE_ATTR + "]");
  if ((!tileNodes || !tileNodes.length) && tileScope !== doc) {
    tileNodes = doc.querySelectorAll("[" + TILE_ORIG_TITLE_ATTR + "]");
  }
  for (var j = 0; j < tileNodes.length; j++) {
    var tileEl = tileNodes[j];
    var orig = typeof tileEl.getAttribute === "function" ? tileEl.getAttribute(TILE_ORIG_TITLE_ATTR) : null;
    if (typeof orig === "string") {
      tileEl.textContent = orig;
    }
    if (typeof tileEl.removeAttribute === "function") {
      tileEl.removeAttribute(TILE_ORIG_TITLE_ATTR);
      tileEl.removeAttribute(TILE_VID_ATTR);
    }
    restored++;
  }

  return restored;
}
