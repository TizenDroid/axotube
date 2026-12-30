import { string } from "rollup-plugin-string";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import json from "@rollup/plugin-json";
import replace from "@rollup/plugin-replace";
import { transform as swcTransform } from "@swc/core";
import { transform as esbuildTransform } from "esbuild";
import { readFileSync, copyFileSync, linkSync, unlinkSync, mkdirSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createRuntimeBridgePlugin } from "../scripts/lib/runtime-bridge-plugin.mjs";

const MODS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(MODS_DIR, "..");

const rootPackage = JSON.parse(readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
const AXOTUBE_VERSION = String(rootPackage.version);
const CHUNK_MANIFEST = JSON.parse(
  readFileSync(path.join(ROOT_DIR, "shared", "chunks.json"), "utf8"),
);

const VALID_PLATFORMS = ["all", "tizen", "android", "webos"];
const rawPlatform = String(process.env.AXOTUBE_PLATFORM || "all").toLowerCase().trim();
if (VALID_PLATFORMS.indexOf(rawPlatform) === -1) {
  throw new Error(
    `Invalid AXOTUBE_PLATFORM="${rawPlatform}". Expected one of: ${VALID_PLATFORMS.join(", ")}`,
  );
}
const AXOTUBE_PLATFORM = rawPlatform;
const OUT_DIR = process.env.AXOTUBE_OUT_DIR
  ? path.resolve(process.cwd(), process.env.AXOTUBE_OUT_DIR)
  : AXOTUBE_PLATFORM === "all"
    ? path.join(ROOT_DIR, "dist")
    : path.join(ROOT_DIR, "dist", "platforms", AXOTUBE_PLATFORM);

const IS_DEV = process.env.AXOTUBE_DEV === "1" || process.env.AXOTUBE_DEV === "true";
const IS_DEBUG =
  IS_DEV || process.env.AXOTUBE_DEBUG === "1" || process.env.AXOTUBE_DEBUG === "true";
const NO_MINIFY =
  IS_DEV || process.env.AXOTUBE_NO_MINIFY === "1" || process.env.AXOTUBE_NO_MINIFY === "true";

function parseSourcemapEnv() {
  const raw = String(process.env.AXOTUBE_SOURCEMAP || "").toLowerCase().trim();
  if (raw === "false" || raw === "0" || raw === "none" || raw === "off") return false;
  if (raw === "inline") return "inline";
  if (raw === "true" || raw === "1" || raw === "external") return true;
  return IS_DEV ? "inline" : false;
}

const SOURCEMAP_MODE = parseSourcemapEnv();

mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(path.join(OUT_DIR, "chunks"), { recursive: true });

// Intercepts ../settings-manifest.json for mods/ bundles (leaving
// manifestSettings.generated.js untouched for the lazy settings chunk) and emits
// only the runtime config fields read by mods/config.js and shared/configPolicy.js.
const SETTINGS_MANIFEST_PATH = path.join(ROOT_DIR, "settings-manifest.json").replace(/\\/g, "/");
const SLIM_MANIFEST_FIELDS = ["default", "min", "max", "enum", "migratesFrom"];

function slimSettingsManifestPlugin() {
  return {
    name: "axotube-slim-settings-manifest",
    load(id) {
      if (!id) return null;
      const normalized = id.replace(/\\/g, "/");
      if (normalized !== SETTINGS_MANIFEST_PATH) return null;
      const raw = JSON.parse(readFileSync(SETTINGS_MANIFEST_PATH, "utf8"));
      const slimSettings = {};
      const settings = raw.settings || {};
      const keys = Object.keys(settings);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const src = settings[k];
        const entry = {};
        for (let j = 0; j < SLIM_MANIFEST_FIELDS.length; j++) {
          const field = SLIM_MANIFEST_FIELDS[j];
          if (src && src[field] !== undefined) {
            entry[field] = src[field];
          }
        }
        slimSettings[k] = entry;
      }
      return JSON.stringify({
        schemaVersion: raw.schemaVersion,
        storageKey: raw.storageKey,
        settings: slimSettings,
      });
    },
  };
}

