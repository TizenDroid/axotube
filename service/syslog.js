"use strict";

// Opt-in syslog output (RFC 5424 over UDP). Off by default: service.js only
// requires this file once "syslogEnabled" is on, so normal users pay nothing.
//
// While it is on, every console.log/info/warn/error line of the service (the
// control server, the proxy and the updaters run in this one Node process) is
// sent to the configured receiver, and the page sends its own lines through
// POST /api/log (see mods/features/syslogRelay.js). The console keeps working
// as before; the datagram is a copy.
//
// Node 4.4.3 on the TV: plain ES5, dgram.send with offset/length arguments.

var dgram = require("dgram");
var util = require("util");

var DEFAULT_PORT = 514;
var FACILITY_LOCAL0 = 16;
// Keep a datagram inside the ~1 KB that is safe for UDP syslog without path MTU
// discovery.
var MAX_MESSAGE_CHARS = 900;
// A runaway log loop must not flood the network: at most this many lines per second.
var MAX_LINES_PER_SECOND = 200;

var SEVERITY = { error: 3, warn: 4, info: 6, log: 6, debug: 7 };
var CONSOLE_METHODS = ["log", "info", "warn", "error"];

// Host names and IPv4 addresses only: no spaces, schemes, ports or paths.
var HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;

function normalizeTarget(cfg) {
  if (!cfg || cfg.syslogEnabled !== true) return null;
  var host = String(cfg.syslogHost || "").trim();
  if (!HOST_RE.test(host)) return null;
  var port = Number(cfg.syslogPort);
  if (!isFinite(port) || Math.floor(port) !== port || port < 1 || port > 65535) port = DEFAULT_PORT;
  return { host: host, port: port };
}

// PRINTUSASCII without spaces; anything else would break the header for the receiver.
function headerField(value, max) {
  var out = String(value == null ? "" : value).trim().replace(/\s+/g, "-").replace(/[^\x21-\x7E]/g, "");
  return out ? out.slice(0, max) : "-";
}

// Node 4.4.3 has no working Buffer.from(string) (it is Uint8Array.from there);
// newer Node (webOS) warns about new Buffer().
function toBuffer(text) {
  if (typeof Uint8Array !== "undefined" && Buffer.from !== Uint8Array.from) return Buffer.from(text, "utf8");
  return new Buffer(text, "utf8");
}

function formatFrame(entry, hostname) {
  var severity = SEVERITY[entry.level] === undefined ? SEVERITY.info : SEVERITY[entry.level];
  var message = String(entry.message == null ? "" : entry.message).replace(/[\r\n]+/g, " ");
  if (message.length > MAX_MESSAGE_CHARS) message = message.slice(0, MAX_MESSAGE_CHARS) + "...";
  return (
    "<" + (FACILITY_LOCAL0 * 8 + severity) + ">1 " +
    new Date().toISOString() + " " +
    headerField(hostname, 255) + " AxoTube - " +
    headerField(entry.source || "service", 32) + " - " +
    message
  );
}

function createSyslog(options) {
  var opts = options || {};
  var getHostname = typeof opts.getHostname === "function" ? opts.getHostname : function () { return "AxoTube"; };
  var socketFactory = opts.createSocket || function () { return dgram.createSocket("udp4"); };
  var target = null;
  var socket = null;
  var originals = null;
  var sending = false;
  var windowStart = 0;
  var windowCount = 0;
  var dropped = 0;
  var sent = 0;
  var lastError = null;

  function ensureSocket() {
    if (socket) return socket;
    socket = socketFactory();
    // An unreachable receiver or a lost network must never crash the service.
    socket.on("error", function (err) {
      lastError = String((err && err.message) || err);
    });
    if (typeof socket.unref === "function") socket.unref();
    return socket;
  }

  function allowLine() {
    var now = Date.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      windowCount = 0;
    }
    windowCount += 1;
    if (windowCount > MAX_LINES_PER_SECOND) {
      dropped += 1;
      return false;
    }
    return true;
  }

  function send(entry) {
    if (!target || sending || !entry) return false;
    if (!allowLine()) return false;
    sending = true;
    try {
      var buf = toBuffer(formatFrame(entry, getHostname()));
      ensureSocket().send(buf, 0, buf.length, target.port, target.host, function (err) {
        if (err) lastError = String((err && err.message) || err);
      });
      sent += 1;
      return true;
    } catch (err) {
      lastError = String((err && err.message) || err);
      return false;
    } finally {
      sending = false;
    }
  }

  function hookConsole() {
    if (originals || typeof console === "undefined") return;
    originals = {};
    CONSOLE_METHODS.forEach(function (method) {
      var original = console[method];
      if (typeof original !== "function") return;
      originals[method] = original;
      console[method] = function () {
        original.apply(console, arguments);
        try {
          send({ level: method, source: "service", message: util.format.apply(util, arguments) });
        } catch (err) {
          // Logging is best-effort.
        }
      };
    });
  }

  function unhookConsole() {
    if (!originals) return;
    Object.keys(originals).forEach(function (method) {
      console[method] = originals[method];
    });
    originals = null;
  }

  // Applies the current settings. Returns true while syslog is on.
  function configure(cfg) {
    var next = normalizeTarget(cfg);
    var changed = !target || !next || target.host !== next.host || target.port !== next.port;
    target = next;
    if (!target) {
      stop();
      return false;
    }
    hookConsole();
    if (changed) {
      send({ level: "info", source: "service", message: "syslog on: sending to " + target.host + ":" + target.port });
    }
    return true;
  }

  function stop() {
    target = null;
    unhookConsole();
    if (socket) {
      try {
        socket.close();
      } catch (err) {
        // Already closed.
      }
      socket = null;
    }
  }

  function status() {
    return {
      enabled: !!target,
      host: target ? target.host : null,
      port: target ? target.port : null,
      sent: sent,
      dropped: dropped,
      error: lastError
    };
  }

  return {
    configure: configure,
    send: send,
    stop: stop,
    status: status
  };
}

module.exports = {
  createSyslog: createSyslog,
  formatFrame: formatFrame,
  normalizeTarget: normalizeTarget,
  DEFAULT_PORT: DEFAULT_PORT,
  MAX_MESSAGE_CHARS: MAX_MESSAGE_CHARS
};
