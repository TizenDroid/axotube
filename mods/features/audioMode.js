// OLED Screen-Off / Audio-Only Mode.
// Mounts a pure #000000 blackout overlay with an optional dim anti-burn-in HUD
// (clock + playing title/channel drifting every 45s across 8 safe coordinates),
// optionally drops video quality to minimum bandwidth while audio continues,
// passes through Volume and Play/Pause keys without waking, and wakes cleanly
// on any other keypress (consuming the wake key).
// On LG webOS, optionally calls Luna tvpower turnOffScreen/turnOnScreen while
// keeping the #000000 CSS overlay mounted as an automatic zero-glitch fallback.
// ES5 / Chromium 38-47 safe.
import { configRead, configChangeEmitter } from "../config.js";
import { PlayerController, getCurrentPlayer } from "../shared/playerLifecycle.js";
import { formatClock } from "../shared/clockFormat.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { showToast } from "../ui/ytUI.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";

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

var initialized = false;
var active = false;
var activeDeps = null;
var initDeps = null;
var overlayEl = null;
var hudEl = null;
var clockEl = null;
var titleEl = null;
var channelEl = null;
var driftTimer = null;
var clockTimer = null;
var positionIndex = 0;
var keydownTarget = null;
var keydownHandler = null;
var keyupSwallowTarget = null;
var keyupSwallowHandler = null;
var unregisterKeys = null;
var pendingWakeCode = 0;
var savedQuality = null;
var qualityDropped = false;
var qualityPlayer = null;
var unsubVideoChange = null;
var boundConfigEmitter = null;
var configListener = null;
var boundHashWindow = null;
var hashChangeListener = null;
var hardwareScreenOffRequested = false;

