// Long-press peek. A long press shows a large title and thumbnail for the video.
// This swaps each one for the other version, the one not currently on the grid:
//   DeArrow title on, peek shows the original title; DeArrow title off, peek shows
//   the DeArrow title. The same rule applies to thumbnails, field by field.
// Supports both showMenuCommand and openPopupAction menu wrappers, extracts
// videoId from menu.contentId, menu items' watchEndpoint/feedbackEndpoint, or
// the currently focused tile as fallback (long-press menus only), and appends View Original Title /
// View Original Thumbnail items when a menu items array is present.
import { configRead } from "../config.js";
import { getFocusedLeaf, queryOne } from "../shared/ytSelectors.js";
import { getLockupVideoId } from "../shared/lockupHelper.js";
import {
  deArrowTitleFor,
  deArrowThumbnailsFor,
  getDeArrowData,
  getOriginalTile,
} from "./deArrow.js";

var THUMB_ID_RE = /\/vi(?:_webp)?\/([a-zA-Z0-9_-]{11})\//;
var DEARROW_VID_RE = /[?&]videoID=([a-zA-Z0-9_-]{11})(?:&|$)/;

function extractVideoIdFromUrl(str) {
  if (typeof str !== "string" || !str) return null;
  var m = THUMB_ID_RE.exec(str);
  if (m && m[1]) return m[1];
  var dm = DEARROW_VID_RE.exec(str);
  if (dm && dm[1]) return dm[1];
  return null;
}

function extractVideoIdFromEndpoint(ep) {
  if (!ep || typeof ep !== "object") return null;
  if (ep.watchEndpoint && ep.watchEndpoint.videoId) return ep.watchEndpoint.videoId;
  if (ep.feedbackEndpoint && ep.feedbackEndpoint.videoId) return ep.feedbackEndpoint.videoId;
  if (
    ep.feedbackEndpoint &&
    ep.feedbackEndpoint.uiActions &&
    ep.feedbackEndpoint.uiActions.videoId
  ) {
    return ep.feedbackEndpoint.uiActions.videoId;
  }
  if (
    ep.playlistEditEndpoint &&
    ep.playlistEditEndpoint.customAction &&
    ep.playlistEditEndpoint.customAction.parameters
  ) {
    var p = ep.playlistEditEndpoint.customAction.parameters;
    if (p.tileRenderer && p.tileRenderer.contentId) return p.tileRenderer.contentId;
    if (p.lockupViewModel) {
      if (p.lockupViewModel.contentId) return p.lockupViewModel.contentId;
      var lvId = getLockupVideoId(p.lockupViewModel);
      if (lvId) return lvId;
    }
    if (p.contentId) return p.contentId;
    if (p.videoId) return p.videoId;
  }
  if (
    ep.signalAction &&
    ep.signalAction.customAction &&
    ep.signalAction.customAction.parameters &&
    ep.signalAction.customAction.parameters.videoId
  ) {
    return ep.signalAction.customAction.parameters.videoId;
  }
  if (ep.commandExecutorCommand && Array.isArray(ep.commandExecutorCommand.commands)) {
    for (var i = 0; i < ep.commandExecutorCommand.commands.length; i++) {
      var found = extractVideoIdFromEndpoint(ep.commandExecutorCommand.commands[i]);
      if (found) return found;
    }
  }
  return null;
}

function extractVideoIdFromMenuItems(items) {
  if (!Array.isArray(items)) return null;
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    if (!item || typeof item !== "object") continue;
    var renderer =
      item.menuServiceItemRenderer ||
      item.menuNavigationItemRenderer ||
      item.compactLinkRenderer ||
      item.tileButtonRenderer;
    if (!renderer || typeof renderer !== "object") continue;
    var endpoints = [
      renderer.serviceEndpoint,
      renderer.navigationEndpoint,
      renderer.command,
      renderer.onSelectCommand,
    ];
    for (var j = 0; j < endpoints.length; j++) {
      var vid = extractVideoIdFromEndpoint(endpoints[j]);
      if (vid) return vid;
    }
  }
  return null;
}

