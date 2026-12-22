import { buildWebContext } from "../shared/innertubeClient.js";
// Creator-Hearted Comments Hydration for YouTube TV.
// Fetches signed-out WEB /youtubei/v1/next metadata to detect comments with
// TOOLBAR_HEART_STATE_HEARTED and heartActiveTooltip, caches per videoId bounded
// by getDeviceBudget().creatorHeartsCacheMax, and annotates matching TV
// commentRenderer payloads or rendered comment DOM elements without duplicating.
// Strictly ES5 / Chromium 47+ safe.
import { configRead } from "../config.js";
import { getDeviceBudget } from "../core/deviceBudget.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import { subscribeDom } from "../shared/domBus.js";
import { subscribeRoute } from "../shared/eventBus.js";

var DEFAULT_HEART_TOOLTIP = "Liked by creator";
var WEB_CLIENT_VERSION = "2.20261217.11.00";
var HEART_ATTR = "data-axotube-creator-heart";
var HEART_MARKER = " \u00b7 \u2764 ";
var COMMENT_DOM_SELECTOR =
  "ytlr-comment-renderer, ytlr-comment-detail-renderer, ytlr-comment-view-model";
var TIME_DOM_SELECTOR =
  ".published-time-text, [idomkey='published-time-text'], [idomkey='header-text'], .comment-header, .ytlr-comment-renderer__published-time";

var nativeJsonParse = JSON.parse;
var initialized = false;
var unsubResponseHook = null;
var unsubDom = null;
var unsubRoute = null;
var activeVideoId = "";
var inFlightByVideo = Object.create(null);
var destroyGen = 0;

// FIFO cache bounded by getDeviceBudget().creatorHeartsCacheMax.
var cacheMap = typeof Map === "function" ? new Map() : null;
var cacheObj = cacheMap ? null : Object.create(null);
var cacheKeys = cacheMap ? null : [];

function getCacheLimit() {
  if (typeof getDeviceBudget === "function") {
    try {
      var b = getDeviceBudget();
      if (b && typeof b.creatorHeartsCacheMax === "number" && b.creatorHeartsCacheMax > 0) {
        return b.creatorHeartsCacheMax;
      }
    } catch (e) {}
  }
  return 120;
}

function cacheGet(videoId) {
  if (cacheMap) return cacheMap.get(videoId);
  return cacheObj[videoId];
}

function cacheSet(videoId, value) {
  var limit = getCacheLimit();
  if (cacheMap) {
    cacheMap.set(videoId, value);
    while (cacheMap.size > limit) {
      var oldestKey = cacheMap.keys().next().value;
      cacheMap.delete(oldestKey);
    }
    return value;
  }
  if (cacheObj[videoId] === undefined) {
    cacheKeys.push(videoId);
  }
  cacheObj[videoId] = value;
  while (cacheKeys.length > limit) {
    var old = cacheKeys.shift();
    delete cacheObj[old];
  }
  return value;
}

function cacheClear() {
  if (cacheMap) {
    cacheMap.clear();
  } else {
    cacheObj = Object.create(null);
    cacheKeys = [];
  }
}

function isFeatureEnabled() {
  if (typeof configRead === "function") {
    try {
      return configRead("enableCreatorHearts") !== false;
    } catch (e) {
      return true;
    }
  }
  return true;
}

function extractYtText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node.simpleText === "string") return node.simpleText;
  if (typeof node.content === "string") return node.content;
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

function recordHeart(out, commentId, tooltip) {
  if (!commentId || typeof commentId !== "string") return;
  var label =
    typeof tooltip === "string" && tooltip.trim() ? tooltip.trim() : DEFAULT_HEART_TOOLTIP;
  out[commentId] = label;
}

