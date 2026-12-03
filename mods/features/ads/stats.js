import { debugLogsOn } from "../../shared/debugLog.js";
import { getAdblockStats } from "../../core/runtimeState.js";

/**
 * Counters and debug logging for the ad filters. Counters are always kept
 * (cheap, read from the console as window.__AXOTUBE__.adblockStats). Logging is
 * only emitted when window.__AXOTUBE__.adblockDebug === true.
 */
export function bump(key, n) {
  try {
    if (typeof window === "undefined") return;
    const stats = typeof getAdblockStats === "function" ? getAdblockStats() : (window.__AXOTUBE__ && window.__AXOTUBE__.adblockStats) || {};
    stats[key] = (stats[key] || 0) + (n === undefined ? 1 : n);
  } catch (err) {
    // Counters must never break a filter.
  }
}

export function debugLog() {
  try {
    if (typeof window === "undefined" || !debugLogsOn()) return;
    if (typeof console === "undefined") return;
    const args = ["[AxoTube:adblock]"].concat(Array.prototype.slice.call(arguments));
    console.log.apply(console, args);
  } catch (err) {
    // Logging is best-effort.
  }
}
