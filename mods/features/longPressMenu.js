// Long-press video menu.
import { configRead } from "../config.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";
import {
  unwrapCard,
  getLockupVideoId,
  getLockupTapCommand,
  getLockupLongPressCommand,
  getLockupTitle,
  getLockupThumbnails,
  getLockupMetadataLines,
  getCardChannelName,
} from "../shared/lockupHelper.js";
import { registerNodeVisitor } from "../shared/responsePipeline.js";
import {
  longPressData,
  queueMenuItem,
  videoDetailsMenuItem,
  hideChannelMenuItem,
  audioModeMenuItem,
  sbJumpHighlightMenuItem,
  sbUpvoteMenuItem,
  sbDownvoteMenuItem,
} from "../ui/ytUI.js";

var NON_VIDEO_CONTENT_TYPES = {
  CHANNEL: true,
  PLAYLIST: true,
  SETTINGS: true,
  BANNER: true,
  CHIP: true,
};

function copyThumbnails(thumbs) {
  if (!Array.isArray(thumbs)) return null;
  var out = typeof thumbs.slice === "function" ? thumbs.slice(0, 0) : new Array(thumbs.length);
  for (var i = 0; i < thumbs.length; i++) {
    var t = thumbs[i];
    if (!t || typeof t !== "object") {
      out[i] = t;
      continue;
    }
    var copy = typeof t.constructor === "function" ? new t.constructor() : {};
    if (t.url !== undefined) copy.url = t.url;
    if (t.width !== undefined) copy.width = t.width;
    if (t.height !== undefined) copy.height = t.height;
    out[i] = copy;
  }
  return out;
}

function copyTextObject(node) {
  if (!node || typeof node !== "object") return node;
  var out = {};
  if (node.simpleText !== undefined) out.simpleText = node.simpleText;
  if (Array.isArray(node.runs)) {
    var runs = new Array(node.runs.length);
    for (var i = 0; i < node.runs.length; i++) {
      var r = node.runs[i];
      if (!r || typeof r !== "object") {
        runs[i] = r;
      } else {
        var rCopy = {};
        if (r.text !== undefined) rCopy.text = r.text;
        runs[i] = rCopy;
      }
    }
    out.runs = runs;
  }
  if (node.accessibility && typeof node.accessibility === "object") {
    var acc = {};
    if (node.accessibility.accessibilityData && typeof node.accessibility.accessibilityData === "object") {
      var ad = {};
      if (node.accessibility.accessibilityData.label !== undefined) {
        ad.label = node.accessibility.accessibilityData.label;
      }
      acc.accessibilityData = ad;
    }
    out.accessibility = acc;
  }
  return out;
}

function copyPrimitiveFields(src) {
  if (!src || typeof src !== "object") return src;
  var out = {};
  for (var k in src) {
    if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
    var v = src[k];
    if (v === null || typeof v !== "object") {
      out[k] = v;
    }
  }
  return out;
}

function copyMetadata(metadata) {
  if (!metadata || typeof metadata !== "object") return metadata;
  var out = {};
  var tmr = metadata.tileMetadataRenderer;
  if (tmr && typeof tmr === "object") {
    var tmrCopy = {};
    if (tmr.title !== undefined) tmrCopy.title = copyTextObject(tmr.title);
    if (Array.isArray(tmr.lines)) {
      var linesCopy = new Array(tmr.lines.length);
      for (var i = 0; i < tmr.lines.length; i++) {
        var line = tmr.lines[i];
        var lr = line && line.lineRenderer;
        if (!lr || typeof lr !== "object") {
          linesCopy[i] = line && typeof line === "object" ? copyPrimitiveFields(line) : line;
          continue;
        }
        var lrCopy = {};
        if (lr.style !== undefined) lrCopy.style = lr.style;
        if (Array.isArray(lr.items)) {
          var itemsCopy = new Array(lr.items.length);
          for (var j = 0; j < lr.items.length; j++) {
            var li = lr.items[j];
            var lir = li && li.lineItemRenderer;
            if (!lir || typeof lir !== "object") {
              itemsCopy[j] = li && typeof li === "object" ? copyPrimitiveFields(li) : li;
              continue;
            }
            var lirCopy = {};
            if (lir.text !== undefined) lirCopy.text = copyTextObject(lir.text);
            if (lir.badge && typeof lir.badge === "object") {
              var b = lir.badge;
              var bCopy = {};
              if (b.metadataBadgeRenderer && typeof b.metadataBadgeRenderer === "object") {
                bCopy.metadataBadgeRenderer = copyPrimitiveFields(b.metadataBadgeRenderer);
              }
              lirCopy.badge = bCopy;
            }
            itemsCopy[j] = { lineItemRenderer: lirCopy };
          }
          lrCopy.items = itemsCopy;
        }
        linesCopy[i] = { lineRenderer: lrCopy };
      }
      tmrCopy.lines = linesCopy;
    }
    out.tileMetadataRenderer = tmrCopy;
  }
  return out;
}

