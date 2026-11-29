#!/usr/bin/env node
"use strict";

// Generates a webOS Homebrew Channel repository directory (packages.json,
// index.json, org.axotube.tv.manifest.json, and icon.png) from a built .ipk
// and manifest.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const args = {
    ipk: null,
    manifest: null,
    outDir: path.join(ROOT, "webos-repo"),
    repo: "TizenDroid/axotube",
    tag: null,
    ipkUrl: null,
    pagesBaseUrl: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === "--ipk" && next) { args.ipk = next; i++; }
    else if (flag === "--manifest" && next) { args.manifest = next; i++; }
    else if (flag === "--out-dir" && next) { args.outDir = next; i++; }
    else if (flag === "--repo" && next) { args.repo = next; i++; }
    else if (flag === "--tag" && next) { args.tag = next; i++; }
    else if (flag === "--ipk-url" && next) { args.ipkUrl = next; i++; }
    else if (flag === "--pages-base-url" && next) { args.pagesBaseUrl = next; i++; }
  }
  return args;
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function buildWebosRepo(options) {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const appInfo = JSON.parse(fs.readFileSync(path.join(ROOT, "webos", "appinfo.json"), "utf8"));

  const version = appInfo.version || rootPkg.version;
  const appId = appInfo.id || "org.axotube.tv";
  const title = appInfo.title || "AxoTube";
  const description =
    appInfo.appDescription ||
    "Ad-free YouTube TV client with SponsorBlock, DeArrow, quality controls, and themes.";

  const ipkPath = path.resolve(
    options.ipk || path.join(ROOT, "release", `AxoTube-webOS-${version}.ipk`),
  );
  if (!fs.existsSync(ipkPath)) {
    throw new Error(`IPK file not found: ${ipkPath}`);
  }

  const repo = options.repo || "TizenDroid/axotube";
  const tag = options.tag || `v${version}`;
  const ipkFileName = path.basename(ipkPath);
  const sha256 = sha256File(ipkPath);

  let existingManifest = {};
  if (options.manifest && fs.existsSync(options.manifest)) {
    existingManifest = JSON.parse(fs.readFileSync(options.manifest, "utf8"));
  }

  const ipkUrl =
    options.ipkUrl ||
    `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(ipkFileName)}`;

  const [owner, repoName] = repo.split("/");
  const pagesBaseUrl = (
    options.pagesBaseUrl ||
    `https://${String(owner || "tizendroid").toLowerCase()}.github.io/${repoName || "axotube"}`
  ).replace(/\/+$/, "");

  const iconUri = `${pagesBaseUrl}/icon.png`;
  const manifestFileName = `${appId}.manifest.json`;
  const manifestUri = `${pagesBaseUrl}/${manifestFileName}`;

  const manifest = Object.assign({}, existingManifest, {
    id: appId,
    version: version,
    type: appInfo.type || existingManifest.type || "web",
    title: title,
    appDescription: existingManifest.appDescription || description,
    iconUri: iconUri,
    sourceUrl: `https://github.com/${repo}`,
    rootRequired: false,
    ipkUrl: ipkUrl,
    ipkHash: { sha256: sha256 },
  });

  const pkgEntry = {
    id: appId,
    title: title,
    description: manifest.appDescription,
    iconUri: iconUri,
    manifestUri: manifestUri,
    manifest: manifest,
  };

  const repoFeed = {
    paging: {
      page: 1,
      count: 1,
      maxPage: 1,
      itemsTotal: 1,
    },
    packages: [pkgEntry],
  };

  const outDir = path.resolve(options.outDir || path.join(ROOT, "webos-repo"));
  fs.mkdirSync(outDir, { recursive: true });

  const iconSrc = path.join(ROOT, "webos", "largeIcon.png");
  if (fs.existsSync(iconSrc)) {
    fs.copyFileSync(iconSrc, path.join(outDir, "icon.png"));
  }

  const manifestJson = JSON.stringify(manifest, null, 2) + "\n";
  const feedJson = JSON.stringify(repoFeed, null, 2) + "\n";

  fs.writeFileSync(path.join(outDir, manifestFileName), manifestJson, "utf8");
  fs.writeFileSync(path.join(outDir, "packages.json"), feedJson, "utf8");
  fs.writeFileSync(path.join(outDir, "index.json"), feedJson, "utf8");

  return {
    outDir,
    manifestPath: path.join(outDir, manifestFileName),
    packagesPath: path.join(outDir, "packages.json"),
    indexPath: path.join(outDir, "index.json"),
    manifest,
    repoFeed,
  };
}

if (require.main === module) {
  try {
    const result = buildWebosRepo(parseArgs(process.argv.slice(2)));
    console.log(
      `[build-webos-repo] Wrote ${result.packagesPath}, ${result.indexPath}, and ${result.manifestPath}`,
    );
  } catch (err) {
    console.error("[build-webos-repo] Error:", err.message);
    process.exit(1);
  }
}

module.exports = { buildWebosRepo };
