// Centralized internal runtime state singleton for AxoTube.
// Strictly ES5 / Chrome 38-47 safe.

function createEmptyApiStats() {
  return {
    sponsorblock: { ok: 0, fail: 0, lastLatencyMs: null, lastStatus: null, lastCheckedAt: null },
    dearrow: { ok: 0, fail: 0, lastLatencyMs: null, lastStatus: null, lastCheckedAt: null },
    ryd: { ok: 0, fail: 0, lastLatencyMs: null, lastStatus: null, lastCheckedAt: null },
  };
}

function createInitialState() {
  return {
    isPipPlaying: false,
    isAndroidSystemPipActive: false,
    queuedVideos: { videos: [], lastVideoId: null, currentIndex: -1, playNext: null, playPrev: null },
    sponsorblock: null,
    preferredVideoQualityHandler: null,
    serviceUrl: null,
    proxyUrl: null,
    userAgent: null,
    diagErrors: [],
    apiStats: createEmptyApiStats(),
    adblockStats: {},
    adblockDebug: false,
    bootMetrics: [],
    safeMode: false,
    releaseBootLoader: null,
    cycleWebosAudioOutput: null,
    getDiagnosticsSummary: null,
    pipelineMetrics: null,
    selectorHealth: null,
    bootWatchdog: null,
  };
}

var state = createInitialState();

function resolveWin(w) {
  return w !== undefined ? w : (typeof window !== "undefined" ? window : null);
}

export function getStateObject() { return state; }
export function getRuntimeState(k) { return state[k]; }
export function setRuntimeState(k, v) { return (state[k] = v); }
export function resetRuntimeState() {
  var f = createInitialState(), ks = Object.keys(f), i;
  for (i = 0; i < ks.length; i++) state[ks[i]] = f[ks[i]];
  return state;
}

export function isPipPlaying() { return !!state.isPipPlaying; }
export function setPipPlaying(v) { return (state.isPipPlaying = !!v); }
export function isAndroidSystemPipActive() { return !!state.isAndroidSystemPipActive; }
export function setAndroidSystemPipActive(v) { return (state.isAndroidSystemPipActive = !!v); }
export function getQueuedVideos() { return state.queuedVideos || (state.queuedVideos = createInitialState().queuedVideos); }
export function setQueuedVideos(q) { return (state.queuedVideos = q || createInitialState().queuedVideos); }
export function getSponsorBlock() { return state.sponsorblock; }
export function setSponsorBlock(h) { return (state.sponsorblock = h || null); }
export function getPreferredVideoQualityHandler() { return state.preferredVideoQualityHandler; }
export function setPreferredVideoQualityHandler(h) { return (state.preferredVideoQualityHandler = h || null); }
export function getServiceUrl(w) {
  if (typeof state.serviceUrl === "string" && state.serviceUrl) return state.serviceUrl;
  var win = resolveWin(w);
  return win && typeof win.__axotubeServiceUrl === "string" && win.__axotubeServiceUrl ? win.__axotubeServiceUrl : null;
}
export function setServiceUrl(u) { return (state.serviceUrl = typeof u === "string" && u ? u : null); }
export function getProxyUrl(w) {
  if (typeof state.proxyUrl === "string" && state.proxyUrl) return state.proxyUrl;
  var win = resolveWin(w);
  return win && typeof win.__axotubeProxyUrl === "string" && win.__axotubeProxyUrl ? win.__axotubeProxyUrl : null;
}
export function setProxyUrl(u) { return (state.proxyUrl = typeof u === "string" && u ? u : null); }
export function getUserAgentState() { return state.userAgent; }
export function setUserAgentState(v) { return (state.userAgent = v || null); }
export function getDiagErrors() { return state.diagErrors; }
export function setDiagErrors(v) { return (state.diagErrors = Array.isArray(v) ? v : []); }
export function getApiStats() { return state.apiStats || (state.apiStats = createEmptyApiStats()); }
export function setApiStats(v) { return (state.apiStats = v || createEmptyApiStats()); }
export function getAdblockStats() { return state.adblockStats || (state.adblockStats = {}); }
export function setAdblockStats(v) { return (state.adblockStats = v || {}); }
export function isAdblockDebug(w) {
  if (state.adblockDebug === true) return true;
  var win = resolveWin(w);
  return !!(win && ((win.__AXOTUBE__ && win.__AXOTUBE__.adblockDebug === true) || win.__axotubeAdblockDebug === true));
}
export function setAdblockDebug(v) { return (state.adblockDebug = !!v); }
export function getBootMetrics() { return state.bootMetrics; }
export function setBootMetrics(v) { return (state.bootMetrics = Array.isArray(v) ? v : []); }
export function getSafeMode(w) {
  if (state.safeMode === true) return true;
  var win = resolveWin(w);
  return !!(win && win.__AXOTUBE_SAFE_MODE__ === true);
}
export function setSafeMode(v) { return (state.safeMode = !!v); }
export function getReleaseBootLoader() { return state.releaseBootLoader; }
export function setReleaseBootLoader(f) { return (state.releaseBootLoader = typeof f === "function" ? f : null); }
export function getCycleWebosAudioOutput() { return state.cycleWebosAudioOutput; }
export function setCycleWebosAudioOutput(f) { return (state.cycleWebosAudioOutput = typeof f === "function" ? f : null); }
export function getDiagnosticsSummaryFn() { return state.getDiagnosticsSummary; }
export function setDiagnosticsSummaryFn(f) { return (state.getDiagnosticsSummary = typeof f === "function" ? f : null); }
export function getPipelineMetricsState() { return state.pipelineMetrics; }
export function setPipelineMetricsState(v) { return (state.pipelineMetrics = v || null); }
export function getSelectorHealthState() { return state.selectorHealth; }
export function setSelectorHealthState(v) { return (state.selectorHealth = v || null); }
export function getBootWatchdog() { return state.bootWatchdog; }
export function setBootWatchdog(v) { return (state.bootWatchdog = v || null); }