function copyHeader(header) {
  if (!header || typeof header !== "object") return header;
  var out = {};
  var thr = header.tileHeaderRenderer;
  if (thr && typeof thr === "object") {
    var thrCopy = {};
    if (thr.style !== undefined) thrCopy.style = thr.style;
    if (thr.thumbnail && typeof thr.thumbnail === "object") {
      var thCopy = {};
      if (Array.isArray(thr.thumbnail.thumbnails)) {
        thCopy.thumbnails = copyThumbnails(thr.thumbnail.thumbnails);
      }
      thrCopy.thumbnail = thCopy;
    }
    if (Array.isArray(thr.thumbnailOverlays)) {
      var ovCopy = [];
      for (var i = 0; i < thr.thumbnailOverlays.length; i++) {
        var ov = thr.thumbnailOverlays[i];
        if (!ov || typeof ov !== "object") continue;
        if (ov.thumbnailOverlayTimeStatusRenderer && typeof ov.thumbnailOverlayTimeStatusRenderer === "object") {
          var ts = ov.thumbnailOverlayTimeStatusRenderer;
          var tsCopy = {};
          if (ts.text !== undefined) tsCopy.text = copyTextObject(ts.text);
          if (ts.style !== undefined) tsCopy.style = ts.style;
          ovCopy.push({ thumbnailOverlayTimeStatusRenderer: tsCopy });
        } else if (ov.thumbnailOverlayResumePlaybackRenderer && typeof ov.thumbnailOverlayResumePlaybackRenderer === "object") {
          ovCopy.push({
            thumbnailOverlayResumePlaybackRenderer: copyPrimitiveFields(ov.thumbnailOverlayResumePlaybackRenderer),
          });
        }
      }
      thrCopy.thumbnailOverlays = ovCopy;
    }
    out.tileHeaderRenderer = thrCopy;
  }
  return out;
}

function copyOnSelectCommand(cmd) {
  if (!cmd || typeof cmd !== "object") return cmd;
  var out = {};
  if (cmd.clickTrackingParams !== undefined) out.clickTrackingParams = cmd.clickTrackingParams;
  if (cmd.watchEndpoint && typeof cmd.watchEndpoint === "object") {
    out.watchEndpoint = copyPrimitiveFields(cmd.watchEndpoint);
  }
  return out;
}

function resolveTileVideoId(tile) {
  if (!tile || typeof tile !== "object") return "";
  if (
    tile.onSelectCommand &&
    tile.onSelectCommand.watchEndpoint &&
    tile.onSelectCommand.watchEndpoint.videoId
  ) {
    return tile.onSelectCommand.watchEndpoint.videoId;
  }
  if (typeof tile.contentId === "string" && tile.contentId) {
    return tile.contentId;
  }
  return "";
}

function isSupportedVideoTile(tile) {
  if (!tile || typeof tile !== "object") return false;
  if (!tile.onSelectCommand || !tile.onSelectCommand.watchEndpoint) return false;
  var videoId = resolveTileVideoId(tile);
  if (!videoId) return false;

  if (tile.contentType && NON_VIDEO_CONTENT_TYPES[String(tile.contentType).toUpperCase()]) {
    return false;
  }
  if (typeof tile.style === "string" && tile.style) {
    var upperStyle = tile.style.toUpperCase();
    if (
      upperStyle.indexOf("CHANNEL") !== -1 ||
      upperStyle.indexOf("BANNER") !== -1 ||
      upperStyle.indexOf("SETTINGS") !== -1
    ) {
      return false;
    }
  }
  return true;
}

function isSupportedVideoLockup(lockup) {
  if (!lockup || typeof lockup !== "object") return false;
  var tapCmd = getLockupTapCommand(lockup);
  if (!tapCmd || !tapCmd.watchEndpoint) return false;
  var videoId = getLockupVideoId(lockup);
  if (!videoId) return false;

  if (typeof lockup.contentType === "string" && lockup.contentType) {
    var upperType = lockup.contentType.toUpperCase();
    if (
      NON_VIDEO_CONTENT_TYPES[upperType] ||
      upperType.indexOf("CHANNEL") !== -1 ||
      upperType.indexOf("PLAYLIST") !== -1 ||
      upperType.indexOf("BANNER") !== -1 ||
      upperType.indexOf("SETTINGS") !== -1
    ) {
      return false;
    }
  }
  return true;
}

function getExistingMenuItems(onLongPressCommand) {
  if (!onLongPressCommand || typeof onLongPressCommand !== "object") return null;
  if (
    onLongPressCommand.showMenuCommand &&
    onLongPressCommand.showMenuCommand.menu &&
    onLongPressCommand.showMenuCommand.menu.menuRenderer &&
    Array.isArray(onLongPressCommand.showMenuCommand.menu.menuRenderer.items)
  ) {
    return onLongPressCommand.showMenuCommand.menu.menuRenderer.items;
  }
  if (onLongPressCommand.openPopupAction && onLongPressCommand.openPopupAction.popup) {
    var popup = onLongPressCommand.openPopupAction.popup;
    if (popup.menuPopupRenderer && Array.isArray(popup.menuPopupRenderer.items)) {
      return popup.menuPopupRenderer.items;
    }
    var panel =
      (popup.overlaySectionRenderer &&
        popup.overlaySectionRenderer.overlay &&
        popup.overlaySectionRenderer.overlay.overlayTwoPanelRenderer &&
        popup.overlaySectionRenderer.overlay.overlayTwoPanelRenderer.actionPanel &&
        popup.overlaySectionRenderer.overlay.overlayTwoPanelRenderer.actionPanel.overlayPanelRenderer) ||
      popup.overlayPanelRenderer ||
      null;
    if (
      panel &&
      panel.content &&
      panel.content.overlayPanelItemListRenderer &&
      Array.isArray(panel.content.overlayPanelItemListRenderer.items)
    ) {
      return panel.content.overlayPanelItemListRenderer.items;
    }
  }
  return null;
}

