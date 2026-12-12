#!/usr/bin/env node
"use strict";

// Reads `version` from root package.json and syncs it into:
//   - standalone/config.xml (version="...")
//   - standalone/service/package.json ("version": "...")
//   - webos/appinfo.json ("version": "...")
//   - webos/service/package.json ("version": "...")
//   - mods/package-lock.json (packages[".."].version and/or packages["node_modules/axotube"].version)
//
// Pass `--check` to verify all files match package.json without modifying them
// (exits non-zero on any mismatch).

const fs = require("fs");
const path = require("path");

const DEFAULT_ROOT = path.resolve(__dirname, "..");

function readRootVersion(rootDir) {
  const pkgPath = path.join(rootDir, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  if (!pkg.version || typeof pkg.version !== "string") {
    throw new Error("Root package.json is missing a valid string 'version'");
  }
  return pkg.version.trim();
}

function extractXmlVersion(xmlText) {
  const match = xmlText.match(/(<widget\b[^>]*\bversion=")([^"]+)(")/);
  return match ? match[2] : null;
}

function replaceXmlVersion(xmlText, version) {
  const regex = /(<widget\b[^>]*\bversion=")([^"]+)(")/;
  if (!regex.test(xmlText)) {
    throw new Error("Could not locate <widget ... version=\"...\"> in standalone/config.xml");
  }
  return xmlText.replace(regex, `$1${version}$3`);
}

function replaceJsonVersion(jsonText, version) {
  const parsed = JSON.parse(jsonText);
  parsed.version = version;
  const trailingNewline = jsonText.endsWith("\n") ? "\n" : "";
  return JSON.stringify(parsed, null, 2) + trailingNewline;
}

function checkVersion(rootDir) {
  const root = rootDir || DEFAULT_ROOT;
  const expected = readRootVersion(root);
  const mismatches = [];

  const xmlRel = "standalone/config.xml";
  const xmlPath = path.join(root, xmlRel);
  const xmlVer = extractXmlVersion(fs.readFileSync(xmlPath, "utf8"));
  if (xmlVer !== expected) {
    mismatches.push({ file: xmlRel, found: xmlVer, expected });
  }

  for (const rel of ["standalone/service/package.json", "webos/appinfo.json", "webos/service/package.json"]) {
    const full = path.join(root, rel);
    if (rel === "webos/service/package.json" && !fs.existsSync(full)) continue;
    const data = JSON.parse(fs.readFileSync(full, "utf8"));
    if (data.version !== expected) {
      mismatches.push({ file: rel, found: data.version || null, expected });
    }
  }

  const modsLockRel = "mods/package-lock.json";
  const modsLockPath = path.join(root, modsLockRel);
  if (fs.existsSync(modsLockPath)) {
    const lockData = JSON.parse(fs.readFileSync(modsLockPath, "utf8"));
    const pkgs = lockData && lockData.packages;
    if (pkgs && pkgs[".."] && typeof pkgs[".."].version === "string" && pkgs[".."].version !== expected) {
      mismatches.push({ file: `${modsLockRel} (packages[".."].version)`, found: pkgs[".."].version, expected });
    }
    if (
      pkgs &&
      pkgs["node_modules/axotube"] &&
      typeof pkgs["node_modules/axotube"].version === "string" &&
      pkgs["node_modules/axotube"].version !== expected
    ) {
      mismatches.push({
        file: `${modsLockRel} (packages["node_modules/axotube"].version)`,
        found: pkgs["node_modules/axotube"].version,
        expected,
      });
    }
  }

  return { expected, ok: mismatches.length === 0, mismatches };
}

function syncVersion(rootDir) {
  const root = rootDir || DEFAULT_ROOT;
  const expected = readRootVersion(root);
  const updated = [];

  const xmlRel = "standalone/config.xml";
  const xmlPath = path.join(root, xmlRel);
  const xmlOrig = fs.readFileSync(xmlPath, "utf8");
  const xmlNext = replaceXmlVersion(xmlOrig, expected);
  if (xmlNext !== xmlOrig) {
    fs.writeFileSync(xmlPath, xmlNext, "utf8");
    updated.push(xmlRel);
  }

  for (const rel of ["standalone/service/package.json", "webos/appinfo.json", "webos/service/package.json"]) {
    const full = path.join(root, rel);
    if (rel === "webos/service/package.json" && !fs.existsSync(full)) continue;
    const orig = fs.readFileSync(full, "utf8");
    const parsed = JSON.parse(orig);
    if (parsed.version !== expected) {
      fs.writeFileSync(full, replaceJsonVersion(orig, expected), "utf8");
      updated.push(rel);
    }
  }

  const modsLockRel = "mods/package-lock.json";
  const modsLockPath = path.join(root, modsLockRel);
  if (fs.existsSync(modsLockPath)) {
    const lockOrig = fs.readFileSync(modsLockPath, "utf8");
    const lockParsed = JSON.parse(lockOrig);
    const pkgs = lockParsed && lockParsed.packages;
    let changed = false;
    if (pkgs && pkgs[".."] && typeof pkgs[".."].version === "string" && pkgs[".."].version !== expected) {
      pkgs[".."].version = expected;
      changed = true;
    }
    if (
      pkgs &&
      pkgs["node_modules/axotube"] &&
      typeof pkgs["node_modules/axotube"].version === "string" &&
      pkgs["node_modules/axotube"].version !== expected
    ) {
      pkgs["node_modules/axotube"].version = expected;
      changed = true;
    }
    if (changed) {
      const trailingNewline = lockOrig.endsWith("\n") ? "\n" : "";
      fs.writeFileSync(modsLockPath, JSON.stringify(lockParsed, null, 2) + trailingNewline, "utf8");
      updated.push(modsLockRel);
    }
  }

  return { expected, updated };
}

if (require.main === module) {
  const checkOnly = process.argv.includes("--check");
  try {
    if (checkOnly) {
      const res = checkVersion(DEFAULT_ROOT);
      if (!res.ok) {
        console.error(`[sync-version] Version mismatch (package.json is ${res.expected}):`);
        for (const m of res.mismatches) {
          console.error(`  - ${m.file}: found "${m.found}", expected "${m.expected}"`);
        }
        process.exit(1);
      }
      console.log(`[sync-version] All manifests match version ${res.expected}.`);
    } else {
      const res = syncVersion(DEFAULT_ROOT);
      if (res.updated.length === 0) {
        console.log(`[sync-version] Already in sync at ${res.expected}.`);
      } else {
        console.log(`[sync-version] Synced ${res.updated.join(", ")} to ${res.expected}.`);
      }
    }
  } catch (err) {
    console.error("[sync-version] Error:", err.message);
    process.exit(1);
  }
}

module.exports = { checkVersion, syncVersion };
