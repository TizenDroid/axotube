// Entry point of the standalone core (standalone/service/dist/core.js). The loader
// (service/loader.js, shipped as dist/index.js) chooses which core runs.
// One bundle carries both the content proxy on 127.0.0.1:8081 and the control
// server on 8090 (pairing, config sync, phone commands, DIAL casting), so the
// standalone app and the Tizen module always run the same control code.
require("./node4-compat.js");
global.isAxoTubeStandalone = true;
require("./proxy.js");
require("./service.js");

// Keeps the core current through jsDelivr. Runs only when the loader started this
// core, which is what provides the cache folder; a bare run has no cache to update.
var nodeFetch = require("./httpClient.js");
var serviceUpdater = require("./serviceUpdater.cjs");
var diagnostics = require("./diagnostics.js");

function fetchOk(url) {
  return nodeFetch(url, { timeout: 15000 }).then(function (res) {
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
    return res;
  });
}

var updater = serviceUpdater.createServiceUpdater({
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
diagnostics.setServiceUpdate(updater.status());
updater.start();
global.axotubeServiceUpdater = updater;
