import { t } from "../translations/t.js";
import { dispatchNativeCommand, hasNativeResolver } from "../shared/nativeCommand.js";
import { getHostBridge } from "../shared/nativeHost.js";
import { configRead } from "../config.js";

// The one "Add to Queue" menu entry, shared by every long-press menu builder.
export function queueMenuItem(videoPayload) {
  return MenuServiceItemRenderer(t("menu.addToQueue"), {
    clickTrackingParams: null,
    playlistEditEndpoint: {
      customAction: {
        action: "ADD_TO_QUEUE",
        parameters: videoPayload,
      },
    },
  });
}

// The "Video Details" menu entry, shared by every long-press menu builder.
// The "OLED Audio-Only Mode" menu entry, shared by long-press menus.
export function audioModeMenuItem() {
  return MenuServiceItemRenderer(t("menu.audioOnlyMode"), {
    clickTrackingParams: null,
    signalAction: {
      customAction: {
        action: "AXO_TOGGLE_AUDIO_MODE",
        parameters: null,
      },
    },
  });
}

export function sbJumpHighlightMenuItem() {
  return MenuServiceItemRenderer(t("menu.sbJumpHighlight"), {
    clickTrackingParams: null,
    signalAction: {
      customAction: {
        action: "AXO_SB_JUMP_HIGHLIGHT",
        parameters: null,
      },
    },
  });
}

export function sbUndoSkipMenuItem() {
  return MenuServiceItemRenderer(t("menu.sbUndoSkip"), {
    clickTrackingParams: null,
    signalAction: {
      customAction: {
        action: "AXO_SB_UNDO_SKIP",
        parameters: null,
      },
    },
  });
}

export function sbUpvoteMenuItem() {
  return MenuServiceItemRenderer(t("menu.sbUpvote"), {
    clickTrackingParams: null,
    signalAction: {
      customAction: {
        action: "AXO_SB_UPVOTE",
        parameters: null,
      },
    },
  });
}

export function sbDownvoteMenuItem() {
  return MenuServiceItemRenderer(t("menu.sbDownvote"), {
    clickTrackingParams: null,
    signalAction: {
      customAction: {
        action: "AXO_SB_DOWNVOTE",
        parameters: null,
      },
    },
  });
}

export function liveEdgeMenuItem() {
  return MenuServiceItemRenderer(t("menu.jumpToLiveEdge"), {
    clickTrackingParams: null,
    signalAction: {
      customAction: {
        action: "AXO_JUMP_TO_LIVE_EDGE",
        parameters: null,
      },
    },
  });
}

export function videoDetailsMenuItem(detailsPayload) {
  return MenuServiceItemRenderer(t("menu.videoDetails"), {
    clickTrackingParams: null,
    signalAction: {
      customAction: {
        action: "AXO_VIDEO_DETAILS",
        parameters: detailsPayload,
      },
    },
  });
}

export function hideChannelMenuItem(channelName) {
  return MenuServiceItemRenderer(t("menu.hideChannel"), {
    clickTrackingParams: null,
    signalAction: {
      customAction: {
        action: "AXO_HIDE_CHANNEL",
        parameters: channelName,
      },
    },
  });
}

function dispatchCommand(cmd, _) {
  return dispatchNativeCommand(cmd, _);
}

function canDispatch() {
  return hasNativeResolver();
}

var TOAST_DEDUP_MS = 900;
var TOAST_COALESCE_MS = 450;
var lastToastTitle = "";
var lastToastSubtitle = "";
var lastToastAt = 0;
var pendingToastTimer = null;
var pendingToastPayload = null;

