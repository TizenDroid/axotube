// TV row, modal, stepper, and option-picker rendering helpers for native settings.
import { t } from "../../translations/t.js";
import { configRead } from "../../config.js";
import { generateQRCode } from "../qrCode.js";
import { getServiceStatus } from "../../shared/serviceStatus.js";
import { getCurrentPlayer } from "../../shared/playerLifecycle.js";
import { isWatchPageActive } from "../../shared/ytSelectors.js";
import { isPipPlaying } from "../../core/runtimeState.js";
import {
  showModal,
  buttonItem,
  overlayPanelItemListRenderer,
  overlayMessageRenderer,
  QrCodeRenderer,
} from "../ytUI.js";
import { segmentMode, secondsLabel } from "./treeBuilder.js";

export const ROOT_ID = "root";
export const MODAL_PREFIX = "axo-settings";

export function registerNodes(list, parentId, nodesMap) {
  for (let i = 0; i < list.length; i++) {
    const node = list[i];
    if (!node) continue;
    const id = `${parentId}.${i}`;
    nodesMap.set(id, node);
    if (Array.isArray(node.options)) registerNodes(node.options, id, nodesMap);
    if (node.options && Array.isArray(node.options.links)) {
      registerNodes(node.options.links, `${id}.links`, nodesMap);
    }
  }
}

export function uniqueIdFor(panelId) {
  return `${MODAL_PREFIX}:${panelId}`;
}

export function settingCommand(action, parameters) {
  return [{ customAction: { action, parameters } }];
}

function idIndex(id) {
  const dot = id.lastIndexOf(".");
  return Number(id.slice(dot + 1));
}

export function rowFor(node, id, arrayKey, panelId, visibleIndex) {
  const rowIndex = typeof visibleIndex === "number" ? visibleIndex : idIndex(id);
  if (node.text !== undefined) return overlayMessageRenderer(node.text);

  if (node.cancelPopup) {
    return buttonItem(
      { title: node.name, subtitle: node.hint },
      { icon: node.icon },
      [{ signalAction: { signal: "POPUP_BACK" } }],
    );
  }

  if (node.action) {
    const actionParams = { panel: panelId, index: rowIndex };
    if (node.actionParams) {
      for (const k in node.actionParams) {
        if (Object.prototype.hasOwnProperty.call(node.actionParams, k)) {
          actionParams[k] = node.actionParams[k];
        }
      }
    }
    return buttonItem(
      { title: node.name, subtitle: node.hint },
      { icon: node.icon },
      settingCommand(node.action, actionParams),
    );
  }

  if (node.settingsModeToggle) {
    return buttonItem(
      { title: node.name, subtitle: node.hint },
      { icon: node.icon },
      settingCommand("SETTINGS_TOGGLE_MODE", { panel: panelId, index: rowIndex }),
    );
  }

  if (node.segment !== undefined) {
    const mode = segmentMode(node.segment);
    return buttonItem(
      { title: node.name, subtitle: t(`settings.segmentModes.${mode}`) },
      { icon: node.icon },
      settingCommand("SETTINGS_SEGMENT", { category: node.segment, panel: panelId, index: rowIndex }),
    );
  }

  if (arrayKey !== undefined) {
    const on = (configRead(arrayKey) || []).indexOf(node.value) !== -1;
    return buttonItem(
      { title: node.name },
      { icon: node.icon, secondaryIcon: on ? "CHECK_BOX" : "CHECK_BOX_OUTLINE_BLANK" },
      settingCommand("SETTINGS_SET", { key: arrayKey, valName: "arrayValue", value: node.value, panel: panelId, index: rowIndex }),
    );
  }

  if (node.launchMode !== undefined || node.launchDebugger !== undefined) {
    const status = getServiceStatus();
    const targetMode = typeof node.launchMode === "string"
      ? node.launchMode
      : (node.launchDebugger ? "debugger" : "proxy");
    const chosen = status.service
      ? (typeof status.service.launchMode === "string"
        ? status.service.launchMode
        : (status.service.launchDebugger ? "debugger" : "proxy"))
      : null;
    return buttonItem(
      { title: node.name },
      { icon: node.icon, secondaryIcon: chosen === targetMode ? "RADIO_BUTTON_CHECKED" : "RADIO_BUTTON_UNCHECKED" },
      settingCommand("SETTINGS_LAUNCH", { mode: targetMode, debugger: targetMode === "debugger", panel: panelId, index: rowIndex }),
    );
  }

  if (node.key !== undefined) {
    const stored = configRead(node.key);
    const on = stored === node.value || (!!node.also && node.also.indexOf(stored) !== -1);
    return buttonItem(
      { title: node.name },
      { icon: node.icon, secondaryIcon: on ? "RADIO_BUTTON_CHECKED" : "RADIO_BUTTON_UNCHECKED" },
      settingCommand("SETTINGS_SET", { key: node.key, valName: "stringValue", value: node.value, panel: panelId, index: rowIndex }),
    );
  }

  if (node.stepper !== undefined) {
    return buttonItem(
      { title: node.name, subtitle: secondsLabel(configRead(node.value)) },
      { icon: node.icon },
      settingCommand("SETTINGS_OPEN", { id }),
    );
  }

  if (node.arrayToEdit !== undefined || (node.options && typeof node.options === "object")) {
    return buttonItem(
      { title: node.name, subtitle: node.hint },
      { icon: node.icon },
      settingCommand("SETTINGS_OPEN", { id }),
    );
  }

  if (typeof node.value === "string") {
    return buttonItem(
      { title: node.name, subtitle: node.hint },
      { icon: node.icon, secondaryIcon: configRead(node.value) ? "CHECK_BOX" : "CHECK_BOX_OUTLINE_BLANK" },
      settingCommand("SETTINGS_TOGGLE", { key: node.value, panel: panelId, index: rowIndex }),
    );
  }

  return null;
}

