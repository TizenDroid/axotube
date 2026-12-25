#!/usr/bin/env node
"use strict";

// Fast single-file (or multi-file) strict ES5 syntax validator using Acorn.
// Usage: node scripts/check-es5.cjs <file1.js> [file2.js ...]

const fs = require("fs");
const path = require("path");
const acorn = require("acorn");

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("Usage: node scripts/check-es5.cjs <file1.js> [file2.js ...]");
  process.exit(1);
}

let failed = 0;
for (const file of files) {
  const abs = path.resolve(process.cwd(), file);
  if (!fs.existsSync(abs)) {
    console.error(`FAIL ${file}: file not found`);
    failed += 1;
    continue;
  }
  const src = fs.readFileSync(abs, "utf8");
  try {
    acorn.parse(src, { ecmaVersion: 5, sourceType: "script" });
    console.log(`OK   ${file}`);
  } catch (err) {
    const line = err && err.loc ? err.loc.line : 1;
    const col = err && err.loc ? err.loc.column : 0;
    console.error(`FAIL ${file}:${line}:${col} - ${err.message}`);
    failed += 1;
  }
}

if (failed > 0) {
  process.exit(1);
}
