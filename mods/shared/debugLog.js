// Verbose logging. Off by default. When it is off, a debug call does no work: no string is
// built and nothing is written. Warnings and errors do not use this and are always shown.
// It is on when built with --debug/--dev, when the "Verbose logs" setting is on, or when
// window.__axotubeAdblockDebug is true (for a console session).
import { configRead } from "../config.js";
import { isAdblockDebug } from "../core/runtimeState.js";

export function debugLogsOn() {
  if (typeof __AXOTUBE_DEBUG__ !== "undefined" && __AXOTUBE_DEBUG__) return true;
  if (typeof isAdblockDebug === "function" && isAdblockDebug()) return true;
  return !!configRead("enableDebugLogs");
}

export function debugLog() {
  try {
    if (!debugLogsOn() || typeof console === "undefined") return;
    console.log.apply(console, ["[AxoTube]"].concat(Array.prototype.slice.call(arguments)));
  } catch (err) {
    // Logging is best-effort.
  }
}
