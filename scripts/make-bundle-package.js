// Assembles the npm package the WGT and APK read through jsDelivr. Run after the
// root build. CI publishes it (see .github/workflows/ci.yml); publishing by hand
// is `npm publish bundle-pkg --access public` after this script.
//
// The name comes from the root package.json "bundlePackage" field. The WGT
// (service/bundleUpdates.cjs) and the APK (BundleStore.java) must use the same
// name; tests/proxy-parity.test.cjs checks that.
// The version comes from the root package.json, so the CDN's @latest always
// matches the release being shipped.
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "bundle-pkg");
const DIST = path.join(ROOT, "dist");
const rootManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const NAME = rootManifest.bundlePackage;
if (!NAME) throw new Error("Root package.json has no bundlePackage field");

const files = [
  ["userScript.js", "userScript.legacy.js"],
  ["userScript.legacy.js", "userScript.legacy.js"],
  ["userScript.modern.js", "userScript.modern.js"],
  ["early.js", "early.js"],
];
for (const [, srcName] of files) {
  if (!fs.existsSync(path.join(DIST, srcName))) {
    throw new Error("Missing dist/" + srcName + ". Run npm run build first.");
  }
}

// The standalone service the WGT can update to: the core and its checksum manifest,
// both written by scripts/build-standalone.js. The core is published byte for byte,
// so the manifest's checksum stays true.
const SERVICE_DIST = path.join(ROOT, "standalone", "service", "dist");
const serviceFiles = [
  { from: path.join(SERVICE_DIST, "core.js"), to: "service-core.js" },
  { from: path.join(SERVICE_DIST, "service-core.json"), to: "service-core.json" },
];
for (const f of serviceFiles) {
  if (!fs.existsSync(f.from)) {
    throw new Error("Missing " + path.relative(ROOT, f.from) + ". Run node scripts/build-standalone.js first.");
  }
}

const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, "dist"), { recursive: true });
for (const [destName, srcName] of files) {
  fs.copyFileSync(path.join(DIST, srcName), path.join(OUT, "dist", destName));
}
for (const f of serviceFiles) {
  fs.copyFileSync(f.from, path.join(OUT, "dist", f.to));
}
// The bundle-publish job downloads prebuilt bundles without running npm ci, so
// acorn may be absent there. The build job already parses every chunk; degrade
// to a warning instead of failing the publish step.
function loadAcorn() {
  const candidates = [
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
  return null;
}

const acorn = loadAcorn();
if (!acorn) {
  console.warn("acorn is not installed; skipping the ES5 chunk parse (the build job verifies it).");
}
const verifyEs5 = (text) => {
  if (acorn) acorn.parse(text, { ecmaVersion: 5 });
};
const distChunksDir = path.join(DIST, "chunks");
const outChunksDir = path.join(OUT, "dist", "chunks");
const requiredChunks = ["settings.js", "subtitles.js", "modals.js", "audio-mode.js", "watch.js", "no-translation.js"];
const optionalChunks = [];
fs.mkdirSync(outChunksDir, { recursive: true });
for (const chunkName of requiredChunks) {
  const srcChunk = path.join(distChunksDir, chunkName);
  if (!fs.existsSync(srcChunk)) {
    throw new Error("Missing dist/chunks/" + chunkName + ". Run npm run build first.");
  }
  const chunkText = fs.readFileSync(srcChunk, "utf8");
  verifyEs5(chunkText);
  fs.writeFileSync(path.join(outChunksDir, chunkName), chunkText, "utf8");
}
for (const chunkName of optionalChunks) {
  const srcChunk = path.join(distChunksDir, chunkName);
  if (!fs.existsSync(srcChunk)) continue;
  const chunkText = fs.readFileSync(srcChunk, "utf8");
  verifyEs5(chunkText);
  fs.writeFileSync(path.join(outChunksDir, chunkName), chunkText, "utf8");
}

// The published manifest must describe exactly the core that was copied.
const manifest = JSON.parse(fs.readFileSync(path.join(OUT, "dist", "service-core.json"), "utf8"));
const crypto = require("crypto");
const published = fs.readFileSync(path.join(OUT, "dist", "service-core.js"));
const digest = crypto.createHash("sha256").update(published).digest("hex");
if (manifest.version !== rootManifest.version || manifest.sha256 !== digest || manifest.bytes !== published.length) {
  throw new Error("service-core.json does not describe the service-core.js being published");
}
fs.writeFileSync(
  path.join(OUT, "package.json"),
  JSON.stringify(
    {
      name: NAME,
      version: rootPkg.version,
      description: "AxoTube page bundles and standalone service (read by the WGT through jsDelivr)",
      files: ["dist"],
      license: rootPkg.license || "UNLICENSED",
      repository: rootPkg.repository,
      publishConfig: { access: "public" },
    },
    null,
    2,
  ) + "\n",
);
// npm renders this on the package page. Without it the page says the package
// has no README, which reads like an abandoned package.
fs.copyFileSync(
  path.join(__dirname, "bundle-package-README.md"),
  path.join(OUT, "README.md"),
);
console.log("bundle package ready at bundle-pkg/ (" + NAME + "@" + rootPkg.version + ")");
