#!/usr/bin/env node
// Unified parallel build & watch CLI for AxoTube.
// Orchestrates web pages, Rollup 4 + SWC/esbuild mods, single-file bundle, and Rollup 4 + SWC services.

import { execFileSync } from "child_process";
import { gzipSync } from "zlib";
import { readFileSync } from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SCRIPTS_DIR, "..");
const MODS_DIR = path.join(ROOT_DIR, "mods");
const SERVICE_DIR = path.join(ROOT_DIR, "service");

const VALID_PLATFORMS = ["all", "tizen", "webos", "android"];
const CHUNK_MANIFEST = JSON.parse(
  readFileSync(path.join(ROOT_DIR, "shared", "chunks.json"), "utf8"),
);
const VALID_CHUNKS = CHUNK_MANIFEST.chunks.map((c) => c.id);
const VALID_SERVICES = ["service", "standalone", "webos"];

function printHelp() {
  console.log(`
AxoTube Build CLI (Rollup 4 + SWC strict ES5 + esbuild modern)

Usage:
  node scripts/build.mjs [options]
  npm run build -- [options]

Options:
  --dev                     Dev mode (SWC strict ES5 chunks/early + esbuild modern, debug logs, inline sourcemaps, no minify)
  --release                 Strict production build (default; strict ES5 via SWC for legacy/early/chunks/service)
  --watch, -w               Watch selected targets and rebuild incrementally on file changes
  --only=<targets>          Comma-separated targets to build:
                              web, mods, legacy, modern, early, chunks, chunk:<name>,
                              single, service, service:<service|standalone|webos>
  --platform=<name>         Platform target: all (default), tizen, webos, android
  --out-dir=<path>          Override mods output directory
  --no-minify               Disable minification while keeping target syntax (e.g. readable strict ES5)
  --sourcemap[=<mode>]      Emit sourcemaps: inline (default when bare), external, true, false
  --debug                   Enable compile-time __AXOTUBE_DEBUG__ (keeps debugLog() calls active)
  --analyze                 Print bundle sizes (raw + gzip) and top modules per bundle
  --skip-web                Skip scripts/build-web-pages.cjs
  --skip-mods               Skip mods Rollup bundles
  --skip-single             Skip scripts/build-single.cjs
  --skip-service            Skip service Rollup bundles
  --mods-only               Build only mods targets (respects AXOTUBE_* env vars)
  --service-only            Build only service targets (respects AXOTUBE_* env vars)
  --help, -h                Show this help message

Examples:
  npm run build
  npm run build:dev
  npm run build:watch -- --only=modern,chunk:watch
  npm run build -- --only=legacy,early --no-minify --sourcemap=inline --debug
  npm run build -- --only=service:standalone --analyze
`.trim());
}

export function parseArgs(argv) {
  const opts = {
    dev: false,
    release: false,
    watch: false,
    only: null,
    platform: null,
    outDir: null,
    noMinify: false,
    sourcemap: null,
    debug: false,
    analyze: false,
    skipWeb: false,
    skipMods: false,
    skipSingle: false,
    skipService: false,
    modsOnly: false,
    serviceOnly: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--dev") {
      opts.dev = true;
    } else if (arg === "--release") {
      opts.release = true;
    } else if (arg === "--watch" || arg === "-w") {
      opts.watch = true;
    } else if (arg === "--no-minify") {
      opts.noMinify = true;
    } else if (arg === "--debug") {
      opts.debug = true;
    } else if (arg === "--analyze") {
      opts.analyze = true;
    } else if (arg === "--skip-web") {
      opts.skipWeb = true;
    } else if (arg === "--skip-mods") {
      opts.skipMods = true;
    } else if (arg === "--skip-single") {
      opts.skipSingle = true;
    } else if (arg === "--skip-service") {
      opts.skipService = true;
    } else if (arg === "--mods-only") {
      opts.modsOnly = true;
    } else if (arg === "--service-only") {
      opts.serviceOnly = true;
    } else if (arg === "--sourcemap") {
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        opts.sourcemap = next;
        i++;
      } else {
        opts.sourcemap = "inline";
      }
    } else if (arg.startsWith("--sourcemap=")) {
      opts.sourcemap = arg.slice("--sourcemap=".length).trim() || "inline";
    } else if (arg === "--only") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--only requires a comma-separated value");
      }
      opts.only = next;
      i++;
    } else if (arg.startsWith("--only=")) {
      opts.only = arg.slice("--only=".length).trim();
    } else if (arg === "--platform") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--platform requires a value");
      }
      opts.platform = next.toLowerCase().trim();
      i++;
    } else if (arg.startsWith("--platform=")) {
      opts.platform = arg.slice("--platform=".length).toLowerCase().trim();
    } else if (arg === "--out-dir") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--out-dir requires a path");
      }
      opts.outDir = next;
      i++;
    } else if (arg.startsWith("--out-dir=")) {
      opts.outDir = arg.slice("--out-dir=".length).trim();
    } else {
      throw new Error(`Unknown option: ${arg} (run with --help for usage)`);
    }
  }

  if (opts.platform && !VALID_PLATFORMS.includes(opts.platform)) {
    throw new Error(
      `Invalid --platform="${opts.platform}". Expected one of: ${VALID_PLATFORMS.join(", ")}`,
    );
  }

  return opts;
}