function dispatchToastNow(safeTitle, safeSubtitle, thumbnails) {
  var overlayToastRenderer = {
    title: {
      simpleText: safeTitle,
    },
    subtitle: {
      simpleText: safeSubtitle,
    },
    accessibilityData: {
      accessibilityData: {
        label: safeSubtitle ? safeTitle + " - " + safeSubtitle : safeTitle,
      },
    },
    trackingParams: "CAEQlYkGGhMI",
  };

  if (thumbnails && thumbnails.length > 0) {
    overlayToastRenderer.image = { thumbnails: thumbnails };
  }

  var toastCmd = {
    openPopupAction: {
      popupType: "TOAST",
      popup: {
        overlayToastRenderer: overlayToastRenderer,
      },
    },
  };
  try {
    if (typeof configRead === "function" && configRead("enableWebosNativeToasts") && typeof getHostBridge === "function") {
      var bridge = getHostBridge();
      if (bridge && typeof bridge.showNativeToast === "function") {
        bridge.showNativeToast(safeSubtitle ? safeTitle + " - " + safeSubtitle : safeTitle);
      }
    }
  } catch (e) {}
  lastToastTitle = safeTitle;
  lastToastSubtitle = safeSubtitle;
  lastToastAt = Date.now();
  dispatchCommand(toastCmd);
}

function resetToastCoalescerForTests() {
  if (pendingToastTimer !== null && typeof clearTimeout === "function") {
    try { clearTimeout(pendingToastTimer); } catch (e) {}
  }
  pendingToastTimer = null;
  pendingToastPayload = null;
  lastToastTitle = "";
  lastToastSubtitle = "";
  lastToastAt = 0;
}

function showToast(title, subtitle, thumbnails) {
  var safeTitle =
    typeof title === "string" && title.trim()
      ? title.trim().toLowerCase() === "axotube"
        ? "AxoTube"
        : title
      : "AxoTube";
  var safeSubtitle = subtitle === undefined || subtitle === null ? "" : String(subtitle);
  var now = Date.now();
  var elapsed = now - lastToastAt;

  // Suppress identical back-to-back toasts within the dedup window.
  // Also cancel any pending trailing toast for this title so cycling back to
  // the original subtitle (e.g. A -> B -> A) never dispatches stale B later.
  if (safeTitle === lastToastTitle && safeSubtitle === lastToastSubtitle && elapsed >= 0 && elapsed < TOAST_DEDUP_MS) {
    if (pendingToastTimer !== null && typeof clearTimeout === "function") {
      try { clearTimeout(pendingToastTimer); } catch (e) {}
    }
    pendingToastTimer = null;
    pendingToastPayload = null;
    return;
  }

  // Coalesce rapid updates for the same toast title (e.g. cycling speed/zoom/seek)
  // so YouTube TV's FIFO toast queue does not build a multi-second backlog.
  if (safeTitle === lastToastTitle && elapsed >= 0 && elapsed < TOAST_COALESCE_MS && typeof setTimeout === "function") {
    pendingToastPayload = {
      title: safeTitle,
      subtitle: safeSubtitle,
      thumbnails: thumbnails,
    };
    if (pendingToastTimer !== null && typeof clearTimeout === "function") {
      try { clearTimeout(pendingToastTimer); } catch (e) {}
    }
    pendingToastTimer = setTimeout(function () {
      pendingToastTimer = null;
      var payload = pendingToastPayload;
      pendingToastPayload = null;
      if (!payload) return;
      if (payload.title === lastToastTitle && payload.subtitle === lastToastSubtitle) return;
      dispatchToastNow(payload.title, payload.subtitle, payload.thumbnails);
    }, TOAST_COALESCE_MS);
    return;
  }

  var pendingToFlush = pendingToastPayload;
  if (pendingToastTimer !== null && typeof clearTimeout === "function") {
    try { clearTimeout(pendingToastTimer); } catch (e) {}
  }
  pendingToastTimer = null;
  pendingToastPayload = null;
  if (
    pendingToFlush &&
    pendingToFlush.title !== safeTitle &&
    (pendingToFlush.title !== lastToastTitle || pendingToFlush.subtitle !== lastToastSubtitle)
  ) {
    dispatchToastNow(pendingToFlush.title, pendingToFlush.subtitle, pendingToFlush.thumbnails);
  }

  dispatchToastNow(safeTitle, safeSubtitle, thumbnails);
}

function OverlayPanelHeaderRenderer(title, subtitle, thumbnails) {
  return {
    overlayPanelHeaderRenderer: {
      title: {
        simpleText: title,
      },
      subtitle: {
        simpleText: subtitle,
      },
      image: {
        thumbnails: thumbnails,
      },
      style: "OVERLAY_PANEL_HEADER_STYLE_VIDEO_THUMBNAIL",
    },
  };
}

