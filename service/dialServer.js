"use strict";

// Shared lightweight DIAL / SSDP casting server (strict ES5, zero npm dependencies).
// Handles UDP SSDP M-SEARCH + NOTIFY discovery and HTTP /ssdp/device-desc.xml + /apps/YouTube lifecycle.

var dgram = require("dgram");
var crypto = require("crypto");
var authRoutes = require("./routes/auth.js");

var SSDP_MULTICAST_ADDR = "239.255.255.250";
var SSDP_DEFAULT_PORT = 1900;
var DIAL_ST = "urn:dial-multiscreen-org:service:dial:1";
var SSDP_NOTIFY_INTERVAL_MS = 30 * 1000;

var toBuffer = require("./shared/httpUtils.cjs").toBuffer;

function randomUuidV4() {
  var b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  var h = b.toString("hex");
  return (
    h.slice(0, 8) +
    "-" +
    h.slice(8, 12) +
    "-" +
    h.slice(12, 16) +
    "-" +
    h.slice(16, 20) +
    "-" +
    h.slice(20)
  );
}

function xmlEscape(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function parseFormBody(raw) {
  var out = {};
  var parts = String(raw || "").split("&");
  for (var i = 0; i < parts.length; i++) {
    var part = parts[i];
    if (!part) continue;
    var eq = part.indexOf("=");
    var rawKey = eq === -1 ? part : part.slice(0, eq);
    var rawVal = eq === -1 ? "" : part.slice(eq + 1);
    try {
      out[decodeURIComponent(rawKey.replace(/\+/g, " "))] = decodeURIComponent(rawVal.replace(/\+/g, " "));
    } catch (e) {
      out[rawKey] = rawVal;
    }
  }
  return out;
}

function createDialServer(options) {
  var opts = options || {};
  var friendlyName = opts.friendlyName || "AxoTube";
  var manufacturer = opts.manufacturer || "AxoTube";
  var modelName = opts.modelName || "AxoTube";
  var serverToken = opts.serverToken || "AxoTube/1.0 UPnP/1.1";
  var deviceUuid = opts.uuid || randomUuidV4();
  var enableSsdp = opts.enableSsdp !== false;
  var ssdpPort = typeof opts.ssdpPort === "number" ? opts.ssdpPort : SSDP_DEFAULT_PORT;
  var ssdpMulticastAddr = opts.ssdpMulticastAddr || SSDP_MULTICAST_ADDR;
  var getHttpPort = typeof opts.getHttpPort === "function" ? opts.getHttpPort : function () { return 8090; };
  var onLaunch = typeof opts.onLaunch === "function" ? opts.onLaunch : function () {};
  var onEvent = typeof opts.onEvent === "function" ? opts.onEvent : function () {};

  var youtubeApp = {
    name: "YouTube",
    state: "stopped",
    allowStop: true,
    pid: null,
    additionalData: {},
  };

  var ssdpSocket = null;
  var ssdpBound = false;
  var ssdpActivePort = ssdpPort;
  var ssdpNotifyTimer = null;
  var stopped = false;

  function primaryLocationHost(req) {
    var hdr = req && req.headers ? req.headers.host : "";
    if (hdr) return String(hdr);
    var lan = authRoutes.getLanAddresses();
    var ip = lan.length ? lan[0] : "127.0.0.1";
    return ip + ":" + getHttpPort();
  }

  function buildDeviceDescXml() {
    return [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<root xmlns="urn:schemas-upnp-org:device-1-0">',
      "  <specVersion>",
      "    <major>1</major>",
      "    <minor>0</minor>",
      "  </specVersion>",
      "  <device>",
      "    <deviceType>urn:dial-multiscreen-org:device:dial:1</deviceType>",
      "    <friendlyName>" + xmlEscape(friendlyName) + "</friendlyName>",
      "    <manufacturer>" + xmlEscape(manufacturer) + "</manufacturer>",
      "    <modelName>" + xmlEscape(modelName) + "</modelName>",
      "    <UDN>uuid:" + xmlEscape(deviceUuid) + "</UDN>",
      "  </device>",
      "</root>",
    ].join("\n");
  }

  function buildYouTubeAppXml() {
    var lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<service xmlns="urn:dial-multiscreen-org:schemas:dial" dialVer="2.1">',
      "  <name>YouTube</name>",
      '  <options allowStop="true"/>',
      "  <state>" + xmlEscape(youtubeApp.state) + "</state>",
    ];
    if (youtubeApp.state === "running") {
      lines.push('  <link rel="run" href="run"/>');
    }
    var adKeys = Object.keys(youtubeApp.additionalData || {});
    if (adKeys.length) {
      lines.push("  <additionalData>");
      for (var i = 0; i < adKeys.length; i++) {
        var k = adKeys[i].replace(/[^A-Za-z0-9_.-]/g, "");
        if (!k) continue;
        lines.push("    <" + k + ">" + xmlEscape(youtubeApp.additionalData[adKeys[i]]) + "</" + k + ">");
      }
      lines.push("  </additionalData>");
    }
    lines.push("</service>");
    return lines.join("\n");
  }

  function buildSsdpResponse() {
    var lan = authRoutes.getLanAddresses();
    var ip = lan.length ? lan[0] : "127.0.0.1";
    var locationUrl = "http://" + ip + ":" + getHttpPort() + "/ssdp/device-desc.xml";
    return [
      "HTTP/1.1 200 OK",
      "CACHE-CONTROL: max-age=1800",
      "DATE: " + new Date().toUTCString(),
      "EXT:",
      "LOCATION: " + locationUrl,
      "SERVER: " + serverToken,
      "ST: " + DIAL_ST,
      "USN: uuid:" + deviceUuid + "::" + DIAL_ST,
      "BOOTID.UPNP.ORG: 1",
      "",
      "",
    ].join("\r\n");
  }

  function buildSsdpNotify(nts) {
    var lan = authRoutes.getLanAddresses();
    var ip = lan.length ? lan[0] : "127.0.0.1";
    var locationUrl = "http://" + ip + ":" + getHttpPort() + "/ssdp/device-desc.xml";
    return [
      "NOTIFY * HTTP/1.1",
      "HOST: " + ssdpMulticastAddr + ":" + SSDP_DEFAULT_PORT,
      "CACHE-CONTROL: max-age=1800",
      "LOCATION: " + locationUrl,
      "NT: " + DIAL_ST,
      "NTS: " + nts,
      "SERVER: " + serverToken,
      "USN: uuid:" + deviceUuid + "::" + DIAL_ST,
      "",
      "",
    ].join("\r\n");
  }

  function sendSsdpNotify(nts) {
    if (!ssdpSocket || !ssdpBound) return;
    try {
      var msg = toBuffer(buildSsdpNotify(nts));
      ssdpSocket.send(msg, 0, msg.length, ssdpActivePort || SSDP_DEFAULT_PORT, ssdpMulticastAddr, function () {});
    } catch (e) {}
  }

  function stopSsdp() {
    stopped = true;
    if (ssdpNotifyTimer !== null) {
      clearInterval(ssdpNotifyTimer);
      ssdpNotifyTimer = null;
    }
    if (ssdpSocket) {
      if (ssdpBound) sendSsdpNotify("ssdp:byebye");
      var sock = ssdpSocket;
      ssdpSocket = null;
      ssdpBound = false;
      try {
        sock.close();
      } catch (e) {}
    }
  }

  function startSsdp(callback) {
    stopped = false;
    if (!enableSsdp) {
      if (typeof callback === "function") callback(null, false);
      return;
    }
    stopSsdp();
    stopped = false;
    var done = false;
    function finish(err, ok) {
      if (done) return;
      done = true;
      if (typeof callback === "function") callback(err, ok);
    }

    var sock;
    try {
      sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    } catch (e) {
      try {
        sock = dgram.createSocket("udp4");
      } catch (err) {
        onEvent("warn", "DIAL SSDP socket creation failed: " + err.message);
        finish(err, false);
        return;
      }
    }
    ssdpSocket = sock;

    sock.on("error", function (err) {
      onEvent("warn", "DIAL SSDP socket error (" + (err && err.code ? err.code : "unknown") + ")");
      if (ssdpSocket === sock) {
        ssdpBound = false;
        ssdpSocket = null;
      }
      try {
        sock.close();
      } catch (e) {}
      finish(err, false);
    });

    sock.on("message", function (msg, rinfo) {
      var text = String(msg || "");
      if (text.indexOf("M-SEARCH") !== 0) return;
      var lower = text.toLowerCase();
      var matchesDial =
        lower.indexOf(DIAL_ST.toLowerCase()) !== -1 ||
        lower.indexOf("st: ssdp:all") !== -1 ||
        lower.indexOf("st: upnp:rootdevice") !== -1;
      if (!matchesDial) return;
      var reply = toBuffer(buildSsdpResponse());
      try {
        sock.send(reply, 0, reply.length, rinfo.port, rinfo.address, function () {});
      } catch (e) {}
    });

    sock.on("listening", function () {
      ssdpBound = true;
      try {
        var addr = sock.address();
        if (addr && typeof addr.port === "number") ssdpActivePort = addr.port;
      } catch (e) {}
      try {
        sock.setMulticastTTL(4);
      } catch (e) {}
      try {
        sock.addMembership(ssdpMulticastAddr);
      } catch (e) {
        onEvent("warn", "DIAL SSDP multicast join skipped: " + e.message);
      }
      sendSsdpNotify("ssdp:alive");
      ssdpNotifyTimer = setInterval(function () {
        if (!stopped && ssdpBound) sendSsdpNotify("ssdp:alive");
      }, SSDP_NOTIFY_INTERVAL_MS);
      if (ssdpNotifyTimer && typeof ssdpNotifyTimer.unref === "function") {
        ssdpNotifyTimer.unref();
      }
      onEvent("info", "DIAL SSDP listening on UDP port " + ssdpActivePort);
      finish(null, true);
    });

    try {
      sock.bind(ssdpPort);
    } catch (err) {
      onEvent("warn", "DIAL SSDP bind failed: " + err.message);
      ssdpBound = false;
      ssdpSocket = null;
      try {
        sock.close();
      } catch (e) {}
      finish(err, false);
    }
  }

  function handleHttpRequest(method, pathname, req, res, helpers) {
    if (method === "GET" && (pathname === "/ssdp/device-desc.xml" || pathname === "/dial/ssdp/device-desc.xml")) {
      var appUrlPrefix = pathname.indexOf("/dial/") === 0 ? "/dial/apps/" : "/apps/";
      helpers.sendXml(req, res, 200, buildDeviceDescXml(), {
        "Application-URL": "http://" + primaryLocationHost(req) + appUrlPrefix,
      });
      return true;
    }

    if (method === "GET" && (pathname === "/apps/YouTube" || pathname === "/dial/apps/YouTube")) {
      helpers.sendXml(req, res, 200, buildYouTubeAppXml());
      return true;
    }

    if (method === "POST" && (pathname === "/apps/YouTube" || pathname === "/dial/apps/YouTube")) {
      helpers.readRawBody(req, function (err, rawBody) {
        if (err) {
          helpers.sendJson(req, res, err.status || 400, { ok: false, error: err.message });
          return;
        }
        var parsedData = parseFormBody(rawBody);
        var keys = Object.keys(parsedData);
        for (var i = 0; i < keys.length; i++) {
          youtubeApp.additionalData[keys[i]] = parsedData[keys[i]];
        }
        youtubeApp.state = "running";
        youtubeApp.pid = "run";
        onLaunch(rawBody, parsedData);

        var runPath = pathname.indexOf("/dial/") === 0 ? "/dial/apps/YouTube/run" : "/apps/YouTube/run";
        helpers.setCorsHeaders(req, res);
        res.writeHead(201, {
          Location: "http://" + primaryLocationHost(req) + runPath,
          "Content-Type": "text/plain; charset=utf-8",
        });
        res.end("");
      });
      return true;
    }

    if (method === "POST" && (pathname === "/apps/YouTube/dial_data" || pathname === "/dial/apps/YouTube/dial_data")) {
      helpers.readRawBody(req, function (err, rawBody) {
        if (err) {
          helpers.sendJson(req, res, err.status || 400, { ok: false, error: err.message });
          return;
        }
        var parsedData = parseFormBody(rawBody);
        var keys = Object.keys(parsedData);
        for (var i = 0; i < keys.length; i++) {
          youtubeApp.additionalData[keys[i]] = parsedData[keys[i]];
        }
        youtubeApp.state = "running";
        youtubeApp.pid = "run";
        helpers.setCorsHeaders(req, res);
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("OK");
      });
      return true;
    }

    if (method === "DELETE" && (pathname === "/apps/YouTube/run" || pathname === "/dial/apps/YouTube/run")) {
      if (youtubeApp.state !== "running") {
        helpers.setCorsHeaders(req, res);
        res.writeHead(404);
        res.end();
        return true;
      }
      youtubeApp.state = "stopped";
      youtubeApp.pid = null;
      youtubeApp.additionalData = {};
      onEvent("info", "DIAL stopped YouTube");
      helpers.setCorsHeaders(req, res);
      res.writeHead(200);
      res.end();
      return true;
    }

    return false;
  }

  function announceAlive() {
    if (stopped || !ssdpBound || !ssdpSocket) return false;
    sendSsdpNotify("ssdp:alive");
    return true;
  }

  return {
    DIAL_ST: DIAL_ST,
    deviceUuid: deviceUuid,
    startSsdp: startSsdp,
    stopSsdp: stopSsdp,
    announceAlive: announceAlive,
    handleHttpRequest: handleHttpRequest,
    getSsdpPort: function () { return ssdpActivePort; },
    isSsdpBound: function () { return ssdpBound; },
    getYouTubeApp: function () { return youtubeApp; },
  };
}

module.exports = {
  DIAL_ST: DIAL_ST,
  parseFormBody: parseFormBody,
  createDialServer: createDialServer,
};
