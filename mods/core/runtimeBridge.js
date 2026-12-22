// Shared Runtime Bridge for AxoTube on-demand chunks.
// Populated once at boot by the main bundle so lazy chunks read shared core
// helpers and singletons from window.__AXOTUBE_RUNTIME__ instead of re-bundling
// core modules (config, translations, ytUI, keyDispatcher, platforms, etc.).
// Strictly ES5-safe.

import { configRead, configWrite, configChangeEmitter } from "../config.js";
import { runtimeStateApi, exposeDebugHandle } from "./runtimeState.js";
import { t } from "../translations/t.js";
import {
  showToast,
  showModal,
  buttonItem,
  overlayPanelItemListRenderer,
  overlayMessageRenderer,
  OverlayPanelHeaderRenderer,
  QrCodeRenderer,
} from "../ui/ytUI.js";
import {
  registerKeyHandler,
  KEY_PRIORITIES,
  consumeKeyUp,
  swallowNextKeyUp,
} from "../shared/keyDispatcher.js";
import * as ytSelectors from "../shared/ytSelectors.js";
import { getPlatformCapabilities, getActivePlatformId } from "../platforms/index.js";
import { isWebOS } from "../shared/webos.js";
import {
  PlayerController,
  getCurrentPlayer,
  getCurrentVideo,
  getCurrentVideoId,
  getPlayerVideoId,
  getPlayerCurrentTime,
  getPlayerDuration,
  isPlayerAdPlaying,
  isPlayerErrorState,
  watchPlayer,
  watchVideo,
  watchVideoId,
  onWatchEnter,
  onWatchLeave,
  onVideoChange,
  seekPlayerVideo,
} from "../shared/playerLifecycle.js";
import * as playerController from "../shared/player/controller.js";
import { registerResponseHook, registerNodeVisitor, registerResponseVisitor, walkJsonTree, REMOVE_NODE } from "../shared/responsePipeline.js";
import { fetchWithTimeout } from "../shared/fetch.js";
import { getJSON } from "../shared/getJSON.js";
import { requestJsonWithRetry } from "../shared/apiClient.js";
import { createBoundedCache } from "../shared/boundedCache.js";
import { createBoundedLru } from "../shared/boundedLru.js";
import { WEB_CLIENT_NAME, WEB_CLIENT_VERSION, resolveInnertubeUrl, buildWebContext, postWebInnertube } from "../shared/innertubeClient.js";
import { createDepResolver } from "../shared/featureDeps.js";
import { dispatchNativeCommand, tryDispatchNativeCommand } from "../shared/nativeCommand.js";
import { nativeHost } from "../shared/nativeHost.js";
import { writeClientSetting } from "../shared/clientSettings.js";
import { getPairingInfo, setPairingInfo } from "../shared/pairingInfo.js";
import { formatClock } from "../shared/clockFormat.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";
import { subscribeDom, subscribeBodyClass, subscribeElement, observeDirectChildren, resetDomBus } from "../shared/domBus.js";
import { setStyle, removeStyle, hasStyle, clearAllStyles } from "../shared/styleManager.js";
import { scheduleInterval, scheduleTimeout, clearAllTimers, resetScheduler, getActiveTimeoutCount } from "../shared/scheduler.js";
import { subscribeRoute, subscribeVisibility, subscribeKey, resetEventBus, getEventBusStats } from "../shared/eventBus.js";
import { isSafeModeActive } from "../ui/bootLoader.js";
import AXOTUBE_VERSION from "../version.js";
import { deArrowTitleFor, getDeArrowData, getOriginalTile } from "../features/deArrow.js";
import { getResolutionClampInfo } from "../features/preferredVideoQuality.js";
import {
  formatDislikeCount,
  getCachedVoteData,
  fetchVoteData,
  getCachedSponsorBlockSegments,
  fetchSponsorBlockSegments,
} from "../chunks/watchLazy.js";

