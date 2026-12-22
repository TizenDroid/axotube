"use strict";

// Shared loader for shared/chunks.json so build, packaging, lint, and CI scripts
// never hardcode or duplicate chunk lists.

const fs = require("fs");
const path = require("path");

const ROOT_DIR = path.resolve(__dirname, "..", "..");
const CHUNKS_MANIFEST_PATH = path.join(ROOT_DIR, "shared", "chunks.json");

function loadChunkManifest(rootDir) {
  const filePath = rootDir
    ? path.join(rootDir, "shared", "chunks.json")
    : CHUNKS_MANIFEST_PATH;
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!raw || !Array.isArray(raw.chunks) || raw.chunks.length === 0) {
    throw new Error("shared/chunks.json must define a non-empty chunks array");
  }
  return raw;
}

function getChunks(rootDir) {
  return loadChunkManifest(rootDir).chunks;
}

function getChunkIds(rootDir) {
  return getChunks(rootDir).map((c) => c.id);
}

function getChunkFileNames(rootDir) {
  return getChunks(rootDir).map((c) => `${c.id}.js`);
}

function getPrewarmChunkIds(rootDir) {
  return getChunks(rootDir)
    .filter((c) => c.prewarm)
    .map((c) => c.id);
}

module.exports = {
  CHUNKS_MANIFEST_PATH,
  loadChunkManifest,
  getChunks,
  getChunkIds,
  getChunkFileNames,
  getPrewarmChunkIds,
};
