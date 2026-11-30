// Samsung Tizen native screen-wake (tizen.power) and Tizen 4/5 hardware auto-tuning.
// Subscribes to unified PlayerController event bus (no redundant <video> listeners or MutationObserver).
// ES5 / Chromium 47 safe.
import { configRead, configWrite, configChangeEmitter } from "../../config.js";
import {
  watchVideo,
  watchPlayer,
  getCurrentVideo,
  PlayerController,
} from "../../shared/playerLifecycle.js";
import { hasOpenOverlayInDom } from "../../shared/ytSelectors.js";

export var TIZEN_AUTOTUNE_STORAGE_KEY = "axotube:tizen:autoTuned:v1";

var initialized = false;
var screenWakeHeld = false;
var boundWin = null;
var boundDoc = null;
var boundVideo = null;
var boundPlayer = null;
var unwatchVideo = null;
var unwatchPlayer = null;
var controllerUnsubs = [];
var boundEmitter = null;
var overlayObserver = null;
var visibilityListener = null;
var configListener = null;
var videoPlayingListener = null;
var videoReleaseListener = null;
var playerStateListener = null;
var hardwareProfile = null;

export function parseTizenMajorVersion(versionStr, ua) {
  if (typeof versionStr === "string" && versionStr) {
    var m = /(\d+)/.exec(versionStr);
    if (m && m[1]) return parseInt(m[1], 10);
  }
  if (typeof ua === "string" && ua) {
    var u = /Tizen\s+(\d+)/i.exec(ua);
    if (u && u[1]) return parseInt(u[1], 10);
  }
  return null;
}

function userExplicitlySetLowMemory(win) {
  try {
    if (!win || !win.localStorage) return false;
    var rawV2 = win.localStorage.getItem
      ? win.localStorage.getItem("axotube:config:v2")
      : win.localStorage["axotube:config:v2"];
    if (rawV2) {
      var parsedV2 = JSON.parse(rawV2);
      if (parsedV2 && parsedV2.data && typeof parsedV2.data.enableLowMemoryMode === "boolean") {
        return true;
      }
    }
    var rawLegacy = win.localStorage.getItem
      ? win.localStorage.getItem("ytaf-configuration")
      : win.localStorage["ytaf-configuration"];
    if (rawLegacy) {
      var parsedLegacy = JSON.parse(rawLegacy);
      if (parsedLegacy && typeof parsedLegacy.enableLowMemoryMode === "boolean") {
        return true;
      }
    }
  } catch (e) {}
  return false;
}

function hasAutoTunedFlag(win) {
  try {
    if (!win || !win.localStorage) return false;
    var val = win.localStorage.getItem
      ? win.localStorage.getItem(TIZEN_AUTOTUNE_STORAGE_KEY)
      : win.localStorage[TIZEN_AUTOTUNE_STORAGE_KEY];
    return !!val;
  } catch (e) {
    return false;
  }
}

function setAutoTunedFlag(win) {
  try {
    if (!win || !win.localStorage) return;
    if (typeof win.localStorage.setItem === "function") {
      win.localStorage.setItem(TIZEN_AUTOTUNE_STORAGE_KEY, "1");
    } else {
      win.localStorage[TIZEN_AUTOTUNE_STORAGE_KEY] = "1";
    }
  } catch (e) {}
}

function isOverlayVisible(doc) {
  if (typeof hasOpenOverlayInDom === "function") {
    return hasOpenOverlayInDom(doc);
  }
  return false;
}

export function getTizenHardwareProfile() {
  return hardwareProfile;
}

