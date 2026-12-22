// What YouTube itself does, as console lines: page changes (category "navigation") and the
// player (category "playback"). No AxoTube feature owns these, so they live here; a feature
// logs its own work with debugLog() in its own file. Each half runs only while its category
// is on, so a normal start adds no listener and no timer.
//
// The player half is written for playback that stops with YouTube's error screen: media
// events, stalls, a line every 10 s while a video is open, and one full report when playback
// fails or stands still. No media or page URLs are logged: they carry session data.
import { getPlayer, getVideo, getPlayerState, getPlayerStateObject, isAdPlaying, getPlaybackQuality } from "../shared/player/controller.js";
import { isWatchPageActive, extractVideoId } from "../shared/ytSelectors.js";
import { debugLog } from "../shared/debugLog.js";
import { subscribeRoute } from "../shared/eventBus.js";
import { scheduleInterval } from "../shared/scheduler.js";
import { TV_ERROR_OVERLAY_SELECTOR, parseSabrDebugInfo, getBufferedAhead } from "./playbackRecovery/detectors.js";

var CHECK_MS = 2000;
var CHECKS_PER_BEAT = 5;
// Beats without any progress before a frozen video gets a full report.
var FROZEN_BEATS = 2;
var MEDIA_EVENTS = ["loadstart", "loadedmetadata", "playing", "pause", "waiting", "stalled", "seeking", "ended", "emptied", "error"];
var SCREEN_TAG = /^YTLR-.*(ERROR|DIALOG|QR|MESSAGE|PROMPT|CONFIRM|UNPLAYABLE|INTERSTITIAL)/;
var MAX_TEXT = 200;

var active = false;
var stopTimer = null;
var stopRoute = null;
var stopNavigation = null;
var checks = 0;
var lastPosition = -1;
var frozenBeats = 0;
var waitingSince = 0;
var reported = false;

function log(text) {
  debugLog("playback", text);
}

function shorten(value) {
  var text = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + "..." : text;
}

function seconds(value) {
  return typeof value === "number" && isFinite(value) ? value.toFixed(1) : "?";
}

function describeVideo(video) {
  if (!video) return "no video";
  return (
    "t=" + seconds(video.currentTime) + "/" + seconds(video.duration) +
    " ahead=" + seconds(getBufferedAhead(video, video.currentTime)) +
    " ready=" + video.readyState + " net=" + video.networkState +
    (video.paused ? " paused" : "") + (video.error ? " mediaError=" + video.error.code + " " + shorten(video.error.message) : "")
  );
}

function describePlayer() {
  return (
    "state=" + getPlayerState() + " quality=" + (getPlaybackQuality() || "?") +
    (isAdPlaying() ? " ad" : "") + " stats=" + (shorten(parseSabrDebugInfo(getPlayer()).raw) || "?")
  );
}

function onMediaEvent(event) {
  var video = event && event.target;
  if (!video || video.tagName !== "VIDEO") return;
  var extra = "";
  if (event.type === "waiting") {
    waitingSince = Date.now();
  } else if (event.type === "playing") {
    if (waitingSince) extra = " after " + (Date.now() - waitingSince) + " ms";
    waitingSince = 0;
  }
  log(event.type + extra + " " + describeVideo(video));
}

function currentRoute() {
  // The path only: the query can hold tracking parameters.
  var hash = String(window.location.hash || "");
  var id = extractVideoId(hash);
  var browse = /[?&]c=([\w-]+)/.exec(hash);
  return (hash.split("?")[0] || "#/") + (id ? " v=" + id : "") + (browse ? " c=" + browse[1] : "");
}

function resetVideo() {
  checks = 0;
  lastPosition = -1;
  frozenBeats = 0;
  waitingSince = 0;
  reported = false;
}

function logRoute() {
  debugLog("navigation", "page " + currentRoute());
}

// Which YouTube dialogs or error screens are in the page, with their text. When
// none has a known name, the names of all YouTube elements, to find a new one.
function describeScreen() {
  var found = [];
  var names = [];
  var nodes = document.querySelectorAll("*");
  for (var i = 0; i < nodes.length && found.length < 5; i++) {
    var tag = String(nodes[i].tagName);
    if (SCREEN_TAG.test(tag)) {
      found.push(tag.toLowerCase() + " \"" + shorten(nodes[i].textContent) + "\"");
    } else if (tag.indexOf("YTLR-") === 0 && names.indexOf(tag) === -1) {
      names.push(tag);
    }
  }
  return found.length ? found.join(", ") : "none known; elements: " + names.join(" ").toLowerCase();
}

function logReport(reason) {
  reported = true;
  var player = getPlayer();
  var state = getPlayerStateObject() || {};
  var playability = {};
  try {
    playability = player.getPlayerResponse().playabilityStatus || {};
  } catch (err) {
    // The player has no response yet.
  }
  console.warn("[AxoTube:playback] REPORT (" + reason + ") " + currentRoute() + " " + describeVideo(getVideo()));
  console.warn("[AxoTube:playback] player: " + describePlayer());
  console.warn(
    "[AxoTube:playback] error: code=" + state.errorCode + " message=\"" + shorten(state.errorMessage) +
    "\" playability=" + playability.status + " reason=\"" + shorten(playability.reason) + "\""
  );
  console.warn("[AxoTube:playback] screens: " + describeScreen());
}

function check() {
  if (!isWatchPageActive()) return;
  var state = getPlayerStateObject();
  var failed = !!(state && state.isError) || !!document.querySelector(TV_ERROR_OVERLAY_SELECTOR);
  if (failed && !reported) logReport("error screen");

  checks += 1;
  if (checks % CHECKS_PER_BEAT !== 0) return;
  var video = getVideo();
  log("beat " + describeVideo(video) + " " + describePlayer());

  var position = video ? video.currentTime : -1;
  if (position !== lastPosition) {
    // Playing again: a later failure of the same video is reported too.
    if (!failed) reported = false;
    frozenBeats = 0;
  } else if (++frozenBeats === FROZEN_BEATS && !reported) {
    logReport(video && video.paused ? "paused" : "no progress");
  }
  lastPosition = position;
}

export function initNavigationLog() {
  if (stopNavigation) return true;
  stopNavigation = subscribeRoute(logRoute);
  logRoute();
  return true;
}

export function destroyNavigationLog() {
  if (stopNavigation) stopNavigation();
  stopNavigation = null;
  return true;
}

export function initPlaybackLog() {
  if (active) return true;
  active = true;
  resetVideo();
  // Media events do not bubble, but they can be captured. That also covers a
  // video element YouTube replaces later.
  MEDIA_EVENTS.forEach(function (name) {
    document.addEventListener(name, onMediaEvent, true);
  });
  stopRoute = subscribeRoute(resetVideo);
  stopTimer = scheduleInterval(CHECK_MS, check, { runWhenHidden: true });
  // The host tells the launch path: localhost is the proxy, www.youtube.com the debugger.
  log("on, path=" + (window.location.hostname === "www.youtube.com" ? "debugger" : "proxy") + " page " + currentRoute() + " UA " + navigator.userAgent);
  return true;
}

export function destroyPlaybackLog() {
  if (!active) return true;
  active = false;
  MEDIA_EVENTS.forEach(function (name) {
    document.removeEventListener(name, onMediaEvent, true);
  });
  if (stopRoute) stopRoute();
  if (stopTimer) stopTimer();
  stopRoute = null;
  stopTimer = null;
  return true;
}
