import { configRead } from "../../config.js";
import { bump } from "../ads/stats.js";
import { debugLog } from "../../shared/debugLog.js";
import { shouldBlockRequestUrl } from "./endpoints.js";

// A request that is cancelled is replaced by an empty JSON document. This
// keeps the page's callbacks running without the request leaving the device.
var BLANK_JSON_URL = "data:application/json,{}";

function currentFlags() {
  return {
    ads: configRead("blockAdTelemetry") !== false,
    adBlock: !!configRead("enableAdBlock"),
    viewStats: !!configRead("blockViewStatsTelemetry"),
    eventLogging: !!configRead("blockEventLogging"),
  };
}

function coerceUrl(input) {
  if (typeof input === "string") return input;
  if (input && typeof input.href === "string") return input.href;
  if (input && input.url) return String(input.url);
  return "";
}

function isBlocked(input) {
  return shouldBlockRequestUrl(coerceUrl(input), currentFlags());
}

/**
 * Wraps XMLHttpRequest.open, fetch, navigator.sendBeacon, and HTMLImageElement.prototype.src.
 * Each wrapper chains to whatever was installed before it (the CORS shim wraps fetch and
 * Image.src), so neither wrapper replaces the other.
 */
export function installTelemetryHooks(win) {
  if (!win || win.__axotubeTelemetryHooks) return;
  win.__axotubeTelemetryHooks = true;

  var XHR = win.XMLHttpRequest;
  if (XHR && XHR.prototype && typeof XHR.prototype.open === "function") {
    var origOpen = XHR.prototype.open;
    XHR.prototype.open = function (method, url) {
      var args = Array.prototype.slice.call(arguments);
      this.__axotubeBlockedTelemetry = false;
      try {
        var resolvedUrl = coerceUrl(url);
        if (isBlocked(resolvedUrl)) {
          this.__axotubeBlockedTelemetry = true;
          bump("telemetryBlocked");
          debugLog("ads", "blocked XHR", resolvedUrl);
          args[0] = "GET";
          args[1] = BLANK_JSON_URL;
        }
      } catch (err) {
        debugLog("ads", "telemetry XHR hook error", err);
      }
      return origOpen.apply(this, args);
    };
    if (typeof XHR.prototype.send === "function") {
      var origSend = XHR.prototype.send;
      XHR.prototype.send = function () {
        if (this.__axotubeBlockedTelemetry) {
          this.__axotubeBlockedTelemetry = false;
          return origSend.call(this);
        }
        return origSend.apply(this, arguments);
      };
    }
  }

  if (typeof win.fetch === "function") {
    var origFetch = win.fetch;
    win.fetch = function (input) {
      try {
        var url = coerceUrl(input);
        if (isBlocked(url)) {
          bump("telemetryBlocked");
          debugLog("ads", "blocked fetch", url);
          if (typeof win.Response === "function" && typeof Promise === "function") {
            return Promise.resolve(
              new win.Response("{}", { status: 200, headers: { "Content-Type": "application/json" } })
            );
          }
          return origFetch.call(this, BLANK_JSON_URL);
        }
      } catch (err) {
        debugLog("ads", "telemetry fetch hook error", err);
      }
      return origFetch.apply(this, arguments);
    };
  }

  var nav = win.navigator;
  if (nav && typeof nav.sendBeacon === "function") {
    var origBeacon = nav.sendBeacon;
    nav.sendBeacon = function (url) {
      try {
        var resolvedBeaconUrl = coerceUrl(url);
        if (isBlocked(resolvedBeaconUrl)) {
          bump("telemetryBlocked");
          debugLog("ads", "blocked beacon", resolvedBeaconUrl);
          return true;
        }
      } catch (err) {
        debugLog("ads", "telemetry beacon hook error", err);
      }
      return origBeacon.apply(this, arguments);
    };
  }

  try {
    var Img = win.HTMLImageElement;
    var imgProto = Img && Img.prototype;
    var srcDesc = imgProto && Object.getOwnPropertyDescriptor(imgProto, "src");
    if (
      srcDesc &&
      typeof srcDesc.set === "function" &&
      srcDesc.configurable !== false &&
      !srcDesc.set.__axotubeTelemetrySrcWrapped
    ) {
      var origSrcSet = srcDesc.set;
      var wrappedSrcSet = function (val) {
        try {
          var resolvedImgUrl = coerceUrl(val);
          if (isBlocked(resolvedImgUrl)) {
            bump("telemetryBlocked");
            debugLog("ads", "blocked image src", resolvedImgUrl);
            return;
          }
        } catch (err) {
          debugLog("ads", "telemetry image src hook error", err);
        }
        return origSrcSet.call(this, val);
      };
      try {
        Object.defineProperty(wrappedSrcSet, "__axotubeTelemetrySrcWrapped", {
          value: true,
          configurable: true,
          enumerable: false,
          writable: true,
        });
      } catch (e0) {
        wrappedSrcSet.__axotubeTelemetrySrcWrapped = true;
      }
      Object.defineProperty(imgProto, "src", {
        configurable: true,
        enumerable: srcDesc.enumerable !== false,
        get: srcDesc.get,
        set: wrappedSrcSet,
      });
    }
  } catch (e) {
    // Ignore environments where HTMLImageElement.prototype.src cannot be redefined.
  }
}
