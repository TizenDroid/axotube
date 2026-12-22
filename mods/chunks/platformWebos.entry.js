// On-demand chunk entry: LG webOS-only enhancements (chunks/platform-webos.js).
import {
  initWebosNoReloadSpeed,
  destroyWebosNoReloadSpeed,
} from "../features/webosNoReloadSpeed.js";

var win = typeof window !== "undefined" ? window : null;
if (win) {
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  win.__AXOTUBE_CHUNKS__["platform-webos"] = {
    initWebosNoReloadSpeed: initWebosNoReloadSpeed,
    destroyWebosNoReloadSpeed: destroyWebosNoReloadSpeed,
  };
}
