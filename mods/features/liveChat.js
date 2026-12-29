// Desktop Live Chat side panel for YouTube TV live streams.
// Bootstraps via WEB /youtubei/v1/next (TVHTML5 strips liveChatRenderer) and
// polls /youtubei/v1/live_chat/get_live_chat with Top chat / Live chat switching.
// Strictly ES5 / Chromium 47+ safe JS and CSS. Zero innerHTML on untrusted chat data.

import { configRead, configChangeEmitter } from "../config.js";
import { setStyle, removeStyle } from "../shared/styleManager.js";
import { scheduleInterval, scheduleTimeout } from "../shared/scheduler.js";
import { subscribeRoute, subscribeVisibility } from "../shared/eventBus.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import {
  getCurrentVideo,
  getCurrentVideoId,
  onWatchLeave,
  onVideoChange,
} from "../shared/playerLifecycle.js";
import {
  queryOne,
  isElementClosingOrHidden,
  isPlayerControlsVisible,
  isWatchPageActive,
  hasOpenOverlayInDom,
} from "../shared/ytSelectors.js";
import { createDepResolver } from "../shared/featureDeps.js";
import { registerResponseHook } from "../shared/responsePipeline.js";

import { buildWebContext as buildSharedWebContext } from "../shared/innertubeClient.js";
import {
  MAX_LIVE_CHAT_MESSAGES,
  MAX_BATCH_MESSAGES,
  LIVE_CHAT_OVERLAY_ID,
  LIVE_CHAT_TOGGLE_ID,
  LIVE_CHAT_STYLE_ID,
  BANNER_ID,
  STATUS_ID,
  MESSAGES_ID,
  SWITCH_BTN_ID,
  TITLE_ID,
  CLOSE_BTN_ID,
  RETRY_BTN_ID,
  WEB_CLIENT_NAME,
  WEB_CLIENT_VERSION,
  REQUEST_TIMEOUT_MS,
  MIN_POLL_MS,
  MAX_POLL_MS,
  DEFAULT_POLL_MS,
  MAX_CONSECUTIVE_ERRORS,
  CONTROLS_CHECK_INTERVAL_MS,
  NEAR_BOTTOM_PX,
  KEY_C,
  KEY_ESC,
  KEY_ENTER,
  KEY_LEFT,
  KEY_UP,
  KEY_RIGHT,
  KEY_DOWN,
  KEY_PAGE_UP,
  KEY_PAGE_DOWN,
  KEY_BLUE,
  KEY_CH_UP,
  KEY_CH_DOWN,
  KEY_WEBOS_BACK,
  KEY_TIZEN_BACK,
  LIVE_CHAT_CSS,
} from "./liveChat/styles.js";
import {
  trimText,
  clearNode,
  isArray,
  clampPollMs,
  isTrustedChatMediaHost,
  normalizeSafeImageUrl,
  pickThumbnailUrl,
  extractSimpleOrRunsText,
  parseMessageRuns,
  parseAuthorBadges,
  parseRankChip,
  parseTextMessageRenderer,
  argbIntToCssRgba,
  extractLiveChatContinuation,
  isReplayLiveChatResponse,
  extractLiveChatSwitchTokens,
  extractNextPollInfo,
  parseLiveChatAction,
} from "./liveChat/parser.js";

export {
  MAX_LIVE_CHAT_MESSAGES,
  LIVE_CHAT_OVERLAY_ID,
  LIVE_CHAT_TOGGLE_ID,
  LIVE_CHAT_STYLE_ID,
  argbIntToCssRgba,
  extractLiveChatContinuation,
  extractLiveChatSwitchTokens,
  parseLiveChatAction,
};

var initialized = false;
var activeDeps = null;
var panelOpen = false;
var panelEl = null;
var toggleEl = null;
var bannerEl = null;
var statusEl = null;
var messagesEl = null;
var switchBtnEl = null;
var closeBtnEl = null;
var retryBtnEl = null;
var titleEl = null;

var activeVideoId = null;
var continuationToken = null;
var isReplayMode = false;
var switchTokens = [];
var pendingSwitchIndex = -1;
var errorCount = 0;
var chatDisabled = false;
var activeXhr = null;
var cancelPollTimer = null;
var stopControlsTimer = null;
var lastCheckedNonLiveVideoId = null;
var messageOrder = [];
var messageNodesById = Object.create(null);
var syntheticSeq = 1;
var lastKnownLive = false;
var liveVideoIds = Object.create(null);
var unsubResponseHook = null;

var boundConfigEmitter = null;
var configListener = null;
var unsubRoute = null;
var unsubVisibility = null;
var unsubWatchLeave = null;
var unsubVideoChange = null;
var unsubKey = null;
var attachedVideo = null;
var videoPlayListener = null;
var videoPauseListener = null;
var videoSeekedListener = null;

function getDefaultDeps() {
  return {
    window: typeof window !== "undefined" ? window : null,
    document: typeof document !== "undefined" ? document : null,
    configRead: configRead,
    configChangeEmitter: configChangeEmitter,
    getCurrentVideo: getCurrentVideo,
    getCurrentVideoId: getCurrentVideoId,
    setStyle: setStyle,
    removeStyle: removeStyle,
    scheduleInterval: scheduleInterval,
    scheduleTimeout: scheduleTimeout,
    subscribeRoute: subscribeRoute,
    subscribeVisibility: subscribeVisibility,
    onWatchLeave: onWatchLeave,
    onVideoChange: onVideoChange,
    registerKeyHandler: registerKeyHandler,
    isWatchPageActive: isWatchPageActive,
    isPlayerControlsVisible: isPlayerControlsVisible,
    queryOne: queryOne,
    isElementClosingOrHidden: isElementClosingOrHidden,
    hasOpenOverlayInDom: typeof hasOpenOverlayInDom === "function" ? hasOpenOverlayInDom : null,
    createXHR: null,
  };
}

var resolveDeps = createDepResolver(getDefaultDeps, function () {
  return activeDeps;
});

function hasClass(el, cls) {
  if (!el) return false;
  if (el.classList && typeof el.classList.contains === "function") {
    return el.classList.contains(cls);
  }
  var s = " " + String(el.className || "") + " ";
  return s.indexOf(" " + cls + " ") !== -1;
}

function addClass(el, cls) {
  if (!el || hasClass(el, cls)) return;
  if (el.classList && typeof el.classList.add === "function") {
    el.classList.add(cls);
    return;
  }
  el.className = el.className ? el.className + " " + cls : cls;
}

function removeClass(el, cls) {
  if (!el) return;
  if (el.classList && typeof el.classList.remove === "function") {
    el.classList.remove(cls);
    return;
  }
  var s = " " + String(el.className || "") + " ";
  el.className = s.replace(" " + cls + " ", " ").replace(/^\s+|\s+$/g, "");
}

function getInnertubeEndpoint(path, win) {
  var loc = win && win.location;
  if (!loc) return path;
  var host = String(loc.hostname || "").toLowerCase();
  var proto = String(loc.protocol || "").toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host.indexOf("proxy") !== -1 ||
    (proto !== "http:" && proto !== "https:")
  ) {
    return path;
  }
  if (host === "www.youtube.com") {
    return path;
  }
  return "https://www.youtube.com" + path;
}

function buildWebContext() {
  return buildSharedWebContext({
    clientVersion: WEB_CLIENT_VERSION,
    hl: "en",
    gl: "US",
  });
}

function abortActiveRequest() {
  if (activeXhr) {
    var x = activeXhr;
    activeXhr = null;
    try {
      x.onreadystatechange = null;
      x.ontimeout = null;
      x.onerror = null;
      if (typeof x.abort === "function") x.abort();
    } catch (e) {}
  }
}

