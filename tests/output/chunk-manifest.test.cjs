"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const acorn = require("acorn");

const ROOT = path.resolve(__dirname, "..", "..");
const { getChunks, getChunkIds } = require("../../scripts/lib/chunks.cjs");

test("shared/chunks.json is valid and every entry exists and builds as ES5", () => {
  const chunks = getChunks();
  assert.ok(chunks.length >= 8, "expected semantic chunks in shared/chunks.json");
  const seen = new Set();

  for (const chunk of chunks) {
    assert.match(chunk.id, /^[a-z0-9-]+$/);
    assert.ok(!seen.has(chunk.id), `duplicate chunk id: ${chunk.id}`);
    seen.add(chunk.id);

    const entryPath = path.join(ROOT, "mods", chunk.entry);
    assert.ok(fs.existsSync(entryPath), `missing chunk entry: ${chunk.entry}`);

    const builtPath = path.join(ROOT, "dist", "chunks", `${chunk.id}.js`);
    assert.ok(fs.existsSync(builtPath), `missing built chunk: dist/chunks/${chunk.id}.js`);

    const code = fs.readFileSync(builtPath, "utf8");
    assert.doesNotThrow(() => acorn.parse(code, { ecmaVersion: 5, sourceType: "script" }));
    assert.ok(
      code.length <= chunk.budgetKiB * 1024,
      `chunk ${chunk.id} (${(code.length / 1024).toFixed(1)} KiB) exceeds budget ${chunk.budgetKiB} KiB`,
    );
  }
});

test("chunks are semantically isolated (no grab-bag packing in gif-comments or no-translation)", () => {
  const gifEntry = fs.readFileSync(path.join(ROOT, "mods", "chunks", "gifComments.entry.js"), "utf8");
  assert.ok(!gifEntry.includes("mostReplayedHeatmap"), "gif-comments must not bundle heatmap");
  assert.ok(!gifEntry.includes("cleanWatchOverlay"), "gif-comments must not bundle cleanWatchOverlay");
  assert.ok(!gifEntry.includes("sponsorblock/submitter"), "gif-comments must not bundle sponsorblock submitter");

  const noTransEntry = fs.readFileSync(path.join(ROOT, "mods", "chunks", "noTranslation.entry.js"), "utf8");
  assert.ok(!noTransEntry.includes("scrollBoost"), "no-translation must not bundle scrollBoost");
  assert.ok(!noTransEntry.includes("exitLifecycle"), "no-translation must not bundle exitLifecycle");
  assert.ok(!noTransEntry.includes("voiceCapability"), "no-translation must not bundle voiceCapability");

  const ids = getChunkIds();
  assert.ok(ids.includes("watch-extras"), "expected watch-extras semantic chunk");
  assert.ok(ids.includes("tv-enhancements"), "expected tv-enhancements semantic chunk");
});

test("watchLazy.js is readable and routes sponsorBlockSubmitter through watch chunk", () => {
  const src = fs.readFileSync(path.join(ROOT, "mods", "chunks", "watchLazy.js"), "utf8");
  assert.ok(!src.includes('"gif-comments"'), "watchLazy.js must not secretly load gif-comments");
  assert.ok(src.includes('var CHUNK_ID = "watch"'));
});
