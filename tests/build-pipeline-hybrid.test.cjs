"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const ROOT = path.resolve(__dirname, "..");
const acorn = require(path.join(ROOT, "mods", "node_modules", "acorn"));

async function loadBuildCli() {
  return import(pathToFileURL(path.join(ROOT, "scripts", "build.mjs")).href);
}

test("build.mjs parseArgs & resolvePlan handle --dev, --only, --platform, --sourcemap, --debug, --no-minify, and reject invalid targets", async () => {
  const { parseArgs, resolvePlan } = await loadBuildCli();

  // Default full production build
  const prodOpts = parseArgs([]);
  const prodPlan = resolvePlan(prodOpts);
  assert.equal(prodPlan.runWeb, true);
  assert.equal(prodPlan.runMods, true);
  assert.equal(prodPlan.runSingle, true);
  assert.equal(prodPlan.runService, true);
  assert.equal(prodPlan.modsOnlyTokens, null);
  assert.equal(prodPlan.serviceOnlyTokens, null);

  // Default --dev build skips heavy legacy + single + web + service
  const devOpts = parseArgs(["--dev"]);
  const devPlan = resolvePlan(devOpts);
  assert.equal(devOpts.dev, true);
  assert.equal(devPlan.runWeb, false);
  assert.equal(devPlan.runSingle, false);
  assert.equal(devPlan.runService, false);
  assert.equal(devPlan.runMods, true);
  assert.deepEqual(devPlan.modsOnlyTokens, ["modern", "early", "chunks"]);

  // Targeted --only filter
  const onlyOpts = parseArgs([
    "--only=web,modern,chunk:watch,service:standalone",
    "--platform=tizen",
    "--no-minify",
    "--sourcemap",
    "--debug",
    "--analyze",
  ]);
  const onlyPlan = resolvePlan(onlyOpts);
  assert.equal(onlyOpts.platform, "tizen");
  assert.equal(onlyOpts.noMinify, true);
  assert.equal(onlyOpts.sourcemap, "inline");
  assert.equal(onlyOpts.debug, true);
  assert.equal(onlyOpts.analyze, true);
  assert.equal(onlyPlan.runWeb, true);
  assert.equal(onlyPlan.runMods, true);
  assert.equal(onlyPlan.runSingle, false);
  assert.equal(onlyPlan.runService, true);
  assert.deepEqual(onlyPlan.modsOnlyTokens, ["modern", "chunk:watch"]);
  assert.deepEqual(onlyPlan.serviceOnlyTokens, ["standalone"]);

  // Skip flags
  const skipPlan = resolvePlan(parseArgs(["--skip-web", "--skip-single", "--skip-service"]));
  assert.equal(skipPlan.runWeb, false);
  assert.equal(skipPlan.runMods, true);
  assert.equal(skipPlan.runSingle, false);
  assert.equal(skipPlan.runService, false);

  // Invalid inputs throw clear errors
  assert.throws(() => parseArgs(["--platform=invalid"]), /Invalid --platform/);
  assert.throws(() => parseArgs(["--unknown-flag"]), /Unknown option/);
  assert.throws(() => resolvePlan(parseArgs(["--only=chunk:nope"])), /Unknown chunk target/);
  assert.throws(() => resolvePlan(parseArgs(["--only=service:nope"])), /Unknown service target/);
  assert.throws(() => resolvePlan(parseArgs(["--only=bogus"])), /Unknown --only target/);
});

test("build.mjs --help prints usage and exits 0", () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, "scripts", "build.mjs"), "--help"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.match(out, /--dev/);
  assert.match(out, /--watch/);
  assert.match(out, /--only=/);
  assert.match(out, /--no-minify/);
  assert.match(out, /--sourcemap/);
  assert.match(out, /--debug/);
  assert.match(out, /--analyze/);
});