export function installRuntimeBridge(winOverride) {
  var win =
    winOverride !== undefined
      ? winOverride
      : typeof window !== "undefined"
        ? window
        : null;
  if (!win) return null;

  var runtime = {
    version: AXOTUBE_VERSION,
    runtimeState: runtimeStateApi,
    configRead: configRead,
    configWrite: configWrite,
    configChangeEmitter: configChangeEmitter,
    t: t,
    showToast: showToast,
    showModal: showModal,
    buttonItem: buttonItem,
    overlayPanelItemListRenderer: overlayPanelItemListRenderer,
    overlayMessageRenderer: overlayMessageRenderer,
    OverlayPanelHeaderRenderer: OverlayPanelHeaderRenderer,
    QrCodeRenderer: QrCodeRenderer,
    registerKeyHandler: registerKeyHandler,
    KEY_PRIORITIES: KEY_PRIORITIES,
    consumeKeyUp: consumeKeyUp,
    swallowNextKeyUp: swallowNextKeyUp,
    ytSelectors: ytSelectors,
    YT_SELECTORS: ytSelectors.YT_SELECTORS,
    isTextInputActive: ytSelectors.isTextInputActive,
    isWatchPageActive: ytSelectors.isWatchPageActive,
    isInlinePreviewVideo: ytSelectors.isInlinePreviewVideo,
    hasOpenOverlayInDom: ytSelectors.hasOpenOverlayInDom,
    isElementClosingOrHidden: ytSelectors.isElementClosingOrHidden,
    getFocusedLeaf: ytSelectors.getFocusedLeaf,
    isPlayerControlsVisible: ytSelectors.isPlayerControlsVisible,
    queryOne: ytSelectors.queryOne,
    queryAll: ytSelectors.queryAll,
    getActiveScopeRoot: ytSelectors.getActiveScopeRoot,
    getPageType: ytSelectors.getPageType,
    findTileTitleElement: ytSelectors.findTileTitleElement,
    isVirtualListWrapper: ytSelectors.isVirtualListWrapper,
    getPlatformCapabilities: getPlatformCapabilities,
    getActivePlatformId: getActivePlatformId,
    isWebOS: isWebOS,
    PlayerController: PlayerController,
    playerController: playerController,
    getCurrentPlayer: getCurrentPlayer,
    getCurrentVideo: getCurrentVideo,
    getCurrentVideoId: getCurrentVideoId,
    getPlayerVideoId: getPlayerVideoId,
    getPlayerCurrentTime: getPlayerCurrentTime,
    getPlayerDuration: getPlayerDuration,
    isPlayerAdPlaying: isPlayerAdPlaying,
    isPlayerErrorState: isPlayerErrorState,
    watchPlayer: watchPlayer,
    watchVideo: watchVideo,
    watchVideoId: watchVideoId,
    onWatchEnter: onWatchEnter,
    onWatchLeave: onWatchLeave,
    onVideoChange: onVideoChange,
    seekPlayerVideo: seekPlayerVideo,
    registerResponseHook: registerResponseHook,
    registerNodeVisitor: registerNodeVisitor,
    registerResponseVisitor: registerResponseVisitor,
    walkJsonTree: walkJsonTree,
    REMOVE_NODE: REMOVE_NODE,
    fetchWithTimeout: fetchWithTimeout,
    getJSON: getJSON,
    requestJsonWithRetry: requestJsonWithRetry,
    createBoundedCache: createBoundedCache,
    createBoundedLru: createBoundedLru,
    WEB_CLIENT_NAME: WEB_CLIENT_NAME,
    WEB_CLIENT_VERSION: WEB_CLIENT_VERSION,
    resolveInnertubeUrl: resolveInnertubeUrl,
    buildWebContext: buildWebContext,
    postWebInnertube: postWebInnertube,
    createDepResolver: createDepResolver,
    dispatchNativeCommand: dispatchNativeCommand,
    tryDispatchNativeCommand: tryDispatchNativeCommand,
    nativeHost: nativeHost,
    writeClientSetting: writeClientSetting,
    getPairingInfo: getPairingInfo,
    setPairingInfo: setPairingInfo,
    formatClock: formatClock,
    reportNonFatal: reportNonFatal,
    subscribeDom: subscribeDom,
    subscribeBodyClass: subscribeBodyClass,
    subscribeElement: subscribeElement,
    observeDirectChildren: observeDirectChildren,
    resetDomBus: resetDomBus,
    setStyle: setStyle,
    removeStyle: removeStyle,
    hasStyle: hasStyle,
    clearAllStyles: clearAllStyles,
    scheduleInterval: scheduleInterval,
    scheduleTimeout: scheduleTimeout,
    clearAllTimers: clearAllTimers,
    resetScheduler: resetScheduler,
    getActiveTimeoutCount: getActiveTimeoutCount,
    subscribeRoute: subscribeRoute,
    subscribeVisibility: subscribeVisibility,
    subscribeKey: subscribeKey,
    resetEventBus: resetEventBus,
    getEventBusStats: getEventBusStats,
    isSafeModeActive: isSafeModeActive,
    deArrowTitleFor: deArrowTitleFor,
    getDeArrowData: getDeArrowData,
    getOriginalTile: getOriginalTile,
    getResolutionClampInfo: getResolutionClampInfo,
    formatDislikeCount: formatDislikeCount,
    getCachedVoteData: getCachedVoteData,
    fetchVoteData: fetchVoteData,
    getCachedSponsorBlockSegments: getCachedSponsorBlockSegments,
    fetchSponsorBlockSegments: fetchSponsorBlockSegments,
  };

  win.__AXOTUBE_RUNTIME__ = runtime;
  exposeDebugHandle(win);
  if (!win.__AXOTUBE_CHUNKS__ || typeof win.__AXOTUBE_CHUNKS__ !== "object") {
    win.__AXOTUBE_CHUNKS__ = {};
  }
  return runtime;
}

export function getRuntimeBridge(winOverride) {
  var win =
    winOverride !== undefined
      ? winOverride
      : typeof window !== "undefined"
        ? window
        : null;
  return (win && win.__AXOTUBE_RUNTIME__) || null;
}