function isWatchActive(d) {
  if (typeof isWatchPageActive === "function") {
    return isWatchPageActive(d.window, d.document);
  }
  if (!d.window || !d.window.location) return false;
  var hash = String(d.window.location.hash || "");
  return /^#\/watch(?:[?&]|$)/i.test(hash) && /[?&]v=[^&]+/.test(hash);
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

function resolveDeps(deps) {
  var d = deps || activeDeps || initDeps || {};
  return {
    window: d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null,
    document: d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null,
    navigator: d.navigator !== undefined ? d.navigator : typeof navigator !== "undefined" ? navigator : null,
    configRead: typeof d.configRead === "function" ? d.configRead : configRead,
    configChangeEmitter:
      d.configChangeEmitter !== undefined ? d.configChangeEmitter : configChangeEmitter,
    getCurrentPlayer:
      typeof d.getCurrentPlayer === "function" ? d.getCurrentPlayer : getCurrentPlayer,
    playerController:
      d.playerController !== undefined
        ? d.playerController
        : typeof PlayerController !== "undefined"
          ? PlayerController
          : null,
    setInterval:
      typeof d.setInterval === "function"
        ? d.setInterval
        : typeof setInterval === "function"
          ? setInterval
          : null,
    clearInterval:
      typeof d.clearInterval === "function"
        ? d.clearInterval
        : typeof clearInterval === "function"
          ? clearInterval
          : null,
    showToast:
      typeof d.showToast === "function"
        ? d.showToast
        : typeof showToast === "function"
          ? showToast
          : null,
    turnOffWebOSScreen:
      typeof d.turnOffWebOSScreen === "function" ? d.turnOffWebOSScreen : null,
    turnOnWebOSScreen:
      typeof d.turnOnWebOSScreen === "function" ? d.turnOnWebOSScreen : null,
    now: typeof d.now === "function" ? d.now : function () { return new Date(); },
  };
}

function isPassthroughKey(evt) {
  if (!evt) return false;
  var code = evt.keyCode || evt.which || 0;
  if (PASSTHROUGH_KEYCODES[code]) return true;
  if (typeof evt.key === "string" && PASSTHROUGH_KEYS[evt.key]) return true;
  return false;
}

function readNowPlaying(player) {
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
  var info = readNowPlaying(player);
  if (titleEl) {
    titleEl.textContent = info.title || "";
  }
  if (channelEl) {
    channelEl.textContent = info.channel || "";
  }
}

function clearTimers(deps) {
  var d = deps || resolveDeps();
  var clearFn = d.clearInterval;
  if (driftTimer !== null) {
    if (clearFn) {
      try {
        clearFn(driftTimer);
      } catch (e) {}
    }
    driftTimer = null;
  }
  if (clockTimer !== null) {
    if (clearFn) {
      try {
        clearFn(clockTimer);
      } catch (e) {}
    }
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
  if (d.setInterval) {
    driftTimer = d.setInterval(function () {
      if (!active || !hudEl) return;
      positionIndex = (positionIndex + 1) % HUD_POSITIONS.length;
      applyHudPosition();
      updateHudContent(activeDeps || d);
    }, DRIFT_INTERVAL_MS);

    clockTimer = d.setInterval(function () {
      if (!active || !hudEl) return;
      updateHudContent(activeDeps || d);
    }, CLOCK_TICK_MS);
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

function attachKeydownCapture(deps) {
  detachKeydownCapture();
  pendingWakeCode = 0;
  var target =
    deps.window && typeof deps.window.addEventListener === "function"
      ? deps.window
      : deps.document && typeof deps.document.addEventListener === "function"
        ? deps.document
        : null;
  if (!target) return;

  if (typeof registerKeyHandler === "function") {
    unregisterKeys = registerKeyHandler({
      id: "audioMode",
      priority: typeof KEY_PRIORITIES !== "undefined" && KEY_PRIORITIES ? KEY_PRIORITIES.AUDIO_MODE : 20,
      events: ["keydown", "keyup"],
      allowInTextInput: true,
      allowUntrusted: false,
      window: deps.window,
      document: deps.document,
      target: target,
      handler: function onAudioModeKeyEvent(evt) {
        if (!evt) return false;
        if (evt.type === "keyup") {
          if (pendingWakeCode) {
            var upCode = evt.keyCode || evt.which || 0;
            if (upCode === pendingWakeCode) {
              pendingWakeCode = 0;
              if (!active) {
                detachKeydownCapture();
              }
              return { handled: true };
            }
          }
          return false;
        }
        if (evt.type !== "keydown") return false;
        if (!active) {
          pendingWakeCode = 0;
          detachKeydownCapture();
          return false;
        }
        if (evt.isTrusted === false) return false;
        if (isPassthroughKey(evt)) {
          return false;
        }
        pendingWakeCode = evt.keyCode || evt.which || 0;
        stopAudioModeEvent(evt);
        exitAudioMode();
        return { handled: true };
      },
    });
    return;
  }

  keydownTarget = target;
  keydownHandler = function onAudioModeKeyDown(evt) {
    if (!active) return;
    if (evt && evt.isTrusted === false) return;
    if (isPassthroughKey(evt)) {
      return;
    }
    var wakeCode = evt ? (evt.keyCode || evt.which || 0) : 0;
    stopAudioModeEvent(evt);
    if (wakeCode && target && typeof target.addEventListener === "function") {
      keyupSwallowTarget = target;
      keyupSwallowHandler = function (upEvt) {
        var upCode = upEvt ? (upEvt.keyCode || upEvt.which || 0) : 0;
        if (upCode !== wakeCode) return;
        stopAudioModeEvent(upEvt);
        if (typeof target.removeEventListener === "function") {
          try { target.removeEventListener("keyup", keyupSwallowHandler, true); } catch (e) {}
        }
        keyupSwallowTarget = null;
        keyupSwallowHandler = null;
      };
      target.addEventListener("keyup", keyupSwallowHandler, true);
    }
    exitAudioMode();
  };

  target.addEventListener("keydown", keydownHandler, true);
}

function detachKeydownCapture() {
  if (typeof unregisterKeys === "function") {
    try {
      unregisterKeys();
    } catch (e) {}
    unregisterKeys = null;
  }
  if (keydownTarget && keydownHandler && typeof keydownTarget.removeEventListener === "function") {
    try {
      keydownTarget.removeEventListener("keydown", keydownHandler, true);
    } catch (e) {}
  }
  keydownTarget = null;
  keydownHandler = null;
  if (keyupSwallowTarget && keyupSwallowHandler && typeof keyupSwallowTarget.removeEventListener === "function") {
    try {
      keyupSwallowTarget.removeEventListener("keyup", keyupSwallowHandler, true);
    } catch (e) {}
  }
  keyupSwallowTarget = null;
  keyupSwallowHandler = null;
}

export function isAudioModeActive() {
  return active;
}

export function enterAudioMode(deps) {
  if (active) return true;
  var d = resolveDeps(deps);
  if (d.configRead("enableAudioOnlyMode") === false) {
    return false;
  }
  if (!isWatchActive(d)) {
    if (typeof d.showToast === "function") {
      try {
        d.showToast("OLED Audio-Only Mode", "Start playing a video first");
      } catch (e) {}
    }
    return false;
  }
  var doc = d.document;
  if (!doc || typeof doc.createElement !== "function") {
    return false;
  }

  active = true;
  activeDeps = d;

  // Remove any stale overlay with the same ID if present.
  if (typeof doc.getElementById === "function") {
    var existing = doc.getElementById(AUDIO_MODE_OVERLAY_ID);
    if (existing && existing.parentNode && typeof existing.parentNode.removeChild === "function") {
      try {
        existing.parentNode.removeChild(existing);
      } catch (e) {}
    }
  }

  overlayEl = doc.createElement("div");
  overlayEl.id = AUDIO_MODE_OVERLAY_ID;
  if (overlayEl.style) {
    overlayEl.style.position = "fixed";
    overlayEl.style.top = "0";
    overlayEl.style.left = "0";
    overlayEl.style.width = "100%";
    overlayEl.style.height = "100%";
    overlayEl.style.zIndex = "2147483647";
    overlayEl.style.background = "#000000";
    overlayEl.style.backgroundColor = "#000000";
    overlayEl.style.pointerEvents = "auto";
  }

  var host = doc.body || doc.documentElement;
  if (host && typeof host.appendChild === "function") {
    host.appendChild(overlayEl);
  }

  if (d.configRead("audioModeShowClock") !== false) {
    mountHud(d);
  }

  // Always keep the #000000 CSS overlay mounted as an automatic zero-glitch
  // fallback even when requesting hardware panel-off on LG webOS.
  requestWebosHardwareScreenOff(d);

  dropVideoQuality(d);
  attachKeydownCapture(d);

  return true;
}

export function exitAudioMode(deps) {
  if (!active && !overlayEl) {
    clearTimers(deps);
    if (hardwareScreenOffRequested) {
      requestWebosHardwareScreenOn(resolveDeps(deps));
    }
    return false;
  }
  var d = resolveDeps(deps);

  active = false;
  requestWebosHardwareScreenOn(d);
  if (!pendingWakeCode) {
    detachKeydownCapture();
  }
  unmountHud(d);

  if (overlayEl && overlayEl.parentNode && typeof overlayEl.parentNode.removeChild === "function") {
    try {
      overlayEl.parentNode.removeChild(overlayEl);
    } catch (e) {}
  }
  overlayEl = null;

  restoreVideoQuality(d);
  activeDeps = null;
  return true;
}

export function toggleAudioMode(deps) {
  if (active) {
    exitAudioMode(deps);
    return false;
  }
  return enterAudioMode(deps);
}

export function initAudioMode(deps) {
  if (initialized) return false;
  var d = resolveDeps(deps);
  initDeps = d;
  initialized = true;

  if (d.playerController && typeof d.playerController.on === "function") {
    try {
      unsubVideoChange = d.playerController.on("videoChange", function (payload) {
        if (!active || !hudEl) return;
        var player = payload && payload.player ? payload.player : null;
        updateHudContent(activeDeps || d, player);
      });
    } catch (e) {
      unsubVideoChange = null;
    }
  }

  if (d.configChangeEmitter && typeof d.configChangeEmitter.addEventListener === "function") {
    boundConfigEmitter = d.configChangeEmitter;
    configListener = function onAudioModeConfigChange(evt) {
      var detail = evt && evt.detail;
      if (!detail || !detail.key) return;
      if (detail.key === "enableAudioOnlyMode" && !detail.value && active) {
        exitAudioMode(activeDeps || d);
      } else if (detail.key === "audioModeShowClock" && active) {
        if (detail.value) {
          mountHud(activeDeps || d);
        } else {
          unmountHud(activeDeps || d);
        }
      }
    };
    boundConfigEmitter.addEventListener("configChange", configListener);
  }

  if (d.window && typeof d.window.addEventListener === "function") {
    boundHashWindow = d.window;
    hashChangeListener = function onAudioModeHashChange() {
      if (active && !isWatchActive(activeDeps || d)) {
        exitAudioMode(activeDeps || d);
      }
    };
    boundHashWindow.addEventListener("hashchange", hashChangeListener, false);
  }

  return true;
}

export function destroyAudioMode() {
  var teardownDeps = activeDeps || initDeps;
  pendingWakeCode = 0;
  if (active || overlayEl) {
    exitAudioMode(teardownDeps);
  } else if (hardwareScreenOffRequested) {
    requestWebosHardwareScreenOn(resolveDeps(teardownDeps));
  }
  clearTimers(teardownDeps);
  detachKeydownCapture();
  if (typeof unsubVideoChange === "function") {
    try {
      unsubVideoChange();
    } catch (e) {}
  }
  unsubVideoChange = null;

  if (
    boundConfigEmitter &&
    configListener &&
    typeof boundConfigEmitter.removeEventListener === "function"
  ) {
    try {
      boundConfigEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
  }
  boundConfigEmitter = null;
  configListener = null;

  if (boundHashWindow && hashChangeListener && typeof boundHashWindow.removeEventListener === "function") {
    try {
      boundHashWindow.removeEventListener("hashchange", hashChangeListener, false);
    } catch (e) {}
  }
  boundHashWindow = null;
  hashChangeListener = null;

  initDeps = null;
  initialized = false;
  return true;
}

export var destroy = destroyAudioMode;
