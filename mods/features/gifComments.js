// GIF Comments Hydration for YouTube TV normal videos.
// TVHTML5 strips animated WebP GIF URLs and dimensions from comments, leaving
// only commentRenderer.imageAttachmentViewModel.commentImageAttachmentViewModel.
// When a TV /next comment batch contains at least one GIF stub, this module
// performs a single deduplicated WEB /youtubei/v1/next continuation replay,
// extracts animated WebP URLs from frameworkUpdates.entityBatchUpdate.mutations,
// and injects bounded aspect-preserving thumbnails into the direct-child
// unsupportedText slot without breaking Zylon Incremental DOM or focus.
// Strictly ES5 / Chromium 47+ safe.
import { configRead, configChangeEmitter } from "../config.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import { subscribeDom, subscribeElement } from "../shared/domBus.js";
import { subscribeRoute } from "../shared/eventBus.js";
import { setStyle, removeStyle } from "../shared/styleManager.js";
import { isElementClosingOrHidden, isWatchPageActive } from "../shared/ytSelectors.js";
import { getCurrentVideoId } from "../shared/playerLifecycle.js";

export var GIF_COMMENTS_STYLE_ID = "axotube-gif-comments-style";
export var GIF_CACHE_MAX = 100;
export var MAX_CONCURRENT_GIFS = 6;

var DEFAULT_UNSUPPORTED_TEXT = "gifs are not supported on this device";
var WEB_CLIENT_VERSION = "2.20261217.11.00";
var TOKEN_RING_MAX = 16;
var VIEWPORT_MARGIN_PX = 120;
var MAX_ENTRIES_PER_VIDEO = 120;

var SLOT_CLASS = "axo-gif-comment-slot";
var WRAP_CLASS = "axo-gif-comment-wrap";
var DETAIL_WRAP_CLASS = "axo-gif-comment-detail";
var IMG_CLASS = "axo-gif-comment-img";
var BADGE_CLASS = "axo-gif-comment-badge";
var ORIG_TEXT_ATTR = "data-axotube-gif-orig-text";
var GIF_URL_ATTR = "data-axotube-gif-url";
var GIF_SRC_ATTR = "data-axo-gif-src";
var GIF_LOADED_ATTR = "data-axo-gif-loaded";
var PANEL_SELECTOR = "ytlr-engagement-panel-section-list-renderer, ytlr-overlay-panel-renderer";
var COMMENT_SELECTOR = "ytlr-comment-renderer, ytlr-comment-detail-renderer, ytlr-comment-thread-renderer, ytlr-comment-view-model";
var LIST_MAX_W = 72;
var LIST_MAX_H = 40;
var DETAIL_MAX_W = 240;
var DETAIL_MAX_H = 148;

var GIF_COMMENTS_CSS = [
  "." + SLOT_CLASS + " {",
  "  display: inline-block;",
  "  font-size: 0 !important;",
  "  line-height: 0 !important;",
  "  color: transparent !important;",
  "  vertical-align: top;",
  "  margin-top: 2px;",
  "  margin-bottom: 0;",
  "  pointer-events: none;",
  "}",
  "." + WRAP_CLASS + " {",
  "  position: relative;",
  "  display: inline-block;",
  "  max-width: 72px;",
  "  max-height: 40px;",
  "  min-width: 32px;",
  "  min-height: 24px;",
  "  border-radius: 6px;",
  "  overflow: hidden;",
  "  background-color: rgba(255, 255, 255, 0.06);",
  "  vertical-align: top;",
  "  pointer-events: none;",
  "}",
  "." + WRAP_CLASS + "." + DETAIL_WRAP_CLASS + " {",
  "  max-width: 240px;",
  "  max-height: 148px;",
  "  min-width: 64px;",
  "  min-height: 44px;",
  "  margin-top: 4px;",
  "  margin-bottom: 4px;",
  "  border-radius: 8px;",
  "}",
  "." + IMG_CLASS + " {",
  "  display: block;",
  "  max-width: 72px;",
  "  max-height: 40px;",
  "  width: auto;",
  "  height: auto;",
  "  border-radius: 6px;",
  "  object-fit: contain;",
  "  pointer-events: none;",
  "}",
  "." + WRAP_CLASS + "." + DETAIL_WRAP_CLASS + " ." + IMG_CLASS + " {",
  "  max-width: 240px;",
  "  max-height: 148px;",
  "  border-radius: 8px;",
  "}",
  "." + BADGE_CLASS + " {",
  "  position: absolute;",
  "  right: 3px;",
  "  bottom: 2px;",
  "  padding: 1px 3px;",
  "  border-radius: 3px;",
  "  background-color: rgba(0, 0, 0, 0.72);",
  "  color: #ffffff;",
  "  font-size: 9px;",
  "  font-weight: 700;",
  "  line-height: 10px;",
  "  letter-spacing: 0.3px;",
  "  pointer-events: none;",
  "}",
  "." + WRAP_CLASS + "." + DETAIL_WRAP_CLASS + " ." + BADGE_CLASS + " {",
  "  right: 5px;",
  "  bottom: 5px;",
  "  padding: 2px 5px;",
  "  border-radius: 4px;",
  "  font-size: 11px;",
  "  line-height: 13px;",
  "}",
].join("\n");

var TRUSTED_HTTP_HOST_SUFFIXES = [
  ".ytimg.com",
  ".googleusercontent.com",
  ".ggpht.com",
  ".giphy.com",
  ".tenor.com",
  ".googleapis.com",
];

var TRUSTED_HTTP_HOSTS = {
  "i.ytimg.com": true,
  "yt3.ggpht.com": true,
  "lh3.googleusercontent.com": true,
  "media.giphy.com": true,
  "media.tenor.com": true,
};

function createFifoCache(maxEntries) {
  var store = Object.create(null);
  var keys = [];
  var limit = maxEntries > 0 ? maxEntries : 100;
  return {
    get: function (key) {
      return store[key];
    },
    has: function (key) {
      return store[key] !== undefined;
    },
    set: function (key, value) {
      if (store[key] === undefined) {
        keys.push(key);
      }
      store[key] = value;
      while (keys.length > limit) {
        var oldest = keys.shift();
        delete store[oldest];
      }
      return value;
    },
    size: function () {
      return keys.length;
    },
    clear: function () {
      store = Object.create(null);
      keys = [];
    },
  };
}

// Persistent FIFO cache across scans (bounded to GIF_CACHE_MAX = 100 entries).
var gifCacheByImageId = createFifoCache(GIF_CACHE_MAX);
var gifCacheByCommentId = createFifoCache(GIF_CACHE_MAX);
var knownUnsupportedTexts = { "gifs are not supported on this device": true };

// Per-video runtime state.
var activeVideoId = null;
var stateGeneration = 0;
var currentVideoStubs = [];
var currentVideoEntries = [];
var currentVideoEntryKeys = Object.create(null);
var requestedTokens = Object.create(null);
var tokenRing = [];
var latestReloadToken = "";

// Lifecycle state.
var initialized = false;
var depsRef = null;
var unsubResponseHook = null;
var unsubDom = null;
var unsubRoute = null;
var unsubPanel = null;
var observedPanel = null;
var configListener = null;
var scanTimer = null;
var scanIsRaf = false;

// Interception restore state.
var wrappedWin = null;
var origFetchFn = null;
var wrappedFetchFn = null;
var origXhrProto = null;
var origXhrOpenFn = null;
var wrappedXhrOpenFn = null;
var origXhrSendFn = null;
var wrappedXhrSendFn = null;

function getWin() {
  if (depsRef && depsRef.window !== undefined) return depsRef.window;
  return typeof window !== "undefined" ? window : null;
}

function getDoc() {
  if (depsRef && depsRef.document !== undefined) return depsRef.document;
  var win = getWin();
  if (win && win.document) return win.document;
  return typeof document !== "undefined" ? document : null;
}

function isFeatureEnabled() {
  var reader = depsRef && typeof depsRef.configRead === "function" ? depsRef.configRead : configRead;
  if (typeof reader !== "function") return true;
  return reader("enableGifComments") !== false;
}

function checkIsElementClosingOrHidden(el, win) {
  var fn =
    depsRef && typeof depsRef.isElementClosingOrHidden === "function"
      ? depsRef.isElementClosingOrHidden
      : isElementClosingOrHidden;
  if (typeof fn !== "function") return false;
  return !!fn(el, win);
}

function isFinitePositive(n) {
  return typeof n === "number" && isFinite(n) && n > 0;
}

