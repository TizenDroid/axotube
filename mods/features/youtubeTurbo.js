// YouTube TV Engine & UI Turbo Optimizer.
// Tier A (medium, balanced, ultra): telemetry/tracing removal + non-visual list/memory optimizations.
// Tier B (balanced, ultra): animation/low-memory overrides + prefetch/preview disablement.
// Strictly ES5 / Chromium 38-47 safe.
import { configChangeEmitter } from "../config.js";
import { getPerformanceMode } from "../shared/performanceMode.js";
import { subscribeBodyClass } from "../shared/domBus.js";

var CONFIG_STORAGE_KEY = "axotube:config:v2";
var STATE_KEY = "__axoYoutubeTurboState";
var EARLY_FLAGS_KEY = "__axotubeEarlyFlags";

export var TURBO_TIER_A_FLAGS = {
  enable_high_performance_list: true,
  enable_code_yellow_memory_fixes: true,
  web_attention_logging_enabled: false,
  web_attention_logging_export_to_gel: false,
  enable_attention_logging_measure_on_shown: false,
  enable_client_sli_logging: false,
  enable_gel_sli_logging: false,
  enable_livingroom_streamz: false,
  enable_memory_logging: false,
  enable_memory_total_kbytes_logging: false,
  web_log_memory_total_kbytes: false,
  web_tracing_export_to_csi: false,
  csi_on_gel: false,
  web_session_replay_sample_rate: 0,
  web_tracing_enabled_spans: [],
  enableListLatencyMeasurements: false,
  lrLoggingAvoidBlockingDuringNavigation: true,
  disableLifecycleLogging: true,
  disableMdxFlowLogging: true,
  enableIpValidationGelEvents: false,
  enableMdxShortsReporting: false,
  enableReportCastMisattribution: false,
  enableShortsReportingForPlaybackStart: false,
  enableUserFeedbackLogging: false,
  enableKabukiReminderForAudioLogging: false,
  interactionLatencyLogPct: 0,
  deviceSnapshotLoggingIntervalMs: 0,
  enablePageServiceCache: true,
  leftNavDebounceAll: true,
  enableMemoryTotalKbytesLogging: false,
  enablePreloadMainCssCleanup: true,
  enableKeyPressLogging: false,
  enableSignInStreamzLogging: false,
  enableCleanExitLogging: false,
  enableCobaltHangReporting: false,
  enableVisibilityLoggingForPartiallyVisibleItems: false,
  enableWatchdogPingMonitoring: false,
  enablePeriodicDeviceSnapshots: false,
  enableAdPlayerActionsContainer: false,
  enableNetworkCollectorForThumbnailLoading: false,
  enableAttentionLogging: false,
  enableAttentionLoggingExportToGel: false,
  enableGelSliLogging: false,
  logPlayerInSqueezeback: false,
  preloadWatchPageFromPreviewDelayMs: 4000,
  html5_log_trigger_events_with_debug_data: false,
  web_enable_wiz_next_hover_logging: false,
  embeds_web_enable_fullscreen_conversion_ve_logging: false,
  att_web_record_metrics: false,
  web_fix_reused_component_impression_logging: false,
  log_heartbeat_with_lifecycles: false,
  log_window_onerror_fraction: 0,
  prefetch_coordinator_error_logging_sampling_rate: 0,
  initial_gel_batch_timeout: 30000,
  web_logging_max_batch: 60,
  enable_active_view_display_ad_renderer_web_home: false,
};

export var TURBO_TIER_B_FLAGS = {
  LIVING_ROOM_APP_QUALITY: "TV_APP_QUALITY_LIMITED_ANIMATION",
  is_limited_animation: true,
  enable_animation: false,
  enable_memory_saving_mode: true,
  disable_client_side_app_quality_logic: true,
  steel_limited_animation: true,
  force_memory_saving_mode: true,
  web_prefetch_preload_video: false,
  enable_veb_thumbnail_preload: false,
  enable_veb_skip_preload: false,
  enable_on_focus_play_iff_paused: false,
};

