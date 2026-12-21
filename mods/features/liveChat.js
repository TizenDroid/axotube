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

export var MAX_LIVE_CHAT_MESSAGES = 50;
var MAX_BATCH_MESSAGES = MAX_LIVE_CHAT_MESSAGES;
export var LIVE_CHAT_OVERLAY_ID = "axotube-live-chat-panel";
export var LIVE_CHAT_TOGGLE_ID = "axotube-live-chat-toggle";
export var LIVE_CHAT_STYLE_ID = "axotube-live-chat-style";

var BANNER_ID = "axotube-live-chat-banner";
var STATUS_ID = "axotube-live-chat-status";
var MESSAGES_ID = "axotube-live-chat-messages";
var SWITCH_BTN_ID = "axotube-live-chat-switch";
var TITLE_ID = "axotube-live-chat-title";
var CLOSE_BTN_ID = "axotube-live-chat-close";
var RETRY_BTN_ID = "axotube-live-chat-retry";

var WEB_CLIENT_NAME = "WEB";
var WEB_CLIENT_VERSION = "2.20261217.11.00";
var REQUEST_TIMEOUT_MS = 10000;
var MIN_POLL_MS = 2000;
var MAX_POLL_MS = 10000;
var DEFAULT_POLL_MS = 5000;
var MAX_CONSECUTIVE_ERRORS = 5;
var CONTROLS_CHECK_INTERVAL_MS = 1500;
var NEAR_BOTTOM_PX = 80;

var KEY_C = 67;
var KEY_ESC = 27;
var KEY_ENTER = 13;
var KEY_LEFT = 37;
var KEY_UP = 38;
var KEY_RIGHT = 39;
var KEY_DOWN = 40;
var KEY_PAGE_UP = 33;
var KEY_PAGE_DOWN = 34;
var KEY_BLUE = 406;
var KEY_CH_UP = 427;
var KEY_CH_DOWN = 428;
var KEY_WEBOS_BACK = 461;
var KEY_TIZEN_BACK = 10009;