function clearPollTimer() {
  if (typeof cancelPollTimer === "function") {
    try {
      cancelPollTimer();
    } catch (e) {}
  }
  cancelPollTimer = null;
}

function postJson(path, payload, cb, d) {
  abortActiveRequest();
  var win = d.window;
  var url = getInnertubeEndpoint(path, win);
  var body;
  try {
    body = JSON.stringify(payload);
  } catch (e) {
    cb(0, null, e);
    return;
  }
  var XhrCtor =
    typeof d.createXHR === "function"
      ? d.createXHR
      : win && typeof win.XMLHttpRequest === "function"
        ? win.XMLHttpRequest
        : typeof XMLHttpRequest === "function"
          ? XMLHttpRequest
          : null;
  if (!XhrCtor) {
    cb(0, null, new Error("XMLHttpRequest unavailable"));
    return;
  }
  var xhr;
  try {
    xhr = typeof d.createXHR === "function" ? d.createXHR() : new XhrCtor();
  } catch (e2) {
    cb(0, null, e2);
    return;
  }
  activeXhr = xhr;
  var done = false;
  function finish(status, data, err, retryAfterMs) {
    if (done) return;
    done = true;
    if (activeXhr === xhr) activeXhr = null;
    cb(status, data, err || null, retryAfterMs || 0);
  }
  try {
    xhr.open("POST", url, true);
    if (url.charAt(0) === "/") {
      try { xhr.withCredentials = true; } catch (wcErr) {}
    }
    xhr.timeout = REQUEST_TIMEOUT_MS;
    if (typeof xhr.setRequestHeader === "function") {
      xhr.setRequestHeader("Content-Type", "application/json");
    }
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      var status = xhr.status || 0;
      if (status < 200 || status >= 300) {
        var retryMs = 0;
        if (status === 429 && typeof xhr.getResponseHeader === "function") {
          try {
            var ra = xhr.getResponseHeader("Retry-After");
            if (ra) {
              var sec = parseInt(ra, 10);
              if (!isNaN(sec) && sec > 0) retryMs = Math.min(sec * 1000, 60000);
            }
          } catch (raErr) {}
        }
        finish(status, null, new Error("HTTP " + status), retryMs);
        return;
      }
      var parsed = null;
      try {
        parsed = JSON.parse(xhr.responseText || "{}");
      } catch (pe) {
        finish(status, null, pe);
        return;
      }
      finish(status, parsed, null);
    };
    xhr.ontimeout = function () {
      finish(0, null, new Error("timeout"));
    };
    xhr.onerror = function () {
      finish(0, null, new Error("network error"));
    };
    xhr.send(body);
  } catch (sendErr) {
    finish(0, null, sendErr);
  }
}

function hasSeekableRange(video) {
  if (!video || !video.seekable) return false;
  try {
    return typeof video.seekable.length === "number" && video.seekable.length > 0;
  } catch (e) {
    return false;
  }
}

function markLiveVideoFromResponse(json) {
  if (!json || typeof json !== "object") return;
  var vd = json.videoDetails;
  var vid = vd && typeof vd.videoId === "string" ? vd.videoId : "";
  var isLive = !!(vd && (vd.isLive === true || vd.isLiveContent === true));
  if (!isLive) {
    var mf = json.microformat && json.microformat.playerMicroformatRenderer;
    var lbd = mf && mf.liveBroadcastDetails;
    if (lbd && (lbd.isLiveNow === true || (lbd.startTimestamp && !lbd.endTimestamp))) {
      isLive = true;
    }
  }
  if (!vid && json.currentVideoEndpoint && json.currentVideoEndpoint.watchEndpoint) {
    vid = json.currentVideoEndpoint.watchEndpoint.videoId || "";
  }
  if (isLive && vid) {
    liveVideoIds[vid] = true;
    if (initialized) {
      syncToggleVisibility(resolveDeps());
    }
  }
}

function isKnownLiveVideo(d) {
  var vid = typeof d.getCurrentVideoId === "function" ? d.getCurrentVideoId() : null;
  if (vid && liveVideoIds[vid]) return true;
  return false;
}

function hasLiveBadgeInDom(doc, d) {
  if (!doc) return false;
  try {
    var root =
      (typeof d.queryOne === "function" && d.queryOne("player", doc)) ||
      (typeof doc.querySelector === "function" && doc.querySelector("ytlr-watch-default, ytlr-player, #movie_player, .html5-video-player")) ||
      doc;
    var badge =
      root && typeof root.querySelector === "function"
        ? root.querySelector(".ytp-live-badge, ytlr-live-badge, ytlr-live-badge-renderer, ytlr-badge-renderer[aria-label=\"LIVE\"], ytlr-badge-renderer[aria-label=\"Live\"], [aria-label=\"LIVE\"], [aria-label=\"Live\"]")
        : null;
    if (badge) {
      if (typeof d.isElementClosingOrHidden === "function") {
        if (!d.isElementClosingOrHidden(badge)) return true;
      } else if (!badge.style || badge.style.display !== "none") {
        return true;
      }
    }
    var searchRoot = typeof doc.querySelector === "function"
      ? doc.querySelector("ytlr-watch-default") || root
      : root;
    if (searchRoot && typeof searchRoot.querySelectorAll === "function") {
      var barNodes = searchRoot.querySelectorAll("ytlr-progress-bar yt-formatted-string, ytlr-progress-bar span, ytlr-watch-metadata yt-formatted-string, ytlr-watch-metadata yt-core-attributed-string");
      for (var i = 0; barNodes && i < barNodes.length; i++) {
        var n = barNodes[i];
        if (!n || typeof n.textContent !== "string") continue;
        var txt = n.textContent.trim();
        if (!txt) continue;
        if (/^(?:[•·]\s*)?live$/i.test(txt) || /\bwatching\b/i.test(txt)) {
          return true;
        }
      }
    }
    return false;
  } catch (e) {
    return false;
  }
}

function detectLiveStream(video, doc, d) {
  if (d && isKnownLiveVideo(d)) return true;
  if (!video) return hasLiveBadgeInDom(doc, d);
  if (video.duration === Infinity) return true;
  if (hasLiveBadgeInDom(doc, d)) return true;
  return false;
}

function isOnWatchPage(d) {
  if (typeof d.isWatchPageActive === "function") {
    try {
      return !!d.isWatchPageActive(d.window, d.document);
    } catch (e) {}
  }
  var hash = d.window && d.window.location && d.window.location.hash ? String(d.window.location.hash) : "";
  return /^#\/watch(?:[?&]|$)/i.test(hash);
}

function isLiveChatFeatureEnabled(d) {
  if (typeof d.configRead !== "function") return true;
  return !!d.configRead("enableDesktopLiveChat");
}

function appendRuns(doc, container, runs) {
  if (!isArray(runs)) return;
  for (var i = 0; i < runs.length; i++) {
    var r = runs[i];
    if (!r) continue;
    if (r.kind === "emoji") {
      if (r.url) {
        var img = doc.createElement("img");
        img.className = "axo-lc-emoji";
        img.setAttribute("referrerpolicy", "no-referrer");
        img.setAttribute("decoding", "async");
        img.setAttribute("src", r.url);
        img.setAttribute("alt", r.alt || "");
        container.appendChild(img);
      } else if (r.alt) {
        container.appendChild(doc.createTextNode(r.alt));
      }
    } else if (r.text) {
      if (r.bold) {
        var strong = doc.createElement("strong");
        strong.textContent = r.text;
        container.appendChild(strong);
      } else if (r.italics) {
        var em = doc.createElement("em");
        em.textContent = r.text;
        container.appendChild(em);
      } else {
        container.appendChild(doc.createTextNode(r.text));
      }
    }
  }
}

