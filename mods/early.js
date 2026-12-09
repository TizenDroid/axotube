// Early bundle. The standalone proxy injects this at the start of <head>, so
// it runs before YouTube's own scripts. Only features that must already be in
// place when the player starts belong here. Each feature installs once, from
// whichever bundle loads first (see the owner guards in those modules).
// Polyfills first, as in userScript.js. config.js (imported below) calls
// `new EventTarget()`, which older Tizen engines do not allow without this.
import "./polyfills.js";
import "./polyfillCorrections.js";
import "./features/experimentalResolution.js";
import "./features/codecPreference.js";
import { installCorsShim } from "./features/corsShim.js";
import { installEarlyYoutubeTurbo } from "./features/youtubeTurbo.js";

// Verified live YouTube TV (/tv) Onesie flags in WEB_PLAYER_CONTEXT_CONFIGS
// serializedExperimentFlags and EXPERIMENT_FLAGS. Disabling them client-side
// alongside stripping onesieHotConfig prevents /initplayback requests and
// onesie.unavailable.hotconfig errors behind the local proxy regardless of
// performanceMode.
var ONESIE_FLAG_OVERRIDES = {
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
  html5_onesie_prewarm_max_lact_ms: 0,
  html5_onesie_prewarm_with_host: false,
  html5_onesie_redirector_timeout_ms: 0,
  html5_onesie_send_streamer_context: false,
  html5_onesie_use_hot_config: false,
  html5_onesie_wait_for_media_availability: false,
  onesie_enable_innertube_encrypted_service_conversion: false,
};
var ONESIE_FLAG_KEYS = Object.keys(ONESIE_FLAG_OVERRIDES);

function sanitizeSerializedExperimentFlags(str) {
  if (typeof str !== "string" || !str) return str;
  var parts = str.split("&");
  var seen = {};
  var i;
  for (i = 0; i < parts.length; i++) {
    var seg = parts[i];
    if (!seg) continue;
    var eq = seg.indexOf("=");
    var key = eq === -1 ? seg : seg.slice(0, eq);
    if (Object.prototype.hasOwnProperty.call(ONESIE_FLAG_OVERRIDES, key)) {
      parts[i] = key + "=" + String(ONESIE_FLAG_OVERRIDES[key]);
      seen[key] = true;
    }
  }
  for (i = 0; i < ONESIE_FLAG_KEYS.length; i++) {
    var k = ONESIE_FLAG_KEYS[i];
    if (!seen[k]) {
      parts.push(k + "=" + String(ONESIE_FLAG_OVERRIDES[k]));
    }
  }
  return parts.join("&");
}