function inspectCommentRendererForHeart(cr, out) {
  if (!cr || typeof cr !== "object") return;
  var cid = typeof cr.commentId === "string" ? cr.commentId : "";
  if (!cid) return;

  var toolbar =
    cr.toolbar ||
    (cr.actionButtons && cr.actionButtons.commentActionButtonsRenderer) ||
    null;
  if (toolbar) {
    var heartState =
      toolbar.heartState ||
      (toolbar.creatorHeart && toolbar.creatorHeart.creatorHeartRenderer && toolbar.creatorHeart.creatorHeartRenderer.isHearted
        ? "TOOLBAR_HEART_STATE_HEARTED"
        : "");
    if (heartState === "TOOLBAR_HEART_STATE_HEARTED") {
      var tip =
        toolbar.heartActiveTooltip ||
        (toolbar.creatorHeart &&
          toolbar.creatorHeart.creatorHeartRenderer &&
          (toolbar.creatorHeart.creatorHeartRenderer.heartedTooltip ||
            toolbar.creatorHeart.creatorHeartRenderer.unheartedTooltip)) ||
        DEFAULT_HEART_TOOLTIP;
      recordHeart(out, cid, tip);
    }
  }
}

function walkItemListForHearts(items, out) {
  if (!Array.isArray(items)) return;
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    if (!item || typeof item !== "object") continue;
    var thread = item.commentThreadRenderer;
    if (thread && typeof thread === "object") {
      var cr = thread.comment && thread.comment.commentRenderer;
      if (cr) inspectCommentRendererForHeart(cr, out);
      var replies =
        thread.replies &&
        thread.replies.commentRepliesRenderer &&
        thread.replies.commentRepliesRenderer.contents;
      if (Array.isArray(replies)) {
        for (var r = 0; r < replies.length; r++) {
          if (replies[r] && replies[r].commentRenderer) {
            inspectCommentRendererForHeart(replies[r].commentRenderer, out);
          }
        }
      }
    } else if (item.commentRenderer) {
      inspectCommentRendererForHeart(item.commentRenderer, out);
    }
  }
}