function getAuthorRoleClass(badges) {
  if (!isArray(badges)) return "";
  for (var i = 0; i < badges.length; i++) {
    var t = badges[i] && badges[i].iconType ? badges[i].iconType.toUpperCase() : "";
    if (t === "OWNER") return "axo-lc-author-owner";
    if (t === "MODERATOR") return "axo-lc-author-mod";
  }
  return "";
}

function appendBadges(doc, container, badges) {
  if (!isArray(badges)) return;
  for (var i = 0; i < badges.length; i++) {
    var b = badges[i];
    if (!b) continue;
    if (b.iconUrl) {
      var img = doc.createElement("img");
      img.className = "axo-lc-badge";
      img.setAttribute("src", b.iconUrl);
      img.setAttribute("alt", b.tooltip || b.iconType || "");
      container.appendChild(img);
    } else if (b.iconType) {
      var upper = b.iconType.toUpperCase();
      var label = "";
      if (upper === "MODERATOR") label = "MOD";
      else if (upper === "OWNER") label = "OWNER";
      else if (upper === "VERIFIED") label = "✓";
      else label = b.tooltip || upper;
      var chip = doc.createElement("span");
      chip.className = "axo-lc-badge-text";
      chip.textContent = label;
      container.appendChild(chip);
    }
  }
}

var AVATAR_FALLBACK_COLORS = ["#3ea6ff", "#ff8983", "#81c784", "#ffd54f", "#ba68c8", "#4dd0e1"];

function createAvatarFallback(doc, authorName) {
  var clean = trimText(authorName || "").replace(/^@+/, "");
  var ch = clean ? clean.charAt(0).toUpperCase() : "?";
  var hash = 0;
  for (var i = 0; i < clean.length; i++) {
    hash = (hash * 31 + clean.charCodeAt(i)) & 0x7fffffff;
  }
  var span = doc.createElement("span");
  span.className = "axo-lc-avatar-fallback";
  span.setAttribute("aria-hidden", "true");
  span.style.backgroundColor = AVATAR_FALLBACK_COLORS[hash % AVATAR_FALLBACK_COLORS.length];
  span.textContent = ch;
  return span;
}

function appendAvatar(doc, container, url, authorName) {
  if (!url) {
    if (authorName) container.appendChild(createAvatarFallback(doc, authorName));
    return;
  }
  var img = doc.createElement("img");
  img.className = "axo-lc-avatar";
  img.setAttribute("referrerpolicy", "no-referrer");
  img.setAttribute("decoding", "async");
  img.setAttribute("alt", "");
  if (typeof img.addEventListener === "function") {
    img.addEventListener("error", function () {
      if (img.parentNode) {
        var fb = createAvatarFallback(doc, authorName);
        if (typeof img.parentNode.replaceChild === "function") {
          img.parentNode.replaceChild(fb, img);
        } else {
          img.style.display = "none";
        }
      }
    });
  }
  img.setAttribute("src", url);
  container.appendChild(img);
}

function appendRankChip(doc, container, rankChip) {
  if (!rankChip || !rankChip.text) return;
  var span = doc.createElement("span");
  span.className = "axo-lc-rank";
  span.textContent = rankChip.text;
  if (rankChip.backgroundColor) span.style.backgroundColor = rankChip.backgroundColor;
  if (rankChip.fontColor) span.style.color = rankChip.fontColor;
  container.appendChild(span);
}

function buildChatItemElement(doc, item) {
  var el;
  if (item.type === "message") {
    el = doc.createElement("ytlr-live-chat-text-message-renderer");
    appendAvatar(doc, el, item.authorPhoto, item.authorName);
    var content = doc.createElement("div");
    content.className = "axo-lc-content";
    appendRankChip(doc, content, item.rankChip);
    if (item.authorName) {
      var author = doc.createElement("span");
      var roleCls = getAuthorRoleClass(item.badges);
      author.className = roleCls ? "axo-lc-author " + roleCls : "axo-lc-author";
      author.textContent = item.authorName;
      content.appendChild(author);
    }
    appendBadges(doc, content, item.badges);
    var msg = doc.createElement("span");
    msg.className = "axo-lc-msg";
    appendRuns(doc, msg, item.runs);
    content.appendChild(msg);
    el.appendChild(content);
    return el;
  }

  if (item.type === "superchat") {
    el = doc.createElement("ytlr-live-chat-paid-message-renderer");
    if (item.bodyBg) el.style.backgroundColor = item.bodyBg;
    if (item.bodyColor) el.style.color = item.bodyColor;
    var scHdr = doc.createElement("div");
    scHdr.className = "axo-lc-sc-header";
    if (item.headerBg) scHdr.style.backgroundColor = item.headerBg;
    if (item.headerColor) scHdr.style.color = item.headerColor;
    appendAvatar(doc, scHdr, item.authorPhoto);
    var scMeta = doc.createElement("div");
    scMeta.className = "axo-lc-sc-meta";
    var scAuthor = doc.createElement("span");
    scAuthor.className = "axo-lc-author";
    scAuthor.textContent = item.authorName || "";
    if (item.authorColor) scAuthor.style.color = item.authorColor;
    scMeta.appendChild(scAuthor);
    if (item.amount) {
      var scAmt = doc.createElement("span");
      scAmt.className = "axo-lc-sc-amount";
      scAmt.textContent = item.amount;
      scMeta.appendChild(scAmt);
    }
    scHdr.appendChild(scMeta);
    el.appendChild(scHdr);
    if (isArray(item.runs) && item.runs.length) {
      var scBody = doc.createElement("div");
      scBody.className = "axo-lc-sc-body";
      appendRuns(doc, scBody, item.runs);
      el.appendChild(scBody);
    }
    return el;
  }

  if (item.type === "sticker") {
    el = doc.createElement("ytlr-live-chat-paid-sticker-renderer");
    if (item.bodyBg) el.style.backgroundColor = item.bodyBg;
    if (item.bodyColor) el.style.color = item.bodyColor;
    var stHdr = doc.createElement("div");
    stHdr.className = "axo-lc-sc-header";
    if (item.headerBg) stHdr.style.backgroundColor = item.headerBg;
    if (item.headerColor) stHdr.style.color = item.headerColor;
    appendAvatar(doc, stHdr, item.authorPhoto);
    var stMeta = doc.createElement("div");
    stMeta.className = "axo-lc-sc-meta";
    var stAuthor = doc.createElement("span");
    stAuthor.className = "axo-lc-author";
    stAuthor.textContent = item.authorName || "";
    if (item.authorColor) stAuthor.style.color = item.authorColor;
    stMeta.appendChild(stAuthor);
    if (item.amount) {
      var stAmt = doc.createElement("span");
      stAmt.className = "axo-lc-sc-amount";
      stAmt.textContent = item.amount;
      stMeta.appendChild(stAmt);
    }
    stHdr.appendChild(stMeta);
    el.appendChild(stHdr);
    if (item.stickerUrl) {
      var stImg = doc.createElement("img");
      stImg.className = "axo-lc-sticker-img";
      stImg.setAttribute("src", item.stickerUrl);
      stImg.setAttribute("alt", item.stickerAlt || "Sticker");
      el.appendChild(stImg);
    }
    return el;
  }

  if (item.type === "membership") {
    el = doc.createElement("div");
    el.className = "axo-lc-item axo-lc-membership";
    var memHdr = doc.createElement("div");
    appendAvatar(doc, memHdr, item.authorPhoto);
    var memAuthor = doc.createElement("span");
    memAuthor.className = "axo-lc-author";
    memAuthor.textContent = item.authorName || "";
    memHdr.appendChild(memAuthor);
    appendBadges(doc, memHdr, item.badges);
    if (item.headerPrimary) {
      var prim = doc.createElement("div");
      prim.textContent = item.headerPrimary;
      memHdr.appendChild(prim);
    }
    if (item.headerSubtext) {
      var sub = doc.createElement("div");
      sub.textContent = item.headerSubtext;
      memHdr.appendChild(sub);
    }
    el.appendChild(memHdr);
    if (isArray(item.runs) && item.runs.length) {
      var memBody = doc.createElement("div");
      appendRuns(doc, memBody, item.runs);
      el.appendChild(memBody);
    }
    return el;
  }

  if (item.type === "gift") {
    el = doc.createElement("div");
    el.className = "axo-lc-item axo-lc-gift";
    appendAvatar(doc, el, item.authorPhoto, item.authorName);
    var giftContent = doc.createElement("div");
    giftContent.className = "axo-lc-content";
    if (item.authorName) {
      var ga = doc.createElement("span");
      ga.className = "axo-lc-author";
      ga.textContent = item.authorName;
      giftContent.appendChild(ga);
    }
    if (item.text) {
      var gt = doc.createElement("span");
      gt.className = "axo-lc-msg";
      gt.textContent = item.text;
      giftContent.appendChild(gt);
    }
    el.appendChild(giftContent);
    if (item.giftImageUrl) {
      var gi = doc.createElement("img");
      gi.className = "axo-lc-gift-img";
      gi.setAttribute("src", item.giftImageUrl);
      gi.setAttribute("alt", "Gift");
      el.appendChild(gi);
    }
    return el;
  }

  if (item.type === "engagement") {
    el = doc.createElement("div");
    el.className = "axo-lc-item axo-lc-engagement";
    if (isArray(item.runs) && item.runs.length) {
      appendRuns(doc, el, item.runs);
    } else {
      el.textContent = item.text || "";
    }
    return el;
  }

  return null;
}

