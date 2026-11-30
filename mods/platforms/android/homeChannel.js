// Android TV Home Screen Channel & "Watch Next" publisher (Android-only).
// Tree-shaken out of Tizen & webOS bundles via mods/platforms/index.js (__AXOTUBE_PLATFORM__).
// ES5 safe.
import { configRead, configChangeEmitter } from "../../config.js";
import { registerNodeVisitor } from "../../shared/responsePipeline.js";
import { PlayerController, getCurrentPlayer, getCurrentVideo, getPlayerVideoId } from "../../shared/playerLifecycle.js";
import { getAndroidBridge } from "./bridge.js";

export var MAX_HOME_CHANNEL_ITEMS = 12;
export var HOME_CHANNEL_THROTTLE_MS = 5 * 60 * 1000; // 5 minutes
export var WATCH_NEXT_TICK_THROTTLE_MS = 15 * 1000; // 15 seconds

var VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

var initialized = false;
var activeDeps = null;
var unregisterVisitor = null;
var controllerUnsubs = [];
var boundConfigEmitter = null;
var configListener = null;

var collectedItems = [];
var collectedIds = {};
var lastHomePushAt = 0;
var lastHomeSignature = "";
var lastWatchNextTickAt = 0;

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
    getCurrentVideo:
      typeof d.getCurrentVideo === "function" ? d.getCurrentVideo : getCurrentVideo,
    getAndroidBridge:
      typeof d.getAndroidBridge === "function" ? d.getAndroidBridge : getAndroidBridge,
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
  if (typeof node.style === "string" && /(^|_)AD($|_)/.test(node.style.toUpperCase())) {
    return true;
  }
  if (node.onSelectCommand && (node.onSelectCommand.adUrl || node.onSelectCommand.adEndpoint)) {
    return true;
  }
  var badges =
    node.badges ||
    (node.metadata && node.metadata.tileMetadataRenderer && node.metadata.tileMetadataRenderer.badges);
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
  if (node.onSelectCommand && node.onSelectCommand.reelWatchEndpoint) return true;
  if (node.navigationEndpoint && node.navigationEndpoint.reelWatchEndpoint) return true;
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

export function extractHomeChannelItem(node, typeKey) {
  if (!node || typeof node !== "object") return null;
  if (isAdNode(node) || isShortsNode(node)) return null;

  var videoId = "";
  var title = "";
  var channel = "";

  if (typeKey === "tileRenderer" || node.metadata) {
    var watchEp = node.onSelectCommand && node.onSelectCommand.watchEndpoint;
    videoId = (watchEp && watchEp.videoId) || node.contentId || "";
    var meta = node.metadata && node.metadata.tileMetadataRenderer;
    title = meta ? readText(meta.title) : readText(node.title);
    channel = meta ? extractSubtitleFromTileMeta(meta) : "";
  } else {
    var navWatch = node.navigationEndpoint && node.navigationEndpoint.watchEndpoint;
    videoId = node.videoId || (navWatch && navWatch.videoId) || "";
    title = readText(node.title);
    channel =
      readText(node.shortBylineText) ||
      readText(node.longBylineText) ||
      readText(node.ownerText) ||
      "";
  }

  videoId = String(videoId || "").trim();
  title = String(title || "").trim();
  channel = String(channel || "").trim();

  if (!VIDEO_ID_RE.test(videoId) || !title) return null;

  return {
    videoId: videoId,
    title: title,
    channel: channel,
    posterArtUri: "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg",
  };
}

export function publishHomeChannelItems(options, depsOverride) {
  var opts = options || {};
  var d = resolveDeps(depsOverride);
  if (d.configRead("enableAndroidHomeChannel") === false) {
    return { published: false, reason: "disabled" };
  }

  var list = Array.isArray(opts.items) ? opts.items : collectedItems;
  if (!list.length) {
    return { published: false, reason: "empty" };
  }

  var payload = { items: list.slice(0, MAX_HOME_CHANNEL_ITEMS) };
  var serialized = JSON.stringify(payload);
  var nowTs = d.now();

  if (!opts.force && lastHomePushAt > 0 && nowTs - lastHomePushAt < HOME_CHANNEL_THROTTLE_MS) {
    return { published: false, reason: "throttled", payload: payload };
  }
  if (!opts.force && serialized === lastHomeSignature && lastHomePushAt > 0) {
    return { published: false, reason: "unchanged", payload: payload };
  }

  var bridge = d.getAndroidBridge(d.window);
  if (!bridge || typeof bridge.publishHomeChannel !== "function") {
    return { published: false, reason: "no_bridge", payload: payload };
  }

  try {
    bridge.publishHomeChannel(serialized);
    lastHomePushAt = nowTs;
    lastHomeSignature = serialized;
    return { published: true, payload: payload };
  } catch (e) {
    return { published: false, reason: "bridge_error", payload: payload };
  }
}

