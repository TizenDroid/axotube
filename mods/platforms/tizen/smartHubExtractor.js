// Samsung Smart Hub Preview suggestion extraction, filtering, payload builder, and actionData parser.
// Strictly ES5 / Chromium 38-47 safe.
import { getQueuedVideos } from "../../core/runtimeState.js";
import { getLockupThumbnails, isLockupShort } from "../../shared/lockupHelper.js";

export var MAX_PREVIEW_TILES = 12;

var VIDEO_ID_RE = /^[A-Za-z0-9_-]{6,20}$/;
var PLAYLIST_ID_RE = /^[A-Za-z0-9_-]{10,64}$/;

function readText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node.simpleText === "string") return node.simpleText;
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

function isAdNode(node) {
  if (!node || typeof node !== "object") return true;
  if (
    node.isAd ||
    node.adSlotRenderer ||
    node.adInfoRenderer ||
    node.promotedSparklesWebRenderer ||
    node.adBadgeViewModel ||
    node.adDisclosureBannerViewModel
  ) {
    return true;
  }
  if (typeof node.style === "string" && node.style.toUpperCase().indexOf("AD") !== -1) {
    // Guard against false positive on "DEFAULT" or "STANDARD"; match explicit AD tokens.
    if (/(^|_)AD($|_)/.test(node.style.toUpperCase())) return true;
  }
  if (node.onSelectCommand && (node.onSelectCommand.adUrl || node.onSelectCommand.adEndpoint)) {
    return true;
  }
  var lm = node.metadata && node.metadata.lockupMetadataViewModel;
  if (lm && (lm.adBadgeViewModel || lm.adDisclosureBannerViewModel)) {
    return true;
  }
  var lvOverlays =
    node.contentImage &&
    node.contentImage.thumbnailViewModel &&
    node.contentImage.thumbnailViewModel.overlays;
  if (Array.isArray(lvOverlays)) {
    for (var o = 0; o < lvOverlays.length; o++) {
      var ov = lvOverlays[o];
      if (ov && (ov.adBadgeViewModel || ov.adDisclosureBannerViewModel)) {
        return true;
      }
    }
  }
  var lvRows =
    lm &&
    lm.metadata &&
    lm.metadata.contentMetadataViewModel &&
    lm.metadata.contentMetadataViewModel.metadataRows;
  if (Array.isArray(lvRows)) {
    for (var r = 0; r < lvRows.length; r++) {
      var row = lvRows[r];
      if (!row || typeof row !== "object") continue;
      if (row.adBadgeViewModel || row.adDisclosureBannerViewModel) return true;
      if (Array.isArray(row.metadataParts)) {
        for (var p = 0; p < row.metadataParts.length; p++) {
          var part = row.metadataParts[p];
          if (part && (part.adBadgeViewModel || part.adDisclosureBannerViewModel)) return true;
        }
      }
    }
  }
  var badges = node.badges || (node.metadata && node.metadata.tileMetadataRenderer && node.metadata.tileMetadataRenderer.badges);
  if (Array.isArray(badges)) {
    for (var i = 0; i < badges.length; i++) {
      var b = badges[i];
      if (!b) continue;
      if (b.adBadgeViewModel || b.adDisclosureBannerViewModel) {
        return true;
      }
      if (b.metadataBadgeRenderer && b.metadataBadgeRenderer.style === "BADGE_STYLE_TYPE_AD") {
        return true;
      }
      var label =
        (b.metadataBadgeRenderer && b.metadataBadgeRenderer.label) ||
        (b.badgeRenderer && readText(b.badgeRenderer.label)) ||
        "";
      var upper = String(label).trim().toUpperCase();
      if (upper === "AD" || upper === "SPONSORED") return true;
    }
  }
  return false;
}

