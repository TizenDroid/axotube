#!/usr/bin/env node
"use strict";

// i18n integrity & multi-locale parity checker.
// 1. Verifies mods/translations/resources/en.json is valid JSON with non-empty strings.
// 2. Verifies every static t("...") key referenced in mods/ (without an explicit fallback
//    string) exists in en.json.
// 3. For any additional locale file in mods/translations/resources/*.json (e.g. de.json),
//    enforces 100% key parity and {{placeholder}} parity against en.json.

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const RESOURCES_DIR = path.join(ROOT, "mods", "translations", "resources");
const EN_PATH = path.join(RESOURCES_DIR, "en.json");
const MODS_DIR = path.join(ROOT, "mods");

function flattenKeys(obj, prefix, out) {
  for (const key of Object.keys(obj)) {
    const full = prefix ? `${prefix}.${key}` : key;
    const val = obj[key];
    if (val && typeof val === "object" && !Array.isArray(val)) {
      flattenKeys(val, full, out);
    } else {
      out.set(full, val);
    }
  }
  return out;
}

function extractPlaceholders(str) {
  if (typeof str !== "string") return [];
  const matches = [];
  const re = /\{\{\s*([\w.]+)\s*\}\}/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    matches.push(m[1]);
  }
  return [...new Set(matches)].sort();
}

function walkJsFiles(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "resources") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      out.push(full);
    }
  }
  return out;
}

function runCheck() {
  const errors = [];

  if (!fs.existsSync(EN_PATH)) {
    throw new Error(`Missing base translation file: ${path.relative(ROOT, EN_PATH)}`);
  }

  const enData = JSON.parse(fs.readFileSync(EN_PATH, "utf8"));
  const enKeys = flattenKeys(enData, "", new Map());

  for (const [k, v] of enKeys.entries()) {
    if (typeof v !== "string") {
      errors.push(`en.json key "${k}" must be a string (got ${typeof v})`);
    }
  }

  // Scan mods/**/*.js for static t("key") calls that do NOT provide a string fallback
  // (calls like t(entry.labelKey, entry.label) or t("foo", "Fallback") are intentionally allowed).
  const jsFiles = walkJsFiles(MODS_DIR, []);
  const callRe = /(?:^|[^\w.$])t\(\s*(["'])([a-zA-Z0-9_.-]+)\1\s*(,\s*([^)]*))?\)/g;

  for (const file of jsFiles) {
    const rel = path.relative(ROOT, file).replace(/\\/g, "/");
    if (rel === "mods/translations/t.js") continue;
    const src = fs.readFileSync(file, "utf8");
    let m;
    while ((m = callRe.exec(src)) !== null) {
      const key = m[2];
      const secondArg = (m[4] || "").trim();
      // Skip if caller explicitly passes a string fallback or defaultValue object
      const hasFallback =
        /^["'`]/.test(secondArg) ||
        secondArg.includes("defaultValue") ||
        secondArg.includes(".label") ||
        secondArg.includes(".description");
      if (!enKeys.has(key) && !hasFallback) {
        errors.push(`${rel}: missing translation key "${key}" in en.json`);
      }
    }
  }

  // Check any additional locale files (e.g. de.json when added) for key + placeholder parity
  const localeFiles = fs
    .readdirSync(RESOURCES_DIR)
    .filter((f) => f.endsWith(".json") && f !== "en.json")
    .sort();

  for (const fileName of localeFiles) {
    const locPath = path.join(RESOURCES_DIR, fileName);
    const locData = JSON.parse(fs.readFileSync(locPath, "utf8"));
    const locKeys = flattenKeys(locData, "", new Map());

    for (const [k, enVal] of enKeys.entries()) {
      if (!locKeys.has(k)) {
        errors.push(`${fileName}: missing key "${k}"`);
        continue;
      }
      const locVal = locKeys.get(k);
      if (typeof locVal !== "string") {
        errors.push(`${fileName}: key "${k}" must be a string`);
        continue;
      }
      const enPh = extractPlaceholders(enVal).join(",");
      const locPh = extractPlaceholders(locVal).join(",");
      if (enPh !== locPh) {
        errors.push(`${fileName}: placeholder mismatch for "${k}" (en=[${enPh}], ${fileName}=[${locPh}])`);
      }
    }
    for (const k of locKeys.keys()) {
      if (!enKeys.has(k)) {
        errors.push(`${fileName}: extra key "${k}" not present in en.json`);
      }
    }
  }

  if (errors.length > 0) {
    console.error(`[check-i18n] FAILED (${errors.length} issue${errors.length === 1 ? "" : "s"}):`);
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `[check-i18n] OK: ${enKeys.size} keys in en.json, ${localeFiles.length} additional locale(s) checked.`,
  );
}

if (require.main === module) {
  runCheck();
}

module.exports = { runCheck, flattenKeys, extractPlaceholders };