export function initTizenPowerAndTuning(deps) {
  if (initialized) return false;
  var d = deps || {};
  var win = d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null;
  var doc = d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null;
  var nav = d.navigator !== undefined ? d.navigator : typeof navigator !== "undefined" ? navigator : null;
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  var writeCfg = typeof d.configWrite === "function" ? d.configWrite : configWrite;
  var emitter = d.configChangeEmitter !== undefined ? d.configChangeEmitter : configChangeEmitter;
  var watchVid = typeof d.watchVideo === "function" ? d.watchVideo : watchVideo;
  var watchPly = typeof d.watchPlayer === "function" ? d.watchPlayer : watchPlayer;
  var getVid = typeof d.getCurrentVideo === "function" ? d.getCurrentVideo : getCurrentVideo;
  var ctrl =
    d.playerController !== undefined
      ? d.playerController
      : typeof PlayerController !== "undefined"
        ? PlayerController
        : null;
  var useController =
    !!(ctrl && typeof ctrl.on === "function") &&
    (d.playerController !== undefined || typeof d.watchVideo !== "function");

  initialized = true;
  boundWin = win;
  boundDoc = doc;
  screenWakeHeld = false;
  controllerUnsubs = [];

  function isActiveVideoPlaying() {
    if (useController && ctrl && typeof ctrl.getState === "function") {
      var st = ctrl.getState();
      if (st && st.video) return !st.video.paused && !st.video.ended;
      return !!(st && st.isPlaying);
    }
    var v = boundVideo || (typeof getVid === "function" ? getVid() : null);
    return !!(v && !v.paused && !v.ended);
  }

  function requestScreenWake() {
    if (!readCfg("enableTizenScreenWake")) return false;
    if (doc && doc.hidden) return false;
    if (useController && ctrl && typeof ctrl.getState === "function" && ctrl.getState().overlayOpen) {
      return false;
    }
    if (isOverlayVisible(doc)) return false;
    if (screenWakeHeld) return true;
    if (!win || !win.tizen || !win.tizen.power || typeof win.tizen.power.request !== "function") {
      return false;
    }
    try {
      win.tizen.power.request("SCREEN", "SCREEN_NORMAL");
      screenWakeHeld = true;
      return true;
    } catch (e) {
      return false;
    }
  }

  function releaseScreenWake() {
    if (!screenWakeHeld) return false;
    screenWakeHeld = false;
    if (!win || !win.tizen || !win.tizen.power || typeof win.tizen.power.release !== "function") {
      return false;
    }
    try {
      win.tizen.power.release("SCREEN");
      return true;
    } catch (e) {
      return false;
    }
  }

  playerStateListener = function (state) {
    var code = typeof state === "number" ? state : state && typeof state.data === "number" ? state.data : null;
    if (code === 1) {
      requestScreenWake();
    } else if (code !== null) {
      releaseScreenWake();
    }
  };

  function detachPlayer() {
    if (!boundPlayer) return;
    try {
      boundPlayer.removeEventListener("onStateChange", playerStateListener);
    } catch (e) {}
    boundPlayer = null;
  }

  function attachPlayer(player) {
    if (player === boundPlayer) return;
    detachPlayer();
    if (!player || typeof player.addEventListener !== "function") return;
    boundPlayer = player;
    try {
      boundPlayer.addEventListener("onStateChange", playerStateListener);
    } catch (e) {}
  }

  if (useController) {
    controllerUnsubs.push(
      ctrl.on("play", function () {
        requestScreenWake();
      }),
    );
    controllerUnsubs.push(
      ctrl.on("pause", function () {
        releaseScreenWake();
      }),
    );
    controllerUnsubs.push(
      ctrl.on("ended", function () {
        releaseScreenWake();
      }),
    );
    controllerUnsubs.push(
      ctrl.on("overlayOpen", function () {
        releaseScreenWake();
      }),
    );
    controllerUnsubs.push(
      ctrl.on("overlayClose", function () {
        if (isActiveVideoPlaying()) requestScreenWake();
      }),
    );
    controllerUnsubs.push(
      ctrl.on("videoChange", function (evt) {
        if (evt && evt.player) attachPlayer(evt.player);
        if (!evt || !evt.video) releaseScreenWake();
      }),
    );
    if (isActiveVideoPlaying()) requestScreenWake();
  } else {
    videoPlayingListener = function () {
      requestScreenWake();
    };
    videoReleaseListener = function () {
      releaseScreenWake();
    };

    var detachVideo = function () {
      if (!boundVideo) return;
      try {
        boundVideo.removeEventListener("playing", videoPlayingListener);
        boundVideo.removeEventListener("pause", videoReleaseListener);
        boundVideo.removeEventListener("ended", videoReleaseListener);
        boundVideo.removeEventListener("emptied", videoReleaseListener);
      } catch (e) {}
      boundVideo = null;
    };

    var attachVideo = function (video) {
      if (video === boundVideo) return;
      detachVideo();
      if (!video || typeof video.addEventListener !== "function") {
        releaseScreenWake();
        return;
      }
      boundVideo = video;
      try {
        boundVideo.addEventListener("playing", videoPlayingListener);
        boundVideo.addEventListener("pause", videoReleaseListener);
        boundVideo.addEventListener("ended", videoReleaseListener);
        boundVideo.addEventListener("emptied", videoReleaseListener);
      } catch (e) {}
      if (!boundVideo.paused && !boundVideo.ended) {
        requestScreenWake();
      }
    };

    if (typeof watchVid === "function") {
      unwatchVideo = watchVid(attachVideo);
    } else {
      attachVideo(getVid());
    }

    if (doc && doc.body && typeof MutationObserver === "function") {
      try {
        overlayObserver = new MutationObserver(function () {
          if (isOverlayVisible(doc)) {
            releaseScreenWake();
          } else if (boundVideo && !boundVideo.paused && !boundVideo.ended) {
            requestScreenWake();
          }
        });
        overlayObserver.observe(doc.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["class"],
        });
      } catch (e) {
        overlayObserver = null;
      }
    }
  }

  if (typeof watchPly === "function") {
    unwatchPlayer = watchPly(attachPlayer);
  }

  if (doc && typeof doc.addEventListener === "function") {
    visibilityListener = function () {
      if (doc.hidden) {
        releaseScreenWake();
      } else if (isActiveVideoPlaying()) {
        requestScreenWake();
      }
    };
    doc.addEventListener("visibilitychange", visibilityListener);
  }

  if (emitter && typeof emitter.addEventListener === "function") {
    boundEmitter = emitter;
    configListener = function (evt) {
      var key = evt && evt.detail && evt.detail.key;
      if (key === "enableTizenScreenWake") {
        if (!readCfg("enableTizenScreenWake")) {
          releaseScreenWake();
        } else if (isActiveVideoPlaying()) {
          requestScreenWake();
        }
      }
    };
    boundEmitter.addEventListener("configChange", configListener);
  }

  // Hardware Auto-Tuning via tizen.systeminfo + UA fallback
  var platformVersion = null;
  var sysinfo = win && win.tizen && win.tizen.systeminfo;
  if (sysinfo && typeof sysinfo.getCapability === "function") {
    try {
      platformVersion = sysinfo.getCapability("http://tizen.org/feature/platform.version");
    } catch (e) {}
  }
  var ua = nav && typeof nav.userAgent === "string" ? nav.userAgent : "";
  var majorVersion = parseTizenMajorVersion(platformVersion, ua);

  hardwareProfile = {
    platform: "tizen",
    platformVersion: platformVersion || (majorVersion !== null ? String(majorVersion) : null),
    majorVersion: majorVersion,
    model: null,
    manufacturer: null,
    buildVersion: null,
    autoTuned: false,
  };

  if (sysinfo && typeof sysinfo.getPropertyValue === "function") {
    try {
      sysinfo.getPropertyValue(
        "BUILD",
        function (build) {
          if (!build || !hardwareProfile) return;
          hardwareProfile.model = build.model || null;
          hardwareProfile.manufacturer = build.manufacturer || null;
          hardwareProfile.buildVersion = build.buildVersion || null;
          if (win) win.__AXOTUBE_HARDWARE_PROFILE__ = hardwareProfile;
        },
        function () {},
      );
    } catch (e) {}
  }

  if (majorVersion !== null && majorVersion <= 5 && !hasAutoTunedFlag(win)) {
    setAutoTunedFlag(win);
    if (!userExplicitlySetLowMemory(win)) {
      writeCfg("enableLowMemoryMode", true);
      var currentCodec = readCfg("videoPreferredCodec");
      if (!currentCodec || currentCodec === "any" || currentCodec === "av01") {
        writeCfg("videoPreferredCodec", "avc1");
      }
      hardwareProfile.autoTuned = true;
    }
  }

  if (win) {
    win.__AXOTUBE_HARDWARE_PROFILE__ = hardwareProfile;
  }

  return true;
}

