import { getServiceUrl, getProxyUrl } from "../core/runtimeState.js";
var ALLOW_ANDROID_BRIDGE = typeof __AXOTUBE_PLATFORM__ === "undefined" || __AXOTUBE_PLATFORM__ === "all" || __AXOTUBE_PLATFORM__ === "android";
// Unified HostBridge + backward-compatible nativeHost() accessor.
//
// Abstracts platform capabilities, control/proxy URLs, remote config sync,
// bundle update checks, diagnostics, app exit, UA override, and optional native
// hardware hooks behind one clean interface across Tizen, webOS, Android, and desktop.

var DEFAULT_CONTROL_URL = "http://127.0.0.1:8090";
var DEFAULT_PROXY_URL = "http://127.0.0.1:8081";

var DEFAULT_CAPABILITIES = {
  hasLocalProxy: false,
  hasControlServer: false,
  hasNativeUpdater: false,
  hasDialCasting: false,
  supportsUserAgentOverride: false,
  hasHardwareBackKey: false,
  supportsColorKeys: false,
  supportsExtendedRemoteKeys: false,
  supportsScreenWake: false,
  supportsFrameRateSwitch: false,
  supportsSystemPip: false,
  supportsMagicRemote: false,
  supportsNativeToast: false,
  supportsSmartHubPreview: false,
  supportsHomeChannel: false,
};

var platformProvider = null;
var hostHooks = {};

export function registerPlatformProvider(providerFn) {
  platformProvider = typeof providerFn === "function" ? providerFn : null;
}

export function registerHostHooks(hooks) {
  if (!hooks || typeof hooks !== "object") return;
  var keys = Object.keys(hooks);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (typeof hooks[k] === "function") {
      hostHooks[k] = hooks[k];
    } else if (hooks[k] === null) {
      delete hostHooks[k];
    }
  }
}

export function clearHostHooks() {
  hostHooks = {};
}

// The platform's native host object. Returns null when absent (plain browser).
export function nativeHost() {
  if (typeof window === "undefined" || !window || !window.h5vcc) return null;
  return window.h5vcc.tizentube || null;
}

function resolvePlatform() {
  if (typeof platformProvider === "function") {
    try {
      var p = platformProvider();
      if (p && typeof p === "object") return p;
    } catch (e) {}
  }
  if (typeof getActivePlatformId === "function" && typeof getPlatformCapabilities === "function") {
    return { id: getActivePlatformId(), capabilities: getPlatformCapabilities() };
  }
  return { id: nativeHost() ? "tizen" : "browser", capabilities: DEFAULT_CAPABILITIES };
}

function resolveControlBaseUrl() {
  var svc = typeof getServiceUrl === "function" ? getServiceUrl() : null;
  if (svc) {
    return String(svc).replace(/\/+$/, "");
  }
  return DEFAULT_CONTROL_URL;
}

function resolveProxyBaseUrl() {
  var proxy = typeof getProxyUrl === "function" ? getProxyUrl() : null;
  if (proxy) {
    return String(proxy).replace(/\/+$/, "");
  }
  if (typeof location !== "undefined" && location && location.port === "8081") {
    return location.protocol + "//" + location.hostname + ":8081";
  }
  return DEFAULT_PROXY_URL;
}

function fetchJson(url, options) {
  if (typeof fetch !== "function") {
    return Promise.reject(new Error("fetch is unavailable"));
  }
  return fetch(url, options).then(function (res) {
    if (!res || !res.ok) {
      throw new Error("HTTP " + (res ? res.status : 0));
    }
    return res.json();
  });
}

var cachedBridge = null;