export function resolvePlan(opts) {
  const plan = {
    runWeb: true,
    runMods: true,
    runSingle: true,
    runService: true,
    modsOnlyTokens: null,
    serviceOnlyTokens: null,
  };

  if (opts.modsOnly) {
    plan.runWeb = false;
    plan.runSingle = false;
    plan.runService = false;
  }
  if (opts.serviceOnly) {
    plan.runWeb = false;
    plan.runMods = false;
    plan.runSingle = false;
  }

  if (opts.only) {
    const tokens = opts.only
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (!tokens.length) {
      throw new Error("--only requires at least one target");
    }

    plan.runWeb = false;
    plan.runMods = false;
    plan.runSingle = false;
    plan.runService = false;
    const modTokens = [];
    const svcTokens = [];

    for (const tok of tokens) {
      if (tok === "web") {
        plan.runWeb = true;
      } else if (tok === "single") {
        plan.runSingle = true;
      } else if (tok === "mods") {
        plan.runMods = true;
        modTokens.push("legacy", "modern", "early", "chunks");
      } else if (tok === "legacy" || tok === "modern" || tok === "early" || tok === "chunks") {
        plan.runMods = true;
        modTokens.push(tok);
      } else if (tok.startsWith("chunk:")) {
        const name = tok.slice("chunk:".length);
        if (!VALID_CHUNKS.includes(name)) {
          throw new Error(
            `Unknown chunk target "${tok}". Valid chunks: ${VALID_CHUNKS.join(", ")}`,
          );
        }
        plan.runMods = true;
        modTokens.push(tok);
      } else if (tok === "service") {
        plan.runService = true;
        svcTokens.push(...VALID_SERVICES);
      } else if (tok.startsWith("service:")) {
        const name = tok.slice("service:".length);
        if (!VALID_SERVICES.includes(name)) {
          throw new Error(
            `Unknown service target "${tok}". Valid services: ${VALID_SERVICES.join(", ")}`,
          );
        }
        plan.runService = true;
        svcTokens.push(name);
      } else {
        throw new Error(`Unknown --only target "${tok}" (run with --help for valid targets)`);
      }
    }

    if (modTokens.length) plan.modsOnlyTokens = [...new Set(modTokens)];
    if (svcTokens.length) plan.serviceOnlyTokens = [...new Set(svcTokens)];
  } else if (opts.dev && !opts.modsOnly && !opts.serviceOnly) {
    // Default fast dev pass: modern + early + chunks (skip heavy legacy ES5 and single-file concat).
    plan.runWeb = false;
    plan.runSingle = false;
    plan.runService = false;
    plan.runMods = true;
    plan.modsOnlyTokens = ["legacy", "modern", "early", "chunks"];
  }

  if (opts.skipWeb) plan.runWeb = false;
  if (opts.skipMods) plan.runMods = false;
  if (opts.skipSingle) plan.runSingle = false;
  if (opts.skipService) plan.runService = false;

  return plan;
}

function formatMs(ms) {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function runNodeScript(relScript) {
  const start = performance.now();
  const abs = path.join(ROOT_DIR, relScript);
  execFileSync(process.execPath, [abs], {
    cwd: ROOT_DIR,
    stdio: "inherit",
    env: process.env,
  });
  return performance.now() - start;
}

function stripInternalProps(cfg) {
  const clean = { ...cfg };
  delete clean._axotubeTarget;
  return clean;
}

async function writeBundleWithRetry(bundle, outOpts, maxAttempts = 4) {
  const retryCodes = new Set(["UNKNOWN", "EBUSY", "EPERM"]);
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await bundle.write(outOpts);
    } catch (err) {
      if (!err || !retryCodes.has(err.code) || attempt === maxAttempts) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 150));
    }
  }
}

