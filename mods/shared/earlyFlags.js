// Centralized early YouTube TV experiment flag overrides across all three surfaces:
//   1. ytcfg.EXPERIMENT_FLAGS (and ytcfg.set / ytcfg.d())
//   2. ytcfg.WEB_PLAYER_CONTEXT_CONFIGS.*.serializedExperimentFlags & serializedClientExperimentFlags
//   3. window.environment.flags
//
// Exposes a composable hook registry on window.__axotubeEarlyFlags so youtubeTurbo.js
// composes cleanly without double-wrapping window.ytcfg, ytcfg.set, or window.environment.
// Strictly ES5 / Chromium 38-47 safe.

var CONFIG_STORAGE_KEY = "axotube:config:v2";
var GLOBAL_HOOK_KEY = "__axotubeEarlyFlags";

export var ONESIE_FLAGS = {
  html5_onesie: false,
  html5_onesie_51_audio: false,
  html5_onesie_audio_only_playback: false,
  html5_onesie_defer_content_loader_ms: 0,
  html5_onesie_host_probing: false,
  html5_onesie_host_racing: false,
  html5_onesie_live: false,
  html5_onesie_live_ttl_secs: 0,
  html5_onesie_player_config: false,
  html5_onesie_prewarm_interval_ms: 0,
  html5_onesie_prewarm_with_host: false,
  html5_onesie_use_hot_config: false,
  html5_onesie_prewarm_max_lact_ms: 0,
  html5_onesie_redirector_timeout_ms: 0,
  html5_onesie_send_streamer_context: false,
  html5_onesie_wait_for_media_availability: false,
  onesie_enable_innertube_encrypted_service_conversion: false,
  html5_sabr_log_server_xtag_selection_onesie_mismatch: false,
};

// Only force-append these core Onesie kill-switches to serializedExperimentFlags when absent.
// All other overrides are rewritten in-place when already present to avoid bloating strings.
var SERIALIZED_FORCE_APPEND_KEYS = [
  "html5_onesie",
  "html5_onesie_live",
  "html5_onesie_player_config",
  "onesie_enable_innertube_encrypted_service_conversion",
];

// Opt-in clean playback flags that disable YouTube's client-side ad network_machine
// so playback avoids aggressive fetch/XHR interception on sensitive TVs.
export var CLEAN_NETWORK_MACHINE_FLAGS = {
  network_machine: false,
  kevlar_watch_ads_disabled: true,
  disable_new_pause_state3: true,
  web_enable_ad_signals_in_it_context: false,
  tvhtml5_disable_ad_network_machine: true,
  enable_client_sabr_ad_insertion: false,
  html5_disable_ad_break_network_machine: true,
  web_player_enable_ad_network_machine: false,
};

var CLEAN_NETWORK_MACHINE_APPEND_KEYS = [
  "network_machine",
  "kevlar_watch_ads_disabled",
  "disable_new_pause_state3",
  "web_enable_ad_signals_in_it_context",
  "tvhtml5_disable_ad_network_machine",
  "enable_client_sabr_ad_insertion",
];

export var PAUSE_AD_FLAGS = {
  enable_pause_ads_on_ytv_html5: false,
};

export var SSDAI_FLAGS = {
  enable_server_stitched_dai: false,
  enable_smearing_expansion_dai: false,
  html5_server_stitched_dai_group: false,
  html5_ssdai_enable_media_end_cue_range: false,
  html5_enable_sabr_ssdai_streaming_xhr: false,
  gab_return_sabr_ssdai_config: false,
  html5_apply_start_time_within_ads_for_ssdai_transitions: false,
  html5_enable_ssdai_transition_with_only_enter_cuerange: false,
  enable_abandon_ping_for_ssdai: false,
  html5_ssdai_log_missing_ad_config_reason: false,
  log_ssdai_decoration_failure_if_missing_ad_break_status: false,
};

