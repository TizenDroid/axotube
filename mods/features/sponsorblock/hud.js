import { getSponsorBlock } from "../../core/runtimeState.js";
// SponsorBlock HUD: Undo Skip toast & Left/Back key capture, Full-Sponsor badge,
// and TV segment upvote/downvote feedback. ES5 / Chromium 38-47 safe.
import { configRead } from "../../config.js";
import { showToast } from "../../ui/ytUI.js";
import { t } from "../../translations/t.js";
import { hasOpenOverlayInDom, isWatchPageActive, isTextInputActive } from "../../shared/ytSelectors.js";
import { voteOnSegment } from "./fetcher.js";
import { joinNames, isWithinUndoWallWindow } from "./skipper.js";

export var FULL_BADGE_ID = "axo-sb-full-badge";
export var KEY_LEFT = 37;
export var KEY_BACK = 10009;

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

function applyBadgeStyles(el, styles) {
  if (!el || !el.style) return;
  var keys = Object.keys(styles);
  for (var i = 0; i < keys.length; i++) {
    el.style[keys[i]] = styles[keys[i]];
  }
}

export function isOverlayOpen(docOverride) {
  var doc = getDoc(docOverride);
  if (!doc) return false;
  if (typeof hasOpenOverlayInDom === "function") {
    return hasOpenOverlayInDom(doc);
  }
  return false;
}

export function showSkipToast(names, canUndo, deps) {
  var d = deps || {};
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  if (readCfg("enableSponsorBlockToasts") === false) return false;
  var toast = typeof d.showToast === "function" ? d.showToast : showToast;
  var translate = typeof d.t === "function" ? d.t : t;
  var segmentLabel = joinNames(names || []);
  var undoEnabled = canUndo && readCfg("enableSponsorBlockUndoSkip") !== false;
  var msg = undoEnabled
    ? translate("sponsorblock.toasts.skippingUndo", { segment: segmentLabel })
    : translate("sponsorblock.toasts.skipping", { segment: segmentLabel });
  if (undoEnabled && (!msg || msg === "sponsorblock.toasts.skippingUndo")) {
    msg = "Skipping " + segmentLabel + " - Press Left to Undo";
  }
  toast(translate("app.name"), msg);
  return true;
}

export function showUndoToast(names, deps) {
  var d = deps || {};
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  if (readCfg("enableSponsorBlockToasts") === false) return false;
  var toast = typeof d.showToast === "function" ? d.showToast : showToast;
  var translate = typeof d.t === "function" ? d.t : t;
  toast(
    translate("app.name"),
    translate("sponsorblock.toasts.undone", { segment: joinNames(names || []) }),
  );
  return true;
}

export function mountFullSponsorBadge(docOverride, deps) {
  var d = deps || {};
  var doc = getDoc(docOverride !== undefined ? docOverride : d.document);
  if (!doc || typeof doc.createElement !== "function") return null;
  if (typeof doc.getElementById === "function") {
    var existing = doc.getElementById(FULL_BADGE_ID);
    if (existing) return existing;
  }
  var host = doc.body || doc.documentElement;
  if (!host || typeof host.appendChild !== "function") return null;

  var translate = typeof d.t === "function" ? d.t : t;
  var label = typeof translate === "function" ? translate("sponsorblock.fullSponsorBadge") : "";
  if (!label || label === "sponsorblock.fullSponsorBadge") {
    label = "Sponsored Video";
  }

  var badge = doc.createElement("div");
  badge.id = FULL_BADGE_ID;
  if (typeof badge.setAttribute === "function") {
    badge.setAttribute("role", "status");
    badge.setAttribute("aria-label", label);
    badge.setAttribute("data-axotube-sb-badge", "full");
  }
  badge.textContent = label;
  applyBadgeStyles(badge, {
    position: "fixed",
    top: "36px",
    left: "48px",
    zIndex: "99990",
    padding: "8px 16px",
    borderRadius: "8px",
    backgroundColor: "rgba(18, 18, 18, 0.86)",
    border: "1px solid rgba(0, 212, 0, 0.75)",
    borderLeft: "4px solid #00d400",
    color: "#ffffff",
    fontFamily: '"YouTube Sans", Roboto, Arial, sans-serif',
    fontSize: "18px",
    fontWeight: "600",
    letterSpacing: "0.02em",
    lineHeight: "1.2",
    boxShadow: "0 4px 16px rgba(0, 0, 0, 0.5)",
    pointerEvents: "none",
  });
  host.appendChild(badge);
  return badge;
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
  if (
    !hasFullSponsor ||
    !readCfg("enableSponsorBlock") ||
    readCfg("enableSponsorBlockFullBadge") === false ||
    !isOnWatchPage(d.window, doc)
  ) {
    unmountFullSponsorBadge(doc);
    return null;
  }
  return mountFullSponsorBadge(doc, d);
}

// Handles Back (10009) or Left (37, within 5s window when no overlay is open) to undo a skip.
// Returns true if the keypress was consumed.
export function handleUndoKeyPress(event, handler, deps) {
  if (!event || !handler) return false;
  var d = deps || {};
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  var code = event.keyCode;
  if (code !== KEY_BACK && code !== KEY_LEFT) return false;
  if (typeof isTextInputActive === "function" && isTextInputActive(event, d.document)) return false;
  if (!isOnWatchPage(d.window, d.document)) return false;
  if (isOverlayOpen(d.document)) return false;

  if (code === KEY_LEFT) {
    if (readCfg("enableSponsorBlockUndoSkip") === false) return false;
    var lastRec = handler.lastSkippedSegment || null;
    if (!isWithinUndoWallWindow(lastRec, typeof d.now === "function" ? d.now() : Date.now())) {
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
    toast(translate("app.name") || "axotube", noSegMsg);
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
      toast(translate("app.name") || "axotube", msg);
    } else {
      var errMsg = translate("sponsorblock.toasts.voteFailed");
      if (!errMsg || errMsg === "sponsorblock.toasts.voteFailed") {
        errMsg = "Could not submit SponsorBlock vote";
      }
      toast(translate("app.name") || "axotube", errMsg);
    }
    return result;
  });
}
