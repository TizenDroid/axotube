import { getAdblockStats } from "../../core/runtimeState.js";
import { debugLog, debugLogsOn } from "../../shared/debugLog.js";
import { scheduleTimeout } from "../../shared/scheduler.js";

const LOG_DELAY_MS = 500;
let removed = null;

// One log line for everything removed within half a second, not one per item.
function logRemoved(key, n) {
  if (!/Removed$/.test(key) || !debugLogsOn("ads")) return;
  if (!removed) {
    removed = {};
    scheduleTimeout(function () {
      const parts = Object.keys(removed).map((name) => name + "=" + removed[name]);
      removed = null;
      debugLog("ads", parts.join(" "));
    }, LOG_DELAY_MS);
  }
  removed[key] = (removed[key] || 0) + n;
}

/**
 * Counters for the ad filters. They are always kept (cheap, read from the console
 * as window.__AXOTUBE__.adblockStats).
 */
export function bump(key, n) {
  try {
    if (typeof window === "undefined") return;
    const stats = typeof getAdblockStats === "function" ? getAdblockStats() : (window.__AXOTUBE__ && window.__AXOTUBE__.adblockStats) || {};
    const count = n === undefined ? 1 : n;
    stats[key] = (stats[key] || 0) + count;
    logRemoved(key, count);
  } catch (err) {
    // Counters must never break a filter.
  }
}