function mergeFlagMaps(a, b) {
  var out = {};
  var ka = Object.keys(a);
  var kb = Object.keys(b);
  var i;
  for (i = 0; i < ka.length; i++) out[ka[i]] = a[ka[i]];
  for (i = 0; i < kb.length; i++) out[kb[i]] = b[kb[i]];
  return out;
}

export var TURBO_FLAGS = mergeFlagMaps(TURBO_TIER_B_FLAGS, TURBO_TIER_A_FLAGS);
var TIER_A_FLAG_KEYS = Object.keys(TURBO_TIER_A_FLAGS);
var TIER_B_FLAG_KEYS = Object.keys(TURBO_TIER_B_FLAGS);
var TURBO_FLAG_KEYS = Object.keys(TURBO_FLAGS);

function isTurboMode(mode) {
  return mode === "medium" || mode === "balanced" || mode === "ultra";
}

function getActiveFlagKeysForMode(mode) {
  return mode === "balanced" || mode === "ultra" ? TURBO_FLAG_KEYS : mode === "medium" ? TIER_A_FLAG_KEYS : [];
}

function getActiveFlagsForMode(mode) {
  return mode === "balanced" || mode === "ultra" ? TURBO_FLAGS : mode === "medium" ? TURBO_TIER_A_FLAGS : null;
}

function cloneFlagValue(val) {
  return Array.isArray(val) ? val.slice() : val;
}

function buildTurboFlagCopy(mode) {
  var flags = getActiveFlagsForMode(mode);
  var keys = getActiveFlagKeysForMode(mode);
  var copy = {};
  if (!flags) return copy;
  for (var i = 0; i < keys.length; i++) copy[keys[i]] = cloneFlagValue(flags[keys[i]]);
  return copy;
}

function getEarlyFlagsHook(win) {
  if (!win || !win[EARLY_FLAGS_KEY] || typeof win[EARLY_FLAGS_KEY].registerConsumer !== "function") {
    return null;
  }
  return win[EARLY_FLAGS_KEY];
}

function getSharedState(win) {
  if (!win) return null;
  if (!win[STATE_KEY] || typeof win[STATE_KEY] !== "object") {
    var state = {
      active: false,
      mode: "off",
      originals: [],
      hookedProps: {},
      earlyFlagsRegistered: false,
      ytcfgRef: null,
      ytcfgOrigSet: null,
    };
    try {
      Object.defineProperty(win, STATE_KEY, { configurable: true, enumerable: false, writable: true, value: state });
    } catch (e) {
      win[STATE_KEY] = state;
    }
  }
  return win[STATE_KEY];
}

function findOrCreateRecord(state, target) {
  for (var i = 0; i < state.originals.length; i++) {
    if (state.originals[i].target === target) return state.originals[i];
  }
  var rec = { target: target, map: {} };
  state.originals.push(rec);
  return rec;
}

function patchObjectFlags(state, target, respectLowMem) {
  if (!target || typeof target !== "object") return;
  var flags = getActiveFlagsForMode(state.mode);
  var keys = getActiveFlagKeysForMode(state.mode);
  if (!flags || !keys.length) return;
  var rec = findOrCreateRecord(state, target);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (respectLowMem && target.__axoLowMemPatched && key === "enable_memory_saving_mode") continue;
    if (!Object.prototype.hasOwnProperty.call(rec.map, key)) {
      var hadOwn = Object.prototype.hasOwnProperty.call(target, key);
      rec.map[key] = { hadOwn: hadOwn, value: hadOwn ? cloneFlagValue(target[key]) : undefined };
    }
    try {
      var nextVal = cloneFlagValue(flags[key]);
      if (Array.isArray(nextVal) || target[key] !== nextVal) {
        target[key] = nextVal;
      }
    } catch (e) {}
  }
}