async function runRollupGroup(label, rollupPkgPath, configPath, analyze) {
  const [{ rollup }, configMod] = await Promise.all([
    import(pathToFileURL(rollupPkgPath).href),
    import(pathToFileURL(configPath).href),
  ]);

  const rawConfigs = Array.isArray(configMod.default)
    ? configMod.default
    : [configMod.default];

  if (!rawConfigs.length) return [];

  const results = await Promise.all(
    rawConfigs.map(async (rawCfg) => {
      const targetName =
        rawCfg._axotubeTarget ||
        path.relative(ROOT_DIR, rawCfg.output?.file || "unknown");
      const cfg = stripInternalProps(rawCfg);
      const t0 = performance.now();
      const bundle = await rollup(cfg);
      try {
        const outputs = Array.isArray(cfg.output) ? cfg.output : [cfg.output];
        const written = [];
        for (const outOpts of outputs) {
          const { output } = await writeBundleWithRetry(bundle, outOpts);
          for (const chunk of output) {
            if (chunk.type !== "chunk") continue;
            const outFile = outOpts.file
              ? path.relative(ROOT_DIR, outOpts.file)
              : chunk.fileName;
            const rawBytes = Buffer.byteLength(chunk.code, "utf8");
            const gzipBytes = analyze ? gzipSync(chunk.code).length : 0;
            const topModules = analyze
              ? Object.entries(chunk.modules || {})
                  .map(([id, info]) => ({
                    id: path.relative(ROOT_DIR, id.replace(/^\0/, "")),
                    bytes: info.renderedLength || 0,
                  }))
                  .sort((a, b) => b.bytes - a.bytes)
                  .slice(0, 8)
              : [];
            written.push({ targetName, outFile, rawBytes, gzipBytes, topModules });
          }
        }
        const elapsed = performance.now() - t0;
        return { label, targetName, elapsed, written };
      } finally {
        await bundle.close();
      }
    }),
  );

  return results;
}

