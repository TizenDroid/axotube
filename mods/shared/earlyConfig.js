// Lightweight, zero-dependency config reader for mods/early.js.
// Reads axotube:config:v2 directly from localStorage so early.js never bundles
// config.js, configPolicy.js, settings-manifest.json, or polyfills.js.
// Strictly ES5 / Chromium 38-47 safe.

export var EARLY_CONFIG_STORAGE_KEY = "axotube:config:v2";

function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export function readEarlyConfigMap(winOverride) {
  var win = winOverride !== undefined ? winOverride : typeof window !== "undefined" ? window : null;
  if (!win) return null;
  try {
    var st = win.localStorage;
    var raw = st && (typeof st.getItem === "function" ? st.getItem(EARLY_CONFIG_STORAGE_KEY) : st[EARLY_CONFIG_STORAGE_KEY]);
    if (!raw || typeof raw !== "string") return null;
    var parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) return null;
    return isPlainObject(parsed.data) ? parsed.data : parsed;
  } catch (e) {
    return null;
  }
}

export function readEarlyConfig(key, fallback, winOverride) {
  var map = readEarlyConfigMap(winOverride);
  if (map && Object.prototype.hasOwnProperty.call(map, key) && map[key] !== undefined) {
    return map[key];
  }
  return fallback;
}