function recordIncomingOriginals(state, target, incomingObj) {
  if (!target || typeof target !== "object" || !incomingObj || typeof incomingObj !== "object") return;
  var keys = getActiveFlagKeysForMode(state.mode);
  if (!keys.length) return;
  var rec = findOrCreateRecord(state, target);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (Object.prototype.hasOwnProperty.call(incomingObj, key)) {
      rec.map[key] = { hadOwn: true, value: cloneFlagValue(incomingObj[key]) };
    }
  }
}

function recordBeforeYtcfgSet(state, ytcfg, args) {
  if (!state.active || !ytcfg || !args) return;
  var dBefore = null;
  try {
    if (typeof ytcfg.d === "function") dBefore = ytcfg.d();
  } catch (e) {}
  if (!dBefore || typeof dBefore !== "object") return;
  if (args.length >= 2 && typeof args[0] === "string") {
    var single = {};
    single[args[0]] = args[1];
    recordIncomingOriginals(state, dBefore, single);
  } else if (args.length >= 1 && args[0] && typeof args[0] === "object") {
    recordIncomingOriginals(state, dBefore, args[0]);
    if (
      args[0].EXPERIMENT_FLAGS &&
      typeof args[0].EXPERIMENT_FLAGS === "object" &&
      dBefore.EXPERIMENT_FLAGS &&
      typeof dBefore.EXPERIMENT_FLAGS === "object"
    ) {
      recordIncomingOriginals(state, dBefore.EXPERIMENT_FLAGS, args[0].EXPERIMENT_FLAGS);
    }
  }
}

function patchYtcfgDataOnly(state, ytcfg) {
  if (!state.active || !ytcfg || typeof ytcfg !== "object") return;
  var dataObj = null;
  try {
    if (typeof ytcfg.d === "function") dataObj = ytcfg.d();
  } catch (e) {}
  if (dataObj && typeof dataObj === "object") {
    patchObjectFlags(state, dataObj, false);
    if (dataObj.EXPERIMENT_FLAGS && typeof dataObj.EXPERIMENT_FLAGS === "object") {
      patchObjectFlags(state, dataObj.EXPERIMENT_FLAGS, false);
    }
  }
}

function patchYtcfg(state, ytcfg, earlyHook) {
  if (!ytcfg || typeof ytcfg !== "object") return;
  patchYtcfgDataOnly(state, ytcfg);

  if (typeof ytcfg.set === "function") {
    if (earlyHook && typeof earlyHook.getOriginalYtcfgSet === "function") {
      // Compose with early.js's single ytcfg.set wrapper without double-wrapping.
      var baseOrigSet = earlyHook.getOriginalYtcfgSet(ytcfg);
      state.ytcfgRef = ytcfg;
      state.ytcfgOrigSet = baseOrigSet;
      if (typeof baseOrigSet === "function") {
        try {
          baseOrigSet.call(ytcfg, buildTurboFlagCopy(state.mode));
        } catch (e) {}
      }
      return;
    }

    if (!ytcfg.__axoTurboSetWrapped) {
      var origSet = ytcfg.set;
      state.ytcfgRef = ytcfg;
      state.ytcfgOrigSet = origSet;
      var wrappedSet = function () {
        if (!state.active) return origSet.apply(this, arguments);
        recordBeforeYtcfgSet(state, ytcfg, arguments);
        var res = origSet.apply(this, arguments);
        patchYtcfgDataOnly(state, ytcfg);
        return res;
      };
      try {
        ytcfg.set = wrappedSet;
        Object.defineProperty(ytcfg, "__axoTurboSetWrapped", { configurable: true, enumerable: false, writable: true, value: true });
      } catch (e) {}
    }

    try {
      var fn = state.ytcfgRef === ytcfg && typeof state.ytcfgOrigSet === "function" ? state.ytcfgOrigSet : ytcfg.set;
      fn.call(ytcfg, buildTurboFlagCopy(state.mode));
    } catch (e) {}
  }
}

function patchEnvironment(state, env) {
  if (!env || typeof env !== "object") return;
  try {
    if (!env.feature_switches || typeof env.feature_switches !== "object") env.feature_switches = {};
    patchObjectFlags(state, env.feature_switches, true);
  } catch (e) {}
  try {
    if (!env.flags || typeof env.flags !== "object") env.flags = {};
    patchObjectFlags(state, env.flags, false);
  } catch (e) {}
}