function setStatus(text) {
  if (!statusEl) return;
  if (text) {
    statusEl.textContent = text;
    addClass(statusEl, "axo-lc-has-status");
  } else {
    statusEl.textContent = "";
    removeClass(statusEl, "axo-lc-has-status");
  }
}

function renderBanner(doc, parsed) {
  if (!bannerEl) return;
  clearNode(bannerEl);
  if (!parsed) {
    removeClass(bannerEl, "axo-lc-has-banner");
    return;
  }
  if (parsed.headerText) {
    var hdr = doc.createElement("div");
    hdr.className = "axo-lc-banner-hdr";
    hdr.textContent = parsed.headerText;
    bannerEl.appendChild(hdr);
  }
  var body = doc.createElement("div");
  body.className = "axo-lc-content";
  appendRankChip(doc, body, parsed.rankChip);
  if (parsed.authorName) {
    var a = doc.createElement("span");
    a.className = "axo-lc-author";
    a.textContent = parsed.authorName;
    body.appendChild(a);
  }
  appendBadges(doc, body, parsed.badges);
  appendRuns(doc, body, parsed.runs);
  bannerEl.appendChild(body);
  addClass(bannerEl, "axo-lc-has-banner");
}

function removeMessageById(id) {
  if (!id || !messageNodesById[id]) return false;
  var node = messageNodesById[id];
  delete messageNodesById[id];
  if (node && node.parentNode && typeof node.parentNode.removeChild === "function") {
    node.parentNode.removeChild(node);
  }
  for (var i = messageOrder.length - 1; i >= 0; i--) {
    if (messageOrder[i].id === id) {
      messageOrder.splice(i, 1);
      break;
    }
  }
  return true;
}

function evictOldestIfNeeded() {
  while (messageOrder.length >= MAX_LIVE_CHAT_MESSAGES) {
    var oldest = messageOrder.shift();
    if (!oldest) break;
    if (oldest.id && messageNodesById[oldest.id] === oldest.el) {
      delete messageNodesById[oldest.id];
    }
    if (oldest.el && oldest.el.parentNode && typeof oldest.el.parentNode.removeChild === "function") {
      oldest.el.parentNode.removeChild(oldest.el);
    }
  }
}

function isNearBottom(el) {
  if (!el) return true;
  if (typeof el.scrollHeight !== "number" || typeof el.clientHeight !== "number") return true;
  var dist = el.scrollHeight - (el.scrollTop || 0) - el.clientHeight;
  return dist < NEAR_BOTTOM_PX;
}

function scrollToBottomIfNeeded(el, wasNearBottom) {
  if (!el || !wasNearBottom) return;
  if (typeof el.scrollHeight === "number") {
    el.scrollTop = el.scrollHeight;
  }
}

function applyParsedAction(parsed, d, targetContainer) {
  if (!parsed || !d.document) return false;
  if (parsed.type === "remove") {
    removeMessageById(parsed.targetItemId);
    return false;
  }
  if (parsed.type === "banner") {
    renderBanner(d.document, parsed);
    return false;
  }
  if (
    (parsed.type === "superchat" || parsed.type === "sticker") &&
    typeof d.configRead === "function" &&
    d.configRead("hideLiveSuperChats")
  ) {
    return false;
  }
  if (!messagesEl) return false;

  var id = parsed.id || "__axo_lc_" + syntheticSeq++;
  if (messageNodesById[id]) return false;

  var node = buildChatItemElement(d.document, parsed);
  if (!node) return false;
  node.setAttribute("data-lc-id", id);

  var batched = !!targetContainer;
  var stick = batched ? false : isNearBottom(messagesEl);
  evictOldestIfNeeded();
  (targetContainer || messagesEl).appendChild(node);
  messageOrder.push({ id: id, el: node });
  messageNodesById[id] = node;
  if (!batched) {
    scrollToBottomIfNeeded(messagesEl, stick);
  }
  return true;
}

function clearChatMessages() {
  messageOrder = [];
  messageNodesById = Object.create(null);
  if (messagesEl) clearNode(messagesEl);
  if (bannerEl) {
    clearNode(bannerEl);
    removeClass(bannerEl, "axo-lc-has-banner");
  }
}

function updateSwitchButtonUI() {
  if (!switchBtnEl || !titleEl) return;
  if (!switchTokens || switchTokens.length < 2) {
    switchBtnEl.style.display = "none";
    titleEl.textContent = "Live chat";
    return;
  }
  var active = null;
  var other = null;
  for (var i = 0; i < switchTokens.length; i++) {
    if (switchTokens[i].selected) active = switchTokens[i];
    else if (!other) other = switchTokens[i];
  }
  if (!active) active = switchTokens[0];
  if (!other) other = switchTokens[1];
  titleEl.textContent = active.title || "Live chat";
  switchBtnEl.textContent = other.title || "Switch";
  switchBtnEl.style.display = "";
}

function syncPanelConfigClasses(d) {
  if (!panelEl) return;
  var compact = typeof d.configRead === "function" && !!d.configRead("enableCompactLiveChat");
  var hideSc = typeof d.configRead === "function" && !!d.configRead("hideLiveSuperChats");
  var hidePolls = typeof d.configRead === "function" && !!d.configRead("hideLivePolls");
  if (compact) addClass(panelEl, "axo-lc-compact");
  else removeClass(panelEl, "axo-lc-compact");
  if (hideSc) addClass(panelEl, "axo-lc-hide-sc");
  else removeClass(panelEl, "axo-lc-hide-sc");
  if (hidePolls) addClass(panelEl, "axo-lc-hide-polls");
  else removeClass(panelEl, "axo-lc-hide-polls");
}

