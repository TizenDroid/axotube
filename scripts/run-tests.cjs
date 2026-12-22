#!/usr/bin/env node
"use strict";

// Tiered test runner for AxoTube:
//   Tier 1: npm run test:lint       (fast static lint + i18n + version sync)
//   Tier 2a: npm run test:unit      (tests/unit/*.test.cjs, CI)
//   Tier 2b: npm run test:output    (tests/output/*.test.cjs, CI)
//   Tier 3: npm run test:playwright (tests/playwright/*.test.cjs, local-only)
//   Tier 4: npm run test:tv         (scripts/tv-smoke-check.cjs, local-only)

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

function parseTier(argv) {
  for (const arg of argv) {
    if (arg.startsWith("--tier=")) return arg.slice("--tier=".length).trim().toLowerCase();
  }
  return "unit";
}

function listTests(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".test.cjs"))
    .sort()
    .map((f) => path.join(dir, f));
}

function main() {
  const argv = process.argv.slice(2);
  const tier = parseTier(argv);
  const extraFilters = argv.filter((a) => !a.startsWith("--tier="));

  const tierDirs = {
    unit: [path.join(ROOT, "tests", "unit")],
    output: [path.join(ROOT, "tests", "output")],
    playwright: [path.join(ROOT, "tests", "playwright")],
    ci: [path.join(ROOT, "tests", "unit"), path.join(ROOT, "tests", "output")],
    all: [
      path.join(ROOT, "tests", "unit"),
      path.join(ROOT, "tests", "output"),
      path.join(ROOT, "tests", "playwright"),
    ],
  };

  if (!tierDirs[tier]) {
    console.error(`[run-tests] Unknown tier "${tier}". Expected: unit, output, playwright, ci, all`);
    process.exit(1);
  }

  let files = tierDirs[tier].flatMap(listTests);
  if (extraFilters.length > 0) {
    files = files.filter((f) =>
      extraFilters.some((pat) => path.basename(f).toLowerCase().includes(pat.toLowerCase())),
    );
  }

  if (files.length === 0) {
    console.error(`[run-tests] No test files matched for tier="${tier}"`);
    process.exit(1);
  }

  const env = { ...process.env };
  if (tier === "playwright") {
    env.AXOTUBE_RUN_PLAYWRIGHT = "1";
    delete env.AXOTUBE_SKIP_PLAYWRIGHT;
  } else if (tier !== "all") {
    env.AXOTUBE_SKIP_PLAYWRIGHT = "1";
  }

  console.log(`[test:${tier}] Running ${files.length} test file(s)...`);
  try {
    execFileSync(process.execPath, ["--test", ...files], {
      cwd: ROOT,
      stdio: "inherit",
      env,
    });
  } catch (err) {
    process.exit(err && typeof err.status === "number" ? err.status : 1);
  }
}

if (require.main === module) {
  main();
}