// Compile-time platform tree-shaking plugin: when targeting a single platform
// ("tizen", "android", or "webos"), replace imports of the other two platform
// entrypoints with an empty virtual module so Rollup completely drops them.
function platformTreeShakePlugin(targetPlatform) {
  const excluded = [];
  if (targetPlatform !== "all") {
    if (targetPlatform !== "tizen") excluded.push("tizen");
    if (targetPlatform !== "webos") excluded.push("webos");
    if (targetPlatform !== "android") excluded.push("android");
  }
  const VIRTUAL_EMPTY = "\0axotube-pruned-platform";
  return {
    name: "axotube-platform-tree-shake",
    resolveId(source, importer) {
      if (!excluded.length || !importer) return null;
      const normalizedImporter = importer.replace(/\\/g, "/");
      if (!normalizedImporter.endsWith("/platforms/index.js")) return null;
      for (let i = 0; i < excluded.length; i++) {
        const plat = excluded[i];
        if (source === `./${plat}/index.js` || source === `./${plat}`) {
          return VIRTUAL_EMPTY;
        }
      }
      return null;
    },
    load(id) {
      if (id === VIRTUAL_EMPTY) {
        return "export default null;\n";
      }
      return null;
    },
  };
}

// Strict ES5 output compiler + minifier powered by Rust SWC.
// Used in both --dev (unminified + sourcemaps) and production (minified) so
// dev and production share identical ES5 compilation semantics for old TVs.
function swcEs5Plugin({ minify, sourcemap }) {
  return {
    name: "axotube-swc-es5",
    async renderChunk(code, chunk) {
      const result = await swcTransform(code, {
        filename: chunk.fileName || "bundle.js",
        sourceMaps: Boolean(sourcemap),
        minify: Boolean(minify),
        isModule: false,
        jsc: {
          parser: {
            syntax: "ecmascript",
          },
          target: "es5",
          externalHelpers: false,
          loose: false,
          minify: minify
            ? {
                compress: {
                  ecma: 5,
                  passes: 2,
                },
                mangle: {
                  reserved: ["h5vcc", "_yttv", "localStorage"],
                },
                format: {
                  asciiOnly: false,
                  ecma: 5,
                },
              }
            : undefined,
        },
      });
      // Eliminate SWC's Symbol _type_of helper overhead across tight ES5 loops (Tizen 2.4-4.0 / Chromium 38-47).
      const fastCode = result.code.replace(
        /function _type_of\(([A-Za-z_$][\w$]*)\)\{return \1&&"u">typeof Symbol&&\1\.constructor===Symbol\?"symbol":typeof \1\}/g,
        "function _type_of($1){return typeof $1}",
      );
      return {
        code: fastCode,
        map: result.map ? JSON.parse(result.map) : null,
      };
    },
  };
}

// Modern ES2020 output compiler + minifier powered by esbuild (Chromium 88+).
function esbuildModernPlugin({ minify, sourcemap }) {
  return {
    name: "axotube-esbuild-modern",
    async renderChunk(code, chunk) {
      const result = await esbuildTransform(code, {
        sourcefile: chunk.fileName || "bundle.js",
        loader: "js",
        target: "es2020",
        minify: Boolean(minify),
        sourcemap: Boolean(sourcemap),
      });
      return {
        code: result.code,
        map: result.map ? JSON.parse(result.map) : null,
      };
    },
  };
}

const makePreReplacePlugin = () =>
  replace({
    preventAssignment: true,
    values: {
      __AXOTUBE_PLATFORM__: JSON.stringify(AXOTUBE_PLATFORM),
      __AXOTUBE_DEV__: JSON.stringify(IS_DEV),
      __AXOTUBE_DEBUG__: JSON.stringify(IS_DEBUG),
    },
  });

