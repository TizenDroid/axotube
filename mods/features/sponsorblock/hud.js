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
  if (typeof isWatchPageActive === "function") {
    return isWatchPageActive(win, doc);
  }
  if (!win || !win.location) return false;
  var hash = String(win.location.hash || "");
  return /^#\/watch(?:[?&]|$)/i.test(hash) && /[?&]v=[^&]+/.test(hash);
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
    msg = "Skipping " + segmentLabel + " — Press Left to Undo";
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
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  if (readCfg("enableSponsorBlockFullBadge") === false || !isOnWatchPage(d.window, docOverride)) {
    unmountFullSponsorBadge(docOverride);
    return null;
  }
  var doc = getDoc(docOverride);
  if (!doc || typeof doc.createElement !== "function") return null;
  var existing = typeof doc.getElementById === "function" ? doc.getElementById(FULL_BADGE_ID) : null;
  if (existing) return existing;

  var translate = typeof d.t === "function" ? d.t : t;
  var label = translate("sponsorblock.badges.fullSponsor");
  if (!label || label === "sponsorblock.badges.fullSponsor") {
    label = "Sponsored Video";
  }

  var badge = doc.createElement("div");
  badge.id = FULL_BADGE_ID;
  badge.className = "axo-sb-full-badge";
  badge.textContent = label;
  if (badge.style) {
    badge.style.position = "fixed";
    badge.style.top = "24px";
    badge.style.left = "28px";
    badge.style.zIndex = "9998";
    badge.style.padding = "5px 12px";
    badge.style.borderRadius = "4px";
    badge.style.backgroundColor = "rgba(0, 212, 0, 0.22)";
    badge.style.border = "1px solid rgba(0, 212, 0, 0.65)";
    badge.style.color = "#eaffea";
    badge.style.fontSize = "14px";
    badge.style.fontWeight = "600";
    badge.style.letterSpacing = "0.02em";
    badge.style.pointerEvents = "none";
  }

  var host = doc.body || doc.documentElement;
  if (host && typeof host.appendChild === "function") {
    host.appendChild(badge);
    return badge;
  }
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
  var readCfg = typeof d.configRead === "function" ? d.configRead : configRead;
  if (hasFullSponsor && readCfg("enableSponsorBlockFullBadge") !== false && isOnWatchPage(d.window, docOverride)) {
    return mountFullSponsorBadge(docOverride, d);
  }
  unmountFullSponsorBadge(docOverride);
  return null;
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
    d.handler || (typeof window !== "undefined" && window.sponsorblock ? window.sponsorblock : null);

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
