// Stages the LG webOS Homebrew app directory under webos/dist/:
//   webos/dist/appinfo.json                         (version synced from root package.json)
//   webos/dist/index.html
//   webos/dist/index.js                             (verified strict ES5)
//   webos/dist/icon.png
//   webos/dist/largeIcon.png
//   webos/dist/splash.png
//   webos/dist/webOSUserScripts/userScript.js        (webOS-only tree-shaken ES5)
//   webos/dist/webOSUserScripts/userScript.legacy.js (webOS-only tree-shaken ES5)
//   webos/dist/webOSUserScripts/userScript.modern.js (webOS-only tree-shaken ES2020)
//
// Supports --platform=<webos|all> (default: webos).
"use strict";

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const WEBOS_SRC = path.join(ROOT, "webos");
const WEBOS_DIST = path.join(WEBOS_SRC, "dist");
const WEBOS_SERVICE_SRC = path.join(WEBOS_SRC, "service");
const WEBOS_SERVICE_DIST = path.join(WEBOS_SRC, "dist-service");
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

function parsePlatformArg(argv, defaultPlatform) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.indexOf("--platform=") === 0) return arg.slice("--platform=".length).trim();
    if (arg === "--platform" && argv[i + 1]) return String(argv[i + 1]).trim();
  }
  return defaultPlatform;
}

const TARGET_PLATFORM = parsePlatformArg(process.argv.slice(2), "webos");

function fail(message) {
  throw new Error(message);
}

function assertEcma(file, ecmaVersion) {
  const acorn = require(path.join(ROOT, "scripts", "lib", "load-acorn.cjs"))();
  try {
    acorn.parse(fs.readFileSync(file, "utf8"), { ecmaVersion: ecmaVersion });
  } catch (err) {
    fail(path.relative(ROOT, file) + " is not ES" + ecmaVersion + ": " + err.message);
  }
}

function assertEs5(file) {
  assertEcma(file, 5);
}

function resolveModsDir(platform) {
  if (platform === "all") return path.join(ROOT, "dist");
  const outDir = path.join(ROOT, "dist", "platforms", platform);
  const cmd = process.platform === "win32" ? (process.env.ComSpec || "cmd.exe") : "npm";
  const cmdArgs = process.platform === "win32"
    ? ["/d", "/s", "/c", "npm.cmd", "run", "build", "--prefix", "mods"]
    : ["run", "build", "--prefix", "mods"];
  execFileSync(cmd, cmdArgs, {
    cwd: ROOT,
    stdio: "inherit",
    env: Object.assign({}, process.env, {
      AXOTUBE_PLATFORM: platform,
      AXOTUBE_OUT_DIR: outDir,
    }),
  });
  return outDir;
}

const modsOutDir = resolveModsDir(TARGET_PLATFORM);
const builtLegacy = path.join(modsOutDir, "userScript.legacy.js");
const builtUserScript = builtLegacy;
const builtModern = path.join(modsOutDir, "userScript.modern.js");
if (!fs.existsSync(builtUserScript)) {
  fail("Build did not produce " + path.relative(ROOT, builtUserScript) + "; run `npm run build:mods` first");
}

const staticFiles = ["index.html", "index.js", "icon.png", "largeIcon.png", "splash.png"];
for (const name of staticFiles) {
  const srcPath = path.join(WEBOS_SRC, name);
  if (!fs.existsSync(srcPath)) {
    fail("Missing webOS source asset: webos/" + name);
  }
}

const appinfoPath = path.join(WEBOS_SRC, "appinfo.json");
if (!fs.existsSync(appinfoPath)) {
  fail("Missing webos/appinfo.json");
}