async function startWatch(plan) {
  const watchers = [];

  if (plan.runMods) {
    const [{ watch }, configMod] = await Promise.all([
      import(pathToFileURL(path.join(ROOT_DIR, "node_modules", "rollup", "dist", "es", "rollup.js")).href),
      import(pathToFileURL(path.join(MODS_DIR, "rollup.config.js")).href),
    ]);
    const configs = (Array.isArray(configMod.default) ? configMod.default : [configMod.default]).map(
      stripInternalProps,
    );
    if (configs.length) {
      const w = watch(configs);
      attachWatchLogger(w, "mods");
      watchers.push(w);
    }
  }

  if (plan.runService) {
    const [{ watch }, configMod] = await Promise.all([
      import(pathToFileURL(path.join(ROOT_DIR, "node_modules", "rollup", "dist", "es", "rollup.js")).href),
      import(pathToFileURL(path.join(SERVICE_DIR, "rollup.config.mjs")).href),
    ]);
    const configs = (Array.isArray(configMod.default) ? configMod.default : [configMod.default]).map(
      stripInternalProps,
    );
    if (configs.length) {
      const w = watch(configs);
      attachWatchLogger(w, "service");
      watchers.push(w);
    }
  }

  console.log("[build] Watching for changes... (Ctrl+C to stop)");
  const shutdown = async () => {
    for (const w of watchers) {
      try {
        await w.close();
      } catch (e) {}
    }
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

function attachWatchLogger(watcher, groupName) {
  watcher.on("event", (event) => {
    const ts = new Date().toLocaleTimeString("en-US", { hour12: false });
    if (event.code === "BUNDLE_END") {
      const outs = (event.output || []).map((f) => path.relative(ROOT_DIR, f)).join(", ");
      console.log(`[${ts}] [${groupName}] rebuilt ${outs} in ${formatMs(event.duration)}`);
      if (event.result) event.result.close();
    } else if (event.code === "ERROR") {
      console.error(`[${ts}] [${groupName}] error:`, event.error?.message || event.error);
      if (event.result) event.result.close();
    }
  });
}

function printSummary(allResults, totalMs, analyze) {
  for (const res of allResults) {
    for (const w of res.written) {
      const gz = analyze ? ` (gzip ${formatKb(w.gzipBytes)})` : "";
      console.log(
        `  [${res.targetName.padEnd(20)}] ${w.outFile.padEnd(42)} ${formatKb(w.rawBytes).padStart(9)}${gz}  ${formatMs(res.elapsed)}`,
      );
      if (analyze && w.topModules.length) {
        for (const m of w.topModules) {
          console.log(`      ${formatKb(m.bytes).padStart(9)}  ${m.id}`);
        }
      }
    }
  }
  console.log(`[build] Done in ${formatMs(totalMs)}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const plan = resolvePlan(opts);

  // Apply CLI options to env before dynamically importing Rollup configs.
  if (opts.dev) {
    process.env.AXOTUBE_DEV = "1";
    process.env.AXOTUBE_DEBUG = "1";
    process.env.AXOTUBE_NO_MINIFY = "1";
    if (!opts.sourcemap && !process.env.AXOTUBE_SOURCEMAP) {
      process.env.AXOTUBE_SOURCEMAP = "inline";
    }
  } else if (opts.release) {
    process.env.AXOTUBE_DEV = "0";
    process.env.AXOTUBE_NO_MINIFY = "0";
    if (!opts.debug) process.env.AXOTUBE_DEBUG = "0";
  }

  if (opts.noMinify) process.env.AXOTUBE_NO_MINIFY = "1";
  if (opts.debug) process.env.AXOTUBE_DEBUG = "1";
  if (opts.sourcemap !== null) process.env.AXOTUBE_SOURCEMAP = opts.sourcemap;
  if (opts.platform) process.env.AXOTUBE_PLATFORM = opts.platform;
  if (opts.outDir) process.env.AXOTUBE_OUT_DIR = path.resolve(process.cwd(), opts.outDir);

  if (plan.modsOnlyTokens) {
    process.env.AXOTUBE_ONLY = plan.modsOnlyTokens.join(",");
  }
  if (plan.serviceOnlyTokens) {
    process.env.AXOTUBE_SERVICE_TARGET = plan.serviceOnlyTokens.join(",");
  }

  const modeLabel = opts.dev ? "dev (unminified SWC ES5 + esbuild ES2020)" : "production (SWC strict ES5 + esbuild ES2020)";
  const flags = [];
  if (process.env.AXOTUBE_PLATFORM && process.env.AXOTUBE_PLATFORM !== "all") {
    flags.push(`platform=${process.env.AXOTUBE_PLATFORM}`);
  }
  if (process.env.AXOTUBE_NO_MINIFY === "1") flags.push("no-minify");
  if (process.env.AXOTUBE_DEBUG === "1") flags.push("debug");
  if (process.env.AXOTUBE_SOURCEMAP && process.env.AXOTUBE_SOURCEMAP !== "false") {
    flags.push(`sourcemap=${process.env.AXOTUBE_SOURCEMAP}`);
  }
  console.log(`[build] Mode: ${modeLabel}${flags.length ? ` [${flags.join(", ")}]` : ""}`);

  if (opts.watch) {
    if (plan.runWeb) runNodeScript("scripts/build-web-pages.cjs");
    await startWatch(plan);
    return;
  }

  const totalStart = performance.now();

  // Stage 1: Web pages must run before service (service imports generated webConfigPage.js).
  if (plan.runWeb) {
    const ms = runNodeScript("scripts/build-web-pages.cjs");
    console.log(`  [web                 ] service/webConfigPage.js (+ static)                  ${formatMs(ms)}`);
  }

  // Stage 2: Run mods and service Rollup 4 builds concurrently in parallel!
  const parallelTasks = [];
  if (plan.runMods) {
    parallelTasks.push(
      runRollupGroup(
        "mods",
        path.join(ROOT_DIR, "node_modules", "rollup", "dist", "es", "rollup.js"),
        path.join(MODS_DIR, "rollup.config.js"),
        opts.analyze,
      ),
    );
  }
  if (plan.runService) {
    parallelTasks.push(
      runRollupGroup(
        "service",
        path.join(ROOT_DIR, "node_modules", "rollup", "dist", "es", "rollup.js"),
        path.join(SERVICE_DIR, "rollup.config.mjs"),
        opts.analyze,
      ),
    );
  }

  const nestedResults = await Promise.all(parallelTasks);
  const allResults = nestedResults.flat();

  // Stage 3: Single-file concatenation runs after mods finish.
  if (plan.runSingle) {
    const ms = runNodeScript("scripts/build-single.cjs");
    const singlePath = path.join(ROOT_DIR, "dist", "userScript.single.js");
    const size = readFileSync(singlePath).length;
    console.log(
      `  [single              ] dist/userScript.single.js                  ${formatKb(size).padStart(9)}  ${formatMs(ms)}`,
    );
  }

  printSummary(allResults, performance.now() - totalStart, opts.analyze);
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((err) => {
    console.error("[build] Failed:", err && err.stack ? err.stack : err);
    process.exit(1);
  });
}
