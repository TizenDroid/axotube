// On-demand chunk entry: TV Settings UI (chunks/settings.js).
import modernUI, {
  handleSettingsAction,
  buildSettingsTree,
  registerSettingsAction,
} from "../ui/settings.js";
import { listSubscriptionChannels } from "../ui/settings/subscriptionChannels.js";

(function () {
  var win = typeof window !== "undefined" ? window : null;
  if (!win) return;
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  win.__AXOTUBE_CHUNKS__["settings"] = {
    modernUI: modernUI,
    handleSettingsAction: handleSettingsAction,
    buildSettingsTree: buildSettingsTree,
    registerSettingsAction: registerSettingsAction,
    listSubscriptionChannels: listSubscriptionChannels,
  };
})();
