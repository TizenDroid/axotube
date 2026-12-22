"use strict";

// Locates acorn for the build scripts.
//
// acorn lives in the per-package dependency sets (mods/ or service/), because
// the repository root has no installed dependencies in CI. Jobs that only
// assemble prebuilt output (the npm bundle publish and the Android installer)
// never run `npm ci`, so they pass { optional: true } and skip the parse.

const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");

function loadAcorn(options) {
  const optional = Boolean(options && options.optional);
  const candidates = [
    path.join(ROOT, "node_modules", "acorn"),
    path.join(ROOT, "mods", "node_modules", "acorn"),
    path.join(ROOT, "service", "node_modules", "acorn"),
    "acorn",
  ];
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch (err) {
      if (err.code !== "MODULE_NOT_FOUND") throw err;
    }
  }
  if (optional) return null;
  throw new Error(
    "acorn is not installed. Run `npm ci --prefix mods` (or --prefix service) first.",
  );
}

module.exports = loadAcorn;