var LIVE_CHAT_CSS = [
  "body.app-quality-root.axo-live-chat-open ytlr-player-container,",
  "body.axo-live-chat-open ytlr-player-container{",
  "-webkit-transform:scale(0.6)!important;",
  "transform:scale(0.6)!important;",
  "-webkit-transform-origin:32px 28px!important;",
  "transform-origin:32px 28px!important;",
  "}",
  "#" + LIVE_CHAT_TOGGLE_ID + "{",
  "position:fixed;",
  "right:48px;",
  "bottom:216px;",
  "z-index:2147483000;",
  "display:none;",
  "-webkit-align-items:center;",
  "align-items:center;",
  "height:38px;",
  "padding:0 16px;",
  "border-radius:9999px;",
  "border:none;",
  "background-color:#272727;",
  "color:#f1f1f1;",
  "font-family:\"YouTube Sans\",Roboto,Arial,sans-serif;",
  "font-size:14px;",
  "font-weight:500;",
  "line-height:38px;",
  "cursor:pointer;",
  "pointer-events:auto;",
  "outline:none;",
  "}",
  "#" + LIVE_CHAT_TOGGLE_ID + ".axo-lc-visible{display:-webkit-inline-flex;display:inline-flex;}",
  ".axo-lc-live-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background-color:#ff0000;margin-right:8px;-webkit-flex-shrink:0;flex-shrink:0;}",
  "#" + LIVE_CHAT_TOGGLE_ID + ":hover,#" + LIVE_CHAT_TOGGLE_ID + ":focus,#" + LIVE_CHAT_TOGGLE_ID + ".axo-lc-focus{",
  "background-color:#f1f1f1;",
  "color:#0f0f0f;",
  "outline:none;",
  "}",
  "#" + LIVE_CHAT_OVERLAY_ID + "{",
  "position:fixed;",
  "top:24px;",
  "right:24px;",
  "bottom:24px;",
  "width:35%;",
  "min-width:340px;",
  "max-width:440px;",
  "z-index:2147483001;",
  "display:none;",
  "-webkit-flex-direction:column;",
  "flex-direction:column;",
  "border-radius:20px;",
  "background-color:#141414;",
  "color:#f1f1f1;",
  "font-family:\"YouTube Sans\",Roboto,Arial,sans-serif;",
  "font-size:15px;",
  "line-height:21px;",
  "overflow:hidden;",
  "pointer-events:auto;",
  "contain:layout style;",
  "}",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-open{display:-webkit-flex;display:flex;}",
  ".axo-lc-header{",
  "display:-webkit-flex;display:flex;",
  "-webkit-align-items:center;align-items:center;",
  "-webkit-justify-content:space-between;justify-content:space-between;",
  "padding:20px 20px 14px 20px;",
  "background-color:transparent;",
  "-webkit-flex-shrink:0;flex-shrink:0;",
  "}",
  ".axo-lc-title-wrap{display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;min-width:0;}",
  "#" + TITLE_ID + "{font-size:24px;font-weight:700;color:#f1f1f1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:-0.2px;}",
  ".axo-lc-controls{display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;-webkit-flex-shrink:0;flex-shrink:0;}",
  ".axo-lc-btn{",
  "border:none;",
  "background-color:#272727;",
  "color:#f1f1f1;",
  "border-radius:9999px;",
  "height:34px;",
  "padding:0 14px;",
  "font-family:\"YouTube Sans\",Roboto,Arial,sans-serif;",
  "font-size:13px;",
  "font-weight:500;",
  "line-height:34px;",
  "cursor:pointer;",
  "outline:none;",
  "margin-left:8px;",
  "}",
  ".axo-lc-btn:hover,.axo-lc-btn:focus,.axo-lc-btn.axo-lc-focus{background-color:#f1f1f1;color:#0f0f0f;outline:none;}",
  "#" + CLOSE_BTN_ID + "{width:34px;padding:0;font-size:19px;font-weight:500;text-align:center;}",
  "#" + BANNER_ID + "{",
  "display:none;",
  "margin:0 16px 10px 16px;",
  "padding:10px 14px;",
  "border-radius:12px;",
  "background-color:rgba(255,255,255,0.08);",
  "-webkit-flex-shrink:0;flex-shrink:0;",
  "}",
  "#" + BANNER_ID + ".axo-lc-has-banner{display:block;}",
  ".axo-lc-banner-hdr{font-size:11px;font-weight:700;color:#aaaaaa;text-transform:uppercase;margin-bottom:4px;letter-spacing:0.4px;}",
  "#" + STATUS_ID + "{",
  "display:none;",
  "margin:0 16px 8px 16px;",
  "padding:8px 12px;",
  "border-radius:10px;",
  "background-color:rgba(255,255,255,0.05);",
  "font-size:13px;",
  "color:#aaaaaa;",
  "-webkit-flex-shrink:0;flex-shrink:0;",
  "}",
  "#" + STATUS_ID + ".axo-lc-has-status{display:block;}",
  "#" + MESSAGES_ID + "{",
  "-webkit-flex:1;flex:1;",
  "overflow-y:auto;",
  "overflow-x:hidden;",
  "scrollbar-width:none;",
  "-ms-overflow-style:none;",
  "padding:4px 16px 16px 16px;",
  "contain:layout style;",
  "}",
  "#" + MESSAGES_ID + "::-webkit-scrollbar{display:none;width:0;height:0;}",
  "#" + LIVE_CHAT_OVERLAY_ID + " ytlr-live-chat-text-message-renderer,",
  "#" + LIVE_CHAT_OVERLAY_ID + " .axo-lc-item{",
  "display:-webkit-flex;display:flex;",
  "-webkit-align-items:flex-start;align-items:flex-start;",
  "padding:10px 12px;",
  "margin-bottom:8px;",
  "border-radius:12px;",
  "background-color:rgba(255,255,255,0.06);",
  "word-wrap:break-word;",
  "word-break:break-word;",
  "}",
  "#" + LIVE_CHAT_OVERLAY_ID + " ytlr-live-chat-paid-message-renderer,",
  "#" + LIVE_CHAT_OVERLAY_ID + " ytlr-live-chat-paid-sticker-renderer{",
  "display:block;",
  "margin-bottom:8px;",
  "border-radius:12px;",
  "overflow:hidden;",
  "background-color:rgba(21,101,192,0.9);",
  "color:#fff;",
  "}",
  ".axo-lc-sc-header{display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;padding:10px 12px;}",
  ".axo-lc-sc-meta{display:-webkit-flex;display:flex;-webkit-flex-direction:column;flex-direction:column;min-width:0;}",
  ".axo-lc-sc-amount{font-size:13px;font-weight:700;}",
  ".axo-lc-sc-body{padding:6px 12px 10px 12px;font-size:14px;line-height:20px;}",
  ".axo-lc-sticker-img{display:block;max-width:64px;max-height:64px;margin:4px auto 8px auto;}",
  ".axo-lc-membership{display:block;padding:10px 12px;margin-bottom:8px;border-radius:12px;background-color:rgba(15,157,88,0.22);}",
  ".axo-lc-gift{display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;padding:10px 12px;margin-bottom:8px;border-radius:12px;background-color:rgba(255,193,7,0.14);}",
  ".axo-lc-gift-img{width:28px;height:28px;margin-left:8px;-webkit-flex-shrink:0;flex-shrink:0;object-fit:contain;}",
  ".axo-lc-engagement{display:block;padding:10px 12px;margin-bottom:8px;border-radius:12px;background-color:rgba(255,255,255,0.05);color:#aaaaaa;font-size:13px;}",
  ".axo-lc-avatar{width:24px;height:24px;border-radius:50%;margin-right:10px;margin-top:1px;-webkit-flex-shrink:0;flex-shrink:0;background-color:#272727;object-fit:cover;}",
  ".axo-lc-avatar-fallback{display:inline-block;width:24px;height:24px;line-height:24px;text-align:center;border-radius:50%;margin-right:10px;margin-top:1px;-webkit-flex-shrink:0;flex-shrink:0;background-color:#3ea6ff;color:#0f0f0f;font-size:12px;font-weight:700;text-transform:uppercase;}",
  ".axo-lc-content{min-width:0;-webkit-flex:1;flex:1;font-size:14px;line-height:20px;}",
  ".axo-lc-author{display:inline-block;font-size:13px;font-weight:600;color:rgba(255,255,255,0.62);margin-right:6px;}",
  ".axo-lc-author-owner{color:#ffd600;}",
  ".axo-lc-author-mod{color:#5e84f1;}",
  ".axo-lc-badge{display:inline-block;width:14px;height:14px;vertical-align:middle;margin-right:4px;}",
  ".axo-lc-badge-text{display:inline-block;font-size:10px;font-weight:700;padding:1px 4px;border-radius:4px;margin-right:4px;background-color:rgba(255,255,255,0.16);color:#fff;vertical-align:middle;}",
  ".axo-lc-rank{display:inline-block;font-size:10px;font-weight:700;padding:1px 6px;border-radius:9999px;margin-right:5px;vertical-align:middle;background-color:rgba(255,255,255,0.18);color:#fff;}",
  ".axo-lc-msg{display:block;color:#f1f1f1;margin-top:2px;}",
  ".axo-lc-emoji{width:18px;height:18px;vertical-align:middle;margin:0 1px;object-fit:contain;}",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-compact ytlr-live-chat-text-message-renderer,",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-compact .axo-lc-item{padding:6px 10px;margin-bottom:5px;font-size:13px;line-height:18px;}",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-compact .axo-lc-avatar,#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-compact .axo-lc-avatar-fallback{width:20px;height:20px;line-height:20px;margin-right:8px;font-size:11px;}",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-compact .axo-lc-content{font-size:13px;line-height:18px;}",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-hide-sc ytlr-live-chat-paid-message-renderer,",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-hide-sc ytlr-live-chat-paid-sticker-renderer{display:none!important;}",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-hide-polls ytlr-live-chat-poll-renderer,",
  "#" + LIVE_CHAT_OVERLAY_ID + ".axo-lc-hide-polls .axo-lc-poll{display:none!important;}",
  ".axo-lc-retry-btn{margin-left:8px;height:30px;line-height:30px;padding:0 12px;border-radius:9999px;border:none;background-color:#272727;color:#f1f1f1;font-size:12px;font-weight:500;cursor:pointer;}",
  ".axo-lc-retry-btn:hover,.axo-lc-retry-btn:focus{background-color:#f1f1f1;color:#0f0f0f;outline:none;}",
].join("\n");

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

