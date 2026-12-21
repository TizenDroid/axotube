// Automatic low-RAM device budget classifier for TVs (ES5 / Chromium 47+ safe).
// Classifies the device into:
//   tier 0 ("lean")     - <= 1 GB RAM, < 192 MB JS heap, or Tizen <= 4
//   tier 1 ("balanced") - <= 2 GB RAM, < 384 MB JS heap, or Tizen 5
//   tier 2 ("full")     - default when signals are absent or feature disabled
import { configRead } from "../config.js";

var MB = 1048576;
var HEAP_LEAN_BYTES = 192 * MB;
var HEAP_BALANCED_BYTES = 384 * MB;
var TIZEN_UA_RE = /Tizen[/ ](\d+)/i;

var TIER_BUDGETS = [
  {
    tier: 0,
    name: "lean",
    deArrowCacheMax: 40,
    deArrowConcurrency: 2,
    creatorHeartsCacheMax: 30,
    maxPendingRequests: 2,
  },
  {
    tier: 1,
    name: "balanced",
    deArrowCacheMax: 80,
    deArrowConcurrency: 3,
    creatorHeartsCacheMax: 60,
    maxPendingRequests: 4,
  },
  {
    tier: 2,
    name: "full",
    deArrowCacheMax: 160,
    deArrowConcurrency: 4,
    creatorHeartsCacheMax: 120,
    maxPendingRequests: 6,
  },
];

var cachedBudget = null;
var cachedEnabled = null;

function cloneBudget(b) {
  return {
    tier: b.tier,
    name: b.name,
    deArrowCacheMax: b.deArrowCacheMax,
    deArrowConcurrency: b.deArrowConcurrency,
    creatorHeartsCacheMax: b.creatorHeartsCacheMax,
    maxPendingRequests: b.maxPendingRequests,
  };
}

function defaultEnv() {
  var nav = typeof navigator !== "undefined" ? navigator : null;
  var perf = typeof performance !== "undefined" ? performance : null;
  return {
    deviceMemory: nav && typeof nav.deviceMemory === "number" ? nav.deviceMemory : undefined,
    jsHeapSizeLimit:
      perf && perf.memory && typeof perf.memory.jsHeapSizeLimit === "number"
        ? perf.memory.jsHeapSizeLimit
        : undefined,
    userAgent: nav && typeof nav.userAgent === "string" ? nav.userAgent : "",
  };
}

function extractSignals(env) {
  var src = env && typeof env === "object" ? env : defaultEnv();
  var nav = src.navigator && typeof src.navigator === "object" ? src.navigator : null;
  var perf = src.performance && typeof src.performance === "object" ? src.performance : null;

  var deviceMemory =
    typeof src.deviceMemory === "number"
      ? src.deviceMemory
      : nav && typeof nav.deviceMemory === "number"
        ? nav.deviceMemory
        : undefined;

  var jsHeapSizeLimit =
    typeof src.jsHeapSizeLimit === "number"
      ? src.jsHeapSizeLimit
      : perf && perf.memory && typeof perf.memory.jsHeapSizeLimit === "number"
        ? perf.memory.jsHeapSizeLimit
        : src.memory && typeof src.memory.jsHeapSizeLimit === "number"
          ? src.memory.jsHeapSizeLimit
          : undefined;

  var userAgent =
    typeof src.userAgent === "string"
      ? src.userAgent
      : nav && typeof nav.userAgent === "string"
        ? nav.userAgent
        : "";

  return {
    deviceMemory: deviceMemory,
    jsHeapSizeLimit: jsHeapSizeLimit,
    userAgent: userAgent,
  };
}

function isDeviceBudgetEnabled() {
  if (typeof configRead === "function") {
    try {
      return configRead("enableDeviceBudget") !== false;
    } catch (e) {
      return true;
    }
  }
  return true;
}

export function classifyDeviceBudget(env) {
  var signals = extractSignals(env);
  var tier = 2;

  if (typeof signals.deviceMemory === "number" && isFinite(signals.deviceMemory) && signals.deviceMemory > 0) {
    if (signals.deviceMemory <= 1) {
      if (0 < tier) tier = 0;
    } else if (signals.deviceMemory <= 2) {
      if (1 < tier) tier = 1;
    }
  }

  if (
    typeof signals.jsHeapSizeLimit === "number" &&
    isFinite(signals.jsHeapSizeLimit) &&
    signals.jsHeapSizeLimit > 0
  ) {
    if (signals.jsHeapSizeLimit < HEAP_LEAN_BYTES) {
      if (0 < tier) tier = 0;
    } else if (signals.jsHeapSizeLimit < HEAP_BALANCED_BYTES) {
      if (1 < tier) tier = 1;
    }
  }

  if (signals.userAgent) {
    var match = TIZEN_UA_RE.exec(signals.userAgent);
    if (match && match[1]) {
      var tizenMajor = parseInt(match[1], 10);
      if (isFinite(tizenMajor)) {
        if (tizenMajor <= 4) {
          if (0 < tier) tier = 0;
        } else if (tizenMajor === 5) {
          if (1 < tier) tier = 1;
        }
      }
    }
  }

  return cloneBudget(TIER_BUDGETS[tier]);
}

export function getDeviceBudget() {
  var enabled = isDeviceBudgetEnabled();
  if (!enabled) {
    return cloneBudget(TIER_BUDGETS[2]);
  }
  if (cachedBudget && cachedEnabled === true) {
    return cloneBudget(cachedBudget);
  }
  cachedEnabled = true;
  cachedBudget = classifyDeviceBudget();
  return cloneBudget(cachedBudget);
}

export function resetDeviceBudgetCache() {
  cachedBudget = null;
  cachedEnabled = null;
}
