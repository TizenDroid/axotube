// Detailed logs, by category. Off by default. When a category is off, a debug call does no
// work: no string is built and nothing is written. Warnings and errors do not use this and
// are always shown.
// A category is on when the "Detailed logs" setting is on and the category is picked in
// "What to log" (logCategories in settings/system.json, which lists all of them). All are on
// when built with --debug/--dev or when window.__axotubeAdblockDebug is true (console session).
//
// In a feature: debugLog("sponsorblock", "skipped", from, to). Use debugLogsOn("...") first
// only when preparing the values costs something. The lint checks the category names.
import { configRead } from "../config.js";
import { isAdblockDebug } from "../core/runtimeState.js";

export function debugLogsOn(category) {
  if (typeof __AXOTUBE_DEBUG__ !== "undefined" && __AXOTUBE_DEBUG__) return true;
  if (typeof isAdblockDebug === "function" && isAdblockDebug()) return true;
  if (!configRead("enableDebugLogs")) return false;
  var picked = configRead("logCategories");
  return Array.isArray(picked) && picked.indexOf(category) !== -1;
}

export function debugLog(category) {
  try {
    if (!debugLogsOn(category) || typeof console === "undefined") return;
    console.log.apply(console, ["[AxoTube:" + category + "]"].concat(Array.prototype.slice.call(arguments, 1)));
  } catch (err) {
    // Logging is best-effort.
  }
}