function isTileTag(tagName) {
  if (!tagName) return false;
  var upper = String(tagName).toUpperCase();
  return upper === "YTLR-TILE-RENDERER" || upper === "YT-LOCKUP-VIEW-MODEL";
}

function extractVideoIdFromFocusedTile() {
  if (typeof document === "undefined" || !document) return null;
  var tile = null;
  if (typeof getFocusedLeaf === "function") {
    try {
      var leaf = getFocusedLeaf(document, typeof window !== "undefined" ? window : undefined);
      var node = leaf;
      var depth = 0;
      while (node && node !== document && depth < 16) {
        if (isTileTag(node.tagName)) {
          tile = node;
          break;
        }
        node = node.parentNode;
        depth += 1;
      }
    } catch (e) {}
  }
  if (!tile) {
    try {
      tile = queryOne("focusedTile", document);
    } catch (e) {}
  }
  if (!tile) return null;

  if (typeof tile.getAttribute === "function") {
    var keys = ["content-id", "data-content-id", "video-id", "data-video-id"];
    for (var i = 0; i < keys.length; i++) {
      var val = tile.getAttribute(keys[i]);
      if (val && typeof val === "string") return val;
    }
  }
  if (typeof tile.querySelector === "function") {
    try {
      var thumb = tile.querySelector("ytlr-thumbnail-details");
      if (thumb && thumb.style && thumb.style.backgroundImage) {
        var bgId = extractVideoIdFromUrl(thumb.style.backgroundImage);
        if (bgId) return bgId;
      }
      var img = tile.querySelector("img");
      if (img) {
        var src = img.src || (typeof img.getAttribute === "function" ? img.getAttribute("src") : "");
        var imgId = extractVideoIdFromUrl(src);
        if (imgId) return imgId;
      }
    } catch (e) {}
  }
  return null;
}

function resolveMenuDescriptor(cmd) {
  if (!cmd || typeof cmd !== "object") return null;

  if (cmd.showMenuCommand && typeof cmd.showMenuCommand === "object") {
    var smc = cmd.showMenuCommand;
    var smcItems =
      smc.menu && smc.menu.menuRenderer && Array.isArray(smc.menu.menuRenderer.items)
        ? smc.menu.menuRenderer.items
        : null;
    return {
      header: smc,
      items: smcItems,
      contentId: smc.contentId || null,
      itemStyle: "menuServiceItemRenderer",
      tileFallback: true,
    };
  }

  if (cmd.openPopupAction && cmd.openPopupAction.popup && typeof cmd.openPopupAction.popup === "object") {
    var popup = cmd.openPopupAction.popup;

    if (popup.menuPopupRenderer && typeof popup.menuPopupRenderer === "object") {
      return {
        header: popup.menuPopupRenderer,
        items: Array.isArray(popup.menuPopupRenderer.items) ? popup.menuPopupRenderer.items : null,
        contentId: popup.menuPopupRenderer.contentId || null,
        itemStyle: "menuServiceItemRenderer",
        tileFallback: true,
      };
    }

    var panel =
      (popup.overlaySectionRenderer &&
        popup.overlaySectionRenderer.overlay &&
        popup.overlaySectionRenderer.overlay.overlayTwoPanelRenderer &&
        popup.overlaySectionRenderer.overlay.overlayTwoPanelRenderer.actionPanel &&
        popup.overlaySectionRenderer.overlay.overlayTwoPanelRenderer.actionPanel.overlayPanelRenderer) ||
      popup.overlayPanelRenderer ||
      null;

    if (panel && typeof panel === "object") {
      var header =
        (panel.header && panel.header.overlayPanelHeaderRenderer) || panel;
      var items =
        panel.content &&
        panel.content.overlayPanelItemListRenderer &&
        Array.isArray(panel.content.overlayPanelItemListRenderer.items)
          ? panel.content.overlayPanelItemListRenderer.items
          : null;
      return {
        header: header,
        items: items,
        contentId: panel.contentId || (header && header.contentId) || null,
        itemStyle: "compactLinkRenderer",
        // Settings and player panels open as overlay panels too, on top of a
        // page whose tile still counts as focused. That tile is not their video.
        tileFallback: false,
      };
    }
  }

  return null;
}

