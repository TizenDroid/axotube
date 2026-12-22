import { getSponsorBlock } from "../../core/runtimeState.js";
// SponsorBlock HUD: Skip Notice + Undo/Reskip HUD & key capture, Mute-Only pill,
// Full-Sponsor badge, and TV segment upvote/downvote feedback.
// Strictly ES5 / Chromium 38-47 safe. Zero em-dashes.
import { configRead } from "../../config.js";
import { showToast } from "../../ui/ytUI.js";
import { t } from "../../translations/t.js";
import { hasOpenOverlayInDom, isWatchPageActive, isTextInputActive } from "../../shared/ytSelectors.js";
import { voteOnSegment } from "./fetcher.js";
import {
  joinNames,
  formatSegmentDuration,
  getUndoWindowMs,
  isWithinUndoWallWindow,
} from "./skipper.js";

export var FULL_BADGE_ID = "axo-sb-full-badge";
export var SKIP_NOTICE_HUD_ID = "axo-sb-skip-notice";
export var MUTE_HUD_ID = "axo-sb-mute-pill";
export var KEY_LEFT = 37;
export var KEY_RIGHT = 39;
export var KEY_BACK = 10009;

var skipNoticeTimer = null;

function getDoc(docOverride) {
  return docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
}

function getWin(winOverride) {
  return winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
}

function isOnWatchPage(winOverride, docOverride) {
  var win = getWin(winOverride);
  var doc = getDoc(docOverride);
  if (typeof isWatchPageActive === "function") return isWatchPageActive(win, doc);
  return !!(win && win.location && String(win.location.hash || "").indexOf("#/watch") === 0);
}

export function isOverlayOpen(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc) return false;
  if (typeof hasOpenOverlayInDom === "function") {
    return hasOpenOverlayInDom(doc);
  }
  return false;
}

// Returns true if Picture-in-Picture or a fullscreen/PiP overlay is active.
export function isPipOrFullscreenOverlayActive(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc) return false;
  if (doc.pictureInPictureElement || doc.webkitPictureInPictureElement) return true;
  if (isOverlayOpen(doc)) return true;
  if (typeof doc.querySelector === "function") {
    try {
      if (doc.querySelector(".axo-pip-overlay, [data-axo-pip='true'], [data-axo-fullscreen-overlay='true']")) {
        return true;
      }
    } catch (e) {}
  }
  return false;
}

// Computes Rec. 709 luma contrast text color ("#000" or "#fff") for a hex background color.
export function getContrastTextColor(hexColor) {
  if (typeof hexColor !== "string") return "#fff";
  var clean = hexColor.replace(/^\s+|\s+$/g, "");
  if (clean.charAt(0) === "#") clean = clean.substring(1);
  if (clean.length === 3) {
    clean = clean.charAt(0) + clean.charAt(0) + clean.charAt(1) + clean.charAt(1) + clean.charAt(2) + clean.charAt(2);
  }
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return "#fff";
  var r = parseInt(clean.substring(0, 2), 16);
  var g = parseInt(clean.substring(2, 4), 16);
  var b = parseInt(clean.substring(4, 6), 16);
  var luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luma > 128 ? "#000" : "#fff";
}

function clearSkipNoticeTimer(clearFn) {
  if (skipNoticeTimer !== null) {
    try {
      if (typeof clearFn === "function") clearFn(skipNoticeTimer);
      else if (typeof clearTimeout === "function") clearTimeout(skipNoticeTimer);
    } catch (e) {}
    skipNoticeTimer = null;
  }
}

export function hideSkipNotice(docOverride, clearFn) {
  clearSkipNoticeTimer(clearFn);
  var doc = getDoc(docOverride);
  if (!doc || typeof doc.getElementById !== "function") return false;
  var existing = doc.getElementById(SKIP_NOTICE_HUD_ID);
  if (existing && existing.parentNode && typeof existing.parentNode.removeChild === "function") {
    existing.parentNode.removeChild(existing);
    return true;
  }
  return false;
}

