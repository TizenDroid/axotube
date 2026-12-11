"use strict";
// Verifies shared/host-protocol.json against BOTH the Node service
// (service/service.js + service/routes/* + service/proxy.js + service/proxy/*)
// and Android (LocalProxy.java + ControlServer.java).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const protocol = JSON.parse(read("shared/host-protocol.json"));
const nodeService = [
  "service/service.js",
  "service/routes/auth.js",
  "service/routes/config.js",
  "service/routes/diagnostics.js",
  "service/routes/preview.js",
].map(read).join("\n");
const nodeProxy = [
  "service/proxy.js",
  "service/proxy/authHeaders.js",
  "service/proxy/rewrite.js",
  "service/proxy/bundleServe.js",
  "service/routes/updates.js",
  "service/routes/diagnostics.js",
].map(read).join("\n");
const androidProxy = read("android/app/src/main/java/org/axotube/tv/LocalProxy.java");
const androidControl = read("android/app/src/main/java/org/axotube/tv/ControlServer.java");

test("shared/host-protocol.json declares canonical ports, hosts, headers, and endpoints", () => {
  assert.equal(protocol.protocolVersion, 1);
  assert.equal(protocol.ports.control, 8090);
  assert.equal(protocol.ports.proxy, 8081);
  assert.deepEqual(protocol.cookieCorsHosts, ["www.youtube.com", "youtube.com", "s.youtube.com", "suggestqueries-clients6.youtube.com", "youtubei-att.googleapis.com"]);
  for (const h of ["x-goog-authuser", "cookie", "authorization"]) {
    assert.ok(protocol.forwardedHeaders.includes(h), `missing forwarded header ${h}`);
  }
  const requiredEndpoints = [
    "/axotube/config",
    "/axotube/diagnostics",
    "/axotube/update/status",
    "/axotube/update/check",
    "/axotube/update/apply",
    "/axotube/bundle/status",
    "/api/stats/watchtime",
    "/api/stats/playback",
    "/ptracking",
  ];
  for (const ep of requiredEndpoints) {
    assert.ok(protocol.endpoints[ep], `protocol missing endpoint ${ep}`);
  }
});

test("Node service/service.js + service/proxy.js implement every host-protocol.json endpoint and header rule", () => {
  // Control endpoints
  assert.ok(nodeService.includes("/axotube/config"), "service.js must handle /axotube/config");
  assert.ok(nodeService.includes("/api/config"), "service.js must handle /api/config");
  assert.ok(nodeService.includes("/api/diagnostics"), "service.js must handle /api/diagnostics");

  // Proxy endpoints
  for (const route of [
    "/axotube/diagnostics",
    "/axotube/update/status",
    "/axotube/update/check",
    "/axotube/update/apply",
    "/axotube/bundle/status",
  ]) {
    assert.ok(nodeProxy.includes(route), `service/proxy.js must handle ${route}`);
  }

  // Account stats & ptracking credential forwarding
  assert.ok(nodeProxy.includes("/api/stats/"), "service/proxy.js must match /api/stats/*");
  assert.ok(nodeProxy.includes("/ptracking"), "service/proxy.js must match /ptracking");
  assert.ok(nodeProxy.includes("x-goog-authuser"), "service/proxy.js must forward x-goog-authuser");
  for (const host of protocol.cookieCorsHosts) {
    assert.ok(nodeProxy.includes(host), `service/proxy.js COOKIE_CORS_HOSTS missing ${host}`);
  }
});

test("Android LocalProxy.java + ControlServer.java implement every host-protocol.json endpoint and header rule", () => {
  // Control endpoints
  assert.ok(androidControl.includes("/axotube/config"), "ControlServer.java must handle /axotube/config");
  assert.ok(androidControl.includes("/api/config"), "ControlServer.java must handle /api/config");

  // Proxy endpoints
  for (const route of [
    "/axotube/diagnostics",
    "/axotube/update/status",
    "/axotube/update/check",
    "/axotube/update/apply",
    "/axotube/bundle/status",
  ]) {
    assert.ok(androidProxy.includes(route), `LocalProxy.java must handle ${route}`);
  }

  // Account stats & ptracking credential forwarding
  assert.ok(androidProxy.includes("/api/stats/"), "LocalProxy.java must match /api/stats/*");
  assert.ok(androidProxy.includes("/ptracking"), "LocalProxy.java must match /ptracking");
  assert.ok(androidProxy.includes("x-goog-authuser"), "LocalProxy.java must forward x-goog-authuser");
  for (const host of protocol.cookieCorsHosts) {
    assert.ok(androidProxy.includes(host), `LocalProxy.java COOKIE_CORS_HOSTS missing ${host}`);
  }
});
