/**
 * Full QWERTY On-Screen Keyboard & Physical/System Keyboard Support for YouTube TV Search.
 *
 * - Provides a D-pad navigable QWERTY overlay on YouTube TV's Search screen when
 *   `enableQwertyKeyboard` is true (default false).
 * - Supports physical / Bluetooth / CEC keyboards on the Search screen when
 *   `enableSystemKeyboard` is true (default true), without hijacking keys in
 *   settings/modals or outside Search.
 *
 * Strictly ES5 / Chromium 47+ safe.
 */
import { configRead, configChangeEmitter } from "../config.js";
import { subscribeRoute } from "../shared/eventBus.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { setStyle, removeStyle } from "../shared/styleManager.js";
import { tryDispatchNativeCommand } from "../shared/nativeCommand.js";

export var QWERTY_OVERLAY_ID = "axo-qwerty-keyboard";
export var QWERTY_STYLE_ID = "axo-qwerty-keyboard-style";

var KEY_BACKSPACE = 8;
var KEY_ENTER = 13;
var KEY_ESCAPE = 27;
var KEY_LEFT = 37;
var KEY_UP = 38;
var KEY_RIGHT = 39;
var KEY_DOWN = 40;
var KEY_BACK_TIZEN = 10009;
var KEY_BACK_WEBOS = 461;

export var QWERTY_LAYOUTS = {
  upper: [
    ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
    ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"],
    ["A", "S", "D", "F", "G", "H", "J", "K", "L"],
    ["Shift", "Z", "X", "C", "V", "B", "N", "M", "Backspace"],
    ["Symbols", "Space", "Clear", "Search", "Close"],
  ],
  lower: [
    ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
    ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p"],
    ["a", "s", "d", "f", "g", "h", "j", "k", "l"],
    ["Shift", "z", "x", "c", "v", "b", "n", "m", "Backspace"],
    ["Symbols", "Space", "Clear", "Search", "Close"],
  ],
  symbols: [
    ["!", "@", "#", "$", "%", "^", "&", "*", "(", ")"],
    ["-", "_", "=", "+", "[", "]", ";", ":", "'", "\""],
    [",", ".", "/", "?", "~", "`", "\\", "|", "<"],
    ["ABC", ">", "{", "}", "€", "£", "¥", "•", "Backspace"],
    ["ABC", "Space", "Clear", "Search", "Close"],
  ],
};

var initialized = false;
var state = null;
var unsubKey = null;
var unsubRoute = null;
var configListener = null;
var fallbackKeyHandler = null;
var fallbackKeyTarget = null;

function getWin(winOverride) {
  return winOverride !== undefined ? winOverride : (typeof window !== "undefined" ? window : null);
}

function getDoc(docOverride) {
  return docOverride !== undefined ? docOverride : (typeof document !== "undefined" ? document : null);
}

function readBoolConfig(key, defaultVal, readFn) {
  var reader = typeof readFn === "function" ? readFn : configRead;
  try {
    var val = reader(key);
    if (val === undefined || val === null) return defaultVal;
    return !!val;
  } catch (e) {
    return defaultVal;
  }
}

export function getLayoutRows(mode) {
  if (mode === "lower") return QWERTY_LAYOUTS.lower;
  if (mode === "symbols") return QWERTY_LAYOUTS.symbols;
  return QWERTY_LAYOUTS.upper;
}

export function createQwertyState(initialText) {
  return {
    text: typeof initialText === "string" ? initialText : "",
    row: 1,
    col: 0,
    mode: "lower",
    visible: false,
  };
}

export function moveQwertyFocus(st, direction) {
  if (!st) return st;
  var rows = getLayoutRows(st.mode);
  var rowCount = rows.length;
  var row = st.row;
  var col = st.col;

  if (row < 0 || row >= rowCount) row = 0;
  var curRowLen = rows[row].length;
  if (col < 0 || col >= curRowLen) col = 0;

  if (direction === "left") {
    col = (col - 1 + curRowLen) % curRowLen;
  } else if (direction === "right") {
    col = (col + 1) % curRowLen;
  } else if (direction === "up") {
    var prevRow = (row - 1 + rowCount) % rowCount;
    var prevLen = rows[prevRow].length;
    col = Math.min(prevLen - 1, Math.round((col / Math.max(1, curRowLen - 1)) * (prevLen - 1)));
    row = prevRow;
  } else if (direction === "down") {
    var nextRow = (row + 1) % rowCount;
    var nextLen = rows[nextRow].length;
    col = Math.min(nextLen - 1, Math.round((col / Math.max(1, curRowLen - 1)) * (nextLen - 1)));
    row = nextRow;
  }

  st.row = row;
  st.col = col;
  return st;
}

