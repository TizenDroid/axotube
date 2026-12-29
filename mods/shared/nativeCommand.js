import { subscribeRoute } from "./eventBus.js";
import { scheduleTimeout } from "./scheduler.js";
import { scanYttv } from "./yttvScanner.js";
import { isNavBusy, getNavBusyRemainingMs } from "./keyDispatcher.js";
// The only adapter for YouTube TV's native command resolver. Keep this module
// independent of UI and feature modules so they can use it without import cycles.
let cachedRegistry = null;
let cachedKey = null;
let cachedRoot = null;
let cachedInstance = null;
let cachedIsCtor = false;
let resolverPatcher = null;
let patchedMethods = typeof WeakMap === "function" ? new WeakMap() : null;
let lastPatchedInst = null;
let lastPatchedFn = null;
let watchingRoutes = false;
let retryTimers = [];
let lastRouteScanAt = 0;
let lastRouteKeyCount = -1;
const ROUTE_RESCAN_MIN_INTERVAL_MS = 1500;

function registry() {
  try {
    return typeof window === "undefined" ? null : window._yttv || null;
  } catch (e) {
    return null;
  }
}

function getInstanceIfValid(root) {
  if (!root) return null;
  var t = typeof root;
  if (t !== "function" && t !== "object") return null;
  var inst = root.instance;
  if (inst && typeof inst.resolveCommand === "function") return inst;
  return null;
}

function inspectRoot(roots, key) {
  try {
    var root = roots[key];
    var inst = getInstanceIfValid(root);
    if (inst) {
      return { root: root, instance: inst, isCtor: typeof root === "function" };
    }
  } catch (e) {
    // Some host entries have getters that throw on older YouTube builds.
  }
  return null;
}

function isAlreadyPatched(instance) {
  if (!instance || typeof instance.resolveCommand !== "function") return false;
  var fn = instance.resolveCommand;
  if (patchedMethods) {
    return patchedMethods.get(instance) === fn;
  }
  return lastPatchedInst === instance && lastPatchedFn === fn;
}

function markPatched(instance) {
  if (!instance || typeof instance.resolveCommand !== "function") return;
  var fn = instance.resolveCommand;
  if (patchedMethods) {
    patchedMethods.set(instance, fn);
  }
  lastPatchedInst = instance;
  lastPatchedFn = fn;
}

function applyPatch(instance) {
  if (!resolverPatcher || !instance) return;
  if (isAlreadyPatched(instance)) return;
  try {
    resolverPatcher(instance);
    markPatched(instance);
  } catch (e) {
    // A patch failure must not prevent native commands from being dispatched.
  }
}

function cachedEntryStillValid(roots) {
  if (!roots || roots !== cachedRegistry || cachedRoot === null || cachedKey === null) return false;
  try {
    var cur = roots[cachedKey];
    if (cur !== cachedRoot) return false;
    var inst = cur && cur.instance;
    return !!(inst && inst === cachedInstance && typeof inst.resolveCommand === "function");
  } catch (e) {
    return false;
  }
}

function findResolver() {
  const roots = registry();
  if (roots) {
    if (cachedEntryStillValid(roots)) {
      applyPatch(cachedInstance);
      return cachedInstance;
    }

    const wasReplaced = roots === cachedRegistry && cachedRoot !== null;
    cachedRegistry = roots;
    cachedRoot = null;
    cachedInstance = null;
    cachedKey = null;
    cachedIsCtor = false;
    let fallbackKey = null;
    let fallbackFound = null;
    try {
      if (typeof scanYttv === "function") {
        const scanned = scanYttv(wasReplaced);
        const entry = scanned && scanned.resolverEntry;
        if (entry && entry.instance && typeof entry.instance.resolveCommand === "function") {
          cachedKey = entry.key;
          cachedRoot = entry.root;
          cachedInstance = entry.instance;
          cachedIsCtor = !!entry.isCtor;
          applyPatch(entry.instance);
          return entry.instance;
        }
      }
      for (const key in roots) {
        const found = inspectRoot(roots, key);
        if (!found) continue;
        if (found.isCtor) {
          cachedKey = key;
          cachedRoot = found.root;
          cachedInstance = found.instance;
          cachedIsCtor = true;
          applyPatch(found.instance);
          return found.instance;
        }
        if (!fallbackFound) {
          fallbackKey = key;
          fallbackFound = found;
        }
      }
      if (fallbackFound) {
        cachedKey = fallbackKey;
        cachedRoot = fallbackFound.root;
        cachedInstance = fallbackFound.instance;
        cachedIsCtor = false;
        applyPatch(fallbackFound.instance);
        return fallbackFound.instance;
      }
    } catch (e) {
      // A broken registry must not break the TV's command processing.
    }
  }

  // Some hosts provide their own callable resolver before _yttv.
  // The receiver remains window when dispatched through this fallback.
  try {
    if (typeof window !== "undefined" && typeof window._yttv_resolveCommand === "function") {
      return {
        resolveCommand: function (command, context) {
          return window._yttv_resolveCommand(command, context);
        },
      };
    }
  } catch (e) {}
  return null;
}

/** True only when an actual callable native resolver is available. */
export function hasNativeResolver() {
  return !!findResolver();
}

/**
 * Dispatch once with the native instance as `this`. Absence is reported
 * separately: a native resolver can successfully return undefined.
 * Native exceptions propagate without another dispatch attempt.
 */
export function tryDispatchNativeCommand(command, context) {
  const instance = findResolver();
  if (!instance) return { dispatched: false };
  return { dispatched: true, result: instance.resolveCommand(command, context) };
}

