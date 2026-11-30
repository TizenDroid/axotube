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

export function detect(win, nav) {
  var w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  var n = nav !== undefined ? nav : typeof navigator !== "undefined" ? navigator : null;
  if (w && (w.tizen || w.webapis)) return true;
  var ua = n && typeof n.userAgent === "string" ? n.userAgent : "";
  if (/Tizen/i.test(ua)) return true;
  // On Samsung Tizen TVs running AxoTubeStandalone in proxy mode (http://localhost:8081/tv),
  // window.tizen is only exposed on file:// (index.html), not on the HTTP localhost:8081 origin,
  // and userAgentSpoofing may replace "Tizen" in navigator.userAgent.
  if (w && w.location && String(w.location.port || "") === "8081") {
    if (!/Android|Web0S|webOS/i.test(ua) && !w.webOSSystem && !w.AndroidBridge) {
      return true;
    }
  }
  if (win === undefined && typeof __AXOTUBE_PLATFORM__ !== "undefined" && __AXOTUBE_PLATFORM__ === "tizen") {
    return true;
  }
  return false;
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