function patchTectonicConfig(state, cfg) {
  if (!cfg || typeof cfg !== "object") return;
  try {
    if (!cfg.featureSwitches || typeof cfg.featureSwitches !== "object") cfg.featureSwitches = {};
    patchObjectFlags(state, cfg.featureSwitches, false);
  } catch (e) {}
}

function restoreFlagsByKeys(state, keysToRestore) {
  if (!state || !Array.isArray(state.originals) || !state.originals.length) return;
  var ytcfgDataObj = null;
  if (state.ytcfgRef && typeof state.ytcfgRef.d === "function") {
    try {
      ytcfgDataObj = state.ytcfgRef.d();
    } catch (e) {}
  }
  var ytcfgRestorePayload = {};
  var hasYtcfgRestore = false;
  var remaining = [];

  for (var i = 0; i < state.originals.length; i++) {
    var rec = state.originals[i];
    if (!rec || !rec.target || !rec.map) continue;
    var keys = keysToRestore || Object.keys(rec.map);
    for (var j = 0; j < keys.length; j++) {
      var k = keys[j];
      if (!Object.prototype.hasOwnProperty.call(rec.map, k)) continue;
      var orig = rec.map[k];
      try {
        if (orig.hadOwn) {
          rec.target[k] = cloneFlagValue(orig.value);
          if (rec.target === ytcfgDataObj) {
            ytcfgRestorePayload[k] = cloneFlagValue(orig.value);
            hasYtcfgRestore = true;
          }
        } else {
          delete rec.target[k];
        }
      } catch (e) {}
      delete rec.map[k];
    }
    if (Object.keys(rec.map).length > 0) remaining.push(rec);
  }

  if (hasYtcfgRestore && state.ytcfgRef && typeof state.ytcfgOrigSet === "function") {
    try {
      state.ytcfgOrigSet.call(state.ytcfgRef, ytcfgRestorePayload);
    } catch (e) {}
  }

  state.originals = remaining;
}

function restoreAllFlags(state) {
  restoreFlagsByKeys(state, null);
}

function installWindowPropHook(win, state, propName, onValue) {
  if (!win || !state) return;
  if (state.hookedProps[propName]) {
    if (state.active && win[propName] && typeof win[propName] === "object") onValue(state, win[propName]);
    return;
  }

  var desc = null;
  try {
    desc = Object.getOwnPropertyDescriptor(win, propName);
  } catch (e) {}

  if (desc && desc.configurable === false) {
    if (state.active && win[propName] && typeof win[propName] === "object") onValue(state, win[propName]);
    return;
  }

  var hasAccessor = !!(desc && (typeof desc.get === "function" || typeof desc.set === "function"));
  var currentVal = hasAccessor ? undefined : win[propName];

  try {
    Object.defineProperty(win, propName, {
      configurable: true,
      enumerable: desc ? !!desc.enumerable : true,
      get: function () {
        return hasAccessor && typeof desc.get === "function" ? desc.get.call(win) : currentVal;
      },
      set: function (val) {
        if (hasAccessor && typeof desc.set === "function") desc.set.call(win, val);
        else currentVal = val;
        if (state.active) {
          var actual = hasAccessor && typeof desc.get === "function" ? desc.get.call(win) : currentVal;
          if (actual && typeof actual === "object") onValue(state, actual);
        }
      },
    });
    state.hookedProps[propName] = true;
  } catch (e) {}

  if (state.active) {
    try {
      var existing = win[propName];
      if (existing && typeof existing === "object") onValue(state, existing);
    } catch (e2) {}
  }
}

function isTurboRelevantYtcfgArgs(args) {
  if (!args || !args.length) return false;
  if (args.length >= 2 && typeof args[0] === "string") {
    var k = args[0];
    return k === "EXPERIMENT_FLAGS" || Object.prototype.hasOwnProperty.call(TURBO_FLAGS, k);
  }
  return true;
}

