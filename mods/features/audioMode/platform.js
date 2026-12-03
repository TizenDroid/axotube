// Audio-Only Mode platform integration (webOS Luna hardware screen control,
// video quality drop/restore, passthrough media key detection, dep resolution).
// Strictly ES5 / Chromium 38-47 safe.
import { scheduleInterval } from "../../shared/scheduler.js";
import { configRead, configChangeEmitter } from "../../config.js";
import { PlayerController, getCurrentPlayer } from "../../shared/playerLifecycle.js";
import { formatClock } from "../../shared/clockFormat.js";
import { isWatchPageActive } from "../../shared/ytSelectors.js";
import { createDepResolver } from "../../shared/featureDeps.js";
import { showToast } from "../../ui/ytUI.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../../shared/keyDispatcher.js";

// Media & volume keyCodes that pass through WITHOUT waking the screen.
var PASSTHROUGH_KEYCODES = {
  447: true, // VolumeUp (TV remote)
  448: true, // VolumeDown (TV remote)
  449: true, // VolumeMute (TV remote)
  173: true, // VolumeMute (browser / keyboard media key)
  174: true, // VolumeDown (browser / keyboard media key)
  175: true, // VolumeUp (browser / keyboard media key)
  179: true, // MediaPlayPause
  415: true, // MediaPlay (Tizen / webOS)
  19: true,  // MediaPause
};

var PASSTHROUGH_KEYS = {
  AudioVolumeUp: true,
  AudioVolumeDown: true,
  AudioVolumeMute: true,
  VolumeUp: true,
  VolumeDown: true,
  VolumeMute: true,
  MediaPlayPause: true,
  MediaPlay: true,
  MediaPause: true,
};

var savedQuality = null;
var qualityDropped = false;
var qualityPlayer = null;
var hardwareScreenOffRequested = false;

function isWatchActive(d) {
  if (typeof isWatchPageActive === "function") return isWatchPageActive(d.window, d.document);
  return !!(d.window && d.window.location && String(d.window.location.hash || "").indexOf("#/watch") === 0);
}

function isWebOSEnv(d) {
  var win = d && d.window;
  if (win && (win.webOSSystem || win.PalmSystem || win.webOS)) return true;
  var nav =
    (d && d.navigator !== undefined ? d.navigator : null) ||
    (win && win.navigator ? win.navigator : null) ||
    (typeof navigator !== "undefined" ? navigator : null);
  var ua = nav && typeof nav.userAgent === "string" ? nav.userAgent : "";
  return /Web0S|webOS\.TV/i.test(ua);
}

function requestWebosHardwareScreenOff(d) {
  if (!isWebOSEnv(d)) return false;
  if (d.configRead("enableWebosHardwareScreenOff") === false) return false;
  var win = d.window;
  try {
    if (typeof d.turnOffWebOSScreen === "function") {
      d.turnOffWebOSScreen(function () {});
      hardwareScreenOffRequested = true;
      return true;
    }
    if (win && win.__axotubeWebosScreen && typeof win.__axotubeWebosScreen.turnOff === "function") {
      win.__axotubeWebosScreen.turnOff(function () {});
      hardwareScreenOffRequested = true;
      return true;
    }
    if (win && win.webOS && win.webOS.service && typeof win.webOS.service.request === "function") {
      win.webOS.service.request("luna://com.webos.service.tvpower", {
        method: "power/turnOffScreen",
        parameters: { standbyMode: "active" },
        onSuccess: function () {},
        onFailure: function () {},
      });
      hardwareScreenOffRequested = true;
      return true;
    }
  } catch (e) {}
  return false;
}

function requestWebosHardwareScreenOn(d) {
  if (!hardwareScreenOffRequested && !isWebOSEnv(d)) return false;
  var wasRequested = hardwareScreenOffRequested;
  hardwareScreenOffRequested = false;
  if (!wasRequested && d.configRead("enableWebosHardwareScreenOff") === false) return false;
  var win = d && d.window;
  try {
    if (d && typeof d.turnOnWebOSScreen === "function") {
      d.turnOnWebOSScreen(function () {});
      return true;
    }
    if (win && win.__axotubeWebosScreen && typeof win.__axotubeWebosScreen.turnOn === "function") {
      win.__axotubeWebosScreen.turnOn(function () {});
      return true;
    }
    if (win && win.webOS && win.webOS.service && typeof win.webOS.service.request === "function") {
      win.webOS.service.request("luna://com.webos.service.tvpower", {
        method: "power/turnOnScreen",
        parameters: {},
        onSuccess: function () {},
        onFailure: function () {},
      });
      return true;
    }
  } catch (e) {}
  return false;
}


