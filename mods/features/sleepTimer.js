// Sleep Timer for AxoTube.
// Modes: "off", 10 to 1440 minutes, "endOfVideo" ("end_of_video" / "End of current video").
// The picker (sleepTimer/picker.js) offers all of them; the remote button cycles SLEEP_TIMER_MODES.
// When expired:
//   - Pauses active video playback and blocks YouTube autoplay-next
//   - Also fires when SponsorBlock outro auto-skip reaches the end of the video
//   - If configRead("sleepTimerExitApp") is true -> exits the app cleanly
//   - Otherwise -> shows a black end screen that offers to keep watching or to leave YouTube
// A running timer survives a page reload (sessionStorage), but not closing the app.
// Strictly ES5 / Chromium 38-47 safe. Zero em-dashes.
import { configRead } from "../config.js";
import { getCurrentVideo } from "../shared/playerLifecycle.js";
import { isWatchPageActive } from "../shared/ytSelectors.js";
import { tryDispatchNativeCommand } from "../shared/nativeCommand.js";
import { debugLog } from "../shared/debugLog.js";
import { showToast } from "../ui/ytUI.js";
import { t } from "../translations/t.js";
import { createDepResolver } from "../shared/featureDeps.js";
import { closeSleepDialog, openSleepDialog } from "./sleepTimer/dialog.js";

export var SLEEP_TIMER_MODES = ["off", 15, 30, 60, 90, "endOfVideo"];
export var SLEEP_TIMER_MIN_MINUTES = 10;
export var SLEEP_TIMER_MAX_MINUTES = 1440;
export var SLEEP_TIMER_OVERLAY_ID = "axo-sleep-timer-overlay";
// Also read by chunks/audioModeLazy.js, which loads this chunk after a reload.
var STORAGE_KEY = "axotube:sleepTimer";
// The clock is checked at least this often: timeouts stand still while the TV sleeps.
var CHECK_MS = 60000;
// Later than this means the TV was asleep when the time ran out: nothing to stop any more.
var MISSED_MS = 2 * CHECK_MS;

var initialized = false;
var currentMode = "off";
var expiresAt = null;
var timeoutId = null;
var endedListener = null;
var outroEndListener = null;
var endedDoc = null;
var playGuardListener = null;
var playGuardDoc = null;
var sleeping = false;
var initDeps = null;

function getDefaultDeps(d) {
  var win = d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null;
  var doc = win && win.document ? win.document : typeof document !== "undefined" ? document : null;
  return {
    window: win,
    document: doc,
    configRead: configRead,
    getCurrentVideo: getCurrentVideo,
    isWatchPageActive: isWatchPageActive,
    tryDispatchNativeCommand: tryDispatchNativeCommand,
    showToast: showToast,
    t: t,
    setTimeout: typeof setTimeout === "function" ? setTimeout : null,
    clearTimeout: typeof clearTimeout === "function" ? clearTimeout : null,
    now: function () { return Date.now(); },
  };
}

var resolveDeps = createDepResolver(getDefaultDeps, function () { return initDeps; });

export function getSleepTimerDeps(deps) {
  return resolveDeps(deps);
}

function store(deps, value) {
  try {
    var storage = deps.window.sessionStorage;
    if (value) storage.setItem(STORAGE_KEY, JSON.stringify(value));
    else storage.removeItem(STORAGE_KEY);
  } catch (e) {}
}

function readStored(deps) {
  try {
    return JSON.parse(deps.window.sessionStorage.getItem(STORAGE_KEY));
  } catch (e) {
    return null;
  }
}

function normalizeMode(mode) {
  if (mode === "off" || mode === null || mode === undefined || mode === false || mode === 0) {
    return "off";
  }
  if (mode === "endOfVideo" || mode === "end_of_video" || mode === "end-of-video") {
    return "endOfVideo";
  }
  var num = Number(mode);
  if (num % 1 === 0 && num >= SLEEP_TIMER_MIN_MINUTES && num <= SLEEP_TIMER_MAX_MINUTES) return num;
  return null;
}