export function normalizeCommentText(text) {
  if (text === null || text === undefined) return "";
  return String(text)
    .replace(/[\u200b\u200c\u200d\ufeff]/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function normalizeUnsupportedKey(text) {
  return normalizeCommentText(text).replace(/\.+$/, "");
}

function isKnownUnsupportedText(text) {
  var norm = normalizeUnsupportedKey(text);
  if (!norm) return false;
  return !!knownUnsupportedTexts[norm];
}

function registerUnsupportedText(text) {
  var norm = normalizeUnsupportedKey(text);
  if (norm && norm.length >= 4 && norm.length <= 160) {
    knownUnsupportedTexts[norm] = true;
  }
}

function extractYtText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node.content === "string") return node.content;
  if (typeof node.simpleText === "string") return node.simpleText;
  if (Array.isArray(node.runs)) {
    var out = "";
    for (var i = 0; i < node.runs.length; i++) {
      var run = node.runs[i];
      if (run && typeof run.text === "string") {
        out += run.text;
      }
    }
    return out;
  }
  return "";
}

function isTrustedMediaHost(host) {
  var h = String(host || "").toLowerCase();
  if (!h) return false;
  if (TRUSTED_HTTP_HOSTS[h]) return true;
  for (var i = 0; i < TRUSTED_HTTP_HOST_SUFFIXES.length; i++) {
    var suffix = TRUSTED_HTTP_HOST_SUFFIXES[i];
    if (h.length > suffix.length && h.slice(-suffix.length) === suffix) {
      return true;
    }
  }
  return false;
}