export function getFocusedKey(st) {
  if (!st) return null;
  var rows = getLayoutRows(st.mode);
  var r = rows[st.row] || rows[0];
  return r[st.col] !== undefined ? r[st.col] : r[0];
}

export function activateQwertyKey(st) {
  if (!st) return { action: "none", text: "" };
  var key = getFocusedKey(st);
  if (key === null || key === undefined) return { action: "none", text: st.text };

  if (key === "Space") {
    st.text += " ";
    return { action: "type", key: " ", text: st.text };
  }
  if (key === "Backspace") {
    st.text = st.text.length > 0 ? st.text.slice(0, -1) : "";
    return { action: "backspace", text: st.text };
  }
  if (key === "Clear") {
    st.text = "";
    return { action: "clear", text: st.text };
  }
  if (key === "Shift") {
    st.mode = st.mode === "upper" ? "lower" : "upper";
    return { action: "mode", mode: st.mode, text: st.text };
  }
  if (key === "Symbols") {
    st.mode = "symbols";
    var symRows = getLayoutRows(st.mode);
    if (st.col >= symRows[st.row].length) st.col = symRows[st.row].length - 1;
    return { action: "mode", mode: st.mode, text: st.text };
  }
  if (key === "ABC") {
    st.mode = "lower";
    var abcRows = getLayoutRows(st.mode);
    if (st.col >= abcRows[st.row].length) st.col = abcRows[st.row].length - 1;
    return { action: "mode", mode: st.mode, text: st.text };
  }
  if (key === "Search") {
    return { action: "submit", text: st.text };
  }
  if (key === "Close") {
    st.visible = false;
    return { action: "close", text: st.text };
  }

  st.text += key;
  return { action: "type", key: key, text: st.text };
}

export function isSearchScreenActive(winOverride, docOverride) {
  var win = getWin(winOverride);
  var doc = getDoc(docOverride);
  if (win && win.location && typeof win.location.hash === "string") {
    var hash = win.location.hash.toLowerCase();
    if (hash.indexOf("#/watch") === 0 || hash.indexOf("#watch") === 0) {
      return false;
    }
    if (hash.indexOf("#/search") === 0 || hash.indexOf("#search") === 0) {
      return true;
    }
  }
  if (doc) {
    if (typeof doc.getElementsByTagName === "function") {
      var searchTags = ["ytlr-search-container", "ytlr-keyboard", "ytlr-search-keyboard", "ytlr-search-text-box"];
      for (var st = 0; st < searchTags.length; st++) {
        var foundList = null;
        try { foundList = doc.getElementsByTagName(searchTags[st]); } catch (e) {}
        if (!foundList || !foundList.length) continue;
        for (var si = 0; si < foundList.length; si++) {
          var sEl = foundList[si];
          if (!sEl) continue;
          if (sEl.style && (sEl.style.display === "none" || sEl.style.visibility === "hidden")) continue;
          if (typeof sEl.getAttribute === "function" && sEl.getAttribute("aria-hidden") === "true") continue;
          return true;
        }
      }
      return false;
    }
    if (typeof doc.querySelector === "function") {
      var searchEl = doc.querySelector("ytlr-search-container, ytlr-keyboard, ytlr-search-keyboard, ytlr-search-text-box");
      if (searchEl) {
        if (searchEl.style && (searchEl.style.display === "none" || searchEl.style.visibility === "hidden")) {
          return false;
        }
        if (typeof searchEl.getAttribute === "function" && searchEl.getAttribute("aria-hidden") === "true") {
          return false;
        }
        return true;
      }
    }
  }
  return false;
}