function isShortsNode(node) {
  if (!node || typeof node !== "object") return false;
  if (isLockupShort(node)) return true;
  if (typeof node.style === "string" && node.style.toUpperCase().indexOf("SHORTS") !== -1) {
    return true;
  }
  if (typeof node.contentType === "string") {
    var upperType = node.contentType.toUpperCase();
    if (upperType === "LOCKUP_CONTENT_TYPE_SHORT" || upperType.indexOf("SHORTS") !== -1) {
      return true;
    }
  }
  if (node.onSelectCommand && node.onSelectCommand.reelWatchEndpoint) {
    return true;
  }
  if (node.navigationEndpoint && node.navigationEndpoint.reelWatchEndpoint) {
    return true;
  }
  var overlays =
    node.thumbnailOverlays ||
    (node.header && node.header.tileHeaderRenderer && node.header.tileHeaderRenderer.thumbnailOverlays);
  if (Array.isArray(overlays)) {
    for (var i = 0; i < overlays.length; i++) {
      var ts = overlays[i] && overlays[i].thumbnailOverlayTimeStatusRenderer;
      if (ts && ts.style === "SHORTS") return true;
      var txt = ts && readText(ts.text);
      if (txt && txt.toUpperCase() === "SHORTS") return true;
    }
  }
  return false;
}

function extractSubtitleFromTileMeta(meta) {
  if (!meta || !Array.isArray(meta.lines)) return "";
  for (var i = 0; i < meta.lines.length; i++) {
    var line = meta.lines[i] && meta.lines[i].lineRenderer;
    if (!line || !Array.isArray(line.items)) continue;
    for (var j = 0; j < line.items.length; j++) {
      var item = line.items[j] && line.items[j].lineItemRenderer;
      var txt = item && readText(item.text);
      if (txt) return txt;
    }
  }
  return "";
}

function extractThumbnailUrl(node) {
  if (!node || typeof node !== "object") return "";
  var list =
    getLockupThumbnails(node) ||
    (node.header &&
      node.header.tileHeaderRenderer &&
      node.header.tileHeaderRenderer.thumbnail &&
      node.header.tileHeaderRenderer.thumbnail.thumbnails) ||
    (node.thumbnail && node.thumbnail.thumbnails) ||
    (Array.isArray(node.thumbnails) && node.thumbnails[0] && node.thumbnails[0].thumbnails) ||
    null;
  if (Array.isArray(list) && list.length > 0) {
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i] && typeof list[i].url === "string" && list[i].url) {
        return list[i].url;
      }
    }
  }
  return "";
}

function normalizePlaylistId(raw) {
  var pid = String(raw || "").trim();
  if (pid.indexOf("VL") === 0 && pid.length > 12) {
    pid = pid.slice(2);
  }
  return PLAYLIST_ID_RE.test(pid) ? pid : "";
}