function trimText(val) {
  if (val === null || val === undefined) return "";
  return String(val).replace(/^\s+|\s+$/g, "");
}

function clearNode(el) {
  if (!el) return;
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

function clampPollMs(ms) {
  var n = Number(ms);
  if (!isFinite(n) || n <= 0) return DEFAULT_POLL_MS;
  if (n < MIN_POLL_MS) return MIN_POLL_MS;
  if (n > MAX_POLL_MS) return MAX_POLL_MS;
  return Math.round(n);
}

function hasSuffix(h, suffix) {
  return h.length > suffix.length && h.slice(-suffix.length) === suffix;
}

function isTrustedChatMediaHost(host) {
  var h = String(host || "").toLowerCase();
  if (!h || h.indexOf(".") === -1) return false;
  if (h === "localhost" || h === "127.0.0.1" || h.indexOf("127.") === 0 || h.indexOf("10.") === 0 || h.indexOf("192.168.") === 0 || h.indexOf("169.254.") === 0) return false;
  return (
    h === "yt3.ggpht.com" || h === "yt4.ggpht.com" || h === "i.ytimg.com" ||
    h === "www.youtube.com" || h === "youtube.com" ||
    hasSuffix(h, ".ytimg.com") ||
    hasSuffix(h, ".ggpht.com") ||
    hasSuffix(h, ".googleusercontent.com") ||
    hasSuffix(h, ".gstatic.com") ||
    hasSuffix(h, ".googleapis.com")
  );
}

function normalizeSafeImageUrl(url) {
  var s = trimText(url);
  if (!s) return "";
  if (s.indexOf("//") === 0) {
    s = "https:" + s;
  }
  var m = /^(https?):\/\/([^\/?#:]+)(?::\d+)?(?:[\/?#]|$)/i.exec(s);
  if (!m) return "";
  var host = m[2].toLowerCase();
  if (!isTrustedChatMediaHost(host)) return "";
  if ((host === "www.youtube.com" || host === "youtube.com") && !/^https?:\/\/(?:www\.)?youtube\.com\/(?:s|yts)\//i.test(s)) {
    return "";
  }
  if (host === "yt4.ggpht.com") {
    s = s.replace(/^https?:\/\/yt4\.ggpht\.com/i, "https://yt3.ggpht.com");
  }
  return s;
}

function pickThumbnailUrl(list) {
  if (!list || !list.length) return "";
  var best = "";
  var bestWidth = 0;
  for (var i = 0; i < list.length; i++) {
    var entry = list[i];
    var url = entry ? normalizeSafeImageUrl(entry.url) : "";
    if (!url) continue;
    var w = typeof entry.width === "number" && isFinite(entry.width) ? entry.width : 0;
    if (!best) {
      best = url;
      bestWidth = w;
    } else if (w >= 24 && (bestWidth < 24 || w < bestWidth)) {
      best = url;
      bestWidth = w;
    } else if (bestWidth < 24 && w > bestWidth) {
      best = url;
      bestWidth = w;
    }
  }
  return best;
}

function isArray(v) {
  return Object.prototype.toString.call(v) === "[object Array]";
}

function extractSimpleOrRunsText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node.simpleText === "string") return node.simpleText;
  if (typeof node.content === "string") return node.content;
  if (isArray(node.runs)) {
    var out = "";
    for (var i = 0; i < node.runs.length; i++) {
      var r = node.runs[i];
      if (!r) continue;
      if (typeof r.text === "string") {
        out += r.text;
      } else if (r.emoji) {
        var label =
          (r.emoji.image &&
            r.emoji.image.accessibility &&
            r.emoji.image.accessibility.accessibilityData &&
            r.emoji.image.accessibility.accessibilityData.label) ||
          r.emoji.emojiId ||
          (isArray(r.emoji.shortcuts) && r.emoji.shortcuts[0]) ||
          "";
        out += label;
      }
    }
    return out;
  }
  return "";
}

function parseMessageRuns(runs) {
  var out = [];
  if (!isArray(runs)) return out;
  for (var i = 0; i < runs.length; i++) {
    var run = runs[i];
    if (!run) continue;
    if (run.emoji) {
      var em = run.emoji;
      var imgUrl = pickThumbnailUrl(em.image && em.image.thumbnails);
      var alt =
        (em.image &&
          em.image.accessibility &&
          em.image.accessibility.accessibilityData &&
          em.image.accessibility.accessibilityData.label) ||
        em.emojiId ||
        (isArray(em.shortcuts) && em.shortcuts[0]) ||
        "";
      out.push({
        kind: "emoji",
        url: imgUrl,
        alt: String(alt),
        isCustom: !!em.isCustomEmoji,
      });
    } else if (run.text !== undefined && run.text !== null) {
      out.push({
        kind: "text",
        text: String(run.text),
        bold: !!run.bold,
        italics: !!run.italics,
      });
    }
  }
  return out;
}

function parseAuthorBadges(authorBadges) {
  var out = [];
  if (!isArray(authorBadges)) return out;
  for (var i = 0; i < authorBadges.length; i++) {
    var b = authorBadges[i] && authorBadges[i].liveChatAuthorBadgeRenderer;
    if (!b) continue;
    var iconUrl = pickThumbnailUrl(b.customThumbnail && b.customThumbnail.thumbnails);
    var iconType = b.icon && b.icon.iconType ? String(b.icon.iconType) : "";
    var tooltip = b.tooltip ? String(b.tooltip) : "";
    if (iconUrl || iconType || tooltip) {
      out.push({
        iconUrl: iconUrl,
        iconType: iconType,
        tooltip: tooltip,
      });
    }
  }
  return out;
}

function parseRankChip(beforeContentButtons) {
  if (!isArray(beforeContentButtons) || !beforeContentButtons.length) return null;
  var vm = beforeContentButtons[0] && beforeContentButtons[0].buttonViewModel;
  if (!vm) return null;
  var text = trimText(vm.title || vm.accessibilityText || "");
  if (!text) return null;
  return {
    text: text,
    backgroundColor: argbIntToCssRgba(vm.customBackgroundColor),
    fontColor: argbIntToCssRgba(vm.customFontColor),
    iconName: vm.iconName ? String(vm.iconName) : "",
  };
}

function parseTextMessageRenderer(r, forceType) {
  if (!r || typeof r !== "object") return null;
  return {
    type: forceType || "message",
    id: r.id ? String(r.id) : "",
    authorName: extractSimpleOrRunsText(r.authorName),
    authorPhoto: pickThumbnailUrl(r.authorPhoto && r.authorPhoto.thumbnails),
    runs: parseMessageRuns(r.message && r.message.runs),
    badges: parseAuthorBadges(r.authorBadges),
    rankChip: parseRankChip(r.beforeContentButtons),
    timestampText: extractSimpleOrRunsText(r.timestampText),
  };
}

export function argbIntToCssRgba(argb) {
  if (typeof argb !== "number" || !isFinite(argb)) return "";
  var n = argb >>> 0;
  var a = Math.round((((n >>> 24) & 0xff) / 255) * 1000) / 1000;
  var r = (n >>> 16) & 0xff;
  var g = (n >>> 8) & 0xff;
  var b = n & 0xff;
  return "rgba(" + r + "," + g + "," + b + "," + a + ")";
}

// Extracts the bootstrap continuation from a WEB /youtubei/v1/next response.
// Intentionally ignores subMenuItems on /next because those short tokens return HTTP 400.
export function extractLiveChatContinuation(nextResponse) {
  if (!nextResponse || typeof nextResponse !== "object") return null;
  var contents = nextResponse.contents;
  var twoCol = contents && contents.twoColumnWatchNextResults;
  var convBar = twoCol && twoCol.conversationBar;
  var renderer = convBar && convBar.liveChatRenderer;
  var conts = renderer && renderer.continuations;
  if (!isArray(conts) || !conts.length) return null;
  for (var i = 0; i < conts.length; i++) {
    var c = conts[i];
    if (!c) continue;
    var token =
      (c.reloadContinuationData && c.reloadContinuationData.continuation) ||
      (c.invalidationContinuationData && c.invalidationContinuationData.continuation) ||
      (c.timedContinuationData && c.timedContinuationData.continuation) ||
      (c.liveChatReplayContinuationData && c.liveChatReplayContinuationData.continuation) ||
      "";
    if (typeof token === "string" && token.length > 0) {
      return token;
    }
  }
  return null;
}

function isReplayLiveChatResponse(nextResponse) {
  if (!nextResponse || typeof nextResponse !== "object") return false;
  var contents = nextResponse.contents;
  var twoCol = contents && contents.twoColumnWatchNextResults;
  var convBar = twoCol && twoCol.conversationBar;
  var renderer = convBar && convBar.liveChatRenderer;
  if (!renderer || typeof renderer !== "object") return false;
  if (renderer.isReplay === true) return true;
  var conts = renderer.continuations;
  if (isArray(conts)) {
    for (var i = 0; i < conts.length; i++) {
      if (conts[i] && conts[i].liveChatReplayContinuationData) return true;
    }
  }
  return false;
}

// Extracts Top chat / Live chat switch tokens from a get_live_chat response header.
export function extractLiveChatSwitchTokens(liveChatResponse) {
  var cc = liveChatResponse && liveChatResponse.continuationContents;
  var lcc = cc && cc.liveChatContinuation;
  var header = lcc && lcc.header && lcc.header.liveChatHeaderRenderer;
  var selector = header && header.viewSelector && header.viewSelector.sortFilterSubMenuRenderer;
  var items = selector && selector.subMenuItems;
  if (!isArray(items) || !items.length) return [];
  var out = [];
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    if (!item) continue;
    var token =
      item.continuation &&
      item.continuation.reloadContinuationData &&
      item.continuation.reloadContinuationData.continuation;
    if (typeof token === "string" && token.length > 0) {
      out.push({
        title: trimText(item.title || ""),
        selected: !!item.selected,
        continuation: token,
      });
    }
  }
  return out;
}

