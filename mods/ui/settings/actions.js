// Custom action handlers and extensible action registry for TV settings.
import { t } from "../../translations/t.js";
import { configRead } from "../../config.js";
import { writeClientSetting } from "../../shared/clientSettings.js";
import { setLaunchMode } from "../../shared/serviceStatus.js";
import { showToast } from "../ytUI.js";
import {
  DIAGNOSTICS_URL,
  SEGMENT_NEXT_MODE,
  manifestRange,
  segmentMode,
  writeSegmentMode,
} from "./treeBuilder.js";

// Custom action registry for extensible TV settings actions
const ACTION_REGISTRY = {};

export function registerSettingsAction(actionName, handler) {
  if (typeof actionName === "string" && typeof handler === "function") {
    ACTION_REGISTRY[actionName] = handler;
  }
}

export function createSettingsActionHandler(getNodes, showPanel, rebuildTree) {
  function applyAndRefresh(write, panelId, index) {
    write();
    if (panelId) showPanel(panelId, true, index);
  }

  return function dispatchSettingsAction(action, parameters) {
    const p = parameters || {};
    const nodes = getNodes();
    switch (action) {
      case "SETTINGS_OPEN": {
        const node = nodes.get(p.id);
        showPanel(p.id, false);
        if (node && node.refresh) node.refresh(() => showPanel(p.id, true));
        return;
      }
      case "SETTINGS_OPEN_DIAGNOSTICS":
        // A plain page navigation: Back (10009) returns to YouTube.
        location.href = DIAGNOSTICS_URL;
        return;
      case "SETTINGS_LAUNCH":
        setLaunchMode(p.debugger, (ok) => {
          showToast(
            t("app.name"),
            ok ? t("settings.advanced.launch.saved") : t("settings.advanced.launch.failed"),
          );
          showPanel(p.panel, true, p.index);
        });
        return;
      case "SETTINGS_TOGGLE":
        applyAndRefresh(() => writeClientSetting(p.key, "boolValue", !configRead(p.key)), p.panel, p.index);
        return;
      case "SETTINGS_TOGGLE_MODE": {
        const nextMode = configRead("settingsMode") === "simple" ? "advanced" : "simple";
        writeClientSetting("settingsMode", "stringValue", nextMode);
        if (typeof rebuildTree === "function") rebuildTree();
        showPanel(p.panel || "root", true, 0);
        return;
      }
      case "SETTINGS_SET":
        applyAndRefresh(() => writeClientSetting(p.key, p.valName, p.value), p.panel, p.index);
        return;
      case "SETTINGS_SEGMENT":
        applyAndRefresh(() => writeSegmentMode(p.category, SEGMENT_NEXT_MODE[segmentMode(p.category)]), p.panel, p.index);
        return;
      case "SETTINGS_STEP": {
        const range = manifestRange(p.key);
        const current = Number(configRead(p.key)) || 0;
        let next = current + p.step;
        if (range) next = Math.min(range[1], Math.max(range[0], next));
        applyAndRefresh(() => writeClientSetting(p.key, "intValue", next), p.panel, 1);
        return;
      }
      default:
        if (Object.prototype.hasOwnProperty.call(ACTION_REGISTRY, action)) {
          ACTION_REGISTRY[action](p);
        }
        return;
    }
  };
}