export function rowsFor(list, parentId, arrayKey) {
  const rows = [];
  for (let i = 0; i < list.length; i++) {
    const node = list[i];
    if (!node) continue;
    const id = `${parentId}.${i}`;
    const row = rowFor(node, id, arrayKey, parentId, rows.length);
    if (row) rows.push(row);
  }
  return rows;
}

export function infoRows(content) {
  const rows = [];
  for (const line of content) {
    if (typeof line === "string") {
      rows.push(overlayMessageRenderer(line));
    } else if (line && line.qrLink) {
      const qr = generateQRCode(line.qrLink);
      if (qr) rows.push(QrCodeRenderer(qr));
    }
  }
  return rows;
}

export function linkRows(node, id) {
  const rows = [];
  const links = (node.options && node.options.links) || [];
  for (let i = 0; i < links.length; i++) {
    if (!links[i]) continue;
    const row = rowFor(links[i], `${id}.links.${i}`, undefined, id);
    if (row) rows.push(row);
  }
  return rows;
}

export function panelFor(id, tree, nodesMap) {
  if (id === ROOT_ID || !nodesMap.has(id)) {
    return {
      header: { title: t("settings.ttSettings.title"), subtitle: t("settings.ttSettings.madeByText") },
      rows: rowsFor(tree, ROOT_ID),
    };
  }

  const node = nodesMap.get(id);

  if (node.stepper !== undefined) {
    const value = configRead(node.value);
    const step = node.stepper;
    return {
      header: { title: node.name },
      rows: [
        buttonItem({ title: `−${secondsLabel(step)}` }, null, settingCommand("SETTINGS_STEP", { key: node.value, step: -step, panel: id, index: 0 })),
        overlayMessageRenderer(secondsLabel(value)),
        buttonItem({ title: `+${secondsLabel(step)}` }, null, settingCommand("SETTINGS_STEP", { key: node.value, step, panel: id, index: 2 })),
      ],
    };
  }

  if (node.arrayToEdit !== undefined) {
    return { header: node.menuHeader || { title: node.name }, rows: rowsFor(node.options, id, node.arrayToEdit) };
  }

  if (node.options && typeof node.options === "object" && !Array.isArray(node.options)) {
    const content = typeof node.options.content === "function" ? node.options.content() : node.options.content || [];
    const hasQr = content.some((line) => line && line.qrLink);
    if (hasQr) {
      const texts = content.filter((line) => typeof line === "string");
      return {
        header: { title: node.options.title, subtitle: texts.length ? texts.join(" ") : node.options.subtitle },
        rows: infoRows(content.filter((line) => line && line.qrLink)),
      };
    }
    return { header: { title: node.options.title, subtitle: node.options.subtitle }, rows: infoRows(content).concat(linkRows(node, id)) };
  }

  return { header: node.menuHeader || { title: node.name }, rows: rowsFor(node.options || [], id) };
}

