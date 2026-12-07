import { getServiceUrl } from "../core/runtimeState.js";
// Share Video via Clean QR Code Modal (Zero si= / pp= Tracking)
// Generates https://youtu.be/<videoId> with zero tracking parameters, displays a
// scannable QR code via pure-ES5 qrcode-npm data-URI (with optional local service
// GET /api/qr support), traps D-pad focus while open, and dismisses cleanly via
// Back/Escape/OK at KEY_PRIORITIES.MODAL (10) while swallowing trailing keyup.
// ES5 / Chromium 38-47 safe.
import { t } from "../translations/t.js";
import { generateQRCode } from "../ui/qrCode.js";
import { showToast } from "../ui/ytUI.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { getCurrentPlayer, getPlayerVideoId } from "../shared/playerLifecycle.js";
import { isTextInputActive } from "../shared/ytSelectors.js";
import { scheduleTimeout } from "../shared/scheduler.js";

import { subscribeRoute } from "../shared/eventBus.js";
export var SHARE_QR_MODAL_ID = "axotube-share-qr-modal";
var VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
var DEFAULT_SERVICE_URL = "http://127.0.0.1:8090";
var DISMISS_KEY_CODES = [27, 8, 13, 461, 10009];
var TRAPPED_NAV_KEY_CODES = [37, 38, 39, 40, 32, 9];

var isModalOpen = false;
var detachListeners = null;
var pendingDismissCode = 0;
var pendingDismissTimer = null;

export function buildCleanShareUrl(videoId) {
  if (typeof videoId !== "string") return null;
  var trimmed = videoId.trim();
  if (!VIDEO_ID_RE.test(trimmed)) return null;
  return "https://youtu.be/" + trimmed;
}

export function buildServiceQrEndpoint(cleanUrl, winOverride) {
  if (typeof cleanUrl !== "string" || !cleanUrl) return "";
  var base = "";
  try {
    var resolved = typeof getServiceUrl === "function" ? getServiceUrl(winOverride) : "";
    if (typeof resolved === "string" && resolved) {
      base = resolved.replace(/\/+$/, "");
    }
  } catch (e) {}
  if (!base) base = DEFAULT_SERVICE_URL;
  return base + "/api/qr?url=" + encodeURIComponent(cleanUrl);
}

function isDismissKeyEvent(event) {
  if (!event) return false;
  if (DISMISS_KEY_CODES.indexOf(event.keyCode) !== -1) return true;
  var k = event.key;
  return (
    k === "Escape" ||
    k === "Enter" ||
    k === "GoBack" ||
    k === "XF86Back" ||
    k === "BrowserBack" ||
    k === "Backspace"
  );
}

function isTrappedNavKeyEvent(event) {
  if (!event) return false;
  if (TRAPPED_NAV_KEY_CODES.indexOf(event.keyCode) !== -1) return true;
  var k = event.key;
  return (
    k === "ArrowUp" ||
    k === "ArrowDown" ||
    k === "ArrowLeft" ||
    k === "ArrowRight" ||
    k === " " ||
    k === "Spacebar" ||
    k === "Tab"
  );
}

function stopEvent(event) {
  if (!event) return;
  if (typeof event.preventDefault === "function") event.preventDefault();
  if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
  if (typeof event.stopPropagation === "function") event.stopPropagation();
}

function resolveActiveVideoInfo(videoIdOrOpts, winOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  var videoId = "";
  var title = "";

  if (typeof videoIdOrOpts === "string") {
    videoId = videoIdOrOpts;
  } else if (videoIdOrOpts && typeof videoIdOrOpts === "object") {
    if (typeof videoIdOrOpts.videoId === "string") videoId = videoIdOrOpts.videoId;
    if (typeof videoIdOrOpts.title === "string") title = videoIdOrOpts.title;
  }

  var player = null;
  try {
    player = getCurrentPlayer();
  } catch (e) {}

  if (!videoId && player) {
    try {
      videoId = getPlayerVideoId(player) || "";
    } catch (e) {}
  }
  if (!title && player && typeof player.getVideoData === "function") {
    try {
      var data = player.getVideoData();
      if (data) {
        if (!videoId && data.video_id) videoId = data.video_id;
        if (data.title) title = data.title;
      }
    } catch (e) {}
  }
  if (!videoId && win && win.location && typeof win.location.hash === "string") {
    var m = /[?&]v=([^&]+)/.exec(win.location.hash);
    if (m && m[1]) videoId = m[1];
  }

  return { videoId: videoId, title: title };
}