export function extractPlaylistSuggestion(node, typeKey) {
  if (!node || typeof node !== "object") return null;
  if (isAdNode(node) || isShortsNode(node)) return null;

  var playlistId = "";
  var videoId = "";
  var title = "";
  var subtitle = "";

  var onSel = node.onSelectCommand || {};
  var navEp = node.navigationEndpoint || {};
  var cmdTap =
    node.rendererContext &&
    node.rendererContext.commandContext &&
    node.rendererContext.commandContext.onTap &&
    node.rendererContext.commandContext.onTap.innertubeCommand;

  var candidates = [
    node.playlistId,
    onSel.watchPlaylistEndpoint && onSel.watchPlaylistEndpoint.playlistId,
    onSel.watchEndpoint && onSel.watchEndpoint.playlistId,
    onSel.browseEndpoint && onSel.browseEndpoint.browseId,
    navEp.watchPlaylistEndpoint && navEp.watchPlaylistEndpoint.playlistId,
    navEp.watchEndpoint && navEp.watchEndpoint.playlistId,
    navEp.browseEndpoint && navEp.browseEndpoint.browseId,
    cmdTap && cmdTap.watchPlaylistEndpoint && cmdTap.watchPlaylistEndpoint.playlistId,
    cmdTap && cmdTap.watchEndpoint && cmdTap.watchEndpoint.playlistId,
    cmdTap && cmdTap.browseEndpoint && cmdTap.browseEndpoint.browseId,
  ];
  for (var i = 0; i < candidates.length; i++) {
    var cand = normalizePlaylistId(candidates[i]);
    if (cand) {
      playlistId = cand;
      break;
    }
  }
  if (!playlistId) return null;

  var rawVid =
    (onSel.watchEndpoint && onSel.watchEndpoint.videoId) ||
    (navEp.watchEndpoint && navEp.watchEndpoint.videoId) ||
    (cmdTap && cmdTap.watchEndpoint && cmdTap.watchEndpoint.videoId) ||
    "";
  rawVid = String(rawVid || "").trim();
  if (VIDEO_ID_RE.test(rawVid)) videoId = rawVid;

  if (typeKey === "lockupViewModel" || (node.metadata && node.metadata.lockupMetadataViewModel)) {
    var lm = node.metadata && node.metadata.lockupMetadataViewModel;
    title =
      (lm && lm.title && (typeof lm.title.content === "string" ? lm.title.content : readText(lm.title))) ||
      readText(node.title);
    var rows = lm && lm.metadata && lm.metadata.contentMetadataViewModel && lm.metadata.contentMetadataViewModel.metadataRows;
    if (Array.isArray(rows) && rows.length > 0) {
      var parts = rows[0] && rows[0].metadataParts;
      if (Array.isArray(parts) && parts.length > 0 && parts[0] && parts[0].text) {
        subtitle = typeof parts[0].text.content === "string" ? parts[0].text.content : readText(parts[0].text);
      }
    }
  } else if (typeKey === "tileRenderer" || (node.metadata && node.metadata.tileMetadataRenderer)) {
    var meta = node.metadata && node.metadata.tileMetadataRenderer;
    title = meta ? readText(meta.title) : readText(node.title);
    subtitle = meta ? extractSubtitleFromTileMeta(meta) : "";
  } else {
    title = readText(node.title);
    subtitle =
      readText(node.shortBylineText) ||
      readText(node.longBylineText) ||
      readText(node.videoCountShortText) ||
      readText(node.videoCountText) ||
      "";
  }

  title = String(title || "").trim();
  subtitle = String(subtitle || "").trim();
  if (!title) return null;

  var thumb = extractThumbnailUrl(node);
  var imageUrl = thumb || (videoId ? "https://i.ytimg.com/vi/" + videoId + "/mqdefault.jpg" : "");

  var out = {
    playlistId: playlistId,
    title: title,
    subtitle: subtitle,
    imageUrl: imageUrl,
  };
  if (videoId) out.videoId = videoId;
  return out;
}

export function extractVideoSuggestion(node, typeKey) {
  if (!node || typeof node !== "object") return null;
  if (isAdNode(node) || isShortsNode(node)) return null;

  var videoId = "";
  var title = "";
  var subtitle = "";

  if (typeKey === "lockupViewModel" || (node.metadata && node.metadata.lockupMetadataViewModel)) {
    var lm = node.metadata && node.metadata.lockupMetadataViewModel;
    var cmdWatch = node.rendererContext && node.rendererContext.commandContext && node.rendererContext.commandContext.onTap && node.rendererContext.commandContext.onTap.innertubeCommand && node.rendererContext.commandContext.onTap.innertubeCommand.watchEndpoint;
    videoId = node.contentId || (cmdWatch && cmdWatch.videoId) || "";
    title = (lm && lm.title && (typeof lm.title.content === "string" ? lm.title.content : readText(lm.title))) || readText(node.title);
    var rows = lm && lm.metadata && lm.metadata.contentMetadataViewModel && lm.metadata.contentMetadataViewModel.metadataRows;
    if (Array.isArray(rows) && rows.length > 0) {
      var parts = rows[0] && rows[0].metadataParts;
      if (Array.isArray(parts) && parts.length > 0 && parts[0] && parts[0].text) {
        subtitle = typeof parts[0].text.content === "string" ? parts[0].text.content : readText(parts[0].text);
      }
    }
  } else if (typeKey === "tileRenderer" || node.metadata) {
    var watchEp = node.onSelectCommand && node.onSelectCommand.watchEndpoint;
    videoId = (watchEp && watchEp.videoId) || node.contentId || "";
    var meta = node.metadata && node.metadata.tileMetadataRenderer;
    title = meta ? readText(meta.title) : readText(node.title);
    subtitle = meta ? extractSubtitleFromTileMeta(meta) : "";
  } else {
    var navWatch = node.navigationEndpoint && node.navigationEndpoint.watchEndpoint;
    videoId = node.videoId || (navWatch && navWatch.videoId) || "";
    title = readText(node.title);
    subtitle =
      readText(node.shortBylineText) ||
      readText(node.longBylineText) ||
      readText(node.ownerText) ||
      "";
  }

  videoId = String(videoId || "").trim();
  title = String(title || "").trim();
  subtitle = String(subtitle || "").trim();

  if (!videoId || !VIDEO_ID_RE.test(videoId)) return null;
  if (!title) return null;

  return {
    videoId: videoId,
    title: title,
    subtitle: subtitle,
    imageUrl: "https://i.ytimg.com/vi/" + videoId + "/mqdefault.jpg",
  };
}

