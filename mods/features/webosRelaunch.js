import { debugLogsOn } from "../shared/debugLog.js";
import { isWebOS, hasLaunchTarget, handleWebOSLaunch } from "../shared/webos.js";

// On LG webOS, relaunching the app via deep link, DIAL cast, search, or voice intent
// fires a `webOSRelaunch` event on `document` with `evt.detail` carrying the new
// launch parameters. A plain relaunch (returning from another app or pressing the app
// tile again) carries no target and should leave current playback untouched.
if (isWebOS() && typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener(
    "webOSRelaunch",
    (evt) => {
      const detail = evt && evt.detail;
      if (hasLaunchTarget(detail)) {
        if (debugLogsOn()) {
          console.log("[AxoTube:webosRelaunch] navigating to launch target", detail);
        }
        handleWebOSLaunch(detail);
      } else if (debugLogsOn()) {
        console.log("[AxoTube:webosRelaunch] plain relaunch; staying on current page");
      }
    },
    true,
  );
}