function clearPendingDismissTimer() {
  if (typeof pendingDismissTimer === "function") {
    try {
      pendingDismissTimer();
    } catch (e) {}
  }
  pendingDismissTimer = null;
}

function clearModalListeners() {
  clearPendingDismissTimer();
  pendingDismissCode = 0;
  if (typeof detachListeners === "function") {
    try {
      detachListeners();
    } catch (e) {}
    detachListeners = null;
  }
}

function removeModalElement(docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (doc && typeof doc.getElementById === "function") {
    var el = doc.getElementById(SHARE_QR_MODAL_ID);
    if (el && el.parentNode && typeof el.parentNode.removeChild === "function") {
      el.parentNode.removeChild(el);
    }
  }
}

export function isShareQrModalOpen() {
  return isModalOpen;
}

export function dismissShareQrModal(docOverride) {
  isModalOpen = false;
  clearModalListeners();
  removeModalElement(docOverride);
}

function attachModalListeners(winOverride, docOverride) {
  clearModalListeners();
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  var doc =
    docOverride !== undefined
      ? docOverride
      : win && win.document
        ? win.document
        : typeof document !== "undefined"
          ? document
          : null;
  if (!win || typeof win.addEventListener !== "function") return;

  var onKeyEvent = function (event) {
    if (!event) return false;
    if (event.type === "keyup") {
      if (pendingDismissCode) {
        var upCode = event.keyCode || event.which || 0;
        if (upCode === pendingDismissCode || isDismissKeyEvent(event)) {
          stopEvent(event);
          clearModalListeners();
          return { handled: true };
        }
      }
      if (isModalOpen && isTrappedNavKeyEvent(event)) {
        stopEvent(event);
        return { handled: true };
      }
      return false;
    }
    if (!isModalOpen) {
      if (!pendingDismissCode) clearModalListeners();
      return false;
    }
    if (event.isTrusted === false) return false;
    if (typeof isTextInputActive === "function" && isTextInputActive(event, doc)) return false;
    if (isDismissKeyEvent(event)) {
      stopEvent(event);
      isModalOpen = false;
      removeModalElement(doc);
      pendingDismissCode = event.keyCode || event.which || 27;
      clearPendingDismissTimer();
      if (typeof scheduleTimeout === "function") {
        pendingDismissTimer = scheduleTimeout(function () {
          clearModalListeners();
        }, 500);
      }
      return { handled: true };
    }
    if (isTrappedNavKeyEvent(event)) {
      stopEvent(event);
      return { handled: true };
    }
    return false;
  };

  var onHashChange = function () {
    if (isModalOpen) dismissShareQrModal(doc);
  };

  var unregisterKeys = null;
  if (typeof registerKeyHandler === "function") {
    unregisterKeys = registerKeyHandler({
      id: "shareQrModal",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.MODAL : 10,
      events: ["keydown", "keyup"],
      window: win,
      document: doc,
      handler: onKeyEvent,
    });
  } else {
    win.addEventListener("keydown", onKeyEvent, true);
    win.addEventListener("keyup", onKeyEvent, true);
  }
  var unsubHash = typeof subscribeRoute === "function" ? subscribeRoute(onHashChange, { window: win }) : null;

  detachListeners = function () {
    if (typeof unregisterKeys === "function") {
      try {
        unregisterKeys();
      } catch (e) {}
      unregisterKeys = null;
    } else if (typeof win.removeEventListener === "function") {
      win.removeEventListener("keydown", onKeyEvent, true);
      win.removeEventListener("keyup", onKeyEvent, true);
    }
    if (typeof unsubHash === "function") {
      try {
        unsubHash();
      } catch (e) {}
    }
  };
}

function applyStyles(el, styles) {
  if (!el || !el.style) return;
  var keys = Object.keys(styles);
  for (var i = 0; i < keys.length; i++) {
    el.style[keys[i]] = styles[keys[i]];
  }
}

