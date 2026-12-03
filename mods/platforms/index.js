// Unified platform registry and capability matrix for AxoTube.
// Supports compile-time __AXOTUBE_PLATFORM__ pruning ("all" | "tizen" | "android" | "webos")
// so per-platform bundles dead-code-eliminate the other platforms completely.
import tizenPlatform from "./tizen/index.js";
import webosPlatform from "./webos/index.js";
import androidPlatform from "./android/index.js";
import { registerPlatformProvider } from "../shared/nativeHost.js";

export var TARGET_PLATFORM =
  typeof __AXOTUBE_PLATFORM__ !== "undefined" ? __AXOTUBE_PLATFORM__ : "all";

var INCLUDE_TIZEN = TARGET_PLATFORM === "all" || TARGET_PLATFORM === "tizen";
var INCLUDE_WEBOS = TARGET_PLATFORM === "all" || TARGET_PLATFORM === "webos";
var INCLUDE_ANDROID = TARGET_PLATFORM === "all" || TARGET_PLATFORM === "android";

var browserInitialized = false;

var browserPlatform = {
  id: "browser",
  label: "Browser",
  capabilities: {
    hasLocalProxy: false,
    hasControlServer: false,
    hasNativeUpdater: false,
    hasDialCasting: false,
    supportsUserAgentOverride: false,
    hasHardwareBackKey: false,
    supportsColorKeys: false,
    supportsExtendedRemoteKeys: false,
    supportsScreenWake: false,
    supportsFrameRateSwitch: false,
    supportsSystemPip: false,
    supportsMagicRemote: false,
    supportsNativeToast: false,
    supportsSmartHubPreview: false,
  supportsHomeChannel: false,
  },
  detect: function () {
    return true;
  },
  init: function () {
    if (browserInitialized) return false;
    browserInitialized = true;
    return true;
  },
  destroy: function () {
    if (!browserInitialized) return false;
    browserInitialized = false;
    return true;
  },
};

export var PLATFORMS = {
  browser: browserPlatform,
};

var DETECTION_ORDER = [];

if (INCLUDE_TIZEN && tizenPlatform) {
  PLATFORMS.tizen = tizenPlatform;
  DETECTION_ORDER.push(tizenPlatform);
}
if (INCLUDE_WEBOS && webosPlatform) {
  PLATFORMS.webos = webosPlatform;
  DETECTION_ORDER.push(webosPlatform);
}
if (INCLUDE_ANDROID && androidPlatform) {
  PLATFORMS.android = androidPlatform;
  DETECTION_ORDER.push(androidPlatform);
}

var activeInitialized = false;

export function detectPlatform(win, nav) {
  for (var i = 0; i < DETECTION_ORDER.length; i++) {
    if (DETECTION_ORDER[i].detect(win, nav)) {
      return DETECTION_ORDER[i];
    }
  }
  return browserPlatform;
}

export function getPlatform(win, nav) {
  return detectPlatform(win, nav);
}

export function getPlatformCapabilities(win, nav) {
  return getPlatform(win, nav).capabilities;
}

export function getActivePlatformId(win, nav) {
  return getPlatform(win, nav).id;
}

export function isTizen(win, nav) {
  return getPlatform(win, nav).id === "tizen";
}

export function isWebOS(win, nav) {
  return getPlatform(win, nav).id === "webos";
}

export function isAndroid(win, nav) {
  return getPlatform(win, nav).id === "android";
}

export function initActivePlatform(win, nav) {
  var platform = getPlatform(win, nav);
  if (win === undefined && nav === undefined) {
    if (activeInitialized) return platform;
    activeInitialized = true;
  }
  if (platform && typeof platform.init === "function") {
    platform.init();
  }
  return platform;
}

if (typeof registerPlatformProvider === "function") registerPlatformProvider(getPlatform);
