// The Android app re-implements the Node proxy and control server in Java
// (LocalProxy.java, ControlServer.java). This test keeps the two in step: the same
// routes, the same allowed upstream hosts, the same ports, and the same bundle
// package name. If one side changes and the other does not, this fails.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const JAVA = "android/app/src/main/java/org/axotube/tv";

// The text from a named declaration to its closing "};" or "));" (whichever comes first).
function block(text, name) {
  const start = text.indexOf(name);
  assert.ok(start >= 0, name + " not found");
  const close = [text.indexOf("};", start), text.indexOf("));", start)].filter((i) => i >= 0);
  return text.slice(start, Math.min(...close) + 2);
}

const quoted = (text, re) => new Set([...text.matchAll(re)].map((m) => m[1]));

const PROXY_SOURCES = [
  "service/proxy.js",
  "service/proxy/authHeaders.js",
  "service/proxy/bundleServe.js",
  "service/routes/updates.js",
  "service/routes/diagnostics.js",
];

const CONTROL_SOURCES = [
  "service/service.js",
  "service/routes/auth.js",
  "service/routes/config.js",
  "service/routes/diagnostics.js",
  "service/routes/preview.js",
];

test("upstream host allowlist matches between proxy.js and LocalProxy.java", () => {
  const authSrc = read("service/proxy/authHeaders.js");
  const js = quoted(block(authSrc, "EXACT_CORS_HOSTS"), /["']([a-z0-9.-]+)["']\s*:/g);
  const java = quoted(block(read(JAVA + "/LocalProxy.java"), "CORS_HOSTS"), /"([a-z0-9.-]+)"/g);
  assert.ok(js.size >= 5, "JS host list parsed");
  assert.deepEqual([...java].sort(), [...js].sort());
});

// Routes only the Tizen build has: the debugger launch (SDB and CDP do not exist on
// Android), the diagnostics page and data, and the plain-text/QR export of the report.
// Anything else must match the Android side.
const TIZEN_ONLY_PROXY_ROUTES = [
  "/axotube/launch/next",
  "/axotube/launch/reset",
  "/axotube/diagnostics.txt",
  "/axotube/diagnostics/qr",
  "/axotube/diagnostics/apis",
  "/axotube/service/restart",
];
const TIZEN_ONLY_CONTROL_ROUTES = ["/api/launch", "/api/diagnostics", "/api/diagnostics/export", "/api/diagnostics/qr"];

test("proxy routes match between proxy.js and LocalProxy.java", () => {
  const proxyCombined = PROXY_SOURCES.map(read).join("\n");
  const normalize = (r) => r.replace(/\/+$/, "");
  const js = new Set(
    [...quoted(proxyCombined, /app\.(?:get|post|use)\(["'](\/axotube\/[a-zA-Z0-9/.]+)["']/g)].map(normalize),
  );
  // The launch routes are mounted by the launcher, in its own file.
  for (const route of quoted(read("service/cdp/launcher.js"), /"(\/axotube\/[a-zA-Z0-9/.]+)"/g)) {
    js.add(normalize(route));
  }
  const java = new Set(
    [...quoted(read(JAVA + "/LocalProxy.java"), /"(\/axotube\/[a-zA-Z0-9/.]+)"/g)].map(normalize),
  );
  assert.ok(js.has("/axotube/health"), "JS proxy routes parsed");
  assert.ok(js.has("/axotube/chunks"), "JS proxy serves /axotube/chunks");
  assert.ok(java.has("/axotube/chunks"), "Android LocalProxy serves /axotube/chunks");
  for (const route of TIZEN_ONLY_PROXY_ROUTES) assert.ok(js.has(route), route + " is in the Tizen proxy");
  for (const route of TIZEN_ONLY_PROXY_ROUTES) js.delete(route);
  assert.deepEqual([...java].sort(), [...js].sort());
});

test("control server routes match between service.js and ControlServer.java", () => {
  const controlCombined = CONTROL_SOURCES.map(read).join("\n");
  const js = quoted(controlCombined, /app\.(?:get|post)\(["'](\/api\/[a-z/-]+)["']/g);
  const java = quoted(read(JAVA + "/ControlServer.java"), /"(\/api\/[a-z\/-]+)"/g);
  assert.ok(js.has("/api/pairing-code"), "JS control routes parsed");
  for (const route of TIZEN_ONLY_CONTROL_ROUTES) assert.ok(js.has(route), route + " is in the Tizen service");
  for (const route of TIZEN_ONLY_CONTROL_ROUTES) js.delete(route);
  assert.deepEqual([...java].sort(), [...js].sort());
});

test("both sides use the same ports", () => {
  assert.match(read("service/proxy.js"), /PORT\s*=\s*8081/);
  assert.match(read(JAVA + "/LocalProxy.java"), /PORT = 8081/);
  assert.match(read("service/service.js"), /PORT = 8090/);
  assert.match(read(JAVA + "/ControlServer.java"), /DEFAULT_PORT = 8090/);
});

test("the bundle package name is one value across root, WGT and APK", () => {
  const name = JSON.parse(read("package.json")).bundlePackage;
  assert.equal(name, "axotube");
  assert.match(read("service/bundleUpdates.cjs"), new RegExp("DEFAULT_PACKAGE = '" + name + "'"));
  assert.match(read(JAVA + "/BundleStore.java"), new RegExp('NPM_CDN = "https://cdn.jsdelivr.net/npm/' + name + '"'));
});