function clearCountdown(deps) {
  if (timeoutId !== null) {
    if (deps && typeof deps.clearTimeout === "function") {
      try {
        deps.clearTimeout(timeoutId);
      } catch (e) {}
    } else if (typeof clearTimeout === "function") {
      try {
        clearTimeout(timeoutId);
      } catch (e) {}
    }
    timeoutId = null;
  }
  expiresAt = null;
}

function detachEndedListener() {
  if (endedDoc && typeof endedDoc.removeEventListener === "function") {
    if (endedListener) {
      try {
        endedDoc.removeEventListener("ended", endedListener, true);
      } catch (e) {}
    }
    if (outroEndListener) {
      try {
        endedDoc.removeEventListener("axotube:sb:outroEnd", outroEndListener, false);
      } catch (e) {}
    }
  }
  endedDoc = null;
  endedListener = null;
  outroEndListener = null;
}

function detachPlayGuard() {
  if (playGuardDoc && playGuardListener && typeof playGuardDoc.removeEventListener === "function") {
    try {
      playGuardDoc.removeEventListener("play", playGuardListener, true);
    } catch (e) {}
  }
  playGuardDoc = null;
  playGuardListener = null;
}

function attachAutoplayNextGuard(deps, video) {
  detachPlayGuard();
  if (video) {
    try {
      video.autoplay = false;
      if (typeof video.removeAttribute === "function") {
        video.removeAttribute("autoplay");
      }
    } catch (e) {}
  }
  var doc = deps && deps.document;
  if (doc && typeof doc.addEventListener === "function") {
    playGuardDoc = doc;
    playGuardListener = function (evt) {
      if (!sleeping) return;
      var target = evt && evt.target;
      var tag = target && target.tagName ? String(target.tagName).toUpperCase() : "";
      if (tag && tag !== "VIDEO") return;
      if (target && typeof target.pause === "function") {
        try {
          target.pause();
        } catch (e) {}
      }
      if (evt && typeof evt.stopImmediatePropagation === "function") evt.stopImmediatePropagation();
      if (evt && typeof evt.stopPropagation === "function") evt.stopPropagation();
      if (evt && typeof evt.preventDefault === "function") evt.preventDefault();
    };
    doc.addEventListener("play", playGuardListener, true);
  }
}

export function dismissSleepOverlay() {
  detachPlayGuard();
  sleeping = false;
  closeSleepDialog();
}

function keepWatching(deps, resume) {
  dismissSleepOverlay();
  var video = resume ? deps.getCurrentVideo() : null;
  if (!video || typeof video.play !== "function") return;
  try {
    var playing = video.play();
    if (playing && typeof playing.then === "function") playing.then(null, function () {});
  } catch (e) {}
}

// resume: the timer stopped a playing video, so "Keep watching" starts it again.
function mountSleepOverlay(deps, resume) {
  dismissSleepOverlay();
  function keep() { keepWatching(deps, resume); }
  sleeping = openSleepDialog(deps, {
    id: SLEEP_TIMER_OVERLAY_ID,
    title: deps.t("sleepTimer.endedTitle", "Sleep Timer Ended"),
    dim: true,
    buttons: [
      { label: deps.t("sleepTimer.keepWatching", "Keep watching"), run: keep },
      {
        label: deps.t("sleepTimer.leave", "Leave YouTube"),
        run: function () {
          dismissSleepOverlay();
          exitAppGracefully(deps);
        },
      },
    ],
    onBack: keep,
    onPlay: keep,
  });
}

function exitAppGracefully(deps) {
  var dispatched = false;
  if (typeof deps.tryDispatchNativeCommand === "function") {
    try {
      var res = deps.tryDispatchNativeCommand({ signalAction: { signal: "EXIT_APP" } });
      dispatched = !!(res && res.dispatched);
    } catch (e) {}
  }
  if (dispatched) return true;

  var win = deps.window;
  if (
    win &&
    win.tizen &&
    win.tizen.application &&
    typeof win.tizen.application.getCurrentApplication === "function"
  ) {
    try {
      var app = win.tizen.application.getCurrentApplication();
      if (app && typeof app.exit === "function") {
        app.exit();
        return true;
      }
    } catch (e) {}
  }
  if (win && typeof win.close === "function") {
    try {
      win.close();
      return true;
    } catch (e) {}
  }
  return false;
}

