// Long-press video menu.
import { configRead, cloneJSON } from "../config.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";
import {
  longPressData,
  queueMenuItem,
  videoDetailsMenuItem,
  audioModeMenuItem,
  sbJumpHighlightMenuItem,
  sbUpvoteMenuItem,
  sbDownvoteMenuItem,
  liveEdgeMenuItem,
} from "../ui/ytUI.js";

function makeQueuePayload(item) {
  const src = item.tileRenderer;
  const tile = {};
  if (src.contentType !== undefined) tile.contentType = src.contentType;
  if (src.style !== undefined) tile.style = src.style;
  if (src.contentId !== undefined) tile.contentId = src.contentId;
  if (src.trackingParams !== undefined) tile.trackingParams = src.trackingParams;
  if (src.metadata !== undefined) tile.metadata = cloneJSON(src.metadata);
  if (src.header !== undefined) tile.header = cloneJSON(src.header);
  if (src.onSelectCommand !== undefined) tile.onSelectCommand = cloneJSON(src.onSelectCommand);
  return { tileRenderer: tile };
}

function readTextNode(node) {
  if (!node) return "";
  if (typeof node.simpleText === "string") return node.simpleText;
  if (Array.isArray(node.runs)) {
    let out = "";
    for (let i = 0; i < node.runs.length; i++) {
      if (node.runs[i] && typeof node.runs[i].text === "string") out += node.runs[i].text;
    }
    return out;
  }
  return "";
}

function extractDuration(tile) {
  const overlays = tile?.header?.tileHeaderRenderer?.thumbnailOverlays;
  if (!Array.isArray(overlays)) return "";
  for (let i = 0; i < overlays.length; i++) {
    const timeStatus = overlays[i] && overlays[i].thumbnailOverlayTimeStatusRenderer;
    if (timeStatus && timeStatus.text) {
      const txt = readTextNode(timeStatus.text);
      if (txt) return txt;
    }
  }
  return "";
}

function makeVideoDetailsPayload(item) {
  const src = item.tileRenderer || {};
  const meta = src.metadata?.tileMetadataRenderer || {};
  const lines = Array.isArray(meta.lines) ? meta.lines : [];
  const lineTexts = [];
  for (let i = 0; i < lines.length; i++) {
    const items = lines[i]?.lineRenderer?.items;
    if (!Array.isArray(items)) continue;
    const parts = [];
    for (let j = 0; j < items.length; j++) {
      const txt = readTextNode(items[j]?.lineItemRenderer?.text);
      if (txt) parts.push(txt);
    }
    if (parts.length > 0) lineTexts.push(parts.join(" · "));
  }
  const thumbs = src.header?.tileHeaderRenderer?.thumbnail?.thumbnails;
  return {
    videoId: src.contentId || "",
    title: readTextNode(meta.title),
    channel: lineTexts[0] || "",
    metadata: lineTexts.slice(1).join(" · "),
    duration: extractDuration(src),
    thumbnails: Array.isArray(thumbs) ? cloneJSON(thumbs) : null,
  };
}

function hasQueueItem(items) {
  return items.some(
    (menuItem) =>
      menuItem?.menuServiceItemRenderer?.serviceEndpoint?.playlistEditEndpoint?.customAction
        ?.action === "ADD_TO_QUEUE",
  );
}

function hasSignalAction(items, actionName) {
  return items.some(
    (menuItem) =>
      menuItem?.menuServiceItemRenderer?.serviceEndpoint?.signalAction?.customAction?.action ===
      actionName,
  );
}

function isWatchContext() {
  const win = typeof window !== "undefined" ? window : null;
  const doc = typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function") {
    return isWatchPageActive(win, doc);
  }
  if (!win || !win.location) return false;
  const hash = String(win.location.hash || "");
  return /^#\/watch(?:[?&]|$)/i.test(hash) && /[?&]v=[^&]+/.test(hash);
}

