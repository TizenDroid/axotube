// Stages the LG webOS Homebrew app directory under webos/dist/:
//   webos/dist/appinfo.json                  (version synced from root package.json)
//   webos/dist/index.html
//   webos/dist/index.js                      (verified strict ES5)
//   webos/dist/icon.png
//   webos/dist/largeIcon.png
//   webos/dist/splash.png
//   webos/dist/webOSUserScripts/userScript.js (copied from dist/userScript.js, verified strict ES5)
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const WEBOS_SRC = path.join(ROOT, "webos");
const WEBOS_DIST = path.join(WEBOS_SRC, "dist");
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

function fail(message) {
  throw new Error(message);
}

function assertEs5(file) {
  const acorn = require(path.join(ROOT, "mods", "node_modules", "acorn"));
  try {
    acorn.parse(fs.readFileSync(file, "utf8"), { ecmaVersion: 5 });
  } catch (err) {
    fail(path.relative(ROOT, file) + " is not ES5: " + err.message);
  }
}

const builtUserScript = path.join(ROOT, "dist", "userScript.js");
if (!fs.existsSync(builtUserScript)) {
  fail("Root build did not produce dist/userScript.js; run `npm run build:mods` first");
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

fs.rmSync(WEBOS_DIST, { recursive: true, force: true });
fs.mkdirSync(path.join(WEBOS_DIST, "webOSUserScripts"), { recursive: true });

for (const name of staticFiles) {
  fs.copyFileSync(path.join(WEBOS_SRC, name), path.join(WEBOS_DIST, name));
}

const appinfo = JSON.parse(fs.readFileSync(appinfoPath, "utf8"));
appinfo.version = VERSION;
fs.writeFileSync(path.join(WEBOS_DIST, "appinfo.json"), JSON.stringify(appinfo, null, 2) + "\n", "utf8");

const destUserScript = path.join(WEBOS_DIST, "webOSUserScripts", "userScript.js");
fs.copyFileSync(builtUserScript, destUserScript);

assertEs5(path.join(WEBOS_DIST, "index.js"));
assertEs5(destUserScript);

console.log("staged webOS Homebrew app " + appinfo.id + " " + VERSION + " -> webos/dist/");