/** Compatibility interface for existing callers that expect the native result. */
export function dispatchNativeCommand(command, context) {
  return tryDispatchNativeCommand(command, context).result;
}

/**
 * Wait at most maxAttempts * retryDelayMs for a resolver, then invoke once.
 * Resolves false only if no callable resolver becomes available (safe to retry).
 * Once invoked, resolves true even if the native method returns undefined or
 * throws: the command may already have had side effects before throwing.
 * A caller using queued command IDs should ACK attempted calls to avoid replay.
 * This favors at-most-once execution over guaranteed completion.
 */
export function dispatchNativeCommandWhenReady(command, options = {}) {
  if (!command) return Promise.resolve(false);
  const maxAttempts = options.maxAttempts === undefined ? 50 : options.maxAttempts;
  const retryDelayMs = options.retryDelayMs === undefined ? 200 : options.retryDelayMs;
  return new Promise((resolve) => {
    let attempts = 0;
    function attempt() {
      const instance = findResolver();
      if (instance) {
        try {
          // The invocation boundary is crossed here. Its return value does
          // not tell us whether the command already changed native state.
          instance.resolveCommand(command);
          resolve(true);
        } catch (e) {
          // Even a thrown native method may already have acted. ACK this
          // attempt instead of executing the same queued command again.
          try {
            console.warn(
              "[AxoTube:nativeCommand] native command threw after dispatch attempt; not retrying",
              e,
            );
          } catch (ignored) {}
          resolve(true);
        }
        return;
      }
      if (attempts >= maxAttempts) {
        resolve(false);
        return;
      }
      attempts += 1;
      scheduleTimeout(attempt, retryDelayMs);
    }
    attempt();
  });
}

/**
 * Register the command transformer once. It is applied to every discovered
 * native instance, including replacement instances found by later dispatches.
 */
export function registerNativeResolverPatcher(patcher) {
  resolverPatcher = patcher;
  patchedMethods = typeof WeakMap === "function" ? new WeakMap() : null;
  lastPatchedInst = null;
  lastPatchedFn = null;
  lastRouteScanAt = 0;
  lastRouteKeyCount = -1;
  return refreshNativeResolverPatches();
}

/** Refresh all resolver instances, including those not selected by the cache. */
export function refreshNativeResolverPatches() {
  const roots = registry();
  if (!roots) return false;
  let found = false;
  let keyCount = 0;
  let preferredKey = null;
  let preferredRoot = null;
  let preferredInst = null;
  let preferredIsCtor = false;
  try {
    for (const key in roots) {
      keyCount += 1;
      let root = null;
      let inst = null;
      try {
        root = roots[key];
        inst = getInstanceIfValid(root);
      } catch (eGet) {
        continue;
      }
      if (!inst) continue;
      found = true;
      const isCtor = typeof root === "function";
      if (!preferredInst || (isCtor && !preferredIsCtor)) {
        preferredKey = key;
        preferredRoot = root;
        preferredInst = inst;
        preferredIsCtor = isCtor;
      }
      applyPatch(inst);
    }
    if (preferredInst) {
      cachedRegistry = roots;
      cachedKey = preferredKey;
      cachedRoot = preferredRoot;
      cachedInstance = preferredInst;
      cachedIsCtor = preferredIsCtor;
    }
    lastRouteKeyCount = keyCount;
    lastRouteScanAt = Date.now ? Date.now() : new Date().getTime();
  } catch (e) {}
  return found;
}

// Replacement resolvers appear when the route changes, so discovery runs on
// navigation instead of on a timer (the registry walk is not cheap).
// Defer full _yttv rescans when the cached resolver is already valid & patched
// and avoid interrupting active D-pad/navigation bursts.
const RETRY_DELAYS_MS = [250, 1000, 3000];

function clearRetryTimers() {
  for (var i = 0; i < retryTimers.length; i++) {
    if (typeof retryTimers[i] === "function") retryTimers[i]();
  }
  retryTimers = [];
}

function runRouteRefresh() {
  if (!resolverPatcher) return;
  if (typeof isNavBusy === "function" && isNavBusy()) {
    var rem = typeof getNavBusyRemainingMs === "function" ? getNavBusyRemainingMs() : 200;
    retryTimers.push(scheduleTimeout(runRouteRefresh, Math.max(80, rem + 40)));
    return;
  }
  var roots = registry();
  if (!roots) return;
  var now = Date.now ? Date.now() : new Date().getTime();
  if (cachedEntryStillValid(roots)) {
    if (isAlreadyPatched(cachedInstance) && now - lastRouteScanAt < ROUTE_RESCAN_MIN_INTERVAL_MS) {
      return;
    }
    applyPatch(cachedInstance);
    if (lastRouteKeyCount >= 0 && now - lastRouteScanAt < 5000) {
      return;
    }
  }
  refreshNativeResolverPatches();
}

function onRouteChange() {
  clearRetryTimers();
  if (!resolverPatcher) return;
  var roots = registry();
  if (roots && cachedEntryStillValid(roots) && isAlreadyPatched(cachedInstance)) {
    // Existing healthy resolver already patched; schedule one deferred settle check
    // instead of scanning all _yttv getters 4x during navigation transitions.
    retryTimers = [scheduleTimeout(runRouteRefresh, 1000)];
    return;
  }
  runRouteRefresh();
  retryTimers = RETRY_DELAYS_MS.map(function (delay) {
    return scheduleTimeout(runRouteRefresh, delay);
  });
}

/** Refresh resolver patches on navigation. Idempotent. */
export function watchNativeResolverPatches() {
  if (watchingRoutes) return;
  watchingRoutes = true;
  if (typeof subscribeRoute === "function") subscribeRoute(onRouteChange);
}
