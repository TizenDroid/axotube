// LG webOS platform module.
// Consolidates webOS detection, version helpers, launch helpers, and webOS-only feature init.
import { scheduleInterval } from "../../shared/scheduler.js";
import {
  isWebOS,
  getWebOSVersion,
  extractLaunchParams,
  hasLaunchTarget,
  handleWebOSLaunch,
  detectWebosPlatform,
} from "../../shared/webos.js";
import { initWebOSRelaunch, destroyWebOSRelaunch } from "./relaunch.js";
import { initWebOSCastBlock, destroyWebOSCastBlock, isWebOSSimulator } from "./castBlock.js";
import { initWebOSScreensaverFix, destroyWebOSScreensaverFix } from "./screensaverFix.js";
import { initWebOSMagicRemote, destroyWebOSMagicRemote } from "./magicRemote.js";
import {
  initWebOSLunaBridge,
  destroyWebOSLunaBridge,
  getWebOSHardwareProfile,
  showLunaToast,
  callLuna,
  turnOffWebOSScreen,
  turnOnWebOSScreen,
  cycleWebosAudioOutput,
} from "./lunaBridge.js";

var SERVICE_KEEPALIVE_INTERVAL_MS = 120000;
var initialized = false;
var serviceKeepAliveTimer = null;

export var id = "webos";
export var label = "LG webOS";

export var capabilities = {
  hasLocalProxy: false,
  hasControlServer: true,
  hasNativeUpdater: false,
  hasDialCasting: true,
  supportsUserAgentOverride: false,
  hasHardwareBackKey: true,
  supportsColorKeys: true,
  supportsExtendedRemoteKeys: false,
  supportsScreenWake: false,
  supportsFrameRateSwitch: false,
  supportsSystemPip: false,
  supportsMagicRemote: true,
  supportsNativeToast: true,
  supportsSmartHubPreview: false,
  supportsHomeChannel: false,
};

export function detect(win, nav) {
  return isWebOS(win, nav);
}

export function isWebOS25(userAgentOverride) {
  return getWebOSVersion(userAgentOverride) >= 25;
}

export function isLegacyWebOS(userAgentOverride) {
  return getWebOSVersion(userAgentOverride) <= 4;
}

export function wakeWebOSService(winOverride) {
  try {
    return callLuna("luna://org.axotube.tv.service", "start", {}, null, null, winOverride);
  } catch (e) {
    return false;
  }
}

export function keepAliveWebOSService(winOverride) {
  try {
    return callLuna("luna://org.axotube.tv.service", "status", {}, null, null, winOverride);
  } catch (e) {
    return false;
  }
}

export function init() {
  if (initialized) return false;
  initialized = true;
  wakeWebOSService();
  if (typeof scheduleInterval === "function") {
    serviceKeepAliveTimer = scheduleInterval(
      SERVICE_KEEPALIVE_INTERVAL_MS,
      function () {
        keepAliveWebOSService();
      },
      { runWhenHidden: true },
    );
  }
  initWebOSRelaunch();
  initWebOSCastBlock();
  initWebOSScreensaverFix();
  initWebOSMagicRemote();
  initWebOSLunaBridge();
  return true;
}

export function destroyWebOSPlatform() {
  if (!initialized) return false;
  if (typeof serviceKeepAliveTimer === "function") {
    try {
      serviceKeepAliveTimer();
    } catch (e) {}
    serviceKeepAliveTimer = null;
  }
  destroyWebOSRelaunch();
  destroyWebOSCastBlock();
  destroyWebOSScreensaverFix();
  destroyWebOSMagicRemote();
  destroyWebOSLunaBridge();
  initialized = false;
  return true;
}

export var destroy = destroyWebOSPlatform;

export {
  getWebOSVersion,
  detectWebosPlatform,
  isWebOSSimulator,
  extractLaunchParams,
  hasLaunchTarget,
  handleWebOSLaunch,
  getWebOSHardwareProfile,
  showLunaToast,
  turnOffWebOSScreen,
  turnOnWebOSScreen,
  cycleWebosAudioOutput,
};

var webosPlatform = {
  id: id,
  label: label,
  capabilities: capabilities,
  detect: detect,
  getWebOSVersion: getWebOSVersion,
  detectWebosPlatform: typeof detectWebosPlatform === "function" ? detectWebosPlatform : null,
  isWebOS25: isWebOS25,
  isLegacyWebOS: isLegacyWebOS,
  isWebOSSimulator: isWebOSSimulator,
  extractLaunchParams: extractLaunchParams,
  hasLaunchTarget: hasLaunchTarget,
  handleWebOSLaunch: handleWebOSLaunch,
  getWebOSHardwareProfile: getWebOSHardwareProfile,
  showLunaToast: showLunaToast,
  turnOffWebOSScreen: typeof turnOffWebOSScreen === "function" ? turnOffWebOSScreen : null,
  turnOnWebOSScreen: typeof turnOnWebOSScreen === "function" ? turnOnWebOSScreen : null,
  cycleWebosAudioOutput: typeof cycleWebosAudioOutput === "function" ? cycleWebosAudioOutput : null,
  wakeWebOSService: wakeWebOSService,
  keepAliveWebOSService: keepAliveWebOSService,
  init: init,
  destroy: destroy,
  destroyWebOSPlatform: destroyWebOSPlatform,
};

export default webosPlatform;
