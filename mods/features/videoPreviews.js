// Video previews (inline playback on focus).
import { configRead, cloneJSON } from "../config.js";
import { previewsEnabled } from "../shared/performanceMode.js";
import { isBootHeld } from "../shared/bootState.js";

// A preview plays muted unless "Preview sound" is on: audio decode runs on every browse page.

// Watch-page suggestions (including the continuation pages loaded while you
// scroll) must not preview: a preview starting over the suggestions takes over
// the video that is still playing.
function onWatchPage() {
  return /#\/watch/.test(location.hash || "");
}

let initialFocusHandled = false;

export function addPreviews(items) {
  if (!Array.isArray(items)) return;
  if (!previewsEnabled()) {
    for (var i = 0; i < items.length; i++) {
      var offItem = items[i];
      var tr = offItem && offItem.tileRenderer;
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
  let initialFocusTile = isBootHeld() && !initialFocusHandled;
  const durationMs = configRead("previewLengthSeconds") * 1000; // read once, not per item
  const muted = !configRead("previewSound");
  for (const item of items) {
    if (!item.tileRenderer) continue;
    const watchEndpoint = item.tileRenderer.onSelectCommand?.watchEndpoint;
    if (!watchEndpoint) continue;
    if (item.tileRenderer?.onFocusCommand?.playbackEndpoint) continue;
    if (item.tileRenderer?.onFocusCommand?.commandExecutorCommand) continue;
    const existingInline = item.tileRenderer?.onFocusCommand?.startInlinePlaybackCommand;
    if (existingInline?.playbackEndpoint) {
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

    const copiedEndpoint = cloneJSON({ watchEndpoint });
    item.tileRenderer.onFocusCommand = {
      startInlinePlaybackCommand: {
        blockAdoption: true,
        caption: false,
        delayMs: 3000,
        durationMs,
        muted,
        restartPlaybackBeforeSeconds: 10,
        resumeVideo: true,
        playbackEndpoint: copiedEndpoint,
      },
    };
  }
}
