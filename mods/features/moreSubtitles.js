// axotube Subtitle Localization Mod
// Automatically adds user's local language to subtitle auto-translate menu if not present

import { configRead } from "../config.js";
import { getLanguageNames } from "../translations/language-names.js";
import { onWatchEnter } from "../shared/playerLifecycle.js";
import { scheduleTimeout } from "../shared/scheduler.js";

let _cachedLanguageCodes = null;
let _cachedComprehensiveList = null;

// Static ES5 country-to-primary-language map for Chromium 38-47 (Tizen 4) where Intl.Locale is absent.
const COUNTRY_LANGUAGE_MAP = {
  AF: "fa", AL: "sq", DZ: "ar", AR: "es", AM: "hy", AU: "en", AT: "de", AZ: "az",
  BD: "bn", BY: "be", BE: "nl", BA: "bs", BR: "pt", BG: "bg", KH: "km", CA: "en",
  CL: "es", CN: "zh-CN", CO: "es", HR: "hr", CZ: "cs", DK: "da", EG: "ar", EE: "et",
  ET: "am", FI: "fi", FR: "fr", GE: "ka", DE: "de", GR: "el", HK: "zh-HK", HU: "hu",
  IS: "is", IN: "hi", ID: "id", IR: "fa", IQ: "ar", IE: "en", IL: "he", IT: "it",
  JP: "ja", JO: "ar", KZ: "kk", KE: "sw", KR: "ko", KW: "ar", KG: "ky", LA: "lo",
  LV: "lv", LB: "ar", LT: "lt", MK: "mk", MY: "ms", MT: "mt", MX: "es", MN: "mn",
  MA: "ar", MM: "my", NP: "ne", NL: "nl", NZ: "en", NG: "en", NO: "no", PK: "ur",
  PE: "es", PH: "fil", PL: "pl", PT: "pt", QA: "ar", RO: "ro", RU: "ru", SA: "ar",
  RS: "sr", SG: "zh-CN", SK: "sk", SI: "sl", ZA: "en", ES: "es", LK: "si", SE: "sv",
  CH: "de", TW: "zh-TW", TH: "th", TR: "tr", UA: "uk", AE: "ar", GB: "en", US: "en",
  UZ: "uz", VE: "es", VN: "vi",
};

function getLanguageCodes() {
  if (_cachedLanguageCodes) return _cachedLanguageCodes;
  _cachedLanguageCodes = [
    "af", "sq", "am", "ar", "hy", "as", "az", "eu", "be", "bn", "bs", "bg", "my",
    "ca", "zh-CN", "zh-TW", "zh-HK", "hr", "cs", "da", "nl", "en", "et", "fil",
    "fi", "fr", "gl", "ka", "de", "el", "gu", "he", "hi", "hu", "is", "id", "ga",
    "it", "ja", "kn", "kk", "km", "ko", "ky", "lo", "lv", "lt", "mk", "ms", "ml",
    "mt", "mr", "mn", "ne", "no", "or", "fa", "pl", "pt", "pa", "ro", "ru", "sr",
    "si", "sk", "sl", "es", "sw", "sv", "ta", "te", "th", "tr", "uk", "ur", "uz",
    "vi", "cy", "yi", "yo", "zu",
  ];
  return _cachedLanguageCodes;
}

export function getComprehensiveLanguageList() {
  if (_cachedComprehensiveList) return _cachedComprehensiveList;
  const codes = getLanguageCodes();
  try {
    const languages = getLanguageNames();
    const map = {};
    codes.forEach((code) => {
      if (code.indexOf("-") !== -1) {
        const parts = code.split("-");
        const lang = parts[0];
        const region = parts[1];
        const languageName = languages.language.standard.long[lang] || code;
        const regionName = languages.region.long[region] || region;
        map[code] = `${languageName} (${regionName})`;
      } else {
        map[code] = languages.language.standard.long[code] || code;
      }
    });
    _cachedComprehensiveList = map;
    return map;
  } catch (e) {
    const fallback = {};
    codes.forEach((c) => (fallback[c] = c));
    return fallback;
  }
}