function copyLockupMetadata(metadata) {
  if (!metadata || typeof metadata !== "object") return metadata;
  var lm = metadata.lockupMetadataViewModel;
  if (!lm || typeof lm !== "object") return {};
  var lmCopy = {};
  if (lm.title && typeof lm.title === "object") {
    lmCopy.title = copyPrimitiveFields(lm.title);
  }
  var rows =
    lm.metadata &&
    lm.metadata.contentMetadataViewModel &&
    lm.metadata.contentMetadataViewModel.metadataRows;
  if (Array.isArray(rows)) {
    var rowsCopy = [];
    for (var i = 0; i < rows.length; i++) {
      var parts = rows[i] && rows[i].metadataParts;
      if (!Array.isArray(parts)) continue;
      var partsCopy = [];
      for (var j = 0; j < parts.length; j++) {
        if (parts[j] && parts[j].text && typeof parts[j].text === "object") {
          partsCopy.push({ text: copyPrimitiveFields(parts[j].text) });
        }
      }
      rowsCopy.push({ metadataParts: partsCopy });
    }
    lmCopy.metadata = {
      contentMetadataViewModel: {
        metadataRows: rowsCopy,
      },
    };
  }
  return { lockupMetadataViewModel: lmCopy };
}

function makeQueuePayload(item) {
  if (item && item.lockupViewModel) {
    var lvSrc = item.lockupViewModel;
    var lvCopy = {};
    var lvVideoId = getLockupVideoId(lvSrc);
    if (lvSrc.contentType !== undefined) lvCopy.contentType = lvSrc.contentType;
    if (lvVideoId) lvCopy.contentId = lvVideoId;
    else if (lvSrc.contentId !== undefined) lvCopy.contentId = lvSrc.contentId;
    if (lvSrc.metadata !== undefined) lvCopy.metadata = copyLockupMetadata(lvSrc.metadata);
    var lvThumbs = getLockupThumbnails(lvSrc);
    if (Array.isArray(lvThumbs)) {
      lvCopy.contentImage = {
        thumbnailViewModel: {
          image: {
            sources: copyThumbnails(lvThumbs),
          },
        },
      };
    }
    var tapCmd = getLockupTapCommand(lvSrc);
    if (tapCmd) {
      lvCopy.rendererContext = {
        commandContext: {
          onTap: {
            innertubeCommand: copyOnSelectCommand(tapCmd),
          },
        },
      };
    }
    return { lockupViewModel: lvCopy };
  }

  var src = item.tileRenderer;
  var tile = {};
  var videoId = resolveTileVideoId(src);
  if (src.contentType !== undefined) tile.contentType = src.contentType;
  if (src.style !== undefined) tile.style = src.style;
  if (videoId) tile.contentId = videoId;
  else if (src.contentId !== undefined) tile.contentId = src.contentId;
  if (src.trackingParams !== undefined) tile.trackingParams = src.trackingParams;
  if (src.metadata !== undefined) tile.metadata = copyMetadata(src.metadata);
  if (src.header !== undefined) tile.header = copyHeader(src.header);
  if (src.onSelectCommand !== undefined) tile.onSelectCommand = copyOnSelectCommand(src.onSelectCommand);
  return { tileRenderer: tile };
}

function readTextNode(node) {
  if (!node) return "";
  if (typeof node.simpleText === "string") return node.simpleText;
  if (Array.isArray(node.runs)) {
    var out = "";
    for (var i = 0; i < node.runs.length; i++) {
      if (node.runs[i] && typeof node.runs[i].text === "string") out += node.runs[i].text;
    }
    return out;
  }
  return "";
}

function extractDuration(tile) {
  var overlays = tile && tile.header && tile.header.tileHeaderRenderer && tile.header.tileHeaderRenderer.thumbnailOverlays;
  if (!Array.isArray(overlays)) return "";
  for (var i = 0; i < overlays.length; i++) {
    var timeStatus = overlays[i] && overlays[i].thumbnailOverlayTimeStatusRenderer;
    if (timeStatus && timeStatus.text) {
      var txt = readTextNode(timeStatus.text);
      if (txt) return txt;
    }
  }
  return "";
}

function extractLockupDuration(lockup) {
  var overlays =
    lockup &&
    lockup.contentImage &&
    lockup.contentImage.thumbnailViewModel &&
    lockup.contentImage.thumbnailViewModel.overlays;
  if (!Array.isArray(overlays)) return "";
  for (var i = 0; i < overlays.length; i++) {
    var ov = overlays[i];
    if (!ov || typeof ov !== "object") continue;
    var badges =
      (ov.thumbnailOverlayBadgeViewModel && ov.thumbnailOverlayBadgeViewModel.thumbnailBadges) ||
      (ov.thumbnailBottomOverlayViewModel && ov.thumbnailBottomOverlayViewModel.badges);
    if (!Array.isArray(badges)) continue;
    for (var j = 0; j < badges.length; j++) {
      var bm = badges[j] && badges[j].thumbnailBadgeViewModel;
      if (bm && typeof bm.text === "string" && bm.text) {
        return bm.text;
      }
    }
  }
  return "";
}