export function mountSkipNoticeHud(text, opts) {
  var o = opts || {};
  var doc = getDoc(o.document);
  if (!doc || !doc.body || typeof doc.createElement !== "function") return null;

  clearSkipNoticeTimer(o.clearTimeout);

  var el = typeof doc.getElementById === "function" ? doc.getElementById(SKIP_NOTICE_HUD_ID) : null;
  if (!el) {
    el = doc.createElement("div");
    el.id = SKIP_NOTICE_HUD_ID;
    el.className = "axotube-sb-skip-notice";
    if (typeof el.setAttribute === "function") {
      el.setAttribute("role", "status");
    }
    if (el.style) {
      el.style.position = "fixed";
      el.style.right = "48px";
      el.style.bottom = "112px";
      el.style.padding = "12px 20px";
      el.style.borderRadius = "10px";
      el.style.backgroundColor = "rgba(18, 18, 22, 0.92)";
      el.style.border = "1px solid rgba(255, 255, 255, 0.18)";
      el.style.color = "#ffffff";
      el.style.fontFamily = '"YouTube Sans", Roboto, Arial, sans-serif';
      el.style.fontSize = "20px";
      el.style.fontWeight = "500";
      el.style.lineHeight = "1.3";
      el.style.pointerEvents = "none";
      el.style.zIndex = "99990";
      el.style.boxShadow = "0 6px 20px rgba(0, 0, 0, 0.55)";
    }
    if (typeof doc.body.appendChild === "function") {
      doc.body.appendChild(el);
    }
  }

  if (typeof el.setAttribute === "function" && o.mode) {
    el.setAttribute("data-notice-mode", String(o.mode));
  }
  el.textContent = String(text || "");

  var durationMs =
    typeof o.windowMs === "number" && isFinite(o.windowMs) && o.windowMs > 0
      ? o.windowMs
      : 5000;
  var setFn = typeof o.setTimeout === "function" ? o.setTimeout : typeof setTimeout === "function" ? setTimeout : null;
  if (setFn) {
    skipNoticeTimer = setFn(function () {
      skipNoticeTimer = null;
      hideSkipNotice(doc, o.clearTimeout);
    }, durationMs);
  }
  return el;
}

export function showSkipToast(names, canUndo, deps) {
  var d = deps || {};
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  if (readCfg("enableSponsorBlockToasts") === false) return false;
  if (isPipOrFullscreenOverlayActive(d.document)) return false;
  var toast = typeof d.showToast === "function" ? d.showToast : showToast;
  var translate = typeof d.t === "function" ? d.t : t;
  var segmentLabel = joinNames(names || []);
  var durationLabel =
    typeof d.durationSec === "number" && d.durationSec > 0
      ? (typeof formatSegmentDuration === "function" ? formatSegmentDuration(d.durationSec) : "")
      : "";
  var undoEnabled = canUndo && readCfg("enableSponsorBlockUndoSkip") !== false;
  var key = undoEnabled ? "sponsorblock.toasts.skippingUndo" : "sponsorblock.toasts.skipping";
  var msg = translate(key, { segment: segmentLabel, duration: durationLabel });
  if (!msg || msg === key) {
    var durPart = durationLabel ? " (" + durationLabel + ")" : "";
    msg = undoEnabled
      ? "Skipped " + segmentLabel + durPart + " \u00b7 Press Left/Back to Undo"
      : "Skipped " + segmentLabel + durPart;
  } else if (durationLabel && msg.indexOf(durationLabel) === -1) {
    msg = msg + " (" + durationLabel + ")";
  }
  if (typeof toast === "function") {
    toast(translate("app.name"), msg);
  } else {
    var windowMs =
      typeof d.windowMs === "number" && d.windowMs > 0 ? d.windowMs : (typeof getUndoWindowMs === "function" ? getUndoWindowMs(readCfg) : 5000);
    mountSkipNoticeHud(msg, {
      document: d.document,
      windowMs: windowMs,
      mode: undoEnabled ? "undo" : "info",
      setTimeout: d.setTimeout,
      clearTimeout: d.clearTimeout,
    });
  }
  return true;
}

export function showUndoToast(names, deps) {
  var d = deps || {};
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  if (readCfg("enableSponsorBlockToasts") === false) return false;
  var toast = typeof d.showToast === "function" ? d.showToast : showToast;
  var translate = typeof d.t === "function" ? d.t : t;
  var segmentLabel = joinNames(names || []);
  var key = "sponsorblock.toasts.undone";
  var msg = translate(key, { segment: segmentLabel });
  if (!msg || msg === key) {
    msg = d.canReskip
      ? "Undid " + segmentLabel + " \u00b7 Press Right to Reskip"
      : "Undid " + segmentLabel;
  }
  if (typeof toast === "function") {
    toast(translate("app.name"), msg);
  } else {
    var windowMs =
      typeof d.windowMs === "number" && d.windowMs > 0 ? d.windowMs : (typeof getUndoWindowMs === "function" ? getUndoWindowMs(readCfg) : 5000);
    mountSkipNoticeHud(msg, {
      document: d.document,
      windowMs: windowMs,
      mode: d.canReskip ? "reskip" : "info",
      setTimeout: d.setTimeout,
      clearTimeout: d.clearTimeout,
    });
  }
  return true;
}

