"use strict";

// Strict ES5 / Node 4 compatible QR endpoint for clean tracking-free YouTube share links.
// Validates a strict https://youtu.be/<11-char-videoId> allowlist so it cannot be abused
// as an open QR oracle.
var urlMod = require("url");
var qrcodeLib = require("qrcode-npm");

var CLEAN_SHARE_URL_RE = /^https:\/\/youtu\.be\/([A-Za-z0-9_-]{11})$/;

function isValidCleanShareUrl(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  return CLEAN_SHARE_URL_RE.test(rawUrl);
}

function generateShareQrGif(rawUrl) {
  if (!isValidCleanShareUrl(rawUrl)) return null;
  try {
    var qr = qrcodeLib.qrcode(4, "M");
    qr.addData(rawUrl);
    qr.make();
    var match = qr.createImgTag(8, 8).match(/src="data:image\/gif;base64,([^"]+)"/);
    return match ? Buffer.from(match[1], "base64") : null;
  } catch (err) {
    return null;
  }
}

function readUrlParam(req) {
  if (req && req.query && typeof req.query.url === "string") {
    return req.query.url;
  }
  if (req && typeof req.url === "string") {
    var parsed = urlMod.parse(req.url, true);
    if (parsed && parsed.query && typeof parsed.query.url === "string") {
      return parsed.query.url;
    }
  }
  return "";
}

function handleQrRequest(req, res) {
  var targetUrl = readUrlParam(req);
  if (!isValidCleanShareUrl(targetUrl)) {
    if (typeof res.status === "function" && typeof res.json === "function") {
      res.status(400).json({
        ok: false,
        error: "Invalid url: only clean https://youtu.be/<11-char-id> URLs are allowed"
      });
    } else {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({
        ok: false,
        error: "Invalid url: only clean https://youtu.be/<11-char-id> URLs are allowed"
      }));
    }
    return;
  }

  var gif = generateShareQrGif(targetUrl);
  if (!gif) {
    if (typeof res.status === "function" && typeof res.json === "function") {
      res.status(500).json({ ok: false, error: "QR generation failed" });
    } else {
      res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "QR generation failed" }));
    }
    return;
  }

  if (typeof res.setHeader === "function") {
    res.setHeader("Cache-Control", "public, max-age=3600");
  }
  if (typeof res.type === "function" && typeof res.send === "function") {
    res.type("image/gif").send(gif);
  } else {
    res.writeHead(200, {
      "Content-Type": "image/gif",
      "Cache-Control": "public, max-age=3600"
    });
    res.end(gif);
  }
}

function mountQrRoutes(app) {
  app.get("/api/qr", handleQrRequest);
}

module.exports = {
  CLEAN_SHARE_URL_RE: CLEAN_SHARE_URL_RE,
  isValidCleanShareUrl: isValidCleanShareUrl,
  generateShareQrGif: generateShareQrGif,
  handleQrRequest: handleQrRequest,
  mountQrRoutes: mountQrRoutes
};
