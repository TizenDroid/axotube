// Number Key Shortcuts (0-9) for TV remotes & keyboards.
// Modes:
//   "off"         - disabled
//   "navigation"  - 1 Home, 2 Search, 3 Subtitles, 4 Stats for Nerds, 5 Subscriptions,
//                   0 Restart video (watch page) or Reload app (off watch page)
//   "seekPercent" - watch page only: 0 -> 0%, 1 -> 10%, ..., 9 -> 90% of video.duration
// Strictly ES5 / Chromium 38-47 safe.
import { configRead } from "../config.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import {
  isWatchPageActive,
  hasOpenOverlayInDom,
  isTextInputActive,
  isElementClosingOrHidden,
} from "../shared/ytSelectors.js";
import { getCurrentPlayer, getCurrentVideo } from "../shared/playerLifecycle.js";
import { getDuration, seekTo } from "../shared/player/controller.js";
import { tryDispatchNativeCommand } from "../shared/nativeCommand.js";
import { showToast } from "../ui/ytUI.js";
import { t } from "../translations/t.js";
import { createDepResolver } from "../shared/featureDeps.js";

var initialized = false;
var unregisterKeys = null;
var boundDeps = null;

var KEYBOARD_SELECTORS = ["ytlr-keyboard", "ytlr-search-text-box"];

export function extractDigitFromEvent(event) {
  if (!event) return -1;
  var code = typeof event.keyCode === "number" ? event.keyCode : typeof event.which === "number" ? event.which : 0;
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 96 && code <= 105) return code - 96;
  if (typeof event.key === "string" && /^[0-9]$/.test(event.key)) {
    return parseInt(event.key, 10);
  }
  return -1;
}

export function formatSeekTimestamp(seconds) {
  var total = Math.max(0, Math.floor(Number(seconds) || 0));
  var hours = Math.floor(total / 3600);
  var mins = Math.floor((total % 3600) / 60);
  var secs = total % 60;
  var secStr = secs < 10 ? "0" + secs : String(secs);
  if (hours > 0) {
    var minStr = mins < 10 ? "0" + mins : String(mins);
    return hours + ":" + minStr + ":" + secStr;
  }
  return mins + ":" + secStr;
}

function isOnScreenKeyboardOpen(doc, win) {
  if (!doc || typeof doc.querySelector !== "function") return false;
  for (var i = 0; i < KEYBOARD_SELECTORS.length; i++) {
    try {
      var el = doc.querySelector(KEYBOARD_SELECTORS[i]);
      if (!el) continue;
      if (typeof isElementClosingOrHidden === "function") {
        if (!isElementClosingOrHidden(el, win)) return true;
      } else {
        if (el.hidden !== true && (!el.style || (el.style.display !== "none" && el.style.visibility !== "hidden"))) {
          return true;
        }
      }
    } catch (e) {}
  }
  return false;
}

function navigateCommand(command, fallbackHash, deps) {
  var dispatched = false;
  if (typeof deps.tryDispatchNativeCommand === "function") {
    try {
      var res = deps.tryDispatchNativeCommand(command);
      dispatched = !!(res && res.dispatched);
    } catch (e) {}
  }
  if (!dispatched && deps.window && deps.window.location) {
    try {
      deps.window.location.hash = fallbackHash;
    } catch (e) {}
  }
}

function navigateBrowse(browseId, fallbackHash, deps) {
  navigateCommand({ browseEndpoint: { browseId: browseId } }, fallbackHash, deps);
}

function isAsrCaptionTrack(track) {
  if (!track) return false;
  if (String(track.kind || "").toLowerCase() === "asr") return true;
  return /^a\./.test(String(track.vss_id || track.vssId || ""));
}

