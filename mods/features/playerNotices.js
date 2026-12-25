import { scheduleInterval } from "../shared/scheduler.js";
import { dropItemsWithKey } from "./ads/rules.js";
import { configRead } from "../config.js";

// Player and watch-page notices: paid-promotion overlay, end-screen cards,
// the "you there" prompt and sign-in reminders.
export function applyPlayerNotices(r, flags) {
  if (r.paidContentOverlay && !flags.paidPromo) r.paidContentOverlay = null;
  if (r.endscreen && flags.hideEndScreens) r.endscreen = null;
  if (r.messages && Array.isArray(r.messages) && flags.youThere) {
    r.messages = r.messages.filter(function (msg) {
      return !(msg && msg.youThereRenderer);
    });
  }
}

export function applySigninPromptFilter(list, key, flags) {
  if (flags.signin) return list;
  return dropItemsWithKey(list, key);
}

var youThereKeepaliveTimer = null;
var YOU_THERE_KEEPALIVE_MS = 60000;

function isVideoActivelyPlaying(doc) {
  if (!doc || typeof doc.querySelector !== "function") return false;
  var video = null;
  try {
    video = doc.querySelector("video");
  } catch (e) {
    return false;
  }
  if (!video) return false;
  return !video.paused && !video.ended;
}

export function refreshYouThereActivity(opts) {
  var o = opts || {};
  var w = o.window || (typeof window !== "undefined" ? window : null);
  var d = o.document || (w && w.document) || (typeof document !== "undefined" ? document : null);
  var enabled =
    typeof o.enabled === "boolean"
      ? o.enabled
      : !!configRead("enableYouThereRenderer");
  if (!enabled || !w || !isVideoActivelyPlaying(d)) return false;
  var now = Date.now ? Date.now() : new Date().getTime();
  try {
    w._lact = now;
  } catch (e) {
    return false;
  }
  return true;
}

export function initYouThereActivityKeepalive(opts) {
  if (youThereKeepaliveTimer !== null) return true;
  var o = opts || {};
  var intervalMs =
    typeof o.intervalMs === "number" && o.intervalMs > 0
      ? o.intervalMs
      : YOU_THERE_KEEPALIVE_MS;
  var setIntervalFn =
    typeof o.setInterval === "function"
      ? o.setInterval
      : typeof setInterval === "function"
        ? setInterval
        : null;
  if (!setIntervalFn) return false;
  if (typeof o.setInterval === "function") {
    youThereKeepaliveTimer = setIntervalFn(function () {
      refreshYouThereActivity(o);
    }, intervalMs);
    if (youThereKeepaliveTimer && typeof youThereKeepaliveTimer.unref === "function") {
      try { youThereKeepaliveTimer.unref(); } catch (e) {}
    }
  } else if (typeof scheduleInterval === "function") {
    youThereKeepaliveTimer = scheduleInterval(intervalMs, function () {
      refreshYouThereActivity(o);
    }, { label: "playerNotices:youThereKeepalive" });
  } else {
    youThereKeepaliveTimer = setIntervalFn(function () {
      refreshYouThereActivity(o);
    }, intervalMs);
    if (youThereKeepaliveTimer && typeof youThereKeepaliveTimer.unref === "function") {
      try { youThereKeepaliveTimer.unref(); } catch (e) {}
    }
  }
  return true;
}

export function destroyYouThereActivityKeepalive(opts) {
  if (youThereKeepaliveTimer === null) return;
  if (typeof youThereKeepaliveTimer === "function") {
    try {
      youThereKeepaliveTimer();
    } catch (e) {}
  } else {
    var clearIntervalFn =
      opts && typeof opts.clearInterval === "function"
        ? opts.clearInterval
        : typeof clearInterval === "function"
          ? clearInterval
          : null;
    if (clearIntervalFn) {
      try {
        clearIntervalFn(youThereKeepaliveTimer);
      } catch (e) {}
    }
  }
  youThereKeepaliveTimer = null;
}