export function showReskipToast(names, deps) {
  var d = deps || {};
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  if (readCfg("enableSponsorBlockToasts") === false) return false;
  var toast = typeof d.showToast === "function" ? d.showToast : showToast;
  var translate = typeof d.t === "function" ? d.t : t;
  var segmentLabel = joinNames(names || []);
  var durationLabel =
    typeof d.durationSec === "number" && d.durationSec > 0
      ? (typeof formatSegmentDuration === "function" ? formatSegmentDuration(d.durationSec) : "")
      : "";
  var durPart = durationLabel ? " (" + durationLabel + ")" : "";
  var key = "sponsorblock.toasts.reskipped";
  var msg = translate(key, { segment: segmentLabel, duration: durationLabel });
  if (!msg || msg === key) {
    msg = "Reskipped " + segmentLabel + durPart;
  }
  if (typeof toast === "function") {
    toast(translate("app.name"), msg);
  } else {
    var windowMs =
      typeof d.windowMs === "number" && d.windowMs > 0 ? d.windowMs : (typeof getUndoWindowMs === "function" ? getUndoWindowMs(readCfg) : 5000);
    mountSkipNoticeHud(msg, {
      document: d.document,
      windowMs: windowMs,
      mode: "reskipped",
      setTimeout: d.setTimeout,
      clearTimeout: d.clearTimeout,
    });
  }
  return true;
}

export function showMutePill(categoryLabel, remainingSec, docOverride) {
  var doc = getDoc(docOverride);
  if (!doc || !doc.body || typeof doc.createElement !== "function") return null;

  var el = typeof doc.getElementById === "function" ? doc.getElementById(MUTE_HUD_ID) : null;
  if (!el) {
    el = doc.createElement("div");
    el.id = MUTE_HUD_ID;
    el.className = "axotube-sb-mute-pill";
    if (typeof el.setAttribute === "function") {
      el.setAttribute("role", "status");
    }
    if (el.style) {
      el.style.position = "fixed";
      el.style.top = "32px";
      el.style.right = "48px";
      el.style.padding = "8px 16px";
      el.style.borderRadius = "999px";
      el.style.backgroundColor = "rgba(18, 18, 22, 0.86)";
      el.style.border = "1px solid rgba(255, 255, 255, 0.2)";
      el.style.color = "#ffffff";
      el.style.fontFamily = '"YouTube Sans", Roboto, Arial, sans-serif';
      el.style.fontSize = "18px";
      el.style.fontWeight = "500";
      el.style.lineHeight = "1.2";
      el.style.pointerEvents = "none";
      el.style.zIndex = "99989";
    }
    if (typeof doc.body.appendChild === "function") {
      doc.body.appendChild(el);
    }
  }

  var label = categoryLabel || "Segment";
  var rem = typeof remainingSec === "number" && isFinite(remainingSec) && remainingSec > 0
    ? Math.ceil(remainingSec)
    : 0;
  el.textContent = rem > 0 ? "Muted " + label + " \u00b7 Unmutes in " + rem + "s" : "Muted " + label;
  return el;
}

export function hideMutePill(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc || typeof doc.getElementById !== "function") return false;
  var existing = doc.getElementById(MUTE_HUD_ID);
  if (existing && existing.parentNode && typeof existing.parentNode.removeChild === "function") {
    existing.parentNode.removeChild(existing);
    return true;
  }
  return false;
}

export function mountFullSponsorBadge() {
  return null;
}

export function unmountFullSponsorBadge(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc || typeof doc.getElementById !== "function") return false;
  var existing = doc.getElementById(FULL_BADGE_ID);
  if (existing && existing.parentNode && typeof existing.parentNode.removeChild === "function") {
    existing.parentNode.removeChild(existing);
    return true;
  }
  return false;
}