function extractNextPollInfo(liveChatResponse) {
  var cc = liveChatResponse && liveChatResponse.continuationContents;
  var lcc = cc && cc.liveChatContinuation;
  if (!lcc || typeof lcc !== "object") return null;
  var conts = lcc.continuations;
  if (!isArray(conts) || !conts.length) {
    return { continuation: null, timeoutMs: DEFAULT_POLL_MS };
  }
  var c = conts[0];
  if (!c) return { continuation: null, timeoutMs: DEFAULT_POLL_MS };
  if (c.invalidationContinuationData && c.invalidationContinuationData.continuation) {
    return {
      continuation: String(c.invalidationContinuationData.continuation),
      timeoutMs: clampPollMs(c.invalidationContinuationData.timeoutMs),
    };
  }
  if (c.timedContinuationData && c.timedContinuationData.continuation) {
    return {
      continuation: String(c.timedContinuationData.continuation),
      timeoutMs: clampPollMs(c.timedContinuationData.timeoutMs),
    };
  }
  if (c.liveChatReplayContinuationData && c.liveChatReplayContinuationData.continuation) {
    return {
      continuation: String(c.liveChatReplayContinuationData.continuation),
      timeoutMs: clampPollMs(c.liveChatReplayContinuationData.timeUntilLastMessageMsec || DEFAULT_POLL_MS),
    };
  }
  if (c.reloadContinuationData && c.reloadContinuationData.continuation) {
    return {
      continuation: String(c.reloadContinuationData.continuation),
      timeoutMs: DEFAULT_POLL_MS,
    };
  }
  return { continuation: null, timeoutMs: DEFAULT_POLL_MS };
}

