// Audio-Only Mode pure #000000 OLED overlay and drifting anti-burn-in HUD.
// Strictly ES5 / Chromium 38-47 safe.
import { scheduleInterval } from "../../shared/scheduler.js";
import { formatClock } from "../../shared/clockFormat.js";

export var AUDIO_MODE_OVERLAY_ID = "axo-audio-mode-overlay";
export var AUDIO_MODE_HUD_ID = "axo-audio-mode-hud";
export var DRIFT_INTERVAL_MS = 45000;
export var CLOCK_TICK_MS = 10000;

// 8 non-overlapping safe-area positions (percentage top/left) to prevent OLED burn-in.
export var HUD_POSITIONS = [
  { top: "12%", left: "10%" },
  { top: "14%", left: "56%" },
  { top: "38%", left: "12%" },
  { top: "40%", left: "54%" },
  { top: "66%", left: "10%" },
  { top: "68%", left: "56%" },
  { top: "26%", left: "32%" },
  { top: "54%", left: "32%" },
];

var overlayEl = null;
var hudEl = null;
var clockEl = null;
var titleEl = null;
var channelEl = null;
var driftTimer = null;
var clockTimer = null;
var positionIndex = 0;

function readNowPlaying(player, doc) {
  var title = "";
  var channel = "";
  if (player && typeof player.getVideoData === "function") {
    try {
      var data = player.getVideoData();
      if (data) {
        if (typeof data.title === "string") title = data.title;
        if (typeof data.author === "string") channel = data.author;
      }
    } catch (e) {}
  }
  var d = doc || (typeof document !== "undefined" ? document : null);
  if ((!title || !channel) && d && typeof d.querySelector === "function") {
    try {
      if (!title) {
        var tEl =
          d.querySelector("ytlr-watch-metadata > yt-formatted-string") ||
          d.querySelector("ytlr-watch-metadata yt-formatted-string");
        if (tEl && typeof tEl.textContent === "string") {
          title = tEl.textContent.trim();
        }
      }
      if (!channel) {
        var cEl = d.querySelector("ytlr-watch-metadata ytlr-video-metadata-line yt-formatted-string");
        if (cEl && typeof cEl.textContent === "string") {
          channel = cEl.textContent.trim();
        }
      }
    } catch (e) {}
  }
  return {
    title: title,
    channel: channel,
  };
}

function formatCurrentTime(deps) {
  var format = "24h";
  var showSeconds = false;
  try {
    var cfgFmt = deps.configRead("clockFormat");
    if (cfgFmt === "12h" || cfgFmt === "12hNoAmPm" || cfgFmt === "24h") {
      format = cfgFmt;
    }
    showSeconds = !!deps.configRead("clockShowSeconds");
  } catch (e) {}
  try {
    return formatClock(deps.now(), format, showSeconds);
  } catch (e) {
    var d = new Date();
    var h = d.getHours();
    var m = d.getMinutes();
    return (h < 10 ? "0" + h : String(h)) + ":" + (m < 10 ? "0" + m : String(m));
  }
}

function applyHudPosition() {
  if (!hudEl || !hudEl.style) return;
  var pos = HUD_POSITIONS[positionIndex % HUD_POSITIONS.length];
  hudEl.style.top = pos.top;
  hudEl.style.left = pos.left;
}

function updateHudContent(deps, playerOverride) {
  if (!hudEl) return;
  var d = deps || resolveDeps();
  if (clockEl) {
    clockEl.textContent = formatCurrentTime(d);
  }
  var player = playerOverride || (typeof d.getCurrentPlayer === "function" ? d.getCurrentPlayer() : null);
  var info = readNowPlaying(player, d.document);
  if (titleEl) {
    titleEl.textContent = info.title || "";
  }
  if (channelEl) {
    channelEl.textContent = info.channel || "";
  }
}

function clearTimers() {
  if (typeof driftTimer === "function") {
    try {
      driftTimer();
    } catch (e) {}
    driftTimer = null;
  }
  if (typeof clockTimer === "function") {
    try {
      clockTimer();
    } catch (e) {}
    clockTimer = null;
  }
}

function mountHud(deps) {
  var d = deps || resolveDeps();
  var doc = d.document;
  if (!overlayEl || !doc || typeof doc.createElement !== "function") return;
  if (hudEl) return;

  hudEl = doc.createElement("div");
  hudEl.id = AUDIO_MODE_HUD_ID;
  if (hudEl.style) {
    hudEl.style.position = "absolute";
    hudEl.style.opacity = "0.22";
    hudEl.style.color = "#ffffff";
    hudEl.style.fontFamily = "Roboto, Arial, sans-serif";
    hudEl.style.pointerEvents = "none";
    hudEl.style.maxWidth = "34%";
    hudEl.style.transition = "top 1.2s ease, left 1.2s ease";
  }

  clockEl = doc.createElement("div");
  if (clockEl.style) {
    clockEl.style.fontSize = "44px";
    clockEl.style.fontWeight = "500";
    clockEl.style.lineHeight = "1.1";
    clockEl.style.letterSpacing = "0.02em";
  }

  titleEl = doc.createElement("div");
  if (titleEl.style) {
    titleEl.style.fontSize = "22px";
    titleEl.style.marginTop = "8px";
    titleEl.style.overflow = "hidden";
    titleEl.style.textOverflow = "ellipsis";
    titleEl.style.whiteSpace = "nowrap";
  }

  channelEl = doc.createElement("div");
  if (channelEl.style) {
    channelEl.style.fontSize = "17px";
    channelEl.style.marginTop = "4px";
    channelEl.style.opacity = "0.85";
    channelEl.style.overflow = "hidden";
    channelEl.style.textOverflow = "ellipsis";
    channelEl.style.whiteSpace = "nowrap";
  }

  hudEl.appendChild(clockEl);
  hudEl.appendChild(titleEl);
  hudEl.appendChild(channelEl);
  overlayEl.appendChild(hudEl);

  positionIndex = 0;
  applyHudPosition();
  updateHudContent(d);

  clearTimers(d);
  var sched = typeof d.scheduleInterval === "function" ? d.scheduleInterval : typeof scheduleInterval === "function" ? scheduleInterval : null;
  if (sched) {
    driftTimer = sched(DRIFT_INTERVAL_MS, function () {
      if (!active || !hudEl) return;
      positionIndex = (positionIndex + 1) % HUD_POSITIONS.length;
      applyHudPosition();
      updateHudContent(activeDeps || d);
    });

    clockTimer = sched(CLOCK_TICK_MS, function () {
      if (!active || !hudEl) return;
      updateHudContent(activeDeps || d);
    });
  }
}

function unmountHud(deps) {
  clearTimers(deps);
  if (hudEl && hudEl.parentNode && typeof hudEl.parentNode.removeChild === "function") {
    try {
      hudEl.parentNode.removeChild(hudEl);
    } catch (e) {}
  }
  hudEl = null;
  clockEl = null;
  titleEl = null;
  channelEl = null;
}

export function isOverlayMounted() {
  return !!overlayEl;
}

export function resetOverlayPosition() {
  positionIndex = 0;
}

export {
  readNowPlaying,
  formatCurrentTime,
  applyHudPosition,
  updateHudContent,
  clearTimers,
  mountHud,
  unmountHud,
};

export function getOverlayEl() { return overlayEl; }
export function setOverlayEl(el) { overlayEl = el; return el; }
export function hasHudEl() { return !!hudEl; }