const makeBasePlugins = (prePlugins = []) => [
  ...prePlugins,
  slimSettingsManifestPlugin(),
  platformTreeShakePlugin(AXOTUBE_PLATFORM),
  makePreReplacePlugin(),
  json(),
  {
    name: "axotube-css-string",
    async transform(code, id) {
      if (!id || !id.endsWith(".css")) return null;
      const result = await esbuildTransform(code, {
        sourcefile: id,
        loader: "css",
        minify: !NO_MINIFY,
      });
      return {
        code: "export default " + JSON.stringify(result.code) + ";\n",
        map: { mappings: "" },
      };
    },
  },
  nodeResolve({
    browser: true,
    preferBuiltins: false,
  }),
  commonjs({
    include: [/node_modules/, /mods/, /shared\/configPolicy\.js$/],
    transformMixedEsModules: true,
  }),
];

const makePostReplacePlugin = () =>
  replace({
    preventAssignment: true,
    "\uFFFF": "\\ufffd",
    __AXOTUBE_VERSION__: AXOTUBE_VERSION,
  });

const makeLegacyPlugins = (extraPlugins = [], prePlugins = []) => [
  ...makeBasePlugins(prePlugins),
  makePostReplacePlugin(),
  swcEs5Plugin({ minify: !NO_MINIFY, sourcemap: SOURCEMAP_MODE }),
  ...extraPlugins,
];

const makeModernPlugins = () => [
  ...makeBasePlugins(),
  makePostReplacePlugin(),
  esbuildModernPlugin({ minify: !NO_MINIFY, sourcemap: SOURCEMAP_MODE }),
];

function linkLegacyToCompat() {
  return {
    name: "link-legacy-to-compat",
    writeBundle() {
      const src = path.join(OUT_DIR, "userScript.legacy.js");
      const dst = path.join(OUT_DIR, "userScript.js");
      try {
        unlinkSync(dst);
      } catch (e) {}
      try {
        linkSync(src, dst);
      } catch (e) {
        copyFileSync(src, dst);
      }
    },
  };
}

function makeChunkConfig(chunkSpec) {
  return {
    _axotubeTarget: `chunk:${chunkSpec.id}`,
    input: path.join(MODS_DIR, chunkSpec.entry),
    output: {
      file: path.join(OUT_DIR, "chunks", `${chunkSpec.id}.js`),
      format: "iife",
      sourcemap: SOURCEMAP_MODE,
    },
    // Always compile chunks with SWC strict ES5 (unminified in --dev, minified in prod)
    // so dev builds match TV runtime semantics with zero compiler divergence.
    plugins: makeLegacyPlugins([], [createRuntimeBridgePlugin(ROOT_DIR, chunkSpec.id)]),
  };
}

const ALL_CONFIGS = [
  {
    _axotubeTarget: "legacy",
    input: path.join(MODS_DIR, "entry.legacy.js"),
    output: {
      file: path.join(OUT_DIR, "userScript.legacy.js"),
      format: "iife",
      sourcemap: SOURCEMAP_MODE,
    },
    plugins: makeLegacyPlugins([linkLegacyToCompat()]),
  },
  {
    _axotubeTarget: "modern",
    input: path.join(MODS_DIR, "entry.modern.js"),
    output: {
      file: path.join(OUT_DIR, "userScript.modern.js"),
      format: "iife",
      sourcemap: SOURCEMAP_MODE,
    },
    plugins: makeModernPlugins(),
  },
  {
    _axotubeTarget: "early",
    input: path.join(MODS_DIR, "early.js"),
    output: {
      file:
        AXOTUBE_PLATFORM === "all" && !process.env.AXOTUBE_OUT_DIR
          ? path.join(ROOT_DIR, "dist", "early.js")
          : path.join(OUT_DIR, "early.js"),
      format: "iife",
      sourcemap: SOURCEMAP_MODE,
    },
    plugins: makeLegacyPlugins(),
  },
  ...CHUNK_MANIFEST.chunks.map(makeChunkConfig),
];

function filterConfigs(configs) {
  const onlyRaw = String(process.env.AXOTUBE_ONLY || "").trim();
  if (!onlyRaw) return configs;
  const wanted = new Set(
    onlyRaw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  return configs.filter((cfg) => {
    const t = cfg._axotubeTarget;
    if (wanted.has(t)) return true;
    if (t.startsWith("chunk:") && wanted.has("chunks")) return true;
    return false;
  });
}

export default filterConfigs(ALL_CONFIGS);
