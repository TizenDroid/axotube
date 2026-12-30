// Centralized ES5-safe helpers for unified handling of legacy tileRenderer
// and 2026 lockupViewModel Innertube card nodes.

function readTextRuns(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node.content === "string") return node.content;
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

export function unwrapCard(item) {
  if (!item || typeof item !== "object") return null;
  if (item.tileRenderer && typeof item.tileRenderer === "object") {
    return { type: "tileRenderer", node: item.tileRenderer };
  }
  if (item.lockupViewModel && typeof item.lockupViewModel === "object") {
    return { type: "lockupViewModel", node: item.lockupViewModel };
  }
  return null;
}

export function getLockupTapCommand(node) {
  if (!node || typeof node !== "object") return null;
  var cmd =
    node.rendererContext &&
    node.rendererContext.commandContext &&
    node.rendererContext.commandContext.onTap &&
    node.rendererContext.commandContext.onTap.innertubeCommand;
  return cmd && typeof cmd === "object" ? cmd : null;
}

export function getLockupLongPressCommand(node) {
  if (!node || typeof node !== "object") return null;
  var cmd =
    node.rendererContext &&
    node.rendererContext.commandContext &&
    node.rendererContext.commandContext.onLongPress &&
    node.rendererContext.commandContext.onLongPress.innertubeCommand;
  return cmd && typeof cmd === "object" ? cmd : null;
}

export function getLockupVideoId(node) {
  if (!node || typeof node !== "object") return "";
  if (typeof node.contentId === "string" && node.contentId) {
    return node.contentId;
  }
  var tap = getLockupTapCommand(node);
  if (tap) {
    if (tap.watchEndpoint && typeof tap.watchEndpoint.videoId === "string" && tap.watchEndpoint.videoId) {
      return tap.watchEndpoint.videoId;
    }
    if (
      tap.reelWatchEndpoint &&
      typeof tap.reelWatchEndpoint.videoId === "string" &&
      tap.reelWatchEndpoint.videoId
    ) {
      return tap.reelWatchEndpoint.videoId;
    }
  }
  return "";
}

export function getLockupTitle(node) {
  if (!node || typeof node !== "object") return "";
  var title =
    node.metadata &&
    node.metadata.lockupMetadataViewModel &&
    node.metadata.lockupMetadataViewModel.title;
  return readTextRuns(title);
}

export function setLockupTitle(node, title) {
  if (!node || typeof node !== "object" || typeof title !== "string") return false;
  var meta = node.metadata && node.metadata.lockupMetadataViewModel;
  if (!meta || typeof meta !== "object") return false;
  if (!meta.title || typeof meta.title !== "object") {
    meta.title = { content: title };
    return true;
  }
  meta.title.content = title;
  if (typeof meta.title.simpleText === "string") {
    meta.title.simpleText = title;
  }
  if (Array.isArray(meta.title.runs)) {
    meta.title.runs = [{ text: title }];
  }
  return true;
}

export function getLockupThumbnails(node) {
  if (!node || typeof node !== "object") return null;
  var sources =
    node.contentImage &&
    node.contentImage.thumbnailViewModel &&
    node.contentImage.thumbnailViewModel.image &&
    node.contentImage.thumbnailViewModel.image.sources;
  return Array.isArray(sources) ? sources : null;
}

export function getLockupWatchedPercent(node) {
  if (!node || typeof node !== "object") return 0;
  var overlays =
    node.contentImage &&
    node.contentImage.thumbnailViewModel &&
    node.contentImage.thumbnailViewModel.overlays;
  if (!Array.isArray(overlays)) return 0;
  for (var i = 0; i < overlays.length; i++) {
    var ov = overlays[i];
    if (!ov || typeof ov !== "object") continue;
    var pb =
      (ov.thumbnailBottomOverlayViewModel &&
        ov.thumbnailBottomOverlayViewModel.progressBar &&
        ov.thumbnailBottomOverlayViewModel.progressBar.thumbnailOverlayProgressBarViewModel) ||
      ov.thumbnailOverlayProgressBarViewModel;
    if (pb && typeof pb.startPercent === "number" && isFinite(pb.startPercent)) {
      return pb.startPercent;
    }
  }
  return 0;
}

export function isLockupShort(node) {
  if (!node || typeof node !== "object") return false;
  if (typeof node.contentType === "string" && node.contentType) {
    var upper = node.contentType.toUpperCase();
    if (upper === "LOCKUP_CONTENT_TYPE_SHORT" || upper.indexOf("SHORT") !== -1) {
      return true;
    }
  }
  var tap = getLockupTapCommand(node);
  if (tap && tap.reelWatchEndpoint) {
    return true;
  }
  return false;
}

export function getLockupInlinePlayback(node) {
  if (!node || typeof node !== "object") return null;
  var pb = node.itemPlayback && node.itemPlayback.playbackCommand;
  return pb && typeof pb === "object" ? pb : null;
}

export function getLockupMetadataLines(node) {
  var out = [];
  if (!node || typeof node !== "object") return out;
  var lm = node.metadata && node.metadata.lockupMetadataViewModel;
  var rows =
    lm &&
    lm.metadata &&
    lm.metadata.contentMetadataViewModel &&
    lm.metadata.contentMetadataViewModel.metadataRows;
  if (!Array.isArray(rows)) return out;
  for (var i = 0; i < rows.length; i++) {
    var parts = rows[i] && rows[i].metadataParts;
    if (!Array.isArray(parts)) continue;
    var rowParts = [];
    for (var j = 0; j < parts.length; j++) {
      var txt = parts[j] && readTextRuns(parts[j].text);
      if (txt) rowParts.push(txt);
    }
    if (rowParts.length > 0) {
      out.push(rowParts.join(" · "));
    }
  }
  return out;
}

// The channel name a video card shows under its title: the first text of the
// first metadata line. "" when the card shows none.
export function getCardChannelName(item) {
  var card = unwrapCard(item);
  if (!card) return "";
  var meta = card.node.metadata;
  if (!meta) return "";
  if (card.type === "lockupViewModel") {
    var lm = meta.lockupMetadataViewModel;
    var rows =
      lm &&
      lm.metadata &&
      lm.metadata.contentMetadataViewModel &&
      lm.metadata.contentMetadataViewModel.metadataRows;
    var parts = rows && rows[0] && rows[0].metadataParts;
    return readTextRuns(parts && parts[0] && parts[0].text).trim();
  }
  var lines = meta.tileMetadataRenderer && meta.tileMetadataRenderer.lines;
  var items = lines && lines[0] && lines[0].lineRenderer && lines[0].lineRenderer.items;
  var first = items && items[0] && items[0].lineItemRenderer;
  return readTextRuns(first && first.text).trim();
}
