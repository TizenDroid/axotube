// Pure response and action parsers for Desktop Live Chat (ES5 / Chromium 47+ safe).

import { MIN_POLL_MS, MAX_POLL_MS, DEFAULT_POLL_MS } from "./styles.js";

export function trimText(val) {
  if (val === null || val === undefined) return "";
  return String(val).replace(/^\s+|\s+$/g, "");
}

export function clearNode(el) {
  if (!el) return;
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

export function clampPollMs(ms) {
  var n = Number(ms);
  if (!isFinite(n) || n <= 0) return DEFAULT_POLL_MS;
  if (n < MIN_POLL_MS) return MIN_POLL_MS;
  if (n > MAX_POLL_MS) return MAX_POLL_MS;
  return Math.round(n);
}

function hasSuffix(h, suffix) {
  return h.length > suffix.length && h.slice(-suffix.length) === suffix;
}

export function isTrustedChatMediaHost(host) {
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

export function normalizeSafeImageUrl(url) {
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

export function pickThumbnailUrl(list) {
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

export function isArray(v) {
  return Object.prototype.toString.call(v) === "[object Array]";
}

export function extractSimpleOrRunsText(node) {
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

export function parseMessageRuns(runs) {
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

export function parseAuthorBadges(authorBadges) {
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

export function parseRankChip(beforeContentButtons) {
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

export function parseTextMessageRenderer(r, forceType) {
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

export function isReplayLiveChatResponse(nextResponse) {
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

export function extractNextPollInfo(liveChatResponse) {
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