export function exposeDebugHandle(w) {
  var win = resolveWin(w);
  if (!win) return null;
  var h = {
    state: state,
    get: getRuntimeState,
    set: setRuntimeState,
    getState: getStateObject,
    getDiagnosticsSummary: function () { return typeof state.getDiagnosticsSummary === "function" ? state.getDiagnosticsSummary() : null; },
    releaseBootLoader: function () { return typeof state.releaseBootLoader === "function" ? state.releaseBootLoader() : undefined; },
    cycleWebosAudioOutput: function (cb) { return typeof state.cycleWebosAudioOutput === "function" ? state.cycleWebosAudioOutput(cb) : false; },
  };
  var props = ["bootMetrics", "apiStats", "adblockStats", "diagErrors", "queuedVideos", "sponsorblock", "isPipPlaying", "isAndroidSystemPipActive", "userAgent", "pipelineMetrics", "selectorHealth", "bootWatchdog"];
  try {
    for (var i = 0; i < props.length; i++) {
      (function (k) {
        Object.defineProperty(h, k, { enumerable: true, configurable: true, get: function () { return state[k]; } });
      })(props[i]);
    }
    Object.defineProperty(h, "adblockDebug", { enumerable: true, configurable: true, get: function () { return state.adblockDebug; }, set: function (v) { state.adblockDebug = !!v; } });
    Object.defineProperty(h, "safeMode", { enumerable: true, configurable: true, get: function () { return getSafeMode(win); } });
  } catch (e) {}
  win.__AXOTUBE__ = h;
  return h;
}

export var runtimeStateApi = {
  getStateObject: getStateObject,
  getRuntimeState: getRuntimeState,
  setRuntimeState: setRuntimeState,
  resetRuntimeState: resetRuntimeState,
  isPipPlaying: isPipPlaying,
  setPipPlaying: setPipPlaying,
  isAndroidSystemPipActive: isAndroidSystemPipActive,
  setAndroidSystemPipActive: setAndroidSystemPipActive,
  getQueuedVideos: getQueuedVideos,
  setQueuedVideos: setQueuedVideos,
  getSponsorBlock: getSponsorBlock,
  setSponsorBlock: setSponsorBlock,
  getPreferredVideoQualityHandler: getPreferredVideoQualityHandler,
  setPreferredVideoQualityHandler: setPreferredVideoQualityHandler,
  getServiceUrl: getServiceUrl,
  setServiceUrl: setServiceUrl,
  getProxyUrl: getProxyUrl,
  setProxyUrl: setProxyUrl,
  getUserAgentState: getUserAgentState,
  setUserAgentState: setUserAgentState,
  getDiagErrors: getDiagErrors,
  setDiagErrors: setDiagErrors,
  getApiStats: getApiStats,
  setApiStats: setApiStats,
  getAdblockStats: getAdblockStats,
  setAdblockStats: setAdblockStats,
  isAdblockDebug: isAdblockDebug,
  setAdblockDebug: setAdblockDebug,
  getBootMetrics: getBootMetrics,
  setBootMetrics: setBootMetrics,
  getSafeMode: getSafeMode,
  setSafeMode: setSafeMode,
  getReleaseBootLoader: getReleaseBootLoader,
  setReleaseBootLoader: setReleaseBootLoader,
  getCycleWebosAudioOutput: getCycleWebosAudioOutput,
  setCycleWebosAudioOutput: setCycleWebosAudioOutput,
  getDiagnosticsSummaryFn: getDiagnosticsSummaryFn,
  setDiagnosticsSummaryFn: setDiagnosticsSummaryFn,
  getPipelineMetricsState: getPipelineMetricsState,
  setPipelineMetricsState: setPipelineMetricsState,
  getSelectorHealthState: getSelectorHealthState,
  setSelectorHealthState: setSelectorHealthState,
  getBootWatchdog: getBootWatchdog,
  setBootWatchdog: setBootWatchdog,
  exposeDebugHandle: exposeDebugHandle,
};