export var ADBLOCK_DETECTION_FLAGS = {
  ab_det_apm: false,
  ab_det_el_h: false,
};

export var WHOS_WATCHING_FLAGS = {
  whos_watching_enabled: false,
};

export var ENGINE_PERF_FLAGS = {
  enable_faster_inline_styles: true,
  disable_pretty_print_innertube_responses: true,
  playback_preview_detach_on_unmount: true,
  render_watch_ui_after_playback_start_warm: true,
  enable_watch_perf_improvements: true,
};

export var HEAVY_TELEMETRY_FLAGS = {
  web_attention_logging_enabled: false,
  web_attention_logging_export_to_gel: false,
  enable_attention_logging_measure_on_shown: false,
  enable_client_sli_logging: false,
  web_csi_action_sampling_enabled: false,
  web_tracing_export_to_csi: false,
  enable_gel_sli_logging: false,
  enable_livingroom_streamz: false,
  enable_memory_logging: false,
  enable_client_streamz_web: false,
  csi_on_gel: false,
  web_enable_tracing: false,
  web_session_replay_sample_rate: 0,
  web_tracing_sample_rate: 0,
  web_tracing_enabled_spans: [],
  device_snapshot_logging_ratio: 0,
  max_device_snapshot_logging_calls: 0,
  web_log_memory_total_kbytes: false,
  enable_memory_total_kbytes_logging: false,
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
};

function cloneValue(val) {
  return Array.isArray(val) ? val.slice() : val;
}

function mergeInto(target, source) {
  var keys = Object.keys(source);
  for (var i = 0; i < keys.length; i++) {
    target[keys[i]] = cloneValue(source[keys[i]]);
  }
}

var EARLY_CONFIG_SCHEMA = {
  enableAdBlock: { type: "boolean", defaultVal: true },
  enableCleanNetworkMachine: { type: "boolean", defaultVal: false },
  enableWhoIsWatchingMenu: { type: "boolean", defaultVal: false },
  permanentlyEnableWhoIsWatchingMenu: { type: "boolean", defaultVal: false },
  blockAdTelemetry: { type: "boolean", defaultVal: true },
  blockEventLogging: { type: "boolean", defaultVal: false },
  blockAnalytics: { type: "boolean", defaultVal: true },
  performanceMode: { type: "enum", values: ["off", "medium", "balanced", "ultra"], defaultVal: "off" },
  watchedVideosMode: { type: "enum", values: ["off", "dim", "hide"], defaultVal: "off" },
};

function isValidEarlyConfigValue(key, val) {
  var spec = EARLY_CONFIG_SCHEMA[key];
  if (!spec) return true;
  if (spec.type === "boolean") return typeof val === "boolean";
  if (spec.type === "enum") {
    return typeof val === "string" && spec.values.indexOf(val) !== -1;
  }
  return true;
}

export function readEarlyConfigMap(winOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  if (!win) return {};
  try {
    var storage = win.localStorage;
    if (!storage) return {};
    var raw = typeof storage.getItem === "function" ? storage.getItem(CONFIG_STORAGE_KEY) : storage[CONFIG_STORAGE_KEY];
    if (!raw || typeof raw !== "string") return {};
    var parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    var isEnvelope =
      typeof parsed.version === "number" &&
      parsed.data &&
      typeof parsed.data === "object" &&
      !Array.isArray(parsed.data);
    var src = isEnvelope
      ? parsed.data
      : parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data)
        ? parsed.data
        : parsed;

    var out = {};
    var schemaKeys = Object.keys(EARLY_CONFIG_SCHEMA);
    var i;
    for (i = 0; i < schemaKeys.length; i++) {
      var sk = schemaKeys[i];
      out[sk] = EARLY_CONFIG_SCHEMA[sk].defaultVal;
    }

    var srcKeys = Object.keys(src);
    for (i = 0; i < srcKeys.length; i++) {
      var k = srcKeys[i];
      if (isValidEarlyConfigValue(k, src[k])) {
        out[k] = cloneValue(src[k]);
      }
    }

    // Legacy migrations aligned with shared/configPolicy.js.
    if (
      src.enablePerformanceMode === true &&
      !Object.prototype.hasOwnProperty.call(src, "performanceMode")
    ) {
      out.performanceMode = "balanced";
    }
    if (
      src.enableHideWatchedVideos === true &&
      !Object.prototype.hasOwnProperty.call(src, "watchedVideosMode")
    ) {
      out.watchedVideosMode = "hide";
    }

    return out;
  } catch (e) {
    return {};
  }
}

