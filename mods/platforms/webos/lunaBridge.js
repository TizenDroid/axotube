// LG webOS Luna Service Bridge helper, hardware auto-tuning, and native LG toasts.
// ES5 / Chromium 38 safe.
import { configRead, configWrite } from "../../config.js";
import { getWebOSVersion } from "../../shared/webos.js";
import { registerHostHooks } from "../../shared/nativeHost.js";

export var WEBOS_AUTOTUNE_STORAGE_KEY = "axotube:webos:autoTuned:v1";
export var WEBOS_APP_SOURCE_ID = "org.axotube.tv";

var initialized = false;
var hardwareProfile = null;
var boundRegHooks = null;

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
  };

  function maybeAutoTune() {
    if (!hardwareProfile) return;
    var isOldWebOS =
      typeof hardwareProfile.majorVersion === "number" && hardwareProfile.majorVersion <= 6;
    var isLowRam =
      typeof hardwareProfile.totalRamMb === "number" && hardwareProfile.totalRamMb <= 1536;

    if ((isOldWebOS || isLowRam) && !hasAutoTunedFlag(win)) {
      setAutoTunedFlag(win);
      if (!userExplicitlySetLowMemory(win)) {
        writeCfg("enableLowMemoryMode", true);
        hardwareProfile.autoTuned = true;
      }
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
  boundRegHooks = null;
  initialized = false;
  return true;
}