function ensureDom(d) {
  var doc = d.document;
  if (!doc || typeof doc.createElement !== "function" || !doc.body) return false;
  if (typeof d.setStyle === "function") {
    d.setStyle(LIVE_CHAT_STYLE_ID, LIVE_CHAT_CSS, doc);
  }
  if (!toggleEl) {
    var existingToggle = typeof doc.getElementById === "function" ? doc.getElementById(LIVE_CHAT_TOGGLE_ID) : null;
    if (existingToggle) {
      toggleEl = existingToggle;
    } else {
      toggleEl = doc.createElement("button");
      toggleEl.id = LIVE_CHAT_TOGGLE_ID;
      toggleEl.setAttribute("type", "button");
      toggleEl.setAttribute("tabindex", "0");
      toggleEl.setAttribute("aria-label", "Toggle live chat");
      var liveDot = doc.createElement("span");
      liveDot.className = "axo-lc-live-dot";
      liveDot.setAttribute("aria-hidden", "true");
      toggleEl.appendChild(liveDot);
      toggleEl.appendChild(doc.createTextNode("Live chat"));
      doc.body.appendChild(toggleEl);
    }
    if (toggleEl && !toggleEl._axoLcBound) {
      toggleEl._axoLcBound = true;
      toggleEl.addEventListener("click", function (ev) {
        if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
        toggleLiveChat();
      });
    }
  }
  if (!panelEl) {
    var existingPanel = typeof doc.getElementById === "function" ? doc.getElementById(LIVE_CHAT_OVERLAY_ID) : null;
    if (existingPanel) {
      panelEl = existingPanel;
      titleEl = typeof doc.getElementById === "function" ? doc.getElementById(TITLE_ID) : null;
      switchBtnEl = typeof doc.getElementById === "function" ? doc.getElementById(SWITCH_BTN_ID) : null;
      closeBtnEl = typeof doc.getElementById === "function" ? doc.getElementById(CLOSE_BTN_ID) : null;
      bannerEl = typeof doc.getElementById === "function" ? doc.getElementById(BANNER_ID) : null;
      statusEl = typeof doc.getElementById === "function" ? doc.getElementById(STATUS_ID) : null;
      messagesEl = typeof doc.getElementById === "function" ? doc.getElementById(MESSAGES_ID) : null;
    } else {
      panelEl = doc.createElement("div");
      panelEl.id = LIVE_CHAT_OVERLAY_ID;
      panelEl.setAttribute("role", "complementary");
      panelEl.setAttribute("aria-label", "Live chat");

      var header = doc.createElement("div");
      header.className = "axo-lc-header";

      var titleWrap = doc.createElement("div");
      titleWrap.className = "axo-lc-title-wrap";
      titleEl = doc.createElement("span");
      titleEl.id = TITLE_ID;
      titleEl.textContent = "Live chat";
      titleWrap.appendChild(titleEl);
      header.appendChild(titleWrap);

      var controls = doc.createElement("div");
      controls.className = "axo-lc-controls";

      switchBtnEl = doc.createElement("button");
      switchBtnEl.id = SWITCH_BTN_ID;
      switchBtnEl.className = "axo-lc-btn";
      switchBtnEl.setAttribute("type", "button");
      switchBtnEl.style.display = "none";
      switchBtnEl.setAttribute("tabindex", "0");
      controls.appendChild(switchBtnEl);

      closeBtnEl = doc.createElement("button");
      closeBtnEl.id = CLOSE_BTN_ID;
      closeBtnEl.className = "axo-lc-btn";
      closeBtnEl.setAttribute("type", "button");
      closeBtnEl.setAttribute("tabindex", "0");
      closeBtnEl.setAttribute("aria-label", "Close live chat");
      closeBtnEl.textContent = "\u00d7";
      controls.appendChild(closeBtnEl);

      header.appendChild(controls);
      panelEl.appendChild(header);

      bannerEl = doc.createElement("div");
      bannerEl.id = BANNER_ID;
      panelEl.appendChild(bannerEl);

      statusEl = doc.createElement("div");
      statusEl.id = STATUS_ID;
      panelEl.appendChild(statusEl);

      messagesEl = doc.createElement("div");
      messagesEl.id = MESSAGES_ID;
      panelEl.appendChild(messagesEl);

      doc.body.appendChild(panelEl);
    }
    if (switchBtnEl && !switchBtnEl._axoLcBound) {
      switchBtnEl._axoLcBound = true;
      switchBtnEl.addEventListener("click", function (ev) {
        if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
        switchChatMode();
      });
    }
    if (closeBtnEl && !closeBtnEl._axoLcBound) {
      closeBtnEl._axoLcBound = true;
      closeBtnEl.addEventListener("click", function (ev) {
        if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
        closeLiveChat();
      });
    }
  }
  syncPanelConfigClasses(d);
  updateSwitchButtonUI();
  return true;
}

function shouldPollNow(d) {
  if (!initialized || !panelOpen || chatDisabled) return false;
  if (!isLiveChatFeatureEnabled(d)) return false;
  if (d.document && d.document.hidden === true) return false;
  if (!isOnWatchPage(d)) return false;
  var video = typeof d.getCurrentVideo === "function" ? d.getCurrentVideo() : null;
  if (video && video.paused === true) return false;
  return true;
}

function detachVideoListeners() {
  if (attachedVideo && typeof attachedVideo.removeEventListener === "function") {
    try {
      if (videoPlayListener) attachedVideo.removeEventListener("play", videoPlayListener);
      if (videoPauseListener) attachedVideo.removeEventListener("pause", videoPauseListener);
      if (videoSeekedListener) attachedVideo.removeEventListener("seeked", videoSeekedListener);
    } catch (e) {}
  }
  attachedVideo = null;
  videoPlayListener = null;
  videoPauseListener = null;
  videoSeekedListener = null;
}

function syncVideoListeners(d) {
  var video = typeof d.getCurrentVideo === "function" ? d.getCurrentVideo() : null;
  if (video === attachedVideo) return;
  detachVideoListeners();
  if (!video || typeof video.addEventListener !== "function") return;
  attachedVideo = video;
  videoPlayListener = function () {
    if (shouldPollNow(resolveDeps())) {
      scheduleNextPoll(200);
    }
  };
  videoPauseListener = function () {
    clearPollTimer();
    abortActiveRequest();
  };
  videoSeekedListener = function () {
    if (isReplayMode && shouldPollNow(resolveDeps()) && continuationToken) {
      clearChatMessages();
      scheduleNextPoll(200);
    }
  };
  try {
    video.addEventListener("play", videoPlayListener);
    video.addEventListener("pause", videoPauseListener);
    video.addEventListener("seeked", videoSeekedListener);
  } catch (e) {}
}

function scheduleNextPoll(delayMs) {
  clearPollTimer();
  var d = resolveDeps();
  if (!shouldPollNow(d) || !continuationToken) return;
  var sched = typeof d.scheduleTimeout === "function" ? d.scheduleTimeout : scheduleTimeout;
  cancelPollTimer = sched(function () {
    cancelPollTimer = null;
    pollLiveChat();
  }, clampPollMs(delayMs));
}

