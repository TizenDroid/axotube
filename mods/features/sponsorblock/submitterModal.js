// SponsorBlock segment submitter HUD and category picker modal.
// Strictly ES5 / Chromium 38-47 safe. Zero em-dashes.
import { registerKeyHandler, KEY_PRIORITIES } from "../../shared/keyDispatcher.js";
import { isTextInputActive } from "../../shared/ytSelectors.js";
import { t } from "../../translations/t.js";
import { SUBMIT_CATEGORIES, formatSec } from "./submitterApi.js";

export var SB_SUBMIT_HUD_ID = "axo-sb-submit-hud";
export var SB_SUBMIT_MODAL_ID = "axo-sb-submit-modal";

var BACK_KEY_CODES = [27, 8, 461, 10009];
var unregisterModalKeys = null;
var modalOpen = false;
var modalFocusedIdx = 0;

function applyStyles(el, styles) {
  if (!el || !el.style) return;
  var keys = Object.keys(styles);
  for (var i = 0; i < keys.length; i++) {
    el.style[keys[i]] = styles[keys[i]];
  }
}

function removeElementById(id, docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (doc && typeof doc.getElementById === "function") {
    var el = doc.getElementById(id);
    if (el && el.parentNode && typeof el.parentNode.removeChild === "function") {
      el.parentNode.removeChild(el);
    }
  }
}

export function isSubmitModalOpen() {
  return modalOpen;
}

export function getSubmitModalFocusedIdx() {
  return modalFocusedIdx;
}

export function hideSubmitHud(docOverride) {
  removeElementById(SB_SUBMIT_HUD_ID, docOverride);
}

export function showSubmitHud(startTime, opts) {
  var o = opts || {};
  var doc = o.document !== undefined ? o.document : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.createElement !== "function") return;
  var host = doc.body || doc.documentElement;
  if (!host || typeof host.appendChild !== "function") return;

  hideSubmitHud(doc);

  var hud = doc.createElement("div");
  hud.id = SB_SUBMIT_HUD_ID;
  if (typeof hud.setAttribute === "function") {
    hud.setAttribute("data-start-time", String(startTime));
  }
  hud.textContent = "SB Start: " + formatSec(startTime) + " | Ch- to mark End";
  applyStyles(hud, {
    position: "fixed",
    top: "32px",
    right: "40px",
    zIndex: "99995",
    padding: "10px 18px",
    borderRadius: "10px",
    backgroundColor: "rgba(18, 18, 18, 0.9)",
    border: "1px solid rgba(0, 212, 0, 0.65)",
    color: "#ffffff",
    fontFamily: '"YouTube Sans", Roboto, Arial, sans-serif',
    fontSize: "16px",
    fontWeight: "600",
    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.55)",
    pointerEvents: "none",
  });
  host.appendChild(hud);
}

export function closeSubmitModal(docOverride) {
  modalOpen = false;
  modalFocusedIdx = 0;
  if (typeof unregisterModalKeys === "function") {
    try {
      unregisterModalKeys();
    } catch (e) {}
    unregisterModalKeys = null;
  }
  removeElementById(SB_SUBMIT_MODAL_ID, docOverride);
}

function updateModalFocus(doc) {
  if (!doc || typeof doc.getElementById !== "function") return;
  var modal = doc.getElementById(SB_SUBMIT_MODAL_ID);
  if (!modal || typeof modal.querySelectorAll !== "function") return;
  var btns = modal.querySelectorAll("[data-sb-cat-idx]");
  for (var i = 0; i < btns.length; i++) {
    var focused = i === modalFocusedIdx;
    if (typeof btns[i].setAttribute === "function") {
      btns[i].setAttribute("data-focused", focused ? "true" : "false");
    }
    if (btns[i].style) {
      btns[i].style.borderColor = focused ? "#ffffff" : "rgba(255, 255, 255, 0.16)";
      btns[i].style.backgroundColor = focused ? "rgba(255, 255, 255, 0.2)" : "rgba(32, 32, 32, 0.92)";
    }
  }
}

function isBackKey(event) {
  if (!event) return false;
  if (BACK_KEY_CODES.indexOf(event.keyCode) !== -1) return true;
  var k = event.key;
  return (
    k === "Escape" ||
    k === "GoBack" ||
    k === "XF86Back" ||
    k === "BrowserBack" ||
    k === "Backspace"
  );
}

