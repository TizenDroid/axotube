"use strict";

// Shared lightweight DIAL / SSDP casting server (strict ES5, zero npm dependencies).
// Handles UDP SSDP M-SEARCH + NOTIFY discovery and HTTP /ssdp/device-desc.xml + /apps/YouTube lifecycle
// with SSRF/LAN hardening, DNS-rebinding protection, XML sanitization, and warm DIAL state tracking.

var dgram = require("dgram");
var crypto = require("crypto");
var os = require("os");
var url = require("url");
var authRoutes = require("./routes/auth.js");

var SSDP_MULTICAST_ADDR = "239.255.255.250";
var SSDP_DEFAULT_PORT = 1900;
var DIAL_ST = "urn:dial-multiscreen-org:service:dial:1";
var SSDP_NOTIFY_INTERVAL_MS = 30 * 1000;
var MAX_DIAL_BODY_BYTES = 8 * 1024;

var toBuffer = require("./shared/httpUtils.cjs").toBuffer;

var VALID_APP_STATES = {
  stopped: true,
  running: true,
  hidden: true,
};

var ALLOWED_LAUNCH_PARAM_PATTERNS = {
  pairingCode: /^[A-Za-z0-9_-]{1,64}$/,
  v: /^[A-Za-z0-9_-]{1,32}$/,
  t: /^[0-9hmsHMS.]{1,24}$/,
  list: /^[A-Za-z0-9_-]{1,64}$/,
  theme: /^[A-Za-z0-9_-]{1,32}$/,
  dial: /^[A-Za-z0-9_.:-]{1,32}$/,
  launch: /^[A-Za-z0-9_.:-]{1,32}$/,
  client: /^[A-Za-z0-9_.:-]{1,32}$/,
  index: /^[0-9]{1,6}$/,
  start_time: /^[0-9.]{1,16}$/,
  screenId: /^[A-Za-z0-9_-]{1,128}$/,
  loungeIdToken: /^[A-Za-z0-9_.:=-]{1,512}$/,
};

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

function escapeXml(str) {
  return String(str === undefined || str === null ? "" : str)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function parseStrictIpv4(ip) {
  if (typeof ip !== "string") return null;
  var parts = ip.split(".");
  if (parts.length !== 4) return null;
  var octets = [];
  for (var i = 0; i < 4; i++) {
    var seg = parts[i];
    if (!/^[0-9]{1,3}$/.test(seg)) return null;
    if (seg.length > 1 && seg.charAt(0) === "0") return null;
    var num = parseInt(seg, 10);
    if (isNaN(num) || num < 0 || num > 255) return null;
    octets.push(num);
  }
  return octets;
}

function isPrivateLanIpv4Octets(o, allowLinkLocal) {
  if (!o || o.length !== 4) return false;
  var a = o[0];
  var b = o[1];
  var c = o[2];
  var d = o[3];

  // Explicitly block cloud metadata IP even if link-local is allowed.
  if (a === 169 && b === 254 && c === 169 && d === 254) return false;

  // Link-local 169.254.0.0/16 is blocked by default.
  if (a === 169 && b === 254) {
    return allowLinkLocal === true;
  }

  // Loopback 127.0.0.0/8
  if (a === 127) return true;
  // RFC1918 10.0.0.0/8
  if (a === 10) return true;
  // RFC1918 172.16.0.0/12
  if (a === 172 && b >= 16 && b <= 31) return true;
  // RFC1918 192.168.0.0/16
  if (a === 192 && b === 168) return true;

  return false;
}

function isPrivateLanIp(rawIp, options) {
  if (typeof rawIp !== "string") return false;
  var opts = options || {};
  var allowLinkLocal = opts.allowLinkLocal === true;
  var ip = rawIp.trim().toLowerCase();
  if (!ip) return false;

  // Strip IPv6 brackets if present
  if (ip.charAt(0) === "[" && ip.charAt(ip.length - 1) === "]") {
    ip = ip.slice(1, -1);
  }
  // Strip IPv6 zone index (e.g. fe80::1%eth0)
  var pctIdx = ip.indexOf("%");
  if (pctIdx !== -1) {
    ip = ip.slice(0, pctIdx);
  }

  // IPv4-mapped IPv6 dotted form: ::ffff:192.168.1.5
  if (ip.indexOf("::ffff:") === 0) {
    var mapped = ip.slice(7);
    var mappedOctets = parseStrictIpv4(mapped);
    if (mappedOctets) {
      return isPrivateLanIpv4Octets(mappedOctets, allowLinkLocal);
    }
    // Hex form ::ffff:c0a8:0105
    var hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped);
    if (hexMatch) {
      var hi = parseInt(hexMatch[1], 16);
      var lo = parseInt(hexMatch[2], 16);
      return isPrivateLanIpv4Octets(
        [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff],
        allowLinkLocal
      );
    }
    return false;
  }

  // Plain IPv4
  var octets = parseStrictIpv4(ip);
  if (octets) {
    return isPrivateLanIpv4Octets(octets, allowLinkLocal);
  }

  // IPv6 checks (must contain colon and only valid hex/colon chars)
  if (ip.indexOf(":") === -1 || !/^[0-9a-f:]+$/.test(ip)) {
    return false;
  }

  // IPv6 loopback ::1 or 0:0:0:0:0:0:0:1
  if (ip === "::1" || ip === "0:0:0:0:0:0:0:1") return true;

  // IPv6 Unique Local Address fc00::/7 (fc00:: - fdff::)
  var firstGroup = ip.split(":")[0];
  if (firstGroup && firstGroup.length === 4) {
    var firstVal = parseInt(firstGroup, 16);
    if (!isNaN(firstVal)) {
      if ((firstVal & 0xfe00) === 0xfc00) return true;
      if (allowLinkLocal && (firstVal & 0xffc0) === 0xfe80) return true;
    }
  }

  return false;
}