function renderRetryAction(d) {
  if (!statusEl || !d || !d.document || typeof d.document.createElement !== "function") return;
  if (retryBtnEl && retryBtnEl.parentNode === statusEl) return;
  retryBtnEl = d.document.createElement("button");
  retryBtnEl.id = RETRY_BTN_ID;
  retryBtnEl.className = "axo-lc-btn axo-lc-retry-btn";
  retryBtnEl.setAttribute("type", "button");
  retryBtnEl.setAttribute("tabindex", "0");
  retryBtnEl.textContent = "Retry";
  retryBtnEl.addEventListener("click", function (ev) {
    if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
    if (activeVideoId) bootstrapLiveChat(activeVideoId);
  });
  statusEl.appendChild(retryBtnEl);
}

function handlePollError(status, retryAfterMs) {
  if (pendingSwitchIndex >= 0) {
    pendingSwitchIndex = -1;
    updateSwitchButtonUI();
  }
  errorCount += 1;
  var d = resolveDeps();
  if (status === 400 || status === 403 || status === 404 || errorCount >= MAX_CONSECUTIVE_ERRORS) {
    chatDisabled = true;
    clearPollTimer();
    abortActiveRequest();
    setStatus("Live chat is unavailable for this stream.");
    if (status !== 403 && status !== 404 && status !== 400) {
      renderRetryAction(d);
    }
    return;
  }
  var backoff = retryAfterMs > 0 ? retryAfterMs : DEFAULT_POLL_MS * Math.pow(2, errorCount - 1);
  if (backoff > 60000) backoff = 60000;
  setStatus("Reconnecting to live chat...");
  if (!shouldPollNow(d) || !continuationToken) return;
  var sched = typeof d.scheduleTimeout === "function" ? d.scheduleTimeout : scheduleTimeout;
  clearPollTimer();
  cancelPollTimer = sched(function () {
    cancelPollTimer = null;
    pollLiveChat();
  }, backoff);
}

function processLiveChatResponse(data, d) {
  var cc = data && data.continuationContents;
  var lcc = cc && cc.liveChatContinuation;
  if (!lcc || typeof lcc !== "object") {
    chatDisabled = true;
    setStatus("Live chat is unavailable for this stream.");
    return;
  }

  setStatus("");
  retryBtnEl = null;
  errorCount = 0;

  if (pendingSwitchIndex >= 0 && pendingSwitchIndex < switchTokens.length) {
    for (var sj = 0; sj < switchTokens.length; sj++) {
      switchTokens[sj].selected = sj === pendingSwitchIndex;
    }
    pendingSwitchIndex = -1;
    updateSwitchButtonUI();
  }

  var tokens = extractLiveChatSwitchTokens(data);
  if (tokens.length) {
    switchTokens = tokens;
    updateSwitchButtonUI();
  }

  var actions = lcc.actions;
  if (isArray(actions) && actions.length) {
    var stick = isNearBottom(messagesEl);
    var frag = d.document && typeof d.document.createDocumentFragment === "function"
      ? d.document.createDocumentFragment()
      : null;
    var startIdx = actions.length > MAX_BATCH_MESSAGES ? actions.length - MAX_BATCH_MESSAGES : 0;
    var addedAny = false;
    for (var i = startIdx; i < actions.length; i++) {
      var act = actions[i];
      if (act && act.replayChatItemAction && isArray(act.replayChatItemAction.actions)) {
        var subActs = act.replayChatItemAction.actions;
        for (var k = 0; k < subActs.length; k++) {
          var subParsed = parseLiveChatAction(subActs[k]);
          if (subParsed && applyParsedAction(subParsed, d, frag)) addedAny = true;
        }
      } else {
        var parsed = parseLiveChatAction(act);
        if (parsed && applyParsedAction(parsed, d, frag)) {
          addedAny = true;
        }
      }
    }
    if (frag && addedAny && messagesEl) {
      messagesEl.appendChild(frag);
    }
    if (addedAny) {
      scrollToBottomIfNeeded(messagesEl, stick);
    }
  }

  var nextInfo = extractNextPollInfo(data);
  if (nextInfo && nextInfo.continuation) {
    continuationToken = nextInfo.continuation;
    if (shouldPollNow(d)) {
      scheduleNextPoll(nextInfo.timeoutMs);
    }
  } else {
    continuationToken = null;
    setStatus("Live chat has ended.");
  }
}

function pollLiveChat() {
  var d = resolveDeps();
  if (!shouldPollNow(d) || !continuationToken) return;
  var reqVideoId = activeVideoId;
  var endpoint = isReplayMode
    ? "/youtubei/v1/live_chat/get_live_chat_replay?prettyPrint=false"
    : "/youtubei/v1/live_chat/get_live_chat?prettyPrint=false";
  var payload = {
    context: buildWebContext(),
    continuation: continuationToken,
  };
  if (isReplayMode) {
    var vid = typeof d.getCurrentVideo === "function" ? d.getCurrentVideo() : null;
    var offsetMs = vid && typeof vid.currentTime === "number" && isFinite(vid.currentTime)
      ? Math.max(0, Math.floor(vid.currentTime * 1000))
      : 0;
    payload.currentPlayerState = { playerOffsetMs: String(offsetMs) };
  }
  postJson(
    endpoint,
    payload,
    function (status, data, err, retryAfterMs) {
      if (!initialized || activeVideoId !== reqVideoId || !panelOpen) return;
      if (err || !data) {
        handlePollError(status, retryAfterMs);
        return;
      }
      processLiveChatResponse(data, resolveDeps());
    },
    d
  );
}

function bootstrapLiveChat(videoId) {
  var d = resolveDeps();
  if (!videoId) {
    setStatus("Live chat is unavailable for this stream.");
    return;
  }
  activeVideoId = videoId;
  continuationToken = null;
  isReplayMode = false;
  switchTokens = [];
  pendingSwitchIndex = -1;
  errorCount = 0;
  chatDisabled = false;
  clearPollTimer();
  abortActiveRequest();
  updateSwitchButtonUI();
  setStatus("Loading live chat...");

  var reqVideoId = videoId;
  postJson(
    "/youtubei/v1/next?prettyPrint=false",
    {
      context: buildWebContext(),
      videoId: videoId,
    },
    function (status, data, err, retryAfterMs) {
      if (!initialized || activeVideoId !== reqVideoId || !panelOpen) return;
      if (err || !data) {
        handlePollError(status, retryAfterMs);
        return;
      }
      var token = extractLiveChatContinuation(data);
      if (!token) {
        chatDisabled = true;
        setStatus("Live chat is unavailable for this stream.");
        return;
      }
      isReplayMode = isReplayLiveChatResponse(data);
      continuationToken = token;
      if (shouldPollNow(resolveDeps())) {
        pollLiveChat();
      }
    },
    d
  );
}

function switchChatMode() {
  if (!switchTokens || switchTokens.length < 2) return false;
  var target = null;
  var targetIdx = -1;
  for (var i = 0; i < switchTokens.length; i++) {
    if (!switchTokens[i].selected) {
      target = switchTokens[i];
      targetIdx = i;
      break;
    }
  }
  if (!target || !target.continuation) return false;
  pendingSwitchIndex = targetIdx;
  clearPollTimer();
  abortActiveRequest();
  clearChatMessages();
  continuationToken = target.continuation;
  errorCount = 0;
  chatDisabled = false;
  setStatus("Switching chat...");
  if (shouldPollNow(resolveDeps())) {
    pollLiveChat();
  }
  return true;
}