function onSleepTimerExpire(deps, blockAutoplay) {
  clearCountdown(deps);
  detachEndedListener();
  currentMode = "off";
  store(deps, null);

  var video = deps.getCurrentVideo();
  var wasPlaying = !!video && !video.paused && !video.ended;
  debugLog("playback", "sleep timer ended, video playing:", wasPlaying);
  if (video && typeof video.pause === "function") {
    try {
      video.pause();
    } catch (e) {}
  }

  var shouldExit = !!deps.configRead("sleepTimerExitApp");
  if (shouldExit) {
    if (blockAutoplay && video) {
      try {
        video.autoplay = false;
      } catch (e) {}
    }
    exitAppGracefully(deps);
  } else {
    mountSleepOverlay(deps, wasPlaying && !blockAutoplay);
    // Nothing may start behind the end screen.
    if (sleeping) attachAutoplayNextGuard(deps, blockAutoplay ? video : null);
  }
}

export function cancelSleepTimer(deps) {
  var d = resolveDeps(deps);
  var wasActive = currentMode !== "off" || timeoutId !== null || endedListener !== null;
  clearCountdown(d);
  detachEndedListener();
  detachPlayGuard();
  currentMode = "off";
  store(d, null);
  if (sleeping) {
    dismissSleepOverlay();
  }
  return wasActive;
}

// External hook for SponsorBlock outro auto-skip reaching the end of the video.
export function notifySponsorBlockOutroEnd(deps) {
  if (currentMode !== "endOfVideo") return false;
  var d = resolveDeps(deps);
  if (!d.isWatchPageActive(d.window, d.document)) return false;
  onSleepTimerExpire(d, true);
  return true;
}

function listenForVideoEnd(d) {
  var doc = d.document;
  if (!doc || typeof doc.addEventListener !== "function") return;
  endedDoc = doc;
  endedListener = function (event) {
    if (currentMode !== "endOfVideo") return;
    var target = event && event.target;
    var tag = target && target.tagName ? String(target.tagName).toUpperCase() : "";
    if (tag && tag !== "VIDEO") return;
    if (!d.isWatchPageActive(d.window, d.document)) return;
    // Stop YouTube's autoplay-next listeners from advancing to the next video.
    if (event && typeof event.preventDefault === "function") event.preventDefault();
    if (event && typeof event.stopPropagation === "function") event.stopPropagation();
    if (event && typeof event.stopImmediatePropagation === "function") {
      event.stopImmediatePropagation();
    }
    onSleepTimerExpire(d, true);
  };
  outroEndListener = function () {
    if (currentMode !== "endOfVideo") return;
    if (!d.isWatchPageActive(d.window, d.document)) return;
    onSleepTimerExpire(d, true);
  };
  doc.addEventListener("ended", endedListener, true);
  doc.addEventListener("axotube:sb:outroEnd", outroEndListener, false);
}

function checkCountdown(d) {
  timeoutId = null;
  var left = expiresAt - d.now();
  if (left > 0) {
    timeoutId = d.setTimeout(function () { checkCountdown(d); }, Math.min(left, CHECK_MS));
  } else if (left < -MISSED_MS) {
    debugLog("playback", "sleep timer missed by ms:", -left);
    cancelSleepTimer(d);
  } else {
    onSleepTimerExpire(d, false);
  }
}

function arm(d, mode, endsAt) {
  currentMode = mode;
  store(d, { mode: mode, expiresAt: endsAt });
  if (mode === "endOfVideo") {
    listenForVideoEnd(d);
    return;
  }
  expiresAt = endsAt;
  if (typeof d.setTimeout === "function") checkCountdown(d);
}

export function setSleepTimer(mode, deps) {
  var normalized = normalizeMode(mode);
  if (normalized === null) return false;
  var d = resolveDeps(deps);

  cancelSleepTimer(d);
  if (normalized === "endOfVideo") arm(d, normalized, null);
  else if (normalized !== "off") arm(d, normalized, d.now() + normalized * 60000);
  debugLog("playback", "sleep timer set:", normalized);
  return true;
}