export function pushWatchNextState(options, depsOverride) {
  var opts = options || {};
  var d = resolveDeps(depsOverride);
  if (d.configRead("enableAndroidHomeChannel") === false) {
    return false;
  }

  var bridge = d.getAndroidBridge(d.window);
  if (!bridge || typeof bridge.publishWatchNext !== "function") {
    return false;
  }

  var video = opts.video || d.getCurrentVideo();
  var player = opts.player || d.getCurrentPlayer();
  var videoId = opts.videoId || "";
  var title = opts.title || "";
  var channel = opts.channel || "";

  if (player && typeof player.getVideoData === "function") {
    try {
      var data = player.getVideoData();
      if (data) {
        if (!videoId && data.video_id) videoId = data.video_id;
        if (!title && data.title) title = data.title;
        if (!channel && data.author) channel = data.author;
      }
    } catch (e) {}
  }
  if (!videoId && player) {
    try {
      videoId = getPlayerVideoId(player) || "";
    } catch (e) {}
  }
  if (!videoId && d.window && d.window.location && typeof d.window.location.hash === "string") {
    var m = /[?&]v=([^&]+)/.exec(d.window.location.hash);
    if (m && m[1]) videoId = m[1];
  }

  videoId = String(videoId || "").trim();
  if (!VIDEO_ID_RE.test(videoId)) return false;

  var posMs =
    typeof opts.positionMs === "number"
      ? opts.positionMs
      : video && typeof video.currentTime === "number" && isFinite(video.currentTime)
        ? Math.max(0, Math.floor(video.currentTime * 1000))
        : 0;
  var durMs =
    typeof opts.durationMs === "number"
      ? opts.durationMs
      : video && typeof video.duration === "number" && isFinite(video.duration) && video.duration > 0
        ? Math.floor(video.duration * 1000)
        : 0;
  var completed = !!opts.completed || (durMs > 0 && posMs >= Math.floor(durMs * 0.95));

  var payload = {
    videoId: videoId,
    title: String(title || "AxoTube Video"),
    channel: String(channel || ""),
    posterArtUri: "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg",
    positionMs: posMs,
    durationMs: durMs,
    completed: completed,
  };

  try {
    bridge.publishWatchNext(JSON.stringify(payload));
    return true;
  } catch (e) {
    return false;
  }
}

export function getCollectedHomeChannelItems() {
  return collectedItems.slice();
}

export function initAndroidHomeChannel(deps) {
  if (initialized) return false;
  var d = resolveDeps(deps);
  activeDeps = d;
  initialized = true;
  collectedItems = [];
  collectedIds = {};
  lastHomePushAt = 0;
  lastHomeSignature = "";
  lastWatchNextTickAt = 0;
  controllerUnsubs = [];

  // 1. Low-priority (50, after adblock) single-pass responsePipeline visitor
  if (typeof d.registerNodeVisitor === "function") {
    unregisterVisitor = d.registerNodeVisitor(
      ["tileRenderer", "videoRenderer", "gridVideoRenderer"],
      function visitHomeChannelTile(node, ctx) {
        if (d.configRead("enableAndroidHomeChannel") === false) return;
        if (collectedItems.length >= MAX_HOME_CHANNEL_ITEMS) return;
        var item = extractHomeChannelItem(node, ctx && ctx.key);
        if (!item || collectedIds[item.videoId]) return;
        collectedIds[item.videoId] = true;
        collectedItems.push(item);
        if (collectedItems.length === 1 || collectedItems.length >= MAX_HOME_CHANNEL_ITEMS) {
          publishHomeChannelItems({}, d);
        }
      },
      {
        name: "androidHomeChannel",
        priority: 50,
        shouldRun: function (root, meta) {
          if (d.configRead("enableAndroidHomeChannel") === false) return false;
          var ep = meta && meta.endpoint;
          return ep === "browse" || ep === "continuation" || ep === "unknown";
        },
      },
    );
  }

  // 2. Subscribe to PlayerController for Watch Next updates
  var ctrl = d.playerController;
  if (ctrl && typeof ctrl.on === "function") {
    controllerUnsubs.push(
      ctrl.on("pause", function (evt) {
        lastWatchNextTickAt = d.now();
        pushWatchNextState({ video: evt && evt.video, player: evt && evt.player }, d);
      }),
    );
    controllerUnsubs.push(
      ctrl.on("ended", function (evt) {
        lastWatchNextTickAt = d.now();
        pushWatchNextState({ video: evt && evt.video, player: evt && evt.player, completed: true }, d);
      }),
    );
    controllerUnsubs.push(
      ctrl.on("timeTick", function (evt) {
        var nowTs = d.now();
        if (nowTs - lastWatchNextTickAt < WATCH_NEXT_TICK_THROTTLE_MS) return;
        lastWatchNextTickAt = nowTs;
        pushWatchNextState({ video: evt && evt.video, player: evt && evt.player }, d);
      }),
    );
  }

  // 3. React to config toggle
  if (d.configChangeEmitter && typeof d.configChangeEmitter.addEventListener === "function") {
    boundConfigEmitter = d.configChangeEmitter;
    configListener = function (evt) {
      var detail = evt && evt.detail;
      if (detail && detail.key === "enableAndroidHomeChannel" && detail.value) {
        publishHomeChannelItems({ force: true }, d);
      }
    };
    boundConfigEmitter.addEventListener("configChange", configListener);
  }

  return true;
}

export function destroyAndroidHomeChannel() {
  if (!initialized) return false;

  if (typeof unregisterVisitor === "function") {
    try {
      unregisterVisitor();
    } catch (e) {}
  }
  unregisterVisitor = null;

  for (var i = 0; i < controllerUnsubs.length; i++) {
    try {
      controllerUnsubs[i]();
    } catch (e) {}
  }
  controllerUnsubs = [];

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

  collectedItems = [];
  collectedIds = {};
  lastHomePushAt = 0;
  lastHomeSignature = "";
  lastWatchNextTickAt = 0;
  activeDeps = null;
  initialized = false;
  return true;
}

export var destroy = destroyAndroidHomeChannel;