function isSafeImageUrl(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  var url = rawUrl.trim();
  if (!url || url.length > 2048) return false;
  if (/[\s<>"'`]/.test(url)) return false;
  var match = /^(https?):\/\/([^\/?#:]+)(?::\d+)?(?:[\/?#]|$)/i.exec(url);
  if (!match) return false;
  var host = match[2].toLowerCase();
  if (!host || host.indexOf(".") === -1) return false;
  if (host === "localhost" || host.indexOf("127.") === 0 || host.indexOf("10.") === 0 || host.indexOf("192.168.") === 0 || host.indexOf("169.254.") === 0) return false;
  return isTrustedMediaHost(host);
}

function extractCommentIdFromUrl(url) {
  var m = /\/c_exp\/([^\/?#]+)\//.exec(String(url || ""));
  return m ? m[1] : "";
}

function collectStubFromCommentRenderer(cr, out, seen) {
  if (!cr || typeof cr !== "object") return;
  var iavm = cr.imageAttachmentViewModel;
  var vm = iavm && iavm.commentImageAttachmentViewModel;
  if (!vm || typeof vm !== "object") return;

  var externalImageId = typeof vm.externalImageId === "string" ? vm.externalImageId : "";
  var unsupportedText = extractYtText(vm.unsupportedText);
  if (!externalImageId && !unsupportedText) return;

  var commentId = typeof cr.commentId === "string" ? cr.commentId : "";
  var dedupeKey = (commentId || "") + "|" + (externalImageId || "") + "|" + unsupportedText;
  if (seen[dedupeKey]) return;
  seen[dedupeKey] = true;

  out.push({
    commentId: commentId,
    externalImageId: externalImageId,
    authorText: extractYtText(cr.authorText),
    bodyText: extractYtText(cr.contentText),
    timeText: extractYtText(cr.publishedTimeText),
    unsupportedText: unsupportedText,
  });
}

function collectStubsFromItemArray(items, out, seen) {
  if (!Array.isArray(items)) return;
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    if (!item || typeof item !== "object") continue;
    var thread = item.commentThreadRenderer;
    if (thread && typeof thread === "object") {
      var cr = thread.comment && thread.comment.commentRenderer;
      if (cr) collectStubFromCommentRenderer(cr, out, seen);
      var replies = thread.replies && thread.replies.commentRepliesRenderer && thread.replies.commentRepliesRenderer.contents;
      if (Array.isArray(replies)) {
        for (var r = 0; r < replies.length; r++) {
          var replyItem = replies[r];
          if (replyItem && replyItem.commentRenderer) {
            collectStubFromCommentRenderer(replyItem.commentRenderer, out, seen);
          }
        }
      }
    } else if (item.commentRenderer) {
      collectStubFromCommentRenderer(item.commentRenderer, out, seen);
    }
  }
}

export function extractTvCommentGifStubs(tvResponse) {
  var out = [];
  if (!tvResponse || typeof tvResponse !== "object") return out;
  var seen = Object.create(null);

  var cont = tvResponse.continuationContents;
  if (cont && cont.itemSectionContinuation && Array.isArray(cont.itemSectionContinuation.contents)) {
    collectStubsFromItemArray(cont.itemSectionContinuation.contents, out, seen);
  }

  var endpoints = tvResponse.onResponseReceivedEndpoints;
  if (Array.isArray(endpoints)) {
    for (var i = 0; i < endpoints.length; i++) {
      var ep = endpoints[i];
      if (!ep || typeof ep !== "object") continue;
      if (ep.appendContinuationItemsAction && Array.isArray(ep.appendContinuationItemsAction.continuationItems)) {
        collectStubsFromItemArray(ep.appendContinuationItemsAction.continuationItems, out, seen);
      }
      if (ep.reloadContinuationItemsCommand && Array.isArray(ep.reloadContinuationItemsCommand.continuationItems)) {
        collectStubsFromItemArray(ep.reloadContinuationItemsCommand.continuationItems, out, seen);
      }
    }
  }

  return out;
}

function extractInitialCommentsContinuationToken(tvResponse) {
  if (!tvResponse || typeof tvResponse !== "object") return "";
  var panels = tvResponse.engagementPanels;
  if (!Array.isArray(panels)) return "";

  for (var i = 0; i < panels.length; i++) {
    var renderer = panels[i] && panels[i].engagementPanelSectionListRenderer;
    if (!renderer || typeof renderer !== "object") continue;
    var panelId = String(renderer.panelIdentifier || renderer.targetId || "").toLowerCase();
    var isCommentsPanel = panelId.indexOf("comments") !== -1;
    var contents = renderer.content && renderer.content.sectionListRenderer && renderer.content.sectionListRenderer.contents;
    if (!Array.isArray(contents)) continue;
    for (var c = 0; c < contents.length; c++) {
      var section = contents[c] && contents[c].itemSectionRenderer;
      if (!section || typeof section !== "object") continue;
      var secId = String(section.sectionIdentifier || section.targetId || "").toLowerCase();
      if (!isCommentsPanel && secId.indexOf("comments") === -1) continue;
      var conts = section.continuations;
      if (Array.isArray(conts)) {
        for (var k = 0; k < conts.length; k++) {
          var entry = conts[k];
          if (!entry || typeof entry !== "object") continue;
          if (entry.reloadContinuationData && typeof entry.reloadContinuationData.continuation === "string" && entry.reloadContinuationData.continuation) {
            return entry.reloadContinuationData.continuation;
          }
          if (entry.nextContinuationData && typeof entry.nextContinuationData.continuation === "string" && entry.nextContinuationData.continuation) {
            return entry.nextContinuationData.continuation;
          }
        }
      }
    }
    if (isCommentsPanel) {
      var hdr = renderer.header && renderer.header.engagementPanelTitleHeaderRenderer;
      var menu = hdr && hdr.menu && hdr.menu.sortFilterSubMenuRenderer;
      var items = menu && menu.subMenuItems;
      if (Array.isArray(items)) {
        for (var si = 0; si < items.length; si++) {
          var sCont = items[si] && items[si].continuation && items[si].continuation.reloadContinuationData && items[si].continuation.reloadContinuationData.continuation;
          if (typeof sCont === "string" && sCont) return sCont;
        }
      }
    }
  }
  return "";
}

function pickImageSourceUrl(vm) {
  var sources = vm && vm.image && vm.image.sources;
  if (!Array.isArray(sources)) return "";
  for (var i = 0; i < sources.length; i++) {
    var candidate = sources[i] && sources[i].url;
    if (isSafeImageUrl(candidate)) {
      return candidate.trim();
    }
  }
  return "";
}

function buildAttachmentFromVm(vm, fallbackCommentId) {
  if (!vm || typeof vm !== "object") return null;
  var url = pickImageSourceUrl(vm);
  if (!url) return null;
  var externalImageId = typeof vm.externalImageId === "string" ? vm.externalImageId : "";
  var width = isFinitePositive(vm.width) ? vm.width : 0;
  var height = isFinitePositive(vm.height) ? vm.height : 0;
  var aspectRatio = isFinitePositive(vm.aspectRatio)
    ? vm.aspectRatio
    : width > 0 && height > 0
      ? width / height
      : 0;
  var commentId = fallbackCommentId || extractCommentIdFromUrl(url);
  return {
    url: url,
    width: width,
    height: height,
    aspectRatio: aspectRatio,
    externalImageId: externalImageId,
    commentId: commentId,
    authorText: "",
    bodyText: "",
    timeText: "",
  };
}

export function extractWebGifAttachments(webResponse) {
  var out = [];
  if (!webResponse || typeof webResponse !== "object") return out;
  var updates = webResponse.frameworkUpdates;
  var mutations = updates && updates.entityBatchUpdate && updates.entityBatchUpdate.mutations;
  if (!Array.isArray(mutations) || !mutations.length) return out;

  var surfaceAttachments = Object.create(null);
  var surfaceKeys = [];
  var commentIdBySurfaceKey = Object.create(null);
  var commentIdByCommentKey = Object.create(null);
  var commentMetaById = Object.create(null);
  var commentMetaByKey = Object.create(null);
  var directByCommentId = Object.create(null);

  var i;
  for (i = 0; i < mutations.length; i++) {
    var m = mutations[i];
    if (!m || typeof m !== "object" || !m.payload || typeof m.payload !== "object") continue;
    var payload = m.payload;
    var entityKey = typeof m.entityKey === "string" ? m.entityKey : "";

    var surface = payload.commentSurfaceEntityPayload;
    if (surface && typeof surface === "object") {
      var sKey = (typeof surface.key === "string" && surface.key) || entityKey;
      var sIavm = surface.imageAttachmentViewModel;
      var sVm = sIavm && sIavm.commentImageAttachmentViewModel;
      if (sKey && sVm && typeof sVm === "object") {
        var att = buildAttachmentFromVm(sVm, "");
        if (att) {
          if (surfaceAttachments[sKey] === undefined) surfaceKeys.push(sKey);
          surfaceAttachments[sKey] = att;
        }
      }
    }

    var cvm = payload.commentViewModel;
    if (cvm && typeof cvm === "object") {
      var vmCommentId = typeof cvm.commentId === "string" ? cvm.commentId : "";
      var vmSurfaceKey = typeof cvm.commentSurfaceKey === "string" ? cvm.commentSurfaceKey : "";
      var vmCommentKey = typeof cvm.commentKey === "string" ? cvm.commentKey : "";
      if (vmCommentId && vmSurfaceKey) {
        commentIdBySurfaceKey[vmSurfaceKey] = vmCommentId;
      }
      if (vmCommentId && vmCommentKey) {
        commentIdByCommentKey[vmCommentKey] = vmCommentId;
      }
    }

    var cep = payload.commentEntityPayload;
    if (cep && typeof cep === "object") {
      var props = cep.properties || {};
      var author = cep.author || {};
      var cepKey = (typeof cep.key === "string" && cep.key) || entityKey;
      var cepCommentId =
        (typeof props.commentId === "string" && props.commentId) ||
        (cepKey && commentIdByCommentKey[cepKey]) ||
        "";
      var meta = {
        commentId: cepCommentId,
        authorText: extractYtText(author.displayName),
        bodyText: extractYtText(props.content),
        timeText: extractYtText(props.publishedTime),
      };
      if (cepCommentId) commentMetaById[cepCommentId] = meta;
      if (cepKey) commentMetaByKey[cepKey] = meta;

      var cepIavm = cep.imageAttachmentViewModel || props.imageAttachmentViewModel;
      var cepVm = cepIavm && cepIavm.commentImageAttachmentViewModel;
      if (cepVm && typeof cepVm === "object") {
        var directAtt = buildAttachmentFromVm(cepVm, cepCommentId);
        if (directAtt) {
          directAtt.authorText = meta.authorText;
          directAtt.bodyText = meta.bodyText;
          directAtt.timeText = meta.timeText;
          directByCommentId[cepCommentId || directAtt.externalImageId || directAtt.url] = directAtt;
        }
      }
    }
  }

  var seenOut = Object.create(null);
  function pushUnique(entry) {
    if (!entry || !entry.url) return;
    var k = entry.externalImageId || (entry.commentId ? "c:" + entry.commentId : "u:" + entry.url);
    if (seenOut[k]) return;
    seenOut[k] = true;
    out.push(entry);
  }

  for (i = 0; i < surfaceKeys.length; i++) {
    var key = surfaceKeys[i];
    var item = surfaceAttachments[key];
    var resolvedCommentId = commentIdBySurfaceKey[key] || item.commentId || "";
    if (resolvedCommentId) item.commentId = resolvedCommentId;
    var resolvedMeta = resolvedCommentId ? commentMetaById[resolvedCommentId] : null;
    if (resolvedMeta) {
      if (!item.authorText) item.authorText = resolvedMeta.authorText;
      if (!item.bodyText) item.bodyText = resolvedMeta.bodyText;
      if (!item.timeText) item.timeText = resolvedMeta.timeText;
    }
    pushUnique(item);
  }

  var directKeys = Object.keys(directByCommentId);
  for (i = 0; i < directKeys.length; i++) {
    pushUnique(directByCommentId[directKeys[i]]);
  }

  return out;
}

function getDirectElementChildren(el) {
  var list = [];
  if (!el) return list;
  var source = el.children && typeof el.children.length === "number" ? el.children : el.childNodes;
  if (!source || typeof source.length !== "number") return list;
  for (var i = 0; i < source.length; i++) {
    var child = source[i];
    if (!child) continue;
    if (child.nodeType !== undefined && child.nodeType !== 1) continue;
    if (child.parentNode && child.parentNode !== el) continue;
    list.push(child);
  }
  return list;
}

function getTagLower(el) {
  return el && el.tagName ? String(el.tagName).toLowerCase() : "";
}

function hasClass(el, className) {
  if (!el || !className) return false;
  if (el.classList && typeof el.classList.contains === "function") {
    try {
      if (el.classList.contains(className)) return true;
    } catch (e) {}
  }
  var cls = typeof el.className === "string" ? el.className : "";
  return (" " + cls + " ").replace(/\s+/g, " ").indexOf(" " + className + " ") !== -1;
}

function addClass(el, className) {
  if (!el || !className) return;
  if (el.classList && typeof el.classList.add === "function") {
    try {
      el.classList.add(className);
      return;
    } catch (e) {}
  }
  if (!hasClass(el, className)) {
    el.className = el.className ? el.className + " " + className : className;
  }
}

function removeClass(el, className) {
  if (!el || !className) return;
  if (el.classList && typeof el.classList.remove === "function") {
    try {
      el.classList.remove(className);
      return;
    } catch (e) {}
  }
  if (typeof el.className === "string") {
    var parts = el.className.split(/\s+/);
    var kept = [];
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] && parts[i] !== className) kept.push(parts[i]);
    }
    el.className = kept.join(" ");
  }
}

function readAttr(el, name) {
  if (!el || typeof el.getAttribute !== "function") return null;
  try {
    return el.getAttribute(name);
  } catch (e) {
    return null;
  }
}

function writeAttr(el, name, value) {
  if (!el || typeof el.setAttribute !== "function") return;
  try {
    el.setAttribute(name, value);
  } catch (e) {}
}

function dropAttr(el, name) {
  if (!el || typeof el.removeAttribute !== "function") return;
  try {
    el.removeAttribute(name);
  } catch (e) {}
}

function readSlotTextWithoutInjected(slot) {
  var saved = readAttr(slot, ORIG_TEXT_ATTR);
  if (typeof saved === "string" && saved) return saved;
  var text = typeof slot.textContent === "string" ? slot.textContent : "";
  return text;
}

function cleanupSlot(slot) {
  if (!slot) return;
  if (typeof slot.querySelectorAll === "function") {
    var imgs = slot.querySelectorAll("." + IMG_CLASS);
    for (var i = 0; imgs && i < imgs.length; i++) {
      unloadImageEl(imgs[i]);
      dropAttr(imgs[i], GIF_SRC_ATTR);
    }
    var wraps = slot.querySelectorAll("." + WRAP_CLASS);
    for (var j = 0; wraps && j < wraps.length; j++) {
      var wrap = wraps[j];
      if (wrap && wrap.parentNode && typeof wrap.parentNode.removeChild === "function") {
        try { wrap.parentNode.removeChild(wrap); } catch (e) {}
      }
    }
  }
  removeClass(slot, SLOT_CLASS);
  dropAttr(slot, ORIG_TEXT_ATTR);
  dropAttr(slot, GIF_URL_ATTR);
}

function findStaleSlot(commentRendererEl) {
  if (!commentRendererEl || typeof commentRendererEl !== "object") return null;
  var children = getDirectElementChildren(commentRendererEl);
  for (var i = 0; i < children.length; i++) {
    var child = children[i];
    if (getTagLower(child) !== "yt-formatted-string") continue;
    var saved = readAttr(child, ORIG_TEXT_ATTR);
    if (typeof saved === "string" && saved) return child;
  }
  return null;
}

export function findDirectUnsupportedSlot(commentRendererEl) {
  if (!commentRendererEl || typeof commentRendererEl !== "object") return null;
  var children = getDirectElementChildren(commentRendererEl);
  for (var i = 0; i < children.length; i++) {
    var child = children[i];
    var tag = getTagLower(child);
    if (tag !== "yt-formatted-string" && tag !== "yt-core-attributed-string") continue;
    var saved = readAttr(child, ORIG_TEXT_ATTR);
    if (typeof saved === "string" && saved) {
      if (isKnownUnsupportedText(saved)) return child;
    }
    if (isKnownUnsupportedText(readSlotTextWithoutInjected(child))) {
      return child;
    }
  }
  return null;
}

function isCommentContainerTag(tag) {
  return (
    tag === "ytlr-comment-renderer" ||
    tag === "ytlr-comment-detail-renderer" ||
    tag === "ytlr-comment-thread-renderer" ||
    tag === "ytlr-comment-view-model"
  );
}

function findNestedUnsupportedSlot(commentEl) {
  if (!commentEl || typeof commentEl.querySelectorAll !== "function") return null;
  var nodes = commentEl.querySelectorAll("yt-formatted-string, yt-core-attributed-string");
  for (var i = 0; nodes && i < nodes.length; i++) {
    var node = nodes[i];
    if (!node) continue;
    var belongsToNestedComment = false;
    var nodeIdom = readAttr(node, "idomkey");
    if (nodeIdom === "content-text" || nodeIdom === "author-text" || nodeIdom === "author-name") continue;
    var cur = node.parentNode;
    while (cur && cur !== commentEl) {
      var curIdom = readAttr(cur, "idomkey");
      if (
        isCommentContainerTag(getTagLower(cur)) ||
        curIdom === "content-text" ||
        curIdom === "author-text" ||
        curIdom === "author-name"
      ) {
        belongsToNestedComment = true;
        break;
      }
      cur = cur.parentNode;
    }
    if (belongsToNestedComment) continue;
    var saved = readAttr(node, ORIG_TEXT_ATTR);
    if (typeof saved === "string" && saved) {
      if (isKnownUnsupportedText(saved)) return node;
    }
    if (isKnownUnsupportedText(readSlotTextWithoutInjected(node))) {
      return node;
    }
  }
  return null;
}

function isInsideVirtualList(el) {
  var cur = el;
  var depth = 0;
  while (cur && depth < 10) {
    if (getTagLower(cur) === "yt-dynamic-virtual-list") return true;
    cur = cur.parentNode;
    depth += 1;
  }
  return false;
}

function stripAtPrefix(s) {
  return s && s.charAt(0) === "@" ? s.slice(1) : s;
}

function stripEllipsis(s) {
  return s.replace(/(?:\.\.\.|…)+$/, "").trim();
}

function scoreCommentMatch(normAuthor, normBody, normTime, entry) {
  if (!entry || typeof entry !== "object") return -1000;
  var eAuthor = normalizeCommentText(entry.authorText);
  var eBody = normalizeCommentText(entry.bodyText);
  var eTime = normalizeCommentText(entry.timeText);

  var score = 0;
  var authorConflict = false;
  var bodyConflict = false;

  if (normAuthor && eAuthor) {
    var a1 = stripAtPrefix(normAuthor);
    var a2 = stripAtPrefix(eAuthor);
    if (normAuthor === eAuthor) {
      score += 100;
    } else if (a1 === a2) {
      score += 90;
    } else if (normAuthor.indexOf(eAuthor) === 0 || (a2.length >= 2 && a1.indexOf(a2) === 0)) {
      score += 75;
    } else if (eAuthor.indexOf(normAuthor) === 0 || (a1.length >= 2 && a2.indexOf(a1) === 0)) {
      score += 70;
    } else {
      authorConflict = true;
      score -= 100;
    }
  }

  if (normBody && eBody) {
    var b1 = stripEllipsis(normBody);
    var b2 = stripEllipsis(eBody);
    if (normBody === eBody) {
      score += 80;
    } else if (b1 && b2 && b1 === b2) {
      score += 70;
    } else if (b1.length >= 8 && b2.indexOf(b1) === 0) {
      score += 50;
    } else if (b2.length >= 8 && b1.indexOf(b2) === 0) {
      score += 50;
    } else if (b1.length >= 15 && b2.indexOf(b1) !== -1) {
      score += 40;
    } else if (b2.length >= 15 && b1.indexOf(b2) !== -1) {
      score += 40;
    } else {
      bodyConflict = true;
      score -= 50;
    }
  } else if (!normBody && !eBody) {
    score += 30;
  }

  if (normTime && eTime) {
    if (normTime === eTime) {
      score += 20;
    } else if (normTime.indexOf(eTime) !== -1 || eTime.indexOf(normTime) !== -1) {
      score += 10;
    }
  } else if (normAuthor && eTime && normAuthor.indexOf(eTime) !== -1) {
    score += 10;
  }

  if (authorConflict && bodyConflict) return -1000;
  return score;
}

export function matchCommentGifEntry(authorText, bodyText, timeText, entries) {
  if (!Array.isArray(entries) || !entries.length) return null;
  var normAuthor = normalizeCommentText(authorText);
  var normBody = normalizeCommentText(bodyText);
  var normTime = normalizeCommentText(timeText);

  var bestEntry = null;
  var bestScore = -999;
  var secondScore = -999;

  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    if (!entry || !entry.url) continue;
    var s = scoreCommentMatch(normAuthor, normBody, normTime, entry);
    if (s > bestScore) {
      secondScore = bestScore;
      bestScore = s;
      bestEntry = entry;
    } else if (s > secondScore) {
      secondScore = s;
    }
  }

  if (bestEntry && bestScore >= 100 && bestScore > secondScore) {
    return bestEntry;
  }
  if (bestEntry && bestScore >= 80 && bestScore > secondScore) {
    return bestEntry;
  }
  if (entries.length === 1 && entries[0] && entries[0].url && bestScore >= 0) {
    return entries[0];
  }
  return null;
}

function queryFirst(el, selectors) {
  if (!el || typeof el.querySelector !== "function") return null;
  for (var i = 0; i < selectors.length; i++) {
    try {
      var found = el.querySelector(selectors[i]);
      if (found) return found;
    } catch (e) {}
  }
  return null;
}

function readCommentDomFields(commentEl, slotEl) {
  var authorEl = queryFirst(commentEl, [
    '[idomkey="author-text"]',
    "#author-text",
    '[idomkey="author-name"]',
    ".author-text",
  ]);
  var timeEl = queryFirst(commentEl, [
    '[idomkey="published-time-text"]',
    "#published-time-text",
    ".published-time-text",
  ]);
  var bodyEl = queryFirst(commentEl, [
    '[idomkey="content-text"]',
    "#content-text",
    ".content-text",
  ]);

  if (!bodyEl && !authorEl) {
    var contentDivs = [];
    var direct = getDirectElementChildren(commentEl);
    for (var i = 0; i < direct.length; i++) {
      var child = direct[i];
      if (child === slotEl) continue;
      if (getTagLower(child) !== "div") continue;
      if (readAttr(child, "idomkey") === "comment-footer") continue;
      contentDivs.push(child);
    }
    if (contentDivs.length >= 2) {
      authorEl = contentDivs[0];
      bodyEl = typeof contentDivs[1].querySelector === "function"
        ? contentDivs[1].querySelector("yt-formatted-string") || contentDivs[1]
        : contentDivs[1];
    } else if (contentDivs.length === 1) {
      var single = contentDivs[0];
      var singleFmt = typeof single.querySelector === "function" ? single.querySelector("yt-formatted-string") : null;
      bodyEl = singleFmt && singleFmt !== slotEl ? singleFmt : single;
    }
  } else if (!bodyEl) {
    var directBody = getDirectElementChildren(commentEl);
    for (var j = 0; j < directBody.length; j++) {
      var bChild = directBody[j];
      if (bChild === slotEl || bChild === authorEl) continue;
      if (getTagLower(bChild) !== "div") continue;
      if (readAttr(bChild, "idomkey") === "comment-footer") continue;
      if (typeof bChild.querySelector === "function") {
        var innerFmt = bChild.querySelector("yt-formatted-string");
        if (innerFmt && innerFmt !== slotEl && innerFmt !== authorEl) {
          bodyEl = innerFmt;
          break;
        }
      }
    }
  }

  return {
    authorText: authorEl ? String(authorEl.textContent || "") : "",
    bodyText: bodyEl ? String(bodyEl.textContent || "") : "",
    timeText: timeEl ? String(timeEl.textContent || "") : "",
  };
}

function readVideoIdFromHash(win) {
  try {
    var hash = win && win.location && typeof win.location.hash === "string" ? win.location.hash : "";
    if (!hash) return "";
    var match = /[?&]v=([^&#]+)/.exec(hash);
    return match ? decodeURIComponent(match[1]) : "";
  } catch (e) {
    return "";
  }
}

function resolveCurrentVideoId() {
  var id = "";
  if (depsRef && typeof depsRef.getCurrentVideoId === "function") {
    try {
      id = depsRef.getCurrentVideoId() || "";
    } catch (e) {}
  } else if (typeof getCurrentVideoId === "function") {
    try {
      id = getCurrentVideoId() || "";
    } catch (e) {}
  }
  if (!id) {
    id = readVideoIdFromHash(getWin());
  }
  return id || "";
}

function checkIsWatchPage() {
  var win = getWin();
  var doc = getDoc();
  var fn = depsRef && typeof depsRef.isWatchPageActive === "function" ? depsRef.isWatchPageActive : isWatchPageActive;
  if (typeof fn === "function") {
    try {
      return !!fn(win, doc);
    } catch (e) {}
  }
  var hash = win && win.location && typeof win.location.hash === "string" ? win.location.hash : "";
  return /^#\/watch(?:[?&]|$)/i.test(hash);
}

function ensureStyleInjected(doc) {
  var setter = depsRef && typeof depsRef.setStyle === "function" ? depsRef.setStyle : setStyle;
  if (typeof setter === "function") {
    try {
      setter(GIF_COMMENTS_STYLE_ID, GIF_COMMENTS_CSS, doc);
    } catch (e) {}
  }
}

function removeInjectedStyle(doc) {
  var remover = depsRef && typeof depsRef.removeStyle === "function" ? depsRef.removeStyle : removeStyle;
  if (typeof remover === "function") {
    try {
      remover(GIF_COMMENTS_STYLE_ID, doc);
    } catch (e) {}
  }
}

function pushTokenToRing(token) {
  if (!token || typeof token !== "string") return;
  for (var i = 0; i < tokenRing.length; i++) {
    if (tokenRing[i] === token) {
      tokenRing.splice(i, 1);
      break;
    }
  }
  tokenRing.push(token);
  while (tokenRing.length > TOKEN_RING_MAX) {
    tokenRing.shift();
  }
}

function parseContinuationFromBody(body) {
  if (typeof body !== "string" || body.indexOf('"continuation"') === -1) return "";
  try {
    var parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== "object") return "";
    var clientName = parsed.context && parsed.context.client && parsed.context.client.clientName;
    if (clientName === "WEB") return "";
    if (typeof parsed.continuation === "string" && parsed.continuation) {
      return parsed.continuation;
    }
  } catch (e) {}
  return "";
}

function isNextEndpointUrl(url) {
  var s = String(url || "");
  return s.indexOf("/youtubei/v1/next") !== -1;
}

function resolveReplayUrl(win) {
  var loc = win && win.location;
  if (!loc || !loc.hostname) return "/youtubei/v1/next?prettyPrint=false";
  var host = String(loc.hostname).toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "youtube.com" ||
    host.slice(-12) === ".youtube.com" ||
    (win && (win.__axotubeProxyOrigin || win.__axotubeServiceUrl))
  ) {
    return "/youtubei/v1/next?prettyPrint=false";
  }
  return "https://www.youtube.com/youtubei/v1/next?prettyPrint=false";
}

function cacheEntry(entry) {
  if (!entry || !entry.url) return;
  if (entry.externalImageId) {
    gifCacheByImageId.set(entry.externalImageId, entry);
  }
  if (entry.commentId) {
    gifCacheByCommentId.set(entry.commentId, entry);
  }
}

function lookupCachedEntry(stub) {
  if (!stub) return null;
  if (stub.externalImageId && gifCacheByImageId.has(stub.externalImageId)) {
    return gifCacheByImageId.get(stub.externalImageId);
  }
  if (stub.commentId && gifCacheByCommentId.has(stub.commentId)) {
    return gifCacheByCommentId.get(stub.commentId);
  }
  return null;
}

function addCurrentVideoEntry(entry) {
  if (!entry || !entry.url) return;
  var key = entry.externalImageId || (entry.commentId ? "c:" + entry.commentId : "u:" + entry.url);
  if (currentVideoEntryKeys[key]) {
    for (var i = 0; i < currentVideoEntries.length; i++) {
      var cur = currentVideoEntries[i];
      var curKey = cur.externalImageId || (cur.commentId ? "c:" + cur.commentId : "u:" + cur.url);
      if (curKey === key) {
        if (!cur.authorText && entry.authorText) cur.authorText = entry.authorText;
        if (!cur.bodyText && entry.bodyText) cur.bodyText = entry.bodyText;
        if (!cur.timeText && entry.timeText) cur.timeText = entry.timeText;
        return;
      }
    }
    return;
  }
  if (currentVideoEntries.length >= MAX_ENTRIES_PER_VIDEO) {
    var removed = currentVideoEntries.shift();
    if (removed) {
      var rmKey = removed.externalImageId || (removed.commentId ? "c:" + removed.commentId : "u:" + removed.url);
      delete currentVideoEntryKeys[rmKey];
    }
  }
  currentVideoEntryKeys[key] = true;
  currentVideoEntries.push(entry);
}

function mergeStubWithEntry(stub, entry) {
  var merged = {
    url: entry.url,
    width: entry.width || 0,
    height: entry.height || 0,
    aspectRatio: entry.aspectRatio || 0,
    externalImageId: entry.externalImageId || stub.externalImageId || "",
    commentId: entry.commentId || stub.commentId || "",
    authorText: entry.authorText || stub.authorText || "",
    bodyText: entry.bodyText || stub.bodyText || "",
    timeText: entry.timeText || stub.timeText || "",
  };
  return merged;
}

function correlateStubsAndAttachments(stubs, attachments) {
  var byImageId = Object.create(null);
  var byCommentId = Object.create(null);
  var i;
  for (i = 0; i < stubs.length; i++) {
    var st = stubs[i];
    if (st.externalImageId) byImageId[st.externalImageId] = st;
    if (st.commentId) byCommentId[st.commentId] = st;
  }
  for (i = 0; i < attachments.length; i++) {
    var att = attachments[i];
    var matchedStub =
      (att.externalImageId && byImageId[att.externalImageId]) ||
      (att.commentId && byCommentId[att.commentId]) ||
      null;
    var finalEntry = matchedStub ? mergeStubWithEntry(matchedStub, att) : att;
    cacheEntry(finalEntry);
    addCurrentVideoEntry(finalEntry);
  }
}

function pickReplayToken() {
  for (var i = tokenRing.length - 1; i >= 0; i--) {
    var tok = tokenRing[i];
    if (tok && !requestedTokens[tok]) return tok;
  }
  if (latestReloadToken && !requestedTokens[latestReloadToken]) {
    return latestReloadToken;
  }
  return "";
}

function replayWebContinuation(token, stubsForBatch) {
  if (!token || requestedTokens[token]) return;
  var win = getWin();
  var fetchFn =
    depsRef && typeof depsRef.fetch === "function"
      ? depsRef.fetch
      : origFetchFn || (win && typeof win.fetch === "function" ? win.fetch : null);
  if (typeof fetchFn !== "function") return;

  requestedTokens[token] = true;
  var reqGen = stateGeneration;
  var reqVideoId = activeVideoId;
  var url = resolveReplayUrl(win);
  var activeHl = "en";
  var activeGl = "US";
  try {
    if (win && win.ytcfg && typeof win.ytcfg.get === "function") {
      var cfgHl = win.ytcfg.get("HL");
      var cfgGl = win.ytcfg.get("GL");
      if (typeof cfgHl === "string" && cfgHl) activeHl = cfgHl;
      if (typeof cfgGl === "string" && cfgGl) activeGl = cfgGl;
    } else if (win && win.document && win.document.documentElement && win.document.documentElement.lang) {
      activeHl = String(win.document.documentElement.lang);
    }
  } catch (locErr) {}
  var body = JSON.stringify({
    context: {
      client: {
        clientName: "WEB",
        clientVersion: WEB_CLIENT_VERSION,
        hl: activeHl,
        gl: activeGl,
      },
    },
    continuation: token,
  });

  var promise;
  try {
    promise = fetchFn.call(win, url, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
      },
      body: body,
    });
  } catch (e) {
    return;
  }
  if (!promise || typeof promise.then !== "function") return;

  promise.then(
    function (res) {
      if (!initialized || reqGen !== stateGeneration || reqVideoId !== activeVideoId) return;
      if (!res || (typeof res.ok === "boolean" && !res.ok)) return;
      if (typeof res.json !== "function") return;
      return res.json().then(function (webJson) {
        if (!initialized || reqGen !== stateGeneration || reqVideoId !== activeVideoId) return;
        var attachments = extractWebGifAttachments(webJson);
        if (!attachments.length) return;
        correlateStubsAndAttachments(currentVideoStubs.concat(stubsForBatch || []), attachments);
        scheduleScan();
      });
    },
    function () {
      // Ignore network/abort errors cleanly on low-power TVs.
    }
  );
}

