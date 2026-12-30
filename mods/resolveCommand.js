import { setPipPlaying, getQueuedVideos } from "./core/runtimeState.js";
import { nativeHost } from "./shared/nativeHost.js";
import { t } from "./translations/t.js";
import { configWrite, configRead } from "./config.js";
import { enablePip, cleanupPipStyles, handleOverlayCommand, restartCastReceiver, checkForUpdates, applyUpdate, showDevAccess, setDevAccess } from "./chunks/idleServicesLazy.js";
import { isPlayerBarPatched } from "./chunks/browseUiLazy.js";
import { applyDeArrowPeek, removeContinueWatchingEntry, clearContinueWatching } from "./chunks/browseFeedsLazy.js";
import { showVideoDetailsModal, dismissVideoDetailsModal, VIDEO_DETAILS_MODAL_ID, openShareQrModal, dismissShareQrModal } from "./chunks/modalsLazy.js";
import { toggleAudioMode, cycleSleepTimer, getSleepTimerLabel } from "./chunks/audioModeLazy.js";
import {
  jumpToHighlight,
  undoLastSkip,
  voteLastSkippedSegment,
  jumpToLiveEdge,
  cycleCinemaZoom,
  getCinemaZoomLabel,
  cycleLoopMode,
  getLoopButtonLabel,
  hasChaptersForVideo,
  openChapterStrip,
  closeChapterStrip,
  jumpNextChapter,
  jumpPrevChapter,
} from "./chunks/watchLazy.js";
import { hideChannel } from "./features/channelHider.js";
import { refreshFeedAction } from "./platforms/shared/remoteShortcuts.js";
import { clearSafeMode } from "./ui/bootLoader.js";
import { toggleSidebarChannel } from "./features/sidebarLayout.js";
import modernUI, { handleSettingsAction } from "./chunks/settingsLazy.js";
import { writeClientSetting } from "./shared/clientSettings.js";
import { speedSettings, applySpeedToPlayer, isSpeedControlAllowed } from "./ui/speedUI.js";
import { showToast, buttonItem } from "./ui/ytUI.js";
import { dispatchNativeCommand, registerNativeResolverPatcher } from "./shared/nativeCommand.js";
import { reportNonFatal } from "./shared/diagTelemetry.js";
import { registerKeyHandler, KEY_PRIORITIES } from "./shared/keyDispatcher.js";
import { seekTo } from "./shared/player/controller.js";

const DEARROW_PREVIEW_ID = "axo-dearrow-thumb-preview";
const DEARROW_PREVIEW_AUTO_DISMISS_MS = 6000;
let deArrowPreviewTimer = null;
let deArrowPreviewKeyHandler = null;

export function dismissDeArrowThumbnailPreview() {
  if (deArrowPreviewTimer !== null) {
    clearTimeout(deArrowPreviewTimer);
    deArrowPreviewTimer = null;
  }
  if (typeof deArrowPreviewKeyHandler === "function") {
    try {
      deArrowPreviewKeyHandler();
    } catch (e) {}
    deArrowPreviewKeyHandler = null;
  }
  if (typeof document !== "undefined" && document && typeof document.getElementById === "function") {
    var existing = document.getElementById(DEARROW_PREVIEW_ID);
    if (existing && existing.parentNode && typeof existing.parentNode.removeChild === "function") {
      try {
        existing.parentNode.removeChild(existing);
      } catch (e) {}
    }
  }
}

