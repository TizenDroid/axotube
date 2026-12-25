#!/usr/bin/env node
"use strict";

// Purges jsDelivr CDN cache URLs for AxoTube's GitHub web-config assets and
// npm bundle assets (including all on-demand chunks from shared/chunks.json).
// Used by both .github/workflows/purge-jsdelivr.yml and .github/workflows/ci.yml.

const fs = require("fs");
const path = require("path");
const https = require("https");

const ROOT = path.resolve(__dirname, "..");

const GH_ASSETS = [
  "service/web/config.css",
  "service/web/config.js",
  "service/web/config-ui.json",
];

const STATIC_NPM_ASSETS = [
  "package.json",
  "dist/userScript.js",
  "dist/userScript.legacy.js",
  "dist/userScript.modern.js",
  "dist/early.js",
  "dist/service-core.js",
  "dist/service-core.json",
];

function parseArgs(argv) {
  const opts = {
    tag: process.env.INPUT_TAG || process.env.RELEASE_TAG || "",
    version: "",
    pkg: "",
    repo: process.env.GITHUB_REPOSITORY || "TizenDroid/axotube",
    purgeNpm: process.env.PURGE_NPM !== "false",
    purgeGh: process.env.PURGE_GH !== "false",
    dryRun: false,
    retries: 3,
    retryDelayMs: 2000,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--npm-only") {
      opts.purgeNpm = true;
      opts.purgeGh = false;
    } else if (arg === "--gh-only") {
      opts.purgeNpm = false;
      opts.purgeGh = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--tag" && argv[i + 1]) {
      opts.tag = argv[++i];
    } else if (arg === "--version" && argv[i + 1]) {
      opts.version = argv[++i];
    } else if (arg === "--pkg" && argv[i + 1]) {
      opts.pkg = argv[++i];
    } else if (arg === "--repo" && argv[i + 1]) {
      opts.repo = argv[++i];
    }
  }
  return opts;
}

function buildPurgePaths(opts) {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const chunksManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "shared", "chunks.json"), "utf8"));

  const version = opts.version || (opts.tag ? opts.tag.replace(/^v/, "") : rootPkg.version);
  const tag = opts.tag || `v${version}`;
  const pkgName = opts.pkg || rootPkg.bundlePackage || rootPkg.name;
  const chunkAssets = (chunksManifest.chunks || []).map((c) => `dist/chunks/${c.id}.js`);
  const npmAssets = [...STATIC_NPM_ASSETS, ...chunkAssets];

  const paths = [];
  if (opts.purgeGh) {
    for (const ref of [tag, "main"]) {
      for (const asset of GH_ASSETS) {
        paths.push(`gh/${opts.repo}@${ref}/${asset}`);
      }
    }
  }
  if (opts.purgeNpm) {
    for (const ver of [version, "latest"]) {
      for (const asset of npmAssets) {
        paths.push(`npm/${pkgName}@${ver}/${asset}`);
      }
    }
  }
  return { tag, version, pkgName, paths };
}

function requestOnce(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 15000 }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode || 0));
    });
    req.on("timeout", () => {
      req.destroy(new Error("Request timed out"));
    });
    req.on("error", reject);
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function purgeUrlWithRetry(url, retries, retryDelayMs) {
  let lastErr = null;
  let lastCode = 0;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const code = await requestOnce(url);
      lastCode = code;
      if (code > 0 && code < 400) {
        return { ok: true, code };
      }
      lastErr = new Error(`HTTP ${code}`);
    } catch (err) {
      lastErr = err;
    }
    if (attempt < retries) {
      await delay(retryDelayMs);
    }
  }
  return { ok: false, code: lastCode, error: lastErr ? lastErr.message : "unknown error" };
}

function appendStepSummary(lines) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  fs.appendFileSync(summaryPath, lines.join("\n") + "\n", "utf8");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { tag, paths } = buildPurgePaths(opts);

  if (paths.length === 0) {
    console.log("Both purge_gh and purge_npm are false; nothing to purge.");
    appendStepSummary([`### jsDelivr Cache Purge (${tag}) - skipped (both purge_gh and purge_npm disabled)`]);
    return;
  }

  if (opts.dryRun) {
    for (const p of paths) {
      console.log(`DRY-RUN https://purge.jsdelivr.net/${p}`);
    }
    console.log(`Dry run complete: ${paths.length} URL(s).`);
    return;
  }

  let purged = 0;
  let failures = 0;
  for (const p of paths) {
    const url = `https://purge.jsdelivr.net/${p}`;
    const res = await purgeUrlWithRetry(url, opts.retries, opts.retryDelayMs);
    if (res.ok) {
      console.log(`Purged (${res.code}): ${url}`);
      purged += 1;
    } else {
      console.error(`::error::jsDelivr purge failed (${res.error}): ${url}`);
      failures += 1;
    }
  }

  appendStepSummary([
    `### jsDelivr Cache Purge (${tag})`,
    `- Purged: ${purged}`,
    `- Failed: ${failures}`,
  ]);

  if (failures > 0) {
    console.error(`::error::${failures} jsDelivr purge request(s) failed.`);
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`::error::${err && err.message ? err.message : err}`);
    process.exit(1);
  });
}

module.exports = { parseArgs, buildPurgePaths };
