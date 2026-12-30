// Custom action handlers and extensible action registry for TV settings.
import configSchema from "../../../config-schema.json";
import { t } from "../../translations/t.js";
import { configRead } from "../../config.js";
import { writeClientSetting } from "../../shared/clientSettings.js";
import { setLaunchMode } from "../../shared/serviceStatus.js";
import { showToast } from "../ytUI.js";
import { cycleSleepTimer } from "../../chunks/audioModeLazy.js";
import {
  DIAGNOSTICS_URL,
  SEGMENT_NEXT_MODE,
  manifestRange,
  manifestSectionKeys,
  segmentMode,
  writeSegmentMode,
} from "./treeBuilder.js";
import { pressSidebarOrderRow } from "./sidebarOrder.js";

// Custom action registry for extensible TV settings actions
const ACTION_REGISTRY = {};

export function registerSettingsAction(actionName, handler) {
  if (typeof actionName === "string" && typeof handler === "function") {
    ACTION_REGISTRY[actionName] = handler;
  }
}

function getSchemaDefaults() {
  return typeof configSchema !== "undefined" && configSchema && configSchema.defaults
    ? configSchema.defaults
    : {};
}

function writeDefaultValue(key, defaults) {
  if (!Object.prototype.hasOwnProperty.call(defaults, key)) return;
  const defVal = defaults[key];
  if (Array.isArray(defVal)) {
    writeClientSetting(key, "rawValue", defVal.slice());
  } else if (typeof defVal === "boolean") {
    writeClientSetting(key, "boolValue", defVal);
  } else if (typeof defVal === "number") {
    writeClientSetting(key, "intValue", defVal);
  } else {
    writeClientSetting(key, "stringValue", defVal);
  }
}

export function createSettingsActionHandler(getNodes, showPanel, rebuildTree) {
  function applyAndRefresh(write, panelId, index, shouldRebuild) {
    write();
    if (shouldRebuild && typeof rebuildTree === "function") rebuildTree();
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
      case "SETTINGS_REFRESH":
        if (typeof rebuildTree === "function") rebuildTree();
        if (p.panel) showPanel(p.panel, true, p.index);
        return;
      case "AXO_CYCLE_SLEEP_TIMER": {
        const finish = () => {
          if (typeof rebuildTree === "function") rebuildTree();
          if (p.panel) showPanel(p.panel, true, p.index);
        };
        const audioChunk =
          typeof window !== "undefined" && window.__AXOTUBE_CHUNKS__
            ? window.__AXOTUBE_CHUNKS__["audio-mode"]
            : null;
        const runner =
          typeof cycleSleepTimer === "function"
            ? cycleSleepTimer
            : audioChunk && typeof audioChunk.cycleSleepTimer === "function"
              ? audioChunk.cycleSleepTimer
              : null;
        const res = runner ? runner() : null;
        if (res && typeof res.then === "function") {
          res.then(finish, finish);
        } else {
          finish();
        }
        return;
      }
      case "SETTINGS_RESET_SECTION": {
        const defaults = getSchemaDefaults();
        const keys = p.section ? manifestSectionKeys(p.section) : [];
        for (let i = 0; i < keys.length; i++) {
          writeDefaultValue(keys[i], defaults);
        }
        showToast(t("app.name"), t("settings.reset.sectionDone"));
        if (typeof rebuildTree === "function") rebuildTree();
        if (p.panel) showPanel(p.panel, true, 0);
        return;
      }
      case "SETTINGS_RESET_ALL": {
        const defaults = getSchemaDefaults();
        const keys = Object.keys(defaults);
        for (let i = 0; i < keys.length; i++) {
          writeDefaultValue(keys[i], defaults);
        }
        showToast(t("app.name"), t("settings.reset.allDone"));
        if (typeof rebuildTree === "function") rebuildTree();
        showPanel("root", true, 0);
        return;
      }
      case "SETTINGS_OPEN_DIAGNOSTICS":
        // A plain page navigation: Back (10009) returns to YouTube.
        location.href = DIAGNOSTICS_URL;
        return;
      case "SETTINGS_LAUNCH":
        setLaunchMode(typeof p.mode === "string" ? p.mode : p.debugger, (ok) => {
          showToast(
            t("app.name"),
            ok ? t("settings.advanced.launch.saved") : t("settings.advanced.launch.failed"),
          );
          showPanel(p.panel, true, p.index);
        });
        return;
      case "SETTINGS_TOGGLE":
        applyAndRefresh(() => writeClientSetting(p.key, "boolValue", !configRead(p.key)), p.panel, p.index, true);
        return;
      case "SETTINGS_TOGGLE_MODE": {
        const nextMode = configRead("settingsMode") === "simple" ? "advanced" : "simple";
        writeClientSetting("settingsMode", "stringValue", nextMode);
        if (typeof rebuildTree === "function") rebuildTree();
        showPanel(p.panel || "root", true, 0);
        return;
      }
      case "SETTINGS_SET":
        applyAndRefresh(() => writeClientSetting(p.key, p.valName, p.value), p.panel, p.index, true);
        return;
      case "SETTINGS_SORT_SIDEBAR":
        applyAndRefresh(() => pressSidebarOrderRow(p), p.panel, p.index, false);
        return;
      case "SETTINGS_SEGMENT":
        applyAndRefresh(() => writeSegmentMode(p.category, SEGMENT_NEXT_MODE[segmentMode(p.category)]), p.panel, p.index, false);
        return;
      case "SETTINGS_STEP": {
        const range = manifestRange(p.key);
        const current = Number(configRead(p.key)) || 0;
        let next = current + p.step;
        if (range) next = Math.min(range[1], Math.max(range[0], next));
        const focusIndex = typeof p.index === "number" ? p.index : 1;
        applyAndRefresh(() => writeClientSetting(p.key, "intValue", next), p.panel, focusIndex, false);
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