export function parseLiveChatAction(action) {
  if (!action || typeof action !== "object") return null;

  if (action.removeChatItemAction) {
    var remId = action.removeChatItemAction.targetItemId;
    if (!remId) return null;
    return {
      type: "remove",
      targetItemId: String(remId),
    };
  }

  if (action.addBannerToLiveChatCommand) {
    var banner =
      action.addBannerToLiveChatCommand.bannerRenderer &&
      action.addBannerToLiveChatCommand.bannerRenderer.liveChatBannerRenderer;
    if (!banner) return null;
    var hdr = banner.header && banner.header.liveChatBannerHeaderRenderer;
    var headerText = extractSimpleOrRunsText(hdr && hdr.text);
    var inner = banner.contents && banner.contents.liveChatTextMessageRenderer;
    var parsedInner = inner ? parseTextMessageRenderer(inner, "banner") : null;
    return {
      type: "banner",
      id: banner.actionId ? String(banner.actionId) : parsedInner ? parsedInner.id : "",
      headerText: headerText,
      authorName: parsedInner ? parsedInner.authorName : "",
      authorPhoto: parsedInner ? parsedInner.authorPhoto : "",
      runs: parsedInner ? parsedInner.runs : [],
      badges: parsedInner ? parsedInner.badges : [],
      rankChip: parsedInner ? parsedInner.rankChip : null,
      message: parsedInner,
    };
  }

  if (!action.addChatItemAction || !action.addChatItemAction.item) {
    return null;
  }

  var item = action.addChatItemAction.item;
  var clientId = action.addChatItemAction.clientId ? String(action.addChatItemAction.clientId) : "";

  if (item.liveChatPlaceholderItemRenderer) {
    return null;
  }

  if (item.liveChatTextMessageRenderer) {
    var textMsg = parseTextMessageRenderer(item.liveChatTextMessageRenderer, "message");
    if (textMsg && !textMsg.id && clientId) textMsg.id = clientId;
    return textMsg;
  }

  if (item.liveChatPaidMessageRenderer) {
    var sc = item.liveChatPaidMessageRenderer;
    return {
      type: "superchat",
      id: sc.id ? String(sc.id) : clientId,
      authorName: extractSimpleOrRunsText(sc.authorName),
      authorPhoto: pickThumbnailUrl(sc.authorPhoto && sc.authorPhoto.thumbnails),
      amount: extractSimpleOrRunsText(sc.purchaseAmountText),
      runs: parseMessageRuns(sc.message && sc.message.runs),
      badges: parseAuthorBadges(sc.authorBadges),
      timestampText: extractSimpleOrRunsText(sc.timestampText),
      headerBg: argbIntToCssRgba(sc.headerBackgroundColor),
      headerColor: argbIntToCssRgba(sc.headerTextColor),
      bodyBg: argbIntToCssRgba(sc.bodyBackgroundColor),
      bodyColor: argbIntToCssRgba(sc.bodyTextColor),
      authorColor: argbIntToCssRgba(sc.authorNameTextColor),
    };
  }

  if (item.liveChatPaidStickerRenderer) {
    var st = item.liveChatPaidStickerRenderer;
    var stickerImg = st.sticker && st.sticker.thumbnails;
    var stickerAlt =
      (st.sticker &&
        st.sticker.accessibility &&
        st.sticker.accessibility.accessibilityData &&
        st.sticker.accessibility.accessibilityData.label) ||
      "";
    return {
      type: "sticker",
      id: st.id ? String(st.id) : clientId,
      authorName: extractSimpleOrRunsText(st.authorName),
      authorPhoto: pickThumbnailUrl(st.authorPhoto && st.authorPhoto.thumbnails),
      amount: extractSimpleOrRunsText(st.purchaseAmountText),
      stickerUrl: pickThumbnailUrl(stickerImg),
      stickerAlt: String(stickerAlt),
      badges: parseAuthorBadges(st.authorBadges),
      timestampText: extractSimpleOrRunsText(st.timestampText),
      headerBg: argbIntToCssRgba(st.moneyChipBackgroundColor || st.headerBackgroundColor),
      headerColor: argbIntToCssRgba(st.moneyChipTextColor || st.headerTextColor),
      bodyBg: argbIntToCssRgba(st.backgroundColor || st.bodyBackgroundColor),
      bodyColor: argbIntToCssRgba(st.bodyTextColor || st.moneyChipTextColor),
      authorColor: argbIntToCssRgba(st.authorNameTextColor),
    };
  }

  if (item.liveChatMembershipItemRenderer) {
    var mem = item.liveChatMembershipItemRenderer;
    return {
      type: "membership",
      id: mem.id ? String(mem.id) : clientId,
      authorName: extractSimpleOrRunsText(mem.authorName),
      authorPhoto: pickThumbnailUrl(mem.authorPhoto && mem.authorPhoto.thumbnails),
      headerPrimary: extractSimpleOrRunsText(mem.headerPrimaryText),
      headerSubtext: extractSimpleOrRunsText(mem.headerSubtext),
      runs: parseMessageRuns(mem.message && mem.message.runs),
      badges: parseAuthorBadges(mem.authorBadges),
      timestampText: extractSimpleOrRunsText(mem.timestampText),
    };
  }

  if (item.giftMessageViewModel) {
    var g = item.giftMessageViewModel;
    var gAuthor = trimText(extractSimpleOrRunsText(g.authorName));
    var gText = extractSimpleOrRunsText(g.text);
    var gAvatarSources =
      g.authorAvatar &&
      g.authorAvatar.avatarViewModel &&
      g.authorAvatar.avatarViewModel.image &&
      g.authorAvatar.avatarViewModel.image.sources;
    var gImgSources = g.giftImage && g.giftImage.sources;
    return {
      type: "gift",
      id: g.id ? String(g.id) : clientId,
      authorName: gAuthor,
      authorPhoto: pickThumbnailUrl(gAvatarSources),
      text: gText,
      giftImageUrl: pickThumbnailUrl(gImgSources),
      runs: gText ? [{ kind: "text", text: gText, bold: false, italics: false }] : [],
    };
  }

  if (item.liveChatViewerEngagementMessageRenderer) {
    var eng = item.liveChatViewerEngagementMessageRenderer;
    var engRuns = parseMessageRuns(eng.message && eng.message.runs);
    return {
      type: "engagement",
      id: eng.id ? String(eng.id) : clientId,
      runs: engRuns,
      text: extractSimpleOrRunsText(eng.message),
    };
  }

  return null;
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
  return {
    client: {
      clientName: WEB_CLIENT_NAME,
      clientVersion: WEB_CLIENT_VERSION,
      hl: "en",
      gl: "US",
    },
  };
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
        if (/^(?:[•·]\s*)?live$/i.test(txt) || /watching/i.test(txt)) {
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
    var video = typeof d.getCurrentVideo === "function" ? d.getCurrentVideo() : null;
    if (!video && d.document && typeof d.document.querySelector === "function") {
      try { video = d.document.querySelector("video"); } catch (e) {}
    }
    isLive = detectLiveStream(video, d.document, d);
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
