// LG webOS platform module.
// Consolidates webOS detection, version helpers, launch helpers, and webOS-only feature init.
import {
  isWebOS,
  getWebOSVersion,
  extractLaunchParams,
  hasLaunchTarget,
  handleWebOSLaunch,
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
} from "./lunaBridge.js";

var initialized = false;

export var id = "webos";
export var label = "LG webOS";

export var capabilities = {
  hasLocalProxy: false,
  hasControlServer: false,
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

export function init() {
  if (initialized) return false;
  initialized = true;
  initWebOSRelaunch();
  initWebOSCastBlock();
  initWebOSScreensaverFix();
  initWebOSMagicRemote();
  initWebOSLunaBridge();
  return true;
}

export function destroyWebOSPlatform() {
  if (!initialized) return false;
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
  isWebOSSimulator,
  extractLaunchParams,
  hasLaunchTarget,
  handleWebOSLaunch,
  getWebOSHardwareProfile,
  showLunaToast,
};

var webosPlatform = {
  id: id,
  label: label,
  capabilities: capabilities,
  detect: detect,
  getWebOSVersion: getWebOSVersion,
  isWebOS25: isWebOS25,
  isLegacyWebOS: isLegacyWebOS,
  isWebOSSimulator: isWebOSSimulator,
  extractLaunchParams: extractLaunchParams,
  hasLaunchTarget: hasLaunchTarget,
  handleWebOSLaunch: handleWebOSLaunch,
  getWebOSHardwareProfile: getWebOSHardwareProfile,
  showLunaToast: showLunaToast,
  init: init,
  destroy: destroy,
  destroyWebOSPlatform: destroyWebOSPlatform,
};

export default webosPlatform;