function installHooks(win, state) {
  var earlyHook = getEarlyFlagsHook(win);
  if (earlyHook) {
    if (!state.earlyFlagsRegistered) {
      state.earlyFlagsRegistered = true;
      earlyHook.registerConsumer("youtubeTurbo", {
        onYtcfg: function (ytcfg) {
          if (state.active) patchYtcfg(state, ytcfg, earlyHook);
        },
        onBeforeYtcfgSet: function (ytcfg, args) {
          if (state.active && isTurboRelevantYtcfgArgs(args)) {
            recordBeforeYtcfgSet(state, ytcfg, args);
          }
        },
        onAfterYtcfgSet: function (ytcfg, args) {
          if (state.active && isTurboRelevantYtcfgArgs(args)) {
            patchYtcfgDataOnly(state, ytcfg);
          }
        },
        onEnvironment: function (env) {
          if (state.active) patchEnvironment(state, env);
        },
      });
    }
  } else {
    installWindowPropHook(win, state, "ytcfg", patchYtcfg);
    installWindowPropHook(win, state, "environment", patchEnvironment);
  }
  installWindowPropHook(win, state, "tectonicConfig", patchTectonicConfig);
}

function applyAllRuntimeObjects(win, state) {
  if (!win || !state || !state.active) return;
  var earlyHook = getEarlyFlagsHook(win);
  try {
    if (win.ytcfg && typeof win.ytcfg === "object") patchYtcfg(state, win.ytcfg, earlyHook);
  } catch (e) {}
  try {
    if (win.environment && typeof win.environment === "object") patchEnvironment(state, win.environment);
  } catch (e) {}
  try {
    if (win.tectonicConfig && typeof win.tectonicConfig === "object") patchTectonicConfig(state, win.tectonicConfig);
  } catch (e) {}
}

export function readEarlyPerformanceMode(winOverride) {
  var win = resolveTargetWindow(winOverride);
  if (!win) return "off";
  try {
    var storage = win.localStorage;
    if (!storage) return "off";
    var raw = typeof storage.getItem === "function" ? storage.getItem(CONFIG_STORAGE_KEY) : storage[CONFIG_STORAGE_KEY];
    if (!raw || typeof raw !== "string") return "off";
    var parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "off";
    var src = parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data) ? parsed.data : parsed;
    if (src.performanceMode === "ultra" || src.performanceMode === "balanced" || src.performanceMode === "medium") return src.performanceMode;
    return src.enablePerformanceMode === true ? "balanced" : "off";
  } catch (e) {
    return "off";
  }
}

export function installEarlyYoutubeTurbo(winOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  if (!win) return false;
  var mode = readEarlyPerformanceMode(win);
  if (!isTurboMode(mode)) return false;
  var state = getSharedState(win);
  state.mode = mode;
  state.active = true;
  installHooks(win, state);
  applyAllRuntimeObjects(win, state);
  return true;
}

var turboInitialized = false;
var turboConfigListener = null;
var turboDomListener = null;
var turboBodyClassUnsub = null;
var activeWin = null;
var activeDoc = null;

function disconnectTurboBodyObserver() {
  if (typeof turboBodyClassUnsub === "function") {
    try {
      turboBodyClassUnsub();
    } catch (e) {}
    turboBodyClassUnsub = null;
  }
}

function ensureTurboBodyObserver(doc) {
  if (turboBodyClassUnsub || typeof subscribeBodyClass !== "function") return;
  var targetDoc = doc || activeDoc || (typeof document !== "undefined" ? document : null);
  if (!targetDoc || !targetDoc.body) return;
  turboBodyClassUnsub = subscribeBodyClass(function () {
    var mode = getPerformanceMode();
    if (isTurboMode(mode)) applyTurboBodyClasses(mode, doc || activeDoc);
  });
}

