"use strict";

// The launch mode the user picked on the config page. The default is the proxy
// path: YouTube opens at once and the WGT never exits. Turning on the debugger
// launch (service/cdp/launcher.js) makes the WGT exit and restart under SDB.
//
// revision counts changes. The launcher compares it to see a new choice, so a
// debugger launch that failed earlier can be tried again after the user turns it on.

var fs = require("fs");
var os = require("os");
var path = require("path");

var FILE_NAME = "axotube-launch.json";

function writable(dir) {
  try {
    fs.accessSync(dir, ((fs["constants"] && typeof fs["constants"].W_OK === "number") ? fs["constants"].W_OK : fs.W_OK)); // fs.constants is missing on Node 4
    return true;
  } catch (e) {
    return false;
  }
}

// The loader names one folder (the shipped one) for every core copy, so the mode
// survives a switch between the shipped and the downloaded core. Without a loader,
// the folder of this file is used.
function storeDir() {
  var shared = global.axotubeDataDir;
  if (shared && writable(shared)) return shared;
  if (writable(__dirname)) return __dirname;
  return os.tmpdir();
}

// AXOTUBE_LAUNCH_FILE lets the tests use their own file. The TV never sets it.
function filePath() {
  return process.env.AXOTUBE_LAUNCH_FILE || path.join(storeDir(), FILE_NAME);
}

var VALID_MODES = { auto: true, proxy: true, debugger: true };

function normalizeMode(parsed) {
  if (parsed && typeof parsed.mode === "string" && VALID_MODES[parsed.mode]) {
    return parsed.mode;
  }
  if (parsed && typeof parsed.debugger === "boolean") {
    return parsed.debugger ? "debugger" : "proxy";
  }
  return "auto";
}

function normalizeAutoFallback(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.reason !== "string" || !raw.reason) return null;
  return {
    reason: raw.reason,
    revision: typeof raw.revision === "number" ? raw.revision : 0,
    at: typeof raw.at === "number" ? raw.at : 0,
  };
}

function writeState(next) {
  var target = filePath();
  var tmp = target + ".tmp";
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, target);
    return true;
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (ue) {}
    console.warn("[AxoTube:launch] could not save launch mode: " + e.message);
    return false;
  }
}

function read() {
  try {
    var parsed = JSON.parse(fs.readFileSync(filePath(), "utf8"));
    var mode = normalizeMode(parsed);
    return {
      mode: mode,
      debugger: mode === "debugger",
      revision: typeof parsed.revision === "number" ? parsed.revision : 0,
      autoFallback: normalizeAutoFallback(parsed.autoFallback),
    };
  } catch (e) {
    return { mode: "auto", debugger: false, revision: 0, autoFallback: null };
  }
}

// Returns true when the file was written.
function setMode(mode) {
  if (typeof mode !== "string" || !VALID_MODES[mode]) return false;
  var current = read();
  var next = {
    mode: mode,
    debugger: mode === "debugger",
    revision: current.revision + 1,
    autoFallback: null,
  };
  return writeState(next);
}

// Legacy boolean helper: true -> "debugger", false -> "proxy".
function setDebugger(enabled) {
  return setMode(enabled === true ? "debugger" : "proxy");
}

function setAutoFallback(reason, revision) {
  if (typeof reason !== "string" || !reason) return false;
  var current = read();
  var rev = typeof revision === "number" ? revision : current.revision;
  var next = {
    mode: current.mode,
    debugger: current.debugger,
    revision: current.revision,
    autoFallback: {
      reason: reason,
      revision: rev,
      at: Date.now(),
    },
  };
  return writeState(next);
}

function clearAutoFallback() {
  var current = read();
  if (!current.autoFallback) return true;
  var next = {
    mode: current.mode,
    debugger: current.debugger,
    revision: current.revision,
    autoFallback: null,
  };
  return writeState(next);
}

// The debugger launch in progress, in its own file next to the launch mode. The TV can
// stop the service in the middle of it; the next service process reads it from here.
function launchFile() {
  return filePath() + ".running";
}

function saveLaunch(record) {
  try {
    if (record) fs.writeFileSync(launchFile(), JSON.stringify(record), "utf8");
    else fs.unlinkSync(launchFile());
  } catch (e) {
    if (e.code !== "ENOENT") console.warn("[AxoTube:launch] could not save the running launch: " + e.message);
  }
}

function loadLaunch() {
  try {
    var parsed = JSON.parse(fs.readFileSync(launchFile(), "utf8"));
    if (!parsed || typeof parsed.at !== "number") return null;
    return {
      at: parsed.at,
      port: typeof parsed.port === "number" ? parsed.port : 0,
      args: typeof parsed.args === "string" ? parsed.args : "",
      ip: typeof parsed.ip === "string" ? parsed.ip : null,
    };
  } catch (e) {
    return null;
  }
}

module.exports = {
  saveLaunch: saveLaunch,
  loadLaunch: loadLaunch,
  read: read,
  setMode: setMode,
  setDebugger: setDebugger,
  setAutoFallback: setAutoFallback,
  clearAutoFallback: clearAutoFallback,
  filePath: filePath,
};