function patchExperimentFlagsObject(flags) {
  if (!flags || typeof flags !== "object") return;
  for (var i = 0; i < ONESIE_FLAG_KEYS.length; i++) {
    var k = ONESIE_FLAG_KEYS[i];
    try {
      flags[k] = ONESIE_FLAG_OVERRIDES[k];
    } catch (e) {}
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
  if (typeof cfg.serializedExperimentFlags === "string") {
    try {
      cfg.serializedExperimentFlags = sanitizeSerializedExperimentFlags(cfg.serializedExperimentFlags);
    } catch (e3) {}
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

function sanitizeOnesieConfig(obj) {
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
    patchExperimentFlagsObject(obj.EXPERIMENT_FLAGS);
  }
  if (obj.WEB_PLAYER_CONTEXT_CONFIGS && typeof obj.WEB_PLAYER_CONTEXT_CONFIGS === "object") {
    sanitizePlayerContextConfigs(obj.WEB_PLAYER_CONTEXT_CONFIGS);
  }
  if (typeof obj.serializedExperimentFlags === "string") {
    try {
      obj.serializedExperimentFlags = sanitizeSerializedExperimentFlags(obj.serializedExperimentFlags);
    } catch (e3) {}
  }
}

function hookYtcfgDataStore(dataObj) {
  if (!dataObj || typeof dataObj !== "object") return;
  sanitizeOnesieConfig(dataObj);
  if (dataObj.__axoOnesieStoreHooked) return;
  // YouTube TV's kabuki bundle mutates ytcfg.d().WEB_PLAYER_CONTEXT_CONFIGS
  // directly after DOMContentLoaded without calling ytcfg.set(). Intercept
  // direct writes to WEB_PLAYER_CONTEXT_CONFIGS and EXPERIMENT_FLAGS on the
  // backing config store so Onesie stays disabled across runtime refreshes.
  defineSanitizingAccessor(dataObj, "WEB_PLAYER_CONTEXT_CONFIGS", sanitizePlayerContextConfigs);
  defineSanitizingAccessor(dataObj, "EXPERIMENT_FLAGS", patchExperimentFlagsObject);
  try {
    Object.defineProperty(dataObj, "__axoOnesieStoreHooked", {
      configurable: true,
      enumerable: false,
      writable: true,
      value: true,
    });
  } catch (e) {}
}

function patchYtcfgOnesie(ytcfg) {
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

  if (typeof ytcfg.set === "function" && !ytcfg.__axoOnesiePatched) {
    var origSet = ytcfg.set;
    var wrappedSet = function () {
      var res;
      if (arguments.length >= 2 && typeof arguments[0] === "string") {
        var key = arguments[0];
        var val = arguments[1];
        if (key === "onesieHotConfig") {
          return undefined;
        }
        if (key === "WEB_PLAYER_CONTEXT_CONFIGS" && val && typeof val === "object") {
          sanitizePlayerContextConfigs(val);
          res = origSet.call(this, key, val);
        } else if (key === "EXPERIMENT_FLAGS" && val && typeof val === "object") {
          patchExperimentFlagsObject(val);
          res = origSet.call(this, key, val);
        } else if (key === "serializedExperimentFlags" && typeof val === "string") {
          res = origSet.call(this, key, sanitizeSerializedExperimentFlags(val));
        } else if (Object.prototype.hasOwnProperty.call(ONESIE_FLAG_OVERRIDES, key)) {
          res = origSet.call(this, key, ONESIE_FLAG_OVERRIDES[key]);
        } else {
          res = origSet.apply(this, arguments);
        }
      } else {
        if (arguments.length >= 1 && arguments[0] && typeof arguments[0] === "object") {
          sanitizeOnesieConfig(arguments[0]);
        }
        res = origSet.apply(this, arguments);
      }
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
      return res;
    };
    try {
      ytcfg.set = wrappedSet;
      Object.defineProperty(ytcfg, "__axoOnesiePatched", {
        configurable: true,
        enumerable: false,
        writable: true,
        value: true,
      });
    } catch (e3) {}
  }
}

function installOnesieDisable(winOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  if (!win) return false;

  if (win.__axoOnesieHooked) {
    try {
      if (win.ytcfg && typeof win.ytcfg === "object") patchYtcfgOnesie(win.ytcfg);
    } catch (e) {}
    return true;
  }

  var desc = null;
  try {
    desc = Object.getOwnPropertyDescriptor(win, "ytcfg");
  } catch (e) {}

  if (!desc || desc.configurable !== false) {
    var hasAccessor = !!(desc && (typeof desc.get === "function" || typeof desc.set === "function"));
    var currentVal = hasAccessor ? undefined : win.ytcfg;
    try {
      Object.defineProperty(win, "ytcfg", {
        configurable: true,
        enumerable: desc ? !!desc.enumerable : true,
        get: function () {
          return hasAccessor && typeof desc.get === "function" ? desc.get.call(win) : currentVal;
        },
        set: function (val) {
          if (hasAccessor && typeof desc.set === "function") desc.set.call(win, val);
          else currentVal = val;
          var actual = hasAccessor && typeof desc.get === "function" ? desc.get.call(win) : currentVal;
          if (actual && typeof actual === "object") patchYtcfgOnesie(actual);
        },
      });
      try {
        Object.defineProperty(win, "__axoOnesieHooked", {
          configurable: true,
          enumerable: false,
          writable: true,
          value: true,
        });
      } catch (e2) {
        win.__axoOnesieHooked = true;
      }
    } catch (e3) {}
  }

  try {
    if (win.ytcfg && typeof win.ytcfg === "object") patchYtcfgOnesie(win.ytcfg);
  } catch (e4) {}

  return true;
}

// Route runtime fetch/XHR to allowlisted hosts through the proxy (see corsShim.js).
installCorsShim(window);

// Disable YouTube TV Onesie client-side at boot regardless of performanceMode.
installOnesieDisable(window);

// Pre-boot YouTube TV turbo hooks when performanceMode is medium, balanced, or ultra.
installEarlyYoutubeTurbo(window);
