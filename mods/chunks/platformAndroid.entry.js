// On-demand chunk entry: Android TV-only enhancements (chunks/platform-android.js).
import {
  initAndroidTvUpgrades,
  destroyAndroidTvUpgrades,
} from "../features/androidTvUpgrades.js";

var win = typeof window !== "undefined" ? window : null;
if (win) {
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  win.__AXOTUBE_CHUNKS__["platform-android"] = {
    initAndroidTvUpgrades: initAndroidTvUpgrades,
    destroyAndroidTvUpgrades: destroyAndroidTvUpgrades,
  };
}
