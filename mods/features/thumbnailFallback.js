// Thumbnails YouTube does not have at the requested size. Every tile starts at the preferred
// size. When that file is missing (an error, or the 120x90 placeholder YouTube returns), the
// tile steps down one size at a time until a file exists. Covers both <img> elements and
// 2026 Leanback's background-image thumbnails on <ytlr-thumbnail-details>.
import {
  isPlaceholderImage,
  nextLowerFile,
} from "../shared/hqThumbnails.js";
import { subscribeDom } from "../shared/domBus.js";
import { shouldAllowThumbnailFallbackProbe } from "../shared/performanceMode.js";
import { configRead } from "../config.js";

var YTIMG_VIDEO_ID_RE = /(?:^|\/\/)[^/]*ytimg\.com\/vi(?:_webp)?\/([a-zA-Z0-9_-]+)\//i;
var YTIMG_FILE_RE = /\/(maxresdefault|sddefault|hqdefault|mqdefault|default)\.(?:jpg|webp)(?:[?#]|$)/i;
var BG_URL_RE = /url\(['"]?([^'")]+)['"]?\)/i;

var MAX_PROBED_URLS = 256;
var probedUrlOrder = [];
var resolvedFallbackByUrl = {};
var bgFallbackUnsub = null;

function canProbeBackgroundThumbnails() {
  if (typeof shouldAllowThumbnailFallbackProbe === "function") {
    return !!shouldAllowThumbnailFallbackProbe();
  }
  if (typeof configRead === "function" && configRead("enableHqThumbnails") === false) {
    return false;
  }
  return true;
}

export function extractYtimgVideoId(url) {
  if (!url || typeof url !== "string") return null;
  var m = YTIMG_VIDEO_ID_RE.exec(url);
  return m ? m[1] : null;
}

export function extractYtimgFile(url) {
  if (!url || typeof url !== "string") return null;
  if (!YTIMG_VIDEO_ID_RE.test(url)) return null;
  var m = YTIMG_FILE_RE.exec(url);
  return m ? m[1].toLowerCase() + ".jpg" : null;
}

function rememberResolvedUrl(url, resolvedUrl) {
  if (resolvedFallbackByUrl[url] === undefined) {
    probedUrlOrder.push(url);
    if (probedUrlOrder.length > MAX_PROBED_URLS) {
      delete resolvedFallbackByUrl[probedUrlOrder.shift()];
    }
  }
  resolvedFallbackByUrl[url] = resolvedUrl;
}

function extractBackgroundUrl(el) {
  if (!el || !el.style || !el.style.backgroundImage) return "";
  var m = BG_URL_RE.exec(String(el.style.backgroundImage));
  return m && m[1] ? m[1] : "";
}

export function onThumbnailImageEvent(event) {
  const img = event && event.target;
  if (!img || img.tagName !== "IMG") return false;
  const src = img.getAttribute("src") || "";
  const file = extractYtimgFile(src);
  if (!file) return false;
  const missing =
    event.type === "error" ||
    (event.type === "load" && isPlaceholderImage(img.naturalWidth, img.naturalHeight, file));
  if (!missing) return false;
  const lower = nextLowerFile(file);
  const videoId = extractYtimgVideoId(src);
  if (!lower || !videoId) return false;
  img.setAttribute("src", "https://i.ytimg.com/vi/" + videoId + "/" + lower);
  return true;
}

export function probeBackgroundThumbnail(el, ImageCtor) {
  if (!canProbeBackgroundThumbnails()) return false;
  if (!el || el.isConnected === false) return false;
  var currentUrl = extractBackgroundUrl(el);
  if (!currentUrl) return false;
  var videoId = extractYtimgVideoId(currentUrl);
  var file = extractYtimgFile(currentUrl);
  if (!videoId || !file || file === "default.jpg") return false;

  if (resolvedFallbackByUrl[currentUrl] !== undefined) {
    var cached = resolvedFallbackByUrl[currentUrl];
    if (cached && cached !== currentUrl && el.style) {
      el.style.backgroundImage = 'url("' + cached + '")';
      return true;
    }
    return false;
  }

  var Ctor = ImageCtor || (typeof Image === "function" ? Image : null);
  if (!Ctor) return false;

  var checkStep = function (stepUrl, stepFile) {
    var probe = new Ctor();
    var stepDown = function () {
      var lower = nextLowerFile(stepFile);
      if (!lower) {
        rememberResolvedUrl(currentUrl, stepUrl);
        return;
      }
      var nextUrl = "https://i.ytimg.com/vi/" + videoId + "/" + lower;
      if (el && el.isConnected !== false && el.style) {
        el.style.backgroundImage = 'url("' + nextUrl + '")';
      }
      if (lower === "default.jpg") {
        rememberResolvedUrl(currentUrl, nextUrl);
      } else {
        checkStep(nextUrl, lower);
      }
    };
    probe.onload = function () {
      if (isPlaceholderImage(this.naturalWidth, this.naturalHeight, stepFile)) {
        stepDown();
        return;
      }
      rememberResolvedUrl(currentUrl, stepUrl);
    };
    probe.onerror = stepDown;
    probe.src = stepUrl;
  };

  checkStep(currentUrl, file);
  return true;
}

function handleBackgroundMutations(mutations) {
  if (!canProbeBackgroundThumbnails()) return;
  if (!mutations || !mutations.length) return;
  for (var i = 0; i < mutations.length; i++) {
    var m = mutations[i];
    if (!m) continue;
    if (m.type === "attributes" && m.attributeName === "style") {
      var target = m.target;
      if (target && target.style && target.style.backgroundImage) {
        probeBackgroundThumbnail(target);
      }
      continue;
    }
    if (m.type === "childList" && m.addedNodes) {
      for (var j = 0; j < m.addedNodes.length; j++) {
        var node = m.addedNodes[j];
        if (!node || node.nodeType !== 1) continue;
        var tag = node.tagName ? String(node.tagName).toLowerCase() : "";
        if (tag === "ytlr-thumbnail-details" || (node.style && node.style.backgroundImage)) {
          probeBackgroundThumbnail(node);
        }
        if (typeof node.querySelectorAll === "function") {
          try {
            var thumbs = node.querySelectorAll("ytlr-thumbnail-details");
            for (var k = 0; k < thumbs.length; k++) {
              probeBackgroundThumbnail(thumbs[k]);
            }
          } catch (e) {}
        }
      }
    }
  }
}

export function uninstallThumbnailFallback() {
  if (typeof bgFallbackUnsub === "function") {
    try {
      bgFallbackUnsub();
    } catch (e) {}
    bgFallbackUnsub = null;
  }
}

// Capture phase: image load and error events do not bubble.
// Also subscribes to domBus when available for 2026 background-image thumbnails.
export function installThumbnailFallback(doc) {
  if (!doc || typeof doc.addEventListener !== "function") return false;
  doc.addEventListener("error", onThumbnailImageEvent, true);
  doc.addEventListener("load", onThumbnailImageEvent, true);
  if (!bgFallbackUnsub && typeof subscribeDom === "function" && (doc.body || doc.documentElement)) {
    try {
      bgFallbackUnsub = subscribeDom(handleBackgroundMutations, { doc: doc, debounceMs: 50, ignoreFocusClass: true });
    } catch (e) {
      bgFallbackUnsub = null;
    }
  }
  return true;
}
