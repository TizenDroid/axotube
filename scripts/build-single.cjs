#!/usr/bin/env node
"use strict";

// Builds a single-file debug bundle (dist/userScript.single.js) for quick PC testing
// in DevTools or Tampermonkey without running a local chunk server.
// Chunks are prepended so they register on window.__AXOTUBE_CHUNKS__ before
// userScript boots — chunkLoader skips all network/<script> fetches automatically.

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");
const CHUNKS_DIR = path.join(DIST, "chunks");

const CHUNK_NAMES = [
  "settings",
  "subtitles",
  "modals",
  "audio-mode",
  "watch",
  "no-translation",
  "live-chat",
  "gif-comments",
];

const useLegacy = process.argv.includes("--legacy");
const outArgIdx = process.argv.indexOf("--output");
const outPath =
  outArgIdx !== -1 && process.argv[outArgIdx + 1]
    ? path.resolve(process.cwd(), process.argv[outArgIdx + 1])
    : path.join(DIST, useLegacy ? "userScript.single.legacy.js" : "userScript.single.js");

const mainBundle = path.join(DIST, useLegacy ? "userScript.legacy.js" : "userScript.modern.js");

if (!fs.existsSync(mainBundle)) {
  console.error(`Missing ${path.relative(ROOT, mainBundle)} — run "npm run build:mods" first.`);
  process.exit(1);
}

const parts = [
  `// AxoTube single-file PC debug bundle (${useLegacy ? "legacy ES5" : "modern ES2020"})`,
  `// Pre-registers all ${CHUNK_NAMES.length} chunks on window.__AXOTUBE_CHUNKS__ before booting.`,
  `window.__AXOTUBE_CHUNKS__ = window.__AXOTUBE_CHUNKS__ || {};`,
];

for (const name of CHUNK_NAMES) {
  const chunkFile = path.join(CHUNKS_DIR, `${name}.js`);
  if (!fs.existsSync(chunkFile)) {
    console.error(`Missing chunk ${path.relative(ROOT, chunkFile)} — run "npm run build:mods" first.`);
    process.exit(1);
  }
  parts.push(`/* --- chunk: ${name} --- */\n${fs.readFileSync(chunkFile, "utf8").trim()};`);
}

parts.push(`/* --- main bundle: ${path.basename(mainBundle)} --- */\n${fs.readFileSync(mainBundle, "utf8").trim()};`);

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, parts.join("\n\n") + "\n", "utf8");

const bytes = fs.statSync(outPath).size;
console.log(
  `Built ${path.relative(ROOT, outPath)} (${(bytes / 1024).toFixed(1)} KB, ${CHUNK_NAMES.length} chunks inlined)`
);