export function destroyTizenPowerAndTuning() {
  if (!initialized) return false;
  for (var i = 0; i < controllerUnsubs.length; i++) {
    try {
      controllerUnsubs[i]();
    } catch (e) {}
  }
  controllerUnsubs = [];
  if (typeof unwatchVideo === "function") {
    try {
      unwatchVideo();
    } catch (e) {}
    unwatchVideo = null;
  }
  if (typeof unwatchPlayer === "function") {
    try {
      unwatchPlayer();
    } catch (e) {}
    unwatchPlayer = null;
  }
  if (boundVideo && videoPlayingListener && videoReleaseListener) {
    try {
      boundVideo.removeEventListener("playing", videoPlayingListener);
      boundVideo.removeEventListener("pause", videoReleaseListener);
      boundVideo.removeEventListener("ended", videoReleaseListener);
      boundVideo.removeEventListener("emptied", videoReleaseListener);
    } catch (e) {}
  }
  if (boundPlayer && playerStateListener) {
    try {
      boundPlayer.removeEventListener("onStateChange", playerStateListener);
    } catch (e) {}
  }
  if (boundDoc && visibilityListener && typeof boundDoc.removeEventListener === "function") {
    try {
      boundDoc.removeEventListener("visibilitychange", visibilityListener);
    } catch (e) {}
  }
  if (overlayObserver) {
    try {
      overlayObserver.disconnect();
    } catch (e) {}
    overlayObserver = null;
  }
  if (configListener && boundEmitter && typeof boundEmitter.removeEventListener === "function") {
    try {
      boundEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
  }
  boundEmitter = null;
  if (screenWakeHeld && boundWin && boundWin.tizen && boundWin.tizen.power && typeof boundWin.tizen.power.release === "function") {
    try {
      boundWin.tizen.power.release("SCREEN");
    } catch (e) {}
  }
  screenWakeHeld = false;
  boundWin = null;
  boundDoc = null;
  boundVideo = null;
  boundPlayer = null;
  visibilityListener = null;
  configListener = null;
  videoPlayingListener = null;
  videoReleaseListener = null;
  playerStateListener = null;
  initialized = false;
  return true;
}

export var destroy = destroyTizenPowerAndTuning;
