// Classifies resolver commands that open or close a menu or panel over the video.
//   "popup"   a menu or dropdown (settings, playback speed, ...)
//   "reading" a panel with the description or comments (or YouChat, channel)
// Toasts are not overlays: they use the popup path, but they do not block playback.
//
// DOM overlay detection is delegated to mods/shared/ytSelectors.js.
import { hasOpenOverlayInDom } from "../shared/ytSelectors.js";

const AXO_OPEN_ACTIONS = ["AXO_SETTINGS_SHOW", "AXO_SPEED_SETTINGS_SHOW", "SETTINGS_OPEN"];

export function classifyOverlayCommand(cmd) {
  if (!cmd || typeof cmd !== "object") return null;
  const popup = cmd.openPopupAction;
  if (popup) return popup.popupType === "TOAST" ? null : "popup";
  const panel = cmd.showEngagementPanelEndpoint;
  if (panel) return panel.customAction ? null : "reading";
  if (cmd.customAction && AXO_OPEN_ACTIONS.indexOf(cmd.customAction.action) !== -1) return "popup";
  if (
    cmd.signalAction &&
    cmd.signalAction.customAction &&
    AXO_OPEN_ACTIONS.indexOf(cmd.signalAction.customAction.action) !== -1
  ) {
    return "popup";
  }
  if (cmd.commandExecutorCommand && Array.isArray(cmd.commandExecutorCommand.commands)) {
    const list = cmd.commandExecutorCommand.commands;
    for (let i = 0; i < list.length; i++) {
      const kind = classifyOverlayCommand(list[i]);
      if (kind) return kind;
    }
  }
  return null;
}

export function isOverlayOpenCommand(cmd) {
  return classifyOverlayCommand(cmd) !== null;
}

export function isOverlayCloseCommand(cmd) {
  if (!cmd || typeof cmd !== "object") return false;
  if (cmd.signalAction && cmd.signalAction.signal === "POPUP_BACK") return true;
  if (cmd.hideEngagementPanelEndpoint) return true;
  if (cmd.closePopupAction) return true;
  if (cmd.commandExecutorCommand && Array.isArray(cmd.commandExecutorCommand.commands)) {
    const list = cmd.commandExecutorCommand.commands;
    for (let i = 0; i < list.length; i++) {
      if (isOverlayCloseCommand(list[i])) return true;
    }
  }
  return false;
}

export { hasOpenOverlayInDom };