function isInsideModalOrSettings(el) {
  var cur = el;
  while (cur) {
    var id = typeof cur.id === "string" ? cur.id : "";
    var cls = typeof cur.className === "string" ? cur.className : "";
    var isModalAttr =
      typeof cur.getAttribute === "function" && cur.getAttribute("data-axotube-modal") === "true";
    if (
      isModalAttr ||
      id === "axo-settings-root" ||
      id.indexOf("axo-modal") !== -1 ||
      cls.indexOf("axo-modal") !== -1 ||
      cls.indexOf("axo-settings") !== -1
    ) {
      return true;
    }
    cur = cur.parentNode || null;
  }
  return false;
}

export function shouldIgnoreKeyboardEvent(event, docOverride, winOverride) {
  if (!isSearchScreenActive(winOverride, docOverride)) return true;
  if (event && (event.ctrlKey || event.altKey || event.metaKey)) return true;

  var doc = getDoc(docOverride);
  if (doc) {
    if (typeof doc.querySelector === "function") {
      var hasModalNodes =
        typeof doc.getElementById !== "function" ||
        !!doc.getElementById("axo-settings-root") ||
        (typeof doc.getElementsByClassName === "function" && doc.getElementsByClassName("axo-modal").length > 0);
      var modal = hasModalNodes
        ? doc.querySelector('#axo-settings-root, .axo-modal, [data-axotube-modal="true"]')
        : doc.querySelector('[data-axotube-modal="true"]');
      if (modal && (!modal.style || modal.style.display !== "none")) {
        return true;
      }
      var hasOverlayStage =
        typeof doc.getElementsByTagName !== "function" ||
        doc.getElementsByTagName("yt-unified-overlay-stage").length > 0;
      if (hasOverlayStage) {
        var activeOverlay = doc.querySelector(
          "yt-unified-overlay-stage ytlr-overlay-panel-renderer, yt-unified-overlay-stage ytlr-overlay-section-renderer, yt-unified-overlay-stage ytlr-dialog-layout-renderer, yt-unified-overlay-stage ytlr-dialog-renderer"
        );
        if (activeOverlay && (!activeOverlay.style || activeOverlay.style.display !== "none")) {
          return true;
        }
      }
    }
    if (event && event.target && isInsideModalOrSettings(event.target)) {
      return true;
    }
    var active = doc.activeElement;
    if (active && isInsideModalOrSettings(active)) {
      return true;
    }
    if (active && active.tagName) {
      var tag = String(active.tagName).toUpperCase();
      if ((tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") && isInsideModalOrSettings(active)) {
        return true;
      }
    }
  }
  return false;
}

function dispatchDomEvent(el, type) {
  if (!el || typeof el.dispatchEvent !== "function") return;
  try {
    var ev;
    if (typeof Event === "function") {
      ev = new Event(type, { bubbles: true, cancelable: true });
    } else if (typeof document !== "undefined" && typeof document.createEvent === "function") {
      ev = document.createEvent("Event");
      ev.initEvent(type, true, true);
    }
    if (ev) el.dispatchEvent(ev);
  } catch (e) {}
}

export function findSearchInputElement(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc || typeof doc.querySelector !== "function") return null;
  return (
    doc.querySelector('ytlr-search-text-box input[type="text"]') ||
    doc.querySelector('ytlr-search-container input[type="text"]') ||
    doc.querySelector('input[type="text"]') ||
    doc.querySelector('input[type="search"]') ||
    doc.querySelector("ytlr-search-text-box yt-formatted-string") ||
    doc.querySelector("ytlr-search-text-box") ||
    null
  );
}