function onApiResponse(json, rawText) {
  if (!initialized || !isFeatureEnabled()) return;
  syncVideoState();

  if (typeof rawText === "string") {
    if (
      rawText.indexOf("imageAttachmentViewModel") === -1 &&
      rawText.indexOf("commentImageAttachmentViewModel") === -1 &&
      rawText.indexOf("reloadContinuationData") === -1
    ) {
      return;
    }
  }

  var reloadTok = extractInitialCommentsContinuationToken(json);
  if (reloadTok) {
    latestReloadToken = reloadTok;
    pushTokenToRing(reloadTok);
  }

  var stubs = extractTvCommentGifStubs(json);
  if (!stubs.length) return;

  var missingAny = false;
  for (var i = 0; i < stubs.length; i++) {
    var stub = stubs[i];
    if (stub.unsupportedText) registerUnsupportedText(stub.unsupportedText);
    currentVideoStubs.push(stub);
    var cached = lookupCachedEntry(stub);
    if (cached) {
      addCurrentVideoEntry(mergeStubWithEntry(stub, cached));
    } else {
      missingAny = true;
    }
  }
  if (currentVideoStubs.length > MAX_ENTRIES_PER_VIDEO * 2) {
    currentVideoStubs = currentVideoStubs.slice(-MAX_ENTRIES_PER_VIDEO);
  }

  if (!missingAny) {
    scheduleScan();
    return;
  }

  var token = pickReplayToken();
  if (token) {
    replayWebContinuation(token, stubs);
  }
}

