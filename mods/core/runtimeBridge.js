// Shared Runtime Bridge for AxoTube on-demand chunks.
// Populated once at boot by the main bundle so lazy chunks read shared core
// helpers and singletons from window.__AXOTUBE_RUNTIME__ instead of re-bundling
// core modules (config, translations, ytUI, keyDispatcher, platforms, etc.).
// Strictly ES5-safe.

import { configRead, configWrite, configChangeEmitter, configSnapshot, cloneJSON, nativeJSONParse, nativeJSONStringify } from "../config.js";
import * as runtimeStateMod from "./runtimeState.js";
import { runtimeStateApi, exposeDebugHandle } from "./runtimeState.js";
import { t } from "../translations/t.js";
import * as ytUI from "../ui/ytUI.js";
import {
  registerKeyHandler,
  KEY_PRIORITIES,
  consumeKeyUp,
  swallowNextKeyUp,
  markNavBusy,
  isNavBusy,
  getNavBusyRemainingMs,
} from "../shared/keyDispatcher.js";
import * as ytSelectors from "../shared/ytSelectors.js";
import { getPlatformCapabilities, getActivePlatformId } from "../platforms/index.js";
import { isWebOS, extractLaunchParams, hasLaunchTarget } from "../shared/webos.js";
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
import { dispatchNativeCommand, tryDispatchNativeCommand, dispatchNativeCommandWhenReady, hasNativeResolver } from "../shared/nativeCommand.js";
import { nativeHost, getHostBridge } from "../shared/nativeHost.js";
import { writeClientSetting } from "../shared/clientSettings.js";
import { getPairingInfo, setPairingInfo, pairingInfoAge } from "../shared/pairingInfo.js";
import { formatClock } from "../shared/clockFormat.js";
import { reportNonFatal, getDiagErrors as getDiagTelemetryErrors } from "../shared/diagTelemetry.js";
import { debugLog, debugLogsOn } from "../shared/debugLog.js";
import { filterPlayerButtons, isPlayerButtonHidden } from "../features/playerButtonHider.js";
import { subscribeDom, subscribeBodyClass, subscribeElement, observeDirectChildren, resetDomBus } from "../shared/domBus.js";
import { setStyle, removeStyle, hasStyle, clearAllStyles } from "../shared/styleManager.js";
import { scheduleInterval, scheduleTimeout, clearAllTimers, resetScheduler, getActiveTimeoutCount } from "../shared/scheduler.js";
import { scanYttv, findInYttv, resetYttvScannerCache } from "../shared/yttvScanner.js";
import {
  subscribeRoute,
  subscribeVisibility,
  subscribeKey,
  resetEventBus,
  getEventBusStats,
  KEY_PRIORITIES as _eventBusKeyPriorities,
} from "../shared/eventBus.js";
import { isSafeModeActive } from "../ui/bootLoader.js";
import { isSpeedControlAllowed } from "../ui/speedUI.js";
import * as performanceMode from "../shared/performanceMode.js";
import * as hqThumbnails from "../shared/hqThumbnails.js";
import AXOTUBE_VERSION from "../version.js";
import { deArrowTitleFor, getDeArrowData, getOriginalTile } from "../chunks/browseFeedsLazy.js";
import { getResolutionClampInfo } from "../features/preferredVideoQuality.js";
import { cardVideoId, knownUploaders, nameKey, resolveUploaders, uploaderOf } from "../features/subscriptionFilter.js";
import { getPinnedChannels, getSidebarEntries, listSidebarEntries, moveSidebarEntry } from "../features/sidebarLayout.js";
import { registerManagedCache } from "../features/sessionStability.js";
import { detectSsaiAdState } from "../features/ads/player.js";
import { attemptSsaiAdRecovery, resetSsaiRecoveryStateForTests } from "../features/ads/fallback.js";
import {
  formatDislikeCount,
  getCachedVoteData,
  fetchVoteData,
  getCachedSponsorBlockSegments,
  fetchSponsorBlockSegments,
  isSponsorBlockUndoActive,
  getLoopMode,
  getLoopButtonLabel,
  hasChaptersForVideo,
  prefetchReturnDislike,
  prefetchSponsorBlock,
} from "../chunks/watchLazy.js";
import { isAudioModeActive, toggleAudioMode, cycleSleepTimer, getSleepTimerLabel, getSleepTimerState, setSleepTimer } from "../chunks/audioModeLazy.js";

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
    configSnapshot: configSnapshot,
    cloneJSON: cloneJSON,
    nativeJSONParse: nativeJSONParse,
    nativeJSONStringify: nativeJSONStringify,
    runtimeStateMod: runtimeStateMod,
    ytUI: ytUI,
    t: t,
    showToast: ytUI.showToast,
    showModal: ytUI.showModal,
    buttonItem: ytUI.buttonItem,
    overlayPanelItemListRenderer: ytUI.overlayPanelItemListRenderer,
    overlayMessageRenderer: ytUI.overlayMessageRenderer,
    OverlayPanelHeaderRenderer: ytUI.OverlayPanelHeaderRenderer,
    QrCodeRenderer: ytUI.QrCodeRenderer,
    ButtonRenderer: ytUI.ButtonRenderer,
    ShelfRenderer: ytUI.ShelfRenderer,
    audioModeMenuItem: ytUI.audioModeMenuItem,
    longPressData: ytUI.longPressData,
    queueMenuItem: ytUI.queueMenuItem,
    sbDownvoteMenuItem: ytUI.sbDownvoteMenuItem,
    sbJumpHighlightMenuItem: ytUI.sbJumpHighlightMenuItem,
    sbUpvoteMenuItem: ytUI.sbUpvoteMenuItem,
    videoDetailsMenuItem: ytUI.videoDetailsMenuItem,
    hideChannelMenuItem: ytUI.hideChannelMenuItem,
    registerKeyHandler: registerKeyHandler,
    KEY_PRIORITIES: KEY_PRIORITIES || _eventBusKeyPriorities,
    consumeKeyUp: consumeKeyUp,
    swallowNextKeyUp: swallowNextKeyUp,
    markNavBusy: markNavBusy,
    isNavBusy: isNavBusy,
    getNavBusyRemainingMs: getNavBusyRemainingMs,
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
    extractLaunchParams: extractLaunchParams,
    hasLaunchTarget: hasLaunchTarget,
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
    dispatchNativeCommandWhenReady: dispatchNativeCommandWhenReady,
    hasNativeResolver: hasNativeResolver,
    nativeHost: nativeHost,
    getHostBridge: getHostBridge,
    writeClientSetting: writeClientSetting,
    getPairingInfo: getPairingInfo,
    setPairingInfo: setPairingInfo,
    pairingInfoAge: pairingInfoAge,
    formatClock: formatClock,
    reportNonFatal: reportNonFatal,
    getDiagErrors: getDiagTelemetryErrors,
    debugLog: debugLog,
    debugLogsOn: debugLogsOn,
    filterPlayerButtons: filterPlayerButtons,
    isPlayerButtonHidden: isPlayerButtonHidden,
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
    scanYttv: scanYttv,
    findInYttv: findInYttv,
    resetYttvScannerCache: resetYttvScannerCache,
    subscribeRoute: subscribeRoute,
    subscribeVisibility: subscribeVisibility,
    subscribeKey: subscribeKey,
    resetEventBus: resetEventBus,
    getEventBusStats: getEventBusStats,
    isSafeModeActive: isSafeModeActive,
    isSpeedControlAllowed: isSpeedControlAllowed,
    performanceMode: performanceMode,
    hqThumbnails: hqThumbnails,
    extractVideoIdFromThumbnailUrl: hqThumbnails.extractVideoIdFromThumbnailUrl,
    resolveThumbnailFile: hqThumbnails.resolveThumbnailFile,
    resolveThumbnailQuality: hqThumbnails.resolveThumbnailQuality,
    deArrowTitleFor: deArrowTitleFor,
    getDeArrowData: getDeArrowData,
    getOriginalTile: getOriginalTile,
    getResolutionClampInfo: getResolutionClampInfo,
    cardVideoId: cardVideoId,
    knownUploaders: knownUploaders,
    nameKey: nameKey,
    resolveUploaders: resolveUploaders,
    uploaderOf: uploaderOf,
    getPinnedChannels: getPinnedChannels,
    getSidebarEntries: getSidebarEntries,
    listSidebarEntries: listSidebarEntries,
    moveSidebarEntry: moveSidebarEntry,
    registerManagedCache: registerManagedCache,
    detectSsaiAdState: detectSsaiAdState,
    attemptSsaiAdRecovery: attemptSsaiAdRecovery,
    resetSsaiRecoveryStateForTests: resetSsaiRecoveryStateForTests,
    formatDislikeCount: formatDislikeCount,
    getCachedVoteData: getCachedVoteData,
    fetchVoteData: fetchVoteData,
    getCachedSponsorBlockSegments: getCachedSponsorBlockSegments,
    fetchSponsorBlockSegments: fetchSponsorBlockSegments,
    isSponsorBlockUndoActive: isSponsorBlockUndoActive,
    getLoopMode: getLoopMode,
    getLoopButtonLabel: getLoopButtonLabel,
    hasChaptersForVideo: hasChaptersForVideo,
    prefetchReturnDislike: prefetchReturnDislike,
    prefetchSponsorBlock: prefetchSponsorBlock,
    isAudioModeActive: isAudioModeActive,
    toggleAudioMode: toggleAudioMode,
    cycleSleepTimer: cycleSleepTimer,
    getSleepTimerLabel: getSleepTimerLabel,
    getSleepTimerState: getSleepTimerState,
    setSleepTimer: setSleepTimer,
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
