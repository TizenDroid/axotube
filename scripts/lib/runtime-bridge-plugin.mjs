// Auto-generated ES5 Runtime Bridge plugin for Rollup chunk builds.
// Parses mods/core/runtimeBridge.js with Acorn so chunk builds automatically
// redirect shared core imports to window.__AXOTUBE_RUNTIME__ with zero manual
// proxy duplication.

import fs from "fs";
import path from "path";
import * as acorn from "acorn";

const VALUE_FALLBACKS = {
  configChangeEmitter:
    "{addEventListener:function(){},removeEventListener:function(){},dispatchEvent:function(){}}",
  KEY_PRIORITIES:
    "{MODAL:10,AUDIO_MODE:20,OVERLAY_UI:30,RECOVERY:40,SHORTCUTS:50,PLAYER_WATCH:60}",
  YT_SELECTORS: "{}",
  PlayerController: "null",
  REMOVE_NODE: '"__AXOTUBE_REMOVE_NODE__"',
  nativeHost:
    "{getName:function(){return'browser';},isAvailable:function(){return false;},request:function(){return Promise.resolve(null);}}",
};

function parseAst(filePath) {
  const code = fs.readFileSync(filePath, "utf8");
  return acorn.parse(code, {
    ecmaVersion: "latest",
    sourceType: "module",
  });
}

function collectModuleExports(filePath) {
  const ast = parseAst(filePath);
  const exportsMap = new Map(); // name -> "function" | "value" | "default"
  const fnDecls = new Set();

  for (const node of ast.body) {
    if (node.type === "FunctionDeclaration" && node.id) {
      fnDecls.add(node.id.name);
    }
  }

  for (const node of ast.body) {
    if (node.type === "ExportDefaultDeclaration") {
      exportsMap.set("default", "default");
    } else if (node.type === "ExportNamedDeclaration") {
      if (node.declaration) {
        if (node.declaration.type === "FunctionDeclaration" && node.declaration.id) {
          exportsMap.set(node.declaration.id.name, "function");
        } else if (node.declaration.type === "VariableDeclaration") {
          for (const decl of node.declaration.declarations) {
            if (decl.id && decl.id.type === "Identifier") {
              const init = decl.init;
              const isFn =
                init &&
                (init.type === "FunctionExpression" || init.type === "ArrowFunctionExpression");
              exportsMap.set(decl.id.name, isFn ? "function" : "value");
            }
          }
        }
      }
      if (Array.isArray(node.specifiers)) {
        for (const spec of node.specifiers) {
          const local = spec.local && spec.local.name;
          const exported = spec.exported && spec.exported.name;
          if (exported) {
            exportsMap.set(exported, fnDecls.has(local) ? "function" : "value");
          }
        }
      }
    }
  }

  return exportsMap;
}

function buildRuntimeStateProxy(runtimeStatePath) {
  const exportsMap = collectModuleExports(runtimeStatePath);
  const lines = [
    'function rs(){var r=(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};return r.runtimeState||{};}',
  ];
  for (const [name, kind] of exportsMap.entries()) {
    if (name === "default" || name === "runtimeStateApi") continue;
    if (kind === "function") {
      lines.push(
        `export function ${name}(){var s=rs();return typeof s.${name}==="function"?s.${name}.apply(null,arguments):undefined;}`,
      );
    } else {
      lines.push(`export var ${name}=rs().${name};`);
    }
  }
  lines.push("export var runtimeStateApi=rs();");
  return lines.join("\n");
}

function buildStandardProxy(targetPath, specifiers, runtimeKeyOverrides) {
  const exportsMap = collectModuleExports(targetPath);
  const lines = [
    'function rt(){return(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__)||{};}',
  ];
  const emitted = new Set();

  for (const spec of specifiers) {
    if (spec.type === "ImportDefaultSpecifier") {
      const key = runtimeKeyOverrides.get(spec.local.name) || spec.local.name;
      lines.push(
        `var _def=(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__&&window.__AXOTUBE_RUNTIME__.${key})||"";export default _def;`,
      );
      emitted.add("default");
    } else if (spec.type === "ImportNamespaceSpecifier") {
      const ns = spec.local.name;
      for (const [expName, kind] of exportsMap.entries()) {
        if (expName === "default" || emitted.has(expName)) continue;
        emitted.add(expName);
        if (kind === "function") {
          lines.push(
            `export function ${expName}(){var r=rt();var fn=r.${ns}&&r.${ns}.${expName};return typeof fn==="function"?fn.apply(null,arguments):undefined;}`,
          );
        } else {
          const fb = VALUE_FALLBACKS[expName] || "undefined";
          lines.push(
            `export var ${expName}=(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__&&(window.__AXOTUBE_RUNTIME__.${ns}&&window.__AXOTUBE_RUNTIME__.${ns}.${expName}))||${fb};`,
          );
        }
      }
    } else if (spec.type === "ImportSpecifier") {
      const importedName = spec.imported.name;
      if (emitted.has(importedName)) continue;
      emitted.add(importedName);
      const kind = exportsMap.get(importedName) || "function";
      if (kind === "value" || Object.prototype.hasOwnProperty.call(VALUE_FALLBACKS, importedName)) {
        const fb = VALUE_FALLBACKS[importedName] || "undefined";
        lines.push(
          `export var ${importedName}=(typeof window!=="undefined"&&window.__AXOTUBE_RUNTIME__&&window.__AXOTUBE_RUNTIME__.${importedName}!==undefined)?window.__AXOTUBE_RUNTIME__.${importedName}:${fb};`,
        );
      } else {
        lines.push(
          `export function ${importedName}(){var r=rt();return typeof r.${importedName}==="function"?r.${importedName}.apply(null,arguments):undefined;}`,
        );
      }
    }
  }

  return lines.join("\n");
}