export function getCountryLanguage(countryCode) {
  if (!countryCode) return null;
  try {
    const languages = getLanguageNames();
    const region = String(countryCode).toUpperCase();
    const mapped = COUNTRY_LANGUAGE_MAP[region];
    if (mapped) {
      const name = languages.language.standard.long[mapped] || mapped;
      return { code: mapped, name: name };
    }
    if (typeof Intl !== "undefined" && typeof Intl.Locale === "function") {
      const base = new Intl.Locale("und", { region: region });
      const maximized = base.maximize ? base.maximize() : base;
      const lang = maximized.language || "en";
      return { code: lang, name: languages.language.standard.long[lang] || lang };
    }
    return { code: "en", name: languages.language.standard.long.en || "English" };
  } catch (e) {
    console.warn("[AxoTube:moreSubtitles] Could not infer language for country", countryCode, e);
    return null;
  }
}

let isPatched = false;

function getUserCountryCode() {
  try {
    if (window.yt && window.yt.config_ && window.yt.config_.GL) return window.yt.config_.GL;
    console.warn("[AxoTube:moreSubtitles] Could not determine user country code");
    return null;
  } catch (error) {
    console.error("[AxoTube:moreSubtitles] Error getting country code:", error);
    return null;
  }
}

function languageExistsInMenu(items, languageCode, languageName) {
  return items.some((item) => {
    const commands = item.compactLinkRenderer?.serviceEndpoint?.commandExecutorCommand?.commands;
    const translationLang = commands?.[0]?.selectSubtitlesTrackCommand?.translationLanguage;
    return !!(
      translationLang &&
      (translationLang.languageCode === languageCode ||
        translationLang.languageName === languageName)
    );
  });
}

function createLanguageOption(languageCode, languageName) {
  return {
    compactLinkRenderer: {
      title: { simpleText: languageName },
      serviceEndpoint: {
        commandExecutorCommand: {
          commands: [
            {
              selectSubtitlesTrackCommand: { translationLanguage: { languageCode, languageName } },
            },
            {
              openClientOverlayAction: {
                type: "CLIENT_OVERLAY_TYPE_CAPTIONS_LANGUAGE",
                updateAction: true,
              },
            },
            { signalAction: { signal: "POPUP_BACK" } },
          ],
        },
      },
      secondaryIcon: { iconType: "RADIO_BUTTON_UNCHECKED" },
    },
  };
}

function getExistingLanguages(items) {
  const existingLanguages = new Set();
  items.forEach((item) => {
    const commands = item.compactLinkRenderer?.serviceEndpoint?.commandExecutorCommand?.commands;
    const translationLang = commands?.[0]?.selectSubtitlesTrackCommand?.translationLanguage;
    if (translationLang) {
      existingLanguages.add(translationLang.languageCode);
      existingLanguages.add(translationLang.languageName);
    }
  });
  return existingLanguages;
}

function createSectionTitle(title) {
  return {
    overlayMessageRenderer: {
      title: { simpleText: "" },
      subtitle: { simpleText: title },
      style: "OVERLAY_MESSAGE_STYLE_SUBSECTION_TITLE",
    },
  };
}

