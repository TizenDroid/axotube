"use strict";

// Wave 3 Strict Architecture Verification Suite:
// - Pillar A: Zero __AXOTUBE_REGISTRY_MANAGED__ shims, zero top-level import side effects
// - Pillar B: Centralized runtimeState.js singleton + runtimeBridge + window.__AXOTUBE__
// - Pillar C: All 5 split god-file families exist and parse strictly as ES5
// - Zero em-dashes in Wave 3 added/modified files

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const acorn = require(path.join(ROOT, "mods", "node_modules", "acorn"));

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function walkJs(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === "node_modules" || ent.name === "translations" || ent.name === "scripts") continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJs(p, out);
    else if (ent.name.endsWith(".js")) out.push(p);
  }
  return out;
}

function stripEsmForES5(src) {
  return src
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+\{[\s\S]*?\}(?:\s+from\s+["'][^"']+["'])?;?\s*$/gm, "")
    .replace(/^\s*export\s+(?=(?:var|function)\b)/gm, "");
}

test("Pillar A: zero __AXOTUBE_REGISTRY_MANAGED__ shims and mods/core/registryManaged.js removed", () => {
  assert.equal(
    fs.existsSync(path.join(ROOT, "mods", "core", "registryManaged.js")),
    false,
    "mods/core/registryManaged.js must be deleted"
  );
  const files = walkJs(path.join(ROOT, "mods"));
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    const rel = path.relative(ROOT, file);
    assert.equal(
      src.includes("__AXOTUBE_REGISTRY_MANAGED__"),
      false,
      rel + " must not reference __AXOTUBE_REGISTRY_MANAGED__"
    );
  }
  const userScript = read("mods/userScript.js");
  const initConfigIdx = userScript.indexOf("initConfig();");
  const firstRegIdx = userScript.indexOf("registerFeature(");
  assert.ok(initConfigIdx !== -1 && initConfigIdx < firstRegIdx, "initConfig() must run before registerFeature()");
});

test("Pillar A: zero top-level auto-init side effects in mods/features/, mods/ui/, and mods/shared/performanceMode.js", () => {
  const targets = [
    ...walkJs(path.join(ROOT, "mods", "features")),
    ...walkJs(path.join(ROOT, "mods", "ui")),
    path.join(ROOT, "mods", "shared", "performanceMode.js"),
  ];
  const allowedTypes = new Set([
    "ImportDeclaration",
    "ExportNamedDeclaration",
    "ExportDefaultDeclaration",
    "ExportAllDeclaration",
    "FunctionDeclaration",
    "ClassDeclaration",
    "VariableDeclaration",
  ]);
  const violations = [];
  for (const file of targets) {
    const src = fs.readFileSync(file, "utf8");
    const rel = path.relative(ROOT, file);
    const ast = acorn.parse(src, { ecmaVersion: 2022, sourceType: "module" });
    for (const node of ast.body) {
      if (!allowedTypes.has(node.type)) {
        const line = src.slice(0, node.start).split("\n").length;
        violations.push(`${rel}:L${line} (${node.type})`);
      }
    }
  }
  assert.deepEqual(violations, [], "No top-level side-effect statements allowed in features/ui/performanceMode");
});

test("Pillar B: runtimeState.js is strict ES5, singleton-backed, wired into runtimeBridge and rollup.config.js, and exposes window.__AXOTUBE__", () => {
  const rsSrc = read("mods/core/runtimeState.js");
  assert.equal(rsSrc.includes("\u2014"), false, "runtimeState.js must not contain em-dashes");
  assert.doesNotThrow(() => acorn.parse(stripEsmForES5(rsSrc), { ecmaVersion: 5 }), "runtimeState.js must parse as strict ES5");

  const bridgeSrc = read("mods/core/runtimeBridge.js");
  assert.ok(bridgeSrc.includes("runtimeState"), "runtimeBridge.js must wire runtimeState");
  assert.ok(bridgeSrc.includes("exposeDebugHandle"), "runtimeBridge.js must call exposeDebugHandle");

  const rollupSrc = read("mods/rollup.config.js");
  assert.ok(rollupSrc.includes('"/mods/core/runtimeState.js"'), "rollup.config.js must bridge runtimeState.js for all lazy chunks");

  // Runtime behavior verification in isolated VM
  const win = {
    __axotubeServiceUrl: "http://127.0.0.1:8090",
    __axotubeProxyUrl: "http://127.0.0.1:8081",
    __AXOTUBE_SAFE_MODE__: false,
  };
  const ctx = vm.createContext({ window: win, Object, Array });
  vm.runInContext(stripEsmForES5(rsSrc), ctx);

  ctx.exposeDebugHandle(win);
  assert.ok(win.__AXOTUBE__ && typeof win.__AXOTUBE__ === "object", "window.__AXOTUBE__ debug handle exposed");

  ctx.setPipPlaying(true);
  assert.equal(ctx.isPipPlaying(), true);
  assert.equal(win.__AXOTUBE__.isPipPlaying, true);

  ctx.setAndroidSystemPipActive(true);
  assert.equal(ctx.isAndroidSystemPipActive(), true);
  assert.equal(win.__AXOTUBE__.isAndroidSystemPipActive, true);

  assert.equal(ctx.getServiceUrl(), "http://127.0.0.1:8090");
  assert.equal(ctx.getProxyUrl(), "http://127.0.0.1:8081");

  const sbMock = { videoID: "abc12345678" };
  ctx.setSponsorBlock(sbMock);
  assert.strictEqual(ctx.getSponsorBlock(), sbMock);
  assert.strictEqual(win.__AXOTUBE__.sponsorblock, sbMock);

  ctx.setBootMetrics([{ id: "ui", stage: "boot", status: "ok", durationMs: 1.5 }]);
  assert.equal(win.__AXOTUBE__.bootMetrics.length, 1);

  let released = false;
  ctx.setReleaseBootLoader(() => { released = true; });
  win.__AXOTUBE__.releaseBootLoader();
  assert.equal(released, true);

  let cycled = false;
  ctx.setCycleWebosAudioOutput(() => { cycled = true; return true; });
  assert.equal(win.__AXOTUBE__.cycleWebosAudioOutput(), true);
  assert.equal(cycled, true);

  ctx.setDiagnosticsSummaryFn(() => ({ ok: 5, error: 0 }));
  assert.deepEqual(win.__AXOTUBE__.getDiagnosticsSummary(), { ok: 5, error: 0 });
});