function makeVideoDetailsPayload(item) {
  if (item && item.lockupViewModel) {
    var lv = item.lockupViewModel;
    var lvLines = getLockupMetadataLines(lv);
    var lvThumbs = getLockupThumbnails(lv);
    return {
      videoId: getLockupVideoId(lv),
      title: getLockupTitle(lv),
      channel: lvLines[0] || "",
      metadata: lvLines.slice(1).join(" · "),
      duration: extractLockupDuration(lv),
      thumbnails: Array.isArray(lvThumbs) ? copyThumbnails(lvThumbs) : null,
    };
  }

  var src = (item && item.tileRenderer) || {};
  var meta = (src.metadata && src.metadata.tileMetadataRenderer) || {};
  var lines = Array.isArray(meta.lines) ? meta.lines : [];
  var lineTexts = [];
  for (var i = 0; i < lines.length; i++) {
    var lineItems = lines[i] && lines[i].lineRenderer && lines[i].lineRenderer.items;
    if (!Array.isArray(lineItems)) continue;
    var parts = [];
    for (var j = 0; j < lineItems.length; j++) {
      var txt = readTextNode(lineItems[j] && lineItems[j].lineItemRenderer && lineItems[j].lineItemRenderer.text);
      if (txt) parts.push(txt);
    }
    if (parts.length > 0) lineTexts.push(parts.join(" · "));
  }
  var thumbs =
    src.header &&
    src.header.tileHeaderRenderer &&
    src.header.tileHeaderRenderer.thumbnail &&
    src.header.tileHeaderRenderer.thumbnail.thumbnails;
  return {
    videoId: resolveTileVideoId(src),
    title: readTextNode(meta.title),
    channel: lineTexts[0] || "",
    metadata: lineTexts.slice(1).join(" · "),
    duration: extractDuration(src),
    thumbnails: Array.isArray(thumbs) ? copyThumbnails(thumbs) : null,
  };
}

function hasQueueItem(items) {
  return items.some(function (menuItem) {
    var r = menuItem && (menuItem.menuServiceItemRenderer || menuItem.compactLinkRenderer);
    return (
      r &&
      r.serviceEndpoint &&
      r.serviceEndpoint.playlistEditEndpoint &&
      r.serviceEndpoint.playlistEditEndpoint.customAction &&
      r.serviceEndpoint.playlistEditEndpoint.customAction.action === "ADD_TO_QUEUE"
    );
  });
}

function hasSignalAction(items, actionName) {
  return items.some(function (menuItem) {
    var r = menuItem && (menuItem.menuServiceItemRenderer || menuItem.compactLinkRenderer);
    return (
      r &&
      r.serviceEndpoint &&
      r.serviceEndpoint.signalAction &&
      r.serviceEndpoint.signalAction.customAction &&
      r.serviceEndpoint.signalAction.customAction.action === actionName
    );
  });
}

function isWatchContext() {
  var win = typeof window !== "undefined" ? window : null;
  var doc = typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function") return isWatchPageActive(win, doc);
  return !!(win && win.location && String(win.location.hash || "").indexOf("#/watch") === 0);
}

function scanMenuFlags(items) {
  var flags = {
    hasQueue: false,
    hasDetails: false,
    hasPlayFromStart: false,
    hasDismissal: false,
    hasAudioMode: false,
    hasSbJump: false,
    hasSbUpvote: false,
    hasSbDownvote: false,
  };
  for (var i = 0; i < items.length; i++) {
    var menuItem = items[i];
    if (!menuItem || typeof menuItem !== "object") continue;
    var r = menuItem.menuServiceItemRenderer || menuItem.menuNavigationItemRenderer || menuItem.compactLinkRenderer;
    if (!r) continue;
    var se = r.serviceEndpoint;
    if (
      !flags.hasQueue &&
      se && se.playlistEditEndpoint && se.playlistEditEndpoint.customAction &&
      se.playlistEditEndpoint.customAction.action === "ADD_TO_QUEUE"
    ) {
      flags.hasQueue = true;
    }
    var customAction = se && se.signalAction && se.signalAction.customAction && se.signalAction.customAction.action;
    if (customAction) {
      if (customAction === "AXO_VIDEO_DETAILS") flags.hasDetails = true;
      else if (customAction === "AXO_PLAY_FROM_START") flags.hasPlayFromStart = true;
      else if (customAction === "AXO_NOT_INTERESTED" || customAction === "AXO_DONT_RECOMMEND_CHANNEL") flags.hasDismissal = true;
      else if (customAction === "AXO_TOGGLE_AUDIO_MODE") flags.hasAudioMode = true;
      else if (customAction === "AXO_SB_JUMP_HIGHLIGHT") flags.hasSbJump = true;
      else if (customAction === "AXO_SB_UPVOTE") flags.hasSbUpvote = true;
      else if (customAction === "AXO_SB_DOWNVOTE") flags.hasSbDownvote = true;
    }
    if (!flags.hasPlayFromStart || !flags.hasDismissal) {
      var txt = readTextNode(r.text).toLowerCase();
      if (txt) {
        if (txt === "play from start") flags.hasPlayFromStart = true;
        if (
          txt.indexOf("not interested") !== -1 ||
          txt.indexOf("don't recommend") !== -1 ||
          txt.indexOf("dont recommend") !== -1
        ) {
          flags.hasDismissal = true;
        }
      }
    }
  }
  return flags;
}

