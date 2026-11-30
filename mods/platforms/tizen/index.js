// Samsung Tizen platform module.
// ES5 / Chromium 47 safe.
import {
  initTizenRemoteShortcuts,
  destroyTizenRemoteShortcuts,
} from "./remoteShortcuts.js";
import {
  initTizenPowerAndTuning,
  destroyTizenPowerAndTuning,
  getTizenHardwareProfile,
} from "./powerAndTuning.js";
import {
  initTizenSmartHubPreview,
  destroyTizenSmartHubPreview,
} from "./smartHubPreview.js";

var initialized = false;

export var id = "tizen";
export var label = "Samsung Tizen";

export var capabilities = {
  hasLocalProxy: true,
  hasControlServer: true,
  hasNativeUpdater: true,
  hasDialCasting: true,
  supportsUserAgentOverride: true,
  hasHardwareBackKey: true,
  supportsColorKeys: true,
  supportsExtendedRemoteKeys: true,
  supportsScreenWake: true,
  supportsFrameRateSwitch: false,
  supportsSystemPip: false,
  supportsMagicRemote: false,
  supportsNativeToast: false,
  supportsSmartHubPreview: true,
  supportsHomeChannel: false,
};

export function detect(win) {
  var w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  return !!(w && w.tizen);
}

export function setUserAgent(ua, win) {
  var w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  if (!w || !w.tizen || !w.tizen.websetting || typeof w.tizen.websetting.setUserAgentString !== "function") {
    return false;
  }
  try {
    w.tizen.websetting.setUserAgentString(String(ua || ""), function () {}, function () {});
    return true;
  } catch (e) {
    return false;
  }
}

export function exitApp(win) {
  var w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  if (
    !w ||
    !w.tizen ||
    !w.tizen.application ||
    typeof w.tizen.application.getCurrentApplication !== "function"
  ) {
    return false;
  }
  try {
    var app = w.tizen.application.getCurrentApplication();
    if (app && typeof app.exit === "function") {
      app.exit();
      return true;
    }
  } catch (e) {}
  return false;
}

export function init() {
  if (initialized) return false;
  initialized = true;
  initTizenRemoteShortcuts();
  initTizenPowerAndTuning();
  initTizenSmartHubPreview();
  return true;
}

export function destroy() {
  if (!initialized) return false;
  destroyTizenRemoteShortcuts();
  destroyTizenSmartHubPreview();
  destroyTizenPowerAndTuning();
  initialized = false;
  return true;
}

export { getTizenHardwareProfile };

var tizenPlatform = {
  id: id,
  label: label,
  capabilities: capabilities,
  detect: detect,
  setUserAgent: setUserAgent,
  exitApp: exitApp,
  getTizenHardwareProfile: getTizenHardwareProfile,
  init: init,
  destroy: destroy,
};

export default tizenPlatform;
