// Samsung Smart Hub Preview Suggestions & Tile Deep-Link Handler (Tizen-only).
// Tree-shaken out of webOS and Android builds via __AXOTUBE_PLATFORM__.
// ES5 / Chromium 38-47 safe.
import { configRead, configChangeEmitter } from "../../config.js";
import { registerNodeVisitor } from "../../shared/responsePipeline.js";
import { PlayerController, getCurrentPlayer } from "../../shared/playerLifecycle.js";
import { getHostBridge } from "../../shared/nativeHost.js";
import { dispatchNativeCommand } from "../../shared/nativeCommand.js";

export var MAX_PREVIEW_TILES = 12;
export var PREVIEW_THROTTLE_MS = 10 * 60 * 1000; // Samsung's 10-minute throttle window

var initialized = false;
var activeDeps = null;
var unregisterVisitor = null;
var unsubVideoChange = null;
var boundConfigEmitter = null;
var configListener = null;
var appControlTarget = null;
var appControlHandler = null;
var actionDataListener = null;
var collectedSuggestions = [];
var collectedIds = {};
var lastPublishAt = 0;
var lastPublishedSignature = "";
var publishTimer = null;

function resolveDeps(deps) {
  var d = deps || activeDeps || {};
  return {
    window: d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null,
    configRead: typeof d.configRead === "function" ? d.configRead : configRead,
    configChangeEmitter:
      d.configChangeEmitter !== undefined ? d.configChangeEmitter : configChangeEmitter,
    registerNodeVisitor:
      typeof d.registerNodeVisitor === "function" ? d.registerNodeVisitor : registerNodeVisitor,
    playerController:
      d.playerController !== undefined
        ? d.playerController
        : typeof PlayerController !== "undefined"
          ? PlayerController
          : null,
    getCurrentPlayer:
      typeof d.getCurrentPlayer === "function" ? d.getCurrentPlayer : getCurrentPlayer,
    getHostBridge:
      typeof d.getHostBridge === "function" ? d.getHostBridge : getHostBridge,
    dispatchCommand:
      typeof d.dispatchCommand === "function" ? d.dispatchCommand : dispatchNativeCommand,
    fetch:
      typeof d.fetch === "function"
        ? d.fetch
        : typeof fetch === "function"
          ? fetch
          : null,
    now: typeof d.now === "function" ? d.now : function () { return Date.now(); },
  };
}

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
  if (node.isAd || node.adSlotRenderer || node.adInfoRenderer || node.promotedSparklesWebRenderer) {
    return true;
  }
  if (typeof node.style === "string" && node.style.toUpperCase().indexOf("AD") !== -1) {
    // Guard against false positive on "DEFAULT" or "STANDARD"; match explicit AD tokens.
    if (/(^|_)AD($|_)/.test(node.style.toUpperCase())) return true;
  }
  if (node.onSelectCommand && (node.onSelectCommand.adUrl || node.onSelectCommand.adEndpoint)) {
    return true;
  }
  var badges = node.badges || (node.metadata && node.metadata.tileMetadataRenderer && node.metadata.tileMetadataRenderer.badges);
  if (Array.isArray(badges)) {
    for (var i = 0; i < badges.length; i++) {
      var b = badges[i];
      if (!b) continue;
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
  if (typeof node.style === "string" && node.style.toUpperCase().indexOf("SHORTS") !== -1) {
    return true;
  }
  if (typeof node.contentType === "string" && node.contentType.toUpperCase().indexOf("SHORTS") !== -1) {
    return true;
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

  if (!videoId || !/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) return null;
  if (!title) return null;

  return {
    videoId: videoId,
    title: title,
    subtitle: subtitle,
    imageUrl: "https://i.ytimg.com/vi/" + videoId + "/mqdefault.jpg",
  };
}

function makePreviewTile(item, position) {
  return {
    title: String(item.title || ""),
    subtitle: String(item.subtitle || ""),
    image_url: item.imageUrl || "https://i.ytimg.com/vi/" + item.videoId + "/mqdefault.jpg",
    image_ratio: "16by9",
    action_data: JSON.stringify({ videoId: item.videoId }),
    is_playable: true,
    position: position,
  };
}

function collectContinueWatching(deps) {
  var out = [];
  var seen = {};
  var d = deps || resolveDeps();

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
  var win = d.window;
  var queued = win && win.queuedVideos && Array.isArray(win.queuedVideos.videos)
    ? win.queuedVideos.videos
    : null;
  if (queued) {
    for (var i = 0; i < queued.length && out.length < 4; i++) {
      var entry = queued[i];
      var tile = entry && (entry.tileRenderer || entry);
      if (!tile) continue;
      var suggestion = extractVideoSuggestion(tile, "tileRenderer");
      if (suggestion && !seen[suggestion.videoId]) {
        seen[suggestion.videoId] = true;
        out.push(suggestion);
      }
    }
  }

  return out;
}

export function buildSmartHubPreviewPayload(suggestions, continueWatching) {
  var sections = [];
  var recList = Array.isArray(suggestions) ? suggestions : [];
  var cwList = Array.isArray(continueWatching) ? continueWatching : [];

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

export function publishSmartHubPreview(options, depsOverride) {
  var opts = options || {};
  var d = resolveDeps(depsOverride);
  if (d.configRead("enableTizenSmartHubPreview") === false) {
    return { published: false, reason: "disabled" };
  }

  var cw = opts.continueWatching !== undefined ? opts.continueWatching : collectContinueWatching(d);
  var list = opts.suggestions !== undefined ? opts.suggestions : collectedSuggestions;
  var payload = buildSmartHubPreviewPayload(list, cw);
  if (!payload.sections.length) {
    return { published: false, reason: "empty" };
  }

  var serialized = JSON.stringify(payload);
  var nowTs = d.now();
  if (!opts.force && lastPublishAt > 0 && nowTs - lastPublishAt < PREVIEW_THROTTLE_MS) {
    return { published: false, reason: "throttled", payload: payload };
  }
  if (!opts.force && serialized === lastPublishedSignature && lastPublishAt > 0) {
    return { published: false, reason: "unchanged", payload: payload };
  }

  lastPublishAt = nowTs;
  lastPublishedSignature = serialized;

  var usedWebapis = false;
  var win = d.window;
  if (
    win &&
    win.webapis &&
    win.webapis.preview &&
    typeof win.webapis.preview.setPreviewData === "function"
  ) {
    try {
      win.webapis.preview.setPreviewData(
        serialized,
        function () {},
        function () {}
      );
      usedWebapis = true;
    } catch (e) {}
  }

  var postedControl = false;
  if (typeof d.fetch === "function") {
    var baseUrl = "http://127.0.0.1:8090";
    try {
      var bridge = typeof d.getHostBridge === "function" ? d.getHostBridge() : null;
      if (bridge && typeof bridge.getControlBaseUrl === "function") {
        baseUrl = bridge.getControlBaseUrl() || baseUrl;
      }
    } catch (e) {}
    try {
      var p = d.fetch(baseUrl + "/axotube/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      });
      if (p && typeof p.catch === "function") {
        p.catch(function () {});
      }
      postedControl = true;
    } catch (e) {}
  }

  return {
    published: true,
    usedWebapis: usedWebapis,
    postedControl: postedControl,
    payload: payload,
  };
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

  if (typeof obj.videoId === "string" && obj.videoId.trim()) {
    return { videoId: obj.videoId.trim() };
  }
  if (obj.values !== undefined) {
    var nested = parseActionDataInner(obj.values, depth + 1);
    if (nested) return nested;
  }
  if (obj.action_data !== undefined) {
    var nestedAction = parseActionDataInner(obj.action_data, depth + 1);
    if (nestedAction) return nestedAction;
  }
  if (Array.isArray(obj)) {
    for (var i = 0; i < obj.length; i++) {
      var item = parseActionDataInner(obj[i], depth + 1);
      if (item) return item;
    }
  }
  return null;
}

export function parseActionData(raw) {
  return parseActionDataInner(raw, 0);
}

function navigateToVideo(videoId, deps) {
  var id = String(videoId || "").trim();
  if (!id || !/^[A-Za-z0-9_-]{6,20}$/.test(id)) return false;
  var d = deps || resolveDeps();

  var dispatched = false;
  if (typeof d.dispatchCommand === "function") {
    try {
      dispatched = !!d.dispatchCommand({ watchEndpoint: { videoId: id } });
    } catch (e) {}
  }

  var win = d.window;
  if (win && win.location) {
    try {
      win.location.hash = "#/watch?v=" + encodeURIComponent(id);
    } catch (e) {}
  }

  return dispatched || !!(win && win.location);
}

export function handleSmartHubAppControl(depsOverride) {
  var d = resolveDeps(depsOverride);
  var win = d.window;
  if (
    !win ||
    !win.tizen ||
    !win.tizen.application ||
    typeof win.tizen.application.getCurrentApplication !== "function"
  ) {
    return null;
  }

  try {
    var app = win.tizen.application.getCurrentApplication();
    if (!app || typeof app.getRequestedAppControl !== "function") return null;
    var req = app.getRequestedAppControl();
    var appControl = req && req.appControl;
    var dataList = appControl && Array.isArray(appControl.data) ? appControl.data : null;
    if (!dataList) return null;

    for (var i = 0; i < dataList.length; i++) {
      var entry = dataList[i];
      if (!entry || !entry.key) continue;
      if (String(entry.key).toUpperCase() !== "PAYLOAD") continue;
      var vals = Array.isArray(entry.value) ? entry.value : [entry.value];
      for (var j = 0; j < vals.length; j++) {
        var parsed = parseActionData(vals[j]);
        if (parsed && parsed.videoId) {
          navigateToVideo(parsed.videoId, d);
          return parsed.videoId;
        }
      }
    }
  } catch (e) {}

  return null;
}

export function getCollectedSuggestions() {
  return collectedSuggestions.slice();
}

export function initTizenSmartHubPreview(deps) {
  if (initialized) return false;
  var d = resolveDeps(deps);
  activeDeps = d;
  initialized = true;
  collectedSuggestions = [];
  collectedIds = {};
  lastPublishAt = 0;
  lastPublishedSignature = "";
  if (publishTimer) {
    clearTimeout(publishTimer);
    publishTimer = null;
  }

  // 1. Register lightweight single-pass responsePipeline visitor
  if (typeof d.registerNodeVisitor === "function") {
    function schedulePublish() {
      if (collectedSuggestions.length >= MAX_PREVIEW_TILES) {
        if (publishTimer) { clearTimeout(publishTimer); publishTimer = null; }
        publishSmartHubPreview({}, d);
        return;
      }
      if (publishTimer) return;
      publishTimer = setTimeout(function () {
        publishTimer = null;
        if (!initialized) return;
        publishSmartHubPreview({}, d);
      }, 400);
    }
    unregisterVisitor = d.registerNodeVisitor(
      ["tileRenderer", "videoRenderer", "gridVideoRenderer", "lockupViewModel"],
      function visitPreviewTile(node, ctx) {
        if (d.configRead("enableTizenSmartHubPreview") === false) return;
        if (collectedSuggestions.length >= MAX_PREVIEW_TILES) return;
        var item = extractVideoSuggestion(node, ctx && ctx.key);
        if (!item || collectedIds[item.videoId]) return;
        collectedIds[item.videoId] = true;
        collectedSuggestions.push(item);
        schedulePublish();
      },
      {
        name: "tizenSmartHubPreview",
        priority: 50,
        shouldRun: function (root, meta) {
          if (d.configRead("enableTizenSmartHubPreview") === false) return false;
          var ep = meta && meta.endpoint;
          return ep === "browse" || ep === "continuation" || ep === "unknown";
        },
      }
    );
  }

  // 2. Refresh Continue Watching when active video changes
  if (d.playerController && typeof d.playerController.on === "function") {
    try {
      unsubVideoChange = d.playerController.on("videoChange", function () {
        if (d.configRead("enableTizenSmartHubPreview") === false) return;
        publishSmartHubPreview({}, d);
      });
    } catch (e) {
      unsubVideoChange = null;
    }
  }

  // 3. Handle Smart Hub tile deep links on startup and on appcontrol event
  handleSmartHubAppControl(d);

  var win = d.window;
  if (win && typeof win.addEventListener === "function") {
    appControlTarget = win;
    appControlHandler = function () {
      handleSmartHubAppControl(d);
    };
    win.addEventListener("appcontrol", appControlHandler);
  }

  // 4. Register webapis.preview.setActionDataEventListener if available
  if (
    win &&
    win.webapis &&
    win.webapis.preview &&
    typeof win.webapis.preview.setActionDataEventListener === "function"
  ) {
    actionDataListener = function (rawActionData) {
      var parsed = parseActionData(rawActionData);
      if (parsed && parsed.videoId) {
        navigateToVideo(parsed.videoId, d);
      }
    };
    try {
      win.webapis.preview.setActionDataEventListener(actionDataListener);
    } catch (e) {}
  }

  // 5. React to config toggle
  if (d.configChangeEmitter && typeof d.configChangeEmitter.addEventListener === "function") {
    boundConfigEmitter = d.configChangeEmitter;
    configListener = function (evt) {
      var detail = evt && evt.detail;
      if (detail && detail.key === "enableTizenSmartHubPreview" && detail.value) {
        publishSmartHubPreview({ force: true }, d);
      }
    };
    boundConfigEmitter.addEventListener("configChange", configListener);
  }

  return true;
}

export function destroyTizenSmartHubPreview() {
  if (!initialized) return false;

  if (publishTimer) {
    clearTimeout(publishTimer);
    publishTimer = null;
  }

  if (typeof unregisterVisitor === "function") {
    try {
      unregisterVisitor();
    } catch (e) {}
  }
  unregisterVisitor = null;

  if (typeof unsubVideoChange === "function") {
    try {
      unsubVideoChange();
    } catch (e) {}
  }
  unsubVideoChange = null;

  if (appControlTarget && appControlHandler && typeof appControlTarget.removeEventListener === "function") {
    try {
      appControlTarget.removeEventListener("appcontrol", appControlHandler);
    } catch (e) {}
  }
  appControlTarget = null;
  appControlHandler = null;

  var win = activeDeps && activeDeps.window;
  if (actionDataListener && win && win.webapis && win.webapis.preview) {
    try {
      if (typeof win.webapis.preview.unsetActionDataEventListener === "function") {
        win.webapis.preview.unsetActionDataEventListener();
      } else if (typeof win.webapis.preview.setActionDataEventListener === "function") {
        win.webapis.preview.setActionDataEventListener(null);
      }
    } catch (e) {}
  }
  actionDataListener = null;

  if (
    boundConfigEmitter &&
    configListener &&
    typeof boundConfigEmitter.removeEventListener === "function"
  ) {
    try {
      boundConfigEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
  }
  boundConfigEmitter = null;
  configListener = null;

  collectedSuggestions = [];
  collectedIds = {};
  lastPublishAt = 0;
  lastPublishedSignature = "";
  activeDeps = null;
  initialized = false;
  return true;
}