function alignToggleAboveProgressBar(d) {
  if (!toggleEl || !toggleEl.style || !d || !d.document || !d.window) return;
  try {
    var bar = typeof d.document.querySelector === "function" ? d.document.querySelector("ytlr-progress-bar") : null;
    if (!bar || typeof bar.getBoundingClientRect !== "function") return;
    var rect = bar.getBoundingClientRect();
    var winH = typeof d.window.innerHeight === "number" ? d.window.innerHeight : 0;
    if (rect && rect.top > 0 && winH > rect.top) {
      var bottomPx = Math.round(winH - rect.top + 38);
      if (bottomPx >= 120 && bottomPx <= 360) {
        toggleEl.style.bottom = bottomPx + "px";
      }
    }
  } catch (e) {}
}

function syncToggleVisibility(d) {
  if (!toggleEl) return;
  if (!initialized || !isLiveChatFeatureEnabled(d) || !isOnWatchPage(d) || panelOpen) {
    removeClass(toggleEl, "axo-lc-visible");
    return;
  }
  var controlsVisible = true;
  if (typeof d.isPlayerControlsVisible === "function") {
    try {
      controlsVisible = !!d.isPlayerControlsVisible(d.document, d.window);
    } catch (e) {}
  }
  if (!controlsVisible) {
    removeClass(toggleEl, "axo-lc-visible");
    return;
  }
  var isLive = isKnownLiveVideo(d);
  if (!isLive) {
    var curVidId = typeof d.getCurrentVideoId === "function" ? d.getCurrentVideoId() : activeVideoId;
    var video = typeof d.getCurrentVideo === "function" ? d.getCurrentVideo() : null;
    if (!video && d.document && typeof d.document.querySelector === "function") {
      try { video = d.document.querySelector("video"); } catch (e) {}
    }
    var isVodSettled = !!(
      curVidId &&
      curVidId === lastCheckedNonLiveVideoId &&
      video &&
      typeof video.duration === "number" &&
      isFinite(video.duration) &&
      video.duration > 0 &&
      (typeof video.readyState !== "number" || video.readyState >= 3)
    );
    if (!isVodSettled) {
      isLive = detectLiveStream(video, d.document, d);
      if (
        !isLive &&
        curVidId &&
        video &&
        typeof video.duration === "number" &&
        isFinite(video.duration) &&
        video.duration > 0 &&
        typeof video.currentTime === "number" &&
        video.currentTime >= 15
      ) {
        lastCheckedNonLiveVideoId = curVidId;
      } else if (isLive) {
        lastCheckedNonLiveVideoId = null;
      }
    }
  }
  lastKnownLive = isLive;
  syncVideoListeners(d);
  if (!isLive) {
    removeClass(toggleEl, "axo-lc-visible");
    return;
  }
  if (!hasClass(toggleEl, "axo-lc-visible")) {
    alignToggleAboveProgressBar(d);
    addClass(toggleEl, "axo-lc-visible");
  }
}

function stopControlsMonitor() {
  if (typeof stopControlsTimer === "function") {
    try {
      stopControlsTimer();
    } catch (e) {}
  }
  stopControlsTimer = null;
}

function startControlsMonitor(d) {
  if (stopControlsTimer || typeof d.scheduleInterval !== "function") return;
  stopControlsTimer = d.scheduleInterval(CONTROLS_CHECK_INTERVAL_MS, function () {
    syncToggleVisibility(resolveDeps());
  });
}

function resetStreamState(keepOpen) {
  lastCheckedNonLiveVideoId = null;
  clearPollTimer();
  abortActiveRequest();
  clearChatMessages();
  activeVideoId = null;
  continuationToken = null;
  isReplayMode = false;
  switchTokens = [];
  pendingSwitchIndex = -1;
  errorCount = 0;
  chatDisabled = false;
  updateSwitchButtonUI();
  setStatus("");
  if (!keepOpen && panelOpen) {
    panelOpen = false;
    var dReset = resolveDeps();
    if (dReset.document && dReset.document.body) removeClass(dReset.document.body, "axo-live-chat-open");
    if (panelEl) removeClass(panelEl, "axo-lc-open");
  }
}

export function isLiveChatOpen() {
  return !!panelOpen;
}

export function openLiveChat() {
  var d = resolveDeps();
  if (!initialized && !initDesktopLiveChat(d)) return false;
  d = resolveDeps();
  if (!isLiveChatFeatureEnabled(d) || !isOnWatchPage(d)) return false;
  if (!ensureDom(d)) return false;

  panelOpen = true;
  if (d.document && d.document.body) addClass(d.document.body, "axo-live-chat-open");
  if (panelEl) addClass(panelEl, "axo-lc-open");
  if (toggleEl) removeClass(toggleEl, "axo-lc-visible");
  if (closeBtnEl && typeof closeBtnEl.focus === "function") {
    try { closeBtnEl.focus(); } catch (fErr) {}
  }
  syncPanelConfigClasses(d);
  syncVideoListeners(d);

  var videoId = typeof d.getCurrentVideoId === "function" ? d.getCurrentVideoId() : null;
  if (!activeVideoId || activeVideoId !== videoId) {
    resetStreamState(true);
    bootstrapLiveChat(videoId);
  } else if (!continuationToken && !chatDisabled) {
    bootstrapLiveChat(videoId);
  } else if (shouldPollNow(d)) {
    scheduleNextPoll(200);
  }
  return true;
}

export function closeLiveChat() {
  if (!panelOpen) return false;
  panelOpen = false;
  clearPollTimer();
  abortActiveRequest();
  var dClose = resolveDeps();
  if (dClose.document && dClose.document.body) removeClass(dClose.document.body, "axo-live-chat-open");
  if (panelEl) removeClass(panelEl, "axo-lc-open");
  syncToggleVisibility(dClose);
  return true;
}

export function toggleLiveChat() {
  if (panelOpen) {
    closeLiveChat();
    return false;
  }
  return openLiveChat();
}

function getPanelFocusableButtons() {
  var btns = [];
  if (switchBtnEl && switchBtnEl.style && switchBtnEl.style.display !== "none") btns.push(switchBtnEl);
  if (retryBtnEl && retryBtnEl.parentNode) btns.push(retryBtnEl);
  if (closeBtnEl) btns.push(closeBtnEl);
  return btns;
}