export function computeSafeEarlyFlags(cfg) {
  var c = cfg && typeof cfg === "object" ? cfg : {};
  var overrides = {};

  // Always disable Onesie client-side behind local proxy.
  mergeInto(overrides, ONESIE_FLAGS);

  // Zero-visual-regression YouTube TV engine performance flags (verified in live kabuki m=base).
  mergeInto(overrides, ENGINE_PERF_FLAGS);

  // AdBlock-controlled groups (default enableAdBlock = true).
  if (c.enableAdBlock !== false) {
    mergeInto(overrides, PAUSE_AD_FLAGS);
    mergeInto(overrides, SSDAI_FLAGS);
    mergeInto(overrides, ADBLOCK_DETECTION_FLAGS);
  }

  // Opt-in clean network_machine playback mode (default false).
  if (c.enableCleanNetworkMachine === true) {
    mergeInto(overrides, CLEAN_NETWORK_MACHINE_FLAGS);
  }

  // Who's Watching menu (default enableWhoIsWatchingMenu = false).
  if (c.enableWhoIsWatchingMenu !== true && c.permanentlyEnableWhoIsWatchingMenu !== true) {
    mergeInto(overrides, WHOS_WATCHING_FLAGS);
  }

  // Heavy telemetry suppression (default blockAdTelemetry = true; respects blockAnalytics = false).
  if (c.blockAnalytics !== false && (c.blockAdTelemetry !== false || c.blockEventLogging === true)) {
    mergeInto(overrides, HEAVY_TELEMETRY_FLAGS);
  }

  return overrides;
}

function serializeFlagValue(val) {
  if (Array.isArray(val)) return val.join(",");
  return String(val);
}

var SANITIZE_CACHE_MAX = 4;
var _sanitizeCache = [];

export function sanitizeSerializedExperimentFlags(str, overrides, forceAppendOnesie) {
  if (typeof str !== "string" || !str) return str;
  var map = overrides || {};
  var force = !!forceAppendOnesie;
  var ci;
  for (ci = 0; ci < _sanitizeCache.length; ci++) {
    var entry = _sanitizeCache[ci];
    if (entry.input === str && entry.map === map && entry.force === force) {
      return entry.out;
    }
  }
  var parts = str.split("&");
  var seen = {};
  var changed = false;
  var i;
  for (i = 0; i < parts.length; i++) {
    var seg = parts[i];
    if (!seg) continue;
    var eq = seg.indexOf("=");
    var key = eq === -1 ? seg : seg.slice(0, eq);
    if (Object.prototype.hasOwnProperty.call(map, key)) {
      var nextSeg = key + "=" + serializeFlagValue(map[key]);
      if (nextSeg !== seg) {
        parts[i] = nextSeg;
        changed = true;
      }
      seen[key] = true;
    }
  }
  if (force) {
    for (i = 0; i < SERIALIZED_FORCE_APPEND_KEYS.length; i++) {
      var k = SERIALIZED_FORCE_APPEND_KEYS[i];
      if (!seen[k] && Object.prototype.hasOwnProperty.call(map, k)) {
        parts.push(k + "=" + serializeFlagValue(map[k]));
        seen[k] = true;
        changed = true;
      }
    }
    if (map.tvhtml5_disable_ad_network_machine === true) {
      for (i = 0; i < CLEAN_NETWORK_MACHINE_APPEND_KEYS.length; i++) {
        var ck = CLEAN_NETWORK_MACHINE_APPEND_KEYS[i];
        if (!seen[ck] && Object.prototype.hasOwnProperty.call(map, ck)) {
          parts.push(ck + "=" + serializeFlagValue(map[ck]));
          seen[ck] = true;
          changed = true;
        }
      }
    }
  }
  var result = changed ? parts.join("&") : str;
  if (_sanitizeCache.length >= SANITIZE_CACHE_MAX) {
    _sanitizeCache.shift();
  }
  _sanitizeCache.push({ input: str, map: map, force: force, out: result });
  return result;
}

