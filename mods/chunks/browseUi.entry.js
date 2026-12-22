// On-demand browse UI enhancements chunk (chunks/browse-ui.js).
import { registerChunk } from "../core/chunkLoader.js";
import { initCustomUI, isPlayerBarPatched } from "../ui/customUI.js";
import { initHqThumbnailsFocusObserver } from "../features/hqThumbnailsFocusObserver.js";
import { initDisableWhosWatching } from "../ui/disableWhosWatching.js";
import { initPanelShrink } from "../features/panelShrink.js";
import { initFocusPrefetch, destroyFocusPrefetch } from "../features/focusPrefetch.js";
import { initContinuationPrefetch } from "../features/continuationPrefetch.js";
import { initFeatureTweaks } from "../features/featureTweaks.js";
import { initEnableFeatures } from "../features/enableFeatures.js";

registerChunk("browse-ui", {
  initCustomUI: initCustomUI,
  isPlayerBarPatched: isPlayerBarPatched,
  initHqThumbnailsFocusObserver: initHqThumbnailsFocusObserver,
  initDisableWhosWatching: initDisableWhosWatching,
  initPanelShrink: initPanelShrink,
  initFocusPrefetch: initFocusPrefetch,
  destroyFocusPrefetch: destroyFocusPrefetch,
  initContinuationPrefetch: initContinuationPrefetch,
  initFeatureTweaks: initFeatureTweaks,
  initEnableFeatures: initEnableFeatures,
});