function Modal(header, content, id, update) {
  const titleSubtitleObj =
    typeof header === "string"
      ? { title: header, subtitle: "" }
      : header || { title: "", subtitle: "" };
  const overlayPanelHeaderRenderer = titleSubtitleObj.overlayPanelHeaderRenderer || {
    title: {
      simpleText: titleSubtitleObj.title,
    },
  };
  const modalCmd = {
    openPopupAction: {
      popupType: "MODAL",
      popup: {
        overlaySectionRenderer: {
          overlay: {
            overlayTwoPanelRenderer: {
              actionPanel: {
                overlayPanelRenderer: {
                  header: {
                    overlayPanelHeaderRenderer,
                  },
                  content,
                },
              },
              backButton: {
                buttonRenderer: {
                  accessibilityData: {
                    accessibilityData: {
                      label: "Back",
                    },
                  },
                  command: {
                    signalAction: {
                      signal: "POPUP_BACK",
                    },
                  },
                },
              },
            },
          },
          dismissalCommand: {
            signalAction: {
              signal: "POPUP_BACK",
            },
          },
        },
      },
      uniqueId: id,
    },
  };

  if (titleSubtitleObj.subtitle) {
    modalCmd.openPopupAction.popup.overlaySectionRenderer.overlay.overlayTwoPanelRenderer.actionPanel.overlayPanelRenderer.header.overlayPanelHeaderRenderer.subtitle =
      {
        simpleText: titleSubtitleObj.subtitle,
      };
  }

  if (update) {
    modalCmd.openPopupAction.shouldMatchUniqueId = true;
    modalCmd.openPopupAction.updateAction = true;
  }

  return modalCmd;
}

function showModal(header, content, id, update) {
  const modalCmd = Modal(header, content, id, update);
  dispatchCommand(modalCmd);
}

function overlayPanelItemListRenderer(items, selectedIndex) {
  return {
    overlayPanelItemListRenderer: {
      items,
      selectedIndex,
    },
  };
}

function buttonItem(title, icon, commands) {
  const button = {
    compactLinkRenderer: {
      serviceEndpoint: {
        commandExecutorCommand: {
          commands,
        },
      },
    },
  };

  if (title) {
    button.compactLinkRenderer.title = {
      simpleText: title.title,
    };
  }

  if (title && title.subtitle) {
    button.compactLinkRenderer.subtitle = {
      simpleText: title.subtitle,
    };
  }

  if (icon) {
    button.compactLinkRenderer.icon = {
      iconType: icon.icon,
    };
  }

  if (icon && icon.secondaryIcon) {
    button.compactLinkRenderer.secondaryIcon = {
      iconType: icon.secondaryIcon,
    };
  }

  return button;
}

function timelyAction(text, icon, command, triggerTimeMs, timeoutMs) {
  return {
    timelyActionRenderer: {
      actionButtons: [
        {
          buttonRenderer: {
            isDisabled: false,
            text: {
              runs: [
                {
                  text: text,
                },
              ],
            },
            icon: {
              iconType: icon,
            },
            trackingParams: null,
            command,
          },
        },
      ],
      triggerTimeMs,
      timeoutMs,
      type: "",
    },
  };
}

function longPressData(data) {
  return {
    clickTrackingParams: null,
    showMenuCommand: {
      contentId: data.videoId,
      thumbnail: {
        thumbnails: data.thumbnails,
      },
      title: {
        simpleText: data.title,
      },
      subtitle: {
        simpleText: data.subtitle,
      },
      menu: {
        menuRenderer: {
          items: [
            MenuNavigationItemRenderer(t("menu.play"), {
              clickTrackingParams: null,
              watchEndpoint: data.watchEndpointData,
            }),
            MenuServiceItemRenderer(t("menu.saveWatchLater"), {
              clickTrackingParams: null,
              playlistEditEndpoint: {
                playlistId: "WL",
                actions: [
                  {
                    addedVideoId: data.videoId,
                    action: "ACTION_ADD_VIDEO",
                  },
                ],
              },
            }),
            MenuNavigationItemRenderer(t("menu.saveToPlaylist"), {
              clickTrackingParams: null,
              addToPlaylistEndpoint: {
                videoId: data.videoId,
              },
            }),
            queueMenuItem(data.item),
            videoDetailsMenuItem(
              data.details || {
                videoId: data.videoId,
                title: data.title,
                channel: data.subtitle,
                thumbnails: data.thumbnails,
              },
            ),
          ],
          trackingParams: null,
          accessibility: {
            accessibilityData: {
              label: "Video options",
            },
          },
        },
      },
    },
  };
}