function defineLockedFlagAccessor(target, propName, overrideVal) {
  var desc = null;
  try {
    desc = Object.getOwnPropertyDescriptor(target, propName);
  } catch (e) {
    return false;
  }
  if (desc && desc.configurable === false) return false;
  var isArr = Array.isArray(overrideVal);
  try {
    Object.defineProperty(target, propName, {
      configurable: true,
      enumerable: desc ? !!desc.enumerable : true,
      get: function () {
        return isArr ? overrideVal.slice() : overrideVal;
      },
      set: function () {
        // Ignore late direct mutations to overridden experiment flags.
      },
    });
    return true;
  } catch (e2) {
    return false;
  }
}

function defineStringSanitizingAccessor(target, propName, sanitizer) {
  if (!target || typeof target !== "object") return;
  var desc = null;
  try {
    desc = Object.getOwnPropertyDescriptor(target, propName);
  } catch (e) {
    return;
  }
  if (desc && desc.configurable === false) return;
  var hasAccessor = !!(desc && (typeof desc.get === "function" || typeof desc.set === "function"));
  var currentVal = hasAccessor ? undefined : target[propName];
  if (!hasAccessor && typeof currentVal === "string") {
    currentVal = sanitizer(currentVal);
  }
  try {
    Object.defineProperty(target, propName, {
      configurable: true,
      enumerable: desc ? !!desc.enumerable : true,
      get: function () {
        if (!hasAccessor) return currentVal;
        var v = typeof desc.get === "function" ? desc.get.call(target) : undefined;
        return typeof v === "string" ? sanitizer(v) : v;
      },
      set: function (val) {
        var next = typeof val === "string" ? sanitizer(val) : val;
        if (hasAccessor && typeof desc.set === "function") desc.set.call(target, next);
        else currentVal = next;
      },
    });
  } catch (e2) {}
}

function patchFlagsObject(target, overrides, overrideKeys) {
  if (!target || typeof target !== "object") return;
  var lockedMap = target.__axoFlagLocks;
  if (!lockedMap) {
    lockedMap = {};
    try {
      Object.defineProperty(target, "__axoFlagLocks", {
        configurable: true,
        enumerable: false,
        writable: true,
        value: lockedMap,
      });
    } catch (e0) {}
  }
  var keys = overrideKeys || Object.keys(overrides);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (lockedMap[k]) continue;
    if (defineLockedFlagAccessor(target, k, overrides[k])) {
      lockedMap[k] = true;
    } else {
      try {
        target[k] = cloneValue(overrides[k]);
      } catch (e) {}
    }
  }
}

