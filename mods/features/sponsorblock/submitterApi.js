// SponsorBlock segment submission API & formatting helpers.
// Strictly ES5 / Chromium 38-47 safe. Zero em-dashes.
import { showToast } from "../../ui/ytUI.js";
import { t } from "../../translations/t.js";
import { getOrCreateSponsorBlockUserId } from "./fetcher.js";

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

export function formatSec(seconds) {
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

export function isValidCategory(category) {
  for (var i = 0; i < SUBMIT_CATEGORIES.length; i++) {
    if (SUBMIT_CATEGORIES[i].id === category) return true;
  }
  return false;
}

export function categoryLabel(category) {
  for (var i = 0; i < SUBMIT_CATEGORIES.length; i++) {
    if (SUBMIT_CATEGORIES[i].id === category) return SUBMIT_CATEGORIES[i].label;
  }
  return String(category || "");
}

export function postJson(url, payload, fetchOverride) {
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
          }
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

export function submitSponsorSegmentRequest(videoId, startTime, endTime, category, opts) {
  var o = opts || {};
  var toastFn = typeof o.showToast === "function" ? o.showToast : showToast;
  var vid = typeof videoId === "string" ? videoId.trim() : "";
  var start = Number(startTime);
  var end = Number(endTime);

  if (!vid || !isFinite(start) || !isFinite(end) || start < 0 || end <= start || !isValidCategory(category)) {
    if (typeof toastFn === "function" && !o.silent) {
      toastFn("SponsorBlock", t("sponsorblock.submitInvalid", "Invalid segment times or category"));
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
      if (typeof o.onSubmitted === "function") o.onSubmitted(o.document);
      if (typeof toastFn === "function" && !o.silent) {
        toastFn(
          "SponsorBlock",
          "Submitted " + categoryLabel(category) + " (" + formatSec(start) + " - " + formatSec(end) + ")"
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
    }
  );
}
