// Stops playback after the last video of a playlist (enableStopAtPlaylistEnd).
//
// What the TV app does at the end of a video (read from its code and from real
// /next responses, 2026-12-25): it takes the autoplay set of the current mode
// (NORMAL, LOOP, SHUFFLE, ...) and plays that set's autoplayVideoRenderer. While
// the playlist goes on, that endpoint carries the playlist's own id. After the
// last video it is a recommendation without the id. Without an
// autoplayVideoRenderer nothing plays, and the player overlay is shown.
//
// - nextVideoRenderer has to stay: without it the app leaves the player.
// - The overlay's "autoplay" part is the countdown to the recommendation. It is
//   removed, so that YouTube's own Replay card is left, in YouTube's language.
// - Repeat and shuffle use their own sets, which stay inside the playlist. The
//   AxoTube queue, the loop and the sleep timer react to the player, not to this data.
import { registerResponseHook } from "../shared/responsePipeline.js";
import { debugLog } from "../shared/debugLog.js";

var unregister = null;

// True when the set's autoplay entry plays a video outside the playlist.
function leavesPlaylist(set, playlistId) {
  var entry = set && set.autoplayVideoRenderer;
  if (!entry) return false;
  for (var kind in entry) {
    if (!Object.prototype.hasOwnProperty.call(entry, kind)) continue;
    var endpoint = entry[kind] && entry[kind].endpoint;
    var watch = endpoint && endpoint.watchEndpoint;
    if (watch) return watch.playlistId !== playlistId;
  }
  return false;
}

// The Replay card, from the current video. YouTube's own card has no playlist in
// its endpoint, so a replay would run on into a recommendation.
function replayCard(video) {
  return {
    playerOverlayReplayRenderer: {
      background: video.thumbnail,
      overlayIcon: video.overlayIcon,
      overlayLabel: video.overlayLabel,
      title: video.title,
      shortBylineText: video.shortBylineText,
      navigationEndpoint: video.navigationEndpoint,
    },
  };
}

function stopAtPlaylistEnd(response) {
  var results = response.contents && response.contents.singleColumnWatchNextResults;
  var playlist = results && results.playlist && results.playlist.playlist;
  var autoplay = results && results.autoplay && results.autoplay.autoplay;
  if (!playlist || !playlist.playlistId || !autoplay || !Array.isArray(autoplay.sets)) return;

  var stopped = false;
  for (var i = 0; i < autoplay.sets.length; i++) {
    if (!leavesPlaylist(autoplay.sets[i], playlist.playlistId)) continue;
    delete autoplay.sets[i].autoplayVideoRenderer;
    stopped = true;
  }
  if (!stopped) return;

  var overlay = response.playerOverlays && response.playerOverlays.playerOverlayRenderer;
  var video = autoplay.replayVideoRenderer && autoplay.replayVideoRenderer.pivotVideoRenderer;
  if (overlay) {
    if (video && video.navigationEndpoint) overlay.replay = replayCard(video);
    // Without a Replay card the app would have nothing to show.
    if (overlay.replay) delete overlay.autoplay;
  }
  debugLog("playback", "last video of the playlist, will stop after it:", playlist.playlistId, playlist.currentIndex);
}

export function initPlaylistEndStopper() {
  if (unregister) return;
  unregister = registerResponseHook(stopAtPlaylistEnd, { name: "playlistEndStopper" });
}

export function destroyPlaylistEndStopper() {
  if (unregister) unregister();
  unregister = null;
}
