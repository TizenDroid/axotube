// Video previews (inline playback on focus).
import { configRead, cloneJSON } from "../config.js";
import { previewsEnabled } from "../shared/performanceMode.js";
import { isBootHeld } from "../shared/bootState.js";
import { getLockupInlinePlayback } from "../shared/lockupHelper.js";

// A preview plays muted unless "Preview sound" is on: audio decode runs on every browse page.

// Watch-page suggestions (including the continuation pages loaded while you
// scroll) must not preview: a preview starting over the suggestions takes over
// the video that is still playing.
function onWatchPage() {
  return /#\/watch/.test(location.hash || "");
}

var initialFocusHandled = false;

export function addPreviews(items) {
  if (!Array.isArray(items)) return;
  if (!previewsEnabled()) {
    for (var i = 0; i < items.length; i++) {
      var offItem = items[i];
      if (!offItem || typeof offItem !== "object") continue;

      var lv = offItem.lockupViewModel;
      if (lv && typeof lv === "object") {
        if (lv.itemPlayback && typeof lv.itemPlayback === "object") {
          if (lv.itemPlayback.playbackCommand) {
            if (lv.itemPlayback.playbackCommand.startInlinePlaybackCommand) {
              delete lv.itemPlayback.playbackCommand.startInlinePlaybackCommand;
              if (Object.keys(lv.itemPlayback.playbackCommand).length === 0) {
                delete lv.itemPlayback.playbackCommand;
              }
            } else {
              delete lv.itemPlayback.playbackCommand;
            }
          }
          if (Object.keys(lv.itemPlayback).length === 0) {
            delete lv.itemPlayback;
          }
        }
        continue;
      }

      var tr = offItem.tileRenderer;
      if (!tr) continue;
      if (tr.onFocusCommand && tr.onFocusCommand.startInlinePlaybackCommand) {
        delete tr.onFocusCommand.startInlinePlaybackCommand;
        if (Object.keys(tr.onFocusCommand).length === 0) {
          delete tr.onFocusCommand;
        }
      }
      if (tr.inlinePlaybackEndpoint) {
        delete tr.inlinePlaybackEndpoint;
      }
    }
    return;
  }
  if (onWatchPage()) return;
  // The tile that holds focus when the first screen appears (the first tile of the first batch,
  // while the splash is up) gets no preview. Its 3 s timer would otherwise run during the splash
  // and fire as soon as the splash clears. Every other tile keeps its preview.
  var initialFocusTile = isBootHeld() && !initialFocusHandled;
  var durationMs = configRead("previewLengthSeconds") * 1000; // read once, not per item
  var muted = !configRead("previewSound");
  for (var j = 0; j < items.length; j++) {
    var item = items[j];
    if (!item || typeof item !== "object") continue;

    if (item.lockupViewModel && typeof item.lockupViewModel === "object") {
      var pbCmd = getLockupInlinePlayback(item.lockupViewModel);
      if (pbCmd) {
        var inlineTarget = pbCmd.startInlinePlaybackCommand || pbCmd;
        inlineTarget.muted = muted;
        if (durationMs > 0) inlineTarget.durationMs = durationMs;
      }
      continue;
    }

    if (!item.tileRenderer) continue;
    var watchEndpoint = item.tileRenderer.onSelectCommand && item.tileRenderer.onSelectCommand.watchEndpoint;
    if (!watchEndpoint) continue;
    if (item.tileRenderer.onFocusCommand && item.tileRenderer.onFocusCommand.playbackEndpoint) continue;
    if (item.tileRenderer.onFocusCommand && item.tileRenderer.onFocusCommand.commandExecutorCommand) continue;
    var existingInline =
      item.tileRenderer.onFocusCommand && item.tileRenderer.onFocusCommand.startInlinePlaybackCommand;
    if (existingInline && existingInline.playbackEndpoint) {
      // Preserve YouTube's native inline playback command and delay; only sync muted/duration.
      existingInline.muted = muted;
      if (durationMs > 0) existingInline.durationMs = durationMs;
      continue;
    }
    if (initialFocusTile) {
      initialFocusTile = false;
      initialFocusHandled = true;
      continue;
    }

    var copiedEndpoint = cloneJSON({ watchEndpoint: watchEndpoint });
    item.tileRenderer.onFocusCommand = {
      startInlinePlaybackCommand: {
        blockAdoption: true,
        caption: false,
        delayMs: 3000,
        durationMs: durationMs,
        muted: muted,
        restartPlaybackBeforeSeconds: 10,
        resumeVideo: true,
        playbackEndpoint: copiedEndpoint,
      },
    };
  }
}