function handleKeyDown(ev) {
  if (!ev) return false;
  var code = typeof ev.keyCode === "number" ? ev.keyCode : ev.which || 0;
  var d = resolveDeps();
  if (panelOpen) {
    if (code === KEY_ESC || code === KEY_WEBOS_BACK || code === KEY_TIZEN_BACK) {
      closeLiveChat();
      return { handled: true, swallowKeyUp: true };
    }
    if (code === KEY_PAGE_UP || code === KEY_CH_UP) {
      if (messagesEl) messagesEl.scrollTop = Math.max(0, (messagesEl.scrollTop || 0) - 160);
      return { handled: true, swallowKeyUp: true };
    }
    if (code === KEY_PAGE_DOWN || code === KEY_CH_DOWN) {
      if (messagesEl) messagesEl.scrollTop = (messagesEl.scrollTop || 0) + 160;
      return { handled: true, swallowKeyUp: true };
    }
    var activeEl = d.document && d.document.activeElement;
    var inPanel = activeEl && panelEl && typeof panelEl.contains === "function" && panelEl.contains(activeEl);
    if (inPanel && (code === KEY_LEFT || code === KEY_RIGHT || code === KEY_UP || code === KEY_DOWN || code === KEY_ENTER)) {
      if (code === KEY_UP && messagesEl) {
        messagesEl.scrollTop = Math.max(0, (messagesEl.scrollTop || 0) - 120);
        return { handled: true, swallowKeyUp: true };
      }
      if (code === KEY_DOWN && messagesEl) {
        messagesEl.scrollTop = (messagesEl.scrollTop || 0) + 120;
        return { handled: true, swallowKeyUp: true };
      }
      var btns = getPanelFocusableButtons();
      if (btns.length && (code === KEY_LEFT || code === KEY_RIGHT)) {
        var idx = btns.indexOf(activeEl);
        var nextIdx = idx < 0 ? 0 : (idx + (code === KEY_RIGHT ? 1 : btns.length - 1)) % btns.length;
        try { if (typeof btns[nextIdx].focus === "function") btns[nextIdx].focus(); } catch (fErr) {}
        return { handled: true, swallowKeyUp: true };
      }
      if (code === KEY_ENTER && activeEl && typeof activeEl.click === "function") {
        activeEl.click();
        return { handled: true, swallowKeyUp: true };
      }
    }
  }
  if (code !== KEY_C && code !== KEY_BLUE) {
    return false;
  }
  if (ev.ctrlKey || ev.altKey || ev.metaKey) return false;
  if (!isLiveChatFeatureEnabled(d) || !isOnWatchPage(d)) return false;
  if (panelOpen) {
    closeLiveChat();
    return { handled: true, swallowKeyUp: true };
  }
  if (typeof d.hasOpenOverlayInDom === "function" && d.hasOpenOverlayInDom(d.document, d.window)) {
    return false;
  }
  var video = typeof d.getCurrentVideo === "function" ? d.getCurrentVideo() : null;
  if (!video && d.document && typeof d.document.querySelector === "function") {
    try { video = d.document.querySelector("video"); } catch (e) {}
  }
  if (!detectLiveStream(video, d.document, d) && !lastKnownLive) return false;
  openLiveChat();
  return { handled: true, swallowKeyUp: true };
}

function handleRouteLeave() {
  resetStreamState(false);
  detachVideoListeners();
  lastKnownLive = false;
  syncToggleVisibility(resolveDeps());
}

function handleVideoChanged(payload) {
  var d = resolveDeps();
  var nextId = payload && payload.videoId ? payload.videoId : null;
  if (nextId !== activeVideoId) {
    lastKnownLive = false;
    resetStreamState(panelOpen);
    if (panelOpen && nextId && isOnWatchPage(d)) {
      bootstrapLiveChat(nextId);
    }
  }
  syncToggleVisibility(d);
}

function handleVisibilityChange() {
  var d = resolveDeps();
  if (d.document && d.document.hidden === true) {
    clearPollTimer();
    abortActiveRequest();
  } else if (shouldPollNow(d) && continuationToken) {
    scheduleNextPoll(200);
  }
}

export function initDesktopLiveChat(deps) {
  if (initialized) {
    var cur = resolveDeps(deps);
    syncPanelConfigClasses(cur);
    syncToggleVisibility(cur);
    return false;
  }
  var d = resolveDeps(deps);
  activeDeps = d;
  initialized = true;

  if (isLiveChatFeatureEnabled(d)) {
    ensureDom(d);
  }

  if (d.configChangeEmitter && typeof d.configChangeEmitter.addEventListener === "function") {
    boundConfigEmitter = d.configChangeEmitter;
    configListener = function (evt) {
      var key = evt && evt.detail && evt.detail.key;
      var cur = resolveDeps();
      if (key === "enableDesktopLiveChat") {
        if (!isLiveChatFeatureEnabled(cur)) {
          closeLiveChat();
          syncToggleVisibility(cur);
        } else {
          ensureDom(cur);
          syncToggleVisibility(cur);
        }
      } else if (key === "enableCompactLiveChat" || key === "hideLiveSuperChats" || key === "hideLivePolls") {
        syncPanelConfigClasses(cur);
      }
    };
    boundConfigEmitter.addEventListener("configChange", configListener);
  }

  if (typeof d.subscribeRoute === "function") {
    unsubRoute = d.subscribeRoute(function () {
      var cur = resolveDeps();
      if (!isOnWatchPage(cur)) {
        handleRouteLeave();
      } else {
        syncToggleVisibility(cur);
      }
    }, { window: d.window });
  }

  if (typeof d.subscribeVisibility === "function") {
    unsubVisibility = d.subscribeVisibility(handleVisibilityChange, {
      window: d.window,
      document: d.document,
    });
  }

  if (typeof d.onWatchLeave === "function") {
    unsubWatchLeave = d.onWatchLeave(handleRouteLeave);
  }

  if (typeof d.onVideoChange === "function") {
    unsubVideoChange = d.onVideoChange(handleVideoChanged);
  }

  var hookFn = typeof d.registerResponseHook === "function"
    ? d.registerResponseHook
    : (typeof registerResponseHook === "function" ? registerResponseHook : null);
  if (hookFn) {
    try {
      var maybeUnsub = hookFn(markLiveVideoFromResponse);
      if (typeof maybeUnsub === "function") unsubResponseHook = maybeUnsub;
    } catch (hookErr) {}
  }

  if (typeof d.registerKeyHandler === "function") {
    unsubKey = d.registerKeyHandler({
      id: "desktop-live-chat",
      priority: KEY_PRIORITIES.OVERLAY_UI,
      ignoreRepeat: true,
      window: d.window,
      document: d.document,
      handler: handleKeyDown,
    });
  }

  startControlsMonitor(d);
  syncToggleVisibility(d);
  return true;
}

export function destroyDesktopLiveChat() {
  if (!initialized) return false;
  var d = resolveDeps();

  clearPollTimer();
  abortActiveRequest();
  stopControlsMonitor();
  detachVideoListeners();

  if (boundConfigEmitter && configListener && typeof boundConfigEmitter.removeEventListener === "function") {
    try {
      boundConfigEmitter.removeEventListener("configChange", configListener);
    } catch (e) {}
  }
  boundConfigEmitter = null;
  configListener = null;

  var unsubs = [unsubRoute, unsubVisibility, unsubWatchLeave, unsubVideoChange, unsubKey, unsubResponseHook];
  for (var i = 0; i < unsubs.length; i++) {
    if (typeof unsubs[i] === "function") {
      try {
        unsubs[i]();
      } catch (e2) {}
    }
  }
  unsubRoute = null;
  unsubVisibility = null;
  unsubWatchLeave = null;
  unsubVideoChange = null;
  unsubKey = null;
  unsubResponseHook = null;
  liveVideoIds = Object.create(null);

  if (panelEl && panelEl.parentNode && typeof panelEl.parentNode.removeChild === "function") {
    panelEl.parentNode.removeChild(panelEl);
  }
  if (toggleEl && toggleEl.parentNode && typeof toggleEl.parentNode.removeChild === "function") {
    toggleEl.parentNode.removeChild(toggleEl);
  }
  if (d.document && d.document.body) removeClass(d.document.body, "axo-live-chat-open");
  if (typeof d.removeStyle === "function") {
    d.removeStyle(LIVE_CHAT_STYLE_ID, d.document);
  }

  panelEl = null;
  toggleEl = null;
  bannerEl = null;
  statusEl = null;
  messagesEl = null;
  switchBtnEl = null;
  titleEl = null;
  closeBtnEl = null;
  retryBtnEl = null;

  panelOpen = false;
  activeVideoId = null;
  continuationToken = null;
  switchTokens = [];
  errorCount = 0;
  chatDisabled = false;
  messageOrder = [];
  messageNodesById = Object.create(null);
  lastKnownLive = false;
  activeDeps = null;
  initialized = false;
  return true;
}