function getDefaultAudioModeDeps(d) {
  d = d || {};
  return {
    window: typeof window !== "undefined" ? window : null,
    document: typeof document !== "undefined" ? document : null,
    navigator: typeof navigator !== "undefined" ? navigator : null,
    configRead: configRead,
    configChangeEmitter: configChangeEmitter,
    getCurrentPlayer: getCurrentPlayer,
    playerController: typeof PlayerController !== "undefined" ? PlayerController : null,
    scheduleInterval:
      typeof d.setInterval === "function"
        ? function (ms, fn) {
            var id = d.setInterval(fn, ms);
            return function () {
              if (typeof d.clearInterval === "function") {
                try {
                  d.clearInterval(id);
                } catch (e) {}
              }
            };
          }
        : typeof scheduleInterval === "function"
          ? scheduleInterval
          : null,
    showToast: typeof showToast === "function" ? showToast : null,
    turnOffWebOSScreen: null,
    turnOnWebOSScreen: null,
    now: function () { return new Date(); },
  };
}

var resolveAudioModeBase = createDepResolver(getDefaultAudioModeDeps);

export function resolveAudioModeDeps(deps, activeDeps, initDeps) {
  return resolveAudioModeBase(deps || activeDeps || initDeps);
}


function isPassthroughKey(evt) {
  if (!evt) return false;
  var code = evt.keyCode || evt.which || 0;
  if (PASSTHROUGH_KEYCODES[code]) return true;
  if (typeof evt.key === "string" && PASSTHROUGH_KEYS[evt.key]) return true;
  return false;
}


function dropVideoQuality(deps) {
  if (!deps.configRead("audioModeDropVideoQuality")) return;
  var player = typeof deps.getCurrentPlayer === "function" ? deps.getCurrentPlayer() : null;
  if (!player) return;

  savedQuality = null;
  qualityDropped = false;
  qualityPlayer = player;

  if (typeof player.getPlaybackQuality === "function") {
    try {
      var currentQ = player.getPlaybackQuality();
      if (typeof currentQ === "string" && currentQ && currentQ !== "unknown") {
        savedQuality = currentQ;
      }
    } catch (e) {}
  }

  if (typeof player.setPlaybackQualityRange === "function") {
    var targetQuality = "tiny";
    if (typeof player.getAvailableQualityLevels === "function") {
      try {
        var levels = player.getAvailableQualityLevels();
        if (Array.isArray(levels) && levels.length > 0) {
          if (levels.indexOf("tiny") !== -1) {
            targetQuality = "tiny";
          } else if (levels.indexOf("small") !== -1) {
            targetQuality = "small";
          }
        }
      } catch (e) {}
    }
    try {
      player.setPlaybackQualityRange(targetQuality, targetQuality);
      qualityDropped = true;
    } catch (e) {
      if (targetQuality === "tiny") {
        try {
          player.setPlaybackQualityRange("small", "small");
          qualityDropped = true;
        } catch (e2) {}
      }
    }
  }
}

function restoreVideoQuality(deps) {
  if (!qualityDropped) {
    savedQuality = null;
    qualityPlayer = null;
    return;
  }
  var livePlayer =
    deps && typeof deps.getCurrentPlayer === "function" ? deps.getCurrentPlayer() : null;
  var player =
    livePlayer && typeof livePlayer.setPlaybackQualityRange === "function"
      ? livePlayer
      : qualityPlayer;
  var prev = savedQuality;
  savedQuality = null;
  qualityDropped = false;
  qualityPlayer = null;

  if (!player || typeof player.setPlaybackQualityRange !== "function") return;
  try {
    if (prev && prev !== "tiny" && prev !== "unknown") {
      player.setPlaybackQualityRange(prev, prev);
    } else {
      player.setPlaybackQualityRange("auto", "auto");
    }
  } catch (e) {
    try {
      player.setPlaybackQualityRange("auto", "auto");
    } catch (e2) {}
  }
}

function stopAudioModeEvent(evt) {
  if (!evt) return;
  if (typeof evt.preventDefault === "function") evt.preventDefault();
  if (typeof evt.stopImmediatePropagation === "function") {
    evt.stopImmediatePropagation();
  }
  if (typeof evt.stopPropagation === "function") {
    evt.stopPropagation();
  }
}


export function resetAudioModePlatformState() {
  savedQuality = null;
  qualityDropped = false;
  qualityPlayer = null;
  hardwareScreenOffRequested = false;
}

export {
  PASSTHROUGH_KEYCODES,
  PASSTHROUGH_KEYS,
  isWatchActive,
  isWebOSEnv,
  requestWebosHardwareScreenOff,
  requestWebosHardwareScreenOn,
  isPassthroughKey,
  dropVideoQuality,
  restoreVideoQuality,
  stopAudioModeEvent,
};