export function showDeArrowThumbnailPreview(thumbUrl, caption) {
  if (!thumbUrl || typeof thumbUrl !== "string") return false;
  if (typeof document === "undefined" || !document || typeof document.createElement !== "function") {
    return false;
  }
  dismissDeArrowThumbnailPreview();

  var overlay = document.createElement("div");
  overlay.id = DEARROW_PREVIEW_ID;
  if (overlay.style) {
    overlay.style.position = "fixed";
    overlay.style.top = "0";
    overlay.style.left = "0";
    overlay.style.width = "100%";
    overlay.style.height = "100%";
    overlay.style.zIndex = "2147483646";
    overlay.style.backgroundColor = "rgba(0, 0, 0, 0.85)";
    overlay.style.display = "flex";
    overlay.style.flexDirection = "column";
    overlay.style.alignItems = "center";
    overlay.style.justifyContent = "center";
    overlay.style.pointerEvents = "auto";
  }

  var img = document.createElement("img");
  img.src = thumbUrl;
  img.alt = caption || "Thumbnail Preview";
  if (img.style) {
    img.style.maxWidth = "80%";
    img.style.maxHeight = "75%";
    img.style.borderRadius = "12px";
    img.style.boxShadow = "0 12px 40px rgba(0, 0, 0, 0.7)";
    img.style.objectFit = "contain";
  }
  if (typeof overlay.appendChild === "function") {
    overlay.appendChild(img);
  }

  var hint = document.createElement("div");
  hint.textContent = caption ? caption + " (Press Back to close)" : "Press Back to close";
  if (hint.style) {
    hint.style.marginTop = "16px";
    hint.style.color = "#e5e5e5";
    hint.style.fontSize = "22px";
    hint.style.fontFamily = "sans-serif";
  }
  if (typeof overlay.appendChild === "function") {
    overlay.appendChild(hint);
  }

  if (typeof overlay.addEventListener === "function") {
    overlay.addEventListener("click", dismissDeArrowThumbnailPreview);
  }

  var host = document.body || document.documentElement;
  if (!host || typeof host.appendChild !== "function") return false;
  host.appendChild(overlay);

  var onPreviewKeyDown = function (evt) {
    if (!evt) return false;
    var code = evt.keyCode || evt.which || 0;
    if (code === 27 || code === 8 || code === 461 || code === 10009 || code === 13) {
      if (typeof evt.preventDefault === "function") evt.preventDefault();
      if (typeof evt.stopImmediatePropagation === "function") evt.stopImmediatePropagation();
      if (typeof evt.stopPropagation === "function") evt.stopPropagation();
      dismissDeArrowThumbnailPreview();
      return code === 13 ? { handled: true, swallowKeyUp: true } : { handled: true };
    }
    return false;
  };
  if (typeof registerKeyHandler === "function") {
    deArrowPreviewKeyHandler = registerKeyHandler({
      id: "deArrowThumbnailPreview",
      priority: KEY_PRIORITIES ? KEY_PRIORITIES.MODAL : 10,
      events: ["keydown"],
      handler: onPreviewKeyDown,
    });
  } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("keydown", onPreviewKeyDown, true);
    deArrowPreviewKeyHandler = function () {
      window.removeEventListener("keydown", onPreviewKeyDown, true);
    };
  }

  deArrowPreviewTimer = setTimeout(function () {
    deArrowPreviewTimer = null;
    dismissDeArrowThumbnailPreview();
  }, DEARROW_PREVIEW_AUTO_DISMISS_MS);

  return true;
}

function getThreeDotActionId(item) {
  if (!item || typeof item !== "object") return null;
  if (typeof item.__axoThreeDotId === "string" && item.__axoThreeDotId) {
    return item.__axoThreeDotId;
  }
  var renderer = item.compactLinkRenderer || item.tileButtonRenderer;
  if (!renderer || typeof renderer !== "object") return null;
  var ep = renderer.serviceEndpoint || renderer.navigationEndpoint || renderer.onSelectCommand;
  if (!ep || typeof ep !== "object") return null;
  if (ep.customAction && typeof ep.customAction.action === "string") {
    return ep.customAction.action;
  }
  var cmds = ep.commandExecutorCommand && ep.commandExecutorCommand.commands;
  if (Array.isArray(cmds)) {
    for (var i = 0; i < cmds.length; i++) {
      var c = cmds[i];
      if (c && c.customAction && typeof c.customAction.action === "string") {
        return c.customAction.action;
      }
    }
  }
  return null;
}

export default function resolveCommand(cmd, _) {
  return dispatchNativeCommand(cmd, _);
}

export function patchResolveCommand() {
  return registerNativeResolverPatcher(patchNativeResolverInstance);
}