function unloadImageEl(img) {
  if (!img) return;
  try {
    img.src = "";
  } catch (e) {}
  dropAttr(img, GIF_LOADED_ATTR);
}

function unloadAllGifs(docOverride) {
  var doc = docOverride || getDoc();
  if (!doc || typeof doc.querySelectorAll !== "function") return;
  var i;

  var imgs = doc.querySelectorAll("." + IMG_CLASS);
  for (i = 0; imgs && i < imgs.length; i++) {
    unloadImageEl(imgs[i]);
    dropAttr(imgs[i], GIF_SRC_ATTR);
  }

  var wraps = doc.querySelectorAll("." + WRAP_CLASS);
  for (i = 0; wraps && i < wraps.length; i++) {
    var wrap = wraps[i];
    if (wrap && wrap.parentNode && typeof wrap.parentNode.removeChild === "function") {
      try {
        wrap.parentNode.removeChild(wrap);
      } catch (e) {}
    }
  }

  var slots = doc.querySelectorAll("[" + ORIG_TEXT_ATTR + "]");
  for (i = 0; slots && i < slots.length; i++) {
    var slot = slots[i];
    removeClass(slot, SLOT_CLASS);
    dropAttr(slot, ORIG_TEXT_ATTR);
    dropAttr(slot, GIF_URL_ATTR);
  }
}

