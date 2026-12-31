"use strict";

require("./node4-compat.js");

var certGuard = null;
try { certGuard = require("./shared/certGuard.cjs"); } catch (e) {}
var dialServerLib = null;
var dialServerInstance = null;
var fcastReceiverLib = null;
var fcastReceiverInstance = null;
// Opt-in syslog (service/syslog.js): only required once "syslogEnabled" is on.
var syslogLib = null;
var syslogInstance = null;
var fcastReceiverConfig = null;
var httpRouter = require("./httpRouter.js");
var fs = require("fs");
var os = require("os");
var crypto = require("crypto");
var pkg = require("../package.json");

var cachedWebConfigPage = null;
function getWebConfigPage() {
  if (cachedWebConfigPage === null) {
    cachedWebConfigPage = require("./webConfigPage.js").webConfigPage;
  }
  return cachedWebConfigPage;
}
var launchSettings = require("./launchSettings.js");
var diagnostics = require("./diagnostics.js");
var authRoutes = require("./routes/auth.js");
var configRoutes = require("./routes/config.js");
var diagnosticsRoutes = require("./routes/diagnostics.js");
var previewRoutes = require("./routes/preview.js");
var qrRoutes = require("./routes/qr.js");
var commandRoutes = require("./routes/commands.js");
var devAccess = require("./devAccess.js");
var commandStore = commandRoutes.createCommandStore({ maxQueue: 50 });
var normalizeCommand = commandRoutes.normalizeCommand;

var SERVICE_VERSION = (function () {
  if (typeof global.axotubeServiceVersion === "string" && global.axotubeServiceVersion) {
    return global.axotubeServiceVersion;
  }
  if (pkg && typeof pkg.version === "string" && pkg.version) {
    return pkg.version;
  }
  return "unknown";
})();
diagnostics.setServiceVersion(SERVICE_VERSION);

var PORT = 8090;
var MAX_DIAL_BODY_BYTES = 64 * 1024;

// The Tizen APIs exist only on a Tizen TV. Elsewhere (plain node on a PC, or an
// Android host) these helpers return their fallback quietly instead of warning.
function hasTizen() {
  return typeof tizen !== "undefined";
}

function tizenGetCapability(capability) {
  if (!hasTizen()) return "";
  try {
    return tizen.systeminfo.getCapability(capability);
  } catch (err) {
    console.warn("tizen.systeminfo.getCapability failed:", err.message);
    return "";
  }
}

function tizenGetPackageId() {
  if (!hasTizen()) return null;
  try {
    return tizen.application.getAppInfo().packageId;
  } catch (err) {
    console.warn("tizen.application.getAppInfo failed:", err.message);
    return null;
  }
}

function tizenLaunchAppControl(appControl, appId) {
  if (!hasTizen()) return false;
  try {
    tizen.application.launchAppControl(appControl, appId);
    return true;
  } catch (err) {
    console.warn("tizen.application.launchAppControl failed:", err.message);
    return false;
  }
}

function buildYouTubeAppControl(launchData) {
  if (!hasTizen()) return null;
  try {
    return new tizen.ApplicationControl(
      "http://tizen.org/appcontrol/operation/view",
      null,
      null,
      null,
      [
        new tizen.ApplicationControlData("module", [
          JSON.stringify({
            moduleName: "axotube",
            moduleType: "npm",
            args: launchData
          })
        ])
      ]
    );
  } catch (err) {
    console.warn("Could not build Tizen app control:", err.message);
    return null;
  }
}

function resolveStoreDir(opts) {
  var o = opts || {};
  var g = o.globalObj || global;
  var dir = o.dirname || __dirname;
  var fsMod = o.fs || fs;
  var osMod = o.os || os;
  var writeFlag = ((fsMod["constants"] && typeof fsMod["constants"].W_OK === "number") ? fsMod["constants"].W_OK : fsMod.W_OK); // fs.constants is missing on Node 4
  var shared = g.axotubeDataDir;
  if (shared) {
    try {
      fsMod.accessSync(shared, writeFlag);
      return shared;
    } catch (err) {
      // Fall through to dirname and os.tmpdir().
    }
  }
  try {
    fsMod.accessSync(dir, writeFlag);
    return dir;
  } catch (err) {
    return osMod.tmpdir();
  }
}

var STORE_DIR = resolveStoreDir();
var configStore = configRoutes.createConfigStore({
  storeDir: STORE_DIR,
  newToken: authRoutes.newToken,
  fs: fs
});
if (configStore && typeof configStore.commitConfig === "function") {
  var baseCommitConfig = configStore.commitConfig;
  configStore.commitConfig = function (nextConfig) {
    fillSyslogName(nextConfig);
    var result = baseCommitConfig(nextConfig);
    if (result && result.ok && result.changed && !serviceStopped) {
      syncSyslog();
      syncFcastReceiver();
    }
    return result;
  };
}
var previewStore = previewRoutes.createPreviewStore(STORE_DIR);

