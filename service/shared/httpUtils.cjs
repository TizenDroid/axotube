// Shared Node 4-safe HTTP buffer and CORS header helpers for AxoTube service.
"use strict";

var CORS_HEADERS = {
  ORIGIN: "Access-Control-Allow-Origin",
  METHODS: "Access-Control-Allow-Methods",
  HEADERS: "Access-Control-Allow-Headers",
  CREDENTIALS: "Access-Control-Allow-Credentials",
  EXPOSE_HEADERS: "Access-Control-Expose-Headers",
  VARY: "Vary",
};

function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  var s = String(value);
  if (typeof Buffer.from === "function") {
    try {
      return Buffer.from(s, "utf8");
    } catch (e) {}
  }
  return new Buffer(s, "utf8");
}

function applyCorsHeaders(res, options) {
  if (!res || typeof res.setHeader !== "function") return;
  var opts = options || {};
  var origin = opts.origin !== undefined && opts.origin !== null ? opts.origin : "*";
  res.setHeader(CORS_HEADERS.ORIGIN, origin);
  if (opts.methods) {
    res.setHeader(CORS_HEADERS.METHODS, opts.methods);
  }
  if (opts.headers) {
    res.setHeader(CORS_HEADERS.HEADERS, opts.headers);
  }
  if (opts.exposeHeaders) {
    res.setHeader(CORS_HEADERS.EXPOSE_HEADERS, opts.exposeHeaders);
  }
  if (opts.credentials) {
    res.setHeader(CORS_HEADERS.CREDENTIALS, "true");
  }
  if (opts.varyOrigin) {
    res.setHeader(CORS_HEADERS.VARY, "Origin");
  }
}

module.exports = {
  CORS_HEADERS: CORS_HEADERS,
  toBuffer: toBuffer,
  applyCorsHeaders: applyCorsHeaders,
};