function extractHostWithoutPort(hostHeader) {
  if (typeof hostHeader !== "string") return "";
  var h = hostHeader.trim().toLowerCase();
  if (!h) return "";
  if (h.charAt(0) === "[") {
    var endBracket = h.indexOf("]");
    if (endBracket === -1) return "";
    return h.slice(1, endBracket);
  }
  var colonCount = 0;
  for (var i = 0; i < h.length; i++) {
    if (h.charAt(i) === ":") colonCount++;
  }
  if (colonCount === 1) {
    return h.slice(0, h.indexOf(":"));
  }
  return h;
}

function isAllowedDialHost(hostname, extraAllowedHosts) {
  if (!hostname) return false;
  var h = String(hostname).trim().toLowerCase();
  if (!h) return false;
  if (h === "localhost" || h === "localhost.localdomain") return true;
  if (/^[a-z0-9-]+\.local$/.test(h)) return true;
  if (isPrivateLanIp(h)) return true;
  if (extraAllowedHosts && extraAllowedHosts.length) {
    for (var i = 0; i < extraAllowedHosts.length; i++) {
      if (String(extraAllowedHosts[i]).toLowerCase() === h) return true;
    }
  }
  return false;
}

function validateDialRequestHeaders(req, options) {
  var opts = options || {};
  var headers = (req && req.headers) || {};
  var extraAllowedHosts = opts.allowedHosts || [];

  // 1. Validate remote socket IP when present (SSRF / non-LAN guard)
  var remoteAddr = null;
  if (req && req.socket && req.socket.remoteAddress) {
    remoteAddr = req.socket.remoteAddress;
  } else if (req && req.connection && req.connection.remoteAddress) {
    remoteAddr = req.connection.remoteAddress;
  }
  if (remoteAddr && !isPrivateLanIp(remoteAddr, { allowLinkLocal: opts.allowLinkLocal === true })) {
    return { ok: false, status: 403, reason: "non-lan-client" };
  }

  // 2. Validate Host header (DNS rebinding guard)
  if (headers.host !== undefined && headers.host !== null && String(headers.host).trim() !== "") {
    var hostName = extractHostWithoutPort(String(headers.host));
    if (!isAllowedDialHost(hostName, extraAllowedHosts)) {
      return { ok: false, status: 403, reason: "invalid-host" };
    }
  }

  // 3. Validate Origin header (cross-site SSRF guard)
  if (headers.origin !== undefined && headers.origin !== null && String(headers.origin).trim() !== "") {
    var rawOrigin = String(headers.origin).trim();
    if (rawOrigin.toLowerCase() === "null") {
      return { ok: false, status: 403, reason: "forbidden-origin" };
    }
    var parsedOrigin = url.parse(rawOrigin);
    if (!parsedOrigin || (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:")) {
      return { ok: false, status: 403, reason: "forbidden-origin" };
    }
    if (!isAllowedDialHost(parsedOrigin.hostname, extraAllowedHosts)) {
      return { ok: false, status: 403, reason: "forbidden-origin" };
    }
  }

  // 4. Validate Referer header when present
  if (headers.referer !== undefined && headers.referer !== null && String(headers.referer).trim() !== "") {
    var parsedReferer = url.parse(String(headers.referer).trim());
    if (!parsedReferer || (parsedReferer.protocol !== "http:" && parsedReferer.protocol !== "https:")) {
      return { ok: false, status: 403, reason: "forbidden-referer" };
    }
    if (!isAllowedDialHost(parsedReferer.hostname, extraAllowedHosts)) {
      return { ok: false, status: 403, reason: "forbidden-referer" };
    }
  }

  return { ok: true, status: 200, reason: null };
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

function sanitizeDialLaunchParams(rawParams) {
  var source = rawParams;
  if (typeof source === "string") {
    source = parseFormBody(source);
  }
  var clean = {};
  if (!source || typeof source !== "object") return clean;

  var keys = Object.keys(source);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var pattern = ALLOWED_LAUNCH_PARAM_PATTERNS[key];
    if (!pattern) continue;
    var val = String(source[key] === undefined || source[key] === null ? "" : source[key]).trim();
    if (!val) continue;
    if (pattern.test(val)) {
      clean[key] = val;
    }
  }
  return clean;
}

function isSafeXmlTagName(name) {
  return typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(name);
}

function clonePlainObject(obj) {
  var copy = {};
  if (!obj || typeof obj !== "object") return copy;
  var keys = Object.keys(obj);
  for (var i = 0; i < keys.length; i++) {
    copy[keys[i]] = obj[keys[i]];
  }
  return copy;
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
  var ssdpNotifyIntervalMs =
    typeof opts.ssdpNotifyIntervalMs === "number" && opts.ssdpNotifyIntervalMs >= 1000
      ? opts.ssdpNotifyIntervalMs
      : SSDP_NOTIFY_INTERVAL_MS;
  var maxBodyBytes =
    typeof opts.maxBodyBytes === "number" && opts.maxBodyBytes > 0
      ? opts.maxBodyBytes
      : MAX_DIAL_BODY_BYTES;
  var allowedHosts = opts.allowedHosts || [];
  var allowLinkLocal = opts.allowLinkLocal === true;
  var getHttpPort = typeof opts.getHttpPort === "function" ? opts.getHttpPort : function () { return 8090; };
  var onLaunch = typeof opts.onLaunch === "function" ? opts.onLaunch : function () {};
  var onEvent = typeof opts.onEvent === "function" ? opts.onEvent : function () {};

  var youtubeApp = {
    name: "YouTube",
    state: "stopped",
    allowStop: true,
    pid: null,
    additionalData: {},
    lastStateChangeAt: Date.now(),
    launchCount: 0,
  };

  var lastLaunchPayload = null;

  var ssdpSocket = null;
  var ssdpBound = false;
  var ssdpActivePort = ssdpPort;
  var ssdpNotifyTimer = null;
  var ssdpRejoinTimer = null;
  var stopped = false;

  function primaryLocationHost(req) {
    var hdr = req && req.headers ? req.headers.host : "";
    if (hdr) {
      var cleanHost = extractHostWithoutPort(String(hdr));
      if (isAllowedDialHost(cleanHost, allowedHosts)) {
        return String(hdr).trim();
      }
    }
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
      "    <friendlyName>" + escapeXml(friendlyName) + "</friendlyName>",
      "    <manufacturer>" + escapeXml(manufacturer) + "</manufacturer>",
      "    <modelName>" + escapeXml(modelName) + "</modelName>",
      "    <UDN>uuid:" + escapeXml(deviceUuid) + "</UDN>",
      "  </device>",
      "</root>",
    ].join("\n");
  }

  function buildYouTubeAppXml() {
    var state = VALID_APP_STATES[youtubeApp.state] ? youtubeApp.state : "stopped";
    var lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<service xmlns="urn:dial-multiscreen-org:schemas:dial" dialVer="2.1">',
      "  <name>YouTube</name>",
      '  <options allowStop="true"/>',
      "  <state>" + escapeXml(state) + "</state>",
    ];
    if (state === "running" || state === "hidden") {
      lines.push('  <link rel="run" href="run"/>');
    }
    var adKeys = Object.keys(youtubeApp.additionalData || {});
    var safeEntries = [];
    for (var i = 0; i < adKeys.length; i++) {
      var k = adKeys[i];
      if (!isSafeXmlTagName(k)) continue;
      safeEntries.push("    <" + k + ">" + escapeXml(youtubeApp.additionalData[k]) + "</" + k + ">");
    }
    if (safeEntries.length) {
      lines.push("  <additionalData>");
      for (var j = 0; j < safeEntries.length; j++) {
        lines.push(safeEntries[j]);
      }
      lines.push("  </additionalData>");
    }
    lines.push("</service>");
    return lines.join("\n");
  }

  function getNonInternalIpv4Interfaces() {
    var list = [];
    try {
      var ifaces = os.networkInterfaces();
      var names = Object.keys(ifaces || {});
      for (var i = 0; i < names.length; i++) {
        var entries = ifaces[names[i]] || [];
        for (var j = 0; j < entries.length; j++) {
          var info = entries[j];
          if (info && info.family === "IPv4" && !info.internal && info.address) {
            list.push({
              address: info.address,
              netmask: info.netmask || "255.255.255.0"
            });
          }
        }
      }
    } catch (e) {}
    return list;
  }

  function ipv4ToInt(ip) {
    if (typeof ip !== "string") return null;
    var clean = ip.trim().toLowerCase();
    if (!clean) return null;
    if (clean.charAt(0) === "[" && clean.charAt(clean.length - 1) === "]") {
      clean = clean.slice(1, -1);
    }
    var pctIdx = clean.indexOf("%");
    if (pctIdx !== -1) clean = clean.slice(0, pctIdx);
    if (clean.indexOf("::ffff:") === 0) clean = clean.slice(7);
    var octets = parseStrictIpv4(clean);
    if (!octets) return null;
    return (((octets[0] << 24) >>> 0) + ((octets[1] << 16) >>> 0) + ((octets[2] << 8) >>> 0) + (octets[3] >>> 0)) >>> 0;
  }

  function selectLocationIpForRemote(remoteIp, interfacesOverride) {
    var ifaces = Array.isArray(interfacesOverride) ? interfacesOverride : getNonInternalIpv4Interfaces();
    var remoteInt = remoteIp ? ipv4ToInt(remoteIp) : null;
    if (remoteInt !== null && ifaces.length > 0) {
      for (var i = 0; i < ifaces.length; i++) {
        var ifaceInt = ipv4ToInt(ifaces[i].address);
        var maskInt = ipv4ToInt(ifaces[i].netmask || "255.255.255.0");
        if (ifaceInt !== null && maskInt !== null && ((remoteInt & maskInt) >>> 0) === ((ifaceInt & maskInt) >>> 0)) {
          return ifaces[i].address;
        }
      }
    }
    if (ifaces.length > 0 && ifaces[0].address) {
      return ifaces[0].address;
    }
    var lan = authRoutes.getLanAddresses();
    return lan.length ? lan[0] : "127.0.0.1";
  }

  function rejoinSsdpMulticast(sock) {
    if (!sock) return;
    var ifaces = getNonInternalIpv4Interfaces();
    if (ifaces.length === 0) {
      try {
        sock.addMembership(ssdpMulticastAddr);
      } catch (e) {
        if (!e || e.code !== "EADDRINUSE") {
          onEvent("warn", "DIAL SSDP multicast join skipped: " + e.message);
        }
      }
      return;
    }
    for (var i = 0; i < ifaces.length; i++) {
      try {
        sock.addMembership(ssdpMulticastAddr, ifaces[i].address);
      } catch (e) {
        // Ignore already-joined errors on periodic rejoin.
        if (!e || (e.code !== "EADDRINUSE" && String(e.message || "").indexOf("already") === -1)) {
          onEvent("warn", "DIAL SSDP multicast join skipped on " + ifaces[i].address + ": " + e.message);
        }
      }
    }
  }

  function buildSsdpResponse(remoteIp) {
    var ip = selectLocationIpForRemote(remoteIp);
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

  function buildSsdpNotify(nts, ipOverride) {
    var lan = authRoutes.getLanAddresses();
    var ip = ipOverride || (lan.length ? lan[0] : "127.0.0.1");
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

  function sendSsdpNotify(nts, onAllSent) {
    if (!ssdpSocket || !ssdpBound) {
      if (typeof onAllSent === "function") onAllSent();
      return;
    }
    var lan = authRoutes.getLanAddresses();
    var ips = lan.length ? lan : ["127.0.0.1"];
    var remaining = ips.length;
    var port = ssdpActivePort || SSDP_DEFAULT_PORT;
    function oneDone() {
      remaining -= 1;
      if (remaining <= 0 && typeof onAllSent === "function") {
        onAllSent();
      }
    }
    for (var i = 0; i < ips.length; i++) {
      try {
        var msg = toBuffer(buildSsdpNotify(nts, ips[i]));
        ssdpSocket.send(msg, 0, msg.length, port, ssdpMulticastAddr, oneDone);
      } catch (e) {
        oneDone();
      }
    }
  }

  function stopSsdp() {
    stopped = true;
    if (ssdpNotifyTimer !== null) {
      clearInterval(ssdpNotifyTimer);
      ssdpNotifyTimer = null;
    }
    if (ssdpRejoinTimer !== null) {
      clearInterval(ssdpRejoinTimer);
      ssdpRejoinTimer = null;
    }
    if (ssdpSocket) {
      var sock = ssdpSocket;
      var wasBound = ssdpBound;
      var closed = false;
      function closeSock() {
        if (closed) return;
        closed = true;
        try {
          sock.close();
        } catch (e) {}
      }
      if (wasBound) {
        sendSsdpNotify("ssdp:byebye", closeSock);
        ssdpSocket = null;
        ssdpBound = false;
        var flushTimer = setTimeout(closeSock, 50);
        if (flushTimer && typeof flushTimer.unref === "function") flushTimer.unref();
      } else {
        ssdpSocket = null;
        ssdpBound = false;
        closeSock();
      }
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
      if (!rinfo || !isPrivateLanIp(rinfo.address, { allowLinkLocal: allowLinkLocal })) {
        return;
      }
      var text = String(msg || "");
      if (text.indexOf("M-SEARCH") !== 0) return;
      var lower = text.toLowerCase();
      var matchesDial =
        lower.indexOf(DIAL_ST.toLowerCase()) !== -1 ||
        lower.indexOf("st: ssdp:all") !== -1 ||
        lower.indexOf("st: upnp:rootdevice") !== -1;
      if (!matchesDial) return;
      var reply = toBuffer(buildSsdpResponse(rinfo.address));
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
      rejoinSsdpMulticast(sock);
      sendSsdpNotify("ssdp:alive");
      ssdpNotifyTimer = setInterval(function () {
        if (!stopped && ssdpBound) sendSsdpNotify("ssdp:alive");
      }, ssdpNotifyIntervalMs);
      if (ssdpNotifyTimer && typeof ssdpNotifyTimer.unref === "function") {
        ssdpNotifyTimer.unref();
      }
      var ssdpRejoinIntervalMs =
        typeof opts.ssdpRejoinIntervalMs === "number" && opts.ssdpRejoinIntervalMs >= 1000
          ? opts.ssdpRejoinIntervalMs
          : 30000;
      ssdpRejoinTimer = setInterval(function () {
        if (!stopped && ssdpBound && ssdpSocket === sock) {
          rejoinSsdpMulticast(sock);
        }
      }, ssdpRejoinIntervalMs);
      if (ssdpRejoinTimer && typeof ssdpRejoinTimer.unref === "function") {
        ssdpRejoinTimer.unref();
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

  function setAppState(nextState, extraData) {
    if (!VALID_APP_STATES[nextState]) {
      return false;
    }
    youtubeApp.state = nextState;
    youtubeApp.lastStateChangeAt = Date.now();
    if (nextState === "stopped") {
      youtubeApp.pid = null;
      youtubeApp.additionalData = {};
    } else {
      youtubeApp.pid = "run";
      if (extraData && typeof extraData === "object") {
        var cleanExtra = sanitizeDialLaunchParams(extraData);
        var keys = Object.keys(cleanExtra);
        for (var i = 0; i < keys.length; i++) {
          youtubeApp.additionalData[keys[i]] = cleanExtra[keys[i]];
        }
      }
    }
    return true;
  }

  function sendForbidden(req, res, helpers, reason) {
    onEvent("warn", "DIAL HTTP request blocked (" + reason + ")");
    if (helpers && typeof helpers.sendJson === "function") {
      helpers.sendJson(req, res, 403, { ok: false, error: "Forbidden", reason: reason });
      return;
    }
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
  }

  function isDialEndpoint(method, pathname) {
    if (method === "GET" && (pathname === "/ssdp/device-desc.xml" || pathname === "/dial/ssdp/device-desc.xml")) {
      return true;
    }
    if (method === "GET" && (pathname === "/apps/YouTube" || pathname === "/dial/apps/YouTube")) {
      return true;
    }
    if (method === "POST" && (pathname === "/apps/YouTube" || pathname === "/dial/apps/YouTube")) {
      return true;
    }
    if (method === "POST" && (pathname === "/apps/YouTube/dial_data" || pathname === "/dial/apps/YouTube/dial_data")) {
      return true;
    }
    if (method === "POST" && (pathname === "/apps/YouTube/run/hide" || pathname === "/dial/apps/YouTube/run/hide")) {
      return true;
    }
    if (method === "DELETE" && (pathname === "/apps/YouTube/run" || pathname === "/dial/apps/YouTube/run")) {
      return true;
    }
    return false;
  }

  function handleHttpRequest(method, pathname, req, res, helpers) {
    if (!isDialEndpoint(method, pathname)) {
      return false;
    }

    var check = validateDialRequestHeaders(req, {
      allowedHosts: allowedHosts,
      allowLinkLocal: allowLinkLocal,
    });
    if (!check.ok) {
      sendForbidden(req, res, helpers, check.reason);
      return true;
    }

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
        var rawStr = String(rawBody || "");
        if (Buffer.byteLength(rawStr, "utf8") > maxBodyBytes) {
          helpers.sendJson(req, res, 413, { ok: false, error: "Payload too large" });
          return;
        }
        var parsedData = parseFormBody(rawStr);
        var sanitized = sanitizeDialLaunchParams(parsedData);
        var launchScopedKeys = ["v", "t", "start_time", "list", "index", "pairingCode", "theme", "dial", "launch", "client"];
        for (var k = 0; k < launchScopedKeys.length; k++) {
          delete youtubeApp.additionalData[launchScopedKeys[k]];
        }
        var keys = Object.keys(sanitized);
        for (var i = 0; i < keys.length; i++) {
          youtubeApp.additionalData[keys[i]] = sanitized[keys[i]];
        }
        youtubeApp.state = "running";
        youtubeApp.pid = "run";
        youtubeApp.lastStateChangeAt = Date.now();
        youtubeApp.launchCount += 1;
        lastLaunchPayload = {
          rawBody: rawStr,
          params: clonePlainObject(sanitized),
          timestamp: youtubeApp.lastStateChangeAt,
        };
        onLaunch(rawStr, sanitized, function () {});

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
        var rawStr = String(rawBody || "");
        if (Buffer.byteLength(rawStr, "utf8") > maxBodyBytes) {
          helpers.sendJson(req, res, 413, { ok: false, error: "Payload too large" });
          return;
        }
        var sanitized = sanitizeDialLaunchParams(parseFormBody(rawStr));
        var keys = Object.keys(sanitized);
        for (var i = 0; i < keys.length; i++) {
          youtubeApp.additionalData[keys[i]] = sanitized[keys[i]];
        }
        if (youtubeApp.state === "running") {
          youtubeApp.pid = youtubeApp.pid || "run";
        }
        youtubeApp.lastStateChangeAt = Date.now();
        helpers.setCorsHeaders(req, res);
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("OK");
      });
      return true;
    }

    if (method === "POST" && (pathname === "/apps/YouTube/run/hide" || pathname === "/dial/apps/YouTube/run/hide")) {
      if (youtubeApp.state !== "running" && youtubeApp.state !== "hidden") {
        helpers.setCorsHeaders(req, res);
        res.writeHead(404);
        res.end();
        return true;
      }
      setAppState("hidden");
      onEvent("info", "DIAL hid YouTube");
      helpers.setCorsHeaders(req, res);
      res.writeHead(200);
      res.end();
      return true;
    }

    if (method === "DELETE" && (pathname === "/apps/YouTube/run" || pathname === "/dial/apps/YouTube/run")) {
      if (youtubeApp.state !== "running" && youtubeApp.state !== "hidden") {
        helpers.setCorsHeaders(req, res);
        res.writeHead(404);
        res.end();
        return true;
      }
      setAppState("stopped");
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

  function getLastLaunchPayload() {
    if (!lastLaunchPayload) return null;
    return {
      rawBody: lastLaunchPayload.rawBody,
      params: clonePlainObject(lastLaunchPayload.params),
      timestamp: lastLaunchPayload.timestamp,
    };
  }

  function getWarmState() {
    return {
      state: youtubeApp.state,
      pid: youtubeApp.pid,
      launchCount: youtubeApp.launchCount,
      lastStateChangeAt: youtubeApp.lastStateChangeAt,
      additionalData: clonePlainObject(youtubeApp.additionalData),
      lastLaunchPayload: getLastLaunchPayload(),
    };
  }

  return {
    DIAL_ST: DIAL_ST,
    deviceUuid: deviceUuid,
    startSsdp: startSsdp,
    stopSsdp: stopSsdp,
    announceAlive: announceAlive,
    handleHttpRequest: handleHttpRequest,
    setAppState: setAppState,
    getLastLaunchPayload: getLastLaunchPayload,
    getWarmState: getWarmState,
    getSsdpPort: function () { return ssdpActivePort; },
    isSsdpBound: function () { return ssdpBound; },
    getYouTubeApp: function () { return youtubeApp; },
    selectLocationIpForRemote: selectLocationIpForRemote,
    getNonInternalIpv4Interfaces: getNonInternalIpv4Interfaces,
  };
}

module.exports = {
  DIAL_ST: DIAL_ST,
  MAX_DIAL_BODY_BYTES: MAX_DIAL_BODY_BYTES,
  parseFormBody: parseFormBody,
  isPrivateLanIp: isPrivateLanIp,
  validateDialRequestHeaders: validateDialRequestHeaders,
  sanitizeDialLaunchParams: sanitizeDialLaunchParams,
  escapeXml: escapeXml,
  createDialServer: createDialServer,
};
