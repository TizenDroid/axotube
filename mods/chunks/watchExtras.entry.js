// On-demand chunk entry: Heavy optional watch-page visuals (chunks/watch-extras.js).
import { initMostReplayedHeatmap, destroyMostReplayedHeatmap } from "../features/mostReplayedHeatmap.js";
import { initCreatorHearts, destroyCreatorHearts } from "../features/creatorHearts.js";

(function () {
  var win = typeof window !== "undefined" ? window : null;
  if (!win) return;
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  win.__AXOTUBE_CHUNKS__["watch-extras"] = {
    initMostReplayedHeatmap: initMostReplayedHeatmap,
    destroyMostReplayedHeatmap: destroyMostReplayedHeatmap,
    initCreatorHearts: initCreatorHearts,
    destroyCreatorHearts: destroyCreatorHearts,
  };
})();