function appendWave2Actions(menuItems, batchFlags, menuFlags) {
  var onWatch = batchFlags ? batchFlags.onWatch : isWatchContext();
  if (!onWatch) return;
  if (!Array.isArray(menuItems)) return;
  var sbOn = batchFlags ? batchFlags.sbOn : configRead("enableSponsorBlock") !== false;
  if (sbOn) {
    var sbHlOn = batchFlags ? batchFlags.sbHighlightOn : configRead("enableSponsorBlockHighlight") !== false;
    if (
      typeof sbJumpHighlightMenuItem === "function" &&
      sbHlOn &&
      !(menuFlags ? menuFlags.hasSbJump : hasSignalAction(menuItems, "AXO_SB_JUMP_HIGHLIGHT"))
    ) {
      menuItems.push(sbJumpHighlightMenuItem());
    }
    if (
      typeof sbUpvoteMenuItem === "function" &&
      !(menuFlags ? menuFlags.hasSbUpvote : hasSignalAction(menuItems, "AXO_SB_UPVOTE"))
    ) {
      menuItems.push(sbUpvoteMenuItem());
    }
    if (
      typeof sbDownvoteMenuItem === "function" &&
      !(menuFlags ? menuFlags.hasSbDownvote : hasSignalAction(menuItems, "AXO_SB_DOWNVOTE"))
    ) {
      menuItems.push(sbDownvoteMenuItem());
    }
  }
}

// Only for tiles that say which channel they belong to: the filter reads the same name.
function appendHideChannelAction(menuItems, item) {
  if (!Array.isArray(menuItems) || typeof hideChannelMenuItem !== "function") return;
  if (hasSignalAction(menuItems, "AXO_HIDE_CHANNEL")) return;
  var channelName = getCardChannelName(item);
  if (channelName) menuItems.push(hideChannelMenuItem(channelName));
}

function hasPlayFromStartItem(items) {
  return items.some(function (menuItem) {
    var r = menuItem && (menuItem.menuServiceItemRenderer || menuItem.menuNavigationItemRenderer || menuItem.compactLinkRenderer);
    if (!r) return false;
    var txt = readTextNode(r.text).toLowerCase();
    if (txt === "play from start") return true;
    return !!(
      r.serviceEndpoint &&
      r.serviceEndpoint.signalAction &&
      r.serviceEndpoint.signalAction.customAction &&
      r.serviceEndpoint.signalAction.customAction.action === "AXO_PLAY_FROM_START"
    );
  });
}

export function hasDismissalItem(items) {
  if (!Array.isArray(items)) return false;
  for (var i = 0; i < items.length; i++) {
    var menuItem = items[i];
    if (!menuItem || typeof menuItem !== "object") continue;
    var r = menuItem.menuServiceItemRenderer || menuItem.menuNavigationItemRenderer || menuItem.compactLinkRenderer;
    if (!r) continue;
    var txt = readTextNode(r.text).toLowerCase();
    if (
      txt.indexOf("not interested") !== -1 ||
      txt.indexOf("don't recommend") !== -1 ||
      txt.indexOf("dont recommend") !== -1
    ) {
      return true;
    }
    var action =
      r.serviceEndpoint &&
      r.serviceEndpoint.signalAction &&
      r.serviceEndpoint.signalAction.customAction &&
      r.serviceEndpoint.signalAction.customAction.action;
    if (action === "AXO_NOT_INTERESTED" || action === "AXO_DONT_RECOMMEND_CHANNEL") {
      return true;
    }
  }
  return false;
}

export function extractFeedbackTokens(root, targetAction) {
  var results = [];
  if (!root || typeof root !== "object") return results;
  var stack = [{ node: root, label: "" }];
  var seen = [];
  var steps = 0;
  var maxSteps = 5000;
  var target = typeof targetAction === "string" ? targetAction.toLowerCase() : "";

  while (stack.length > 0 && steps < maxSteps) {
    steps += 1;
    var cur = stack.pop();
    var obj = cur.node;
    if (!obj || typeof obj !== "object") continue;
    if (seen.indexOf(obj) !== -1) continue;
    seen.push(obj);

    var ctxLabel = cur.label;
    if (obj.text) {
      var maybeText = readTextNode(obj.text).toLowerCase();
      if (maybeText) ctxLabel = maybeText;
    }

    if (typeof obj.feedbackToken === "string" && obj.feedbackToken) {
      results.push({ token: obj.feedbackToken, label: ctxLabel });
    }
    if (obj.feedbackEndpoint && typeof obj.feedbackEndpoint.feedbackToken === "string" && obj.feedbackEndpoint.feedbackToken) {
      results.push({ token: obj.feedbackEndpoint.feedbackToken, label: ctxLabel });
    }

    if (Array.isArray(obj)) {
      for (var i = obj.length - 1; i >= 0; i--) {
        if (obj[i] && typeof obj[i] === "object") {
          stack.push({ node: obj[i], label: ctxLabel });
        }
      }
    } else {
      var keys = Object.keys(obj);
      for (var k = 0; k < keys.length; k++) {
        var val = obj[keys[k]];
        if (val && typeof val === "object") {
          stack.push({ node: val, label: ctxLabel });
        }
      }
    }
  }

  if (!target) return results;
  var matched = [];
  for (var m = 0; m < results.length; m++) {
    if (results[m].label && results[m].label.indexOf(target) !== -1) {
      matched.push(results[m]);
    }
  }
  return matched.length > 0 ? matched : results;
}