// Two TVs are easier to tell apart by Tizen version than by address.
function defaultSyslogName() {
  var match = /\d+(\.\d+)?/.exec(String(tizenGetCapability("http://tizen.org/feature/platform.version") || ""));
  return match ? "AxoTube-Tizen-" + match[0] : "AxoTube";
}

// Stored rather than only used, so the settings show the name and it can be edited.
function fillSyslogName(cfg) {
  if (cfg && cfg.syslogEnabled === true && !String(cfg.syslogName || "").trim()) cfg.syslogName = defaultSyslogName();
}

function syncSyslog() {
  var cfg = configStore && typeof configStore.getConfig === "function" ? configStore.getConfig() : {};
  if (!cfg || cfg.syslogEnabled !== true) {
    if (syslogInstance) {
      syslogInstance.stop();
      syslogInstance = null;
    }
    return false;
  }
  try {
    if (!syslogLib) syslogLib = require("./syslog.js");
    if (!syslogInstance) {
      syslogInstance = syslogLib.createSyslog({
        getHostname: function () {
          return configStore.getConfig().syslogName || defaultSyslogName();
        }
      });
    }
    var ok = syslogInstance.configure(cfg);
    if (!ok) {
      syslogInstance = null;
    }
    return ok;
  } catch (err) {
    console.warn("[AxoTube:service] syslog start failed:", err && err.message ? err.message : err);
    syslogInstance = null;
    return false;
  }
}
// Started at once, not with the deferred boot, so the boot lines reach syslog too.
syncSyslog();
// Syslog was on before the name setting existed: store the default name now. The
// unwrapped commit, because the wrapped one would also start the FCast receiver.
if (syslogInstance && !configStore.getConfig().syslogName) {
  var namedConfig = Object.assign({}, configStore.getConfig());
  fillSyslogName(namedConfig);
  baseCommitConfig(namedConfig);
}

var app = httpRouter();
app.use(httpRouter.cors({
  origin: "*",
  methods: "GET,HEAD,PUT,PATCH,POST,DELETE",
  credentials: false,
  optionsSuccessStatus: 204
}));

// Cast presence & DIAL/SSDP server (zero-dependency shared engine).
function launchYouTubeApp(launchData) {
  var tbPackageId = tizenGetPackageId();
  var targetAppId = tbPackageId
    ? (tbPackageId + "." + (global.isAxoTubeStandalone ? "AxoTubeStandalone" : "TizenBrewStandalone"))
    : null;

  if (global.isAxoTubeStandalone) {
    var parsed = parseLaunchData(launchData);
    var videoId = String((parsed && (parsed.v || parsed.videoId)) || "").trim();
    var playlistId = String((parsed && (parsed.list || parsed.playlistId)) || "").trim();
    var pairingCode = String((parsed && parsed.pairingCode) || "").trim();
    var startRaw = parsed && (parsed.start_time !== undefined ? parsed.start_time : parsed.t);
    var indexRaw = parsed && parsed.index;

    if (videoId || playlistId || pairingCode) {
      var playCmd = { action: "play" };
      if (videoId) playCmd.videoId = videoId;
      if (playlistId) playCmd.playlistId = playlistId;
      if (pairingCode) playCmd.pairingCode = pairingCode;
      if (startRaw !== undefined && startRaw !== null && String(startRaw).trim()) {
        playCmd.startTimeSeconds = String(startRaw).trim();
        playCmd.start_time = String(startRaw).trim();
      }
      if (indexRaw !== undefined && indexRaw !== null && String(indexRaw).trim()) {
        playCmd.index = String(indexRaw).trim();
      }
      commandStore.enqueue(playCmd);
      // Wake/foreground the standalone WGT via Tizen AppControl only for real cast launches.
      if (targetAppId) {
        var standaloneControl = buildYouTubeAppControl(launchData);
        if (standaloneControl) {
          tizenLaunchAppControl(standaloneControl, targetAppId);
        }
      }
    }
    return;
  }
  if (!targetAppId) return;
  var control = buildYouTubeAppControl(launchData);
  if (!control) return;
  tizenLaunchAppControl(control, targetAppId);
}

function randomUuidV4() {
  var b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  var h = b.toString("hex");
  return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
}

function sha1Uuid(name, namespace) {
  var ns = Buffer.from(namespace.replace(/-/g, ""), "hex");
  var hash = crypto.createHash("sha1").update(ns).update(Buffer.from(String(name), "utf8")).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  var h = hash.toString("hex", 0, 16);
  return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
}