test("build.mjs --only=legacy,early,chunk:watch --no-minify --sourcemap=inline --debug emits readable strict ES5 with inline sourcemaps", () => {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-hybrid-es5-"));
  try {
    execFileSync(
      process.execPath,
      [
        path.join(ROOT, "scripts", "build.mjs"),
        "--only=legacy,early,chunk:watch",
        "--out-dir",
        tmpOut,
        "--no-minify",
        "--sourcemap=inline",
        "--debug",
      ],
      { cwd: ROOT, stdio: "pipe" },
    );

    const targets = [
      path.join(tmpOut, "userScript.legacy.js"),
      path.join(tmpOut, "userScript.js"),
      path.join(tmpOut, "early.js"),
      path.join(tmpOut, "chunks", "watch.js"),
    ];
    for (const file of targets) {
      assert.ok(fs.existsSync(file), `expected output file: ${file}`);
      const code = fs.readFileSync(file, "utf8");
      assert.doesNotThrow(
        () => acorn.parse(code, { ecmaVersion: 5 }),
        `${path.basename(file)} must parse strictly as ES5`,
      );
      assert.ok(
        code.includes("sourceMappingURL=data:application/json"),
        `${path.basename(file)} must include inline sourcemap`,
      );
      assert.ok(code.split("\n").length > 50, `${path.basename(file)} should be unminified`);
    }
    // Verify other targets were not built
    assert.equal(fs.existsSync(path.join(tmpOut, "userScript.modern.js")), false);
    assert.equal(fs.existsSync(path.join(tmpOut, "chunks", "settings.js")), false);
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

test("build.mjs --dev --only=modern,chunk:watch emits fast ES2020 bundles with inline sourcemaps", () => {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-hybrid-dev-"));
  try {
    execFileSync(
      process.execPath,
      [
        path.join(ROOT, "scripts", "build.mjs"),
        "--dev",
        "--only=modern,chunk:watch",
        "--out-dir",
        tmpOut,
      ],
      { cwd: ROOT, stdio: "pipe" },
    );

    const modernFile = path.join(tmpOut, "userScript.modern.js");
    const watchChunk = path.join(tmpOut, "chunks", "watch.js");
    assert.ok(fs.existsSync(modernFile));
    assert.ok(fs.existsSync(watchChunk));
    assert.equal(fs.existsSync(path.join(tmpOut, "userScript.legacy.js")), false);

    for (const file of [modernFile, watchChunk]) {
      const code = fs.readFileSync(file, "utf8");
      assert.doesNotThrow(
        () => acorn.parse(code, { ecmaVersion: 2020 }),
        `${path.basename(file)} must parse as ES2020`,
      );
      assert.ok(code.includes("sourceMappingURL=data:application/json"));
    }
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

test("build.mjs --only=service:standalone --analyze reports gzip + top modules and keeps ES5 + maxHeaderSize", () => {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-hybrid-svc-"));
  try {
    const out = execFileSync(
      process.execPath,
      [
        path.join(ROOT, "scripts", "build.mjs"),
        "--only=service:standalone",
        "--analyze",
        "--out-dir",
        tmpOut,
      ],
      { cwd: ROOT, encoding: "utf8" },
    );
    assert.match(out, /service:standalone/);
    assert.match(out, /gzip \d+\.\d+ KB/);
    assert.match(out, /settings-manifest\.json/);

    const coreCode = fs.readFileSync(path.join(tmpOut, "core.js"), "utf8");
    assert.doesNotThrow(() => acorn.parse(coreCode, { ecmaVersion: 5 }), "core.js must be strict ES5");
    assert.ok(coreCode.includes("maxHeaderSize:5242880"), "core.js must preserve maxHeaderSize:5242880");
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

test("hybrid build pipeline files contain zero em-dashes (U+2014)", () => {
  const files = [
    "scripts/build.mjs",
    "scripts/build-service-coverage.mjs",
    "mods/rollup.config.js",
    "mods/shared/debugLog.js",
    "service/rollup.config.mjs",
  ];
  for (const rel of files) {
    const content = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.equal(content.includes("\u2014"), false, `${rel} must not contain em-dashes`);
  }
});