function detachPanelObserver() {
  if (typeof unsubPanel === "function") {
    try {
      unsubPanel();
    } catch (e) {}
  }
  unsubPanel = null;
  observedPanel = null;
}

function attachPanelObserver(panel) {
  if (!panel || panel === observedPanel) return;
  detachPanelObserver();
  observedPanel = panel;
  var subFn = depsRef && typeof depsRef.subscribeElement === "function" ? depsRef.subscribeElement : subscribeElement;
  if (typeof subFn !== "function") return;
  unsubPanel = subFn(
    panel,
    function (mutations) {
      if (isOnlyNonPanelFocusMutation(mutations)) {
        if (currentVideoEntries.length > MAX_CONCURRENT_GIFS) {
          scheduleScan();
        }
        return;
      }
      scheduleScan();
    },
    {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "aria-hidden", "hidden"],
    }
  );
}

function panelHasUnsupportedGifText(panel) {
  if (!panel || typeof panel.querySelectorAll !== "function") return false;
  var nodes = panel.querySelectorAll("yt-formatted-string, yt-core-attributed-string");
  for (var i = 0; nodes && i < nodes.length; i++) {
    var node = nodes[i];
    if (!node) continue;
    var saved = readAttr(node, ORIG_TEXT_ATTR);
    if (typeof saved === "string" && saved && isKnownUnsupportedText(saved)) return true;
    if (isKnownUnsupportedText(readSlotTextWithoutInjected(node))) return true;
  }
  return false;
}

function findOpenCommentsPanels(doc, win) {
  var result = [];
  if (!doc || typeof doc.querySelectorAll !== "function") return result;
  var panels = doc.querySelectorAll(PANEL_SELECTOR);
  for (var i = 0; panels && i < panels.length; i++) {
    var panel = panels[i];
    if (!panel) continue;
    if (checkIsElementClosingOrHidden(panel, win)) continue;
    if (typeof panel.querySelector === "function") {
      if (
        panel.querySelector(COMMENT_SELECTOR) ||
        panel.querySelector("yt-dynamic-virtual-list") ||
        panelHasUnsupportedGifText(panel)
      ) {
        result.push(panel);
      }
    }
  }
  return result;
}

function ensureGifDom(doc, slot, entry, isDetailView) {
  if (!doc || !slot || !entry || !entry.url) return null;
  var wantDetail = !!isDetailView;
  var existingUrl = readAttr(slot, GIF_URL_ATTR);
  var existingWrap = typeof slot.querySelector === "function" ? slot.querySelector("." + WRAP_CLASS) : null;
  var existingImg = existingWrap && typeof existingWrap.querySelector === "function" ? existingWrap.querySelector("." + IMG_CLASS) : null;

  if (existingWrap && existingImg && existingUrl === entry.url) {
    if (wantDetail) addClass(existingWrap, DETAIL_WRAP_CLASS);
    else removeClass(existingWrap, DETAIL_WRAP_CLASS);
    if (!readAttr(existingImg, GIF_SRC_ATTR)) {
      writeAttr(existingImg, GIF_SRC_ATTR, entry.url);
    }
    return { wrap: existingWrap, img: existingImg };
  }

  if (existingWrap) {
    if (existingImg) unloadImageEl(existingImg);
    if (existingWrap.parentNode && typeof existingWrap.parentNode.removeChild === "function") {
      existingWrap.parentNode.removeChild(existingWrap);
    }
  }

  if (!readAttr(slot, ORIG_TEXT_ATTR)) {
    var origText = typeof slot.textContent === "string" ? slot.textContent : "";
    if (origText) writeAttr(slot, ORIG_TEXT_ATTR, origText);
  }
  addClass(slot, SLOT_CLASS);
  writeAttr(slot, GIF_URL_ATTR, entry.url);

  var wrap = doc.createElement("span");
  wrap.className = wantDetail ? WRAP_CLASS + " " + DETAIL_WRAP_CLASS : WRAP_CLASS;
  writeAttr(wrap, "aria-hidden", "true");
  var maxW = wantDetail ? DETAIL_MAX_W : LIST_MAX_W;
  var maxH = wantDetail ? DETAIL_MAX_H : LIST_MAX_H;
  var minBox = wantDetail ? 44 : 24;
  var ar = isFinitePositive(entry.aspectRatio)
    ? entry.aspectRatio
    : (isFinitePositive(entry.width) && isFinitePositive(entry.height) ? entry.width / entry.height : 0);
  if (ar > 0 && wrap.style) {
    var boxW = Math.round(maxH * ar);
    var boxH = maxH;
    if (boxW > maxW) {
      boxW = maxW;
      boxH = Math.max(minBox, Math.round(maxW / ar));
    }
    if (boxW >= minBox && boxH >= minBox) {
      wrap.style.width = boxW + "px";
      wrap.style.height = boxH + "px";
    }
  }

  var img = doc.createElement("img");
  img.className = IMG_CLASS;
  img.alt = "GIF comment";
  writeAttr(img, "decoding", "async");
  writeAttr(img, "draggable", "false");
  writeAttr(img, GIF_SRC_ATTR, entry.url);

  var badge = doc.createElement("span");
  badge.className = BADGE_CLASS;
  badge.textContent = "GIF";

  wrap.appendChild(img);
  wrap.appendChild(badge);
  slot.appendChild(wrap);
  return { wrap: wrap, img: img };
}