export function syncFullSponsorBadge(hasFullSponsor, docOverride, deps) {
  var d = deps || {};
  var doc = getDoc(docOverride !== undefined ? docOverride : d.document);
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  unmountFullSponsorBadge(doc);
  if (
    !hasFullSponsor ||
    !readCfg("enableSponsorBlock") ||
    readCfg("enableSponsorBlockFullBadge") !== true ||
    !isOnWatchPage(d.window, doc)
  ) {
    return null;
  }
  var toast = typeof d.showToast === "function" ? d.showToast : showToast;
  var translate = typeof d.t === "function" ? d.t : t;
  var label = typeof translate === "function" ? translate("sponsorblock.fullSponsorBadge") : "";
  if (!label || label === "sponsorblock.fullSponsorBadge") {
    label = "Sponsored Video";
  }
  if (typeof toast === "function") {
    try {
      toast(translate("app.name") || "AxoTube", label);
    } catch (e) {}
  }
  return null;
}

// Handles Back (10009) or Left (37, within undo window when no overlay is open) to undo a skip,
// and Right (39, within reskip window right after undo) to reskip the undone segment.
// Returns true if the keypress was consumed.
export function handleUndoKeyPress(event, handler, deps) {
  if (!event || !handler) return false;
  var d = deps || {};
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  var code = event.keyCode;
  if (code !== KEY_BACK && code !== KEY_LEFT && code !== KEY_RIGHT) return false;
  if (typeof isTextInputActive === "function" && isTextInputActive(event, d.document)) return false;
  if (!isOnWatchPage(d.window, d.document)) return false;
  if (isOverlayOpen(d.document)) return false;

  var nowMs = typeof d.now === "function" ? d.now() : Date.now();
  var windowMs = (typeof getUndoWindowMs === "function" ? getUndoWindowMs(readCfg) : 5000);

  if (code === KEY_RIGHT) {
    var undoneRec = handler.lastUndoneSegment || null;
    if (!undoneRec || typeof handler.reskipLastSegment !== "function") return false;
    if (!isWithinUndoWallWindow(undoneRec, nowMs, windowMs)) return false;
    return !!handler.reskipLastSegment();
  }

  if (code === KEY_LEFT) {
    if (readCfg("enableSponsorBlockUndoSkip") === false) return false;
    var lastRec = handler.lastSkippedSegment || null;
    if (!isWithinUndoWallWindow(lastRec, nowMs, windowMs)) {
      return false;
    }
    return !!handler.tryUndoLastSkip({ fromLeftKey: true });
  }

  // KEY_BACK
  return !!handler.tryUndoLastSkip({ fromLeftKey: false });
}

// Votes on the most recently skipped segment (1 = upvote, 0 = downvote) with toast feedback.
export function voteLastSkippedSegment(voteType, deps) {
  var d = deps || {};
  var toast = typeof d.showToast === "function" ? d.showToast : showToast;
  var translate = typeof d.t === "function" ? d.t : t;
  var voteFn = typeof d.voteOnSegment === "function" ? d.voteOnSegment : voteOnSegment;
  var handler =
    d.handler || (typeof getSponsorBlock === "function" ? getSponsorBlock() : null);

  var target = (handler && (handler.lastVotableSegment || handler.lastSkippedSegment)) || null;
  if (!target || !target.uuid) {
    var noSegMsg = translate("sponsorblock.toasts.noSkipToVote");
    if (!noSegMsg || noSegMsg === "sponsorblock.toasts.noSkipToVote") {
      noSegMsg = "No recent SponsorBlock skip to vote on";
    }
    toast(translate("app.name") || "AxoTube", noSegMsg);
    return Promise.resolve({ ok: false, reason: "no_segment" });
  }

  var type = Number(voteType) === 1 ? 1 : 0;
  return voteFn(target.uuid, type, d).then(function (result) {
    if (result && result.ok) {
      var key = type === 1 ? "sponsorblock.toasts.upvoted" : "sponsorblock.toasts.downvoted";
      var msg = translate(key);
      if (!msg || msg === key) {
        msg = type === 1 ? "Upvoted last skipped segment" : "Downvoted last skipped segment";
      }
      toast(translate("app.name") || "AxoTube", msg);
    } else {
      var errMsg = translate("sponsorblock.toasts.voteFailed");
      if (!errMsg || errMsg === "sponsorblock.toasts.voteFailed") {
        errMsg = "Could not submit SponsorBlock vote";
      }
      toast(translate("app.name") || "AxoTube", errMsg);
    }
    return result;
  });
}
