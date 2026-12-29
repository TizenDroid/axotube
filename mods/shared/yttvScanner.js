// Shared single-pass scanner & cache for YouTube TV's window._yttv registry.
// Consolidates repeated full scans from nativeCommand.js, responsePipeline.js,
// and pictureInPicture.js into one cached pass. Strictly ES5 / Chromium 38+ safe.

var CACHE_TTL_MS = 2000;
var STEADY_CACHE_TTL_MS = 30000;
var cachedRegistry = null;
var cachedAt = 0;
var cachedKeyCount = -1;
var cachedResult = null;
var cachedSteady = false;

function nowMs() {
  return Date.now ? Date.now() : new Date().getTime();
}

function readRegistry() {
  try {
    return typeof window === "undefined" || !window ? null : window._yttv || null;
  } catch (e) {
    return null;
  }
}

export function resetYttvScannerCache() {
  cachedRegistry = null;
  cachedAt = 0;
  cachedKeyCount = -1;
  cachedResult = null;
  cachedSteady = false;
}

export function scanYttv(force) {
  var roots = readRegistry();
  if (!roots) {
    resetYttvScannerCache();
    return null;
  }

  var now = nowMs();
  var effectiveTtl = cachedSteady ? STEADY_CACHE_TTL_MS : CACHE_TTL_MS;
  if (
    !force &&
    cachedResult &&
    cachedRegistry === roots &&
    cachedResult.jsonModules &&
    cachedResult.jsonModules.length > 0 &&
    cachedResult.resolverEntry &&
    now - cachedAt < effectiveTtl
  ) {
    return cachedResult;
  }

  var keys;
  try {
    keys = Object.keys(roots);
  } catch (e) {
    keys = [];
    try {
      for (var fk in roots) keys.push(fk);
    } catch (e2) {}
  }

  if (
    !force &&
    cachedResult &&
    cachedRegistry === roots &&
    cachedKeyCount === keys.length
  ) {
    cachedAt = now;
    if (cachedResult.jsonModules && cachedResult.jsonModules.length > 0 && cachedResult.resolverEntry) {
      cachedSteady = true;
    }
    return cachedResult;
  }

  var jsonModules = [];
  var resolverCtor = null;
  var resolverInst = null;
  var mappings = null;

  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var val;
    try {
      val = roots[key];
    } catch (e) {
      // Skip host entries whose getters throw.
      continue;
    }
    if (!val) continue;

    var t = typeof val;
    if (t === "function") {
      try {
        if (!resolverCtor && val.instance && typeof val.instance.resolveCommand === "function") {
          resolverCtor = { key: key, root: val, instance: val.instance, isCtor: true };
        }
      } catch (e) {}
    } else if (t === "object") {
      try {
        if (!resolverInst && val.instance && typeof val.instance.resolveCommand === "function") {
          resolverInst = { key: key, root: val, instance: val.instance, isCtor: false };
        }
      } catch (e) {}
    }

    try {
      if (val.JSON && typeof val.JSON.parse === "function") {
        jsonModules.push(val.JSON);
      }
    } catch (e) {}

    try {
      if (!mappings && typeof Map === "function" && val.mappings instanceof Map) {
        mappings = val.mappings;
      }
    } catch (e) {}
  }

  cachedRegistry = roots;
  cachedAt = now;
  cachedKeyCount = keys.length;
  cachedSteady = false;
  cachedResult = {
    root: roots,
    keys: keys,
    jsonModules: jsonModules,
    resolverEntry: resolverCtor || resolverInst || null,
    mappings: mappings,
  };
  return cachedResult;
}

export function findInYttv(predicate, force) {
  if (typeof predicate !== "function") return null;
  var scan = scanYttv(force);
  if (!scan) return null;
  for (var i = 0; i < scan.keys.length; i++) {
    var val;
    try {
      val = scan.root[scan.keys[i]];
    } catch (e) {
      continue;
    }
    try {
      if (predicate(val)) return val;
    } catch (e) {}
  }
  return null;
}