function toggleSubtitlesOnPlayer(player, readCfg) {
  if (!player || typeof player.getOption !== "function" || typeof player.setOption !== "function") {
    return { ok: false, state: "unavailable" };
  }
  try {
    if (typeof player.loadModule === "function") {
      try {
        player.loadModule("captions");
      } catch (e) {}
    }
    var current = player.getOption("captions", "track");
    var subOn = typeof player.isSubtitlesOn === "function" ? !!player.isSubtitlesOn() : !!(current && current.languageCode);
    if ((current && current.languageCode) || subOn) {
      player.setOption("captions", "track", {});
      if (typeof player.toggleSubtitlesOff === "function") {
        try {
          player.toggleSubtitlesOff();
        } catch (e) {}
      }
      try {
        var offData = typeof player.getVideoData === "function" ? player.getVideoData() : null;
        if (typeof window !== "undefined" && window) {
          window.__axotubeUserCaptionOffVideoId = (offData && offData.video_id) || null;
        }
      } catch (e) {}
      return { ok: true, state: "off" };
    }
    var tracks = player.getOption("captions", "tracklist", { includeAsr: true });
    if (!Array.isArray(tracks) || tracks.length === 0) {
      tracks = player.getOption("captions", "tracklist");
    }
    if (!Array.isArray(tracks) || tracks.length === 0) {
      return { ok: false, state: "unavailable" };
    }
    var prefLang = String((readCfg && readCfg("autoSubtitleLanguage")) || "en").toLowerCase().split("-")[0];
    var forceEnAuto = !!(readCfg && readCfg("autoSubtitleForceEnglishAuto"));
    var allowAuto = readCfg ? readCfg("autoSubtitleAllowAuto") !== false : true;
    var manualMatch = null;
    var asrMatch = null;
    for (var i = 0; i < tracks.length; i++) {
      var item = tracks[i];
      if (!item || !item.languageCode) continue;
      var base = String(item.languageCode).toLowerCase().split("-")[0];
      var matchLang = forceEnAuto ? base === "en" : base === prefLang;
      if (!matchLang) continue;
      if (isAsrCaptionTrack(item)) {
        if (!asrMatch) asrMatch = item;
      } else if (!manualMatch) {
        manualMatch = item;
      }
    }
    var chosen = forceEnAuto ? (asrMatch || manualMatch) : (manualMatch || (allowAuto ? asrMatch : null));
    if (!chosen) chosen = tracks[0];
    player.setOption("captions", "track", chosen);
    if (typeof player.toggleSubtitlesOn === "function") {
      try {
        player.toggleSubtitlesOn();
      } catch (e) {}
    }
    try {
      if (typeof window !== "undefined" && window) {
        window.__axotubeUserCaptionOffVideoId = null;
      }
    } catch (e) {}
    return {
      ok: true,
      state: "on",
      label: chosen.displayName || chosen.languageCode || "CC",
    };
  } catch (e) {
    return { ok: false, state: "unavailable" };
  }
}

function toggleStatsForNerds(player, deps) {
  if (player) {
    if (typeof player.toggleVideoInfo === "function") {
      try {
        player.toggleVideoInfo();
        return true;
      } catch (e) {}
    }
    if (
      typeof player.isVideoInfoVisible === "function" &&
      typeof player.showVideoInfo === "function" &&
      typeof player.hideVideoInfo === "function"
    ) {
      try {
        if (player.isVideoInfoVisible()) {
          player.hideVideoInfo();
        } else {
          player.showVideoInfo();
        }
        return true;
      } catch (e) {}
    }
    if (typeof player.showVideoInfo === "function") {
      try {
        player.showVideoInfo();
        return true;
      } catch (e) {}
    }
  }
  if (typeof deps.tryDispatchNativeCommand === "function") {
    try {
      var res = deps.tryDispatchNativeCommand({ signalAction: { signal: "TOGGLE_STATS_FOR_NERDS" } });
      if (res && res.dispatched) return true;
    } catch (e) {}
  }
  return false;
}

function getDefaultDeps(d) {
  var win = d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null;
  var doc = win && win.document ? win.document : typeof document !== "undefined" ? document : null;
  return {
    window: win,
    document: doc,
    configRead: configRead,
    isWatchPageActive: isWatchPageActive,
    hasOpenOverlayInDom: hasOpenOverlayInDom,
    isTextInputActive: isTextInputActive,
    getCurrentPlayer: getCurrentPlayer,
    getCurrentVideo: getCurrentVideo,
    tryDispatchNativeCommand: tryDispatchNativeCommand,
    showToast: showToast,
    t: t,
    registerKeyHandler: registerKeyHandler,
  };
}

var resolveDeps = createDepResolver(getDefaultDeps);

function seekVideo(video, target, deps) {
  var p = deps && deps.getCurrentPlayer ? deps.getCurrentPlayer() : undefined;
  return seekTo(target, { video: video, player: p });
}