function hasCustomPeekAction(items, actionName) {
  if (!Array.isArray(items)) return false;
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    if (!item || typeof item !== "object") continue;
    var r = item.menuServiceItemRenderer || item.compactLinkRenderer;
    var act =
      r &&
      r.serviceEndpoint &&
      r.serviceEndpoint.signalAction &&
      r.serviceEndpoint.signalAction.customAction &&
      r.serviceEndpoint.signalAction.customAction.action;
    if (act === actionName) return true;
  }
  return false;
}

function buildPeekMenuItem(itemStyle, label, actionName, params) {
  var endpoint = {
    signalAction: {
      signal: "POPUP_BACK",
      customAction: {
        action: actionName,
        parameters: params,
      },
    },
  };
  if (itemStyle === "compactLinkRenderer") {
    return {
      compactLinkRenderer: {
        title: { simpleText: label },
        icon: { iconType: "VISIBILITY" },
        serviceEndpoint: endpoint,
      },
    };
  }
  return {
    menuServiceItemRenderer: {
      text: { runs: [{ text: label }] },
      icon: { iconType: "VISIBILITY" },
      serviceEndpoint: endpoint,
    },
  };
}

export function applyDeArrowPeek(cmd) {
  if (!configRead("enableDeArrowPeek")) return;
  var desc = resolveMenuDescriptor(cmd);
  if (!desc) return;

  var videoId =
    desc.contentId ||
    extractVideoIdFromMenuItems(desc.items) ||
    (desc.tileFallback ? extractVideoIdFromFocusedTile() : null);
  if (!videoId) return;

  var original = getOriginalTile(videoId);
  var data = getDeArrowData(videoId);
  if (!original && !data) return;

  var titleOn = !!configRead("enableDeArrowTitles");
  var thumbnailOn = !!configRead("enableDeArrowThumbnails");
  var otherTitle = titleOn
    ? original && original.title
    : data
      ? deArrowTitleFor(data)
      : null;
  var otherThumbs = thumbnailOn
    ? original && original.thumbnails
    : data
      ? deArrowThumbnailsFor(videoId, data)
      : null;

  if (desc.header && desc.header.title && otherTitle) {
    desc.header.title = { simpleText: otherTitle };
  }

  if (desc.header && desc.header.thumbnail && otherThumbs) {
    desc.header.thumbnail = { thumbnails: otherThumbs };
  }

  if (Array.isArray(desc.items)) {
    if (otherTitle && !hasCustomPeekAction(desc.items, "AXO_DEARROW_PEEK_TITLE")) {
      desc.items.push(
        buildPeekMenuItem(
          desc.itemStyle,
          titleOn ? "View Original Title" : "View DeArrow Title",
          "AXO_DEARROW_PEEK_TITLE",
          { videoId: videoId, title: otherTitle },
        ),
      );
    }
    if (otherThumbs && otherThumbs.length > 0 && !hasCustomPeekAction(desc.items, "AXO_DEARROW_PEEK_THUMBNAIL")) {
      desc.items.push(
        buildPeekMenuItem(
          desc.itemStyle,
          thumbnailOn ? "View Original Thumbnail" : "View DeArrow Thumbnail",
          "AXO_DEARROW_PEEK_THUMBNAIL",
          { videoId: videoId, thumbnails: otherThumbs },
        ),
      );
    }
  }
}
