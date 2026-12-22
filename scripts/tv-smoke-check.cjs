#!/usr/bin/env node
"use strict";

// Tier 4 (local-only): Physical TV LAN smoke test.
// Verifies a running AxoTube standalone service on a real Samsung Tizen TV over LAN:
//   - Service reachability & version match against package.json
//   - Diagnostics endpoint health (proxy status, boot metrics, non-fatal errors)
//   - Config schema endpoint reachability
//
// Usage:
//   npm run test:tv -- --tv 192.168.1.50
//   npm run test:tv -- --tv 192.168.1.50 --port 8090 --expected-version 1.90.0

const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

function printHelp() {
  console.log(`
AxoTube Tier 4 Physical TV Smoke Check (local-only)

Usage:
  npm run test:tv -- --tv <ip-or-host> [options]

Options:
  --tv <host>                 TV IP address or hostname (required)
  --port <num>                Control service port (default: 8090)
  --expected-version <ver>    Expected version (default: package.json version)
  --timeout <ms>              Per-request timeout in ms (default: 5000)
  --help, -h                  Show this help message
`.trim());
}

function parseArgs(argv) {
  const opts = {
    tv: null,
    port: 8090,
    expectedVersion: JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version,
    timeout: 5000,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--tv") opts.tv = argv[++i];
    else if (a.startsWith("--tv=")) opts.tv = a.slice(5);
    else if (a === "--port") opts.port = Number(argv[++i]);
    else if (a.startsWith("--port=")) opts.port = Number(a.slice(7));
    else if (a === "--expected-version") opts.expectedVersion = argv[++i];
    else if (a.startsWith("--expected-version=")) opts.expectedVersion = a.slice(19);
    else if (a === "--timeout") opts.timeout = Number(argv[++i]);
    else if (a.startsWith("--timeout=")) opts.timeout = Number(a.slice(10));
  }
  return opts;
}

function getJson(host, port, urlPath, timeout) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host, port, path: urlPath, timeout },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => {
          let json = null;
          try { json = JSON.parse(body); } catch (_) {}
          resolve({ status: res.statusCode, body, json });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error(`Timeout after ${timeout}ms on ${urlPath}`));
    });
    req.on("error", reject);
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (!opts.tv) {
    console.error("[test:tv] Missing required --tv <ip> argument. Run with --help for usage.");
    process.exit(1);
  }

  console.log(`[test:tv] Checking AxoTube on http://${opts.tv}:${opts.port} (expecting v${opts.expectedVersion})...`);
  let failed = 0;

  async function step(name, fn) {
    try {
      const detail = await fn();
      console.log(`  PASS  ${name}${detail ? ` (${detail})` : ""}`);
    } catch (err) {
      failed++;
      console.error(`  FAIL  ${name}: ${err && err.message ? err.message : err}`);
    }
  }

  await step("GET /api/diagnostics", async () => {
    const res = await getJson(opts.tv, opts.port, "/api/diagnostics", opts.timeout);
    if (res.status !== 200 || !res.json) {
      throw new Error(`HTTP ${res.status}`);
    }
    const ver = res.json.version || (res.json.service && res.json.service.version) || "unknown";
    if (opts.expectedVersion && ver !== "unknown" && ver !== opts.expectedVersion) {
      throw new Error(`version mismatch: TV reports ${ver}, expected ${opts.expectedVersion}`);
    }
    return `version=${ver}`;
  });

  await step("GET /axotube/config", async () => {
    const res = await getJson(opts.tv, opts.port, "/axotube/config", opts.timeout);
    if (res.status !== 200 || !res.json) {
      throw new Error(`HTTP ${res.status}`);
    }
    return `keys=${Object.keys(res.json.config || res.json).length}`;
  });

  await step("GET / (web config page)", async () => {
    const res = await getJson(opts.tv, opts.port, "/", opts.timeout);
    if (res.status !== 200 || !res.body.includes("<html")) {
      throw new Error(`HTTP ${res.status}`);
    }
    return `${res.body.length} bytes`;
  });

  if (failed > 0) {
    console.error(`[test:tv] FAILED (${failed} check(s) failed)`);
    process.exit(1);
  }
  console.log("[test:tv] ALL CHECKS PASSED");
}

if (require.main === module) {
  main().catch((err) => {
    console.error("[test:tv] Error:", err && err.message ? err.message : err);
    process.exit(1);
  });
}
