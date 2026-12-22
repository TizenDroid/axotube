// Pure stream-error, SABR, attestation, restriction, and live-edge detectors (ES5-safe).
import { getCurrentTime } from "../../shared/player/controller.js";

export var TV_ERROR_OVERLAY_SELECTOR = "ytlr-error-screen-renderer, ytlr-player-error-message-renderer, ytlr-player-error-renderer";
export var LIVE_EDGE_WINDOW_SEC = 30;
export var RESTRICTION_TEXT =
  /age[- ]restricted|sign in to confirm your age|not available in your country|region[- ]blocked|country|members[- ]only|join this channel|private video|video is private|copyright|removed by the uploader/i;

// Parses YouTube TV StatsForNerds debug_info string, e.g.:
// "USDAI, SABR, vd:gp, wa, s:4 t:118.57 b:112.000-133.333 P"
export function parseSabrDebugInfo(player) {
  var info = {
    isSabr: false,
    isUsdai: false,
    isSsap: false,
    hasAttestationError: false,
    bufferStart: null,
    bufferEnd: null,
    raw: "",
  };
  if (!player || typeof player.getStatsForNerds !== "function") return info;
  var stats = null;
  try {
    stats = player.getStatsForNerds();
  } catch (e) {
    return info;
  }
  if (!stats || typeof stats !== "object") return info;
  var dbg = typeof stats.debug_info === "string" ? stats.debug_info : "";
  info.raw = dbg;
  if (/\bSABR\b/i.test(dbg)) info.isSabr = true;
  if (/\bUSDAI\b/i.test(dbg)) info.isUsdai = true;
  if (/\bSSAP\b/i.test(dbg)) info.isSsap = true;
  if (/ATTESTATION_REQUIRED|#457|UNPLAYABLE/i.test(dbg)) info.hasAttestationError = true;
  var bMatch = /b:(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)/.exec(dbg);
  if (bMatch) {
    info.bufferStart = Number(bMatch[1]);
    info.bufferEnd = Number(bMatch[2]);
  }
  return info;
}

// Observes recent HTTP 200 &sabr=1 / videoplayback resource entries to detect
// silent SABR stalls before YouTube's fatal QR error screen triggers.
export function countRecentSabrHttp200(nowMs, windowMs) {
  var win = typeof window !== "undefined" ? window : null;
  var perf = (win && win.performance) || (typeof performance !== "undefined" ? performance : null);
  if (!perf || typeof perf.getEntriesByType !== "function") {
    return { count: 0, expiringSoon: false };
  }
  var entries;
  try {
    entries = perf.getEntriesByType("resource");
  } catch (e) {
    return { count: 0, expiringSoon: false };
  }
  if (!entries || typeof entries.length !== "number" || !entries.length) {
    return { count: 0, expiringSoon: false };
  }
  var winMs = typeof windowMs === "number" && windowMs > 0 ? windowMs : 30000;
  var perfNow = typeof perf.now === "function" ? perf.now() : 0;
  var epochSec = (typeof nowMs === "number" ? nowMs : Date.now()) / 1000;
  var count = 0;
  var expiringSoon = false;
  var startIdx = Math.max(0, entries.length - 60);
  for (var i = startIdx; i < entries.length; i++) {
    var entry = entries[i];
    if (!entry || typeof entry.name !== "string") continue;
    var name = entry.name;
    if (name.indexOf("videoplayback") === -1) continue;
    var isSabrReq = name.indexOf("sabr=1") !== -1 || name.indexOf("ump=1") !== -1;
    var expMatch = /[?&]expire=(\d+)/.exec(name);
    if (expMatch) {
      var expSec = Number(expMatch[1]);
      if (isFinite(expSec) && expSec > 0 && expSec - epochSec <= 300) {
        expiringSoon = true;
      }
    }
    if (!isSabrReq) continue;
    var endTime = typeof entry.responseEnd === "number" ? entry.responseEnd : entry.startTime || 0;
    if (perfNow > 0 && perfNow - endTime > winMs) continue;
    var status = entry.responseStatus;
    var looksHttp200 =
      status === 200 ||
      ((status === undefined || status === 0) &&
        ((typeof entry.transferSize === "number" && entry.transferSize > 0) ||
          (typeof entry.encodedBodySize === "number" && entry.encodedBodySize > 0) ||
          (typeof entry.duration === "number" && entry.duration > 0)));
    if (looksHttp200) count++;
  }
  return { count: count, expiringSoon: expiringSoon };
}

export function getBufferedAhead(video, ct) {
  if (!video || !video.buffered || typeof video.buffered.length !== "number") return 0;
  try {
    for (var i = 0; i < video.buffered.length; i++) {
      var s = video.buffered.start(i);
      var e = video.buffered.end(i);
      if (ct >= s - 0.5 && ct <= e) {
        return Math.max(0, e - ct);
      }
    }
  } catch (e) {}
  return 0;
}

export function detectAttestationOrWebOs457(player, doc) {
  var dbg = parseSabrDebugInfo(player);
  if (dbg.hasAttestationError) return true;
  if (player && typeof player.getPlayerStateObject === "function") {
    try {
      var st = player.getPlayerStateObject();
      if (st && (st.errorCode === 457 || /ATTESTATION_REQUIRED|457/i.test(String(st.errorMessage || "")))) {
        return true;
      }
    } catch (e) {}
  }
  if (doc && typeof doc.querySelector === "function") {
    try {
      var el = doc.querySelector(TV_ERROR_OVERLAY_SELECTOR);
      var txt = el ? String(el.textContent || "") : "";
      if (/ATTESTATION_REQUIRED|#?457|sign in to confirm/i.test(txt)) {
        return true;
      }
    } catch (e2) {}
  }
  return false;
}

export function detectAdblockEnforcementError(player, doc) {
  if (player && typeof player.getPlayerResponse === "function") {
    try {
      var resp = player.getPlayerResponse();
      var ps = resp && resp.playabilityStatus;
      if (ps) {
        var psText = "";
        if (typeof ps.reason === "string") psText += " " + ps.reason;
        if (ps.errorScreen) {
          try { psText += " " + JSON.stringify(ps.errorScreen); } catch (eJson) {}
        }
        if (psText.indexOf("answer/3037019") !== -1 || /ad\s*blockers?\s+(are\s+)?not\s+allowed|violates.*terms/i.test(psText)) {
          return true;
        }
      }
    } catch (eResp) {}
  }
  if (doc && typeof doc.querySelector === "function") {
    try {
      var el = doc.querySelector(TV_ERROR_OVERLAY_SELECTOR);
      var txt = el ? String(el.textContent || "") : "";
      if (txt.indexOf("answer/3037019") !== -1 || /ad\s*blockers?\s+(are\s+)?not\s+allowed/i.test(txt)) {
        return true;
      }
    } catch (eDom) {}
  }
  return false;
}

export function isRestrictedError(player, doc) {
  if (player && typeof player.getPlayerResponse === "function") {
    try {
      var resp = player.getPlayerResponse();
      var ps = resp && resp.playabilityStatus;
      if (ps) {
        var psText = "";
        if (typeof ps.reason === "string") psText += " " + ps.reason;
        if (ps.errorScreen) {
          try { psText += " " + JSON.stringify(ps.errorScreen); } catch (eJson) {}
        }
        if (RESTRICTION_TEXT.test(psText)) return true;
      }
    } catch (eResp) {}
  }
  if (doc && typeof doc.querySelector === "function") {
    try {
      var el = doc.querySelector(TV_ERROR_OVERLAY_SELECTOR);
      var txt = el ? String(el.textContent || "") : "";
      if (RESTRICTION_TEXT.test(txt)) return true;
    } catch (eDom) {}
  }
  return false;
}

export function getSeekableEndSec(video) {
  if (!video || !video.seekable) return NaN;
  try {
    if (typeof video.seekable.length === "number" && video.seekable.length > 0) {
      var end = video.seekable.end(video.seekable.length - 1);
      return typeof end === "number" && isFinite(end) ? end : NaN;
    }
  } catch (e) {}
  return NaN;
}

export function isLiveStreamVideo(video, player) {
  if (video && video.duration === Infinity) return true;
  if (player && typeof player.getVideoData === "function") {
    try {
      var data = player.getVideoData();
      if (data && data.isLive === true) return true;
    } catch (e) {}
  }
  return false;
}

export function isAtLiveEdge(video, player) {
  if (!isLiveStreamVideo(video, player)) return false;
  var end = getSeekableEndSec(video);
  var ct = getCurrentTime({ video: video });
  if (!isFinite(end) || typeof ct !== "number" || !isFinite(ct)) return true;
  return end - ct <= LIVE_EDGE_WINDOW_SEC;
}