export function syncSearchInput(queryText, docOverride, winOverride, options) {
  var opts = options || {};
  var text = typeof queryText === "string" ? queryText : "";
  var doc = getDoc(docOverride);
  var win = getWin(winOverride);
  var input = findSearchInputElement(doc);

  if (input) {
    var tag = input.tagName ? String(input.tagName).toUpperCase() : "";
    if (tag === "INPUT" || tag === "TEXTAREA") {
      input.value = text;
      dispatchDomEvent(input, "input");
      dispatchDomEvent(input, "change");
    } else {
      input.textContent = text;
      dispatchDomEvent(input, "input");
      dispatchDomEvent(input, "change");
    }
  }

  if (opts.submit) {
    var dispatched = false;
    if (typeof tryDispatchNativeCommand === "function") {
      try {
        dispatched = !!tryDispatchNativeCommand({
          searchEndpoint: {
            query: text,
          },
        });
      } catch (e) {
        dispatched = false;
      }
    }
    if (!dispatched && win && win.location && typeof win.location.hash === "string") {
      win.location.hash = "#/search?q=" + encodeURIComponent(text);
    }
  }
  return input;
}

var QWERTY_CSS = [
  "#axo-qwerty-keyboard {",
  "  position: fixed;",
  "  left: 5%;",
  "  right: 5%;",
  "  bottom: 24px;",
  "  z-index: 9995;",
  "  background-color: rgba(18, 18, 22, 0.96);",
  "  border: 1px solid rgba(255, 255, 255, 0.16);",
  "  border-radius: 12px;",
  "  padding: 16px 20px;",
  "  color: #ffffff;",
  "  font-family: Roboto, Arial, sans-serif;",
  "}",
  ".axo-qwerty-preview {",
  "  font-size: 22px;",
  "  line-height: 30px;",
  "  min-height: 32px;",
  "  padding: 6px 12px;",
  "  margin-bottom: 12px;",
  "  background-color: rgba(255, 255, 255, 0.08);",
  "  border-radius: 6px;",
  "  color: #f1f1f1;",
  "}",
  ".axo-qwerty-row {",
  "  display: block;",
  "  text-align: center;",
  "  margin-bottom: 8px;",
  "  white-space: nowrap;",
  "}",
  ".axo-qwerty-row:last-child {",
  "  margin-bottom: 0;",
  "}",
  ".axo-qwerty-key {",
  "  display: inline-block;",
  "  min-width: 52px;",
  "  height: 46px;",
  "  line-height: 46px;",
  "  padding: 0 12px;",
  "  margin-right: 6px;",
  "  background-color: rgba(255, 255, 255, 0.1);",
  "  border: 2px solid transparent;",
  "  border-radius: 6px;",
  "  color: #ffffff;",
  "  font-size: 18px;",
  "  font-weight: 500;",
  "  text-align: center;",
  "  vertical-align: middle;",
  "}",
  ".axo-qwerty-key:last-child {",
  "  margin-right: 0;",
  "}",
  ".axo-qwerty-key-wide {",
  "  min-width: 110px;",
  "}",
  ".axo-qwerty-key-space {",
  "  min-width: 220px;",
  "}",
  ".axo-qwerty-key-focused {",
  "  background-color: #ffffff;",
  "  color: #0f0f0f;",
  "  border-color: #3ea6ff;",
  "}",
].join("\n");

function keyLabel(key, mode) {
  if (key === "Symbols") return "123";
  if (key === "Shift") return mode === "upper" ? "SHIFT" : "Shift";
  if (key === "Backspace") return "Bksp";
  return key;
}

export function renderQwertyOverlay(st, docOverride) {
  var doc = getDoc(docOverride);
  if (!doc || !doc.body || typeof doc.createElement !== "function") return null;

  if (!st || !st.visible) {
    unmountQwertyOverlay(doc);
    return null;
  }

  setStyle(QWERTY_STYLE_ID, QWERTY_CSS, doc);

  var root = typeof doc.getElementById === "function" ? doc.getElementById(QWERTY_OVERLAY_ID) : null;
  if (!root) {
    root = doc.createElement("div");
    root.id = QWERTY_OVERLAY_ID;
    root.className = "axo-qwerty-overlay";
    if (typeof root.setAttribute === "function") {
      root.setAttribute("role", "dialog");
      root.setAttribute("aria-label", "QWERTY Keyboard");
    }
    doc.body.appendChild(root);
  }

  while (root.firstChild) {
    root.removeChild(root.firstChild);
  }

  var preview = doc.createElement("div");
  preview.className = "axo-qwerty-preview";
  preview.textContent = st.text || "Type to search...";
  root.appendChild(preview);

  var rows = getLayoutRows(st.mode);
  for (var r = 0; r < rows.length; r++) {
    var rowEl = doc.createElement("div");
    rowEl.className = "axo-qwerty-row";
    var keys = rows[r];
    for (var c = 0; c < keys.length; c++) {
      var k = keys[c];
      var btn = doc.createElement("span");
      var cls = "axo-qwerty-key";
      if (k === "Space") cls += " axo-qwerty-key-space";
      else if (k.length > 1) cls += " axo-qwerty-key-wide";
      if (r === st.row && c === st.col) cls += " axo-qwerty-key-focused";
      btn.className = cls;
      btn.textContent = keyLabel(k, st.mode);
      if (typeof btn.setAttribute === "function") {
        btn.setAttribute("data-key", k);
        btn.setAttribute("data-row", String(r));
        btn.setAttribute("data-col", String(c));
      }
      rowEl.appendChild(btn);
    }
    root.appendChild(rowEl);
  }

  return root;
}