// Two test files run this script concurrently (node --test runs files in parallel), and the
// build deletes webos/dist and refills it. Without a lock one run reads the dist the other is
// rewriting, which shows up as "webOS dist missing webOSUserScripts/userScript.js" during
// packaging. Serialise the destructive section across processes; a lock older than 10 minutes
// is from a crashed run and is replaced.
const BUILD_LOCK = path.join(WEBOS_SRC, ".build.lock");

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch (err) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      // Busy wait on runtimes without Atomics.
    }
  }
}

function acquireBuildLock() {
  const deadline = Date.now() + 180000;
  for (;;) {
    try {
      const fd = fs.openSync(BUILD_LOCK, "wx");
      fs.writeSync(fd, String(process.pid));
      return fd;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      try {
        if (Date.now() - fs.statSync(BUILD_LOCK).mtimeMs > 600000) {
          fs.rmSync(BUILD_LOCK, { force: true });
          continue;
        }
      } catch (statErr) {
        if (statErr.code === "ENOENT") continue;
      }
      if (Date.now() > deadline) {
        fail("Timed out waiting for another build-webos.js run to finish");
      }
      sleepSync(150);
    }
  }
}

const buildLockFd = acquireBuildLock();
process.on("exit", function () {
  try {
    fs.closeSync(buildLockFd);
  } catch (err) {
    // already closed
  }
  try {
    fs.rmSync(BUILD_LOCK, { force: true });
  } catch (err) {
    // best effort
  }
});

fs.rmSync(WEBOS_DIST, { recursive: true, force: true });
fs.mkdirSync(path.join(WEBOS_DIST, "webOSUserScripts"), { recursive: true });

for (const name of staticFiles) {
  fs.copyFileSync(path.join(WEBOS_SRC, name), path.join(WEBOS_DIST, name));
}

const appinfo = JSON.parse(fs.readFileSync(appinfoPath, "utf8"));
appinfo.version = VERSION;
fs.writeFileSync(path.join(WEBOS_DIST, "appinfo.json"), JSON.stringify(appinfo, null, 2) + "\n", "utf8");

// Inline all 6 chunks into webOSUserScripts/userScript*.js so LG webOS never fails
// to open Settings or watch features due to YouTube's strict HTTPS CSP or mixed-content
// blocking <script src="http://127.0.0.1:8090/chunks/..."> on https://www.youtube.com/tv.
const WEBOS_INLINE_CHUNKS = [
  "settings",
  "subtitles",
  "modals",
  "audio-mode",
  "watch",
  "no-translation",
  "live-chat",
  "gif-comments",
];
function inlineWebosChunks(mainBundlePath) {
  const chunksDir = path.join(modsOutDir, "chunks");
  const parts = [
    "window.__AXOTUBE_CHUNKS__ = window.__AXOTUBE_CHUNKS__ || {};",
  ];
  for (let i = 0; i < WEBOS_INLINE_CHUNKS.length; i++) {
    const name = WEBOS_INLINE_CHUNKS[i];
    const chunkPath = path.join(chunksDir, name + ".js");
    if (!fs.existsSync(chunkPath)) {
      fail("Missing webOS chunk for inlining: " + path.relative(ROOT, chunkPath));
    }
    assertEs5(chunkPath);
    parts.push("/* --- webos inline chunk: " + name + " --- */\n" + fs.readFileSync(chunkPath, "utf8").trim() + ";");
  }
  parts.push("/* --- main bundle --- */\n" + fs.readFileSync(mainBundlePath, "utf8").trim() + ";");
  return parts.join("\n\n") + "\n";
}

const destUserScript = path.join(WEBOS_DIST, "webOSUserScripts", "userScript.js");
fs.writeFileSync(destUserScript, inlineWebosChunks(builtUserScript), "utf8");
assertEs5(destUserScript);

if (fs.existsSync(builtLegacy)) {
  const destLegacy = path.join(WEBOS_DIST, "webOSUserScripts", "userScript.legacy.js");
  fs.writeFileSync(destLegacy, inlineWebosChunks(builtLegacy), "utf8");
  assertEs5(destLegacy);
}
if (fs.existsSync(builtModern)) {
  const destModern = path.join(WEBOS_DIST, "webOSUserScripts", "userScript.modern.js");
  fs.writeFileSync(destModern, inlineWebosChunks(builtModern), "utf8");
  assertEcma(destModern, 2020);
}

