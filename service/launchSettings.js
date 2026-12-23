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

function read() {
  try {
    var parsed = JSON.parse(fs.readFileSync(filePath(), "utf8"));
    return {
      debugger: parsed.debugger === true,
      revision: typeof parsed.revision === "number" ? parsed.revision : 0,
    };
  } catch (e) {
    return { debugger: false, revision: 0 };
  }
}

// Returns true when the file was written.
function setDebugger(enabled) {
  var current = read();
  var next = { debugger: enabled === true, revision: current.revision + 1 };
  var target = filePath();
  var tmp = target + ".tmp";
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, target);
    return true;
  } catch (e) {
    console.warn("[AxoTube:launch] could not save launch mode: " + e.message);
    return false;
  }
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
  setDebugger: setDebugger,
  filePath: filePath,
};