export function applyTurboBodyClasses(mode, docOverride) {
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc || !doc.body || !doc.body.classList) return false;
  var wantMedium = mode === "medium";
  var wantBalanced = mode === "balanced" || mode === "ultra";
  var wantUltra = mode === "ultra";
  try {
    var cl = doc.body.classList;
    var hasContains = typeof cl.contains === "function";
    if (!hasContains || cl.contains("axotube-perf-medium") !== wantMedium) {
      cl.toggle("axotube-perf-medium", wantMedium);
    }
    if (!hasContains || cl.contains("axotube-perf-balanced") !== wantBalanced) {
      cl.toggle("axotube-perf-balanced", wantBalanced);
    }
    if (!hasContains || cl.contains("axotube-perf-ultra") !== wantUltra) {
      cl.toggle("axotube-perf-ultra", wantUltra);
    }
    return true;
  } catch (e) {
    return false;
  }
}

function resolveTargetWindow(winOverride, fallbackWin) {
  if (
    winOverride !== undefined &&
    !(winOverride && typeof winOverride === "object" && typeof winOverride.configRead === "function" && typeof winOverride.configWrite === "function")
  ) {
    return winOverride;
  }
  if (fallbackWin !== undefined) return fallbackWin;
  return typeof window !== "undefined" ? window : null;
}

export function applyYoutubeTurbo(winOverride, docOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  var mode = getPerformanceMode();
  var active = isTurboMode(mode);

  if (win) {
    var state = getSharedState(win);
    state.mode = mode;
    if (active) {
      state.active = true;
      if (mode === "medium") restoreFlagsByKeys(state, TIER_B_FLAG_KEYS);
      installHooks(win, state);
      applyAllRuntimeObjects(win, state);
    } else {
      state.active = false;
      restoreAllFlags(state);
    }
  }

  applyTurboBodyClasses(mode, doc);
  if (active) ensureTurboBodyObserver(doc);
  else disconnectTurboBodyObserver();
  return mode;
}

export function initYoutubeTurbo(winOverride, docOverride) {
  activeWin = resolveTargetWindow(winOverride);
  activeDoc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;

  if (turboInitialized) {
    applyYoutubeTurbo(activeWin, activeDoc);
    return;
  }
  turboInitialized = true;

  applyYoutubeTurbo(activeWin, activeDoc);

  if (activeDoc && !activeDoc.body && typeof activeDoc.addEventListener === "function" && !turboDomListener) {
    turboDomListener = function () {
      var curMode = getPerformanceMode();
      applyTurboBodyClasses(curMode, activeDoc);
      if (isTurboMode(curMode)) ensureTurboBodyObserver(activeDoc);
    };
    activeDoc.addEventListener("DOMContentLoaded", turboDomListener);
  }

  if (!turboConfigListener && configChangeEmitter && typeof configChangeEmitter.addEventListener === "function") {
    turboConfigListener = function (event) {
      var key = event && event.detail ? event.detail.key : null;
      if (key === "performanceMode") {
        applyYoutubeTurbo(activeWin, activeDoc);
      }
    };
    configChangeEmitter.addEventListener("configChange", turboConfigListener);
  }
}

export function destroyYoutubeTurbo(winOverride, docOverride) {
  var win = resolveTargetWindow(winOverride, activeWin || (typeof window !== "undefined" ? window : null));
  var doc = docOverride !== undefined ? docOverride : activeDoc || (typeof document !== "undefined" ? document : null);

  turboInitialized = false;

  if (turboConfigListener && configChangeEmitter && typeof configChangeEmitter.removeEventListener === "function") {
    configChangeEmitter.removeEventListener("configChange", turboConfigListener);
    turboConfigListener = null;
  }

  if (turboDomListener && doc && typeof doc.removeEventListener === "function") {
    doc.removeEventListener("DOMContentLoaded", turboDomListener);
    turboDomListener = null;
  }

  disconnectTurboBodyObserver();

  if (win && win[STATE_KEY]) {
    win[STATE_KEY].active = false;
    win[STATE_KEY].mode = "off";
    restoreAllFlags(win[STATE_KEY]);
  }

  applyTurboBodyClasses("off", doc);
  activeWin = null;
  activeDoc = null;
}
