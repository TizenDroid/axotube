// Pure response parsing, URL safety checks, and comment-to-GIF matching (ES5-safe).
import { TRUSTED_HTTP_HOST_SUFFIXES, TRUSTED_HTTP_HOSTS } from "./styles.js";

export function isFinitePositive(n) {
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

export function normalizeUnsupportedKey(text) {
  return normalizeCommentText(text).replace(/\.+$/, "");
}

export function extractYtText(node) {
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

export function isSafeImageUrl(rawUrl) {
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

export function extractInitialCommentsContinuationToken(tvResponse) {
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
