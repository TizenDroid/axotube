// Entry point of the standalone core (standalone/service/dist/core.js). The loader
// (service/loader.js, shipped as dist/index.js) chooses which core runs.
// One bundle carries both the content proxy on 127.0.0.1:8081 and the control
// server on 8090 (pairing, config sync, phone commands, DIAL casting), so the
// standalone app and the Tizen module always run the same control code.
//
// Critical HTTP/proxy boot runs synchronously; optional OTA serviceUpdater
// initialization is deferred to a post-boot tick (and lazily initialized on
// demand) so Tizen 3-5 startup is never blocked.
"use strict";

require("./node4-compat.js");
global.isAxoTubeStandalone = true;
require("./proxy.js");
require("./service.js");

var DEFERRED_UPDATER_DELAY_MS = (
  typeof process !== "undefined" &&
  process.env &&
  process.env.AXOTUBE_DEFERRED_BOOT_MS !== undefined &&
  Number(process.env.AXOTUBE_DEFERRED_BOOT_MS) >= 0
) ? Number(process.env.AXOTUBE_DEFERRED_BOOT_MS) : 150;

var updaterInstance = null;
var updaterStarted = false;
var deferredInitTimer = null;

function initServiceUpdater() {
  if (updaterInstance) return updaterInstance;

  var nodeFetch = require("./httpClient.js");
  var serviceUpdater = require("./serviceUpdater.cjs");
  var diagnostics = require("./diagnostics.js");

  function fetchOk(url) {
    return nodeFetch(url, { timeout: 15000 }).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
      return res;
    });
  }

  updaterInstance = serviceUpdater.createServiceUpdater({
    cacheDir: global.axotubeServiceCacheDir || null,
    shippedVersion: global.axotubeServiceShippedVersion,
    runningVersion: global.axotubeServiceVersion || global.axotubeServiceShippedVersion,
    isRejected: function (version) {
      return typeof global.axotubeServiceIsRejected === "function" && global.axotubeServiceIsRejected(version);
    },
    fetchText: function (url) {
      return fetchOk(url).then(function (res) {
        return res.text();
      });
    },
    fetchBytes: function (url) {
      return fetchOk(url).then(function (res) {
        return res.buffer();
      });
    },
    notify: function (text) {
      if (typeof global.axotubeNotify === "function") global.axotubeNotify(text);
    },
    log: function (message) {
      console.log("[AxoTube:service-update] " + message);
    },
    onStatus: function (status) {
      diagnostics.setServiceUpdate(status);
      if (!status) return;
      if (status.state === "error") {
        diagnostics.record("error", "service update check failed: " + (status.error || "unknown error"));
      } else if (status.state === "ready") {
        diagnostics.record("info", "service update ready: " + status.latest + " (restart to apply)");
      } else if (status.state === "rejected") {
        diagnostics.record("warn", "service update rejected: " + status.latest);
      } else if (status.state === "current") {
        diagnostics.record("info", "service update check: up to date (" + (status.current || status.latest || "?") + ")");
      }
    }
  });
  diagnostics.setServiceUpdate(updaterInstance.status());
  return updaterInstance;
}

function ensureStarted() {
  var u = initServiceUpdater();
  if (!updaterStarted) {
    updaterStarted = true;
    u.start();
  }
  return u;
}

// Lazy facade so callers inspecting global.axotubeServiceUpdater immediately after
// boot still work 100% while deferring module load and timers off the critical path.
global.axotubeServiceUpdater = {
  check: function () {
    return initServiceUpdater().check();
  },
  start: function () {
    return ensureStarted();
  },
  stop: function () {
    if (deferredInitTimer) {
      clearTimeout(deferredInitTimer);
      deferredInitTimer = null;
    }
    if (updaterInstance) updaterInstance.stop();
  },
  status: function () {
    if (updaterInstance) return updaterInstance.status();
    return {
      state: global.axotubeServiceCacheDir ? "idle" : "disabled",
      current: global.axotubeServiceVersion || global.axotubeServiceShippedVersion || "0.0.0",
      latest: null,
      error: null,
      checkedAt: null
    };
  },
  isInitialized: function () {
    return updaterInstance !== null;
  }
};

deferredInitTimer = setTimeout(function () {
  deferredInitTimer = null;
  try {
    ensureStarted();
  } catch (err) {
    console.warn("[AxoTube:service-update] deferred init failed:", err && err.message ? err.message : err);
  }
}, DEFERRED_UPDATER_DELAY_MS);
if (deferredInitTimer && typeof deferredInitTimer.unref === "function") {
  deferredInitTimer.unref();
}
