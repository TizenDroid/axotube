// On-demand chunk entry: Subtitle Localization & Language Names (chunks/subtitles.js).
import {
  getComprehensiveLanguageList,
  getCountryLanguage,
  initMoreSubtitles,
  destroyMoreSubtitles,
} from "../features/moreSubtitles.js";

(function () {
  var win = typeof window !== "undefined" ? window : null;
  if (!win) return;
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  win.__AXOTUBE_CHUNKS__["subtitles"] = {
    getComprehensiveLanguageList: getComprehensiveLanguageList,
    getCountryLanguage: getCountryLanguage,
    initMoreSubtitles: initMoreSubtitles,
    destroyMoreSubtitles: destroyMoreSubtitles,
  };
})();