var deviceUuid = (function () {
  if (typeof tizen === "undefined" || !tizen || !tizen.systeminfo) return randomUuidV4();
  try {
    var tizenid = tizen.systeminfo.getCapability("http://tizen.org/system/tizenid");
    if (tizenid) return sha1Uuid(tizenid, "4bcbc514-bdd6-4163-8215-316526fd1d9b");
  } catch (err) {
    console.warn("Could not read tizenid for stable uuid:", err.message);
  }
  return randomUuidV4();
})();

var modelName = tizenGetCapability("http://tizen.org/system/model_name");

function getDialServerLib() {
  if (!dialServerLib) {
    dialServerLib = require("./dialServer.js");
  }
  return dialServerLib;
}

function getDialServer() {
  if (!dialServerInstance) {
    dialServerInstance = getDialServerLib().createDialServer({
      friendlyName: modelName ? "axotube (" + modelName + ")" : "axotube",
      manufacturer: "Reis Can",
      modelName: "AxoTube",
      uuid: deviceUuid,
      getHttpPort: function () { return PORT; },
      onLaunch: function (rawBody, parsedData, callback) {
        console.log("Got request to launch YouTube with launch data: " + rawBody);
        // dialServer sanitizes parsedData through ALLOWED_LAUNCH_PARAM_PATTERNS, which strips yumi.
        // Inspect rawBody directly so YouTube's self-registration POST never relaunches the app.
        var rawParsed = parseLaunchData(rawBody);
        if ((rawParsed && typeof rawParsed.yumi !== "undefined") || (parsedData && typeof parsedData.yumi !== "undefined")) {
          if (dialServerInstance && typeof dialServerInstance.setAppState === "function") {
            dialServerInstance.setAppState("running");
          }
          if (typeof callback === "function") callback("");
          return;
        }
        launchYouTubeApp(rawBody);
      },
      onEvent: function (level, message) {
        if (level === "warn" || level === "error") console.warn("[AxoTube:dial] " + message);
        else console.log("[AxoTube:dial] " + message);
      }
    });
  }
  return dialServerInstance;
}

function parseLaunchData(launchData) {
  return getDialServerLib().parseFormBody(launchData);
}

var applyCorsHeaders = require("./shared/httpUtils.cjs").applyCorsHeaders;

