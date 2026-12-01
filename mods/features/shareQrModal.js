// Share Video via Clean QR Code Modal (Zero si= / pp= Tracking)
// Generates https://youtu.be/<videoId> with zero tracking parameters, displays a
// scannable QR code via local service GET /api/qr (with automatic pure-ES5
// qrcode-npm data-URI fallback + crisp URL display if local service is unreachable),
// and dismisses cleanly via Back/Escape/OK at KEY_PRIORITIES.MODAL (10).
// ES5 / Chromium 38-47 safe.
import { t } from "../translations/t.js";
import { generateQRCode } from "../ui/qrCode.js";
import { showToast } from "../ui/ytUI.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { getCurrentPlayer, getPlayerVideoId } from "../shared/playerLifecycle.js";
import { isTextInputActive } from "../shared/ytSelectors.js";

export var SHARE_QR_MODAL_ID = "axotube-share-qr-modal";
var VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
var SERVICE_QR_BASE = "http://127.0.0.1:8090/api/qr?url=";
var DISMISS_KEY_CODES = [27, 8, 13, 461, 10009];

var isModalOpen = false;
var detachListeners = null;

function tr(key, fallback) {
  try {
    var val = t(key);
    if (typeof val === "string" && val && val !== key) return val;
  } catch (e) {}
  return fallback;
}

export function buildCleanShareUrl(videoId) {
  if (typeof videoId !== "string") return null;
  var trimmed = videoId.trim();
  if (!VIDEO_ID_RE.test(trimmed)) return null;
  return "https://youtu.be/" + trimmed;
}

export function buildServiceQrEndpoint(cleanUrl) {
  if (typeof cleanUrl !== "string" || !cleanUrl) return "";
  return SERVICE_QR_BASE + encodeURIComponent(cleanUrl);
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

function clearModalListeners() {
  if (typeof detachListeners === "function") {
    try {
      detachListeners();
    } catch (e) {}
    detachListeners = null;
  }
}

export function isShareQrModalOpen() {
  return isModalOpen;
}

export function dismissShareQrModal(docOverride) {
  isModalOpen = false;
  clearModalListeners();
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (doc && typeof doc.getElementById === "function") {
    var el = doc.getElementById(SHARE_QR_MODAL_ID);
    if (el && el.parentNode && typeof el.parentNode.removeChild === "function") {
      el.parentNode.removeChild(el);
    }
  }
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

  var onKeyDown = function (event) {
    if (!isModalOpen) {
      clearModalListeners();
      return false;
    }
    if (!event || event.isTrusted === false) return false;
    if (typeof isTextInputActive === "function" && isTextInputActive(event, doc)) return false;
    if (isDismissKeyEvent(event)) {
      if (typeof event.preventDefault === "function") event.preventDefault();
      if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
      if (typeof event.stopPropagation === "function") event.stopPropagation();
      dismissShareQrModal(doc);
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
      events: ["keydown"],
      window: win,
      document: doc,
      handler: onKeyDown,
    });
  } else {
    win.addEventListener("keydown", onKeyDown, true);
  }
  win.addEventListener("hashchange", onHashChange, false);

  detachListeners = function () {
    if (typeof unregisterKeys === "function") {
      try {
        unregisterKeys();
      } catch (e) {}
      unregisterKeys = null;
    } else if (typeof win.removeEventListener === "function") {
      win.removeEventListener("keydown", onKeyDown, true);
    }
    if (typeof win.removeEventListener === "function") {
      win.removeEventListener("hashchange", onHashChange, false);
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
        tr("shareQr.title", "Share Video"),
        tr("shareQr.noVideo", "No active video to share"),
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
  heading.textContent = tr("shareQr.title", "Share Video");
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

  var useLocalService =
    options.useLocalService !== undefined
      ? !!options.useLocalService
      : !!(
          win &&
          (typeof win.__axotubeServiceUrl === "string" ||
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
    img.src = buildServiceQrEndpoint(cleanUrl);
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
  noteEl.textContent = tr("shareQr.noTrackingNote", "Clean link · Zero tracking parameters");
  applyStyles(noteEl, {
    fontSize: "14px",
    color: "rgba(255, 255, 255, 0.65)",
    marginBottom: "14px",
  });
  card.appendChild(noteEl);

  var hintEl = doc.createElement("div");
  hintEl.textContent = tr("shareQr.dismissHint", "Press Back or OK to close");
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
