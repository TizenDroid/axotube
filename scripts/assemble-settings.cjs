#!/usr/bin/env node
"use strict";

// Assembles settings-manifest.json from per-section files under settings/.
// Edit settings/<section>.json (or settings/meta.json), then run `npm run build`
// or `node scripts/assemble-settings.cjs` to regenerate settings-manifest.json.
//
// Usage:
//   node scripts/assemble-settings.cjs          # write settings-manifest.json
//   node scripts/assemble-settings.cjs --check  # fail if out of sync

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SETTINGS_DIR = path.join(ROOT, "settings");
const OUT_FILE = path.join(ROOT, "settings-manifest.json");

function assemble() {
  const metaPath = path.join(SETTINGS_DIR, "meta.json");
  if (!fs.existsSync(metaPath)) {
    throw new Error("Missing settings/meta.json");
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  const sectionOrder = (meta.sections || []).map((s) => s.id);
  const files = fs.readdirSync(SETTINGS_DIR).filter((f) => f.endsWith(".json") && f !== "meta.json");

  // Deterministic order: declared sections first, then any extra files sorted alphabetically.
  const orderedFiles = [];
  const seenFiles = new Set();
  for (const id of sectionOrder) {
    const f = `${id}.json`;
    if (files.includes(f)) {
      orderedFiles.push(f);
      seenFiles.add(f);
    }
  }
  for (const f of files.sort()) {
    if (!seenFiles.has(f)) orderedFiles.push(f);
  }

  const settings = {};
  for (const file of orderedFiles) {
    const expectedSection = file.replace(/\.json$/, "");
    const chunk = JSON.parse(fs.readFileSync(path.join(SETTINGS_DIR, file), "utf8"));
    for (const [key, entry] of Object.entries(chunk)) {
      if (Object.prototype.hasOwnProperty.call(settings, key)) {
        throw new Error(`Duplicate setting key "${key}" found in settings/${file}`);
      }
      if (entry.section && entry.section !== expectedSection) {
        throw new Error(
          `Setting "${key}" in settings/${file} declares section "${entry.section}" (expected "${expectedSection}")`,
        );
      }
      settings[key] = entry;
    }
  }

  return {
    schemaVersion: meta.schemaVersion,
    storageKey: meta.storageKey,
    legacyStorageKey: meta.legacyStorageKey,
    sections: meta.sections,
    themePresetColors: meta.themePresetColors,
    settings,
    migrations: meta.migrations,
  };
}

function main() {
  const checkOnly = process.argv.includes("--check");
  const assembled = assemble();
  const rendered = JSON.stringify(assembled, null, 2) + "\n";

  if (checkOnly) {
    if (!fs.existsSync(OUT_FILE)) {
      console.error("[assemble-settings] FAIL: settings-manifest.json is missing.");
      process.exit(1);
    }
    const existing = JSON.parse(fs.readFileSync(OUT_FILE, "utf8"));
    const existingNorm = JSON.stringify(existing, null, 2) + "\n";
    if (existingNorm !== rendered) {
      console.error(
        "[assemble-settings] FAIL: settings-manifest.json is out of sync with settings/*.json. Run `node scripts/assemble-settings.cjs`.",
      );
      process.exit(1);
    }
    console.log(
      `[assemble-settings] OK: ${Object.keys(assembled.settings).length} settings synced across ${assembled.sections.length} sections.`,
    );
    return;
  }

  fs.writeFileSync(OUT_FILE, rendered, "utf8");
  console.log(
    `[assemble-settings] Wrote settings-manifest.json (${Object.keys(assembled.settings).length} settings from settings/*.json).`,
  );
}

if (require.main === module) {
  main();
}

module.exports = { assemble };