export function patchSubtitleMenu() {
  if (isPatched) return true;
  if (typeof window === "undefined" || !window._yttv) return false;

  let yttvInstance = null;
  try {
    for (const key in window._yttv) {
      try {
        const obj = window._yttv[key];
        if (obj && obj.instance && typeof obj.instance.resolveCommand === "function") {
          yttvInstance = obj;
          break;
        }
      } catch (e) {}
    }
  } catch (e) {
    yttvInstance = null;
  }
  if (!yttvInstance) return false;
  if (yttvInstance.instance.resolveCommand.isPatchedBySubtitleLocalization) {
    isPatched = true;
    return true;
  }

  const originalResolveCommand = yttvInstance.instance.resolveCommand;
  yttvInstance.instance.resolveCommand = function (cmd, _) {
    if (cmd?.openPopupAction?.uniqueId === "CLIENT_OVERLAY_TYPE_CAPTIONS_AUTO_TRANSLATE") {
      const showUserLanguage = configRead("enableShowUserLanguage");
      const showOtherLanguages = configRead("enableShowOtherLanguages");
      if (!showUserLanguage && !showOtherLanguages) {
        return originalResolveCommand.apply(this, arguments);
      }

      const items =
        cmd.openPopupAction?.popup?.overlaySectionRenderer?.overlay?.overlayTwoPanelRenderer
          ?.actionPanel?.overlayPanelRenderer?.content?.overlayPanelItemListRenderer?.items;
      if (!Array.isArray(items)) return originalResolveCommand.apply(this, arguments);

      const existingLanguages = getExistingLanguages(items);
      if (showUserLanguage) {
        const userCountryCode = getUserCountryCode();
        const userLanguage = getCountryLanguage(userCountryCode);
        if (userLanguage && !languageExistsInMenu(items, userLanguage.code, userLanguage.name)) {
          const userLanguageOption = createLanguageOption(userLanguage.code, userLanguage.name);
          const recommendedIndex = items.findIndex(
            (item) => item.overlayMessageRenderer?.subtitle?.simpleText === "Recommended languages",
          );
          if (recommendedIndex > -1) {
            items.splice(recommendedIndex + 1, 0, userLanguageOption);
          } else {
            const otherLanguagesIndex = items.findIndex(
              (item) => item.overlayMessageRenderer?.subtitle?.simpleText === "Other languages",
            );
            if (otherLanguagesIndex > -1) items.splice(otherLanguagesIndex, 0, userLanguageOption);
            else items.unshift(userLanguageOption);
          }
          existingLanguages.add(userLanguage.code);
          existingLanguages.add(userLanguage.name);
        }
      }

      if (showOtherLanguages) {
        const allLangs = getComprehensiveLanguageList();
        const missingLanguages = Object.keys(allLangs)
          .map((code) => [code, allLangs[code]])
          .filter((pair) => !existingLanguages.has(pair[0]) && !existingLanguages.has(pair[1]))
          .sort((a, b) => a[1].localeCompare(b[1]));
        if (missingLanguages.length > 0) {
          items.push(createSectionTitle("Other Languages"));
          missingLanguages.forEach((pair) => items.push(createLanguageOption(pair[0], pair[1])));
        }
      }
    }
    return originalResolveCommand.apply(this, arguments);
  };

  yttvInstance.instance.resolveCommand.isPatchedBySubtitleLocalization = true;
  isPatched = true;
  return true;
}

let subtitlePollCount = 0;
const SUBTITLE_POLL_LIMIT = 30;
const SUBTITLE_POLL_DELAY_MS = 500;
let subtitlePollCancel = null;
let unsubWatchEnter = null;

function attemptSubtitlePatch() {
  subtitlePollCancel = null;
  if (isPatched || !subtitleBooted) return;
  subtitlePollCount += 1;
  if (patchSubtitleMenu()) return;
  if (subtitlePollCount >= SUBTITLE_POLL_LIMIT) {
    console.warn("[AxoTube:moreSubtitles] resolveCommand did not become ready in time.");
    return;
  }
  subtitlePollCancel = scheduleTimeout(attemptSubtitlePatch, SUBTITLE_POLL_DELAY_MS);
}

let subtitleDomListener = null;
let subtitleBooted = false;

export function initMoreSubtitles() {
  if (subtitleBooted) {
    if (!isPatched) {
      subtitlePollCount = 0;
      attemptSubtitlePatch();
    }
    return;
  }
  subtitleBooted = true;
  subtitlePollCount = 0;
  if (!unsubWatchEnter && typeof onWatchEnter === "function") {
    unsubWatchEnter = onWatchEnter(() => {
      if (!isPatched && subtitleBooted) {
        subtitlePollCount = 0;
        attemptSubtitlePatch();
      }
    });
  }
  if (typeof document !== "undefined" && document.readyState === "loading") {
    subtitleDomListener = attemptSubtitlePatch;
    document.addEventListener("DOMContentLoaded", subtitleDomListener);
  } else {
    attemptSubtitlePatch();
  }
}

export function destroyMoreSubtitles() {
  subtitleBooted = false;
  subtitlePollCount = 0;
  if (typeof subtitlePollCancel === "function") {
    subtitlePollCancel();
    subtitlePollCancel = null;
  }
  if (typeof unsubWatchEnter === "function") {
    try {
      unsubWatchEnter();
    } catch (e) {}
    unsubWatchEnter = null;
  }
  if (subtitleDomListener && typeof document !== "undefined" && typeof document.removeEventListener === "function") {
    document.removeEventListener("DOMContentLoaded", subtitleDomListener);
    subtitleDomListener = null;
  }
}