function appendWave2Actions(menuItems) {
  if (!isWatchContext()) return;
  if (!Array.isArray(menuItems)) return;
  if (configRead("enableSponsorBlock") !== false) {
    if (
      typeof sbJumpHighlightMenuItem === "function" &&
      configRead("enableSponsorBlockHighlight") !== false &&
      !hasSignalAction(menuItems, "AXO_SB_JUMP_HIGHLIGHT")
    ) {
      menuItems.push(sbJumpHighlightMenuItem());
    }
    if (
      typeof sbUpvoteMenuItem === "function" &&
      !hasSignalAction(menuItems, "AXO_SB_UPVOTE")
    ) {
      menuItems.push(sbUpvoteMenuItem());
    }
    if (
      typeof sbDownvoteMenuItem === "function" &&
      !hasSignalAction(menuItems, "AXO_SB_DOWNVOTE")
    ) {
      menuItems.push(sbDownvoteMenuItem());
    }
  }
  if (
    typeof liveEdgeMenuItem === "function" &&
    configRead("enableLiveEdgeSync") !== false &&
    !hasSignalAction(menuItems, "AXO_JUMP_TO_LIVE_EDGE")
  ) {
    menuItems.push(liveEdgeMenuItem());
  }
}

export function addLongPress(items) {
  if (!configRead("enableLongPress")) return;
  if (!Array.isArray(items)) return;

  for (const item of items) {
    try {
      if (!item || !item.tileRenderer) continue;
      if (item.tileRenderer.style !== "TILE_STYLE_YTLR_DEFAULT") continue;
      if (!item.tileRenderer.contentId || !item.tileRenderer.onSelectCommand?.watchEndpoint) continue;

      // YouTube's own long-press command carries its menu ("Not interested",
      // "Go to channel", ...). Never replace it: when we can read its item list,
      // append Add to Queue, Video Details, and Wave 2 actions to it.
      if (item.tileRenderer.onLongPressCommand) {
        const existingItems =
          item.tileRenderer.onLongPressCommand?.showMenuCommand?.menu?.menuRenderer?.items;
        if (Array.isArray(existingItems)) {
          if (!hasQueueItem(existingItems)) {
            existingItems.push(queueMenuItem(makeQueuePayload(item)));
          }
          if (typeof videoDetailsMenuItem === "function" && !hasSignalAction(existingItems, "AXO_VIDEO_DETAILS")) {
            existingItems.push(videoDetailsMenuItem(makeVideoDetailsPayload(item)));
          }
          if (
            isWatchContext() &&
            typeof audioModeMenuItem === "function" &&
            configRead("enableAudioOnlyMode") !== false &&
            !hasSignalAction(existingItems, "AXO_TOGGLE_AUDIO_MODE")
          ) {
            existingItems.push(audioModeMenuItem());
          }
          appendWave2Actions(existingItems);
        }
        continue;
      }

      // Decide from the source tile first: deep-cloning is the expensive part, and
      // most tiles that reach here are rejected by one of these checks.
      const tileMetadata = item.tileRenderer.metadata?.tileMetadataRenderer;
      if (!tileMetadata) continue;
      if (!item.tileRenderer.header?.tileHeaderRenderer?.thumbnail?.thumbnails) continue;
      const subtitleNode = tileMetadata.lines?.[0]?.lineRenderer?.items?.[0]?.lineItemRenderer?.text;
      if (!subtitleNode) continue;
      const subtitle = subtitleNode.runs?.[0]?.text || subtitleNode.simpleText || "";

      const copiedItem = makeQueuePayload(item);
      const details = makeVideoDetailsPayload(item);
      const data = longPressData({
        videoId: copiedItem.tileRenderer.contentId,
        thumbnails: copiedItem.tileRenderer.header.tileHeaderRenderer.thumbnail.thumbnails,
        title: readTextNode(tileMetadata.title),
        subtitle,
        watchEndpointData: copiedItem.tileRenderer.onSelectCommand.watchEndpoint,
        item: copiedItem,
        details,
      });
      const builtItems = data?.showMenuCommand?.menu?.menuRenderer?.items;
      appendWave2Actions(builtItems);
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
