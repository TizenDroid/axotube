// Assembles the standalone WGT's page bundles and service.
//
//   standalone/userscript/        Tizen-only tree-shaken page bundles (userScript.js, userScript.legacy.js, userScript.modern.js, early.js, version.json)
//   standalone/service/dist/      index.js            loader: chooses the service to run
//                                 core.js             the standalone service itself
//                                 version.json        the version shipped in this WGT
//                                 service-core.json   checksum manifest for the CDN copy
//
// Supports --platform=<tizen|all> (default: tizen) so standalone WGT ships
// Tizen-only tree-shaken bundles without webOS or Android platform modules.
"use strict";

const { execFileSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const STANDALONE = path.join(ROOT, "standalone");
const SERVICE_DIST = path.join(STANDALONE, "service", "dist");
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const MIN_CORE_BYTES = 80 * 1000;

function parsePlatformArg(argv, defaultPlatform) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.indexOf("--platform=") === 0) return arg.slice("--platform=".length).trim();
    if (arg === "--platform" && argv[i + 1]) return String(argv[i + 1]).trim();
  }
  return defaultPlatform;
}

const TARGET_PLATFORM = parsePlatformArg(process.argv.slice(2), "tizen");

function fail(message) {
  throw new Error(message);
}

// Everything that runs on the TV's Node 4 runtime or Chromium 47 must be ES5.
// acorn comes from mods/, which the build already installs.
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

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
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

// 1. Page bundles (legacy ES5 + modern ES2020 + compat userScript.js + early.js).
const modsOutDir = resolveModsDir(TARGET_PLATFORM);
const builtUserScriptLegacy = path.join(modsOutDir, "userScript.legacy.js");
const builtUserScript = builtUserScriptLegacy;
const builtUserScriptModern = path.join(modsOutDir, "userScript.modern.js");
const builtEarly = path.join(modsOutDir, "early.js");
const builtService = path.join(ROOT, "dist", "service.js");
for (const file of [builtUserScript, builtUserScriptLegacy, builtUserScriptModern, builtEarly, builtService]) {
  if (!fs.existsSync(file)) fail("Build did not produce " + path.relative(ROOT, file));
}

fs.mkdirSync(path.join(STANDALONE, "userscript"), { recursive: true });
fs.copyFileSync(builtUserScript, path.join(STANDALONE, "userscript", "userScript.js"));
fs.copyFileSync(builtUserScriptLegacy, path.join(STANDALONE, "userscript", "userScript.legacy.js"));
fs.copyFileSync(builtUserScriptModern, path.join(STANDALONE, "userscript", "userScript.modern.js"));
fs.copyFileSync(builtEarly, path.join(STANDALONE, "userscript", "early.js"));
const builtChunksDir = path.join(modsOutDir, "chunks");
const standaloneChunksDir = path.join(STANDALONE, "userscript", "chunks");
const EXPECTED_CHUNKS = ["settings.js", "subtitles.js", "modals.js", "audio-mode.js", "watch.js", "no-translation.js", "live-chat.js", "gif-comments.js"];
fs.rmSync(standaloneChunksDir, { recursive: true, force: true });
fs.mkdirSync(standaloneChunksDir, { recursive: true });
for (const chunkName of EXPECTED_CHUNKS) {
  const srcChunk = path.join(builtChunksDir, chunkName);
  if (!fs.existsSync(srcChunk)) fail("Build did not produce " + path.relative(ROOT, srcChunk));
  const dstChunk = path.join(standaloneChunksDir, chunkName);
  fs.copyFileSync(srcChunk, dstChunk);
  assertEs5(dstChunk);
}
fs.writeFileSync(
  path.join(STANDALONE, "userscript", "version.json"),
  JSON.stringify({ version: VERSION, platform: TARGET_PLATFORM }, null, 2) + "\n",
);
console.log("copied " + TARGET_PLATFORM + " page bundles " + VERSION + " -> standalone/userscript/");

// 2. The core: the whole standalone service, built by the root build.
const core = path.join(SERVICE_DIST, "core.js");
if (!fs.existsSync(core)) fail("Root build did not produce standalone/service/dist/core.js");
const coreBytes = fs.readFileSync(core);
if (coreBytes.length < MIN_CORE_BYTES) fail("core.js is too small to be the full service");
const coreText = coreBytes.toString("utf8");
if (/require\(["']node-fetch["']\)/.test(coreText)) {
  fail("core.js still requires node-fetch; run: npm ci --prefix service");
}
if (!coreText.includes("maxHeaderSize:5242880")) {
  fail("core.js is missing the maxHeaderSize patch; rebuild with npm ci --prefix service");
}
assertEs5(core);

// 3. The loader becomes index.js, the file the Tizen service entry runs.
// Copy Node 4 shared helpers required by loader.js alongside index.js.
fs.copyFileSync(path.join(ROOT, "service", "loader.js"), path.join(SERVICE_DIST, "index.js"));
assertEs5(path.join(SERVICE_DIST, "index.js"));
const serviceSharedSrc = path.join(ROOT, "service", "shared");
const serviceSharedDst = path.join(SERVICE_DIST, "shared");
fs.rmSync(serviceSharedDst, { recursive: true, force: true });
fs.mkdirSync(serviceSharedDst, { recursive: true });
for (const helperName of fs.readdirSync(serviceSharedSrc)) {
  if (!helperName.endsWith(".cjs")) continue;
  const srcHelper = path.join(serviceSharedSrc, helperName);
  const dstHelper = path.join(serviceSharedDst, helperName);
  fs.copyFileSync(srcHelper, dstHelper);
  assertEs5(dstHelper);
}

// 4. The version this WGT ships, read by the loader to compare with downloads.
fs.writeFileSync(
  path.join(SERVICE_DIST, "version.json"),
  JSON.stringify({ version: VERSION }, null, 2) + "\n",
);

// 5. The checksum manifest published beside service-core.js.
const coreDigest = sha256(coreBytes);
const manifest = {
  version: VERSION,
  file: "service-core.js",
  versionedFile: "service-core-" + VERSION + "-" + coreDigest.slice(0, 8) + ".js",
  bytes: coreBytes.length,
  sha256: coreDigest,
};
fs.writeFileSync(path.join(SERVICE_DIST, "service-core.json"), JSON.stringify(manifest, null, 2) + "\n");

for (const file of [
  path.join(STANDALONE, "userscript", "early.js"),
  path.join(STANDALONE, "userscript", "userScript.js"),
  path.join(STANDALONE, "userscript", "userScript.legacy.js"),
]) {
  assertEs5(file);
}
assertEcma(path.join(STANDALONE, "userscript", "userScript.modern.js"), 2020);

console.log("loader: standalone/service/dist/index.js");
console.log("core: standalone/service/dist/core.js (" + coreBytes.length + " bytes, sha256 " + manifest.sha256.slice(0, 12) + ")");
console.log("standalone build " + VERSION + " (" + TARGET_PLATFORM + ") is current");