function buildYouTubeiHeaders(extraHeaders) {
  var headers = { "Content-Type": "application/json" };
  try {
    var cfg = typeof window !== "undefined" && window.ytcfg && typeof window.ytcfg.get === "function" ? window.ytcfg : null;
    if (cfg) {
      var clientName = cfg.get("INNERTUBE_CONTEXT_CLIENT_NAME");
      var clientVer = cfg.get("INNERTUBE_CONTEXT_CLIENT_VERSION");
      var authUser = cfg.get("SESSION_INDEX");
      var visitorId = cfg.get("VISITOR_DATA");
      if (clientName !== undefined && clientName !== null && clientName !== "") {
        headers["X-YouTube-Client-Name"] = String(clientName);
      }
      if (clientVer) headers["X-YouTube-Client-Version"] = String(clientVer);
      if (authUser !== undefined && authUser !== null && authUser !== "") {
        headers["X-Goog-AuthUser"] = String(authUser);
      }
      if (visitorId) headers["X-Goog-Visitor-Id"] = String(visitorId);
    }
  } catch (e) {}
  if (extraHeaders && typeof extraHeaders === "object") {
    var keys = Object.keys(extraHeaders);
    for (var i = 0; i < keys.length; i++) {
      headers[keys[i]] = extraHeaders[keys[i]];
    }
  }
  return headers;
}

export function sendLongPressFeedback(opts) {
  var o = opts || {};
  var fetchFn = typeof o.fetch === "function" ? o.fetch : (typeof fetch === "function" ? fetch : null);
  if (!fetchFn) {
    return Promise.resolve({ ok: false, error: "no_fetch" });
  }
  var videoId = o.videoId || "";
  var actionType = o.action === "AXO_DONT_RECOMMEND_CHANNEL" ? "don't recommend" : "not interested";
  var reqHeaders = buildYouTubeiHeaders(o.headers);
  var panelPayload = o.panelPayload || {
    context: o.context || {},
    videoId: videoId,
  };
  return fetchFn("/youtubei/v1/get_panel", {
    method: "POST",
    credentials: "include",
    headers: reqHeaders,
    body: JSON.stringify(panelPayload),
  })
    .then(function (res) {
      if (!res || (res.ok === false)) throw new Error("get_panel_failed");
      return typeof res.json === "function" ? res.json() : res;
    })
    .then(function (panelData) {
      var tokens = extractFeedbackTokens(panelData, actionType);
      if (!tokens.length || !tokens[0].token) {
        return { ok: false, error: "no_feedback_token" };
      }
      var token = tokens[0].token;
      return fetchFn("/youtubei/v1/feedback", {
        method: "POST",
        credentials: "include",
        headers: reqHeaders,
        body: JSON.stringify({
          context: o.context || {},
          feedbackTokens: [token],
        }),
      }).then(function (fbRes) {
        if (!fbRes || (fbRes.ok === false)) {
          return { ok: false, error: "feedback_failed", token: token };
        }
        return { ok: true, token: token, action: o.action || "AXO_NOT_INTERESTED" };
      });
    })
    .catch(function (err) {
      return { ok: false, error: err && err.message ? err.message : "request_failed" };
    });
}

export function playFromStartMenuItem(videoId, watchEndpointData) {
  var ep = {};
  if (watchEndpointData && typeof watchEndpointData === "object") {
    for (var k in watchEndpointData) {
      if (Object.prototype.hasOwnProperty.call(watchEndpointData, k)) {
        ep[k] = watchEndpointData[k];
      }
    }
  }
  if (videoId) ep.videoId = videoId;
  ep.startTimeSeconds = 0;
  return {
    menuNavigationItemRenderer: {
      text: { runs: [{ text: "Play from start" }] },
      navigationEndpoint: {
        clickTrackingParams: null,
        watchEndpoint: ep,
      },
    },
  };
}

function fallbackDismissMenuItem(label, actionName, videoId) {
  return {
    menuServiceItemRenderer: {
      text: { runs: [{ text: label }] },
      serviceEndpoint: {
        clickTrackingParams: null,
        signalAction: {
          customAction: {
            action: actionName,
            parameters: { videoId: videoId || "" },
          },
        },
      },
    },
  };
}

function resolveItemVideoAndEndpoint(item) {
  if (!item || typeof item !== "object") return { videoId: "", watchEndpoint: null };
  if (item.lockupViewModel) {
    var lvTap = getLockupTapCommand(item.lockupViewModel);
    return {
      videoId: getLockupVideoId(item.lockupViewModel) || "",
      watchEndpoint: lvTap && lvTap.watchEndpoint ? copyPrimitiveFields(lvTap.watchEndpoint) : null,
    };
  }
  var tile = item.tileRenderer;
  return {
    videoId: resolveTileVideoId(tile) || "",
    watchEndpoint:
      tile && tile.onSelectCommand && tile.onSelectCommand.watchEndpoint
        ? copyPrimitiveFields(tile.onSelectCommand.watchEndpoint)
        : null,
  };
}