var dialHelpers = {
  setCorsHeaders: function (req, res) {
    applyCorsHeaders(res, { origin: "*" });
  },
  sendXml: function (req, res, status, xml, extraHeaders) {
    applyCorsHeaders(res, { origin: "*" });
    var headers = { "Content-Type": "application/xml; charset=utf-8" };
    if (extraHeaders) {
      var keys = Object.keys(extraHeaders);
      for (var i = 0; i < keys.length; i++) headers[keys[i]] = extraHeaders[keys[i]];
    }
    res.writeHead(status, headers);
    res.end(xml);
  },
  sendJson: function (req, res, status, obj) {
    res.status(status).json(obj);
  },
  readRawBody: function (req, callback) {
    var chunks = [];
    var size = 0;
    var done = false;
    req.on("data", function (chunk) {
      if (done) return;
      size += chunk.length;
      if (size > MAX_DIAL_BODY_BYTES) {
        done = true;
        req.resume();
        var err = new Error("Payload too large");
        err.status = 413;
        callback(err, "");
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", function () {
      if (done) return;
      done = true;
      callback(null, Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", function () {
      if (done) return;
      done = true;
      var err = new Error("Bad request");
      err.status = 400;
      callback(err, "");
    });
  }
};

// Mount DIAL HTTP endpoints before JSON body parser so form-encoded DIAL POSTs read raw bodies cleanly.
function isDialPath(p) {
  var pathStr = String(p || "/");
  return (
    pathStr === "/ssdp/device-desc.xml" ||
    pathStr.indexOf("/dial/") === 0 ||
    pathStr === "/dial" ||
    pathStr.indexOf("/apps/") === 0
  );
}

app.use(function (req, res, next) {
  var pathStr = req.path || "/";
  if (!isDialPath(pathStr)) return next();
  var handled = getDialServer().handleHttpRequest(
    String(req.method || "GET").toUpperCase(),
    pathStr,
    req,
    res,
    dialHelpers
  );
  if (!handled) next();
});

var jsonBody = httpRouter.json({ limit: "64kb" });
var devAccessResultBody = httpRouter.json({ limit: "1mb" });
app.use(function (req, res, next) {
  (devAccess.isResultRequest(req) ? devAccessResultBody : jsonBody)(req, res, next);
});

// Browsers request this automatically; answer it so the console stays clean.
app.get("/favicon.ico", function (req, res) {
  res.status(204).end();
});

app.get("/", function (req, res) {
  res.type("html").send(getWebConfigPage());
});

var auth = authRoutes.mountAuthRoutes(app, {
  port: PORT,
  getAuthToken: configStore.getAuthToken
});

// Launch mode: "auto" (default), "proxy", or "debugger".
app.get("/api/launch", function (req, res) {
  var s = launchSettings.read();
  res.json({
    mode: s.mode,
    debugger: s.mode === "debugger",
    autoFallback: s.autoFallback || null,
  });
});

app.post("/api/launch", function (req, res) {
  var body = req.body || {};
  var mode;
  if (body.mode !== undefined) {
    if (body.mode !== "auto" && body.mode !== "proxy" && body.mode !== "debugger") {
      res.status(400).json({ ok: false, error: "mode must be auto, proxy, or debugger" });
      return;
    }
    mode = body.mode;
  } else if (body.debugger !== undefined) {
    if (typeof body.debugger !== "boolean") {
      res.status(400).json({ ok: false, error: "debugger must be true or false" });
      return;
    }
    mode = body.debugger ? "debugger" : "proxy";
  } else {
    res.status(400).json({ ok: false, error: "mode or debugger is required" });
    return;
  }
  if (!launchSettings.setMode(mode)) {
    res.status(500).json({ ok: false, error: "could not save the launch mode" });
    return;
  }
  var updated = launchSettings.read();
  res.json({
    ok: true,
    mode: updated.mode,
    debugger: updated.mode === "debugger",
    autoFallback: updated.autoFallback || null,
  });
});

diagnosticsRoutes.mountControlDiagnosticsRoutes(app, { diagnostics: diagnostics, storeDir: STORE_DIR });
configRoutes.mountConfigRoutes(app, configStore);
previewRoutes.mountPreviewRoutes(app, previewStore, auth.requireApiAuth);
qrRoutes.mountQrRoutes(app);
devAccess.shared.mount(app, configStore.getAuthToken, auth.pairingCode);

// Service-side messages for the page's toast. They share the phone command queue,
// but only this code can add them: normalizeCommand() never accepts "toast".
function queueToast(text) {
  commandStore.enqueueToast(text);
}

app.post("/api/command", function (req, res) {
  var command = normalizeCommand(req.body);
  if (!command) {
    res.status(400).json({ ok: false, error: "Unsupported command" });
    return;
  }
  var queued = commandStore.enqueue(command);
  if (!queued) {
    res.status(429).json({ ok: false, error: "Command queue full" });
    return;
  }
  res.json({
    ok: true,
    id: queued.id,
    command: queued.command
  });
});

app.get("/api/command", function (req, res) {
  var queued = commandStore.peek();
  var answer = queued ? { id: queued.id, command: queued.command } : { id: null, command: null };
  var access = devAccess.shared.status();
  if (access.state !== "off") answer.devAccess = access;
  if (commandStore.channelsWanted()) answer.wantsChannels = true;
  if (commandStore.sidebarWanted()) answer.wantsSidebar = true;
  if (commandStore.sleepTimerWanted()) answer.wantsSleepTimer = true;
  res.json(answer);
});

app.post("/api/command/ack", function (req, res) {
  var result = commandStore.ack(req.body && req.body.id);
  if (!result.ok) {
    res.status(result.status).json({ ok: false, error: result.error });
    return;
  }
  res.json({ ok: true });
});

// The subscribed channels for the phone page. Asking also makes the YouTube page send a new list.
app.get("/api/subscription-channels", function (req, res) {
  res.json(commandStore.requestChannels());
});

app.post("/api/subscription-channels", function (req, res) {
  if (!commandStore.setChannels(req.body && req.body.channels)) {
    res.status(400).json({ ok: false, error: "channels must be a list" });
    return;
  }
  res.json({ ok: true });
});

// The same for the entries of the sidebar, as "<key>|<title>".
app.get("/api/sidebar-entries", function (req, res) {
  res.json(commandStore.requestSidebar());
});

app.post("/api/sidebar-entries", function (req, res) {
  if (!commandStore.setSidebar(req.body && req.body.entries)) {
    res.status(400).json({ ok: false, error: "entries must be a list" });
    return;
  }
  res.json({ ok: true });
});

// The sleep timer running in the YouTube page. It is set with the command "sleepTimer".
app.get("/api/sleep-timer", function (req, res) {
  res.json(commandStore.requestSleepTimer());
});

app.post("/api/sleep-timer", function (req, res) {
  if (!commandStore.setSleepTimer(req.body)) {
    res.status(400).json({ ok: false, error: "Invalid sleep timer" });
    return;
  }
  res.json({ ok: true });
});

app.post("/api/nowplaying", function (req, res) {
  // {} means nothing is playing.
  commandStore.setNowPlaying(req.body);
  res.json({ ok: true });
});

app.get("/api/nowplaying", function (req, res) {
  res.json({ nowPlaying: commandStore.getNowPlaying() });
});

app.get("/api/now-playing", function (req, res) {
  res.json({ nowPlaying: commandStore.getNowPlaying() });
});

var serviceStopped = false;
var deferredBootCompleted = false;
var appContextTimer = null;
var wakeTimer = null;
var DEFERRED_BOOT_DELAY_MS = (
  typeof process !== "undefined" &&
  process.env &&
  process.env.AXOTUBE_DEFERRED_BOOT_MS !== undefined &&
  Number(process.env.AXOTUBE_DEFERRED_BOOT_MS) >= 0
) ? Number(process.env.AXOTUBE_DEFERRED_BOOT_MS) : 150;

function startBackgroundWatchers() {
  if (serviceStopped) return;
  if (appContextTimer === null) {
    appContextTimer = setInterval(function () {
      if (serviceStopped) return;
      if (typeof tizen === "undefined") return;
      try {
        tizen.application.getAppsContext(function (appsContext) {
          if (!Array.isArray(appsContext)) return;
          var tbPackageId = tizenGetPackageId();
          if (!tbPackageId) return;
          var targetId = tbPackageId + "." + (global.isAxoTubeStandalone ? "AxoTubeStandalone" : "TizenBrewStandalone");
          var running = null;
          for (var i = 0; i < appsContext.length; i++) {
            if (appsContext[i] && appsContext[i].appId === targetId) {
              running = appsContext[i];
              break;
            }
          }
          if (dialServerInstance && typeof dialServerInstance.getYouTubeApp === "function") {
            var ytApp = dialServerInstance.getYouTubeApp();
            if (ytApp) {
              if (running) {
                if (ytApp.state === "stopped") {
                  ytApp.state = "running";
                  ytApp.pid = "run";
                }
              } else {
                ytApp.state = "stopped";
                ytApp.pid = null;
                ytApp.additionalData = {};
              }
            }
          }
        });
      } catch (err) {
        console.warn("App context check failed:", err.message);
      }
    }, 5000);
    if (appContextTimer && typeof appContextTimer.unref === "function") appContextTimer.unref();
  }
  if (wakeTimer === null) {
    lastWakeTick = Date.now();
    wakeTimer = setInterval(function () {
      if (serviceStopped) return;
      var now = Date.now();
      var gap = now - lastWakeTick;
      lastWakeTick = now;
      if (gap > WAKE_GAP_MS) {
        // Standby stops the two-hour clock of developer access.
        devAccess.shared.turnOff("the TV was in standby");
        restartCastDiscovery("wake");
      }
    }, WAKE_TICK_MS);
    if (wakeTimer && typeof wakeTimer.unref === "function") wakeTimer.unref();
  }
}

var CAST_RESTART_MIN_INTERVAL_MS = 15000;
var CAST_RESTART_GAP_MS = 2000;
var WAKE_TICK_MS = 10000;
var WAKE_GAP_MS = 30000;
var dialStarted = false;
var castRestartTimer = null;
var bootInitTimer = null;
var lastCastRestartAt = 0;
var lastCastAnnounceAt = 0;

function restartCastDiscovery(reason) {
  if (!dialStarted) return { restarted: false, reason: "discovery-not-running" };
  if (castRestartTimer) return { restarted: false, reason: "in-progress" };
  var dialServer = getDialServer();
  if (reason === "focus" && typeof dialServer.isSsdpBound === "function" && dialServer.isSsdpBound()) {
    if (Date.now() - lastCastAnnounceAt < CAST_RESTART_MIN_INTERVAL_MS) {
      return { restarted: false, reason: "already-healthy" };
    }
    lastCastAnnounceAt = Date.now();
    if (typeof dialServer.announceAlive === "function") {
      try {
        dialServer.announceAlive();
      } catch (err) {}
    }
    return { restarted: false, reason: "already-healthy" };
  }
  if (Date.now() - lastCastRestartAt < CAST_RESTART_MIN_INTERVAL_MS) {
    return { restarted: false, reason: "too-soon" };
  }
  lastCastRestartAt = Date.now();
  console.log("[AxoTube:service] restarting cast discovery (" + reason + ")");
  try {
    if (dialServerInstance) dialServerInstance.stopSsdp();
  } catch (err) {
    console.warn("[AxoTube:service] cast discovery stop failed:", err.message);
  }
  castRestartTimer = setTimeout(function () {
    castRestartTimer = null;
    try {
      getDialServer().startSsdp();
    } catch (err) {
      console.warn("[AxoTube:service] cast discovery start failed:", err.message);
    }
  }, CAST_RESTART_GAP_MS);
  return { restarted: true, reason: "restarting" };
}

// Page log lines for syslog (mods/features/syslogRelay.js). Loopback only: the
// page runs on the TV. Without syslog on, the lines are dropped.
var MAX_PAGE_LOG_LINES = 50;
var PAGE_LOG_LEVELS = ["log", "info", "warn", "error", "debug"];
app.post("/api/log", function (req, res) {
  if (!authRoutes.isLoopback(req)) {
    res.status(403).json({ ok: false, error: "Loopback only" });
    return;
  }
  var lines = req.body && Array.isArray(req.body.lines) ? req.body.lines : [];
  if (!syslogInstance) {
    res.json({ ok: true, enabled: false, accepted: 0 });
    return;
  }
  var accepted = 0;
  for (var i = 0; i < lines.length && i < MAX_PAGE_LOG_LINES; i++) {
    var line = lines[i];
    if (!line || typeof line.message !== "string") continue;
    var level = PAGE_LOG_LEVELS.indexOf(line.level) !== -1 ? line.level : "info";
    if (syslogInstance.send({ level: level, source: "page", message: line.message })) accepted += 1;
  }
  res.json({ ok: true, enabled: true, accepted: accepted });
});

var CAST_RESTART_REASONS = ["wake", "focus", "manual"];
app.post("/api/cast/restart", function (req, res) {
  if (!authRoutes.isLoopback(req)) {
    res.status(403).json({ ok: false, error: "Loopback only" });
    return;
  }
  var requested = req.body && String(req.body.reason || "");
  var reason = CAST_RESTART_REASONS.indexOf(requested) !== -1 ? requested : "manual";
  var result = restartCastDiscovery(reason);
  res.json({
    ok: true,
    restarted: result.restarted,
    reason: result.reason
  });
});

app.use(function (err, req, res, next) {
  res.status(err.status || 400).json({
    ok: false,
    error: err.message || "Bad request"
  });
});

var lastWakeTick = Date.now();

var dialListener = app.listen(PORT, function () {
  var runDeferredBoot = function () {
    if (serviceStopped) return;
    if (certGuard && typeof certGuard.isClockValid === "function" && !certGuard.isClockValid()) {
      diagnostics.record("warn", "system clock appears invalid (pre-2024): " + certGuard.getClockDiagnostics().iso);
    }
    startBackgroundWatchers();
    dialStarted = true;
    try {
      getDialServer().startSsdp();
    } catch (err) {
      console.warn("[AxoTube:service] deferred SSDP start failed:", err && err.message ? err.message : err);
    }
    syncFcastReceiver();
    deferredBootCompleted = true;
  };
  if (typeof setTimeout === "function") {
    bootInitTimer = setTimeout(function () { bootInitTimer = null; runDeferredBoot(); }, DEFERRED_BOOT_DELAY_MS);
    if (bootInitTimer && typeof bootInitTimer.unref === "function") bootInitTimer.unref();
  } else {
    runDeferredBoot();
  }
});

dialListener.on("error", function (err) {
  console.error("[AxoTube:service] could not listen on port " + PORT + ": " + err.code);
  diagnostics.record(
    "error",
    "control port " + PORT + " is not available (" + err.code + "); phone pairing and DIAL casting are off"
  );
  if (typeof global.axotubeOnListenError === "function") {
    try {
      global.axotubeOnListenError(err);
    } catch (e) {}
  }
});

if (global.isAxoTubeStandalone) {
  global.axotubeNotify = queueToast;
  queueToast("AxoTube service is running");
}

function parseQueryParam(queryStr, key) {
  if (!queryStr) return "";
  var pairs = queryStr.split("&");
  for (var i = 0; i < pairs.length; i++) {
    var part = pairs[i];
    if (!part) continue;
    var eq = part.indexOf("=");
    var k = eq === -1 ? part : part.slice(0, eq);
    if (k === key) {
      var rawVal = eq === -1 ? "" : part.slice(eq + 1);
      try {
        return decodeURIComponent(rawVal.replace(/\+/g, " ")).trim();
      } catch (e) {
        return rawVal.trim();
      }
    }
  }
  return "";
}

function extractYouTubeTarget(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  var trimmed = rawUrl.trim();
  if (!trimmed) return null;
  var m = /^https?:\/\/([^\/?#]+)([^?#]*)(?:\?([^#]*))?/i.exec(trimmed);
  if (!m) return null;

  var hostPort = m[1].toLowerCase();
  var host = hostPort.split(":")[0];
  if (!host) return null;

  var pathname = m[2] || "/";
  var queryStr = m[3] || "";
  var videoId = "";
  var playlistId = parseQueryParam(queryStr, "list");

  if (host === "youtu.be" || host === "www.youtu.be") {
    var shortSegs = pathname.replace(/^\/+/, "").split("/");
    if (shortSegs[0]) videoId = shortSegs[0].trim();
  } else if (
    host === "youtube.com" ||
    host === "www.youtube.com" ||
    host === "m.youtube.com" ||
    host === "music.youtube.com" ||
    host === "youtube-nocookie.com" ||
    host === "www.youtube-nocookie.com"
  ) {
    if (pathname === "/watch" || pathname === "/watch/") {
      videoId = parseQueryParam(queryStr, "v");
    } else if (pathname.indexOf("/shorts/") === 0) {
      videoId = pathname.slice(8).split("/")[0].trim();
    } else if (pathname.indexOf("/live/") === 0) {
      videoId = pathname.slice(6).split("/")[0].trim();
    } else if (pathname.indexOf("/embed/") === 0) {
      videoId = pathname.slice(7).split("/")[0].trim();
    }
  } else {
    return null;
  }

  if (!videoId || !/^[A-Za-z0-9_-]{1,32}$/.test(videoId)) return null;
  return {
    videoId: videoId,
    playlistId: playlistId || undefined
  };
}

function normalizeFcastCommand(evt) {
  if (!evt || typeof evt !== "object") return null;
  var type = evt.type;
  var payload = evt.payload && typeof evt.payload === "object" ? evt.payload : {};

  if (type === "version" || type === "initial" || type === "playbackError") {
    return null;
  }

  if (type === "play") {
    var rawUrl = typeof payload.url === "string" ? payload.url.trim() : "";
    if (!rawUrl) return null;
    var timeVal = typeof payload.time === "number" && isFinite(payload.time) && payload.time >= 0 ? payload.time : 0;
    var speedVal = typeof payload.speed === "number" && isFinite(payload.speed) && payload.speed > 0 ? payload.speed : 1;
    var yt = extractYouTubeTarget(rawUrl);
    if (yt) {
      return {
        action: "play",
        videoId: yt.videoId,
        playlistId: yt.playlistId,
        time: timeVal,
        speed: speedVal,
        source: "fcast"
      };
    }
    return {
      action: "fcastPlayMedia",
      url: rawUrl,
      container: typeof payload.container === "string" ? payload.container : "",
      time: timeVal,
      speed: speedVal,
      metadata: payload.metadata && typeof payload.metadata === "object" ? payload.metadata : null,
      source: "fcast"
    };
  }

  if (type === "pause") {
    return { action: "fcastPause", source: "fcast" };
  }
  if (type === "resume") {
    return { action: "fcastResume", source: "fcast" };
  }
  if (type === "stop") {
    return { action: "fcastStop", source: "fcast" };
  }
  if (type === "seek") {
    if (typeof payload.time !== "number" || !isFinite(payload.time) || payload.time < 0) return null;
    return { action: "fcastSeek", time: payload.time, source: "fcast" };
  }
  if (type === "setVolume") {
    if (typeof payload.volume !== "number" || !isFinite(payload.volume)) return null;
    return { action: "fcastSetVolume", volume: payload.volume, source: "fcast" };
  }
  if (type === "setSpeed") {
    if (typeof payload.speed !== "number" || !isFinite(payload.speed) || payload.speed <= 0) return null;
    return { action: "fcastSetSpeed", speed: payload.speed, source: "fcast" };
  }
  return null;
}

function handleFcastCommand(evt) {
  var cmd = normalizeFcastCommand(evt);
  if (!cmd) return;
  commandStore.enqueue(cmd);
}

function syncFcastReceiver() {
  var cfg = configStore && typeof configStore.getConfig === "function" ? configStore.getConfig() : {};
  var enabled = !!(cfg && cfg.enableFcastReceiver === true);
  if (!enabled) {
    if (fcastReceiverInstance && typeof fcastReceiverInstance.stop === "function") {
      try {
        fcastReceiverInstance.stop();
      } catch (e) {}
      fcastReceiverInstance = null;
    }
    fcastReceiverConfig = null;
    return false;
  }
  try {
    if (!fcastReceiverLib) {
      fcastReceiverLib = require("./fcastReceiver.js");
    }
    var rawPort = Number(cfg.fcastPort);
    var fcastPort = isFinite(rawPort) && rawPort >= 1024 && rawPort <= 65535 ? Math.floor(rawPort) : fcastReceiverLib.DEFAULT_FCAST_PORT;
    var lanOnlyMedia = !!(cfg && cfg.fcastLanOnlyMedia === true);

    if (fcastReceiverInstance) {
      if (
        fcastReceiverConfig &&
        fcastReceiverConfig.port === fcastPort &&
        fcastReceiverConfig.lanOnlyMedia === lanOnlyMedia
      ) {
        return true;
      }
      if (typeof fcastReceiverInstance.stop === "function") {
        try {
          fcastReceiverInstance.stop();
        } catch (e) {}
      }
      fcastReceiverInstance = null;
      fcastReceiverConfig = null;
    }

    fcastReceiverInstance = fcastReceiverLib.createFcastReceiver({
      enableFcastReceiver: true,
      appVersion: SERVICE_VERSION,
      port: fcastPort,
      lanOnlyMedia: lanOnlyMedia,
      onEvent: function (level, message) {
        diagnostics.record(level === "error" ? "error" : level === "warn" ? "warn" : "info", "[fcast] " + message);
      }
    });
    if (fcastReceiverInstance && typeof fcastReceiverInstance.on === "function") {
      fcastReceiverInstance.on("command", handleFcastCommand);
    }
    var startedInstance = fcastReceiverInstance;
    var nextConfig = { port: fcastPort, lanOnlyMedia: lanOnlyMedia };
    if (startedInstance && typeof startedInstance.start === "function") {
      startedInstance.start(function (startErr, ok) {
        if (fcastReceiverInstance !== startedInstance) return;
        if (startErr || !ok) {
          fcastReceiverInstance = null;
          fcastReceiverConfig = null;
        } else {
          fcastReceiverConfig = nextConfig;
        }
      });
    } else {
      fcastReceiverConfig = nextConfig;
    }
    return true;
  } catch (err) {
    console.warn("[AxoTube:service] FCast receiver start failed:", err && err.message ? err.message : err);
    fcastReceiverInstance = null;
    fcastReceiverConfig = null;
    return false;
  }
}

function clearServiceTimers() {
  if (bootInitTimer !== null) {
    clearTimeout(bootInitTimer);
    bootInitTimer = null;
  }
  if (appContextTimer !== null) {
    clearInterval(appContextTimer);
    appContextTimer = null;
  }
  if (wakeTimer !== null) {
    clearInterval(wakeTimer);
    wakeTimer = null;
  }
  if (castRestartTimer !== null) {
    clearTimeout(castRestartTimer);
    castRestartTimer = null;
  }
  if (previewRoutes && typeof previewRoutes.clearPreviewPublishTimer === "function") {
    previewRoutes.clearPreviewPublishTimer();
  }
}

function onExit() {
  serviceStopped = true;
  clearServiceTimers();
}

function stop(callback) {
  serviceStopped = true;
  clearServiceTimers();
  if (typeof process !== "undefined" && process && typeof process.removeListener === "function") {
    try {
      process.removeListener("SIGTERM", onSignal);
      process.removeListener("SIGINT", onSignal);
      process.removeListener("exit", onExit);
    } catch (e) {}
  }
  dialStarted = false;
  try {
    if (dialServerInstance && typeof dialServerInstance.stopSsdp === "function") {
      dialServerInstance.stopSsdp();
    }
  } catch (e) {}
  if (fcastReceiverInstance && typeof fcastReceiverInstance.stop === "function") {
    try {
      fcastReceiverInstance.stop();
    } catch (e) {}
    fcastReceiverInstance = null;
  }
  fcastReceiverConfig = null;
  if (syslogInstance) {
    try {
      syslogInstance.stop();
    } catch (e) {}
    syslogInstance = null;
  }
  if (dialListener && typeof dialListener.close === "function") {
    try {
      dialListener.close(function () {
        if (typeof callback === "function") callback();
      });
      return;
    } catch (e) {}
  }
  if (typeof callback === "function") callback();
}

function onSignal() {
  var exitTimer = setTimeout(function () { process.exit(0); }, 250);
  if (exitTimer && typeof exitTimer.unref === "function") exitTimer.unref();
  stop(function () {
    clearTimeout(exitTimer);
    process.exit(0);
  });
}

if (typeof process !== "undefined" && process && typeof process.once === "function") {
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);
  process.once("exit", onExit);
}

if (typeof module !== "undefined" && module.exports) {
module.exports = {
  app: app,
  PORT: PORT,
  server: dialListener,
  stop: stop,
  close: stop,
  resolveStoreDir: resolveStoreDir,
  validatePreviewPayload: previewRoutes.validatePreviewPayload,
  loadPreviewStore: previewRoutes.loadPreviewStore,
  sanitizeConfig: configRoutes.sanitizeConfig,
  migrateStoredConfig: configRoutes.migrateStoredConfig,
  isLoopback: authRoutes.isLoopback,
  safeTokenEqual: authRoutes.safeTokenEqual,
  normalizeCommand: normalizeCommand,
  parseLaunchData: parseLaunchData,
  restartCastDiscovery: restartCastDiscovery,
  syncFcastReceiver: syncFcastReceiver,
  syncSyslog: syncSyslog,
  getSyslogStatus: function () {
    return syslogInstance ? syslogInstance.status() : { enabled: false };
  },
  extractYouTubeTarget: extractYouTubeTarget,
  normalizeFcastCommand: normalizeFcastCommand,
  DEFERRED_BOOT_DELAY_MS: DEFERRED_BOOT_DELAY_MS,
  getLazySubsystemState: function () {
    return {
      dialLoaded: !!dialServerLib,
      dialInstanceReady: !!dialServerInstance,
      fcastLoaded: !!fcastReceiverLib,
      fcastInstanceReady: !!fcastReceiverInstance,
      webConfigLoaded: cachedWebConfigPage !== null,
      deferredBootCompleted: deferredBootCompleted
    };
  }
};
}