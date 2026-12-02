// SponsorBlock TV Segment Submitter (Channel + to mark Start, Channel - to mark End).
// Opens a category picker modal at KEY_PRIORITIES.MODAL (10) and submits to
// POST https://sponsor.ajay.app/api/skipSegments using the persisted 32-char hex userID.
// Strictly ES5 / Chromium 38-47 safe. Zero em-dashes.
import { configRead, configChangeEmitter } from "../../config.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../../shared/keyDispatcher.js";
import {
  getCurrentPlayer,
  getCurrentVideo,
  getPlayerVideoId,
  onWatchLeave,
  onVideoChange,
} from "../../shared/playerLifecycle.js";
import { isWatchPageActive, hasOpenOverlayInDom, isTextInputActive } from "../../shared/ytSelectors.js";
import { showToast } from "../../ui/ytUI.js";
import { t } from "../../translations/t.js";
import { getOrCreateSponsorBlockUserId } from "./fetcher.js";

export var SB_SUBMIT_HUD_ID = "axo-sb-submit-hud";
export var SB_SUBMIT_MODAL_ID = "axo-sb-submit-modal";
export var SB_SUBMIT_ENDPOINT = "https://sponsor.ajay.app/api/skipSegments";

export var SUBMIT_CATEGORIES = [
  { id: "sponsor", label: "Sponsor" },
  { id: "intro", label: "Intro" },
  { id: "outro", label: "Outro" },
  { id: "selfpromo", label: "Self Promo" },
  { id: "interaction", label: "Interaction" },
  { id: "preview", label: "Preview / Recap" },
  { id: "filler", label: "Filler / Tangent" },
  { id: "music_offtopic", label: "Non-Music" },
];

var KEY_CHANNEL_UP = 427;
var KEY_CHANNEL_DOWN = 428;
var BACK_KEY_CODES = [27, 8, 461, 10009];

var initialized = false;
var unregisterChannelKeys = null;
var unregisterModalKeys = null;
var unsubscribers = [];
var configListener = null;
var hashListener = null;

var markedVideoId = null;
var markedStartTime = null;
var markedEndTime = null;
var modalOpen = false;
var modalFocusedIdx = 0;

function tr(key, fallback) {
  try {
    var val = t(key);
    if (typeof val === "string" && val && val !== key) return val;
  } catch (e) {}
  return fallback;
}

function formatSec(seconds) {
  var total = Math.max(0, Math.floor(Number(seconds) || 0));
  var hrs = Math.floor(total / 3600);
  var mins = Math.floor((total % 3600) / 60);
  var secs = total % 60;
  var secStr = secs < 10 ? "0" + secs : String(secs);
  if (hrs > 0) {
    var minStr = mins < 10 ? "0" + mins : String(mins);
    return hrs + ":" + minStr + ":" + secStr;
  }
  return mins + ":" + secStr;
}

function applyStyles(el, styles) {
  if (!el || !el.style) return;
  var keys = Object.keys(styles);
  for (var i = 0; i < keys.length; i++) {
    el.style[keys[i]] = styles[keys[i]];
  }
}

function isOnWatch(opts) {
  var o = opts || {};
  var win = o.window !== undefined ? o.window : typeof window !== "undefined" ? window : null;
  var doc = o.document !== undefined ? o.document : typeof document !== "undefined" ? document : null;
  if (typeof isWatchPageActive === "function") return isWatchPageActive(win, doc);
  if (!win || !win.location) return false;
  var hash = String(win.location.hash || "");
  return /^#\/watch(?:[?&]|$)/i.test(hash) && /[?&]v=[^&]+/.test(hash);
}

function isSubmitterEnabled(opts) {
  var readCfg = opts && typeof opts.configRead === "function" ? opts.configRead : configRead;
  if (readCfg("enableSponsorBlock") === false) return false;
  return !!readCfg("enableSponsorBlockSubmit");
}

function resolveVideoId(opts) {
  var o = opts || {};
  if (typeof o.videoId === "string" && o.videoId) return o.videoId;
  var player = typeof o.getCurrentPlayer === "function" ? o.getCurrentPlayer() : getCurrentPlayer();
  if (player) {
    try {
      var pid = getPlayerVideoId(player);
      if (pid) return pid;
    } catch (e) {}
  }
  var win = o.window !== undefined ? o.window : typeof window !== "undefined" ? window : null;
  if (win && win.location && typeof win.location.hash === "string") {
    var m = /[?&]v=([^&]+)/.exec(win.location.hash);
    if (m && m[1]) return m[1];
  }
  return null;
}

function isValidCategory(category) {
  for (var i = 0; i < SUBMIT_CATEGORIES.length; i++) {
    if (SUBMIT_CATEGORIES[i].id === category) return true;
  }
  return false;
}