export function extractHeartedComments(webResponse) {
  var out = Object.create(null);
  if (!webResponse || typeof webResponse !== "object") return out;

  var updates = webResponse.frameworkUpdates;
  var mutations = updates && updates.entityBatchUpdate && updates.entityBatchUpdate.mutations;
  if (Array.isArray(mutations)) {
    var commentIdByKey = Object.create(null);
    var commentIdByToolbarKey = Object.create(null);
    var pendingByToolbarKey = Object.create(null);
    var i;

    for (i = 0; i < mutations.length; i++) {
      var m = mutations[i];
      if (!m || typeof m !== "object" || !m.payload || typeof m.payload !== "object") continue;
      var payload = m.payload;
      var entityKey = typeof m.entityKey === "string" ? m.entityKey : "";

      var cvm = payload.commentViewModel;
      if (cvm && typeof cvm === "object") {
        var vmCid = typeof cvm.commentId === "string" ? cvm.commentId : "";
        if (vmCid && typeof cvm.commentKey === "string" && cvm.commentKey) {
          commentIdByKey[cvm.commentKey] = vmCid;
        }
        if (vmCid && typeof cvm.toolbarStateKey === "string" && cvm.toolbarStateKey) {
          commentIdByToolbarKey[cvm.toolbarStateKey] = vmCid;
        }
        if (vmCid && cvm.toolbarState === "TOOLBAR_HEART_STATE_HEARTED") {
          recordHeart(out, vmCid, cvm.heartActiveTooltip);
        }
      }

      var cep = payload.commentEntityPayload;
      if (cep && typeof cep === "object") {
        var props = cep.properties || {};
        var cepKey = (typeof cep.key === "string" && cep.key) || entityKey;
        var cepCid =
          (typeof props.commentId === "string" && props.commentId) ||
          (typeof cep.commentId === "string" && cep.commentId) ||
          (cepKey && commentIdByKey[cepKey]) ||
          "";
        if (cepCid && cep.toolbar && typeof cep.toolbar === "object") {
          if (cep.toolbar.heartState === "TOOLBAR_HEART_STATE_HEARTED") {
            recordHeart(out, cepCid, cep.toolbar.heartActiveTooltip);
          }
        }
        var tbStateKey =
          (cep.toolbar && typeof cep.toolbar.key === "string" && cep.toolbar.key) ||
          (typeof cep.toolbarStateKey === "string" && cep.toolbarStateKey) ||
          "";
        if (cepCid && tbStateKey) {
          commentIdByToolbarKey[tbStateKey] = cepCid;
        }
        if (cepCid && props.toolbarState === "TOOLBAR_HEART_STATE_HEARTED") {
          recordHeart(out, cepCid, props.heartActiveTooltip);
        }
      }

      var tb =
        payload.engagementToolbarStateEntityPayload ||
        payload.toolbarStateEntityPayload;
      if (tb && typeof tb === "object") {
        var tbKey = (typeof tb.key === "string" && tb.key) || entityKey;
        var heartState = tb.heartState;
        if (heartState === "TOOLBAR_HEART_STATE_HEARTED") {
          var tip = tb.heartActiveTooltip || DEFAULT_HEART_TOOLTIP;
          var directCid =
            (typeof tb.commentId === "string" && tb.commentId) ||
            (tbKey && commentIdByToolbarKey[tbKey]) ||
            "";
          if (directCid) {
            recordHeart(out, directCid, tip);
          } else if (tbKey) {
            pendingByToolbarKey[tbKey] = tip;
          }
        }
      }
    }

    var pendingKeys = Object.keys(pendingByToolbarKey);
    for (i = 0; i < pendingKeys.length; i++) {
      var pk = pendingKeys[i];
      var resolvedCid = commentIdByToolbarKey[pk];
      if (resolvedCid && !out[resolvedCid]) {
        recordHeart(out, resolvedCid, pendingByToolbarKey[pk]);
      }
    }
  }

  var cont = webResponse.continuationContents;
  if (cont && cont.itemSectionContinuation && Array.isArray(cont.itemSectionContinuation.contents)) {
    walkItemListForHearts(cont.itemSectionContinuation.contents, out);
  }

  var endpoints = webResponse.onResponseReceivedEndpoints;
  if (Array.isArray(endpoints)) {
    for (var e = 0; e < endpoints.length; e++) {
      var ep = endpoints[e];
      if (!ep || typeof ep !== "object") continue;
      if (
        ep.appendContinuationItemsAction &&
        Array.isArray(ep.appendContinuationItemsAction.continuationItems)
      ) {
        walkItemListForHearts(ep.appendContinuationItemsAction.continuationItems, out);
      }
      if (
        ep.reloadContinuationItemsCommand &&
        Array.isArray(ep.reloadContinuationItemsCommand.continuationItems)
      ) {
        walkItemListForHearts(ep.reloadContinuationItemsCommand.continuationItems, out);
      }
    }
  }

  return out;
}

function appendHeartText(existing, tooltip) {
  var tip =
    typeof tooltip === "string" && tooltip.trim() ? tooltip.trim() : DEFAULT_HEART_TOOLTIP;
  var base = typeof existing === "string" ? existing : "";
  var suffix = HEART_MARKER + tip;
  if (base.indexOf("\u2764") !== -1) {
    return base;
  }
  return base ? base + suffix : "\u2764 " + tip;
}

