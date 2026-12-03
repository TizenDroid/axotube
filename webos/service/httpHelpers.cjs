// Shared ES5 / Node 4-safe HTTP, CORS, and body helpers for webOS companion service.
"use strict";

var fs = require("fs");
var os = require("os");
var path = require("path");
var httpUtils = require("../../service/shared/httpUtils.cjs");
var fsUtils = require("../../service/shared/fsUtils.cjs");
var applyCorsHeaders = httpUtils.applyCorsHeaders;
var readJson = fsUtils.readJson;

var MAX_BODY_BYTES = 64 * 1024;

function acceptsGzip(req) {
  var ae = req && req.headers && req.headers["accept-encoding"];
  if (!ae) return false;
  var str = String(ae);
  if (/(?:^|,|\s)gzip\s*;\s*q\s*=\s*0(?:\.0+)?(?:\s|,|$)/i.test(str)) return false;
  return /(?:^|,|\s)gzip(?:;|\s|,|$)/i.test(str);
}

function readServiceVersion(baseDir) {
  var pkg = readJson(path.join(baseDir || __dirname, "package.json"));
  if (pkg && typeof pkg.version === "string" && pkg.version) return pkg.version;
  return "1.0.0";
}

function isSafeInt(val) {
  return (
    typeof val === "number" &&
    isFinite(val) &&
    Math.floor(val) === val &&
    Math.abs(val) <= 9007199254740991
  );
}

function resolveStoreDir(preferredDir, baseDir) {
  if (preferredDir) {
    try {
      fs.accessSync(preferredDir, fs.W_OK);
      return preferredDir;
    } catch (e) {}
  }
  var fallback = baseDir || __dirname;
  try {
    fs.accessSync(fallback, fs.W_OK);
    return fallback;
  } catch (e) {
    return os.tmpdir();
  }
}

function setCorsHeaders(req, res) {
  applyCorsHeaders(res, {
    origin: "*",
    methods: "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS",
    headers: "Content-Type, Authorization, X-Axotube-Token",
  });
}

function sendJson(req, res, statusCode, payload) {
  setCorsHeaders(req, res);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function sendXml(req, res, statusCode, xml, extraHeaders) {
  setCorsHeaders(req, res);
  var headers = { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "no-store" };
  if (extraHeaders) {
    var keys = Object.keys(extraHeaders);
    for (var i = 0; i < keys.length; i++) headers[keys[i]] = extraHeaders[keys[i]];
  }
  res.writeHead(statusCode, headers);
  res.end(xml);
}

function readRawBody(req, callback) {
  var chunks = [];
  var total = 0;
  var settled = false;
  function finish(err, body) {
    if (settled) return;
    settled = true;
    callback(err, body);
  }
  req.on("data", function (chunk) {
    if (settled) return;
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      var err = new Error("Payload too large");
      err.status = 413;
      finish(err, null);
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", function () {
    finish(null, Buffer.concat(chunks).toString("utf8"));
  });
  req.on("error", function (err) {
    err.status = 400;
    finish(err, null);
  });
}

function readJsonBody(req, callback) {
  readRawBody(req, function (err, raw) {
    if (err) return callback(err, null);
    var trimmed = String(raw || "").trim();
    if (!trimmed) return callback(null, {});
    try {
      callback(null, JSON.parse(trimmed));
    } catch (parseErr) {
      var bad = new Error("Invalid JSON");
      bad.status = 400;
      callback(bad, null);
    }
  });
}

module.exports = {
  MAX_BODY_BYTES: MAX_BODY_BYTES,
  acceptsGzip: acceptsGzip,
  readServiceVersion: readServiceVersion,
  isSafeInt: isSafeInt,
  resolveStoreDir: resolveStoreDir,
  setCorsHeaders: setCorsHeaders,
  sendJson: sendJson,
  sendXml: sendXml,
  readRawBody: readRawBody,
  readJsonBody: readJsonBody,
};
