"use strict";

var fs = require("fs");
var path = require("path");
var os = require("os");
var configPolicy = require("../../shared/configPolicy.js");
var validateConfigValue = configPolicy.validateConfigValue;
var authModule = require("./auth.js");

function isSafeInt(val) {
  return typeof val === "number" && isFinite(val) && Math.floor(val) === val && Math.abs(val) <= 9007199254740991;
}

function sanitizeConfig(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  var out = {};
  var keys = Object.keys(value);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (!validateConfigValue(key, value[key])) return null;
    out[key] = value[key];
  }
  return out;
}

function migrateStoredConfig(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  var out = {};
  var keys = Object.keys(value);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var candidate = value[key];
    if (key === "launchToOnStartup" && candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      try {
        candidate = JSON.stringify(candidate);
      } catch (err) {
        continue;
      }
    }
    if (!validateConfigValue(key, candidate)) continue;
    out[key] = candidate;
  }
  return out;
}

function configEquals(a, b) {
  var keysA = Object.keys(a).sort();
  var keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) return false;
  for (var i = 0; i < keysA.length; i++) {
    var key = keysA[i];
    if (key !== keysB[i]) return false;
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) return false;
  }
  return true;
}

function createConfigStore(options) {
  var opts = options || {};
  var fsImpl = opts.fs || fs;
  var storeDir = opts.storeDir || os.tmpdir();
  var storePath = path.join(storeDir, "axotube-config-store.json");
  var storeTmpPath = storePath + ".tmp";
  var generateToken = typeof opts.newToken === "function" ? opts.newToken : authModule.newToken;

  function carryOverLegacyStore() {
    var legacy = path.join(os.tmpdir(), "axotube-config-store.json");
    if (storeDir === os.tmpdir() || legacy === storePath) return;
    try {
      if (fsImpl.existsSync(storePath) || !fsImpl.existsSync(legacy)) return;
      var body = fsImpl.readFileSync(legacy, "utf8");
      JSON.parse(body); // only a real store is copied
      fsImpl.writeFileSync(storeTmpPath, body, {
        encoding: "utf8",
        mode: 384
      });
      fsImpl.renameSync(storeTmpPath, storePath);
    } catch (err) {
      // Nothing to carry over, or the copy failed: start from defaults.
    }
  }

  function loadStore() {
    try {
      var parsed = JSON.parse(fsImpl.readFileSync(storePath, "utf8"));
      if (parsed && typeof parsed === "object") {
        return {
          config: migrateStoredConfig(parsed.config),
          revision: isSafeInt(parsed.revision) && parsed.revision >= 0 ? parsed.revision : 0,
          authToken: typeof parsed.authToken === "string" && parsed.authToken.length >= 32
            ? parsed.authToken
            : generateToken()
        };
      }
    } catch (err) {
      // Fall through to defaults.
    }
    return {
      config: {},
      revision: 0,
      authToken: generateToken()
    };
  }

  carryOverLegacyStore();
  var initial = loadStore();
  var storedConfig = initial.config;
  var configRevision = initial.revision;
  var authToken = initial.authToken;

  function saveStore(config, revision) {
    var targetConfig = config !== undefined ? config : storedConfig;
    var targetRevision = revision !== undefined ? revision : configRevision;
    try {
      var body = JSON.stringify({
        config: targetConfig,
        revision: targetRevision,
        authToken: authToken
      });
      fsImpl.writeFileSync(storeTmpPath, body, {
        encoding: "utf8",
        mode: 384
      });
      fsImpl.renameSync(storeTmpPath, storePath);
      return true;
    } catch (err) {
      try {
        if (fsImpl.existsSync(storeTmpPath)) fsImpl.unlinkSync(storeTmpPath);
      } catch (e) {}
      console.warn("Failed to persist config store:", err.message);
      return false;
    }
  }

  var storePersisted = saveStore();

  function commitConfig(clean) {
    var changed = !configEquals(storedConfig, clean);
    if (!changed && storePersisted) {
      return { ok: true, changed: false };
    }
    var revision = changed ? configRevision + 1 : configRevision;
    if (!isSafeInt(revision) || !saveStore(clean, revision)) {
      return { ok: false };
    }
    storedConfig = clean;
    configRevision = revision;
    storePersisted = true;
    return { ok: true, changed: changed };
  }

  return {
    storePath: storePath,
    getConfig: function () { return storedConfig; },
    getRevision: function () { return configRevision; },
    getAuthToken: function () { return authToken; },
    commitConfig: commitConfig,
    saveStore: saveStore
  };
}

function mountConfigRoutes(app, configStore) {
  function handleGetConfig(req, res) {
    res.json({
      revision: configStore.getRevision(),
      config: configStore.getConfig()
    });
  }

  function handlePostConfig(req, res) {
    // Revision-aware phone clients supply an envelope. Legacy clients may still
    // send a plain config object and retain their previous last-write behavior.
    var envelope = req.body && Object.prototype.hasOwnProperty.call(req.body, "config");
    var clean = sanitizeConfig(envelope ? req.body.config : req.body);
    if (!clean) {
      res.status(400).json({
        ok: false,
        error: "Invalid config payload"
      });
      return;
    }
    if (envelope && (!isSafeInt(req.body.revision) || req.body.revision < 0)) {
      res.status(400).json({
        ok: false,
        error: "Invalid config revision"
      });
      return;
    }
    if (envelope && req.body.revision !== configStore.getRevision()) {
      res.status(409).json({
        ok: false,
        error: "Settings changed on TV; reload before saving",
        revision: configStore.getRevision()
      });
      return;
    }
    var result = configStore.commitConfig(clean);
    if (!result.ok) {
      res.status(503).json({
        ok: false,
        error: "Unable to save settings"
      });
      return;
    }
    res.json({
      ok: true,
      applied: true,
      changed: result.changed,
      revision: configStore.getRevision()
    });
  }

  app.get("/api/config", handleGetConfig);
  app.get("/axotube/config", handleGetConfig);
  app.post("/api/config", handlePostConfig);
  app.post("/axotube/config", handlePostConfig);

  app.post("/api/config/push", function (req, res) {
    var body = req.body;
    var rev = body && isSafeInt(body.revision) ? body.revision : -1;
    var clean = body ? sanitizeConfig(body.config) : null;
    if (!clean) {
      res.status(400).json({
        ok: false,
        error: "Invalid config push"
      });
      return;
    }
    if (rev !== configStore.getRevision()) {
      res.status(409).json({
        ok: false,
        applied: false,
        error: "Stale config revision",
        revision: configStore.getRevision()
      });
      return;
    }
    var result = configStore.commitConfig(clean);
    if (!result.ok) {
      res.status(503).json({
        ok: false,
        applied: false,
        error: "Unable to save settings"
      });
      return;
    }
    res.json({
      ok: true,
      applied: true,
      changed: result.changed,
      revision: configStore.getRevision()
    });
  });

  return {
    handleGetConfig: handleGetConfig,
    handlePostConfig: handlePostConfig
  };
}

module.exports = {
  sanitizeConfig: sanitizeConfig,
  migrateStoredConfig: migrateStoredConfig,
  configEquals: configEquals,
  createConfigStore: createConfigStore,
  mountConfigRoutes: mountConfigRoutes
};