assertEs5(path.join(WEBOS_DIST, "index.js"));

console.log(
  "staged webOS Homebrew app " + appinfo.id + " " + VERSION + " (" + TARGET_PLATFORM + ") -> webos/dist/",
);
const serviceIndexSrc = path.join(WEBOS_SERVICE_SRC, "index.js");
const servicePkgSrc = path.join(WEBOS_SERVICE_SRC, "package.json");
const serviceDescSrc = path.join(WEBOS_SERVICE_SRC, "services.json");
const builtWebConfigPage = path.join(ROOT, "service", "webConfigPage.js");
for (const reqFile of [serviceIndexSrc, servicePkgSrc, serviceDescSrc]) {
  if (!fs.existsSync(reqFile)) {
    fail("Missing webOS service source file: " + path.relative(ROOT, reqFile));
  }
}
if (!fs.existsSync(builtWebConfigPage)) {
  fail("Missing service/webConfigPage.js; run `node scripts/build-web-pages.cjs` first");
}
fs.rmSync(WEBOS_SERVICE_DIST, { recursive: true, force: true });
fs.mkdirSync(WEBOS_SERVICE_DIST, { recursive: true });
const servicePkg = JSON.parse(fs.readFileSync(servicePkgSrc, "utf8"));
servicePkg.version = VERSION;
fs.writeFileSync(path.join(WEBOS_SERVICE_DIST, "package.json"), JSON.stringify(servicePkg, null, 2) + "\n", "utf8");
fs.copyFileSync(serviceDescSrc, path.join(WEBOS_SERVICE_DIST, "services.json"));
const destServiceIndex = path.join(WEBOS_SERVICE_DIST, "index.js");
const svcCmd = process.platform === "win32" ? (process.env.ComSpec || "cmd.exe") : "npm";
const svcArgs = process.platform === "win32"
  ? ["/d", "/s", "/c", "npm.cmd", "run", "build", "--prefix", "service"]
  : ["run", "build", "--prefix", "service"];
execFileSync(svcCmd, svcArgs, {
  cwd: ROOT,
  stdio: "inherit",
  env: Object.assign({}, process.env, { AXOTUBE_SERVICE_TARGET: "webos" }),
});
if (!fs.existsSync(destServiceIndex)) {
  fail("Rollup build did not produce " + path.relative(ROOT, destServiceIndex));
}
const destWebConfigPage = path.join(WEBOS_SERVICE_DIST, "webConfigPage.js");
fs.copyFileSync(builtWebConfigPage, destWebConfigPage);
assertEs5(serviceIndexSrc);
assertEs5(destServiceIndex);
assertEs5(destWebConfigPage);
const builtChunksDir = path.join(modsOutDir, "chunks");
const webosServiceChunksDir = path.join(WEBOS_SERVICE_DIST, "chunks");
const EXPECTED_CHUNKS = ["settings.js", "subtitles.js", "modals.js", "audio-mode.js", "watch.js", "no-translation.js", "live-chat.js", "gif-comments.js"];
fs.mkdirSync(webosServiceChunksDir, { recursive: true });
for (const chunkName of EXPECTED_CHUNKS) {
  const srcChunk = path.join(builtChunksDir, chunkName);
  if (!fs.existsSync(srcChunk)) fail("Build did not produce " + path.relative(ROOT, srcChunk));
  const dstChunk = path.join(webosServiceChunksDir, chunkName);
  fs.copyFileSync(srcChunk, dstChunk);
  assertEs5(dstChunk);
}

console.log("staged webOS companion service " + servicePkg.name + " " + VERSION + " -> webos/dist-service/");