export function generateBridgeModules(rootDir) {
  const bridgePath = path.join(rootDir, "mods", "core", "runtimeBridge.js");
  const bridgeDir = path.dirname(bridgePath);
  const ast = parseAst(bridgePath);

  // Map local identifier -> runtime property name when renamed (e.g. AXOTUBE_VERSION -> version)
  const runtimeKeyOverrides = new Map([["AXOTUBE_VERSION", "version"]]);
  const modules = Object.create(null);

  for (const node of ast.body) {
    if (node.type !== "ImportDeclaration") continue;
    const relSource = node.source.value;
    if (!relSource.startsWith(".")) continue;
    const absTarget = path.resolve(bridgeDir, relSource);
    const normKey = "/" + path.relative(rootDir, absTarget).replace(/\\/g, "/");

    if (normKey === "/mods/core/runtimeState.js") {
      modules[normKey] = buildRuntimeStateProxy(absTarget);
    } else {
      modules[normKey] = buildStandardProxy(absTarget, node.specifiers, runtimeKeyOverrides);
    }
  }

  return modules;
}

function buildChunkOwnershipMap(rootDir) {
  const owned = new Map();
  const manifestPath = path.join(rootDir, "shared", "chunks.json");
  if (!fs.existsSync(manifestPath)) return owned;
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  for (const chunk of manifest.chunks || []) {
    const entryPath = path.join(rootDir, "mods", chunk.entry);
    if (!fs.existsSync(entryPath)) continue;
    const ast = parseAst(entryPath);
    for (const node of ast.body) {
      if (node.type !== "ImportDeclaration") continue;
      const rel = node.source.value;
      if (!rel.startsWith(".")) continue;
      const abs = path.resolve(path.dirname(entryPath), rel);
      const norm = "/" + path.relative(rootDir, abs).replace(/\\/g, "/");
      if (norm.startsWith("/mods/features/")) {
        owned.set(norm, chunk.id);
      }
    }
  }
  return owned;
}

export function createRuntimeBridgePlugin(rootDir, chunkName) {
  const BRIDGE_MODULES = generateBridgeModules(rootDir);
  const CHUNK_OWNED = buildChunkOwnershipMap(rootDir);
  const PREFIX = "\0axotube-rt-bridge:";

  return {
    name: "axotube-runtime-bridge",
    resolveId(source, importer) {
      if (!importer || !source) return null;
      if (importer.indexOf(PREFIX) === 0) return null;
      if (source.indexOf(".") !== 0) return null;
      const resolved = path.resolve(path.dirname(importer), source);
      const candidates = [resolved, resolved + ".js"];
      for (let i = 0; i < candidates.length; i++) {
        const norm = candidates[i].replace(/\\/g, "/");
        for (const key of Object.keys(BRIDGE_MODULES)) {
          if (norm.endsWith(key)) {
            if (chunkName === "watch" && key === "/mods/chunks/watchLazy.js") {
              return null;
            }
            return PREFIX + key;
          }
        }
      }
      for (let i = 0; i < candidates.length; i++) {
        const norm = "/" + path.relative(rootDir, candidates[i]).replace(/\\/g, "/");
        const owner = CHUNK_OWNED.get(norm);
        if (owner && chunkName && owner !== chunkName) {
          throw new Error(
            `Cross-chunk stateful import blocked: chunk "${chunkName}" imported "${norm}" which is owned by chunk "${owner}". ` +
            `Import via its lazy stub (mods/chunks/*Lazy.js) or expose via mods/core/runtimeBridge.js instead.`
          );
        }
      }
      return null;
    },
    load(id) {
      if (id.indexOf(PREFIX) === 0) {
        const key = id.slice(PREFIX.length);
        return BRIDGE_MODULES[key] || null;
      }
      return null;
    },
  };
}