export function openShareQrModal(videoIdOrOpts, opts) {
  var options = opts || {};
  var win = options.window !== undefined ? options.window : typeof window !== "undefined" ? window : null;
  var doc =
    options.document !== undefined
      ? options.document
      : win && win.document
        ? win.document
        : typeof document !== "undefined"
          ? document
          : null;

  var info = resolveActiveVideoInfo(videoIdOrOpts, win);
  var cleanUrl = buildCleanShareUrl(info.videoId);
  if (!cleanUrl) {
    if (typeof showToast === "function") {
      showToast(
        t("shareQr.title", "Share Video"),
        t("shareQr.noVideo", "No active video to share"),
      );
    }
    return false;
  }

  if (!doc || typeof doc.createElement !== "function") return false;
  var host = doc.body || doc.documentElement;
  if (!host || typeof host.appendChild !== "function") return false;

  dismissShareQrModal(doc);

  var overlay = doc.createElement("div");
  overlay.id = SHARE_QR_MODAL_ID;
  if (typeof overlay.setAttribute === "function") {
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("data-share-url", cleanUrl);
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
    color: "#f1f1f1",
  });

  var card = doc.createElement("div");
  applyStyles(card, {
    backgroundColor: "#181818",
    border: "2px solid rgba(255, 255, 255, 0.16)",
    borderRadius: "16px",
    padding: "28px 36px",
    maxWidth: "520px",
    textAlign: "center",
    boxShadow: "0 20px 60px rgba(0, 0, 0, 0.7)",
  });

  var heading = doc.createElement("div");
  heading.textContent = t("shareQr.title", "Share Video");
  applyStyles(heading, {
    fontSize: "26px",
    fontWeight: "700",
    marginBottom: "8px",
    color: "#ffffff",
  });
  card.appendChild(heading);

  if (info.title) {
    var titleEl = doc.createElement("div");
    titleEl.textContent = info.title;
    applyStyles(titleEl, {
      fontSize: "16px",
      color: "rgba(255, 255, 255, 0.8)",
      marginBottom: "18px",
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
    });
    card.appendChild(titleEl);
  }

  var qrBox = doc.createElement("div");
  applyStyles(qrBox, {
    display: "inline-block",
    backgroundColor: "#ffffff",
    padding: "14px",
    borderRadius: "12px",
    marginBottom: "18px",
  });

  var fallbackDataUrl = null;
  try {
    fallbackDataUrl = typeof generateQRCode === "function" ? generateQRCode(cleanUrl) : null;
  } catch (e) {
    fallbackDataUrl = null;
  }

  // Prefer the already-computed synchronous pure-JS QR data URI to avoid
  // unnecessary ERR_CONNECTION_REFUSED errors when port 8090 is unreachable.
  // Only hit the local service endpoint if explicitly requested or if pure-JS QR failed.
  var useLocalService =
    options.useLocalService !== undefined
      ? !!options.useLocalService
      : !fallbackDataUrl &&
        !!(
          win &&
          (typeof getServiceUrl(win) === "string" ||
            typeof win.tizen !== "undefined" ||
            typeof win.webOSSystem !== "undefined" ||
            typeof win.PalmSystem !== "undefined")
        );

  var img = doc.createElement("img");
  img.alt = cleanUrl;
  applyStyles(img, {
    width: "220px",
    height: "220px",
    display: "block",
    imageRendering: "pixelated",
  });

  if (useLocalService) {
    img.src = buildServiceQrEndpoint(cleanUrl, win);
    img.onerror = function () {
      img.onerror = null;
      if (fallbackDataUrl) {
        img.src = fallbackDataUrl;
      } else {
        qrBox.style.display = "none";
      }
    };
  } else if (fallbackDataUrl) {
    img.src = fallbackDataUrl;
  } else {
    qrBox.style.display = "none";
  }

  qrBox.appendChild(img);
  card.appendChild(qrBox);

  var urlEl = doc.createElement("div");
  urlEl.className = "axotube-share-qr-url";
  urlEl.textContent = cleanUrl;
  applyStyles(urlEl, {
    fontSize: "20px",
    fontWeight: "600",
    color: "#ffffff",
    backgroundColor: "rgba(255, 255, 255, 0.08)",
    padding: "10px 16px",
    borderRadius: "8px",
    marginBottom: "10px",
    letterSpacing: "0.02em",
    wordBreak: "break-all",
  });
  card.appendChild(urlEl);

  var noteEl = doc.createElement("div");
  noteEl.textContent = t("shareQr.noTrackingNote", "Clean link · Zero tracking parameters");
  applyStyles(noteEl, {
    fontSize: "14px",
    color: "rgba(255, 255, 255, 0.65)",
    marginBottom: "14px",
  });
  card.appendChild(noteEl);

  var hintEl = doc.createElement("div");
  hintEl.textContent = t("shareQr.dismissHint", "Press Back or OK to close");
  applyStyles(hintEl, {
    fontSize: "13px",
    color: "rgba(255, 255, 255, 0.5)",
  });
  card.appendChild(hintEl);

  overlay.appendChild(card);
  host.appendChild(overlay);

  isModalOpen = true;
  attachModalListeners(win, doc);
  return true;
}

export function destroyShareQrModal() {
  dismissShareQrModal();
}

export var destroy = destroyShareQrModal;