function defineSanitizingAccessor(target, propName, sanitizer) {
  if (!target || typeof target !== "object") return;
  var desc = null;
  try {
    desc = Object.getOwnPropertyDescriptor(target, propName);
  } catch (e) {
    return;
  }
  if (desc && desc.configurable === false) return;
  var hasAccessor = !!(desc && (typeof desc.get === "function" || typeof desc.set === "function"));
  var currentVal = hasAccessor ? undefined : target[propName];
  if (!hasAccessor && currentVal && typeof currentVal === "object") {
    sanitizer(currentVal);
  } else if (hasAccessor && typeof desc.get === "function") {
    try {
      var initial = desc.get.call(target);
      if (initial && typeof initial === "object") sanitizer(initial);
    } catch (e2) {}
  }
  try {
    Object.defineProperty(target, propName, {
      configurable: true,
      enumerable: desc ? !!desc.enumerable : true,
      get: function () {
        return hasAccessor && typeof desc.get === "function" ? desc.get.call(target) : currentVal;
      },
      set: function (val) {
        if (val && typeof val === "object") {
          sanitizer(val);
        }
        if (hasAccessor && typeof desc.set === "function") desc.set.call(target, val);
        else currentVal = val;
      },
    });
  } catch (e3) {}
}

export function installEarlyFlags(winOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  if (!win) return null;

  if (win[GLOBAL_HOOK_KEY] && typeof win[GLOBAL_HOOK_KEY] === "object") {
    try {
      if (win.ytcfg && typeof win.ytcfg === "object") win[GLOBAL_HOOK_KEY].applyToYtcfg(win.ytcfg);
      if (win.yt && typeof win.yt === "object" && typeof win[GLOBAL_HOOK_KEY].applyToYt === "function") {
        win[GLOBAL_HOOK_KEY].applyToYt(win.yt);
      }
      if (win.environment && typeof win.environment === "object") win[GLOBAL_HOOK_KEY].applyToEnvironment(win.environment);
    } catch (e) {}
    return win[GLOBAL_HOOK_KEY];
  }

  var overrides = computeSafeEarlyFlags(readEarlyConfigMap(win));
  var overrideKeys = Object.keys(overrides);
  var consumers = [];

  function notifyConsumers(hookName, arg1, arg2) {
    for (var i = 0; i < consumers.length; i++) {
      var fn = consumers[i].callbacks && consumers[i].callbacks[hookName];
      if (typeof fn === "function") {
        try {
          fn(arg1, arg2);
        } catch (e) {}
      }
    }
  }

  function sanitizeSinglePlayerContextConfig(cfg) {
    if (!cfg || typeof cfg !== "object") return;
    if (Object.prototype.hasOwnProperty.call(cfg, "onesieHotConfig")) {
      try {
        delete cfg.onesieHotConfig;
      } catch (e) {
        try {
          cfg.onesieHotConfig = undefined;
        } catch (e2) {}
      }
    }
    var alreadyHooked = !!cfg.__axoWpccEntryHooked;
    if (typeof cfg.serializedExperimentFlags === "string") {
      if (!alreadyHooked) {
        defineStringSanitizingAccessor(cfg, "serializedExperimentFlags", function (v) {
          return sanitizeSerializedExperimentFlags(v, overrides, true);
        });
      } else {
        try {
          cfg.serializedExperimentFlags = sanitizeSerializedExperimentFlags(
            cfg.serializedExperimentFlags,
            overrides,
            true
          );
        } catch (e3) {}
      }
    }
    if (typeof cfg.serializedClientExperimentFlags === "string") {
      if (!alreadyHooked) {
        defineStringSanitizingAccessor(cfg, "serializedClientExperimentFlags", function (v) {
          return sanitizeSerializedExperimentFlags(v, overrides, false);
        });
      } else {
        try {
          cfg.serializedClientExperimentFlags = sanitizeSerializedExperimentFlags(
            cfg.serializedClientExperimentFlags,
            overrides,
            false
          );
        } catch (e4) {}
      }
    }
    if (!alreadyHooked) {
      try {
        Object.defineProperty(cfg, "__axoWpccEntryHooked", {
          configurable: true,
          enumerable: false,
          writable: true,
          value: true,
        });
      } catch (e5) {}
    }
  }

  function sanitizePlayerContextConfigs(wpcc) {
    if (!wpcc || typeof wpcc !== "object") return;
    var hookedMap = wpcc.__axoWpccKeysHooked;
    if (!hookedMap) {
      hookedMap = {};
      try {
        Object.defineProperty(wpcc, "__axoWpccKeysHooked", {
          configurable: true,
          enumerable: false,
          writable: true,
          value: hookedMap,
        });
      } catch (e) {}
    }
    var ids = Object.keys(wpcc);
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i];
      var cfg = wpcc[id];
      if (cfg && typeof cfg === "object") {
        sanitizeSinglePlayerContextConfig(cfg);
      }
      if (!hookedMap[id]) {
        hookedMap[id] = true;
        defineSanitizingAccessor(wpcc, id, sanitizeSinglePlayerContextConfig);
      }
    }
  }

  function sanitizeExperimentFlags(flagsObj) {
    patchFlagsObject(flagsObj, overrides, overrideKeys);
  }

  function sanitizeConfigContainer(obj) {
    if (!obj || typeof obj !== "object") return;
    if (Object.prototype.hasOwnProperty.call(obj, "onesieHotConfig")) {
      try {
        delete obj.onesieHotConfig;
      } catch (e) {
        try {
          obj.onesieHotConfig = undefined;
        } catch (e2) {}
      }
    }
    if (obj.EXPERIMENT_FLAGS && typeof obj.EXPERIMENT_FLAGS === "object") {
      sanitizeExperimentFlags(obj.EXPERIMENT_FLAGS);
    }
    if (obj.WEB_PLAYER_CONTEXT_CONFIGS && typeof obj.WEB_PLAYER_CONTEXT_CONFIGS === "object") {
      sanitizePlayerContextConfigs(obj.WEB_PLAYER_CONTEXT_CONFIGS);
    }
    if (typeof obj.serializedExperimentFlags === "string") {
      try {
        obj.serializedExperimentFlags = sanitizeSerializedExperimentFlags(
          obj.serializedExperimentFlags,
          overrides,
          true
        );
      } catch (e3) {}
    }
    if (typeof obj.serializedClientExperimentFlags === "string") {
      try {
        obj.serializedClientExperimentFlags = sanitizeSerializedExperimentFlags(
          obj.serializedClientExperimentFlags,
          overrides,
          false
        );
      } catch (e4) {}
    }
  }

  function hookYtcfgDataStore(dataObj) {
    if (!dataObj || typeof dataObj !== "object") return;
    sanitizeConfigContainer(dataObj);
    if (dataObj.__axoEarlyFlagsStoreHooked) return;
    defineSanitizingAccessor(dataObj, "WEB_PLAYER_CONTEXT_CONFIGS", sanitizePlayerContextConfigs);
    defineSanitizingAccessor(dataObj, "EXPERIMENT_FLAGS", sanitizeExperimentFlags);
    try {
      Object.defineProperty(dataObj, "__axoEarlyFlagsStoreHooked", {
        configurable: true,
        enumerable: false,
        writable: true,
        value: true,
      });
    } catch (e) {}
  }

  function applyToYtcfg(ytcfg) {
    if (!ytcfg || typeof ytcfg !== "object") return;
    var dataObj = null;
    try {
      if (typeof ytcfg.d === "function") dataObj = ytcfg.d();
    } catch (e) {}
    if (dataObj && typeof dataObj === "object") {
      hookYtcfgDataStore(dataObj);
    }
    if (ytcfg.data_ && typeof ytcfg.data_ === "object" && ytcfg.data_ !== dataObj) {
      hookYtcfgDataStore(ytcfg.data_);
    }
    if (win.yt && typeof win.yt === "object" && win.yt.config_ && typeof win.yt.config_ === "object" && win.yt.config_ !== dataObj && win.yt.config_ !== ytcfg.data_) {
      hookYtcfgDataStore(win.yt.config_);
    }

    if (typeof ytcfg.set === "function" && !ytcfg.__axoEarlyFlagsSetWrapped) {
      var origSet = ytcfg.set;
      try {
        Object.defineProperty(ytcfg, "__axoOrigSet", {
          configurable: true,
          enumerable: false,
          writable: true,
          value: origSet,
        });
      } catch (e0) {}

      var wrappedSet = function () {
        var argLen = arguments.length;
        var isSingleKey = argLen >= 2 && typeof arguments[0] === "string";
        var key = isSingleKey ? arguments[0] : null;
        var needsContainerCheck =
          !isSingleKey ||
          key === "onesieHotConfig" ||
          key === "WEB_PLAYER_CONTEXT_CONFIGS" ||
          key === "EXPERIMENT_FLAGS" ||
          key === "serializedExperimentFlags" ||
          key === "serializedClientExperimentFlags" ||
          Object.prototype.hasOwnProperty.call(overrides, key);

        var args = null;
        if (consumers.length > 0) {
          args = new Array(argLen);
          for (var ai = 0; ai < argLen; ai++) args[ai] = arguments[ai];
          notifyConsumers("onBeforeYtcfgSet", ytcfg, args);
        }

        var res;
        if (isSingleKey) {
          var val = arguments[1];
          if (key === "onesieHotConfig") {
            res = undefined;
          } else if (key === "WEB_PLAYER_CONTEXT_CONFIGS" && val && typeof val === "object") {
            sanitizePlayerContextConfigs(val);
            res = origSet.call(this, key, val);
          } else if (key === "EXPERIMENT_FLAGS" && val && typeof val === "object") {
            sanitizeExperimentFlags(val);
            res = origSet.call(this, key, val);
          } else if (key === "serializedExperimentFlags" && typeof val === "string") {
            res = origSet.call(this, key, sanitizeSerializedExperimentFlags(val, overrides, true));
          } else if (key === "serializedClientExperimentFlags" && typeof val === "string") {
            res = origSet.call(this, key, sanitizeSerializedExperimentFlags(val, overrides, false));
          } else if (Object.prototype.hasOwnProperty.call(overrides, key)) {
            res = origSet.call(this, key, cloneValue(overrides[key]));
          } else {
            res = origSet.apply(this, arguments);
          }
        } else {
          if (argLen >= 1 && arguments[0] && typeof arguments[0] === "object") {
            sanitizeConfigContainer(arguments[0]);
          }
          res = origSet.apply(this, arguments);
        }

        if (needsContainerCheck) {
          var dAfter = null;
          try {
            if (typeof ytcfg.d === "function") dAfter = ytcfg.d();
          } catch (e2) {}
          if (dAfter && typeof dAfter === "object") {
            hookYtcfgDataStore(dAfter);
          }
          if (ytcfg.data_ && typeof ytcfg.data_ === "object" && ytcfg.data_ !== dAfter) {
            hookYtcfgDataStore(ytcfg.data_);
          }
          if (win.yt && typeof win.yt === "object" && win.yt.config_ && typeof win.yt.config_ === "object" && win.yt.config_ !== dAfter && win.yt.config_ !== ytcfg.data_) {
            hookYtcfgDataStore(win.yt.config_);
          }
        } else if (ytcfg.data_ && typeof ytcfg.data_ === "object" && !ytcfg.data_.__axoEarlyFlagsStoreHooked) {
          hookYtcfgDataStore(ytcfg.data_);
        }

        if (consumers.length > 0) {
          notifyConsumers("onAfterYtcfgSet", ytcfg, args);
        }
        return res;
      };

      try {
        ytcfg.set = wrappedSet;
        Object.defineProperty(ytcfg, "__axoEarlyFlagsSetWrapped", {
          configurable: true,
          enumerable: false,
          writable: true,
          value: true,
        });
      } catch (e3) {}
    }

    notifyConsumers("onYtcfg", ytcfg);
  }

  function applyToYt(yt) {
    if (!yt || typeof yt !== "object") return;
    try {
      if (yt.config_ && typeof yt.config_ === "object") {
        hookYtcfgDataStore(yt.config_);
      }
      if (!yt.__axoEarlyFlagsYtHooked) {
        defineSanitizingAccessor(yt, "config_", hookYtcfgDataStore);
        try {
          Object.defineProperty(yt, "__axoEarlyFlagsYtHooked", {
            configurable: true,
            enumerable: false,
            writable: true,
            value: true,
          });
        } catch (e0) {}
      }
    } catch (e) {}
  }

  function applyToEnvironment(env) {
    if (!env || typeof env !== "object") return;
    try {
      if (env.flags && typeof env.flags === "object") {
        patchFlagsObject(env.flags, overrides, overrideKeys);
      }
      if (!env.__axoEarlyFlagsEnvHooked) {
        defineSanitizingAccessor(env, "flags", sanitizeExperimentFlags);
        try {
          Object.defineProperty(env, "__axoEarlyFlagsEnvHooked", {
            configurable: true,
            enumerable: false,
            writable: true,
            value: true,
          });
        } catch (e0) {}
      }
    } catch (e) {}
    notifyConsumers("onEnvironment", env);
  }

  function hookWindowProperty(propName, onValue) {
    var desc = null;
    try {
      desc = Object.getOwnPropertyDescriptor(win, propName);
    } catch (e) {}
    if (desc && desc.configurable === false) {
      try {
        if (win[propName] && typeof win[propName] === "object") onValue(win[propName]);
      } catch (e0) {}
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
          var actual = hasAccessor && typeof desc.get === "function" ? desc.get.call(win) : currentVal;
          if (actual && typeof actual === "object") onValue(actual);
        },
      });
    } catch (e1) {}
    try {
      var existing = win[propName];
      if (existing && typeof existing === "object") onValue(existing);
    } catch (e2) {}
  }

  var api = {
    getActiveOverrides: function () {
      var copy = {};
      mergeInto(copy, overrides);
      return copy;
    },
    getOriginalYtcfgSet: function (ytcfg) {
      if (!ytcfg || typeof ytcfg !== "object") return null;
      return typeof ytcfg.__axoOrigSet === "function" ? ytcfg.__axoOrigSet : typeof ytcfg.set === "function" ? ytcfg.set : null;
    },
    applyToYtcfg: applyToYtcfg,
    applyToYt: applyToYt,
    applyToEnvironment: applyToEnvironment,
    registerConsumer: function (id, callbacks) {
      if (!id || !callbacks || typeof callbacks !== "object") return;
      for (var i = consumers.length - 1; i >= 0; i--) {
        if (consumers[i].id === id) consumers.splice(i, 1);
      }
      consumers.push({ id: id, callbacks: callbacks });
      try {
        if (win.ytcfg && typeof win.ytcfg === "object" && typeof callbacks.onYtcfg === "function") {
          callbacks.onYtcfg(win.ytcfg);
        }
      } catch (e) {}
      try {
        if (win.environment && typeof win.environment === "object" && typeof callbacks.onEnvironment === "function") {
          callbacks.onEnvironment(win.environment);
        }
      } catch (e2) {}
    },
    unregisterConsumer: function (id) {
      for (var i = consumers.length - 1; i >= 0; i--) {
        if (consumers[i].id === id) consumers.splice(i, 1);
      }
    },
  };

  try {
    Object.defineProperty(win, GLOBAL_HOOK_KEY, {
      configurable: true,
      enumerable: false,
      writable: true,
      value: api,
    });
  } catch (e) {
    win[GLOBAL_HOOK_KEY] = api;
  }

  hookWindowProperty("ytcfg", applyToYtcfg);
  hookWindowProperty("yt", applyToYt);
  hookWindowProperty("environment", applyToEnvironment);

  return api;
}
