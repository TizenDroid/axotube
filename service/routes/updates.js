"use strict";

function getServiceUpdateStatus() {
  if (global.axotubeServiceUpdater && typeof global.axotubeServiceUpdater.status === "function") {
    return global.axotubeServiceUpdater.status();
  }
  return null;
}

function serviceErrorStatus(err) {
  var current = getServiceUpdateStatus();
  return {
    state: "error",
    current: current && current.current ? current.current : null,
    latest: current && current.latest ? current.latest : null,
    error: String((err && err.message) || err),
    checkedAt: Date.now()
  };
}

function checkServiceUpdate() {
  if (global.axotubeServiceUpdater && typeof global.axotubeServiceUpdater.check === "function") {
    try {
      return Promise.resolve(global.axotubeServiceUpdater.check()).catch(serviceErrorStatus);
    } catch (err) {
      return Promise.resolve(serviceErrorStatus(err));
    }
  }
  return Promise.resolve(null);
}

function withServiceStatus(bundleStatus, serviceStatus) {
  var out = {};
  if (bundleStatus && typeof bundleStatus === "object") {
    var keys = Object.keys(bundleStatus);
    for (var i = 0; i < keys.length; i++) {
      out[keys[i]] = bundleStatus[keys[i]];
    }
  }
  out.service = serviceStatus;
  return out;
}

function mountUpdateRoutes(app, deps) {
  var bundleUpdater = deps.bundleUpdater;
  var diagnostics = deps.diagnostics;
  var onBundlesChanged = typeof deps.onBundlesChanged === "function" ? deps.onBundlesChanged : function () {};

  app.get("/axotube/update/status", function (req, res) {
    res.json(bundleUpdater.status());
  });

  app.get("/axotube/bundle/status", function (req, res) {
    res.json(bundleUpdater.status());
  });

  app.get("/axotube/update", function (req, res) {
    res.json(withServiceStatus(bundleUpdater.status(), getServiceUpdateStatus()));
  });

  app.post("/axotube/update/apply", function (req, res) {
    Promise.all([
      Promise.resolve().then(function () { return bundleUpdater.apply(); }).catch(function () { return null; }),
      checkServiceUpdate()
    ]).then(function (results) {
      onBundlesChanged();
      var status = bundleUpdater.status();
      var serviceStatus = results[1] || getServiceUpdateStatus();
      diagnostics.setBundle(status);
      if (serviceStatus) diagnostics.setServiceUpdate(serviceStatus);
      diagnostics.record(
        status.error ? "error" : "info",
        "update apply: " + (status.error || "bundle " + status.current)
      );
      res.json(withServiceStatus(status, serviceStatus));
    }).catch(function (err) {
      var msg = String((err && err.message) || err);
      diagnostics.record("error", "update apply: " + msg);
      res.status(500).json(
        withServiceStatus({ current: null, latest: null, available: false, error: msg }, getServiceUpdateStatus())
      );
    });
  });

  // Runs a fresh CDN check. GET /axotube/update only reports the last cached result,
  // so "Check for updates" needs this to learn about a release published since boot.
  app.post("/axotube/update/check", function (req, res) {
    Promise.all([
      Promise.resolve().then(function () { return bundleUpdater.check(); }).catch(function () { return null; }),
      checkServiceUpdate()
    ]).then(function (results) {
      onBundlesChanged();
      var status = bundleUpdater.status();
      var serviceStatus = results[1] || getServiceUpdateStatus();
      diagnostics.setBundle(status);
      if (serviceStatus) diagnostics.setServiceUpdate(serviceStatus);
      diagnostics.record(
        status.error ? "error" : "info",
        "update check: " + (status.error || (status.available ? "bundle " + status.latest + " available" : "up to date"))
      );
      res.json(withServiceStatus(status, serviceStatus));
    }).catch(function (err) {
      var msg = String((err && err.message) || err);
      diagnostics.record("error", "update check: " + msg);
      res.status(500).json(
        withServiceStatus({ current: null, latest: null, available: false, error: msg }, getServiceUpdateStatus())
      );
    });
  });
}

module.exports = {
  getServiceUpdateStatus: getServiceUpdateStatus,
  serviceErrorStatus: serviceErrorStatus,
  checkServiceUpdate: checkServiceUpdate,
  withServiceStatus: withServiceStatus,
  mountUpdateRoutes: mountUpdateRoutes
};