function safeRect(el) {
  if (!el || typeof el.getBoundingClientRect !== "function") return null;
  try {
    var r = el.getBoundingClientRect();
    if (!r || typeof r.top !== "number" || typeof r.bottom !== "number") return null;
    if (r.top === 0 && r.bottom === 0 && r.left === 0 && r.right === 0) return null;
    return r;
  } catch (e) {
    return null;
  }
}

function enforceConcurrentGifCap(panel, win, candidates) {
  var panelRect = safeRect(panel);
  var vpTop = panelRect ? panelRect.top : 0;
  var vpBottom = panelRect ? panelRect.bottom : (win && typeof win.innerHeight === "number" ? win.innerHeight : 1080);
  var vpCenter = (vpTop + vpBottom) / 2;

  var visible = [];
  var hidden = [];
  var i;

  for (i = 0; i < candidates.length; i++) {
    var item = candidates[i];
    var r = safeRect(item.commentEl) || safeRect(item.wrap);
    if (!r) {
      visible.push({ item: item, dist: i });
    } else if (r.bottom >= vpTop - VIEWPORT_MARGIN_PX && r.top <= vpBottom + VIEWPORT_MARGIN_PX) {
      var center = (r.top + r.bottom) / 2;
      visible.push({ item: item, dist: Math.abs(center - vpCenter) });
    } else {
      hidden.push(item);
    }
  }

  visible.sort(function (a, b) {
    return a.dist - b.dist;
  });

  for (i = 0; i < visible.length; i++) {
    var img = visible[i].item.img;
    if (i < MAX_CONCURRENT_GIFS) {
      var targetSrc = readAttr(img, GIF_SRC_ATTR);
      if (targetSrc && readAttr(img, GIF_LOADED_ATTR) !== "1") {
        img.src = targetSrc;
        writeAttr(img, GIF_LOADED_ATTR, "1");
      }
    } else if (readAttr(img, GIF_LOADED_ATTR) === "1" || img.src) {
      unloadImageEl(img);
    }
  }

  for (i = 0; i < hidden.length; i++) {
    var hiddenImg = hidden[i].img;
    if (readAttr(hiddenImg, GIF_LOADED_ATTR) === "1" || hiddenImg.src) {
      unloadImageEl(hiddenImg);
    }
  }
}

function scanCommentsPanel() {
  if (!initialized || !isFeatureEnabled()) return;
  syncVideoState();

  var doc = getDoc();
  var win = getWin();
  if (!doc) return;

  var openPanels = findOpenCommentsPanels(doc, win);
  if (!openPanels.length) {
    detachPanelObserver();
    unloadAllGifs(doc);
    return;
  }

  attachPanelObserver(openPanels[openPanels.length - 1]);
  if (!currentVideoEntries.length) {
    unloadAllGifs(doc);
    return;
  }

  var candidates = [];
  var handledSlots = [];

  for (var p = 0; p < openPanels.length; p++) {
    var panel = openPanels[p];
    var usedSingleFallback = false;
    var commentEls = typeof panel.querySelectorAll === "function" ? panel.querySelectorAll(COMMENT_SELECTOR) : [];

    for (var i = 0; commentEls && i < commentEls.length; i++) {
      var commentEl = commentEls[i];
      if (!commentEl) continue;
      var slot = findDirectUnsupportedSlot(commentEl) || findNestedUnsupportedSlot(commentEl);
      if (!slot) {
        var stale = findStaleSlot(commentEl);
        if (stale) cleanupSlot(stale);
        continue;
      }
      if (handledSlots.indexOf(slot) !== -1) continue;
      handledSlots.push(slot);

      var fields = readCommentDomFields(commentEl, slot);
      var entry = matchCommentGifEntry(fields.authorText, fields.bodyText, fields.timeText, currentVideoEntries);
      if (!entry) {
        cleanupSlot(slot);
        continue;
      }

      if (currentVideoEntries.length === 1 && !normalizeCommentText(fields.authorText) && !normalizeCommentText(fields.bodyText)) {
        if (usedSingleFallback) {
          cleanupSlot(slot);
          continue;
        }
        usedSingleFallback = true;
      }

      var isDetail = !isInsideVirtualList(slot);
      var created = ensureGifDom(doc, slot, entry, isDetail);
      if (created && created.img) {
        candidates.push({
          commentEl: commentEl,
          wrap: created.wrap,
          img: created.img,
        });
      }
    }

    // Fallback for Comment Details views rendered outside standard comment tags.
    var textNodes = typeof panel.querySelectorAll === "function"
      ? panel.querySelectorAll("yt-formatted-string, yt-core-attributed-string")
      : [];
    for (var t = 0; textNodes && t < textNodes.length; t++) {
      var tNode = textNodes[t];
      if (!tNode || handledSlots.indexOf(tNode) !== -1) continue;
      var savedTxt = readAttr(tNode, ORIG_TEXT_ATTR);
      var isUnsupported = (typeof savedTxt === "string" && savedTxt && isKnownUnsupportedText(savedTxt)) ||
        isKnownUnsupportedText(readSlotTextWithoutInjected(tNode));
      if (!isUnsupported) continue;
      handledSlots.push(tNode);

      var container = tNode.parentNode || panel;
      if (container && container.parentNode && container.parentNode !== panel) {
        container = container.parentNode;
      }
      var fallbackFields = readCommentDomFields(container, tNode);
      var fallbackEntry = matchCommentGifEntry(
        fallbackFields.authorText,
        fallbackFields.bodyText,
        fallbackFields.timeText,
        currentVideoEntries
      );
      if (!fallbackEntry && container !== panel) {
        var panelFields = readCommentDomFields(panel, tNode);
        fallbackEntry = matchCommentGifEntry(
          panelFields.authorText,
          panelFields.bodyText,
          panelFields.timeText,
          currentVideoEntries
        );
      }
      if (!fallbackEntry) {
        cleanupSlot(tNode);
        continue;
      }
      var fallbackDetail = !isInsideVirtualList(tNode);
      var fallbackCreated = ensureGifDom(doc, tNode, fallbackEntry, fallbackDetail);
      if (fallbackCreated && fallbackCreated.img) {
        candidates.push({
          commentEl: container,
          wrap: fallbackCreated.wrap,
          img: fallbackCreated.img,
        });
      }
    }
  }

  enforceConcurrentGifCap(openPanels[openPanels.length - 1], win, candidates);
}

function clearScheduledScan() {
  if (scanTimer === null) return;
  if (scanIsRaf && typeof cancelAnimationFrame === "function") {
    try {
      cancelAnimationFrame(scanTimer);
    } catch (e) {}
  } else if (typeof clearTimeout === "function") {
    try {
      clearTimeout(scanTimer);
    } catch (e) {}
  }
  scanTimer = null;
  scanIsRaf = false;
}

function scheduleScan() {
  if (!initialized || scanTimer !== null) return;
  var run = function () {
    scanTimer = null;
    scanIsRaf = false;
    scanCommentsPanel();
  };
  if (typeof requestAnimationFrame === "function") {
    scanIsRaf = true;
    scanTimer = requestAnimationFrame(run);
  } else if (typeof setTimeout === "function") {
    scanIsRaf = false;
    scanTimer = setTimeout(run, 16);
  } else {
    run();
  }
}

