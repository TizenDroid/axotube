// On-demand chunk entry: Optional browse/search/UX enhancements (chunks/browse-extras.js).
import { initQwertyKeyboard, destroyQwertyKeyboard } from "../features/qwertyKeyboard.js";
import { initOriginalTitles, destroyOriginalTitles } from "../features/originalTitles.js";
import { initClock, destroyClock } from "../features/clock.js";
import { initNumberKeyShortcuts, destroyNumberKeyShortcuts } from "../features/numberKeyShortcuts.js";
import { initFidelityMode, destroyFidelityMode } from "../features/fidelityMode.js";

var win = typeof window !== "undefined" ? window : null;
if (win) {
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  win.__AXOTUBE_CHUNKS__["browse-extras"] = {
    initQwertyKeyboard: initQwertyKeyboard,
    destroyQwertyKeyboard: destroyQwertyKeyboard,
    initOriginalTitles: initOriginalTitles,
    destroyOriginalTitles: destroyOriginalTitles,
    initClock: initClock,
    destroyClock: destroyClock,
    initNumberKeyShortcuts: initNumberKeyShortcuts,
    destroyNumberKeyShortcuts: destroyNumberKeyShortcuts,
    initFidelityMode: initFidelityMode,
    destroyFidelityMode: destroyFidelityMode,
  };
}