export function createHostBridge(overrides) {
  var opts = overrides || {};
  var doFetch = typeof opts.fetch === "function" ? opts.fetch : fetchJson;

  return {
    getPlatformId: function () {
      if (typeof opts.getPlatformId === "function") return opts.getPlatformId();
      return resolvePlatform().id || "browser";
    },

    getCapabilities: function () {
      if (typeof opts.getCapabilities === "function") return opts.getCapabilities();
      return resolvePlatform().capabilities || DEFAULT_CAPABILITIES;
    },

    getControlBaseUrl: function () {
      return opts.controlBaseUrl || resolveControlBaseUrl();
    },

    getProxyBaseUrl: function () {
      return opts.proxyBaseUrl || resolveProxyBaseUrl();
    },

    readRemoteConfig: function () {
      return doFetch(this.getControlBaseUrl() + "/api/config", { method: "GET" });
    },

    writeRemoteConfig: function (config, baseRevision) {
      var payload = { config: config };
      if (typeof baseRevision === "number") payload.revision = baseRevision;
      return doFetch(this.getControlBaseUrl() + "/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    },

    checkUpdate: function () {
      return doFetch(this.getProxyBaseUrl() + "/axotube/update/check", { method: "POST" });
    },

    getDiagnostics: function () {
      return doFetch(this.getControlBaseUrl() + "/api/diagnostics", { method: "GET" });
    },

    exitApp: function () {
      var host = nativeHost();
      if (host && typeof host.Exit === "function") {
        host.Exit();
        return true;
      }
      if (typeof window !== "undefined" && window && window.tizen && window.tizen.application) {
        try {
          window.tizen.application.getCurrentApplication().exit();
          return true;
        } catch (e) {}
      }
      if (typeof window !== "undefined" && window && typeof window.close === "function") {
        try {
          window.close();
          return true;
        } catch (e) {}
      }
      return false;
    },

    setUserAgent: function (profile) {
      var host = nativeHost();
      if (host && typeof host.SetUserAgent === "function") {
        host.SetUserAgent(String(profile || "auto"));
        return true;
      }
      return false;
    },

    // Optional platform hooks
    setPreferredRefreshRate: function (fps) {
      if (typeof hostHooks.setPreferredRefreshRate === "function") {
        try {
          return hostHooks.setPreferredRefreshRate(fps);
        } catch (e) {}
      }
      if (
        ALLOW_ANDROID_BRIDGE &&
        typeof window !== "undefined" &&
        window &&
        window.AndroidBridge &&
        typeof window.AndroidBridge.setPreferredRefreshRate === "function"
      ) {
        try {
          var res = window.AndroidBridge.setPreferredRefreshRate(Number(fps) || 0);
          return res === "reset" || (typeof res === "string" && res.indexOf("ok:") === 0);
        } catch (e) {}
      }
      var host = nativeHost();
      if (host && typeof host.SetFrameRate === "function") {
        host.SetFrameRate(fps);
        return true;
      }
      return false;
    },

    enterPip: function () {
      if (typeof hostHooks.enterPip === "function") {
        try {
          return !!hostHooks.enterPip();
        } catch (e) {}
      }
      if (
        ALLOW_ANDROID_BRIDGE &&
        typeof window !== "undefined" &&
        window &&
        window.AndroidBridge &&
        typeof window.AndroidBridge.enterPictureInPicture === "function"
      ) {
        try {
          return !!window.AndroidBridge.enterPictureInPicture();
        } catch (e) {}
      }
      var host = nativeHost();
      if (host && typeof host.EnterPip === "function") {
        host.EnterPip();
        return true;
      }
      if (typeof document !== "undefined" && document && document.pictureInPictureEnabled) {
        var video = document.querySelector("video");
        if (video && typeof video.requestPictureInPicture === "function") {
          video.requestPictureInPicture().catch(function () {});
          return true;
        }
      }
      return false;
    },

    setAutoPipOnLeave: function (enabled) {
      if (typeof hostHooks.setAutoPipOnLeave === "function") {
        try {
          hostHooks.setAutoPipOnLeave(!!enabled);
          return true;
        } catch (e) {}
      }
      if (
        ALLOW_ANDROID_BRIDGE &&
        typeof window !== "undefined" &&
        window &&
        window.AndroidBridge &&
        typeof window.AndroidBridge.setAutoPipOnLeave === "function"
      ) {
        try {
          window.AndroidBridge.setAutoPipOnLeave(!!enabled);
          return true;
        } catch (e) {}
      }
      return false;
    },

    getHardwareCodecs: function () {
      if (typeof hostHooks.getHardwareCodecs === "function") {
        try {
          return hostHooks.getHardwareCodecs();
        } catch (e) {}
      }
      if (
        ALLOW_ANDROID_BRIDGE &&
        typeof window !== "undefined" &&
        window &&
        window.AndroidBridge &&
        typeof window.AndroidBridge.getHardwareCodecsJson === "function"
      ) {
        try {
          var raw = window.AndroidBridge.getHardwareCodecsJson();
          if (typeof raw === "string" && raw) return JSON.parse(raw);
        } catch (e) {}
      }
      var host = nativeHost();
      if (host && typeof host.GetHardwareCodecs === "function") {
        try {
          return host.GetHardwareCodecs();
        } catch (e) {}
      }
      return [];
    },

    updateMediaSession: function (title, channel, state, positionMs, durationMs) {
      if (typeof hostHooks.updateMediaSession === "function") {
        try {
          return !!hostHooks.updateMediaSession(title, channel, state, positionMs, durationMs);
        } catch (e) {}
      }
      if (
        ALLOW_ANDROID_BRIDGE &&
        typeof window !== "undefined" &&
        window &&
        window.AndroidBridge &&
        typeof window.AndroidBridge.updateMediaSession === "function"
      ) {
        try {
          window.AndroidBridge.updateMediaSession(
            String(title || ""),
            String(channel || ""),
            String(state || "stopped"),
            Number(positionMs) || 0,
            Number(durationMs) || 0,
          );
          return true;
        } catch (e) {}
      }
      return false;
    },

    showNativeToast: function (message) {
      if (typeof hostHooks.showNativeToast === "function") {
        try {
          return !!hostHooks.showNativeToast(String(message || ""));
        } catch (e) {}
      }
      var host = nativeHost();
      if (host && typeof host.ShowToast === "function") {
        host.ShowToast(String(message || ""));
        return true;
      }
      return false;
    },
  };
}

export function getHostBridge() {
  if (!cachedBridge) {
    cachedBridge = createHostBridge();
  }
  return cachedBridge;
}