export function unmountQwertyOverlay(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc) return false;
  removeStyle(QWERTY_STYLE_ID, doc);
  if (typeof doc.getElementById !== "function") return false;
  var existing = doc.getElementById(QWERTY_OVERLAY_ID);
  if (existing && existing.parentNode && typeof existing.parentNode.removeChild === "function") {
    existing.parentNode.removeChild(existing);
    return true;
  }
  return false;
}

function isPrintableSystemKey(event) {
  if (!event) return false;
  if (typeof event.key === "string" && event.key.length === 1) {
    return /^[a-zA-Z0-9 .,_\-!?@#&+/'":;()[\]]$|^ $/.test(event.key);
  }
  return false;
}

export function handleSearchKeyDown(event, deps) {
  var d = deps || {};
  var doc = getDoc(d.document);
  var win = getWin(d.window);
  var readCfg = d.configRead;
  var st = d.state || state;
  if (!st) {
    st = createQwertyState("");
    if (!d.state) state = st;
  }

  if (shouldIgnoreKeyboardEvent(event, doc, win)) {
    return { handled: false, reason: "ignored" };
  }

  var qwertyEnabled = readBoolConfig("enableQwertyKeyboard", false, readCfg);
  var sysEnabled = readBoolConfig("enableSystemKeyboard", true, readCfg);
  var code = event ? (event.keyCode || event.which || 0) : 0;
  var keyName = event && typeof event.key === "string" ? event.key : "";

  // 1. Handle D-pad navigation inside active QWERTY overlay
  if (qwertyEnabled && st.visible) {
    var dir = null;
    if (code === KEY_LEFT || keyName === "ArrowLeft") dir = "left";
    else if (code === KEY_RIGHT || keyName === "ArrowRight") dir = "right";
    else if (code === KEY_UP || keyName === "ArrowUp") dir = "up";
    else if (code === KEY_DOWN || keyName === "ArrowDown") dir = "down";

    if (dir) {
      moveQwertyFocus(st, dir);
      renderQwertyOverlay(st, doc);
      consumeEvent(event);
      return { handled: true, action: "navigate", direction: dir, focused: getFocusedKey(st) };
    }

    if (code === KEY_ENTER || keyName === "Enter") {
      var res = activateQwertyKey(st);
      if (res.action === "close") {
        unmountQwertyOverlay(doc);
      } else if (res.action === "submit") {
        syncSearchInput(st.text, doc, win, { submit: true });
        st.visible = false;
        unmountQwertyOverlay(doc);
      } else {
        syncSearchInput(st.text, doc, win, { submit: false });
        renderQwertyOverlay(st, doc);
      }
      consumeEvent(event);
      return { handled: true, action: res.action, text: st.text };
    }

    if (code === KEY_ESCAPE || code === KEY_BACK_TIZEN || code === KEY_BACK_WEBOS || keyName === "Escape") {
      st.visible = false;
      unmountQwertyOverlay(doc);
      consumeEvent(event);
      return { handled: true, action: "close", text: st.text };
    }
  }

  // 2. System / Physical / Bluetooth / CEC keyboard input on Search screen
  if (sysEnabled) {
    if (isPrintableSystemKey(event)) {
      st.text += event.key;
      syncSearchInput(st.text, doc, win, { submit: false });
      if (qwertyEnabled && st.visible) renderQwertyOverlay(st, doc);
      consumeEvent(event);
      return { handled: true, action: "system_type", key: event.key, text: st.text };
    }
    if (code === KEY_BACKSPACE || keyName === "Backspace") {
      st.text = st.text.length > 0 ? st.text.slice(0, -1) : "";
      syncSearchInput(st.text, doc, win, { submit: false });
      if (qwertyEnabled && st.visible) renderQwertyOverlay(st, doc);
      consumeEvent(event);
      return { handled: true, action: "system_backspace", text: st.text };
    }
    if ((code === KEY_ENTER || keyName === "Enter") && !st.visible && st.text.length > 0) {
      syncSearchInput(st.text, doc, win, { submit: true });
      consumeEvent(event);
      return { handled: true, action: "system_submit", text: st.text };
    }
  }

  return { handled: false, reason: "unhandled" };
}

function consumeEvent(event) {
  if (!event) return;
  if (typeof event.preventDefault === "function") event.preventDefault();
  if (typeof event.stopPropagation === "function") event.stopPropagation();
  if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
}

export function syncQwertyVisibility(docOverride, winOverride, readCfg) {
  var doc = getDoc(docOverride);
  var win = getWin(winOverride);
  if (!state) state = createQwertyState("");

  var onSearch = isSearchScreenActive(win, doc);
  if (!onSearch) {
    state.text = "";
  }
  var qwertyEnabled = readBoolConfig("enableQwertyKeyboard", false, readCfg);
  if (qwertyEnabled && onSearch) {
    state.visible = true;
    renderQwertyOverlay(state, doc);
    return true;
  }
  state.visible = false;
  unmountQwertyOverlay(doc);
  return false;
}

export function getQwertyState() {
  if (!state) state = createQwertyState("");
  return state;
}

export function initQwertyKeyboard() {
  if (initialized) return;
  initialized = true;
  state = createQwertyState("");

  var onKey = function (event) {
    if (!event || event.type !== "keydown") return false;
    var res = handleSearchKeyDown(event);
    return res && res.handled ? { handled: true, swallowKeyUp: true } : false;
  };

  if (typeof registerKeyHandler === "function") {
    try {
      unsubKey = registerKeyHandler({
        id: "qwertyKeyboard",
        priority: KEY_PRIORITIES && KEY_PRIORITIES.OVERLAY_UI ? KEY_PRIORITIES.OVERLAY_UI : 30,
        events: ["keydown"],
        allowInTextInput: true,
        handler: onKey,
      });
    } catch (e) {}
  }

  if (!unsubKey) {
    var win = getWin();
    if (win && typeof win.addEventListener === "function") {
      fallbackKeyHandler = onKey;
      fallbackKeyTarget = win;
      win.addEventListener("keydown", fallbackKeyHandler, true);
    }
  }

  if (typeof subscribeRoute === "function") {
    unsubRoute = subscribeRoute(function () {
      syncQwertyVisibility();
    });
  }

  if (configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    configListener = function (event) {
      var key = event && event.detail ? event.detail.key : "";
      if (key === "enableQwertyKeyboard" || key === "enableSystemKeyboard") {
        syncQwertyVisibility();
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }

  syncQwertyVisibility();
}

export function destroyQwertyKeyboard() {
  initialized = false;
  if (typeof unsubKey === "function") {
    try {
      unsubKey();
    } catch (e) {}
    unsubKey = null;
  }
  if (fallbackKeyHandler && fallbackKeyTarget && typeof fallbackKeyTarget.removeEventListener === "function") {
    fallbackKeyTarget.removeEventListener("keydown", fallbackKeyHandler, true);
    fallbackKeyHandler = null;
    fallbackKeyTarget = null;
  }
  if (typeof unsubRoute === "function") {
    try {
      unsubRoute();
    } catch (e) {}
    unsubRoute = null;
  }
  if (configListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }
  unmountQwertyOverlay();
  state = null;
}

export var init = initQwertyKeyboard;
export var destroy = destroyQwertyKeyboard;