export function openCategoryPickerModal(videoId, startTime, endTime, callbacks, opts) {
  var o = opts || {};
  var cb = callbacks || {};
  var win = o.window !== undefined ? o.window : typeof window !== "undefined" ? window : null;
  var doc =
    o.document !== undefined
      ? o.document
      : win && win.document
        ? win.document
        : typeof document !== "undefined"
          ? document
          : null;
  if (!doc || typeof doc.createElement !== "function") return false;
  var host = doc.body || doc.documentElement;
  if (!host || typeof host.appendChild !== "function") return false;

  closeSubmitModal(doc);

  var items = SUBMIT_CATEGORIES.concat([{ id: "cancel", label: "Cancel" }]);
  modalFocusedIdx = 0;

  var overlay = doc.createElement("div");
  overlay.id = SB_SUBMIT_MODAL_ID;
  if (typeof overlay.setAttribute === "function") {
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("data-video-id", videoId);
  }
  applyStyles(overlay, {
    position: "fixed",
    top: "0",
    left: "0",
    right: "0",
    bottom: "0",
    zIndex: "999999",
    backgroundColor: "rgba(0, 0, 0, 0.82)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontFamily: '"YouTube Sans", Roboto, Arial, sans-serif',
    color: "#ffffff",
  });

  var panel = doc.createElement("div");
  applyStyles(panel, {
    backgroundColor: "#181818",
    border: "2px solid rgba(255, 255, 255, 0.18)",
    borderRadius: "16px",
    padding: "24px 28px",
    width: "460px",
    maxWidth: "90%",
    boxShadow: "0 20px 60px rgba(0, 0, 0, 0.72)",
  });

  var heading = doc.createElement("div");
  heading.textContent = t("sponsorblock.submitTitle", "Submit Segment");
  applyStyles(heading, { fontSize: "24px", fontWeight: "700", marginBottom: "6px" });
  panel.appendChild(heading);

  var rangeEl = doc.createElement("div");
  rangeEl.textContent = formatSec(startTime) + " to " + formatSec(endTime) + " (" + videoId + ")";
  applyStyles(rangeEl, {
    fontSize: "15px",
    color: "rgba(255, 255, 255, 0.72)",
    marginBottom: "16px",
  });
  panel.appendChild(rangeEl);

  var listEl = doc.createElement("div");
  applyStyles(listEl, {
    display: "flex",
    flexDirection: "column",
  });

  function chooseItem(idx) {
    var picked = items[idx];
    if (!picked || picked.id === "cancel") {
      closeSubmitModal(doc);
      if (typeof cb.onCancel === "function") cb.onCancel(doc);
      return;
    }
    closeSubmitModal(doc);
    if (typeof cb.onSelect === "function") cb.onSelect(picked.id, doc);
  }

  for (var i = 0; i < items.length; i++) {
    (function (idx, item) {
      var btn = doc.createElement("button");
      btn.type = "button";
      btn.textContent = item.label;
      if (typeof btn.setAttribute === "function") {
        btn.setAttribute("data-sb-cat-idx", String(idx));
        btn.setAttribute("data-category", item.id);
        btn.setAttribute("data-focused", idx === 0 ? "true" : "false");
      }
      applyStyles(btn, {
        textAlign: "left",
        padding: "10px 14px",
        borderRadius: "8px",
        border: "2px solid " + (idx === 0 ? "#ffffff" : "rgba(255, 255, 255, 0.16)"),
        backgroundColor: idx === 0 ? "rgba(255, 255, 255, 0.2)" : "rgba(32, 32, 32, 0.92)",
        color: "#ffffff",
        fontSize: "16px",
        fontWeight: "600",
        cursor: "pointer",
        marginBottom: idx < items.length - 1 ? "8px" : "0",
      });
      if (typeof btn.addEventListener === "function") {
        btn.addEventListener("click", function () {
          chooseItem(idx);
        });
      }
      listEl.appendChild(btn);
    })(i, items[i]);
  }

  panel.appendChild(listEl);
  overlay.appendChild(panel);
  host.appendChild(overlay);
  modalOpen = true;

  var onModalKey = function (event) {
    if (!modalOpen) return false;
    if (!event || event.isTrusted === false) return false;
    if (typeof isTextInputActive === "function" && isTextInputActive(event, doc)) return false;

    var code = event.keyCode;
    var key = event.key;
    if (isBackKey(event)) {
      closeSubmitModal(doc);
      if (typeof cb.onCancel === "function") cb.onCancel(doc);
      return { handled: true };
    }
    if (code === 38 || key === "ArrowUp" || code === 37 || key === "ArrowLeft") {
      modalFocusedIdx = modalFocusedIdx > 0 ? modalFocusedIdx - 1 : items.length - 1;
      updateModalFocus(doc);
      return { handled: true };
    }
    if (code === 40 || key === "ArrowDown" || code === 39 || key === "ArrowRight") {
      modalFocusedIdx = modalFocusedIdx < items.length - 1 ? modalFocusedIdx + 1 : 0;
      updateModalFocus(doc);
      return { handled: true };
    }
    if (code === 13 || key === "Enter") {
      chooseItem(modalFocusedIdx);
      return { handled: true, swallowKeyUp: true };
    }
    return false;
  };

  if (typeof registerKeyHandler === "function") {
    unregisterModalKeys = registerKeyHandler({
      id: "sponsorBlockSubmitModal",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.MODAL : 10,
      events: ["keydown"],
      window: win,
      document: doc,
      handler: onModalKey,
    });
  } else if (win && typeof win.addEventListener === "function") {
    win.addEventListener("keydown", onModalKey, true);
    unregisterModalKeys = function () {
      win.removeEventListener("keydown", onModalKey, true);
    };
  }

  return true;
}