function MenuServiceItemRenderer(text, serviceEndpoint) {
  return {
    menuServiceItemRenderer: {
      text: {
        runs: [
          {
            text,
          },
        ],
      },
      serviceEndpoint,
      trackingParams: null,
    },
  };
}

function MenuNavigationItemRenderer(text, navigateEndpoint) {
  return {
    menuNavigationItemRenderer: {
      text: {
        runs: [
          {
            text,
          },
        ],
      },
      navigationEndpoint: navigateEndpoint,
      trackingParams: null,
    },
  };
}

function SettingsCategory(categoryId, items, title) {
  const category = {
    settingCategoryCollectionRenderer: {
      items,
      categoryId,
      focused: false,
      trackingParams: "null",
    },
  };

  if (title) {
    category.settingCategoryCollectionRenderer.title = {
      runs: [
        {
          text: title,
        },
      ],
    };
  }

  return category;
}

function SettingActionRenderer(title, itemId, serviceEndpoint, summary, thumbnail) {
  return {
    settingActionRenderer: {
      title: {
        runs: [
          {
            text: title,
          },
        ],
      },
      serviceEndpoint,
      summary: {
        runs: [
          {
            text: summary,
          },
        ],
      },
      trackingParams: "null",
      actionLabel: {
        runs: [
          {
            text: title,
          },
        ],
      },
      itemId,
      thumbnail: {
        thumbnails: [
          {
            url: thumbnail,
          },
        ],
      },
    },
  };
}

function scrollPaneRenderer(items) {
  return {
    scrollPaneRenderer: {
      content: {
        scrollPaneItemListRenderer: {
          items,
        },
      },
    },
  };
}

function overlayMessageRenderer(simpleText) {
  return {
    overlayMessageRenderer: {
      title: {
        simpleText,
      },
    },
  };
}

function ShelfRenderer(simpleText, items, selectedIndex = 0) {
  return {
    shelfRenderer: {
      shelfHeaderRenderer: {
        title: {
          simpleText,
        },
      },
      tvhtml5ShelfRendererType: "TVHTML5_SHELF_RENDERER_TYPE_GRID",
      content: {
        horizontalListRenderer: {
          items,
          selectedIndex,
          visibleItemCount: 3,
        },
      },
    },
  };
}

function TileRenderer(simpleText, onSelectCommand) {
  return {
    tileRenderer: {
      contentType: "TILE_CONTENT_TYPE_VIDEO",
      metadata: {
        tileMetadataRenderer: {
          title: {
            simpleText,
          },
        },
      },
      onSelectCommand,
      style: "TILE_STYLE_YTLR_DEFAULT",
    },
  };
}

function QrCodeRenderer(url) {
  return {
    qrCodeRenderer: {
      qrCodeImage: {
        thumbnails: [
          {
            url,
          },
        ],
      },
      style: "QR_CODE_RENDERER_STYLE_ATA_SIDESHEET",
      trackingParams: null,
    },
  };
}

function ButtonRenderer(disabled, text, iconType, command) {
  return {
    isDisabled: disabled,
    text: {
      runs: [
        {
          text: text,
        },
      ],
    },
    accessibilityData: {
      accessibilityData: {
        label: text,
      },
    },
    icon: {
      iconType,
    },
    command: command,
    trackingParams: null,
  };
}

export {
  showToast,
  resetToastCoalescerForTests,
  canDispatch,
  Modal,
  OverlayPanelHeaderRenderer,
  showModal,
  buttonItem,
  overlayPanelItemListRenderer,
  overlayMessageRenderer,
  timelyAction,
  scrollPaneRenderer,
  longPressData,
  MenuServiceItemRenderer,
  SettingsCategory,
  SettingActionRenderer,
  ShelfRenderer,
  TileRenderer,
  QrCodeRenderer,
  ButtonRenderer,
};