function isSubscriptionsOrLibraryResponse(ctx) {
  if (!ctx || typeof ctx !== "object") return false;
  var meta = ctx.meta || {};
  var browseId = String(meta.browseId || "").trim();
  if (browseId === "FEsubscriptions" || browseId === "FElibrary") return true;
  var urlStr = String(meta.url || "");
  if (urlStr.indexOf("FEsubscriptions") !== -1 || urlStr.indexOf("FElibrary") !== -1) return true;
  var root = ctx.root;
  if (root && typeof root === "object") {
    var rootBrowseId =
      (root.contents &&
        root.contents.tvBrowseRenderer &&
        root.contents.tvBrowseRenderer.content &&
        root.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer &&
        root.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.browseId) ||
      root.browseId ||
      "";
    if (rootBrowseId === "FEsubscriptions" || rootBrowseId === "FElibrary") return true;
  }
  return false;
}

function makePreviewTile(item, position) {
  var actionObj = {};
  if (item.videoId && VIDEO_ID_RE.test(String(item.videoId))) {
    actionObj.videoId = String(item.videoId);
  }
  if (item.playlistId && PLAYLIST_ID_RE.test(String(item.playlistId))) {
    actionObj.playlistId = String(item.playlistId);
  }
  var fallbackImg = item.videoId
    ? "https://i.ytimg.com/vi/" + item.videoId + "/mqdefault.jpg"
    : "";
  return {
    title: String(item.title || ""),
    subtitle: String(item.subtitle || ""),
    image_url: item.imageUrl || fallbackImg,
    image_ratio: "16by9",
    action_data: JSON.stringify(actionObj),
    is_playable: true,
    position: position,
  };
}

function collectContinueWatching(deps) {
  var out = [];
  var seen = {};
  var d = deps && typeof deps === "object" ? deps : {};

  // 1. Currently playing video
  var player = typeof d.getCurrentPlayer === "function" ? d.getCurrentPlayer() : null;
  if (player && typeof player.getVideoData === "function") {
    try {
      var data = player.getVideoData();
      if (data && data.video_id && !seen[data.video_id]) {
        seen[data.video_id] = true;
        out.push({
          videoId: String(data.video_id),
          title: String(data.title || "Continue Watching"),
          subtitle: String(data.author || ""),
          imageUrl: "https://i.ytimg.com/vi/" + data.video_id + "/mqdefault.jpg",
        });
      }
    } catch (e) {}
  }

  // 2. Queued videos (Up Next)
  var win = d.window || (typeof window !== "undefined" ? window : null);
  var qState = (win && win.queuedVideos) || (typeof getQueuedVideos === "function" ? getQueuedVideos() : null);
  var queued = qState && Array.isArray(qState.videos)
    ? qState.videos
    : null;
  if (queued) {
    for (var i = 0; i < queued.length && out.length < 4; i++) {
      var entry = queued[i];
      var isLockup = !!(entry && entry.lockupViewModel);
      var tile = entry && (entry.lockupViewModel || entry.tileRenderer || entry);
      if (!tile) continue;
      var suggestion = extractVideoSuggestion(tile, isLockup ? "lockupViewModel" : "tileRenderer");
      if (suggestion && !seen[suggestion.videoId]) {
        seen[suggestion.videoId] = true;
        out.push(suggestion);
      }
    }
  }

  return out;
}