test("Pillar B: native bridge callback __AXOTUBE_ANDROID_PIP_CHANGE__ preserved for Android MainActivity", () => {
  const pipSrc = read("mods/features/pictureInPicture.js");
  assert.ok(pipSrc.includes("window.__AXOTUBE_ANDROID_PIP_CHANGE__"), "Android native PiP callback must be preserved");
});

test("Pillar C: all 5 split module families exist, have zero em-dashes, and parse as strict ES5", () => {
  const families = [
    ["mods/features/chapters/parser.js", "mods/features/chapters/overlay.js", "mods/features/chapterStrip.js"],
    ["mods/platforms/tizen/smartHubExtractor.js", "mods/platforms/tizen/smartHubBridge.js", "mods/platforms/tizen/smartHubPreview.js"],
    ["mods/features/audioMode/platform.js", "mods/features/audioMode/overlay.js", "mods/features/audioMode.js"],
    ["mods/shared/player/discovery.js", "mods/shared/player/eventBus.js", "mods/shared/playerLifecycle.js"],
    ["mods/ui/settings/metadata.js", "mods/ui/settings/sections.js", "mods/ui/settings/treeBuilder.js"],
  ];

  for (const group of families) {
    for (const rel of group) {
      const full = path.join(ROOT, rel);
      assert.ok(fs.existsSync(full), rel + " must exist");
      const src = fs.readFileSync(full, "utf8");
      assert.equal(src.includes("\u2014"), false, rel + " must not contain em-dashes");
      assert.doesNotThrow(
        () => acorn.parse(stripEsmForES5(src), { ecmaVersion: 5 }),
        rel + " must parse strictly as ES5"
      );
    }
  }
});

test("Pillar A: subtitlesLazy invokes initMoreSubtitles on load and destroyMoreSubtitles on destroy", () => {
  const lazySrc = read("mods/chunks/subtitlesLazy.js");
  assert.ok(lazySrc.includes("initMoreSubtitles"), "subtitlesLazy must invoke initMoreSubtitles");
  assert.ok(lazySrc.includes("destroyMoreSubtitles"), "subtitlesLazy must invoke destroyMoreSubtitles");
});

test("Pillar A: adblock explicitly imports initDeArrow and initHqThumbnails", () => {
  const adblockSrc = read("mods/features/adblock.js");
  assert.match(adblockSrc, /import\s+\{[^}]*initDeArrow[^}]*\}\s+from\s+["']\.\/deArrow\.js["']/);
  assert.match(adblockSrc, /import\s+\{[^}]*initHqThumbnails[^}]*\}\s+from\s+["']\.\/hqThumbnails\.js["']/);
});

test("Pillar B: runtimeStateApi exposes every function bridged in rollup.config.js", () => {
  const rollupSrc = read("mods/rollup.config.js");
  const rsSrc = read("mods/core/runtimeState.js");
  const match = rollupSrc.match(/"\/mods\/core\/runtimeState\.js":\s*\[([\s\S]*?)\]\.join/);
  assert.ok(match, "rollup.config.js must bridge /mods/core/runtimeState.js");
  const bridged = [...match[1].matchAll(/export function (\w+)\(/g)].map((m) => m[1]);
  assert.ok(bridged.length >= 30, "expected full runtimeState bridge list");
  const apiMatch = rsSrc.match(/export var runtimeStateApi = \{([\s\S]*?)\};/);
  assert.ok(apiMatch, "runtimeState.js must export runtimeStateApi");
  for (const fn of bridged) {
    assert.ok(
      new RegExp("\\b" + fn + "\\s*:\\s*" + fn + "\\b").test(apiMatch[1]),
      "runtimeStateApi missing bridged function: " + fn
    );
  }
});
