// Android TV platform module.
import { isWebOS } from "../../shared/webos.js";
import {
  initAndroidBridge,
  destroyAndroidBridge,
  getHardwareCodecs,
} from "./bridge.js";
import {
  initAndroidMediaSession,
  destroyAndroidMediaSession,
} from "./mediaSession.js";
import {
  initAndroidHomeChannel,
  destroyAndroidHomeChannel,
} from "./homeChannel.js";

var initialized = false;

export var id = "android";
export var label = "Android TV";

export var capabilities = {
  hasLocalProxy: true,
  hasControlServer: true,
  hasNativeUpdater: true,
  hasDialCasting: true,
  supportsUserAgentOverride: false,
  hasHardwareBackKey: true,
  supportsColorKeys: false,
  supportsExtendedRemoteKeys: false,
  supportsScreenWake: false,
  supportsFrameRateSwitch: true,
  supportsSystemPip: true,
  supportsMagicRemote: false,
  supportsNativeToast: false,
  supportsSmartHubPreview: false,
  supportsHomeChannel: true,
};

export function detect(win, nav) {
  var w = win !== undefined ? win : typeof window !== "undefined" ? window : null;
  var n = nav !== undefined ? nav : typeof navigator !== "undefined" ? navigator : null;
  if (!w) return false;
  if (w.tizen || isWebOS(w, n)) return false;
  var ua = n && typeof n.userAgent === "string" ? n.userAgent : "";
  return /Android/i.test(ua) || !!(w.h5vcc && w.h5vcc.tizentube) || !!w.AndroidBridge;
}

export function init() {
  if (initialized) return false;
  initialized = true;
  initAndroidBridge();
  initAndroidMediaSession();
  initAndroidHomeChannel();
  return true;
}

export function destroy() {
  if (!initialized) return false;
  destroyAndroidHomeChannel();
  destroyAndroidMediaSession();
  destroyAndroidBridge();
  initialized = false;
  return true;
}

export { getHardwareCodecs };

var androidPlatform = {
  id: id,
  label: label,
  capabilities: capabilities,
  detect: detect,
  getHardwareCodecs: getHardwareCodecs,
  init: init,
  destroy: destroy,
};

export default androidPlatform;
