import { setCycleWebosAudioOutput } from "../../core/runtimeState.js";
// LG webOS Luna Service Bridge helper, hardware auto-tuning, native LG toasts,
// hardware OLED panel-off control, and live audio output switcher.
// ES5 / Chromium 38 safe.
import { configRead, configWrite } from "../../config.js";
import { getWebOSVersion } from "../../shared/webos.js";
import { registerHostHooks } from "../../shared/nativeHost.js";
import { showToast } from "../../ui/ytUI.js";

export var WEBOS_AUTOTUNE_STORAGE_KEY = "axotube:webos:autoTuned:v1";
export var WEBOS_APP_SOURCE_ID = "org.axotube.tv";
export var WEBOS_AUDIO_OUTPUTS = [
  "tv_speaker",
  "external_arc",
  "external_optical",
  "bt_soundbar",
];
export var WEBOS_AUDIO_OUTPUT_LABELS = {
  tv_speaker: "TV Speaker",
  external_arc: "HDMI ARC",
  external_optical: "Optical",
  bt_soundbar: "Bluetooth Soundbar",
};

var initialized = false;
var hardwareProfile = null;
var boundRegHooks = null;
var boundWin = null;

export function callLuna(uri, method, params, onSuccess, onFailure, winOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  var ok = typeof onSuccess === "function" ? onSuccess : function () {};
  var fail = typeof onFailure === "function" ? onFailure : function () {};
  if (!win) {
    fail(new Error("window unavailable"));
    return false;
  }

  if (win.webOS && win.webOS.service && typeof win.webOS.service.request === "function") {
    try {
      win.webOS.service.request(uri, {
        method: method,
        parameters: params || {},
        onSuccess: ok,
        onFailure: fail,
      });
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }

  if (typeof win.PalmServiceBridge === "function") {
    try {
      var bridge = new win.PalmServiceBridge();
      bridge.onservicecallback = function (msg) {
        try {
          var parsed = typeof msg === "string" ? JSON.parse(msg) : msg;
          if (parsed && parsed.returnValue === false) {
            fail(parsed);
          } else {
            ok(parsed || {});
          }
        } catch (err) {
          fail(err);
        }
      };
      var cleanUri = String(uri || "").replace(/\/+$/, "");
      bridge.call(cleanUri + "/" + method, JSON.stringify(params || {}));
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }

  fail(new Error("Luna service bridge unavailable"));
  return false;
}

export function showLunaToast(message, winOverride, onSuccess, onFailure) {
  var text = String(message || "").trim();
  if (!text) return false;
  return callLuna(
    "luna://com.webos.notification",
    "createToast",
    {
      sourceId: WEBOS_APP_SOURCE_ID,
      message: text,
    },
    onSuccess,
    onFailure,
    winOverride,
  );
}

export function turnOffWebOSScreen(cb, winOverride) {
  var done = typeof cb === "function" ? cb : function () {};
  return callLuna(
    "luna://com.webos.service.tvpower",
    "power/turnOffScreen",
    { standbyMode: "active" },
    function (res) {
      done({ ok: true, action: "off", response: res || {} });
    },
    function (err) {
      done({ ok: false, action: "off", error: err || new Error("turnOffScreen failed") });
    },
    winOverride,
  );
}

export function turnOnWebOSScreen(cb, winOverride) {
  var done = typeof cb === "function" ? cb : function () {};
  return callLuna(
    "luna://com.webos.service.tvpower",
    "power/turnOnScreen",
    {},
    function (res) {
      done({ ok: true, action: "on", response: res || {} });
    },
    function (err) {
      done({ ok: false, action: "on", error: err || new Error("turnOnScreen failed") });
    },
    winOverride,
  );
}

function extractAudioOutputId(res) {
  if (!res || typeof res !== "object") return "";
  var candidate =
    res.soundOutput ||
    res.output ||
    (res.volumeStatus && res.volumeStatus.soundOutput) ||
    "";
  return String(candidate || "").trim();
}

export function cycleWebosAudioOutput(cb, depsOverride) {
  var done = typeof cb === "function" ? cb : function () {};
  var d = depsOverride && typeof depsOverride === "object" ? depsOverride : {};
  var win = d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null;
  var toastFn =
    typeof d.showToast === "function"
      ? d.showToast
      : typeof showToast === "function"
        ? showToast
        : null;

  function applyNextOutput(currentRes) {
    var current = extractAudioOutputId(currentRes);
    var idx = WEBOS_AUDIO_OUTPUTS.indexOf(current);
    var nextOutput = WEBOS_AUDIO_OUTPUTS[(idx + 1) % WEBOS_AUDIO_OUTPUTS.length];
    var label = WEBOS_AUDIO_OUTPUT_LABELS[nextOutput] || nextOutput;
    var toastMsg = "Audio output: " + label;

    callLuna(
      "luna://com.webos.audio",
      "changeSoundOutput",
      { output: nextOutput },
      function (changeRes) {
        if (toastFn) {
          try {
            toastFn("AxoTube", toastMsg);
          } catch (e) {}
        } else {
          showLunaToast(toastMsg, win);
        }
        done({
          ok: true,
          previous: current || null,
          output: nextOutput,
          label: label,
          message: toastMsg,
          response: changeRes || {},
        });
      },
      function (err) {
        done({
          ok: false,
          previous: current || null,
          output: nextOutput,
          label: label,
          error: err || new Error("changeSoundOutput failed"),
        });
      },
      win,
    );
  }

  return callLuna(
    "luna://com.webos.audio",
    "getStatus",
    {},
    function (res) {
      applyNextOutput(res);
    },
    function () {
      callLuna(
        "luna://com.webos.service.audiooutput",
        "audio/getSoundOutput",
        {},
        function (fallbackRes) {
          applyNextOutput(fallbackRes);
        },
        function (fallbackErr) {
          done({
            ok: false,
            error: fallbackErr || new Error("Failed to read audio output"),
          });
        },
        win,
      );
    },
    win,
  );
}

function parseMajorVersion(sdkVersion, fallbackVersion) {
  if (typeof sdkVersion === "string" && sdkVersion) {
    var m = /(\d+)/.exec(sdkVersion);
    if (m && m[1]) return parseInt(m[1], 10);
  }
  return typeof fallbackVersion === "number" && isFinite(fallbackVersion) ? fallbackVersion : null;
}

function extractTotalRamMb(memInfo) {
  if (!memInfo || typeof memInfo !== "object") return null;
  var candidates = [
    memInfo.totalMemory,
    memInfo.total_memory,
    memInfo.usable_memory,
    memInfo.memTotal,
    memInfo.ramSize,
  ];
  for (var i = 0; i < candidates.length; i++) {
    var n = Number(candidates[i]);
    if (isFinite(n) && n > 0) {
      // Values above 65536 are reported in KB on some webOS builds.
      return n > 65536 ? Math.round(n / 1024) : Math.round(n);
    }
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
  } catch (e) {}
  return false;
}

function userExplicitlySetPerformanceMode(win) {
  try {
    if (!win || !win.localStorage) return false;
    var rawV2 = win.localStorage.getItem
      ? win.localStorage.getItem("axotube:config:v2")
      : win.localStorage["axotube:config:v2"];
    if (rawV2) {
      var parsedV2 = JSON.parse(rawV2);
      if (
        parsedV2 &&
        parsedV2.data &&
        typeof parsedV2.data.performanceMode === "string" &&
        parsedV2.data.performanceMode.length > 0
      ) {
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
      ? win.localStorage.getItem(WEBOS_AUTOTUNE_STORAGE_KEY)
      : win.localStorage[WEBOS_AUTOTUNE_STORAGE_KEY];
    return !!val;
  } catch (e) {
    return false;
  }
}

function setAutoTunedFlag(win) {
  try {
    if (!win || !win.localStorage) return;
    if (typeof win.localStorage.setItem === "function") {
      win.localStorage.setItem(WEBOS_AUTOTUNE_STORAGE_KEY, "1");
    } else {
      win.localStorage[WEBOS_AUTOTUNE_STORAGE_KEY] = "1";
    }
  } catch (e) {}
}

export function getWebOSHardwareProfile() {
  return hardwareProfile;
}

export function initWebOSLunaBridge(deps) {
  if (initialized) return false;
  var d = deps || {};
  var win = d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null;
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  var writeCfg = typeof d.configWrite === "function" ? d.configWrite : configWrite;
  var regHooks = typeof d.registerHostHooks === "function" ? d.registerHostHooks : registerHostHooks;
  var getVer = typeof d.getWebOSVersion === "function" ? d.getWebOSVersion : getWebOSVersion;

  initialized = true;
  boundWin = win;

  var uaVersion = null;
  try {
    uaVersion = getVer();
  } catch (e) {}

  hardwareProfile = {
    platform: "webos",
    modelName: null,
    sdkVersion: null,
    firmwareVersion: null,
    majorVersion: uaVersion,
    totalRamMb: null,
    autoTuned: false,
    autoTunedPerformanceMode: null,
  };

  var autoTunedThisSession = false;

  function maybeAutoTune() {
    if (!hardwareProfile) return;
    var isOldWebOS =
      typeof hardwareProfile.majorVersion === "number" && hardwareProfile.majorVersion <= 6;
    var isWebOS3to5 =
      typeof hardwareProfile.majorVersion === "number" &&
      hardwareProfile.majorVersion >= 3 &&
      hardwareProfile.majorVersion <= 5;
    var isLowRam =
      typeof hardwareProfile.totalRamMb === "number" && hardwareProfile.totalRamMb <= 1536;
    var shouldBalancedPerf = isWebOS3to5 || isLowRam;

    if ((isOldWebOS || isLowRam) && !hasAutoTunedFlag(win)) {
      setAutoTunedFlag(win);
      autoTunedThisSession = true;
      if (!userExplicitlySetLowMemory(win)) {
        writeCfg("enableLowMemoryMode", true);
        hardwareProfile.autoTuned = true;
      }
    }
    if (
      shouldBalancedPerf &&
      !hardwareProfile.autoTunedPerformanceMode &&
      autoTunedThisSession &&
      !userExplicitlySetPerformanceMode(win)
    ) {
      writeCfg("performanceMode", "balanced");
      hardwareProfile.autoTuned = true;
      hardwareProfile.autoTunedPerformanceMode = "balanced";
    }
    if (win) win.__AXOTUBE_HARDWARE_PROFILE__ = hardwareProfile;
  }

  boundRegHooks = regHooks;
  boundRegHooks({
    showNativeToast: function (message) {
      if (!readCfg("enableWebosNativeToasts")) return false;
      return showLunaToast(message, win);
    },
  });

  if (win) {
    var cycleAudioFn = function (cb) {
      return cycleWebosAudioOutput(cb, { window: win });
    };
    if (typeof setCycleWebosAudioOutput === "function") {
      setCycleWebosAudioOutput(cycleAudioFn);
    }
    win.__axotubeWebosScreen = {
      turnOff: function (cb) {
        return turnOffWebOSScreen(cb, win);
      },
      turnOn: function (cb) {
        return turnOnWebOSScreen(cb, win);
      },
    };
  }

  callLuna(
    "luna://com.webos.service.tv.systemproperty",
    "getSystemInfo",
    { keys: ["modelName", "sdkVersion", "firmwareVersion"] },
    function (res) {
      if (!res || !hardwareProfile) return;
      hardwareProfile.modelName = res.modelName || null;
      hardwareProfile.sdkVersion = res.sdkVersion || null;
      hardwareProfile.firmwareVersion = res.firmwareVersion || null;
      hardwareProfile.majorVersion = parseMajorVersion(res.sdkVersion, uaVersion);
      maybeAutoTune();
    },
    function () {
      maybeAutoTune();
    },
    win,
  );

  callLuna(
    "luna://com.webos.service.memorymanager",
    "getCurrentMemInfo",
    {},
    function (res) {
      if (!res || !hardwareProfile) return;
      hardwareProfile.totalRamMb = extractTotalRamMb(res);
      maybeAutoTune();
    },
    function () {
      maybeAutoTune();
    },
    win,
  );

  if (win) win.__AXOTUBE_HARDWARE_PROFILE__ = hardwareProfile;
  return true;
}

export function destroyWebOSLunaBridge() {
  if (!initialized) return false;
  var unreg = typeof boundRegHooks === "function" ? boundRegHooks : registerHostHooks;
  unreg({ showNativeToast: null });
  if (boundWin) {
    if (typeof setCycleWebosAudioOutput === "function") {
      setCycleWebosAudioOutput(null);
    }
    try {
      delete boundWin.__axotubeWebosScreen;
    } catch (e) {
      boundWin.__axotubeWebosScreen = undefined;
    }
  }
  boundWin = null;
  boundRegHooks = null;
  initialized = false;
  return true;
}