function isOnlyNonPanelFocusMutation(mutations) {
  if (!mutations || !mutations.length) return true;
  for (var i = 0; i < mutations.length; i++) {
    var m = mutations[i];
    if (!m) continue;
    if (m.type !== "attributes" || m.attributeName !== "class") {
      return false;
    }
    var target = m.target;
    var tag = getTagLower(target);
    if (
      tag === "ytlr-engagement-panel-section-list-renderer" ||
      tag === "ytlr-overlay-panel-renderer" ||
      tag === "ytlr-animated-overlay" ||
      tag === "yt-unified-overlay-stage" ||
      tag === "ytlr-popup-container"
    ) {
      return false;
    }
  }
  return true;
}

function resetVideoState(nextVideoId) {
  stateGeneration += 1;
  activeVideoId = nextVideoId || null;
  currentVideoStubs = [];
  currentVideoEntries = [];
  currentVideoEntryKeys = Object.create(null);
  requestedTokens = Object.create(null);
  tokenRing = [];
  latestReloadToken = "";
  clearScheduledScan();
  detachPanelObserver();
  unloadAllGifs(getDoc());
}

function syncVideoState() {
  var nextId = resolveCurrentVideoId();
  if (!checkIsWatchPage() && activeVideoId !== null) {
    resetVideoState(null);
    return;
  }
  if (nextId !== (activeVideoId || "")) {
    resetVideoState(nextId || null);
  }
}

function installNetworkInterceptors(win) {
  if (!win) return;
  wrappedWin = win;

  if (typeof win.fetch === "function" && !win.fetch.__axoGifCommentsWrapped) {
    origFetchFn = win.fetch;
    wrappedFetchFn = function gifCommentsFetch(input, init) {
      if (!initialized) return origFetchFn.apply(this, arguments);
      try {
        var url =
          input && typeof input === "object" && typeof input.url === "string"
            ? input.url
            : input && typeof input === "object" && typeof input.href === "string"
              ? input.href
              : String(input || "");
        if (isNextEndpointUrl(url) && init && typeof init.body === "string") {
          var tok = parseContinuationFromBody(init.body);
          if (tok) {
            syncVideoState();
            pushTokenToRing(tok);
          }
        }
      } catch (e) {}
      return origFetchFn.apply(this, arguments);
    };
    wrappedFetchFn.__axoGifCommentsWrapped = true;
    win.fetch = wrappedFetchFn;
  }

  var XHR = win.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    origXhrProto = XHR.prototype;
    if (typeof origXhrProto.open === "function" && !origXhrProto.open.__axoGifCommentsWrapped) {
      origXhrOpenFn = origXhrProto.open;
      wrappedXhrOpenFn = function gifCommentsXhrOpen(method, url) {
        if (!initialized) return origXhrOpenFn.apply(this, arguments);
        try {
          var u = String(url || "");
          if (isNextEndpointUrl(u)) {
            this.__axoGifMethod = String(method || "").toUpperCase();
            this.__axoGifUrl = u;
          } else {
            this.__axoGifMethod = "";
            this.__axoGifUrl = "";
          }
        } catch (e) {}
        return origXhrOpenFn.apply(this, arguments);
      };
      wrappedXhrOpenFn.__axoGifCommentsWrapped = true;
      origXhrProto.open = wrappedXhrOpenFn;
    }
    if (typeof origXhrProto.send === "function" && !origXhrProto.send.__axoGifCommentsWrapped) {
      origXhrSendFn = origXhrProto.send;
      wrappedXhrSendFn = function gifCommentsXhrSend(body) {
        if (!initialized) return origXhrSendFn.apply(this, arguments);
        try {
          if (this.__axoGifMethod === "POST" && isNextEndpointUrl(this.__axoGifUrl) && typeof body === "string") {
            var tok = parseContinuationFromBody(body);
            if (tok) {
              syncVideoState();
              pushTokenToRing(tok);
            }
          }
        } catch (e) {}
        return origXhrSendFn.apply(this, arguments);
      };
      wrappedXhrSendFn.__axoGifCommentsWrapped = true;
      origXhrProto.send = wrappedXhrSendFn;
    }
  }
}

function uninstallNetworkInterceptors() {
  if (wrappedWin && wrappedFetchFn && wrappedWin.fetch === wrappedFetchFn) {
    wrappedWin.fetch = origFetchFn;
  }
  if (origXhrProto) {
    if (wrappedXhrOpenFn && origXhrProto.open === wrappedXhrOpenFn) {
      origXhrProto.open = origXhrOpenFn;
    }
    if (wrappedXhrSendFn && origXhrProto.send === wrappedXhrSendFn) {
      origXhrProto.send = origXhrSendFn;
    }
  }
  wrappedWin = null;
  origFetchFn = null;
  wrappedFetchFn = null;
  origXhrProto = null;
  origXhrOpenFn = null;
  wrappedXhrOpenFn = null;
  origXhrSendFn = null;
  wrappedXhrSendFn = null;
}

export function clearGifCommentsCache() {
  gifCacheByImageId.clear();
  gifCacheByCommentId.clear();
  knownUnsupportedTexts[DEFAULT_UNSUPPORTED_TEXT] = true;
  currentVideoStubs = [];
  currentVideoEntries = [];
  currentVideoEntryKeys = Object.create(null);
  requestedTokens = Object.create(null);
  tokenRing = [];
  latestReloadToken = "";
}

export function initGifComments(deps) {
  if (initialized) return true;
  depsRef = deps && typeof deps === "object" ? deps : null;
  initialized = true;

  var win = getWin();
  var doc = getDoc();
  activeVideoId = resolveCurrentVideoId() || null;

  ensureStyleInjected(doc);
  installNetworkInterceptors(win);

  var regHook =
    depsRef && typeof depsRef.registerResponseHook === "function"
      ? depsRef.registerResponseHook
      : registerResponseHook;
  if (typeof regHook === "function") {
    var ret = regHook(onApiResponse, { name: "gifComments" });
    if (typeof ret === "function") unsubResponseHook = ret;
  }

  var subDomFn = depsRef && typeof depsRef.subscribeDom === "function" ? depsRef.subscribeDom : subscribeDom;
  if (typeof subDomFn === "function") {
    unsubDom = subDomFn(function (mutations) {
      if (isOnlyNonPanelFocusMutation(mutations)) return;
      scheduleScan();
    });
  }

  var subRouteFn = depsRef && typeof depsRef.subscribeRoute === "function" ? depsRef.subscribeRoute : subscribeRoute;
  if (typeof subRouteFn === "function") {
    unsubRoute = subRouteFn(function () {
      syncVideoState();
      if (checkIsWatchPage()) scheduleScan();
    });
  }

  var emitter = depsRef && depsRef.configChangeEmitter !== undefined ? depsRef.configChangeEmitter : configChangeEmitter;
  if (emitter && typeof emitter.addEventListener === "function") {
    configListener = function (event) {
      var key = event && event.detail && event.detail.key;
      if (key === "enableGifComments") {
        if (!isFeatureEnabled()) {
          unloadAllGifs(getDoc());
          detachPanelObserver();
        } else {
          scheduleScan();
        }
      }
    };
    emitter.addEventListener("configChange", configListener);
  }

  if (doc) scheduleScan();
  return true;
}

export function destroyGifComments() {
  initialized = false;
  stateGeneration += 1;
  clearScheduledScan();
  detachPanelObserver();

  if (typeof unsubResponseHook === "function") {
    try {
      unsubResponseHook();
    } catch (e) {}
  }
  unsubResponseHook = null;

  if (typeof unsubDom === "function") {
    try {
      unsubDom();
    } catch (e) {}
  }
  unsubDom = null;

  if (typeof unsubRoute === "function") {
    try {
      unsubRoute();
    } catch (e) {}
  }
  unsubRoute = null;

  var emitter = depsRef && depsRef.configChangeEmitter !== undefined ? depsRef.configChangeEmitter : configChangeEmitter;
  if (configListener && emitter && typeof emitter.removeEventListener === "function") {
    try {
      emitter.removeEventListener("configChange", configListener);
    } catch (e) {}
  }
  configListener = null;

  uninstallNetworkInterceptors();

  var doc = getDoc();
  unloadAllGifs(doc);
  removeInjectedStyle(doc);

  activeVideoId = null;
  currentVideoStubs = [];
  currentVideoEntries = [];
  currentVideoEntryKeys = Object.create(null);
  requestedTokens = Object.create(null);
  tokenRing = [];
  latestReloadToken = "";
  depsRef = null;
  return true;
}