function appendAxoActionsToMenu(existingItems, item, batchFlags) {
  if (!Array.isArray(existingItems)) return;
  var flags = scanMenuFlags(existingItems);
  var onWatch = batchFlags ? batchFlags.onWatch : isWatchContext();
  if (!flags.hasQueue) {
    existingItems.push(queueMenuItem(makeQueuePayload(item)));
  }
  if (typeof videoDetailsMenuItem === "function" && !flags.hasDetails) {
    existingItems.push(videoDetailsMenuItem(makeVideoDetailsPayload(item)));
  }
  var needPlayFromStart = !onWatch && (batchFlags ? batchFlags.playFromStartOn : configRead("enableLongPressPlayFromStart") === true) && !flags.hasPlayFromStart;
  var needFeedback = (batchFlags ? batchFlags.feedbackFallbackOn : configRead("enableLongPressFeedbackFallback") === true) && !flags.hasDismissal;
  if (needPlayFromStart || needFeedback) {
    var info = resolveItemVideoAndEndpoint(item);
    if (needPlayFromStart && info.videoId) {
      existingItems.push(playFromStartMenuItem(info.videoId, info.watchEndpoint));
    }
    if (needFeedback && info.videoId) {
      existingItems.push(fallbackDismissMenuItem("Not interested", "AXO_NOT_INTERESTED", info.videoId));
      existingItems.push(fallbackDismissMenuItem("Don't recommend channel", "AXO_DONT_RECOMMEND_CHANNEL", info.videoId));
    }
  }
  appendHideChannelAction(existingItems, item);
  if (
    onWatch &&
    typeof audioModeMenuItem === "function" &&
    (batchFlags ? batchFlags.audioModeOn : configRead("enableAudioOnlyMode") !== false) &&
    !flags.hasAudioMode
  ) {
    existingItems.push(audioModeMenuItem());
  }
  appendWave2Actions(existingItems, batchFlags, flags);
}

// The settings every menu depends on, read once per batch of tiles.
function menuBatchFlags() {
  return {
    onWatch: isWatchContext(),
    playFromStartOn: configRead("enableLongPressPlayFromStart") === true,
    feedbackFallbackOn: configRead("enableLongPressFeedbackFallback") === true,
    audioModeOn: configRead("enableAudioOnlyMode") !== false,
    sbOn: configRead("enableSponsorBlock") !== false,
    sbHighlightOn: configRead("enableSponsorBlockHighlight") !== false,
  };
}

// Home tiles carry no menu, only a pointer to the "PAcontext_menu" panel that YouTube loads on
// long press. AxoTube's entries are added to that answer, built from the panel itself: it names
// the video in its commands and shows the title and "Channel (dot) @handle" in its header. The dot is not written out
// in the pattern: it breaks when the bundle is served without a charset.
function panelCommands(entry) {
  var context = entry && entry.listItemViewModel && entry.listItemViewModel.rendererContext;
  var tap = context && context.commandContext && context.commandContext.onTap;
  var command = tap && tap.innertubeCommand;
  if (!command) return [];
  var executor = command.commandExecutorCommand;
  return executor && Array.isArray(executor.commands) ? executor.commands : [command];
}

function panelMenuEntry(menuItem) {
  var r = menuItem.menuServiceItemRenderer || menuItem.menuNavigationItemRenderer;
  var command = r && (r.serviceEndpoint || r.navigationEndpoint);
  if (!command) return null;
  return {
    listItemViewModel: {
      title: { content: readTextNode(r.text) },
      rendererContext: {
        commandContext: {
          onTap: {
            innertubeCommand: {
              commandExecutorCommand: {
                commands: [
                  { signalServiceEndpoint: { signal: "CLIENT_SIGNAL", actions: [{ signalAction: { signal: "CLOSE_POPUP" } }] } },
                  command,
                ],
              },
            },
          },
        },
      },
    },
  };
}

function menuPanelVisitor(panel) {
  var header = panel.header && panel.header.overlayPanelHeaderRenderer;
  var list = panel.content && panel.content.listViewModel;
  if (!header || !list || !Array.isArray(list.listItems)) return;

  var watchEndpoint = null;
  var hasFeedback = false;
  for (var i = 0; i < list.listItems.length; i++) {
    var commands = panelCommands(list.listItems[i]);
    for (var j = 0; j < commands.length; j++) {
      var command = commands[j] || {};
      if (command.playlistEditEndpoint && command.playlistEditEndpoint.customAction) return; // already added
      if (command.feedbackEndpoint) hasFeedback = true;
      if (!watchEndpoint && command.watchEndpoint && command.watchEndpoint.videoId) watchEndpoint = command.watchEndpoint;
    }
  }
  if (!watchEndpoint) return; // not the menu of a video

  var channel = readTextNode(header.subtitle).replace(/\s+\S\s+@\S+.*$/, "").trim();
  var item = {
    tileRenderer: {
      contentType: "TILE_CONTENT_TYPE_VIDEO",
      style: "TILE_STYLE_YTLR_DEFAULT",
      contentId: watchEndpoint.videoId,
      onSelectCommand: { watchEndpoint: copyPrimitiveFields(watchEndpoint) },
      header: { tileHeaderRenderer: { thumbnail: { thumbnails: copyThumbnails((header.image && header.image.thumbnails) || []) } } },
      metadata: {
        tileMetadataRenderer: {
          title: { simpleText: readTextNode(header.title) },
          lines: channel ? [{ lineRenderer: { items: [{ lineItemRenderer: { text: { simpleText: channel } } }] } }] : [],
        },
      },
    },
  };
  var flags = menuBatchFlags();
  if (hasFeedback) flags.feedbackFallbackOn = false;
  var added = [];
  appendAxoActionsToMenu(added, item, flags);
  for (var k = 0; k < added.length; k++) {
    var entry = panelMenuEntry(added[k]);
    if (entry) list.listItems.push(entry);
  }
}

var unregisterMenuPanel = null;

export function initLongPressPanel() {
  if (unregisterMenuPanel) return;
  unregisterMenuPanel = registerNodeVisitor("engagementPanelSectionListRenderer", menuPanelVisitor, {
    name: "longPressPanel",
    shouldRun: function (_root, meta) {
      if (!configRead("enableLongPress")) return false;
      if (meta && typeof meta.text === "string" && meta.text.indexOf('"engagementPanelSectionListRenderer"') === -1) {
        return false;
      }
      return true;
    },
  });
}