function handleNavigationDigit(digit, deps) {
  var onWatch = !!deps.isWatchPageActive(deps.window, deps.document);

  if (digit === 1) {
    navigateBrowse("FEtopics", "#/", deps);
    deps.showToast(
      deps.t("numberKeys.title", "Shortcut"),
      deps.t("numberKeys.home", "Home"),
    );
    return { handled: true, swallowKeyUp: true };
  }

  if (digit === 2) {
    navigateCommand({ searchEndpoint: { query: "" } }, "#/search", deps);
    deps.showToast(
      deps.t("numberKeys.title", "Shortcut"),
      deps.t("numberKeys.search", "Search"),
    );
    return { handled: true, swallowKeyUp: true };
  }

  if (digit === 3) {
    if (!onWatch) return false;
    var playerForSub = deps.getCurrentPlayer();
    var subResult = toggleSubtitlesOnPlayer(playerForSub, deps.configRead);
    if (!subResult.ok) {
      deps.showToast(
        deps.t("numberKeys.subtitles", "Subtitles"),
        deps.t("shortcuts.subtitlesUnavailable", "No subtitles available"),
      );
      return { handled: true, swallowKeyUp: true };
    }
    deps.showToast(
      deps.t("numberKeys.subtitles", "Subtitles"),
      subResult.state === "on"
        ? deps.t("shortcuts.subtitlesOn", "Subtitles on") +
            (subResult.label ? " (" + subResult.label + ")" : "")
        : deps.t("shortcuts.subtitlesOff", "Subtitles off"),
    );
    return { handled: true, swallowKeyUp: true };
  }

  if (digit === 4) {
    if (!onWatch) return false;
    var playerForStats = deps.getCurrentPlayer();
    var toggled = toggleStatsForNerds(playerForStats, deps);
    if (toggled) {
      deps.showToast(
        deps.t("numberKeys.title", "Shortcut"),
        deps.t("numberKeys.statsForNerds", "Stats for Nerds"),
      );
    }
    return { handled: true, swallowKeyUp: true };
  }

  if (digit === 5) {
    navigateBrowse("FEsubscriptions", "#/browse/FEsubscriptions", deps);
    deps.showToast(
      deps.t("numberKeys.title", "Shortcut"),
      deps.t("numberKeys.subscriptions", "Subscriptions"),
    );
    return { handled: true, swallowKeyUp: true };
  }

  if (digit === 0) {
    if (onWatch) {
      var video = deps.getCurrentVideo();
      if (!video) return false;
      seekVideo(video, 0, deps);
      deps.showToast(
        deps.t("numberKeys.title", "Shortcut"),
        deps.t("numberKeys.restarted", "Restarted (0:00)"),
      );
      return { handled: true, swallowKeyUp: true };
    }
    if (deps.window && deps.window.location && typeof deps.window.location.reload === "function") {
      try {
        deps.window.location.reload();
      } catch (e) {}
      return { handled: true, swallowKeyUp: true };
    }
    return false;
  }

  return false;
}

function handleSeekPercentDigit(digit, deps) {
  if (!deps.isWatchPageActive(deps.window, deps.document)) return false;
  var video = deps.getCurrentVideo();
  if (!video) return false;
  var duration = getDuration({ video: video, player: deps.getCurrentPlayer ? deps.getCurrentPlayer() : undefined });
  if (!isFinite(duration) || duration <= 0) return false;
  var target = digit === 0 ? 0 : (digit / 10) * duration;
  if (!seekVideo(video, target, deps)) {
    return false;
  }
  var pct = digit * 10;
  var ts = formatSeekTimestamp(target);
  deps.showToast(
    deps.t("numberKeys.seekTitle", "Seek"),
    pct + "% (" + ts + ")",
  );
  return { handled: true, swallowKeyUp: true };
}

export function handleNumberKeyEvent(event, depsOverride) {
  var deps = depsOverride ? resolveDeps(depsOverride) : boundDeps || resolveDeps();
  if (!event) return false;
  if (event.isTrusted === false) return false;
  if (event.repeat === true) return false;
  if (event.ctrlKey || event.altKey || event.metaKey) return false;

  var mode = deps.configRead("numberKeyMode");
  if (mode !== "navigation" && mode !== "seekPercent") return false;

  if (typeof deps.isTextInputActive === "function" && deps.isTextInputActive(event, deps.document)) {
    return false;
  }
  if (typeof deps.hasOpenOverlayInDom === "function" && deps.hasOpenOverlayInDom(deps.document, deps.window)) {
    return false;
  }
  if (isOnScreenKeyboardOpen(deps.document, deps.window)) {
    return false;
  }

  var digit = extractDigitFromEvent(event);
  if (digit < 0 || digit > 9) return false;

  if (mode === "navigation") {
    return handleNavigationDigit(digit, deps);
  }
  return handleSeekPercentDigit(digit, deps);
}

export function initNumberKeyShortcuts(deps) {
  if (initialized) return false;
  var d = resolveDeps(deps);
  if (!d.window && !d.document) return false;

  initialized = true;
  boundDeps = d;
  unregisterKeys = d.registerKeyHandler({
    id: "numberKeyShortcuts",
    priority: KEY_PRIORITIES ? KEY_PRIORITIES.SHORTCUTS : 50,
    events: ["keydown"],
    allowInTextInput: false,
    allowUntrusted: false,
    ignoreRepeat: true,
    window: d.window,
    document: d.document,
    handler: function (event) {
      return handleNumberKeyEvent(event, boundDeps);
    },
  });
  return true;
}

export function destroyNumberKeyShortcuts() {
  if (typeof unregisterKeys === "function") {
    try {
      unregisterKeys();
    } catch (e) {}
    unregisterKeys = null;
  }
  boundDeps = null;
  if (!initialized) return false;
  initialized = false;
  return true;
}

export var destroy = destroyNumberKeyShortcuts;
