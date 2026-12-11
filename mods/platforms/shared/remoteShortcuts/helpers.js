// Helper utilities for shared TV remote shortcuts (focus, video details, subtitles, feed refresh).
// Strictly ES5 / Chromium 38-47 safe.
import { showToast } from "../../../ui/ytUI.js";
import { tryDispatchNativeCommand } from "../../../shared/nativeCommand.js";
import { getPlayerVideoId } from "../../../shared/playerLifecycle.js";
import { t } from "../../../translations/t.js";
import { isWatchPageActive, queryOne } from "../../../shared/ytSelectors.js";

export function isTextInputFocused(docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc) return false;
  var el = doc.activeElement;
  if (!el) return false;
  var tag = String(el.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  return false;
}

export function isWatchActive(winOverride, docOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function") return isWatchPageActive(win, doc);
  return !!(win && win.location && String(win.location.hash || "").indexOf("#/watch") === 0);
}

export function resolveFocusedTileDetails(docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc) return null;
  var tile = null;
  if (typeof queryOne === "function") {
    tile = queryOne("focusedTile", doc);
  } else if (typeof doc.querySelector === "function") {
    try {
      tile = doc.querySelector("ytlr-tile-renderer.zylon-focus");
    } catch (e) {}
  }
  if (!tile) return null;
  var videoId = "";
  var title = "";
  var channel = "";
  if (typeof tile.getAttribute === "function") {
    videoId =
      tile.getAttribute("data-video-id") ||
      tile.getAttribute("content-id") ||
      tile.getAttribute("video-id") ||
      "";
    title = tile.getAttribute("aria-label") || tile.getAttribute("title") || "";
  }
  if (!videoId && tile.dataset && tile.dataset.videoId) {
    videoId = tile.dataset.videoId;
  }
  if (!videoId && tile.__data && tile.__data.contentId) {
    videoId = tile.__data.contentId;
  }
  if (!videoId) return null;
  return {
    videoId: videoId,
    title: title,
    channel: channel,
  };
}

export function resolveVideoDetails(player, winOverride, docOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!isWatchActive(win, doc)) {
    return resolveFocusedTileDetails(doc);
  }
  var videoId = null;
  var title = "";
  var channel = "";
  if (player && typeof player.getVideoData === "function") {
    try {
      var data = player.getVideoData();
      if (data) {
        if (data.video_id) videoId = data.video_id;
        if (data.title) title = data.title;
        if (data.author) channel = data.author;
      }
    } catch (e) {}
  }
  if (!videoId && player) {
    try {
      videoId = getPlayerVideoId(player);
    } catch (e) {}
  }
  if (!videoId && win && win.location && typeof win.location.hash === "string") {
    var m = /[?&]v=([^&]+)/.exec(win.location.hash);
    if (m && m[1]) videoId = m[1];
  }
  if (!videoId) return null;
  if ((!title || !channel) && doc && typeof doc.querySelector === "function") {
    try {
      if (!title) {
        var titleEl =
          doc.querySelector("ytlr-watch-metadata > yt-formatted-string") ||
          doc.querySelector("ytlr-watch-metadata yt-formatted-string");
        if (titleEl && typeof titleEl.textContent === "string") {
          title = titleEl.textContent.trim();
        }
      }
      if (!channel) {
        var chanEl = doc.querySelector("ytlr-watch-metadata ytlr-video-metadata-line yt-formatted-string");
        if (chanEl && typeof chanEl.textContent === "string") {
          channel = chanEl.textContent.trim();
        }
      }
    } catch (e) {}
  }
  return {
    videoId: videoId,
    title: title,
    channel: channel,
  };
}

function isAsrTrackItem(track) {
  if (!track) return false;
  if (String(track.kind || "").toLowerCase() === "asr") return true;
  return /^a\./.test(String(track.vss_id || track.vssId || ""));
}

export function togglePlayerSubtitles(player, readCfg) {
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
      var trItem = tracks[i];
      if (!trItem || !trItem.languageCode) continue;
      var base = String(trItem.languageCode).toLowerCase().split("-")[0];
      var matchLang = forceEnAuto ? base === "en" : base === prefLang;
      if (!matchLang) continue;
      if (isAsrTrackItem(trItem)) {
        if (!asrMatch) asrMatch = trItem;
      } else if (!manualMatch) {
        manualMatch = trItem;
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

export function refreshFeedAction(deps) {
  var d = deps || {};
  var win = d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null;
  var doc = d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null;
  var toast = typeof d.showToast === "function" ? d.showToast : showToast;
  var translate = typeof d.t === "function" ? d.t : t;
  var dispatchCmd =
    typeof d.tryDispatchNativeCommand === "function"
      ? d.tryDispatchNativeCommand
      : tryDispatchNativeCommand;

  var hash = win && win.location ? String(win.location.hash || "") : "";
  var browseId = "FEtopics";
  var browseMatch = /^#\/browse\/([^?&/#]+)/i.exec(hash) || /^#\/browse\?(?:[^#]*&)?c=([^&#]+)/i.exec(hash);
  if (browseMatch && browseMatch[1]) {
    browseId = browseMatch[1];
  }
  var onWatch = isWatchActive(win, doc);
  if (onWatch) {
    browseId = "FEtopics";
  }

  var dispatched = false;
  if (typeof dispatchCmd === "function") {
    try {
      var res = dispatchCmd({ browseEndpoint: { browseId: browseId } });
      dispatched = !!(res && res.dispatched);
    } catch (e) {}
  }

  if (!dispatched && win && win.location) {
    if (onWatch) {
      try {
        win.location.hash = "#/";
        dispatched = true;
      } catch (e) {}
    } else if (typeof win.location.reload === "function") {
      try {
        win.location.reload();
        dispatched = true;
      } catch (e) {}
    }
  }

  toast(
    translate("shortcuts.feedTitle", "Feed"),
    translate("shortcuts.refreshingFeed", "Refreshing feed…")
  );
  return dispatched;
}