export function destroyLongPressPanel() {
  if (unregisterMenuPanel) unregisterMenuPanel();
  unregisterMenuPanel = null;
}

export function addLongPress(items) {
  if (!configRead("enableLongPress")) return;
  if (!Array.isArray(items)) return;

  var batchFlags = menuBatchFlags();

  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    try {
      var card = unwrapCard(item);
      if (!card) continue;

      if (card.type === "lockupViewModel") {
        var lockup = card.node;
        if (!isSupportedVideoLockup(lockup)) continue;

        var existingLockupLongPress = getLockupLongPressCommand(lockup);
        if (existingLockupLongPress) {
          appendAxoActionsToMenu(getExistingMenuItems(existingLockupLongPress), item, batchFlags);
          continue;
        }

        var lvTitle = getLockupTitle(lockup);
        var lvThumbs = getLockupThumbnails(lockup);
        if (!lvTitle || !Array.isArray(lvThumbs) || lvThumbs.length === 0) continue;
        var lvLines = getLockupMetadataLines(lockup);
        var lvSubtitle = lvLines[0] || "";
        var lvTapCmd = getLockupTapCommand(lockup);
        var lvCopiedItem = makeQueuePayload(item);
        var lvDetails = makeVideoDetailsPayload(item);
        var lvData = longPressData({
          videoId: getLockupVideoId(lockup),
          thumbnails: copyThumbnails(lvThumbs),
          title: lvTitle,
          subtitle: lvSubtitle,
          watchEndpointData: copyPrimitiveFields(lvTapCmd.watchEndpoint),
          item: lvCopiedItem,
          details: lvDetails,
        });
        var lvBuiltItems =
          lvData &&
          lvData.showMenuCommand &&
          lvData.showMenuCommand.menu &&
          lvData.showMenuCommand.menu.menuRenderer &&
          lvData.showMenuCommand.menu.menuRenderer.items;
        appendHideChannelAction(lvBuiltItems, item);
        appendWave2Actions(lvBuiltItems, batchFlags);
        if (!lockup.rendererContext || typeof lockup.rendererContext !== "object") {
          lockup.rendererContext = {};
        }
        if (!lockup.rendererContext.commandContext || typeof lockup.rendererContext.commandContext !== "object") {
          lockup.rendererContext.commandContext = {};
        }
        if (
          !lockup.rendererContext.commandContext.onLongPress ||
          typeof lockup.rendererContext.commandContext.onLongPress !== "object"
        ) {
          lockup.rendererContext.commandContext.onLongPress = {};
        }
        lockup.rendererContext.commandContext.onLongPress.innertubeCommand = lvData;
        continue;
      }

      if (!isSupportedVideoTile(item.tileRenderer)) continue;

      // YouTube's own long-press command carries its menu ("Not interested",
      // "Go to channel", ...). Never replace it: when we can read its item list,
      // append Add to Queue, Video Details, and Wave 2 actions to it.
      if (item.tileRenderer.onLongPressCommand) {
        appendAxoActionsToMenu(getExistingMenuItems(item.tileRenderer.onLongPressCommand), item, batchFlags);
        continue;
      }

      // Decide from the source tile first so unsupported tiles skip payload copying.
      var tileMetadata = item.tileRenderer.metadata && item.tileRenderer.metadata.tileMetadataRenderer;
      if (!tileMetadata) continue;
      var thumbs =
        item.tileRenderer.header &&
        item.tileRenderer.header.tileHeaderRenderer &&
        item.tileRenderer.header.tileHeaderRenderer.thumbnail &&
        item.tileRenderer.header.tileHeaderRenderer.thumbnail.thumbnails;
      if (!thumbs) continue;
      var firstLine = tileMetadata.lines && tileMetadata.lines[0];
      var firstItem = firstLine && firstLine.lineRenderer && firstLine.lineRenderer.items && firstLine.lineRenderer.items[0];
      var subtitleNode = firstItem && firstItem.lineItemRenderer && firstItem.lineItemRenderer.text;
      if (!subtitleNode) continue;
      var subtitle =
        (subtitleNode.runs && subtitleNode.runs[0] && subtitleNode.runs[0].text) ||
        subtitleNode.simpleText ||
        "";

      var copiedItem = makeQueuePayload(item);
      var details = makeVideoDetailsPayload(item);
      var data = longPressData({
        videoId: copiedItem.tileRenderer.contentId,
        thumbnails: copiedItem.tileRenderer.header.tileHeaderRenderer.thumbnail.thumbnails,
        title: readTextNode(tileMetadata.title),
        subtitle: subtitle,
        watchEndpointData: copiedItem.tileRenderer.onSelectCommand.watchEndpoint,
        item: copiedItem,
        details: details,
      });
      var builtItems =
        data &&
        data.showMenuCommand &&
        data.showMenuCommand.menu &&
        data.showMenuCommand.menu.menuRenderer &&
        data.showMenuCommand.menu.menuRenderer.items;
      appendHideChannelAction(builtItems, item);
      appendWave2Actions(builtItems, batchFlags);
      item.tileRenderer.onLongPressCommand = data;
    } catch (err) {
      if (typeof reportNonFatal === "function") {
        reportNonFatal("longPressMenu:addLongPress", err);
      }
    }
  }
}

export { makeQueuePayload };
export { makeVideoDetailsPayload };