function nextCycleMode() {
  var idx = SLEEP_TIMER_MODES.indexOf(currentMode);
  if (idx !== -1) return SLEEP_TIMER_MODES[(idx + 1) % SLEEP_TIMER_MODES.length];
  // A time from the picker: go on with the next longer preset.
  for (var i = 0; i < SLEEP_TIMER_MODES.length; i++) {
    if (SLEEP_TIMER_MODES[i] > currentMode) return SLEEP_TIMER_MODES[i];
  }
  return "endOfVideo";
}

// The remote button. Nothing on screen shows the new time, so this one tells it in a toast.
export function cycleSleepTimer(deps) {
  var nextMode = nextCycleMode();
  setSleepTimer(nextMode, deps);
  var d = resolveDeps(deps);
  var text;
  if (nextMode === "off") text = d.t("sleepTimer.off", "Off");
  else if (nextMode === "endOfVideo") text = d.t("sleepTimer.endOfVideo", "End of current video");
  else text = formatSleepDuration(nextMode, d.t);
  d.showToast(d.t("sleepTimer.title", "Sleep Timer"), text);
  return nextMode;
}

export function formatSleepDuration(minutes, translate) {
  var hours = Math.floor(minutes / 60);
  var rest = minutes % 60;
  var parts = [];
  if (hours) parts.push(hours + " " + translate("sleepTimer.hourShort", "h"));
  if (rest || !hours) parts.push(rest + " " + translate("sleepTimer.minShort", "min"));
  return parts.join(" ");
}

function formatRemaining(state) {
  var hours = Math.floor(state.remainingMinutes / 60);
  var rest = state.remainingMinutes % 60;
  if (hours && !rest) return hours + "h";
  return (hours ? hours + "h " : "") + rest + "m";
}

export function getSleepTimerState(nowFn) {
  var nowVal = typeof nowFn === "function" ? nowFn() : initDeps && typeof initDeps.now === "function" ? initDeps.now() : Date.now();
  var remainingMs = 0;
  var remainingMinutes = 0;
  if (typeof currentMode === "number" && expiresAt !== null) {
    remainingMs = Math.max(0, expiresAt - nowVal);
    remainingMinutes = Math.ceil(remainingMs / 60000);
  }
  return {
    mode: currentMode,
    active: currentMode !== "off",
    remainingMs: remainingMs,
    remainingMinutes: remainingMinutes,
    expiresAt: expiresAt,
    sleeping: sleeping,
  };
}

export function getSleepTimerLabel(translate) {
  var fn = typeof translate === "function" ? translate : t;
  var state = getSleepTimerState();
  if (!state.active) {
    return fn("sleepTimer.off", "Off");
  }
  if (state.mode === "endOfVideo") {
    return fn("sleepTimer.endOfVideo", "End of current video");
  }
  return formatRemaining(state) + " " + fn("sleepTimer.left", "left");
}

export function getSleepTimerHudText(translate) {
  var fn = typeof translate === "function" ? translate : t;
  var state = getSleepTimerState();
  if (!state.active) return "";
  if (state.mode === "endOfVideo") {
    var hud = fn("sleepTimer.hudEndOfVideo", "Sleep: End of video");
    return hud && hud !== "sleepTimer.hudEndOfVideo" ? hud : "Sleep: End of video";
  }
  return "Sleep: " + formatRemaining(state) + " left";
}

function restoreAfterReload() {
  if (currentMode !== "off") return;
  var d = resolveDeps();
  var stored = readStored(d);
  var mode = stored ? normalizeMode(stored.mode) : null;
  if (mode === "endOfVideo" || (typeof mode === "number" && stored.expiresAt > 0)) {
    arm(d, mode, stored.expiresAt);
  }
}

export function initSleepTimer(deps) {
  if (initialized) return false;
  initialized = true;
  initDeps = deps || null;
  restoreAfterReload();
  return true;
}

export function destroySleepTimer() {
  cancelSleepTimer(initDeps || undefined);
  dismissSleepOverlay();
  initDeps = null;
  if (!initialized) return false;
  initialized = false;
  return true;
}

export var destroy = destroySleepTimer;