function categoryLabel(category) {
  for (var i = 0; i < SUBMIT_CATEGORIES.length; i++) {
    if (SUBMIT_CATEGORIES[i].id === category) return SUBMIT_CATEGORIES[i].label;
  }
  return String(category || "");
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

export function hideSubmitHud(docOverride) {
  removeElementById(SB_SUBMIT_HUD_ID, docOverride);
}

function showSubmitHud(startTime, opts) {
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

export function resetMarkers(docOverride) {
  markedVideoId = null;
  markedStartTime = null;
  markedEndTime = null;
  hideSubmitHud(docOverride);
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

export function getSubmitterState() {
  return {
    initialized: initialized,
    videoId: markedVideoId,
    startTime: markedStartTime,
    endTime: markedEndTime,
    modalOpen: modalOpen,
    modalFocusedIdx: modalFocusedIdx,
  };
}

function postJson(url, payload, fetchOverride) {
  var bodyStr = JSON.stringify(payload);
  var fetchFn =
    typeof fetchOverride === "function"
      ? fetchOverride
      : typeof fetch === "function"
        ? fetch
        : null;
  if (fetchFn) {
    return fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bodyStr,
    }).then(function (res) {
      var ok = !!(res && (res.ok || (typeof res.status === "number" && res.status >= 200 && res.status < 300)));
      if (ok) return { ok: true, status: res.status || 200 };
      var status = res ? res.status : 0;
      if (res && typeof res.text === "function") {
        return res.text().then(
          function (txt) {
            throw new Error(txt || "HTTP " + status);
          },
          function () {
            throw new Error("HTTP " + status);
          },
        );
      }
      throw new Error("HTTP " + status);
    });
  }
  if (typeof XMLHttpRequest === "function") {
    return new Promise(function (resolve, reject) {
      try {
        var xhr = new XMLHttpRequest();
        xhr.open("POST", url, true);
        xhr.setRequestHeader("Content-Type", "application/json");
        xhr.timeout = 8000;
        xhr.onload = function () {
          if (xhr.status >= 200 && xhr.status < 300) resolve({ ok: true, status: xhr.status });
          else reject(new Error(xhr.responseText || "HTTP " + xhr.status));
        };
        xhr.onerror = function () {
          reject(new Error("Network error"));
        };
        xhr.ontimeout = function () {
          reject(new Error("Timeout"));
        };
        xhr.send(bodyStr);
      } catch (e) {
        reject(e);
      }
    });
  }
  return Promise.reject(new Error("No HTTP client available"));
}

export function submitSponsorSegment(videoId, startTime, endTime, category, opts) {
  var o = opts || {};
  var toastFn = typeof o.showToast === "function" ? o.showToast : showToast;
  var vid = typeof videoId === "string" ? videoId.trim() : "";
  var start = Number(startTime);
  var end = Number(endTime);

  if (!vid || !isFinite(start) || !isFinite(end) || start < 0 || end <= start || !isValidCategory(category)) {
    if (typeof toastFn === "function" && !o.silent) {
      toastFn("SponsorBlock", tr("sponsorblock.submitInvalid", "Invalid segment times or category"));
    }
    return Promise.resolve({ ok: false, error: "invalid_arguments" });
  }

  var userID =
    typeof o.userID === "string" && /^[0-9a-f]{32}$/i.test(o.userID)
      ? o.userID.toLowerCase()
      : getOrCreateSponsorBlockUserId(o.storage);

  var payload = {
    videoID: vid,
    userID: userID,
    segments: [
      {
        segment: [Math.round(start * 1000) / 1000, Math.round(end * 1000) / 1000],
        category: category,
        actionType: "skip",
      },
    ],
    service: "YouTube",
    userAgent: "AxoTube",
  };

  var endpoint = typeof o.endpoint === "string" && o.endpoint ? o.endpoint : SB_SUBMIT_ENDPOINT;

  return postJson(endpoint, payload, o.fetch).then(
    function () {
      resetMarkers(o.document);
      if (typeof toastFn === "function" && !o.silent) {
        toastFn(
          "SponsorBlock",
          "Submitted " + categoryLabel(category) + " (" + formatSec(start) + " - " + formatSec(end) + ")",
        );
      }
      return {
        ok: true,
        videoId: vid,
        startTime: start,
        endTime: end,
        category: category,
        userID: userID,
      };
    },
    function (err) {
      var msg = (err && err.message) || "Request failed";
      if (typeof toastFn === "function" && !o.silent) {
        toastFn("SponsorBlock", "Submit failed: " + msg);
      }
      return { ok: false, error: msg };
    },
  );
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

function openCategoryPickerModal(videoId, startTime, endTime, opts) {
  var o = opts || {};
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
  heading.textContent = tr("sponsorblock.submitTitle", "Submit Segment");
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
    gap: "8px",
  });

  function chooseItem(idx) {
    var picked = items[idx];
    if (!picked || picked.id === "cancel") {
      closeSubmitModal(doc);
      resetMarkers(doc);
      return;
    }
    closeSubmitModal(doc);
    submitSponsorSegment(videoId, startTime, endTime, picked.id, o);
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
      return { handled: true };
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

export function markSegmentStart(opts) {
  var o = opts || {};
  if (!o.force && !isSubmitterEnabled(o)) return { ok: false, error: "disabled" };
  if (!isOnWatch(o)) return { ok: false, error: "not_watch" };
  var video = typeof o.getCurrentVideo === "function" ? o.getCurrentVideo() : getCurrentVideo();
  var vid = resolveVideoId(o);
  if (!video || !isFinite(video.currentTime) || !vid) {
    return { ok: false, error: "no_video" };
  }
  markedVideoId = vid;
  markedStartTime = video.currentTime;
  markedEndTime = null;
  showSubmitHud(markedStartTime, o);
  return { ok: true, videoId: vid, startTime: markedStartTime };
}

export function markSegmentEnd(opts) {
  var o = opts || {};
  var toastFn = typeof o.showToast === "function" ? o.showToast : showToast;
  if (!o.force && !isSubmitterEnabled(o)) return { ok: false, error: "disabled" };
  if (!isOnWatch(o)) return { ok: false, error: "not_watch" };
  if (markedStartTime === null || !markedVideoId) {
    if (typeof toastFn === "function") {
      toastFn("SponsorBlock", tr("sponsorblock.markStartFirst", "Press Ch+ to mark Start first"));
    }
    return { ok: false, error: "no_start" };
  }
  var video = typeof o.getCurrentVideo === "function" ? o.getCurrentVideo() : getCurrentVideo();
  var vid = resolveVideoId(o);
  if (!video || !isFinite(video.currentTime) || !vid || vid !== markedVideoId) {
    return { ok: false, error: "no_video" };
  }
  var end = video.currentTime;
  if (!(end > markedStartTime)) {
    if (typeof toastFn === "function") {
      toastFn("SponsorBlock", tr("sponsorblock.endAfterStart", "End time must be after Start"));
    }
    return { ok: false, error: "invalid_range" };
  }
  markedEndTime = end;
  openCategoryPickerModal(markedVideoId, markedStartTime, markedEndTime, o);
  return { ok: true, videoId: markedVideoId, startTime: markedStartTime, endTime: markedEndTime };
}

function onChannelKeyDown(event) {
  if (!initialized || modalOpen) return false;
  if (!event || event.isTrusted === false) return false;
  if (!isSubmitterEnabled()) return false;
  if (!isOnWatch()) return false;
  var doc = typeof document !== "undefined" ? document : null;
  if (typeof isTextInputActive === "function" && isTextInputActive(event, doc)) return false;
  if (typeof hasOpenOverlayInDom === "function" && hasOpenOverlayInDom(doc)) return false;

  var code = event.keyCode;
  var key = event.key;
  if (code === KEY_CHANNEL_UP || key === "ChannelUp") {
    markSegmentStart();
    return { handled: true };
  }
  if (code === KEY_CHANNEL_DOWN || key === "ChannelDown") {
    markSegmentEnd();
    return { handled: true };
  }
  return false;
}

export function initSponsorBlockSubmitter(opts) {
  var o = opts || {};
  if (initialized) return;
  initialized = true;

  var win = o.window !== undefined ? o.window : typeof window !== "undefined" ? window : null;
  var doc = o.document !== undefined ? o.document : typeof document !== "undefined" ? document : null;

  if (typeof registerKeyHandler === "function") {
    unregisterChannelKeys = registerKeyHandler({
      id: "sponsorBlockSubmitter",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.SHORTCUTS - 5 : 45,
      events: ["keydown"],
      window: win,
      document: doc,
      handler: onChannelKeyDown,
    });
  } else if (win && typeof win.addEventListener === "function") {
    win.addEventListener("keydown", onChannelKeyDown, true);
    unregisterChannelKeys = function () {
      win.removeEventListener("keydown", onChannelKeyDown, true);
    };
  }

  var cleanupOnLeave = function () {
    closeSubmitModal(doc);
    resetMarkers(doc);
  };

  if (typeof onWatchLeave === "function") {
    unsubscribers.push(onWatchLeave(cleanupOnLeave));
  }
  if (typeof onVideoChange === "function") {
    unsubscribers.push(onVideoChange(cleanupOnLeave));
  }
  if (typeof onWatchLeave !== "function" && win && typeof win.addEventListener === "function") {
    hashListener = cleanupOnLeave;
    win.addEventListener("hashchange", hashListener, false);
  }

  if (
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configListener = function (event) {
      var k = event && event.detail && event.detail.key;
      if ((k === "enableSponsorBlockSubmit" || k === "enableSponsorBlock") && !isSubmitterEnabled()) {
        cleanupOnLeave();
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
}

export function destroySponsorBlockSubmitter(docOverride) {
  initialized = false;
  closeSubmitModal(docOverride);
  resetMarkers(docOverride);

  if (typeof unregisterChannelKeys === "function") {
    try {
      unregisterChannelKeys();
    } catch (e) {}
    unregisterChannelKeys = null;
  }

  for (var i = 0; i < unsubscribers.length; i++) {
    try {
      unsubscribers[i]();
    } catch (e) {}
  }
  unsubscribers = [];

  if (hashListener && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("hashchange", hashListener, false);
    hashListener = null;
  }

  if (
    configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }
}

export var destroy = destroySponsorBlockSubmitter;
