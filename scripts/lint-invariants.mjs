#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const startedAt = performance.now();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

const require = createRequire(import.meta.url);
const acorn = require("acorn");
const CHECK_ANDROID_PARITY = process.argv.includes("--android-parity");
const CHUNK_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, "shared", "chunks.json"), "utf8"));
const { checkVersion } = require(path.join(ROOT, "scripts", "sync-version.cjs"));
const webPages = require(path.join(ROOT, "scripts", "build-web-pages.cjs"));

const violations = [];
let checksRun = 0;

function check(fn) {
  checksRun += 1;
  fn();
}

function fail(file, line, msg) {
  const loc = line ? `${file}:${line}` : file;
  violations.push(`${loc} - ${msg}`);
}

function rel(absPath) {
  return path.relative(ROOT, absPath).split(path.sep).join("/");
}

function read(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function walkFiles(dir, exts, excludeDirs, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (excludeDirs.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, excludeDirs, out);
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function walkAst(node, visitors, ancestors = []) {
  if (!node || typeof node !== "object") return;
  if (typeof node.type === "string") {
    visitors(node, ancestors);
    ancestors.push(node);
  }
  for (const key of Object.keys(node)) {
    if (key === "loc" || key === "start" || key === "end") continue;
    const val = node[key];
    if (Array.isArray(val)) {
      for (const item of val) {
        if (item && typeof item.type === "string") {
          walkAst(item, visitors, ancestors);
        }
      }
    } else if (val && typeof val.type === "string") {
      walkAst(val, visitors, ancestors);
    }
  }
  if (typeof node.type === "string") {
    ancestors.pop();
  }
}

const parsedEs5Ok = new Set();
function parseEs5(src, relPath, label) {
  if (parsedEs5Ok.has(src)) return;
  try {
    acorn.parse(src, { ecmaVersion: 5, sourceType: "script" });
    parsedEs5Ok.add(src);
  } catch (err) {
    const line = err && err.loc ? err.loc.line : 1;
    const col = err && err.loc ? err.loc.column : 0;
    fail(relPath, `${line}:${col}`, `${label || "ES5 syntax error"}: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// 1. Strict ES5 syntax (shipped bundles, Node 4 service sources, inline HTML)
//    + ES2020 modern bundle + generated web pages + Chromium 47 built-ins
// ---------------------------------------------------------------------------
const BUILT_ES5_TARGETS = [
  "dist/early.js",
  "dist/userScript.js",
  "dist/userScript.legacy.js",
  "dist/service.js",
  "standalone/service/dist/index.js",
  "standalone/service/dist/core.js",
  "standalone/userscript/early.js",
  "standalone/userscript/userScript.js",
  "standalone/userscript/userScript.legacy.js",
  "webos/dist-service/index.js",
];

const chunksDir = path.join(ROOT, "dist", "chunks");
if (fs.existsSync(chunksDir)) {
  for (const name of fs.readdirSync(chunksDir).sort()) {
    if (name.endsWith(".js")) {
      BUILT_ES5_TARGETS.push(`dist/chunks/${name}`);
    }
  }
}

const NODE4_ES5_SOURCES = [
  "service/loader.js",
  "service/serviceUpdater.cjs",
  "service/bundleUpdates.cjs",
  "service/proxy.js",
  "service/proxy/paths.js",
  "service/proxy/authHeaders.js",
  "service/proxy/attestation.js",
  "service/proxy/rewrite.js",
  "service/proxy/rewriteCache.js",
  "service/proxy/bundleCache.js",
  "service/proxy/bundleServe.js",
  "service/proxy/adStrip.js",
  "service/proxy/timedtextGuard.js",
  "service/proxy/timedtextFallback.js",
  "service/shared/certGuard.cjs",
  "service/standalone.js",
  "service/cdp/websocket.js",
  "service/cdp/sdb.js",
  "service/cdp/cdp.js",
  "service/cdp/launcher.js",
  "service/service.js",
  "service/routes/auth.js",
  "service/routes/config.js",
  "service/routes/updates.js",
  "service/routes/diagnostics.js",
  "service/routes/preview.js",
  "service/routes/qr.js",
  "service/routes/commands.js",
  "service/diagnostics.js",
  "service/launchSettings.js",
  "service/webConfigPage.js",
  "service/web/config.js",
  "service/diagnosticsPage.js",
  "shared/configPolicy.js",
  "mods/shared/legacyPolyfills.js",
];

const BUILT_ES5_SET = new Set(BUILT_ES5_TARGETS);
for (const relPath of [...BUILT_ES5_TARGETS, ...NODE4_ES5_SOURCES]) {
  check(() => {
    const abs = path.join(ROOT, relPath);
    if (!fs.existsSync(abs)) {
      const hint = BUILT_ES5_SET.has(relPath)
        ? " (run `npm run build && npm run build:standalone && npm run build:webos` first)"
        : "";
      fail(relPath, 1, `expected ES5 file is missing${hint}`);
      return;
    }
    parseEs5(fs.readFileSync(abs, "utf8"), relPath);
  });
}

check(() => {
  const relPath = "mods/utils/ASTParser.js";
  const src = read(relPath).replace(/\bexport\s+function\s+extractAssignedFunctions\b/, "function extractAssignedFunctions");
  parseEs5(src, relPath, "ASTParser.js body must be strict ES5");
});

check(() => {
  const relPath = "dist/userScript.modern.js";
  const abs = path.join(ROOT, relPath);
  if (!fs.existsSync(abs)) {
    fail(relPath, 1, "modern bundle is missing");
    return;
  }
  try {
    acorn.parse(fs.readFileSync(abs, "utf8"), { ecmaVersion: 2020, sourceType: "script" });
  } catch (err) {
    const line = err && err.loc ? err.loc.line : 1;
    const col = err && err.loc ? err.loc.column : 0;
    fail(relPath, `${line}:${col}`, `ES2020 syntax error: ${err.message}`);
  }
});

const PAGE_FILES = [
  "standalone/index.html",
  "service/web/config.html",
  "service/web/diagnostics.html",
];

for (const relPath of PAGE_FILES) {
  check(() => {
    const html = read(relPath);
    const re = /<script>([\s\S]*?)<\/script>/g;
    let match;
    let count = 0;
    while ((match = re.exec(html))) {
      count += 1;
      parseEs5(match[1], relPath, `inline <script> #${count} ES5 syntax error`);
    }
    if (count === 0) {
      fail(relPath, 1, "expected at least one inline <script> block");
    }
  });
}

for (const page of webPages.PAGES) {
  check(() => {
    if (read(page.out) !== webPages.render(page)) {
      fail(page.out, 1, `generated page out of date with ${page.source} (run node scripts/build-web-pages.cjs)`);
    }
  });
}

const BROWSER_FORBIDDEN = [
  [/\.includes\s*\(/, "Array/String.prototype.includes (ES2016)"],
  [/\.padStart\s*\(|\.padEnd\s*\(/, "padStart/padEnd (ES2017)"],
  [/Object\.(entries|values)\s*\(/, "Object.entries/values (ES2017)"],
  [/Number\.(isFinite|isInteger|isNaN|isSafeInteger)\s*\(/, "Number.isFinite and friends (ES2015)"],
  [/Array\.from\s*\(/, "Array.from (ES2015)"],
  [/new URLSearchParams\s*\(/, "URLSearchParams (Chrome 49)"],
];

const BROWSER_SOURCES = [
  ...PAGE_FILES,
  "mods/features/playbackRecovery.js",
  "mods/features/standaloneDiagnostics.js",
  "mods/features/updater.js",
];

for (const relPath of BROWSER_SOURCES) {
  check(() => {
    const src = read(relPath)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:"'\\])\/\/.*$/gm, "$1");
    for (const [pattern, name] of BROWSER_FORBIDDEN) {
      if (pattern.test(src)) {
        fail(relPath, 1, `uses built-in newer than Chromium 47: ${name}`);
      }
    }
  });
}

// ---------------------------------------------------------------------------
// 1b. Detailed logs name an existing category, so no line ends up where nobody can switch it on
{
  const known = Object.keys(JSON.parse(read("settings-manifest.json")).settings.logCategories.options);
  const callRe = /\b(?:debugLog|debugLogsOn|isProxyDebugEnabled)\(\s*([^),]*)/g;
  const used = new Set();
  for (const file of [...walkFiles("mods", [".js"], new Set(["node_modules"])), ...walkFiles("service", [".js"], new Set(["node_modules", "vendor", "web", "bundle-cache"]))]) {
    const rel = path.isAbsolute(file) ? path.relative(ROOT, file) : file;
    if (rel === path.join("mods", "shared", "debugLog.js") || rel.endsWith("webConfigPage.js")) continue;
    const src = read(rel);
    for (const m of src.matchAll(callRe)) {
      if (/function\s+$/.test(src.slice(0, m.index))) continue;
      const lineStart = src.lastIndexOf("\n", m.index) + 1;
      if (/^\s*(\/\/|\*)/.test(src.slice(lineStart, m.index))) continue;
      const name = (/^"([^"]*)"$/.exec(m[1].trim()) || [])[1];
      if (known.includes(name)) used.add(name);
      else fail(rel, src.slice(0, m.index).split("\n").length, `detailed log without a known category (${m[1].trim() || "none"}); see logCategories in settings/system.json`);
    }
  }
  for (const name of known) {
    if (!used.has(name)) fail("settings/system.json", 1, `log category "${name}" has no log line`);
  }
}

// 2. Bundle budgets
// ---------------------------------------------------------------------------
const BUNDLE_BUDGETS = [
  ["dist/userScript.legacy.js", 760 * 1024],
  ["dist/userScript.modern.js", 740 * 1024],
  ["dist/early.js", 96 * 1024],
  ...CHUNK_MANIFEST.chunks.map((c) => [`dist/chunks/${c.id}.js`, (c.budgetKiB || 128) * 1024]),
  ["dist/service.js", 1024 * 1024],
  ["standalone/service/dist/index.js", 1024 * 1024],
  ["standalone/service/dist/core.js", 1024 * 1024],
];

for (const [relPath, maxBytes] of BUNDLE_BUDGETS) {
  check(() => {
    const abs = path.join(ROOT, relPath);
    if (!fs.existsSync(abs)) {
      fail(relPath, 1, "bundle file missing for budget check");
      return;
    }
    const size = fs.statSync(abs).size;
    if (size > maxBytes) {
      fail(
        relPath,
        1,
        `bundle budget exceeded: ${size} bytes > ${maxBytes} bytes (${(size / 1024).toFixed(1)} KiB > ${(maxBytes / 1024).toFixed(0)} KiB)`
      );
    }
  });
}

// ---------------------------------------------------------------------------
// 3. Chunk isolation (settings.js must not duplicate preferredVideoQuality)
// ---------------------------------------------------------------------------
check(() => {
  const relPath = "dist/chunks/settings.js";
  const abs = path.join(ROOT, relPath);
  if (!fs.existsSync(abs)) {
    fail(relPath, 1, "settings chunk missing for isolation check");
    return;
  }
  const src = fs.readFileSync(abs, "utf8");
  const forbiddenInternals = [
    "PreferredQualityHandler",
    "getAvailableQualityData",
    "getMaxPlaybackQuality",
    "setQualityRange",
    "setPlaybackQualityRange",
  ];
  for (const token of forbiddenInternals) {
    if (src.includes(token)) {
      fail(relPath, 1, `duplicates preferredVideoQuality internal "${token}" (must stay on runtimeBridge)`);
    }
  }
  if (!src.includes("__AXOTUBE_RUNTIME__") || !src.includes(".getResolutionClampInfo")) {
    fail(relPath, 1, "must delegate getResolutionClampInfo through __AXOTUBE_RUNTIME__ bridge");
  }
});

// ---------------------------------------------------------------------------
// 4. Chrome 47 / Tizen 4 CSS safety on mods/ui/ui.css (brace/string-aware)
// ---------------------------------------------------------------------------
function splitCssDeclarations(body, bodyStartIdx, lineAt) {
  const decls = [];
  let start = 0;
  let quote = 0;
  let parenDepth = 0;

  function flush(endIdx) {
    const part = body.slice(start, endIdx);
    const trimmed = part.trim();
    if (trimmed) {
      const colonIdx = trimmed.indexOf(":");
      if (colonIdx > 0) {
        const prop = trimmed.slice(0, colonIdx).trim().toLowerCase();
        const val = trimmed.slice(colonIdx + 1).trim();
        const declLine = lineAt(bodyStartIdx + start + part.indexOf(trimmed));
        decls.push({ prop, val, line: declLine });
      }
    }
    start = endIdx + 1;
  }

  for (let i = 0; i < body.length; i++) {
    const c = body.charCodeAt(i);
    if (quote) {
      if (c === 92) {
        i += 1;
      } else if (c === quote) {
        quote = 0;
      }
      continue;
    }
    if (c === 34 || c === 39) {
      quote = c;
    } else if (c === 40) {
      parenDepth += 1;
    } else if (c === 41 && parenDepth > 0) {
      parenDepth -= 1;
    } else if (c === 59 && parenDepth === 0) {
      flush(i);
    }
  }
  flush(body.length);
  return decls;
}

function walkCssLeafRules(clean, onRule) {
  const len = clean.length;
  const lineOffsets = [0];
  for (let i = 0; i < len; i++) {
    if (clean.charCodeAt(i) === 10) lineOffsets.push(i + 1);
  }
  function lineAt(idx) {
    let lo = 0;
    let hi = lineOffsets.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineOffsets[mid] <= idx) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  function scanRange(from, to) {
    let i = from;
    let preludeStart = from;
    let quote = 0;
    while (i < to) {
      const c = clean.charCodeAt(i);
      if (quote) {
        if (c === 92) i += 2;
        else {
          if (c === quote) quote = 0;
          i += 1;
        }
        continue;
      }
      if (c === 34 || c === 39) {
        quote = c;
        i += 1;
        continue;
      }
      if (c === 59) {
        // Statement at-rule like @charset / @import; reset prelude start
        preludeStart = i + 1;
        i += 1;
        continue;
      }
      if (c === 123) {
        // Find matching '}'
        const prelude = clean.slice(preludeStart, i).trim();
        const blockStart = i + 1;
        let depth = 1;
        let j = blockStart;
        let q = 0;
        let hasNestedBlock = false;
        while (j < to && depth > 0) {
          const cj = clean.charCodeAt(j);
          if (q) {
            if (cj === 92) j += 2;
            else {
              if (cj === q) q = 0;
              j += 1;
            }
            continue;
          }
          if (cj === 34 || cj === 39) q = cj;
          else if (cj === 123) {
            depth += 1;
            hasNestedBlock = true;
          } else if (cj === 125) {
            depth -= 1;
            if (depth === 0) break;
          }
          j += 1;
        }
        const blockEnd = j;
        if (prelude.startsWith("@")) {
          if (hasNestedBlock && !/^@keyframes\b/i.test(prelude) && !/^@-webkit-keyframes\b/i.test(prelude)) {
            scanRange(blockStart, blockEnd);
          }
        } else if (!hasNestedBlock && prelude) {
          onRule(prelude, clean.slice(blockStart, blockEnd), lineAt(preludeStart), blockStart, lineAt);
        }
        i = blockEnd + 1;
        preludeStart = i;
        continue;
      }
      i += 1;
    }
  }

  scanRange(0, len);
}

check(() => {
  const cssFiles = walkFiles(path.join(ROOT, "mods"), [".css"], new Set(["node_modules", "dist"]));
  if (cssFiles.length === 0) {
    fail("mods/ui/ui.css", 1, "CSS file missing");
    return;
  }
  for (const abs of cssFiles) {
  const relPath = rel(abs);
  const raw = fs.readFileSync(abs, "utf8");
  const clean = raw.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));

  walkCssLeafRules(clean, (rawSelector, body, blockStartLine, bodyStartIdx, lineAt) => {
    const selectors = rawSelector.split(",").map((s) => s.trim()).filter(Boolean);

    for (const sel of selectors) {
      if (/yt-focus-container\s*::?before\b/i.test(sel)) {
        fail(relPath, blockStartLine, `forbidden selector "yt-focus-container::before" in "${sel}"`);
      }
      if (
        /body\.WEB_PAGE_TYPE_WATCH\b/.test(sel) &&
        /\bytlr-player-actions-container\b/.test(sel) &&
        !/body\.app-quality-root\b/.test(sel)
      ) {
        fail(
          relPath,
          blockStartLine,
          `un-gated WEB_PAGE_TYPE_WATCH ytlr-player-actions-container rule outside body.app-quality-root: "${sel}"`
        );
      }
    }

    const targetsWatchFocusContainer = selectors.some((sel) =>
      /ytlr-watch-default\s*>\s*div\s*>\s*yt-focus-container\b/.test(sel)
    );

    const decls = splitCssDeclarations(body, bodyStartIdx, lineAt);
    const hasWebkitFilter = decls.some((d) => d.prop === "-webkit-filter");
    const literalFallbackProps = new Set();

    for (const d of decls) {
      if (
        d.prop === "gap" ||
        d.prop === "row-gap" ||
        d.prop === "column-gap" ||
        d.prop === "inset" ||
        d.prop === "inset-block" ||
        d.prop === "inset-inline" ||
        d.prop === "inset-block-start" ||
        d.prop === "inset-block-end" ||
        d.prop === "inset-inline-start" ||
        d.prop === "inset-inline-end" ||
        ((d.prop === "backdrop-filter" || d.prop === "-webkit-backdrop-filter") &&
          !/^none(?:\s*!important)?$/i.test(String(d.val || "").trim()))
      ) {
        fail(relPath, d.line, `forbidden Chrome 47/56 CSS property "${d.prop}: ${d.val}"`);
      }

      if (/\bclamp\s*\(/i.test(d.val)) {
        fail(relPath, d.line, `forbidden Chrome 47/56 CSS function clamp() in "${d.prop}: ${d.val}"`);
      }

      if (d.prop === "contain" && /\bpaint\b/i.test(d.val)) {
        fail(relPath, d.line, `forbidden "contain: paint" declaration ("${d.prop}: ${d.val}")`);
      }

      if (targetsWatchFocusContainer && d.prop === "position") {
        fail(relPath, d.line, `forbidden "position:" on ytlr-watch-default > div > yt-focus-container`);
      }

      if (d.prop === "filter" && !hasWebkitFilter) {
        fail(relPath, d.line, `"filter: ${d.val}" is missing a paired "-webkit-filter:" in the same rule block`);
      }

      if (/var\(\s*--/.test(d.val)) {
        if (!literalFallbackProps.has(d.prop)) {
          fail(relPath, d.line, `"${d.prop}: ${d.val}" has no preceding literal fallback for "${d.prop}"`);
        }
      } else {
        literalFallbackProps.add(d.prop);
      }
    }
  });
  }
});

// ---------------------------------------------------------------------------
// 4b. Legacy core-js JSON.parse ban, unpinned CDN ban, early.js MutationObserver body guard
// ---------------------------------------------------------------------------
check(() => {
  const legacyTargets = ["dist/userScript.legacy.js", "dist/early.js"];
  for (const relPath of legacyTargets) {
    const abs = path.join(ROOT, relPath);
    if (!fs.existsSync(abs)) continue;
    const content = fs.readFileSync(abs, "utf8");
    if (/es(?:next)?\.json\.parse\b/.test(content) || /target\s*:\s*["']JSON["'][\s\S]{0,160}\bparse\s*:/.test(content)) {
      fail(relPath, 1, "forbidden core-js JSON.parse substitution in legacy bundle");
    }
  }
});

check(() => {
  const cdnFiles = [
    ...walkFiles(path.join(ROOT, "mods"), [".js", ".css", ".html"], new Set(["node_modules", "dist"])),
    ...walkFiles(path.join(ROOT, "service"), [".js", ".cjs", ".html", ".css"], new Set(["node_modules", "dist"])),
    path.join(ROOT, "standalone", "index.html"),
  ].filter((abs) => fs.existsSync(abs));

  const cdnRe = /https?:\/\/(cdn\.jsdelivr\.net\/(?:npm|gh)\/[^"'\s`<>]*|unpkg\.com\/[^"'\s`<>]*)/gi;
  for (const abs of cdnFiles) {
    const content = fs.readFileSync(abs, "utf8");
    const relPath = rel(abs);
    let m;
    cdnRe.lastIndex = 0;
    while ((m = cdnRe.exec(content))) {
      const urlPath = m[1];
      // Allow bare CDN base prefixes like "https://cdn.jsdelivr.net/npm/"
      if (/^cdn\.jsdelivr\.net\/(?:npm|gh)\/$/i.test(urlPath) || /^unpkg\.com\/$/i.test(urlPath)) {
        continue;
      }
      // Require an explicit @version after the package name (ignoring leading @scope/) and ban floating tags
      const withoutLeadingScope = urlPath
        .replace(/^(cdn\.jsdelivr\.net\/npm\/)@[^/]+\//i, "$1")
        .replace(/^(unpkg\.com\/)@[^/]+\//i, "$1");
      const hasVersionPin = /@/.test(withoutLeadingScope);
      const floatingTag = /@(?:latest|main|master|next|canary|dev)(?:[/?#]|$)/i.test(withoutLeadingScope);
      if (!hasVersionPin || floatingTag) {
        const line = content.slice(0, m.index).split(/\r?\n/).length;
        fail(relPath, line, `unpinned CDN URL "${m[0]}" (must pin explicit version)`);
      }
    }
  }
});

check(() => {
  const earlySrcPath = "mods/early.js";
  const earlySrc = read(earlySrcPath);
  if (/\bnew\s+(?:window\.)?MutationObserver\b/.test(earlySrc)) {
    fail(earlySrcPath, 1, "mods/early.js must not instantiate MutationObserver directly before document.body");
  }
  const earlyDistPath = "dist/early.js";
  const earlyDistAbs = path.join(ROOT, earlyDistPath);
  if (fs.existsSync(earlyDistAbs)) {
    const earlyDist = fs.readFileSync(earlyDistAbs, "utf8");
    if (/\bMutationObserver\b/.test(earlyDist)) {
      if (!/\bdocument\.body\b|\.body\b/.test(earlyDist)) {
        fail(earlyDistPath, 1, "dist/early.js uses MutationObserver without a document.body guard");
      }
      if (/\.observe\(\s*document\.documentElement\b/.test(earlyDist)) {
        fail(earlyDistPath, 1, "dist/early.js observes document.documentElement instead of deferring until document.body");
      }
    }
  }
});

// ---------------------------------------------------------------------------
// 5. AST runtime boundary rules across mods/**/*.js (excluding node_modules)
// ---------------------------------------------------------------------------
const MUTATION_OBSERVER_ALLOWLIST = new Set([
  "mods/shared/domBus.js",
  "mods/ui/bootLoader.js",
  "mods/shared/legacyPolyfills.js",
]);
const FORBIDDEN_IMPORTS = new Set(["esprima", "estraverse", "whatwg-fetch"]);

function isForbiddenPackage(spec) {
  if (typeof spec !== "string") return false;
  for (const pkg of FORBIDDEN_IMPORTS) {
    if (spec === pkg || spec.startsWith(`${pkg}/`)) return true;
  }
  return false;
}

function getAncestorFunctionName(ancestors, idx) {
  const fnNode = ancestors[idx];
  if (!fnNode) return null;
  if (fnNode.id && fnNode.id.type === "Identifier") return fnNode.id.name;
  const parent = idx > 0 ? ancestors[idx - 1] : null;
  if (parent && parent.type === "VariableDeclarator" && parent.id && parent.id.type === "Identifier") {
    return parent.id.name;
  }
  return null;
}

const modJsFiles = walkFiles(path.join(ROOT, "mods"), [".js"], new Set(["node_modules", "dist"]));

const AST_PREFILTER_RE = /MutationObserver|esprima|estraverse|whatwg-fetch/;
check(() => {
  for (const abs of modJsFiles) {
    const relPath = rel(abs);
    const src = fs.readFileSync(abs, "utf8");
    if (!AST_PREFILTER_RE.test(src)) continue;
    let ast;
    try {
      ast = acorn.parse(src, { ecmaVersion: "latest", sourceType: "module" });
    } catch {
      try {
        ast = acorn.parse(src, { ecmaVersion: "latest", sourceType: "script" });
      } catch (err) {
        const line = err && err.loc ? err.loc.line : 1;
        fail(relPath, line, `AST parse failed: ${err.message}`);
        continue;
      }
    }

    const lineOf = (node) => acorn.getLineInfo(src, node.start).line;

    walkAst(ast, (node, ancestors) => {
      if (node.type === "NewExpression" && !MUTATION_OBSERVER_ALLOWLIST.has(relPath)) {
        const callee = node.callee;
        const isMO =
          (callee.type === "Identifier" && callee.name === "MutationObserver") ||
          (callee.type === "MemberExpression" &&
            !callee.computed &&
            callee.property &&
            callee.property.type === "Identifier" &&
            callee.property.name === "MutationObserver") ||
          (callee.type === "MemberExpression" &&
            callee.computed &&
            callee.property &&
            callee.property.type === "Literal" &&
            callee.property.value === "MutationObserver");
        if (isMO) {
          fail(relPath, lineOf(node), "forbidden new MutationObserver(...) outside domBus/bootLoader/legacyPolyfills");
        }
      }

      if (node.type === "ImportDeclaration" && node.source && isForbiddenPackage(node.source.value)) {
        fail(relPath, lineOf(node), `forbidden import "${node.source.value}"`);
      }
      if (
        node.type === "ImportExpression" &&
        node.source &&
        node.source.type === "Literal" &&
        isForbiddenPackage(node.source.value)
      ) {
        fail(relPath, lineOf(node), `forbidden dynamic import("${node.source.value}")`);
      }
      if (
        node.type === "CallExpression" &&
        node.callee.type === "Identifier" &&
        node.callee.name === "require" &&
        node.arguments.length > 0 &&
        node.arguments[0].type === "Literal" &&
        isForbiddenPackage(node.arguments[0].value)
      ) {
        fail(relPath, lineOf(node), `forbidden require("${node.arguments[0].value}")`);
      }


    });
  }
});



// ---------------------------------------------------------------------------
// 6. Custom action router completeness (mods/**/*.js -> mods/resolveCommand.js)
// ---------------------------------------------------------------------------
check(() => {
  const NATIVE_ACTIONS = new Set(["ACTION_ADD_VIDEO"]);
  const dispatched = new Set();
  for (const abs of modJsFiles) {
    if (rel(abs).startsWith("mods/test/")) continue;
    const src = fs.readFileSync(abs, "utf8");
    for (const m of src.matchAll(/action\s*:\s*["'`]([A-Z_]+)["'`]/g)) {
      dispatched.add(m[1]);
    }
  }
  const router = read("mods/resolveCommand.js");
  const handled = new Set([...router.matchAll(/case\s+"([A-Z_]+)"\s*:/g)].map((m) => m[1]));
  for (const act of [...dispatched].sort()) {
    if (!NATIVE_ACTIONS.has(act) && !handled.has(act)) {
      fail("mods/resolveCommand.js", 1, `dispatched custom action "${act}" has no router case`);
    }
  }
});

// ---------------------------------------------------------------------------
// 7. Packaging, WGT config, host-protocol contract & Node/Android parity
// ---------------------------------------------------------------------------
check(() => {
  const relPath = "standalone/config.xml";
  const config = read(relPath);
  const TIZEN_ELEMENTS = new Set([
    "access",
    "allow-navigation",
    "app-control",
    "application",
    "operation",
    "src",
    "content",
    "content-security-policy",
    "description",
    "metadata",
    "name",
    "privilege",
    "profile",
    "service",
    "category",
    "setting",
  ]);
  if (/<tizen:feature[\s/>]/.test(config)) {
    fail(relPath, 1, "must use <feature> in widgets namespace, never <tizen:feature>");
  }
  if (!/<feature\s+name="http:\/\/tizen\.org\/feature\/screen\.size\.all"\s*\/>/.test(config)) {
    fail(relPath, 1, "missing required feature screen.size.all");
  }
  if (!/<feature\s+name="http:\/\/tizen\.org\/feature\/web\.service"\s*\/>/.test(config)) {
    fail(relPath, 1, "missing required feature web.service");
  }
  if (/<tizen:allow-navigation[^>]*\bhref=/.test(config)) {
    fail(relPath, 1, "<tizen:allow-navigation> must use text domain list, not href attribute");
  }
  const nav = config.match(/<tizen:allow-navigation>([^<]*)<\/tizen:allow-navigation>/);
  if (!nav) {
    fail(relPath, 1, "missing <tizen:allow-navigation> domain list");
  } else {
    const hosts = nav[1].split(/\s+/);
    for (const host of ["localhost", "127.0.0.1", "youtube.com"]) {
      if (!hosts.includes(host)) fail(relPath, 1, `<tizen:allow-navigation> missing host "${host}"`);
    }
  }
  const csp = config.match(/<tizen:content-security-policy>([^<]*)<\/tizen:content-security-policy>/);
  if (!csp || !/script-src[^;]*'unsafe-inline'/.test(csp[1])) {
    fail(relPath, 1, "missing explicit <tizen:content-security-policy> allowing 'unsafe-inline' script-src");
  }
  const names = new Set([...config.matchAll(/<tizen:([A-Za-z-]+)/g)].map((m) => m[1]));
  if (names.size === 0) fail(relPath, 1, "expected Tizen extension elements in config.xml");
  for (const name of names) {
    if (!TIZEN_ELEMENTS.has(name)) fail(relPath, 1, `unexpected Tizen element <tizen:${name}>`);
  }
});

check(() => {
  const protocol = JSON.parse(read("shared/host-protocol.json"));
  const JAVA = "android/app/src/main/java/org/axotube/tv";
  const nodeService = [
    "service/service.js",
    "service/routes/auth.js",
    "service/routes/config.js",
    "service/routes/diagnostics.js",
    "service/routes/preview.js",
  ].map(read).join("\n");
  const nodeProxy = [
    "service/proxy.js",
    "service/proxy/authHeaders.js",
    "service/proxy/rewrite.js",
    "service/proxy/bundleServe.js",
    "service/routes/updates.js",
    "service/routes/diagnostics.js",
  ].map(read).join("\n");
  const androidProxy = read(`${JAVA}/LocalProxy.java`);
  const androidControl = read(`${JAVA}/ControlServer.java`);

  if (protocol.protocolVersion !== 1 || protocol.ports.control !== 8090 || protocol.ports.proxy !== 8081) {
    fail("shared/host-protocol.json", 1, "canonical protocolVersion/ports mismatch");
  }
  for (const h of ["x-goog-authuser", "cookie", "authorization"]) {
    if (!protocol.forwardedHeaders.includes(h)) {
      fail("shared/host-protocol.json", 1, `missing forwarded header "${h}"`);
    }
  }
  const requiredEndpoints = [
    "/axotube/config",
    "/axotube/diagnostics",
    "/axotube/update/status",
    "/axotube/update/check",
    "/axotube/update/apply",
    "/axotube/bundle/status",
    "/api/stats/watchtime",
    "/api/stats/playback",
    "/ptracking",
  ];
  for (const ep of requiredEndpoints) {
    if (!protocol.endpoints[ep]) fail("shared/host-protocol.json", 1, `missing endpoint "${ep}"`);
  }

  for (const ep of ["/axotube/config", "/api/config", "/api/diagnostics"]) {
    if (!nodeService.includes(ep)) fail("service/service.js", 1, `missing control endpoint "${ep}"`);
  }
  if (CHECK_ANDROID_PARITY) {
    for (const ep of ["/axotube/config", "/api/config"]) {
      if (!androidControl.includes(ep)) fail(`${JAVA}/ControlServer.java`, 1, `missing control endpoint "${ep}"`);
    }
  }
  const proxyTargets = CHECK_ANDROID_PARITY
    ? [["service/proxy.js", nodeProxy], [`${JAVA}/LocalProxy.java`, androidProxy]]
    : [["service/proxy.js", nodeProxy]];
  for (const [label, text] of proxyTargets) {
    for (const route of [
      "/axotube/diagnostics",
      "/axotube/update/status",
      "/axotube/update/check",
      "/axotube/update/apply",
      "/axotube/bundle/status",
      "/api/stats/",
      "/ptracking",
      "x-goog-authuser",
      ...protocol.cookieCorsHosts,
    ]) {
      if (!text.includes(route)) fail(label, 1, `missing host-protocol token "${route}"`);
    }
  }

  const corsShimText = read("mods/features/corsShim.js");
  if (!corsShimText.includes("shared/host-protocol.json")) {
    fail("mods/features/corsShim.js", 1, "must import exactCorsHosts/cookieCorsHosts from shared/host-protocol.json");
  }
  const authHeadersText = read("service/proxy/authHeaders.js");
  if (!authHeadersText.includes("hostProtocol.exactCorsHosts")) {
    fail("service/proxy/authHeaders.js", 1, "must derive EXACT_CORS_HOSTS from shared/host-protocol.json");
  }
  if (!Array.isArray(protocol.exactCorsHosts) || protocol.exactCorsHosts.length < 17) {
    fail("shared/host-protocol.json", 1, "exactCorsHosts must list all canonical CORS hosts");
  }

  if (CHECK_ANDROID_PARITY) {
  // Node <-> Android parity (CORS hosts, proxy routes, control routes, ports, bundlePackage)
  const extractBlock = (text, name, label) => {
    const start = text.indexOf(name);
    if (start < 0) {
      fail(label, 1, `declaration "${name}" not found`);
      return "";
    }
    const close = [text.indexOf("};", start), text.indexOf("));", start)].filter((i) => i >= 0);
    return text.slice(start, Math.min(...close) + 2);
  };
  const quoted = (text, re) => new Set([...text.matchAll(re)].map((m) => m[1]));

  const jsCors = new Set((protocol.exactCorsHosts || []).map((h) => String(h).toLowerCase()));
  const javaCors = quoted(extractBlock(androidProxy, "CORS_HOSTS", `${JAVA}/LocalProxy.java`), /"([a-z0-9.-]+)"/g);
  if (JSON.stringify([...jsCors].sort()) !== JSON.stringify([...javaCors].sort())) {
    fail(`${JAVA}/LocalProxy.java`, 1, "CORS_HOSTS out of sync with shared/host-protocol.json");
  }

  const normalize = (r) => r.replace(/\/+$/, "");
  const jsProxyRoutes = new Set(
    [...quoted(nodeProxy, /app\.(?:get|post|use)\(["'](\/axotube\/[a-zA-Z0-9/.]+)["']/g)].map(normalize)
  );
  for (const r of quoted(read("service/cdp/launcher.js"), /"(\/axotube\/[a-zA-Z0-9/.]+)"/g)) {
    jsProxyRoutes.add(normalize(r));
  }
  const javaProxyRoutes = new Set(
    [...quoted(androidProxy, /"(\/axotube\/[a-zA-Z0-9/.]+)"/g)].map(normalize)
  );
  for (const r of [
    "/axotube/launch/next",
    "/axotube/launch/reset",
    "/axotube/diagnostics.txt",
    "/axotube/diagnostics/qr",
    "/axotube/diagnostics/apis",
    "/axotube/service/restart",
  ]) {
    jsProxyRoutes.delete(r);
  }
  if (JSON.stringify([...jsProxyRoutes].sort()) !== JSON.stringify([...javaProxyRoutes].sort())) {
    fail(`${JAVA}/LocalProxy.java`, 1, "proxy /axotube/* routes out of sync with Node proxy");
  }

  const jsCtrlRoutes = quoted(nodeService, /app\.(?:get|post)\(["'](\/api\/[a-z/-]+)["']/g);
  const javaCtrlRoutes = quoted(androidControl, /"(\/api\/[a-z/-]+)"/g);
  // Node-only routes: /api/log carries page lines to the opt-in syslog sender (service/syslog.js).
  for (const r of ["/api/launch", "/api/diagnostics", "/api/diagnostics/export", "/api/diagnostics/qr", "/api/diagnostics/clean-boot", "/api/log"]) {
    jsCtrlRoutes.delete(r);
  }
  if (JSON.stringify([...jsCtrlRoutes].sort()) !== JSON.stringify([...javaCtrlRoutes].sort())) {
    fail(`${JAVA}/ControlServer.java`, 1, "control /api/* routes out of sync with Node service");
  }

  }

  const pkgName = JSON.parse(read("package.json")).bundlePackage;
  if (pkgName !== "axotube") fail("package.json", 1, `unexpected bundlePackage "${pkgName}"`);
  if (!read("service/bundleUpdates.cjs").includes(`DEFAULT_PACKAGE = '${pkgName}'`)) {
    fail("service/bundleUpdates.cjs", 1, "DEFAULT_PACKAGE out of sync with package.json bundlePackage");
  }
  if (CHECK_ANDROID_PARITY && !read(`${JAVA}/BundleStore.java`).includes(`NPM_CDN = "https://cdn.jsdelivr.net/npm/${pkgName}"`)) {
    fail(`${JAVA}/BundleStore.java`, 1, "NPM_CDN out of sync with package.json bundlePackage");
  }
});

check(() => {
  const script = read("scripts/make-bundle-package.js");
  if (!script.includes("bundle-package-README.md") || !script.includes('"README.md"')) {
    fail("scripts/make-bundle-package.js", 1, "must copy bundle-package-README.md into README.md");
  }
  const readme = read("scripts/bundle-package-README.md");
  if (
    !readme.startsWith("# axotube") ||
    !readme.includes("not a library") ||
    !readme.includes("jsDelivr") ||
    !readme.includes("dist/early.js") ||
    !readme.includes("dist/userScript.js")
  ) {
    fail("scripts/bundle-package-README.md", 1, "bundle package README missing required documentation");
  }
});

// ---------------------------------------------------------------------------
// 8. Repo hygiene
// ---------------------------------------------------------------------------
check(() => {
  const res = checkVersion(ROOT);
  if (!res.ok) {
    for (const m of res.mismatches) {
      fail(m.file, 1, `version mismatch: found "${m.found}", expected "${m.expected}"`);
    }
  }
});

check(() => {
  const forbiddenBinaryExts = new Set([".mp4", ".mov", ".mkv", ".webm", ".zip", ".apk"]);
  for (const entry of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (forbiddenBinaryExts.has(ext)) {
      fail(entry.name, 1, `accidental binary file (${ext}) in repository root`);
    }
  }
});

// ---------------------------------------------------------------------------
// 9. Config-key, setting label length & Leanback icon safety invariants
// ---------------------------------------------------------------------------
check(() => {
  const manifest = JSON.parse(read("settings-manifest.json"));
  for (const sec of manifest.sections || []) {
    if (typeof sec.label !== "string" || sec.label.length > 24) {
      const len = typeof sec.label === "string" ? sec.label.length : typeof sec.label;
      fail("settings/meta.json", 1, `section "${sec.id}" label "${sec.label}" must be <= 24 chars (${len})`);
    }
  }
  for (const [key, s] of Object.entries(manifest.settings || {})) {
    if (s && s.control !== "hidden") {
      if (typeof s.label !== "string" || s.label.length > 24) {
        const len = typeof s.label === "string" ? s.label.length : typeof s.label;
        fail(`settings/${s.section || "<unknown>"}.json`, 1, `${key} label "${s.label}" exceeds 24 chars (${len})`);
      }
    }
  }
});

check(() => {
  const manifest = JSON.parse(read("settings-manifest.json"));
  const validKeys = new Set(Object.keys(manifest.settings || {}));
  const modFiles = walkFiles(path.join(ROOT, "mods"), [".js"], new Set(["node_modules", "dist"]));
  const readRe = /\bconfigRead\(\s*["']([a-zA-Z0-9_]+)["']\s*\)/g;
  for (const abs of modFiles) {
    const relPath = rel(abs);
    if (relPath === "mods/config.js") continue;
    const content = fs.readFileSync(abs, "utf8");
    let m;
    readRe.lastIndex = 0;
    while ((m = readRe.exec(content))) {
      const key = m[1];
      if (!validKeys.has(key)) {
        const line = content.slice(0, m.index).split(/\r?\n/).length;
        fail(relPath, line, `configRead("${key}") references unknown key missing from settings-manifest.json`);
      }
    }
  }
});

check(() => {
  const settingsFiles = ["mods/ui/settings/metadata.js", "mods/ui/settings/sections.js"];
  const bannedSettingsIcons = new Set(["FAST_FORWARD", "LENS_BLACK"]);
  for (const relPath of settingsFiles) {
    const content = read(relPath);
    for (const bad of bannedSettingsIcons) {
      const re = new RegExp(`["']${bad}["']`, "g");
      let m;
      while ((m = re.exec(content))) {
        const line = content.slice(0, m.index).split(/\r?\n/).length;
        fail(relPath, line, `banned Leanback settings icon "${bad}" (renders blank or invisible on dark TV rows)`);
      }
    }
  }
  const customUi = read("mods/ui/customUI.js");
  const btnRe = /ButtonRenderer\s*\([^)]*["'](REFRESH|REPLAY)["']/g;
  let bm;
  while ((bm = btnRe.exec(customUi))) {
    const line = customUi.slice(0, bm.index).split(/\r?\n/).length;
    fail("mods/ui/customUI.js", line, `ButtonRenderer icon "${bm[1]}" renders iconW: 0 in Player Settings; use a verified icon such as "SWAP_HORIZ"`);
  }
});

// ---------------------------------------------------------------------------
// Report & Exit
// ---------------------------------------------------------------------------
const elapsedMs = Math.round(performance.now() - startedAt);
if (violations.length > 0) {
  for (const v of violations) {
    console.error(`[lint-invariants] FAIL ${v}`);
  }
  console.error(`[lint-invariants] FAILED (${violations.length} violation(s) across ${checksRun} checks in ${elapsedMs}ms)`);
  process.exit(1);
}

console.log(`[lint-invariants] PASS (${checksRun} checks in ${elapsedMs}ms)`);
process.exit(0);