export function monotonicNow() {
  if (typeof performance !== "undefined" && performance && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now ? Date.now() : new Date().getTime();
}

export function updatePrefCookieLanguage(existingCookie, lang) {
  var prefVal = "";
  var cookies = typeof existingCookie === "string" ? existingCookie.split(";") : [];
  for (var i = 0; i < cookies.length; i++) {
    var part = cookies[i].replace(/^\s+|\s+$/g, "");
    if (part.indexOf("PREF=") === 0) {
      prefVal = part.slice(5);
      break;
    }
  }
  var pairs = prefVal ? prefVal.split("&") : [];
  var foundHl = false;
  var out = [];
  for (var j = 0; j < pairs.length; j++) {
    var pair = pairs[j];
    if (!pair) continue;
    if (pair.indexOf("hl=") === 0) {
      out.push("hl=" + lang);
      foundHl = true;
    } else {
      out.push(pair);
    }
  }
  if (!foundHl) {
    out.push("hl=" + lang);
  }
  return out.join("&");
}

function getLoadedWatchVideoId(loc) {
  var l = loc || (typeof location !== "undefined" ? location : null);
  var hash = (l && l.hash) || "";
  var match = /[?&]v=([A-Za-z0-9_-]{11})/.exec(hash);
  if (match && match[1]) return match[1];
  var search = (l && l.search) || "";
  var sMatch = /[?&]v=([A-Za-z0-9_-]{11})/.exec(search);
  return sMatch && sMatch[1] ? sMatch[1] : null;
}

export function shouldBlockInlinePlaybackOnWatch(cmd, doc, loc) {
  if (!cmd || !cmd.startInlinePlaybackCommand) return false;
  var l = loc || (typeof location !== "undefined" ? location : null);
  var hash = (l && l.hash) || "";
  if (!/#\/watch/.test(hash)) return false;
  var d = doc || (typeof document !== "undefined" ? document : null);
  if (!d || typeof d.querySelector !== "function") return false;
  var video = null;
  try {
    video = d.querySelector("video");
  } catch (e) {
    return false;
  }
  if (!video || video.paused || video.ended) return false;
  var sip = cmd.startInlinePlaybackCommand;
  var targetVid =
    sip.videoId ||
    (sip.playbackEndpoint && sip.playbackEndpoint.watchEndpoint && sip.playbackEndpoint.watchEndpoint.videoId) ||
    null;
  var loadedVid = getLoadedWatchVideoId(l);
  if (targetVid && loadedVid && targetVid !== loadedVid) {
    return true;
  }
  return false;
}

function patchNativeResolverInstance(instance) {
  const ogResolve = instance.resolveCommand;
  if (ogResolve.__axotubePatched) return true;
  const patchedResolve = function (cmd, _) {
    if (!cmd || typeof cmd !== "object") return ogResolve.call(this, cmd, _);
    if (shouldBlockInlinePlaybackOnWatch(cmd)) {
      return false;
    }
    applyDeArrowPeek(cmd);
    handleOverlayCommand(cmd);
    if (
      cmd?.signalAction?.signal === "POPUP_BACK" ||
      cmd?.watchEndpoint?.videoId ||
      (cmd?.openPopupAction && cmd.openPopupAction.uniqueId !== VIDEO_DETAILS_MODAL_ID)
    ) {
      dismissVideoDetailsModal();
      dismissShareQrModal();
      closeChapterStrip();
      dismissDeArrowThumbnailPreview();
    }

    if (cmd.setClientSettingEndpoint) {
      if (!Array.isArray(cmd.setClientSettingEndpoint.settingDatas)) {
        return ogResolve.call(this, cmd, _);
      }
      for (const settingData of cmd.setClientSettingEndpoint.settingDatas) {
        const itemName = settingData?.clientSettingEnum?.item;
        if (typeof itemName !== "string") continue;

        if (!itemName.includes("_")) {
          const valName = Object.keys(settingData).find((settingKey) =>
            settingKey.includes("Value"),
          );
          if (!valName) continue;
          const value =
            valName === "intValue" ? Number(settingData[valName]) : settingData[valName];
          writeClientSetting(itemName, valName, value);
        } else if (itemName === "I18N_LANGUAGE") {
          const lang = settingData.stringValue;
          if (typeof lang !== "string" || !lang) continue;
          const date = new Date();
          date.setFullYear(date.getFullYear() + 10);
          const nextPref = updatePrefCookieLanguage(document.cookie, lang);
          document.cookie = "PREF=" + nextPref + "; expires=" + date.toUTCString() + "; path=/";
          resolveCommand({ signalAction: { signal: "RELOAD_PAGE" } });
          return true;
        }
      }
    } else if (cmd.customAction) {
      customAction(cmd.customAction.action, cmd.customAction.parameters);
      return true;
    } else if (cmd?.signalAction?.customAction) {
      customAction(cmd.signalAction.customAction.action, cmd.signalAction.customAction.parameters);
      return true;
    } else if (cmd?.showEngagementPanelEndpoint?.customAction) {
      customAction(
        cmd.showEngagementPanelEndpoint.customAction.action,
        cmd.showEngagementPanelEndpoint.customAction.parameters,
      );
      return true;
    } else if (cmd?.playlistEditEndpoint?.customAction) {
      customAction(
        cmd.playlistEditEndpoint.customAction.action,
        cmd.playlistEditEndpoint.customAction.parameters,
      );
      return true;
    } else if (cmd?.openPopupAction?.uniqueId === "playback-settings") {
      try {
        const items =
          cmd.openPopupAction.popup.overlaySectionRenderer.overlay.overlayTwoPanelRenderer
            .actionPanel.overlayPanelRenderer.content.overlayPanelItemListRenderer.items;
        if (!Array.isArray(items)) return ogResolve.call(this, cmd, _);
        const speedIcons = ["SLOW_MOTION_VIDEO", "SPEED", "PLAYBACK_SPEED", "PLAYBACK_RATE", "SPEED_DIAL"];
        const extractText = (node) => {
          if (!node) return "";
          if (typeof node === "string") return node;
          if (typeof node.simpleText === "string") return node.simpleText;
          if (Array.isArray(node.runs)) {
            let out = "";
            for (let r = 0; r < node.runs.length; r++) {
              if (node.runs[r] && typeof node.runs[r].text === "string") {
                out += node.runs[r].text;
              }
            }
            return out;
          }
          return "";
        };
        const isSpeedItem = (item) => {
          const clr = item && (item.compactLinkRenderer || item.tileButtonRenderer);
          if (!clr || typeof clr !== "object") return false;
          const iconType = clr.icon && clr.icon.iconType;
          if (iconType && speedIcons.indexOf(iconType) !== -1) return true;
          const titleText = extractText(clr.title || clr.text).trim().toLowerCase();
          if (titleText === "speed" || titleText === "playback speed") return true;
          const subText = extractText(clr.subtitle).trim().toLowerCase();
          if (
            titleText.indexOf("speed") !== -1 &&
            subText.indexOf("not available") !== -1
          ) {
            return true;
          }
          return false;
        };
        const buildAxoSpeedItem = () => {
          const currentSpeed = configRead("videoSpeed") || 1;
          const btn = buttonItem(
            {
              title: t("player.speedControls") || "Playback Speed",
              subtitle: `${currentSpeed}x · ${t("player.withAxotube")}`,
            },
            { icon: "SLOW_MOTION_VIDEO" },
            [
              {
                customAction: {
                  action: "AXO_SPEED_SETTINGS_SHOW",
                  parameters: { fromPlaybackSettings: true },
                },
              },
            ],
          );
          btn.compactLinkRenderer.isDisabled = false;
          return btn;
        };

        const playerBarEnabled =
          configRead("enablePatchingVideoPlayer") !== false &&
          typeof isPlayerBarPatched === "function" &&
          isPlayerBarPatched();
        const speedOnBar = playerBarEnabled && configRead("enableSpeedControlsButton") !== false;
        const mpOnBar = playerBarEnabled && configRead("enableMPButton") !== false && !configRead("enableSwapMPWithPIP");
        const pipOnBar = playerBarEnabled && configRead("enableMPButton") !== false && !!configRead("enableSwapMPWithPIP");
        const loopOnBar = playerBarEnabled && configRead("enableLoopButton") === true;
        const chaptersOnBar =
          playerBarEnabled &&
          configRead("enableChaptersButton") === true &&
          configRead("enableChapterStrip") !== false;
        const cinemaZoomOnBar = playerBarEnabled && configRead("enableCinemaZoomButton") === true;

        if (typeof isSpeedControlAllowed !== "function" || isSpeedControlAllowed()) {
          if (speedOnBar) {
            for (let i = items.length - 1; i >= 0; i--) {
              if (isSpeedItem(items[i])) items.splice(i, 1);
            }
          } else {
            let speedItemFound = false;
            for (let i = 0; i < items.length; i++) {
              if (isSpeedItem(items[i])) {
                speedItemFound = true;
                items[i] = buildAxoSpeedItem();
              }
            }
            if (!speedItemFound) {
              items.splice(Math.min(1, items.length), 0, buildAxoSpeedItem());
            }
          }
        }

        let insertIdx = Math.min(2, items.length);
        const pushThreeDotItem = (item) => {
          const actionId = getThreeDotActionId(item);
          if (actionId) {
            item.__axoThreeDotId = actionId;
            for (let idx = 0; idx < items.length; idx++) {
              if (getThreeDotActionId(items[idx]) === actionId) {
                items[idx] = item;
                return;
              }
            }
          }
          items.splice(Math.min(insertIdx, items.length), 0, item);
          insertIdx += 1;
        };

        if (!mpOnBar) {
          pushThreeDotItem(
            buttonItem({ title: t("player.miniPlayer") }, { icon: "CLEAR_COOKIES" }, [
              { customAction: { action: "ENTER_MP" } },
            ]),
          );
        }

        if (!loopOnBar) {
          pushThreeDotItem(
            buttonItem({ title: getLoopButtonLabel(t) }, { icon: "REFRESH" }, [
              { customAction: { action: "AXO_CYCLE_LOOP" } },
              { signalAction: { signal: "POPUP_BACK" } },
            ]),
          );
        }

        if (!cinemaZoomOnBar) {
          pushThreeDotItem(
            buttonItem(
              {
                title: t("player.cinemaZoom") || "Cinema Zoom",
                subtitle: getCinemaZoomLabel(t),
              },
              { icon: "SCREEN_SWITCH" },
              [
                { customAction: { action: "AXO_CYCLE_CINEMA_ZOOM" } },
                { signalAction: { signal: "POPUP_BACK" } },
              ],
            ),
          );
        }

        if (configRead("enableAudioOnlyMode") !== false) {
          pushThreeDotItem(
            buttonItem(
              { title: t("player.audioOnlyMode") || "Audio-Only Mode" },
              { icon: "HEADSET" },
              [
                { customAction: { action: "AXO_TOGGLE_AUDIO_MODE" } },
                { signalAction: { signal: "POPUP_BACK" } },
              ],
            ),
          );
        }

        pushThreeDotItem(
          buttonItem(
            {
              title: t("player.sleepTimer") || "Sleep Timer",
              subtitle: getSleepTimerLabel(t),
            },
            { icon: "TIMER" },
            [
              { customAction: { action: "AXO_CYCLE_SLEEP_TIMER" } },
              { signalAction: { signal: "POPUP_BACK" } },
            ],
          ),
        );

        const hasChapters = typeof hasChaptersForVideo !== "function" || hasChaptersForVideo();
        if (configRead("enableChapterStrip") !== false && !chaptersOnBar && hasChapters) {
          pushThreeDotItem(
            buttonItem(
              { title: t("player.chapters") || "Chapters" },
              { icon: "PLAYLISTS" },
              [
                { customAction: { action: "AXO_OPEN_CHAPTER_STRIP" } },
                { signalAction: { signal: "POPUP_BACK" } },
              ],
            ),
          );
        }

        pushThreeDotItem(
          buttonItem(
            { title: t("player.shareQr") || "Share Video (QR)" },
            { icon: "SHARE" },
            [
              { customAction: { action: "AXO_SHARE_QR" } },
              { signalAction: { signal: "POPUP_BACK" } },
            ],
          ),
        );

        if (
          !pipOnBar &&
          nativeHost() &&
          nativeHost()?.HasSystemFeature("android.software.picture_in_picture")
        ) {
          pushThreeDotItem(
            buttonItem({ title: t("player.pictureInPicture") }, { icon: "PIP" }, [
              { customAction: { action: "ENTER_PIP" } },
              { signalAction: { signal: "POPUP_BACK" } },
            ]),
          );
        }
      } catch (err) {
        if (typeof reportNonFatal === "function") reportNonFatal("resolveCommand:playbackSettingsPatch", err);
        console.warn("[AxoTube:resolveCommand] Playback settings patch failed:", err);
      }
    } else if (cmd?.watchEndpoint?.videoId) {
      setPipPlaying(false);
      cleanupPipStyles();
    }

    if (cmd.commandExecutorCommand && Array.isArray(cmd.commandExecutorCommand.commands)) {
      for (const command of cmd.commandExecutorCommand.commands) {
        if (!command || typeof command !== "object") continue;
        if (command.signalAction?.signal === "POPUP_BACK") {
          dismissVideoDetailsModal();
          dismissShareQrModal();
          closeChapterStrip();
          dismissDeArrowThumbnailPreview();
        }
        if (command.customAction) {
          customAction(command.customAction.action, command.customAction.parameters);
        } else if (command.signalAction?.customAction) {
          customAction(
            command.signalAction.customAction.action,
            command.signalAction.customAction.parameters,
          );
        } else if (command.showEngagementPanelEndpoint?.customAction) {
          customAction(
            command.showEngagementPanelEndpoint.customAction.action,
            command.showEngagementPanelEndpoint.customAction.parameters,
          );
        } else if (command.playlistEditEndpoint?.customAction) {
          customAction(
            command.playlistEditEndpoint.customAction.action,
            command.playlistEditEndpoint.customAction.parameters,
          );
        } else {
          ogResolve.call(this, command, _);
        }
      }
      return true;
    }

    if (
      cmd?.requestAccountSelectorCommand &&
      cmd.requestAccountSelectorCommand?.identityActionContext?.eventTrigger ===
        "ACCOUNT_EVENT_TRIGGER_ON_EXIT" &&
      !configRead("enableWhosWatchingMenuOnAppExit")
    ) {
      ogResolve.call(this, { signalAction: { signal: "EXIT_APP" } });
      return false;
    }

    return ogResolve.call(this, cmd, _);
  };
  patchedResolve.__axotubePatched = true;
  try {
    instance.resolveCommand = patchedResolve;
    return instance.resolveCommand === patchedResolve;
  } catch (e) {
    if (typeof reportNonFatal === "function") reportNonFatal("resolveCommand:patchAssign", e);
    return false;
  }
}

function customAction(action, parameters) {
  switch (action) {
    case "SKIP": {
      const kE = document.createEvent("Event");
      kE.initEvent("keydown", true, true);
      kE.keyCode = 27;
      kE.which = 27;
      document.dispatchEvent(kE);
      const skipTime = Number(parameters?.time);
      if (Number.isFinite(skipTime)) seekTo(skipTime);
      break;
    }
    case "AXO_SETTINGS_SHOW":
      modernUI();
      break;
    case "SETTINGS_OPEN":
    case "SETTINGS_SET":
    case "SETTINGS_TOGGLE_MODE":
    case "SETTINGS_TOGGLE":
    case "SETTINGS_STEP":
    case "SETTINGS_SEGMENT":
    case "SETTINGS_OPEN_DIAGNOSTICS":
    case "SETTINGS_LAUNCH":
    case "SETTINGS_REFRESH":
    case "SETTINGS_RESET_SECTION":
    case "SETTINGS_RESET_ALL":
    case "SETTINGS_SORT_SIDEBAR":
      handleSettingsAction(action, parameters);
      break;
    case "AXO_SPEED_SETTINGS_SHOW":
      speedSettings(parameters);
      break;
    case "UPDATE_REMIND_LATER":
      configWrite("dontCheckUpdateUntil", parameters);
      break;
    case "AXO_UPDATE_APPLY":
      applyUpdate();
      break;
    case "SET_PLAYER_SPEED": {
      const speed = Number(parameters);
      if (Number.isFinite(speed) && speed > 0) {
        try {
          configWrite("videoSpeed", speed);
        } catch (e) {}
        applySpeedToPlayer(speed);
      }
      break;
    }
    case "ENTER_MP":
      enablePip();
      break;
    case "ENTER_PIP":
      if (nativeHost() && nativeHost().EnterPIP) {
        nativeHost().EnterPIP();
      }
      break;
    case "SHOW_TOAST":
      showToast(t("app.name"), parameters);
      break;
    case "ADD_TO_QUEUE":
      // Confirm only what happened: an empty payload adds nothing.
      if (parameters) {
        getQueuedVideos().videos.push(parameters);
        showToast(t("app.name"), t("toasts.queueAdded"));
      } else {
        showToast(t("app.name"), t("toasts.queueAddFailed"));
      }
      break;
    case "CLEAR_QUEUE":
      const queue = getQueuedVideos();
      queue.videos = [];
      queue.currentIndex = -1;
      queue.lastVideoId = null;
      showToast(t("app.name"), t("toasts.queueCleared"));
      break;
    case "REMOVE_CONTINUE_WATCHING":
      if (typeof parameters === "string" && parameters) {
        const finishRemove = (ok) => {
          if (ok === false) return;
          showToast(t("app.name"), t("toasts.continueWatchingRemoved"));
          dispatchNativeCommand({ signalAction: { signal: "POPUP_BACK" } });
          dispatchNativeCommand({ browseEndpoint: { browseId: "FEwhat_to_watch" } });
        };
        const res = removeContinueWatchingEntry(parameters);
        if (res && typeof res.then === "function") {
          res.then(finishRemove);
        } else {
          finishRemove(res);
        }
      }
      break;
    case "CLEAR_CONTINUE_WATCHING": {
      const finishClear = (ok) => {
        if (ok === false) return;
        showToast(t("app.name"), t("toasts.continueWatchingCleared"));
        dispatchNativeCommand({ signalAction: { signal: "POPUP_BACK" } });
        dispatchNativeCommand({ browseEndpoint: { browseId: "FEwhat_to_watch" } });
      };
      const res = clearContinueWatching();
      if (res && typeof res.then === "function") {
        res.then(finishClear);
      } else {
        finishClear(res);
      }
      break;
    }
    case "AXO_TOGGLE_SIDEBAR_CHANNEL":
      toggleSidebarChannel(parameters);
      break;
    case "CHECK_FOR_UPDATES":
      checkForUpdates(true);
      break;
    case "AXO_CAST_RESTART":
      restartCastReceiver();
      break;
    case "AXO_DEV_ACCESS_SHOW":
      showDevAccess();
      break;
    case "AXO_DEV_ACCESS_SET":
      setDevAccess(parameters);
      break;
    case "AXO_RELOAD_PAGE":
      // Reloads the page, so the proxy serves the HTML and both bundles fresh.
      window.location.reload();
      break;
    case "AXO_EXIT_SAFE_MODE":
      clearSafeMode({ reload: true });
      break;
    case "AXO_HIDE_CHANNEL":
      hideChannel(parameters);
      break;
    case "AXO_VIDEO_DETAILS":
      showVideoDetailsModal(parameters);
      break;
    case "AXO_TOGGLE_AUDIO_MODE":
      toggleAudioMode();
      break;
    case "AXO_SB_JUMP_HIGHLIGHT":
      jumpToHighlight();
      break;
    case "AXO_SB_UNDO_SKIP":
      undoLastSkip();
      break;
    case "AXO_SB_UPVOTE":
      voteLastSkippedSegment(1);
      break;
    case "AXO_SB_DOWNVOTE":
      voteLastSkippedSegment(0);
      break;
    case "AXO_JUMP_TO_LIVE_EDGE":
      jumpToLiveEdge();
      break;
    case "AXO_CYCLE_CINEMA_ZOOM":
      cycleCinemaZoom();
      break;
    case "AXO_CYCLE_LOOP":
      cycleLoopMode();
      break;
    case "AXO_SHARE_QR":
      openShareQrModal(parameters);
      break;
    case "AXO_CYCLE_SLEEP_TIMER": {
      const refreshSettingsPanel = () => {
        if (parameters && parameters.panel) {
          handleSettingsAction("SETTINGS_REFRESH", {
            panel: parameters.panel,
            index: parameters.index,
          });
        }
      };
      const res = cycleSleepTimer();
      if (res && typeof res.then === "function") {
        res.then(refreshSettingsPanel, refreshSettingsPanel);
      } else {
        refreshSettingsPanel();
      }
      break;
    }
    case "AXO_REFRESH_FEED":
      refreshFeedAction();
      break;
    case "AXO_OPEN_CHAPTER_STRIP":
      openChapterStrip();
      break;
    case "AXO_NEXT_CHAPTER":
      jumpNextChapter();
      break;
    case "AXO_PREV_CHAPTER":
      jumpPrevChapter();
      break;
    case "AXO_DEARROW_PEEK_TITLE": {
      var peekTitle = parameters && typeof parameters.title === "string" ? parameters.title : "";
      if (peekTitle) {
        showToast(t("app.name"), peekTitle);
      }
      break;
    }
    case "AXO_DEARROW_PEEK_THUMBNAIL": {
      var peekThumbs = parameters && Array.isArray(parameters.thumbnails) ? parameters.thumbnails : null;
      var thumbUrl = peekThumbs && peekThumbs[0] && peekThumbs[0].url ? peekThumbs[0].url : "";
      var thumbTitle = parameters && typeof parameters.title === "string" ? parameters.title : "";
      if (thumbUrl) {
        showDeArrowThumbnailPreview(thumbUrl, thumbTitle);
      }
      break;
    }
  }
}