export function annotateCommentNode(node, tooltip) {
  if (!node || typeof node !== "object") return false;
  var tip =
    typeof tooltip === "string" && tooltip.trim() ? tooltip.trim() : DEFAULT_HEART_TOOLTIP;

  // Case 1: InnerTube commentRenderer object
  if (
    typeof node.commentId === "string" ||
    node.publishedTimeText !== undefined ||
    node.authorText !== undefined
  ) {
    if (node.__axotubeHeartAnnotated) return false;
    var ptt = node.publishedTimeText;
    if (ptt && typeof ptt === "object") {
      if (typeof ptt.simpleText === "string") {
        var nextSimple = appendHeartText(ptt.simpleText, tip);
        if (nextSimple === ptt.simpleText) return false;
        ptt.simpleText = nextSimple;
        node.__axotubeHeartAnnotated = true;
        return true;
      }
      if (Array.isArray(ptt.runs)) {
        var joined = extractYtText(ptt);
        if (joined.indexOf("\u2764") !== -1) return false;
        ptt.runs.push({ text: HEART_MARKER + tip });
        node.__axotubeHeartAnnotated = true;
        return true;
      }
    }
    if (typeof ptt === "string") {
      var nextStr = appendHeartText(ptt, tip);
      if (nextStr === ptt) return false;
      node.publishedTimeText = nextStr;
      node.__axotubeHeartAnnotated = true;
      return true;
    }
    node.publishedTimeText = { simpleText: "\u2764 " + tip };
    node.__axotubeHeartAnnotated = true;
    return true;
  }

  // Case 2: Rendered DOM comment element
  if (typeof node.getAttribute === "function" && node.getAttribute(HEART_ATTR) === "1") {
    return false;
  }
  var target = null;
  if (typeof node.querySelector === "function") {
    try {
      target = node.querySelector(TIME_DOM_SELECTOR);
    } catch (e) {}
  }
  if (!target) target = node;

  var currentText = typeof target.textContent === "string" ? target.textContent : "";
  if (currentText.indexOf("\u2764") !== -1) {
    if (typeof node.setAttribute === "function") {
      try { node.setAttribute(HEART_ATTR, "1"); } catch (e0) {}
    }
    return false;
  }
  target.textContent = appendHeartText(currentText, tip);
  if (typeof node.setAttribute === "function") {
    try { node.setAttribute(HEART_ATTR, "1"); } catch (e1) {}
  }
  return true;
}

function annotateResponseComments(resp, heartsMap) {
  if (!resp || typeof resp !== "object" || !heartsMap) return 0;
  var count = 0;

  function visitItems(items) {
    if (!Array.isArray(items)) return;
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (!item || typeof item !== "object") continue;
      var cr = null;
      if (item.commentThreadRenderer && item.commentThreadRenderer.comment) {
        cr = item.commentThreadRenderer.comment.commentRenderer;
        if (cr && cr.commentId && heartsMap[cr.commentId]) {
          if (annotateCommentNode(cr, heartsMap[cr.commentId])) count++;
        }
        var replies =
          item.commentThreadRenderer.replies &&
          item.commentThreadRenderer.replies.commentRepliesRenderer &&
          item.commentThreadRenderer.replies.commentRepliesRenderer.contents;
        if (Array.isArray(replies)) {
          for (var r = 0; r < replies.length; r++) {
            var rcr = replies[r] && replies[r].commentRenderer;
            if (rcr && rcr.commentId && heartsMap[rcr.commentId]) {
              if (annotateCommentNode(rcr, heartsMap[rcr.commentId])) count++;
            }
          }
        }
      } else if (item.commentRenderer) {
        cr = item.commentRenderer;
        if (cr && cr.commentId && heartsMap[cr.commentId]) {
          if (annotateCommentNode(cr, heartsMap[cr.commentId])) count++;
        }
      }
    }
  }

  var cont = resp.continuationContents;
  if (cont && cont.itemSectionContinuation && Array.isArray(cont.itemSectionContinuation.contents)) {
    visitItems(cont.itemSectionContinuation.contents);
  }
  var endpoints = resp.onResponseReceivedEndpoints;
  if (Array.isArray(endpoints)) {
    for (var e = 0; e < endpoints.length; e++) {
      var ep = endpoints[e];
      if (!ep || typeof ep !== "object") continue;
      if (ep.appendContinuationItemsAction) {
        visitItems(ep.appendContinuationItemsAction.continuationItems);
      }
      if (ep.reloadContinuationItemsCommand) {
        visitItems(ep.reloadContinuationItemsCommand.continuationItems);
      }
    }
  }
  return count;
}

function annotateDomComments(heartsMap) {
  if (!heartsMap || typeof document === "undefined" || !document || typeof document.querySelectorAll !== "function") {
    return 0;
  }
  var nodes;
  try {
    nodes = document.querySelectorAll(COMMENT_DOM_SELECTOR);
  } catch (e) {
    return 0;
  }
  var count = 0;
  for (var i = 0; i < nodes.length; i++) {
    var el = nodes[i];
    if (!el || typeof el.getAttribute !== "function") continue;
    var cid = el.getAttribute("data-comment-id") || el.getAttribute("comment-id") || "";
    if (cid && heartsMap[cid]) {
      if (annotateCommentNode(el, heartsMap[cid])) count++;
    }
  }
  return count;
}

