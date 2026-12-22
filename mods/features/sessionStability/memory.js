// Central managed-cache and cleanup-hook registry for long TV sessions (ES5-safe).

export var DEFAULT_MEMORY_PRESSURE_RATIO = 0.8;

var managedCaches = Object.create ? Object.create(null) : {};
var cleanupHooks = Object.create ? Object.create(null) : {};
var totalCacheFlushes = 0;
var totalPressureEvents = 0;

export function registerManagedCache(name, cache) {
  if (!name || typeof name !== "string" || !cache || typeof cache !== "object") {
    return function () {};
  }
  managedCaches[name] = cache;
  return function unregister() {
    if (managedCaches[name] === cache) {
      delete managedCaches[name];
    }
  };
}

export function unregisterManagedCache(name) {
  if (!name || typeof name !== "string") return false;
  if (Object.prototype.hasOwnProperty.call(managedCaches, name)) {
    delete managedCaches[name];
    return true;
  }
  return false;
}

export function registerCleanupHook(name, fn) {
  if (!name || typeof name !== "string" || typeof fn !== "function") {
    return function () {};
  }
  cleanupHooks[name] = fn;
  return function unregister() {
    if (cleanupHooks[name] === fn) {
      delete cleanupHooks[name];
    }
  };
}

export function unregisterCleanupHook(name) {
  if (!name || typeof name !== "string") return false;
  if (Object.prototype.hasOwnProperty.call(cleanupHooks, name)) {
    delete cleanupHooks[name];
    return true;
  }
  return false;
}

export function checkMemoryPressure(perfOverride, thresholdOverride) {
  var perf =
    perfOverride !== undefined
      ? perfOverride
      : typeof performance !== "undefined"
        ? performance
        : null;
  var threshold =
    typeof thresholdOverride === "number" && isFinite(thresholdOverride) && thresholdOverride > 0
      ? thresholdOverride
      : DEFAULT_MEMORY_PRESSURE_RATIO;

  if (!perf || !perf.memory) {
    return {
      supported: false,
      ratio: 0,
      usedBytes: 0,
      limitBytes: 0,
      pressured: false,
    };
  }
  var used = Number(perf.memory.usedJSHeapSize) || 0;
  var limit = Number(perf.memory.jsHeapSizeLimit) || 0;
  if (limit <= 0) {
    return {
      supported: false,
      ratio: 0,
      usedBytes: used,
      limitBytes: limit,
      pressured: false,
    };
  }
  var ratio = used / limit;
  return {
    supported: true,
    ratio: ratio,
    usedBytes: used,
    limitBytes: limit,
    pressured: ratio >= threshold,
  };
}

export function flushManagedCaches(opts) {
  var options = opts || {};
  var aggressive = !!options.aggressive;
  var reason = typeof options.reason === "string" ? options.reason : "manual";
  var prunedEntries = 0;
  var clearedCaches = 0;
  var hooksRun = 0;

  var cacheNames = Object.keys(managedCaches);
  for (var i = 0; i < cacheNames.length; i++) {
    var cache = managedCaches[cacheNames[i]];
    if (!cache) continue;
    try {
      if (typeof cache.pruneExpired === "function") {
        var pruned = cache.pruneExpired(options.now);
        if (typeof pruned === "number" && pruned > 0) prunedEntries += pruned;
      }
      if (aggressive && !cache.preserveOnPressure && typeof cache.clear === "function") {
        cache.clear();
        clearedCaches++;
      }
    } catch (e) {}
  }

  var hookNames = Object.keys(cleanupHooks);
  var hookCtx = { reason: reason, aggressive: aggressive };
  for (var j = 0; j < hookNames.length; j++) {
    var hook = cleanupHooks[hookNames[j]];
    if (typeof hook !== "function") continue;
    try {
      hook(hookCtx);
      hooksRun++;
    } catch (e) {}
  }

  totalCacheFlushes++;
  if (aggressive) totalPressureEvents++;

  return {
    reason: reason,
    aggressive: aggressive,
    prunedEntries: prunedEntries,
    clearedCaches: clearedCaches,
    hooksRun: hooksRun,
  };
}

export function getMemoryRegistryStats() {
  return {
    registeredCaches: Object.keys(managedCaches).length,
    registeredHooks: Object.keys(cleanupHooks).length,
    totalCacheFlushes: totalCacheFlushes,
    totalPressureEvents: totalPressureEvents,
  };
}

export function resetMemoryRegistry() {
  managedCaches = Object.create ? Object.create(null) : {};
  cleanupHooks = Object.create ? Object.create(null) : {};
  totalCacheFlushes = 0;
  totalPressureEvents = 0;
}