function isHiddenPreviewContainer(el) {
  if (!el) return true;
  if (el.hidden === true) return true;
  if (el.style && (el.style.display === "none" || el.style.visibility === "hidden" || el.style.opacity === "0")) {
    return true;
  }
  if (typeof el.getAttribute === "function") {
    try {
      if (el.getAttribute("aria-hidden") === "true") return true;
    } catch (e) {}
  }
  if (el.classList && typeof el.classList.contains === "function") {
    try {
      if (el.classList.contains("zylon-hidden")) return true;
    } catch (e) {}
  }
  return false;
}

function isInsideConfirmedPreview(node) {
  var cur = node;
  var depth = 0;
  while (cur && depth < 16) {
    var tag = cur.tagName ? String(cur.tagName).toUpperCase() : "";
    var id = cur.id ? String(cur.id) : "";
    var cls = typeof cur.className === "string" ? cur.className : "";
    if (
      id === "inline-preview-player" ||
      tag === "YTLR-PLAYBACK-PREVIEW" ||
      tag === "YTLR-INLINE-PREVIEW-PLAYER" ||
      tag === "YTLR-INLINE-PLAYBACK-RENDERER" ||
      tag === "YTLR-TILE-RENDERER" ||
      tag === "YTLR-LOCKUP-VIEW-MODEL" ||
      cls.indexOf("inline-preview") !== -1 ||
      cls.indexOf("hover-preview") !== -1 ||
      (typeof cur.getAttribute === "function" && cur.getAttribute("data-axo-preview") !== null)
    ) {
      return !isHiddenPreviewContainer(cur);
    }
    cur = cur.parentNode || cur.parentElement || null;
    depth += 1;
  }
  return false;
}

function findVisibleInlinePreview(doc) {
  if (!doc) return null;
  if (typeof doc.getElementsByTagName === "function") {
    var tags = ["ytlr-playback-preview", "ytlr-inline-preview-player", "ytlr-inline-playback-renderer"];
    for (var i = 0; i < tags.length; i++) {
      var list = null;
      try { list = doc.getElementsByTagName(tags[i]); } catch (e) {}
      for (var j = 0; list && j < list.length; j++) {
        if (list[j] && !isHiddenPreviewContainer(list[j])) return list[j];
      }
    }
  }
  if (typeof doc.getElementById === "function") {
    try {
      var byId = doc.getElementById("inline-preview-player");
      if (byId && !isHiddenPreviewContainer(byId)) return byId;
    } catch (e) {}
  }
  return null;
}

function pauseBackgroundInlinePreview() {
  try {
    if (typeof isPipPlaying === "function" && isPipPlaying()) return;
    var win = typeof window !== "undefined" ? window : null;
    var doc = typeof document !== "undefined" ? document : null;
    var hash = win && win.location && typeof win.location.hash === "string" ? win.location.hash : "";
    if (/#\/(?:watch|shorts)/i.test(hash)) return;
    if (doc && doc.body && doc.body.classList && typeof doc.body.classList.contains === "function") {
      if (doc.body.classList.contains("WEB_PAGE_TYPE_WATCH")) return;
    }
    if (typeof isWatchPageActive === "function" && isWatchPageActive(win, doc)) return;
    // Guard strictly on a confirmed visible inline preview so MDX/Cast or pre-hash watch playback is untouched.
    var previewContainer = findVisibleInlinePreview(doc);
    if (previewContainer && typeof getCurrentPlayer === "function") {
      var player = getCurrentPlayer();
      if (player) {
        var st = typeof player.getPlayerState === "function" ? player.getPlayerState() : null;
        if (st === 1 || st === 3) {
          if (typeof player.stopVideo === "function") player.stopVideo();
          else if (typeof player.pauseVideo === "function") player.pauseVideo();
        }
      }
    }
    if (doc && typeof doc.getElementsByTagName === "function") {
      var vids = doc.getElementsByTagName("video");
      for (var i = 0; vids && i < vids.length; i++) {
        var v = vids[i];
        if (v && v.paused === false && typeof v.pause === "function" && isInsideConfirmedPreview(v)) {
          try { v.pause(); } catch (eV) {}
        }
      }
    }
  } catch (e) {}
}

export function renderPanel(id, update, selectedIndex, tree, nodesMap) {
  if (!update || id === ROOT_ID) {
    pauseBackgroundInlinePreview();
  }
  const panel = panelFor(id, tree, nodesMap);
  showModal(
    panel.header,
    overlayPanelItemListRenderer(panel.rows, selectedIndex || 0),
    id === ROOT_ID ? MODAL_PREFIX : uniqueIdFor(id),
    update,
  );
}