function extractVideoIdFromHash() {
  try {
    var loc =
      (typeof window !== "undefined" && window && window.location) ||
      (typeof location !== "undefined" ? location : null);
    var hash = (loc && loc.hash) || "";
    var m = /[?&]v=([A-Za-z0-9_-]{11})/.exec(hash);
    return m ? m[1] : "";
  } catch (e) {
    return "";
  }
}

function fetchCreatorHeartsForVideo(videoId, continuation) {
  if (!videoId || typeof fetch !== "function") return Promise.resolve(null);
  var existing = cacheGet(videoId);
  if (existing) return Promise.resolve(existing);
  if (inFlightByVideo[videoId]) return inFlightByVideo[videoId];

  var body = {
    context: buildWebContext({ clientVersion: WEB_CLIENT_VERSION }),
    videoId: videoId,
  };
  if (continuation) {
    body.continuation = continuation;
  }

  var gen = destroyGen;
  var promise = fetch("/youtubei/v1/next", {
    method: "POST",
    credentials: "omit",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  })
    .then(function (res) {
      if (!res || !res.ok) return null;
      return res.text();
    })
    .then(function (rawText) {
      if (gen !== destroyGen || !initialized) return null;
      if (!rawText || typeof rawText !== "string") return null;
      var parsed = nativeJsonParse(rawText);
      var hearts = extractHeartedComments(parsed);
      cacheSet(videoId, hearts);
      if (videoId === activeVideoId) {
        annotateDomComments(hearts);
      }
      return hearts;
    })
    .catch(function () {
      return null;
    })
    .then(function (result) {
      delete inFlightByVideo[videoId];
      return result;
    });

  inFlightByVideo[videoId] = promise;
  return promise;
}

function onPipelineResponse(resp) {
  if (!isFeatureEnabled() || !resp || typeof resp !== "object") return;
  var vid =
    (resp.currentVideoEndpoint &&
      resp.currentVideoEndpoint.watchEndpoint &&
      resp.currentVideoEndpoint.watchEndpoint.videoId) ||
    activeVideoId ||
    extractVideoIdFromHash();
  if (!vid) return;
  activeVideoId = vid;

  var cached = cacheGet(vid);
  if (cached) {
    annotateResponseComments(resp, cached);
    return;
  }

  if (resp.continuationContents && resp.continuationContents.itemSectionContinuation) {
    fetchCreatorHeartsForVideo(vid);
  }
}

export function initCreatorHearts() {
  if (initialized) return;
  initialized = true;
  activeVideoId = extractVideoIdFromHash();

  if (typeof registerResponseHook === "function") {
    unsubResponseHook = registerResponseHook(onPipelineResponse, {
      name: "creatorHearts",
      priority: 40,
    });
  }

  if (typeof subscribeRoute === "function") {
    unsubRoute = subscribeRoute(function () {
      var nextVid = extractVideoIdFromHash();
      if (nextVid && nextVid !== activeVideoId) {
        activeVideoId = nextVid;
      }
    });
  }

  if (typeof subscribeDom === "function") {
    unsubDom = subscribeDom(
      function () {
        if (!isFeatureEnabled() || !activeVideoId) return;
        var cached = cacheGet(activeVideoId);
        if (cached) {
          annotateDomComments(cached);
        }
      },
      { debounceMs: 120, ignoreFocusClass: true }
    );
  }
}

export function destroyCreatorHearts() {
  if (!initialized) return;
  initialized = false;
  destroyGen += 1;
  if (typeof unsubResponseHook === "function") {
    try { unsubResponseHook(); } catch (e) {}
    unsubResponseHook = null;
  }
  if (typeof unsubRoute === "function") {
    try { unsubRoute(); } catch (e) {}
    unsubRoute = null;
  }
  if (typeof unsubDom === "function") {
    try { unsubDom(); } catch (e) {}
    unsubDom = null;
  }
  inFlightByVideo = Object.create(null);
  cacheClear();
  activeVideoId = "";
}