export function buildSmartHubPreviewPayload(suggestions, continueWatching, subscriptionsAndPlaylists) {
  var sections = [];
  var recList = Array.isArray(suggestions) ? suggestions : [];
  var cwList = Array.isArray(continueWatching) ? continueWatching : [];
  var subList = Array.isArray(subscriptionsAndPlaylists) ? subscriptionsAndPlaylists : [];

  if (cwList.length > 0) {
    var cwTiles = [];
    for (var c = 0; c < cwList.length && c < MAX_PREVIEW_TILES; c++) {
      cwTiles.push(makePreviewTile(cwList[c], c));
    }
    sections.push({
      title: "Continue Watching",
      position: sections.length,
      tiles: cwTiles,
    });
  }

  if (subList.length > 0) {
    var subTiles = [];
    for (var s = 0; s < subList.length && s < MAX_PREVIEW_TILES; s++) {
      subTiles.push(makePreviewTile(subList[s], s));
    }
    sections.push({
      title: "Subscriptions & Playlists",
      position: sections.length,
      tiles: subTiles,
    });
  }

  if (recList.length > 0) {
    var recTiles = [];
    for (var r = 0; r < recList.length && r < MAX_PREVIEW_TILES; r++) {
      recTiles.push(makePreviewTile(recList[r], r));
    }
    sections.push({
      title: "Recommended",
      position: sections.length,
      tiles: recTiles,
    });
  }

  return { sections: sections };
}

function parseActionDataInner(raw, depth) {
  if (!raw || depth > 6) return null;
  var obj = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }
  if (!obj || typeof obj !== "object") return null;

  if (Array.isArray(obj)) {
    for (var i = 0; i < obj.length; i++) {
      var item = parseActionDataInner(obj[i], depth + 1);
      if (item) return item;
    }
    return null;
  }

  var rawVid = typeof obj.videoId === "string" ? obj.videoId : (typeof obj.v === "string" ? obj.v : "");
  var rawPid = typeof obj.playlistId === "string"
    ? obj.playlistId
    : (typeof obj.p === "string" ? obj.p : (typeof obj.list === "string" ? obj.list : ""));

  var vid = String(rawVid || "").trim();
  var pid = String(rawPid || "").trim();
  var validVid = VIDEO_ID_RE.test(vid) ? vid : "";
  var validPid = PLAYLIST_ID_RE.test(pid) ? pid : "";

  if (validVid || validPid) {
    var out = {};
    if (validVid) out.videoId = validVid;
    if (validPid) out.playlistId = validPid;
    return out;
  }

  if (obj.values !== undefined) {
    var nested = parseActionDataInner(obj.values, depth + 1);
    if (nested) return nested;
  }
  if (obj.action_data !== undefined) {
    var nestedAction = parseActionDataInner(obj.action_data, depth + 1);
    if (nestedAction) return nestedAction;
  }
  return null;
}

export function parseActionData(raw) {
  return parseActionDataInner(raw, 0);
}

export {
  VIDEO_ID_RE,
  PLAYLIST_ID_RE,
  readText,
  isAdNode,
  isShortsNode,
  extractSubtitleFromTileMeta,
  extractThumbnailUrl,
  normalizePlaylistId,
  isSubscriptionsOrLibraryResponse,
  makePreviewTile,
  collectContinueWatching,
};
