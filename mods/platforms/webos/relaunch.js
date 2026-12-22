import { debugLogsOn } from "../../shared/debugLog.js";
import { isWebOS, hasLaunchTarget, handleWebOSLaunch } from "../../shared/webos.js";

// On LG webOS, relaunching the app via deep link, DIAL cast, search, voice intent,
// or Quick-Access destination fires a `webOSRelaunch` event on `document` with
// `evt.detail` carrying the new launch parameters. A plain relaunch (returning from
// another app or pressing the app tile again) carries no target and should leave
// current playback untouched.
// Initialized explicitly by mods/platforms/webos/index.js.

var initialized = false;
var boundDocument = null;
var relaunchListener = null;

export function initWebOSRelaunch(deps) {
  if (initialized) return false;
  var d = deps && typeof deps === "object" ? deps : {};
  var win = d.window !== undefined ? d.window : typeof window !== "undefined" ? window : null;
  var doc = d.document !== undefined ? d.document : typeof document !== "undefined" ? document : null;
  var checkWebOS = typeof d.isWebOS === "function" ? d.isWebOS : isWebOS;
  var hasTarget = typeof d.hasLaunchTarget === "function" ? d.hasLaunchTarget : hasLaunchTarget;
  var handleLaunch = typeof d.handleWebOSLaunch === "function" ? d.handleWebOSLaunch : handleWebOSLaunch;

  if (!checkWebOS(win) || !doc || typeof doc.addEventListener !== "function") {
    return false;
  }
  initialized = true;
  boundDocument = doc;
  relaunchListener = function onWebOSRelaunch(evt) {
    var detail = evt && evt.detail;
    if (hasTarget(detail)) {
      if (debugLogsOn("navigation")) {
        console.log("[AxoTube:webosRelaunch] navigating to launch target", detail);
      }
      handleLaunch(detail, win);
    } else if (debugLogsOn("navigation")) {
      console.log("[AxoTube:webosRelaunch] plain relaunch; staying on current page");
    }
  };
  boundDocument.addEventListener("webOSRelaunch", relaunchListener, true);
  return true;
}

export function destroyWebOSRelaunch() {
  if (!initialized && !relaunchListener) return false;
  if (boundDocument && relaunchListener && typeof boundDocument.removeEventListener === "function") {
    try {
      boundDocument.removeEventListener("webOSRelaunch", relaunchListener, true);
    } catch (e) {}
  }
  boundDocument = null;
  relaunchListener = null;
  initialized = false;
  return true;
}

export var destroy = destroyWebOSRelaunch;
