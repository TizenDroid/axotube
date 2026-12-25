"use strict";
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");

function readRel(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function readProxyAll() {
  return [
    "service/proxy.js",
    "service/proxy/authHeaders.js",
    "service/proxy/attestation.js",
    "service/proxy/rewrite.js",
    "service/proxy/rewriteCache.js",
    "service/proxy/bundleServe.js",
    "service/proxy/timedtextGuard.js",
    "service/routes/updates.js",
    "service/routes/diagnostics.js",
  ]
    .map(readRel)
    .join("\n");
}

function readServiceAll() {
  return [
    "service/service.js",
    "service/routes/auth.js",
    "service/routes/config.js",
    "service/routes/diagnostics.js",
    "service/routes/preview.js",
  ]
    .map(readRel)
    .join("\n");
}

module.exports = { readProxyAll, readServiceAll };
